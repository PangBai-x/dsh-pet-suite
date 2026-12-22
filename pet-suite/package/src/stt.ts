/**
 * SttProvider 链（M3.3，设计稿 §11.3 / D17 / D19）。归属 core row（红线 8）：
 * 桌宠只录音 + 上传，识别全在插件侧。
 *
 * 协议（2026-11-25 改为可配置，不再写死供应商）：
 *   1. openai-chat（主形态）：OpenAI Chat 兼容端点的 input_audio 内联（wav 直进）。
 *      MiMo ASR 是首发适配（api.xiaomimimo.com，官方文档
 *      quick-start/usage-guide/audio/Speech-Recognition；§17-24 活测待余额）。
 *      同一形状也覆盖 Qwen 的 OpenAI 兼容面（`/compatible-mode/v1/chat/completions`
 *      + 对应 baseUrl，选本协议即可）与各类聚合站。
 *   2. dashscope-multimodal：DashScope 多模态同步端点，Qwen-Audio-3.0/3.1-ASR
 *      （千问AI平台；input_audio.data 送 data URL，响应取 output.sentence.text /
 *      output.text；3.0 页面与 3.1 协议一致，示例只示公网 URL，同族 Qwen3-ASR
 *      文档已明确 data URL，§17-30 活测确认）。
 *   3. whisper-transcriptions（备形态）：专用转写端点 multipart 薄适配
 *      （Groq 需代理 / SiliconFlow 国内直连）。
 *   0. funasr-local（**链首首选**，2026-11-26）：进程内 sherpa-onnx 跑 FunASR SenseVoiceSmall，
 *      不出网、零费用（参考 Pal-AI-Lab/Coopanion 的 asr/sherpa.ts；本机 6.6s 句 ~270ms）。
 *      模型 239MB 由设置页下载，未装/加载失败时按链降级到下面的云端环。
 *   旧 id `openai-chat-audio` 仍接受，归一化为 `openai-chat`（存量配置不破）。
 *   注：曾设过独立 `qwen-chat` 协议，与 openai-chat 请求形状完全相同（纯重复项），
 *   2026-11-25 按用户口径删除——Qwen 兼容面直接用 openai-chat + compatible-mode 地址。
 *   duet realtime_v2 环已实测否决（§17-23：协议无用户转写下行）。
 *
 * 失败语义（红线 7）：按序降级；全链失败 = 聚合显式错误，绝不静默；
 * 单轮纯转写纪律：不带历史、一条 user 消息、只取正文——防模型润色污染人格管线。
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { LOCAL_STT_PROTOCOL, LocalStt, decodeWavPcm16, sharedLocalStt } from './localstt.js'

export const MAX_STT_BYTES = 8 * 1024 * 1024
/** MiMo 官方文档：Base64 编码后的音频字符串上限 10 MB（十进制）；
 *  Qwen 3.1 页面未列大小上限，按同族 10MB 同一口径保护。 */
export const MAX_AUDIO_BASE64_BYTES = 10 * 1000 * 1000

/** 配置面/错误提示用的协议清单（顺序不表示链序；链序由 sttChain 数组决定）。 */
export const STT_PROTOCOLS = ['funasr-local', 'openai-chat', 'dashscope-multimodal', 'whisper-transcriptions'] as const
export type SttProtocol = (typeof STT_PROTOCOLS)[number]
export const STT_FORM_HINT = STT_PROTOCOLS.join(' / ')

/** 旧 id 兼容：M3.3 首版把 openai 协议写作 openai-chat-audio。 */
export function canonicalSttProtocol(id: unknown): string {
  const value = typeof id === 'string' ? id.trim() : ''
  if (value === 'openai-chat-audio') return 'openai-chat'
  return value
}

export interface SttAudio {
  bytes: Uint8Array
  format: 'wav'
  sampleRate: number
}

export interface SttRingConfig {
  /** 协议 id：见 STT_PROTOCOLS；旧值 openai-chat-audio 由 canonicalSttProtocol 归一。 */
  id: string
  baseUrl: string
  apiKey: string
  /** 凭据走宿主环境变量（DSH 凭据层，如 XIAOMI_API_KEY）：apiKey 为空时生效。 */
  apiKeyEnv?: string
  model: string
  /** 仅本地环（funasr-local）用：识别语言 zh/en/ja/ko/yue，空或 auto = 让模型自己判。 */
  language?: string
}

/** DSH 凭据层文件（宿主同款位置）里的 `KEY: value` 行取值（按 home 一次性缓存）。 */
let credentialsCache: { home: string; values: Record<string, string> } | null = null
function credentialsFromDisk(): Record<string, string> {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  if (credentialsCache?.home === home) return credentialsCache.values
  const out: Record<string, string> = {}
  try {
    const text = fs.readFileSync(path.join(home, '.credentials.yaml'), 'utf8')
    const LF = String.fromCharCode(10)
    const CR = String.fromCharCode(13)
    for (const raw of text.split(LF)) {
      const line = raw.endsWith(CR) ? raw.slice(0, -1) : raw
      const m = /^\s*([A-Z][A-Z0-9_]*)\s*:\s*(.+?)\s*$/.exec(line)
      if (m?.[1] && m[2]) out[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  } catch {
    /* 无凭据文件 = 空表（下游按未配置处理） */
  }
  credentialsCache = { home, values: out }
  return out
}

/** 环的有效凭据：明文 apiKey → 进程环境 → DSH 凭据文件（宿主同款）。
 *  宿主的 `apiKeyEnv` 由 provider 自己读凭据文件，不是把它导出成进程环境变量
 *  （2026-11-24 实测：只配 apiKeyEnv 时插件拿到空 key → 401），故这里补文件兜底。 */
/** 凭据解析只吃最小结构面（apiKey + apiKeyEnv），任何带这两个字段的环/传输都可传。 */
export function ringApiKey(ring: { apiKey: string; apiKeyEnv?: string }, env: Record<string, string | undefined> = process.env as Record<string, string | undefined>): string {
  if (ring.apiKey) return ring.apiKey
  const name = (ring.apiKeyEnv ?? '').trim()
  if (!name) return ''
  const fromEnv = env[name]
  if (fromEnv) return String(fromEnv)
  return credentialsFromDisk()[name] ?? ''
}

export interface SttFetchLike {
  (url: string, options: Record<string, unknown>): Promise<{
    ok: boolean
    status: number
    json(): Promise<unknown>
    text(): Promise<string>
  }>
}

// ── WAV 解包（录音直进 wav：声明 16k；头信息供链路校验/透传） ─────────────────

export interface WavInfo {
  sampleRate: number
  channels: number
  bitsPerSample: number
  dataOffset: number
  dataLength: number
}

export function parseWavHeader(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < 44) return null
  if (String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!) !== 'RIFF') return null
  if (String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!) !== 'WAVE') return null
  // fmt 块定长 16（PCM 无扩展）；data 块在固定偏移（桌宠录音器产物即标准 44 字节头）
  const fmtTag = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
  if (fmtTag !== 'fmt ') return null
  const format = bytes[20]! | (bytes[21]! << 8)
  if (format !== 1) return null // PCM only
  const channels = bytes[22]! | (bytes[23]! << 8)
  const sampleRate =
    bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16) | (bytes[27]! << 24)
  const bitsPerSample = bytes[34]! | (bytes[35]! << 8)
  const dataLength =
    bytes[40]! | (bytes[41]! << 8) | (bytes[42]! << 16) | (bytes[43]! << 24)
  return { sampleRate, channels, bitsPerSample, dataOffset: 44, dataLength }
}

// ── 形态适配器 ──────────────────────────────────────────────────────────────

function toDataUrl(audio: SttAudio): string {
  return `data:audio/${audio.format};base64,${Buffer.from(audio.bytes).toString('base64')}`
}

/** Base64 膨胀 4/3；按官方 10 MB（十进制）上限在出网前拦下，错误显式（红线 7）。 */
function assertBase64WithinLimit(audio: SttAudio, label: string): void {
  const encoded = Math.ceil(audio.bytes.length / 3) * 4
  if (encoded > MAX_AUDIO_BASE64_BYTES) {
    throw new Error(
      `${label} 音频 Base64 超过上限（${encoded} > ${MAX_AUDIO_BASE64_BYTES} 字节），请缩短录音或改用备环`,
    )
  }
}

function stripBody(json: unknown): string {
  // 兼容 choices[0].message.content（chat 形态）
  const payload = json as { choices?: Array<{ message?: { content?: unknown } }> }
  const content = payload?.choices?.[0]?.message?.content
  return typeof content === 'string' ? content.trim() : ''
}

/** openai-chat / qwen-chat 主形态：chat/completions + input_audio base64 内联。
 *  对齐 MiMo 官方文档与 Qwen OpenAI 兼容面（2026-11-24/25）：content 只放
 *  input_audio（ASR 专用模型不需要文字指令），音频走 data URL，
 *  `asr_options.language` 默认 auto；单轮纪律不变。 */
export async function transcribeChatAudio(
  ring: SttRingConfig,
  audio: SttAudio,
  fetchImpl: SttFetchLike,
): Promise<{ text: string }> {
  const label = canonicalSttProtocol(ring.id) || 'openai-chat'
  assertBase64WithinLimit(audio, label)
  const key = ringApiKey(ring)
  const url = `${ring.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      model: ring.model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'input_audio', input_audio: { data: toDataUrl(audio) } },
          ],
        },
      ],
      asr_options: { language: 'auto' },
    }),
  })
  if (!response.ok) {
    throw new Error(`STT ${response.status}（${label}）：${(await response.text()).slice(0, 200)}`)
  }
  const json = (await response.json()) as unknown
  return { text: stripBody(json) }
}

/** whisper-transcriptions 备形态：专用转写端点 multipart（Groq/SiliconFlow 形状）。 */
export async function transcribeWhisper(
  ring: SttRingConfig,
  audio: SttAudio,
  fetchImpl: SttFetchLike,
): Promise<{ text: string }> {
  const key = ringApiKey(ring)
  const url = `${ring.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`
  const boundary = `pet-suite-stt-${Date.now().toString(36)}`
  const name = `audio.${audio.format}`
  const parts: Buffer[] = []
  const field = (part: string) => {
    parts.push(Buffer.from(part, 'utf8'))
  }
  field(`--${boundary}\r\n`)
  field(`Content-Disposition: form-data; name="file"; filename="${name}"\r\n`)
  field('Content-Type: audio/wav\r\n\r\n')
  parts.push(Buffer.from(audio.bytes))
  field('\r\n')
  field(`--${boundary}\r\n`)
  field('Content-Disposition: form-data; name="model"\r\n\r\n')
  field(`${ring.model}\r\n`)
  field(`--${boundary}\r\n`)
  field('Content-Disposition: form-data; name="response_format"\r\n\r\n')
  field('json\r\n')
  field(`--${boundary}--\r\n`)
  const body = Buffer.concat(parts)
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body,
  })
  if (!response.ok) {
    throw new Error(`STT ${response.status}（whisper-transcriptions）：${(await response.text()).slice(0, 200)}`)
  }
  const json = (await response.json()) as { text?: unknown }
  return { text: typeof json?.text === 'string' ? json.text.trim() : '' }
}

/** dashscope-multimodal（可选）：Qwen-Audio-3.0/3.1-ASR（千问AI平台同步端点）。
 *  3.0 与 3.1 页面协议一致（同一 endpoint / input_audio / parameters）；示例的
 *  input_audio.data 是公网 URL，DashScope 同族 Qwen3-ASR 文档明确支持 Base64
 *  Data URL，这里按 data URL 发送（§17-30 活测确认）。响应文本在
 *  output.sentence.text / output.text。 */
export async function transcribeDashscopeMultimodal(
  ring: SttRingConfig,
  audio: SttAudio,
  fetchImpl: SttFetchLike,
): Promise<{ text: string }> {
  assertBase64WithinLimit(audio, 'dashscope-multimodal')
  const key = ringApiKey(ring)
  const url = `${ring.baseUrl.replace(/\/+$/, '')}/services/aigc/multimodal-generation/generation`
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-DashScope-SSE': 'disable',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      model: ring.model,
      input: {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'input_audio', input_audio: { data: toDataUrl(audio) } },
            ],
          },
        ],
      },
      parameters: { format: audio.format, sample_rate: String(audio.sampleRate) },
    }),
  })
  if (!response.ok) {
    throw new Error(`STT ${response.status}（dashscope-multimodal）：${(await response.text()).slice(0, 200)}`)
  }
  const json = (await response.json()) as unknown
  return { text: stripDashscopeBody(json) }
}

function stripDashscopeBody(json: unknown): string {
  const output = (json as {
    output?: {
      sentence?: { text?: unknown }
      text?: unknown
      choices?: Array<{ message?: { content?: unknown } }>
    }
  })?.output
  const sentence = output?.sentence?.text
  if (typeof sentence === 'string') return sentence.trim()
  const text = output?.text
  if (typeof text === 'string') return text.trim()
  const content = output?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    const merged = content
      .map((item) => (typeof (item as { text?: unknown })?.text === 'string' ? (item as { text: string }).text : ''))
      .join('')
      .trim()
    if (merged) return merged
  }
  return ''
}

const FORMS: Record<string, (ring: SttRingConfig, audio: SttAudio, fetchImpl: SttFetchLike) => Promise<{ text: string }>> = {
  'openai-chat': transcribeChatAudio,
  'whisper-transcriptions': transcribeWhisper,
  'dashscope-multimodal': transcribeDashscopeMultimodal,
}

// ── 链（按序降级；全链失败显式报错） ────────────────────────────────────────

export class SttChain {
  constructor(
    private readonly rings: SttRingConfig[],
    private readonly fetchImpl: SttFetchLike = globalThis.fetch as unknown as SttFetchLike,
    /** 本地环（funasr-local）的推理实现；缺省用进程级单例（模型只载一次）。 */
    private readonly local: LocalStt = sharedLocalStt(),
  ) {}

  /** 本地环：WAV（16k 单声道 PCM16）→ Int16Array → sherpa 推理。
   *  WAV 按块解析（SAPI 等外部工具会插 fact/LIST 块，44 字节定长头会读越界）。 */
  private async transcribeLocal(ring: SttRingConfig, audio: SttAudio): Promise<{ text: string }> {
    const { pcm, sampleRate } = decodeWavPcm16(audio.bytes)
    return this.local.transcribePcm(pcm, sampleRate, ring.language)
  }

  async transcribe(audio: SttAudio): Promise<{ text: string }> {
    if (this.rings.length === 0) {
      throw new Error(`STT 未配置：设置页里配置至少一个识别供应商（${STT_FORM_HINT}）`)
    }
    const failures: string[] = []
    for (const ring of this.rings) {
      const protocol = canonicalSttProtocol(ring.id)
      try {
        if (protocol === LOCAL_STT_PROTOCOL) {
          return await this.transcribeLocal(ring, audio)
        }
        const form = FORMS[protocol]
        if (!form) {
          failures.push(`${ring.id || '(空 id)'}: 未知协议`)
          continue
        }
        return await form(ring, audio, this.fetchImpl)
      } catch (error) {
        failures.push(`${ring.id || '(空 id)'}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    throw new Error(`STT 全链失败：${failures.join('；')}`)
  }
}
