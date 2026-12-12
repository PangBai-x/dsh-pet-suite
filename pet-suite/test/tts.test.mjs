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
  planTtsRings,
  escapeTtsXml,
  synthesizeEdgeRing,
  ttsVoicesForRing,
  normalizeTtsPreviewRing,
  MIMO_TTS_VOICES,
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

// D157：合成结果现在做音频字节准入（≥256B + MP3/WAV 文件头），
// 测试夹具必须像真音频，否则会把「静默无声」的旧行为又当成成功。
const FAKE_MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(300, 0x33)])
const fakeMp3Bytes = () => new Uint8Array(FAKE_MP3)

function audioResponse(bytes = fakeMp3Bytes()) {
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
  assert.equal(bytes.byteLength, FAKE_MP3.length, '返回可播放音频字节')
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

test('D152：synthesizeRing 走 BreezeBlue /text-to-speech/{voice_id}（xi-api-key + model_id）', async () => {
  const fetchImpl = fakeFetch(() => audioResponse())
  const bytes = await synthesizeRing(ring({
    id: 'breeze-tts', baseUrl: 'https://api.breeze.blue/v1/', model: 'breeze-tts-2', voice: 'voc 测试/1',
  }), { text: '你好，BreezeBlue。' }, fetchImpl)
  assert.equal(bytes.byteLength, FAKE_MP3.length, '返回可播放音频字节')
  const [call] = fetchImpl.calls
  assert.equal(call.url, `https://api.breeze.blue/v1/text-to-speech/${encodeURIComponent('voc 测试/1')}?output_format=mp3&delivery=sync`, 'voice_id 走 URL 路径且转义；尾斜杠去掉')
  assert.equal(call.options.method, 'POST')
  assert.equal(call.options.headers['xi-api-key'], 'sk-test')
  assert.equal(call.options.headers.authorization, undefined, 'ElevenLabs 风格头，不混 OpenAI Bearer')
  assert.deepEqual(JSON.parse(call.options.body), { text: '你好，BreezeBlue。', model_id: 'breeze-tts-2' })

  await assert.rejects(
    () => synthesizeRing(ring({ id: 'breeze-tts', voice: '' }), { text: 'x' }, fakeFetch(() => audioResponse())),
    /BreezeBlue 需要音色 ID/,
    '缺 voice_id 显式报错，不发请求',
  )
})

test('D157：200 空/非音频/过短响应显式报错；MiMo data URL 音频正常解码', async () => {
  const tiny = fakeFetch(() => audioResponse(new Uint8Array([0x49, 0x44, 0x33])))
  await assert.rejects(
    () => synthesizeRing(ring(), { text: 'x' }, tiny),
    /音频过短/,
    '3 字节 ID3 头不算音频',
  )
  const json = fakeFetch(() => audioResponse(Buffer.from(`{"error":"${'x'.repeat(260)}"}`)))
  await assert.rejects(
    () => synthesizeRing(ring(), { text: 'x' }, json),
    /不是可播放音频/,
    '200 JSON 错误体不能静默播成无声',
  )
  const mimoFetch = fakeFetch(() => mimoResponse(`data:audio/mpeg;base64,${FAKE_MP3.toString('base64')}`))
  const bytes = await synthesizeRing(
    ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts', voice: '冰糖' }),
    { text: '试听' }, mimoFetch,
  )
  assert.equal(bytes.byteLength, FAKE_MP3.length, 'data URL 前缀被剥掉后正常解码')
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
    return audioResponse(fakeMp3Bytes())
  })
  const chain = new TtsChain([
    ring({ baseUrl: 'https://bad.example/v1' }),
    ring({ baseUrl: 'https://good.example/v1' }),
  ])
  const result = await chain.synthesize({ text: '喂' }, fetchImpl)
  assert.equal(result.ring, 'openai-speech')
  assert.equal(result.bytes.byteLength, FAKE_MP3.length)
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

/* ---------------------------------------------------------------- D179 TTS 兜底执行面 */

const edge = { enabled: true, ring: ring({ id: 'edge-tts', voice: 'zh-CN-XiaoxiaoNeural' }) }

test('planTtsRings 未绑档：按合成链顺序，每家用自己的音色，链尾 Edge 兜底', () => {
  const rings = [
    ring({ voice: 'alloy' }),
    ring({ baseUrl: 'https://b.example/v1', channelId: 'b-main', voice: 'b-voice' }),
    ring({ id: 'edge-tts', voice: 'legacy-edge' }),
  ]
  const r = planTtsRings(rings, undefined, undefined, edge)
  assert.equal(r.order.length, 3, '两个供应商 + Edge 兜底')
  assert.deepEqual(r.order.map((x) => x.voice), ['alloy', 'b-voice', 'zh-CN-XiaoxiaoNeural'], '各用各家音色，Edge 用支持音色')
  assert.equal(r.order.at(-1).id, 'edge-tts', 'Edge 永远排最后')
  const r2 = planTtsRings(rings, undefined, 'req-voice', edge)
  assert.equal(r2.order[0].voice, 'req-voice', '无档的直接请求仅链首可被显式 voice 覆盖')
  assert.equal(r2.order[1].voice, 'b-voice', '后续环仍是自己的音色')
})

test('planTtsRings 已绑档：按档内顺序，只用绑定环；失败直接 Edge，不回全局链', () => {
  const rings = [
    ring({ channelId: 'a', voice: 'a-default' }),
    ring({ channelId: 'b', voice: 'b-default' }),
    ring({ channelId: 'c', voice: 'c-default' }),
  ]
  const bindings = [
    { channelId: 'b', voiceIds: ['b-slot'] },
    { channelId: 'a', voiceIds: [] },
  ]
  const r = planTtsRings(rings, bindings, undefined, edge)
  assert.deepEqual(r.order.map((x) => x.channelId), ['b', 'a', 'edge-fallback'], '档内顺序 + Edge；不含未绑定的 c')
  assert.deepEqual(r.order.map((x) => x.voice), ['b-slot', 'a-default', 'zh-CN-XiaoxiaoNeural'], '绑定音色/默认音色各自生效')
})

test('planTtsRings：失效绑定跳过并 warn；Edge 关闭则不追加兜底', () => {
  const rings = [ring({ channelId: 'a', voice: 'a-default' })]
  const r = planTtsRings(rings, [{ channelId: 'ghost', voiceIds: ['v'] }], undefined, edge)
  assert.deepEqual(r.order.map((x) => x.id), ['edge-tts'], '绑定失效 → 只有 Edge')
  assert.match(r.warn, /ghost/)
  assert.match(r.warn, /跳过/)
  const off = planTtsRings(rings, undefined, undefined, { enabled: false })
  assert.equal(off.order.length, 1, 'Edge 未开启只有供应商链')
  assert.deepEqual(planTtsRings([], undefined, undefined, { enabled: false }).order, [], '全空链交给服务层显式报错')
})

test('ttsChannelLabel：渠道 id · 模型 · 主机（admin 下拉数据源）', () => {
  assert.equal(ttsChannelLabel(ring({ channelId: 'mimo-main' }), 0), 'mimo-main · tts-1 · tts.example.com')
  assert.equal(ttsChannelLabel(ring(), 0), 'openai-speech · tts-1 · tts.example.com', 'channelId 空 = 协议 id')
  assert.equal(ttsChannelLabel({ id: '', baseUrl: 'not-a-url', model: '' }, 2), '环3 · 默认模型 · not-a-url', '解析失败也给出可读标签')
})

/* ---------------------------------------------------------------- D84 edge-tts */

test('协议清单含 edge-tts，缓存键区分协议（同地址/音色也不复用音频）', () => {
  assert.deepEqual([...TTS_PROTOCOLS], ['openai-speech', 'breeze-tts', 'mimo-chat', 'edge-tts'])
  const openai = ring({ id: 'openai-speech' })
  const edge = ring({ id: 'edge-tts' })
  assert.notEqual(ttsCacheKey(openai, { text: '同一句' }), ttsCacheKey(edge, { text: '同一句' }))
})

test('edge 环只吃 voice + speed：地址/凭据缺失不报错，走注入合成器', async () => {
  const calls = []
  const synth = async (voice, text, speed) => {
    calls.push({ voice, text, speed })
    return fakeMp3Bytes()
  }
  const bytes = await synthesizeRing(
    { id: 'edge-tts', baseUrl: '', apiKey: '', model: '', voice: 'zh-CN-YunxiNeural', speed: 1.2 },
    { text: '你好呀', speed: 1.5 },
    undefined,
    { edge: synth },
  )
  assert.equal(bytes.byteLength, FAKE_MP3.length)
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
    /音频过短/,
  )
  await synthesizeEdgeRing({ id: 'edge-tts', voice: 'alloy' }, { text: '喂' }, async () => new Uint8Array([1])).catch(() => {})
  assert.deepEqual(calls, [DEFAULT_EDGE_VOICE])
})

test('edge 链与主备链共用：edge 失败顺延 openai，全链失败逐环聚合', async () => {
  const calls = []
  const fetchImpl = fakeFetch(() => audioResponse(fakeMp3Bytes()))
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
  const synth = async (voice, text, speed, pitch) => { calls.push({ voice, text, speed, pitch }); return fakeMp3Bytes() }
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

  const openai = await ttsVoicesForRing(ring(), { fetchVoices: async () => { throw new Error('offline') } })
  assert.equal(openai.source, 'openai-static')
  assert.ok(openai.voices.some((v) => v.id === 'alloy'))

  const broken = await ttsVoicesForRing({ id: 'edge-tts' }, { edgeVoices: async () => { throw new Error('network down') } })
  assert.deepEqual(broken.voices, [{ id: DEFAULT_EDGE_VOICE, name: '晓晓（默认）' }])
  assert.match(broken.error, /network down/)
})

test('D152：BreezeBlue 音色目录拉 /v1/voices（xi-api-key），voice_id 映射成 id', async () => {
  const fetchVoices = fakeFetch((_url, options) => {
    assert.equal(options.headers['xi-api-key'], 'sk-test')
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ voices: [
        { voice_id: 'voc_1', name: '我的克隆', language_code: 'zh' },
        { voice_id: 'voc_2', name: '预置音色' },
      ] }),
      arrayBuffer: async () => new ArrayBuffer(0),
    }
  })
  const result = await ttsVoicesForRing(ring({ id: 'breeze-tts', baseUrl: 'https://api.breeze.blue/v1', voice: 'voc_1' }), { fetchVoices })
  assert.equal(result.source, 'breeze')
  assert.match(fetchVoices.calls[0].url, /\/v1\/voices\?page_size=100$/)
  assert.deepEqual(result.voices.map((v) => v.id), ['voc_1', 'voc_2'], '官方 voice_id 字段进下拉')
  assert.equal(result.voices[0].name, '我的克隆')

  const noKeyFetch = fakeFetch(() => { throw new Error('不应发请求') })
  const noKey = await ttsVoicesForRing(ring({ id: 'breeze-tts', apiKey: '', apiKeyEnv: '', voice: 'voc_1' }), { fetchVoices: noKeyFetch })
  assert.equal(noKeyFetch.calls.length, 0, '无 Key 不探测')
  assert.equal(noKey.source, 'fallback')
  assert.match(noKey.error, /需要 API Key/)
  assert.deepEqual(noKey.voices, [], 'D156：无 Key 不再伪造「当前音色 = ID」的目录项')

  const failed = await ttsVoicesForRing(ring({ id: 'breeze-tts' }), { fetchVoices: async () => { throw new Error('offline') } })
  assert.equal(failed.source, 'fallback')
  assert.match(failed.error, /读取失败/, '目录失败显式提示，不静默')
  assert.deepEqual(failed.voices, [], 'D156：目录失败不再把当前 voice_id 冒充正常音色')
})

test('D156：BreezeBlue 音色目录对超时/5xx 重试一次，4xx 直接降级', async () => {
  const flaky = fakeFetch((_url, _options, n) => {
    if (n === 1) throw new Error('offline')
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ voices: [{ voice_id: 'voc_ok', name: '正常音色' }] }),
      arrayBuffer: async () => new ArrayBuffer(0),
    }
  })
  const recovered = await ttsVoicesForRing(ring({ id: 'breeze-tts' }), { fetchVoices: flaky })
  assert.equal(flaky.calls.length, 2, '第一次失败后再试一次')
  assert.equal(recovered.source, 'breeze')
  assert.deepEqual(recovered.voices.map((v) => v.id), ['voc_ok'])

  const denied = fakeFetch(() => ({
    ok: false, status: 401, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0),
  }))
  const result = await ttsVoicesForRing(ring({ id: 'breeze-tts' }), { fetchVoices: denied })
  assert.equal(denied.calls.length, 5, '4xx 不重试同一候选，但会换鉴权/路径各试一次')
  assert.equal(result.source, 'fallback')
  assert.deepEqual(result.voices, [])
})

test('D183：Breeze 目录兼容 Bearer 鉴权与 items/data 响应形状', async () => {
  const mixed = fakeFetch((url, options) => {
    if (options.headers?.['xi-api-key'] !== undefined) {
      return { ok: false, status: 401, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    }
    assert.equal(String(options.headers?.authorization), 'Bearer sk-test')
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ items: [{ id: 'voc_x', name: '克隆 X' }, { voice_id: 'voc_y', display_name: '克隆 Y' }] }),
      arrayBuffer: async () => new ArrayBuffer(0),
    }
  })
  const result = await ttsVoicesForRing(ring({ id: 'breeze-tts', baseUrl: 'https://api.breeze.blue/v1', apiKey: 'sk-test' }), { fetchVoices: mixed })
  assert.equal(result.source, 'breeze')
  assert.deepEqual(result.voices.map((v) => v.id), ['voc_x', 'voc_y'], 'items/id 也能解析')
  assert.equal(result.voices[1].name, '克隆 Y')
})

test('D144/D145：音色目录——MiMo 预置 9 个（不探测无效端点）+ 兼容站远程音色合并，失败回退静态；试听环归一化', async () => {
  let mimoProbeCalls = 0
  const mimo = await ttsVoicesForRing(ring({ baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts', voice: '冰糖' }), {
    fetchVoices: async () => { mimoProbeCalls++; throw new Error('offline') },
  })
  assert.equal(mimo.source, 'mimo-static')
  assert.equal(mimo.voices.length, 9)
  assert.equal(mimoProbeCalls, 0, 'MiMo 官方无列目录端点，不发无效探测')
  assert.deepEqual(mimo.voices.map((v) => v.id), MIMO_TTS_VOICES.map((v) => v.id))

  const fetchVoices = fakeFetch((_url, _options, n) => {
    if (n === 1) return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ data: [
        { id: 'clone-1', displayName: '我的克隆音色', type: 'cloned' },
        { voice_id: 'voice-2', name: '音色二' },
      ] }),
      arrayBuffer: async () => new ArrayBuffer(0),
    }
  })
  const remote = await ttsVoicesForRing(ring(), { fetchVoices })
  assert.equal(remote.source, 'remote')
  assert.equal(fetchVoices.calls.length, 2, '/audio/voices 未实现 → 退 /voices')
  assert.ok(remote.voices.some((v) => v.id === 'clone-1' && v.name === '我的克隆音色'), '远程克隆音色进列表')
  assert.ok(remote.voices.some((v) => v.id === 'voice-2'), 'voice_id 字段兜住')

  const fallback = await ttsVoicesForRing(ring(), { fetchVoices: async () => { throw new Error('offline') } })
  assert.equal(fallback.source, 'openai-static')
  assert.ok(fallback.voices.some((v) => v.id === 'alloy'))

  const preview = normalizeTtsPreviewRing({ ring: ring({ voice: '' }), voice: 'clone-1', text: '试听' })
  assert.equal(preview.voice, 'clone-1', '试听 voice 覆盖环默认')
  assert.equal(preview.baseUrl, 'https://tts.example.com/v1')
  assert.equal(preview.pitch, 0)
  assert.equal(normalizeTtsPreviewRing({}), null, '缺 ring 拒绝')
})

/* ---------------------------------------------------------------- D145 MiMo 原生协议 */

const MIMO_SAMPLE = Buffer.from(`ID3-fake-mp3-sample-${'x'.repeat(200)}`).toString('base64')
const MIMO_AUDIO = Buffer.from(`ID3-fake-mp3-audio-${'x'.repeat(240)}`).toString('base64')

function mimoResponse(data = MIMO_AUDIO) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      choices: [{ finish_reason: 'stop', index: 0, message: { content: '', role: 'assistant', audio: { id: 'a1', data, expires_at: null, transcript: null } } }],
      model: 'mimo-v2.5-tts',
      object: 'chat.completion',
    }),
    arrayBuffer: async () => new ArrayBuffer(0),
  }
}

test('D145：MiMo /chat/completions 请求/响应形状；旧配置按地址自动改道（不用手改协议）', async () => {
  const fetchImpl = fakeFetch(() => mimoResponse())
  const bytes = await synthesizeRing(
    ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1/', model: 'mimo-v2.5-tts', voice: '冰糖' }),
    { text: '你好，鲸鱼娘。' },
    fetchImpl,
  )
  assert.deepEqual([...bytes], [...Buffer.from(MIMO_AUDIO, 'base64')], 'base64 解码成音频字节')
  const [call] = fetchImpl.calls
  assert.equal(call.url, 'https://api.xiaomimimo.com/v1/chat/completions', '官方原生端点，不是 /audio/speech')
  assert.equal(call.options.headers['api-key'], 'sk-test', '官方 api-key 头')
  assert.equal(call.options.headers.authorization, 'Bearer sk-test', '兼容 Bearer 头')
  const body = JSON.parse(call.options.body)
  assert.equal(body.model, 'mimo-v2.5-tts')
  assert.deepEqual(body.messages, [{ role: 'assistant', content: '你好，鲸鱼娘。' }])
  assert.deepEqual(body.audio, { format: 'mp3', voice: '冰糖' })

  const legacy = fakeFetch(() => mimoResponse())
  await synthesizeRing(
    ring({ id: 'openai-speech', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts', voice: 'mimo_default' }),
    { text: '旧配置试听' },
    legacy,
  )
  assert.match(legacy.calls[0].url, /\/chat\/completions$/, '存量 MiMo 环自动改道')
})

test('D145/D150：voiceclone 必须传样本 data URL；voicedesign 用 user 消息放音色描述', async () => {
  const cloneFetch = fakeFetch(() => mimoResponse())
  await assert.rejects(
    () => synthesizeRing(ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts-voiceclone', voice: '我的克隆音色' }), { text: 'x' }, cloneFetch),
    /mp3\/wav 样本的 data URL/,
    '音色 ID 不再被当成克隆样本',
  )
  assert.equal(cloneFetch.calls.length, 0, '缺样本不发请求')
  await synthesizeRing(
    ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts-voiceclone', voice: `data:audio/wav;base64,${MIMO_SAMPLE}` }),
    { text: '克隆音色试听' },
    cloneFetch,
  )
  const cloneBody = JSON.parse(cloneFetch.calls[0].options.body)
  assert.equal(cloneBody.audio.voice, `data:audio/wav;base64,${MIMO_SAMPLE}`, 'data URL 原样透传（官方 400: must be a data URL）')

  const designFetch = fakeFetch(() => mimoResponse())
  await synthesizeRing(
    ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts-voicedesign', voice: '温柔的女声' }),
    { text: '设计音色试听' },
    designFetch,
  )
  const designBody = JSON.parse(designFetch.calls[0].options.body)
  assert.deepEqual(designBody.messages, [
    { role: 'user', content: '温柔的女声' },
    { role: 'assistant', content: '设计音色试听' },
  ])
  assert.equal('voice' in designBody.audio, false, 'voicedesign 不支持 audio.voice')
})

test('D150：存量裸 base64 样本按文件头补 data URL（mp3/wav 都能识别）', async () => {
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.from('x'.repeat(200))]).toString('base64')
  const mp3 = MIMO_SAMPLE // ID3 开头
  for (const [sample, mime] of [[wav, 'audio/wav'], [mp3, 'audio/mpeg']]) {
    const fetchImpl = fakeFetch(() => mimoResponse())
    await synthesizeRing(
      ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts-voiceclone', voice: sample }),
      { text: '存量样本试听' },
      fetchImpl,
    )
    const body = JSON.parse(fetchImpl.calls[0].options.body)
    assert.equal(body.audio.voice, `data:${mime};base64,${sample}`, '裸 base64 自动补前缀')
  }
})

test('D145：MiMo 非 200 / 空 audio.data 显式报错（红线 7）', async () => {
  const badStatus = fakeFetch(() => ({ ok: false, status: 429, text: async () => 'rate limited', arrayBuffer: async () => new ArrayBuffer(0) }))
  await assert.rejects(
    () => synthesizeRing(ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts' }), { text: 'x' }, badStatus),
    /MiMo HTTP 429：rate limited/,
  )
  const empty = fakeFetch(() => mimoResponse(''))
  await assert.rejects(
    () => synthesizeRing(ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts' }), { text: 'x' }, empty),
    /choices\[0\]\.message\.audio\.data 为空/,
  )
})

/* ------------------------------------------------- D153 语速按协议落地 */

test('D153：BreezeBlue 语速写进 voice_settings.speed（1.0 省略）', async () => {
  const fetchImpl = fakeFetch(() => audioResponse())
  await synthesizeRing(ring({ id: 'breeze-tts', baseUrl: 'https://api.breeze.blue/v1', voice: 'voc_1' }), { text: 'x', speed: 1.25 }, fetchImpl)
  assert.deepEqual(JSON.parse(fetchImpl.calls[0].options.body).voice_settings, { speed: 1.25 }, '请求级语速')

  const ringFetch = fakeFetch(() => audioResponse())
  await synthesizeRing(ring({ id: 'breeze-tts', baseUrl: 'https://api.breeze.blue/v1', voice: 'voc_1', speed: 0.75 }), { text: 'x' }, ringFetch)
  assert.deepEqual(JSON.parse(ringFetch.calls[0].options.body).voice_settings, { speed: 0.75 }, '环默认语速也生效')

  const defaultFetch = fakeFetch(() => audioResponse())
  await synthesizeRing(ring({ id: 'breeze-tts', baseUrl: 'https://api.breeze.blue/v1', voice: 'voc_1' }), { text: 'x' }, defaultFetch)
  assert.equal('voice_settings' in JSON.parse(defaultFetch.calls[0].options.body), false, '1.0 是官方默认，不传多余字段')
})

test('D153：MiMo 语速走官方自然语言指令（user 消息），assistant 仍是合成文本', async () => {
  const fastFetch = fakeFetch(() => mimoResponse())
  await synthesizeRing(ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts', voice: '冰糖' }), { text: '今天天气不错', speed: 1.5 }, fastFetch)
  const fast = JSON.parse(fastFetch.calls[0].options.body)
  assert.equal(fast.messages.at(-1).role, 'assistant')
  assert.equal(fast.messages.at(-1).content, '今天天气不错', '目标文本不被指令污染')
  assert.equal(fast.messages[0].role, 'user')
  assert.match(fast.messages[0].content, /稍快|很快/, '快语速转成自然语言指令')
  assert.equal('speed' in fast.audio, false, '官方没有数字 speed 参数，不瞎传')

  const slowFetch = fakeFetch(() => mimoResponse())
  await synthesizeRing(ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts', voice: '冰糖', speed: 0.6 }), { text: 'x' }, slowFetch)
  assert.match(JSON.parse(slowFetch.calls[0].options.body).messages[0].content, /很慢/, '环默认慢语速也生效')

  const normalFetch = fakeFetch(() => mimoResponse())
  await synthesizeRing(ring({ id: 'mimo-chat', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts', voice: '冰糖' }), { text: 'x' }, normalFetch)
  assert.equal(JSON.parse(normalFetch.calls[0].options.body).messages.length, 1, '1.0 不加多余 user 消息')
})
