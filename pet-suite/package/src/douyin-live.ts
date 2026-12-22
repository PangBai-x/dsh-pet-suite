/**
 * dsh-pet-suite 抖音直播 row（2026-12-22）：与 B 站直播（live.ts）同构的三窗管线。
 *
 * 链路：抖音弹幕客户端（douyin.ts，基于 @elysionjs/dylive-ws 只读消息流）→ 归一事件
 * → 桌宠在线门（clients(30) 空 = 暂停全部生成只计数）→ 闸门（live-gate）→ 入口 resolve
 * （D22：三窗出厂不绑档 = 静默丢 + 计数，零自动建档）→ sessionController.prompt 入队
 * → ChatHub 登记 TurnCollector → 回复自然落会话事件流（桌宠半消费）。
 *
 * 三窗映射：弹幕 → `live:dy-<web_rid>:p2`（UID == ownerUid → `:p1` 主人窗，绕抽样/
 * 冷却/忙线）；礼物 / 粉丝团 / 关注 → `live:dy-<web_rid>:p0`。房间 token 加 `dy-`
 * 前缀避免与 B 站数字房号撞车；会话标题由 sessionmap.entryLabel 渲染为「抖音-*」。
 *
 * 匿名网页端可能收不到部分礼物消息（平台登录态限制）：配置留了可选 Cookie（不落日志）。
 */

import z from '@deepseek-ai/schemastery'

import { DouyinDanmakuClient, type DouyinEvent, type DouyinState } from './douyin.js'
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
  enabled: z.boolean().default(false).description('启用抖音直播弹幕接入'),
  roomId: z.string().default('').description('抖音直播间号（live.douyin.com/ 后面的数字）'),
  cookie: z.string().default('').description('可选：抖音网页登录态 Cookie（匿名可能收不到礼物消息；不落日志）'),
  ownerUid: z.string().default('').description('主人抖音用户 ID（UID；弹幕匹配 → 主人窗 p1，绕节流）'),
  thanksGift: z.boolean().default(true).description('收到礼物时生成谢礼（p0）'),
  thanksGuard: z.boolean().default(true).description('加入/升级粉丝团时生成感谢（p0）'),
  thanksFollow: z.boolean().default(false).description('新关注时生成欢迎（p0，默认关）'),
  speak: z.boolean().default(true).description('是否朗读回复（元数据字段，桌宠半消费）'),
  sampleRate: z.number().default(0.25).description('弹幕抽样率 0..1（§13 旋钮一处；礼物/主人不抽样）'),
  userCooldownSec: z.number().default(60).description('同用户冷却秒数（§13：60s）'),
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

export interface DouyinLiveConfig {
  enabled: boolean
  roomId: string
  cookie: string
  ownerUid: string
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

export function normalizeDouyinLiveConfig(raw: unknown): DouyinLiveConfig {
  const source = readOf<Record<string, unknown>>(raw) ?? {}
  const textOf = (key: string): string => {
    const v = readOf<unknown>(source[key])
    return typeof v === 'string' ? v.trim() : ''
  }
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
    roomId: textOf('roomId'),
    cookie: textOf('cookie'),
    ownerUid: textOf('ownerUid'),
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

// ── 服务注册表（core 的 /pet/v1/douyin/status 路由与窗口注入读这里） ─────────

let service: DouyinLiveService | undefined

export function setDouyinLiveService(next: DouyinLiveService | undefined): void {
  service = next
}

export function getDouyinLiveService(): DouyinLiveService | undefined {
  return service
}

// ── 服务实现 ─────────────────────────────────────────────────────────────────

export interface DouyinLiveService {
  status(): DouyinLiveStatus
  /** 主人回复注入面（§13 跨会话上下文）：近期弹幕原文行；空串 = 无服务/无弹幕。 */
  danmakuWindow(): string
  /** D102 礼物共享窗：近期「谁送了什么×几个」行；空串 = 无服务/无礼物。可信事件元数据，非 untrusted。 */
  giftWindow(): string
  /** volatile 热更新（live.ts apply 内部调）。 */
  reconfigure(cfg: DouyinLiveConfig): void
  stop(): void
}

export interface DouyinLiveStatus {
  platform: 'douyin'
  enabled: boolean
  roomId: string
  ownerUid: string
  connection: {
    state: DouyinState
    resolvedRoomId: string
    lastError: string
    reconnects: number
    memberCount: number
    likeTotal: number
    lastEventAt: number
    ignored: number
    authenticated: boolean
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

export class DouyinLiveServiceImpl implements DouyinLiveService {
  private client: DouyinDanmakuClient | null = null
  private gate: LiveGate
  private counters = { received: 0, generated: 0, dropped: 0, sampled: 0, unbound: 0, unavailable: 0, failed: 0 }
  private config: DouyinLiveConfig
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
    cfg: DouyinLiveConfig,
    /** 测试注入：自定义/禁用真连接（返回 null = 不建 ws；管线单测直驱 handleEvent）。 */
    private readonly clientFactory?: (roomId: string, cookie: string) => DouyinDanmakuClient | null,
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
    this.ctx.logger?.info?.(`[pet-suite:douyin] ${message}`)
  }

  private warn(message: string): void {
    this.ctx.logger?.warn?.(`[pet-suite:douyin] ${message}`)
  }

  private clientKey(cfg: DouyinLiveConfig): string {
    return `${cfg.roomId}|${cfg.cookie ? 'auth' : 'anon'}`
  }

  /** 按（新）配置同步客户端生命周期；房间号 / Cookie 变更即重连。 */
  syncTransport(): void {
    const cfg = this.config
    const shouldRun = cfg.enabled && cfg.roomId !== ''
    if (!shouldRun) {
      if (this.client) {
        this.client.stop()
        this.client = null
        this.lastClientKey = ''
        this.warn('抖音弹幕连接已停（未启用或未配置直播间号）')
      }
      return
    }
    const key = this.clientKey(cfg)
    if (this.client && key === this.lastClientKey) return
    if (this.client) this.client.stop()
    this.lastClientKey = key
    if (!/^[1-9]\d{0,19}$/.test(cfg.roomId)) {
      this.warn(`直播间号不是有效数字（roomId=${cfg.roomId}）——不连接（红线 7 留痕，配置修正后热更新重连）`)
      return
    }
    this.client = this.clientFactory
      ? this.clientFactory(cfg.roomId, cfg.cookie)
      : new DouyinDanmakuClient({
        roomId: cfg.roomId,
        cookie: cfg.cookie,
        onEvent: (event) => {
          this.handleEvent(event).catch((error) => {
            this.warn(`处理事件异常：${error instanceof Error ? error.message : String(error)}`)
          })
        },
        log: (message) => this.log(message),
      })
    if (!this.client) return
    this.client.start()
    this.log(`抖音弹幕客户端已启动（roomId=${cfg.roomId}，主人 UID=${cfg.ownerUid || '未配'}，${cfg.cookie ? '带 Cookie' : '匿名'}）`)
  }

  /** volatile 热更新入口：闸门参数变了重建窗口状态，房间号变了重连。 */
  reconfigure(cfg: DouyinLiveConfig): void {
    const gateChanged = JSON.stringify([cfg.sampleRate, cfg.userCooldownSec, cfg.sensitiveWords])
      !== JSON.stringify([this.config.sampleRate, this.config.userCooldownSec, this.config.sensitiveWords])
    this.config = cfg
    if (gateChanged) this.gate = this.makeGate()
    this.syncTransport()
  }

  stop(): void {
    this.client?.stop()
    this.client = null
  }

  status(): DouyinLiveStatus {
    const c = this.client
    return {
      platform: 'douyin',
      enabled: this.config.enabled,
      roomId: this.config.roomId,
      ownerUid: this.config.ownerUid,
      connection: {
        state: c?.state ?? 'disconnected',
        resolvedRoomId: c?.resolvedRoomId ?? '',
        lastError: c?.lastError ?? '',
        reconnects: c?.reconnects ?? 0,
        memberCount: c?.memberCount ?? 0,
        likeTotal: c?.likeTotal ?? 0,
        lastEventAt: c?.lastEventAt ?? 0,
        ignored: c?.ignored ?? 0,
        authenticated: this.config.cookie !== '',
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

  private recordDanmaku(event: DouyinEvent): void {
    // D116：窗口行带 UID（身份以 UID 为准，昵称可重复可改动）。
    this.ring.push({ at: Date.now(), uname: this.personLabel(event), text: event.text ?? '' })
    if (this.ring.length > RING_CAPACITY) this.ring.splice(0, this.ring.length - RING_CAPACITY)
  }

  /** D102：礼物/上舰全记（含被谢礼开关关停的），与生成无关——注入面要能回答「谁送了什么」。
   *  D116：行里带 UID——第二天来了个同昵称的人，不会被他冒领昨天的礼物。 */
  private recordGift(event: DouyinEvent): void {
    const who = this.personLabel(event)
    const line = event.kind === 'guard'
      ? `${who} 加入了${event.giftName || '粉丝团'}`
      : `${who} 送了 ${event.giftName || '礼物'}×${event.giftCount ?? 1}`
    this.giftRing.push({ at: Date.now(), uname: who, line })
    if (this.giftRing.length > GIFT_RING_CAPACITY) this.giftRing.splice(0, this.giftRing.length - GIFT_RING_CAPACITY)
  }

  /** D106：一条直播事件 → 档内对话日志（全量、持久）。文本带 [直播事件] 来源与
   *  时间，供 persona【本档对话】段注入与 `/pet 记忆 对话` 回查；下播后可复盘。
   *  D116：身份标签带 UID；昵称经 identity.sanitizeDisplayName（剥尖括号/方括号）。 */
  private recordEventLine(entry: string, event: DouyinEvent): void {
    if (!this.conversationSink) return
    const who = this.personLabel(event)
    let line: string
    switch (event.kind) {
      case 'danmaku': line = `[弹幕] ${who}：${event.text ?? ''}`; break
      case 'gift': line = `[礼物] ${who} 送了 ${event.giftName || '礼物'}×${event.giftCount ?? 1}`; break
      case 'guard': line = `[粉丝团] ${who} 加入了${event.giftName || '粉丝团'}`; break
      case 'follow': line = `[关注] ${who} 关注了直播间`; break
    }
    try {
      this.conversationSink(entry, line, Date.now())
    } catch (error) {
      this.warn(`档内事件日志写入失败（不影响直播）：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 一条抖音事件 → 全管线（异步；异常由调用方捕获留痕）。 */
  async handleEvent(event: DouyinEvent): Promise<void> {
    this.counters.received += 1
    const cfg = this.config
    const owner = cfg.ownerUid !== '' && event.uid === cfg.ownerUid
    const trust = owner ? ('owner' as const) : ('danmaku' as const)
    // 三窗映射（§13.1 裁定 1：关注随礼物窗 p0）。
    const window = event.kind === 'danmaku' ? (owner ? 'p1' : 'p2') : 'p0'
    const entry = `live:dy-${cfg.roomId}:${window}`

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

    const clientMsgId = `dy-live-${++this.seq}`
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

  private buildPrompt(event: DouyinEvent, trust: 'owner' | 'danmaku', entry: string): string {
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
      return `[谢粉丝团] ${who} 加入了${event.giftName || '粉丝团'}——用一句话感谢（${speakRule}）${lengthRule}。`
    }
    return `[谢关注] ${who} 关注了直播——用一句话欢迎（${speakRule}）${lengthRule}。`
  }

  /** D116：观众身份标签（见 identity.ts）；礼物窗、弹幕窗、事件日志、谢礼提示词同一拼法。
   *  uid=0 是协议解析失败/平台隐去的「不知道是谁」——不写成 [UID:0]（那会把所有匿名观众并成
   *  一个人），标签只剩昵称 = 身份不明，模型按「没有 ID 标签的不能当成昨天那个人」处理。 */
  private personLabel(event: DouyinEvent): string {
    return personLabel('douyin', event.uid && event.uid !== '0' ? event.uid : null, event.uname)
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

export const name = 'dsh-pet-suite-douyin'
export const inject = ['sessionController']

export function apply(ctx: HostContext, rawConfig: unknown): void {
  let cfg = normalizeDouyinLiveConfig(rawConfig)
  let impl: DouyinLiveServiceImpl | undefined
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
      const syntheticSession = `live-dy-event:${entry}:${runId}`
      const seq = (eventSeq.get(syntheticSession) ?? 0) + 1
      eventSeq.set(syntheticSession, seq)
      log.record(binding.slotId, {
        at, sessionId: syntheticSession, entry, role: 'event', text, seq,
      })
    }
    impl = new DouyinLiveServiceImpl(core, ctx, core.chat, cfg, undefined, conversationSink)
    setDouyinLiveService(impl)

    // volatile 热更新：闸门参数即时生效（窗口状态重建）；房间号 / Cookie 变更即重连。
    ctx.on('loader/volatile-update', () => {
      cfg = normalizeDouyinLiveConfig(rawConfig)
      impl?.reconfigure(cfg)
    })

    impl.syncTransport()
    ctx.logger?.info?.(
      `[pet-suite:douyin] 直播组件已装载（enabled=${cfg.enabled}，roomId=${cfg.roomId || '未配置'}，` +
      `主人UID=${cfg.ownerUid || '未配'}，抽样=${cfg.sampleRate}）`,
    )
  }

  ctx.effect(() => () => {
    disposed = true
    if (timer) clearTimeout(timer)
    impl?.stop()
    if (impl && getDouyinLiveService() === impl) setDouyinLiveService(undefined)
  }, 'dsh-pet-suite-douyin: lifecycle')

  const core = getPetCore()
  if (core) {
    start(core)
    return
  }
  // cordis 并行 fiber 装载：本行可能比 core 行先跑，同步 throw 会把「竞态」变成
  // 「本行永久未激活」。有界轮询等 core 出现（100ms × 50 = 5s），等不到才显式放弃。
  ctx.logger?.warn?.('[pet-suite:douyin] core 行尚未装载（boot 装载竞态）——100ms 轮询等待，至多 5s')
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
      ctx.logger?.warn?.('[pet-suite:douyin] 等待 core 行装载超时（5s）——本行未挂载；检查 core 行是否激活后重启')
      return
    }
    timer = setTimeout(wait, 100)
  }
  timer = setTimeout(wait, 100)
}
