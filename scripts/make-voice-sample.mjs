/**
 * 造 QQ 语音样本（D61 E2E 资产）：Windows SAPI 合成中文语音 → ffmpeg 转码
 * 24k 单声道 PCM → silk-wasm 编码 → 24k silk（QQ 语音标准形态）。
 * 产物喂 onebot-mock 的 `voice private/group` 注入命令（活宿主端到端验收）。
 *
 * 用法：
 *   node scripts/make-voice-sample.mjs [--text "你好鲸鱼娘"] [--out <路径.silk>] [--ffmpeg <路径>]
 *
 * 依赖：powershell.exe（System.Speech，系统自带）、ffmpeg（显式指定或 .venv
 * 内嵌 imageio-ffmpeg）、silk-wasm（pet-suite/package/node_modules，纯 wasm）。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const silkWasm = createRequire(path.join(root, 'pet-suite/package/package.json'))('silk-wasm')
const text = argValue('--text', '你好鲸鱼娘，请报告一下今天的天气。')
const out = path.resolve(argValue('--out', path.join(root, 'pet-suite/test/fixtures/voice-sample.silk')))

function findFfmpeg() {
  const explicit = argValue('--ffmpeg', '')
  if (explicit && fs.existsSync(explicit)) return explicit
  const binDir = path.join(root, '.venv/Lib/site-packages/imageio_ffmpeg/binaries')
  try {
    for (const name of fs.readdirSync(binDir)) {
      if (/^ffmpeg-.*\.exe$/.test(name)) return path.join(binDir, name)
    }
  } catch {
    /* venv 不在 = 走 PATH */
  }
  return 'ffmpeg'
}

const ffmpeg = findFfmpeg()
console.log(`ffmpeg：${ffmpeg}`)

// 1. SAPI 合成 16k 单声道 PCM16 WAV（系统 TTS，离线零依赖）
const sapiWav = out.replace(/\.silk$/, '.sapi.wav')
const esc = (s) => s.replace(/'/g, "''")
execFileSync(
  'powershell.exe',
  [
    '-NoProfile', '-Command',
    [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
      `$s.SetOutputToWaveFile('${esc(sapiWav)}', $fmt)`,
      `$s.Speak('${esc(text)}')`,
      '$s.Dispose()',
    ].join('; '),
  ],
  { stdio: 'inherit' },
)
if (!fs.existsSync(sapiWav) || fs.statSync(sapiWav).size === 0) {
  console.error('✗ SAPI 合成失败（无产物）')
  process.exit(1)
}

// 2. ffmpeg → 24k 单声道 PCM16 裸流（silk 编码输入；24k = QQ 语音惯例采样率，
//    插件侧 silkToPcm 默认按 24k 解码）
const pcmFile = out.replace(/\.silk$/, '.pcm')
execFileSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', sapiWav, '-f', 's16le', '-ac', '1', '-ar', '24000', pcmFile])

// 3. silk 编码
const pcmBytes = new Uint8Array(fs.readFileSync(pcmFile))
const result = await silkWasm.encode(pcmBytes, 24_000)
fs.writeFileSync(out, Buffer.from(result.data))

// 4. 校验：能解回 PCM（往返自证）
const decoded = await silkWasm.decode(result.data, 24_000)
console.log(
  `silk 样本就绪：${out}（${result.data.length}B，时长 ${result.duration}ms，` +
  `解码回 ${decoded.data.byteLength}B PCM）`,
)

fs.rmSync(sapiWav, { force: true })
fs.rmSync(pcmFile, { force: true })
