/**
 * 主动唤醒（R26，推翻 D7）：按对话勾选，到期在该对话的真实 DSH 会话里注入一回合
 * 唤醒指令，她说的那句发回这条对话所属的通道——QQ 不带 msg_id（官方 = 主动消息），
 * 桌宠进待取件（`POST /pet/v1/proactive/claim` 取走后气泡 + 朗读）。
 *
 * - 对象 = (入口, 档) 对话。哪些对话开、各自的计数与留痕落 store 顶层键 `proactive`；
 *   人格 / 记忆 / 字数 / 模型 / 工具白名单都是那条会话本来就有的，这里不另配。
 * - 调度、生成都在 DSH（唯一大脑）：60 秒一跳，纯内存判定，到期才花钱。桌宠只取件呈现。
 * - 指令行不是主人的话：requestId 前缀 `pet-proactive-` → `user/message` 的
 *   `source.rpcId` 带前缀（hostservices 实证）→ 档内对话日志 / 蒸馏喂料 / 聊天窗历史
 *   三处按 isProactiveEvent 跳过，只留她说的那句。
 */

import {
  dayKeyOf,
  PET_ENTRIES,
  type EntryId,
  type PetData,
  type ProactiveConvState,
  type ProactiveOutboxItem,
  type ProactiveStatus,
  type Slot,
} from './model.js'
import { entryLabel, sessionTitleFor } from './sessionmap.js'
import { TurnCollector, type ChatHub, type CollectorResult } from './chat.js'
import type { ConversationLog } from './conversationlog.js'
import type { PetStore } from './store.js'
import type { SessionControllerLike } from './hostservices.js'

// ── 配置（core config 的 proactive 块；归一在 config.ts 里调用） ─────────────

export interface ProactiveConfig {
  enabled: boolean
  /** 距「上次有人说话 / 上次主动」多久之后才可能主动（分钟，闭区间内随机）。 */
  minIntervalMin: number
  maxIntervalMin: number
  /** 免打扰时段（本地时区 HH:MM；起 > 止 = 跨夜；起 = 止 = 不启用）。 */
  quietStart: string
  quietEnd: string
  /** 连续主动之后这个对话里没人回过话的上限。 */
  maxUnanswered: number
  /** 每个对话每天最多主动几次。 */
  dailyLimit: number
  /** 唤醒指令模板（作为一回合用户消息送进会话）。 */
  prompt: string
}

export const PROACTIVE_INTERVAL_MIN_MIN = 10
export const PROACTIVE_INTERVAL_MIN_MAX = 24 * 60
export const PROACTIVE_CAP_MAX = 50
export const PROACTIVE_PROMPT_MAX = 4000

// 默认指令只给「多久没人说话 / 连续几次没人回」两个事实——入口名与档名是内部叫法，
// 说给她听容易被顺嘴带出来（入口与记忆本来就在人格上下文里）。两个占位符仍可在自定义模板里用。
export const DEFAULT_PROACTIVE_PROMPT = [
  '【主动唤醒】现在是 {{current_time}}。这条不是对方发来的消息，是系统发来的触发信号：这个对话里，上一次有人说话是 {{idle}}之前；你之前主动开口之后一直没人回应的次数是 {{unanswered}}（0 表示这是最近一次对话之后的第一句）。',
  '',
  '请以你自己的身份，主动说一句话把话头接起来——像你忽然想起对方、或者心里正惦记着什么事那样自然。可以接着之前聊过的事往下说，也可以是此刻的真实念头。',
  '要求：',
  '1. 只输出你要说的那一句话本身。不要复述、解释或回应这条指令，不要提到「系统」「触发信号」「被要求」。',
  '2. 按你平时在这里的说话方式：贴合你的人设、你和对方的关系、你记得的关于对方的事。',
  '3. 篇幅和平时聊天一样，一次别说太多。',
].join('\n')

function valueOf<T>(input: unknown): T | undefined {
  if (input !== null && typeof input === 'object' && typeof (input as { get?: unknown }).get === 'function') {
    return (input as { get: () => T }).get()
  }
  return input as T | undefined
}

/** 'HH:MM' → 当日第几分钟；非法 = undefined。 */
export function parseClock(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!m) return undefined
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) return undefined
  return hour * 60 + minute
}

/** proactive 配置块的防御归一（缺键回出厂、越界钳制、min>max 对调、非法时刻回出厂）。 */
export function normalizeProactiveConfig(raw: unknown): ProactiveConfig {
  const src = valueOf<Record<string, unknown>>(raw)
  const source = src && typeof src === 'object' ? src : {}
  const num = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(value)
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback
  }
  let minIntervalMin = num(source.minIntervalMin, 60, PROACTIVE_INTERVAL_MIN_MIN, PROACTIVE_INTERVAL_MIN_MAX)
  let maxIntervalMin = num(source.maxIntervalMin, 360, PROACTIVE_INTERVAL_MIN_MIN, PROACTIVE_INTERVAL_MIN_MAX)
  if (minIntervalMin > maxIntervalMin) [minIntervalMin, maxIntervalMin] = [maxIntervalMin, minIntervalMin]
  const clockOk = parseClock(source.quietStart) !== undefined && parseClock(source.quietEnd) !== undefined
  const prompt = typeof source.prompt === 'string' && source.prompt.trim()
    ? source.prompt.trim().slice(0, PROACTIVE_PROMPT_MAX)
    : DEFAULT_PROACTIVE_PROMPT
  return {
    enabled: source.enabled === true,
    minIntervalMin,
    maxIntervalMin,
    quietStart: clockOk ? String(source.quietStart).trim() : '23:00',
    quietEnd: clockOk ? String(source.quietEnd).trim() : '08:00',
    maxUnanswered: num(source.maxUnanswered, 3, 1, PROACTIVE_CAP_MAX),
    dailyLimit: num(source.dailyLimit, 5, 1, PROACTIVE_CAP_MAX),
    prompt,
  }
}

// ── 常量与纯函数 ─────────────────────────────────────────────────────────────

/** 主动唤醒回合的 requestId 前缀——它就是 `user/message.source.rpcId`，三处读取面据此认出指令行。 */
export const PROACTIVE_REQUEST_PREFIX = 'pet-proactive-'
/** 调度节拍（setInterval + unref，蒸馏 tick 同款；不用 ctx.interval）。 */
export const PROACTIVE_TICK_MS = 60_000
/** 桌宠待发消息多久没人取就作废（晚了再说就不对了）。 */
export const PROACTIVE_OUTBOX_TTL_MS = 30 * 60_000
/** 上次失败 / 没产出文本后的冷却（照蒸馏 AUTO_RETRY_COOLDOWN_MS）。没产出文本也算：它同样
 *  花了一次模型调用，不计次又不冷却的话会每个间隔白试一轮。 */
export const PROACTIVE_ERROR_COOLDOWN_MS = 6 * 60 * 60_000
/** 这个会话 60 秒内还有新消息就不插入（不和正聊到一半的对话抢）。 */
export const PROACTIVE_QUIET_MS = 60_000
/** 重启后从档内对话日志回看多少行来补「上次有人说话」（每档一行数上限即日志上限）。 */
const CONVERSATION_LOOKBACK = 5000

export type ProactiveDelivery = 'qq' | 'pet'

/** 这条会话事件是不是主动唤醒的指令行（user/message 且 source.rpcId 带前缀）。 */
export function isProactiveEvent(event: unknown): boolean {
  if (!event || typeof event !== 'object') return false
  const e = event as { type?: unknown; data?: { source?: { rpcId?: unknown } } }
  if (e.type !== 'user/message' || !e.data || typeof e.data !== 'object') return false
  const rpcId = e.data.source?.rpcId
  return typeof rpcId === 'string' && rpcId.startsWith(PROACTIVE_REQUEST_PREFIX)
}

/** 从会话事件列表里滤掉指令行（聊天窗历史用；非事件对象原样通过）。 */
export function filterProactiveEvents<T>(events: readonly T[]): T[] {
  return events.filter((event) => !isProactiveEvent(event))
}

/** 现在是否在免打扰时段内（起含、止不含；起 > 止 = 跨夜；起 = 止 或非法 = 不启用）。 */
export function isQuietTime(start: string, end: string, now: number): boolean {
  const from = parseClock(start)
  const to = parseClock(end)
  if (from === undefined || to === undefined || from === to) return false
  const d = new Date(now)
  const minute = d.getHours() * 60 + d.getMinutes()
  return from < to ? minute >= from && minute < to : minute >= from || minute < to
}

/** 区间内随机一个等待时长（min>max 先对调；rand 给测试注入）。 */
export function pickWaitMs(minMin: number, maxMin: number, rand: () => number = Math.random): number {
  const lo = Math.min(minMin, maxMin) * 60_000
  const hi = Math.max(minMin, maxMin) * 60_000
  const r = Math.min(1, Math.max(0, rand()))
  return Math.round(lo + (hi - lo) * r)
}

export function formatClock(now: number): string {
  const d = new Date(now)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

function formatFull(now: number): string {
  const d = new Date(now)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${formatClock(now)}`
}

/** 时长 → 人话（指令里的 {{idle}}）。 */
export function formatIdle(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (minutes < 1) return '不到 1 分钟'
  if (hours === 0) return `${rest} 分钟`
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`
}

export interface ProactivePromptVars {
  now: number
  idleMs: number
  unanswered: number
  entry: string
  slot: string
}

/** 渲染唤醒指令模板；不认识的占位符原样保留（用户手写错了能在指令里看见）。 */
export function renderProactivePrompt(template: string, vars: ProactivePromptVars): string {
  const table = new Map<string, string>([
    ['{{current_time}}', formatClock(vars.now)],
    ['{{idle}}', formatIdle(vars.idleMs)],
    ['{{unanswered}}', String(vars.unanswered)],
    ['{{entry}}', vars.entry],
    ['{{slot}}', vars.slot],
  ])
  return template.replace(/\{\{\w+\}\}/g, (mark) => table.get(mark) ?? mark)
}

/** 入口能不能主动发、走哪条通道：桌宠四条 = 待取件；主人私聊与 QQ 群 = QQ；其余不发。 */
export function deliveryKindOf(entry: string): ProactiveDelivery | undefined {
  if ((PET_ENTRIES as readonly string[]).includes(entry)) return 'pet'
  if (entry === 'qq-private' || entry.startsWith('qq-group:') || entry.startsWith('qq-official-group:')) return 'qq'
  return undefined
}

/** 不能主动发的原因（设置页清单与命令共用一个口径）。 */
export function deliveryReasonOf(entry: string): string | undefined {
  if (deliveryKindOf(entry)) return undefined
  if (entry.startsWith('live:')) return '直播入口不主动发消息（插件发不了弹幕）'
  if (entry.startsWith('dm:')) return '非主人的私聊不主动发消息'
  return '这个入口不支持主动发消息'
}

// ── 服务 ─────────────────────────────────────────────────────────────────────

/** QQ row 提供给主动唤醒的发送面（桌宠入口不走它，走待取件）。 */
export interface ProactiveChannel {
  /** 占该入口的忙线窗；false = 正在回复，不插入。 */
  acquire?(entry: string): boolean
  /** 关忙线窗并接上期间排到的主人待办（与 finishTurn 同逻辑）。 */
  release?(entry: string): void
  /** 现在能不能往这个入口发；不能时给原因。 */
  capability(entry: string): { ok: boolean; reason?: string }
  /** 发送（主动消息不带 msg_id）；抛错 = 失败，调用方落状态 + 审计。
   *  按 QQ 行的输出模式发（text / voice / text+voice，与聊天回复同一条路）；voiceError 非空 =
   *  这一条语音没发出去（voice 模式下已补发文本，其余模式只留痕）。 */
  deliver(entry: string, text: string): Promise<{ voiceError?: string } | void>
}

export interface ProactiveDeps {
  store: PetStore
  sessions: { resolve(entry: EntryId): Promise<{ sessionId: string }> }
  sessionController?: Pick<SessionControllerLike, 'prompt' | 'selectModel'>
  chat: ChatHub
  conversations: ConversationLog
  config(): ProactiveConfig
  /** 这条入口发纯文本消息该用的模型（与发消息同口径，D151 modelForPrompt）；缺省 = 不动会话模型。 */
  chatModelOf?(entry: string): { provider: string; model: string } | undefined
  /** QQ 通道；缺席 = QQ 通道未运行。 */
  qq(): ProactiveChannel | undefined
  /** 桌宠是否在线（任意桌宠客户端 TTL 内有请求）。 */
  petOnline(): boolean
  /** 测试接缝：替掉「起回合收结果」（默认 = TurnCollector + sessionController.prompt）。 */
  generate?(sessionId: string, requestId: string, prompt: string): Promise<CollectorResult>
  clock?(): number
  rand?(): number
  log?(level: 'info' | 'warn' | 'error', message: string): void
  audit?(actor: string, entry: string, action: string, result: 'ok' | 'error', detail?: string): void
}

export type ProactiveOutcome =
  | { ok: true; code: '' | 'queued'; message: string; text: string }
  | { ok: false; code: 'busy' | 'missing' | 'skipped' | 'error' | 'empty' | 'pending'; message: string }

/** 设置页清单的一行（overview.proactive.conversations）。 */
export interface ProactiveConversationView {
  key: string
  entry: string
  entryLabel: string
  slotId: string
  slotName: string
  sessionId: string
  title: string
  delivery: ProactiveDelivery | 'none'
  deliveryReason?: string
  selectable: boolean
  enabled: boolean
  unanswered: number
  usedToday: number
  lastRunAt: number | null
  lastStatus: ProactiveStatus | null
  lastError: string | null
  nextAt: number | null
  pending: boolean
}

interface ProactiveTarget {
  key: string
  entry: string
  slotId: string
  slot: Slot
  sessionId: string
}

/** (入口, 档) 键 → 当前有效目标：入口仍绑这个档、映射记录还在。入口改绑后的旧键 = undefined。 */
export function resolveProactiveTarget(data: PetData, key: string): ProactiveTarget | undefined {
  const bar = key.indexOf('|')
  if (bar <= 0) return undefined
  const entry = key.slice(0, bar)
  const slotId = key.slice(bar + 1)
  const slot = data.slots[slotId]
  const record = data.sessionMap[key]
  if (!slot || !record?.sessionId || data.bindings[entry]?.slotId !== slotId) return undefined
  return { key, entry, slotId, slot, sessionId: record.sessionId }
}

/** 没有记录的对话：未勾选、零计数。手动「立即唤醒」落在没勾选的对话上时用它落结果——
 *  一次性的手动不能把这条对话顺手变成「已勾选」（勾选只能是用户的显式动作）。 */
function blankState(): ProactiveConvState {
  return { enabled: false, unanswered: 0, day: '', used: 0 }
}

/** 用户勾选一条从没记录过的对话时的初始状态。 */
function emptyState(): ProactiveConvState {
  return { ...blankState(), enabled: true }
}

const STATUS_LABEL: Record<ProactiveStatus, string> = {
  sent: '已发送',
  queued: '等桌宠来取',
  error: '失败',
  empty: '没有产出文本',
  stale: '桌宠没来取，已作废',
}

export class ProactiveService {
  private readonly running = new Set<string>()
  /** sessionId → 最近一次有人说话的时间（内存；进程重启后从档内对话日志补）。 */
  private readonly lastActivityAt = new Map<string, number>()
  private readonly activityLookedUp = new Set<string>()
  /** 键 → 上次掷出的等待时长与它对应的起点；起点变了才重掷（不逐条消息写盘）。 */
  private readonly schedule = new Map<string, { anchor: number; waitMs: number }>()

  constructor(private readonly deps: ProactiveDeps) {}

  private now(): number {
    return this.deps.clock?.() ?? Date.now()
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.deps.log?.(level, `[pet-suite][proactive] ${message}`)
  }

  // ── 勾选 / 状态面 ───────────────────────────────────────────────────────

  /** 勾选 / 取消某条对话。只接受能主动发的入口；取消 = 清掉这条对话的状态。 */
  setTarget(key: string, enabled: boolean, actor = 'admin'): { ok: boolean; error?: string; note?: string } {
    const data = this.deps.store.get()
    const target = resolveProactiveTarget(data, key)
    if (!target) return { ok: false, error: `对话不存在（或入口已改绑到别的档）：${key}` }
    const label = `${entryLabel(target.entry as EntryId)}（档 ${target.slot.name}）`
    if (enabled) {
      const reason = deliveryReasonOf(target.entry)
      if (reason) return { ok: false, error: reason }
      if (data.proactive[key]?.enabled) return { ok: true, note: `${label} 已经开着主动唤醒` }
      this.deps.store.mutate((draft) => {
        const prev = draft.proactive[key]
        draft.proactive[key] = prev ? { ...prev, enabled: true } : emptyState()
      })
      this.schedule.delete(key)
      this.deps.audit?.(actor, target.entry, 'proactive.target', 'ok', 'on')
      return { ok: true, note: `已开启 ${label} 的主动唤醒：从没人说话满一个间隔后起，她会在这里主动说一句` }
    }
    if (!data.proactive[key]) return { ok: true, note: `${label} 本来就没开` }
    this.deps.store.mutate((draft) => {
      delete draft.proactive[key]
    })
    this.schedule.delete(key)
    this.deps.audit?.(actor, target.entry, 'proactive.target', 'ok', 'off')
    return { ok: true, note: `已关闭 ${label} 的主动唤醒` }
  }

  /** 删档 / 重置入口会话时一并清掉这条对话的状态（否则重建同名档会继承旧计数）。 */
  forget(key: string): void {
    if (!this.deps.store.get().proactive[key]) return
    this.deps.store.mutate((draft) => {
      delete draft.proactive[key]
    })
    this.schedule.delete(key)
  }

  /** 下次最早可能主动的时间；没开 / 没人说过话 = null。 */
  nextAtOf(key: string): number | null {
    const data = this.deps.store.get()
    const target = resolveProactiveTarget(data, key)
    const state = data.proactive[key]
    if (!target || !state?.enabled) return null
    const anchor = this.anchorOf(target, state)
    if (anchor === undefined) return null
    return anchor + this.waitFor(key, anchor, this.deps.config())
  }

  /** 设置页清单：每个 (入口, 档) 对话一行，入口已改绑的旧会话不列。 */
  listConversations(): ProactiveConversationView[] {
    const data = this.deps.store.get()
    const today = dayKeyOf(this.now())
    const rows: ProactiveConversationView[] = []
    for (const key of Object.keys(data.sessionMap).sort()) {
      const target = resolveProactiveTarget(data, key)
      if (!target) continue
      const state = data.proactive[key]
      const kind = deliveryKindOf(target.entry)
      rows.push({
        key,
        entry: target.entry,
        entryLabel: entryLabel(target.entry as EntryId),
        slotId: target.slotId,
        slotName: target.slot.name,
        sessionId: target.sessionId,
        title: data.sessionMap[key]?.title ?? sessionTitleFor(target.entry as EntryId),
        delivery: kind ?? 'none',
        ...(kind ? {} : { deliveryReason: deliveryReasonOf(target.entry) ?? '这个入口不支持主动发消息' }),
        selectable: Boolean(kind),
        enabled: state?.enabled === true,
        unanswered: state?.unanswered ?? 0,
        usedToday: state && state.day === today ? state.used : 0,
        lastRunAt: state?.lastRunAt ?? null,
        lastStatus: state?.lastStatus ?? null,
        lastError: state?.lastError ?? null,
        nextAt: state?.enabled ? this.nextAtOf(key) : null,
        pending: Boolean(state?.outbox),
      })
    }
    // 能勾的排前面，不能主动的（他人私聊 / 直播窗）沉底；两组各自按入口 id
    rows.sort((a, b) => Number(b.selectable) - Number(a.selectable) || a.key.localeCompare(b.key))
    return rows
  }

  /** `/pet 主动唤醒 状态` 的文本。 */
  statusText(key: string): string {
    const data = this.deps.store.get()
    const target = resolveProactiveTarget(data, key)
    if (!target) return '这条对话不存在（或入口已改绑到别的档）'
    const state = data.proactive[key]
    const label = entryLabel(target.entry as EntryId)
    const kind = deliveryKindOf(target.entry)
    if (!state?.enabled) {
      return kind
        ? `「${label}」未开启主动唤醒（/pet 主动唤醒 开）`
        : `「${label}」不支持主动唤醒：${deliveryReasonOf(target.entry)}`
    }
    const cfg = this.deps.config()
    const today = dayKeyOf(this.now())
    const lines = [`「${label}」已开启主动唤醒（发出方式：${kind === 'pet' ? '桌宠气泡 + 朗读' : 'QQ 消息，按 QQ 行的输出模式发文本 / 语音'}）`]
    if (!cfg.enabled) lines.push('总开关未开：到 设置 → 鲸鱼娘 → 聊天配置 → 主动唤醒 打开')
    lines.push(`上次：${state.lastRunAt ? `${formatFull(state.lastRunAt)} ${STATUS_LABEL[state.lastStatus ?? 'sent']}` : '还没主动过'}`)
    const next = this.nextAtOf(key)
    if (next !== null) lines.push(`下次最早：${formatFull(next)}（间隔 ${cfg.minIntervalMin}–${cfg.maxIntervalMin} 分钟，免打扰 ${cfg.quietStart}–${cfg.quietEnd}）`)
    else lines.push('这个对话还没人说过话：有人说过第一句之后才开始计时')
    lines.push(`连续没人回：${state.unanswered}/${cfg.maxUnanswered}；今天 ${state.day === today ? state.used : 0}/${cfg.dailyLimit}`)
    if (state.lastError) lines.push(`上次出错：${state.lastError}`)
    if (state.outbox) lines.push('有一条主动消息在等桌宠来取')
    // 运行时门槛优先（它连手动也拦），其次才是自动触发的时间 / 额度条件
    const gate = this.runtimeGate(target, key, this.now())
    const reason = gate?.message ?? this.evaluate(target, state, cfg, this.now())
    if (reason) lines.push(`现在发了也不出去：${reason}`)
    return lines.join('\n')
  }

  // ── 调度 ─────────────────────────────────────────────────────────────────

  /** sessionId → 最近一次有人说话的时间；不知道时去档内对话日志里找一次（之后只靠监听）。 */
  private activityOf(target: ProactiveTarget): number | undefined {
    const known = this.lastActivityAt.get(target.sessionId)
    if (known !== undefined) return known
    if (this.activityLookedUp.has(target.sessionId)) return undefined
    this.activityLookedUp.add(target.sessionId)
    try {
      const rows = this.deps.conversations.recent(target.slotId, CONVERSATION_LOOKBACK)
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i]
        if (!row || row.sessionId !== target.sessionId || row.role !== 'user') continue
        this.lastActivityAt.set(target.sessionId, row.at)
        return row.at
      }
    } catch (error) {
      this.log('warn', `读档内对话日志失败（档 ${target.slotId}）：${error instanceof Error ? error.message : String(error)}`)
    }
    return undefined
  }

  /** 计时起点 = 「上次有人说话」与「上次主动」里较晚的那个；都没有 = 这个对话还没人说过话。 */
  private anchorOf(target: ProactiveTarget, state: ProactiveConvState): number | undefined {
    const activity = this.activityOf(target)
    const candidates = [activity, state.lastRunAt].filter((value): value is number => typeof value === 'number' && value > 0)
    return candidates.length ? Math.max(...candidates) : undefined
  }

  private waitFor(key: string, anchor: number, cfg: ProactiveConfig): number {
    const hit = this.schedule.get(key)
    if (hit && hit.anchor === anchor) return hit.waitMs
    const waitMs = pickWaitMs(cfg.minIntervalMin, cfg.maxIntervalMin, this.deps.rand)
    this.schedule.set(key, { anchor, waitMs })
    return waitMs
  }

  /** 自动到期的全部条件；返回 undefined = 该发了，否则是不发的原因。 */
  private evaluate(target: ProactiveTarget, state: ProactiveConvState, cfg: ProactiveConfig, now: number): string | undefined {
    if (this.running.has(target.key)) return '这条对话的主动唤醒正在进行'
    if (!cfg.enabled) return '主动唤醒总开关未开'
    if (!state.enabled) return '这条对话没有勾选主动唤醒'
    const anchor = this.anchorOf(target, state)
    if (anchor === undefined) return '这个对话还没人说过话'
    if ((state.lastStatus === 'error' || state.lastStatus === 'empty') && state.lastRunAt !== undefined && now - state.lastRunAt < PROACTIVE_ERROR_COOLDOWN_MS) {
      return state.lastStatus === 'empty' ? '上一轮没有产出文本，冷却 6 小时' : '上次失败了，冷却 6 小时'
    }
    if (now < anchor + this.waitFor(target.key, anchor, cfg)) return '还没到间隔'
    if (isQuietTime(cfg.quietStart, cfg.quietEnd, now)) return '免打扰时段'
    if (state.unanswered >= cfg.maxUnanswered) return '连续主动后一直没人回，等有人说话'
    if (state.day === dayKeyOf(now) && state.used >= cfg.dailyLimit) return '今天的次数用完了'
    if (state.outbox) return '上一条主动消息桌宠还没取走'
    return undefined
  }

  /** 一跳：把所有到期对话各跑一次；返回时全部已收尾（core 用 setInterval 调，测试直接 await）。 */
  async tick(): Promise<void> {
    const cfg = this.deps.config()
    if (!cfg.enabled) return
    const data = this.deps.store.get()
    const now = this.now()
    const due: string[] = []
    for (const [key, state] of Object.entries(data.proactive)) {
      if (!state.enabled || this.running.has(key)) continue
      const target = resolveProactiveTarget(data, key)
      if (!target || !deliveryKindOf(target.entry)) continue
      if (this.evaluate(target, state, cfg, now) === undefined) due.push(key)
    }
    await Promise.all(due.map((key) => this.run(key).then((outcome) => {
      if (!outcome.ok && outcome.code === 'error') this.log('warn', `主动唤醒未完成（${key}）：${outcome.message}`)
    })))
  }

  /**
   * 自动与手动共用的运行时门槛（自动触发另有 evaluate 那一套时间 / 额度条件）。返回 undefined =
   * 可以起回合；否则给出原因——QQ 上「立即」是先回执后后台跑的，`/pet 主动唤醒 状态` 也靠它
   * 解释「为什么现在发了也不出去」，不让失败静默（红线 7）。
   */
  private runtimeGate(target: ProactiveTarget, key: string, now: number): { code: 'pending' | 'skipped'; message: string } | undefined {
    if (this.deps.store.get().proactive[key]?.outbox) {
      return { code: 'pending', message: '上一条主动消息桌宠还没取走（桌宠离线？），稍后再试' }
    }
    if (deliveryKindOf(target.entry) === 'qq') {
      const channel = this.deps.qq()
      if (!channel) return { code: 'skipped', message: 'QQ 通道未运行' }
      const capability = channel.capability(target.entry)
      if (!capability.ok) return { code: 'skipped', message: capability.reason ?? 'QQ 通道现在发不了消息' }
    } else if (!this.deps.petOnline()) {
      return { code: 'skipped', message: '桌宠不在线，先不生成（免得生成出来没人看）' }
    }
    const activity = this.activityOf(target)
    if (activity !== undefined && now - activity < PROACTIVE_QUIET_MS) {
      return { code: 'skipped', message: `这条对话 ${PROACTIVE_QUIET_MS / 1000} 秒内还有新消息，先不打扰` }
    }
    return undefined
  }

  // ── 执行 ─────────────────────────────────────────────────────────────────

  /**
   * 在这条对话的真实会话里起一回合并发出去。manual = 用户点的「立即唤醒」：
   * 跳过间隔 / 免打扰 / 上限，也不占自动额度；能不能发、忙不忙、60 秒内有没有新消息照样看。
   */
  async run(key: string, opts: { manual?: boolean; actor?: string } = {}): Promise<ProactiveOutcome> {
    const now = this.now()
    if (this.running.has(key)) return { ok: false, code: 'busy', message: '这条对话的主动唤醒正在进行' }
    const data = this.deps.store.get()
    const target = resolveProactiveTarget(data, key)
    if (!target) return { ok: false, code: 'missing', message: '对话不存在，或入口已经改绑到别的档' }
    const state = data.proactive[key] ?? blankState()
    const cfg = this.deps.config()
    const manual = opts.manual === true
    const kind = deliveryKindOf(target.entry)
    if (!kind) return { ok: false, code: 'skipped', message: deliveryReasonOf(target.entry) ?? '这个入口不支持主动发消息' }
    if (!manual) {
      if (!state.enabled) return { ok: false, code: 'skipped', message: '这条对话没有勾选主动唤醒' }
      const reason = this.evaluate(target, state, cfg, now)
      if (reason) return { ok: false, code: 'skipped', message: reason }
    }
    const gate = this.runtimeGate(target, key, now)
    if (gate) return { ok: false, code: gate.code, message: gate.message }
    // 过了门槛：QQ 入口此刻一定有通道（门槛里查过）
    const channel = this.deps.qq()

    this.running.add(key)
    let acquired = false
    try {
      if (kind === 'qq' && channel) {
        // 先占忙线窗再生成：期间主人发来的消息由闸门记成待办，放窗时接上（与 finishTurn 同逻辑）。
        acquired = channel.acquire ? channel.acquire(target.entry) : true
        if (!acquired) return { ok: false, code: 'busy', message: '这个入口正在回复，不插入主动消息' }
      }
      const { sessionId } = await this.deps.sessions.resolve(target.entry as EntryId)
      // resolve 按入口「当前」的绑定走；恰在此刻被改绑到别的档的话，拿到的就不是这条对话的会话——不发。
      if (sessionId !== target.sessionId) {
        return { ok: false, code: 'missing', message: '入口刚改绑到别的档，这次不发了' }
      }
      await this.pinModel(target, sessionId)
      const activity = this.activityOf(target)
      const idleMs = activity !== undefined
        ? Math.max(0, now - activity)
        : state.lastRunAt !== undefined ? Math.max(0, now - state.lastRunAt) : 0
      const prompt = renderProactivePrompt(cfg.prompt, {
        now,
        idleMs,
        unanswered: state.unanswered,
        entry: entryLabel(target.entry as EntryId),
        slot: target.slot.name,
      })
      const requestId = `${PROACTIVE_REQUEST_PREFIX}${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      const route = `${manual ? '手动 ' : ''}${kind === 'qq' ? '发 QQ' : '进桌宠待取件'}`
      const result = await this.generate(sessionId, requestId, prompt)
      if (!result.ok) {
        this.fail(target, result.message || result.code || '生成失败', now)
        return { ok: false, code: 'error', message: `生成失败：${result.message || result.code}` }
      }
      const text = result.text.trim()
      if (!text) {
        this.fail(target, '这一轮没有产出文本', now, 'empty')
        return { ok: false, code: 'empty', message: '她这一轮没有产出文本，没有发送' }
      }
      if (kind === 'pet') {
        const item: ProactiveOutboxItem = { id: requestId, text, createdAt: now }
        this.commit(target, now, manual, 'queued', (draftState) => { draftState.outbox = item })
        this.deps.audit?.('proactive', target.entry, 'proactive.run', 'ok', route)
        // 桌宠此刻本来就在快轮询（有对话勾选着）= 几秒内冒泡；否则它一分钟才来取一次——
        // 手动试的这一句要等一等，先说清楚免得以为没生效
        const soon = this.anyPetEnabled(this.deps.store.get())
        return {
          ok: true,
          code: 'queued',
          message: soon
            ? `已放进桌宠待取件（几秒内冒泡）：${text}`
            : `已放进桌宠待取件（没有桌宠对话开着主动唤醒，桌宠一分钟才来取一次，最迟一分钟后冒泡；勾选这条对话后改成几秒）：${text}`,
          text,
        }
      }
      const sent = await channel!.deliver(target.entry, text)
      this.commit(target, now, manual, 'sent')
      this.deps.audit?.('proactive', target.entry, 'proactive.run', 'ok', route)
      // QQ 行是 voice 模式而语音没发出去时，文本已经补发了——把原因说出来，不让降级静默（红线 7）
      const voiceError = typeof sent === 'object' && sent ? sent.voiceError : undefined
      return {
        ok: true,
        code: '',
        message: voiceError ? `已发送（语音没发出去，按输出模式改为文本）：${text}——${voiceError}` : `已发送：${text}`,
        text,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.fail(target, message, now)
      return { ok: false, code: 'error', message: `发送失败：${message}` }
    } finally {
      if (acquired && channel) {
        acquired = false
        try {
          channel.release?.(target.entry)
        } catch (error) {
          this.log('warn', `放忙线窗失败（${target.entry}）：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      this.running.delete(key)
    }
  }

  /** 成功：记时间与结果；自动触发才计未回复数与当日次数。 */
  private commit(target: ProactiveTarget, now: number, manual: boolean, status: ProactiveStatus, patch?: (state: ProactiveConvState) => void): void {
    this.deps.store.mutate((draft) => {
      const state = draft.proactive[target.key] ?? blankState()
      state.lastRunAt = now
      state.lastStatus = status
      delete state.lastError
      if (!manual) {
        const day = dayKeyOf(now)
        state.unanswered += 1
        state.used = state.day === day ? state.used + 1 : 1
        state.day = day
      }
      patch?.(state)
      draft.proactive[target.key] = state
    })
    this.schedule.delete(target.key)
  }

  /** 在这条会话上落模型（与发消息同口径，D151）：纯文本 → 聊天模型（档绑定 > 链首），免得
   *  上一轮带图落下的视觉模型残留到这一句。视觉入口（pet-shot / pet-screen）modelForPrompt
   *  返回 undefined = 不动，沿用那条会话自己的视觉模型。失败只留痕、沿用当前模型。 */
  private async pinModel(target: ProactiveTarget, sessionId: string): Promise<void> {
    const binding = this.deps.chatModelOf?.(target.entry)
    const sc = this.deps.sessionController
    if (!binding || !sc?.selectModel) return
    try {
      await sc.selectModel({ sessionId, provider: binding.provider, model: binding.model })
    } catch (error) {
      this.log('warn', `会话模型切换失败（沿用当前模型）：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 失败：记时间与原因（不计数）；6 小时冷却从这里算。没产出文本记 empty，其余记 error。 */
  private fail(target: ProactiveTarget, reason: string, now: number, status: ProactiveStatus = 'error'): void {
    this.deps.store.mutate((draft) => {
      const state = draft.proactive[target.key] ?? blankState()
      state.lastRunAt = now
      state.lastStatus = status
      state.lastError = reason.slice(0, 300)
      draft.proactive[target.key] = state
    })
    this.schedule.delete(target.key)
    this.deps.audit?.('proactive', target.entry, 'proactive.run', 'error', reason.slice(0, 200))
    this.log('warn', `主动唤醒未完成（${target.key}）：${reason}`)
  }

  /** 起一回合并收结果（蒸馏 generate 同款：hub 收集器 + prompt 入队）。 */
  private generate(sessionId: string, requestId: string, prompt: string): Promise<CollectorResult> {
    if (this.deps.generate) return this.deps.generate(sessionId, requestId, prompt)
    return new Promise<CollectorResult>((resolve) => {
      const collector = new TurnCollector(sessionId, requestId, this.deps.chat, resolve, (message) => this.log('info', message))
      this.deps.chat.register(collector)
      void (async () => {
        try {
          const sc = this.deps.sessionController
          if (!sc?.prompt) throw new Error('sessionController.prompt 服务不可用（宿主注入缺失）')
          await sc.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] }, AbortSignal.timeout(15_000))
        } catch (error) {
          collector.fail('prompt-failed', error instanceof Error ? error.message : String(error))
        }
      })()
    })
  }

  // ── 会话事件监听（core 的全局 session/event 转进来） ──────────────────────

  /** 有人在这条会话里说话（指令行不算）→ 记活动时间；这条对话的「连续没人回」清零。 */
  onSessionEvent(sessionId: string, event: unknown): void {
    if (!event || typeof event !== 'object') return
    const e = event as { type?: unknown; time?: unknown; data?: { source?: { kind?: unknown } } }
    if (e.type !== 'user/message' || isProactiveEvent(event)) return
    const kind = e.data?.source?.kind
    if (typeof kind === 'string' && kind !== 'user') return // 宿主注入行（time-context 等），不是谁在说话
    const at = typeof e.time === 'number' && e.time > 0 ? e.time : this.now()
    this.lastActivityAt.set(sessionId, at)
    this.activityLookedUp.add(sessionId)
    const data = this.deps.store.get()
    for (const [key, state] of Object.entries(data.proactive)) {
      if (!state.unanswered) continue
      if (resolveProactiveTarget(data, key)?.sessionId !== sessionId) continue
      this.deps.store.mutate((draft) => {
        const current = draft.proactive[key]
        if (current) current.unanswered = 0
      })
    }
  }

  /** 这条入口上有人说话，但消息没进到她跟前（R26 追加：群里没 @ 她的普通聊天）。
   *  只把它算作「有人在说话」——推后下次最早的时间、60 秒内不插话；**不动**「连续没人回」
   *  的计数（那句数的是进到她这里的话），所以大家自顾自聊着也不会让她多开口。 */
  noteActivity(entry: string, at: number): void {
    const data = this.deps.store.get()
    for (const key of Object.keys(data.proactive)) {
      if (!key.startsWith(`${entry}|`)) continue
      const target = resolveProactiveTarget(data, key)
      if (!target) continue
      this.lastActivityAt.set(target.sessionId, at)
      this.activityLookedUp.add(target.sessionId)
    }
  }

  // ── 桌宠待取件 ───────────────────────────────────────────────────────────

  /**
   * 桌宠取走属于它的待发主动消息（返回即从状态里移除，不重复）。超过 30 分钟没人取的
   * 作废并留痕。不看这条对话勾没勾选——手动「立即唤醒」可以落在没勾选的对话上。
   *
   * enabled = 桌宠该走快轮询（见 petFastPoll）。
   */
  claimOutbox(): { enabled: boolean; items: Array<ProactiveOutboxItem & { entry: string; slotId: string }> } {
    const data = this.deps.store.get()
    const now = this.now()
    const items: Array<ProactiveOutboxItem & { entry: string; slotId: string }> = []
    const claimed: string[] = []
    const expired: string[] = []
    for (const [key, state] of Object.entries(data.proactive)) {
      const target = this.petTargetOf(data, key)
      if (!target || !state.outbox) continue
      if (now - state.outbox.createdAt > PROACTIVE_OUTBOX_TTL_MS) {
        expired.push(key)
        continue
      }
      items.push({ ...state.outbox, entry: target.entry, slotId: target.slotId })
      claimed.push(key)
    }
    if (claimed.length || expired.length) {
      this.deps.store.mutate((draft) => {
        for (const key of claimed) {
          const state = draft.proactive[key]
          if (state) delete state.outbox
        }
        for (const key of expired) {
          const state = draft.proactive[key]
          if (state) {
            delete state.outbox
            state.lastStatus = 'stale'
          }
        }
      })
    }
    for (const key of expired) {
      const bar = key.indexOf('|')
      this.deps.audit?.('proactive', key.slice(0, bar), 'proactive.outbox-expired', 'error', '桌宠 30 分钟没来取，这条主动消息作废')
    }
    // 按取件前的快照算：刚取走的那条让桌宠再多快轮询一轮（5 秒），下一轮回到实际节奏
    return { enabled: this.petFastPoll(data), items }
  }

  /**
   * 桌宠该不该快轮询（5 秒一次，否则 60 秒一次）：有桌宠对话勾选着，或有消息在等它来取。
   * 不看总开关——手动「立即唤醒」不受总开关管，桌宠得来得及取。
   */
  private petFastPoll(data: PetData): boolean {
    return this.anyPetEnabled(data) || Object.entries(data.proactive).some(([key, state]) =>
      Boolean(state.outbox) && this.petTargetOf(data, key) !== undefined)
  }

  /** 有没有桌宠对话勾选着（= 桌宠此刻本来就在快轮询）。 */
  private anyPetEnabled(data: PetData): boolean {
    return Object.entries(data.proactive).some(([key, state]) =>
      state.enabled && this.petTargetOf(data, key) !== undefined)
  }

  /** 这个键现在是「某条桌宠对话」才返回它的目标；入口改绑了 / 不是桌宠入口 = undefined。 */
  private petTargetOf(data: PetData, key: string): ProactiveTarget | undefined {
    const target = resolveProactiveTarget(data, key)
    return target && deliveryKindOf(target.entry) === 'pet' ? target : undefined
  }
}

type CtxLike = {
  on(event: string, cb: (a?: unknown, b?: unknown) => void): unknown
}

/** 全局 session/event → ProactiveService.onSessionEvent。返回 disposer。 */
export function bindProactive(ctx: CtxLike, service: ProactiveService, logWarn: (message: string) => void): () => void {
  const dispose = ctx.on('session/event', (session?: unknown, event?: unknown) => {
    try {
      const sessionId = typeof (session as { id?: unknown } | null | undefined)?.id === 'string'
        ? (session as { id: string }).id
        : ''
      if (!sessionId) return
      service.onSessionEvent(sessionId, event)
    } catch (error) {
      logWarn(`[pet-suite][proactive] 会话事件处理失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }) as unknown as () => void
  return () => {
    try { dispose() } catch { /* 卸载尽力而为 */ }
  }
}
