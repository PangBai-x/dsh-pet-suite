/**
 * dsh-pet-suite stt.ts 单测（M3.3，设计稿 §11.3 / D17 / D19）：
 * WAV 解包、openai-chat 形态适配器（单轮纯转写纪律）、qwen-chat 同形状分发、
 * whisper-transcriptions 备形态（multipart）、dashscope-multimodal、
 * 链式主备降级与全链失败显式报错、协议 id 归一化。
 * §17-23 探针实证（2026-11-23）：duet realtime_v2 无用户转写下行（协议形状不符
 * STT 用途）→ 链首落 openai-chat（D19 三次修订的主形态）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_AUDIO_BASE64_BYTES,
  MAX_STT_BYTES,
  STT_PROTOCOLS,
  canonicalSttProtocol,
  parseWavHeader,
  transcribeChatAudio,
  transcribeDashscopeMultimodal,
  transcribeWhisper,
  SttChain,
} from '../package/dist/stt.js'
import { normalizeConfig } from '../package/dist/config.js'
import { LocalStt, modelStatus } from '../package/dist/localstt.js'

/** 最小合法 WAV（RIFF 44 字节头 + 4 字节 PCM）。 */
function tinyWav(sampleRate = 16000) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(4, 40)
  return Buffer.concat([header, Buffer.from([1, 0, 2, 0])])
}

// ── WAV 解包 ────────────────────────────────────────────────────────────────

test('parseWavHeader：合法 16k 单声道 wav', () => {
  const info = parseWavHeader(new Uint8Array(tinyWav()))
  assert.ok(info)
  if (info) {
    assert.equal(info.sampleRate, 16000)
    assert.equal(info.channels, 1)
    assert.equal(info.bitsPerSample, 16)
    assert.equal(info.dataLength, 4)
  }
})

test('parseWavHeader：非 WAV / 截断返回 null', () => {
  assert.equal(parseWavHeader(new Uint8Array([1, 2, 3])), null)
  assert.equal(parseWavHeader(new Uint8Array(Buffer.from('RIFF####OOPS'))), null)
})

// ── openai-chat 形态 ────────────────────────────────────────────────────────

const RING = { id: 'openai-chat', baseUrl: 'https://api.xiaomimimo.com/v1', apiKey: 'sk-test', model: 'mimo-v2.5-asr' }

function fakeFetch(responseBody, status = 200, capture = {}) {
  return async (url, options) => {
    capture.url = String(url)
    capture.options = options
    capture.body = JSON.parse(options.body)
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => responseBody,
      text: async () => JSON.stringify(responseBody),
    }
  }
}

test('transcribeChatAudio：对齐 MiMo 官方文档（仅 input_audio + asr_options）+ 取正文', async () => {
  const capture = {}
  const fetchImpl = fakeFetch({ choices: [{ message: { content: ' 你好呀 ' } }] }, 200, capture)
  const audio = { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }
  const result = await transcribeChatAudio(RING, audio, fetchImpl)
  assert.equal(result.text, '你好呀') // 前后空白剥掉（单轮纯转写纪律：只要正文）
  assert.equal(capture.url, 'https://api.xiaomimimo.com/v1/chat/completions')
  assert.equal(capture.options.headers.Authorization, 'Bearer sk-test')
  assert.equal(capture.body.model, 'mimo-v2.5-asr')
  assert.equal(capture.body.messages.length, 1) // 单轮：一条 user 消息，无历史
  assert.equal(capture.body.messages[0].role, 'user')
  const content = capture.body.messages[0].content
  assert.equal(content.length, 1) // ASR 专用模型：只送音频，不送文字指令
  assert.equal(content[0].type, 'input_audio')
  assert.equal(content[0].input_audio.format, undefined) // 官方示例无 format 字段
  assert.ok(content[0].input_audio.data.startsWith('data:audio/wav;base64,'))
  assert.deepEqual(capture.body.asr_options, { language: 'auto' })
})

test('transcribeChatAudio：Base64 超过 10MB → 出网前显式拒绝', async () => {
  let called = false
  const fetchImpl = async () => {
    called = true
    throw new Error('不应被调用')
  }
  const bytes = new Uint8Array(MAX_AUDIO_BASE64_BYTES) // Base64 后 > 10MB
  await assert.rejects(
    () => transcribeChatAudio(RING, { bytes, format: 'wav', sampleRate: 16000 }, fetchImpl),
    /Base64 超过上限/,
  )
  assert.equal(called, false)
})

test('transcribeChatAudio：空回复 → 显式空文本', async () => {
  const fetchImpl = fakeFetch({ choices: [{ message: { content: '' } }] })
  const result = await transcribeChatAudio(RING, { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }, fetchImpl)
  assert.equal(result.text, '')
})

test('transcribeChatAudio：非 200 → 带状态码的显式错误', async () => {
  const fetchImpl = fakeFetch({ error: { message: 'bad key' } }, 401)
  await assert.rejects(
    () => transcribeChatAudio(RING, { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }, fetchImpl),
    /STT 401/,
  )
})

// ── 协议 id / 分发 ──────────────────────────────────────────────────────────

test('canonicalSttProtocol：旧 openai-chat-audio 归一化为 openai-chat，其余原样', () => {
  assert.equal(canonicalSttProtocol('openai-chat-audio'), 'openai-chat')
  assert.equal(canonicalSttProtocol(' openai-chat-audio '), 'openai-chat')
  assert.equal(canonicalSttProtocol('dashscope-multimodal'), 'dashscope-multimodal')
  assert.equal(canonicalSttProtocol(''), '')
  assert.equal(canonicalSttProtocol(undefined), '')
  // qwen-chat 已按用户口径删除（与 openai-chat 形状重复）；Qwen 兼容面用 openai-chat
  // 2026-11-26（D46）：本地 FunASR 进协议清单且排第一（链首首选），云端环做兜底
  assert.deepEqual([...STT_PROTOCOLS], ['funasr-local', 'openai-chat', 'dashscope-multimodal', 'whisper-transcriptions'])
  assert.equal(canonicalSttProtocol('qwen-chat'), 'qwen-chat') // 归一函数不臆造别名
})

test('SttChain：Qwen 兼容面用 openai-chat + compatible-mode 地址（不单列协议）', async () => {
  const capture = {}
  const fetchImpl = fakeFetch({ choices: [{ message: { content: '千问兼容面' } }] }, 200, capture)
  const chain = new SttChain(
    [
      {
        id: 'openai-chat',
        baseUrl: 'https://ws.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-qwen',
        model: 'qwen3-asr-flash',
      },
    ],
    fetchImpl,
  )
  const result = await chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 })
  assert.equal(result.text, '千问兼容面')
  assert.equal(capture.url, 'https://ws.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions')
  assert.equal(capture.body.messages[0].content[0].type, 'input_audio')
  assert.deepEqual(capture.body.asr_options, { language: 'auto' })
})

test('SttChain：已删除的 qwen-chat 显式报未知协议（不静默）', async () => {
  const chain = new SttChain([{ ...RING, id: 'qwen-chat' }], async () => {
    throw new Error('不应被调用')
  })
  await assert.rejects(
    () => chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }),
    /未知协议/,
  )
})

test('SttChain：旧 id openai-chat-audio 仍按 openai-chat 分发（存量配置不破）', async () => {
  const capture = {}
  const fetchImpl = fakeFetch({ choices: [{ message: { content: '旧配置' } }] }, 200, capture)
  const chain = new SttChain([{ ...RING, id: 'openai-chat-audio' }], fetchImpl)
  const result = await chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 })
  assert.equal(result.text, '旧配置')
  assert.ok(capture.url.endsWith('/chat/completions'))
})

// ── whisper-transcriptions 备形态 ───────────────────────────────────────────

test('transcribeWhisper：multipart 上传 + 取 text 字段', async () => {
  const capture = {}
  const fetchImpl = async (url, options) => {
    capture.url = String(url)
    capture.options = options
    capture.bodyText = options.body.toString('utf8')
    return { ok: true, status: 200, json: async () => ({ text: '转写结果' }) }
  }
  const result = await transcribeWhisper(
    { ...RING, id: 'whisper-transcriptions' },
    { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 },
    fetchImpl,
  )
  assert.equal(result.text, '转写结果')
  assert.ok(capture.url.endsWith('/audio/transcriptions'))
  assert.equal(capture.options.headers.Authorization, 'Bearer sk-test')
  assert.ok(String(capture.options.headers['content-type']).startsWith('multipart/form-data; boundary='))
  assert.ok(capture.bodyText.includes('name="file"'))
  assert.ok(capture.bodyText.includes('name="model"'))
})

// ── dashscope-multimodal（Qwen-Audio-3.0-ASR）────────────────────────────────

const QWEN_RING = {
  id: 'dashscope-multimodal',
  baseUrl: 'https://cn-beijing.maas.qianwenaiapi.com/api/v1',
  apiKey: 'sk-qwen',
  model: 'qwen-audio-3.0-asr-flash',
}

test('transcribeDashscopeMultimodal：DashScope 同步请求形状 + output.sentence.text', async () => {
  const capture = {}
  const fetchImpl = fakeFetch({ output: { sentence: { text: ' 千问转写 ' }, text: '千问转写' } }, 200, capture)
  const result = await transcribeDashscopeMultimodal(
    QWEN_RING,
    { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 },
    fetchImpl,
  )
  assert.equal(result.text, '千问转写')
  assert.equal(
    capture.url,
    'https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation',
  )
  assert.equal(capture.options.headers.Authorization, 'Bearer sk-qwen')
  assert.equal(capture.options.headers['X-DashScope-SSE'], 'disable')
  assert.equal(capture.body.model, 'qwen-audio-3.0-asr-flash')
  const block = capture.body.input.messages[0].content[0]
  assert.equal(block.type, 'input_audio')
  assert.ok(block.input_audio.data.startsWith('data:audio/wav;base64,'))
  assert.deepEqual(capture.body.parameters, { format: 'wav', sample_rate: '16000' })
})

test('transcribeDashscopeMultimodal：output.text 兜底 + 非 200 显式错误', async () => {
  const okFetch = fakeFetch({ output: { text: ' 兜底文本 ' } })
  const ok = await transcribeDashscopeMultimodal(
    QWEN_RING,
    { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 },
    okFetch,
  )
  assert.equal(ok.text, '兜底文本')
  await assert.rejects(
    () =>
      transcribeDashscopeMultimodal(
        QWEN_RING,
        { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 },
        fakeFetch({ error: { message: 'bad key' } }, 401),
      ),
    /STT 401（dashscope-multimodal）/,
  )
})

// ── 链式降级 ────────────────────────────────────────────────────────────────

test('SttChain：主环失败自动降级到备环', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (calls.length === 1) return { ok: false, status: 500, json: async () => ({}), text: async () => '{}' }
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '备环成功' } }] }), text: async () => '{}' }
  }
  const chain = new SttChain([
    { ...RING, baseUrl: 'https://primary.example/v1' },
    { ...RING, baseUrl: 'https://fallback.example/v1' },
  ], fetchImpl)
  const result = await chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 })
  assert.equal(result.text, '备环成功')
  assert.equal(calls.length, 2)
})

test('SttChain：主环失败 → dashscope-multimodal 备环成功', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (calls.length === 1) {
      return { ok: false, status: 500, json: async () => ({}), text: async () => '{}' }
    }
    return { ok: true, status: 200, json: async () => ({ output: { text: '千问备环成功' } }), text: async () => '{}' }
  }
  const chain = new SttChain([RING, QWEN_RING], fetchImpl)
  const result = await chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 })
  assert.equal(result.text, '千问备环成功')
  assert.equal(calls.length, 2)
  assert.ok(calls[1].includes('/services/aigc/multimodal-generation/generation'))
})

test('SttChain：全链失败 → 聚合显式错误', async () => {
  const fetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '{}' })
  const chain = new SttChain([RING, { ...RING, baseUrl: 'https://b.example/v1' }], fetchImpl)
  await assert.rejects(
    () => chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }),
    /STT 全链失败/,
  )
})

test('SttChain：空链 → 显式配置错误', async () => {
  const chain = new SttChain([], async () => { throw new Error('不应被调用') })
  await assert.rejects(() => chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }), /STT 未配置/)
})

// ── 配置面 ──────────────────────────────────────────────────────────────────

test('normalizeConfig：sttChain 新形状（对象环）+ 旧 id 归一 + 旧形状（字符串环）容忍', () => {
  const modern = normalizeConfig({ sttChain: [{ id: 'openai-chat', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }] })
  assert.equal(modern.sttChain.length, 1)
  assert.equal(modern.sttChain[0].id, 'openai-chat')
  const aliased = normalizeConfig({ sttChain: [{ id: 'openai-chat-audio', baseUrl: 'https://x/v1' }] })
  assert.equal(aliased.sttChain[0].id, 'openai-chat') // 存量配置归一，不破
  const legacy = normalizeConfig({ sttChain: ['duet', 'openai-compat'] })
  assert.equal(legacy.sttChain.length, 0) // 旧形状当未配置处理（无可用环参数）→ 空环列表
})

test('normalizeConfig：volatile 字段（{ get() } 引用）也能解包（设置页热更新路径）', () => {
  const cfg = normalizeConfig({
    workspacePath: { get: () => '/w' },
    sttChain: { get: () => [{ id: 'qwen-chat', baseUrl: 'https://x/v1', model: 'qwen3-asr-flash' }] },
    localToken: { get: () => 't' },
  })
  assert.equal(cfg.workspacePath, '/w')
  assert.equal(cfg.localToken, 't')
  assert.equal(cfg.sttChain.length, 1)
  assert.equal(cfg.sttChain[0].id, 'qwen-chat')
})

test('MAX_STT_BYTES 上限合理（60s 16k wav ≈ 1.9MB，上限 ≥ 其 2 倍）', () => {
  assert.ok(MAX_STT_BYTES >= 4 * 1024 * 1024)
  assert.ok(MAX_STT_BYTES <= 16 * 1024 * 1024)
})

test('ringApiKey：明文优先，否则读 apiKeyEnv（凭据走 DSH 凭据层）', async () => {
  const { ringApiKey } = await import('../package/dist/stt.js')
  assert.equal(ringApiKey({ id: 'x', baseUrl: '', model: '', apiKey: 'sk-plain' }, { XIAOMI_API_KEY: 'sk-env' }), 'sk-plain')
  assert.equal(ringApiKey({ id: 'x', baseUrl: '', model: '', apiKey: '', apiKeyEnv: 'XIAOMI_API_KEY' }, { XIAOMI_API_KEY: 'sk-env' }), 'sk-env')
  assert.equal(ringApiKey({ id: 'x', baseUrl: '', model: '', apiKey: '', apiKeyEnv: 'MISSING' }, {}), '')
  assert.equal(ringApiKey({ id: 'x', baseUrl: '', model: '', apiKey: '' }, {}), '')
})

test('transcribeChatAudio：apiKeyEnv 生效（Authorization 从环境变量取）', async () => {
  const capture = {}
  const fetchImpl = fakeFetch({ choices: [{ message: { content: '好' } }] }, 200, capture)
  const ring = { ...RING, apiKey: '', apiKeyEnv: 'XIAOMI_API_KEY' }
  const prev = process.env.XIAOMI_API_KEY
  process.env.XIAOMI_API_KEY = 'sk-from-env'
  try {
    await transcribeChatAudio(ring, { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }, fetchImpl)
  } finally {
    if (prev === undefined) delete process.env.XIAOMI_API_KEY
    else process.env.XIAOMI_API_KEY = prev
  }
  assert.equal(capture.options.headers.Authorization, 'Bearer sk-from-env')
})

test('ringApiKey：apiKeyEnv 未导出到进程环境时回退读 DSH 凭据文件（refs: 段）', async () => {
  const { ringApiKey } = await import('../package/dist/stt.js')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-stt-creds-'))
  fs.writeFileSync(path.join(dir, '.credentials.yaml'), [
    'version: 1',
    'records:',
    '  some-account/default:',
    '    kind: token',
    'refs:',
    '  XIAOMI_API_KEY: sk-from-disk',
    '',
  ].join('\n'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    assert.equal(ringApiKey({ id: 'x', baseUrl: '', model: '', apiKey: '', apiKeyEnv: 'XIAOMI_API_KEY' }, {}), 'sk-from-disk')
    assert.equal(ringApiKey({ id: 'x', baseUrl: '', model: '', apiKey: '', apiKeyEnv: 'NOT_IN_FILE' }, {}), '')
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


// ── D46 本地 FunASR 环（2026-11-26） ────────────────────────────────────────

test('LocalStt：语言映射（zh/en/ja/ko/yue 透传，其余 auto）与 16k 校验', async () => {
  const calls = []
  const waves = []
  const fakeSherpa = {
    OfflineRecognizer: {
      createAsync: async (config) => {
        calls.push(config)
        return {
          createStream: () => ({ acceptWaveform: (w) => waves.push(w) }),
          decodeAsync: async () => ({ text: ' 你好 ' }),
        }
      },
    },
  }
  const local = new LocalStt({ dir: () => '/models', load: () => fakeSherpa, installed: () => true })
  const pcm = new Int16Array([0, 1, -1, 2])
  assert.deepEqual(await local.transcribePcm(pcm, 16000, 'zh'), { text: '你好' })
  assert.equal(calls[0].modelConfig.senseVoice.language, 'zh')
  assert.equal(calls[0].modelConfig.numThreads, 2)
  // 路径由 path.join 拼（Windows 上是反斜杠），只断言文件名
  assert.match(calls[0].modelConfig.senseVoice.model, /model\.int8\.onnx$/)
  assert.match(calls[0].modelConfig.tokens, /tokens\.txt$/)
  assert.equal(calls[0].featConfig.sampleRate, 16000)
  // 未在 SenseVoice 语言表里的 → auto（不让模型因未知代码报错）
  await local.transcribePcm(pcm, 16000, 'fr')
  assert.equal(calls[1].modelConfig.senseVoice.language, 'auto')
  // 语言没变 = 复用识别器（不重复载入 239MB 模型）
  await local.transcribePcm(pcm, 16000, 'fr')
  assert.equal(calls.length, 2)
  await assert.rejects(() => local.transcribePcm(pcm, 44100, 'zh'), /16kHz/)
})

test('LocalStt：模型未装 → 显式报错（链据此降级，不静默）', async () => {
  const local = new LocalStt({ dir: () => '/models', load: () => ({ OfflineRecognizer: { createAsync: async () => { throw new Error('不应载入') } } }), installed: () => false })
  await assert.rejects(() => local.transcribePcm(new Int16Array(4), 16000, 'zh'), /未安装/)
})

test('SttChain：本地环在链首 → 本地命中时不走网络', async () => {
  let fetched = 0
  const local = new LocalStt({
    dir: () => '/models',
    installed: () => true,
    load: () => ({
      OfflineRecognizer: {
        createAsync: async () => ({
          createStream: () => ({ acceptWaveform: () => {} }),
          decodeAsync: async () => ({ text: '本地识别' }),
        }),
      },
    }),
  })
  const chain = new SttChain(
    [
      { id: 'funasr-local', baseUrl: '', apiKey: '', model: '', language: 'zh' },
      { ...RING, id: 'openai-chat' },
    ],
    async () => { fetched += 1; throw new Error('不应走网络') },
    local,
  )
  const result = await chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 })
  assert.equal(result.text, '本地识别')
  assert.equal(fetched, 0)
})

test('SttChain：本地环失败 → 降级到云端环（兜底语义）', async () => {
  const local = new LocalStt({ installed: () => false, dir: () => '/models' })
  const fetchImpl = fakeFetch({ choices: [{ message: { content: '云端兜底' } }] }, 200, {})
  const chain = new SttChain(
    [{ id: 'funasr-local', baseUrl: '', apiKey: '', model: '' }, { ...RING, id: 'openai-chat' }],
    fetchImpl,
    local,
  )
  const result = await chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 })
  assert.equal(result.text, '云端兜底')
})

test('SttChain：全链失败时把本地环原因也聚合进错误（红线 7）', async () => {
  const local = new LocalStt({ installed: () => false, dir: () => '/models' })
  const chain = new SttChain(
    [{ id: 'funasr-local', baseUrl: '', apiKey: '', model: '' }],
    async () => { throw new Error('网络断了') },
    local,
  )
  await assert.rejects(
    () => chain.transcribe({ bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }),
    /STT 全链失败.*未安装/,
  )
})
