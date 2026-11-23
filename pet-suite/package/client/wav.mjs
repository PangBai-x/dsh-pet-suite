/**
 * WAV 编码纯函数（M3.4，D25 浏览器半）。零 DOM、零浏览器 API，node --test 直测。
 *
 * 与插件侧 `stt.ts parseWavHeader` 的期望严格对齐：RIFF/WAVE/fmt(PCM, 16)/
 * 单声道 16k/16bit/data —— 桌宠录音与浏览器录音走同一个校验入口。
 */

/**
 * Float32 采样（[-1,1]）→ 标准 44 字节头 PCM16 WAV。
 * @param {Float32Array} samples 16kHz 单声道采样
 * @returns {Uint8Array} 完整 WAV 字节
 */
export function encodeWav(samples) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at, value) => {
    for (let i = 0; i < value.length; i += 1) bytes[at + i] = value.charCodeAt(i)
  }
  text(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true) // fmt 块长（PCM 无扩展）
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits
  text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/** 字节 → base64（无 data URL 前缀；插件侧按 JSON+base64 收）。 */
export function toBase64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}

/** 录音时长（秒，一位小数）——按钮上的计时显示。 */
export function secondsLabel(seconds) {
  const total = Math.max(0, Math.floor(seconds))
  const mm = String(Math.floor(total / 60)).padStart(1, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
}
