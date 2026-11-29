/**
 * dsh-pet-suite qq.ts 单测（M5 第一刀 / D60）：row 装配（缺 core 拒绝 / volatile
 * 热更新重建传输）+ 收消息全管线（真实 ChatHub + 假 sessionController + 假 ws
 * 协议端）——主人私聊成功回复、生成失败显式降级、prompt 被拒、未绑档 D22 静默、
 * 群 @ 触发与 <untrusted> 包裹、同用户冷却、忙线 owner depth-1 待办重放、
 * 幂等重放不回失败、回复钳制随配置。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { ChatHub, requestIdOf } from '../package/dist/chat.js'
import { setPetCore } from '../package/dist/coreregistry.js'
import { SlotNotConfiguredError } from '../package/dist/sessionmap.js'
import {
  QqServiceImpl,
  apply,
  getQqService,
  normalizeQqConfig,
  setQqService,
} from '../package/dist/qq.js'

class FakeWebSocket {
  static instances = []
  constructor(url) {
    this.url = url
    this.handlers = {}
    this.sent = []
    FakeWebSocket.instances.push(this)
  }
  addEventListener(type, cb) {
    ;(this.handlers[type] ??= []).push(cb)
    if (type === 'open') queueMicrotask(() => cb({}))
  }
  send(data) {
    this.sent.push(data)
    // 替身协议端即时回执（真实 OneBot 行为）：deliver 的 await 才能走完
    const frame = JSON.parse(data)
    queueMicrotask(() => this.emit('message', {
      data: JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 }, echo: frame.echo }),
    }))
  }
  close() {}
  emit(type, ev) {
    for (const cb of this.handlers[type] ?? []) cb(ev)
  }
}
globalThis.WebSocket = FakeWebSocket // qq.ts 的 syncTransport 走全局 WebSocket

function rawCfg() {
  return {
    onebot: { enabled: true, wsUrl: 'ws://127.0.0.1:3001', token: 'tok', tokenEnv: '' },
    adminQqs: [10000],
    gate: { requireAt: true, perGroupPerMinute: 6, userCooldownSec: 60, maxReplyChars: 50 },
    outputMode: 'text',
    unboundNotice: false,
  }
}

function makeCore() {
  const behavior = { throw: null, sessionId: 'sess-1' }
  const resolveCalls = []
  return {
    behavior,
    resolveCalls,
    chat: new ChatHub(),
    sessions: {
      resolve: async (entry) => {
        resolveCalls.push(entry)
        if (behavior.throw) throw behavior.throw
        return { sessionId: behavior.sessionId, created: false }
      },
    },
  }
}

function makeCtx(prompts, { promptErrorRef = { current: null } } = {}) {
  const logs = []
  const volatileHandlers = []
  return {
    logs,
    volatileHandlers,
    logger: { info: (m) => logs.push(String(m)), warn: (m) => logs.push(`WARN ${String(m)}`) },
    sessionController: {
      prompt: async (req, signal) => {
        if (promptErrorRef.current) throw promptErrorRef.current
        prompts.push(req)
      },
    },
    on: (event, cb) => {
      if (event === 'loader/volatile-update') volatileHandlers.push(cb)
      return {}
    },
    effect: () => {},
  }
}

async function waitFor(fn, { timeout = 2_000, step = 10 } = {}) {
  const start = Date.now()
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() - start > timeout) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, step))
  }
}

const flush = () => new Promise((r) => setImmediate(r))

async function makeHarness({ config = rawCfg(), prompts = [], promptErrorRef = { current: null } } = {}) {
  const core = makeCore()
  const ctx = makeCtx(prompts, { promptErrorRef })
  const impl = new QqServiceImpl(core, ctx, core.chat, normalizeQqConfig(config))
  impl.syncTransport()
  await waitFor(() => impl.status().connection.state === 'connected')
  const ws = FakeWebSocket.instances.at(-1)
  const sent = () => ws.sent.map((s) => JSON.parse(s))
  return { impl, hub: core.chat, ctx, core, ws, sent, promptErrorRef }
}

/** 模拟宿主把一条会话从落位到收尾的事件序（chat.ts 契约）。 */
function driveGeneration(hub, sessionId, requestId, { text = '好的呀', reason = 'completed', turn = 1 } = {}) {
  hub.onSessionEvent({ id: sessionId }, { type: 'agent/inbox/spliced', data: { inserted: [{ source: { rpcId: requestId } }] } })
  hub.onSessionEvent({ id: sessionId }, { type: 'turn/start', data: { turn } })
  hub.onStream({ session: { id: sessionId } }, { type: 'start', turn, attemptId: 'a1' })
  if (text) hub.onStream({ session: { id: sessionId } }, { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text } })
  hub.onSessionEvent({ id: sessionId }, { type: 'turn/end', data: { turn, reason: { kind: reason } } })
}

function privFrame(userId, messageId, text) {
  return { post_type: 'message', message_type: 'private', self_id: 888, user_id: userId, message_id: messageId, message: text }
}

function groupFrame(userId, messageId, text) {
  return { post_type: 'message', message_type: 'group', self_id: 888, user_id: userId, group_id: 42, message_id: messageId, message: text }
}

/* ------------------------------------------------- 全链成功 */

test('主人私聊全链：prompt 形状 + 完成后私聊回复 + 计数', async () => {
  const prompts = []
  const { impl, hub, sent } = await makeHarness({ prompts })
  await impl.handleFrame(privFrame(10000, 1001, '你好'))
  await waitFor(() => prompts.length === 1)
  assert.equal(prompts[0].requestId, 'pet-qq-1001')
  assert.equal(prompts[0].sessionId, 'sess-1')
  assert.equal(prompts[0].mode, 'queue')

  driveGeneration(hub, 'sess-1', 'pet-qq-1001', { text: '你好呀，今天过得怎么样？' })
  await waitFor(() => impl.status().counters.replied === 1)
  const out = sent()[0]
  assert.equal(out.action, 'send_private_msg')
  assert.deepEqual(out.params, { user_id: 10000, message_type: 'private', message: '你好呀，今天过得怎么样？' })
  const st = impl.status()
  assert.deepEqual(st.counters, { received: 1, replied: 1, dropped: 0, unbound: 0, failed: 0 })
})

/* ------------------------------------------------- 显式失败路径（红线 7） */

test('turn/end reason=error → 显式「生成失败」回复，不静默', async () => {
  const prompts = []
  const { impl, hub, sent } = await makeHarness({ prompts })
  await impl.handleFrame(privFrame(10000, 1002, '讲个笑话'))
  await waitFor(() => prompts.length === 1)
  driveGeneration(hub, 'sess-1', 'pet-qq-1002', { text: '', reason: 'error' })
  await waitFor(() => sent().length > 0)
  assert.match(sent()[0].params.message, /^生成失败：回合结束（reason=error）$/)
  assert.equal(impl.status().counters.failed, 1)
  assert.equal(impl.status().counters.replied, 0)
})

test('prompt 被拒 → 显式降级回复；忙线窗已关（下一条消息能正常走）', async () => {
  const prompts = []
  const { impl, hub, sent, promptErrorRef } = await makeHarness({ prompts, promptErrorRef: { current: new Error('账户额度不足') } })
  await impl.handleFrame(privFrame(10000, 1003, '你好'))
  await waitFor(() => sent().length > 0)
  assert.match(sent()[0].params.message, /生成失败：账户额度不足/)
  assert.equal(impl.status().counters.failed, 1)
  assert.equal(prompts.length, 0)

  // 第二条消息：不卡忙线窗（collector 失败收尾已 endTurn），可正常发起生成
  promptErrorRef.current = null
  await impl.handleFrame(privFrame(10000, 1004, '第二条'))
  await waitFor(() => prompts.length === 1)
  driveGeneration(hub, 'sess-1', 'pet-qq-1004', { text: '答二' })
  await waitFor(() => sent().length >= 2)
  assert.equal(sent()[1].params.message, '答二')
})

/* ------------------------------------------------- D22 未绑档 */

test('未绑档：静默丢弃 + 计数，零自动建档，无 prompt 无回复', async () => {
  const prompts = []
  const { impl, core, sent } = await makeHarness({ prompts })
  core.behavior.throw = new SlotNotConfiguredError('入口未绑档')
  await impl.handleFrame(privFrame(10000, 1005, '你好'))
  assert.equal(impl.status().counters.unbound, 1)
  assert.equal(prompts.length, 0)
  await flush()
  assert.equal(sent().length, 0)
  assert.ok(core.resolveCalls.includes('qq-private'))
})

test('未绑档 + unboundNotice：主人私聊给提示（群内始终静默）', async () => {
  const prompts = []
  const cfg = rawCfg()
  cfg.unboundNotice = true
  const { impl, core, sent } = await makeHarness({ config: cfg, prompts })
  core.behavior.throw = new SlotNotConfiguredError('入口未绑档')
  await impl.handleFrame(privFrame(10000, 1006, '你好'))
  await waitFor(() => sent().length > 0)
  assert.match(sent()[0].params.message, /未绑定档/)
  // 群内不提示
  await impl.handleFrame(groupFrame(10000, 1007, '[CQ:at,qq=888] 在吗'))
  await flush()
  assert.equal(sent().length, 1)
})

/* ------------------------------------------------- 群闸门 + 红线 3 */

test('群内：非 @ 丢弃；@ 后 <untrusted> 包裹进 prompt，回复回群', async () => {
  const prompts = []
  const { impl, hub, sent } = await makeHarness({ prompts })
  await impl.handleFrame(groupFrame(2001, 2001, '大家怎么看'))
  assert.equal(prompts.length, 0)
  assert.equal(impl.status().counters.dropped, 1)

  await impl.handleFrame(groupFrame(2001, 2002, '[CQ:at,qq=888] 帮我查天气'))
  await waitFor(() => prompts.length === 1)
  assert.equal(prompts[0].requestId, 'pet-qq-2002')
  assert.match(JSON.stringify(prompts[0].content), /<untrusted>/)
  assert.match(JSON.stringify(prompts[0].content), /帮我查天气/)

  driveGeneration(hub, 'sess-1', 'pet-qq-2002', { text: '今天晴。' })
  await waitFor(() => sent().length > 0)
  const out = sent()[0]
  assert.equal(out.action, 'send_group_msg')
  assert.equal(out.params.group_id, 42)
  assert.equal(out.params.message, '今天晴。')
})

test('同用户冷却在管线里生效（首条回复后 60s 内第二条丢弃）', async () => {
  const prompts = []
  const { impl, hub, sent } = await makeHarness({ prompts })
  await impl.handleFrame(groupFrame(2003, 3001, '[CQ:at,qq=888] 一'))
  await waitFor(() => prompts.length === 1)
  driveGeneration(hub, 'sess-1', 'pet-qq-3001', { text: '答一' })
  // 等 replied 计数（commitReply 在其后同步执行），别只等 ws.sent（回执是微任务）
  await waitFor(() => impl.status().counters.replied === 1)

  await impl.handleFrame(groupFrame(2003, 3002, '[CQ:at,qq=888] 二'))
  assert.equal(prompts.length, 1, '冷却中的消息不再发起生成')
  assert.equal(impl.status().counters.dropped, 1)
  await flush()
  assert.equal(sent().length, 1, '冷却中的消息没有回复')
})

/* ------------------------------------------------- 忙线 owner 待办 */

test('忙线：owner 消息入 depth-1 待办，前回合收尾后自动重放', async () => {
  const prompts = []
  const { impl, hub, sent } = await makeHarness({ prompts })
  // A 入队（不完成）
  await impl.handleFrame(privFrame(10000, 4001, '第一句'))
  await waitFor(() => prompts.length === 1)
  // B 忙线 → 待办
  await impl.handleFrame(privFrame(10000, 4002, '第二句'))
  assert.equal(prompts.length, 1, '忙线中不发起第二次生成')
  assert.equal(impl.status().counters.dropped, 1)
  assert.ok(impl.status().gate.entries.some((e) => e.key === 'qq-private' && e.ownerPending), '主人待办在窗口里')

  // A 完成 → A 回复 + B 自动重放生成 + 回复
  driveGeneration(hub, 'sess-1', 'pet-qq-4001', { text: '答一' })
  await waitFor(() => prompts.length === 2)
  assert.equal(prompts[1].requestId, 'pet-qq-4002')
  driveGeneration(hub, 'sess-1', 'pet-qq-4002', { text: '答二' })
  await waitFor(() => impl.status().counters.replied === 2)
  assert.equal(sent()[0].params.message, '答一')
  assert.equal(sent()[1].params.message, '答二')
})

/* ------------------------------------------------- 幂等重放 */

test('重复 message_id：不再发起生成、不回失败（幂等重放不是失败）', async () => {
  const prompts = []
  const { impl, hub, sent } = await makeHarness({ prompts })
  await impl.handleFrame(privFrame(10000, 5001, '你好'))
  await waitFor(() => prompts.length === 1)
  driveGeneration(hub, 'sess-1', 'pet-qq-5001', { text: '答' })
  await waitFor(() => sent().length === 1)

  await impl.handleFrame(privFrame(10000, 5001, '你好')) // OneBot 重发
  await flush()
  assert.equal(prompts.length, 1)
  assert.equal(sent().length, 1)
  assert.equal(impl.status().counters.failed, 0)
})

/* ------------------------------------------------- dm-other 不包裹 */

test('私聊非 owner（dm-other）：独立入口、prompt 不包裹 untrusted', async () => {
  const prompts = []
  const { impl, core, hub, sent } = await makeHarness({ prompts })
  await impl.handleFrame(privFrame(2001, 6001, '在吗'))
  await waitFor(() => prompts.length === 1)
  assert.ok(core.resolveCalls.includes('dm:2001'))
  assert.doesNotMatch(JSON.stringify(prompts[0].content), /<untrusted>/)
  driveGeneration(hub, 'sess-1', 'pet-qq-6001', { text: '在的' })
  await waitFor(() => sent().length === 1)
})

/* ------------------------------------------------- 配置面 */

test('回复钳制随 maxReplyChars 配置生效', async () => {
  const prompts = []
  const cfg = rawCfg()
  cfg.gate.maxReplyChars = 10
  const { impl, hub, sent } = await makeHarness({ config: cfg, prompts })
  await impl.handleFrame(privFrame(10000, 7001, '长一点的句子'))
  await waitFor(() => prompts.length === 1)
  driveGeneration(hub, 'sess-1', 'pet-qq-7001', { text: '一二三四五六七八九十十一十二十三' })
  await waitFor(() => sent().length === 1)
  const reply = sent()[0].params.message
  assert.ok(reply.length <= 11, `实际 ${reply.length}：${reply}`)
  assert.match(reply, /…$/)
})

test('outputMode=voice：显式留痕「未实现」并按 text 发（D60 范围裁定）', async () => {
  const cfg = rawCfg()
  cfg.outputMode = 'voice'
  const prompts = []
  const { impl, ctx, hub, sent } = await makeHarness({ config: cfg, prompts })
  assert.equal(impl.status().voicePending, true)
  assert.ok(ctx.logs.some((m) => m.includes('尚未实现')), `应留痕：${ctx.logs.join(' | ')}`)
  await impl.handleFrame(privFrame(10000, 7002, '你好'))
  await waitFor(() => prompts.length === 1)
  driveGeneration(hub, 'sess-1', 'pet-qq-7002', { text: '答' })
  await waitFor(() => sent().length === 1)
  assert.equal(sent()[0].action, 'send_private_msg', '仍按文本发')
})

/* ------------------------------------------------- row 装配 */

test('apply：core 未就绪 = 有界轮询等待（boot 装载竞态），core 出现后自动挂载', async () => {
  setPetCore(undefined)
  const prompts = []
  const core = makeCore()
  const ctx = makeCtx(prompts)
  try {
    apply(ctx, rawCfg())
    assert.equal(getQqService(), undefined, 'core 未就绪时先不挂载（也不 throw——并行 fiber 竞态）')
    setPetCore(core)
    await waitFor(() => getQqService() !== undefined, { timeout: 1_000 })
    assert.equal(getQqService()?.status().enabled, true)
  } finally {
    const svc = getQqService()
    if (svc) svc.stop()
    setQqService(undefined)
    setPetCore(undefined)
  }
})

test('apply：装配成功 + volatile 热更新（改地址重连 / 关闭停机）', async () => {
  const prompts = []
  const core = makeCore()
  const ctx = makeCtx(prompts)
  setPetCore(core)
  try {
    const cfg = rawCfg()
    apply(ctx, cfg)
    const svc = getQqService()
    assert.ok(svc, '服务已注册')
    assert.equal(svc.status().enabled, true)
    await waitFor(() => svc.status().connection.state === 'connected')
    const before = FakeWebSocket.instances.length

    // volatile：改 ws 地址 → 传输重建（热重连）
    cfg.onebot.wsUrl = 'ws://127.0.0.1:3999'
    for (const cb of ctx.volatileHandlers) cb()
    await waitFor(() => FakeWebSocket.instances.length > before)
    assert.equal(svc.status().connection.url, 'ws://127.0.0.1:3999')

    // volatile：关闭 → 传输停
    cfg.onebot.enabled = false
    for (const cb of ctx.volatileHandlers) cb()
    assert.equal(svc.status().connection.state, 'disconnected')
    assert.equal(svc.status().enabled, false)
  } finally {
    const svc = getQqService()
    if (svc) svc.stop()
    setQqService(undefined)
    setPetCore(undefined)
  }
})
