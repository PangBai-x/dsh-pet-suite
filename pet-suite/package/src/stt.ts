/**
 * SttProvider 链（M3.3，设计稿 §11.3 / D17 / D19）。归属 core row（红线 8）：
 * 桌宠只录音 + 上传，识别全在插件侧。
 *
 * 链序（D19 三次修订定稿 + §17-23 探针 2026-11-23）：
 *   1. openai-chat-audio（主形态）：OpenAI Chat 兼容端点的 input_audio 内联
 *      （wav 直进）；MiMo ASR 为首发适配（api.xiaomimimo.com，§17-24 活测待 key）。
 *   2. whisper-transcriptions（备形态）：专用转写端点 multipart 薄适配
 *      （Groq 需代理 / SiliconFlow 国内直连）。
 *   duet realtime_v2 环已实测否决（§17-23：协议无用户转写下行——语音进/avatar
 *   出，ASR 文本云端内部消费；链序预案"实测失败自动跳过"生效）。
 *
 * 失败语义（红线 7）：按序降级；全链失败 = 聚合显式错误，绝不静默；
 * 单轮纯转写纪律：不带历史、一条 user 消息、只取正文——防模型润色污染人格管线。
 */

export const MAX_STT_BYTES = 8 * 1024 * 1024

export interface SttAudio {
  bytes: Uint8Array
  format: 'wav'
  sampleRate: number
}

export interface SttRingConfig {
  /** 形态 id：'openai-chat-audio'（主）| 'whisper-transcriptions'（备）。 */
  id: string
  baseUrl: string
  apiKey: string
  model: string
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

const TRANSCRIBE_INSTRUCTION =
  '把这段音频逐字转写成文本，只输出转写内容本身，不要解释、不要润色、不要回答。'

function toDataUrl(audio: SttAudio): string {
  return `data:audio/${audio.format};base64,${Buffer.from(audio.bytes).toString('base64')}`
}

function stripBody(json: unknown): string {
  // 兼容 choices[0].message.content（chat 形态）
  const payload = json as { choices?: Array<{ message?: { content?: unknown } }> }
  const content = payload?.choices?.[0]?.message?.content
  return typeof content === 'string' ? content.trim() : ''
}

/** openai-chat-audio 主形态：chat/completions + input_audio base64 内联（wav 直进）。 */
export async function transcribeChatAudio(
  ring: SttRingConfig,
  audio: SttAudio,
  fetchImpl: SttFetchLike,
): Promise<{ text: string }> {
  const url = `${ring.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(ring.apiKey ? { Authorization: `Bearer ${ring.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: ring.model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: TRANSCRIBE_INSTRUCTION },
            { type: 'input_audio', input_audio: { data: toDataUrl(audio), format: audio.format } },
          ],
        },
      ],
    }),
  })
  if (!response.ok) {
    throw new Error(`STT ${response.status}（openai-chat-audio）：${(await response.text()).slice(0, 200)}`)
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
      ...(ring.apiKey ? { Authorization: `Bearer ${ring.apiKey}` } : {}),
    },
    body,
  })
  if (!response.ok) {
    throw new Error(`STT ${response.status}（whisper-transcriptions）：${(await response.text()).slice(0, 200)}`)
  }
  const json = (await response.json()) as { text?: unknown }
  return { text: typeof json?.text === 'string' ? json.text.trim() : '' }
}

const FORMS: Record<string, (ring: SttRingConfig, audio: SttAudio, fetchImpl: SttFetchLike) => Promise<{ text: string }>> = {
  'openai-chat-audio': transcribeChatAudio,
  'whisper-transcriptions': transcribeWhisper,
}

// ── 链（按序降级；全链失败显式报错） ────────────────────────────────────────

export class SttChain {
  constructor(
    private readonly rings: SttRingConfig[],
    private readonly fetchImpl: SttFetchLike = globalThis.fetch as unknown as SttFetchLike,
  ) {}

  async transcribe(audio: SttAudio): Promise<{ text: string }> {
    if (this.rings.length === 0) {
      throw new Error('STT 未配置：设置页里配置至少一个识别供应商（openai-chat-audio / whisper-transcriptions）')
    }
    const failures: string[] = []
    for (const ring of this.rings) {
      const form = FORMS[ring.id]
      if (!form) {
        failures.push(`${ring.id || '(空 id)'}: 未知形态`)
        continue
      }
      try {
        const result = await form(ring, audio, this.fetchImpl)
        return result
      } catch (error) {
        failures.push(`${ring.id || '(空 id)'}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    throw new Error(`STT 全链失败：${failures.join('；')}`)
  }
}
