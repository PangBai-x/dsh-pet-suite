/**
 * dsh-pet-suite tts.ts 单测（M4 / D53）：
 * 协议请求形状（openai-speech）、链式主备降级、全链失败显式报错、
 * 缓存键（只随影响音频的参数变）、配置归一化（volatile 引用与非法值）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_TTS_CHARS,
  TtsChain,
  cleanTtsSpeed,
  cleanTtsText,
  normalizeTtsConfig,
  synthesizeRing,
  ttsCacheKey,
} from '../package/dist/tts.js'

function ring(patch = {}) {
  return {
    id: 'openai-speech',
    baseUrl: 'https://tts.example.com/v1',
    apiKey: 'sk-test',
    apiKeyEnv: '',
    model: 'tts-1',
    voice: 'alloy',
    speed: 1,
    ...patch,
  }
}

function fakeFetch(handler) {
  const calls = []
  const impl = async (url, options) => {
    calls.push({ url, options })
    return handler(url, options, calls.length)
  }
  impl.calls = calls
  return impl
}

function audioResponse(bytes = new Uint8Array([1, 2, 3, 4])) {
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    text: async () => '',
  }
}

test('synthesizeRing 走 OpenAI /audio/speech 形状', async () => {
  const fetchImpl = fakeFetch(() => audioResponse())
  const bytes = await synthesizeRing(ring(), { text: '你好，鲸鱼娘。' }, fetchImpl)
  assert.deepEqual([...bytes], [1, 2, 3, 4])
  const [call] = fetchImpl.calls
  assert.equal(call.url, 'https://tts.example.com/v1/audio/speech')
  assert.equal(call.options.method, 'POST')
  assert.equal(call.options.headers.authorization, 'Bearer sk-test')
  const body = JSON.parse(call.options.body)
  assert.equal(body.input, '你好，鲸鱼娘。')
  assert.equal(body.voice, 'alloy')
  assert.equal(body.model, 'tts-1')
  assert.equal(body.response_format, 'mp3')
})

test('synthesizeRing 缺地址/凭据/空文本都显式报错（红线 7）', async () => {
  await assert.rejects(() => synthesizeRing(ring({ baseUrl: '' }), { text: 'x' }, fakeFetch(() => audioResponse())), /未配置 API 地址/)
  await assert.rejects(() => synthesizeRing(ring({ apiKey: '', apiKeyEnv: '' }), { text: 'x' }, fakeFetch(() => audioResponse())), /缺少凭据/)
  await assert.rejects(() => synthesizeRing(ring(), { text: '   ' }, fakeFetch(() => audioResponse())), /合成文本为空/)
})

test('synthesizeRing 非 200 带上供应商原文（不静默）', async () => {
  const fetchImpl = fakeFetch(() => ({
    ok: false,
    status: 402,
    arrayBuffer: async () => new ArrayBuffer(0),
    text: async () => 'insufficient balance',
  }))
  await assert.rejects(() => synthesizeRing(ring(), { text: 'x' }, fetchImpl), /HTTP 402：insufficient balance/)
})

test('链式降级：链首失败顺延，返回实际环 id', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.includes('bad.example')) {
      return { ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0), text: async () => 'boom' }
    }
    return audioResponse(new Uint8Array([9]))
  })
  const chain = new TtsChain([
    ring({ baseUrl: 'https://bad.example/v1' }),
    ring({ baseUrl: 'https://good.example/v1' }),
  ])
  const result = await chain.synthesize({ text: '喂' }, fetchImpl)
  assert.equal(result.ring, 'openai-speech')
  assert.deepEqual([...result.bytes], [9])
  assert.equal(fetchImpl.calls.length, 2)
})

test('全链失败 = 聚合错误（逐环原因都在）', async () => {
  const fetchImpl = fakeFetch(() => ({
    ok: false,
    status: 401,
    arrayBuffer: async () => new ArrayBuffer(0),
    text: async () => 'invalid key',
  }))
  await assert.rejects(
    () => new TtsChain([ring(), ring({ baseUrl: 'https://two.example/v1' })]).synthesize({ text: '喂' }, fetchImpl),
    /全部合成供应商失败 → .*HTTP 401.*HTTP 401/,
  )
})

test('空链显式说明去哪儿配置', async () => {
  await assert.rejects(() => new TtsChain([]).synthesize({ text: '喂' }), /语音合成未配置/)
})

test('缓存键只随影响音频的参数变', () => {
  const base = ring()
  const a = ttsCacheKey(base, { text: '同一句' })
  assert.equal(a, ttsCacheKey(base, { text: '同一句' }))
  assert.notEqual(a, ttsCacheKey(base, { text: '另一句' }))
  assert.notEqual(a, ttsCacheKey(base, { text: '同一句', voice: 'nova' }))
  assert.notEqual(a, ttsCacheKey(base, { text: '同一句', speed: 1.5 }))
  assert.notEqual(a, ttsCacheKey(ring({ model: 'tts-2' }), { text: '同一句' }))
  assert.match(a, /^[0-9a-f]{32}$/)
})

test('文本清洗与语速钳制', () => {
  assert.equal(cleanTtsText('  a\n\n b  '), 'a b')
  assert.equal(cleanTtsText('x'.repeat(MAX_TTS_CHARS + 50)).length, MAX_TTS_CHARS)
  assert.equal(cleanTtsSpeed(0.1), 0.5)
  assert.equal(cleanTtsSpeed(9), 2)
  assert.equal(cleanTtsSpeed('abc'), 1)
  assert.equal(cleanTtsSpeed(1.234), 1.23)
})

test('配置归一化：支持 volatile { get() } 引用并丢弃非法环', () => {
  const cfg = normalizeTtsConfig({
    ttsChain: {
      get: () => [
        { id: 'openai-speech', baseUrl: ' https://a.example/v1 ', model: 'tts-1', voice: 'alloy', speed: 3 },
        'not-a-ring',
        null,
      ],
    },
  })
  assert.equal(cfg.ttsChain.length, 1)
  assert.equal(cfg.ttsChain[0].baseUrl, 'https://a.example/v1')
  assert.equal(cfg.ttsChain[0].speed, 2)
  assert.equal(normalizeTtsConfig({}).ttsChain.length, 0)
})
