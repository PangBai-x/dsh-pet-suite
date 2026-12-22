/**
 * dsh-pet-suite qq-onebot.ts 单测（M5 第一刀 / D60）：
 * token 进 URL、action echo 回执（retcode ≠ 0 显式拒绝）、10s 超时（注入
 * 定时器）、断线重连退避序列（注入定时器）、stop 停机语义、心跳记账、
 * send_private_msg / send_group_msg 帧形状。ws 实现全替身，无真网络。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { OnebotTransport } from '../package/dist/qq-onebot.js'

class FakeWebSocket {
  static instances = []
  constructor(url) {
    this.url = url
    this.handlers = {}
    this.sent = []
    this.closeCalls = []
    FakeWebSocket.instances.push(this)
  }
  addEventListener(type, cb) {
    ;(this.handlers[type] ??= []).push(cb)
    if (type === 'open') queueMicrotask(() => cb({}))
  }
  send(data) {
    this.sent.push(data)
    // 替身协议端总是及时回执（真实 OneBot 行为），echo 原样带回
    const frame = JSON.parse(data)
    queueMicrotask(() => this.emit('message', {
      data: JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 }, echo: frame.echo }),
    }))
  }
  close(code, reason) {
    this.closeCalls.push({ code, reason })
  }
  emit(type, ev) {
    for (const cb of this.handlers[type] ?? []) cb(ev)
  }
}

function fakeTimers() {
  const timers = []
  let seq = 0
  return {
    setTimeoutImpl: (cb, ms) => { const t = { id: ++seq, cb, ms }; timers.push(t); return t },
    clearTimeoutImpl: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1) },
    pending: () => [...timers],
    fire(ms) {
      const t = timers.find((x) => x.ms === ms)
      assert.ok(t, `没有 ms=${ms} 的待触发定时器（待触发：${timers.map((x) => x.ms).join(',')}）`)
      timers.splice(timers.indexOf(t), 1)
      t.cb()
    },
  }
}

function makeTransport({ token = 'tok', backoffMs = [1_000, 2_000, 5_000], clock = () => 0, overrides = {} } = {}) {
  const events = []
  const logs = []
  const timers = fakeTimers()
  const t = new OnebotTransport({
    url: 'ws://127.0.0.1:3001',
    token,
    onEvent: (frame) => events.push(frame),
    log: (message) => logs.push(message),
    WebSocketImpl: FakeWebSocket,
    backoffMs,
    clock,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
    ...overrides,
  })
  return { t, events, logs, timers }
}

const flush = () => new Promise((r) => setImmediate(r))

test('token 进 URL query（?access_token=）；无 token 不带 query', async () => {
  FakeWebSocket.instances.length = 0
  const { t } = makeTransport()
  t.start()
  await flush()
  assert.equal(t.state, 'connected')
  assert.equal(FakeWebSocket.instances.length, 1)
  assert.equal(FakeWebSocket.instances[0].url, 'ws://127.0.0.1:3001?access_token=tok')

  FakeWebSocket.instances.length = 0
  const bare = makeTransport({ token: '' })
  bare.t.start()
  await flush()
  assert.equal(FakeWebSocket.instances[0].url, 'ws://127.0.0.1:3001')
})

test('sendAction：echo 帧形状 + 回执 resolve（retcode=0）', async () => {
  FakeWebSocket.instances.length = 0
  const { t } = makeTransport()
  t.start()
  await flush()
  const result = await t.sendAction('send_group_msg', { group_id: 42, message: 'hi' })
  const ws = FakeWebSocket.instances[0]
  assert.equal(ws.sent.length, 1)
  const out = JSON.parse(ws.sent[0])
  assert.equal(out.action, 'send_group_msg')
  assert.deepEqual(out.params, { group_id: 42, message: 'hi' })
  assert.match(out.echo, /^pet-qq-\d+$/)
  assert.deepEqual(result, { message_id: 1 })
})

test('sendAction：retcode ≠ 0 显式拒绝（红线 7）', async () => {
  FakeWebSocket.instances.length = 0
  const { t } = makeTransport()
  t.start()
  await flush()
  const ws = FakeWebSocket.instances[0]
  const sent = ws.sent
  ws.send = (data) => sent.push(data) // 关掉自动回执
  const q = t.sendAction('send_private_msg', { user_id: 1, message: 'x' })
  const out = JSON.parse(sent[0])
  ws.emit('message', { data: JSON.stringify({ status: 'failed', retcode: 1200, echo: out.echo }) })
  await assert.rejects(q, /retcode=1200/)
})

test('sendAction：10s 无回执超时；迟到回执落日志不崩', async () => {
  FakeWebSocket.instances.length = 0
  const { t, timers, logs } = makeTransport()
  t.start()
  await flush()
  const ws = FakeWebSocket.instances[0]
  const sent = ws.sent
  ws.send = (data) => sent.push(data) // 关掉自动回执
  const p = t.sendAction('send_private_msg', { user_id: 1, message: 'x' })
  const echo = JSON.parse(sent[0]).echo
  timers.fire(10_000)
  await assert.rejects(p, /超时/)
  // 迟到的回执：无人认领 → 日志留痕（不静默）
  ws.emit('message', { data: JSON.stringify({ retcode: 0, data: {}, echo }) })
  await flush()
  assert.ok(logs.some((m) => m.includes('迟到')), `应有迟到日志：${logs.join(' | ')}`)
})

test('sendPrivateText / sendGroupMsg 帧形状；未连接时 sendAction 拒绝', async () => {
  FakeWebSocket.instances.length = 0
  const { t } = makeTransport()
  await assert.rejects(t.sendAction('anything', {}), /连接未建立/)

  t.start()
  await flush()
  await t.sendPrivateText(10000, '你好')
  await t.sendGroupText(42, '大家好')
  const frames = FakeWebSocket.instances[0].sent.map((s) => JSON.parse(s))
  assert.equal(frames[0].action, 'send_private_msg')
  assert.deepEqual(frames[0].params, { user_id: 10000, message_type: 'private', message: '你好' })
  assert.equal(frames[1].action, 'send_group_msg')
  assert.deepEqual(frames[1].params, { group_id: 42, message: '大家好' })
})

test('断线重连：退避序列 1s → 2s → 5s；成功 open 后归零；reconnects 计数', async () => {
  FakeWebSocket.instances.length = 0
  const { t, timers } = makeTransport()
  t.start()
  await flush()
  // 连续失败（close 在下一次 open 微任务跑完前发出）→ 退避逐级抬升
  FakeWebSocket.instances[0].emit('close', { code: 1006 })
  assert.equal(t.state, 'connecting')
  assert.equal(timers.pending()[0].ms, 1_000)
  timers.fire(1_000)
  FakeWebSocket.instances[1].emit('close', { code: 1006 })
  assert.equal(timers.pending()[0].ms, 2_000)
  timers.fire(2_000)
  FakeWebSocket.instances[2].emit('close', { code: 1006 })
  assert.equal(timers.pending()[0].ms, 5_000)
  assert.equal(t.reconnects, 3)

  // 第 4 次连上（open）→ backoffIndex 归零；之后断线重新从 1s 起
  timers.fire(5_000)
  await flush()
  assert.equal(t.state, 'connected')
  FakeWebSocket.instances[3].emit('close', { code: 1006 })
  assert.equal(timers.pending()[0].ms, 1_000)
  assert.equal(t.reconnects, 4)
})

test('stop：待发 action 显式拒绝、重连定时器清空、之后 close 不再排重连', async () => {
  FakeWebSocket.instances.length = 0
  const { t, timers } = makeTransport()
  t.start()
  await flush()
  const p = t.sendAction('send_group_msg', {})
  t.stop()
  await assert.rejects(p, /传输已停止/)
  assert.equal(timers.pending().length, 0)
  assert.equal(t.state, 'disconnected')
  assert.ok(FakeWebSocket.instances[0].closeCalls.length > 0)

  // 停机后再 close：不再排重连（stopped 幂等）
  FakeWebSocket.instances[0].emit('close', { code: 1000 })
  assert.equal(timers.pending().length, 0)
  t.start() // stopped 后 start 不再起连接
  await flush()
  assert.equal(FakeWebSocket.instances.length, 1)
})

test('心跳记账 + 事件转发；非 JSON 帧留痕忽略', async () => {
  FakeWebSocket.instances.length = 0
  let now = 0
  const { t, events, logs } = makeTransport({ clock: () => now })
  t.start()
  await flush()
  const ws = FakeWebSocket.instances[0]
  const hb = { post_type: 'meta_event', meta_event_type: 'heartbeat', time: 1 }
  ws.emit('message', { data: JSON.stringify(hb) })
  assert.equal(t.lastHeartbeatAt, 0)
  now = 123_456
  ws.emit('message', { data: JSON.stringify(hb) })
  assert.equal(t.lastHeartbeatAt, 123_456)
  assert.equal(events.length, 2, '心跳也原样转发给上层')

  ws.emit('message', { data: 'not json' })
  assert.ok(logs.some((m) => m.includes('非JSON')), `应留痕：${logs.join(' | ')}`)
  assert.equal(events.length, 2)
})

test('ws 构造即抛（地址非法）→ 进重连退避，状态 connecting', () => {
  class Boom {
    constructor() { throw new Error('boom') }
  }
  const { t, timers, logs } = makeTransport({ overrides: { WebSocketImpl: Boom } })
  t.start()
  assert.equal(t.state, 'connecting')
  assert.equal(timers.pending().length, 1)
  assert.ok(logs.some((m) => m.includes('构造失败')), `应留痕：${logs.join(' | ')}`)
})

test('无 WebSocket 运行环境 → 显式 error 状态（不静默）', () => {
  const { t, logs } = makeTransport({ overrides: { WebSocketImpl: null } })
  t.start()
  assert.equal(t.state, 'error')
  assert.ok(logs.some((m) => m.includes('WebSocket')), `应留痕：${logs.join(' | ')}`)
})

test('sendPrivateRecord / sendGroupRecord 帧形状（D61 语音输出）：record 段 + base64:// file', async () => {
  FakeWebSocket.instances.length = 0
  const { t } = makeTransport()
  await assert.rejects(t.sendAction('anything', {}), /连接未建立/)

  t.start()
  await flush()
  await t.sendPrivateRecord(10000, 'base64://AAAA')
  await t.sendGroupRecord(42, 'base64://BBBB')
  const frames = FakeWebSocket.instances[0].sent.map((s) => JSON.parse(s))
  assert.equal(frames[0].action, 'send_private_msg')
  assert.deepEqual(frames[0].params, {
    user_id: 10000,
    message_type: 'private',
    message: [{ type: 'record', data: { file: 'base64://AAAA' } }],
  })
  assert.equal(frames[1].action, 'send_group_msg')
  assert.deepEqual(frames[1].params, {
    group_id: 42,
    message: [{ type: 'record', data: { file: 'base64://BBBB' } }],
  })
})
