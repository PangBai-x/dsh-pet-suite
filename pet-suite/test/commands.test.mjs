/**
 * dsh-pet-suite commands.ts 纯函数单测：/pet 中文子命令路由。
 * 平台事实：dsh-commands 只收小写 ASCII 命令名，中文 UX 落在 /pet 子命令（设计稿 §9.3 修订）。
 * 运行：node --test pet-suite/test/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { routePetInput, entryOfSessionFromStore } from '../package/dist/commands.js'
import { seededStore } from './fixtures.mjs'

test('routePetInput: 中文子命令 → kind + 余参', () => {
  assert.deepEqual(routePetInput('角色 溟月'), { kind: 'role', rest: '溟月' })
  assert.deepEqual(routePetInput('档位'), { kind: 'slot', rest: '' })
  assert.deepEqual(routePetInput('  记忆 清空  '), { kind: 'memory', rest: '清空' })
  assert.deepEqual(routePetInput('状态'), { kind: 'status', rest: '' })
})

test('routePetInput: ASCII 同义词与大小写折叠', () => {
  assert.deepEqual(routePetInput('role 溟月'), { kind: 'role', rest: '溟月' })
  assert.deepEqual(routePetInput('SLOT 工作模式'), { kind: 'slot', rest: '工作模式' })
  assert.deepEqual(routePetInput('Status'), { kind: 'status', rest: '' })
})

test('routePetInput: 档名带空格/中英文混合整体保留', () => {
  assert.deepEqual(routePetInput('档位 临时 工作模式 v2'), { kind: 'slot', rest: '临时 工作模式 v2' })
})

test('routePetInput: 空 / 未知首词 → undefined', () => {
  assert.equal(routePetInput(''), undefined)
  assert.equal(routePetInput('   '), undefined)
  assert.equal(routePetInput('帮我写首诗'), undefined)
})

test('entryOfSessionFromStore: sessionMap 反查入口', () => {
  const store = {
    get: () => ({
      sessionMap: {
        'pet-ai|slot-default': { sessionId: 's-1', createdAt: 't', cardId: 'c-1' },
        'qq-group:123|slot-work': { sessionId: 's-2', createdAt: 't', cardId: 'c-2' },
      },
    }),
  }
  assert.equal(entryOfSessionFromStore('s-1', store), 'pet-ai')
  assert.equal(entryOfSessionFromStore('s-2', store), 'qq-group:123')
  assert.equal(entryOfSessionFromStore('s-x', store), undefined)
})

/* ------------------------------------------------- §9.4 通道旋钮（D62） */

test('routePetInput: 搜索/推理子命令路由（D62）', () => {
  assert.deepEqual(routePetInput('搜索 关'), { kind: 'search', rest: '关' })
  assert.deepEqual(routePetInput('Search 自动'), { kind: 'search', rest: '自动' })
  assert.deepEqual(routePetInput('推理 高'), { kind: 'reasoning', rest: '高' })
  assert.deepEqual(routePetInput('REASONING 清除'), { kind: 'reasoning', rest: '清除' })
})

test('/pet 搜索|推理：scope 覆盖粘性 + 清除回通道默认 + 留痕审计（D62）', async () => {
  const { registerCommands } = await import('../package/dist/commands.js')
  const { PetStore } = await import('../package/dist/store.js')
  const { SlotManager } = await import('../package/dist/slots.js')
  const { MemoryStore } = await import('../package/dist/memory.js')
  const os = await import('node:os')
  const path = await import('node:path')
  const fs = await import('node:fs')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-knobs-'))
  const store = seededStore(Date.now(), dir)
  const slots = new SlotManager(store, { now: () => Date.now(), audit: () => {} })
  const memory = new MemoryStore()
  const channelDefaults = { qq: { search: 'off', reasoning: 'low' } }
  const injects = []
  const agent = {
    id: 'agent-1',
    session: { id: 'sess-x' },
    model: { select() {}, current() { return undefined } },
    status: 'idle',
    ctx: {},
    inject: (m) => injects.push(m),
  }
  const registered = []
  const ctx = {
    commands: { register: (def) => (registered.push(def), () => {}) },
    logger: { warn: () => {} },
  }
  const dispose = registerCommands(ctx, {
    store,
    slots,
    memory,
    revision: () => store.version,
    toolWhitelist: () => ['memory'],
    channelDefaults: () => channelDefaults,
    entryOfSession: (sessionId) => (sessionId === 'sess-x' ? 'qq-group:42' : undefined),
  })

  const petCmd = registered.find((d) => d.name === 'pet')
  assert.ok(petCmd, '/pet 已注册')
  // 出厂数据只绑 5 入口；给测试群入口绑档（搜索/推理要求入口可用）
  const [cardId] = Object.keys(store.get().cards)
  slots.setEntryBinding('qq-group:42', { slotId: 'default', cardId }, 'test')
  const run = async (input) => (await petCmd.handler({ agent, rawInput: input })).text

  // 出厂兜底没走到：通道配置了 qq（官方 Bot / OneBot 共用）off/low → 默认即此（来源=通道）
  assert.match(await run('状态'), /搜索：off（通道默认）· 推理：low（通道默认）/)
  // D119/D121：档级回复字数上限随状态可见——未设 = 不限制（D121 起没有通道默认）
  assert.match(await run('状态'), /回复上限：未设（不限制）/)
  slots.setReplyCharLimit('default', 200, 'test')
  assert.match(await run('状态'), /回复上限：200 字（档级，本档所有入口同一口径）/)
  slots.setReplyCharLimit('default', undefined, 'test')
  assert.match(await run('状态'), /回复上限：未设/, '清除后回「未设」')

  // scope 覆盖：搜索开 + 推理拉高（群成本闸门被显式解锁，粘性）
  assert.match(await run('搜索 自动'), /联网搜索：自动（按需搜索）（来源 本入口覆盖/)
  assert.match(await run('推理 高'), /推理等级：高（来源 本入口覆盖/)
  assert.match(await run('状态'), /搜索：auto（本入口覆盖）· 推理：high（本入口覆盖）/)
  assert.deepEqual(store.knob('qq-group:42'), { search: 'auto', reasoning: 'high' }, '粘性落 store.knobs')
  assert.equal(injects.length, 2, '两次切换都有留痕注释（§9.2 硬规则 4）')

  // 清除：回通道默认；无覆盖时清除提示不写
  assert.match(await run('搜索 清除'), /来源 通道默认/)
  assert.equal(store.knob('qq-group:42').search, undefined, 'search 键已删')
  assert.match(await run('搜索 清除'), /没有搜索覆盖/)
  assert.match(await run('推理 清除'), /来源 通道默认/)
  assert.equal(store.knob('qq-group:42'), undefined, '两键全清 = 整条覆盖删除')

  // 用法错误显式回（红线 7）
  assert.match(await run('搜索 每次都搜'), /用法：\/pet 搜索/)
  assert.match(await run('推理 超级'), /用法：\/pet 推理/)

  // 审计留痕
  const audits = store.get().audit.filter((a) => a.action.startsWith('knob.'))
  assert.ok(audits.some((a) => a.action === 'knob.search' && a.detail.includes('search=auto')), 'search 审计')
  assert.ok(audits.some((a) => a.action === 'knob.reasoning' && a.detail.includes('reasoning=high')), 'reasoning 审计')

  // revision 因 putKnob 递增（agentbind 下一轮重应用的感知源）
  const v1 = store.version
  await run('推理 低')
  assert.ok(store.version > v1, 'putKnob 推 revision')

  // 非 pet 会话拒绝
  const result = await petCmd.handler({ agent: { ...agent, session: { id: 'other' } }, rawInput: '搜索 关' })
  assert.equal(result.kind, 'error')

  dispose()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('/pet 记忆 提炼：手动蒸馏启动（async 注入留痕）+ 群入口显式拒绝（M1.5，红线 3）', async () => {
  const { registerCommands } = await import('../package/dist/commands.js')
  const { PetStore } = await import('../package/dist/store.js')
  const { SlotManager } = await import('../package/dist/slots.js')
  const { MemoryStore } = await import('../package/dist/memory.js')
  const { DistillService } = await import('../package/dist/distill.js')
  const os = await import('node:os')
  const path = await import('node:path')
  const fs = await import('node:fs')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-memory-distill-'))
  const store = seededStore(Date.now(), dir)
  const slots = new SlotManager(store, { now: () => Date.now(), audit: () => {} })
  const memory = new MemoryStore(dir)
  const injects = []
  const agent = {
    id: 'agent-1',
    session: { id: 'sess-x' },
    model: { select() {}, current() { return undefined } },
    status: 'idle',
    ctx: {},
    inject: (m) => injects.push(m),
  }
  const registered = []
  const ctx = { commands: { register: (def) => (registered.push(def), () => {}) }, logger: { warn: () => {} } }

  // 假蒸馏：落一条真 L2 摘要（验证手动命令真的写记忆）
  const distill = new DistillService({
    store,
    memory,
    sessionController: { create: async () => ({ sessionId: 'sess-d' }), rename: async () => ({}) },
    workspacePath: () => 'F:/ws',
    agentPreset: () => '',
    chainDefault: () => undefined,
    config: () => ({ enabled: false, dailyAt: '04:00', everyMessages: 40 }),
    sessionQuery: { readSurface: async () => ({ events: [] }) },
    chat: { register() {}, remove() {} },
    distillGenerate: async () => JSON.stringify({ summary: '手动蒸馏产物', facts: [] }),
    log: () => {},
    clock: () => new Date('2026-11-29T04:10:00').getTime(),
  })

  const dispose = registerCommands(ctx, {
    store, slots, memory,
    revision: () => store.version,
    toolWhitelist: () => ['memory'],
    channelDefaults: () => ({}),
    entryOfSession: (sessionId) => (sessionId === 'sess-x' ? 'pet-ai' : undefined),
    distill,
  })
  const petCmd = registered.find((d) => d.name === 'pet')
  const run = async (input) => (await petCmd.handler({ agent, rawInput: input })).text

  // D101：档没勾「启用蒸馏」时手动命令显式拒绝
  assert.match(await run('记忆 提炼'), /未开启蒸馏/)
  slots.setDistillEnabled('default', true, 'test')
  // 未运行过：状态行显示引导
  assert.match(await run('记忆'), /蒸馏：未运行过/)
  // D116：他人相关事实在状态里单列条数（主人看得出记忆里有多少不是自己的事）
  memory.putFact('default', '喜好', '蓝色', true, 'f1')
  memory.putFact('default', 'QQ 群 42·张三[QQ:123456]', '说他喜欢猫', false, 'f2')
  assert.match(await run('记忆'), /长期事实：2 条（其中关于别人的 1 条，注入时单独成组）/)
  // 手动提炼：立即 ack（异步运行）
  assert.match(await run('记忆 提炼'), /已启动档「.+」蒸馏/)
  // 等异步 runSlot 收尾（无新内容 → empty 注入留痕）
  for (let i = 0; i < 50 && injects.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
  const noteText = (m) => (m && typeof m === 'object' ? (m.content ?? []).map((c) => c?.text || '').join('') : String(m ?? ''))
  assert.ok(injects.some((m) => noteText(m).includes('【记忆蒸馏】')), '完成/失败以系统注释留痕')
  assert.match(await run('记忆'), /蒸馏：/)

  // 群入口：显式拒绝（红线 3——群聊/直播里不解析管理指令；蒸哪些会话另由档开关决定）
  const [groupCardId] = Object.keys(store.get().cards)
  slots.setEntryBinding('qq-group:42', { slotId: 'default', cardId: groupCardId }, 'test')
  const groupCtx = { commands: { register: (def) => (registered.push(def), () => {}) }, logger: { warn: () => {} } }
  registerCommands(groupCtx, {
    store, slots, memory,
    revision: () => store.version,
    toolWhitelist: () => ['memory'],
    channelDefaults: () => ({}),
    entryOfSession: () => 'qq-group:42',
    distill,
  })
  const groupCmd = registered.filter((d) => d.name === 'pet').at(-1)
  const groupResult = await groupCmd.handler({ agent, rawInput: '记忆 提炼' })
  assert.equal(groupResult.kind, 'error')
  assert.match(groupResult.text, /红线 3/)

  // distill 服务缺失：显式报错
  const bare = { commands: { register: (def) => (registered.push(def), () => {}) }, logger: { warn: () => {} } }
  registerCommands(bare, {
    store, slots, memory,
    revision: () => store.version,
    toolWhitelist: () => ['memory'],
    channelDefaults: () => ({}),
    entryOfSession: () => 'pet-ai',
  })
  const bareCmd = registered.filter((d) => d.name === 'pet').at(-1)
  const bareResult = await bareCmd.handler({ agent, rawInput: '记忆 提炼' })
  assert.equal(bareResult.kind, 'error')
  assert.match(bareResult.text, /蒸馏服务不可用/)

  dispose()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('D104 /pet 记忆 对话 <关键词>：回查本档对话日志；服务缺失显式报错', async () => {
  const { registerCommands } = await import('../package/dist/commands.js')
  const { PetStore } = await import('../package/dist/store.js')
  const { SlotManager } = await import('../package/dist/slots.js')
  const { MemoryStore } = await import('../package/dist/memory.js')
  const os = await import('node:os')
  const path = await import('node:path')
  const fs = await import('node:fs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-conv-cmd-'))
  try {
    const store = seededStore(Date.now(), dir)
    const slots = new SlotManager(store, { now: () => Date.now(), audit: () => {} })
    const memory = new MemoryStore(dir)
    const agent = { id: 'a', session: { id: 's' }, model: { select() {}, current() { return undefined } }, status: 'idle', ctx: {}, inject() {} }
    const registered = []
    const ctx = { commands: { register: (def) => (registered.push(def), () => {}) }, logger: { warn: () => {} } }
    const conversations = {
      search: (slotId, q, limit) => {
        assert.equal(slotId, 'default')
        assert.equal(limit, 20)
        if (q !== '火箭') return []
        return [{ at: Date.now(), sessionId: 's2', entry: 'qq-private', role: 'user', text: '昨天送了个火箭', seq: 1 }]
      },
    }
    const dispose = registerCommands(ctx, {
      store, slots, memory, conversations,
      revision: () => store.version,
      toolWhitelist: () => ['memory'],
      channelDefaults: () => ({}),
      entryOfSession: () => 'pet-ai',
    })
    const petCmd = registered.find((d) => d.name === 'pet')
    const run = async (input) => (await petCmd.handler({ agent, rawInput: input })).text
    const hit = await run('记忆 对话 火箭')
    assert.match(hit, /命中 1 条/)
    assert.match(hit, /\[QQ 私聊\].*火箭/)
    const miss = await run('记忆 对话 不存在')
    assert.match(miss, /没有包含/)
    dispose()
    // 服务缺失显式报错
    const bareCtx = { commands: { register: (def) => (registered.push(def), () => {}) }, logger: { warn: () => {} } }
    registerCommands(bareCtx, {
      store, slots, memory,
      revision: () => store.version,
      toolWhitelist: () => ['memory'],
      channelDefaults: () => ({}),
      entryOfSession: () => 'pet-ai',
    })
    const bareCmd = registered.filter((d) => d.name === 'pet').at(-1)
    const bareResult = await bareCmd.handler({ agent, rawInput: '记忆 对话 x' })
    assert.match(bareResult.text, /对话日志不可用/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('D106 /pet 记忆 对话 <关键词>：回查直播事件行显示为「事件」（下播复盘），不误标助手', async () => {
  const { registerCommands } = await import('../package/dist/commands.js')
  const { PetStore } = await import('../package/dist/store.js')
  const { SlotManager } = await import('../package/dist/slots.js')
  const { MemoryStore } = await import('../package/dist/memory.js')
  const os = await import('node:os')
  const path = await import('node:path')
  const fs = await import('node:fs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-d106-cmd-'))
  try {
    const store = seededStore(Date.now(), dir)
    const slots = new SlotManager(store, { now: () => Date.now(), audit: () => {} })
    const memory = new MemoryStore(dir)
    const agent = { id: 'a', session: { id: 's' }, model: { select() {}, current() { return undefined } }, status: 'idle', ctx: {}, inject() {} }
    const registered = []
    const ctx = { commands: { register: (def) => (registered.push(def), () => {}) }, logger: { warn: () => {} } }
    const conversations = {
      search: (slotId, q, limit) => {
        assert.equal(slotId, 'default')
        if (q !== '火箭') return []
        return [{ at: Date.now(), sessionId: 'live-event:live:1:p0', entry: 'live:1:p0', role: 'event', text: '[礼物] 老板 送了 火箭×1', seq: 1 }]
      },
    }
    registerCommands(ctx, {
      store, slots, memory, conversations,
      revision: () => store.version,
      toolWhitelist: () => ['memory'],
      channelDefaults: () => ({}),
      entryOfSession: () => 'pet-ai',
    })
    const petCmd = registered.find((d) => d.name === 'pet')
    const hit = (await petCmd.handler({ agent, rawInput: '记忆 对话 火箭' })).text
    assert.match(hit, /命中 1 条/)
    assert.match(hit, /\[直播 1·礼物\] 事件: \[礼物\] 老板 送了 火箭/)
    assert.doesNotMatch(hit, /助手: /, '事件行不误标为助手')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
