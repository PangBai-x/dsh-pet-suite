/**
 * 记忆蒸馏 job（M1.5 / D63，设计稿 §10.1）：L1 owner 喂料 → 每档常驻隐藏蒸馏会话 →
 * JSON 双产物（L2 日摘要 ≤300 字 / L3 长期事实）→ MemoryStore 写回。
 *
 * - 喂料只认 owner 入口（pet-* / qq-private）：L1 事件不携带 trust 标记，按入口静态
 *   判定；qq-group / dm / live 会话永不进喂料（§10 来源规则的保守化——宁缺勿污染）。
 * - 日窗语义：自动触发只处理**今天之前**的日（L2「次日凌晨」口径；今天未完的日留到
 *   明天整日蒸馏，游标只随处理过的日推进）；手动 /pet 记忆 提炼 显式包含今天。
 * - 生成通道 = 隐藏蒸馏会话（sessionController.create + rename「鲸鱼娘｜<档>｜记忆蒸馏」，
 *   模型绑 chatChain 链首），ChatHub + TurnCollector 收集（M1.5 起从 qq.ts 迁到 chat.ts）。
 * - 触发 = 每日 dailyAt + 攒够 everyMessages + 手动 /pet 记忆 提炼；distill.enabled
 *   出厂 false（自动触发烧模型额度，用户裁定），只门控自动触发。
 * - 任何失败 = lastStatus:'error' 显式落盘 + 审计（红线 7），绝不静默。
 * - 生成器注入缝 distillGenerate：测试换假生成器（零出网）；缺省走真链。
 */

import { randomUUID } from 'node:crypto'
import { projectEvent, type MessageRow } from './wire.js'
import { TurnCollector, type CollectorResult, type ChatHub } from './chat.js'
import { dayKeyOf, type DistillState, type PetData } from './model.js'
import type { PetStore } from './store.js'
import type { MemoryStore } from './memory.js'
import type { SessionControllerLike, WorkspaceControllerLike, PetAgentLike } from './hostservices.js'

/** 蒸馏配置（config.distill，全 volatile）。 */
export interface DistillConfig {
  /** 自动触发总开关（出厂 false；手动命令不受门控）。 */
  enabled: boolean
  /** 每日触发时刻（本地时区 'HH:MM'）。 */
  dailyAt: string
  /** 增量条数兜底：owner 新消息攒够此数即提前触发。 */
  everyMessages: number
}

export interface DistillDeps {
  store: PetStore
  memory: MemoryStore
  sessionController: SessionControllerLike
  workspaceController?: WorkspaceControllerLike
  workspacePath(): string
  agentPreset(): string
  /** D20 链首（chatChain[0]）：蒸馏会话模型。缺省 = 宿主默认，显式 warn。 */
  chainDefault(): { provider: string; model: string } | undefined
  config(): DistillConfig
  /** 会话事件读取（sessionQuery.readSurface；M0/duet 实证形状）。缺失 = 蒸馏显式失败。 */
  sessionQuery?: { readSurface(sessionId: string): Promise<{ events?: unknown[] } | undefined> }
  /** 聊天管道 hub（与 QQ 子行共用同一分发/仲裁）。 */
  chat: ChatHub
  agents?: { list(): PetAgentLike[] }
  /** 生成器注入缝（测试假生成器；缺省 = 隐藏蒸馏会话真链）。 */
  distillGenerate?(prompt: string): Promise<string>
  log(level: 'info' | 'warn' | 'error', message: string): void
  clock?: () => number
}

export interface DistillOutcome {
  ok: boolean
  code: '' | 'busy' | 'empty' | 'slot-missing' | 'distill-failed'
  message: string
  days?: string[]
  summaries?: number
  facts?: number
  warn?: string
}

/** 单次运行最多回溯的本地日数（§10.1；超出部分留到下次运行，不静默丢弃）。 */
const MAX_DAYS_PER_RUN = 7
/** 单日喂料上限（行数；超出取最近的，截断显式写进 prompt）。 */
const MAX_ROWS_PER_DAY = 200
/** 自动触发对上次**失败**运行的重试静默窗（期间只许手动重试，防 15min tick 刷审计）。 */
const AUTO_RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000
/** 自动触发检查周期（core tick 挂 ctx.interval；scope 销毁自动清理）。 */
export const DISTILL_TICK_MS = 15 * 60_000

// ── owner 入口判定（喂料资格；§10.1 静态规则） ─────────────────────────────

export function isOwnerEntry(entry: string): boolean {
  return entry === 'qq-private' || entry.startsWith('pet-')
}

/** 该档挂着的 owner 会话（sessionMap 键 = `<entry>|<slotId>`，'|' 不在合法 id 内）。 */
export function ownerSessionsForSlot(data: PetData, slotId: string): string[] {
  const ids: string[] = []
  for (const key of Object.keys(data.sessionMap)) {
    if (!key.endsWith(`|${slotId}`)) continue
    const entry = key.slice(0, key.length - slotId.length - 1)
    if (!isOwnerEntry(entry)) continue
    const sessionId = data.sessionMap[key]?.sessionId
    if (sessionId) ids.push(sessionId)
  }
  return ids
}

// ── 喂料收集：增量 + 按本地日分组 ──────────────────────────────────────────

export interface FeedRow {
  sessionId: string
  row: MessageRow
}

export interface FeedWindow {
  hasNew: boolean
  /** 全部新行（跨会话按时间排序）。 */
  rows: FeedRow[]
  /** 处理完的窗口游标：每会话已读到的最大 seq（只含被处理日的行）。 */
  nextCursors: Record<string, number>
  /** 截断警告（7 天/单日上限；有则显式写进 prompt 与 outcome.warn）。 */
  truncated?: string
}

/** 容忍 sessionQuery 单会话失败（会话被删/服务抖动）：warn 留痕但不拖垮整档。 */
export async function collectFeed(
  deps: DistillDeps,
  slotId: string,
  cursors: Record<string, number>,
  now: number,
  includeToday = false,
): Promise<FeedWindow> {
  if (typeof deps.sessionQuery?.readSurface !== 'function') {
    throw new Error('sessionQuery 服务不可用（宿主注入缺失），蒸馏喂料无法读取')
  }
  const sessionIds = ownerSessionsForSlot(deps.store.get(), slotId)
  const perSession: { sessionId: string; rows: FeedRow[] }[] = []
  for (const sessionId of sessionIds) {
    try {
      const snapshot = await deps.sessionQuery.readSurface(sessionId)
      const sessionRows: FeedRow[] = []
      for (const event of snapshot?.events ?? []) {
        const row = projectEvent(event)
        if (!row || row.role === 'tool' || !row.text.trim()) continue
        if (row.seq <= (cursors[sessionId] ?? 0)) continue
        sessionRows.push({ sessionId, row })
      }
      perSession.push({ sessionId, rows: sessionRows })
    } catch (error) {
      deps.log('warn', `[pet-suite][distill] 会话 ${sessionId} 读取失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const today = dayKeyOf(now)
  const rows: FeedRow[] = []
  for (const { rows: sessionRows } of perSession) {
    for (const item of sessionRows) {
      if (!includeToday && dayKeyOf(item.row.time || now) === today) continue
      rows.push(item)
    }
  }
  rows.sort((a, b) => a.row.time - b.row.time || a.row.seq - b.row.seq)
  if (!rows.length) return { hasNew: false, rows: [], nextCursors: { ...cursors } }

  // 按本地日分组（升序）；7 天上限截断的部分留到下次运行（游标只随处理过的日推进）
  const byDay = new Map<string, FeedRow[]>()
  for (const item of rows) {
    const day = dayKeyOf(item.row.time || now)
    const list = byDay.get(day) ?? []
    list.push(item)
    byDay.set(day, list)
  }
  const days = [...byDay.keys()].sort((a, b) => a.localeCompare(b))
  let truncated: string | undefined
  let windowDays = days
  if (days.length > MAX_DAYS_PER_RUN) {
    windowDays = days.slice(0, MAX_DAYS_PER_RUN)
    truncated = `积压 ${days.length} 天，本次只处理最早 ${MAX_DAYS_PER_RUN} 天（${windowDays[0]}～${windowDays[windowDays.length - 1]}），其余下次运行继续`
  }
  const windowSet = new Set(windowDays)
  const nextCursors: Record<string, number> = { ...cursors }
  for (const { sessionId, rows: sessionRows } of perSession) {
    for (const { row } of sessionRows) {
      if (!windowSet.has(dayKeyOf(row.time || now))) continue
      nextCursors[sessionId] = Math.max(nextCursors[sessionId] ?? 0, row.seq)
    }
  }
  const windowRows: FeedRow[] = []
  for (const day of windowDays) {
    const list = byDay.get(day) ?? []
    const clipped = list.length > MAX_ROWS_PER_DAY ? list.slice(list.length - MAX_ROWS_PER_DAY) : list
    if (clipped.length < list.length) truncated = truncated ?? `单日超过 ${MAX_ROWS_PER_DAY} 行取最近部分（${day}）`
    windowRows.push(...clipped)
  }
  return { hasNew: true, rows: windowRows, nextCursors, ...(truncated ? { truncated } : {}) }
}

/** 自动触发的待蒸镏条数（今天之前的 owner 新行数；游标内不算）。 */
export async function countPendingOwnerRows(deps: DistillDeps, slotId: string, cursors: Record<string, number>, now: number): Promise<number> {
  if (typeof deps.sessionQuery?.readSurface !== 'function') return 0
  const sessionIds = ownerSessionsForSlot(deps.store.get(), slotId)
  const today = dayKeyOf(now)
  let count = 0
  for (const sessionId of sessionIds) {
    try {
      const snapshot = await deps.sessionQuery.readSurface(sessionId)
      for (const event of snapshot?.events ?? []) {
        const row = projectEvent(event)
        if (!row || row.role === 'tool' || !row.text.trim()) continue
        if (row.seq <= (cursors[sessionId] ?? 0)) continue
        if (dayKeyOf(row.time || now) === today) continue
        count += 1
      }
    } catch {
      /* 读取失败的会话不计入（collectFeed 时会显式 warn） */
    }
  }
  return count
}

/** 'HH:MM' → 当前时刻是否已过该点（非法输入 = 不触发，显式 warn 由调用方给）。 */
export function passedDaily(dailyAt: string, now: number): boolean {
  const m = /^(\d{1,2}):(\d{2})$/.exec(dailyAt.trim())
  if (!m) return false
  const minutes = Number(m[1]) * 60 + Number(m[2])
  const d = new Date(now)
  return d.getHours() * 60 + d.getMinutes() >= minutes
}

// ── 提示词与产物解析（纯函数，测试重点） ──────────────────────────────────

export function buildDistillPrompt(slotName: string, day: string, rows: readonly FeedRow[], truncated?: string): string {
  const lines = rows.map(({ row }) => {
    const d = new Date(row.time || 0)
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    const who = row.role === 'user' ? '主人' : '助手'
    return `[${hhmm}] ${who}: ${row.text.replace(/\s+/g, ' ').slice(0, 500)}`
  })
  return [
    '你是记忆蒸馏器。下面是一天的对话记录，请提炼为结构化记忆。',
    '只输出一个 JSON 对象（不要调用任何工具、不要输出其他文字）：',
    '{"summary": "<≤300 字的当日摘要，第三人称：发生了什么、约定了什么、情绪基调>", "facts": [{"key": "<简短键，如 喜好/约定/计划/身份>", "value": "<事实内容>"}]}',
    'facts 只记稳定或重要信息（喜好、约定、计划、身份信息、重复出现的主题），最多 10 条；没有就给空数组。',
    '',
    `【${day} 对话记录｜档：${slotName}】`,
    ...lines,
    ...(truncated ? ['', `（注意：${truncated}）`] : []),
  ].join('\n')
}

export interface DistillProduct {
  summary: string
  facts: { key: string; value: string }[]
}

/** JSON 容忍解析：截取首个 { 到末个 } 的片段；结构不对 = 抛错（显式失败，不写产物）。 */
export function parseDistillOutput(text: string): DistillProduct {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('蒸馏输出没有 JSON 对象')
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch (error) {
    throw new Error(`蒸馏输出不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  const obj = parsed as { summary?: unknown; facts?: unknown }
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : ''
  if (!summary) throw new Error('蒸馏输出缺 summary 字段')
  const facts: { key: string; value: string }[] = []
  if (Array.isArray(obj.facts)) {
    for (const item of obj.facts) {
      const f = item as { key?: unknown; value?: unknown }
      const key = typeof f.key === 'string' ? f.key.trim() : ''
      const value = typeof f.value === 'string' ? f.value.trim() : ''
      if (key && value) facts.push({ key, value })
    }
  }
  return { summary: summary.slice(0, 600), facts: facts.slice(0, 20) }
}

// ── 蒸馏服务 ──────────────────────────────────────────────────────────────

const running = new Set<string>()

export function isDistillRunning(slotId: string): boolean {
  return running.has(slotId)
}

export class DistillService {
  constructor(private readonly deps: DistillDeps) {}

  private now(): number {
    return this.deps.clock?.() ?? Date.now()
  }

  /** 手动命令入口也走这里（enabled 只门控自动触发；manual 显式包含今天）。 */
  async runSlot(slotId: string, opts: { manual?: boolean } = {}): Promise<DistillOutcome> {
    if (running.has(slotId)) {
      return { ok: false, code: 'busy', message: '该档蒸馏已在进行中，请等当前运行结束（/pet 记忆 状态 查看进度）' }
    }
    running.add(slotId)
    try {
      const slot = this.deps.store.get().slots[slotId]
      if (!slot) return { ok: false, code: 'slot-missing', message: `档 ${slotId} 不存在` }

      const state = this.deps.store.distillState(slotId)
      const feed = await collectFeed(this.deps, slotId, state.cursors, this.now(), opts.manual === true)
      if (!feed.hasNew) {
        return { ok: true, code: 'empty', message: '没有新消息可蒸馏（游标已是最新）' }
      }
      if (feed.truncated) this.deps.log('warn', `[pet-suite][distill] 档 ${slotId}：${feed.truncated}`)

      const sessionId = await this.ensureSession(slotId, slot.name, state)
      const days = [...new Set(feed.rows.map((r) => dayKeyOf(r.row.time || this.now())))].sort((a, b) => a.localeCompare(b))
      let summaries = 0
      let facts = 0
      for (const day of days) {
        const dayRows = feed.rows.filter((r) => dayKeyOf(r.row.time || this.now()) === day)
        const prompt = buildDistillPrompt(slot.name, day, dayRows, feed.truncated)
        const text = await this.generate(sessionId, slotId, day, prompt)
        const product = parseDistillOutput(text)
        this.deps.memory.putDailySummary(slotId, day, product.summary)
        summaries += 1
        for (const [i, f] of product.facts.entries()) {
          this.deps.memory.putFact(slotId, f.key, f.value, true, `f-${day}-${String(i).padStart(2, '0')}-${randomUUID().slice(0, 8)}`)
          facts += 1
        }
        this.deps.log('info', `[pet-suite][distill] 档 ${slotId} ${day} 蒸馏完成（摘要 ${product.summary.length} 字 + 事实 ${product.facts.length} 条）`)
      }

      this.deps.store.mutate((draft) => {
        const st = draft.distill[slotId] ?? { cursors: {} }
        st.cursors = { ...st.cursors, ...feed.nextCursors }
        st.lastRunAt = this.now()
        st.lastStatus = 'ok'
        st.lastDays = days
        delete st.lastError
        draft.distill[slotId] = st
      })
      this.deps.store.audit({
        at: this.now(),
        actor: opts.manual ? 'admin' : 'distill',
        entry: slotId,
        action: 'memory.distill',
        result: 'ok',
        detail: `${days.join('、')}：摘要 ${summaries} + 事实 ${facts}`,
      })
      return { ok: true, code: '', message: `蒸馏完成（${days.join('、')}）`, days, summaries, facts, ...(feed.truncated ? { warn: feed.truncated } : {}) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.deps.store.mutate((draft) => {
        const st = draft.distill[slotId] ?? { cursors: {} }
        st.lastRunAt = this.now()
        st.lastStatus = 'error'
        st.lastError = message
        draft.distill[slotId] = st
      })
      this.deps.store.audit({
        at: this.now(),
        actor: opts.manual ? 'admin' : 'distill',
        entry: slotId,
        action: 'memory.distill',
        result: 'error',
        detail: message,
      })
      this.deps.log('error', `[pet-suite][distill] 档 ${slotId} 蒸馏失败：${message}`)
      return { ok: false, code: 'distill-failed', message: `蒸馏失败：${message}` }
    } finally {
      running.delete(slotId)
    }
  }

  /** 常驻隐藏蒸馏会话：惰性建（丢失/被删自动重建），标题「鲸鱼娘｜<档>｜记忆蒸馏」。 */
  private async ensureSession(slotId: string, slotName: string, state: DistillState): Promise<string> {
    const existing = state.distillSessionId
    if (existing && (await this.sessionAlive(existing))) return existing
    if (existing) this.deps.log('warn', `[pet-suite][distill] 蒸馏会话 ${existing} 已不可读，重建`)

    const cwd = this.deps.workspacePath().trim()
    let workspaceId: string | undefined
    if (cwd && this.deps.workspaceController?.create) {
      const result = await this.deps.workspaceController.create({ path: cwd })
      workspaceId = result.workspace?.workspaceId
    }
    if (!workspaceId && !cwd) {
      throw new Error('core 设置里 workspacePath 为空：蒸馏会话归属无法确定，请在插件设置页填写')
    }
    const preset = this.deps.agentPreset().trim()
    const request = workspaceId ? { workspaceId } : { cwd }
    const created = await this.deps.sessionController.create(preset ? { ...request, agentPreset: preset } : request)
    const sessionId = created.sessionId
    try {
      await this.deps.sessionController.rename({ sessionId, title: `鲸鱼娘｜${slotName}｜记忆蒸馏` })
    } catch {
      /* 标题失败不影响功能（调用方日志可见创建成功） */
    }
    this.deps.store.mutate((draft) => {
      const st = draft.distill[slotId] ?? { cursors: {} }
      st.distillSessionId = sessionId
      draft.distill[slotId] = st
    })
    this.deps.log('info', `[pet-suite][distill] 已创建蒸馏会话（slot=${slotId} session=${sessionId}）`)
    return sessionId
  }

  private async sessionAlive(sessionId: string): Promise<boolean> {
    if (typeof this.deps.sessionQuery?.readSurface !== 'function') return false
    try {
      await this.deps.sessionQuery.readSurface(sessionId)
      return true
    } catch {
      return false
    }
  }

  /** 生成：注入缝优先（测试）；缺省 = 蒸馏会话一回合（TurnCollector 收集，qq.ts 同款）。 */
  private async generate(sessionId: string, slotId: string, day: string, prompt: string): Promise<string> {
    if (this.deps.distillGenerate) return this.deps.distillGenerate(prompt)
    await this.selectModel(sessionId)
    const requestId = `pet-distill-${slotId}-${day}-${randomUUID().slice(0, 8)}`
    const result = await new Promise<CollectorResult>((resolve) => {
      const collector = new TurnCollector(
        sessionId,
        requestId,
        this.deps.chat,
        resolve,
        (m) => this.deps.log('info', `[pet-suite][distill] ${m}`),
      )
      this.deps.chat.register(collector)
      void (async () => {
        try {
          if (!this.deps.sessionController.prompt) throw new Error('sessionController.prompt 服务不可用（宿主注入缺失）')
          await this.deps.sessionController.prompt(
            { requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] },
            AbortSignal.timeout(15_000),
          )
        } catch (error) {
          collector.fail('prompt-failed', error instanceof Error ? error.message : String(error))
        }
      })()
    })
    if (!result.ok || !result.text.trim()) throw new Error(result.message || '蒸馏回合无输出')
    return result.text
  }

  /** 蒸馏会话模型 = chatChain 链首（D20 链路外的一次性 select；失败显式 warn 用宿主默认）。 */
  private async selectModel(sessionId: string): Promise<void> {
    const chain = this.deps.chainDefault()
    if (!chain) return
    const agent = await this.findAgent(sessionId)
    if (!agent?.model?.select) {
      this.deps.log('warn', '[pet-suite][distill] 蒸馏会话 agent 不可得，使用宿主默认模型')
      return
    }
    try {
      await agent.model.select({ provider: chain.provider, model: chain.model })
    } catch (error) {
      this.deps.log('warn', `[pet-suite][distill] 蒸馏模型绑定失败（用宿主默认）：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async findAgent(sessionId: string): Promise<PetAgentLike | undefined> {
    const resolve = this.deps.sessionController.resolveAgent
    if (typeof resolve === 'function') {
      try {
        const agent = await resolve.call(this.deps.sessionController, { sessionId })
        if (agent) return agent as PetAgentLike
      } catch {
        /* fallthrough：改走 agents.list 有界轮询 */
      }
    }
    if (!this.deps.agents?.list) return undefined
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const hit = this.deps.agents.list().find((a) => String(a.session?.id ?? '') === sessionId)
      if (hit) return hit
      await new Promise((r) => setTimeout(r, 200))
    }
    return undefined
  }
}

/** 自动触发判定（core tick 每档调用）：daily 过点 || owner 增量攒够条数。
 *  失败重试静默窗内的档跳过（防 15min tick 刷审计；手动命令不受限）。 */
export async function autoDueSlots(deps: DistillDeps, now: number): Promise<string[]> {
  const cfg = deps.config()
  if (!cfg.enabled) return []
  const due: string[] = []
  const slots = Object.keys(deps.store.get().slots)
  for (const slotId of slots) {
    const state = deps.store.distillState(slotId)
    if (state.lastStatus === 'error' && now - (state.lastRunAt ?? 0) < AUTO_RETRY_COOLDOWN_MS) continue
    if (passedDaily(cfg.dailyAt, now)) {
      due.push(slotId)
      continue
    }
    const pending = await countPendingOwnerRows(deps, slotId, state.cursors, now)
    if (pending >= cfg.everyMessages) due.push(slotId)
  }
  return due
}
