/**
 * silk 编解码 + 音频纯函数（M5 第二刀 / D61）。
 *
 * D13 转码链裁定：协议端自带转码 → silk-wasm → Python sidecar；本模块做实第②位
 * （silk-wasm 3.7.1，纯 Node wasm 双向，零原生编译），第①位（NotRainMeow 自带）
 * 待真机实测（§17-5/§17-26）。QQ 语音 silk 无采样率头（#!SILK_V3 裸流），按
 * QQ 常用 24k 解码，再线性插值重采样到 STT 链唯一采样率 16k（localstt 硬约束）。
 *
 * 输入方向（D21）：silk → PCM(24k) → 16k → WAV → SttChain（core STT 面）。
 * 输出方向（§11.2）：回复文本 → TTS mp3 → ffmpeg 管道 → PCM(16k) → silk → record 段。
 * ffmpeg 不强装：显式配置 → PATH → 显式报错（红线 7；本机可指到 .venv 内嵌 exe）。
 */

import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'

import { decode as silkDecode, encode as silkEncode, getDuration, isSilk } from 'silk-wasm'

export { isSilk }

/** QQ 语音 silk 的常用采样率（silk 文件本身无采样率头，需调用方告知）。 */
export const SILK_DEFAULT_RATE = 24_000
/** STT 链唯一采样率（localstt.ts 硬约束）。 */
export const STT_RATE = 16_000
/** QQ 语音消息字节上限（与 /pet/v1/stt 的 base64 出网拦截同量级）。 */
export const MAX_VOICE_BYTES = 10 * 1000 * 1000

// ── silk 双向 ────────────────────────────────────────────────────────────────

/** PCM s16le 单声道 → silk。 */
export async function pcmToSilk(pcm: Uint8Array, sampleRate: number): Promise<Uint8Array> {
  const result = await silkEncode(pcm, sampleRate)
  return result.data
}

/** silk → PCM s16le 单声道；非 silk 输入显式报错（红线 7，不静默产空）。 */
export async function silkToPcm(silk: Uint8Array, sampleRate = SILK_DEFAULT_RATE): Promise<Uint8Array> {
  if (!isSilk(silk)) {
    throw new Error('不是 silk 数据（应为 #!SILK_V3 开头）——语音消息形态与预期不符，请按 §17-26 核对协议端')
  }
  const result = await silkDecode(silk, sampleRate)
  return result.data
}

/** silk 时长（毫秒；按 20ms 帧计）。 */
export function silkDurationMs(silk: Uint8Array): number {
  return getDuration(silk)
}

// ── 重采样 / WAV ─────────────────────────────────────────────────────────────

/** 线性插值重采样（pcm_s16le 单声道）；from===to 时原样返回。 */
export function resampleLinear(pcm: Uint8Array, from: number, to: number): Uint8Array {
  if (from === to || pcm.byteLength === 0) return pcm
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const samples = Math.floor(pcm.byteLength / 2)
  const outSamples = Math.max(1, Math.floor((samples * to) / from))
  const out = new Uint8Array(outSamples * 2)
  const outView = new DataView(out.buffer)
  const step = samples / outSamples
  for (let i = 0; i < outSamples; i += 1) {
    const pos = i * step
    const i0 = Math.min(samples - 1, Math.floor(pos))
    const i1 = Math.min(samples - 1, i0 + 1)
    const frac = pos - i0
    const s0 = view.getInt16(i0 * 2, true)
    const s1 = view.getInt16(i1 * 2, true)
    outView.setInt16(i * 2, Math.round(s0 + (s1 - s0) * frac), true)
  }
  return out
}

/** pcm_s16le 单声道 → 标准 44 字节头 WAV（STT 链与 parseWavHeader 的形状）。 */
export function encodeWavPcm16(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const header = new Uint8Array(44)
  const h = new DataView(header.buffer)
  const text = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i += 1) h.setUint8(offset + i, value.charCodeAt(i))
  }
  text(0, 'RIFF')
  h.setUint32(4, 36 + pcm.byteLength, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  h.setUint32(16, 16, true)
  h.setUint16(20, 1, true) // PCM
  h.setUint16(22, 1, true) // 单声道
  h.setUint32(24, sampleRate, true)
  h.setUint32(28, sampleRate * 2, true) // byte rate
  h.setUint16(32, 2, true) // block align
  h.setUint16(34, 16, true) // bits per sample
  text(36, 'data')
  h.setUint32(40, pcm.byteLength, true)
  const out = new Uint8Array(header.length + pcm.byteLength)
  out.set(header, 0)
  out.set(pcm, header.length)
  return out
}

/** D21 输入方向一步式：silk → 16k WAV（可直接进 SttChain）。 */
export async function silkToSttWav(silk: Uint8Array, silkRate = SILK_DEFAULT_RATE): Promise<Uint8Array> {
  const pcm = await silkToPcm(silk, silkRate)
  const resampled = resampleLinear(pcm, silkRate, STT_RATE)
  return encodeWavPcm16(resampled, STT_RATE)
}

// ── ffmpeg（输出方向 mp3 → PCM） ─────────────────────────────────────────────

function fileExists(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function exeName(name: string): string[] {
  return process.platform === 'win32' ? [`${name}.exe`, name] : [name]
}

/**
 * ffmpeg 探测：显式配置 → PATH。找不到返回 null（调用方显式报错——红线 7）。
 * 本机（ffmpeg 未装 PATH）可把配置指到 .venv 的 imageio-ffmpeg 内嵌 exe。
 */
export function resolveFfmpeg(configured?: string): string | null {
  const candidates: string[] = []
  if (configured && configured.trim()) candidates.push(configured.trim())
  const path = process.env.PATH ?? ''
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    for (const name of exeName('ffmpeg')) candidates.push(join(dir, name))
  }
  for (const candidate of candidates) {
    if (fileExists(candidate)) return candidate
  }
  return null
}

const FFMPEG_TIMEOUT_MS = 30_000
const FFMPEG_MAX_PCM = 200 * 1000 * 1000 // 200MB PCM 上限（防御异常大音频）

/** mp3（或任意 ffmpeg 可读音频）→ 16k 单声道 PCM16；失败显式报错（带 stderr 摘要）。 */
export function mp3ToPcm16k(bytes: Uint8Array, ffmpegPath: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ac', '1', '-ar', String(STT_RATE), 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    )
    const chunks: Buffer[] = []
    let total = 0
    let stderr = ''
    let settled = false
    const settleErr = (message: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      reject(new Error(message))
    }
    const timer = setTimeout(() => settleErr(`ffmpeg 转码超时（${FFMPEG_TIMEOUT_MS / 1000}s）`), FFMPEG_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > FFMPEG_MAX_PCM) {
        settleErr(`ffmpeg 产物超限（>${FFMPEG_MAX_PCM / 1000000}MB PCM）`)
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => settleErr(`ffmpeg 启动失败：${error instanceof Error ? error.message : String(error)}`))
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        reject(new Error(`ffmpeg 转码失败（exit ${code}）：${stderr.trim().slice(0, 300) || '无 stderr'}`))
        return
      }
      resolve(new Uint8Array(Buffer.concat(chunks)))
    })
    child.stdin.on('error', (error) => settleErr(`ffmpeg 管道写入失败：${error instanceof Error ? error.message : String(error)}`))
    child.stdin.end(bytes)
  })
}

/** 输出方向一步式：TTS mp3 → silk（16k 编码；ffmpeg 由调用方先 resolve）。 */
export async function mp3ToSilk(mp3: Uint8Array, ffmpegPath: string): Promise<Uint8Array> {
  const pcm = await mp3ToPcm16k(mp3, ffmpegPath)
  return pcmToSilk(pcm, STT_RATE)
}
