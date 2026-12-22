/**
 * POST /pet/v1/sessions/{id}/voice 路由级测试（2026-12-19）：
 * 没录到语音的「截图并发送」只发截图——audio 可省，只要 screenshot 非空；跳过 STT 与
 * 档的 STT 闸门/计次，prompt 用中性占位文本 + 附件引用块（视觉模型）。
 * audio 存在时行为不变：空体 400、无 STT 配置 503；无 audio 无 screenshot 仍 400。
 * 不出网：sessionController.prompt / 附件存储 / chat 订阅全部用替身。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { registerApi } from '../package/dist/api.js'
import { normalizeConfig } from '../package/dist/config.js'
import { MemoryStore } from '../package/dist/memory.js'
import { SlotManager } from '../package/dist/slots.js'
import { PetStore } from '../package/dist/store.js'

const T0 = new Date(2026, 11, 13, 10, 0, 0).getTime()
const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)])

function makeApi({ sttChain = [], sttGateAllowed = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-voice-route-'))
  const store = new PetStore(T0, dir)
  const card = { id: 'c', name: '卡', personaPrompt: '你是鲸鱼娘', version: 1, createdAt: T0, updatedAt: T0 }
  store.mutate((d) => {
    d.cards.c = card
    d.slots.default = { id: 'default', name: 'default', mainCardId: 'c', capabilities: {}, createdAt: T0 }
    d.bindings['pet-ai'] = { slotId: 'default', cardId: 'c' }
    d.sessionMap['pet-ai|default'] = { sessionId: 'sess-pet', createdAt: T0, cardId: 'c' }
  })
  const prompts = []
  const gates = []
  const commits = []
  const saved = []
  const errors = []
  let handler
  const ctx = {
    webServer: {
      register: (route) => { handler = route.handler; return () => {} },
      getOrigin: () => '',
    },
    effect: (fn) => fn(),
    logger: { info: () => {}, warn: () => {}, error: (message) => errors.push(String(message)) },
    sessionQuery: { listSessions: async () => [], readSurface: async () => ({ events: [] }) },
    get: (name) => (name === 'attachments' ? {
      saveImage: async ({ data, mediaType, name }) => {
        saved.push({ bytes: data.length, mediaType, name })
        return { attachmentId: 'att-1', mediaType, bytes: data.length, width: 1, height: 1, name }
      },
    } : undefined),
    sessionController: {
      prompt: async (request) => { prompts.push(request); return { ok: true } },
      selectModel: async () => ({ ok: true }),
    },
  }
  const dispose = registerApi(ctx, {
    store,
    memory: new MemoryStore(join(dir, 'mem')),
    sessions: { resolve: async () => ({ sessionId: 'sess-pet' }) },
    slots: new SlotManager(store, { now: () => T0, audit: () => {} }),
    chat: {
      hasSeen: () => false,
      markSeen: () => {},
      subscribe: () => ({
        dispose: () => {},
        attach: (res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.end()
        },
      }),
    },
    config: () => normalizeConfig({ sttChain }),
    revision: () => 0,
    clientEntry: () => undefined,
    sttGate: (slotId) => { gates.push(slotId); return { allowed: sttGateAllowed, reason: '档未开放语音识别' } },
    sttCommit: (slotId) => commits.push(slotId),
  })
  const call = (method, url, body) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = {
      method,
      url,
      headers: payload ? { 'content-length': String(payload.length) } : {},
      async *[Symbol.asyncIterator]() { if (payload) yield payload },
    }
    const res = {
      req,
      status: 0,
      writeHead(status) { this.status = status },
      end(data) {
        const text = data ?? ''
        resolve({ status: res.status, body: text ? JSON.parse(text) : null })
      },
      destroy() { reject(new Error('响应被中断（handler 在已发头之后失败）')) },
    }
    handler(req, res)
  })
  return {
    call, prompts, gates, commits, saved, errors,
    cleanup: () => { dispose(); rmSync(dir, { recursive: true, force: true }) },
  }
}

const VOICE_URL = '/pet/v1/sessions/sess-pet/voice'
const PNG_B64 = PNG_BYTES.toString('base64')

test('/voice 纯截图（无 audio）：跳过 STT 与闸门/计次，占位文本 + 附件走视觉路由', async (t) => {
  const api = makeApi({ sttChain: [] })
  t.after(api.cleanup)
  const res = await api.call('POST', VOICE_URL, { screenshot: PNG_B64, client_msg_id: 'm-shot' })
  assert.equal(res.status, 200)
  assert.deepEqual(api.gates, [], '无音频不查 STT 频次闸门')
  assert.deepEqual(api.commits, [], '无音频不 commit STT 频次')
  assert.equal(api.saved.length, 1, '截图存为附件')
  assert.equal(api.prompts.length, 1)
  const content = api.prompts[0].content
  assert.equal(content[0].type, 'text')
  assert.equal(content[0].text, '请看这张截图。', '中性占位文本（同 QQ 纯图口径）')
  assert.equal(content[1].type, 'image')
  assert.equal(content[1].attachment.attachmentId, 'att-1')
})

test('/voice 纯截图：STT 闸门关闭也放行（不走 STT 不受档的 STT 开关限制）', async (t) => {
  const api = makeApi({ sttChain: [], sttGateAllowed: false })
  t.after(api.cleanup)
  const res = await api.call('POST', VOICE_URL, { screenshot: PNG_B64 })
  assert.equal(res.status, 200)
  assert.equal(api.prompts.length, 1)
})

test('/voice 既无 audio 又无 screenshot：400 invalid-audio，不出网', async (t) => {
  const api = makeApi()
  t.after(api.cleanup)
  for (const body of [{}, { audio: '', screenshot: '' }, { audio: null }]) {
    const res = await api.call('POST', VOICE_URL, body)
    assert.equal(res.status, 400)
    assert.equal(res.body.error.code, 'invalid-audio')
  }
  assert.deepEqual(api.prompts, [])
  assert.deepEqual(api.saved, [])
})

test('/voice 带 audio 但 STT 未配置：503 stt-unavailable（行为不变）', async (t) => {
  const api = makeApi({ sttChain: [] })
  t.after(api.cleanup)
  const wav = Buffer.alloc(44)
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(36, 4)
  wav.write('WAVE', 8, 'ascii')
  wav.write('fmt ', 12, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(0, 40)
  const res = await api.call('POST', VOICE_URL, { audio: wav.toString('base64') })
  assert.equal(res.status, 503)
  assert.equal(res.body.error.code, 'stt-unavailable')
  assert.deepEqual(api.prompts, [])
})
