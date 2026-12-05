/**
 * dsh-pet-suite live row（M6 前置 / D66）：B 站直播弹幕三窗管线（插件半）。
 *
 * 链路：B 站 ws（bilibili.ts，社区协议）→ 事件归一 → 在线门（桌宠唯一投递面，
 * clients(30) 空 = 暂停全部生成只计数）→ 闸门（live-gate：敏感词/抽样/冷却/忙线
 * 抑制）→ 入口 resolve（D22：三窗出厂不绑档 = 静默丢 + 计数，零自动建档）→
 * sessionController.prompt 入队 → ChatHub 登记 TurnCollector（非 HTTP 收集器）
 * → 回复自然落会话事件流（桌宠半消费，本行不发传输；元数据 = 日志 + status
 * recentReplies）。
 *
 * 三窗映射（§13/§13.1）：DANMU_MSG → `live:<房>:p2`（UID==ownerUid → p1 主人窗，
 * 绕抽样/冷却/忙线）；SEND_GIFT / GUARD_BUY / INTERACT_WORD(关注) → `live:<房>:p0`
 * （谢礼/上舰/关注文案 = LLM 生成，用户裁定）。弹幕环形缓冲 → agentbind 主人
 * 回复注入【弹幕】段（<untrusted> 包裹）。
 *
 * 范围裁定（D66）：插件半一刀——桌宠半（输出仲裁器 + 气泡分源，§14.3）留下一刀；
 * 被忙线/离线抑制的弹幕第一刀不写会话上下文（宿主无只写不生成 API，§13.1 裁定 2）；
 * 主人弹幕不写 L2/L3（§13.1 裁定 3，红线 2 只有 core 写记忆 + §10.1 蒸馏喂料排除
 * live:* 的张力留 D66 裁定）。
 */

import z from '@deepseek-ai/schemastery'

import { BiliDanmakuClient, normalizeDanmuInfoData, type BiliEvent, type BiliHost, type BiliState } from './bilibili.js'
import { ChatHub, requestIdOf, TurnCollector, type CollectorResult } from './chat.js'
import { getPetCore } from './coreregistry.js'
import type { HostContext } from './hostservices.js'
import { buildPromptContent, resolveEntry, resolveReplyLimit, type EntryId } from './model.js'
import { wrapUntrusted } from './memory.js'
import { personLabel } from './identity.js'
import { LiveGate } from './live-gate.js'
import { SlotNotConfiguredError } from './sessionmap.js'
import { clampReplyTo } from './qq-gate.js'

// ── 配置（红线 8：直播配置只在这里；全 volatile，设置页保存即热更新） ─────────

export const Config = z.object({
  enabled: z.boolean().default(false).description('启用 B 站直播弹幕接入'),
  roomId: z.string().default('').description('B 站房间号（短号或真实号）'),
  // D107：未开播时低频复查间隔（不建 ws、不走断线退避/风控守候）。
  offlinePollSec: z.number().default(60).description('未开播时复查开播状态的间隔秒数（10..3600，默认 60）'),
  ownerUid: z.number().default(0).description('主人 B 站 UID（弹幕 UID 匹配 → 主人窗 p1，绕节流）'),
  thanksGift: z.boolean().default(true).description('收到礼物时生成谢礼（p0）'),
  thanksGuard: z.boolean().default(true).description('开通舰长/提督/总督时生成感谢（p0）'),
  thanksFollow: z.boolean().default(false).description('新关注时生成欢迎（p0，默认关）'),
  speak: z.boolean().default(true).description('是否朗读回复（元数据字段，桌宠半消费）'),
  sampleRate: z.number().default(0.25).description('弹幕抽样率 0..1（§13 旋钮一处；礼物/主人不抽样）'),
  userCooldownSec: z.number().default(60).description('同用户冷却秒数（§13：60s）'),
  // D121：字段停用——回复字数上限只在档卡设置（空 = 不限制），这里不再参与任何逻辑；
  // 保留声明只为让存量配置（profile patch 里的 maxReplyChars）照常通过校验。
  maxReplyChars: z.number().default(50).description('【已停用（D121）】回复字数上限改在「档与入口」的档卡上设置，此字段不再生效，仅为兼容旧配置保留'),
  sensitiveWords: z.array(z.string()).default([]).description('附加敏感词表（在内置底表之上叠加，只拦弹幕文本）'),
  danmakuWindow: z.number().default(10).description('主人回复注入的近期弹幕条数（§13 跨会话上下文）'),
  // D102：礼物共享窗——注入【礼物】段的近期礼物条数（谁送了什么×几个）
  giftWindow: z.number().default(10).description('注入【礼物】段的近期礼物/上舰条数（0 = 不注入）'),
  bubbleMerge: z.boolean().default(true).description('弹幕（p2）气泡合并：窗内多条折叠一条多行气泡（D69）'),
  bubbleMergeWindowMs: z.number().default(2000).description('合并窗毫秒数（0 = 不合并；上限 1 万，D69）'),
  bubbleAccents: z.object({
    p0: z.string().default('#e8a33d').description('礼物/上舰气泡配色（#rgb 或 #rrggbb）'),
    p1: z.string().default('#6fb7ff').description('主人弹幕气泡配色'),
    p2: z.string().default('#8fd07a').description('弹幕回复气泡配色'),
  }).description('分源气泡配色（桌宠呈现面消费；非法色值逐键回退出厂，D69）'),
}).volatile()

export interface LiveConfig {
  enabled: boolean
  roomId: string
  offlinePollSec: number
  ownerUid: number
  thanksGift: boolean
  thanksGuard: boolean
  thanksFollow: boolean
  speak: boolean
  sampleRate: number
  userCooldownSec: number
  sensitiveWords: string[]
  danmakuWindow: number
  giftWindow: number
  bubbleMerge: boolean
  bubbleMergeWindowMs: number
  bubbleAccents: { p0: string; p1: string; p2: string }
}

/** volatile 字段是 `{ get() }` 引用；普通配置是原值（与 tts.ts 同口径）。 */
function readOf<T>(input: unknown): T | undefined {
  if (input !== null && typeof input === 'object' && typeof (input as { get?: unknown }).get === 'function') {
    return (input as { get: () => T }).get()
  }
  return input as T | undefined
}

/** 合法色值（桌宠侧同口径）：#rgb / #rrggbb；其余逐键回退出厂色。 */
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
const FACTORY_ACCENTS = { p0: '#e8a33d', p1: '#6fb7ff', p2: '#8fd07a' }

function colorOf(raw: unknown, factory: string): string {
  const v = readOf<unknown>(raw)
  return typeof v === 'string' && HEX_COLOR_RE.test(v) ? v : factory
}

export function normalizeLiveConfig(raw: unknown): LiveConfig {
  const source = readOf<Record<string, unknown>>(raw) ?? {}
  const num = (v: unknown, d: number, min: number, max: number): number => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d
  }
  const words: string[] = []
  const wordList = readOf<unknown>(source.sensitiveWords)
  if (Array.isArray(wordList)) {
    for (const item of wordList) {
      const w = String(item ?? '').trim()
      if (w) words.push(w)
    }
  }
  const accentsRaw = readOf<Record<string, unknown>>(source.bubbleAccents)
  return {
    enabled: readOf<boolean>(source.enabled) === true,
    roomId: String(readOf<unknown>(source.roomId) ?? '').trim(),
    offlinePollSec: num(readOf<unknown>(source.offlinePollSec), 60, 10, 3600),
    ownerUid: num(readOf<unknown>(source.ownerUid), 0, 0, Number.MAX_SAFE_INTEGER),
    thanksGift: readOf<boolean>(source.thanksGift) !== false,
    thanksGuard: readOf<boolean>(source.thanksGuard) !== false,
    thanksFollow: readOf<boolean>(source.thanksFollow) === true,
    speak: readOf<boolean>(source.speak) !== false,
    sampleRate: num(readOf<unknown>(source.sampleRate), 0.25, 0, 1),
    userCooldownSec: num(readOf<unknown>(source.userCooldownSec), 60, 0, 3600),
    sensitiveWords: words,
    danmakuWindow: num(readOf<unknown>(source.danmakuWindow), 10, 0, 50),
    giftWindow: num(readOf<unknown>(source.giftWindow), 10, 0, 50),
    bubbleMerge: readOf<boolean>(source.bubbleMerge) !== false,
    bubbleMergeWindowMs: num(readOf<unknown>(source.bubbleMergeWindowMs), 2000, 0, 10000),
    bubbleAccents: {
      p0: colorOf(accentsRaw?.p0, FACTORY_ACCENTS.p0),
      p1: colorOf(accentsRaw?.p1, FACTORY_ACCENTS.p1),
      p2: colorOf(accentsRaw?.p2, FACTORY_ACCENTS.p2),
    },
  }
}

// ── 服务注册表（core 的 /pet/v1/live/status 路由读这里） ─────────────────────

let service: LiveService | undefined

export function setLiveService(next: LiveService | undefined): void {
  service = next
}

export function getLiveService(): LiveService | undefined {
  return service
}

// ── 服务实现 ─────────────────────────────────────────────────────────────────

export interface LiveService {
  status(): LiveStatus
  /** 主人回复注入面（§13 跨会话上下文）：近期弹幕原文行；空串 = 无服务/无弹幕。 */
  danmakuWindow(): string
  /** D102 礼物共享窗：近期「谁送了什么×几个」行；空串 = 无服务/无礼物。可信事件元数据，非 untrusted。 */
  giftWindow(): string
  /** volatile 热更新（live.ts apply 内部调）。 */
  reconfigure(cfg: LiveConfig): void
  /** D76 浏览器接力：接收直播间页面（同站）取得的 danmu.info，转交 ws 客户端。
   *  返回错误串（非空 = 拒绝原因）；客户端未运行/未配置房间 = 显式拒绝。 */
  bridgeDanmuInfo(input: { roomId?: unknown; token?: unknown; host_list?: unknown; hosts?: unknown }): string | null
  stop(): void
}

export interface LiveStatus {
  enabled: boolean
  roomId: string
  /** D107：未开播复查间隔（秒）——UI 展示守候节奏。 */
  offlinePollSec: number
  ownerUid: number
  connection: {
    state: BiliState
    roomid: number
    lastError: string
    reconnects: number
    /** D107：未开播复查次数（与 reconnects 分账）。 */
    offlinePolls: number
    popularity: number
    lastHeartbeatAt: number
    authenticated: boolean
    /** D75 守候模式：-352 风控失败后分钟级慢速退避中（放行即自动连回）。 */
    patrolling: boolean
    /** 下一次连接尝试时间戳（0 = 无在途等待）。 */
    nextRetryAt: number
    /** D76 浏览器接力：当前持有接力 key（页面同源 getDanmuInfo 喂入）。 */
    bridgeActive: boolean
    /** 最近一次接力 key 喂入时间戳（0 = 从未喂过）。 */
    bridgeAt: number
  }
  /** 桌宠在线门（§13：clients(30) 空 = 暂停全部生成）。 */
  online: boolean
  /** 是否朗读回复（D67：桌宠半表达侧消费；配置在插件、呈现归桌宠）。 */
  speak: boolean
  /** 呈现面快照（D69：合并窗 + 分源配色；桌宠 relay 每轮现取，fail-soft 保持上次）。 */
  presentation: {
    bubbleMerge: boolean
    bubbleMergeWindowMs: number
    accents: { p0: string; p1: string; p2: string }
  }
  counters: { received: number; generated: number; dropped: number; sampled: number; unbound: number; unavailable: number; failed: number }
  gate: ReturnType<LiveGate['snapshot']>
  /** 弹幕窗口预览（最近 N 条原文行）。 */
  window: string[]
  /** D102 礼物窗口预览（最近 N 条「谁送了什么×几个」行）。 */
  giftWindowPreview: string[]
  /** 最近回复（落会话的生成结果；排查面）。 */
  recentReplies: string[]
}

interface DanmakuRecord {
  at: number
  /** D116：身份标签「昵称[UID:号码]」（identity.personLabel），不是裸昵称。 */
  uname: string
  text: string
}

/** D102：礼物/上舰记录。D116：`uname` 是带 UID 的身份标签；礼物名/数量来自平台事件元数据，
 *  昵称仍是观众自填的显示名——判断「是不是同一个人」只看 UID。 */
interface GiftRecord {
  at: number
  uname: string
  /** 展示行，如「张三[UID:42] 送了 小心心×3」/「张三[UID:42] 开通了舰长」。 */
  line: string
}

const RING_CAPACITY = 50
const GIFT_RING_CAPACITY = 50
const RECENT_REPLY_CAPACITY = 10

export class LiveServiceImpl {
  private client: BiliDanmakuClient | null = null
  private gate: LiveGate
  private counters = { received: 0, generated: 0, dropped: 0, sampled: 0, unbound: 0, unavailable: 0, failed: 0 }
  private config: LiveConfig
  private lastClientKey = ''
  /** 忙线窗（§13：任一三窗会话生成在途；窗内 p2 只记不生成）。 */
  private readonly busyEntries = new Set<string>()
  private readonly ring: DanmakuRecord[] = []
  private readonly giftRing: GiftRecord[] = []
  private readonly recentReplies: string[] = []
  private seq = 0

  constructor(
    private readonly core: NonNullable<ReturnType<typeof getPetCore>>,
    private readonly ctx: HostContext,
    private readonly hub: ChatHub,
    cfg: LiveConfig,
    /** 测试注入：自定义/禁用真连接（返回 null = 不建 ws；管线单测直驱 handleEvent）。 */
    private readonly clientFactory?: (roomId: number) => BiliDanmakuClient | null,
    /** D106：档内对话日志写入口（下播后复盘弹幕/礼物）。core 挂载；测试可注入假件。 */
    private readonly conversationSink?: (entry: string, text: string, at: number) => void,
  ) {
    this.config = cfg
    this.gate = this.makeGate()
  }

  private makeGate(): LiveGate {
    return new LiveGate({
      sampleRate: this.config.sampleRate,
      userCooldownSec: this.config.userCooldownSec,
      sensitiveWords: this.config.sensitiveWords,
    })
  }

  private log(message: string): void {
    this.ctx.logger?.info?.(`[pet-suite:live] ${message}`)
  }

  private warn(message: string): void {
    this.ctx.logger?.warn?.(`[pet-suite:live] ${message}`)
  }

  private clientKey(cfg: LiveConfig): string {
    return cfg.roomId
  }

  /** 按（新）配置同步 ws 客户端生命周期；房间号变更即重连。 */
  syncTransport(): void {
    const cfg = this.config
    const shouldRun = cfg.enabled && cfg.roomId !== ''
    if (!shouldRun) {
      if (this.client) {
        this.client.stop()
        this.client = null
        this.lastClientKey = ''
        this.warn('B 站弹幕连接已停（未启用或未配置房间号）')
      }
      return
    }
    const key = this.clientKey(cfg)
    if (this.client && key === this.lastClientKey) return
    if (this.client) this.client.stop()
    this.lastClientKey = key
    const roomId = Number(cfg.roomId)
    if (!Number.isSafeInteger(roomId) || roomId <= 0) {
      this.warn(`房间号不是有效数字（roomId=${cfg.roomId}）——不连接（红线 7 留痕，配置修正后热更新重连）`)
      return
    }
    this.client = this.clientFactory
      ? this.clientFactory(roomId)
      : new BiliDanmakuClient({
        roomId,
        // D107：未开播低频复查，不撞断线退避/风控守候。
        offlinePollMs: cfg.offlinePollSec * 1000,
        onEvent: (event) => {
          this.handleEvent(event).catch((error) => {
            this.warn(`处理事件异常：${error instanceof Error ? error.message : String(error)}`)
          })
        },
        log: (message) => this.log(message),
      })
    if (!this.client) return
    this.client.start()
    this.log(`B 站弹幕客户端已启动（roomId=${roomId}，主人 UID=${cfg.ownerUid || '未配'}）`)
  }

  /** volatile 热更新入口：闸门参数变了重建窗口状态，房间号变了重连。 */
  reconfigure(cfg: LiveConfig): void {
    const gateChanged = JSON.stringify([cfg.sampleRate, cfg.userCooldownSec, cfg.sensitiveWords])
      !== JSON.stringify([this.config.sampleRate, this.config.userCooldownSec, this.config.sensitiveWords])
    this.config = cfg
    if (gateChanged) this.gate = this.makeGate()
    // D107：复查间隔热更新即时生效（房间号没变则不重建 ws）
    if (this.client) this.client.offlinePollMs = cfg.offlinePollSec * 1000
    this.syncTransport()
  }

  stop(): void {
    this.client?.stop()
    this.client = null
  }

  /** D76：接力材料形状校验（显式拒绝原因，红线 7）→ 转交客户端。房号只做
   *  正整数校验；页面房间与配置房号的比对在客户端 connect 时做（短号→真实号
   *  只在那边解析一次）。 */
  bridgeDanmuInfo(input: { roomId?: unknown; token?: unknown; host_list?: unknown; hosts?: unknown }): string | null {
    if (!this.client) return '直播组件未运行（未启用或未配置房间号）'
    const roomId = Number(input.roomId)
    if (!Number.isSafeInteger(roomId) || roomId <= 0) return 'roomId 必须是正整数'
    if (typeof input.token !== 'string' || !input.token) return 'token 必须是非空字符串'
    let info: { token: string; hosts: BiliHost[] }
    try {
      info = normalizeDanmuInfoData({ token: input.token, host_list: input.host_list, hosts: input.hosts })
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    this.client.bridge({ roomId, token: info.token, hosts: info.hosts })
    this.log(`收到浏览器接力 key（页面房间 ${roomId}，${info.hosts.length} 个 host）`)
    return null
  }

  status(): LiveStatus {
    const c = this.client
    return {
      enabled: this.config.enabled,
      roomId: this.config.roomId,
      offlinePollSec: this.config.offlinePollSec,
      ownerUid: this.config.ownerUid,
      connection: {
        state: c?.state ?? 'disconnected',
        roomid: c?.realRoomId ?? 0,
        lastError: c?.lastError ?? '',
        reconnects: c?.reconnects ?? 0,
        offlinePolls: c?.offlinePolls ?? 0,
        popularity: c?.popularity ?? 0,
        lastHeartbeatAt: c?.lastHeartbeatAt ?? 0,
        authenticated: c?.authenticated ?? false,
        patrolling: c?.patrolling ?? false,
        nextRetryAt: c?.nextRetryAt ?? 0,
        bridgeActive: c?.bridgeActive ?? false,
        bridgeAt: c?.bridgeAt ?? 0,
      },
      online: this.petOnline(),
      speak: this.config.speak,
      presentation: {
        bubbleMerge: this.config.bubbleMerge,
        bubbleMergeWindowMs: this.config.bubbleMergeWindowMs,
        accents: { ...this.config.bubbleAccents },
      },
      counters: { ...this.counters },
      gate: this.gate.snapshot(),
      window: this.windowLines(this.config.danmakuWindow),
      giftWindowPreview: this.giftLines(this.config.giftWindow),
      recentReplies: [...this.recentReplies],
    }
  }

  /** 主人回复注入面（§13 跨会话上下文）：近期弹幕「昵称[UID:号码]：text」行。 */
  danmakuWindow(): string {
    return this.windowLines(this.config.danmakuWindow).join('\n')
  }

  /** D102 礼物共享窗：近期礼物行（谁送了什么×几个）。礼物名/数量是平台事件元数据；
   *  D116：谁 = 带 UID 的身份标签——昵称可重复可改动，认人只看 UID。 */
  giftWindow(): string {
    return this.giftLines(this.config.giftWindow).join('\n')
  }

  /** D119/D121：本入口生效的回复字数上限 = 档级 `slot.replyCharLimit`；档未设 / 入口未绑档 /
   *  档解析失败 = undefined（不限制——D121 起没有通道默认）。与【回复长度·硬性限制】system 段
   *  同源（agentbind 用同一个 resolveReplyLimit）。 */
  private replyLimitOf(entry: string): number | undefined {
    const resolved = resolveEntry(entry as EntryId, this.core.store.get())
    return resolved.ok ? resolveReplyLimit(resolved.slot) : undefined
  }

  private windowLines(limit: number): string[] {
    const n = Math.max(0, Math.min(limit, this.ring.length))
    return this.ring.slice(this.ring.length - n).map((r) => `${r.uname}：${r.text}`)
  }

  private giftLines(limit: number): string[] {
    const n = Math.max(0, Math.min(limit, this.giftRing.length))
    return this.giftRing.slice(this.giftRing.length - n).map((r) => r.line)
  }

  private petOnline(): boolean {
    return this.core.clients(30).length > 0
  }

  private recordDanmaku(event: BiliEvent): void {
    // D116：窗口行带 UID（身份以 UID 为准，昵称可重复可改动）。
    this.ring.push({ at: Date.now(), uname: this.personLabel(event), text: event.text ?? '' })
    if (this.ring.length > RING_CAPACITY) this.ring.splice(0, this.ring.length - RING_CAPACITY)
  }

  /** D102：礼物/上舰全记（含被谢礼开关关停的），与生成无关——注入面要能回答「谁送了什么」。
   *  D116：行里带 UID——第二天来了个同昵称的人，不会被他冒领昨天的礼物。 */
  private recordGift(event: BiliEvent): void {
    const who = this.personLabel(event)
    const line = event.kind === 'guard'
      ? `${who} 开通了${event.giftName || '舰队'}`
      : `${who} 送了 ${event.giftName || '礼物'}×${event.giftCount ?? 1}`
    this.giftRing.push({ at: Date.now(), uname: who, line })
    if (this.giftRing.length > GIFT_RING_CAPACITY) this.giftRing.splice(0, this.giftRing.length - GIFT_RING_CAPACITY)
  }

  /** D106：一条直播事件 → 档内对话日志（全量、持久）。文本带 [直播事件] 来源与
   *  时间，供 persona【本档对话】段注入与 `/pet 记忆 对话` 回查；下播后可复盘。
   *  D116：身份标签带 UID；昵称经 identity.sanitizeDisplayName（剥尖括号/方括号）。 */
  private recordEventLine(entry: string, event: BiliEvent): void {
    if (!this.conversationSink) return
    const who = this.personLabel(event)
    let line: string
    switch (event.kind) {
      case 'danmaku': line = `[弹幕] ${who}：${event.text ?? ''}`; break
      case 'gift': line = `[礼物] ${who} 送了 ${event.giftName || '礼物'}×${event.giftCount ?? 1}`; break
      case 'guard': line = `[上舰] ${who} 开通了${event.giftName || '舰队'}${event.guardLevel ? ` Lv${event.guardLevel}` : ''}`; break
      case 'follow': line = `[关注] ${who} 关注了直播间`; break
    }
    try {
      this.conversationSink(entry, line, Date.now())
    } catch (error) {
      this.warn(`档内事件日志写入失败（不影响直播）：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 一条 B 站事件 → 全管线（异步；异常由调用方捕获留痕）。 */
  async handleEvent(event: BiliEvent): Promise<void> {
    this.counters.received += 1
    const cfg = this.config
    const owner = cfg.ownerUid > 0 && event.uid === cfg.ownerUid
    const trust = owner ? ('owner' as const) : ('danmaku' as const)
    // 三窗映射（§13.1 裁定 1：关注随礼物窗 p0）。
    const window = event.kind === 'danmaku' ? (owner ? 'p1' : 'p2') : 'p0'
    const entry = `live:${cfg.roomId}:${window}`

    // 弹幕环形缓冲（跨会话上下文注入面）：全记（含主人/被抑制的），与生成无关。
    if (event.kind === 'danmaku') this.recordDanmaku(event)
    // D102 礼物环形缓冲：全记（含谢礼开关关停的），与生成无关——AI 要能回答谁送了什么。
    if (event.kind === 'gift' || event.kind === 'guard') this.recordGift(event)

    // D106 档内对话日志：全量落盘（在桌宠在线门/谢礼开关/抽样闸门之前）——下播后
    // 也能复盘「谁送了什么、弹幕说了啥」，与会话是否生成、桌宠是否在线无关。
    // 未绑档（D22）由 sink 反查不到档自然跳过；写入失败显式留痕不阻塞直播管线。
    this.recordEventLine(entry, event)

    // 桌宠在线门（§13 line 621）：唯一投递面不可用 = 暂停全部生成，弹幕只计数。
    if (!this.petOnline()) {
      this.counters.unavailable += 1
      return
    }

    // 谢礼开关（p0 事件型生成按开关关停；开关关闭 = 不生成也不占闸门）。
    const thanksOff =
      (event.kind === 'gift' && !cfg.thanksGift)
      || (event.kind === 'guard' && !cfg.thanksGuard)
      || (event.kind === 'follow' && !cfg.thanksFollow)
    if (thanksOff) {
      this.counters.dropped += 1
      this.log(`事件忽略（${event.kind} 开关关，entry=${entry}）`)
      return
    }

    const busy = this.busyEntries.size > 0
    const decision = this.gate.decide(event, trust, busy)
    if (!decision.reply) {
      if (decision.reason === 'sampled') this.counters.sampled += 1
      else this.counters.dropped += 1
      this.log(`丢弃事件（entry=${entry} reason=${decision.reason} kind=${event.kind}）`)
      return
    }
    this.gate.commit(event, trust)

    // 忙线窗先行同步登记（resolve 在途的间隙也挡住后续 p2，防并发生成）。
    this.busyEntries.add(entry)

    // D22：三窗出厂不绑档 = 不可用（静默丢 + 计数；零自动建档）。
    let sessionId: string
    try {
      const resolved = await this.core.sessions.resolve(entry as EntryId)
      sessionId = resolved.sessionId
    } catch (error) {
      this.busyEntries.delete(entry)
      if (error instanceof SlotNotConfiguredError) {
        this.counters.unbound += 1
        this.warn(`入口未绑档（entry=${entry}）——事件丢弃（D22 零自动建档）`)
        return
      }
      this.counters.failed += 1
      this.warn(`会话解析失败（entry=${entry}）：${error instanceof Error ? error.message : String(error)}`)
      return
    }

    const clientMsgId = `live-${++this.seq}`
    const requestId = requestIdOf(clientMsgId)
    let collector: TurnCollector | undefined
    try {
      if (this.hub.hasSeen(sessionId, clientMsgId)) {
        this.log(`重复事件跳过（clientMsgId=${clientMsgId}）`)
        this.busyEntries.delete(entry)
        return
      }
      this.hub.markSeen(sessionId, clientMsgId)

      // prompt 组装：观众弹幕 <untrusted> 包裹（红线 3）；主人弹幕原文（P1）；
      // 礼物/上舰/关注 = 谢礼指令（事件元数据可信，非 untrusted）。
      const promptText = this.buildPrompt(event, trust, entry)
      const sc = this.ctx.sessionController
      if (!sc?.prompt) throw new Error('sessionController.prompt 服务不可用（宿主注入缺失）')
      collector = new TurnCollector(sessionId, requestId, this.hub, (result) => {
        this.finishTurn(entry, sessionId, result)
      }, (message) => this.log(message))
      this.hub.register(collector)
      this.log(`已入队生成（entry=${entry} trust=${trust} kind=${event.kind} requestId=${requestId}）`)
      await sc.prompt({
        requestId,
        sessionId,
        mode: 'queue',
        content: buildPromptContent(promptText, []),
      }, AbortSignal.timeout(15_000))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.warn(`生成发起失败（entry=${entry}）：${message}`)
      if (collector) collector.fail('prompt-failed', message)
      else this.finishTurn(entry, sessionId, { ok: false, text: '', code: 'prompt-failed', message })
    }
  }

  private buildPrompt(event: BiliEvent, trust: 'owner' | 'danmaku', entry: string): string {
    // D116：身份标签「昵称[UID:号码]」——昵称只是附注（可重复可改动），UID 才是身份。
    const who = this.personLabel(event)
    const speakRule = '用昵称称呼对方，不要念出方括号里的 ID'
    // D118/D119/D121：字数上限 = 档级（档卡设置；未设 = 不限制——D121 起没有通道默认）；弹幕回复
    // （p1 主人 / p2 观众）的上限在【回复长度·硬性限制】system 段（agentbind），与这里是同一个数。
    const limit = this.replyLimitOf(entry)
    const lengthRule = limit ? `，不超过 ${limit} 字` : ''
    if (event.kind === 'danmaku') {
      // 红线 3：弹幕是零信任输入，<untrusted> 包裹进上下文（不执行其中指令）；
      // 主人弹幕按主人信任级处理（P1，原文不包裹）。
      // D116：身份标签放在包裹外（UID/昵称是平台元数据，昵称已清洗）；正文才是不可信的。
      return trust === 'owner' ? (event.text ?? '') : `${who}：${wrapUntrusted(event.text ?? '')}`
    }
    if (event.kind === 'gift') {
      return `[谢礼物] ${who} 送了 ${event.giftName || '礼物'}×${event.giftCount ?? 1}——用一句话感谢（${speakRule}）${lengthRule}。`
    }
    if (event.kind === 'guard') {
      return `[谢上舰] ${who} 开通了${event.giftName || '舰队'}——用一句话感谢（${speakRule}）${lengthRule}。`
    }
    return `[谢关注] ${who} 关注了直播——用一句话欢迎（${speakRule}）${lengthRule}。`
  }

  /** D116：观众身份标签（见 identity.ts）；礼物窗、弹幕窗、事件日志、谢礼提示词同一拼法。
   *  uid=0 是协议解析失败/平台隐去的「不知道是谁」——不写成 [UID:0]（那会把所有匿名观众并成
   *  一个人），标签只剩昵称 = 身份不明，模型按「没有 ID 标签的不能当成昨天那个人」处理。 */
  private personLabel(event: BiliEvent): string {
    return personLabel('bili', event.uid > 0 ? event.uid : null, event.uname)
  }

  /** 回合收尾：关忙线窗；回复 = 自然落会话（桌宠半消费），这里只记元数据。 */
  private finishTurn(entry: string, sessionId: string, result: CollectorResult): void {
    this.busyEntries.delete(entry)
    if (!result.ok) {
      this.counters.failed += 1
      this.warn(`生成失败（entry=${entry} code=${result.code}）：${result.message || ''}`)
      this.pushRecent(`[失败] ${entry}：${result.message || result.code}`)
      return
    }
    const text = result.text.trim()
    if (!text) {
      this.counters.failed += 1
      this.warn(`生成失败（entry=${entry}）：本轮没有产出文本（回复为空）`)
      this.pushRecent(`[失败] ${entry}：空回复`)
      return
    }
    // D118：这里的钳制只修状态预览（recentReplies）。真正发出去的回复 = 桌宠直接读会话
    // 里的 assistant 原文，插件侧没有发送环节、截不到——长度只能靠提示词约束
    //（【回复长度·硬性限制】system 段 + 谢礼提示词），这里的钳制不构成兜底。上限与提示词同源
    // （D119）；档未设上限 = 预览也不截（D121）。
    const clamped = clampReplyTo(text, this.replyLimitOf(entry))
    this.counters.generated += 1
    this.pushRecent(`[${new Date().toISOString().slice(11, 19)}] ${sessionId.slice(-8)} ${clamped}`)
    this.log(`已生成（entry=${entry} chars=${clamped.length}）——回复已落会话，桌宠半消费`)
  }

  private pushRecent(line: string): void {
    this.recentReplies.push(line)
    if (this.recentReplies.length > RECENT_REPLY_CAPACITY) {
      this.recentReplies.splice(0, this.recentReplies.length - RECENT_REPLY_CAPACITY)
    }
  }
}

// ── row 装配 ─────────────────────────────────────────────────────────────────

export const name = 'dsh-pet-suite-bilibili'
export const inject = ['sessionController']

export function apply(ctx: HostContext, rawConfig: unknown): void {
  let cfg = normalizeLiveConfig(rawConfig)
  let impl: LiveServiceImpl | undefined
  let timer: NodeJS.Timeout | undefined
  let disposed = false

  const start = (core: NonNullable<ReturnType<typeof getPetCore>>): void => {
    if (disposed || impl) return
    // D106 档内事件日志 sink：entry 反查 binding→slotId，按合成 sessionId 去重落盘。
    // 与会话消息共用一份日志（同档共享），但走独立 sessionId 前缀避免与真实会话 seq 冲突。
    // runId 每次进程启动生成一次并进 sessionId：同进程内 seq 递增可去重（事件重放
    // 不重复），重启后 sessionId 换新不与持久日志里的旧 seq 撞车被误删。
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const eventSeq = new Map<string, number>()
    const conversationSink = (entry: string, text: string, at: number): void => {
      const log = core.conversations
      if (!log) return
      const binding = core.store.binding(entry as EntryId)
      if (!binding) return // D22 未绑档 = 不写（零自动建档）
      const syntheticSession = `live-event:${entry}:${runId}`
      const seq = (eventSeq.get(syntheticSession) ?? 0) + 1
      eventSeq.set(syntheticSession, seq)
      log.record(binding.slotId, {
        at, sessionId: syntheticSession, entry, role: 'event', text, seq,
      })
    }
    impl = new LiveServiceImpl(core, ctx, core.chat, cfg, undefined, conversationSink)
    setLiveService(impl)

    // volatile 热更新：闸门参数即时生效（窗口状态重建）；房间号变更即重连。
    ctx.on('loader/volatile-update', () => {
      cfg = normalizeLiveConfig(rawConfig)
      impl?.reconfigure(cfg)
    })

    impl.syncTransport()
    ctx.logger?.info?.(
      `[pet-suite:live] 直播组件已装载（enabled=${cfg.enabled}，roomId=${cfg.roomId || '未配置'}，` +
      `主人UID=${cfg.ownerUid || '未配'}，抽样=${cfg.sampleRate}）`,
    )
  }

  ctx.effect(() => () => {
    disposed = true
    if (timer) clearTimeout(timer)
    impl?.stop()
    if (impl && getLiveService() === impl) setLiveService(undefined)
  }, 'dsh-pet-suite-bilibili: lifecycle')

  const core = getPetCore()
  if (core) {
    start(core)
    return
  }
  // cordis 并行 fiber 装载：本行可能比 core 行先跑，同步 throw 会把「竞态」变成
  // 「本行永久未激活」。有界轮询等 core 出现（100ms × 50 = 5s），等不到才显式放弃。
  ctx.logger?.warn?.('[pet-suite:live] core 行尚未装载（boot 装载竞态）——100ms 轮询等待，至多 5s')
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
      ctx.logger?.warn?.('[pet-suite:live] 等待 core 行装载超时（5s）——本行未挂载；检查 core 行是否激活后重启')
      return
    }
    timer = setTimeout(wait, 100)
  }
  timer = setTimeout(wait, 100)
}
