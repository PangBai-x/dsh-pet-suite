/**
 * 会话级模型落点单测（D81）：新会话第一条 prompt 之前就把模型选好。
 *
 * 背景：宿主 `agent.model.select`（agentbind pre-step）只对**下一轮**生效，
 * 全新会话的第一轮会落到部署默认路由（deepseek-official，未配密钥即
 * MISSING_CREDENTIAL）——用户看到「发送失败」。修复 = SessionMap 在创建
 * （或老会话首次解析）时走宿主 `session/selectModel`，第一轮即用档/链首模型。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PetStore } from '../package/dist/store.js'
import { seededStore } from './fixtures.mjs'
import { SessionMap } from '../package/dist/sessionmap.js'
import { sessionMapKey, modelForPrompt } from '../package/dist/model.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')
const CHAIN = { provider: 'milionseek', model: 'deepseek-v4.1-flash-free' }

function setup({ failSelect = false, visionModel, onMapped } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-model-'))
  const store = seededStore(T0, dir)
  const controller = {
    created: 0,
    selects: [],
    async create() {
      this.created += 1
      return { sessionId: 'session-new-1' }
    },
    async rename() {
      return {}
    },
    async selectModel(request) {
      this.selects.push(request)
      if (failSelect) throw new Error('model unavailable')
      return { selected: { provider: request.provider, model: request.model } }
    },
  }
  const logs = []
  const map = new SessionMap(store, {
    sessionController: controller,
    workspacePath: () => '/tmp/whale-workspace',
    agentPreset: () => '',
    modelDefault: () => CHAIN,
    visionModel: () => visionModel,
    onMapped,
    log: (level, message) => logs.push([level, message]),
    now: () => T0 + 1000,
  })
  return { dir, store, controller, map, logs, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('新建会话：创建后立即 selectModel（链首默认），记录 modelApplied', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  const r = await map.resolve('pet-shot')
  assert.equal(r.created, true)
  assert.deepEqual(controller.selects, [{
    sessionId: 'session-new-1',
    provider: CHAIN.provider,
    model: CHAIN.model,
  }])
  const record = store.sessionRecord(sessionMapKey('pet-shot', 'default'))
  assert.equal(record.modelApplied, true)
})

test('档绑定模型优先于链首默认', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  const slot = store.get().slots.default
  store.mutate((d) => {
    d.slots.default = { ...slot, chatModel: { provider: 'deepseek-account', model: 'deepseek-flash' } }
  })
  await map.resolve('pet-shot')
  assert.deepEqual(controller.selects.at(-1), {
    sessionId: 'session-new-1',
    provider: 'deepseek-account',
    model: 'deepseek-flash',
  })
})

test('老会话（无 modelApplied）首次解析补一次，之后不再重复', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  store.mutate((d) => {
    d.sessionMap[sessionMapKey('pet-shot', 'default')] = {
      sessionId: 'session-old-1',
      createdAt: T0,
      cardId: 'card-mingyue',
    }
  })
  await map.resolve('pet-shot')
  assert.deepEqual(controller.selects, [{
    sessionId: 'session-old-1',
    provider: CHAIN.provider,
    model: CHAIN.model,
  }])
  assert.equal(store.sessionRecord(sessionMapKey('pet-shot', 'default')).modelApplied, true)
  await map.resolve('pet-shot')
  assert.equal(controller.selects.length, 1)
})

test('已落模型的会话不再调用 selectModel', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  store.mutate((d) => {
    d.sessionMap[sessionMapKey('pet-ai', 'default')] = {
      sessionId: 'session-ai-1',
      createdAt: T0,
      cardId: 'card-mingyue',
      modelApplied: true,
    }
  })
  await map.resolve('pet-ai')
  assert.equal(controller.selects.length, 0)
})

test('selectModel 失败：会话照常可用（modelApplied 不置位），显式留痕', async (t) => {
  const { store, controller, map, logs, cleanup } = setup({ failSelect: true })
  t.after(cleanup)
  const r = await map.resolve('pet-shot')
  assert.equal(r.created, true)
  assert.equal(controller.selects.length, 1)
  assert.equal(store.sessionRecord(sessionMapKey('pet-shot', 'default')).modelApplied, undefined)
  assert.ok(logs.some(([level, message]) => level === 'warn' && message.includes('会话模型落失败')))
})

test('宿主无 selectModel：跳过且显式 warn，不阻塞会话', async (t) => {
  const { dir, store, cleanup } = setup()
  t.after(cleanup)
  const controller = {
    async create() {
      return { sessionId: 'session-no-select' }
    },
    async rename() {
      return {}
    },
  }
  const logs = []
  const map = new SessionMap(store, {
    sessionController: controller,
    workspacePath: () => '/tmp/whale-workspace',
    agentPreset: () => '',
    modelDefault: () => CHAIN,
    log: (level, message) => logs.push([level, message]),
    now: () => T0,
  })
  const r = await map.resolve('pet-shot')
  assert.equal(r.created, true)
  assert.ok(logs.some(([level, message]) => level === 'warn' && message.includes('selectModel')))
  rmSync(dir, { recursive: true, force: true })
})

/* ---------------------------------------------------------------- D83 独立视觉模型 */

const VISION = { provider: 'vision-provider', model: 'vision-1' }

test('视觉入口首轮落独立视觉模型（优先于档绑定与链首）', async (t) => {
  const { store, controller, map, cleanup } = setup({ visionModel: VISION })
  t.after(cleanup)
  store.mutate((d) => {
    d.slots.default = {
      ...d.slots.default,
      chatModel: { provider: 'chat-provider', model: 'chat-1' },
    }
  })
  await map.resolve('pet-shot')
  assert.deepEqual(controller.selects.at(-1), { sessionId: 'session-new-1', ...VISION })
  await map.resolve('pet-screen')
  assert.deepEqual(controller.selects.at(-1), { sessionId: 'session-new-1', ...VISION })
})

test('普通聊天入口不受视觉模型影响（仍走档绑定）', async (t) => {
  const { store, controller, map, cleanup } = setup({ visionModel: VISION })
  t.after(cleanup)
  store.mutate((d) => {
    d.slots.default = { ...d.slots.default, chatModel: { provider: 'chat-provider', model: 'chat-1' } }
  })
  await map.resolve('pet-ai')
  assert.deepEqual(controller.selects.at(-1), {
    sessionId: 'session-new-1', provider: 'chat-provider', model: 'chat-1',
  })
})

test('D151：pet-files 纳入视觉入口，首轮也落视觉模型', async (t) => {
  const { store, controller, map, cleanup } = setup({ visionModel: VISION })
  t.after(cleanup)
  store.mutate((d) => {
    d.slots.default = { ...d.slots.default, chatModel: { provider: 'chat-provider', model: 'chat-1' } }
  })
  await map.resolve('pet-files')
  assert.deepEqual(controller.selects.at(-1), { sessionId: 'session-new-1', ...VISION })
})

/* ---------------------------------------------------------------- D151 mix 入口按图切模型 */

test('D151：混合入口带图 → 视觉模型，纯文本 → 档绑定/链首，视觉入口不逐条切', () => {
  const chat = { provider: 'chat-provider', model: 'chat-1' }
  const base = { visionModel: VISION, slotChatModel: chat, chainDefault: CHAIN }
  // QQ / pet-ai 这类混合入口：带图走视觉，纯文本走档绑定。
  assert.deepEqual(modelForPrompt({ ...base, entry: 'pet-ai', hasImages: true }), VISION)
  assert.deepEqual(modelForPrompt({ ...base, entry: 'qq-private', hasImages: true }), VISION)
  assert.deepEqual(modelForPrompt({ ...base, entry: 'qq-group:42', hasImages: true }), VISION)
  assert.deepEqual(modelForPrompt({ ...base, entry: 'pet-ai', hasImages: false }), chat)
  assert.deepEqual(modelForPrompt({ ...base, entry: 'qq-private', hasImages: false }), chat)
  // 档没绑模型 → 链首兜底。
  assert.deepEqual(modelForPrompt({ ...base, entry: 'pet-ai', hasImages: false, slotChatModel: undefined }), CHAIN)
  // 视觉入口由 SessionMap/agentbind 固化，返回 undefined = 不逐条切。
  assert.equal(modelForPrompt({ ...base, entry: 'pet-shot', hasImages: true }), undefined)
  assert.equal(modelForPrompt({ ...base, entry: 'pet-files', hasImages: true }), undefined)
  // 没配视觉模型时带图也回退聊天模型（红线 7：显式降级，不报错）。
  assert.deepEqual(modelForPrompt({ ...base, entry: 'qq-private', hasImages: true, visionModel: undefined }), chat)
})
test('D120：映射落盘后立即通知绑定（onMapped）——新建 (id, true)、已存在 (id, false)；通知时映射已可查', async (t) => {
  const calls = []
  const seen = []
  // 宿主在 sessionController.create() 内部就宣告 agent（那时映射还没写）——core 靠这次通知
  // 按 sessionId 绑已存活的 agent，所以通知必须晚于映射落盘、早于任何 prompt。
  const { store, map, cleanup } = setup({
    onMapped: (sessionId, created) => {
      calls.push([sessionId, created])
      seen.push(Object.values(store.get().sessionMap).some((rec) => rec.sessionId === sessionId))
    },
  })
  t.after(cleanup)
  const first = await map.resolve('pet-shot')
  assert.equal(first.created, true)
  assert.deepEqual(calls, [['session-new-1', true]])
  assert.deepEqual(seen, [true], '通知时映射已落盘')
  const again = await map.resolve('pet-shot')
  assert.equal(again.created, false)
  assert.deepEqual(calls, [
    ['session-new-1', true],
    ['session-new-1', false],
  ])
})

test('D120：onMapped 抛错不拖垮会话解析，显式 warn 留痕', async (t) => {
  const { map, logs, cleanup } = setup({
    onMapped: () => {
      throw new Error('bind exploded')
    },
  })
  t.after(cleanup)
  const r = await map.resolve('pet-shot')
  assert.equal(r.sessionId, 'session-new-1')
  assert.ok(logs.some(([level, message]) => level === 'warn' && message.includes('agent 绑定失败')), '绑定失败显式留痕（红线 7）')
})
