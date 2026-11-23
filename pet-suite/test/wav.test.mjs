/**
 * 浏览器半 WAV 纯函数单测（M3.4，D25）：编码头字段、采样钳制、base64、计时格式。
 * 与插件侧 stt.test.mjs 的 tinyWav 期望同源（同一套 44 字节头口径）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeWav, secondsLabel, toBase64 } from '../package/client/wav.mjs'

function headerFields(wav) {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  return {
    riff: String.fromCharCode(...wav.subarray(0, 4)),
    wave: String.fromCharCode(...wav.subarray(8, 12)),
    fmt: String.fromCharCode(...wav.subarray(12, 16)),
    audioFormat: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bits: view.getUint16(34, true),
    data: String.fromCharCode(...wav.subarray(36, 40)),
    dataLength: view.getUint32(40, true),
    riffSize: view.getUint32(4, true),
  }
}

test('encodeWav：44 字节标准头 + 字段与插件侧 parseWavHeader 期望一致', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1])
  const wav = encodeWav(samples)
  assert.equal(wav.length, 44 + samples.length * 2)
  const f = headerFields(wav)
  assert.equal(f.riff, 'RIFF')
  assert.equal(f.wave, 'WAVE')
  assert.equal(f.fmt, 'fmt ')
  assert.equal(f.audioFormat, 1) // PCM
  assert.equal(f.channels, 1)
  assert.equal(f.sampleRate, 16000)
  assert.equal(f.byteRate, 32000)
  assert.equal(f.blockAlign, 2)
  assert.equal(f.bits, 16)
  assert.equal(f.data, 'data')
  assert.equal(f.dataLength, samples.length * 2)
  assert.equal(f.riffSize, wav.length - 8)
})

test('encodeWav：采样钳制到 [-1,1] 且正负满幅映射正确', () => {
  const wav = encodeWav(new Float32Array([2, -2, 1, -1, 0]))
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  assert.equal(view.getInt16(44, true), 32767) // 1 → 32767（正满幅）
  assert.equal(view.getInt16(46, true), -32768) // -1 → -32768（负满幅）
  assert.equal(view.getInt16(48, true), 32767)
  assert.equal(view.getInt16(50, true), -32768)
  assert.equal(view.getInt16(52, true), 0)
})

test('encodeWav：空采样 = 只有头（data 长度 0）', () => {
  const wav = encodeWav(new Float32Array(0))
  assert.equal(wav.length, 44)
  assert.equal(headerFields(wav).dataLength, 0)
})

test('toBase64：与 Buffer 结果一致（8KB 分块拼接无丢字节）', () => {
  const bytes = new Uint8Array(20000)
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 256
  assert.equal(toBase64(bytes), Buffer.from(bytes).toString('base64'))
})

test('secondsLabel：分秒格式', () => {
  assert.equal(secondsLabel(0), '0:00')
  assert.equal(secondsLabel(9.9), '0:09')
  assert.equal(secondsLabel(60), '1:00')
  assert.equal(secondsLabel(125), '2:05')
  assert.equal(secondsLabel(-3), '0:00')
})
