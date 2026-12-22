/**
 * dsh-pet-suite tts.ts 单测（M4 / D53；2026-12-21 改为单音色 + 同环重试）：
 * 协议请求形状（openai-speech / breeze-tts / mimo-chat）、选环（只认一环）、
 * 单次请求的时限与错误分类、缓存键（只随影响音频的参数变，且与旧键保持一致）、
 * 配置归一化（volatile 引用、非法值、存量 edge 环）。
 * 服务层（重试 / 冷却 / 档绑定 / 留痕）见 tts-slot.test.mjs。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import {
  MAX_TTS_CHARS,
  TTS_FIRST_ATTEMPT_TIMEOUT_MS,
  TTS_PROTOCOLS,
  TTS_RETRY_TIMEOUT_MS,
  TtsRingError,
  planTtsRing,
  ttsRetryable,
  ttsVoicesForRing,
  normalizeTtsPreviewRing,
  MIMO_TTS_VOICES,
  cleanTtsSpeed,
  cleanTtsText,
  normalizeTtsConfig,
  speechText,
  stripSpeechActions,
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

test('单次请求带这一次尝试的时限：撞满 = 超时错误（可重试），网络断开同样是环错误', async () => {
  // 挂住不回：直到 signal 被掐断才失败（模拟供应商卡死）
  const hanging = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const error = new Error('This operation was aborted')
      error.name = 'AbortError'
      reject(error)
    })
  })
  const timedOut = await synthesizeRing(ring(), { text: 'x' }, hanging, { timeoutMs: 30 }).catch((error) => error)
  assert.ok(timedOut instanceof TtsRingError, '超时包成环错误')
  assert.match(timedOut.message, /超时（0 秒内没有返回音频）/, '时限写进原因')
  assert.equal(ttsRetryable(timedOut), true)

  const dropped = fakeFetch(() => { throw new Error('ECONNRESET') })
  const reset = await synthesizeRing(ring(), { text: 'x' }, dropped).catch((error) => error)
  assert.ok(reset instanceof TtsRingError)
  assert.match(reset.message, /请求失败：ECONNRESET/)
  assert.equal(ttsRetryable(reset), true)

  // 缺省时限 = 首次尝试的时限（试听走这条）
  const normal = fakeFetch(() => audioResponse())
  await synthesizeRing(ring(), { text: 'x' }, normal)
  assert.ok(normal.calls[0].options.signal, '请求带 AbortSignal')
})

test('错误分类：4xx 配置错不重试，429 / 408 / 5xx / 无状态的网络错重试', () => {
  assert.equal(ttsRetryable(new TtsRingError('HTTP 401', 401)), false)
  assert.equal(ttsRetryable(new TtsRingError('HTTP 400', 400)), false)
  assert.equal(ttsRetryable(new TtsRingError('HTTP 429', 429)), true)
  assert.equal(ttsRetryable(new TtsRingError('HTTP 408', 408)), true)
  assert.equal(ttsRetryable(new TtsRingError('HTTP 503', 503)), true)
  assert.equal(ttsRetryable(new TtsRingError('超时')), true)
  assert.equal(ttsRetryable(new Error('返回的音频过短')), true, '音频不合格值得再要一次')
  assert.equal(ttsRetryable(new TtsRingError('缺少凭据', undefined, false)), false)
})

test('缺地址 / 凭据 / 音色 / 空文本是配置错：显式报错且不重试', async () => {
  const attempt = (patch, text) => synthesizeRing(ring(patch), { text }, fakeFetch(() => audioResponse())).catch((error) => error)
  const cases = [
    [{ baseUrl: '' }, 'x', /未配置 API 地址/],
    [{ apiKey: '', apiKeyEnv: '' }, 'x', /缺少凭据/],
    [{ id: 'breeze-tts', voice: '' }, 'x', /BreezeBlue 需要音色 ID/],
    [{}, '   ', /合成文本为空/],
  ]
  for (const [patch, text, pattern] of cases) {
    const error = await attempt(patch, text)
    assert.ok(error instanceof TtsRingError, `${pattern} 应是环错误`)
    assert.match(error.message, pattern)
    assert.equal(ttsRetryable(error), false, `${pattern}：重试也是同一个答案`)
  }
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

test('缓存键与 0.2.3 一致：音调字段退役后存量缓存不作废（键位留了常量占位）', () => {
  // 0.2.3 的键材料（音调 0 = "+0Hz"）。这里按旧公式独立重算，不依赖被测代码。
  const legacyKey = (r, text) => createHash('sha256')
    .update(['per-ring', r.id, r.baseUrl, r.model, r.voice, '1', '+0Hz', text].join('\u0000'), 'utf8')
    .digest('hex')
    .slice(0, 32)
  const openai = ring()
  assert.equal(ttsCacheKey(openai, { text: '存量缓存。' }), legacyKey(openai, '存量缓存。'))
  const breeze = ring({ id: 'breeze-tts', baseUrl: 'https://api.breeze.blue/v1', model: 'breeze-tts-2', voice: 'voc_test1234567' })
  assert.equal(ttsCacheKey(breeze, { text: '存量缓存。' }), legacyKey(breeze, '存量缓存。'))
})

test('文本清洗与语速钳制', () => {
  assert.equal(cleanTtsText('  a\n\n b  '), 'a b')
  assert.equal(cleanTtsText('x'.repeat(MAX_TTS_CHARS + 50)).length, MAX_TTS_CHARS)
  assert.equal(cleanTtsSpeed(0.1), 0.5)
  assert.equal(cleanTtsSpeed(9), 2)
  assert.equal(cleanTtsSpeed('abc'), 1)
  assert.equal(cleanTtsSpeed(1.234), 1.23)
})

/* ------------------------------------------------- 朗读前去括号舞台指示（2026-12-21） */

test('stripSpeechActions：括号里的动作 / 神态不念，只留说出口的话', () => {
  assert.equal(
    stripSpeechActions('没有，那是系统自动加载的……你眼花了吧（尾巴僵直）。'),
    '没有，那是系统自动加载的……你眼花了吧。',
    '用户给的样例：只删（尾巴僵直）',
  )
  assert.equal(
    stripSpeechActions('哼……也不是不想啦（尾巴尖偷偷摆了一下），先说好。'),
    '哼……也不是不想啦，先说好。',
    '句中括号删掉后前后直接相接，不留空格',
  )
  assert.equal(stripSpeechActions('Hello (waving) world'), 'Hello world', 'ASCII 括号同口径；后面接英文单词时留一个空格')
  assert.equal(stripSpeechActions('Hello(waving) world'), 'Hello world', '括号前没有空格也不粘词')
  assert.equal(stripSpeechActions('你眼花了吧\n（尾巴僵直）。'), '你眼花了吧。', '括号可以跨行；行首换行跟着一起消失')
  assert.equal(stripSpeechActions('你眼花了吧(尾巴僵直）。'), '你眼花了吧。', '全角半角混配的括号也认')
  assert.equal(stripSpeechActions('她顿了顿（其实没有（真的））再看'), '她顿了顿再看', '嵌套由内向外逐层剥')
  assert.equal(stripSpeechActions('（尾巴卷起来）（鼓腮帮子）'), '', '整句都是动作 = 没话可念')
  assert.equal(
    stripSpeechActions('你、你说什么呢（尾巴卷起来夹住自己'),
    '你、你说什么呢（尾巴卷起来夹住自己',
    '不配对的括号原样保留，不替模型补全',
  )
  assert.equal(
    stripSpeechActions('【重点】这不是括号，照念。你眼花了吧（尾巴僵直）。'),
    '【重点】这不是括号，照念。你眼花了吧。',
    '方头括号【】常用来写小标题，不是舞台指示，不动',
  )
  assert.equal(stripSpeechActions('没有括号的一句话。'), '没有括号的一句话。')
  assert.equal(stripSpeechActions(''), '')
  assert.equal(stripSpeechActions(null), '')
})

test('stripSpeechActions：固定向量（与 client/speech-text.mjs 逐字一致）', () => {
  // 与 test/speech-text.test.mjs 的 ACTION_STRIP_VECTORS 同一组：客户端先剥再切段、
  // 服务端再兜一层，两头算出的文本必须相同，同一句话才共用同一份缓存。
  const vectors = [
    ['没有，那是系统自动加载的……你眼花了吧（尾巴僵直）。', '没有，那是系统自动加载的……你眼花了吧。'],
    ['哼……也不是不想啦（尾巴尖偷偷摆了一下），先说好。', '哼……也不是不想啦，先说好。'],
    ['Hello (waving) world', 'Hello world'],
    ['你眼花了吧\n（尾巴僵直）。', '你眼花了吧。'],
    ['她顿了顿（其实没有（真的））再看', '她顿了顿再看'],
    ['（尾巴卷起来）（鼓腮帮子）', ''],
    ['你、你说什么呢（尾巴卷起来夹住自己', '你、你说什么呢（尾巴卷起来夹住自己'],
    ['【重点】这不是括号，照念。', '【重点】这不是括号，照念。'],
  ]
  for (const [input, expected] of vectors) {
    assert.equal(stripSpeechActions(input), expected, `输入：${JSON.stringify(input)}`)
  }
})

test('speechText：无括号文本与 cleanTtsText 逐字相同（存量缓存键不失效）', () => {
  assert.equal(speechText('  a\n\n b  '), cleanTtsText('  a\n\n b  '))
  const long = 'x'.repeat(MAX_TTS_CHARS + 50)
  assert.equal(speechText(long), cleanTtsText(long), '截断上限照旧 600')
  assert.equal(speechText('你眼花了吧（尾巴僵直）。'), '你眼花了吧。')
})

test('speechText：整句都是括号 = 空串（没有可念的话，调用方只出文字）', () => {
  assert.equal(speechText('（尾巴僵直）'), '')
  assert.equal(speechText('（尾巴卷起来）\n（鼓腮帮子）'), '')
  assert.equal(speechText('   '), '', '本来就空 = 空（与原行为一致）')
  assert.equal(speechText('（尾巴卷起来）你眼花了吧。'), '你眼花了吧。', '剥完还有话 = 只留话')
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

/* ---------------------------------------------------------------- 选环：只认一环（2026-12-21） */

test('planTtsRing 未绑档：合成链首；第二个供应商与存量 Edge 环都不参与', () => {
  const rings = [
    ring({ voice: 'alloy' }),
    ring({ baseUrl: 'https://b.example/v1', channelId: 'b-main', voice: 'b-voice' }),
    ring({ id: 'edge-tts', voice: 'legacy-edge' }),
  ]
  const r = planTtsRing(rings, undefined, undefined)
  assert.equal(r.ring.voice, 'alloy', '链首自己的音色')
  assert.equal(r.warn, undefined)
  const overridden = planTtsRing(rings, undefined, 'req-voice')
  assert.equal(overridden.ring.voice, 'req-voice', '没带档的直接请求可以指定音色')
  assert.equal(overridden.ring.baseUrl, 'https://tts.example.com/v1', '还是链首那一环')
})

test('planTtsRing 已绑档：档绑定的渠道 + 第一个音色；绑定音色为空用该环自己的音色', () => {
  const rings = [
    ring({ channelId: 'a', voice: 'a-default' }),
    ring({ channelId: 'b', voice: 'b-default' }),
    ring({ voice: 'proto-default' }),
  ]
  const bound = planTtsRing(rings, { channelId: 'b', voiceIds: ['b-slot', '多余'] }, undefined)
  assert.equal(bound.ring.channelId, 'b')
  assert.equal(bound.ring.voice, 'b-slot', '只认第一个音色')
  const byProtocol = planTtsRing(rings, { channelId: 'openai-speech', voiceIds: [] }, 'req-voice')
  assert.equal(byProtocol.ring.voice, 'proto-default', '环没给 channelId 时按协议 id 匹配；音色留空用该环自己的，req.voice 不越过档的配置')
})

test('planTtsRing：绑定的渠道已不在合成链里 → 不给环并说明原因；全空链同理', () => {
  const rings = [ring({ channelId: 'a', voice: 'a-default' })]
  const ghost = planTtsRing(rings, { channelId: 'ghost', voiceIds: ['v'] }, undefined)
  assert.equal(ghost.ring, undefined, '不悄悄改用链首')
  assert.match(ghost.warn, /档绑定的 TTS 渠道「ghost」不在合成链里/)
  assert.deepEqual(planTtsRing([ring({ id: 'edge-tts' })], undefined, undefined), {}, '只剩存量 Edge 环 = 没有供应商')
})

test('ttsChannelLabel：渠道 id · 模型 · 主机（admin 下拉数据源）', () => {
  assert.equal(ttsChannelLabel(ring({ channelId: 'mimo-main' }), 0), 'mimo-main · tts-1 · tts.example.com')
  assert.equal(ttsChannelLabel(ring(), 0), 'openai-speech · tts-1 · tts.example.com', 'channelId 空 = 协议 id')
  assert.equal(ttsChannelLabel({ id: '', baseUrl: 'not-a-url', model: '' }, 2), '环3 · 默认模型 · not-a-url', '解析失败也给出可读标签')
})

/* ---------------------------------------------------------------- 协议清单与配置归一化 */

test('协议清单没有 edge-tts（2026-12-21 删除）；缓存键仍区分协议', () => {
  assert.deepEqual([...TTS_PROTOCOLS], ['openai-speech', 'breeze-tts', 'mimo-chat'])
  const openai = ring({ id: 'openai-speech' })
  const breeze = ring({ id: 'breeze-tts', baseUrl: 'https://api.breeze.blue/v1', model: 'breeze-tts-2' })
  assert.notEqual(ttsCacheKey(openai, { text: '同一句' }), ttsCacheKey(breeze, { text: '同一句' }))
})

test('归一化：存量 edge 环读入即弃；未知协议归一为 openai-speech；音调字段不再产出', () => {
  const cfg = normalizeTtsConfig({
    ttsChain: [
      { id: 'edge-tts', voice: 'zh-CN-XiaoxiaoNeural' },
      { id: 'weird-proto', baseUrl: 'https://a.example' },
      { ...ring(), name: '主合成', pitch: 30 },
    ],
  })
  assert.deepEqual(cfg.ttsChain.map((r) => r.id), ['openai-speech', 'openai-speech'], 'edge 环丢弃；未知协议不当 edge 用')
  assert.equal(cfg.ttsChain[1].name, '主合成')
  assert.equal('pitch' in cfg.ttsChain[1], false, '音调只在 Edge 生效，随 Edge 一起退役')
})

test('D130：音色列表——openai 兼容环探测失败回内置名单；不再有 edge 实时目录', async () => {
  const openai = await ttsVoicesForRing(ring(), { fetchVoices: async () => { throw new Error('offline') } })
  assert.equal(openai.source, 'openai-static')
  assert.ok(openai.voices.some((v) => v.id === 'alloy'))

  // 存量 edge 环即使漏进来也不当 Edge 处理：按地址/凭据走通用探测（没 Key = 静态名单）
  const legacy = await ttsVoicesForRing({ id: 'edge-tts', baseUrl: '', voice: 'zh-CN-XiaoxiaoNeural' }, { fetchVoices: async () => { throw new Error('不应发请求') } })
  assert.equal(legacy.source, 'openai-static')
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
  assert.equal('pitch' in preview, false, '音调随 Edge 退役')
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
