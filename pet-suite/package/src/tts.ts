/**
 * dsh-pet-suite tts row（M4，设计稿 §11.1 / D12 / D20 / D22）：语音合成服务层。
 *
 * **配置只在这里**（红线 8）：供应商链（有序，链首 = 主）、语速、缓存。桌宠 / QQ /
 * Web 都只调 `/pet/v1/tts`，不再各自维护引擎与凭据；桌宠侧保留本地 TTS 仅作
 * **DSH 不可用时的兜底**（D53）。
 *
 * 协议：`openai-speech` —— OpenAI `/audio/speech` 兼容端点
 * （`POST {baseUrl}/audio/speech` JSON `{model,input,voice,speed,response_format}` →
 * 音频字节）。选它是因为 MiMo / DashScope 兼容面 / 聚合站 / 本地起服务都吃这一种形状；
 * 逐家自研适配不做（D12）。
 *
 * 失败语义（红线 7）：按序降级；全链失败 = 聚合显式错误，绝不静默。
 *
 * 缓存：内容哈希（地址 + 模型 + 音色 + 语速 + 文本）→
 * `$DSH_HOME/pet-suite/tts-cache/<key>.mp3`；写盘先 `.part` 再改名（半截文件不会
 * 被当成缓存播出一声静音）。
 */

import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import z from '@deepseek-ai/schemastery'

import { getPetCore } from './coreregistry.js'
import type { HostContext } from './hostservices.js'
import { ringApiKey } from './stt.js'

export const TTS_PROTOCOLS = ['openai-speech'] as const
export type TtsProtocol = (typeof TTS_PROTOCOLS)[number]
export const TTS_FORM_HINT = TTS_PROTOCOLS.join(' / ')

/** 单次合成的文本上限（字符）：再长由调用方切段。 */
export const MAX_TTS_CHARS = 600
/** 单环请求超时（首字延迟 + 整段合成）。 */
export const TTS_TIMEOUT_MS = 30_000
/** 缓存文件数上限：超出按 mtime 从旧到新删。 */
export const TTS_CACHE_MAX_FILES = 400

export interface TtsRingConfig {
  /** 协议 id：见 TTS_PROTOCOLS。 */
  id: string
  /** 渠道 id（D64）：档级 ttsBinding.channelId 引用这里的值；空 = 回退用协议 id 匹配
   *  （单协议现状下多环都叫 openai-speech，配了多环就应该显式给每环渠道 id）。 */
  channelId?: string
  baseUrl: string
  apiKey: string
  /** 凭据走宿主环境变量 / DSH 凭据文件（与 STT 同一解析链）：apiKey 为空时生效。 */
  apiKeyEnv?: string
  model: string
  voice: string
  /** 语速倍率（0.5–2.0，1 = 原速）。 */
  speed?: number
}

export interface TtsRequest {
  text: string
  /** 指定音色（覆盖环默认）；空 = 用环自己的 voice。 */
  voice?: string
  speed?: number
}

export interface TtsResult {
  bytes: Uint8Array
  /** 缓存键（`/pet/v1/tts/{key}.mp3` 的 `{key}`）。 */
  key: string
  cached: boolean
  ms: number
  /** 实际使用的环 id（诊断/回退可见，红线 7）。 */
  ring: string
}

export type TtsFetchLike = (
  url: string,
  options: Record<string, unknown>,
) => Promise<{
  ok: boolean
  status: number
  arrayBuffer(): Promise<ArrayBuffer>
  text(): Promise<string>
}>

export function cleanTtsText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TTS_CHARS)
}

export function cleanTtsSpeed(value: unknown, fallback = 1): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(2, Math.max(0.5, Math.round(n * 100) / 100))
}

/** 缓存键：只放影响音频内容的东西（地址进键：换服务器后不该命中旧音频）。 */
export function ttsCacheKey(ring: TtsRingConfig, req: TtsRequest): string {
  const material = [
    String(ring.baseUrl || '').trim(),
    String(ring.model || '').trim(),
    String(req.voice || ring.voice || '').trim(),
    String(cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1))),
    cleanTtsText(req.text),
  ].join('\u0000')
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 32)
}

/** 档级 TTS 绑定的生效环（D64，纯函数可测）：channelId 匹配（环 channelId 优先、
 *  回退协议 id）；命中环提到尝试序列首位，voiceIds[0] 作为音色（req.voice 优先）。
 *  无绑定 / 渠道不在链中 = 原链原音色（带 warn 说明，不静默——红线 7）。 */
export function applyTtsBinding(
  rings: readonly TtsRingConfig[],
  binding: { channelId: string; voiceIds: readonly string[] } | undefined,
  reqVoice: string | undefined,
): { order: TtsRingConfig[]; voice?: string; warn?: string } {
  const channelId = String(binding?.channelId ?? '').trim()
  const voiceIds = binding?.voiceIds ?? []
  if (!rings.length || !channelId) return { order: [...rings] }
  const idx = rings.findIndex((r) => (String(r.channelId ?? '').trim() || r.id) === channelId)
  if (idx < 0) {
    return { order: [...rings], warn: `档绑定的 TTS 渠道「${channelId}」不在合成链里，回退链首` }
  }
  const head = rings[idx]!
  const order = [head, ...rings.filter((_, i) => i !== idx)]
  const voice = reqVoice || String(voiceIds[0] ?? '').trim() || undefined
  return { order, ...(voice ? { voice } : {}) }
}

/** 渠道展示名（admin UI 下拉用）：渠道 id · 模型 · 主机。 */
export function ttsChannelLabel(ring: TtsRingConfig, index: number): string {
  const id = String(ring.channelId ?? '').trim() || ring.id || `环${index + 1}`
  let host = ''
  try {
    host = new URL(ring.baseUrl).host
  } catch {
    host = String(ring.baseUrl || '').trim()
  }
  return `${id} · ${ring.model || '默认模型'}${host ? ` · ${host}` : ''}`
}

export function ttsCacheDir(): string {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'pet-suite', 'tts-cache')
}

function pruneCache(dir: string, keep = TTS_CACHE_MAX_FILES): void {
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.mp3'))
  } catch {
    return
  }
  if (names.length <= keep) return
  const rows = names
    .map((name) => {
      const file = path.join(dir, name)
      try {
        return { file, at: fs.statSync(file).mtimeMs }
      } catch {
        return { file, at: 0 }
      }
    })
    .sort((a, b) => a.at - b.at)
  for (const row of rows.slice(0, Math.max(0, rows.length - keep))) {
    try {
      fs.unlinkSync(row.file)
    } catch {
      /* 删不掉不影响本次合成 */
    }
  }
}

/** 一个环：发请求 → 音频字节。失败抛错（调用方按链降级）。 */
export async function synthesizeRing(
  ring: TtsRingConfig,
  req: TtsRequest,
  fetchImpl: TtsFetchLike = globalThis.fetch as unknown as TtsFetchLike,
): Promise<Uint8Array> {
  const text = cleanTtsText(req.text)
  if (!text) throw new Error('合成文本为空')
  const base = String(ring.baseUrl || '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('未配置 API 地址')
  const key = ringApiKey(ring as never)
  if (!key) throw new Error(`缺少凭据（${ring.apiKeyEnv || 'apiKey'}）`)
  const body = {
    model: String(ring.model || '').trim(),
    input: text,
    voice: String(req.voice || ring.voice || '').trim(),
    speed: cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1)),
    response_format: 'mp3',
  }
  const res = await fetchImpl(`${base}/audio/speech`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status}${detail ? `：${detail.slice(0, 300)}` : ''}`)
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.byteLength === 0) throw new Error('服务端未返回音频（空文件）')
  return bytes
}

/** 供应商链：链首失败顺延下一环；全链失败给出逐环原因（红线 7）。 */
export class TtsChain {
  constructor(private readonly rings: readonly TtsRingConfig[]) {}

  async synthesize(req: TtsRequest, fetchImpl?: TtsFetchLike): Promise<{ bytes: Uint8Array; ring: string }> {
    const errors: string[] = []
    for (const ring of this.rings) {
      try {
        const bytes = await synthesizeRing(ring, req, fetchImpl)
        return { bytes, ring: ring.id || 'tts' }
      } catch (error) {
        errors.push(`${ring.id || 'tts'}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (errors.length === 0) {
      throw new Error('语音合成未配置：设置 → 鲸鱼娘 → 模型配置 → 语音合成 里至少加一个供应商')
    }
    throw new Error(`全部合成供应商失败 → ${errors.join('；')}`)
  }
}

/** tts 组件对外的服务面（core 的 /pet/v1/tts 路由转发到这里）。 */
export interface TtsService {
  /** 合成（命中缓存直接回）。`slotId` 给了就走档级闸门与频次计数（D22）。 */
  synthesize(req: TtsRequest & { slotId?: string }): Promise<TtsResult>
  /** 缓存音频；键非法或不存在返回 undefined。 */
  cached(key: string): Uint8Array | undefined
  status(): { rings: number; cacheDir: string; cacheFiles: number }
  /** 合成渠道列表（D64：档级绑定下拉数据源；id = 渠道 id 或协议 id）。 */
  channels(): Array<{ id: string; name: string; voice: string }>
  revision(): number
}

class TtsServiceImpl implements TtsService {
  private rev = 0
  constructor(
    private readonly cfg: () => TtsRingConfig[],
    private readonly gate?: (slotId: string) => { allowed: boolean; reason?: string },
    private readonly commit?: (slotId: string) => void,
    /** D64：档 → TTS 绑定（执行面数据源；缺省 = 无档绑定，行为同 M4）。 */
    private readonly bindingOf?: (slotId: string) => { channelId: string; voiceIds: readonly string[] } | undefined,
    private readonly warn?: (message: string) => void,
  ) {}

  revision(): number {
    return this.rev
  }

  bump(): void {
    this.rev += 1
  }

  channels(): Array<{ id: string; name: string; voice: string }> {
    return this.cfg().map((ring, i) => ({
      id: String(ring.channelId ?? '').trim() || ring.id || `ring-${i + 1}`,
      name: ttsChannelLabel(ring, i),
      voice: ring.voice,
    }))
  }

  status(): { rings: number; cacheDir: string; cacheFiles: number } {
    const dir = ttsCacheDir()
    let files = 0
    try {
      files = fs.readdirSync(dir).filter((name) => name.endsWith('.mp3')).length
    } catch {
      files = 0
    }
    return { rings: this.cfg().length, cacheDir: dir, cacheFiles: files }
  }

  cached(key: string): Uint8Array | undefined {
    if (!/^[0-9a-f]{8,64}$/.test(key)) return undefined
    try {
      const bytes = fs.readFileSync(path.join(ttsCacheDir(), `${key}.mp3`))
      return bytes.byteLength > 0 ? new Uint8Array(bytes) : undefined
    } catch {
      return undefined
    }
  }

  async synthesize(req: TtsRequest & { slotId?: string }): Promise<TtsResult> {
    const started = Date.now()
    const text = cleanTtsText(req.text)
    if (!text) throw new Error('合成文本为空')
    const rings = this.cfg()
    if (rings.length === 0) {
      throw new Error('语音合成未配置：设置 → 鲸鱼娘 → 模型配置 → 语音合成 里至少加一个供应商')
    }
    if (req.slotId) {
      const gate = this.gate?.(req.slotId)
      if (gate && !gate.allowed) throw new Error(gate.reason ?? '当前档未开放语音合成（D22）')
    }
    // 档级绑定（D64/D20）：绑定环提到尝试序列首位 + voiceIds[0] 覆盖音色；
    // 无绑定/渠道不在链中 = 原链原音色（渠道缺失显式 warn，不静默）。
    const applied = applyTtsBinding(rings, req.slotId ? this.bindingOf?.(req.slotId) : undefined, req.voice)
    if (applied.warn) this.warn?.(`[pet-suite:tts] ${applied.warn}（slot=${req.slotId}）`)
    const order = applied.order
    const effective: TtsRequest = { ...req, text, ...(applied.voice ? { voice: applied.voice } : {}) }
    // 缓存键按生效链首算：链首换了音频就不同；命中即返回，不再走后面的环。
    const head = order[0]!
    const key = ttsCacheKey(head, effective)
    const hit = this.cached(key)
    if (hit) return { bytes: hit, key, cached: true, ms: Date.now() - started, ring: head.id || 'tts' }
    const { bytes, ring } = await new TtsChain(order).synthesize(effective)
    try {
      const dir = ttsCacheDir()
      fs.mkdirSync(dir, { recursive: true })
      const temp = path.join(dir, `${key}.part`)
      fs.writeFileSync(temp, bytes)
      fs.renameSync(temp, path.join(dir, `${key}.mp3`))
      pruneCache(dir)
    } catch {
      /* 缓存写失败不影响本次返回音频 */
    }
    if (req.slotId) this.commit?.(req.slotId)
    return { bytes, key, cached: false, ms: Date.now() - started, ring }
  }
}

// ── 注册表（core 的 /pet/v1/tts 路由读这里） ──────────────────────────────

let service: TtsService | undefined

export function setTtsService(next: TtsService | undefined): void {
  service = next
}

export function getTtsService(): TtsService | undefined {
  return service
}

// ── row 配置（M4：TTS 配置只在这里） ─────────────────────────────────────

export const Config = z.object({
  ttsChain: z
    .array(
      z.object({
        id: z.string().default('openai-speech').description(`合成协议：${TTS_FORM_HINT}`),
        channelId: z.string().default('').description('渠道 id（档级 TTS 绑定引用；多环时建议显式命名，如 mimo-main）'),
        baseUrl: z.string().default('').description('API 地址（Base URL，不含 /audio/speech）'),
        apiKey: z.string().default('').description('凭据（明文存插件配置；也可改用凭据名）'),
        apiKeyEnv: z.string().default('').description('凭据名（DSH 凭据文件 / 环境变量）'),
        model: z.string().default('tts-1').description('模型 id'),
        voice: z.string().default('alloy').description('默认音色 id（档级绑定可覆盖）'),
        speed: z.number().default(1).description('语速倍率（0.5–2.0）'),
      }),
    )
    .default([])
    .volatile(),
})

export interface TtsConfig {
  ttsChain: TtsRingConfig[]
}

/** volatile 字段是 `{ get() }` 引用；普通配置是原值（与 pet.ts 同口径）。 */
function readOf<T>(input: unknown): T | undefined {
  if (input !== null && typeof input === 'object' && typeof (input as { get?: unknown }).get === 'function') {
    return (input as { get: () => T }).get()
  }
  return input as T | undefined
}

export function normalizeTtsConfig(raw: unknown): TtsConfig {
  const source = readOf<Record<string, unknown>>(raw) ?? {}
  const chain = readOf<unknown>(source.ttsChain)
  const ttsChain: TtsRingConfig[] = []
  if (Array.isArray(chain)) {
    for (const item of chain) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      ttsChain.push({
        id: String(row.id ?? 'openai-speech').trim() || 'openai-speech',
        channelId: String(row.channelId ?? '').trim(),
        baseUrl: String(row.baseUrl ?? '').trim(),
        apiKey: String(row.apiKey ?? '').trim(),
        apiKeyEnv: String(row.apiKeyEnv ?? '').trim(),
        model: String(row.model ?? '').trim(),
        voice: String(row.voice ?? '').trim(),
        speed: cleanTtsSpeed(row.speed, 1),
      })
    }
  }
  return { ttsChain }
}

export const name = 'dsh-pet-suite-tts'
export const inject: string[] = []

export function apply(ctx: HostContext, rawConfig: unknown): void {
  const core = getPetCore()
  if (!core) {
    ctx.logger?.warn?.('[pet-suite:tts] core row 未装载 —— 本行拒绝挂载（缺 core 硬依赖，D8）')
    throw new Error('dsh-pet-suite-tts: core row 未装载（缺 petCore）')
  }
  let cfg = normalizeTtsConfig(rawConfig)
  const impl = new TtsServiceImpl(
    () => cfg.ttsChain,
    (slotId) => core.checkSlotFrequency(slotId, 'tts'),
    (slotId) => core.commitSlotFrequency(slotId, 'tts'),
    // D64：档级绑定执行面（D20）——绑定环提尝试序列首位 + voiceIds[0] 覆盖音色
    (slotId) => core.store.slot(slotId)?.ttsBinding,
    (message) => ctx.logger?.warn?.(message),
  )
  setTtsService(impl)
  // volatile 字段热更新：配置 revision 供设置页/健康检查观测，不重挂 fiber。
  ctx.on('loader/volatile-update', () => {
    cfg = normalizeTtsConfig(rawConfig)
    impl.bump()
  })
  ctx.effect(() => () => {
    if (getTtsService() === impl) setTtsService(undefined)
  }, 'dsh-pet-suite-tts: service')

  const rings = cfg.ttsChain.length
  ctx.logger?.info?.(
    `[pet-suite:tts] 语音合成已就绪（${rings} 个供应商）` +
      (rings === 0 ? ' —— 设置 → 鲸鱼娘 → 模型配置 → 语音合成 里添加供应商' : ''),
  )
}
