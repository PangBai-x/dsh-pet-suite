/**
 * 聊天流式管道（M2.2，设计稿 §5）：POST /pet/v1/sessions/{id}/messages → SSE。
 *
 * 事件契约（设计稿 §5）：event: token / tool / done / error。
 * 底座（0.2.2-rc.5 实测，duet + docs/persistence-catalog + docs/architecture）：
 *   - 发送：sessionController.prompt({requestId, sessionId, mode:'queue',
 *     content:[{type:'text',text}]}, signal) —— requestId 持久化在 inbox 输入上，
 *     以 source.rpcId 出现在 user/message 事件（duet 用 duplex-job- 前缀同款匹配）。
 *   - 实时 token：agent/assistant-stream，payload = {agent, frame}；frame 带 turn，
 *     chunk.type==='text-delta' 才是正文（reasoning/tool-call delta 不上屏）。
 *   - 工具/轮次：session/event 的 tool/call{turn,callId,name,arguments} /
 *     tool/result{turn,message:{toolCallId,isError}} / turn/end{turn,reason.kind}。
 *
 * 归属仲裁：TurnGate 每订阅一个，纯状态机（landed → claimed(turn) → settled）；
 * turn/start 的认领权在 ChatHub——把本轮判给**最老的已落位（landed）订阅**
 * （insertion order ≈ prompt 提交顺序）。已知边界（如实登记）：同会话并发多个
 * POST 且消息被并进同一轮时，第二个订阅等不到自己的轮 → 看门狗显式 error
 * （桌宠单窗口每会话常态只有一条在途请求，D24 四窗 = 四会话互不相干）。
 *
 * 幂等（client_msg_id，设计稿 §5 约定）：内存 seen 表（每会话上限 200，重启即清）
 * + 会话日志兜底扫描 hasRequestMarker（requestId = pet-<client_msg_id>，跨重启
 * 仍能识别重试）。重复请求 → 200 JSON {duplicate:true}（不重复 prompt）。
 *
 * 红线 7：断流显式报错 —— prompt 失败 / 看门狗 / 绝对时限 / 缓冲溢出全部走
 * event: error 或 HTTP 错误码，绝不静默挂死。
 */

import type { ServerResponse } from 'node:http'

// ── 常量（契约钉死，单测对拍） ─────────────────────────────────────────────

export const HEARTBEAT_MS = 15_000
/** 无任何会话活动多久 → error + 断流（回合仍在 DSH 侧继续，回复落历史）。 */
export const WATCHDOG_MS = 180_000
/** attach 起算的绝对时限：长工具链回合的兜底。 */
export const DEADLINE_MS = 900_000
export const MAX_TEXT = 20_000
export const MAX_CLIENT_MSG_ID = 128
export const REQUEST_PREFIX = 'pet-'
const TOOL_ARGS_CAP = 2_000
const SCAN_EVENT_CAP = 500
const BUFFER_EMIT_CAP = 2_000
const SEEN_CAP_PER_SESSION = 200

// ── 纯函数：SSE 帧 / 校验 / 幂等扫描 / 仲裁 ────────────────────────────────

export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

export function sseComment(text: string): string {
  return `: ${text}\n\n`
}

export type BodyValidation =
  | { ok: true; text: string; clientMsgId: string }
  | { ok: false; code: string; message: string }

/** POST messages 请求体校验：text 非空白（≤MAX_TEXT）、client_msg_id 非空白（≤128）。 */
export function validateMessageBody(body: unknown): BodyValidation {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, code: 'bad-request', message: '请求体必须是 JSON 对象 {text, client_msg_id}' }
  }
  const raw = body as { text?: unknown; client_msg_id?: unknown }
  if (typeof raw.text !== 'string' || !raw.text.trim()) {
    return { ok: false, code: 'missing-text', message: '缺少非空白 text' }
  }
  const text = raw.text.trim()
  if (text.length > MAX_TEXT) {
    return { ok: false, code: 'text-too-large', message: `text 超过上限 ${MAX_TEXT} 字符` }
  }
  if (typeof raw.client_msg_id !== 'string' || !raw.client_msg_id.trim()) {
    return { ok: false, code: 'missing-client-msg-id', message: '缺少 client_msg_id（幂等去重键）' }
  }
  const clientMsgId = raw.client_msg_id.trim()
  if (clientMsgId.length > MAX_CLIENT_MSG_ID) {
    return { ok: false, code: 'client-msg-id-too-large', message: `client_msg_id 超过上限 ${MAX_CLIENT_MSG_ID} 字符` }
  }
  return { ok: true, text, clientMsgId }
}

export function requestIdOf(clientMsgId: string): string {
  return `${REQUEST_PREFIX}${clientMsgId}`
}

/**
 * 会话日志兜底幂等扫描：user/message 事件里找 source.rpcId === requestId。
 * 兼容两种形状：data.source.rpcId（session/event 实测）与
 * data.message.source.rpcId（防御）。只扫最近 SCAN_EVENT_CAP 条。
 */
export function hasRequestMarker(events: readonly unknown[], requestId: string): boolean {
  if (!Array.isArray(events)) return false
  const start = Math.max(0, events.length - SCAN_EVENT_CAP)
  for (let i = events.length - 1; i >= start; i -= 1) {
    const e = events[i]
    if (!e || typeof e !== 'object') continue
    const data = (e as { data?: unknown }).data
    if (!data || typeof data !== 'object') continue
    const d = data as { source?: unknown; message?: { source?: unknown } }
    const s1 = d.source as { rpcId?: unknown } | undefined
    if (s1 && typeof s1 === 'object' && s1.rpcId === requestId) return true
    const s2 = d.message?.source as { rpcId?: unknown } | undefined
    if (s2 && typeof s2 === 'object' && s2.rpcId === requestId) return true
  }
  return false
}

export interface GateView {
  landed: boolean
  state: string
}

/**
 * hub 的最小订阅面（D60）：SSE 的 ChatSubscriber 与非 HTTP 收集器（QQ row 的
 * TurnCollector）同构 —— 只要求 sessionId / gate / 两条喂入方法，hub 分发与
 * turn/start 仲裁对两者一视同仁。
 */
export interface ChatSink {
  readonly sessionId: string
  /** 完整 TurnGate（hub 的 turn/start 仲裁要 claim）。 */
  readonly gate: TurnGate
  feedSessionEvent(event: unknown): void
  feedStream(agent: unknown, frame: unknown): void
}

/** hub 仲裁：turn/start 判给最老的 landed 且未认领订阅（数组序 = 订阅序）。 */
export function pickClaimForTurn<T extends { gate: GateView }>(subs: readonly T[]): T | undefined {
  return subs.find((s) => s.gate.landed && s.gate.state === 'landed')
}

// ── TurnGate：每订阅一个的纯状态机 ─────────────────────────────────────────

export type ChatEmit = { event: string; data: unknown }
export type GateState = 'awaiting' | 'landed' | 'claimed' | 'settled'

function rpcIdOfEvent(event: unknown): unknown {
  if (!event || typeof event !== 'object') return undefined
  const data = (event as { data?: unknown }).data
  if (!data || typeof data !== 'object') return undefined
  const d = data as { source?: { rpcId?: unknown }; message?: { source?: { rpcId?: unknown } } }
  if (d.source && typeof d.source === 'object' && 'rpcId' in d.source) return d.source.rpcId
  if (d.message && typeof d.message === 'object' && d.message.source && typeof d.message.source === 'object') {
    return d.message.source.rpcId
  }
  return undefined
}

/**
 * agent/inbox/spliced 的 inserted[].source.rpcId 里找本订阅的 requestId。
 * 实测（0.2.2-rc.5）queue 模式事件序：inbox/spliced → turn/start → … → user/message
 * —— turn/start 先于 user/message 落日志，所以落位信号必须用 inbox/spliced
 * （user/message 兜底保留），且 spliced 天然保序（先入队者先落位）。
 */
function splicedHasRpcId(data: unknown, requestId: string): boolean {
  const inserted = (data as { inserted?: unknown } | undefined)?.inserted
  if (!Array.isArray(inserted)) return false
  return inserted.some((item) => {
    const rpcId = (item as { source?: { rpcId?: unknown } } | null | undefined)?.source?.rpcId
    return rpcId === requestId
  })
}

function sessionIdOfAgent(agent: unknown): string {
  if (!agent || typeof agent !== 'object') return ''
  const a = agent as { session?: { id?: unknown }; id?: unknown }
  if (a.session && typeof a.session === 'object' && typeof a.session.id === 'string') return a.session.id
  return typeof a.id === 'string' ? a.id : ''
}

function capArguments(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : ''
  if (text.length <= TOOL_ARGS_CAP) return text
  return `${text.slice(0, TOOL_ARGS_CAP)}…[truncated ${text.length - TOOL_ARGS_CAP} chars]`
}

function turnOf(data: unknown): number | undefined {
  const turn = (data as { turn?: unknown } | undefined)?.turn
  return typeof turn === 'number' && Number.isSafeInteger(turn) ? turn : undefined
}

function reasonKindOf(data: unknown): string {
  const kind = (data as { reason?: { kind?: unknown } } | undefined)?.reason?.kind
  return kind === 'completed' || kind === 'aborted' || kind === 'error' ? kind : 'unknown'
}

/**
 * 本订阅的回合门。feedSessionEvent / feedStream 返回该宿主事件应向本 SSE
 * 写出的帧（多数为空）。只认自己会话 + 自己认领轮次的事件；他人轮次静默。
 */
export class TurnGate {
  private gateState: GateState = 'awaiting'
  private gateTurn: number | undefined
  /** 本轮归属的 attemptId 集合（start 帧登记；chunk/end 帧按 attemptId 过滤）。 */
  private readonly attempts = new Set<string>()

  constructor(
    readonly sessionId: string,
    readonly requestId: string,
  ) {}

  get state(): GateState {
    return this.gateState
  }

  get landed(): boolean {
    return this.gateState !== 'awaiting'
  }

  get turn(): number | undefined {
    return this.gateTurn
  }

  /** hub 仲裁把本轮判给本订阅。重复 claim 以第一次为准（防御）。 */
  claim(turn: number): void {
    if (this.gateState === 'settled' || this.gateState === 'claimed') return
    this.gateState = 'claimed'
    this.gateTurn = turn
  }

  feedSessionEvent(event: unknown): ChatEmit[] {
    if (this.gateState === 'settled' || !event || typeof event !== 'object') return []
    const type = (event as { type?: unknown }).type
    if (type === 'user/message') {
      if (this.gateState === 'awaiting' && rpcIdOfEvent(event) === this.requestId) {
        this.gateState = 'landed'
      }
      return []
    }
    if (type === 'agent/inbox/spliced') {
      if (this.gateState === 'awaiting' && splicedHasRpcId((event as { data?: unknown }).data, this.requestId)) {
        this.gateState = 'landed'
      }
      return []
    }
    if (this.gateState !== 'claimed') return []
    const data = (event as { data?: unknown }).data
    if (type === 'tool/call') {
      if (turnOf(data) !== this.gateTurn) return []
      const d = data as { callId?: unknown; name?: unknown; arguments?: unknown }
      return [{
        event: 'tool',
        data: { phase: 'call', name: d.name ?? null, callId: d.callId ?? null, arguments: capArguments(d.arguments) },
      }]
    }
    if (type === 'tool/result') {
      if (turnOf(data) !== this.gateTurn) return []
      const msg = (data as { message?: { toolCallId?: unknown; isError?: unknown } }).message
      return [{
        event: 'tool',
        data: { phase: 'result', callId: msg?.toolCallId ?? null, isError: msg?.isError === true },
      }]
    }
    if (type === 'turn/end') {
      if (turnOf(data) !== this.gateTurn) return []
      this.gateState = 'settled'
      this.attempts.clear()
      const reason = reasonKindOf(data)
      if (reason === 'error') {
        // 红线 7：回合失败必须把宿主 failure 的 message/code 带给客户端——
        // 只回 done{reason:'error'} 会让桌宠侧显示「空回复」，真实原因丢失。
        const failure = (data as {
          reason?: { error?: { message?: unknown; code?: unknown } }
        }).reason?.error
        const message = typeof failure?.message === 'string' && failure.message
          ? failure.message
          : '回合失败（宿主未给出原因）'
        const code = typeof failure?.code === 'string' && failure.code ? failure.code : 'turn-error'
        return [{ event: 'error', data: { code, message } }]
      }
      return [{ event: 'done', data: { reason, turn: this.gateTurn } }]
    }
    return []
  }

  feedStream(agent: unknown, frame: unknown): ChatEmit[] {
    if (this.gateState !== 'claimed' || !frame || typeof frame !== 'object') return []
    if (sessionIdOfAgent(agent) !== this.sessionId) return []
    // 帧形状（runtime-types 实测）：start 带 turn；chunk/end 只带 attemptId（无 turn）——
    // 归属判定 = start 帧 turn 匹配时登记 attemptId，chunk/end 按 attemptId 放行。
    const f = frame as { type?: unknown; turn?: unknown; attemptId?: unknown; chunk?: { type?: unknown; text?: unknown } }
    const attemptId = typeof f.attemptId === 'string' ? f.attemptId : null
    if (f.type === 'start') {
      if (attemptId && f.turn === this.gateTurn) this.attempts.add(attemptId)
      return []
    }
    if (!attemptId || !this.attempts.has(attemptId)) return []
    if (f.type === 'chunk') {
      if (f.chunk?.type === 'text-delta' && typeof f.chunk.text === 'string' && f.chunk.text) {
        return [{ event: 'token', data: { text: f.chunk.text } }]
      }
      return []
    }
    if (f.type === 'end') {
      this.attempts.delete(attemptId)
      return []
    }
    return []
  }
}

// ── ChatHub：会话 → 订阅注册表 + turn/start 仲裁 + 宿主事件分发 ─────────────

export class ChatHub {
  private readonly bySession = new Map<string, Set<ChatSink>>()
  /** client_msg_id 内存去重表：sessionId → (clientMsgId → 首见时间)。重启即清。 */
  private readonly seen = new Map<string, Map<string, number>>()

  hasSeen(sessionId: string, clientMsgId: string): boolean {
    return this.seen.get(sessionId)?.has(clientMsgId) ?? false
  }

  markSeen(sessionId: string, clientMsgId: string): void {
    let m = this.seen.get(sessionId)
    if (!m) {
      m = new Map()
      this.seen.set(sessionId, m)
    }
    if (m.has(clientMsgId)) return
    m.set(clientMsgId, Date.now())
    while (m.size > SEEN_CAP_PER_SESSION) {
      const oldest = m.keys().next().value
      if (oldest === undefined) break
      m.delete(oldest)
    }
  }

  subscribe(sessionId: string, requestId: string, log?: (message: string) => void): ChatSubscriber {
    const sub = new ChatSubscriber(sessionId, requestId, this, log)
    let set = this.bySession.get(sessionId)
    if (!set) {
      set = new Set()
      this.bySession.set(sessionId, set)
    }
    set.add(sub)
    return sub
  }

  /** 非 HTTP 收集器登记（D60 QQ row 等）：返回摘除 disposer。 */
  register(sink: ChatSink): () => void {
    let set = this.bySession.get(sink.sessionId)
    if (!set) {
      set = new Set()
      this.bySession.set(sink.sessionId, set)
    }
    set.add(sink)
    return () => {
      this.remove(sink)
    }
  }

  remove(sink: ChatSink): void {
    this.bySession.get(sink.sessionId)?.delete(sink)
  }

  onSessionEvent(session: unknown, event: unknown): void {
    const sessionId = typeof (session as { id?: unknown } | null | undefined)?.id === 'string'
      ? (session as { id: string }).id
      : ''
    const subs = this.bySession.get(sessionId)
    if (!subs || subs.size === 0) return
    if ((event as { type?: unknown } | null | undefined)?.type === 'turn/start') {
      const turn = turnOf((event as { data?: unknown }).data)
      if (turn !== undefined) pickClaimForTurn([...subs])?.gate.claim(turn)
    }
    for (const sub of subs) sub.feedSessionEvent(event)
  }

  onStream(agent: unknown, frame: unknown): void {
    const sessionId = sessionIdOfAgent(agent)
    const subs = this.bySession.get(sessionId)
    if (!subs || subs.size === 0) return
    for (const sub of subs) sub.feedStream(agent, frame)
  }
}

// ── ChatSubscriber：单条 SSE 连接（缓冲 / 心跳 / 看门狗 / 显式收尾） ─────────

export class ChatSubscriber {
  readonly gate: TurnGate
  private res: ServerResponse | undefined
  private readonly buffer: ChatEmit[] = []
  private lastActivity = Date.now()
  private attachedAt = 0
  private timer: NodeJS.Timeout | undefined
  private closed = false

  constructor(
    readonly sessionId: string,
    readonly requestId: string,
    private readonly hub: ChatHub,
    private readonly log?: (message: string) => void,
  ) {
    this.gate = new TurnGate(sessionId, requestId)
  }

  /** 写 SSE 头并进入推送态（attach 前到达的宿主事件已在 buffer 里，此处冲刷）。 */
  attach(res: ServerResponse): void {
    if (this.closed) return
    this.res = res
    this.attachedAt = Date.now()
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no',
    })
    this.safeWrite(sseComment('pet-suite sse open'))
    const pending = this.buffer.splice(0)
    this.emitAll(pending)
    if (this.closed) return
    res.on('close', () => this.dispose())
    this.timer = setInterval(() => this.tick(), HEARTBEAT_MS)
    this.timer.unref?.()
  }

  feedSessionEvent(event: unknown): void {
    if (this.closed) return
    this.lastActivity = Date.now()
    this.emitAll(this.gate.feedSessionEvent(event))
  }

  feedStream(agent: unknown, frame: unknown): void {
    if (this.closed) return
    this.lastActivity = Date.now()
    this.emitAll(this.gate.feedStream(agent, frame))
  }

  /** 基础设施失败（prompt 被拒 / 看门狗 / 时限 / 溢出）：显式 error 事件后收尾。 */
  fail(code: string, message: string): void {
    if (this.closed) return
    this.safeWrite(sseFrame('error', { code, message }))
    this.finish()
  }

  /** 客户端断开或正常收尾：停表、摘注册。回合继续在 DSH 侧跑，回复落历史。 */
  dispose(): void {
    this.finish()
  }

  private emitAll(emits: readonly ChatEmit[]): void {
    for (const e of emits) {
      if (this.closed) return
      if (!this.res) {
        this.buffer.push(e)
        if (this.buffer.length > BUFFER_EMIT_CAP) {
          this.fail('stream-overflow', `attach 前缓冲溢出（>${BUFFER_EMIT_CAP} 帧）`)
          return
        }
        continue
      }
      this.safeWrite(sseFrame(e.event, e.data))
      if (e.event === 'done' || e.event === 'error') {
        this.finish()
        return
      }
    }
  }

  private tick(): void {
    if (this.closed) return
    const now = Date.now()
    if (this.res && !this.res.writableEnded) this.safeWrite(sseComment('ping'))
    if (now - this.lastActivity > WATCHDOG_MS) {
      this.fail('turn-watchdog', `超过 ${WATCHDOG_MS / 1000}s 无会话活动，SSE 断开（回合仍在 DSH 侧继续，回复可从历史读取）`)
      return
    }
    if (this.attachedAt && now - this.attachedAt > DEADLINE_MS) {
      this.fail('turn-deadline', `SSE 超过绝对时限 ${DEADLINE_MS / 1000}s，显式断开`)
    }
  }

  private safeWrite(frame: string): void {
    try {
      this.res?.write(frame)
    } catch (error) {
      this.log?.(`[pet-suite] SSE 写失败（session=${this.sessionId}）: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private finish(): void {
    if (this.closed) return
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.hub.remove(this)
    try {
      this.res?.end()
    } catch {
      /* 客户端已断开 */
    }
  }
}

// ── TurnCollector：非 HTTP 收集器（ChatSink；token 累积 / done·error·看门狗收尾）
// M1.5 从 qq.ts 迁入：SSE 之外的生成消费方（QQ 通道、记忆蒸馏）共用同一收集语义。

export interface CollectorResult {
  ok: boolean
  text: string
  code: string
  message: string
}

const COLLECTOR_TICK_MS = 5_000

export class TurnCollector implements ChatSink {
  readonly gate: TurnGate
  private text = ''
  private settled = false
  private lastActivity = Date.now()
  private readonly startedAt = Date.now()
  private timer: NodeJS.Timeout | undefined

  constructor(
    readonly sessionId: string,
    requestId: string,
    private readonly hub: ChatHub,
    private readonly onDone: (result: CollectorResult) => void,
    private readonly log?: (message: string) => void,
  ) {
    this.gate = new TurnGate(sessionId, requestId)
    this.timer = setInterval(() => this.tick(), COLLECTOR_TICK_MS)
    this.timer.unref?.()
  }

  feedSessionEvent(event: unknown): void {
    if (this.settled) return
    this.lastActivity = Date.now()
    for (const emit of this.gate.feedSessionEvent(event)) {
      if (emit.event === 'token' && typeof (emit.data as { text?: unknown }).text === 'string') {
        this.text += String((emit.data as { text: string }).text)
      } else if (emit.event === 'done') {
        const reason = String((emit.data as { reason?: unknown }).reason ?? 'unknown')
        this.settle({
          ok: reason === 'completed',
          text: this.text,
          code: reason === 'completed' ? '' : 'turn-error',
          message: reason === 'completed' ? '' : `回合结束（reason=${reason}）`,
        })
        return
      } else if (emit.event === 'error') {
        // D81：回合失败现在走显式 error 帧（带宿主 message/code）——收集器同样
        // 收尾，失败原因原样透传给 QQ/直播/蒸馏调用方（红线 7）。
        const d = emit.data as { code?: unknown; message?: unknown }
        this.settle({
          ok: false,
          text: this.text,
          code: typeof d?.code === 'string' && d.code ? d.code : 'turn-error',
          message: typeof d?.message === 'string' && d.message ? d.message : '回合失败',
        })
        return
      }
    }
  }

  feedStream(agent: unknown, frame: unknown): void {
    if (this.settled) return
    this.lastActivity = Date.now()
    for (const emit of this.gate.feedStream(agent, frame)) {
      if (emit.event === 'token' && typeof (emit.data as { text?: unknown }).text === 'string') {
        this.text += String((emit.data as { text: string }).text)
      }
    }
  }

  /** 基础设施失败（prompt 被拒 / 看门狗 / 时限 / row 卸载）：显式错误收尾。 */
  fail(code: string, message: string): void {
    this.settle({ ok: false, text: '', code, message })
  }

  private tick(): void {
    if (this.settled) return
    const now = Date.now()
    if (now - this.lastActivity > WATCHDOG_MS) {
      this.settle({ ok: false, text: '', code: 'turn-watchdog', message: `超过 ${WATCHDOG_MS / 1000}s 无会话活动` })
      return
    }
    if (now - this.startedAt > DEADLINE_MS) {
      this.settle({ ok: false, text: '', code: 'turn-deadline', message: `超过绝对时限 ${DEADLINE_MS / 1000}s` })
    }
  }

  private settle(result: CollectorResult): void {
    if (this.settled) return
    this.settled = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.hub.remove(this)
    this.onDone(result)
  }
}

// ── 全局监听接线（core row apply 调用一次；返回聚合 disposer） ───────────────

type CtxLike = {
  on(event: string, cb: (a?: unknown, b?: unknown) => void, options?: { global?: boolean }): unknown
}

export function bindChatListeners(ctx: CtxLike, hub: ChatHub, log?: (message: string) => void): () => void {
  const disposers: Array<() => void> = []
  const guard = (label: string, fn: () => void): void => {
    try {
      fn()
    } catch (error) {
      log?.(`[pet-suite] chat 监听器异常（${label}）: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  disposers.push(
    ctx.on('session/event', (session?: unknown, event?: unknown) => guard('session/event', () => hub.onSessionEvent(session, event))) as unknown as () => void,
  )
  // agent/assistant-stream 在 agent scope 发射（this: Scoped<Agent>），插件 fiber 不是
  // agent dispatch 的祖先 —— 必须 global:true 才收得到（宿主 SessionAssistantStreamsListener
  // 同款注册式）。只此一条监听路径，勿再加 agent 层注册（会双投递 → token 重复）。
  disposers.push(
    ctx.on('agent/assistant-stream', (payload?: unknown) => {
      const p = payload as { agent?: unknown; frame?: unknown } | undefined
      guard('agent/assistant-stream', () => hub.onStream(p?.agent, p?.frame))
    }, { global: true }) as unknown as () => void,
  )
  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* 卸载尽力而为 */
      }
    }
  }
}
