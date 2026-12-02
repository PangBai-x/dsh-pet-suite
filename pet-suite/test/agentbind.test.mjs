/**
 * dsh-pet-suite agentbind.ts 单测（D62 / §9.4）：通道旋钮落到 live agent——
 * reasoning 合并（档级显式 > 通道默认 > 出厂矩阵）、search 三态工具面
 * （off = allow 摘除 + 显式 deny；auto/always = 搜索工具进 allow）、
 * always 的 persona 指令注入、scope 覆盖粘性 + revision 重应用。
 * 宿主面全替身（systemPrompt.context / tools.restrict+definitions / model.select）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

import { bindAgent, onPreStep, disposeAllBindings } from '../package/dist/agentbind.js'
import { PetStore } from '../package/dist/store.js'
import { MemoryStore } from '../package/dist/memory.js'

function makeStore(dir) {
  const store = new PetStore(Date.now(), dir)
  store.mutate((draft) => {
    const cardId = Object.keys(draft.cards)[0]
    draft.bindings['qq-group:42'] = { slotId: 'default', cardId }
    draft.bindings['qq-private'] = { slotId: 'default', cardId }
    draft.sessionMap['qq-group:42|default'] = { sessionId: 'sess-g', createdAt: Date.now(), cardId }
    draft.sessionMap['qq-private|default'] = { sessionId: 'sess-p', createdAt: Date.now(), cardId }
  })
  return store
}

function makeAgent(sessionId) {
  const captured = {
    selections: [],
    restricts: [],
    personaRegistrations: [],
    injects: [],
  }
  const agent = {
    id: `agent-${sessionId}`,
    session: { id: sessionId },
    model: {
      select: (sel) => captured.selections.push(sel),
      current: () => captured.selections.at(-1),
    },
    status: 'idle',
    ctx: {
      systemPrompt: {
        context: (reg) => {
          captured.personaRegistrations.push(reg)
          return () => {}
        },
      },
      tools: {
        restrict: (filter) => {
          captured.restricts.push(filter)
          return () => {}
        },
        definitions: () => [{ name: 'memory' }, { name: 'attachment' }, { name: 'todo' }, { name: 'web_search' }, { name: 'web_fetch' }],
      },
    },
    inject: (m) => captured.injects.push(m),
  }
  return { agent, captured }
}

function makeDeps(store, channelDefaults = {}, visionModel) {
  return {
    store,
    revision: () => store.version,
    toolWhitelist: () => ['memory', 'attachment', 'todo'],
    chainDefault: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }),
    visionModel: () => visionModel,
    channelDefaults: () => channelDefaults,
    log: () => {},
  }
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pet-bind-'))
}

test('出厂矩阵：群入口 = search off（deny 搜索工具）+ reasoning low；select 带档级优先', () => {
  disposeAllBindings()
  const dir = tmpDir()
  try {
    const store = makeStore(dir)
    const { agent, captured } = makeAgent('sess-g')
    bindAgent(agent, makeDeps(store))
    const sel = captured.selections.at(-1)
    assert.equal(sel.reasoningEffort, 'low', '群出厂矩阵 reasoning=low（链首回退档）')
    const r = captured.restricts.at(-1)
    assert.deepEqual([...r.deny ?? []].sort(), ['web_fetch', 'web_search'], 'off = 显式 deny 搜索工具')
    assert.ok(!r.allow.includes('web_search'), 'allow 不含搜索工具')
    assert.deepEqual([...r.allow].sort(), ['attachment', 'memory', 'todo'], '白名单三件套仍在')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('通道配置 auto：搜索工具进 allow（可用性再由宿主凭据门控）；私聊 reasoning=default 不传参', () => {
  disposeAllBindings()
  const dir = tmpDir()
  try {
    const store = makeStore(dir)
    const { agent, captured } = makeAgent('sess-p')
    bindAgent(agent, makeDeps(store, { 'qq-onebot': { search: 'auto', reasoning: 'default' } }))
    const sel = captured.selections.at(-1)
    assert.equal(sel.reasoningEffort, undefined, 'default = 不传 reasoningEffort')
    const r = captured.restricts.at(-1)
    assert.ok(r.allow.includes('web_search') && r.allow.includes('web_fetch'), 'auto = 搜索工具可见')
    assert.equal(r.deny, undefined, 'auto 不设 deny')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('档级显式 reasoningEffort 压过通道默认（D49 语义不变）', () => {
  disposeAllBindings()
  const dir = tmpDir()
  try {
    const store = makeStore(dir)
    store.mutate((draft) => {
      draft.slots.default.chatModel = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }
    })
    const { agent, captured } = makeAgent('sess-g')
    bindAgent(agent, makeDeps(store, { 'qq-onebot': { search: 'auto', reasoning: 'low' } }))
    assert.equal(captured.selections.at(-1).reasoningEffort, 'high', '档级显式 high 赢通道 low')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('scope 覆盖粘性：putKnob 后 revision 变化 → pre-step 重应用（reasoning/search 都跟随）', () => {
  disposeAllBindings()
  const dir = tmpDir()
  try {
    const store = makeStore(dir)
    const { agent, captured } = makeAgent('sess-g')
    bindAgent(agent, makeDeps(store))
    const firstRestricts = captured.restricts.length
    store.putKnob('qq-group:42', { reasoning: 'high', search: 'auto' })
    onPreStep(agent, makeDeps(store))
    assert.ok(captured.restricts.length > firstRestricts, 'revision 变化触发重应用')
    assert.equal(captured.selections.at(-1).reasoningEffort, 'high', 'scope 覆盖 reasoning=high')
    const r = captured.restricts.at(-1)
    assert.ok(r.allow.includes('web_search'), 'scope search=auto → 搜索工具可见')
    assert.equal(r.deny, undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('search=always：工具可见 + persona 区每轮注入「先搜索再回答」指令', () => {
  disposeAllBindings()
  const dir = tmpDir()
  try {
    const store = makeStore(dir)
    const { agent, captured } = makeAgent('sess-g')
    bindAgent(agent, makeDeps(store))
    store.putKnob('qq-group:42', { search: 'always' })
    onPreStep(agent, makeDeps(store))
    const persona = captured.personaRegistrations.at(-1)
    const text1 = persona.text()
    assert.match(text1, /【搜索策略】/, 'always 注入搜索指令')
    assert.match(text1, /先联网搜索/)
    // 改回 auto → 指令消失（text() 每次现算，下一轮生效）
    store.putKnob('qq-group:42', { search: 'auto' })
    assert.doesNotMatch(persona.text(), /【搜索策略】/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('记忆注入面（M1.5）：有 L2/L3 记忆 = persona 区尾部【记忆】段；空记忆不加段', () => {
  disposeAllBindings()
  const dir = tmpDir()
  const memoryDir = tmpDir()
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(memoryDir)
    const depsWith = (mem) => ({ ...makeDeps(store), memoryOf: () => mem })
    // 空：不加段
    const a1 = makeAgent('sess-g')
    bindAgent(a1.agent, depsWith(memory))
    assert.doesNotMatch(a1.captured.personaRegistrations.at(-1).text(), /【记忆】/, '空记忆零噪音')
    // 写入蒸馏产物（真实 MemoryStore API，模拟 distill 写回）→ 下一轮 text() 现算出现
    memory.putDailySummary('default', '2026-11-28', '聊了记忆蒸馏的设计。')
    memory.putFact('default', '喜好', '蓝色', true, 'f1')
    const text2 = a1.captured.personaRegistrations.at(-1).text()
    assert.match(text2, /【记忆】/, '有记忆 = 注入')
    assert.match(text2, /2026-11-28：聊了记忆蒸馏的设计/)
    assert.match(text2, /喜好：蓝色/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(memoryDir, { recursive: true, force: true })
  }
})

test('D83：视觉入口（pet-shot/pet-screen）每步落独立视觉模型，普通入口不受影响', () => {
  disposeAllBindings()
  const dir = tmpDir()
  try {
    const store = makeStore(dir)
    const vision = { provider: 'vision-provider', model: 'vision-flash' }
    store.mutate((d) => {
      d.bindings['pet-shot'] = { slotId: 'default', cardId: Object.keys(d.cards)[0] }
      d.sessionMap['pet-shot|default'] = { sessionId: 'sess-shot', createdAt: Date.now(), cardId: Object.keys(d.cards)[0] }
    })
    const shot = makeAgent('sess-shot')
    bindAgent(shot.agent, makeDeps(store, {}, vision))
    assert.deepEqual(shot.captured.selections.at(-1), { provider: vision.provider, model: vision.model })
    const chat = makeAgent('sess-p')
    bindAgent(chat.agent, makeDeps(store, {}, vision))
    assert.deepEqual(chat.captured.selections.at(-1), { provider: 'deepseek-account', model: 'deepseek-flash' })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
