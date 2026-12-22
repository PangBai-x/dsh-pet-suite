/**
 * QQ 官方 Bot 传输（M5 收尾刀 / D70）：开放平台 v2 ws 事件 + REST 发送。
 *
 * 设计依据：设计稿 §12.1 传输 A + D70 实现小节（API 事实全档）；与 OneBot
 * 传输（qq-onebot.ts）并存，上层管线共用（qq.ts 按 msg.source 路由发送）。
 *
 * - token：POST /app/getAppAccessToken（{appId, clientSecret}）→ access_token
 *   （≈7200s）；缓存 + 提前 60s 刷新（有效期内重复获取返回同值，重启安全）；
 *   业务错误 HTTP 恒 200 看 body code（红线 7 显式报错）。
 * - ws：GET /gateway/bot 拿地址（失败回落官方常量）→ op10 Hello 取心跳周期 →
 *   op2 Identify（`QQBot <token>` + intents GROUP_AND_C2C_EVENT=1<<25）→
 *   op0 READY 后启动 op1 心跳（d=最新 s）；op9/op7 → 退避重连（v1 不做 op6
 *   Resume——幂等 clientMsgId 已防重放，漏事件超被动窗本就不该回）。
 * - 事件：GROUP_AT_MESSAGE_CREATE / C2C_MESSAGE_CREATE 归一为 ParsedQqMessage
 *   （source='official'，senderId/groupId 为 openid 字符串；群消息剥 <@…> 段、
 *   atMe=true——平台只推 @ 消息，D23 atRequired 天然满足）。
 * - 发送：REST POST /v2/groups|users/{openid}/messages（msg_type=0 纯文本）；
 *   恒带 msg_id 被动回复（60min 内最多 5 次）+ per-msgId 递增 msg_seq（同
 *   msg_id+msg_seq 会被去重 40054005）；401 → 强刷 token 重试一次。
 * - 语音（D142 翻 D70 旧裁定）：收 = 附件 `content_type='voice'` 的 `asr_refer_text`
 *   （平台识别，优先）/ `voice_wav_url` / `url`（走上层 STT 链兜底）；发 = 二进制直传
 *   silk 到 `/v2/users|groups/{openid}/files`（file_type=3，≤5MB）拿 file_info →
 *   `msg_type=7` + `media.file_info` 发送。平台现已支持语音收发（2026 能力）。
 *
 * 全部网络面可注入（WebSocketImpl / fetchImpl / clock / 定时器）——单测零真网。
 */

import type { ParsedQqMessage } from './qq-gate.js'
import { type OnebotState, type WsEventLike, type WsLike } from './qq-onebot.js'

const DEFAULT_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000]
const TOKEN_REFRESH_MARGIN_MS = 60_000
const TOKEN_DEFAULT_TTL_MS = 7_200_000
const REST_TIMEOUT_MS = 10_000
const BASE_URL = 'https://api.bot.qq.com'
const GATEWAY_FALLBACK_WS = 'wss://api.bot.qq.com/websocket'
/** GROUP_AND_C2C_EVENT：群 @ 消息 + 单聊消息（开放平台 v2 intents）。 */
export const QQ_GROUP_C2C_INTENTS = 1 << 25
/** D139：后台开通「获取群内全部消息」后推的全量群事件名。官方 v2 intents 文档（2026-09
 *  版）尚未列出该事件，故事件名可配（默认社区/平台通用名 GROUP_MESSAGE_CREATE），真机
 *  抓到实际 t 字段后改配置即可，无需改代码。与 @ 消息同属 1<<25 连接，intents 不变。 */
export const QQ_GROUP_MESSAGE_EVENT = 'GROUP_MESSAGE_CREATE'
/** seq 管理器 LRU 上限（msg_id 60 分钟过期，200 条远超任何真实窗口）。 */
const SEQ_MAP_MAX = 200
/** 主动消息无 msg_id，用固定 seq key 递增（防连续主动发同一目标被 40054005 去重）。 */
const PROACTIVE_SEQ_KEY = 'proactive'

export interface OfficialTransportOptions {
  appId: string
  appSecret: string
  /** REST 基域名（默认官方 api.bot.qq.com；沙箱/测试 mock 指向用）。 */
  baseUrl?: string
  /** D139：全量群消息事件名（后台开通「获取群内全部消息」后平台推的 t 字段）。
   *  默认 GROUP_MESSAGE_CREATE；真机抓到不同名字时改这里即可。传空串 = 关闭该事件解析。 */
  groupMessageEvent?: string
  /** 官方事件归一产物（ParsedQqMessage）回调；非消息 dispatch（READY 等）不回调。 */
  onEvent: (message: ParsedQqMessage) => void
  onStateChange?: (state: OnebotState, detail?: string) => void
  log?: (message: string) => void
  WebSocketImpl?: (new (url: string, protocols?: string | string[]) => WsLike) | null
  fetchImpl?: typeof fetch | null
  backoffMs?: readonly number[]
  clock?: () => number
  setTimeoutImpl?: (cb: () => void, ms: number) => unknown
  clearTimeoutImpl?: (handle: unknown) => void
}

interface WsFrame {
  op?: unknown
  t?: unknown
  s?: unknown
  d?: unknown
}

/** 官方 dispatch 事件归一（导出供单测直驱）：非消息事件 → null。
 *  groupMessageEvent 传空串 = 不解析全量群消息事件（默认解析 GROUP_MESSAGE_CREATE）。 */
export function parseOfficialDispatch(
  t: string,
  d: unknown,
  groupMessageEvent: string = QQ_GROUP_MESSAGE_EVENT,
): ParsedQqMessage | null {
  if (!d || typeof d !== 'object') return null
  const payload = d as Record<string, unknown>
  const messageId = typeof payload.id === 'string' || typeof payload.id === 'number' ? String(payload.id) : ''
  const author = (payload.author ?? {}) as Record<string, unknown>
  // 宽容解析：author.id / user_openid / member_openid 文档不同页形状不一，全兜住。
  const senderIdRaw = author.id ?? author.user_openid ?? author.member_openid
  const senderId = senderIdRaw !== undefined && senderIdRaw !== null ? String(senderIdRaw) : null
  if (!senderId) return null
  // D116：显示名只是附注（官方事件常不带 username），身份一律看 openid。
  const senderName = typeof author.username === 'string' ? author.username.trim() : ''
  const nameField = senderName ? { senderName } : {}
  const content = String(payload.content ?? '').trim()
  // D159：官方文档（GROUP_MESSAGE_CREATE）确认 @ 的用户列表在 mentions，条目带 bot 标记；
  // 有的客户端版本把 @ 渲染成纯文本，content 正则兜不住，mentions 才是可靠信号。
  const mentions = payload.mentions
  const groupId = typeof payload.group_openid === 'string' && payload.group_openid ? payload.group_openid : null
  // D142：语音附件——平台 ASR 文本优先（耳朵用官方识别），URL 仅作 STT 兜底。
  const voiceInfo = voiceFromAttachments(payload)
  // D151：图片附件——官方 v2 MessageAttachment 的 content_type='image' / url。拿到 URL
  // 交给上层下载 + 魔数校验；真机字段形状可能不同，日志里已有原始 attachments 打点可校。
  const images = imagesFromAttachments(payload)
  if (t === 'GROUP_AT_MESSAGE_CREATE' || (groupMessageEvent !== '' && t === groupMessageEvent)) {
    if (!groupId) return null
    const isAtEvent = t === 'GROUP_AT_MESSAGE_CREATE'
    // D158/D159：真机反馈「官方群 @ 了也不回」——旧实现把所有全量群消息事件都标 observeOnly，
    // 指望平台一定另推 GROUP_AT_MESSAGE_CREATE；但有的配置/版本只把 @ 消息塞进全量事件。
    // 现在按「正文 <@…> 标记 或 mentions 里 bot=true」判：带 @ 的全量消息也走正常回复；
    // 上层做 5s 去重防双发。官方文档里 mentions 才是 @ 列表的权威字段。
    const mentionsBot = mentionsHasBot(mentions)
    const atMention = hasAtMention(content) || mentionsBot
    const observeOnly = !isAtEvent && !atMention
    return {
      kind: 'message',
      self: false,
      source: 'official',
      isGroup: true,
      messageId,
      selfId: null,
      senderId,
      ...nameField,
      groupId,
      // D142：正文为空时用平台 ASR 文本（语音消息 content 常空）。
      text: stripAtMentions(content) || voiceInfo.asr,
      atMe: isAtEvent || atMention,
      voice: voiceInfo.file,
      images,
      // D159：诊断用——状态卡展示最近一条官方群消息原文，定位「@ 没识别到」。
      rawContent: content,
      ...(observeOnly ? { observeOnly: true } : {}),
    }
  }
  if (t === 'C2C_MESSAGE_CREATE') {
    return {
      kind: 'message',
      self: false,
      source: 'official',
      isGroup: false,
      messageId,
      selfId: null,
      senderId,
      ...nameField,
      groupId: null,
      text: content || voiceInfo.asr,
      atMe: false,
      voice: voiceInfo.file,
      images,
    }
  }
  return null
}

/** D151：官方 attachments[] 里的图片 URL（content_type='image' 或图片扩展名）。 */
function imagesFromAttachments(payload: Record<string, unknown>): string[] {
  const list = payload.attachments
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const att = item as Record<string, unknown>
    const contentType = String(att.content_type ?? '').toLowerCase()
    const filename = String(att.filename ?? '')
    if (contentType !== 'image' && !contentType.startsWith('image/') && !/\.(png|jpe?g|gif|webp)$/i.test(filename)) continue
    const raw = typeof att.url === 'string' ? att.url.trim() : ''
    const url = raw.startsWith('//') ? `https:${raw}` : raw
    if (/^https?:\/\//i.test(url)) out.push(url)
  }
  return out
}

/** D142：从 attachments[] 里找语音——平台 ASR 文本优先，URL 走上层 STT 链兜底。
 *  字段依据官方 v2 MessageAttachment：content_type='voice' / asr_refer_text /
 *  voice_wav_url（平台转好的 WAV，优先）/ url（原始 SILK）。真机形状可能多形态，全兜住。 */
function voiceFromAttachments(payload: Record<string, unknown>): { asr: string; file: string | null } {
  const list = payload.attachments
  if (!Array.isArray(list)) return { asr: '', file: null }
  const asUrl = (raw: unknown): string | null => {
    const u = typeof raw === 'string' ? raw.trim() : ''
    if (/^https?:\/\//i.test(u)) return u
    if (u.startsWith('//')) return `https:${u}` // 官方文档：URL 可能省略 scheme
    return null
  }
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const att = item as Record<string, unknown>
    const contentType = String(att.content_type ?? '')
    const filename = String(att.filename ?? '')
    if (contentType !== 'voice' && !/\.(silk|wav|mp3|ogg)$/i.test(filename)) continue
    const asr = typeof att.asr_refer_text === 'string' ? att.asr_refer_text.trim() : ''
    // wav_url 是平台转好的直链，优先于原始 SILK（上层 STT 链不必解码）。
    return { asr, file: asUrl(att.voice_wav_url) ?? asUrl(att.url) }
  }
  return { asr: '', file: null }
}

/** 剥离群消息里的 @ 段（`<@!BOTID>` 形态）并压缩空白——正文进管线。 */
function stripAtMentions(content: string): string {
  return content.replace(/<@!?[A-Za-z0-9_-]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

/** 正文是否带 @机器人 段（`<@!BOTID>` / `@昵称` 兜底）——全量消息的事件附注用。 */
function hasAtMention(content: string): boolean {
  return /<@!?[A-Za-z0-9_-]+>/.test(content)
}

/** D159：官方 mentions 数组里是否含机器人（bot=true）。官方文档：全量群消息消息中 @ 的
 *  成员列表见 mentions 字段，条目 `GroupMentionsUser.bot` 标识是否机器人。content 里
 *  `<@…>` 只是渲染文本，客户端版本/输入方式不同可能不带；mentions 才是权威信号。 */
function mentionsHasBot(mentions: unknown): boolean {
  if (!Array.isArray(mentions)) return false
  return mentions.some((row) => {
    if (!row || typeof row !== 'object') return false
    const m = row as Record<string, unknown>
    return m.bot === true || m.is_bot === true
  })
}

export class OfficialTransport {
  state: OnebotState = 'disconnected'
  lastError = ''
  reconnects = 0
  lastHeartbeatAt = 0
  /** token 过期时间戳（clock 口径；0 = 尚未获取）。 */
  tokenExpiresAt = 0

  private ws: WsLike | null = null
  private stopped = false
  private reconnectTimer: unknown = null
  private heartbeatTimer: unknown = null
  private backoffIndex = 0
  private heartbeatIntervalMs = 45_000
  private latestSeq: number | null = null
  private token = ''
  private tokenPromise: Promise<string> | null = null
  private readonly seqMap = new Map<string, number>()

  constructor(private readonly opts: OfficialTransportOptions) {}

  /** 只读面：当前 appId（状态卡显示用）。 */
  get appId(): string {
    return this.opts.appId
  }

  // ── 基础设施 ───────────────────────────────────────────────────────────────

  private now(): number {
    return (this.opts.clock ?? Date.now)()
  }

  private fetchImpl(): typeof fetch {
    const injected = this.opts.fetchImpl
    if (injected !== undefined) {
      if (injected === null) throw new Error('fetchImpl 注入为 null（测试禁网）')
      return injected
    }
    const globalFetch = (globalThis as unknown as { fetch?: unknown }).fetch
    if (typeof globalFetch !== 'function') throw new Error('运行环境没有全局 fetch（需要 Node ≥18）')
    return globalFetch as typeof fetch
  }

  private wsFactory(): ((new (url: string) => WsLike) | null) {
    if (this.opts.WebSocketImpl !== undefined) return this.opts.WebSocketImpl ?? null
    const globalWs = (globalThis as unknown as { WebSocket?: unknown }).WebSocket
    return typeof globalWs === 'function' ? (globalWs as new (url: string) => WsLike) : null
  }

  private setState(state: OnebotState, detail = ''): void {
    this.state = state
    if (detail) this.lastError = detail
    this.opts.onStateChange?.(state, detail)
    if (detail) this.opts.log?.(`[pet-suite:qq] official ${state}: ${detail}`)
  }

  private log(message: string): void {
    this.opts.log?.(`[pet-suite:qq] ${message}`)
  }

  // ── token ──────────────────────────────────────────────────────────────────

  /** access_token（缓存 + 提前 60s 刷新；并发调用共享同一在途请求）。 */
  async accessToken(force = false): Promise<string> {
    if (!force && this.token && this.tokenExpiresAt - this.now() > TOKEN_REFRESH_MARGIN_MS) return this.token
    if (!this.tokenPromise) {
      this.tokenPromise = this.fetchToken().finally(() => {
        this.tokenPromise = null
      })
    }
    return await this.tokenPromise
  }

  private async fetchToken(): Promise<string> {
    const now = this.now()
    const res = await this.fetchImpl()(`${this.baseUrl()}/app/getAppAccessToken`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: this.opts.appId, clientSecret: this.opts.appSecret }),
      signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    })
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    const code = typeof body?.code === 'number' ? body.code : undefined
    const token = typeof body?.access_token === 'string' ? body.access_token : ''
    const expiresIn = Number(body?.expires_in ?? 0)
    if (!res.ok || (code !== undefined && code !== 0) || !token) {
      throw new Error(
        `获取 access_token 失败：HTTP ${res.status}${code !== undefined ? ` code=${code}` : ''} ${String(body?.message ?? '')}`.trim() +
        '（检查官方 Bot appId/appSecret 配置）',
      )
    }
    this.token = token
    this.tokenExpiresAt = now + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : TOKEN_DEFAULT_TTL_MS)
    this.log(`access_token 已获取（有效期至 ${new Date(this.tokenExpiresAt).toISOString()}）`)
    return token
  }

  // ── ws 生命周期 ────────────────────────────────────────────────────────────

  start(): void {
    if (this.stopped) return
    if (this.ws) return
    if (!this.opts.appId || !this.opts.appSecret) {
      this.setState('error', '官方 Bot 传输未配置 appId/appSecret')
      return
    }
    const factory = this.wsFactory()
    if (!factory) {
      this.setState('error', '运行环境没有 WebSocket（需要 Node ≥22 内建全局 WebSocket）')
      return
    }
    this.setState('connecting')
    void this.connect(factory)
  }

  private async connect(factory: new (url: string) => WsLike): Promise<void> {
    try {
      const token = await this.accessToken()
      const wsUrl = await this.gatewayUrl(token)
      let ws: WsLike
      try {
        ws = new factory(wsUrl)
      } catch (error) {
        this.scheduleReconnect(`ws 构造失败：${error instanceof Error ? error.message : String(error)}`)
        return
      }
      this.ws = ws
      ws.addEventListener('message', (ev: WsEventLike) => {
        const data = typeof ev.data === 'string' ? ev.data : ''
        let frame: WsFrame | null = null
        try {
          frame = JSON.parse(data) as WsFrame
        } catch {
          this.opts.log?.(`[pet-suite:qq] official 非JSON帧（忽略，前 120 字）：${data.slice(0, 120)}`)
          return
        }
        this.dispatch(frame)
      })
      ws.addEventListener('close', (ev: WsEventLike) => {
        this.ws = null
        this.stopHeartbeat()
        if (this.stopped) {
          this.setState('disconnected', ev.reason ? String(ev.reason) : '')
          return
        }
        this.scheduleReconnect(`ws 关闭（code=${String(ev.code ?? '')}）`)
      })
      ws.addEventListener('error', (ev: WsEventLike) => {
        const detail = ev.message ? String(ev.message) : 'ws 错误'
        this.lastError = detail
        this.opts.log?.(`[pet-suite:qq] official ws error: ${detail}`)
      })
    } catch (error) {
      this.scheduleReconnect(`接入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private baseUrl(): string {
    return this.opts.baseUrl ?? BASE_URL
  }

  /** D139：全量群消息事件名（空串 = 关闭解析）。 */
  private groupMessageEvent(): string {
    return this.opts.groupMessageEvent === undefined ? QQ_GROUP_MESSAGE_EVENT : this.opts.groupMessageEvent
  }

  private async gatewayUrl(token: string): Promise<string> {
    try {
      const res = await this.fetchImpl()(`${this.baseUrl()}/gateway/bot`, {
        headers: { authorization: `QQBot ${token}` },
        signal: AbortSignal.timeout(REST_TIMEOUT_MS),
      })
      const body = (await res.json().catch(() => null)) as { url?: unknown } | null
      if (res.ok && typeof body?.url === 'string' && body.url) return body.url
      this.opts.log?.(`[pet-suite:qq] /gateway/bot 响应异常（HTTP ${res.status}）——回落官方常量 ws 地址`)
    } catch (error) {
      this.opts.log?.(`[pet-suite:qq] /gateway/bot 拉取失败（${error instanceof Error ? error.message : String(error)}）——回落官方常量 ws 地址`)
    }
    return GATEWAY_FALLBACK_WS
  }

  private dispatch(frame: WsFrame): void {
    const op = typeof frame.op === 'number' ? frame.op : -1
    if (op === 10) {
      // Hello：取心跳周期（毫秒），回 Identify。
      const d = (frame.d ?? {}) as Record<string, unknown>
      const interval = Number(d.heartbeat_interval ?? 0)
      if (Number.isFinite(interval) && interval >= 1000) this.heartbeatIntervalMs = interval
      void this.identify()
      return
    }
    if (op === 11) {
      this.lastHeartbeatAt = this.now()
      return
    }
    if (op === 9) {
      // Invalid Session：拆线走退避重连（服务端随后也会 close；scheduleReconnect
      // 有 reconnectTimer 卫语句，两次触发只排一次）。立即置空 ws——重连 timer
      // 到点时 start() 不被旧连接卫语句挡住（close 事件晚到也只重入卫语句）。
      this.scheduleReconnect('Invalid Session（op9，token/intents 被拒）')
      const stale = this.ws
      this.ws = null
      try {
        stale?.close(4000, 'invalid-session')
      } catch {
        /* 已断开 */
      }
      return
    }
    if (op === 7) {
      // 服务端要求重连：close 后由 close 分支走退避重连。
      try {
        this.ws?.close(4000, 'server-reconnect')
      } catch {
        /* 已断开 */
      }
      return
    }
    if (op !== 0) return
    if (typeof frame.s === 'number') this.latestSeq = frame.s
    const t = String(frame.t ?? '')
    if (t === 'READY' || t === 'RESUMED') {
      this.backoffIndex = 0
      this.setState('connected')
      this.startHeartbeat()
      return
    }
    // D142：真机对齐用——带附件的事件打一行原始形状（截断），字段与文档不符时据此修正。
    if (frame.d && typeof frame.d === 'object') {
      const attachments = (frame.d as Record<string, unknown>).attachments
      if (Array.isArray(attachments) && attachments.length > 0) {
        this.opts.log?.(`[pet-suite:qq] official 附件事件 t=${t} attachments=${JSON.stringify(attachments).slice(0, 600)}`)
      }
    }
    const message = parseOfficialDispatch(t, frame.d, this.groupMessageEvent())
    if (message) this.opts.onEvent(message)
  }

  private async identify(): Promise<void> {
    const ws = this.ws
    if (!ws) return
    try {
      const token = await this.accessToken()
      const payload = {
        op: 2,
        d: { token: `QQBot ${token}`, intents: QQ_GROUP_C2C_INTENTS, shard: [0, 1], properties: {} },
      }
      ws.send(JSON.stringify(payload))
      this.log(`已发送 Identify（intents=${QQ_GROUP_C2C_INTENTS}，心跳 ${this.heartbeatIntervalMs}ms）`)
    } catch (error) {
      this.scheduleReconnect(`Identify 失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    const setT = this.opts.setTimeoutImpl ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
    const tick = (): void => {
      if (this.stopped || !this.ws) return
      try {
        this.ws.send(JSON.stringify({ op: 1, d: this.latestSeq }))
      } catch (error) {
        this.opts.log?.(`[pet-suite:qq] official 心跳发送失败：${error instanceof Error ? error.message : String(error)}——关闭重连`)
        try {
          this.ws.close(4000, 'heartbeat-failed')
        } catch {
          /* 已断开 */
        }
        return
      }
      this.heartbeatTimer = setT(tick, this.heartbeatIntervalMs)
    }
    this.heartbeatTimer = setT(tick, this.heartbeatIntervalMs)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer === null) return
    const clearT = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    clearT(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  stop(): void {
    this.stopped = true
    const clearT = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    if (this.reconnectTimer !== null) {
      clearT(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.stopHeartbeat()
    try {
      this.ws?.close(1000, 'plugin-stop')
    } catch {
      /* 已断开 */
    }
    this.ws = null
    this.setState('disconnected')
  }

  private scheduleReconnect(reason: string): void {
    if (this.reconnectTimer !== null) return
    this.setState('connecting', reason)
    const schedule = this.opts.backoffMs ?? DEFAULT_BACKOFF_MS
    const delay = schedule[Math.min(this.backoffIndex, schedule.length - 1)] ?? 60_000
    this.backoffIndex += 1
    this.reconnects += 1
    this.opts.log?.(`[pet-suite:qq] official ${delay}ms 后重连（第 ${this.reconnects} 次）`)
    const setT = this.opts.setTimeoutImpl ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
    this.reconnectTimer = setT(() => {
      this.reconnectTimer = null
      if (!this.stopped) this.start()
    }, delay)
  }

  // ── 发送（REST；被动回复恒带 msg_id + 递增 msg_seq） ────────────────────────

  /** target = openid（string）；签名为 string|number 与 OnebotTransport 公共面对齐。 */
  async sendPrivateText(target: number | string, text: string, opts: { msgId?: string } = {}): Promise<void> {
    await this.sendOpenApi(`/v2/users/${encodeURIComponent(String(target))}/messages`, text, opts.msgId)
  }

  async sendGroupText(target: number | string, text: string, opts: { msgId?: string } = {}): Promise<void> {
    await this.sendOpenApi(`/v2/groups/${encodeURIComponent(String(target))}/messages`, text, opts.msgId)
  }

  /** D139：主动消息（不带 msg_id；平台独立配额，需在开放平台开通「允许主动发消息」）。
   *  仅暴露接口，触发场景由上层决定；频控/配额不足时 body code≠0 → postJson 显式报错（红线 7）。
   *  与被动回复共用 per-msgId seq 机制：无 msgId 时用固定 key 递增，防连续主动消息被去重。 */
  async sendProactivePrivateText(target: number | string, text: string): Promise<void> {
    await this.sendOpenApi(`/v2/users/${encodeURIComponent(String(target))}/messages`, text)
  }

  async sendProactiveGroupText(target: number | string, text: string): Promise<void> {
    await this.sendOpenApi(`/v2/groups/${encodeURIComponent(String(target))}/messages`, text)
  }

  /** D142：语音发送（上层 TTS 出的 silk，file = `base64://<silk base64>`）。
   *  平台 v2 流程：二进制直传 `/v2/users|groups/{openid}/files`（file_type=3，≤5MB）
   *  → file_info → `msg_type=7` + `media.file_info` 发消息；被动回复带 msg_id。 */
  async sendPrivateRecord(target: number | string, file: string, opts: { msgId?: string } = {}): Promise<void> {
    await this.sendRecord(`/v2/users/${encodeURIComponent(String(target))}`, file, opts.msgId)
  }

  async sendGroupRecord(target: number | string, file: string, opts: { msgId?: string } = {}): Promise<void> {
    await this.sendRecord(`/v2/groups/${encodeURIComponent(String(target))}`, file, opts.msgId)
  }

  private async sendRecord(prefix: string, file: string, msgId?: string): Promise<void> {
    if (!file.startsWith('base64://')) throw new Error('官方语音发送只接受 base64:// silk 数据')
    const bytes = Buffer.from(file.slice('base64://'.length), 'base64')
    if (bytes.byteLength === 0) throw new Error('语音数据为空')
    if (bytes.byteLength > 5_000_000) throw new Error(`语音超过二进制直传上限 5MB（实际 ${(bytes.byteLength / 1_000_000).toFixed(2)}MB）`)
    const uploadBody: Record<string, unknown> = {
      file_type: 3, // 语音（silk）
      file_name: 'voice.silk',
      file_data: bytes.toString('base64'),
      srv_send_msg: false,
    }
    // 上传与发送都可能 401（token 失效）——各强刷一次重试（红线 7：显式报错不静默）。
    const post = async (path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
      try {
        return await this.postJson(path, body)
      } catch (error) {
        if (!(error instanceof Error) || !/HTTP 401|token/i.test(error.message)) throw error
        this.opts.log?.(`[pet-suite:qq] official 语音发送失败（${error.message}）——强刷 token 重试一次`)
        return await this.postJson(path, body, await this.accessToken(true))
      }
    }
    const uploaded = await post(`${prefix}/files`, uploadBody)
    const fileInfo = typeof uploaded.file_info === 'string' ? uploaded.file_info : ''
    if (!fileInfo) throw new Error('语音上传成功但响应缺 file_info（平台字段变更，请查日志）')
    const body: Record<string, unknown> = {
      msg_type: 7,
      media: { file_info: fileInfo },
      msg_seq: this.nextSeq(msgId ?? PROACTIVE_SEQ_KEY),
      ...(msgId ? { msg_id: msgId } : {}),
    }
    await post(`${prefix}/messages`, body)
  }

  /** seq 管理器：per msg_id 递增（首回 1；去重 40054005 = 平台强制每次递增）。 */
  nextSeq(msgId: string): number {
    const next = (this.seqMap.get(msgId) ?? 0) + 1
    this.seqMap.set(msgId, next)
    if (this.seqMap.size > SEQ_MAP_MAX) {
      const oldest = this.seqMap.keys().next().value
      if (oldest !== undefined) this.seqMap.delete(oldest)
    }
    return next
  }

  get pendingReplies(): number {
    return this.seqMap.size
  }

  private async sendOpenApi(path: string, text: string, msgId?: string): Promise<void> {
    // 被动回复按 msg_id 递增；主动消息（无 msg_id）走固定 key 递增，避免连续主动发被去重。
    const seqOf = (): number => this.nextSeq(msgId ?? PROACTIVE_SEQ_KEY)
    const body: Record<string, unknown> = {
      msg_type: 0,
      content: text,
      msg_seq: seqOf(),
      ...(msgId ? { msg_id: msgId } : {}),
    }
    try {
      await this.postJson(path, body)
    } catch (error) {
      // 401/token 失效：强刷一次重试（幂等：seq 已递增，重试发的是新 seq——若首试
      // 实际送达只是响应 401，新 seq 也不会被去重）。
      if (!(error instanceof Error) || !/HTTP 401|token/i.test(error.message)) throw error
      this.opts.log?.(`[pet-suite:qq] official 发送失败（${error.message}）——强刷 token 重试一次`)
      const fresh = await this.accessToken(true)
      const retryBody = { ...body, msg_seq: seqOf() }
      await this.postJson(path, retryBody, fresh)
    }
  }

  private async postJson(path: string, body: Record<string, unknown>, forceToken?: string): Promise<Record<string, unknown>> {
    const token = forceToken ?? (await this.accessToken())
    const res = await this.fetchImpl()(`${this.baseUrl()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `QQBot ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    })
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (res.status === 401) throw new Error(`QQ 官方发送失败：HTTP 401（token 失效）`)
    const code = typeof payload?.code === 'number' ? payload.code : undefined
    if (!res.ok) {
      throw new Error(
        `QQ 官方发送失败：HTTP ${res.status}${code !== undefined ? ` code=${code}` : ''} ${String(payload?.message ?? '')}`.trim(),
      )
    }
    if (code !== undefined && code !== 0) {
      throw new Error(`QQ 官方发送失败：code=${code} ${String(payload?.message ?? '')}`)
    }
    return payload ?? {}
  }
}
