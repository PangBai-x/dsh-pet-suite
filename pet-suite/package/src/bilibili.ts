/**
 * B 站弹幕 ws 客户端（M6 前置 / D66）：社区通用协议（blivedm 同款，仅 node:zlib，
 * D10 明确不加 brotli）。设计稿 §13/§13.1；B 站认证细节设计稿零条文 —— 连通性
 * 实测是唯一真验（§16 风险兜底：失败显式报错，不静默）。
 *
 * 流程：resolveRoomId（短号→真实号）→ getDanmuInfo（匿名 token+host）→
 * wss://<host>/sub → auth（uid=0, protover=2, OP=7）→ 等回复 OP=8 → 心跳 30s
 * （OP=2，人气回包 OP=3）→ 消息帧 OP=5（ver=0 JSON / ver=2 zlib 递归拆包）。
 *
 * - 断线重连：指数退避 1/2/5/10/30/60s（qq-onebot 同款）；auth 回复成功后清零。
 * - D107 未开播守候：连接前先看 room_init 的 live_status，未开播 = 不建 ws、不撞
 *   断线退避表，改低频开播轮询（默认 60s）；开播后下一轮自动接上。
 * - 事件归一：DANMU_MSG→danmaku / SEND_GIFT→gift / GUARD_BUY→guard /
 *   INTERACT_WORD(msg_type=2)→follow；未知命令忽略并计数（红线 7：留痕不静默）。
 * - fetch / WebSocket 可注入（测试假件；生产 = Node ≥22 内建全局 WebSocket）。
 */
import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'

export const OP_HEARTBEAT = 2
export const OP_HEARTBEAT_REPLY = 3
export const OP_SEND_MSG = 5
export const OP_AUTH = 7
export const OP_AUTH_REPLY = 8

/** blivedm 同款心跳体（浏览器实现的 `[object Object]` 惯例，服务端只看头不看体）。 */
const HEARTBEAT_BODY = new TextEncoder().encode('[object Object]')
const DEFAULT_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000]
/** D75 守候模式：-352 指纹风控的分钟级慢速退避（独立于普通断线表；ws 一旦建立
 *  即长连接不再受指纹风控，D66 曾实证真连上收弹幕——守候 = 等间歇窗口自动抓住）。 */
const RISK_BACKOFF_MS = [60_000, 120_000, 300_000, 600_000, 900_000]
const AUTH_TIMEOUT_MS = 10_000
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const API_BASE = 'https://api.live.bilibili.com'
const MAX_DECODE_DEPTH = 3

export type BiliState = 'disconnected' | 'connecting' | 'connected' | 'error' | 'idle'

export interface BiliEvent {
  kind: 'danmaku' | 'gift' | 'guard' | 'follow'
  uid: number
  uname: string
  text?: string
  giftName?: string
  giftCount?: number
  guardLevel?: number
}

/** Node/浏览器 WebSocket 的最小结构面（测试替身同形；二进制帧必须可收发）。 */
export interface BiliWsLike {
  send(data: ArrayBuffer | Uint8Array | string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open' | 'message' | 'close' | 'error', cb: (ev: BiliWsEventLike) => void): void
  binaryType?: string
}

export interface BiliWsEventLike {
  data?: unknown
  code?: unknown
  reason?: unknown
  message?: unknown
}

export interface FetchResponseLike {
  ok: boolean
  status: number
  json(): Promise<unknown>
  headers?: { getSetCookie?: () => string[] }
}

export type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<FetchResponseLike>

export interface BiliApiOpts {
  apiBase?: string
  fetchImpl?: FetchLike | null
  log?: (message: string) => void
  /** wts 时间源（测试注入）。 */
  clock?: () => number
}

export interface BiliClientOptions extends BiliApiOpts {
  /** 短号或真实房间号都行（连接时先 resolve）。 */
  roomId: number
  onEvent: (event: BiliEvent) => void
  onStateChange?: (state: BiliState, detail?: string) => void
  WebSocketImpl?: (new (url: string) => BiliWsLike) | null
  backoffMs?: readonly number[]
  /** D107 未开播轮询间隔（默认 60s）：live_status=0 时不建 ws、按此低频复查。 */
  offlinePollMs?: number
  /** D75 守候模式：-352 风控的分钟级退避表（默认 1/2/5/10/15 分钟）。 */
  riskBackoffMs?: readonly number[]
  heartbeatMs?: number
  clock?: () => number
  setTimeoutImpl?: (cb: () => void, ms: number) => unknown
  clearTimeoutImpl?: (handle: unknown) => void
}

export interface BiliHost {
  host: string
  wssPort: number
}

function msg(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function defaultFetch(): FetchLike {
  const f = (globalThis as unknown as { fetch?: unknown }).fetch
  if (typeof f !== 'function') throw new Error('运行环境没有 fetch（需要 Node ≥18）')
  return f as FetchLike
}

// ── WBI 签名（D66 实测：getDanmuInfo 强制 w_rid/wts，无签名 = -352 风控） ────

/**
 * WBI 混排索引表（bilibili-API-collect 权威表，blivedm 同款）：
 * mixin_key = 按 32 位索引表重排 img_key+sub_key 后取前 32 字符。
 */
const WBI_KEY_INDEX_TABLE: readonly number[] = [
  46, 47, 18, 2, 53, 8, 28, 20, 50, 35, 42, 26, 10, 55, 13, 42,
  27, 43, 27, 15, 46, 44, 44, 2, 47, 30, 47, 6, 27, 39, 19, 44,
  21, 38, 47, 8, 46, 18, 17, 53, 43, 11, 41, 24, 27, 42, 26, 37,
  5, 30, 40, 33, 25, 22, 29, 41, 38, 39, 29, 7, 27, 50, 39, 56,
]

export function mixinKeyOf(imgKey: string, subKey: string): string {
  const joined = imgKey + subKey
  return WBI_KEY_INDEX_TABLE.map((i) => joined[i] ?? '').join('').slice(0, 32)
}

/**
 * 签名配方（与真浏览器抓包回放对照验证）：参数拼上 wts → 按 key 字典序排序 →
 * 值过滤 `!'()*` → urlencode → md5(query + mixin_key) = w_rid。
 */
export function signWbiQuery(
  params: Record<string, string>,
  mixinKey: string,
  wts: number,
): { query: string; wRid: string } {
  const all: Record<string, string> = { ...params, wts: String(wts) }
  const query = Object.keys(all)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(all[k] ?? '').replace(/[!'()*]/g, ''))}`)
    .join('&')
  const wRid = createHash('md5').update(query + mixinKey).digest('hex')
  return { query: `${query}&w_rid=${wRid}`, wRid }
}

interface WbiKeys {
  imgKey: string
  subKey: string
}

let wbiCache: { keys: WbiKeys; at: number } | null = null
const WBI_KEY_TTL_MS = 30 * 60 * 1000

/** -352 重试/测试用：清空 nav 密钥缓存（blivedm 同款语义）。 */
export function resetWbiCache(): void {
  wbiCache = null
}

async function getWbiKeys(opts: BiliApiOpts): Promise<WbiKeys> {
  const now = (opts.clock ?? Date.now)()
  if (wbiCache && now - wbiCache.at < WBI_KEY_TTL_MS) return wbiCache.keys
  // nav 匿名请求正常返回 code=-101（账号未登录），但 data.wbi_img 照常下发——
  // 不能走 biliApi 的 code===0 严格判定（2026-11-29 实测踩坑）。
  const doFetch = opts.fetchImpl ?? defaultFetch()
  let res: FetchResponseLike
  try {
    res = await doFetch('https://api.bilibili.com/x/web-interface/nav', { headers: { 'User-Agent': UA } })
  } catch (error) {
    throw new Error(`nav(wbi 密钥) API 请求失败：${msg(error)}`)
  }
  if (!res.ok) throw new Error(`nav(wbi 密钥) API HTTP ${res.status}`)
  const payload = (await res.json()) as { code?: number; data?: { wbi_img?: { img_url?: unknown; sub_url?: unknown } } }
  const img = payload.data?.wbi_img?.img_url
  const sub = payload.data?.wbi_img?.sub_url
  if (typeof img !== 'string' || typeof sub !== 'string') {
    throw new Error(`nav API 未返回 wbi_img 密钥（code=${payload.code}，B 站接口变更）`)
  }
  const parsed = {
    imgKey: img.split('/').pop()?.replace(/\.(png|jpg)$/, '') ?? '',
    subKey: sub.split('/').pop()?.replace(/\.(png|jpg)$/, '') ?? '',
  }
  if (!parsed.imgKey || !parsed.subKey) throw new Error('wbi 密钥解析失败（B 站接口变更）')
  wbiCache = { keys: parsed, at: now }
  return parsed
}

// ── buvid 引导（blivedm 同款：先访问主站让服务端下发 buvid3） ────────────────

let buvidCookie = ''
let buvidAt = 0

async function ensureBuvid(opts: BiliApiOpts): Promise<string> {
  const now = (opts.clock ?? Date.now)()
  if (buvidCookie && now - buvidAt < WBI_KEY_TTL_MS) return buvidCookie
  try {
    const doFetch = opts.fetchImpl ?? defaultFetch()
    const res = await doFetch('https://www.bilibili.com/', { headers: { 'User-Agent': UA } })
    const raw = (res as unknown as { headers?: { getSetCookie?: () => string[] } }).headers
    const cookies: string[] = []
    for (const c of raw?.getSetCookie?.() ?? []) {
      const pair = c.split(';')[0] ?? ''
      if (/^(buvid3|buvid4|b_nut)=/.test(pair)) cookies.push(pair)
    }
    if (cookies.length > 0) {
      buvidCookie = cookies.join('; ')
      buvidAt = now
    }
  } catch (error) {
    opts.log?.(`[pet-suite:live] buvid 引导失败（继续无 cookie 请求）：${msg(error)}`)
  }
  return buvidCookie
}

/** 组一帧（blivedm 同款 16 字节头：packlen/hdrlen/ver/op/seq，大端）。 */
export function makePacket(body: Uint8Array, op: number, ver = 1): Uint8Array {
  const out = new Uint8Array(16 + body.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, out.length, false)
  view.setUint16(4, 16, false)
  view.setUint16(6, ver, false)
  view.setUint32(8, op, false)
  view.setUint32(12, 1, false)
  out.set(body, 16)
  return out
}

export interface BiliPacket {
  ver: number
  op: number
  body: Uint8Array
}

/** 按 16 字节头循环拆包；坏帧（长度越界/头长不足）截断处返回已解析部分。 */
export function parsePackets(bytes: Uint8Array): BiliPacket[] {
  const packets: BiliPacket[] = []
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0
  while (offset + 16 <= bytes.byteLength) {
    const packLen = view.getUint32(offset, false)
    const headerLen = view.getUint16(offset + 4, false)
    const ver = view.getUint16(offset + 6, false)
    const op = view.getUint32(offset + 8, false)
    if (headerLen < 16 || packLen < headerLen || packLen > bytes.byteLength - offset) break
    packets.push({ ver, op, body: bytes.subarray(offset + headerLen, offset + packLen) })
    offset += packLen
  }
  return packets
}

/**
 * 弹幕/礼物/上舰/关注 → 统一形状；不关心的命令（进入房间等）返回 null。
 * DANMU_MSG 常带版本后缀（`DANMU_MSG:4:0:…`），取冒号前的主名匹配。
 */
export function normalizeEvent(cmd: string, json: Record<string, unknown>): BiliEvent | null {
  const kind = cmd.split(':')[0]
  if (kind === 'DANMU_MSG') {
    const info = json.info
    if (!Array.isArray(info) || info.length < 3) return null
    const user = Array.isArray(info[2]) ? (info[2] as unknown[]) : []
    const uid = typeof user[0] === 'number' ? user[0] : 0
    const uname = typeof user[1] === 'string' ? user[1] : ''
    const text = typeof info[1] === 'string' ? info[1] : ''
    return { kind: 'danmaku', uid, uname, text }
  }
  if (kind === 'SEND_GIFT') {
    const data = json.data
    if (!data || typeof data !== 'object') return null
    const d = data as Record<string, unknown>
    const guardLevel = typeof d.guard_level === 'number' && d.guard_level > 0 ? d.guard_level : undefined
    return {
      kind: 'gift',
      uid: typeof d.uid === 'number' ? d.uid : 0,
      uname: typeof d.uname === 'string' ? d.uname : '',
      giftName: typeof d.giftName === 'string' ? d.giftName : '',
      giftCount: typeof d.num === 'number' ? d.num : 1,
      guardLevel,
    }
  }
  if (kind === 'GUARD_BUY') {
    const data = json.data
    if (!data || typeof data !== 'object') return null
    const d = data as Record<string, unknown>
    return {
      kind: 'guard',
      uid: typeof d.uid === 'number' ? d.uid : 0,
      uname: typeof d.username === 'string' ? d.username : '',
      giftName: typeof d.gift_name === 'string' ? d.gift_name : '',
      giftCount: typeof d.num === 'number' ? d.num : 1,
      guardLevel: typeof d.guard_level === 'number' ? d.guard_level : undefined,
    }
  }
  if (kind === 'INTERACT_WORD') {
    const data = json.data
    if (!data || typeof data !== 'object') return null
    const d = data as Record<string, unknown>
    // msg_type=2 关注才算事件；msg_type=1 进入房间不生成（设计稿 §13 四级分流只取关注）
    if (d.msg_type !== 2) return null
    return {
      kind: 'follow',
      uid: typeof d.uid === 'number' ? d.uid : 0,
      uname: typeof d.uname === 'string' ? d.uname : '',
    }
  }
  return null
}

function toBytes(data: unknown): Uint8Array | null {
  if (typeof data === 'string') return null
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) {
    const v = data as ArrayBufferView
    return new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
  }
  return null
}

function toSendable(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

async function biliApi<T>(url: string, opts: BiliApiOpts, what: string): Promise<T> {
  const doFetch = opts.fetchImpl ?? defaultFetch()
  let res: FetchResponseLike
  try {
    res = await doFetch(url, { headers: { 'User-Agent': UA, Referer: 'https://live.bilibili.com/' } })
  } catch (error) {
    throw new Error(`${what} 请求失败：${msg(error)}`)
  }
  if (!res.ok) throw new Error(`${what} HTTP ${res.status}`)
  const payload = (await res.json()) as { code?: number; message?: string; data?: T }
  if (payload.code !== 0) {
    throw new Error(`${what} code=${payload.code}${payload.message ? `（${payload.message}）` : ''}`)
  }
  if (payload.data === undefined || payload.data === null) throw new Error(`${what} 响应缺 data`)
  return payload.data
}

/** room_init 一次取到真实房号 + 开播态（D107）。`live_status` 缺省 = 1（兼容
 *  老接口/测试假件；真房间未开播时 B 站返回 0）。 */
export async function resolveRoomInfo(roomId: number, opts: BiliApiOpts = {}): Promise<{ roomId: number; live: boolean }> {
  const data = await biliApi<{ room_id?: unknown; live_status?: unknown }>(
    `${opts.apiBase ?? API_BASE}/room/v1/Room/room_init?id=${roomId}`,
    opts,
    '房间信息 API',
  )
  if (typeof data.room_id !== 'number' || data.room_id <= 0) {
    throw new Error(`房间信息 API 未返回有效 room_id（roomId=${roomId}）`)
  }
  // 0 = 未开播；1 = 直播中；2 = 轮播中（也有弹幕）——非 0 一律视为链上。
  const live = data.live_status === undefined ? true : data.live_status !== 0
  return { roomId: data.room_id, live }
}

/** 短号 → 真实房间号（room_init，blivedm 同款；真实号传入同样返回 room_id）。 */
export async function resolveRoomId(roomId: number, opts: BiliApiOpts = {}): Promise<number> {
  return (await resolveRoomInfo(roomId, opts)).roomId
}

/**
 * 匿名弹幕连接信息（uid=0 不带登录 cookie）。2025-11 实测（D66）：本接口强制
 * WBI 签名（w_rid/wts + web_location），未签名 = -352；-352 时清密钥缓存重试
 * 一次（blivedm 同款），仍失败 = 显式报错并说明风控口径（浏览器可通、服务端
 * 可能被 TLS 指纹拦截——见设计稿 §16 / D66 验证记录）。
 */
export async function getDanmuInfo(realRoomId: number, opts: BiliApiOpts = {}): Promise<{ token: string; hosts: BiliHost[] }> {
  const doFetch = opts.fetchImpl ?? defaultFetch()
  const cookie = await ensureBuvid(opts)
  const callOnce = async (): Promise<{ code: number; message?: string; data?: { token?: unknown; host_list?: unknown; hosts?: unknown } }> => {
    const { imgKey, subKey } = await getWbiKeys(opts)
    const { query } = signWbiQuery(
      { id: String(realRoomId), type: '0', web_location: '444.8' },
      mixinKeyOf(imgKey, subKey),
      Math.floor((opts.clock ?? Date.now)() / 1000),
    )
    const url = `${opts.apiBase ?? API_BASE}/xlive/web-room/v1/index/getDanmuInfo?${query}`
    let res: FetchResponseLike
    try {
      res = await doFetch(url, {
        headers: {
          'User-Agent': UA,
          Referer: `https://live.bilibili.com/${realRoomId}`,
          ...(cookie ? { Cookie: cookie } : {}),
        },
      })
    } catch (error) {
      throw new Error(`弹幕连接信息 API 请求失败：${msg(error)}`)
    }
    if (!res.ok) throw new Error(`弹幕连接信息 API HTTP ${res.status}`)
    return (await res.json()) as { code: number; message?: string; data?: { token?: unknown; host_list?: unknown; hosts?: unknown } }
  }
  let payload = await callOnce()
  if (payload.code === -352) {
    // 风控判定：密钥可能轮换 → 清缓存重签一次（blivedm 同款）
    resetWbiCache()
    payload = await callOnce()
  }
  if (payload.code !== 0) {
    const hint = payload.code === -352
      ? '（B 站风控 -352：wbi 签名已按社区配方实现；若浏览器打开直播间正常而本接口持续 -352，说明服务端出口被指纹级风控拦截——见设计稿 §16 / D66 验证记录）'
      : ''
    throw new Error(`弹幕连接信息 API code=${payload.code}${payload.message ? `（${payload.message}）` : ''}${hint}`)
  }
  const data = payload.data
  return normalizeDanmuInfoData(data)
}

/** danmu.info data 归一（token + host_list/hosts 双形），getDanmuInfo 与 D76 bridge 共用。 */
export function normalizeDanmuInfoData(data: { token?: unknown; host_list?: unknown; hosts?: unknown } | null | undefined): { token: string; hosts: BiliHost[] } {
  if (!data || typeof data.token !== 'string' || !data.token) throw new Error('弹幕连接信息未返回 token')
  const list = Array.isArray(data.host_list) ? data.host_list : Array.isArray(data.hosts) ? data.hosts : []
  const hosts: BiliHost[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const h = item as Record<string, unknown>
    if (typeof h.host === 'string' && typeof h.wss_port === 'number') {
      hosts.push({ host: h.host, wssPort: h.wss_port })
    }
  }
  if (hosts.length === 0) throw new Error('弹幕连接信息未返回可用 host')
  return { token: data.token, hosts }
}

export class BiliDanmakuClient {
  state: BiliState = 'disconnected'
  lastError = ''
  reconnects = 0
  /** D107：未开播轮询次数（与断线重连分账，不算 reconnects）。 */
  offlinePolls = 0
  /** D107：未开播复查间隔（毫秒）——配置热更新时由 live.ts 直接改这里。 */
  offlinePollMs: number
  popularity = 0
  lastHeartbeatAt = 0
  unknownCommands = 0
  brotliFrames = 0
  realRoomId = 0
  authenticated = false

  private ws: BiliWsLike | null = null
  private stopped = false
  private reconnectTimer: unknown = null
  private heartbeatTimer: unknown = null
  private authTimer: unknown = null
  private backoffIndex = 0
  private brotliWarned = false
  private idleNoted = false
  /** D75 守候模式：-352 风控失败后切分钟级慢速退避（不打高频撞墙，保 IP 信用；
   *  ws 一旦建立即长连接不再受指纹风控）。auth 成功或非风控失败即退出守候。
   *  patrolling/nextRetryAt 公开只读（live.ts status 投影）。 */
  patrolling = false
  private riskIndex = 0
  /** 下一次连接尝试时间戳（clock 口径；0 = 无在途等待）。 */
  nextRetryAt = 0
  /** D76 浏览器接力：浏览器直播间页面（同站）取得的 danmu.info，喂进来绕开
   *  服务端 getDanmuInfo 指纹风控。roomIdReal=0 表示页面房号还没解析过（首连
   *  时解析一次并与配置房号比对）。auth 失败即弃（回退常规链），认证成功保留
   *  供断线重连优先使用。 */
  private bridgeInfo: { roomId: number; roomIdReal: number; token: string; hosts: BiliHost[] } | null = null
  /** 最近一次 bridge 喂入时间戳（clock 口径；0 = 从未喂过）。 */
  bridgeAt = 0

  constructor(private readonly opts: BiliClientOptions) {
    this.offlinePollMs = opts.offlinePollMs ?? 60_000
  }

  /** 有无在用/待用的接力 key（status 投影）。 */
  get bridgeActive(): boolean {
    return this.bridgeInfo !== null
  }

  /** D76：记录接力 key 并尽快用上（未连接时取消在途重连立即连）。形状/房号校验在
   *  service 层（live.ts bridgeDanmuInfo），这里只接已归一的材料。 */
  bridge(input: { roomId: number; token: string; hosts: BiliHost[] }): void {
    this.bridgeInfo = { roomId: input.roomId, roomIdReal: 0, token: input.token, hosts: input.hosts }
    this.bridgeAt = (this.opts.clock ?? Date.now)()
    if (this.stopped) return
    if (this.ws) {
      this.opts.log?.('[pet-suite:live] 接力 key 已记录（当前已连接，留作断线重连优先使用）')
      return
    }
    if (this.reconnectTimer !== null) {
      const clearT = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
      clearT(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.nextRetryAt = 0
    this.opts.log?.('[pet-suite:live] 收到浏览器接力 key，立即尝试连接')
    void this.connect()
  }

  private wsFactory(): (new (url: string) => BiliWsLike) | null {
    if (this.opts.WebSocketImpl !== undefined) return this.opts.WebSocketImpl ?? null
    const globalWs = (globalThis as unknown as { WebSocket?: unknown }).WebSocket
    return typeof globalWs === 'function' ? (globalWs as new (url: string) => BiliWsLike) : null
  }

  private setState(state: BiliState, detail = ''): void {
    this.state = state
    if (detail) this.lastError = detail
    this.opts.onStateChange?.(state, detail)
    if (detail) this.opts.log?.(`[pet-suite:live] ws ${state}: ${detail}`)
  }

  start(): void {
    if (this.stopped || this.ws) return
    void this.connect()
  }

  stop(): void {
    this.stopped = true
    this.clearTimers()
    try {
      this.ws?.close(1000, 'plugin-stop')
    } catch {
      /* 已断开 */
    }
    this.ws = null
    this.patrolling = false
    this.nextRetryAt = 0
    this.idleNoted = false
    this.bridgeInfo = null
    this.setState('disconnected')
  }

  private clearTimers(): void {
    const clearT = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    for (const t of [this.reconnectTimer, this.heartbeatTimer, this.authTimer]) {
      if (t !== null) clearT(t)
    }
    this.reconnectTimer = null
    this.heartbeatTimer = null
    this.authTimer = null
  }

  private async connect(): Promise<void> {
    if (this.stopped) return
    this.setState('connecting')
    let realRoomId: number
    let info: { token: string; hosts: BiliHost[] }
    try {
      const room = await resolveRoomInfo(this.opts.roomId, this.opts)
      realRoomId = room.roomId
      // D107：没开播就不碰 getDanmuInfo / ws —— 那两处才是 -352 风控与断线
      // 退避的来源。低频轮询等到 live_status=1 再走常规链。
      if (!room.live) {
        this.scheduleOfflinePoll()
        return
      }
      this.idleNoted = false
      // D76：有接力 key 优先用（绕开 getDanmuInfo 指纹风控）；房号不匹配显式弃用。
      if (this.bridgeInfo) {
        if (this.bridgeInfo.roomIdReal === 0) {
          this.bridgeInfo.roomIdReal = await resolveRoomId(this.bridgeInfo.roomId, this.opts)
        }
        if (this.bridgeInfo.roomIdReal !== realRoomId) {
          this.opts.log?.(
            `[pet-suite:live] 接力 key 房号不匹配（页面房间 ${this.bridgeInfo.roomIdReal} ≠ 配置房间 ${realRoomId}），弃用并回退常规链`,
          )
          this.bridgeInfo = null
        }
      }
      info = this.bridgeInfo
        ? { token: this.bridgeInfo.token, hosts: this.bridgeInfo.hosts }
        : await getDanmuInfo(realRoomId, this.opts)
    } catch (error) {
      this.scheduleReconnect(`B 站 API 失败：${msg(error)}`)
      return
    }
    if (this.stopped) return
    this.realRoomId = realRoomId
    this.openSocket(realRoomId, info)
  }

  private openSocket(realRoomId: number, info: { token: string; hosts: BiliHost[] }): void {
    const factory = this.wsFactory()
    if (!factory) {
      this.setState('error', '运行环境没有 WebSocket（需要 Node ≥22 内建全局 WebSocket）')
      return
    }
    const primary = info.hosts[0]
    if (!primary) {
      this.scheduleReconnect('弹幕连接信息无可用 host')
      return
    }
    const { host, wssPort } = primary
    this.setState('connecting', `连接 wss://${host}:${wssPort}/sub`)
    let ws: BiliWsLike
    try {
      ws = new factory(`wss://${host}:${wssPort}/sub`)
      if (typeof ws.binaryType === 'string') ws.binaryType = 'arraybuffer'
    } catch (error) {
      this.scheduleReconnect(`ws 构造失败：${msg(error)}`)
      return
    }
    this.ws = ws
    this.authenticated = false
    const authBody = new TextEncoder().encode(
      JSON.stringify({ uid: 0, roomid: realRoomId, protover: 2, platform: 'web', type: 2, key: info.token }),
    )
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return
      this.send(makePacket(authBody, OP_AUTH))
      const setT = this.opts.setTimeoutImpl ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
      this.authTimer = setT(() => {
        this.authTimer = null
        if (this.ws === ws && !this.authenticated) {
          this.lastError = `auth 回复超时（${AUTH_TIMEOUT_MS / 1000}s 未收到 OP=8）`
          try {
            ws.close(4000, 'auth-timeout')
          } catch {
            /* close 分支接管 */
          }
        }
      }, AUTH_TIMEOUT_MS)
    })
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return
      this.handleData(ev.data)
    })
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return
      this.ws = null
      const wasAuthenticated = this.authenticated
      this.authenticated = false
      this.clearTimers()
      // D76：bridged key 未通过认证（auth 超时 / 未认证即断）= key 无效或过期，
      // 弃用回退常规链；认证成功后断线 = key 大概率仍有效，保留供重连优先。
      if (this.bridgeInfo && !wasAuthenticated) {
        this.opts.log?.('[pet-suite:live] 接力 key 认证未通过，弃用并回退常规链（getDanmuInfo/守候照旧）')
        this.bridgeInfo = null
      }
      if (this.stopped) {
        this.setState('disconnected', ev.reason ? String(ev.reason) : '')
        return
      }
      this.scheduleReconnect(`ws 关闭（code=${String(ev.code ?? '')}）`)
    })
    ws.addEventListener('error', (ev) => {
      if (this.ws !== ws) return
      const detail = ev.message ? String(ev.message) : 'ws 错误'
      this.lastError = detail
      // error 事件后必有 close（由 close 分支重连）；这里只留痕。
      this.opts.log?.(`[pet-suite:live] ws error: ${detail}`)
    })
  }

  private send(bytes: Uint8Array): void {
    if (!this.ws) return
    try {
      this.ws.send(toSendable(bytes))
    } catch (error) {
      this.opts.log?.(`[pet-suite:live] 发送失败（close 分支接管重连）：${msg(error)}`)
    }
  }

  /** D107：房间未开播——低频轮询，不进断线退避表、不计 reconnects、不打风控墙。 */
  private scheduleOfflinePoll(): void {
    if (this.reconnectTimer !== null) {
      const clearOld = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
      clearOld(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const clock = this.opts.clock ?? Date.now
    const delay = Math.max(100, this.offlinePollMs)
    this.setState('idle')
    this.nextRetryAt = clock() + delay
    this.offlinePolls += 1
    if (!this.idleNoted) {
      this.idleNoted = true
      this.opts.log?.(`[pet-suite:live] 房间 ${this.opts.roomId} 未开播——不建弹幕连接，每 ${delay / 1000}s 复查一次（D107）`)
    }
    const setT = this.opts.setTimeoutImpl ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
    this.reconnectTimer = setT(() => {
      this.reconnectTimer = null
      this.nextRetryAt = 0
      if (!this.stopped) void this.connect()
    }, delay)
  }

  private scheduleReconnect(reason: string): void {
    // D75 防重入：新一次调度前清掉在途的重连定时器（旧表在异常路径下可能连排
    // 多次调度——泄漏的定时器既重复 connect 又吊住事件循环）。
    if (this.reconnectTimer !== null) {
      const clearOld = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
      clearOld(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.setState('connecting', reason)
    // D75 守候模式：-352 指纹风控 → 分钟级慢速退避（独立分账，不打高频撞墙）；
    // 其它失败（网络/断线）走原表。auth 成功（OP_AUTH_REPLY）双表全清零。
    const isRiskControl = reason.includes('-352') || reason.includes('风控')
    const clock = this.opts.clock ?? Date.now
    let delay: number
    if (isRiskControl) {
      this.patrolling = true
      const schedule = this.opts.riskBackoffMs ?? RISK_BACKOFF_MS
      delay = schedule[Math.min(this.riskIndex, schedule.length - 1)] ?? 900_000
      this.riskIndex += 1
    } else {
      this.patrolling = false
      const schedule = this.opts.backoffMs ?? DEFAULT_BACKOFF_MS
      delay = schedule[Math.min(this.backoffIndex, schedule.length - 1)] ?? 60_000
      this.backoffIndex += 1
    }
    this.nextRetryAt = clock() + delay
    this.reconnects += 1
    this.opts.log?.(
      `[pet-suite:live] ${isRiskControl ? '风控守候' : ''} ${delay / 1000}s 后重连（第 ${this.reconnects} 次）`,
    )
    const setT = this.opts.setTimeoutImpl ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
    this.reconnectTimer = setT(() => {
      this.reconnectTimer = null
      this.nextRetryAt = 0
      if (!this.stopped) void this.connect()
    }, delay)
  }

  private scheduleHeartbeat(): void {
    const interval = this.opts.heartbeatMs ?? 30_000
    const setT = this.opts.setTimeoutImpl ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
    this.heartbeatTimer = setT(() => {
      this.heartbeatTimer = null
      if (this.stopped || !this.ws || !this.authenticated) return
      this.send(makePacket(HEARTBEAT_BODY, OP_HEARTBEAT))
      this.scheduleHeartbeat()
    }, interval)
  }

  private handleData(data: unknown): void {
    const bytes = toBytes(data)
    if (!bytes) {
      this.unknownCommands += 1
      this.opts.log?.('[pet-suite:live] 收到非二进制帧（协议外，忽略计数）')
      return
    }
    const packets = parsePackets(bytes)
    if (packets.length === 0 && bytes.length > 0) {
      this.unknownCommands += 1
      this.opts.log?.(`[pet-suite:live] 坏帧无法拆包（${bytes.length} 字节，忽略计数）`)
      return
    }
    for (const pkt of packets) this.handlePacket(pkt, 0)
  }

  private handlePacket(pkt: BiliPacket, depth: number): void {
    if (pkt.op === OP_AUTH_REPLY) {
      this.authenticated = true
      this.backoffIndex = 0
      // D75：连接成功 = 退出守候（ws 长连接不再受指纹风控），风控分账清零；
      // 在途重连定时器一并清掉（auth 后它是废弃空转，且会吊住事件循环）。
      this.patrolling = false
      this.riskIndex = 0
      this.nextRetryAt = 0
      const clearT = this.opts.clearTimeoutImpl ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
      if (this.authTimer !== null) {
        clearT(this.authTimer)
        this.authTimer = null
      }
      if (this.reconnectTimer !== null) {
        clearT(this.reconnectTimer)
        this.reconnectTimer = null
      }
      this.setState('connected', `房间 ${this.realRoomId} 弹幕连接就绪`)
      this.scheduleHeartbeat()
      return
    }
    if (pkt.op === OP_HEARTBEAT_REPLY) {
      if (pkt.body.length >= 4) {
        this.popularity = new DataView(pkt.body.buffer, pkt.body.byteOffset, pkt.body.byteLength).getUint32(0, false)
      }
      this.lastHeartbeatAt = (this.opts.clock ?? Date.now)()
      return
    }
    if (pkt.op === OP_SEND_MSG) {
      if (pkt.ver === 2) {
        if (depth >= MAX_DECODE_DEPTH) {
          this.unknownCommands += 1
          this.opts.log?.(`[pet-suite:live] zlib 嵌套超过 ${MAX_DECODE_DEPTH} 层（协议异常，忽略计数）`)
          return
        }
        let inflated: Uint8Array
        try {
          inflated = inflateSync(pkt.body)
        } catch (error) {
          this.unknownCommands += 1
          this.opts.log?.(`[pet-suite:live] zlib 解压失败（忽略计数）：${msg(error)}`)
          return
        }
        for (const inner of parsePackets(inflated)) this.handlePacket(inner, depth + 1)
        return
      }
      if (pkt.ver === 3) {
        this.brotliFrames += 1
        if (!this.brotliWarned) {
          this.brotliWarned = true
          this.opts.log?.('[pet-suite:live] 收到 brotli 帧（ver=3）——D10 明确不加 brotli，本帧忽略；如持续出现请反馈协议变更')
        }
        return
      }
      if (pkt.ver === 0) {
        let json: unknown
        try {
          json = JSON.parse(new TextDecoder().decode(pkt.body))
        } catch (error) {
          this.unknownCommands += 1
          this.opts.log?.(`[pet-suite:live] 消息帧非 JSON（忽略计数）：${msg(error)}`)
          return
        }
        if (!json || typeof json !== 'object' || Array.isArray(json)) {
          this.unknownCommands += 1
          return
        }
        const cmd = (json as Record<string, unknown>).cmd
        const event = typeof cmd === 'string' ? normalizeEvent(cmd, json as Record<string, unknown>) : null
        if (event) {
          this.opts.onEvent(event)
        } else {
          this.unknownCommands += 1
        }
        return
      }
      this.unknownCommands += 1
      return
    }
    // 其它 op（服务器握手过渡帧等）：忽略计数
    this.unknownCommands += 1
  }
}
