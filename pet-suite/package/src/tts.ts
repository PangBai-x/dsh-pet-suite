/**
 * dsh-pet-suite tts row（M4，设计稿 §11.1 / D12 / D20 / D22）：语音合成服务层。
 *
 * **配置只在这里**（红线 8）：供应商链（有序，链首 = 主）、语速、缓存。桌宠 / QQ /
 * Web 都只调 `/pet/v1/tts`，不再各自维护引擎与凭据；桌宠侧保留本地 TTS 仅作
 * **DSH 不可用时的兜底**（D53）。
 *
 * 协议（D12 / D84 / D145 / D152）：
 * - `openai-speech` —— OpenAI `/audio/speech` 兼容端点
 *   （`POST {baseUrl}/audio/speech` JSON `{model,input,voice,speed,response_format}` →
 *   音频字节）。OpenAI / Azure / Groq / 聚合站 / 本地起服务仍广泛在用，保留为通用兜底。
 * - `breeze-tts` —— BreezeBlue（ElevenLabs 风格）原生协议（D152）：
 *   `POST {baseUrl}/text-to-speech/{voice_id}`、头 `xi-api-key`、
 *   body `{text,model_id}` → 二进制音频；音色目录 `GET {baseUrl}/voices`。
 * - `mimo-chat` —— 小米 MiMo TTS 原生协议（D145）。官方 TTS 只支持
 *   `POST {baseUrl}/chat/completions`，不是 `/audio/speech`：文本放在
 *   `messages[role=assistant].content`，音色放 `audio.voice`，音频在
 *   `choices[0].message.audio.data`（base64）。已存环若 baseUrl/model 指向 MiMo，
 *   即使协议 id 还是 openai-speech 也自动改走这条链（旧配置免手改）。
 * - `edge-tts` —— 微软 Edge 在线朗读（免费兜底，零配置）：只用 `voice` + `speed`，
 *   地址/凭据/模型忽略。WebSocket 协议与 Sec-MS-GEC 交给 MIT 库 `msedge-tts`
 *   维护，不自研（微软侧指纹/版本频繁变动）。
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
// R24 追加（DSH 0.3.0 兼容）：msedge-tts 的 main 是无扩展名的 './dist/index'，
// 顶层静态 import 会让 0.3.0 的 app-boot ResolutionRouter 解析崩溃
// （createRequire.resolve.paths is not a function），整个 core row 挂载失败。
// 改延迟动态 import：实测 0.3.0 下 await import('msedge-tts') 正常。

import { getPetCore } from './coreregistry.js'
import type { HostContext } from './hostservices.js'
import { ringApiKey } from './stt.js'

export const TTS_PROTOCOLS = ['openai-speech', 'breeze-tts', 'mimo-chat', 'edge-tts'] as const
export type TtsProtocol = (typeof TTS_PROTOCOLS)[number]
export const TTS_FORM_HINT = TTS_PROTOCOLS.join(' / ')
/** D152：BreezeBlue 官方 Base URL（音色 ID 形如 voc_xxx，从 /v1/voices 拉）。 */
export const BREEZE_TTS_BASE = 'https://api.breeze.blue/v1'
/** D84：edge-tts 缺省音色（环 voice 空或残留 openai 默认音色时用）。 */
export const DEFAULT_EDGE_VOICE = 'zh-CN-XiaoxiaoNeural'
/** D130：OpenAI 兼容 /audio/speech 的标准音色（官方协议无列目录端点，用内置名单兜底）。 */
export const OPENAI_SPEECH_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'] as const
/** D144/D145：小米 MiMo TTS 预置音色（官方接口文档；克隆音色无列目录 API，
 *  调用 voiceclone 时 audio.voice 必须传音频样本 base64，不是音色 ID）。 */
export const MIMO_TTS_VOICES = [
  { id: 'mimo_default', name: 'MiMo 默认' },
  { id: '冰糖', name: '冰糖' },
  { id: '茉莉', name: '茉莉' },
  { id: '苏打', name: '苏打' },
  { id: '白桦', name: '白桦' },
  { id: 'Mia', name: 'Mia' },
  { id: 'Chloe', name: 'Chloe' },
  { id: 'Milo', name: 'Milo' },
  { id: 'Dean', name: 'Dean' },
] as const

/** 单次合成的文本上限（字符）：再长由调用方切段。 */
export const MAX_TTS_CHARS = 600
/** 单环请求超时（首字延迟 + 整段合成）。 */
export const TTS_TIMEOUT_MS = 30_000
/** 缓存文件数上限：超出按 mtime 从旧到新删。 */
export const TTS_CACHE_MAX_FILES = 400
/** R24 追加：缓存键的版本位。缓存键改成跟**实际出声的那一环**之后，旧缓存里「兜底音频挂在
 *  链首键下」的文件不能再被当成链首命中（那会让一句话永远离开档里配的音色），整批作废。 */
const TTS_CACHE_SALT = 'per-ring'
/** R24 追加：一个环**慢失败**（撞满超时那一类）后的冷却时长。冷却期内后续请求直接跳过
 *  它、用下一环（含下一环已有的缓存），不必每句都先去撞一次它的超时；冷却到期再试一次，
 *  恢复了就回到它。 */
export const TTS_RING_RETRY_MS = 60_000
/** 2026-12-19：**快失败**（限流 / 5xx / 连接被重置，`TTS_SLOW_FAIL_MS` 内就回错）只冷却
 *  这么久。此前不分快慢一律 60 秒：主环抖一下，接下来一分钟每句都是备环甚至 Edge 的
 *  音色（用户反馈「偶现音色与设定不一致」）。快失败重试一次只付一次往返，值得早点回问。 */
export const TTS_RING_RETRY_FAST_MS = 10_000
/** 一次失败耗时达到这个数算「慢失败」。 */
export const TTS_SLOW_FAIL_MS = 5_000
/** 观测面保留的最近合成记录条数（`GET /pet/v1/debug/tts-trace`）。 */
export const TTS_TRACE_MAX = 60
/** D157：试听「无声」的常见根因是 200 空响应/JSON 错误体被当成音频返回。 */
const MIN_AUDIO_BYTES = 256

/** D157：音频字节准入——太短或不是 MP3/WAV 就显式报错，不让静默无声混过红线 7。 */
function ensurePlayableAudio(bytes: Uint8Array, label: string): Uint8Array {
  const size = bytes?.byteLength || 0
  if (!bytes || size < MIN_AUDIO_BYTES) throw new Error(`${label} 返回的音频过短（${size} 字节），可能没有声音`)
  const head = Buffer.from(bytes.subarray(0, 12))
  const isMp3 = (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) // ID3
    || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0) // MPEG 帧同步
  const isWav = size >= 12 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WAVE'
  if (!isMp3 && !isWav) throw new Error(`${label} 返回的不是可播放音频（前 ${Math.min(size, 12)} 字节：${head.toString('hex')}）`)
  return bytes
}

export interface TtsRingConfig {
  /** 协议 id：见 TTS_PROTOCOLS。 */
  id: string
  /** 渠道 id（D64）：档级 ttsBinding.channelId 引用这里的值；空 = 回退用协议 id 匹配
   *  （多环应显式给每环渠道 id）。 */
  channelId?: string
  /** edge-tts 环忽略地址/凭据/模型（D84）；openai-speech 必填。 */
  baseUrl: string
  apiKey: string
  /** 凭据走宿主环境变量 / DSH 凭据文件（与 STT 同一解析链）：apiKey 为空时生效。 */
  apiKeyEnv?: string
  model: string
  voice: string
  /** 语速倍率（0.5–2.0，1 = 原速）。 */
  speed?: number
  /** D130：音调偏移（Hz，-100..100，0 = 默认）。目前仅 edge-tts 生效。 */
  pitch?: number
  /** D130：供应商自定义名字（界面下拉显示；空 = 用序号/协议）。 */
  name?: string
}

export interface TtsRequest {
  text: string
  /** 指定音色（覆盖环默认）；空 = 用环自己的 voice。 */
  voice?: string
  speed?: number
  /** D130：音调偏移（Hz，0 = 默认）；覆盖环默认。 */
  pitch?: number
}

export interface TtsResult {
  bytes: Uint8Array
  /** 缓存键（`/pet/v1/tts/{key}.mp3` 的 `{key}`）。 */
  key: string
  cached: boolean
  ms: number
  /** 实际使用的环 id（诊断/回退可见，红线 7）。 */
  ring: string
  /** 实际出声的环在设置里的名字（自定义名 > 渠道 id > 协议 id；Edge 兜底 = `edge-tts`）。 */
  ringName: string
}

/** 2026-12-19：一次合成的留痕——「这句是谁念的、为什么不是链首」。 */
export interface TtsTraceEvent {
  /** 时刻（ms，取注入的时钟）。 */
  at: number
  /** 文本开头（最多 30 字，够对上是哪一句）。 */
  text: string
  /** 归属说明（会话 / 入口 → 档）；请求没带归属 = 空串。 */
  scope: string
  /** 实际出声的环 id；全部失败 = 空串。 */
  ring: string
  ringName: string
  voice: string
  cached: boolean
  ms: number
  /** 这一句为什么不是链首出的声：被跳过 / 失败的环及原因，按尝试顺序。 */
  notes: string[]
  /** 全部失败时的错误（与抛出的一致）。 */
  error?: string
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

/** D130：音调 = 相对默认音高的 Hz 偏移；0 = 默认，-100..100，取整。 */
export function cleanTtsPitch(value: unknown, fallback = 0): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(100, Math.max(-100, Math.round(n)))
}

/** SSML prosody 的 pitch 写法（msedge-tts 接受 +0Hz / -15Hz 这种相对值）。 */
export function ttsPitchSsml(value: unknown): string {
  const n = cleanTtsPitch(value)
  return `${n >= 0 ? '+' : ''}${n}Hz`
}

export interface TtsVoiceEntry {
  id: string
  name: string
  locale?: string
}

/** D144：试听请求的环归一化（设置页草稿 → 可直接合成的环；不读 store 配置、
 *  不计档闸门、不写缓存）。非对象 / 缺 ring 显式返回 null 让 API 层报 400。 */
export function normalizeTtsPreviewRing(body: unknown): TtsRingConfig | null {
  if (!body || typeof body !== 'object') return null
  const payload = body as Record<string, unknown>
  const source = payload.ring
  if (!source || typeof source !== 'object') return null
  const ring = source as Record<string, unknown>
  return {
    id: String(ring.id ?? 'openai-speech').trim() || 'openai-speech',
    channelId: String(ring.channelId ?? '').trim(),
    baseUrl: String(ring.baseUrl ?? '').trim(),
    apiKey: String(ring.apiKey ?? '').trim(),
    apiKeyEnv: String(ring.apiKeyEnv ?? '').trim(),
    model: String(ring.model ?? '').trim(),
    voice: String(payload.voice ?? ring.voice ?? '').trim(),
    speed: Number(ring.speed) || 1,
    pitch: Number(ring.pitch) || 0,
  }
}

/** D144：探测 OpenAI 兼容供应商自己的音色目录（兼容站常带克隆音色库）。
 *  形状宽容：数组 / `{data:[...]}` / `{voices:[...]}`，字段 id / voice / voice_id /
 *  voiceId / localName / name / displayName 全兜住。探测是可选增强——没有端点就
 *  返回 null 走静态名单，不把「没实现列目录」当错误（红线 7 只报主流程失败）。 */
async function fetchRemoteTtsVoices(
  baseUrl: string,
  key: string,
  fetchImpl: TtsFetchLike,
): Promise<TtsVoiceEntry[] | null> {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) return null
  for (const suffix of ['/audio/voices', '/voices']) {
    try {
      const res = await fetchImpl(`${base}${suffix}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(3000),
      })
      if (!res.ok) continue
      const payload = JSON.parse(await res.text()) as unknown
      const list = Array.isArray(payload) ? payload
        : payload && typeof payload === 'object'
          ? ((payload as Record<string, unknown>).data ?? (payload as Record<string, unknown>).voices)
          : null
      if (!Array.isArray(list)) continue
      const voices = list.map((raw) => {
        const v = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
        const id = String(v.id ?? v.voice ?? v.voice_id ?? v.voiceId ?? v.localName ?? v.name ?? '').trim()
        const name = String(v.name ?? v.displayName ?? v.display_name ?? v.localName ?? id).trim()
        return id ? { id, name } : null
      }).filter((v): v is TtsVoiceEntry => v !== null)
      if (voices.length) return voices
    } catch {
      /* 探测失败：换下一个路径，最终回退静态名单 */
    }
  }
  return null
}

/** D152/D156/D183：BreezeBlue 音色目录。真机反馈旧口径只能拿到 0 或 1 个 voc_ 音色，
 *  因此兼容多种官方/网关写法：路径 `{base}/voices`、`{base}/api/v1/voices`，
 *  鉴权 `xi-api-key` 或 `Authorization: Bearer`，响应 `voices` / `data` / `items` /
 *  数组本体，字段 `voice_id` / `id` / `voiceId`。只取第一页，读到第一份非空结果即止。 */
function parseBreezeVoices(payload: unknown): TtsVoiceEntry[] {
  const bag = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const nested = bag.data && typeof bag.data === 'object' ? bag.data as Record<string, unknown> : {}
  const groups: unknown[] = [
    payload,
    bag.voices, bag.items, bag.data,
    nested.voices, nested.items,
  ]
  for (const group of groups) {
    if (!Array.isArray(group) || group.length === 0) continue
    const voices = group.map((raw) => {
      const v = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
      const id = String(v.voice_id ?? v.id ?? v.voiceId ?? '').trim()
      const name = String(v.name ?? v.display_name ?? v.displayName ?? v.localName ?? id).trim()
      return id ? { id, name } : null
    }).filter((v): v is TtsVoiceEntry => v !== null)
    if (voices.length) return voices
  }
  return []
}

async function fetchBreezeVoices(
  baseUrl: string,
  key: string,
  fetchImpl: TtsFetchLike,
): Promise<TtsVoiceEntry[] | null> {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) return null
  const apiV1 = /\/v1$/i.test(base) ? base.replace(/\/v1$/i, '/api/v1') : `${base}/api/v1`
  const candidates: Array<{ url: string; headers: Record<string, string> }> = [
    { url: `${base}/voices?page_size=100`, headers: { 'xi-api-key': key } },
    { url: `${base}/voices?page_size=100`, headers: { authorization: `Bearer ${key}` } },
    { url: `${base}/voices`, headers: { 'xi-api-key': key } },
    { url: `${apiV1}/voices?page_size=100`, headers: { 'xi-api-key': key } },
    { url: `${apiV1}/voices?page_size=100`, headers: { authorization: `Bearer ${key}` } },
  ]
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const cacheKey = `${candidate.url}|${Object.keys(candidate.headers)[0]}`
    if (seen.has(cacheKey)) continue
    seen.add(cacheKey)
    // 首个官方口径偶发慢/5xx，保留一次重试；其余候选只试一次，避免失败时拖太久。
    for (let attempt = 0; attempt < (cacheKey.startsWith(`${base}/voices?page_size=100|xi-api-key`) ? 2 : 1); attempt++) {
      try {
        const res = await fetchImpl(candidate.url, {
          method: 'GET',
          headers: candidate.headers,
          signal: AbortSignal.timeout(8_000),
        })
        if (!res.ok) {
          // 4xx = 路径/鉴权不对，换下一个候选，不重试。
          if (res.status >= 400 && res.status < 500) break
          continue
        }
        const voices = parseBreezeVoices(JSON.parse(await res.text()) as unknown)
        if (voices.length) return voices
        break
      } catch {
        // 超时 / 抖动 / 5xx：重试或换候选。
      }
    }
  }
  return null
}

/** 音色去重合并（远程在前，静态兜底在后）。 */
function mergeTtsVoices(...groups: Array<readonly TtsVoiceEntry[]>): TtsVoiceEntry[] {
  const out: TtsVoiceEntry[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    for (const voice of group) {
      if (!voice.id || seen.has(voice.id)) continue
      seen.add(voice.id)
      out.push(voice)
    }
  }
  return out
}

/** D130/D144/D145/D152：音色目录。edge 环实时拉微软目录；BreezeBlue 拉账号音色库
 *  （/v1/voices + xi-api-key）；OpenAI 兼容环先探测供应商目录；MiMo 直接给官方 9 个
 *  预置音色——官方文档确认没有列目录端点，克隆音色走样本 base64，不再打无效探测请求。
 *  失败回退当前配置/内置名单，不阻塞主流程（红线 7）。 */
export async function ttsVoicesForRing(
  ring: TtsRingConfig,
  deps: {
    edgeVoices?: () => Promise<Array<Record<string, unknown>>>
    fetchVoices?: TtsFetchLike
  } = {},
): Promise<{ voices: TtsVoiceEntry[]; source: 'edge' | 'breeze' | 'openai-static' | 'mimo-static' | 'remote' | 'fallback'; error?: string }> {
  if (ring.id === 'edge-tts') {
    try {
      const raw = await (deps.edgeVoices ?? (async () => {
        const { MsEdgeTTS } = await import('msedge-tts')
        return new MsEdgeTTS().getVoices()
      }))()
      const voices = (raw || [])
        .filter((v) => v && typeof v === 'object' && typeof (v as Record<string, unknown>).ShortName === 'string')
        .map((item) => {
          const v = item as Record<string, unknown>
          return {
            id: String(v.ShortName),
            name: String(v.DisplayName || v.ShortName),
            ...(typeof v.Locale === 'string' ? { locale: v.Locale } : {}),
          }
        })
      if (voices.length === 0) throw new Error('微软音色目录为空')
      return { voices, source: 'edge' }
    } catch (error) {
      return {
        voices: [{ id: ring.voice || DEFAULT_EDGE_VOICE, name: '晓晓（默认）' }],
        source: 'fallback',
        error: `Edge 音色目录读取失败：${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
  const base = String(ring.baseUrl || '').trim()
  // D152：BreezeBlue 有官方音色目录，且音色 ID（voc_xxx）不在 OpenAI 内置名单里。
  if (String(ring.id || '').trim() === 'breeze-tts') {
    // D156：不再伪造「当前音色 = {id,name:id}」的目录项——那会让已被 × 移除的自定义
    // voice_id 在目录失败时冒充正常音色（且只显示 ID）。当前选中值由客户端单独兜底展示。
    const key = ringApiKey(ring as never)
    if (!key) {
      return { voices: [], source: 'fallback', error: 'BreezeBlue 音色目录需要 API Key：填好明文 Key 后会自动拉取账号音色库（含克隆音色）' }
    }
    const remote = await fetchBreezeVoices(base, key, deps.fetchVoices ?? (globalThis.fetch as unknown as TtsFetchLike))
    if (remote?.length) return { voices: remote, source: 'breeze' }
    return { voices: [], source: 'fallback', error: 'BreezeBlue 音色目录读取失败（GET /v1/voices），可在音色下拉底部「＋ 添加音色」手填 voice_id' }
  }
  if (isMimoRing(ring)) {
    return { voices: [...MIMO_TTS_VOICES], source: 'mimo-static' }
  }
  const key = ringApiKey(ring as never)
  const remote = key ? await fetchRemoteTtsVoices(base, key, deps.fetchVoices ?? (globalThis.fetch as unknown as TtsFetchLike)) : null
  if (remote?.length) {
    return { voices: mergeTtsVoices(remote, OPENAI_SPEECH_VOICES.map((id) => ({ id, name: id }))), source: 'remote' }
  }
  return { voices: OPENAI_SPEECH_VOICES.map((id) => ({ id, name: id })), source: 'openai-static' }
}

/** 缓存键：只放影响音频内容的东西（地址进键：换服务器后不该命中旧音频）。 */
export function ttsCacheKey(ring: TtsRingConfig, req: TtsRequest): string {
  const material = [
    TTS_CACHE_SALT,
    // D84：协议进键——edge 环忽略地址/模型，两个协议即使地址/音色同名也不能复用音频
    String(ring.id || 'openai-speech').trim(),
    String(ring.baseUrl || '').trim(),
    String(ring.model || '').trim(),
    String(req.voice || ring.voice || '').trim(),
    String(cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1))),
    String(ttsPitchSsml(req.pitch ?? ring.pitch ?? 0)),
    cleanTtsText(req.text),
  ].join('\u0000')
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 32)
}

/** D179：Edge 只是最低优先级的兜底环，不参与供应商排序。 */
const EDGE_FALLBACK_RING: TtsRingConfig = {
  id: 'edge-tts', name: 'Edge TTS（兜底）', channelId: 'edge-fallback',
  baseUrl: '', apiKey: '', apiKeyEnv: '', model: '',
  voice: DEFAULT_EDGE_VOICE, speed: 1, pitch: 0,
}

/** D179：合成尝试序列（纯函数可测）。
 *  - 未绑档：按语音合成链顺序，每个环用**自己配置的音色**；链尾接 Edge 兜底。
 *  - 已绑档：只按档内绑定顺序试绑定供应商（各自音色），失败**直接 Edge 兜底**，
 *    不再回全局链。绑定渠道失效则跳过并 warn。
 *  Edge 未开启 = 不追加兜底环；最终全失败由 TtsChain 显式报错（红线 7）。 */
export function planTtsRings(
  rings: readonly TtsRingConfig[],
  bindings: readonly { channelId: string; voiceIds: readonly string[] }[] | undefined,
  reqVoice: string | undefined,
  edge: { enabled: boolean; ring?: TtsRingConfig },
): { order: TtsRingConfig[]; warn?: string } {
  const suppliers = rings.filter((r) => String(r.id || '').trim() !== 'edge-tts')
  const warns: string[] = []
  let order: TtsRingConfig[]
  if (bindings?.length) {
    order = []
    for (const binding of bindings) {
      const channelId = String(binding.channelId || '').trim()
      if (!channelId) continue
      const found = suppliers.find((r) => (String(r.channelId || '').trim() || r.id) === channelId)
      if (!found) { warns.push(`档绑定的 TTS 渠道「${channelId}」不在合成链里，已跳过`); continue }
      const voice = String(binding.voiceIds?.[0] || '').trim() || found.voice
      order.push({ ...found, voice })
    }
  } else {
    // 未绑档：每环用自己音色；仅在无档的直接请求里让 req.voice 覆盖链首。
    order = suppliers.map((r, i) => ({ ...r, voice: i === 0 && reqVoice ? reqVoice : r.voice }))
  }
  if (edge.enabled) order.push({ ...EDGE_FALLBACK_RING, ...(edge.ring || {}), voice: String(edge.ring?.voice || '').trim() || DEFAULT_EDGE_VOICE })
  return { order, ...(warns.length ? { warn: warns.join('；') } : {}) }
}

/** 渠道展示名（admin UI 下拉用）：渠道 id · 模型 · 主机。 */
export function ttsChannelLabel(ring: TtsRingConfig, index: number): string {
  // D130：自定义名字 = 界面唯一标签（不在下拉里再露 channelId / provider id）。
  const named = String(ring.name ?? '').trim()
  if (named) return named
  const id = String(ring.channelId ?? '').trim() || ring.id || `环${index + 1}`
  if (String(ring.id || '').trim() === 'edge-tts') {
    return `${id} · Edge TTS · ${ring.voice || DEFAULT_EDGE_VOICE}`
  }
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

// ── D84：edge-tts（微软 Edge 在线朗读，免费兜底） ──────────────────────────
/** 合成器接缝：测试注入假实现，生产用 msedge-tts（MIT，随库维护 Sec-MS-GEC）。 */
export type EdgeSynthLike = (voice: string, text: string, speed: number, pitch: string) => Promise<Uint8Array>

/** msedge-tts 把文本原样塞进 SSML——先做 XML 转义，防用户文本破坏/注入 SSML。 */
export function escapeTtsXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** R24 追加：延迟加载 msedge-tts，避免顶层静态 import 触发 0.3.0 加载器 bug。模块只加载一次。 */
let msEdgeModulePromise: Promise<typeof import('msedge-tts')> | null = null
function loadMsEdge(): Promise<typeof import('msedge-tts')> {
  if (!msEdgeModulePromise) msEdgeModulePromise = import('msedge-tts')
  return msEdgeModulePromise
}

const edgeSynth: EdgeSynthLike = async (voice, text, speed, pitch) => {
  const { MsEdgeTTS, OUTPUT_FORMAT } = await loadMsEdge()
  const client = new MsEdgeTTS({
    connectionTimeoutMs: TTS_TIMEOUT_MS,
    synthesisTimeoutMs: TTS_TIMEOUT_MS,
  })
  try {
    await client.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    const { audioStream } = client.toStream(escapeTtsXml(text), { rate: speed, pitch })
    const chunks: Buffer[] = []
    for await (const chunk of audioStream) chunks.push(Buffer.from(chunk as Uint8Array))
    return new Uint8Array(Buffer.concat(chunks))
  } finally {
    // 无论成功/失败都释放 WebSocket（长驻服务里泄漏会拖垮后续合成）
    client.close()
  }
}

/** edge 环：只认 voice + speed + pitch；地址/凭据/模型忽略（D84/D130）。 */
export async function synthesizeEdgeRing(
  ring: TtsRingConfig,
  req: TtsRequest,
  synth: EdgeSynthLike = edgeSynth,
): Promise<Uint8Array> {
  const text = cleanTtsText(req.text)
  if (!text) throw new Error('合成文本为空')
  const configured = String(req.voice || ring.voice || '').trim()
  // 从 openai-speech 环切协议时可能残留 alloy——落回默认中文音色，不把无效音色发给微软
  const voice = !configured || configured === 'alloy' ? DEFAULT_EDGE_VOICE : configured
  const speed = cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1))
  const pitch = ttsPitchSsml(req.pitch ?? ring.pitch ?? 0)
  const bytes = await synth(voice, text, speed, pitch)
  return ensurePlayableAudio(bytes, 'Edge TTS')
}

/** 单环执行依赖（测试注入；生产全走默认实现）。 */
export interface RingDeps {
  fetch?: TtsFetchLike
  edge?: EdgeSynthLike
}

/** D145：是否 MiMo TTS 环。显式协议优先；存量环按地址/模型识别自动改道。 */
export function isMimoRing(ring: Pick<TtsRingConfig, 'id' | 'baseUrl' | 'model'>): boolean {
  if (String(ring.id || '').trim() === 'mimo-chat') return true
  return /xiaomimimo\.com/i.test(String(ring.baseUrl || '')) || /mimo/i.test(String(ring.model || ''))
}

/**
 * MiMo voiceclone 的 audio.voice 必须是 **data URL**（官方无云端音色 ID）。
 * 2026-12-06 真机实证：传裸 base64 会被 400 `audio.voice must be a data URL for voice clone model`
 * 拒绝（文档只写「base64 编码」，没写必须带 data URL 前缀）。
 * 存量配置里可能是裸 base64 → 按文件头嗅探 mp3/wav 并补前缀，避免老配置失效。
 */
function mimoSampleDataUrl(value: string): string {
  const text = value.trim()
  const withPrefix = /^data:audio\/([a-z0-9.+-]+);base64,(.+)$/is.exec(text)
  const raw = withPrefix ? withPrefix[2]! : text
  if (!raw || raw.length < 128 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return ''
  let mime = withPrefix ? `audio/${withPrefix[1]!.toLowerCase()}` : ''
  if (!withPrefix) {
    const bytes = Buffer.from(raw, 'base64')
    const isWav = bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
    mime = isWav ? 'audio/wav' : 'audio/mpeg'
  } else if (mime === 'audio/x-wav' || mime === 'audio/wave') {
    mime = 'audio/wav'
  } else if (mime !== 'audio/wav' && mime !== 'audio/mpeg' && mime !== 'audio/mp3') {
    mime = 'audio/mpeg'
  }
  if (mime === 'audio/mp3') mime = 'audio/mpeg'
  return `data:${mime};base64,${raw}`
}

/** D153：MiMo 官方没有数字 speed 参数，语速只能走「自然语言控制」（user 消息）
 *  或音频标签。这里按官方示例的措辞做近似映射；1.0 附近不加指令，避免干扰默认表现。 */
function mimoSpeedInstruction(speed: number): string {
  if (speed >= 0.95 && speed <= 1.05) return ''
  if (speed <= 0.7) return '请用很慢的语速朗读，节奏明显放慢。'
  if (speed < 0.9) return '请用偏慢的语速朗读，节奏舒缓。'
  if (speed < 1.3) return '请用稍快的语速朗读，节奏轻快。'
  return '请用很快的语速朗读，节奏明显加快。'
}

/** D145：MiMo 原生 TTS（/chat/completions + choices[].message.audio.data）。 */
async function synthesizeMiMoRing(
  ring: TtsRingConfig,
  req: TtsRequest,
  key: string,
  fetchImpl: TtsFetchLike,
): Promise<Uint8Array> {
  const base = String(ring.baseUrl || '').trim().replace(/\/+$/, '')
  const model = String(ring.model || '').trim() || 'mimo-v2.5-tts'
  const voice = String(req.voice || ring.voice || '').trim()
  const speed = cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1))
  const messages: Array<{ role: string; content: string }> = [{ role: 'assistant', content: cleanTtsText(req.text) }]
  const audio: Record<string, unknown> = { format: 'mp3' }
  if (/voicedesign/i.test(model)) {
    // voicedesign：user 消息描述音色（audio.voice 不支持该模型）；用配置里的音色栏当描述。
    messages.unshift({ role: 'user', content: voice || '温柔亲切的年轻女性声音，语速适中，清晰自然。' })
  } else if (/voiceclone/i.test(model)) {
    const sample = mimoSampleDataUrl(voice)
    if (!sample) throw new Error('MiMo 音色克隆（mimo-v2.5-tts-voiceclone）要求 audio.voice 传 mp3/wav 样本的 data URL（data:audio/mp3;base64,…）——请用配置页「导入样本」，不是音色 ID')
    audio.voice = sample
  } else {
    audio.voice = voice || 'mimo_default'
  }
  // D153：语速走官方自然语言控制——有音色描述就并进去，否则补一条 user 指令。
  // assistant 消息始终是合成文本，绝不把指令混进去（官方明确目标文本只能放 assistant）。
  const speedInstruction = mimoSpeedInstruction(speed)
  if (speedInstruction) {
    const design = messages.find((m) => m.role === 'user')
    if (design) design.content = `${design.content} ${speedInstruction}`.trim()
    else messages.unshift({ role: 'user', content: speedInstruction })
  }
  const body = { model, messages, audio }
  const res = await fetchImpl(`${base}/chat/completions`, {
    method: 'POST',
    // 官方文档两种鉴权都支持；两个头都带，兼容只认其中一种的网关。
    headers: { 'api-key': key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`MiMo HTTP ${res.status}${detail ? `：${detail.slice(0, 300)}` : ''}`)
  }
  const raw = await res.text().catch(() => '')
  let payload: Record<string, unknown> = {}
  try { payload = JSON.parse(raw) as Record<string, unknown> } catch { /* 下方统一显式报错 */ }
  const choices = Array.isArray(payload?.choices) ? payload.choices as Array<Record<string, unknown>> : []
  const message = (choices[0]?.message ?? {}) as Record<string, unknown>
  const data = (message.audio ?? {}) as Record<string, unknown>
  if (typeof data.data !== 'string' || !data.data.trim()) {
    const reason = choices[0] && typeof choices[0].finish_reason === 'string' ? `；finish_reason=${choices[0].finish_reason}` : ''
    throw new Error(`MiMo 未返回音频（choices[0].message.audio.data 为空${reason}）`)
  }
  // D157：少数网关会把 audio.data 包成 data:audio/mp3;base64,…，先剥前缀再解码。
  const rawAudio = data.data.trim()
  const base64 = rawAudio.startsWith('data:') ? rawAudio.slice(rawAudio.indexOf(',') + 1) : rawAudio
  if (!base64) throw new Error('MiMo 返回音频解码后为空（base64 无效）')
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.byteLength === 0) throw new Error('MiMo 返回音频解码后为空（base64 无效）')
  return ensurePlayableAudio(new Uint8Array(bytes), 'MiMo')
}

/** D152：BreezeBlue 原生 TTS（ElevenLabs 风格：/text-to-speech/{voice_id}）。 */
async function synthesizeBreezeRing(
  ring: TtsRingConfig,
  req: TtsRequest,
  key: string,
  fetchImpl: TtsFetchLike,
): Promise<Uint8Array> {
  const base = String(ring.baseUrl || '').trim().replace(/\/+$/, '')
  const voice = String(req.voice || ring.voice || '').trim()
  if (!voice) throw new Error('BreezeBlue 需要音色 ID（voice_id，形如 voc_xxx）——从音色目录选，或在音色下拉底部手填')
  // 官方默认 output_format=mp3 / delivery=sync；缓存统一按 mp3 落盘，这里显式固定。
  const url = `${base}/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3&delivery=sync`
  const body: Record<string, unknown> = { text: cleanTtsText(req.text) }
  const model = String(ring.model || '').trim()
  if (model) body.model_id = model
  // D153：官方 voice_settings.speed 是 HTTP-only、范围 0.5–2.0，正好等于插件语速口径。
  // 1.0 是官方默认，省略不传，减少无意义字段。
  const speed = cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1))
  if (speed !== 1) body.voice_settings = { speed }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`BreezeBlue HTTP ${res.status}${detail ? `：${detail.slice(0, 300)}` : ''}`)
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  return ensurePlayableAudio(bytes, 'BreezeBlue')
}

/** 一个环：发请求 → 音频字节。失败抛错（调用方按链降级）。 */
export async function synthesizeRing(
  ring: TtsRingConfig,
  req: TtsRequest,
  fetchImpl: TtsFetchLike = globalThis.fetch as unknown as TtsFetchLike,
  deps: Pick<RingDeps, 'edge'> = {},
): Promise<Uint8Array> {
  const text = cleanTtsText(req.text)
  if (!text) throw new Error('合成文本为空')
  if (String(ring.id || 'openai-speech').trim() === 'edge-tts') {
    return synthesizeEdgeRing(ring, req, deps.edge)
  }
  const base = String(ring.baseUrl || '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('未配置 API 地址')
  const key = ringApiKey(ring as never)
  if (!key) throw new Error(`缺少凭据（${ring.apiKeyEnv || 'apiKey'}）`)
  // D152：显式协议优先——BreezeBlue 是 /text-to-speech/{voice_id}，不能被下面的
  // 模型名嗅探误改道（例如模型名里带 mimo 字样）。
  if (String(ring.id || '').trim() === 'breeze-tts') return synthesizeBreezeRing(ring, req, key, fetchImpl)
  // D145：MiMo 原生协议只吃 /chat/completions；旧配置（id=openai-speech 但地址/模型是 MiMo）也改道。
  if (isMimoRing(ring)) return synthesizeMiMoRing(ring, req, key, fetchImpl)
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
  return ensurePlayableAudio(bytes, 'TTS 服务')
}

/** 供应商链：链首失败顺延下一环；全链失败给出逐环原因（红线 7）。 */
export class TtsChain {
  constructor(private readonly rings: readonly TtsRingConfig[]) {}

  async synthesize(req: TtsRequest, fetchImpl?: TtsFetchLike, deps: Pick<RingDeps, 'edge'> = {}): Promise<{ bytes: Uint8Array; ring: string }> {
    const errors: string[] = []
    for (const ring of this.rings) {
      try {
        const bytes = await synthesizeRing(ring, req, fetchImpl, deps)
        return { bytes, ring: ring.id || 'tts' }
      } catch (error) {
        errors.push(`${ring.id || 'tts'}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (errors.length === 0) {
      throw new Error('语音合成未配置：设置 → 鲸鱼娘 → 聊天配置 → 语音合成 里至少加一个供应商')
    }
    throw new Error(`全部合成供应商失败 → ${errors.join('；')}`)
  }
}

/** R24 追加：档的语音开关关着 / 额度用完（D22）。它不是「合成失败」而是用户自己的设置——
 *  路由据此回 403 `tts-disabled`（与 STT 同口径），桌宠据此只出文字、不退本地引擎。 */
export class TtsGateError extends Error {
  readonly code = 'tts-disabled'
  constructor(message: string) {
    super(message)
    this.name = 'TtsGateError'
  }
}

/** 一个环的合成接缝：测试注入假实现，生产走 synthesizeRing。 */
export type TtsRingSynth = (ring: TtsRingConfig, req: TtsRequest) => Promise<Uint8Array>

const defaultRingSynth: TtsRingSynth = (ring, req) => synthesizeRing(ring, req)

/** 环在错误 / 日志里的名字：自定义名字 > 渠道 id > 协议 id（Edge 兜底环固定叫 edge-tts）。 */
function ringName(ring: TtsRingConfig): string {
  if (String(ring.id || '').trim() === 'edge-tts') return 'edge-tts'
  return String(ring.name ?? '').trim() || String(ring.channelId ?? '').trim() || ring.id || 'tts'
}

/** TTS 服务面（D74 起随 core 常驻，不再是独立组件；/pet/v1/tts 路由转发到这里）。 */
export interface TtsService {
  /** 合成（命中缓存直接回）。`slotId` 给了就走档级闸门与频次计数（D22）；闸门拒绝抛
   *  TtsGateError。`scope` 只进留痕（这句的归属怎么落到档的），不影响合成。 */
  synthesize(req: TtsRequest & { slotId?: string; scope?: string }): Promise<TtsResult>
  /** 缓存音频；键非法或不存在返回 undefined。 */
  cached(key: string): Uint8Array | undefined
  status(): { rings: number; cacheDir: string; cacheFiles: number }
  /** 最近 `TTS_TRACE_MAX` 条合成留痕（新的在后）。 */
  trace(): TtsTraceEvent[]
  /** 合成渠道列表（D64：档级绑定下拉数据源；id = 渠道 id 或协议 id）。 */
  channels(): Array<{ id: string; name: string; voice: string }>
  revision(): number
}

/** createTtsService 的依赖（生产由 installTts 接 core，测试注入替身）。 */
export interface TtsServiceDeps {
  cfg: () => { ttsChain: TtsRingConfig[]; edgeTtsFallback?: boolean }
  /** D22：档的语音开关 + 频次闸门。 */
  gate?: (slotId: string) => { allowed: boolean; reason?: string }
  /** D22：合成成功后计一次频次（缓存命中不计）。 */
  commit?: (slotId: string) => void
  /** D179：档 → TTS 有序多绑定（执行面数据源；缺省 = 未绑档，走合成链）。 */
  bindingOf?: (slotId: string) => readonly { channelId: string; voiceIds: readonly string[] }[] | undefined
  warn?: (message: string) => void
  /** 环冷却判定用的时钟（测试注入；缺省 Date.now）。 */
  now?: () => number
}

class TtsServiceImpl implements TtsService {
  private rev = 0
  /** R24 追加：最近一次合成失败的环 → 失败时刻（按环的身份记，与文本无关）。
   *  2026-12-19 起连带记「是不是慢失败」：慢失败冷却 `TTS_RING_RETRY_MS`，快失败只冷却
   *  `TTS_RING_RETRY_FAST_MS`。 */
  private readonly failedAt = new Map<string, { at: number; slow: boolean }>()
  private readonly traceLog: TtsTraceEvent[] = []

  constructor(
    private readonly deps: TtsServiceDeps,
    private readonly ringSynth: TtsRingSynth = defaultRingSynth,
  ) {}

  private cfg(): { ttsChain: TtsRingConfig[]; edgeTtsFallback?: boolean } {
    return this.deps.cfg()
  }

  revision(): number {
    return this.rev
  }

  bump(): void {
    this.rev += 1
  }

  trace(): TtsTraceEvent[] {
    return this.traceLog.slice()
  }

  channels(): Array<{ id: string; name: string; voice: string }> {
    // D179：Edge 不再作为可选供应商出现在下拉里，只是兜底开关。
    return this.cfg().ttsChain.filter((ring) => String(ring.id || '').trim() !== 'edge-tts').map((ring, i) => ({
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
    return { rings: this.cfg().ttsChain.filter((r) => String(r.id || '').trim() !== 'edge-tts').length, cacheDir: dir, cacheFiles: files }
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

  /** 落缓存（原子换名 + 按数量清理）；写失败不影响本次返回音频。 */
  private store(key: string, bytes: Uint8Array): void {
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
  }

  async synthesize(req: TtsRequest & { slotId?: string; scope?: string }): Promise<TtsResult> {
    const started = Date.now()
    const text = cleanTtsText(req.text)
    if (!text) throw new Error('合成文本为空')
    const cfg = this.cfg()
    const all = Array.isArray(cfg.ttsChain) ? cfg.ttsChain : []
    const edgeRing = all.find((r) => String(r.id || '').trim() === 'edge-tts')
    const suppliers = all.filter((r) => String(r.id || '').trim() !== 'edge-tts')
    if (suppliers.length === 0 && cfg.edgeTtsFallback === false) {
      throw new Error('语音合成未配置：设置 → 鲸鱼娘 → 聊天配置 → 语音合成 里至少加一个供应商')
    }
    if (req.slotId) {
      const gate = this.deps.gate?.(req.slotId)
      if (gate && !gate.allowed) throw new TtsGateError(gate.reason ?? '当前档未开放语音合成（D22）')
    }
    // D179：未绑档 = 合成链逐个（各自音色）+ Edge 兜底；
    // 已绑档 = 只按档内顺序试绑定环 + Edge 兜底（绑定失效显式 warn，不回全局链）。
    const applied = planTtsRings(
      suppliers,
      req.slotId ? this.deps.bindingOf?.(req.slotId) : undefined,
      req.voice,
      { enabled: cfg.edgeTtsFallback !== false, ring: edgeRing },
    )
    if (applied.warn) this.deps.warn?.(`[pet-suite:tts] ${applied.warn}（slot=${req.slotId}）`)
    const order = applied.order
    if (order.length === 0) {
      throw new Error('语音合成未配置：没有可用供应商，且 Edge 兜底未开启')
    }
    // 音色已在每个环上落定，req.voice 不再全局覆盖（各家用各家配置的音色）。
    const effective: TtsRequest = { ...req, text }
    delete effective.voice
    // R24 追加：缓存键跟**实际出声的那一环**，逐环「先查缓存、再合成」。
    // 此前兜底出来的音频挂在链首的键下、命中即返回：主环恢复之后同一句话还是一直播
    // 兜底音色（常见的短回复等于永远离开了档里排在前面的那家）。现在每环各有自己的
    // 键；刚失败过的环在冷却期内跳过（不必每句都先撞一次它的超时），冷却到期再问一次。
    const now = () => (this.deps.now ?? Date.now)()
    const errors: string[] = []
    // 2026-12-19：留痕（这句是谁念的、为什么不是链首）——「音色与设定不一致」时据此对账。
    const notes: string[] = []
    const trace: TtsTraceEvent = {
      at: now(), text: text.slice(0, 30), scope: String(req.scope ?? ''),
      ring: '', ringName: '', voice: '', cached: false, ms: 0, notes,
    }
    for (const ring of order) {
      const key = ttsCacheKey(ring, effective)
      const name = ringName(ring)
      const settle = (bytes: Uint8Array, cached: boolean): TtsResult => {
        const ms = Date.now() - started
        this.pushTrace({ ...trace, ring: ring.id || 'tts', ringName: name, voice: String(ring.voice || ''), cached, ms })
        return { bytes, key, cached, ms, ring: ring.id || 'tts', ringName: name }
      }
      const hit = this.cached(key)
      if (hit) return settle(hit, true)
      const identity = ttsCacheKey(ring, { text: '' })
      const last = this.failedAt.get(identity)
      if (last) {
        const cooldown = last.slow ? TTS_RING_RETRY_MS : TTS_RING_RETRY_FAST_MS
        const since = now() - last.at
        if (since < cooldown) {
          const wait = Math.ceil((cooldown - since) / 1000)
          errors.push(`${name}：刚失败过，${wait} 秒后再试`)
          notes.push(`跳过「${name}」：${last.slow ? '上次超时' : '上次回错'}，${wait} 秒后再试`)
          continue
        }
      }
      const attemptStarted = now()
      try {
        const bytes = await this.ringSynth(ring, effective)
        this.failedAt.delete(identity)
        this.store(key, bytes)
        if (req.slotId) this.deps.commit?.(req.slotId)
        return settle(bytes, false)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        const slow = now() - attemptStarted >= TTS_SLOW_FAIL_MS
        this.failedAt.set(identity, { at: now(), slow })
        errors.push(`${name}：${reason}`)
        notes.push(`「${name}」${slow ? '超时' : '失败'}：${reason}`)
      }
    }
    const message = `全部合成供应商失败 → ${errors.join('；')}`
    this.pushTrace({ ...trace, error: message })
    throw new Error(message)
  }

  private pushTrace(event: TtsTraceEvent): void {
    this.traceLog.push(event)
    if (this.traceLog.length > TTS_TRACE_MAX) this.traceLog.splice(0, this.traceLog.length - TTS_TRACE_MAX)
  }
}

/** 构造 TTS 服务（装载与测试共用；合成接缝可注入，缺省走真实实现）。 */
export function createTtsService(deps: TtsServiceDeps, ringSynth: TtsRingSynth = defaultRingSynth): TtsService & { bump(): void } {
  return new TtsServiceImpl(deps, ringSynth)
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
        name: z.string().default('').description('供应商名字（界面下拉显示；空 = 用协议/序号）'),
        channelId: z.string().default('').description('渠道 id（档级 TTS 绑定引用；多环时建议显式命名，如 mimo-main）'),
        baseUrl: z.string().default('').description('API 地址（Base URL，不含 /audio/speech）'),
        apiKey: z.string().default('').description('API Key（明文存插件配置；Edge 环不需要）'),
        apiKeyEnv: z.string().default('').description('凭据名（兼容字段，界面已不提供；明文 Key 为空时兜底读环境变量 / .credentials.yaml）'),
        model: z.string().default('tts-1').description('模型 id'),
        voice: z.string().default('alloy').description('默认音色 id（档级绑定可覆盖）'),
        speed: z.number().default(1).description('语速倍率（0.5–2.0）'),
        pitch: z.number().default(0).description('音调偏移 Hz（-100..100，0 = 默认；仅 edge-tts 生效）'),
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
      const protocol = String(row.id ?? 'openai-speech').trim() || 'openai-speech'
      ttsChain.push({
        // 未知协议归一为 openai-speech（绝不把畸形 id 静默当 edge 处理）
        id: (TTS_PROTOCOLS as readonly string[]).includes(protocol) ? protocol : 'openai-speech',
        name: String(row.name ?? '').trim(),
        channelId: String(row.channelId ?? '').trim(),
        baseUrl: String(row.baseUrl ?? '').trim(),
        apiKey: String(row.apiKey ?? '').trim(),
        apiKeyEnv: String(row.apiKeyEnv ?? '').trim(),
        model: String(row.model ?? '').trim(),
        voice: String(row.voice ?? '').trim(),
        speed: cleanTtsSpeed(row.speed, 1),
        pitch: cleanTtsPitch(row.pitch, 0),
      })
    }
  }
  return { ttsChain }
}

/**
 * TTS 服务装载（D74）：tts row 退役——服务随 core 常驻，由 core.ts 的 apply 在
 * core 就绪后调用一次。cfg getter 读 core config 的 `ttsChain`（volatile 引用，
 * 热更新时 bump 即可）。
 */
export function installTts(
  core: NonNullable<ReturnType<typeof getPetCore>>,
  ctx: HostContext,
  cfgGetter: () => { ttsChain: TtsRingConfig[]; edgeTtsFallback?: boolean },
): void {
  const impl = createTtsService({
    cfg: () => cfgGetter(),
    gate: (slotId) => core.checkSlotFrequency(slotId, 'tts'),
    commit: (slotId) => core.commitSlotFrequency(slotId, 'tts'),
    // D179：档级有序多绑定优先；存量单绑定兼容读取。
    bindingOf: (slotId) => {
      const slot = core.store.slot(slotId)
      return slot?.ttsBindings?.length ? slot.ttsBindings : (slot?.ttsBinding ? [slot.ttsBinding] : undefined)
    },
    warn: (message) => ctx.logger?.warn?.(message),
  })
  setTtsService(impl)
  // volatile 字段热更新：配置 revision 供设置页/健康检查观测，不重挂 fiber。
  ctx.on('loader/volatile-update', () => impl.bump())
  ctx.effect(() => () => {
    if (getTtsService() === impl) setTtsService(undefined)
  }, 'dsh-pet-suite-tts: service')

  const rings = cfgGetter().ttsChain.filter((r) => String(r.id || '').trim() !== 'edge-tts').length
  ctx.logger?.info?.(
    `[pet-suite:tts] 语音合成已就绪（${rings} 个供应商）` +
      (rings === 0 ? ' —— 设置 → 鲸鱼娘 → 聊天配置 → 语音合成 里添加供应商' : ''),
  )
}
