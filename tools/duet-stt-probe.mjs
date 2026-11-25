/**
 * ⛔ 历史证据文件（2026-11-23 实测，duet 环已否决）——**禁止作为现行 STT 方案运行**。
 *    结论见设计稿 §17-23 / DEVELOPMENT §9 #40：协议面没有用户转写下行，
 *    现行 STT 链 = `pet-suite/package/src/stt.ts`（MiMo 主 + Qwen 备），与本脚本无关。
 *    保留原因：复现"无转写下行"的否决证据；运行会向 duet 公测端点发音频。
 *
 * §17-23 duet STT 前置实测探针（②授权门 ③录音喂流 ④限流观测）。
 * 直连 duet 云端路由（realtime_v2），复刻 dsh-duet host 中继的握手形状：
 *   Authorization 头 = PUBLIC_TRIAL_AUTHORIZATION（仅公测试验端点）
 *   session.update（direct 模式，io_mode=online，PCM 16k 输入声明）
 *   session.created 后按 80ms 节奏喂 2560 字节 Int16 帧并记录全部下行事件。
 * 观测目标：转写文本以什么事件形状到达（预期 harness.rpc.request composer set）。
 * 用法：node tools/duet-stt-probe.mjs [16k-mono-pcm.wav]（默认当前目录 hello.wav）
 */
import { readFileSync } from 'node:fs'

const DUET_URL = 'wss://duet-router-acc.router.dsh-duet.com/ws?protocol=realtime_v2'
const AUTH = 'ZTZhZWI4YzA3ODcyZWI2NzZhZjU4MDk3NGE3NGUxODQ2MjgxYWVjYQ=='

const uuid = () => globalThis.crypto.randomUUID()
const traceId = uuid()
const pageId = uuid()

const ws = new WebSocket(DUET_URL, { headers: { Authorization: AUTH } })
let audioSent = false

const log = (label, payload) => {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  console.log(`[${new Date().toISOString().slice(11, 23)}] ${label}: ${text.slice(0, 600)}`)
}

ws.addEventListener('open', () => {
  log('open', DUET_URL)
  const update = {
    type: 'session.update',
    client: {
      name: 'dsh-duet',
      version: '0.3.2',
      protocol_major: 1,
      metadata_version: 'duet_session_v1',
      mode: 'online',
      host_version: '0.3.2',
      page_binding: 'connection_owner_v1',
      client_trace_id: traceId,
      page_id: pageId,
      work_mode: 'direct',
      work_protocol: 'harness_direct_v1',
      diagnostics_protocol: 'client_diagnostics_v1',
    },
    session: {
      type: 'realtime',
      preset_id: 'server_default',
      io_mode: 'online',
      audio: { input: { format: { type: 'audio/pcm', rate: 16000 } } },
      debug: { enabled: false, slot_grid: false },
      harness: { transport: 'client_rpc_v1' },
    },
  }
  ws.send(JSON.stringify(update))
  log('send', 'session.update (direct/online, pcm 16k)')
})

const wav = readFileSync(process.argv[2] ?? 'hello.wav')
// WAV 头 44 字节（标准 PCM）；正文 = Int16LE 16kHz mono
const pcm = wav.subarray(44)
const FRAME = 2560 // 1280 samples × 2 bytes = 80ms @16k

function feedAudio() {
  let offset = 0
  const timer = setInterval(() => {
    if (offset >= pcm.length) {
      clearInterval(timer)
      audioSent = true
      log('audio', `fed ${pcm.length} bytes (${(pcm.length / 2 / 16000).toFixed(2)}s) complete`)
      return
    }
    ws.send(pcm.subarray(offset, offset + FRAME))
    offset += FRAME
  }, 80)
}

ws.addEventListener('message', (event) => {
  if (typeof event.data === 'string') {
    let parsed
    try { parsed = JSON.parse(event.data) } catch { log('recv-str', event.data.slice(0, 200)); return }
    log(`recv ${parsed.type ?? '?'}`, parsed)
    if (parsed.type === 'session.created' && !audioSent) {
      log('audio', `start feeding ${pcm.length} bytes`)
      feedAudio()
    }
    // 转写观测重点：任何带 text 的事件都打出来
    const text = parsed.request?.text ?? parsed.text ?? parsed.delta
    if (typeof text === 'string' && text) log('TEXT?', text)
  } else {
    log('recv-bin', `${event.data.byteLength ?? event.data.size ?? '?'} bytes`)
  }
})

ws.addEventListener('close', (event) => log('close', `code=${event.code} reason=${event.reason}`))
ws.addEventListener('error', (e) => log('error', String(e?.message ?? e)))

// 总时长护栏：35s 后主动关闭（音频 ~12s + 观测 20s 余量）
setTimeout(() => {
  log('done', 'probe window elapsed, closing')
  try { ws.close(1000, 'probe_done') } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 800)
}, 35_000)
