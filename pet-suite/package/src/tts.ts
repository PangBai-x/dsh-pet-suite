/**
 * dsh-pet-suite tts row（M4，设计稿 §11.1 / D12 / D20 / D22）：语音合成服务层。
 *
 * **配置只在这里**（红线 8）：供应商列表（排第一 = 未绑定档的默认）、语速、缓存。桌宠 / QQ /
 * Web 都只调 `/pet/v1/tts`，不再各自维护引擎与凭据；桌宠侧保留本地 TTS 作**兜底**
 * （D53：DSH 不可用时；2026-12-21 起：插件合成失败时也回它）。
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
 *
 * 选环与失败语义（2026-12-21，红线 7）：**一句话只认一环**——未绑档 = 合成链首，已绑档 =
 * 档绑定的那一环（渠道 + 音色）；不再按供应商顺序逐个回退（那会让同一句话换声音）。
 * 同一环失败就地重试：首次最多 `TTS_FIRST_ATTEMPT_TIMEOUT_MS`、之后每次最多
 * `TTS_RETRY_TIMEOUT_MS`、最多 `TTS_RETRIES` 次，合计不超过桌宠等插件的 35 秒；重试耗尽
 * 抛显式错误，由桌宠改用本地引擎（Web / QQ 没有本地引擎，只出文字）。Edge 兜底与
 * `edge-tts` 协议已删除——免费兜底由桌宠本地引擎独自承担。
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
import { ttsBindingOf } from './model.js'
import type { TtsBinding } from './model.js'
import { ringApiKey } from './stt.js'

export const TTS_PROTOCOLS = ['openai-speech', 'breeze-tts', 'mimo-chat'] as const
export type TtsProtocol = (typeof TTS_PROTOCOLS)[number]
export const TTS_FORM_HINT = TTS_PROTOCOLS.join(' / ')
/** D152：BreezeBlue 官方 Base URL（音色 ID 形如 voc_xxx，从 /v1/voices 拉）。 */
export const BREEZE_TTS_BASE = 'https://api.breeze.blue/v1'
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
/** 2026-12-21：同一环的重试预算。首次最多 12 秒，之后每次最多 6 秒，最多重试 3 次。
 *  依据（BreezeBlue 合成历史实测）：正常 3 秒出声、九成五在 13 秒内，但约 1/10 的请求
 *  撞满 30 秒——干等到 30 秒只会让桌宠先放弃。12 秒砍掉重试，绝大多数卡住能在第二次拿到。
 *  合计 30 秒必须小于桌宠 `REQUEST_TIMEOUT_S`（35 秒）：桌宠等得到插件的结论
 *  （音频或显式失败）再决定要不要改用本地引擎，而不是两边同时超时。 */
export const TTS_FIRST_ATTEMPT_TIMEOUT_MS = 12_000
export const TTS_RETRY_TIMEOUT_MS = 6_000
export const TTS_RETRIES = 3
/** 一句话在插件里的总预算（首次 + 全部重试）。 */
export const TTS_TIMEOUT_MS = TTS_FIRST_ATTEMPT_TIMEOUT_MS + TTS_RETRIES * TTS_RETRY_TIMEOUT_MS
/** 缓存文件数上限：超出按 mtime 从旧到新删。 */
export const TTS_CACHE_MAX_FILES = 400
/** R24 追加：缓存键的版本位。缓存键改成跟**实际出声的那一环**之后，旧缓存里「兜底音频挂在
 *  链首键下」的文件不能再被当成链首命中（那会让一句话永远离开档里配的音色），整批作废。 */
const TTS_CACHE_SALT = 'per-ring'
/** R24 追加：一个环**慢失败**（撞满超时那一类）后的冷却时长。冷却期内后续请求直接回错
 *  （显式写明「冷却中」，不必每句都先去撞它的超时），由桌宠改用本地引擎；冷却到期再问一次，
 *  恢复了就回到它。2026-12-21 起没有「下一环」可换，冷却的意义只剩省掉重复等待。 */
export const TTS_RING_RETRY_MS = 60_000
/** 2026-12-19：**快失败**（限流 / 5xx / 连接被重置，`TTS_SLOW_FAIL_MS` 内就回错）只冷却
 *  这么久。此前不分快慢一律 60 秒：主环抖一下，接下来一分钟每句都是别家（当时还有 Edge）的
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
  baseUrl: string
  apiKey: string
  /** 凭据走宿主环境变量 / DSH 凭据文件（与 STT 同一解析链）：apiKey 为空时生效。 */
  apiKeyEnv?: string
  model: string
  voice: string
  /** 语速倍率（0.5–2.0，1 = 原速）。 */
  speed?: number
  /** D130：供应商自定义名字（界面下拉显示；空 = 用序号/协议）。 */
  name?: string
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
  /** 实际使用的环 id（诊断可见，红线 7）。 */
  ring: string
  /** 实际出声的环在设置里的名字（自定义名 > 渠道 id > 协议 id）。 */
  ringName: string
}

/** 2026-12-19：一次合成的留痕——「这句是谁念的、重试了几次、为什么没出声」。 */
export interface TtsTraceEvent {
  /** 时刻（ms，取注入的时钟）。 */
  at: number
  /** 文本开头（最多 30 字，够对上是哪一句）。 */
  text: string
  /** 归属说明（会话 / 入口 → 档）；请求没带归属 = 空串。 */
  scope: string
  /** 实际出声的环 id；失败 = 空串。 */
  ring: string
  ringName: string
  /** 音色 id；MiMo 克隆样本只记 `sample:<类型>:<base64 长度>:<sha256 前 8 位>`。 */
  voice: string
  cached: boolean
  ms: number
  /** 这一句实际发了几次请求（缓存命中 = 0）。 */
  attempts: number
  /** 每一次失败的环与原因，按尝试顺序。 */
  notes: string[]
  /** 失败时的错误（与抛出的一致）。 */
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

/** 括号舞台指示：一段括号连同它前面的空白（全角 / 半角括号都认，可跨行；内层括号不跨越，由外层循环剥）。 */
const ACTION_PAREN_RE = /\s*[（(][^（）()]*[）)]/g
/** 括号后面不需要空格隔开的字符：中日文 / 韩文 / 全角符号 / 中英文标点 / 各类右括号与右引号。 */
const NO_SPACE_BEFORE = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef\u3040-\u30ff\uac00-\ud7af。，！？、；：…“”‘’「」『』《》【】!?,.;:)\]}>]/u
/** 嵌套括号每轮至少消掉一层；上限只防病态输入（正常文本两三轮就收敛）。 */
const ACTION_STRIP_MAX_ROUNDS = 16

export function cleanTtsText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TTS_CHARS)
}

/**
 * 括号舞台指示（动作 / 神态 / 表情记号）：朗读前整段去掉，只念真正说出口的话
 * （用户口径 2026-12-21：「没有，那是系统自动加载的……你眼花了吧（尾巴僵直）」只念前半句）。
 * 括号前的空白一起吃掉；括号后面接英文单词时补回一个空格（`Hello (waving) world` →
 * `Hello world`）。嵌套括号由内向外逐层剥；**不配对的括号原样保留**（不替模型补全）；
 * 方头括号【】群里常用来写小标题，不是舞台指示，不动。
 * 与 `client/speech-text.mjs` 的同名函数、桌宠 `pet/chat_reply_voice.py` 的 `strip_actions`
 * 逐字同口径（固定向量钉在三处单测里）。
 * @param value - 送去合成的原文。
 * @returns 去掉括号内容后的文本。
 */
export function stripSpeechActions(value: unknown): string {
  let text = String(value ?? '')
  for (let round = 0; round < ACTION_STRIP_MAX_ROUNDS; round += 1) {
    let changed = false
    const next = text.replace(ACTION_PAREN_RE, (match: string, offset: number, whole: string) => {
      changed = true
      const after = whole.slice(offset + match.length, offset + match.length + 1)
      return after === '' || /\s/u.test(after) || NO_SPACE_BEFORE.test(after) ? '' : ' '
    })
    if (!changed) break
    text = next
  }
  return text
}

/** 整句都是括号里的动作、剥完一个字不剩：**没有可念的话**，不是合成失败。
 *  调用方据此只出文字（QQ 语音模式补发文本），不告警、不退别的引擎。 */
export class TtsNothingToSpeakError extends Error {
  constructor() {
    super('没有可念的话：整句都是括号里的动作')
    this.name = 'TtsNothingToSpeakError'
  }
}

/**
 * 送去合成 / 算缓存键的文本：去括号舞台指示 → 压空白 → 600 字截断。
 * 无括号的文本与 {@link cleanTtsText} 逐字相同（存量缓存键不失效）。
 * 整句都是括号时返回空串——由 {@link TtsService.synthesize} 决定怎么处理。
 * @param value - 调用方给的原文。
 * @returns 实际送去合成、也用来算缓存键的文本；没有可念的话时为空串。
 */
export function speechText(value: unknown): string {
  return cleanTtsText(stripSpeechActions(String(value ?? '')))
}

export function cleanTtsSpeed(value: unknown, fallback = 1): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(2, Math.max(0.5, Math.round(n * 100) / 100))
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

/** D130/D144/D145/D152：音色目录。BreezeBlue 拉账号音色库（/v1/voices + xi-api-key）；
 *  OpenAI 兼容环先探测供应商目录；MiMo 直接给官方 9 个预置音色——官方文档确认没有列目录
 *  端点，克隆音色走样本 base64，不再打无效探测请求。
 *  失败回退当前配置/内置名单，不阻塞主流程（红线 7）。 */
export async function ttsVoicesForRing(
  ring: TtsRingConfig,
  deps: {
    fetchVoices?: TtsFetchLike
  } = {},
): Promise<{ voices: TtsVoiceEntry[]; source: 'breeze' | 'openai-static' | 'mimo-static' | 'remote' | 'fallback'; error?: string }> {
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
    // D84：协议进键——两个协议即使地址/音色同名也不能复用音频
    String(ring.id || 'openai-speech').trim(),
    String(ring.baseUrl || '').trim(),
    String(ring.model || '').trim(),
    String(req.voice || ring.voice || '').trim(),
    String(cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1))),
    // 键位占位：这里原是音调（D130，只在 Edge 环生效）。Edge 删除后音调字段一并退役，
    // 但常量位保留——去掉会让存量缓存整批对不上键、全部重新合成一遍。
    '+0Hz',
    cleanTtsText(req.text),
  ].join('\u0000')
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 32)
}

/** 2026-12-21：这句话该用哪一环（纯函数可测）——**只认一环**。
 *  - 已绑档：档绑定的渠道（`channelId` 匹配环的 channelId，空则匹配协议 id）+ 绑定的第一个
 *    音色；绑定音色为空用该环自己的音色。渠道不在合成链里 = 返回 undefined 并给出 warn
 *    （调用方显式报错，不悄悄改用别的环）。
 *  - 未绑档：合成链首。只有没带档的直接请求才允许 `reqVoice` 覆盖链首的音色。 */
export function planTtsRing(
  rings: readonly TtsRingConfig[],
  binding: { channelId: string; voiceIds?: readonly string[] } | undefined | null,
  reqVoice: string | undefined,
): { ring?: TtsRingConfig; warn?: string } {
  const suppliers = rings.filter((r) => String(r.id || '').trim() !== 'edge-tts')
  if (suppliers.length === 0) return {}
  if (binding && String(binding.channelId || '').trim()) {
    const channelId = String(binding.channelId).trim()
    const found = suppliers.find((r) => (String(r.channelId || '').trim() || r.id) === channelId)
    if (!found) return { warn: `档绑定的 TTS 渠道「${channelId}」不在合成链里` }
    const voice = String(binding.voiceIds?.[0] || '').trim() || found.voice
    return { ring: { ...found, voice } }
  }
  return { ring: { ...suppliers[0]!, voice: reqVoice || suppliers[0]!.voice } }
}

/** 渠道展示名（admin UI 下拉用）：渠道 id · 模型 · 主机。 */
export function ttsChannelLabel(ring: TtsRingConfig, index: number): string {
  // D130：自定义名字 = 界面唯一标签（不在下拉里再露 channelId / provider id）。
  const named = String(ring.name ?? '').trim()
  if (named) return named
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

// ── 环的错误分类（决定「要不要重试」） ─────────────────────────────────────
/** 一环的请求失败。`status` = 供应商回的 HTTP 状态（网络层 / 超时 / 音频不合格没有）。
 *  调用方据此决定重试与否：超时、网络错误、408 / 429 / 5xx 值得重试；其余 4xx 与配置错误
 *  （没填地址 / Key、音色 ID 不存在、文本超长……）重试三次也是同一个答案。 */
export class TtsRingError extends Error {
  readonly status?: number
  /** 显式指定可否重试；缺省按 status 推断。 */
  readonly retryable?: boolean
  constructor(message: string, status?: number, retryable?: boolean) {
    super(message)
    this.name = 'TtsRingError'
    this.status = status
    this.retryable = retryable
  }
}

/** 这个错重试有没有意义。 */
export function ttsRetryable(error: unknown): boolean {
  if (!(error instanceof TtsRingError)) return true
  if (error.retryable !== undefined) return error.retryable
  if (error.status === undefined) return true
  return error.status === 408 || error.status === 429 || error.status >= 500
}

/** fetch 被 AbortSignal 掐断时抛的名字（Node 内建 fetch：AbortError；个别实现：TimeoutError）。 */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

/** 发一次合成请求：带上这一次尝试的时限；超时 / 网络错误统一包成 `TtsRingError`。 */
async function fetchRing(
  fetchImpl: TtsFetchLike,
  url: string,
  timeoutMs: number,
  label: string,
  options: Record<string, unknown>,
): Promise<Awaited<ReturnType<TtsFetchLike>>> {
  try {
    return await fetchImpl(url, { ...options, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    if (isAbortError(error)) throw new TtsRingError(`${label}超时（${Math.round(timeoutMs / 1000)} 秒内没有返回音频）`)
    throw new TtsRingError(`${label}请求失败：${error instanceof Error ? error.message : String(error)}`)
  }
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
  timeoutMs: number,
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
    if (!sample) throw new TtsRingError('MiMo 音色克隆（mimo-v2.5-tts-voiceclone）要求 audio.voice 传 mp3/wav 样本的 data URL（data:audio/mp3;base64,…）——请用配置页「导入样本」，不是音色 ID', undefined, false)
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
  const res = await fetchRing(fetchImpl, `${base}/chat/completions`, timeoutMs, 'MiMo', {
    method: 'POST',
    // 官方文档两种鉴权都支持；两个头都带，兼容只认其中一种的网关。
    headers: { 'api-key': key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new TtsRingError(`MiMo HTTP ${res.status}${detail ? `：${detail.slice(0, 300)}` : ''}`, res.status)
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
  timeoutMs: number,
): Promise<Uint8Array> {
  const base = String(ring.baseUrl || '').trim().replace(/\/+$/, '')
  const voice = String(req.voice || ring.voice || '').trim()
  if (!voice) throw new TtsRingError('BreezeBlue 需要音色 ID（voice_id，形如 voc_xxx）——从音色目录选，或在音色下拉底部手填', undefined, false)
  // 官方默认 output_format=mp3 / delivery=sync；缓存统一按 mp3 落盘，这里显式固定。
  const url = `${base}/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3&delivery=sync`
  const body: Record<string, unknown> = { text: cleanTtsText(req.text) }
  const model = String(ring.model || '').trim()
  if (model) body.model_id = model
  // D153：官方 voice_settings.speed 是 HTTP-only、范围 0.5–2.0，正好等于插件语速口径。
  // 1.0 是官方默认，省略不传，减少无意义字段。
  const speed = cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1))
  if (speed !== 1) body.voice_settings = { speed }
  const res = await fetchRing(fetchImpl, url, timeoutMs, 'BreezeBlue', {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new TtsRingError(`BreezeBlue HTTP ${res.status}${detail ? `：${detail.slice(0, 300)}` : ''}`, res.status)
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  return ensurePlayableAudio(bytes, 'BreezeBlue')
}

/** 一个环：发请求 → 音频字节。失败抛 `TtsRingError`（调用方据 `ttsRetryable` 决定重试与否）。
 *  `timeoutMs` = 这一次尝试的时限；缺省 = 首次尝试的时限（见 TTS_FIRST_ATTEMPT_TIMEOUT_MS）。 */
export async function synthesizeRing(
  ring: TtsRingConfig,
  req: TtsRequest,
  fetchImpl: TtsFetchLike = globalThis.fetch as unknown as TtsFetchLike,
  options: { timeoutMs?: number } = {},
): Promise<Uint8Array> {
  const text = cleanTtsText(req.text)
  if (!text) throw new TtsRingError('合成文本为空', undefined, false)
  const timeoutMs = options.timeoutMs ?? TTS_FIRST_ATTEMPT_TIMEOUT_MS
  const base = String(ring.baseUrl || '').trim().replace(/\/+$/, '')
  if (!base) throw new TtsRingError('未配置 API 地址', undefined, false)
  const key = ringApiKey(ring as never)
  if (!key) throw new TtsRingError(`缺少凭据（${ring.apiKeyEnv || 'apiKey'}）`, undefined, false)
  // D152：显式协议优先——BreezeBlue 是 /text-to-speech/{voice_id}，不能被下面的
  // 模型名嗅探误改道（例如模型名里带 mimo 字样）。
  if (String(ring.id || '').trim() === 'breeze-tts') return synthesizeBreezeRing(ring, req, key, fetchImpl, timeoutMs)
  // D145：MiMo 原生协议只吃 /chat/completions；旧配置（id=openai-speech 但地址/模型是 MiMo）也改道。
  if (isMimoRing(ring)) return synthesizeMiMoRing(ring, req, key, fetchImpl, timeoutMs)
  const body = {
    model: String(ring.model || '').trim(),
    input: text,
    voice: String(req.voice || ring.voice || '').trim(),
    speed: cleanTtsSpeed(req.speed, cleanTtsSpeed(ring.speed, 1)),
    response_format: 'mp3',
  }
  const res = await fetchRing(fetchImpl, `${base}/audio/speech`, timeoutMs, 'TTS 服务', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new TtsRingError(`HTTP ${res.status}${detail ? `：${detail.slice(0, 300)}` : ''}`, res.status)
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  return ensurePlayableAudio(bytes, 'TTS 服务')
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

/** 一次尝试的参数：第几次尝试（0 = 首次）与这一次的时限。 */
export interface TtsAttempt {
  index: number
  timeoutMs: number
}

/** 一个环的合成接缝：测试注入假实现，生产走 synthesizeRing。 */
export type TtsRingSynth = (ring: TtsRingConfig, req: TtsRequest, attempt: TtsAttempt) => Promise<Uint8Array>

const defaultRingSynth: TtsRingSynth = (ring, req, attempt) => synthesizeRing(ring, req, undefined, { timeoutMs: attempt.timeoutMs })

/** 环在错误 / 日志里的名字：自定义名字 > 渠道 id > 协议 id。 */
function ringName(ring: TtsRingConfig): string {
  return String(ring.name ?? '').trim() || String(ring.channelId ?? '').trim() || ring.id || 'tts'
}

/** 留痕里的音色：音色 ID 原样；MiMo 克隆样本（data URL / 长 base64）只记类型、长度与指纹——
 *  整段样本有上 MB，既撑大留痕，又会经诊断接口原样吐出去。 */
function voiceLabel(voice: string): string {
  const text = String(voice || '')
  if (text.length < 128) return text
  const match = /^data:([^;,]+)?(;base64)?,(.+)$/is.exec(text)
  const payload = match ? match[3]! : text
  const kind = match ? String(match[1] || 'audio').toLowerCase().replace(/^audio\//, '') : 'base64'
  return `sample:${kind}:${payload.length}:${crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8)}`
}

/** TTS 服务面（D74 起随 core 常驻，不再是独立组件；/pet/v1/tts 路由转发到这里）。 */
export interface TtsService {
  /** 合成（命中缓存直接回）。`slotId` 给了就走档级闸门与频次计数（D22）；闸门拒绝抛
   * TtsGateError。只认一环：带 `slotId` 按该档的 TTS 绑定（没绑 = 合成链首）；没带 = 合成链首
   * （此时 `req.voice` 可覆盖音色）。失败在同一环上重试，耗尽抛显式错误（红线 7）。
   * `scope` 只进留痕（这句的归属怎么落到档的），不影响合成。
   * 送去的文本先去掉括号舞台指示（`stripSpeechActions`）；整句都是括号 = 没有可念的话，
   * 抛 TtsNothingToSpeakError（不是合成失败）。`lenientNothingToSpeak` = 这种情况按原文合成——
   * 只给还不会在客户端剥括号的旧桌宠用（过渡口径）。 */
  synthesize(req: TtsRequest & { slotId?: string; scope?: string; lenientNothingToSpeak?: boolean }): Promise<TtsResult>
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
  cfg: () => { ttsChain: TtsRingConfig[] }
  /** D22：档的语音开关 + 频次闸门。 */
  gate?: (slotId: string) => { allowed: boolean; reason?: string }
  /** D22：合成成功后计一次频次（缓存命中不计）。 */
  commit?: (slotId: string) => void
  /** 档 → TTS 绑定（一个档只绑一个渠道 + 音色；undefined / null = 未绑档，走合成链首）。 */
  bindingOf?: (slotId: string) => TtsBinding | undefined | null
  warn?: (message: string) => void
  /** 冷却判定与留痕用的时钟（测试注入；缺省 Date.now）。 */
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

  private cfg(): { ttsChain: TtsRingConfig[] } {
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
    // D179 / 2026-12-21：Edge 不在下拉里（协议已删除）；存量的 edge 环在这里再挡一次。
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

  async synthesize(req: TtsRequest & { slotId?: string; scope?: string; lenientNothingToSpeak?: boolean }): Promise<TtsResult> {
    const started = Date.now()
    // 送去供应商与缓存键的都是剥掉括号舞台指示之后的话（stripSpeechActions）；
    // Web 朗读在客户端已剥过一遍，这里再兜一层——桌宠与 QQ 语音送来的是整句原文。
    const speakable = speechText(req.text)
    const raw = cleanTtsText(req.text)
    // 整句都是括号（没有可念的话）默认不合成。例外：还不会在客户端剥括号的旧桌宠（< 4.4.72，
    // 请求不带 x-pet-strips-actions）会把这种段原样送来——它把回错当普通失败、退本地引擎
    // 把动作念出来还冒泡报错，比念动作更糟，所以只对它按原文合成（过渡口径）。
    const text = speakable || (req.lenientNothingToSpeak ? raw : '')
    if (!text) {
      if (raw) throw new TtsNothingToSpeakError()
      throw new Error('合成文本为空')
    }
    const all = Array.isArray(this.cfg().ttsChain) ? this.cfg().ttsChain : []
    if (req.slotId) {
      const gate = this.deps.gate?.(req.slotId)
      if (gate && !gate.allowed) throw new TtsGateError(gate.reason ?? '当前档未开放语音合成（D22）')
    }
    // 2026-12-21：只认一环——已绑档 = 档绑定的那一环，未绑档 = 合成链首；不再逐环回退。
    // 绑定的渠道已不在合成链里 = 显式报错，不悄悄改用别的环（那正是「音色和设置不一致」）。
    const applied = planTtsRing(
      all,
      req.slotId ? this.deps.bindingOf?.(req.slotId) : undefined,
      req.slotId ? undefined : req.voice,
    )
    if (!applied.ring) {
      throw new Error(applied.warn ?? '语音合成未配置：设置 → 鲸鱼娘 → 聊天配置 → 语音合成 里至少添加一个供应商')
    }
    const ring = applied.ring
    const now = () => (this.deps.now ?? Date.now)()
    const name = ringName(ring)
    const notes: string[] = []
    const trace: TtsTraceEvent = {
      at: now(), text: text.slice(0, 30), scope: String(req.scope ?? ''),
      ring: '', ringName: '', voice: voiceLabel(ring.voice), cached: false, ms: 0, attempts: 0, notes,
    }
    // 音色已在环上落定，req.voice 不再参与（缓存键与请求都用环自己的）。
    const effective: TtsRequest = { ...req, text }
    delete effective.voice
    const key = ttsCacheKey(ring, effective)
    const settle = (bytes: Uint8Array, cached: boolean, attempts: number): TtsResult => {
      const ms = Date.now() - started
      this.pushTrace({ ...trace, ring: ring.id || 'tts', ringName: name, cached, ms, attempts })
      return { bytes, key, cached, ms, ring: ring.id || 'tts', ringName: name }
    }
    const hit = this.cached(key)
    if (hit) return settle(hit, true, 0)
    // R24 追加：刚失败的环在冷却期内直接回错（不必每句都先去撞它的超时），冷却到期再问一次。
    const identity = ttsCacheKey(ring, { text: '' })
    const last = this.failedAt.get(identity)
    if (last) {
      const cooldown = last.slow ? TTS_RING_RETRY_MS : TTS_RING_RETRY_FAST_MS
      const since = now() - last.at
      if (since < cooldown) {
        const wait = Math.ceil((cooldown - since) / 1000)
        notes.push(`跳过「${name}」：${last.slow ? '上次超时' : '上次回错'}，${wait} 秒后再试`)
        const message = `合成失败（「${name}」${last.slow ? '超时' : '回错'}后冷却中，${wait} 秒后再试）`
        this.pushTrace({ ...trace, error: message })
        throw new Error(message)
      }
    }
    // 2026-12-21：同一环就地重试——首次最多 12 秒，之后每次最多 6 秒，最多重试 3 次。
    let attempts = 0
    let reason = ''
    let slow = false
    for (let index = 0; index <= TTS_RETRIES; index++) {
      const timeoutMs = index === 0 ? TTS_FIRST_ATTEMPT_TIMEOUT_MS : TTS_RETRY_TIMEOUT_MS
      const attemptStarted = now()
      attempts += 1
      try {
        const bytes = await this.ringSynth(ring, effective, { index, timeoutMs })
        this.failedAt.delete(identity)
        this.store(key, bytes)
        if (req.slotId) this.deps.commit?.(req.slotId)
        return settle(bytes, false, attempts)
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error)
        slow = now() - attemptStarted >= TTS_SLOW_FAIL_MS
        notes.push(`「${name}」第 ${index + 1} 次${slow ? '超时' : '失败'}：${reason}`)
        // 配置类错误（没填地址 / Key、音色不存在、文本超长……）重试也是同一个答案：不再往下试，
        // 并按慢失败冷却——它不会自己好，没必要 10 秒后再问一次。
        if (!ttsRetryable(error)) {
          slow = true
          break
        }
      }
    }
    this.failedAt.set(identity, { at: now(), slow })
    const message = `合成失败（${name}，共试了 ${attempts} 次）→ ${reason}`
    this.pushTrace({ ...trace, attempts, error: message })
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
        apiKey: z.string().default('').description('API Key（明文存插件配置）'),
        apiKeyEnv: z.string().default('').description('凭据名（兼容字段，界面已不提供；明文 Key 为空时兜底读环境变量 / .credentials.yaml）'),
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
      const protocol = String(row.id ?? 'openai-speech').trim() || 'openai-speech'
      // 2026-12-21：Edge 协议已删除——存量配置里的 edge 环读入即弃（不当供应商，也不改道成别的协议）。
      if (protocol === 'edge-tts') continue
      ttsChain.push({
        // 未知协议归一为 openai-speech
        id: (TTS_PROTOCOLS as readonly string[]).includes(protocol) ? protocol : 'openai-speech',
        name: String(row.name ?? '').trim(),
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

/**
 * TTS 服务装载（D74）：tts row 退役——服务随 core 常驻，由 core.ts 的 apply 在
 * core 就绪后调用一次。cfg getter 读 core config 的 `ttsChain`（volatile 引用，
 * 热更新时 bump 即可）。
 */
export function installTts(
  core: NonNullable<ReturnType<typeof getPetCore>>,
  ctx: HostContext,
  cfgGetter: () => { ttsChain: TtsRingConfig[] },
): void {
  const impl = createTtsService({
    cfg: () => ({ ttsChain: cfgGetter().ttsChain }),
    gate: (slotId) => core.checkSlotFrequency(slotId, 'tts'),
    commit: (slotId) => core.commitSlotFrequency(slotId, 'tts'),
    // 一个档只绑一个渠道 + 音色；存量数据里的有序多绑定（D179，已退役）取第一项。
    bindingOf: (slotId) => ttsBindingOf(core.store.slot(slotId)),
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
