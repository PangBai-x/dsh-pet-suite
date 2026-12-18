/**
 * QQ 官方 Bot「扫码连接」（2026-12-18）：用 QQ 开放平台第三方 Agent 接入 SDK
 * （`@tencent-connect/qqbot-connector`）在设置页生成二维码，手机 QQ 扫码后由平台
 * 下发该机器人的 AppID / AppSecret，省去手工去开放平台复制。
 *
 * 设计要点：
 * - 两个外部依赖（connector SDK + qrcode-generator）都是**缓存动态 import**——不许
 *   顶层静态 import：DSH 0.3.0 的 app-boot 加载器对依赖解析敏感（R24 `msedge-tts`
 *   前车之鉴），且真机没装成依赖时只应让「扫码连接」这一步显式报错，不能拖垮 core row。
 * - 扫码会话单例：再次 start 会先中止旧轮询；TTL（默认 5 分钟）到点自动收尾；显式
 *   cancel 立即中止 SDK 轮询。二维码过期由 SDK 自动换新码（onQrDisplayed 会再回调）。
 * - AppSecret 只在内存里活到会话结束（下一次 start / cancel / dispose），只通过已
 *   鉴权的 `/pet/v1/admin/qq/qr/*` 管理面下发，不写日志。
 * - 可注入 `starter` / `renderQr`：单测零真网、零真实二维码依赖。
 */

/** 扫码成功后平台下发的凭据（与 connector SDK 的 QrConnectCredentials 同形）。 */
export interface QqQrCredentials {
  appId: string
  appSecret: string
  userOpenid?: string
}

/** SDK `startQrConnect` 的回调面（只列我们用到的）。 */
export interface QqQrCallbacks {
  onSuccess: (credentials: QqQrCredentials[]) => void
  onFailure: (error: Error) => void
  onQrDisplayed?: (url: string) => void
  onQrExpired?: () => void
}

export interface QqQrStartOptions {
  displayQrCodeToConsole?: boolean
  source?: string
  signal?: AbortSignal
}

/** 起一轮扫码轮询，返回停止函数（与 SDK `startQrConnect` 同签名）。 */
export type QqQrStarter = (callbacks: QqQrCallbacks, options?: QqQrStartOptions) => () => void

export type QqQrState = 'pending' | 'success' | 'failed' | 'canceled' | 'timeout'

export interface QqQrSnapshot {
  id: string
  state: QqQrState
  /** 手机 QQ 扫码后打开的授权页链接（二维码内容）。 */
  url?: string
  /** 二维码图片（`data:image/svg+xml;base64,…`），供设置页 `<img>` 直接显示。 */
  qr?: string
  /** 失败 / 超时原因（红线 7：显式报错）。 */
  error?: string
  /** 扫码成功后的凭据（仅 state=success 时存在）。 */
  appId?: string
  appSecret?: string
  /** 二维码自动换新次数（过期刷新）。 */
  refreshes?: number
  createdAt: number
  updatedAt: number
}

export interface QqQrManagerOptions {
  /** 测试注入：返回扫码 starter（默认动态加载 connector SDK）。 */
  starter?: () => QqQrStarter | Promise<QqQrStarter>
  /** 测试注入：把二维码链接渲染成图片 data URL（默认 qrcode-generator 出 SVG）。 */
  renderQr?: (url: string) => string | Promise<string>
  /** 接入方标识（拼进二维码链接的 source 参数；留空显示为「第三方机器人」）。 */
  source?: string
  /** 整轮扫码会话的最长等待时间（毫秒），默认 5 分钟。 */
  ttlMs?: number
  /** 日志（只记状态与错误，绝不记链接 / 凭据）。 */
  log?: (message: string) => void
}

interface QrFactory {
  (typeNumber: number, errorCorrectionLevel: string): {
    addData: (data: string) => void
    make: () => void
    createSvgTag: (opts?: { cellSize?: number; margin?: number; scalable?: boolean }) => string
  }
}

interface InternalSession {
  id: string
  state: QqQrState
  url?: string
  qr?: string
  error?: string
  appId?: string
  appSecret?: string
  refreshes: number
  createdAt: number
  updatedAt: number
  stop: (() => void) | null
  timer: ReturnType<typeof setTimeout> | null
}

const DEFAULT_TTL_MS = 5 * 60_000
const SDK_PACKAGE = '@tencent-connect/qqbot-connector'
const QR_PACKAGE = 'qrcode-generator'

let sdkPromise: Promise<QqQrStarter> | null = null
let qrLibPromise: Promise<QrFactory> | null = null

/** 缓存动态加载 connector SDK；失败不缓存（下次重试），错误信息可读。 */
function loadSdk(): Promise<QqQrStarter> {
  sdkPromise ??= (async () => {
    let mod: { startQrConnect?: unknown; default?: { startQrConnect?: unknown } }
    try {
      mod = (await import(SDK_PACKAGE)) as unknown as typeof mod
    } catch (error) {
      throw new Error(
        `无法加载扫码连接 SDK（${SDK_PACKAGE}）：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const fn = mod.startQrConnect ?? mod.default?.startQrConnect
    if (typeof fn !== 'function') throw new Error(`${SDK_PACKAGE} 缺 startQrConnect 导出（版本不匹配）`)
    return fn as QqQrStarter
  })().catch((error) => {
    sdkPromise = null
    throw error
  })
  return sdkPromise
}

/** 缓存动态加载二维码库（默认渲染：QR 链接 → 白底黑块 SVG data URL）。 */
function loadQrLib(): Promise<QrFactory> {
  qrLibPromise ??= (async () => {
    let mod: { default?: unknown }
    try {
      mod = (await import(QR_PACKAGE)) as unknown as typeof mod
    } catch (error) {
      throw new Error(
        `无法加载二维码生成库（${QR_PACKAGE}）：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const fn = typeof mod.default === 'function' ? mod.default : mod
    if (typeof fn !== 'function') throw new Error(`${QR_PACKAGE} 导出形状异常（版本不匹配）`)
    return fn as QrFactory
  })().catch((error) => {
    qrLibPromise = null
    throw error
  })
  return qrLibPromise
}

async function defaultRenderQr(url: string): Promise<string> {
  const factory = await loadQrLib()
  const qr = factory(0, 'M')
  qr.addData(url)
  qr.make()
  // 白底由库自带（<rect fill="white">），深色主题下也能扫；scalable = 设置页按 180px 显示不糊。
  const svg = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}

/** 单例式扫码会话管理器（一次只保留一轮；新 start 中止旧的）。 */
export class QqQrManager {
  private current: InternalSession | null = null
  private seq = 0
  private readonly ttlMs: number

  constructor(private readonly opts: QqQrManagerOptions = {}) {
    this.ttlMs = typeof opts.ttlMs === 'number' && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_TTL_MS
  }

  /** 开始一轮扫码：立刻返回 pending 快照（二维码异步就绪，客户端轮询 status 取 qr）。 */
  async start(): Promise<QqQrSnapshot> {
    const previous = this.current
    if (previous) {
      if (previous.state === 'pending') {
        previous.state = 'canceled'
        previous.error = '已重新生成二维码'
      }
      this.cleanup(previous)
      this.current = null
    }
    const now = Date.now()
    const id = `qr-${++this.seq}-${now.toString(36)}`
    const session: InternalSession = {
      id,
      state: 'pending',
      refreshes: 0,
      createdAt: now,
      updatedAt: now,
      stop: null,
      timer: null,
    }
    this.current = session
    session.timer = setTimeout(() => {
      session.timer = null
      if (this.current !== session || session.state !== 'pending') return
      this.finish(session, 'timeout', '等待扫码超时，请重新生成二维码')
    }, this.ttlMs)
    // 不阻塞进程退出（单测 / 宿主关闭时不必等 5 分钟）。
    ;(session.timer as { unref?: () => void }).unref?.()
    void this.begin(session)
    return this.snapshotOf(session)
  }

  /** 查当前会话（带 id 则只认该会话；不存在 / 不匹配 → null）。 */
  status(id?: string): QqQrSnapshot | null {
    const session = this.current
    if (!session) return null
    if (id && session.id !== id) return null
    return this.snapshotOf(session)
  }

  /** 中止当前会话（用户点取消 / 插件卸载）。返回收尾后的快照。 */
  cancel(): QqQrSnapshot | null {
    const session = this.current
    if (!session) return null
    if (session.state === 'pending') this.finish(session, 'canceled', '已取消扫码')
    return this.snapshotOf(session)
  }

  /** 卸载清理：中止轮询、清定时器、丢弃内存里的凭据。 */
  dispose(): void {
    const session = this.current
    if (!session) return
    if (session.state === 'pending') {
      session.state = 'canceled'
      session.error = '已取消扫码'
    }
    this.cleanup(session)
    this.current = null
  }

  private async begin(session: InternalSession): Promise<void> {
    let starter: QqQrStarter
    try {
      starter = this.opts.starter ? await this.opts.starter() : await loadSdk()
    } catch (error) {
      if (this.current === session && session.state === 'pending') {
        this.finish(session, 'failed', error instanceof Error ? error.message : String(error))
      }
      return
    }
    if (this.current !== session || session.state !== 'pending') return
    let stop: unknown
    try {
      stop = starter(
        {
          onQrDisplayed: (url) => this.onQrDisplayed(session, url),
          onQrExpired: () => {
            if (this.current !== session || session.state !== 'pending') return
            session.refreshes += 1
            session.updatedAt = Date.now()
          },
          onSuccess: (credentials) => this.onSuccess(session, credentials),
          onFailure: (error) => {
            if (this.current !== session || session.state !== 'pending') return
            this.finish(session, 'failed', error instanceof Error ? error.message : String(error))
          },
        },
        { displayQrCodeToConsole: false, ...(this.opts.source ? { source: this.opts.source } : {}) },
      )
    } catch (error) {
      if (this.current === session && session.state === 'pending') {
        this.finish(session, 'failed', `启动扫码轮询失败：${error instanceof Error ? error.message : String(error)}`)
      }
      return
    }
    if (typeof stop === 'function') {
      // 回调可能在 starter 返回前就同步触发（成功/失败）——此时补一次 stop，避免轮询泄漏。
      if (this.current !== session || session.state !== 'pending') {
        try {
          ;(stop as () => void)()
        } catch {
          /* 已结束 */
        }
      } else {
        session.stop = stop as () => void
      }
    }
  }

  private onQrDisplayed(session: InternalSession, rawUrl: string): void {
    if (this.current !== session || session.state !== 'pending') return
    const url = typeof rawUrl === 'string' ? rawUrl.trim() : ''
    if (!url) return
    session.url = url
    session.qr = undefined
    session.updatedAt = Date.now()
    void this.renderQr(session, url)
  }

  private async renderQr(session: InternalSession, url: string): Promise<void> {
    try {
      const qr = this.opts.renderQr ? await this.opts.renderQr(url) : await defaultRenderQr(url)
      if (this.current !== session || session.state !== 'pending') return
      if (session.url !== url) return // 已换新码，旧渲染结果作废
      session.qr = qr
      session.updatedAt = Date.now()
    } catch (error) {
      if (this.current !== session || session.state !== 'pending') return
      if (session.url !== url) return
      this.finish(session, 'failed', `二维码生成失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private onSuccess(session: InternalSession, credentials: QqQrCredentials[]): void {
    if (this.current !== session || session.state !== 'pending') return
    const first = Array.isArray(credentials) ? credentials[0] : undefined
    const appId = typeof first?.appId === 'string' ? first.appId.trim() : ''
    const appSecret = typeof first?.appSecret === 'string' ? first.appSecret.trim() : ''
    if (!appId || !appSecret) {
      this.finish(session, 'failed', '扫码成功但平台未返回 AppID / AppSecret（请重试）')
      return
    }
    session.appId = appId
    session.appSecret = appSecret
    this.finish(session, 'success')
    this.opts.log?.(`[pet-suite] QQ 官方 Bot 扫码连接成功（AppID ${appId}）`)
  }

  private finish(session: InternalSession, state: Exclude<QqQrState, 'pending'>, error?: string): void {
    if (session.state !== 'pending') return
    session.state = state
    if (error) session.error = error
    session.updatedAt = Date.now()
    this.cleanup(session)
    if (state !== 'success') {
      this.opts.log?.(`[pet-suite] QQ 官方 Bot 扫码连接结束：${state}（${session.error || '无附加信息'}）`)
    }
  }

  private cleanup(session: InternalSession): void {
    if (session.timer) {
      clearTimeout(session.timer)
      session.timer = null
    }
    const stop = session.stop
    session.stop = null
    if (stop) {
      try {
        stop()
      } catch {
        /* SDK 已结束 */
      }
    }
  }

  private snapshotOf(session: InternalSession): QqQrSnapshot {
    return {
      id: session.id,
      state: session.state,
      ...(session.url ? { url: session.url } : {}),
      ...(session.qr ? { qr: session.qr } : {}),
      ...(session.error ? { error: session.error } : {}),
      ...(session.appId ? { appId: session.appId } : {}),
      ...(session.appSecret ? { appSecret: session.appSecret } : {}),
      ...(session.refreshes > 0 ? { refreshes: session.refreshes } : {}),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    }
  }
}
