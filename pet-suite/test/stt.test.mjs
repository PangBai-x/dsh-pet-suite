/**
 * dsh-pet-suite stt.ts 单测（M3.3，设计稿 §11.3 / D17 / D19）：
 * WAV 解包、openai-chat-audio 形态适配器（单轮纯转写纪律）、whisper-transcriptions
 * 备形态（multipart）、链式主备降级与全链失败显式报错。
 * §17-23 探针实证（2026-11-23）：duet realtime_v2 无用户转写下行（协议形状不符
 * STT 用途）→ 链首落 openai-chat-audio（D19 三次修订的主形态）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_STT_BYTES,
  parseWavHeader,
  transcribeChatAudio,
  transcribeWhisper,
  SttChain,
} from '../package/dist/stt.js'
import { normalizeConfig } from '../package/dist/config.js'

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

// ── openai-chat-audio 形态 ──────────────────────────────────────────────────

const RING = { id: 'openai-chat-audio', baseUrl: 'https://api.xiaomimimo.com/v1', apiKey: 'sk-test', model: 'mimo-v2.6-asr' }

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

test('transcribeChatAudio：请求形状 + 取 choices[0].message.content', async () => {
  const capture = {}
  const fetchImpl = fakeFetch({ choices: [{ message: { content: ' 你好呀 ' } }] }, 200, capture)
  const audio = { bytes: new Uint8Array(tinyWav()), format: 'wav', sampleRate: 16000 }
  const result = await transcribeChatAudio(RING, audio, fetchImpl)
  assert.equal(result.text, '你好呀') // 前后空白剥掉（单轮纯转写纪律：只要正文）
  assert.equal(capture.url, 'https://api.xiaomimimo.com/v1/chat/completions')
  assert.equal(capture.options.headers.Authorization, 'Bearer sk-test')
  assert.equal(capture.body.messages.length, 1) // 单轮：一条 user 消息，无历史
  assert.equal(capture.body.messages[0].role, 'user')
  const block = capture.body.messages[0].content.find((b) => b.type === 'input_audio')
  assert.equal(block.input_audio.format, 'wav')
  assert.ok(block.input_audio.data.startsWith('data:audio/wav;base64,'))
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

test('normalizeConfig：sttChain 新形状（对象环）+ 旧形状（字符串环）容忍', () => {
  const modern = normalizeConfig({ sttChain: [{ id: 'openai-chat-audio', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }] })
  assert.equal(modern.sttChain.length, 1)
  assert.equal(modern.sttChain[0].id, 'openai-chat-audio')
  const legacy = normalizeConfig({ sttChain: ['duet', 'openai-compat'] })
  assert.equal(legacy.sttChain.length, 0) // 旧形状当未配置处理（无可用环参数）→ 空环列表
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
