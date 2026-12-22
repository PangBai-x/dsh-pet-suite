/**
 * 主动唤醒的 /pet/v1 路由级测试（R26）：直接调 registerApi 注册出来的处理器（不出网，
 * req / res 用最小替身），覆盖真实分发路径——鉴权、桌宠在线心跳、取件、管理 op、
 * overview 清单、聊天窗历史滤掉指令行。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { registerApi } from '../package/dist/api.js'
import { ChatHub } from '../package/dist/chat.js'
import { ConversationLog } from '../package/dist/conversationlog.js'
import { normalizeConfig } from '../package/dist/config.js'
import { MemoryStore } from '../package/dist/memory.js'
import { SlotManager } from '../package/dist/slots.js'
import { PetStore } from '../package/dist/store.js'
import { ProactiveService, PROACTIVE_REQUEST_PREFIX } from '../package/dist/proactive.js'

/** 本地时间 2026-12-13 10:00（不在出厂免打扰里）。 */
const T0 = new Date(2026, 11, 13, 10, 0, 0).getTime()

function makeApi({ localToken = '', surfaceEvents = {}, withoutProactive = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-proactive-api-'))
  const store = new PetStore(T0, dir)
  const card = { id: 'c', name: '卡', personaPrompt: '你是鲸鱼娘', version: 1, createdAt: T0, updatedAt: T0 }
  store.mutate((d) => {
    d.cards.c = card
    d.slots.default = { id: 'default', name: 'default', mainCardId: 'c', capabilities: {}, createdAt: T0 }
    for (const entry of ['pet-ai', 'qq-private', 'dm:42']) d.bindings[entry] = { slotId: 'default', cardId: 'c' }
    for (const [entry, sessionId] of [['pet-ai', 'sess-pet'], ['qq-private', 'sess-priv'], ['dm:42', 'sess-dm']]) {
      d.sessionMap[`${entry}|default`] = { sessionId, createdAt: T0, cardId: 'c' }
    }
  })
  const touched = []
  const delivered = []
  const world = { generateResult: { ok: true, text: '主动说的一句话', code: '', message: '' } }
  const sessions = { resolve: async (entry) => ({ sessionId: store.get().sessionMap[`${entry}|default`].sessionId }) }
  const proactive = new ProactiveService({
    store,
    sessions,
    chat: new ChatHub(),
    conversations: new ConversationLog(join(dir, 'conversations')),
    config: () => ({ ...normalizeConfig({}).proactive, enabled: true }),
    qq: () => ({
      acquire: () => true,
      release: () => {},
      capability: () => ({ ok: true }),
      deliver: async (entry, text) => { delivered.push({ entry, text }) },
    }),
    petOnline: () => true,
    clock: () => T0,
    rand: () => 0,
    generate: async () => world.generateResult,
  })
  let handler
  const errors = []
  const ctx = {
    webServer: {
      register: (route) => { handler = route.handler; return () => {} },
      getOrigin: () => '',
    },
    effect: (fn) => fn(),
    logger: { info: () => {}, warn: () => {}, error: (message) => errors.push(String(message)) },
    sessionQuery: { listSessions: async () => [], readSurface: async (id) => ({ events: surfaceEvents[id] ?? [] }) },
    get: () => undefined,
    loader: { entries: () => [] },
  }
  const dispose = registerApi(ctx, {
    store,
    memory: new MemoryStore(join(dir, 'mem')),
    sessions,
    slots: new SlotManager(store, { now: () => T0, audit: () => {} }),
    chat: new ChatHub(),
    config: () => ({ localToken }),
    revision: () => 0,
    clientEntry: () => undefined,
    touchClient: (id, version) => touched.push([id, version]),
    proactive: withoutProactive ? undefined : proactive,
  })
  // 处理器的包装函数不返回 Promise，所以要等响应真正写完（end）再回来读——不能 await 完就去读状态。
  const call = (method, url, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = {
      method,
      url,
      headers: { ...(payload ? { 'content-length': String(payload.length) } : {}), ...headers },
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
    call, store, touched, delivered, world, errors,
    cleanup: () => { dispose(); rmSync(dir, { recursive: true, force: true }) },
  }
}

const PET_HEADERS = { 'x-pet-client-id': 'pet', 'x-pet-client-version': '4.4.0-whale.48' }

test('取件路由：桌宠的请求记作在线心跳；没勾选时手动唤醒要等慢轮询，取走即清；勾选后快轮询', async (t) => {
  const api = makeApi()
  t.after(api.cleanup)
  const idle = await api.call('POST', '/pet/v1/proactive/claim', { body: {}, headers: PET_HEADERS })
  assert.equal(idle.status, 200)
  assert.deepEqual(idle.body, { ok: true, enabled: false, items: [], time: idle.body.time })
  assert.ok(api.touched.some(([id, version]) => id === 'pet' && version === '4.4.0-whale.48'), '取件请求 = 桌宠在线心跳（插件据此判断桌宠在线才生成）')

  // 没勾选任何桌宠对话时手动唤醒：进得了待取件，但如实说明要等慢轮询
  const slow = await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'run', key: 'pet-ai|default' } })
  assert.equal(slow.status, 200, slow.body.error)
  assert.match(slow.body.note, /最迟一分钟后冒泡/)
  const claim = await api.call('POST', '/pet/v1/proactive/claim', { body: {}, headers: PET_HEADERS })
  assert.equal(claim.body.enabled, true, '有消息等它来取 = 快轮询')
  assert.match(claim.body.items[0].id, /^pet-proactive-/)
  assert.deepEqual(
    claim.body.items.map(({ id, entry, slotId, text }) => ({ id, entry, slotId, text })),
    [{ id: claim.body.items[0].id, entry: 'pet-ai', slotId: 'default', text: '主动说的一句话' }],
  )
  const again = await api.call('POST', '/pet/v1/proactive/claim', { body: {}, headers: PET_HEADERS })
  assert.deepEqual(again.body.items, [], '取走即清，不重复')
  assert.equal(again.body.enabled, false, '没勾选任何桌宠对话 → 回到慢轮询')

  // 勾选之后：桌宠本来就在快轮询，手动的那句几秒内冒泡
  assert.equal((await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'set-target', key: 'pet-ai|default', enabled: true } })).status, 200)
  assert.equal((await api.call('POST', '/pet/v1/proactive/claim', { body: {}, headers: PET_HEADERS })).body.enabled, true, '勾选了 = 快轮询（总开关无关）')
  const fast = await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'run', key: 'pet-ai|default' } })
  assert.match(fast.body.note, /几秒内冒泡/)
  assert.deepEqual(api.errors, [], '全程没有落到 500 internal-error')
})

test('服务缺席（core 未就绪）：取件与管理路由都显式 503，不静默', async (t) => {
  const api = makeApi({ withoutProactive: true })
  t.after(api.cleanup)
  const claim = await api.call('POST', '/pet/v1/proactive/claim', { body: {}, headers: PET_HEADERS })
  assert.equal(claim.status, 503)
  assert.equal(claim.body.error.code, 'proactive-unavailable')
  const run = await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'run', key: 'pet-ai|default' } })
  assert.equal(run.status, 503)
  assert.match(run.body.error, /主动唤醒服务不可用/)
  const overview = await api.call('GET', '/pet/v1/admin/overview')
  assert.deepEqual(overview.body.proactive.conversations, [], 'overview 不因此报错')
})

test('管理路由：勾选 / 立即唤醒；校验类 400、业务冲突 409', async (t) => {
  const api = makeApi()
  t.after(api.cleanup)
  const on = await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'set-target', key: 'pet-ai|default', enabled: true } })
  assert.equal(on.status, 200, on.body.error)
  assert.equal(api.store.get().proactive['pet-ai|default'].enabled, true)
  assert.equal((await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'nope', key: 'x' } })).status, 400, '未知 op')
  assert.equal((await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'run' } })).status, 400, '缺 key')
  assert.equal((await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'set-target', key: 'pet-ai|default', enabled: 'yes' } })).status, 400, 'enabled 必须是布尔')
  const dm = await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'set-target', key: 'dm:42|default', enabled: true } })
  assert.equal(dm.status, 409)
  assert.match(dm.body.error, /非主人的私聊/)

  const run = await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'run', key: 'qq-private|default' } })
  assert.equal(run.status, 200, run.body.error)
  assert.equal(run.body.value.text, '主动说的一句话')
  assert.deepEqual(api.delivered, [{ entry: 'qq-private', text: '主动说的一句话' }], 'run 等到发送完成才返回')

  api.world.generateResult = { ok: false, text: '', code: 'turn-error', message: '模型报错' }
  const bad = await api.call('POST', '/pet/v1/admin/proactive', { body: { op: 'run', key: 'qq-private|default' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.ok, false)
  assert.match(bad.body.error, /模型报错/)
  assert.equal(api.store.get().proactive['qq-private|default'].lastStatus, 'error')
  assert.equal((await api.call('POST', '/pet/v1/proactive/claim', { body: {} })).status, 200)
})

test('鉴权：配了管理口令时，不带口令的取件请求 401（桌宠自己会带口令）', async (t) => {
  const api = makeApi({ localToken: 'whale-dev-token' })
  t.after(api.cleanup)
  const denied = await api.call('POST', '/pet/v1/proactive/claim', { body: {}, headers: PET_HEADERS })
  assert.equal(denied.status, 401)
  const allowed = await api.call('POST', '/pet/v1/proactive/claim', { body: {}, headers: { ...PET_HEADERS, authorization: 'Bearer whale-dev-token' } })
  assert.equal(allowed.status, 200)
})

test('overview：带可选对话清单（中文入口名、投递方式、不可选原因）与内置指令原文', async (t) => {
  const api = makeApi()
  t.after(api.cleanup)
  const { status, body } = await api.call('GET', '/pet/v1/admin/overview')
  assert.equal(status, 200)
  const rows = Object.fromEntries(body.proactive.conversations.map((row) => [row.key, row]))
  assert.deepEqual(Object.keys(rows), ['pet-ai|default', 'qq-private|default', 'dm:42|default'])
  assert.equal(rows['pet-ai|default'].entryLabel, '桌宠·对话')
  assert.equal(rows['pet-ai|default'].delivery, 'pet')
  assert.equal(rows['pet-ai|default'].selectable, true)
  assert.equal(rows['qq-private|default'].delivery, 'qq')
  assert.equal(rows['dm:42|default'].selectable, false)
  assert.match(rows['dm:42|default'].deliveryReason, /非主人的私聊/)
  assert.match(body.proactive.defaultPrompt, /【主动唤醒】/)
})

test('聊天窗历史：主动唤醒的指令行不出现，主人的话和她主动说的那句照常在', async (t) => {
  const api = makeApi({
    surfaceEvents: {
      'sess-priv': [
        { type: 'user/message', seq: 1, time: T0, data: { content: [{ type: 'text', text: '主人说过的话' }], source: { kind: 'user', rpcId: 'pet-abc' } } },
        { type: 'user/message', seq: 2, time: T0 + 60_000, data: { content: [{ type: 'text', text: '【主动唤醒】…' }], source: { kind: 'user', rpcId: `${PROACTIVE_REQUEST_PREFIX}abc` } } },
        { type: 'assistant/message', seq: 3, time: T0 + 61_000, data: { message: { content: [{ type: 'text', text: '她主动说的' }] } } },
      ],
    },
  })
  t.after(api.cleanup)
  const { status, body } = await api.call('GET', '/pet/v1/sessions/sess-priv/messages?limit=50')
  assert.equal(status, 200)
  assert.deepEqual(body.messages.map((row) => [row.role, row.text]), [['user', '主人说过的话'], ['assistant', '她主动说的']])
  assert.equal(body.counts.total, 2, '指令行不计入历史条数')
})
