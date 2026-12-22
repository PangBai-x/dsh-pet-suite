/**
 * 抖音直播弹幕客户端（2026-12-22）：基于 @elysionjs/dylive-ws（MIT）读取
 * webcast/im/push/v2 的只读消息流，并归一成与 B 站同形的插件事件。
 *
 * - 依赖采用缓存动态 import（沿用 R24 护栏：不顶层静态 import；缺依赖只让抖音
 *   组件显式报错，不拖垮 core row / 0.3.0 加载器）。
 * - 事件映射：Chat -> danmaku、Gift -> gift（连击只在结束时产出一条，数量取连击
 *   总数）、Follow -> follow、FansClub 加入/升级 -> guard；Member/Like 不进生成
 *   管线，只更新在线人数 / 点赞总数（状态卡展示）。
 * - 重连交给 SDK 指数退避（1s 到 30s）；错误显式进 lastError（红线 7 不静默）。
 * - SDK 加载与 createClient 可注入（单测零真网）。
 */

export type DouyinEventKind = 'danmaku' | 'gift' | 'guard' | 'follow'

export interface DouyinEvent {
  kind: DouyinEventKind
  /** 抖音用户 UID（字符串，可能超出 Number 安全整数）。事件缺 id 时为空串。 */
  uid: string
  uname: string
  text?: string
  giftName?: string
  giftCount?: number
  guardLevel?: number
}

export type DouyinState = 'disconnected' | 'connecting' | 'connected' | 'error'

/** SDK client 的最小结构面（测试替身同形）。 */
export interface DouyinSdkClientLike {
  on(event: string, listener: (value: any) => void): () => void
  start(): Promise<void>
  stop(): Promise<void>
  dispose?(): Promise<void>
  getStatus?(): { status?: string; resolvedRoomId?: string; retryCount?: number; connectedAt?: number | null; lastMessageAt?: number | null }
}

export interface DouyinSdkModuleLike {
  createClient(options: Record<string, unknown>): DouyinSdkClientLike
}

export interface DouyinClientOptions {
  /** 网页直播间号 = live.douyin.com/ 后面的数字（web_rid）。 */
  roomId: string
  /** 可选：抖音网页登录态 Cookie；留空 = 匿名。不落日志。 */
  cookie?: string
  onEvent: (event: DouyinEvent) => void
  onStateChange?: (state: DouyinState, detail?: string) => void
  onStats?: (stats: { memberCount?: number; likeTotal?: number }) => void
  log?: (message: string) => void
  /** 测试注入：SDK 模块加载器（默认缓存动态 import）。 */
  loadSdk?: () => Promise<DouyinSdkModuleLike>
  /** 测试注入：绕过 SDK 加载直接给 createClient。 */
  createClientImpl?: (options: Record<string, unknown>) => DouyinSdkClientLike
}

const RECONNECT: { maxRetries: number; initialDelay: number; maxDelay: number } = {
  maxRetries: Number.POSITIVE_INFINITY,
  initialDelay: 1_000,
  maxDelay: 30_000,
}

let sdkPromise: Promise<DouyinSdkModuleLike> | null = null

async function loadSdk(): Promise<DouyinSdkModuleLike> {
  sdkPromise ??= (async () => {
    let mod: unknown
    try {
      mod = await import('@elysionjs/dylive-ws')
    } catch (error) {
      throw new Error(
        `无法加载抖音直播 SDK（@elysionjs/dylive-ws）：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const sdk = mod as { createClient?: unknown }
    if (typeof sdk.createClient !== 'function') {
      throw new Error('@elysionjs/dylive-ws 缺 createClient 导出（版本不匹配）')
    }
    return sdk as DouyinSdkModuleLike
  })().catch((error) => {
    sdkPromise = null
    throw error
  })
  return sdkPromise
}

function intOf(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/**
 * 抖音原始事件 -> 插件事件（导出供单测直驱）。非生成类（member/like）/ 未知 / 无效返回 null。
 * 礼物连击：只在结束时（repeatEnd=true）发出，数量取 comboCount / repeatCount / groupCount / totalCount 最大值。
 */
export function mapDouyinEvent(raw: unknown): DouyinEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const ev = raw as Record<string, unknown>
  const userRaw = ev.user && typeof ev.user === 'object' ? (ev.user as Record<string, unknown>) : {}
  const uid = typeof userRaw.id === 'string' || typeof userRaw.id === 'number' ? String(userRaw.id).trim() : ''
  const uname = typeof userRaw.name === 'string' ? userRaw.name : ''
  const type = typeof ev.type === 'string' ? ev.type : ''

  if (type === 'message') {
    const text = typeof ev.content === 'string' ? ev.content.trim() : ''
    if (!text) return null
    return { kind: 'danmaku', uid, uname, text }
  }
  if (type === 'gift') {
    const giftRaw = ev.gift && typeof ev.gift === 'object' ? (ev.gift as Record<string, unknown>) : {}
    const combo = giftRaw.combo === true
    const repeatEnd = ev.repeatEnd === true
    // 礼物连击：中间推送不出谢礼，连击结束（repeatEnd）一条顶总量，避免连发几十条感谢。
    if (combo && !repeatEnd) return null
    const count = Math.max(
      1,
      intOf(ev.comboCount),
      intOf(ev.repeatCount),
      intOf(ev.groupCount),
      intOf(ev.totalCount),
    )
    const giftId = giftRaw.id !== undefined ? String(giftRaw.id) : ''
    const giftName = typeof giftRaw.name === 'string' ? giftRaw.name : giftId ? `礼物(${giftId})` : '礼物'
    return { kind: 'gift', uid, uname, giftName, giftCount: count }
  }
  if (type === 'follow') {
    return { kind: 'follow', uid, uname }
  }
  if (type === 'fansclub') {
    const action = typeof ev.action === 'string' ? ev.action : ''
    return {
      kind: 'guard',
      uid,
      uname,
      giftName: action === 'upgrade' ? '粉丝团升级' : '粉丝团',
      giftCount: 1,
    }
  }
  return null
}

/** SDK 状态 -> 插件状态。 */
export function mapSdkStatus(status: unknown): DouyinState {
  switch (String(status ?? '')) {
    case 'connected':
      return 'connected'
    case 'connecting':
    case 'reconnecting':
    case 'idle':
      return 'connecting'
    case 'failed':
      return 'error'
    default:
      return 'disconnected'
  }
}

/** 单连接客户端：启动后由 SDK 负责断线重连；对外暴露状态与统计只读面。 */
export class DouyinDanmakuClient {
  state: DouyinState = 'disconnected'
  lastError = ''
  reconnects = 0
  resolvedRoomId = ''
  memberCount = 0
  likeTotal = 0
  lastEventAt = 0
  ignored = 0

  private client: DouyinSdkClientLike | null = null
  private unsubs: Array<() => void> = []
  private stopped = false
  private starting = false

  constructor(private readonly opts: DouyinClientOptions) {}

  start(): void {
    if (this.stopped || this.starting || this.client) return
    this.starting = true
    this.setState('connecting')
    void this.connect()
  }

  private async connect(): Promise<void> {
    let client: DouyinSdkClientLike
    try {
      const cookie = String(this.opts.cookie ?? '').replace(/[\r\n\0]/g, '').trim()
      const sdkOptions: Record<string, unknown> = {
        roomId: this.opts.roomId,
        reconnect: RECONNECT,
        ...(cookie ? { cookie } : {}),
      }
      if (this.opts.createClientImpl) {
        client = this.opts.createClientImpl(sdkOptions)
      } else {
        const sdk = await (this.opts.loadSdk ? this.opts.loadSdk() : loadSdk())
        if (this.stopped) return
        client = sdk.createClient(sdkOptions)
      }
    } catch (error) {
      this.starting = false
      if (!this.stopped) this.setState('error', error instanceof Error ? error.message : String(error))
      return
    }
    if (this.stopped) {
      await this.disposeClient(client)
      return
    }
    this.starting = false
    this.client = client
    this.unsubs = [
      client.on('event', (value) => this.onRawEvent(value)),
      client.on('statusChange', (value) => this.onSdkStatus(value)),
      client.on('error', (error) => this.onSdkError(error)),
      client.on('unknownCommand', () => { this.ignored += 1 }),
      client.on('schemaMismatch', () => { this.ignored += 1 }),
    ]
    try {
      await client.start()
    } catch (error) {
      if (!this.stopped) this.setState('error', error instanceof Error ? error.message : String(error))
    }
  }

  private onRawEvent(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return
    const ev = raw as Record<string, unknown>
    // 在线人数 / 点赞：只更新状态统计，不进生成管线。
    if (ev.type === 'member') {
      const count = intOf(ev.memberCount)
      if (count) {
        this.memberCount = count
        this.opts.onStats?.({ memberCount: count })
      }
      return
    }
    if (ev.type === 'like') {
      const total = intOf(ev.total)
      if (total) this.likeTotal = Math.max(this.likeTotal, total)
      else this.likeTotal += intOf(ev.count) || 1
      this.opts.onStats?.({ likeTotal: this.likeTotal })
      return
    }
    const mapped = mapDouyinEvent(raw)
    if (!mapped) return
    this.lastEventAt = Date.now()
    this.opts.onEvent(mapped)
  }

  private onSdkStatus(status: unknown): void {
    if (this.stopped) return
    const snap = status && typeof status === 'object' ? (status as Record<string, unknown>) : {}
    if (typeof snap.resolvedRoomId === 'string' && snap.resolvedRoomId) this.resolvedRoomId = snap.resolvedRoomId
    const next = mapSdkStatus(snap.status)
    // 从 connected 掉回 connecting = 一次断线重连（SDK 的 retryCount 成功收消息后会清零，不拿来当次数）。
    if (next === 'connecting' && this.state === 'connected') this.reconnects += 1
    this.setState(next)
  }

  private onSdkError(error: unknown): void {
    if (this.stopped) return
    const message = error instanceof Error ? error.message : String(error ?? '')
    if (!message) return
    this.lastError = message
    this.opts.log?.(`[pet-suite:douyin] 连接错误：${message}`)
  }

  private setState(state: DouyinState, detail = ''): void {
    if (detail) this.lastError = detail
    const changed = this.state !== state
    this.state = state
    if (!this.stopped && changed) this.opts.onStateChange?.(state, detail)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.starting = false
    this.setState('disconnected')
    for (const unsub of this.unsubs.splice(0)) {
      try { unsub() } catch { /* 已退订 */ }
    }
    const client = this.client
    this.client = null
    if (client) void this.disposeClient(client)
  }

  private async disposeClient(client: DouyinSdkClientLike): Promise<void> {
    try {
      if (typeof client.dispose === 'function') await client.dispose()
      else await client.stop()
    } catch {
      /* SDK 已结束 */
    }
  }
}
