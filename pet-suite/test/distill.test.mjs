/**
 * distill.ts 单测（M1.5 / D63）：owner 喂料过滤（群会话不进，红线 3）、增量游标
 * 幂等、includeToday 语义（自动=今天之前 / 手动=含今天）、7 天窗口截断、JSON 双产物
 * 解析与落盘（真 MemoryStore）、失败显式留痕（lastStatus/审计，红线 7）、隐藏蒸馏
 * 会话惰性建/重建、自动触发判定（daily 过点 / 攒够条数 / 失败重试静默窗）。
 * 生成链用注入缝 distillGenerate（假生成器，零出网）；真链失败路径单测覆盖。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PetStore } from '../package/dist/store.js'
import { MemoryStore } from '../package/dist/memory.js'
import { ChatHub } from '../package/dist/chat.js'
import {
  DistillService,
  isOwnerEntry,
  ownerSessionsForSlot,
  collectFeed,
  buildDistillPrompt,
  parseDistillOutput,
  passedDaily,
  autoDueSlots,
  isDistillRunning,
  DISTILL_TICK_MS,
} from '../package/dist/distill.js'

// ── 夹具 ──────────────────────────────────────────────────────────────────

function tmpDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

/** 真 PetStore + 绑定：default 档挂 pet-ai（owner）、qq-private（owner）、qq-group:42（群）。 */
function makeStore(dir) {
  const store = new PetStore(Date.now(), dir)
  store.mutate((draft) => {
    const cardId = Object.keys(draft.cards)[0]
    draft.bindings['pet-ai'] = { slotId: 'default', cardId }
    draft.bindings['qq-private'] = { slotId: 'default', cardId }
    draft.bindings['qq-group:42'] = { slotId: 'default', cardId }
    draft.sessionMap['pet-ai|default'] = { sessionId: 'sess-pet', createdAt: Date.now(), cardId }
    draft.sessionMap['qq-private|default'] = { sessionId: 'sess-priv', createdAt: Date.now(), cardId }
    draft.sessionMap['qq-group:42|default'] = { sessionId: 'sess-grp', createdAt: Date.now(), cardId }
  })
  return store
}

/** 会话事件（projectEvent 可识别形状）：user/message 的 content 直接在 data.content
 *  （块数组或字符串；M3.1 会话日志实证形状）。 */
function userEvent(seq, time, text) {
  return { type: 'user/message', seq, time, data: { content: [{ type: 'text', text }], source: { kind: 'user' } } }
}
function assistantEvent(seq, time, text) {
  return { type: 'assistant/message', seq, time, data: { message: { content: [{ type: 'text', text }] } } }
}

/** 三个会话的假 sessionQuery；可按会话注入事件与失败。 */
function makeSessionQuery(sessions) {
  return {
    readSurface: async (id) => {
      if (!(id in sessions)) throw new Error('SESSION_QUERY_SESSION_NOT_FOUND')
      return { events: sessions[id] ?? [] }
    },
  }
}

function makeDeps(store, memory, sessions, extra = {}) {
  const created = []
  const deps = {
    store,
    memory,
    sessionController: {
      create: async (request) => {
        const sessionId = `sess-distill-${created.length + 1}`
        created.push({ sessionId, request })
        return { sessionId }
      },
      rename: async ({ sessionId, title }) => {
        created.find((c) => c.sessionId === sessionId).title = title
        return { title }
      },
    },
    workspaceController: { create: async ({ path }) => ({ workspace: { workspaceId: `ws-${path.length}` } }) },
    workspacePath: () => 'F:/ws/whale',
    agentPreset: () => 'pet-chat',
    chainDefault: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }),
    config: () => ({ enabled: false, dailyAt: '04:00', everyMessages: 40 }),
    sessionQuery: makeSessionQuery(sessions),
    chat: new ChatHub(),
    distillGenerate: async () => JSON.stringify({ summary: '假摘要', facts: [{ key: '喜好', value: '蓝色' }] }),
    log: () => {},
    ...extra,
  }
  return { deps, created }
}

// ── owner 喂料与日窗 ──────────────────────────────────────────────────────

test('owner 喂料：群会话不进喂料（红线 3 保守化）；群绑定档无 owner 会话 = 空', () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const ids = ownerSessionsForSlot(store.get(), 'default')
    assert.deepEqual([...ids].sort(), ['sess-pet', 'sess-priv'], '群会话 sess-grp 被排除')
    assert.equal(isOwnerEntry('pet-ai'), true)
    assert.equal(isOwnerEntry('qq-private'), true)
    assert.equal(isOwnerEntry('qq-group:42'), false)
    assert.equal(isOwnerEntry('dm:10001'), false)
    assert.equal(isOwnerEntry('live:1'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('collectFeed：增量游标幂等 + tool 行与空文本跳过；includeToday=false 排除今天', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const now = new Date('2026-11-29T12:00:00').getTime()
    const today = new Date('2026-11-29T10:00:00').getTime()
    const yesterday = new Date('2026-11-28T10:00:00').getTime()
    const sessions = {
      'sess-pet': [userEvent(1, yesterday, '昨天的话'), assistantEvent(2, yesterday, '昨天的回复'), { type: 'tool/result', seq: 3, time: yesterday, data: { message: { content: [{ type: 'text', text: '工具行' }] } } }, userEvent(4, today, '今天的话')],
      'sess-priv': [],
    }
    const { deps } = makeDeps(store, memory, sessions)
    const first = await collectFeed(deps, 'default', {}, now)
    assert.equal(first.hasNew, true)
    assert.equal(first.rows.length, 2, 'tool 行被跳过；今天的行被排除（自动窗口）')
    assert.equal(first.nextCursors['sess-pet'], 2, '游标只推进到已处理日（seq=4 属今天，不推进）')
    const again = await collectFeed(deps, 'default', first.nextCursors, now)
    assert.equal(again.hasNew, false, '重跑 = 游标内零新行')
    const manual = await collectFeed(deps, 'default', first.nextCursors, now, true)
    assert.equal(manual.hasNew, true)
    assert.equal(manual.rows.length, 1, '手动窗口显式包含今天')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('collectFeed：7 天上限截断（其余留到下次，不静默丢）+ 单日行数上限', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const now = new Date('2026-11-30T12:00:00').getTime()
    const sessions = {}
    const events = []
    let seq = 1
    for (let d = 1; d <= 9; d++) {
      const time = new Date(Date.UTC(2026, 10, d, 2)).getTime() // UTC+8 的本地 11-0d 日 10:00
      events.push(userEvent(seq++, time, `第 ${d} 天的话`))
    }
    sessions['sess-pet'] = events
    sessions['sess-priv'] = []
    const { deps } = makeDeps(store, memory, sessions)
    const feed = await collectFeed(deps, 'default', {}, now)
    assert.equal(feed.hasNew, true)
    assert.ok(feed.truncated, '截断显式警告')
    assert.match(feed.truncated, /积压 9 天/)
    const days = new Set(feed.rows.map((r) => new Date(r.row.time).toISOString().slice(0, 10)))
    assert.equal(days.size <= 7, true, '窗口 ≤7 天')
    // 游标只推进被处理日的行——剩余两天的行下次还在
    const next = await collectFeed(deps, 'default', feed.nextCursors, now)
    assert.equal(next.hasNew, true, '剩余积压仍在窗口外等着')
    assert.ok(!next.truncated, '剩余 ≤7 天不再截断')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── 提示词与解析 ──────────────────────────────────────────────────────────

test('buildDistillPrompt：日期头 + 主人/助手角色 + 截断尾注；不调用工具指令在内', () => {
  const rows = [
    { sessionId: 's', row: { seq: 1, time: new Date('2026-11-28T09:05:00').getTime(), role: 'user', text: '帮我记一下我最喜欢的颜色是蓝色' } },
    { sessionId: 's', row: { seq: 2, time: new Date('2026-11-28T09:06:00').getTime(), role: 'assistant', text: '好的，已记住。' } },
  ]
  const prompt = buildDistillPrompt('default', '2026-11-28', rows, '积压 9 天，本次只处理最早 7 天')
  assert.match(prompt, /【2026-11-28 对话记录｜档：default】/)
  assert.match(prompt, /\[09:05\] 主人: 帮我记一下/)
  assert.match(prompt, /\[09:06\] 助手: 好的，已记住。/)
  assert.match(prompt, /只输出一个 JSON 对象/)
  assert.match(prompt, /不要调用任何工具/)
  assert.match(prompt, /积压 9 天/)
})

test('parseDistillOutput：容忍前后杂讯；缺 summary / 坏 JSON 显式抛错', () => {
  const good = parseDistillOutput('好的，这是结果：\n{"summary": "聊了颜色", "facts": [{"key": "喜好", "value": "蓝色"}, {"key": "", "value": "无效项"}]}\n希望有帮助')
  assert.equal(good.summary, '聊了颜色')
  assert.equal(good.facts.length, 1, 'key/value 任一为空的事实被丢弃')
  assert.equal(good.facts[0].value, '蓝色')
  assert.throws(() => parseDistillOutput('没有 JSON'), /没有 JSON 对象/)
  assert.throws(() => parseDistillOutput('{"summary": ""}'), /缺 summary/)
  assert.throws(() => parseDistillOutput('{"summary": "x", "facts": [坏}]'), /不是合法 JSON/)
})

// ── DistillService 端到端（假生成器） ──────────────────────────────────────

test('runSlot：假生成器产物落盘（真 MemoryStore）+ 游标推进 + 重跑幂等', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const now = new Date('2026-11-29T04:10:00').getTime()
    const yesterday = new Date('2026-11-28T10:00:00').getTime()
    const sessions = {
      'sess-pet': [userEvent(1, yesterday, '我最喜欢的颜色是蓝色'), assistantEvent(2, yesterday, '已记住')],
      'sess-priv': [userEvent(1, yesterday, '另外我对花生过敏')],
    }
    const { deps, created } = makeDeps(store, memory, sessions, { clock: () => now })
    const service = new DistillService(deps)
    const outcome = await service.runSlot('default')
    assert.equal(outcome.ok, true, outcome.message)
    assert.equal(outcome.summaries, 1)
    assert.equal(outcome.facts, 1)
    const stats = memory.stats('default')
    assert.equal(stats.summaries, 1, 'L2 日摘要落盘（M1.5 验收：条数增长）')
    assert.equal(stats.facts, 1, 'L3 事实落盘')
    assert.match(stats.latestSummary ?? '', /假摘要/)
    // 隐藏蒸馏会话：建 + 打标题 + 状态留痕
    assert.equal(created.length, 1)
    assert.equal(created[0].title, '鲸鱼娘｜default｜记忆蒸馏')
    assert.equal(created[0].request.agentPreset, 'pet-chat')
    const st = store.distillState('default')
    assert.equal(st.distillSessionId, created[0].sessionId)
    assert.equal(st.lastStatus, 'ok')
    // 重跑：游标内零新行 → empty 且不重复写
    const again = await service.runSlot('default')
    assert.equal(again.ok, true)
    assert.equal(again.code, 'empty')
    assert.equal(memory.stats('default').summaries, 1, '幂等：不重复写')
    assert.equal(created.length, 1, '第二次运行复用常驻蒸馏会话')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runSlot：生成器抛错 = 显式 error 留痕（store + 审计），不写任何产物', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const yesterday = new Date('2026-11-28T10:00:00').getTime()
    const sessions = { 'sess-pet': [userEvent(1, yesterday, '一句话')], 'sess-priv': [] }
    const { deps } = makeDeps(store, memory, sessions, {
      distillGenerate: async () => { throw new Error('ACCOUNT_QUOTA: 余额不足') },
      clock: () => new Date('2026-11-29T04:10:00').getTime(),
    })
    const service = new DistillService(deps)
    const outcome = await service.runSlot('default')
    assert.equal(outcome.ok, false)
    assert.equal(outcome.code, 'distill-failed')
    assert.match(outcome.message, /ACCOUNT_QUOTA/)
    assert.equal(memory.stats('default').summaries, 0, '失败不写产物')
    const st = store.distillState('default')
    assert.equal(st.lastStatus, 'error')
    assert.match(st.lastError ?? '', /ACCOUNT_QUOTA/)
    const audit = store.get().audit.filter((a) => a.action === 'memory.distill')
    assert.equal(audit.length, 1)
    assert.equal(audit[0].result, 'error')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runSlot：坏 JSON 输出 = 显式失败；并发第二次 = busy；档不存在显式报错', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const yesterday = new Date('2026-11-28T10:00:00').getTime()
    const sessions = { 'sess-pet': [userEvent(1, yesterday, '一句话')], 'sess-priv': [] }
    const { deps } = makeDeps(store, memory, sessions, {
      distillGenerate: async () => '我觉得聊得挺好的，不需要 JSON',
      clock: () => new Date('2026-11-29T04:10:00').getTime(),
    })
    const service = new DistillService(deps)
    const bad = await service.runSlot('default')
    assert.equal(bad.ok, false)
    assert.match(bad.message, /没有 JSON 对象/)
    const missing = await service.runSlot('no-such-slot')
    assert.equal(missing.ok, false)
    assert.equal(missing.code, 'slot-missing')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runSlot：busy 并发保护（生成器挂起期间第二次调用返回 busy，释放后恢复）', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const yesterday = new Date('2026-11-28T10:00:00').getTime()
    const sessions = { 'sess-pet': [userEvent(1, yesterday, '一句话')], 'sess-priv': [] }
    let release
    const { deps } = makeDeps(store, memory, sessions, {
      distillGenerate: () => new Promise((resolve) => { release = resolve }),
      clock: () => new Date('2026-11-29T04:10:00').getTime(),
    })
    const service = new DistillService(deps)
    const first = service.runSlot('default') // 挂起（生成器等 release）
    const second = await service.runSlot('default')
    assert.equal(second.ok, false)
    assert.equal(second.code, 'busy')
    assert.equal(isDistillRunning('default'), true)
    // 第一次运行是异步走的：等它真正到达生成器（release 被赋值）再放行
    for (let i = 0; i < 100 && typeof release !== 'function'; i++) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.equal(typeof release, 'function', '第一个运行已到达生成器')
    release(JSON.stringify({ summary: '释放后完成', facts: [] }))
    const done = await first
    assert.equal(done.ok, true, '释放后第一个运行正常收尾')
    assert.equal(isDistillRunning('default'), false, 'running 表已清（不污染后续用例）')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runSlot：真链失败路径（sessionController.prompt 缺失）→ collector fail → 显式 error', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const yesterday = new Date('2026-11-28T10:00:00').getTime()
    const sessions = { 'sess-pet': [userEvent(1, yesterday, '一句话')], 'sess-priv': [] }
    const { deps } = makeDeps(store, memory, sessions, {
      distillGenerate: undefined,
      sessionController: { create: async () => ({ sessionId: 'sess-x' }), rename: async () => ({}) },
      clock: () => new Date('2026-11-29T04:10:00').getTime(),
    })
    const service = new DistillService(deps)
    const outcome = await service.runSlot('default')
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /prompt 服务不可用|prompt-failed|蒸馏失败/)
    assert.equal(store.distillState('default').lastStatus, 'error')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runSlot：蒸馏会话被删（readSurface 404）→ 重建；workspacePath 为空显式报错', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const yesterday = new Date('2026-11-28T10:00:00').getTime()
    // sess-old 不注册进 fake sessionQuery → readSurface 抛 NOT_FOUND = 会话已被删
    const sessions = { 'sess-pet': [userEvent(1, yesterday, '一句话')], 'sess-priv': [] }
    store.mutate((draft) => { draft.distill.default = { cursors: {}, distillSessionId: 'sess-old' } })
    const { deps, created } = makeDeps(store, memory, sessions, { clock: () => new Date('2026-11-29T04:10:00').getTime() })
    const service = new DistillService(deps)
    const outcome = await service.runSlot('default')
    assert.equal(outcome.ok, true)
    assert.equal(created.length, 1, '旧会话读不到 → 重建')
    assert.equal(store.distillState('default').distillSessionId, created[0].sessionId)
    // workspacePath 空：显式报错（红线 7）
    const empty = makeDeps(makeStore(tmpDir('pet-distill-')), memory, sessions, {
      workspacePath: () => '',
      workspaceController: undefined,
      clock: () => new Date('2026-11-29T04:10:00').getTime(),
    })
    empty.deps.store.mutate((draft) => {
      draft.bindings['pet-ai'] = { slotId: 'default', cardId: Object.keys(draft.cards)[0] }
      draft.sessionMap['pet-ai|default'] = { sessionId: 'sess-pet', createdAt: Date.now(), cardId: Object.keys(draft.cards)[0] }
    })
    const svc2 = new DistillService(empty.deps)
    const outcome2 = await svc2.runSlot('default')
    assert.equal(outcome2.ok, false)
    assert.match(outcome2.message, /workspacePath 为空/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── 自动触发判定 ──────────────────────────────────────────────────────────

test('passedDaily：过点判定 + 非法时刻不触发', () => {
  const noon = new Date('2026-11-29T12:00:00').getTime()
  const early = new Date('2026-11-29T03:59:00').getTime()
  assert.equal(passedDaily('04:00', noon), true)
  assert.equal(passedDaily('04:00', early), false)
  assert.equal(passedDaily('4:05', noon), true)
  assert.equal(passedDaily('', noon), false)
  assert.equal(passedDaily('zz', noon), false)
})

test('autoDueSlots：enabled=false 永不自动；过 dailyAt 或攒够条数触发；失败 6h 静默窗', async () => {
  const dir = tmpDir('pet-distill-')
  try {
    const store = makeStore(dir)
    const memory = new MemoryStore(dir)
    const now = new Date('2026-11-29T12:00:00').getTime()
    const yesterday = new Date('2026-11-28T10:00:00').getTime()
    const sessions = { 'sess-pet': [userEvent(1, yesterday, '一句话')], 'sess-priv': [] }
    const { deps } = makeDeps(store, memory, sessions, { clock: () => now })
    assert.deepEqual(await autoDueSlots(deps, now), [], '出厂 enabled=false')
    const on = { ...deps, config: () => ({ enabled: true, dailyAt: '04:00', everyMessages: 40 }) }
    assert.deepEqual(await autoDueSlots(on, now), ['default'], '过 dailyAt 触发')
    const evening = { ...on, config: () => ({ enabled: true, dailyAt: '20:00', everyMessages: 1 }) }
    assert.deepEqual(await autoDueSlots(evening, now), ['default'], '没到 dailyAt 但攒够条数（every=1）')
    const bigEvery = { ...on, config: () => ({ enabled: true, dailyAt: '20:00', everyMessages: 40 }) }
    assert.deepEqual(await autoDueSlots(bigEvery, now), [], '条数不够且没到点')
    // 失败 6h 静默窗
    store.mutate((draft) => {
      draft.distill.default = { cursors: {}, lastRunAt: now - 3600_000, lastStatus: 'error', lastError: 'x' }
    })
    assert.deepEqual(await autoDueSlots(on, now), [], '失败后 6h 内不自动重试')
    store.mutate((draft) => {
      draft.distill.default = { cursors: {}, lastRunAt: now - 7 * 3600_000, lastStatus: 'error', lastError: 'x' }
    })
    assert.deepEqual(await autoDueSlots(on, now), ['default'], '静默窗过后恢复')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('DISTILL_TICK_MS = 15 分钟（tick 周期常量在位）', () => {
  assert.equal(DISTILL_TICK_MS, 15 * 60_000)
})
