/**
 * dsh-pet-suite tts.ts 单测（M4 / D53）：
 * 协议请求形状（openai-speech）、链式主备降级、全链失败显式报错、
 * 缓存键（只随影响音频的参数变）、配置归一化（volatile 引用与非法值）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_EDGE_VOICE,
  MAX_TTS_CHARS,
  TTS_PROTOCOLS,
  TtsChain,
  applyTtsBinding,
  escapeTtsXml,
  synthesizeEdgeRing,
  ttsVoicesForRing,
  cleanTtsPitch,
  cleanTtsSpeed,
  cleanTtsText,
  normalizeTtsConfig,
  synthesizeRing,
  ttsCacheKey,
  ttsChannelLabel,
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

/* ---------------------------------------------------------------- D64 档级 TTS 绑定执行面 */

test('applyTtsBinding：绑定环提首 + voiceIds[0] 生效（req.voice 优先，D64）', () => {
  const rings = [
    ring({ baseUrl: 'https://a.example/v1' }),
    ring({ baseUrl: 'https://b.example/v1', channelId: 'mimo-main' }),
    ring({ baseUrl: 'https://c.example/v1', channelId: 'third' }),
  ]
  const r = applyTtsBinding(rings, { channelId: 'mimo-main', voiceIds: ['wanwan', 'echo'] }, undefined)
  assert.equal(r.order.length, 3, '链长不变（提首，不摘环）')
  assert.equal(r.order[0].baseUrl, 'https://b.example/v1', '命中环提到尝试序列首位')
  assert.equal(r.order[1].baseUrl, 'https://a.example/v1', '原链首顺延')
  assert.equal(r.voice, 'wanwan', '档绑定的第一个音色生效')
  const r2 = applyTtsBinding(rings, { channelId: 'mimo-main', voiceIds: ['wanwan'] }, 'req-voice')
  assert.equal(r2.voice, 'req-voice', '请求显式 voice 优先于档绑定')
  // channelId 空 = 回退协议 id 匹配（单环惯例）
  const r3 = applyTtsBinding(rings, { channelId: 'openai-speech', voiceIds: [] }, undefined)
  assert.equal(r3.order[0].baseUrl, 'https://a.example/v1')
  assert.equal(r3.voice, undefined, 'voiceIds 空且无 req.voice = 不覆盖环默认音色')
})

test('applyTtsBinding：渠道不在链中 = 原链 + 显式 warn（红线 7）', () => {
  const rings = [ring(), ring({ baseUrl: 'https://two.example/v1' })]
  const r = applyTtsBinding(rings, { channelId: 'ghost', voiceIds: ['v'] }, undefined)
  assert.deepEqual(r.order, rings, '顺序零变化')
  assert.match(r.warn, /ghost/)
  assert.match(r.warn, /回退链首/)
  assert.equal(r.voice, undefined)
})

test('applyTtsBinding：无绑定 / 空链 / 空 channelId = 原链零变化', () => {
  const rings = [ring(), ring({ baseUrl: 'https://two.example/v1' })]
  assert.deepEqual(applyTtsBinding(rings, undefined, 'alloy').order, rings)
  assert.deepEqual(applyTtsBinding(rings, { channelId: '', voiceIds: ['v'] }, undefined).order, rings)
  assert.deepEqual(applyTtsBinding([], { channelId: 'x', voiceIds: [] }, undefined).order, [])
})

test('ttsChannelLabel：渠道 id · 模型 · 主机（admin 下拉数据源）', () => {
  assert.equal(ttsChannelLabel(ring({ channelId: 'mimo-main' }), 0), 'mimo-main · tts-1 · tts.example.com')
  assert.equal(ttsChannelLabel(ring(), 0), 'openai-speech · tts-1 · tts.example.com', 'channelId 空 = 协议 id')
  assert.equal(ttsChannelLabel({ id: '', baseUrl: 'not-a-url', model: '' }, 2), '环3 · 默认模型 · not-a-url', '解析失败也给出可读标签')
})

/* ---------------------------------------------------------------- D84 edge-tts */

test('协议清单含 edge-tts，缓存键区分协议（同地址/音色也不复用音频）', () => {
  assert.deepEqual([...TTS_PROTOCOLS], ['openai-speech', 'edge-tts'])
  const openai = ring({ id: 'openai-speech' })
  const edge = ring({ id: 'edge-tts' })
  assert.notEqual(ttsCacheKey(openai, { text: '同一句' }), ttsCacheKey(edge, { text: '同一句' }))
})

test('edge 环只吃 voice + speed：地址/凭据缺失不报错，走注入合成器', async () => {
  const calls = []
  const synth = async (voice, text, speed) => {
    calls.push({ voice, text, speed })
    return new Uint8Array([7, 8])
  }
  const bytes = await synthesizeRing(
    { id: 'edge-tts', baseUrl: '', apiKey: '', model: '', voice: 'zh-CN-YunxiNeural', speed: 1.2 },
    { text: '你好呀', speed: 1.5 },
    undefined,
    { edge: synth },
  )
  assert.deepEqual([...bytes], [7, 8])
  assert.deepEqual(calls, [{ voice: 'zh-CN-YunxiNeural', text: '你好呀', speed: 1.5 }])
})

test('edge 空音色/残留 openai 音色落回默认中文音色；空音频显式报错', async () => {
  const calls = []
  const synth = async (voice) => {
    calls.push(voice)
    return new Uint8Array([])
  }
  await assert.rejects(
    () => synthesizeEdgeRing({ id: 'edge-tts', voice: '' }, { text: '喂' }, synth),
    /未返回音频/,
  )
  await synthesizeEdgeRing({ id: 'edge-tts', voice: 'alloy' }, { text: '喂' }, async () => new Uint8Array([1])).catch(() => {})
  assert.deepEqual(calls, [DEFAULT_EDGE_VOICE])
})

test('edge 链与主备链共用：edge 失败顺延 openai，全链失败逐环聚合', async () => {
  const calls = []
  const fetchImpl = fakeFetch(() => audioResponse(new Uint8Array([3])))
  const result = await new TtsChain([
    ring({ id: 'edge-tts', voice: 'zh-CN-XiaoxiaoNeural' }),
    ring({ baseUrl: 'https://good.example/v1' }),
  ]).synthesize(
    { text: '喂' },
    fetchImpl,
    { edge: async () => { calls.push('edge'); throw new Error('edge down') } },
  )
  assert.equal(result.ring, 'openai-speech')
  assert.deepEqual(calls, ['edge'])
  assert.equal(fetchImpl.calls.length, 1)
  await assert.rejects(
    () => new TtsChain([ring({ id: 'edge-tts' })]).synthesize(
      { text: '喂' }, undefined, { edge: async () => { throw new Error('edge down') } },
    ),
    /全部合成供应商失败 → edge-tts：edge down/,
  )
})

test('edge SSML 文本转义（用户文本不能注入 SSML）', () => {
  assert.equal(escapeTtsXml('a & <b> "c" \'d\''), 'a &amp; &lt;b&gt; &quot;c&quot; &apos;d&apos;')
})

test('归一化：未知协议 id 不静默当 edge 用', () => {
  const cfg = normalizeTtsConfig({
    ttsChain: [{ id: 'edge-tts', voice: 'zh-CN-XiaoxiaoNeural' }, { id: 'weird-proto', baseUrl: 'https://a.example' }],
  })
  assert.deepEqual(cfg.ttsChain.map((r) => r.id), ['edge-tts', 'openai-speech'])
})

/* ---------------------------------------------------------------- D130 音色下拉 + 音调 */

test('D130：音调 0 = 默认；脏值钳制，缓存键区分音调（不同音调不复用音频）', () => {
  assert.equal(cleanTtsPitch(0), 0)
  assert.equal(cleanTtsPitch(undefined), 0)
  assert.equal(cleanTtsPitch(12.7), 13)
  assert.equal(cleanTtsPitch(999), 100)
  assert.equal(cleanTtsPitch(-999), -100)
  assert.equal(cleanTtsPitch('oops'), 0)
  const base = ring({ voice: 'alloy' })
  assert.notEqual(ttsCacheKey(base, { text: '同一句' }), ttsCacheKey(base, { text: '同一句', pitch: 20 }))
  assert.equal(ttsCacheKey(base, { text: '同一句', pitch: 0 }), ttsCacheKey(base, { text: '同一句' }))
  const cfg = normalizeTtsConfig({ ttsChain: [{ ...base, name: '主合成', pitch: 30 }] })
  assert.equal(cfg.ttsChain[0].name, '主合成')
  assert.equal(cfg.ttsChain[0].pitch, 30)
})

test('D130：edge 环把音调传给合成器（+Hz / -Hz），0 时不污染请求', async () => {
  const calls = []
  const synth = async (voice, text, speed, pitch) => { calls.push({ voice, text, speed, pitch }); return new Uint8Array([1]) }
  await synthesizeEdgeRing(
    { id: 'edge-tts', voice: 'zh-CN-YunxiNeural', speed: 1 },
    { text: '你好', pitch: -15 }, synth,
  )
  assert.deepEqual(calls[0], { voice: 'zh-CN-YunxiNeural', text: '你好', speed: 1, pitch: '-15Hz' })
  await synthesizeEdgeRing(
    { id: 'edge-tts', voice: 'zh-CN-YunxiNeural', pitch: 20 },
    { text: '你好' }, synth,
  )
  assert.equal(calls[1].pitch, '+20Hz')
  await synthesizeEdgeRing(
    { id: 'edge-tts', voice: 'zh-CN-YunxiNeural' },
    { text: '你好' }, synth,
  )
  assert.equal(calls[2].pitch, '+0Hz')
})

test('D130：音色列表——edge 走实时目录并映射 ShortName，openai 走内置名单；失败显式返回 error', async () => {
  const edge = await ttsVoicesForRing(
    { id: 'edge-tts', voice: DEFAULT_EDGE_VOICE },
    { edgeVoices: async () => [
      { ShortName: 'zh-CN-XiaoxiaoNeural', DisplayName: '晓晓', Locale: 'zh-CN' },
      { ShortName: 'en-US-JennyNeural', DisplayName: 'Jenny', Locale: 'en-US' },
    ] },
  )
  assert.equal(edge.source, 'edge')
  assert.deepEqual(edge.voices.map((v) => v.id), ['zh-CN-XiaoxiaoNeural', 'en-US-JennyNeural'])
  assert.equal(edge.voices[0].name, '晓晓')

  const openai = await ttsVoicesForRing(ring(), {})
  assert.equal(openai.source, 'openai-static')
  assert.ok(openai.voices.some((v) => v.id === 'alloy'))

  const broken = await ttsVoicesForRing({ id: 'edge-tts' }, { edgeVoices: async () => { throw new Error('network down') } })
  assert.deepEqual(broken.voices, [{ id: DEFAULT_EDGE_VOICE, name: '晓晓（默认）' }])
  assert.match(broken.error, /network down/)
})
