/**
 * /pet/v1 HTTP API（设计稿 §5，版本化）。M1 交付只读 + 会话映射子集：
 *
 *   GET  /pet/v1/health                     {ok, version, coreReady, rows:[...]}
 *   GET  /pet/v1/card                       当前入口的角色卡摘要（?entry= 或 client_id→入口）
 *   POST /pet/v1/sessions {channel, slot?}  按 (入口,档) 取/建持久会话 —— 未绑定档
 *                                           的入口显式 409 SLOT_NOT_CONFIGURED（D22）
 *   GET  /pet/v1/sessions/{id}/messages     历史分页（倒序游标，probe 同款实现）
 *   POST /pet/v1/sessions/{id}/messages    发消息 {text, client_msg_id, attachments?} → SSE 流式返回
 *                                           （M2.2：token/tool/done/error，chat.ts 管道；
 *                                            M3.1：attachments 引用块直通 prompt content）
 *   POST /pet/v1/sessions/{id}/attachments 附件上传（M3.1：JSON+base64 → 宿主
 *                                           saveImage/saveFile → 返回宿主 ref 原样）
 *   POST /pet/v1/stt                      纯转写（M3.3，D25）：{audio} → SttProvider
 *                                           链 → {text}；不入会话（Web 语音按钮用）
 *   POST /pet/v1/sessions/{id}/voice      语音输入（M3.3，D17）：{audio, screenshot?}
 *                                           → STT → 转写作为用户消息 → SSE（同 messages）
 *   POST /pet/v1/tts                      语音合成（M4，D20/D22）：{text, session_id?}
 *                                           → tts row 的供应商链 → {url, cached, ms}
 *   GET  /pet/v1/tts/{key}.mp3            合成音频（内容哈希键，ETag）
 *
 * 鉴权（§5 + D14）：所有请求带 client_id；同机开发允许固定本地 token（config.localToken），
 * 非空时校验 `authorization: Bearer <token>`（管理级 token 客户端 = Web/桌宠，§9.3）。
 * connection.requestRejection 保留给浏览器路径；API 路径用独立 token 门（跨机客户端无
 * 浏览器 cookie；D14：每客户端独立 token，首次配对分发）。
 */

import { paginateMessages, matchMessagesPath, matchAttachmentsPath, matchVoicePath, parsePath } from './wire.js'
import { normalizeConfig } from './config.js'
import type { CoreConfig } from './config.js'
import { randomUUID } from 'node:crypto'
import type { AttachmentRefBlock, EntryId } from './model.js'
import {
  MAX_ATTACHMENT_BYTES,
  buildPromptContent,
  modelForPrompt,
  resolveEntry,
  sniffImageMediaType,
  validateAttachmentRefs,
  validateAttachmentUpload,
} from './model.js'
import { MAX_STT_BYTES, STT_FORM_HINT, SttChain, parseWavHeader } from './stt.js'
import { LOCAL_STT_PROTOCOL, SENSEVOICE_ID, downloadModel, modelStatus } from './localstt.js'
import { SlotNotConfiguredError, entryLabel, sessionTitleFor } from './sessionmap.js'
import type { SessionMap } from './sessionmap.js'
import type { PetStore } from './store.js'
import type { MemoryStore } from './memory.js'
import type { SlotManager } from './slots.js'
import { appliedSessionIds, appliedToolAllow } from './agentbind.js'
import { entryOfSessionFromStore } from './commands.js'
import { requestIdOf, hasRequestMarker, validateMessageBody } from './chat.js'
import type { ChatHub } from './chat.js'
import { getService } from './hostservices.js'
import type { AttachmentsServiceLike, ConnectionLike, HostContext, LlmServiceLike, WebAuthPolicy, WebServerLike } from './hostservices.js'
import { getPetSurface } from './coreregistry.js'
import { getTtsService, normalizeTtsPreviewRing, synthesizeRing, TTS_FIRST_ATTEMPT_TIMEOUT_MS, TTS_RETRIES, TTS_RETRY_TIMEOUT_MS, TTS_RING_RETRY_FAST_MS, TTS_RING_RETRY_MS, TTS_SLOW_FAIL_MS, TTS_TIMEOUT_MS, TtsGateError, TtsNothingToSpeakError, ttsVoicesForRing } from './tts.js'
import { handleAdminSlots, handleAdminCards, handleAdminBindings, handleAdminProactive } from './admin.js'
import { DEFAULT_PROACTIVE_PROMPT, filterProactiveEvents, type ProactiveService } from './proactive.js'
import { issueConfirmCode, takeConfirmCode } from './confirm.js'
import { getLiveService } from './live.js'
import { getDouyinLiveService } from './douyin-live.js'
import { getQqService } from './qq.js'
import { QqQrManager } from './qq-qr.js'
import { normalizeOwnerTitle, normalizeReplyCharLimit, PET_ENTRIES, ttsBindingOf } from './model.js'

export const API_VERSION = '0.1.0'
const QUERY_TIMEOUT_MS = 15_000

export interface ApiDeps {
  store: PetStore
  memory: MemoryStore
  sessions: SessionMap
  slots: SlotManager
  chat: ChatHub
  config(): CoreConfig
  revision(): number
  clientEntry(clientId: string): EntryId | undefined
  /** D22 频次闸门（M3.3 /voice 用）：core 服务 checkSlotFrequency 的接线。 */
  sttGate?(slotId: string): { allowed: boolean; reason?: string }
  /** D22：语音识别成功后 commit 频次。 */
  sttCommit?(slotId: string): void
  /** D44 桌宠在线状态：任意 /pet/v1 请求按 x-pet-client-id 记 lastSeen。 */
  touchClient?(id: string, version?: string): void
  /** 后台任务日志（如本地模型下载失败，红线 7：不许静默）。 */
  log?(message: string): void
  /** R26 主动唤醒：overview 的对话清单、管理 op、桌宠取件。 */
  proactive?: ProactiveService
  /** 2026-12-18 官方 Bot 扫码连接会话管理器（测试注入；缺省 registerApi 自建）。 */
  qqQr?: QqQrManager
}

/** D44 档与入口只读总览（设置 → 鲸鱼娘）：档、绑定、档内对话、组件状态。 */
export function buildOverview(ctx: HostContext, deps: ApiDeps): Record<string, unknown> {
  const data = deps.store.get()
  const slots = Object.values(data.slots).map((slot) => {
    const entries = Object.entries(data.bindings)
      .filter(([, binding]) => binding.slotId === slot.id)
      .map(([entry, binding]) => ({
        entry,
        cardId: binding.cardId,
        temporary: Boolean(binding.restoredFrom),
        ...(binding.restoredFrom ? { restoredFrom: binding.restoredFrom.slotId } : {}),
      }))
    const sessions = Object.entries(data.sessionMap)
      .filter(([key]) => key.endsWith(`|${slot.id}`))
      .map(([key, record]) => ({
        entry: key.slice(0, key.lastIndexOf('|')),
        sessionId: record.sessionId,
        createdAt: record.createdAt,
        cardId: record.cardId,
      }))
    return {
      id: slot.id,
      name: slot.name,
      mainCardId: slot.mainCardId,
      chatModel: slot.chatModel ?? null,
      /** 档级 TTS 绑定（一个档最多一个）；存量数据里的有序多绑定取第一项下发（2026-12-21）。 */
      ttsBinding: ttsBindingOf(slot) ?? null,
      capabilities: slot.capabilities,
      /** D109：档会话目录（相对 workspace 根路径；空 = 用档名）。 */
      workspaceFolder: slot.workspaceFolder ?? '',
      /** D101/D115：档级蒸馏总开关（含老字段，前端开关据此回显；此前漏下发导致永远勾不上）。 */
      distillEnabled: slot.distillEnabled === true,
      distillGroups: slot.distillGroups === true,
      /** D119：档级回复字数上限（null = 未设 = 不限制，D121）。必须下发——档卡编辑器的输入框据此回显
       *  （D115 教训）。脏值（越界 / 非数字，如手改数据文件）按未设下发：运行时本来就当未设处理
       *  （resolveReplyLimit），界面不能显示一个不生效的数。 */
      replyCharLimit: normalizeReplyCharLimit(slot.replyCharLimit) ?? null,
      /** D143：档级主人称呼（空字符串 = 交给角色卡）。必须下发——档卡输入框据此回显（D115 教训）。 */
      ownerTitle: normalizeOwnerTitle(slot.ownerTitle) ?? '',
      /** D112：仅存量旧数据的历史标记，新档不再产出；旧出厂档同样可删。 */
      factory: Boolean(slot.factory),
      entries,
      sessions,
    }
  })
  const components = (() => {
    // 可选组件出厂 disabled：禁用行未必出现在 loader.entries() 里，所以先用
    // 已知清单打底，再用实测行覆盖启用状态（否则设置页只能看到 core 一行）。
    const known: Array<{ id: string; module: string; enabled: boolean; optional: boolean }> = [
      { id: 'pet-suite-core', module: 'dsh-pet-suite', enabled: true, optional: false },
      { id: 'pet-suite-pet', module: 'dsh-pet-suite/pet', enabled: false, optional: true },
      // D74：tts row 退役（服务随 core 常驻）——组件清单不再出现。
      { id: 'pet-suite-qq', module: 'dsh-pet-suite/qq', enabled: false, optional: true },
      { id: 'pet-suite-bilibili', module: 'dsh-pet-suite/bilibili', enabled: false, optional: true },
      { id: 'pet-suite-douyin', module: 'dsh-pet-suite/douyin', enabled: false, optional: true },
    ]
    try {
      const rows = (ctx.loader?.entries?.() ?? []).filter((entry) => String(entry.options?.name ?? '').startsWith('dsh-pet-suite'))
      for (const row of rows) {
        const id = String(row.options?.id ?? '')
        if (!id) continue
        const enabled = !row.options?.disabled
        const hit = known.find((item) => item.id === id)
        if (hit) hit.enabled = enabled
        else known.push({ id, module: String(row.options?.name ?? ''), enabled, optional: id !== 'pet-suite-core' })
      }
    } catch {
      /* loader 不可读：保留已知清单的默认状态 */
    }
    return known
  })()
  const cards = Object.values(data.cards ?? {}).map((card) => {
    const entryRefs = Object.entries(data.bindings ?? {}).filter(([, b]) => b.cardId === card.id).map(([entry]) => entry)
    const mainCardRefs = Object.values(data.slots ?? {}).filter((s) => s.mainCardId === card.id).map((s) => s.id)
    return {
      id: card.id,
      name: card.name,
      version: card.version,
      updatedAt: card.updatedAt,
      // D169：卡库编辑页要回填这四段内容——原来只吐字数，CardRow 读 card.personaPrompt
      // 永远是 undefined，保存后重开就是空的。字数保留供列表/诊断。
      personaPrompt: card.personaPrompt ?? '',
      style: card.style ?? '',
      taboos: card.taboos ?? '',
      examples: card.examples ?? '',
      personaPromptChars: (card.personaPrompt ?? '').length,
      styleChars: (card.style ?? '').length,
      taboosChars: (card.taboos ?? '').length,
      examplesChars: (card.examples ?? '').length,
      entryRefs,
      mainCardRefs,
    }
  })
  // D64：TTS 渠道列表（档级绑定下拉数据源；tts 组件未启用/无链 = 空数组）
  const ttsChannels = (() => {
    try {
      return getTtsService()?.channels() ?? []
    } catch {
      return []
    }
  })()
  // D113/D114：入口中文标签与会话标题同源（sessionmap.entryLabel），并带上存量绑定/
  // 会话里的群/直播入口；D114 再补当前配置的直播三窗（未绑也要能选）——设置页
  // 不再直接显示 pet-ai、qq-group:123 这类原始 id。
  let liveRoom = ''
  try {
    liveRoom = String(getLiveService()?.status().roomId ?? '').trim()
  } catch {
    /* 直播组件未装载：候选里就不含直播窗 */
  }
  const knownEntries = [...new Set<string>([
    ...PET_ENTRIES,
    'qq-private',
    ...(liveRoom ? ['p0', 'p1', 'p2'].map((phase) => `live:${liveRoom}:${phase}`) : []),
    ...((() => {
      // 2026-12-22：抖音直播三窗（房间 token = dy-<web_rid>，与 B 站数字房号隔离）。
      let douyinRoom = ''
      try {
        douyinRoom = String(getDouyinLiveService()?.status().roomId ?? '').trim()
      } catch {
        /* 抖音组件未装载 */
      }
      return /^[1-9]\d{0,19}$/.test(douyinRoom)
        ? ['p0', 'p1', 'p2'].map((phase) => `live:dy-${douyinRoom}:${phase}`)
        : []
    })()),
    ...Object.keys(data.bindings ?? {}),
    ...Object.keys(data.sessionMap ?? {}).map((key) => {
      const bar = key.lastIndexOf('|')
      return bar < 0 ? key : key.slice(0, bar)
    }),
  ])]
  const entryLabels: Record<string, string> = Object.fromEntries(
    knownEntries.map((entry) => [entry, entryLabel(entry as EntryId)]),
  )
  return {
    slots,
    cards,
    components,
    bindings: data.bindings,
    knownEntries,
    entryLabels,
    ttsChannels,
    // R26：主动唤醒的可选对话清单 + 内置指令原文（设置页「主动唤醒」页签；服务缺席 = 空清单）
    proactive: {
      conversations: deps.proactive?.listConversations() ?? [],
      defaultPrompt: DEFAULT_PROACTIVE_PROMPT,
    },
    counts: {
      slots: Object.keys(data.slots).length,
      cards: Object.keys(data.cards).length,
      sessions: Object.keys(data.sessionMap).length,
    },
  }
}

function sendJson(res: import('node:http').ServerResponse, status: number, body: unknown, extra?: Record<string, string>): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
    'cache-control': 'no-store',
    ...extra,
  })
  res.end(res.req?.method === 'HEAD' ? undefined : payload)
}

function sendError(res: import('node:http').ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { ok: false, error: { code, message } })
}

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = QUERY_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${timeoutMs}ms）`)), timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** D49：模型目录超时。listModels 可能触网（适配器做模型发现），超时后该供应商
 *  降级为「手填」，不阻塞整个设置页。 */
const MODEL_CATALOG_TIMEOUT_MS = 4_000

export interface ModelsCatalogProvider {
  id: string
  name: string
  models: Array<{ id: string; name: string }>
  /** 该供应商枚举失败的原因（不影响其它供应商）。 */
  error?: string
}

export interface ModelsCatalog {
  ok: boolean
  providers: ModelsCatalogProvider[]
  /** ok=false 时的人读原因（缺 llm 服务等）。 */
  reason?: string
}

/**
 * D49（2026-11-26）：聊天模型的供应商/模型目录。
 *
 * **只读**：地址、协议（chat/completions、Responses、messages）、密钥全部在
 * DSH「设置 → 模型」里配；插件只负责从中选 provider + model（D20 的链与档级绑定）。
 * llm 服务经 ``ctx.get`` 宽容读取——缺失时返回 ok=false，绝不因此拒绝挂载。
 */
export async function buildModels(
  ctx: HostContext,
  timeoutMs = MODEL_CATALOG_TIMEOUT_MS,
): Promise<ModelsCatalog> {
  const llm = getService(ctx, 'llm') as LlmServiceLike | undefined
  if (!llm || typeof llm.listProviders !== 'function') {
    return { ok: false, providers: [], reason: '宿主没有可用的 llm 服务，模型目录不可读（可在下方手填）' }
  }
  let providers: readonly { id?: unknown; name?: unknown }[]
  try {
    providers = llm.listProviders() ?? []
  } catch (error) {
    return {
      ok: false,
      providers: [],
      reason: `读取供应商目录失败：${error instanceof Error ? error.message : String(error)}（可在下方手填）`,
    }
  }
  const rows = await Promise.all(
    providers
      .filter((item) => typeof item?.id === 'string' && item.id)
      .map(async (item): Promise<ModelsCatalogProvider> => {
        const id = String(item.id)
        const name = typeof item.name === 'string' && item.name ? item.name : id
        if (typeof llm.listModels !== 'function') {
          return { id, name, models: [], error: '宿主不支持模型枚举' }
        }
        try {
          const models = await withTimeout(Promise.resolve(llm.listModels(id)), `模型目录 ${id}`, timeoutMs)
          return {
            id,
            name,
            models: (models ?? [])
              .filter((model) => typeof model?.id === 'string' && model.id)
              .map((model) => ({ id: String(model.id), name: model.name || String(model.id) })),
          }
        } catch (error) {
          return {
            id,
            name,
            models: [],
            error: error instanceof Error ? error.message : String(error),
          }
        }
      }),
  )
  return { ok: true, providers: rows }
}

async function sessionQueryOf(ctx: HostContext): Promise<{ listSessions: unknown; readSurface: (id: string) => Promise<unknown> } | null> {
  const sq = ctx.sessionQuery as
    | { listSessions: (signal?: AbortSignal) => Promise<unknown>; readSurface: (id: string) => Promise<unknown> }
    | undefined
  if (!sq || typeof sq.listSessions !== 'function' || typeof sq.readSurface !== 'function') return null
  return sq
}

/** token 门：config.localToken 非空时校验 Bearer；同源浏览器请求走 connection
 *  栅栏（M3.4：Web GUI 里的麦克风按钮没有本地 token，但带 DSH 登录 cookie）。
 *
 *  R24 追加（DSH 0.3.0 兼容）：`admitted` = 路由准入 Peer 已由宿主给出。
 *  0.3.0 删了 `connection.requestRejection`，浏览器路径改由宿主在路由层验 cookie
 *  （路由 `auth: 'required'`），验过才把 Peer 交给 handler；桌宠 / QQ 这类程序化
 *  客户端走 `auth: 'anonymous'` 回落到本函数自己的 token 门。0.2.2 没有这个参数
 *  （恒 undefined），仍走 `requestRejection`。 */
function authorized(
  req: import('node:http').IncomingMessage,
  cfg: CoreConfig,
  ctx: HostContext,
  extraTokens: readonly string[] = [],
  admitted = false,
): boolean {
  if (admitted) return true // 宿主已认证（0.3.0 的浏览器 cookie 路径）
  const token = cfg.localToken.trim()
  const extra = extraTokens.map((t) => t.trim()).filter(Boolean)
  if (!token && extra.length === 0) return true // 同机开发默认开放（D14：组网/公网场景必须配 token + TLS）
  const header = String(req.headers.authorization ?? '')
  if (token && header === `Bearer ${token}`) return true
  if (extra.some((t) => header === `Bearer ${t}`)) return true
  // 浏览器路径（D14 原文：connection.requestRejection 保留给浏览器路径）。
  // 0.3.0 起该面被删除，`?.` 让这里自动跳过——浏览器已在上面的 admitted 分支返回。
  try {
    const connection = getService(ctx, 'connection') as ConnectionLike | undefined
    if (connection?.requestRejection && connection.requestRejection({ headers: req.headers }) === undefined) {
      return true
    }
  } catch {
    /* 栅栏不可用 → 按未认证处理（fail-closed） */
  }
  return false
}

/** 取一个请求头（大小写不敏感；`Headers` 与 Node 的裸对象两种形态都吃）。 */
function headerOf(headers: unknown, name: string): string {
  if (headers == null || typeof headers !== 'object') return ''
  const bag = headers as { get?: (key: string) => unknown } & Record<string, unknown>
  if (typeof bag.get === 'function') {
    try {
      const value = bag.get(name)
      return value == null ? '' : String(value)
    } catch {
      return ''
    }
  }
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(bag)) {
    if (key.toLowerCase() !== lower) continue
    if (typeof value === 'string') return value
    if (Array.isArray(value)) return value.map((v) => String(v)).join('; ')
  }
  return ''
}

/** 从 URL 形态（`URL` / 字符串）取 pathname；坏值返回 null。 */
function pathnameOf(url: unknown): string | null {
  try {
    if (url instanceof URL) return url.pathname
    return new URL(String(url ?? '/'), 'http://pet.internal').pathname
  } catch {
    return null
  }
}

/** R24 追加（DSH 0.3.0 兼容）：路由准入策略选择器。
 *
 *  0.3.0 把 `webServer.register` 的 `auth` 缺省值定成了 `required`（0.2.2 没有
 *  这个概念）——不声明的话，桌宠发来的 `Authorization: Bearer` 会在路由层被宿主
 *  的认证 provider 直接 401（那两个 provider 只认浏览器 cookie / 设备凭据），
 *  连 health 都进不来。这里按请求形态分流：
 *
 *  - `/pet/v1/health` 恒 `anonymous`：免鉴权存活口（区分网络不可达 vs 认证拒绝）
 *  - 带 `Authorization` 的（桌宠 / QQ 协议端 / 脚本）→ `anonymous`，交回本插件的
 *    token 门验（`authorized`）——这正是 0.2.2 的语义
 *  - 其余（浏览器，带 DSH 登录 cookie）→ `required`，由宿主验 cookie 并下发准入
 *    Peer；验不过宿主在路由层挡掉，验过了 handler 才拿得到 Peer
 *
 *  来源策略（Host/Origin 栅栏）两条路上都照常由 Connection 执行，`anonymous`
 *  不等于免来源检查。 */
export function authPolicyFor(request: { readonly headers: unknown; readonly url: unknown }): WebAuthPolicy {
  const pathname = pathnameOf(request.url)
  if (pathname !== null && pathname.replace(/\/+$/, '') === '/pet/v1/health') return 'anonymous'
  if (headerOf(request.headers, 'authorization').trim() !== '') return 'anonymous'
  if (headerOf(request.headers, 'cookie').trim() !== '') return 'required'
  return 'anonymous'
}

/** 语音归属 → 入口（STT / TTS 共用；2026-12-19「偶现音色与设定不一致」）。
 *
 * 会话优先；会话**不在映射里**时退到请求里给的入口，按这个入口当前绑定的档办。此前
 * 映射不到就悄悄按「未绑档」走——未绑档 = 合成链首的音色，不是档里绑的那把；
 * 另一台桌宠新建过会话、本机缓存的会话 id 就过期了，正好踩这条路。`note` 进留痕。 */
function speechScopeOf(
  body: { session_id?: unknown; entry?: unknown },
  store: PetStore,
): { entry?: EntryId; note: string } {
  const sessionId = typeof body.session_id === 'string' ? body.session_id.trim() : ''
  const entryName = typeof body.entry === 'string' ? body.entry.trim() : ''
  if (!sessionId && !entryName) return { note: '未给归属：按未绑档口径' }
  if (sessionId) {
    const entry = entryOfSessionFromStore(sessionId, store)
    if (entry) return { entry, note: `会话 ${sessionId} → ${entry}` }
    if (entryName) return { entry: entryName as EntryId, note: `会话 ${sessionId} 不在映射里 → 入口 ${entryName}` }
    return { note: `会话 ${sessionId} 不在映射里且未给入口：按未绑档口径` }
  }
  return { entry: entryName as EntryId, note: `入口 ${entryName}` }
}

/** `speechScopeOf` + 档解析 → 闸门要用的档 id（落不到档 = undefined，说明留在 note 里）。 */
function speechSlotOf(
  body: { session_id?: unknown; entry?: unknown },
  deps: ApiDeps,
): { slotId?: string; note: string } {
  const scope = speechScopeOf(body, deps.store)
  if (!scope.entry) return { note: scope.note }
  const resolved = resolveEntry(scope.entry, deps.store.get())
  if (resolved.ok) return { slotId: resolved.slot.id, note: `${scope.note} → 档 ${resolved.slot.id}` }
  return { note: `${scope.note}；${resolved.message}` }
}

export function registerApi(ctx: HostContext, deps: ApiDeps): () => void {
  const webServer = ctx.webServer as WebServerLike | undefined
  if (!webServer?.register) {
    ctx.logger?.warn?.('[pet-suite] webServer 服务不可用，/pet/v1 未注册')
    return () => {}
  }

  // 2026-12-18 官方 Bot 扫码连接：一个 registerApi 实例一轮会话（插件卸载即中止轮询并丢凭据）。
  const qrManager = deps.qqQr ?? new QqQrManager({
    source: 'dsh-pet-suite',
    log: (message) => deps.log?.(message),
  })

  const dispatch = async (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    /** R24 追加：0.3.0 的准入 Peer（非空 = 宿主已认证）。0.2.2 恒 undefined。 */
    peer?: unknown,
  ): Promise<void> => {
    const pathname = parsePath(req.url)
    if (pathname == null) return sendError(res, 400, 'bad-request', 'malformed URL')
    const normalized = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
    const url = new URL(req.url ?? '/', 'http://pet.internal')
    const query = url.searchParams
    const cfg = normalizeConfig(deps.config())

    // health 免鉴权（M0 同款：跨机区分网络不可达 vs 认证拒绝；非敏感字段）
    if (normalized === '/pet/v1/health') {
      return sendJson(res, 200, {
        ok: true,
        plugin: 'dsh-pet-suite',
        version: API_VERSION,
        coreReady: true,
        rows: ['core'],
        auth: { mode: cfg.localToken ? 'token' : 'local-open' },
        // 配置 revision（store.version + volatileBump）：设置页改 volatile 字段后
        // 不重启即可观察到 +1（2026-11-25 STT 配置页实机验证面，非敏感）
        revision: deps.revision(),
        time: Date.now(),
      })
    }

    const surface = getPetSurface()
    if (!authorized(req, cfg, ctx, surface ? [surface.token()] : [], peer !== undefined)) {
      return sendError(res, 401, 'unauthorized', '需要管理级 token（D14：每客户端独立 token，设置页分发）')
    }

    const clientId = query.get('client_id') ?? String(req.headers['x-pet-client-id'] ?? '')
    const echo = clientId ? { 'x-pet-client-id': clientId } : undefined
    // D44 在线状态：任何 /pet/v1 请求都记一次 lastSeen（桌宠组件 status 数据源）
    if (clientId) {
      deps.touchClient?.(String(clientId), String(req.headers['x-pet-client-version'] ?? '') || undefined)
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      return sendError(res, 405, 'method-not-allowed', `${req.method} 不支持`)
    }

    // ── D44 桌宠服务端组件（pet row）：连接/配对/在线状态 ─────────────────
    // 组件未启用 = 无 surface；显式 404（不静默），但不影响任何入口绑定。
    if (req.method === 'GET' && (normalized === '/pet/v1/pet/connection' || normalized === '/pet/v1/pet/status')) {
      if (!surface) return sendError(res, 404, 'pet-component-disabled', '桌宠服务端组件未启用（Plugins → dsh-pet-suite → 启用 pet）')
      if (normalized === '/pet/v1/pet/connection') {
        return sendJson(res, 200, { ok: true, ...surface.connection(), origin: webServer.getOrigin?.() ?? '' })
      }
      return sendJson(res, 200, { ok: true, ...surface.status(), time: Date.now() })
    }

    // ── D44 档与入口只读总览（设置 → 鲸鱼娘）──────────────────────────────
    if (req.method === 'GET' && normalized === '/pet/v1/admin/overview') {
      return sendJson(res, 200, { ok: true, ...buildOverview(ctx, deps), time: Date.now() })
    }

    // ── D49 聊天模型目录（供应商/模型下拉；地址与协议在 DSH 设置 → 模型）──
    if (req.method === 'GET' && normalized === '/pet/v1/admin/models') {
      const catalog = await buildModels(ctx)
      return sendJson(res, 200, { ...catalog, time: Date.now() })
    }

    // ── D130 TTS 音色目录（音色下拉的数据源；地址/密钥不下发）──────────
    if (req.method === 'GET' && normalized === '/pet/v1/admin/tts/voices') {
      // edge 环已在配置归一化里丢弃；这里再挡一次只为防旧版配置对象直接进来。
      const channels = await Promise.all(cfg.ttsChain.filter((ring) => String(ring.id || '').trim() !== 'edge-tts').map(async (ring, i) => {
        const id = String(ring.channelId ?? '').trim() || ring.id || `ring-${i + 1}`
        const result = await ttsVoicesForRing(ring)
        return {
          id,
          name: String(ring.name ?? '').trim() || id,
          voice: ring.voice,
          voices: result.voices,
          source: result.source,
          ...(result.error ? { error: result.error } : {}),
        }
      }))
      return sendJson(res, 200, { ok: true, channels, time: Date.now() })
    }

    // ── D144 TTS 音色试听：用设置页当前草稿环合成一小段，不落缓存、不计档闸门 ──
    // 凭据只来自请求体且绝不入日志；失败显式回错误码（红线 7）。
    if (req.method === 'POST' && normalized === '/pet/v1/admin/tts/preview') {
      let body: unknown
      try {
        // D148：MiMo voiceclone 样本 base64 官方上限 10MB（10*1024*1024）→ 请求体多留 ~0.5MB 给 JSON 包裹。
        body = JSON.parse((await readBody(req, 11_000_000)) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const previewRing = normalizeTtsPreviewRing(body)
      if (!previewRing) return sendError(res, 400, 'bad-request', 'ring 必填（当前供应商配置）')
      const text = String((body as { text?: unknown }).text ?? '').trim().slice(0, 200) || '你好，我是鲸鱼娘，这是音色试听。'
      try {
        const bytes = await synthesizeRing(previewRing, { text })
        res.writeHead(200, {
          'content-type': 'audio/mpeg',
          'content-length': String(bytes.byteLength),
          'cache-control': 'no-store',
          'x-tts-preview': '1',
          ...(echo ?? {}),
        })
        res.end(Buffer.from(bytes))
        return
      } catch (error) {
        return sendError(res, 502, 'tts-preview-failed', error instanceof Error ? error.message : String(error))
      }
    }

    // ── R26 主动唤醒：桌宠取走待发的主动消息（返回即移除；30 分钟没人取则作废留痕） ──
    if (req.method === 'POST' && normalized === '/pet/v1/proactive/claim') {
      if (!deps.proactive) return sendError(res, 503, 'proactive-unavailable', '主动唤醒服务不可用（core 未就绪）')
      return sendJson(res, 200, { ok: true, ...deps.proactive.claimOutbox(), time: Date.now() }, echo)
    }

    // ── R26 主动唤醒管理面：勾选 / 取消某条对话、立即唤醒 ──────────────────
    if (req.method === 'POST' && normalized === '/pet/v1/admin/proactive') {
      let body: unknown
      try {
        body = JSON.parse((await readBody(req, 1_000_000)) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const result = await handleAdminProactive({ proactive: deps.proactive }, body)
      return sendJson(res, result.ok ? 200 : (result.status ?? 409), { ...result, time: Date.now() }, echo)
    }

    // ── D64 档/卡编辑器写面（M1.5 第二刀，§9.2.1）：op 路由 + 确认码两段式 ──
    if (req.method === 'POST' && (normalized === '/pet/v1/admin/slots' || normalized === '/pet/v1/admin/cards' || normalized === '/pet/v1/admin/bindings')) {
      let body: unknown
      try {
        body = JSON.parse((await readBody(req, 1_000_000)) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const opDeps = {
        slots: deps.slots,
        issueConfirm: issueConfirmCode,
        takeConfirm: takeConfirmCode,
      }
      const result = normalized === '/pet/v1/admin/slots'
        ? handleAdminSlots(opDeps, body)
        : normalized === '/pet/v1/admin/cards'
          ? handleAdminCards(opDeps, body)
          : handleAdminBindings(opDeps, body)
      return sendJson(res, result.ok ? 200 : (result.status ?? 409), { ...result, time: Date.now() }, echo)
    }

    // POST /pet/v1/sessions —— (入口,档) 映射；D22：未绑定档显式不可用
    if (req.method === 'POST' && normalized === '/pet/v1/sessions') {
      let body: { channel?: string; slot?: string }
      try {
        const raw = await readBody(req)
        body = JSON.parse(raw || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const channel = String(body.channel ?? '')
      const entry = (channel || (clientId ? deps.clientEntry(clientId) : undefined)) as EntryId | undefined
      if (!entry) {
        return sendError(res, 400, 'missing-channel', '缺少 channel（pet|qq-private|qq-group:<id>|live:<room>:pN）或可识别的 client_id')
      }
      // 显式 slot 覆盖（临时换档走命令；API 层只读绑定，slot 参数仅限查询用）
      try {
        const { sessionId, created, title: knownTitle } = await deps.sessions.resolve(entry)
        // D80：标题真相在 DSH —— 优先实时投影（用户在 DSH 里改名后桌宠同步），
        // 读不到回退映射记录/规范标题。
        const title = (await deps.sessions.liveTitle(sessionId)) ?? knownTitle
        const resolved = resolveEntry(entry, deps.store.get())
        return sendJson(res, created ? 201 : 200, {
          ok: true,
          sessionId,
          created,
          entry,
          title,
          slot: resolved.ok ? resolved.slot.id : null,
          card: resolved.ok ? { id: resolved.card.id, name: resolved.card.name, version: resolved.card.version } : null,
        }, echo)
      } catch (error) {
        if (error instanceof SlotNotConfiguredError) {
          return sendError(res, 409, 'SLOT_NOT_CONFIGURED', error.message)
        }
        return sendError(res, 500, 'session-resolve-failed', error instanceof Error ? error.message : String(error))
      }
    }

    // GET /pet/v1/card —— 当前入口角色卡摘要
    if (req.method === 'GET' && normalized === '/pet/v1/card') {
      const entry = (query.get('entry') ?? (clientId ? deps.clientEntry(clientId) : undefined)) as EntryId | undefined
      if (!entry) return sendError(res, 400, 'missing-entry', '缺少 entry 或可识别的 client_id')
      const resolved = resolveEntry(entry, deps.store.get())
      if (!resolved.ok) return sendError(res, 409, resolved.code, resolved.message)
      return sendJson(res, 200, {
        ok: true,
        entry,
        slot: { id: resolved.slot.id, name: resolved.slot.name, temporary: resolved.temporary },
        card: {
          id: resolved.card.id,
          name: resolved.card.name,
          version: resolved.card.version,
          personaPromptChars: resolved.card.personaPrompt.length,
          updatedAt: resolved.card.updatedAt,
        },
        chatModel: resolved.slot.chatModel ?? null,
        ttsBinding: ttsBindingOf(resolved.slot) ?? null,
      }, echo)
    }

    // GET /pet/v1/sessions/{id}/messages —— 倒序游标分页（probe 同款投影）
    const messagesId = matchMessagesPath(normalized)
    if (req.method === 'GET' && messagesId) {
      const sq = await sessionQueryOf(ctx)
      if (!sq) return sendError(res, 503, 'session-query-unavailable', 'sessionQuery 服务不可用')
      const beforeRaw = query.get('before')
      let before: number | undefined
      if (beforeRaw != null && beforeRaw !== '') {
        const n = Number(beforeRaw)
        if (!Number.isSafeInteger(n) || n < 0) return sendError(res, 400, 'invalid-before', 'before 必须是非负整数 seq')
        before = n
      }
      const limitRaw = Number(query.get('limit') ?? 50)
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 200) : 50
      try {
        const snapshot = await withTimeout(sq.readSurface(messagesId), 'readSurface') as {
          session?: { cwd?: string; createdAt?: number }
          capturedThroughSeq?: number | null
          events?: unknown[]
        }
        // R26：滤掉主动唤醒的指令行——它不是桌宠主人说的话，不该出现在聊天窗历史里（她的回复照常显示）
        const paged = paginateMessages(filterProactiveEvents(snapshot.events ?? []), { before, limit })
        return sendJson(res, 200, {
          ok: true,
          session: { id: messagesId, cwd: snapshot.session?.cwd ?? null, createdAt: snapshot.session?.createdAt ?? null },
          capturedThroughSeq: snapshot.capturedThroughSeq ?? null,
          ...paged,
        }, echo)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/not found|SESSION_QUERY_SESSION_NOT_FOUND/i.test(message)) return sendError(res, 404, 'session-not-found', message)
        return sendError(res, 500, 'read-failed', message)
      }
    }

    // POST /pet/v1/sessions/{id}/attachments —— 附件上传（M3.1，设计稿 §5 修订行）。
    // JSON+base64（桌宠自有客户端，无需 multipart）：{kind:'image'|'file', data, name?}
    // → ctx.attachments.saveImage/saveFile（sha256 内容寻址，事实 38）→ 返回宿主 ref
    // 原样（调用方回传到下一条 POST messages 的 attachments 字段直通 prompt）。
    const attachmentsId = matchAttachmentsPath(normalized)
    if (req.method === 'POST' && attachmentsId) {
      let body: unknown
      try {
        // base64 膨胀 4/3 + JSON 壳：readBody 上限放宽到字节上限的 2 倍
        body = JSON.parse((await readBody(req, MAX_ATTACHMENT_BYTES * 2)) || '{}')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/exceed|too large|limit/i.test(message)) {
          return sendError(res, 413, 'attachment-too-large', message)
        }
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const checked = validateAttachmentUpload(body)
      if (!checked.ok) return sendError(res, 400, checked.code, checked.message)

      // 与 POST messages 同口径：映射外会话 404；档被解绑 409（D22）
      const entry = entryOfSessionFromStore(attachmentsId, deps.store)
      if (!entry) return sendError(res, 404, 'session-not-found', `会话不在 pet 映射中：${attachmentsId}`)
      const resolved = resolveEntry(entry, deps.store.get())
      if (!resolved.ok) return sendError(res, 409, resolved.code, resolved.message)

      const store = getService(ctx, 'attachments') as AttachmentsServiceLike | undefined
      if (!store?.saveImage || !store?.saveFile) {
        return sendError(res, 503, 'attachment-store-unavailable', 'ctx.attachments 服务不可用（宿主版本或注入缺失）')
      }
      try {
        if (checked.kind === 'image') {
          // 客户端自报 mediaType 不采信：按魔数嗅探（事实 38：宿主会按字节复检）
          const mediaType = sniffImageMediaType(checked.data)
          if (!mediaType) {
            return sendError(res, 400, 'unsupported-image-type', '图片类型不支持（仅 png/jpeg/webp/gif）')
          }
          const ref = await withTimeout(store.saveImage({ data: checked.data, mediaType, name: checked.name }), 'saveImage')
          return sendJson(res, 201, { ok: true, kind: 'image', attachment: ref }, echo)
        }
        const ref = await withTimeout(store.saveFile({ data: checked.data, name: checked.name }), 'saveFile')
        return sendJson(res, 201, { ok: true, kind: 'file', attachment: ref }, echo)
      } catch (error) {
        return sendError(res, 500, 'attachment-save-failed', error instanceof Error ? error.message : String(error))
      }
    }

    // GET /pet/v1/client/{file} —— 浏览器半的纯 JS 资产（M3.4 wav / D59 朗读）。
    // 客户端 bundle 是 /plugins/??… 虚拟路径，相对 import 解析不到包内文件，
    // 故由插件 host 以固定路径提供（白名单，无用户输入、无目录遍历面；非敏感代码）。
    if (req.method === 'GET' && normalized.startsWith('/pet/v1/client/')) {
      const file = normalized.slice('/pet/v1/client/'.length)
      const CLIENT_ASSETS: readonly string[] = ['wav.mjs', 'speech-text.mjs', 'webtts.mjs']
      if (!CLIENT_ASSETS.includes(file)) {
        return sendError(res, 404, 'client-asset-missing', `未知客户端资产：${file}`)
      }
      try {
        const { readFile } = await import('node:fs/promises')
        const assetUrl = new URL(`../client/${file}`, import.meta.url)
        const body = await readFile(assetUrl)
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'content-length': String(body.byteLength),
          'cache-control': 'no-cache',
        })
        res.end(body)
      } catch (error) {
        return sendError(res, 500, 'client-asset-missing', error instanceof Error ? error.message : String(error))
      }
      return
    }

    // GET /pet/v1/qq/status —— QQ 组件运行状态（M5/D60）：连接/计数/闸门窗口。
    // 组件未启用（row 未挂载）→ 显式 404，不静默（与 pet 组件同口径）。
    if (req.method === 'GET' && normalized === '/pet/v1/qq/status') {
      const qq = getQqService()
      if (!qq) return sendError(res, 404, 'qq-component-disabled', 'QQ 组件未启用（插件页「包含的组件」里开启 qq）')
      return sendJson(res, 200, { ok: true, ...qq.status() }, echo)
    }

    // ── 2026-12-18 官方 Bot「扫码连接」（QQ 开放平台第三方 Agent 扫码 SDK）──────
    // 设置页点「生成二维码」→ start 起一轮扫码会话（手机 QQ 扫码授权）→ 客户端轮询
    // status 拿二维码图片与结果（成功 = AppID/AppSecret，由设置页填进草稿再保存）。
    // 走管理面鉴权（admin token / 宿主 cookie），与其它 /pet/v1/admin/* 同门。
    if (normalized === '/pet/v1/admin/qq/qr/start' && req.method === 'POST') {
      const session = await qrManager.start()
      return sendJson(res, 200, { ok: true, session, time: Date.now() }, echo)
    }
    if (req.method === 'GET' && normalized === '/pet/v1/admin/qq/qr/status') {
      const session = qrManager.status(query.get('id') || undefined)
      return sendJson(res, 200, { ok: true, session, time: Date.now() }, echo)
    }
    if (normalized === '/pet/v1/admin/qq/qr/cancel' && req.method === 'POST') {
      const session = qrManager.cancel()
      return sendJson(res, 200, { ok: true, session, time: Date.now() }, echo)
    }

    // GET /pet/v1/live/status —— 直播组件运行状态（M6 前置/D66）：B 站连接/在线门/
    // 计数/弹幕窗口/最近回复。组件未启用 → 显式 404（与 qq 同口径）。
    if (req.method === 'GET' && normalized === '/pet/v1/live/status') {
      const live = getLiveService()
      if (!live) return sendError(res, 404, 'live-component-disabled', '直播组件未启用（插件页「包含的组件」里开启 bilibili）')
      return sendJson(res, 200, { ok: true, ...live.status() }, echo)
    }
    // POST /pet/v1/live/bridge —— D76 浏览器接力：直播间页面（同站，不受指纹风控）
    // 取得的 danmu.info {roomId, token, host_list} 喂给直播客户端，绕开服务端
    // getDanmuInfo -352。形状/房号校验在 service（拒绝原因显式回 400）。
    if (req.method === 'POST' && normalized === '/pet/v1/live/bridge') {
      const live = getLiveService()
      if (!live) return sendError(res, 404, 'live-component-disabled', '直播组件未启用（插件页「包含的组件」里开启 bilibili）')
      let body: { roomId?: unknown; token?: unknown; host_list?: unknown; hosts?: unknown }
      try {
        body = JSON.parse((await readBody(req, 64_000)) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const rejected = live.bridgeDanmuInfo(body)
      if (rejected) return sendError(res, 400, 'bridge-rejected', rejected)
      return sendJson(res, 200, { ok: true, ...live.status().connection }, echo)
    }

    // GET /pet/v1/douyin/status —— 抖音直播组件运行状态（2026-12-22）：连接/在线门/
    // 计数/在线人数·点赞/弹幕窗口/最近回复。组件未启用 → 显式 404（与 bilibili 同口径）。
    if (req.method === 'GET' && normalized === '/pet/v1/douyin/status') {
      const douyin = getDouyinLiveService()
      if (!douyin) return sendError(res, 404, 'douyin-component-disabled', '抖音直播组件未启用（插件页「包含的组件」里开启 douyin）')
      return sendJson(res, 200, { ok: true, ...douyin.status() }, echo)
    }

    // GET /pet/v1/stt/local —— 本地 FunASR 模型状态（2026-11-26，D46）：
    // installed / bytes / missing / downloading{进度}。未装不算错误：链会降级到云端环。
    if (req.method === 'GET' && normalized === '/pet/v1/stt/local') {
      return sendJson(res, 200, { ok: true, protocol: LOCAL_STT_PROTOCOL, model: SENSEVOICE_ID, ...modelStatus() }, echo)
    }
    // POST /pet/v1/stt/local/download —— 拉取模型（幂等，单飞）：立刻 202，进度轮询上面的 GET
    if (req.method === 'POST' && normalized === '/pet/v1/stt/local/download') {
      downloadModel().catch((error) => {
        deps.log?.(`[pet-suite] 本地识别模型下载失败：${error instanceof Error ? error.message : String(error)}`)
      })
      return sendJson(res, 202, { ok: true, started: true, model: SENSEVOICE_ID, ...modelStatus() }, echo)
    }

    // POST /pet/v1/stt —— 纯转写（M3.3，D25）：{audio:<base64 wav>, session_id?}
    // → SttProvider 链 → {text}；不入会话（Web 语音按钮 + 调试面）。
    // session_id 给了且映射到档时按该档的 D22 stt 闸门计（D25「按钮所在会话属哪个
    // 档，即按该档开关/频次计」）；没给 = 纯调试调用，不占档频次。
    if (req.method === 'POST' && normalized === '/pet/v1/stt') {
      let body: { audio?: unknown; session_id?: unknown; entry?: unknown }
      try {
        body = JSON.parse((await readBody(req, MAX_STT_BYTES * 2)) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      if (typeof body.audio !== 'string' || !body.audio) {
        return sendError(res, 400, 'invalid-audio', 'audio 必须是非空 base64 WAV')
      }
      const decoded = Buffer.from(body.audio, 'base64')
      if (decoded.length === 0 || decoded.length > MAX_STT_BYTES) {
        return sendError(res, 413, 'audio-too-large', `音频超过上限 ${MAX_STT_BYTES} 字节`)
      }
      const info = parseWavHeader(new Uint8Array(decoded))
      if (!info) return sendError(res, 400, 'invalid-audio', 'audio 不是合法 WAV（桌宠录音直进 16k 单声道）')
      if (cfg.sttChain.length === 0) {
        // 未配置 = 用户可修复的配置态，与供应商失败（502）分开报（红线 7）
        return sendError(res, 503, 'stt-unavailable', `STT 未配置：设置页里配置至少一个识别供应商（${STT_FORM_HINT}）`)
      }
      // D25：会话所属档的 D22 闸门（给了归属且能映射到档时才判；会话不在映射里时
      // 退到请求给的入口，与 /pet/v1/tts 同一口径——speechScopeOf）
      let gatedSlot: string | null = null
      const sttScope = speechSlotOf(body, deps)
      if (sttScope.slotId) {
        const slotId = sttScope.slotId
        if (deps.sttGate) {
          const gate = deps.sttGate(slotId)
          if (!gate.allowed) return sendError(res, 403, 'stt-disabled', gate.reason ?? '当前档未开放语音识别（D22）')
        }
        gatedSlot = slotId
      }
      // 映射不到（历史会话/未绑定入口）= 不加闸门也不报错：纯转写本身不写记忆
      const chain = new SttChain(cfg.sttChain)
      try {
        const result = await withTimeout(chain.transcribe({ bytes: new Uint8Array(decoded), format: 'wav', sampleRate: info.sampleRate }), 'stt')
        if (gatedSlot) deps.sttCommit?.(gatedSlot)
        return sendJson(res, 200, { ok: true, text: result.text }, echo)
      } catch (error) {
        return sendError(res, 502, 'stt-failed', error instanceof Error ? error.message : String(error))
      }
    }

    // POST /pet/v1/tts —— 语音合成（M4，设计稿 §11.1 / D20 / D22）：
    // {text, voice?, speed?, session_id? | entry?} → 合成/命中缓存 → {url, cached, ms, ring}。
    // 配置全在 core 的 ttsChain（D74 tts row 退役，红线 8）；给了归属（session_id 或 entry）
    // 且映射到档时按该档的 D22 tts 闸门与频次计（与 /stt 同一口径）。
    // 括号里的动作不念（2026-12-21）：服务端先剥再合成。请求头 x-pet-strips-actions: 1 表示
    // 调用方已在客户端剥过（桌宠 4.4.72 / Web 朗读）——这种请求整句都是括号 = 没有可念的话，
    // 回 422 tts-nothing-to-speak；不带头的旧桌宠（< 4.4.72）按原文合成（过渡口径：它把回错
    // 当普通失败、退本地引擎把动作念出来还冒泡报错）。
    if (req.method === 'POST' && normalized === '/pet/v1/tts') {
      const tts = getTtsService()
      if (!tts) {
        return sendError(res, 503, 'tts-unavailable', '语音合成不可用（tts 已随 core 常驻，无需组件开关）——请在「设置 → 鲸鱼娘 → 聊天配置 → 语音合成」配置供应商链')
      }
      let body: { text?: unknown; voice?: unknown; speed?: unknown; session_id?: unknown; entry?: unknown }
      try {
        body = JSON.parse((await readBody(req, 64_000)) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const text = typeof body.text === 'string' ? body.text : ''
      if (!text.trim()) return sendError(res, 400, 'invalid-text', 'text 必须是非空字符串')
      // 归属 → 档（R24 追加：只要发声都按所属档的 TTS 链）。有对话的带 session_id；没有
      // 会话的（报时 / 提醒 / 只知道入口的回复）带 entry = 按这个入口**当前绑定的档**，
      // 入口没聊过也一样。两个都给时会话优先，会话不在映射里退到入口（speechScopeOf）；
        // 都映射不到档 = 未绑档口径（合成链首），不报错、留痕里写明。
      const scope = speechSlotOf(body, deps)
      try {
        const result = await tts.synthesize({
          text,
          ...(typeof body.voice === 'string' && body.voice ? { voice: body.voice } : {}),
          ...(typeof body.speed === 'number' ? { speed: body.speed } : {}),
          ...(scope.slotId ? { slotId: scope.slotId } : {}),
          scope: scope.note,
          ...(req.headers['x-pet-strips-actions'] === '1' ? {} : { lenientNothingToSpeak: true }),
        })
        return sendJson(res, 200, {
          ok: true,
          url: `/pet/v1/tts/${result.key}.mp3`,
          key: result.key,
          cached: result.cached,
          ms: result.ms,
          ring: result.ring,
          // 实际出声的环在设置里的名字：桌宠据此记「这句是谁念的」（音色对账）。
          ringName: result.ringName,
        }, echo)
      } catch (error) {
        // 档关了语音生成 / 额度用完：是用户自己的设置，不是合成失败——403 与 STT 同口径，
        // 调用方（桌宠）据此只出文字、不退本地引擎。
        if (error instanceof TtsGateError) {
          return sendError(res, 403, error.code, error.message)
        }
        // 整句都是括号里的动作、没有可念的话：不是合成失败（别混进 502，那是「退本地引擎」的信号）。
        if (error instanceof TtsNothingToSpeakError) {
          return sendError(res, 422, 'tts-nothing-to-speak', error.message)
        }
        return sendError(res, 502, 'tts-failed', error instanceof Error ? error.message : String(error))
      }
    }

    // GET /pet/v1/tts/{key}.mp3 —— 合成音频（内容哈希键；命中即回，ETag = 键）
    const ttsAudio = /^\/pet\/v1\/tts\/([0-9a-f]{8,64})\.mp3$/.exec(normalized)
    if (req.method === 'GET' && ttsAudio) {
      const tts = getTtsService()
      if (!tts) {
        return sendError(res, 503, 'tts-unavailable', '语音合成不可用（tts 已随 core 常驻，无需组件开关）——请在「设置 → 鲸鱼娘 → 聊天配置 → 语音合成」配置供应商链')
      }
      const bytes = tts.cached(ttsAudio[1]!)
      if (!bytes) return sendError(res, 404, 'tts-cache-miss', '音频不在缓存里（重新 POST /pet/v1/tts 生成）')
      res.writeHead(200, {
        'content-type': 'audio/mpeg',
        'content-length': String(bytes.byteLength),
        etag: `"${ttsAudio[1]}"`,
        'cache-control': 'public, max-age=86400',
        ...(echo ?? {}),
      })
      res.end(Buffer.from(bytes))
      return
    }

    // POST /pet/v1/sessions/{id}/voice —— 语音输入（M3.3，D17）：STT → 转写作为
    // 用户消息（可选截图同条进视觉路由）→ SSE 同 messages；STT 失败显式报错不入
    // 会话（红线 7）；D22 频次闸门按入口所属档计（stt capability）。
    // 2026-12-19：没录到语音的「截图并发送」只发截图——audio 可省，只要 screenshot 非空
    // （跳过 STT 与档的 STT 闸门/计次，按图提问走视觉模型）。
    const voiceId = matchVoicePath(normalized)
    if (req.method === 'POST' && voiceId) {
      let body: { audio?: unknown; screenshot?: unknown; client_msg_id?: unknown }
      try {
        body = JSON.parse((await readBody(req, MAX_STT_BYTES * 2 + MAX_ATTACHMENT_BYTES)) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const hasAudio = typeof body.audio === 'string' && body.audio.length > 0
      const hasScreenshot = typeof body.screenshot === 'string' && body.screenshot.length > 0
      if (!hasAudio && !hasScreenshot) {
        return sendError(res, 400, 'invalid-audio', 'audio 必须是非空 base64 WAV（或提供 screenshot 只发截图）')
      }
      let decoded: Buffer | null = null
      let info: ReturnType<typeof parseWavHeader> = null
      if (hasAudio) {
        decoded = Buffer.from(body.audio as string, 'base64')
        if (decoded.length === 0 || decoded.length > MAX_STT_BYTES) {
          return sendError(res, 413, 'audio-too-large', `音频超过上限 ${MAX_STT_BYTES} 字节`)
        }
        info = parseWavHeader(new Uint8Array(decoded))
        if (!info) return sendError(res, 400, 'invalid-audio', 'audio 不是合法 WAV（桌宠录音直进 16k 单声道）')
        if (cfg.sttChain.length === 0) {
          return sendError(res, 503, 'stt-unavailable', `STT 未配置：设置页里配置至少一个识别供应商（${STT_FORM_HINT}）`)
        }
      }

      const entry = entryOfSessionFromStore(voiceId, deps.store)
      if (!entry) return sendError(res, 404, 'session-not-found', `会话不在 pet 映射中：${voiceId}`)
      const resolved = resolveEntry(entry, deps.store.get())
      if (!resolved.ok) return sendError(res, 409, resolved.code, resolved.message)
      if (hasAudio && deps.sttGate) {
        const gate = deps.sttGate(resolved.slot.id)
        if (!gate.allowed) return sendError(res, 403, 'stt-disabled', gate.reason ?? '当前档未开放语音识别（D22）')
      }

      let transcript = ''
      if (hasAudio && decoded && info) {
        const chain = new SttChain(cfg.sttChain)
        try {
          const result = await withTimeout(chain.transcribe({ bytes: new Uint8Array(decoded), format: 'wav', sampleRate: info.sampleRate }), 'stt')
          transcript = result.text
        } catch (error) {
          return sendError(res, 502, 'stt-failed', error instanceof Error ? error.message : String(error))
        }
        if (!transcript.trim()) {
          return sendError(res, 422, 'stt-empty', '未识别到语音内容，请再试一次')
        }
      }

      // 可选截图：同条消息进视觉路由（D17「截图并发送」；M3.1 附件协议复用）
      const refBlocks: AttachmentRefBlock[] = []
      if (hasScreenshot) {
        const shotBuffer = Buffer.from(body.screenshot as string, 'base64')
        const mediaType = sniffImageMediaType(new Uint8Array(shotBuffer))
        if (!mediaType) return sendError(res, 400, 'unsupported-image-type', 'screenshot 仅支持 png/jpeg/webp/gif')
        const store = getService(ctx, 'attachments') as AttachmentsServiceLike | undefined
        if (!store?.saveImage) return sendError(res, 503, 'attachment-store-unavailable', 'ctx.attachments 服务不可用')
        try {
          const ref = await withTimeout(store.saveImage({ data: new Uint8Array(shotBuffer), mediaType, name: 'screenshot.png' }), 'saveImage')
          const refs = validateAttachmentRefs([{ kind: 'image', attachment: ref }])
          if (refs.ok) refBlocks.push(...refs.refs)
        } catch (error) {
          return sendError(res, 502, 'attachment-save-failed', error instanceof Error ? error.message : String(error))
        }
      }

      const sc = ctx.sessionController
      if (!sc?.prompt) {
        return sendError(res, 503, 'session-controller-unavailable', 'sessionController.prompt 服务不可用（宿主版本或注入缺失）')
      }
      const clientMsgId = typeof body.client_msg_id === 'string' && body.client_msg_id ? body.client_msg_id : randomUUID()
      const requestId = requestIdOf(clientMsgId)
      const duplicateBody = { ok: true, duplicate: true, sessionId: voiceId, clientMsgId }
      if (deps.chat.hasSeen(voiceId, clientMsgId)) return sendJson(res, 200, duplicateBody, echo)
      try {
        const sq = await sessionQueryOf(ctx)
        if (sq) {
          const snapshot = await withTimeout(sq.readSurface(voiceId), 'readSurface') as { events?: unknown[] }
          if (hasRequestMarker(snapshot.events ?? [], requestId)) {
            deps.chat.markSeen(voiceId, clientMsgId)
            return sendJson(res, 200, duplicateBody, echo)
          }
        }
      } catch (error) {
        ctx.logger?.warn?.(`[pet-suite] 语音幂等兜底扫描失败（不阻塞发送）: ${error instanceof Error ? error.message : String(error)}`)
      }
      deps.chat.markSeen(voiceId, clientMsgId)

      // D151：截图并发送（带 refBlocks）→ 视觉模型；纯语音 → 聊天模型。
      const targetModel = modelForPrompt({
        entry,
        hasImages: refBlocks.some((r) => r.type === 'image'),
        visionModel: cfg.visionModel,
        slotChatModel: resolved.slot.chatModel,
        chainDefault: cfg.chatChain[0],
      })
      if (targetModel && sc.selectModel) {
        try {
          await withTimeout(sc.selectModel({ sessionId: voiceId, provider: targetModel.provider, model: targetModel.model }), 'selectModel')
        } catch (error) {
          ctx.logger?.warn?.(`[pet-suite] 会话模型切换失败（沿用当前模型）：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      const sub = deps.chat.subscribe(voiceId, requestId, (m) => ctx.logger?.info?.(m))
      try {
        await withTimeout(sc.prompt({
          requestId,
          sessionId: voiceId,
          mode: 'queue',
          // 纯截图（无语音）给一句中性占位文本：模型需要可回应的文本块（同 QQ 纯图消息口径）。
          content: buildPromptContent(transcript.trim() ? transcript : '请看这张截图。', refBlocks),
        }, AbortSignal.timeout(QUERY_TIMEOUT_MS)), 'prompt')
      } catch (error) {
        sub.dispose()
        return sendError(res, 500, 'prompt-failed', error instanceof Error ? error.message : String(error))
      }
      if (hasAudio) deps.sttCommit?.(resolved.slot.id)
      sub.attach(res) // SSE 头 + attach 前缓冲冲刷；done/error/客户端断开均显式收尾
      return
    }

    // POST /pet/v1/sessions/{id}/messages —— 发消息 → SSE 流式返回（M2.2，设计稿 §5）。
    // 事件：token（text-delta）/ tool（call|result）/ done（turn/end）/ error（基础设施失败）。
    // 幂等：client_msg_id 内存表 + 会话日志兜底扫描（requestId = pet-<client_msg_id>），
    // 重复 → 200 JSON {duplicate:true}（不重复 prompt）。M3.1 增 attachments 引用块。
    if (req.method === 'POST' && messagesId) {
      const sessionId = messagesId
      let body: unknown
      try {
        body = JSON.parse((await readBody(req)) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const checked = validateMessageBody(body)
      if (!checked.ok) return sendError(res, 400, checked.code, checked.message)
      const refs = validateAttachmentRefs((body as { attachments?: unknown }).attachments)
      if (!refs.ok) return sendError(res, 400, refs.code, refs.message)

      // pet 托管的会话才可发（映射外会话 → 404）；档被解绑 → 409（D22 语义延续）
      const entry = entryOfSessionFromStore(sessionId, deps.store)
      if (!entry) return sendError(res, 404, 'session-not-found', `会话不在 pet 映射中：${sessionId}`)
      const resolved = resolveEntry(entry, deps.store.get())
      if (!resolved.ok) return sendError(res, 409, resolved.code, resolved.message)

      const requestId = requestIdOf(checked.clientMsgId)
      const duplicateBody = { ok: true, duplicate: true, sessionId, clientMsgId: checked.clientMsgId }
      if (deps.chat.hasSeen(sessionId, checked.clientMsgId)) {
        return sendJson(res, 200, duplicateBody, echo)
      }
      try {
        const sq = await sessionQueryOf(ctx)
        if (sq) {
          const snapshot = await withTimeout(sq.readSurface(sessionId), 'readSurface') as { events?: unknown[] }
          if (hasRequestMarker(snapshot.events ?? [], requestId)) {
            deps.chat.markSeen(sessionId, checked.clientMsgId)
            return sendJson(res, 200, duplicateBody, echo)
          }
        }
      } catch (error) {
        // 红线 7：兜底扫描失败不静默 —— 记日志后继续（内存表仍兜住同进程重试）
        ctx.logger?.warn?.(`[pet-suite] 幂等兜底扫描失败（不阻塞发送）: ${error instanceof Error ? error.message : String(error)}`)
      }
      deps.chat.markSeen(sessionId, checked.clientMsgId)

      const sc = ctx.sessionController
      if (!sc?.prompt) {
        return sendError(res, 503, 'session-controller-unavailable', 'sessionController.prompt 服务不可用（宿主版本或注入缺失）')
      }
      // D151：带图 → 视觉模型；纯文本 → 聊天模型。逐条落，避免视觉模型残留到下一轮。
      const cfg = deps.config()
      const targetModel = modelForPrompt({
        entry,
        hasImages: refs.refs.some((r) => r.type === 'image'),
        visionModel: cfg.visionModel,
        slotChatModel: resolved.slot.chatModel,
        chainDefault: cfg.chatChain[0],
      })
      if (targetModel && sc.selectModel) {
        try {
          await withTimeout(sc.selectModel({ sessionId, provider: targetModel.provider, model: targetModel.model }), 'selectModel')
        } catch (error) {
          ctx.logger?.warn?.(`[pet-suite] 会话模型切换失败（沿用当前模型）：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      const sub = deps.chat.subscribe(sessionId, requestId, (m) => ctx.logger?.info?.(m))
      try {
        // prompt = 入队回执（inbox accept 即返回）；token/tool/done 经全局监听 → hub → SSE。
        // 宿主 @Remote prompt(request, signal) 首行 signal.throwIfAborted() —— signal 必传
        //（duet 同款传 hostAbort.signal；这里用超时 signal，配合 withTimeout 双保险）。
        await withTimeout(sc.prompt({
          requestId,
          sessionId,
          mode: 'queue',
          content: buildPromptContent(checked.text, refs.refs),
        }, AbortSignal.timeout(QUERY_TIMEOUT_MS)), 'prompt')
      } catch (error) {
        sub.dispose()
        return sendError(res, 500, 'prompt-failed', error instanceof Error ? error.message : String(error))
      }
      sub.attach(res) // SSE 头 + attach 前缓冲冲刷；done/error/客户端断开均显式收尾
      return
    }

    // GET /pet/v1/sessions —— pet 会话总览（按映射；非全库列表）
    if (req.method === 'GET' && normalized === '/pet/v1/sessions') {
      const data = deps.store.get()
      const map = data.sessionMap
      const rows = Object.entries(map).map(([key, rec]) => {
        const [entry, slotId] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)]
        const slotName = data.slots[slotId]?.name ?? slotId
        return {
          entry,
          slotId,
          // D109：档名独立返回，桌宠侧按档分组不再依赖标题格式
          slotName,
          sessionId: rec.sessionId,
          createdAt: rec.createdAt,
          cardId: rec.cardId,
          // D80：旧记录没存标题时按规范标题现算（与 DSH 里创建时写入的同一串）
          title: rec.title ?? sessionTitleFor(entry as EntryId, slotName),
        }
      })
      return sendJson(res, 200, { ok: true, count: rows.length, sessions: rows }, echo)
    }

    // GET /pet/v1/debug/tts-trace —— 诊断（2026-12-19「偶现音色与设定不一致」）：最近
    // 60 次合成「这句是谁念的、重试了几次、为什么没出声」。ctx.logger 对 boot.log 不可见
    // （DEVELOPMENT §8 M1-6），重试 / 冷却跳过只能从这里看。
    if (req.method === 'GET' && normalized === '/pet/v1/debug/tts-trace') {
      const tts = getTtsService()
      return sendJson(res, 200, {
        ok: true,
        trace: tts?.trace() ?? [],
        retry: {
          firstAttemptTimeoutMs: TTS_FIRST_ATTEMPT_TIMEOUT_MS,
          retryTimeoutMs: TTS_RETRY_TIMEOUT_MS,
          retries: TTS_RETRIES,
          totalBudgetMs: TTS_TIMEOUT_MS,
        },
        cooldown: {
          slowFailureMs: TTS_RING_RETRY_MS,
          fastFailureMs: TTS_RING_RETRY_FAST_MS,
          slowFailureThresholdMs: TTS_SLOW_FAIL_MS,
        },
      }, echo)
    }

    // GET /pet/v1/debug/bindings —— 诊断：per-agent 绑定状态（M1 验收观测面；
    // M2.2 增 appliedToolAllow：红线 5 白名单实际生效面）
    if (req.method === 'GET' && normalized === '/pet/v1/debug/bindings') {
      return sendJson(res, 200, {
        ok: true,
        appliedSessionIds: appliedSessionIds(),
        appliedToolAllow: appliedToolAllow(),
        sessionMapKeys: Object.keys(deps.store.get().sessionMap),
      }, echo)
    }

    // POST /pet/v1/debug/model {entry, provider, model, reasoningEffort?} ——
    // 诊断：写档级聊天模型绑定（D20 机制验收用；正式配置面 = 设置页，M1.5）
    if (req.method === 'POST' && normalized === '/pet/v1/debug/model') {
      let body: { entry?: string; provider?: string; model?: string; reasoningEffort?: string }
      try {
        body = JSON.parse(await readBody(req) || '{}')
      } catch {
        return sendError(res, 400, 'bad-request', '请求体不是合法 JSON')
      }
      const entry = body.entry as EntryId | undefined
      if (!entry || !body.provider || !body.model) {
        return sendError(res, 400, 'missing-fields', '需要 entry / provider / model')
      }
      const effort = body.reasoningEffort && ['default', 'low', 'medium', 'high'].includes(body.reasoningEffort)
        ? body.reasoningEffort as 'default' | 'low' | 'medium' | 'high'
        : undefined
      const resolved = resolveEntry(entry, deps.store.get())
      if (!resolved.ok) return sendError(res, 409, resolved.code, resolved.message)
      const outcome = deps.slots.setChatModel(resolved.slot.id, { provider: body.provider, model: body.model, ...(effort ? { reasoningEffort: effort } : {}) })
      return sendJson(res, outcome.ok ? 200 : 409, { ok: outcome.ok, ...(outcome.ok ? {} : { error: outcome.error ?? '绑定失败' }) }, echo)
    }

    return sendError(res, 404, 'not-found', `unknown pet path ${normalized}`)
  }

  return ctx.effect(() => {
    const dispose = webServer.register({
      kind: 'prefix',
      path: '/pet/v1',
      // R24 追加（DSH 0.3.0 兼容）：0.3.0 的 auth 缺省是 required，桌宠的 Bearer
      // 会在路由层被挡（见 authPolicyFor）。0.2.2 忽略这个字段，行为不变。
      auth: authPolicyFor,
      handler: (req, res, peer) => {
        dispatch(req, res, peer).catch((error) => {
          ctx.logger?.error?.(`[pet-suite] api handler failed: ${error?.stack ?? error}`)
          if (!res.headersSent) sendError(res, 500, 'internal-error', error instanceof Error ? error.message : String(error))
          else res.destroy()
        })
      },
    })
    ctx.logger?.info?.('[pet-suite] /pet/v1 API 已注册（core row M1）')
    return () => {
      qrManager.dispose()
      dispose()
    }
  }, 'dsh-pet-suite: /pet/v1 API')
}

async function readBody(req: import('node:http').IncomingMessage, maxBytes = 1_000_000): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += (chunk as Buffer).length
    if (total > maxBytes) throw new Error('body too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

