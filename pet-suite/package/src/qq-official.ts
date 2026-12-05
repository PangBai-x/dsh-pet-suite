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
 * - 语音：v1 不支持（capabilities.voice=false）——上层显式降级补文本。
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
/** seq 管理器 LRU 上限（msg_id 60 分钟过期，200 条远超任何真实窗口）。 */
const SEQ_MAP_MAX = 200

export interface OfficialTransportOptions {
  appId: string
  appSecret: string
  /** REST 基域名（默认官方 api.bot.qq.com；沙箱/测试 mock 指向用）。 */
  baseUrl?: string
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

/** 官方 dispatch 事件归一（导出供单测直驱）：非消息事件 → null。 */
export function parseOfficialDispatch(t: string, d: unknown): ParsedQqMessage | null {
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
  if (t === 'GROUP_AT_MESSAGE_CREATE') {
    const groupId = typeof payload.group_openid === 'string' && payload.group_openid ? payload.group_openid : null
    if (!groupId) return null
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
      text: stripAtMentions(content),
      // 平台只推「@ 机器人」的群消息（§12.1 能力边界）——群事件恒 atMe=true。
      atMe: true,
      voice: null,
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
      text: content,
      atMe: false,
      voice: null,
    }
  }
  return null
}

/** 剥离群消息里的 @ 段（`<@!BOTID>` 形态）并压缩空白——正文进管线。 */
function stripAtMentions(content: string): string {
  return content.replace(/<@!?[A-Za-z0-9_-]+>/g, ' ').replace(/\s+/g, ' ').trim()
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
    const message = parseOfficialDispatch(t, frame.d)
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
    const body: Record<string, unknown> = {
      msg_type: 0,
      content: text,
      msg_seq: msgId ? this.nextSeq(msgId) : 1,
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
      const retryBody = { ...body, msg_seq: msgId ? this.nextSeq(msgId) : 1 }
      await this.postJson(path, retryBody, fresh)
    }
  }

  private async postJson(path: string, body: Record<string, unknown>, forceToken?: string): Promise<void> {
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
  }
}
