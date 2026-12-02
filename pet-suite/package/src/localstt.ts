/**
 * 本地 STT：FunASR SenseVoiceSmall（sherpa-onnx，进程内 N-API 推理）。
 *
 * 参考实现：Pal-AI-Lab/Coopanion 的 `packages/cortico-world-desktop-pet/src/asr/sherpa.ts`
 * （sherpa-onnx-node 进程内识别、`partialEveryMs=500` 边说边出字、int8 模型、2 线程）。
 * 本机实测（2026-11-26，6.6s 中文句）：模型载入 1.1s、单句解码 ~270ms（≈25× 实时），
 * RSS +约 380MB（含 239MB 模型映射）。
 *
 * 定位（用户口径 2026-11-26）：**本地 FunASR = 链首（首选），云端环 = 兜底**——
 * 本地不出网、零费用、延迟低；模型缺失/加载失败时按链降级到云端。
 *
 * 模型文件不随包分发（239MB），首次由设置页「下载模型」拉取，落
 * `$DSH_HOME/pet-suite/models/<id>/`，sha256 校验后才算装好。
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

/** 链里认的协议 id（本地环没有 baseUrl / apiKey）。 */
export const LOCAL_STT_PROTOCOL = 'funasr-local'

/** sherpa-onnx 的 SenseVoiceSmall int8（k2-fsa 导出的 Apache-2.0 权重）。 */
export const SENSEVOICE_ID = 'sensevoice-small-int8-2024-07-17'

export interface ModelFileSpec {
  name: string
  bytes: number
  sha256: string
}

/** 与 Coopanion `runtime/store.ts` 的 FUNASR_MODEL 同源同哈希（下载后可交叉校验）。 */
export const SENSEVOICE_FILES: readonly ModelFileSpec[] = [
  { name: 'model.int8.onnx', bytes: 239_233_841, sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51' },
  { name: 'tokens.txt', bytes: 315_894, sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc' },
]

/** 镜像按序尝试：ModelScope 国内快，HuggingFace 兜底。 */
export const SENSEVOICE_SOURCES: ReadonlyArray<(file: string) => string> = [
  (file) => `https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/master/${file}`,
  (file) => `https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/${file}`,
]

/** 模型根目录：与 pet-suite store 同一个 home（DSH_HOME，默认 ~/.dsh）。 */
export function modelsRoot(): string {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'pet-suite', 'models')
}

export function modelDir(): string {
  return path.join(modelsRoot(), SENSEVOICE_ID)
}

export interface ModelStatus {
  id: string
  dir: string
  installed: boolean
  bytes: number
  total: number
  files: Array<{ name: string; present: boolean; bytes: number }>
  missing: string[]
  downloading: { done: number; total: number; file: string } | null
}

function sizeOf(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/** 现装状态（只比大小，不每次启动算 239MB 的 sha256）。 */
export function modelStatus(): ModelStatus {
  const dir = modelDir()
  const files = SENSEVOICE_FILES.map((spec) => {
    const bytes = sizeOf(path.join(dir, spec.name))
    return { name: spec.name, present: bytes === spec.bytes, bytes }
  })
  const missing = files.filter((file) => !file.present).map((file) => file.name)
  return {
    id: SENSEVOICE_ID,
    dir,
    installed: missing.length === 0,
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    total: SENSEVOICE_FILES.reduce((sum, spec) => sum + spec.bytes, 0),
    files,
    missing,
    downloading: downloadState ? { ...downloadState } : null,
  }
}

// ── 下载（单飞：同一时刻只跑一个任务；进度可轮询） ────────────────────────────

let downloadState: { done: number; total: number; file: string } | null = null
let downloadJob: Promise<ModelStatus> | null = null

async function fetchToFile(url: string, target: string, onChunk: (n: number) => void): Promise<void> {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
  const part = `${target}.part`
  const out = fs.createWriteStream(part)
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        out.write(Buffer.from(value))
        onChunk(value.byteLength)
      }
    }
  } finally {
    await new Promise<void>((resolve) => out.end(resolve))
  }
  fs.renameSync(part, target)
}

function sha256Of(file: string): string {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(file))
  return hash.digest('hex')
}

/** 拉取模型（幂等：已装好直接返回；并发调用共享同一个任务）。 */
export function downloadModel(): Promise<ModelStatus> {
  if (downloadJob) return downloadJob
  downloadJob = (async () => {
    const dir = modelDir()
    fs.mkdirSync(dir, { recursive: true })
    const total = SENSEVOICE_FILES.reduce((sum, spec) => sum + spec.bytes, 0)
    let before = 0
    downloadState = { done: 0, total, file: '' }
    try {
      for (const spec of SENSEVOICE_FILES) {
        const target = path.join(dir, spec.name)
        if (sizeOf(target) === spec.bytes) {
          before += spec.bytes
          downloadState = { done: before, total, file: spec.name }
          continue
        }
        downloadState = { done: before, total, file: spec.name }
        let lastError: unknown = null
        for (const source of SENSEVOICE_SOURCES) {
          try {
            const url = source(spec.name)
            let written = 0
            await fetchToFile(url, target, (n) => {
              written += n
              downloadState = { done: before + written, total, file: spec.name }
            })
            const digest = sha256Of(target)
            if (digest !== spec.sha256) {
              fs.rmSync(target, { force: true })
              throw new Error(`sha256 不符（${digest.slice(0, 12)}…），已删除重试`)
            }
            lastError = null
            break
          } catch (error) {
            lastError = error
          }
        }
        if (lastError) throw new Error(`${spec.name} 下载失败：${lastError instanceof Error ? lastError.message : String(lastError)}`)
        before += spec.bytes
        downloadState = { done: before, total, file: spec.name }
      }
      return modelStatus()
    } finally {
      downloadState = null
      downloadJob = null
    }
  })()
  return downloadJob
}

// ── WAV → PCM16（按块遍历，兼容 SAPI / 编辑器写出的非 44 字节头） ───────────────

export interface WavPcm {
  pcm: Int16Array
  sampleRate: number
  channels: number
  bitsPerSample: number
}

/** 解 WAV（PCM16）为 Int16Array。桌宠/Web 录音器是标准 44 字节头，
 *  但外部工具（如 Windows SAPI）会插 fact/LIST 块——按块走才不越界（2026-11-26 实测）。 */
export function decodeWavPcm16(bytes: Uint8Array): WavPcm {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.length < 12 || view.toString('ascii', 0, 4) !== 'RIFF' || view.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('不是合法 WAV 文件')
  }
  let sampleRate = 0
  let channels = 0
  let bitsPerSample = 0
  let data: Buffer | null = null
  let offset = 12
  while (offset + 8 <= view.length) {
    const id = view.toString('ascii', offset, offset + 4)
    const size = view.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      channels = view.readUInt16LE(body + 2)
      sampleRate = view.readUInt32LE(body + 4)
      bitsPerSample = view.readUInt16LE(body + 14)
    } else if (id === 'data') {
      data = view.subarray(body, Math.min(body + size, view.length))
    }
    offset = body + size + (size % 2)
  }
  if (!data) throw new Error('WAV 缺少 data 块')
  if (bitsPerSample !== 16 || channels !== 1) {
    throw new Error(`本地识别需要 16bit 单声道（收到 ${bitsPerSample}bit ${channels}ch）`)
  }
  const count = Math.floor(data.length / 2)
  const pcm = new Int16Array(count)
  for (let i = 0; i < count; i++) pcm[i] = data.readInt16LE(i * 2)
  return { pcm, sampleRate, channels, bitsPerSample }
}

// ── 推理 ───────────────────────────────────────────────────────────────────

/** 只用到的 sherpa-onnx-node 面（测试注入 fake）。 */
export interface SherpaModuleLike {
  OfflineRecognizer: {
    createAsync(config: Record<string, unknown>): Promise<SherpaRecognizerLike>
  }
}
export interface SherpaRecognizerLike {
  createStream(): { acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void }
  decodeAsync(stream: unknown): Promise<{ text?: string }>
}

export interface LocalSttOptions {
  dir?: () => string
  threads?: () => number
  load?: () => SherpaModuleLike
  /** 覆盖"模型是否装好"的判断（测试注入；缺省按文件大小校验）。 */
  installed?: () => boolean
}

function loadSherpa(): SherpaModuleLike {
  const require = createRequire(import.meta.url)
  return require('sherpa-onnx-node') as SherpaModuleLike
}

const SAMPLE_RATE = 16_000
const DEFAULT_THREADS = 2

/** SenseVoice 认的语言；其余交给它自己判（Coopanion 同口径）。 */
const SENSEVOICE_CODES = new Set(['zh', 'en', 'ja', 'ko', 'yue'])

function languageOf(input: unknown): string {
  const value = typeof input === 'string' ? input.trim().toLowerCase() : ''
  if (!value || value === 'auto') return 'auto'
  return SENSEVOICE_CODES.has(value) ? value : 'auto'
}

export class LocalStt {
  private rec: SherpaRecognizerLike | null = null
  private loaded = ''
  private starting: Promise<void> | null = null

  constructor(private readonly opts: LocalSttOptions = {}) {}

  private dir(): string {
    return this.opts.dir?.() ?? modelDir()
  }

  private threads(): number {
    const value = this.opts.threads?.() ?? DEFAULT_THREADS
    return value > 0 ? value : DEFAULT_THREADS
  }

  /** 模型齐不齐（缺文件 = 未安装，不是错误：链会降级到云端环）。 */
  installed(): boolean {
    if (this.opts.installed) return this.opts.installed()
    return SENSEVOICE_FILES.every((spec) => sizeOf(path.join(this.dir(), spec.name)) === spec.bytes)
  }

  /** 懒加载识别器；语言/线程变了就重建。 */
  private async ensure(language: string): Promise<SherpaRecognizerLike> {
    const signature = `${language}/${this.threads()}`
    if (this.rec && this.loaded === signature) return this.rec
    this.starting ??= (async () => {
      const sherpa = (this.opts.load ?? loadSherpa)()
      this.rec = await sherpa.OfflineRecognizer.createAsync({
        featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
        modelConfig: {
          senseVoice: {
            model: path.join(this.dir(), 'model.int8.onnx'),
            language,
            useInverseTextNormalization: 1,
          },
          tokens: path.join(this.dir(), 'tokens.txt'),
          numThreads: this.threads(),
          provider: 'cpu',
          debug: 0,
        },
      })
      this.loaded = signature
    })().finally(() => {
      this.starting = null
    })
    await this.starting
    if (!this.rec) throw new Error('本地识别器未就绪')
    return this.rec
  }

  /** 一句（整段）PCM16 → 文本。 */
  async transcribePcm(pcm: Int16Array, sampleRate: number, language?: string): Promise<{ text: string }> {
    if (!this.installed()) throw new Error('本地识别模型未安装（设置 → 鲸鱼娘 → 聊天配置 → 语音识别 里下载）')
    if (sampleRate !== SAMPLE_RATE) throw new Error(`本地识别只接受 16kHz 音频（收到 ${sampleRate}Hz）`)
    const rec = await this.ensure(languageOf(language))
    const samples = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i]! / 32768
    const stream = rec.createStream()
    stream.acceptWaveform({ sampleRate, samples })
    const result = await rec.decodeAsync(stream)
    return { text: String(result?.text ?? '').trim() }
  }

  /** 释放识别器（模型内存等 GC；sherpa 没有显式 free）。 */
  release(): void {
    this.rec = null
    this.loaded = ''
    ;(globalThis as { gc?: () => void }).gc?.()
  }
}

/** 进程级单例：模型载入 ~1.1s / 占 ~380MB，绝不能被每个请求重建
 *  （2026-11-26 实测：per-request 新建时每次多花 1.1s 重新载模型）。 */
let shared: LocalStt | null = null
export function sharedLocalStt(): LocalStt {
  shared ??= new LocalStt()
  return shared
}

/** 默认安装（用户口径 2026-11-26）：模型随插件自动拉取，但**不进识别链**——
 *  链序完全由用户在 sttChain 里排（"按供应商排序做兜底"）。每进程只尝试一次，
 *  失败只记日志（红线 7），不阻塞宿主启动。 */
let autoInstallTried = false
export function autoInstallModel(log?: (message: string) => void): void {
  if (autoInstallTried) return
  autoInstallTried = true
  if (modelStatus().installed) return
  log?.('[pet-suite] 本地识别模型未安装，开始后台下载（约 228MB，来源 ModelScope / HuggingFace）')
  downloadModel()
    .then((status) => {
      log?.(status.installed ? '[pet-suite] 本地识别模型已安装（未启用：需要时在 sttChain 里加 funasr-local 环）' : '[pet-suite] 本地识别模型下载未完成')
    })
    .catch((error) => {
      log?.(`[pet-suite] 本地识别模型下载失败（识别链不受影响，仍按云端环兜底）：${error instanceof Error ? error.message : String(error)}`)
    })
}
