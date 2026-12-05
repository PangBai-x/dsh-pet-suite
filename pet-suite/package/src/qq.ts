/**
 * dsh-pet-suite qq row（M5 第一刀 / D60）：OneBot 11 传输 + 文本闭环。
 *
 * 链路：OneBot ws 收消息 → parse/trust（红线 3：群内他人 <untrusted> 包裹，
 * 复用 memory.ts）→ D23 闸门（@ 触发 / 同用户冷却 / 单群窗口 / 忙线抑制，
 * 主人不受抑制入 depth-1 待办）→ 入口 resolve（D22：未绑档 = 静默丢 + 计数，
 * 零自动建档）→ sessionController.prompt 入队 → ChatHub 登记 TurnCollector
 * （非 HTTP 收集器，token 累积 / done·error·看门狗收尾）→ 回复经 ws 发回
 * （D23 ≤50 字截断；D118 起上限同时写进提示词让她照着写，截断只兜底）。生成失败
 * 显式回复错误摘要（红线 7；D118 起主人面的报错不套聊天字数钳制），绝不静默。
 *
 * 范围裁定（D60/D61）：文本闭环 + QQ 语音链（silk）——语音输入 = record 段 →
 * silk 解码 → 复用 core STT 链（D22 档级闸门同口径）→「【语音转写】」进会话；
 * 语音输出 = 回复 → TTS mp3 → ffmpeg → PCM → silk → record 段，任何一步失败
 * 显式降级补发文本（红线 7）。官方 Bot 传输、QQ 文本命令解析、channelDefaults
 * 接入生成请求留后续刀。
 *
 * 复用面：sessions/闸门/人格注入全部来自 core（persona 每轮注入在 agentbind
 * 按 entry 自动生效，本行不管）；生成链与 SSE 共用同一 ChatHub 分发与仲裁
 * （chat.ts ChatSink 非 HTTP 收集器面）。
 */

import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import z from '@deepseek-ai/schemastery'

import { ChatHub, requestIdOf, TurnCollector, type CollectorResult } from './chat.js'
import { getPetCore } from './coreregistry.js'
import { entryOfSessionFromStore, matchPetCommandText, runPetCommand, type PetDeps } from './commands.js'
import type { HostContext } from './hostservices.js'
import { SlotNotConfiguredError } from './sessionmap.js'
import { buildPromptContent, resolveEntry, resolveReplyLimit, type EntryId } from './model.js'
import { wrapUntrusted } from './memory.js'
import { personLabel } from './identity.js'
import {
  classifyTrust,
  clampReply,
  clampReplyTo,
  clipText,
  parseOnebotFrame,
  QqGate,
  type ParsedQqMessage,
} from './qq-gate.js'
import { OfficialTransport } from './qq-official.js'
import { OnebotTransport, type OnebotState } from './qq-onebot.js'
import {
  encodeWavPcm16,
  isSilk,
  MAX_VOICE_BYTES,
  mp3ToPcm16k,
  mp3ToSilk,
  resampleLinear,
  resolveFfmpeg,
  silkToSttWav,
  STT_RATE,
} from './silk.js'
import { parseWavHeader, ringApiKey, STT_FORM_HINT, SttChain } from './stt.js'
import { getTtsService } from './tts.js'

// ── 配置（红线 8：QQ 配置只在这里；全 volatile，设置页保存即热更新） ─────────

export const Config = z.object({
  onebot: z.object({
    enabled: z.boolean().default(false).description('启用 OneBot 11 传输（正向 ws 连协议端）'),
    wsUrl: z.string().default('').description('协议端 ws 地址（如 ws://127.0.0.1:3001）'),
    token: z.string().default('').description('access token（明文，可空；也可改用凭据名）'),
    tokenEnv: z.string().default('').description('token 凭据名（DSH 凭据文件 / 环境变量，如 ONEBOT_TOKEN）'),
  }).default({}),
  official: z.object({
    enabled: z.boolean().default(false).description('启用官方 Bot 传输（QQ 开放平台，v1 文本闭环，D70）'),
    appId: z.string().default('').description('开放平台 AppID'),
    appSecret: z.string().default('').description('开放平台 AppSecret（明文，可空；也可改用凭据名）'),
    secretEnv: z.string().default('').description('AppSecret 凭据名（DSH 凭据文件 / 环境变量，如 QQ_OFFICIAL_SECRET）'),
    ownerOpenids: z.array(z.string()).default([]).description('主人 openid 列表（官方传输 owner 判定；状态卡「最近 openid」复制）'),
    apiBase: z.string().default('').description('REST 基域名（留空 = 官方 api.bot.qq.com；沙箱/测试 mock 指向用）'),
  }).default({}),
  adminQqs: z.array(z.number()).default([]).description('管理员 QQ 号（owner 判定，只看号码）'),
  gate: z.object({
    requireAt: z.boolean().default(true).description('群内仅 @ 机器人触发'),
    perGroupPerMinute: z.number().default(6).description('单群每分钟回复上限（D23，出厂 6，实测定）'),
    userCooldownSec: z.number().default(60).description('同用户冷却秒数（D23：60s）'),
    // D121：字段停用——回复字数上限只在档卡设置（空 = 不限制），这里不再参与任何逻辑；
    // 保留声明只为让存量配置（profile patch 里的 gate.maxReplyChars）照常通过校验。
    maxReplyChars: z.number().default(50).description('【已停用（D121）】回复字数上限改在「档与入口」的档卡上设置，此字段不再生效，仅为兼容旧配置保留'),
    voicePerGroupPerMinute: z.number().default(3).description('单群每分钟语音转写上限（D21：防 STT 成本攻击面）'),
  }).default({}),
  outputMode: z.string().default('text').description('输出模式：text / voice / text+voice（语音失败自动补发文本）'),
  ffmpegPath: z.string().default('').description('ffmpeg 可执行文件路径（语音输出转码用；留空 = 只查 PATH）'),
  unboundNotice: z.boolean().default(false).description('主人私聊入口未绑档时是否回复提示（群内始终静默）'),
}).volatile()

export interface QqConfig {
  onebot: { enabled: boolean; wsUrl: string; token: string; tokenEnv: string }
  official: { enabled: boolean; appId: string; appSecret: string; secretEnv: string; ownerOpenids: string[]; apiBase: string }
  adminQqs: number[]
  gate: { requireAt: boolean; perGroupPerMinute: number; userCooldownSec: number; voicePerGroupPerMinute: number }
  outputMode: string
  ffmpegPath: string
  unboundNotice: boolean
}

/** volatile 字段是 `{ get() }` 引用；普通配置是原值（与 tts.ts 同口径）。 */
function readOf<T>(input: unknown): T | undefined {
  if (input !== null && typeof input === 'object' && typeof (input as { get?: unknown }).get === 'function') {
    return (input as { get: () => T }).get()
  }
  return input as T | undefined
}

export function normalizeQqConfig(raw: unknown): QqConfig {
  const source = readOf<Record<string, unknown>>(raw) ?? {}
  const onebotRaw = readOf<Record<string, unknown>>(source.onebot) ?? {}
  const officialRaw = readOf<Record<string, unknown>>(source.official) ?? {}
  const gateRaw = readOf<Record<string, unknown>>(source.gate) ?? {}
  const adminQqs: number[] = []
  const list = readOf<unknown>(source.adminQqs)
  if (Array.isArray(list)) {
    for (const item of list) {
      const n = Number(item)
      if (Number.isSafeInteger(n) && n > 0) adminQqs.push(n)
    }
  }
  const ownerOpenids: string[] = []
  const openidList = readOf<unknown>(officialRaw.ownerOpenids)
  if (Array.isArray(openidList)) {
    for (const item of openidList) {
      const s = String(item ?? '').trim()
      if (s) ownerOpenids.push(s)
    }
  }
  const num = (v: unknown, d: number, min: number, max: number): number => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d
  }
  const outputMode = ['text', 'voice', 'text+voice'].includes(String(source.outputMode)) ? String(source.outputMode) : 'text'
  return {
    onebot: {
      enabled: readOf<boolean>(onebotRaw.enabled) === true,
      wsUrl: String(readOf<unknown>(onebotRaw.wsUrl) ?? '').trim(),
      token: String(readOf<unknown>(onebotRaw.token) ?? '').trim(),
      tokenEnv: String(readOf<unknown>(onebotRaw.tokenEnv) ?? '').trim(),
    },
    official: {
      enabled: readOf<boolean>(officialRaw.enabled) === true,
      appId: String(readOf<unknown>(officialRaw.appId) ?? '').trim(),
      appSecret: String(readOf<unknown>(officialRaw.appSecret) ?? '').trim(),
      secretEnv: String(readOf<unknown>(officialRaw.secretEnv) ?? '').trim(),
      ownerOpenids,
      apiBase: String(readOf<unknown>(officialRaw.apiBase) ?? '').trim(),
    },
    adminQqs,
    gate: {
      requireAt: readOf<boolean>(gateRaw.requireAt) !== false,
      perGroupPerMinute: num(readOf<unknown>(gateRaw.perGroupPerMinute), 6, 1, 60),
      userCooldownSec: num(readOf<unknown>(gateRaw.userCooldownSec), 60, 0, 3600),
      voicePerGroupPerMinute: num(readOf<unknown>(gateRaw.voicePerGroupPerMinute), 3, 1, 60),
    },
    outputMode,
    ffmpegPath: String(readOf<unknown>(source.ffmpegPath) ?? '').trim(),
    unboundNotice: readOf<boolean>(source.unboundNotice) === true,
  }
}

/** D118：主人面通知 / 报错的宽松上限（系统提示，不套聊天钳制）；细节段另限，
 *  给「会话创建失败：」这类前缀留出位置。 */
const NOTICE_MAX_CHARS = 400
const NOTICE_DETAIL_CHARS = 300
/** D121：发给非主人（群成员 / 陌生人）的报错在档没设上限时的保护值——不向不可信来源回显
 *  大段内部错误面（红线 3）。只管报错，不管聊天回复（聊天回复未设上限 = 不限制）。 */
const NOTICE_UNTRUSTED_CHARS = 50

// ── 服务注册表（core 的 /pet/v1/qq/status 路由读这里） ──────────────────────

let service: QqService | undefined

export function setQqService(next: QqService | undefined): void {
  service = next
}

export function getQqService(): QqService | undefined {
  return service
}

// ── 服务实现 ─────────────────────────────────────────────────────────────────

export interface QqService {
  status(): QqStatus
  /** volatile 热更新（qq.ts apply 内部调）。 */
  reconfigure(cfg: QqConfig): void
  stop(): void
}

export interface QqStatus {
  enabled: boolean
  outputMode: string
  voicePending: boolean
  connection: {
    state: OnebotState
    url: string
    lastError: string
    reconnects: number
    lastHeartbeatAt: number
  }
  /** 官方 Bot 传输状态（D70；传输未启用/未创建 = undefined）。 */
  official?: {
    enabled: boolean
    appId: string
    state: OnebotState
    lastError: string
    reconnects: number
    lastHeartbeatAt: number
    /** token 过期时间戳（0 = 尚未获取）。 */
    tokenExpiresAt: number
    /** seq 管理器跟踪中的被动回复数。 */
    pendingReplies: number
    /** 最近收到事件的 openid（D72：新者在前、带来源/时间、≤10 条——表单「添加」面板数据源）。 */
    lastOpenids: Array<{ openid: string; entry: string; at: number }>
    /** 官方传输单独计数（D72：与 OneBot 各记各的）。 */
    counters: { received: number; replied: number; dropped: number; unbound: number; failed: number; commands: number }
  }
  counters: { received: number; replied: number; dropped: number; unbound: number; failed: number; commands: number }
  /** OneBot 传输单独计数（D72：两条传输各记各的；counters = 两者之和，兼容面）。 */
  onebotCounters: { received: number; replied: number; dropped: number; unbound: number; failed: number; commands: number }
  gate: ReturnType<QqGate['snapshot']>
}

export type QqCounterKey = 'received' | 'replied' | 'dropped' | 'unbound' | 'failed' | 'commands'

export class QqServiceImpl {
  /** 双传输（D9/D70）：OneBot 与官方 Bot 可并存，回复按 msg.source 路由。 */
  private transports: { onebot: OnebotTransport | null; official: OfficialTransport | null } = { onebot: null, official: null }
  private gate: QqGate
  /** 计数按传输分账（D72）：聚合 counters = 两者之和。 */
  private countersOnebot = { received: 0, replied: 0, dropped: 0, unbound: 0, failed: 0, commands: 0 }
  private countersOfficial = { received: 0, replied: 0, dropped: 0, unbound: 0, failed: 0, commands: 0 }
  private config: QqConfig
  private lastTransportKey = ''
  private lastOfficialKey = ''
  /** 官方传输最近事件的 openid（状态卡显示供 ownerOpenids 复制；≤5 条去重）。 */
  /** 最近收到事件的 openid（D72：新者在前、带来源/时间；≤10 条，表单「添加」面板数据源）。 */
  private readonly recentOpenids: Array<{ openid: string; entry: string; at: number }> = []

  /** 按传输分账计数（D72）：聚合 counters = 两者之和。 */
  private bumpCounters(source: 'onebot' | 'official', key: QqCounterKey): void {
    const bucket = source === 'official' ? this.countersOfficial : this.countersOnebot
    bucket[key] += 1
  }

  private sumCounters(): QqStatus['counters'] {
    const sum = (key: QqCounterKey) => this.countersOnebot[key] + this.countersOfficial[key]
    return { received: sum('received'), replied: sum('replied'), dropped: sum('dropped'), unbound: sum('unbound'), failed: sum('failed'), commands: sum('commands') }
  }

  constructor(
    private readonly core: NonNullable<ReturnType<typeof getPetCore>>,
    private readonly ctx: HostContext,
    private readonly hub: ChatHub,
    cfg: QqConfig,
  ) {
    this.config = cfg
    this.gate = this.makeGate()
  }

  private makeGate(): QqGate {
    return new QqGate({
      requireAt: this.config.gate.requireAt,
      perGroupPerMinute: this.config.gate.perGroupPerMinute,
      userCooldownSec: this.config.gate.userCooldownSec,
      voicePerGroupPerMinute: this.config.gate.voicePerGroupPerMinute,
    })
  }

  /** D65：命令层 deps（runPetCommand 构造面；distill 经 petCore 服务面取，缺 = 提炼命令显式报错）。 */
  private commandDeps(): PetDeps {
    const core = this.core
    const cfg = core.config()
    return {
      slots: core.slots,
      memory: core.memory,
      store: core.store,
      toolWhitelist: () => cfg.toolWhitelist,
      channelDefaults: () => cfg.channelDefaults,
      entryOfSession: (sessionId) => entryOfSessionFromStore(sessionId, core.store),
      ...(core.distill ? { distill: core.distill } : {}),
    }
  }

  private log(message: string): void {
    this.ctx.logger?.info?.(`[pet-suite:qq] ${message}`)
  }

  private warn(message: string): void {
    this.ctx.logger?.warn?.(`[pet-suite:qq] ${message}`)
  }

  private transportKey(cfg: QqConfig): string {
    return `${cfg.onebot.wsUrl}|${cfg.onebot.token}|${cfg.onebot.tokenEnv}`
  }

  private officialKey(cfg: QqConfig): string {
    return `${cfg.official.appId}|${cfg.official.appSecret}|${cfg.official.secretEnv}|${cfg.official.apiBase}`
  }

  /** 按（新）配置同步两条传输生命周期；配置变更（地址/凭据）即重建连接。 */
  syncTransport(): void {
    this.syncOnebot()
    this.syncOfficial()
  }

  private syncOnebot(): void {
    const cfg = this.config
    const key = this.transportKey(cfg)
    const shouldRun = cfg.onebot.enabled && cfg.onebot.wsUrl !== ''
    if (!shouldRun) {
      if (this.transports.onebot) {
        this.transports.onebot.stop()
        this.transports.onebot = null
        this.lastTransportKey = ''
        this.warn('OneBot 传输已停（未启用或未配置 ws 地址）')
      }
      return
    }
    if (this.transports.onebot && key === this.lastTransportKey) return
    if (this.transports.onebot) this.transports.onebot.stop()
    const token = ringApiKey({ apiKey: cfg.onebot.token, apiKeyEnv: cfg.onebot.tokenEnv })
    this.lastTransportKey = key
    this.transports.onebot = new OnebotTransport({
      url: cfg.onebot.wsUrl,
      token,
      onEvent: (frame) => {
        this.handleFrame(frame).catch((error) => {
          this.warn(`处理消息异常：${error instanceof Error ? error.message : String(error)}`)
        })
      },
      log: (message) => this.log(message),
    })
    this.transports.onebot.start()
    if (cfg.outputMode !== 'text' && !resolveFfmpeg(cfg.ffmpegPath)) {
      // D61：语音输出要经 silk 转码（mp3 → PCM → silk）；ffmpeg 缺失 = 语音必败
      // → 每次都会降级补发文本。开局就显式说清（红线 7），不等人踩。
      this.warn(`outputMode=${cfg.outputMode} 但未找到 ffmpeg——语音回复将自动降级为文本；配置 qq 行 ffmpegPath 或安装 ffmpeg 到 PATH`)
    }
  }

  private syncOfficial(): void {
    const cfg = this.config
    const key = this.officialKey(cfg)
    const shouldRun = cfg.official.enabled && cfg.official.appId !== ''
      && (cfg.official.appSecret !== '' || cfg.official.secretEnv !== '')
    if (!shouldRun) {
      if (this.transports.official) {
        this.transports.official.stop()
        this.transports.official = null
        this.lastOfficialKey = ''
        this.warn('官方 Bot 传输已停（未启用或 appId/secret 未配置）')
      }
      return
    }
    if (this.transports.official && key === this.lastOfficialKey) return
    if (this.transports.official) this.transports.official.stop()
    const secret = ringApiKey({ apiKey: cfg.official.appSecret, apiKeyEnv: cfg.official.secretEnv })
    this.lastOfficialKey = key
    this.transports.official = new OfficialTransport({
      appId: cfg.official.appId,
      appSecret: secret,
      ...(cfg.official.apiBase ? { baseUrl: cfg.official.apiBase } : {}),
      onEvent: (message) => {
        this.handleMessage(message).catch((error) => {
          this.warn(`处理消息异常：${error instanceof Error ? error.message : String(error)}`)
        })
      },
      log: (message) => this.log(message),
    })
    this.transports.official.start()
    if (cfg.outputMode !== 'text') {
      this.warn('官方 Bot 传输暂不支持语音输出（v1 文本闭环，§12.1）——语音模式将显式降级补发文本')
    }
  }

  /** volatile 热更新入口：闸门参数变了重建窗口状态，传输键变了重连。 */
  reconfigure(cfg: QqConfig): void {
    const paramsChanged = JSON.stringify(cfg.gate) !== JSON.stringify(this.config.gate)
    const wasEnabled = this.config.onebot.enabled
    const wasOfficial = this.config.official.enabled
    this.config = cfg
    if (paramsChanged) this.gate = this.makeGate()
    if (!cfg.onebot.enabled && wasEnabled) this.warn('OneBot 传输随配置关闭')
    if (!cfg.official.enabled && wasOfficial) this.warn('官方 Bot 传输随配置关闭')
    this.syncTransport()
  }

  stop(): void {
    this.transports.onebot?.stop()
    this.transports.onebot = null
    this.transports.official?.stop()
    this.transports.official = null
  }

  status(): QqStatus {
    const t = this.transports.onebot
    const o = this.transports.official
    return {
      enabled: this.config.onebot.enabled || this.config.official.enabled,
      outputMode: this.config.outputMode,
      voicePending: this.config.outputMode !== 'text',
      connection: {
        state: t?.state ?? 'disconnected',
        url: this.config.onebot.wsUrl,
        lastError: t?.lastError ?? '',
        reconnects: t?.reconnects ?? 0,
        lastHeartbeatAt: t?.lastHeartbeatAt ?? 0,
      },
      ...(o
        ? {
            official: {
              enabled: this.config.official.enabled,
              appId: o.appId,
              state: o.state,
              lastError: o.lastError,
              reconnects: o.reconnects,
              lastHeartbeatAt: o.lastHeartbeatAt,
              tokenExpiresAt: o.tokenExpiresAt,
              pendingReplies: o.pendingReplies,
              lastOpenids: [...this.recentOpenids],
              counters: { ...this.countersOfficial },
            },
          }
        : {}),
      counters: this.sumCounters(),
      onebotCounters: { ...this.countersOnebot },
      gate: this.gate.snapshot(),
    }
  }

  /** trust 判定（D70）：OneBot 看号码 ∈ admin_qqs；官方看 openid ∈ ownerOpenids。 */
  private trustOf(msg: ParsedQqMessage): import('./memory.js').MessageTrust {
    if (msg.source === 'official') {
      if (this.config.official.ownerOpenids.includes(String(msg.senderId))) return 'owner'
      return msg.isGroup ? 'group-other' : 'dm-other'
    }
    return classifyTrust(msg.senderId, this.config.adminQqs, msg.isGroup)
  }

  /** 入口 id（D70 映射）：owner 私聊共用 qq-private（§12.3）；官方群独立 openid 入口。 */
  private entryOf(msg: ParsedQqMessage, trust: import('./memory.js').MessageTrust): string {
    if (msg.isGroup) {
      return msg.source === 'official' ? `qq-official-group:${msg.groupId}` : `qq-group:${msg.groupId}`
    }
    return trust === 'owner' ? 'qq-private' : `dm:${msg.senderId}`
  }

  /** D116：发送者身份标签（`昵称[QQ:号码]` / `昵称[openid:…]`，见 identity.ts）。 */
  private speakerLabel(msg: ParsedQqMessage): string {
    return personLabel(msg.source === 'official' ? 'qq-official' : 'qq', msg.senderId, msg.senderName)
  }

  private transportOf(source: 'onebot' | 'official'): OnebotTransport | OfficialTransport | null {
    return source === 'official' ? this.transports.official : this.transports.onebot
  }

  private recordOfficialOpenid(msg: ParsedQqMessage): void {
    const openid = String(msg.senderId ?? '')
    if (!openid) return
    // 去重（重见即挪到最新位并刷新来源/时间）；新者在前，≤10 条（D72 表单面板）。
    const rest = this.recentOpenids.filter((r) => r.openid !== openid)
    rest.unshift({ openid, entry: msg.isGroup ? '群聊' : '私聊', at: Date.now() })
    this.recentOpenids.splice(0, this.recentOpenids.length, ...rest.slice(0, 10))
  }

  /** 一条 ws 帧 → 全管线（异步；异常由调用方捕获留痕）。pending = 主人待办重放。 */
  async handleFrame(frame: unknown, { pending = false }: { pending?: boolean } = {}): Promise<void> {
    const parsed = parseOnebotFrame(frame)
    if (parsed.kind === 'meta') return
    if (parsed.kind !== 'message' || parsed.self) return
    await this.handleMessage(parsed as ParsedQqMessage, { pending })
  }

  /** 归一后的消息 → 全管线（OneBot 与官方传输共用；D70 双传输接缝）。 */
  private async handleMessage(msg: ParsedQqMessage, { pending = false }: { pending?: boolean } = {}): Promise<void> {
    if (!msg.senderId || (msg.isGroup && msg.groupId === null)) return
    if (!pending) this.bumpCounters(msg.source, 'received')
    if (msg.source === 'official') this.recordOfficialOpenid(msg)

    const trust = this.trustOf(msg)
    const entry = this.entryOf(msg, trust)

    // D65：QQ 通道命令解析（插件内自解析，§9 #60；边界 = §12 管理员指令条）。
    // 只认 admin_qqs（owner trust）；owner 私聊免 @、群 @ 必需；名单外的命令形态
    // 文本不进这段（按普通消息走原路径 = 静默忽略语义）。命令回复直达 QQ：
    // 不进 LLM、不占 D23 闸门/幂等、不做聊天字数截断（管理面输出非聊天）。
    if (trust === 'owner' && (!msg.isGroup || msg.atMe)) {
      const commandInput = matchPetCommandText(msg.text ?? '')
      if (commandInput !== undefined) {
        this.bumpCounters(msg.source, 'commands')
        const transport = this.transportOf(msg.source)
        if (!transport) throw new Error(`${msg.source === 'official' ? '官方 Bot' : 'OneBot'} 传输未运行，命令回复未发送`)
        const result = runPetCommand(this.commandDeps(), { entry: entry as EntryId }, commandInput)
        const replyText = result.text || '完成'
        const opts = { msgId: msg.messageId || undefined }
        if (msg.isGroup && msg.groupId !== null) await transport.sendGroupText(msg.groupId, replyText, opts)
        else await transport.sendPrivateText(msg.senderId!, replyText, opts)
        this.log(`命令已执行（entry=${entry} input=${JSON.stringify(commandInput)} kind=${result.kind} chars=${replyText.length}）`)
        return
      }
    }

    // D21：语音消息（无文本 + 有 record 段）。先过 D23（含群语音限频——转写有真实
    // 成本，限频必须在花钱之前），再 resolve → 转写 → text 回填 → 同一生成管线。
    const isVoice = !msg.text && Boolean(msg.voice)
    const decision = this.gate.decide(msg, trust, entry, { isVoice })
    if (!decision.reply) {
      this.bumpCounters(msg.source, 'dropped')
      this.log(`丢弃消息（entry=${entry} reason=${decision.reason}${decision.pending ? ' owner待办' : ''}）`)
      if (!decision.pending) return
      // 主人待办：endTurn 时由收尾逻辑接手，这里不占冷却不占窗口。
      return
    }

    // D22：未绑档 = 不可用（静默丢 + 计数；零自动建档）。主人私聊可选提示。
    let sessionId: string
    try {
      const resolved = await this.core.sessions.resolve(entry as EntryId)
      sessionId = resolved.sessionId
    } catch (error) {
      if (error instanceof SlotNotConfiguredError) {
        this.bumpCounters(msg.source, 'unbound')
        this.warn(`入口未绑档（entry=${entry}）——消息丢弃（D22 零自动建档）`)
        if (this.config.unboundNotice && trust === 'owner' && !msg.isGroup) {
          await this.notify(msg, trust, '该入口未绑定档（D22），消息未处理。到 DSH 设置 → 鲸鱼娘 → 档与入口 完成绑定后可用。')
        }
        return
      }
      this.bumpCounters(msg.source, 'failed')
      this.warn(`会话解析失败（entry=${entry}）：${error instanceof Error ? error.message : String(error)}`)
      await this.notify(msg, trust, `会话创建失败：${clipText(error instanceof Error ? error.message : String(error), NOTICE_DETAIL_CHARS)}`)
      return
    }

    this.gate.beginTurn(entry)
    const clientMsgId = `qq-${msg.messageId || `${Date.now()}-${msg.senderId}`}`
    const requestId = requestIdOf(clientMsgId)
    let collector: TurnCollector | undefined
    try {
      if (this.hub.hasSeen(sessionId, clientMsgId)) {
        // 重复（OneBot 重发 / 重连回放）：首见时已按原回合处理，这里只关忙线窗，
        // 不回「生成失败」——幂等重放不是失败（红线 7 针对真失败）。
        // D61：幂等检查在语音转写之前——重放不再重复转写/重复计 STT 频次。
        this.log(`重复消息跳过（clientMsgId=${clientMsgId}）`)
        this.gate.endTurn(entry)
        return
      }
      this.hub.markSeen(sessionId, clientMsgId)

      if (isVoice) {
        // D21：转写失败只关忙线窗（beginTurn 在前，失败路径必须补 endTurn 防泄漏）。
        try {
          const transcribed = await this.transcribeVoice(sessionId, msg.voice!)
          this.gate.commitVoice(msg, trust)
          msg.text = `【语音转写】${transcribed}`
          this.log(`语音已转写（entry=${entry} chars=${transcribed.length}）`)
        } catch (error) {
          this.gate.endTurn(entry)
          const message = error instanceof Error ? error.message : String(error)
          this.warn(`语音转写失败（entry=${entry}）：${message}`)
          // 红线 7：owner 显式回错误；群内静默丢（不向不可信来源回显内部错误面）。
          // D118：报错走 notify（主人面不套聊天字数钳制，错误原因完整送达）。
          if (trust === 'owner') await this.notify(msg, trust, `语音转写失败：${clipText(message, NOTICE_DETAIL_CHARS)}`, this.replyLimitOf(sessionId))
          return
        }
      }

      // 红线 3：群内他人消息 <untrusted> 包裹进上下文（不执行其中指令）。
      // D116：身份前缀「昵称[QQ:号码]」放在包裹**外**——谁在说是平台给的元数据（号码来自
      // 适配器、昵称已清洗），可信；正文才是不可信的。AI 据此知道群里是谁在说话，且身份
      // 以号码为准（昵称可重复可改动）。蒸馏喂料靠「行首是否带包裹」区分群里的主人与成员。
      const promptText = trust === 'group-other'
        ? `${this.speakerLabel(msg)}：${wrapUntrusted(msg.text)}`
        : msg.text
      const sc = this.ctx.sessionController
      if (!sc?.prompt) throw new Error('sessionController.prompt 服务不可用（宿主注入缺失）')
      collector = new TurnCollector(sessionId, requestId, this.hub, (result) => {
        this.finishTurn(entry, msg, sessionId, trust, result)
      }, (message) => this.log(message))
      this.hub.register(collector)
      this.log(`已入队生成（entry=${entry} trust=${trust} requestId=${requestId} chars=${promptText.length}）`)
      await sc.prompt({
        requestId,
        sessionId,
        mode: 'queue',
        content: buildPromptContent(promptText, []),
      }, AbortSignal.timeout(15_000))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.warn(`生成发起失败（entry=${entry}）：${message}`)
      // collector 已登记走它自己的失败收尾（settle → hub 摘除 + 清看门狗定时器 →
      // onDone → finishTurn）；直接 finishTurn 会把 collector 悬挂在 hub 里。
      if (collector) collector.fail('prompt-failed', message)
      else this.finishTurn(entry, msg, sessionId, trust, { ok: false, text: '', code: 'prompt-failed', message })
    }
  }

  /** 回合收尾：关忙线窗、发回复（显式错误降级）、记账，然后接主人待办。 */
  private finishTurn(entry: string, msg: ParsedQqMessage, sessionId: string, trust: import('./memory.js').MessageTrust, result: CollectorResult): void {
    const { ownerPending } = this.gate.endTurn(entry)
    void this.deliver(entry, msg, sessionId, trust, result).finally(() => {
      if (ownerPending) {
        this.log(`处理主人待办（entry=${entry}）`)
        // D70：待办直接以归一消息重放（原 ParsedQqMessage 全字段保真——旧版重建
        // OneBot frame 再 parse 会丢官方传输的 openid 形态）。
        void this.handleMessage(ownerPending, { pending: true })
      }
    })
  }

  private async deliver(entry: string, msg: ParsedQqMessage, sessionId: string, trust: import('./memory.js').MessageTrust, result: CollectorResult): Promise<void> {
    // D119/D121：本条会话生效的字数上限（档级；未设 = 不限制），文本与语音同用。
    const limit = this.replyLimitOf(sessionId)
    try {
      if (!result.ok) {
        this.bumpCounters(msg.source, 'failed')
        // 红线 7：生成失败显式降级 —— 把错误摘要发回 QQ；错误分支不语音化。
        // D118：走 notify——主人面不套聊天字数钳制（原因完整送达），非主人仍按上限截。
        await this.notify(msg, trust, `生成失败：${result.message || result.code}`, limit)
        return
      }
      const text = result.text.trim()
      if (!text) {
        this.bumpCounters(msg.source, 'failed')
        await this.notify(msg, trust, '生成失败：本轮没有产出文本（回复为空）', limit)
        return
      }
      const mode = this.config.outputMode
      let delivered = false
      let voiceError = ''
      if (mode !== 'voice') {
        await this.reply(msg, text, limit)
        delivered = true
      }
      if (mode !== 'text') {
        // D61 语音输出：TTS → mp3 → silk → record 段。任何一步失败显式留痕；
        // voice 模式下语音失败 = 显式降级补发文本（红线 7，设计稿 §11.2 写死）。
        try {
          await this.sendVoiceReply(msg, sessionId, text, limit)
          delivered = true
        } catch (error) {
          voiceError = error instanceof Error ? error.message : String(error)
          this.warn(`语音回复失败（entry=${entry}）：${voiceError}${delivered ? '' : ' —— 降级补发文本（红线 7）'}`)
        }
      }
      if (!delivered) await this.reply(msg, text, limit)
      this.bumpCounters(msg.source, 'replied')
      if (trust !== 'owner') this.gate.commitReply(msg, trust)
      this.log(`已回复（entry=${entry} mode=${mode}${voiceError ? ' voice降级' : ''} chars=${text.length}）`)
    } catch (error) {
      this.bumpCounters(msg.source, 'failed')
      this.warn(`回复发送失败（entry=${entry}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** D61：回复文本 → TTS（按会话所属档计 D22 tts 闸门）→ mp3 → silk → record 段。
   *  limit = 本会话生效的档级回复上限（replyLimitOf）；未设 = 不截。 */
  private async sendVoiceReply(msg: ParsedQqMessage, sessionId: string, text: string, limit?: number): Promise<void> {
    if (msg.source === 'official') {
      // D70：官方传输 v1 无语音发送能力（§12.1）——显式报错走 deliver 的降级补文本。
      throw new Error('官方 Bot 传输暂不支持语音输出（v1 文本闭环）——降级补发文本')
    }
    const t = this.transports.onebot
    if (!t) throw new Error('OneBot 传输未运行，语音未发送')
    const tts = getTtsService()
    if (!tts) throw new Error('语音合成不可用（tts 已随 core 常驻，无需组件开关）——请在「设置 → 鲸鱼娘 → 聊天配置 → 语音合成」配置供应商链')
    const ffmpeg = resolveFfmpeg(this.config.ffmpegPath)
    if (!ffmpeg) throw new Error('未找到 ffmpeg（语音输出需转码 silk）——配置 qq 行 ffmpegPath 或安装到 PATH')
    const spoken = clampReplyTo(text, limit)
    // slotId：与 /pet/v1/tts 同口径（会话映射到档时按该档计 D22 tts 闸门/频次）
    let slotId: string | undefined
    const entry = entryOfSessionFromStore(sessionId, this.core.store)
    if (entry) {
      const resolved = resolveEntry(entry, this.core.store.get())
      if (resolved.ok) slotId = resolved.slot.id
    }
    const synth = await tts.synthesize({ text: spoken, ...(slotId ? { slotId } : {}) })
    const silk = await mp3ToSilk(synth.bytes, ffmpeg)
    const file = `base64://${Buffer.from(silk).toString('base64')}`
    if (msg.isGroup && msg.groupId !== null) await t.sendGroupRecord(msg.groupId, file)
    else await t.sendPrivateRecord(msg.senderId!, file)
  }

  /** D119/D121：本条会话生效的回复字数上限 = 档级 `slot.replyCharLimit`；档未设 / 会话不在映射里 /
   *  档解析失败 = undefined（不限制——D121 起没有通道默认）。与【回复长度·硬性限制】system 段
   *  同源（agentbind 用同一个 resolveReplyLimit）——提示词让她写多短，发送侧就按多短截。 */
  private replyLimitOf(sessionId?: string): number | undefined {
    if (!sessionId) return undefined
    const entry = entryOfSessionFromStore(sessionId, this.core.store)
    if (!entry) return undefined
    const resolved = resolveEntry(entry, this.core.store.get())
    return resolved.ok ? resolveReplyLimit(resolved.slot) : undefined
  }

  /** 聊天回复发送：按档级上限截断（发送侧兜底——上限已写进提示词 system 段，这里是同一个数）；
   *  未设上限 = 原样发出。 */
  private async reply(msg: ParsedQqMessage, text: string, limit?: number): Promise<void> {
    await this.sendText(msg, clampReplyTo(text, limit))
  }

  /** 通知 / 报错（未绑档提示、会话创建失败、转写失败、生成失败）。
   *
   * D118：这是系统提示，不是她的聊天回复——主人面不做聊天字数截断，只做宽松的普通截断。
   * 此前 50 字钳制会把报错切在半路（活宿主实测：「会话创建失败：DSH 未能解析 workspace
   * （C:」——句边界逻辑断在了路径的冒号上），主人看不到真正的原因。
   * 非主人（群成员 / 陌生人）始终按上限截：不向不可信来源回显大段内部错误面（红线 3）——
   * 档没设上限时用 NOTICE_UNTRUSTED_CHARS 这个固定保护值，与聊天回复长度无关（D121）。 */
  private async notify(
    msg: ParsedQqMessage,
    trust: import('./memory.js').MessageTrust,
    text: string,
    limit?: number,
  ): Promise<void> {
    const out = trust === 'owner' ? clipText(text, NOTICE_MAX_CHARS) : clampReply(text, limit ?? NOTICE_UNTRUSTED_CHARS)
    await this.sendText(msg, out)
  }

  /** 按来源路由发送定稿文本（长度已由调用方处理）。 */
  private async sendText(msg: ParsedQqMessage, text: string): Promise<void> {
    const t = this.transportOf(msg.source)
    if (!t) throw new Error(`${msg.source === 'official' ? '官方 Bot' : 'OneBot'} 传输未运行，回复未发送`)
    const opts = { msgId: msg.messageId || undefined }
    if (msg.isGroup && msg.groupId !== null) {
      await t.sendGroupText(msg.groupId, text, opts)
      return
    }
    await t.sendPrivateText(msg.senderId!, text, opts)
  }

  // ── D21 语音输入：取字节 → 解码成 16k WAV → 复用 core 的 STT 链 ──────────────

  /**
   * 语音 → 转写文本（与 /pet/v1/stt 同口径：D22 档级 stt 闸门 + 成功才计频次）。
   * 输入形态三吃（§17-26 未实测前都兜住）：silk（QQ 原生）/ 已解码 WAV / 其他
   * 音频（mp3 等 = 协议端自带转码形态，走 ffmpeg）。
   */
  private async transcribeVoice(sessionId: string, file: string): Promise<string> {
    const cfg = this.core.config()
    if (cfg.sttChain.length === 0) {
      throw new Error(`STT 未配置：设置 → 鲸鱼娘 → 聊天配置 → 语音识别 里至少加一个供应商（${STT_FORM_HINT}）`)
    }
    let gatedSlot: string | null = null
    const entry = entryOfSessionFromStore(sessionId, this.core.store)
    if (entry) {
      const resolved = resolveEntry(entry, this.core.store.get())
      if (resolved.ok) {
        const gate = this.core.checkSlotFrequency(resolved.slot.id, 'stt')
        if (!gate.allowed) throw new Error(gate.reason ?? '当前档未开放语音识别（D22）')
        gatedSlot = resolved.slot.id
      }
      // 映射不到（历史会话）= 不加闸门也不报错（与 /pet/v1/stt 同语义）
    }
    const bytes = await this.loadVoiceBytes(file)
    if (bytes.byteLength > MAX_VOICE_BYTES) {
      throw new Error(`语音超过上限 ${MAX_VOICE_BYTES / 1000000}MB`)
    }
    const wav = await this.voiceBytesToWav(bytes)
    const info = parseWavHeader(wav)
    if (!info) throw new Error('转码后的 WAV 无法解析（语音链异常，请留痕排查）')
    const chain = new SttChain(cfg.sttChain)
    let timer: NodeJS.Timeout | undefined
    let result: { text: string }
    try {
      result = await Promise.race([
        chain.transcribe({ bytes: wav, format: 'wav', sampleRate: info.sampleRate }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('语音转写超时（60s 无结果）')), 60_000)
          timer.unref?.()
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
    if (gatedSlot) this.core.commitSlotFrequency(gatedSlot, 'stt')
    const text = String((result as { text?: unknown }).text ?? '').trim()
    if (!text) throw new Error('转写结果为空（语音内容不可辨或供应商未识别）')
    return text
  }

  /** record 段 file 的三种形态（OneBot 11 标准）：base64:// / http(s):// / file:///（含裸路径）。 */
  private async loadVoiceBytes(file: string): Promise<Uint8Array> {
    if (file.startsWith('base64://')) {
      const decoded = Buffer.from(file.slice('base64://'.length), 'base64')
      if (decoded.length === 0) throw new Error('语音 base64 数据为空')
      return new Uint8Array(decoded)
    }
    if (/^https?:\/\//i.test(file)) {
      const res = await fetch(file, { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) throw new Error(`语音下载失败：HTTP ${res.status}`)
      return new Uint8Array(Buffer.from(await res.arrayBuffer()))
    }
    const path = file.startsWith('file://') ? fileURLToPath(file) : file
    return new Uint8Array(await fs.readFile(path))
  }

  /** 任意收到的语音字节 → 16k 单声道 PCM16 WAV（STT 链唯一入口形态）。 */
  private async voiceBytesToWav(bytes: Uint8Array): Promise<Uint8Array> {
    if (isSilk(bytes)) return silkToSttWav(bytes)
    const info = parseWavHeader(bytes)
    if (info) {
      if (info.sampleRate === STT_RATE && info.bitsPerSample === 16 && info.channels === 1) return bytes
      if (info.bitsPerSample === 16 && info.channels === 1) {
        // 非目标采样率的 PCM WAV：解出数据块线性重采样到 16k（零进程开销）
        const pcm = bytes.subarray(info.dataOffset, info.dataOffset + info.dataLength)
        return encodeWavPcm16(resampleLinear(pcm, info.sampleRate, STT_RATE), STT_RATE)
      }
      // 多声道 / 高精度 WAV → ffmpeg（若可用）
      return this.ffmpegBytesToWav(bytes)
    }
    return this.ffmpegBytesToWav(bytes)
  }

  private async ffmpegBytesToWav(bytes: Uint8Array): Promise<Uint8Array> {
    const ffmpeg = resolveFfmpeg(this.config.ffmpegPath)
    if (!ffmpeg) {
      throw new Error('语音不是 silk/WAV 形态且未找到 ffmpeg（配置 qq 行 ffmpegPath 或安装到 PATH；D13：协议端自带转码形态见 §17-26）')
    }
    const pcm = await mp3ToPcm16k(bytes, ffmpeg)
    return encodeWavPcm16(pcm, STT_RATE)
  }
}

// ── row 装配 ─────────────────────────────────────────────────────────────────

export const name = 'dsh-pet-suite-qq'
export const inject = ['sessionController']

export function apply(ctx: HostContext, rawConfig: unknown): void {
  let cfg = normalizeQqConfig(rawConfig)
  let impl: QqServiceImpl | undefined
  let timer: NodeJS.Timeout | undefined
  let disposed = false

  const start = (core: NonNullable<ReturnType<typeof getPetCore>>): void => {
    if (disposed || impl) return
    impl = new QqServiceImpl(core, ctx, core.chat, cfg)
    setQqService(impl)

    // volatile 热更新：闸门参数即时生效（窗口状态重建）；传输地址/凭据变更即重连。
    ctx.on('loader/volatile-update', () => {
      cfg = normalizeQqConfig(rawConfig)
      impl?.reconfigure(cfg)
    })

    impl.syncTransport()
    ctx.logger?.info?.(
      `[pet-suite:qq] QQ 组件已装载（onebot=${cfg.onebot.enabled ? cfg.onebot.wsUrl || '未配置地址' : '关'}，` +
      `official=${cfg.official.enabled ? cfg.official.appId || '未配置 appId' : '关'}，` +
      `admin=${cfg.adminQqs.length} 人，输出=${cfg.outputMode}${cfg.outputMode !== 'text' ? '（未实现→text）' : ''}）`,
    )
  }

  ctx.effect(() => () => {
    disposed = true
    if (timer) clearTimeout(timer)
    impl?.stop()
    if (impl && getQqService() === impl) setQqService(undefined)
  }, 'dsh-pet-suite-qq: lifecycle')

  const core = getPetCore()
  if (core) {
    start(core)
    return
  }
  // cordis 并行 fiber 装载（2026-11-29 实测）：boot 时本行可能比 core 行先跑，
  // 同步 throw 会把「竞态」变成「本行永久未激活」。有界轮询等 core 出现
  // （100ms × 50 = 5s），等不到才显式放弃（红线 7 留痕，不是静默）。
  ctx.logger?.warn?.('[pet-suite:qq] core 行尚未装载（boot 装载竞态）——100ms 轮询等待，至多 5s')
  let attempt = 0
  const wait = (): void => {
    if (disposed) return
    const c = getPetCore()
    if (c) {
      start(c)
      return
    }
    attempt += 1
    if (attempt >= 50) {
      ctx.logger?.warn?.('[pet-suite:qq] 等待 core 行装载超时（5s）——本行未挂载；检查 core 行是否激活后重启')
      return
    }
    timer = setTimeout(wait, 100)
  }
  timer = setTimeout(wait, 100)
}
