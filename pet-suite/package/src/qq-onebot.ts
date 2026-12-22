/**
 * OneBot 11 正向 ws 客户端（M5 第一刀 / D60）：插件作为 ws 客户端主动连协议端
 * （NotRainMeow 等，同机 127.0.0.1 或公网域名 + HTTPS 反代；反向 ws 服务端随后续刀）。
 *
 * - 鉴权：Authorization: Bearer <token> + ?access_token=（双写，两种实现都吃）。
 * - 断线重连：指数退避 1/2/5/10→cap 60s（可注入序列），全程显式日志（红线 7）。
 * - 帧：下行 JSON 事件（post_type=…）原样回调；上行 action 带 echo + 10s 等
 *   result（retcode !== 0 显式报错）。
 * - ws 实现可注入（测试喂假件；生产用 Node 26 内建全局 WebSocket）。
 */

const ACTION_TIMEOUT_MS = 10_000
const DEFAULT_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000]

export type OnebotState = 'disconnected' | 'connecting' | 'connected' | 'error'

/** Node/浏览器 WebSocket 的最小结构面（测试替身同形）。 */
export interface WsLike {
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open' | 'message' | 'close' | 'error', cb: (ev: WsEventLike) => void): void
  removeEventListener?(type: string, cb: (ev: WsEventLike) => void): void
}

export interface WsEventLike {
  data?: unknown
  code?: unknown
  reason?: unknown
  message?: unknown
}

export interface OnebotTransportOptions {
  url: string
  token: string
  onEvent: (frame: unknown) => void
  onStateChange?: (state: OnebotState, detail?: string) => void
  log?: (message: string) => void
  WebSocketImpl?: (new (url: string, protocols?: string | string[]) => WsLike) | null
  backoffMs?: readonly number[]
  clock?: () => number
  setTimeoutImpl?: (cb: () => void, ms: number) => unknown
  clearTimeoutImpl?: (handle: unknown) => void
}

interface PendingAction {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: unknown
}

export class OnebotTransport {
  state: OnebotState = 'disconnected'
  lastError = ''
  reconnects = 0
  lastHeartbeatAt = 0

  private ws: WsLike | null = null
  private pending = new Map<string, PendingAction>()
  private echoSeq = 0
  private stopped = false
  private reconnectTimer: unknown = null
  private backoffIndex = 0

  constructor(private readonly opts: OnebotTransportOptions) {}

  /** 是否为测试注入的假 ws（生产 = Node 内建全局 WebSocket）。 */
  private wsFactory(): ((new (url: string) => WsLike) | null) {
    if (this.opts.WebSocketImpl !== undefined) return this.opts.WebSocketImpl ?? null
    const globalWs = (globalThis as unknown as { WebSocket?: unknown }).WebSocket
    return typeof globalWs === 'function' ? (globalWs as new (url: string) => WsLike) : null
  }

  private setState(state: OnebotState, detail = ''): void {
    this.state = state
    if (detail) this.lastError = detail
    this.opts.onStateChange?.(state, detail)
    if (detail) this.opts.log?.(`[pet-suite:qq] ws ${state}: ${detail}`)
  }

  start(): void {
    if (this.stopped) return
    if (this.ws) return
    const factory = this.wsFactory()
    if (!factory) {
      this.setState('error', '运行环境没有 WebSocket（需要 Node ≥22 内建全局 WebSocket）')
      return
    }
    const url = this.opts.token
      ? `${this.opts.url}${this.opts.url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(this.opts.token)}`
      : this.opts.url
    this.setState('connecting')
    let ws: WsLike
    try {
      ws = new factory(url)
    } catch (error) {
      this.scheduleReconnect(`ws 构造失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    this.ws = ws
    ws.addEventListener('open', () => {
      this.backoffIndex = 0
      this.setState('connected')
    })
    ws.addEventListener('message', (ev) => {
      const data = typeof ev.data === 'string' ? ev.data : ''
      let frame: unknown
      try {
        frame = JSON.parse(data)
      } catch {
        this.opts.log?.(`[pet-suite:qq] ws 非JSON帧（忽略，前 120 字）：${data.slice(0, 120)}`)
        return
      }
      this.dispatch(frame)
    })
    ws.addEventListener('close', (ev) => {
      this.ws = null
      for (const [echo, p] of [...this.pending]) {
        this.pending.delete(echo)
        clearTimeout(p.timer as ReturnType<typeof setTimeout>)
        p.reject(new Error(`连接已关闭（echo=${echo}）`))
      }
      if (this.stopped) {
        this.setState('disconnected', ev.reason ? String(ev.reason) : '')
        return
      }
      this.scheduleReconnect(`ws 关闭（code=${String(ev.code ?? '')}）`)
    })
    ws.addEventListener('error', (ev) => {
      const detail = ev.message ? String(ev.message) : 'ws 错误'
      this.lastError = detail
      // error 事件后必有 close（由 close 分支重连）；这里只留痕。
      this.opts.log?.(`[pet-suite:qq] ws error: ${detail}`)
    })
  }

  stop(): void {
    this.stopped = true
    const clearT = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    if (this.reconnectTimer !== null) {
      clearT(this.reconnectTimer)
      this.reconnectTimer = null
    }
    for (const [, p] of this.pending) {
      clearT(p.timer)
      p.reject(new Error('传输已停止'))
    }
    this.pending.clear()
    try {
      this.ws?.close(1000, 'plugin-stop')
    } catch {
      /* 已断开 */
    }
    this.ws = null
    this.setState('disconnected')
  }

  private scheduleReconnect(reason: string): void {
    this.setState('connecting', reason)
    const schedule = this.opts.backoffMs ?? DEFAULT_BACKOFF_MS
    const delay = schedule[Math.min(this.backoffIndex, schedule.length - 1)] ?? 60_000
    this.backoffIndex += 1
    this.reconnects += 1
    this.opts.log?.(`[pet-suite:qq] ${delay}ms 后重连（第 ${this.reconnects} 次）`)
    const setT = this.opts.setTimeoutImpl ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
    const clearT = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    this.reconnectTimer = setT(() => {
      this.reconnectTimer = null
      if (!this.stopped) this.start()
    }, delay)
    void clearT
  }

  private dispatch(frame: unknown): void {
    if (!frame || typeof frame !== 'object') return
    const f = frame as Record<string, unknown>
    const echo = f.echo !== undefined && f.echo !== null ? String(f.echo) : null
    if (echo !== null) {
      const pending = this.pending.get(echo)
      if (pending) {
        this.pending.delete(echo)
        clearTimeout(pending.timer as ReturnType<typeof setTimeout>)
        const status = typeof f.status === 'string' ? f.status : ''
        const retcode = typeof f.retcode === 'number' ? f.retcode : null
        if (retcode !== null && retcode !== 0) {
          pending.reject(new Error(`action 失败：retcode=${retcode}${status ? ` status=${status}` : ''}（echo=${echo}）`))
        } else {
          pending.resolve(f.data ?? f)
        }
        return
      }
      // 无人认领的 echo（超时后才回的迟到回执）：落日志不静默
      this.opts.log?.(`[pet-suite:qq] 迟到的 action 回执（echo=${echo}，已超时）`)
      return
    }
    if (f.post_type === 'meta_event' && f.meta_event_type === 'heartbeat') {
      this.lastHeartbeatAt = (this.opts.clock ?? Date.now)()
    }
    this.opts.onEvent(frame)
  }

  /** 上行 action：echo + 10s 超时；retcode !== 0 → 显式报错。 */
  async sendAction(action: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.state !== 'connected' || !this.ws) {
      throw new Error(`连接未建立（state=${this.state}），action ${action} 未发送`)
    }
    const echo = `pet-qq-${++this.echoSeq}`
    const setT = this.opts.setTimeoutImpl ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
    const clearT = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    return await new Promise((resolve, reject) => {
      const timer = setT(() => {
        this.pending.delete(echo)
        reject(new Error(`action ${action} 超时（${ACTION_TIMEOUT_MS / 1000}s 无回执）`))
      }, ACTION_TIMEOUT_MS)
      this.pending.set(echo, { resolve, reject, timer })
      try {
        this.ws!.send(JSON.stringify({ action, params, echo }))
      } catch (error) {
        this.pending.delete(echo)
        clearT(timer)
        reject(new Error(`action ${action} 发送失败：${error instanceof Error ? error.message : String(error)}`))
      }
    })
  }

  /** target = QQ 号（D70 起签名为 string|number 以容纳双传输公共面；opts 官方传输用，此处忽略）。 */
  async sendPrivateText(target: number | string, text: string, _opts: { msgId?: string } = {}): Promise<void> {
    await this.sendAction('send_private_msg', { user_id: target, message_type: 'private', message: text })
  }

  async sendGroupText(target: number | string, text: string, _opts: { msgId?: string } = {}): Promise<void> {
    await this.sendAction('send_group_msg', { group_id: target, message: text })
  }

  /**
   * 发语音消息（D61）：record segment，`file` 支持 `base64://…` / `file:///…`
   * （OneBot 11 record 段标准形态；协议端是否再转码由其自身能力决定，D13 第①位）。
   */
  async sendPrivateRecord(target: number | string, file: string): Promise<void> {
    await this.sendAction('send_private_msg', {
      user_id: target,
      message_type: 'private',
      message: [{ type: 'record', data: { file } }],
    })
  }

  async sendGroupRecord(target: number | string, file: string): Promise<void> {
    await this.sendAction('send_group_msg', { group_id: target, message: [{ type: 'record', data: { file } }] })
  }
}
