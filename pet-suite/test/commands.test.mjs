/**
 * dsh-pet-suite commands.ts 纯函数单测：/pet 中文子命令路由。
 * 平台事实：dsh-commands 只收小写 ASCII 命令名，中文 UX 落在 /pet 子命令（设计稿 §9.3 修订）。
 * 运行：node --test pet-suite/test/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { routePetInput, entryOfSessionFromStore } from '../package/dist/commands.js'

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
  const store = new PetStore(Date.now(), dir)
  const slots = new SlotManager(store, { now: () => Date.now(), audit: () => {} })
  const memory = new MemoryStore()
  const channelDefaults = { 'qq-onebot': { search: 'off', reasoning: 'low' } }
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

  // 出厂兜底没走到：通道配置了 qq-onebot off/low → 默认即此（来源=通道）
  assert.match(await run('状态'), /搜索：off（通道默认）· 推理：low（通道默认）/)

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
