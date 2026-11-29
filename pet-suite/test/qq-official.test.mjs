/**
 * dsh-pet-suite qq-official.ts 单测（M5 收尾刀 / D70）：
 * token 获取/缓存/提前刷新/401 强刷、网关拉取与回落、ws op 状态机（10→2→READY→
 * 心跳→11）、op9 退避重连、官方事件归一（群 @ / C2C / <@…> 剥离）、REST 发送
 * 形状（msg_id/msg_seq 递增）、HTTP 200 body code≠0 显式报错、stop 清理。
 * 全替身零真网（fetch/WebSocket/clock/定时器全注入，qq-onebot.test.mjs 同口径）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { OfficialTransport, QQ_GROUP_C2C_INTENTS, parseOfficialDispatch } from '../package/dist/qq-official.js'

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
  }
  close(code, reason) {
    this.closeCalls.push({ code, reason })
  }
  emit(type, ev) {
    for (const cb of this.handlers[type] ?? []) cb(ev)
  }
  /** 测试驱动：模拟服务端下发一帧。 */
  serverSend(frame) {
    this.emit('message', { data: JSON.stringify(frame) })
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

const flush = () => new Promise((r) => setImmediate(r))

/**
 * fetch 替身：按 URL 路由应答并记账（token/gateway/send）。
 * sendReply 可以是函数（(body) => ({status, json})）或固定对象。
 */
function fakeFetch({ onCall } = {}) {
  const calls = []
  const impl = async (url, init = {}) => {
    const call = { url: String(url), init, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body }
    calls.push(call)
    const route = (u) => (u.includes('/app/getAppAccessToken') ? 'token' : u.includes('/gateway/bot') ? 'gateway' : u.includes('/messages') ? 'send' : 'other')
    const kind = route(call.url)
    const respond = () => {
      if (kind === 'token') return { status: 200, json: { access_token: 'tok-1', expires_in: 7200 } }
      if (kind === 'gateway') return { status: 200, json: { url: 'ws://127.0.0.1:9001/websocket' } }
      return { status: 200, json: { id: 'sent-1', timestamp: '2026-11-30T00:00:00+08:00' } }
    }
    const answer = onCall ? (onCall(call) ?? respond()) : respond()
    if (typeof answer.json !== 'object') throw new Error('fakeFetch 需返回 json 对象')
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.json,
    }
  }
  return { calls, impl }
}

function makeTransport({ clock = () => 0, fetch: fetchish, onCall, overrides = {} } = {}) {
  const messages = []
  const logs = []
  const timers = fakeTimers()
  const fetchh = fetchish ?? fakeFetch({ onCall })
  const t = new OfficialTransport({
    appId: '100001',
    appSecret: 'secret-x',
    onEvent: (message) => messages.push(message),
    log: (message) => logs.push(message),
    WebSocketImpl: FakeWebSocket,
    fetchImpl: fetchh.impl,
    clock,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
    ...overrides,
  })
  return { t, messages, logs, timers, calls: fetchh.calls }
}

/** 标准接入：start → token/gateway fetch → open → hello → 期望 identify 已发 → READY。 */
async function connect(t, ws, { helloInterval = 45_000 } = {}) {
  t.start()
  await flush()
  await flush()
  assert.equal(ws.sent.length, 0, 'open 后先等服务端 Hello，不抢发')
  ws.serverSend({ op: 10, d: { heartbeat_interval: helloInterval } })
  await flush()
  const identify = JSON.parse(ws.sent.at(-1))
  ws.serverSend({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess-1', user: { id: 'bot-1' } } })
  await flush()
  return identify
}

test('接入链：token 请求形状 → 网关拉取（带 QQBot 头）→ Hello→Identify（token 前缀 + intents + shard）→ READY 连接', async () => {
  FakeWebSocket.instances.length = 0
  const handle = makeTransport()
  handle.t.start()
  await flush()
  await flush()
  const tokenCall = handle.calls.find((c) => c.url.includes('/app/getAppAccessToken'))
  assert.ok(tokenCall, '先拿 token')
  assert.equal(tokenCall.init.method, 'POST')
  assert.deepEqual(JSON.parse(tokenCall.init.body), { appId: '100001', clientSecret: 'secret-x' }, 'token 请求体逐字（无 grantType）')
  const gwCall = handle.calls.find((c) => c.url.includes('/gateway/bot'))
  assert.equal(gwCall.headers.authorization, 'QQBot tok-1', '鉴权头 QQBot 前缀')
  const ws1 = FakeWebSocket.instances.at(-1)
  assert.equal(ws1.url, 'ws://127.0.0.1:9001/websocket', '用网关返回的 ws 地址')
  const identify = await connect(handle.t, ws1)
  assert.equal(handle.t.state, 'connected')
  assert.equal(identify.op, 2)
  assert.equal(identify.d.token, 'QQBot tok-1', 'Identify token 带 QQBot 前缀')
  assert.equal(identify.d.intents, QQ_GROUP_C2C_INTENTS)
  assert.equal(identify.d.intents, 33_554_432, 'GROUP_AND_C2C_EVENT = 1<<25')
  assert.deepEqual(identify.d.shard, [0, 1])
  assert.ok(handle.logs.some((l) => l.includes('Identify')), 'Identify 显式留痕')
})

test('token 缓存：发送不再重复获取；临期（<60s）自动刷新', async () => {
  FakeWebSocket.instances.length = 0
  let now = 0
  const handle = makeTransport({ clock: () => now })
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  await connect(handle.t, ws)
  const tokenCallsBefore = handle.calls.filter((c) => c.url.includes('/app/getAppAccessToken')).length
  ws.serverSend({ op: 0, t: 'GROUP_AT_MESSAGE_CREATE', s: 2, d: { id: 'm1', author: { id: 'u1' }, content: 'hi', group_openid: 'g1' } })
  await flush()
  await handle.t.sendGroupText('g1', '回复', { msgId: 'm1' })
  const tokenCallsAfter = handle.calls.filter((c) => c.url.includes('/app/getAppAccessToken')).length
  assert.equal(tokenCallsAfter, tokenCallsBefore, '有效期内发送不重复取 token')
  // 推进到临期（7200s - 60s 之内）→ 下一发自动刷新
  now = (7200 - 30) * 1000
  await handle.t.sendGroupText('g1', '回复二', { msgId: 'm1' })
  const tokenCallsFinal = handle.calls.filter((c) => c.url.includes('/app/getAppAccessToken')).length
  assert.equal(tokenCallsFinal, tokenCallsAfter + 1, '临期自动刷新')
  assert.equal(handle.t.tokenExpiresAt, (7200 - 30 + 7200) * 1000, '有效期按 expires_in 记账')
})

test('事件归一：群 @（剥 <@…> 段、atMe、openid 形态）与 C2C（私聊）', async () => {
  FakeWebSocket.instances.length = 0
  const handle = makeTransport()
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  await connect(handle.t, ws)
  ws.serverSend({ op: 0, t: 'GROUP_AT_MESSAGE_CREATE', s: 2, d: { id: 'm1', author: { id: 'u1' }, content: '<@!BOT_9> 你好呀', group_openid: 'g1' } })
  await flush()
  assert.deepEqual(handle.messages, [{
    kind: 'message', self: false, source: 'official', isGroup: true, messageId: 'm1',
    selfId: null, senderId: 'u1', groupId: 'g1', text: '你好呀', atMe: true, voice: null,
  }])
  ws.serverSend({ op: 0, t: 'C2C_MESSAGE_CREATE', s: 3, d: { id: 'm2', author: { user_openid: 'u2' }, content: '私聊正文' } })
  await flush()
  const c2c = handle.messages.at(-1)
  assert.equal(c2c.isGroup, false)
  assert.equal(c2c.senderId, 'u2')
  assert.equal(c2c.text, '私聊正文')
  assert.equal(c2c.atMe, false)
  // READY / RESUMED / 未知事件不进 onEvent
  const before = handle.messages.length
  ws.serverSend({ op: 0, t: 'SOMETHING_ELSE', s: 4, d: {} })
  await flush()
  assert.equal(handle.messages.length, before, '未知 dispatch 不归一不回调')
})

test('parseOfficialDispatch 直驱：senderId 宽容三字段 + 异常形状 null', async () => {
  const g = parseOfficialDispatch('GROUP_AT_MESSAGE_CREATE', { id: 7, author: { member_openid: 'u3' }, content: 'x', group_openid: 'g3' })
  assert.equal(g.senderId, 'u3')
  assert.equal(g.messageId, '7', '数字 id 也转字符串')
  assert.equal(parseOfficialDispatch('GROUP_AT_MESSAGE_CREATE', { author: {}, content: 'x' }), null, '无 senderId = null')
  assert.equal(parseOfficialDispatch('GROUP_AT_MESSAGE_CREATE', { author: { id: 'u' }, content: 'x' }), null, '无 group_openid = null')
  assert.equal(parseOfficialDispatch('C2C_MESSAGE_CREATE', { author: { user_openid: 'u' }, content: 'hi' })?.isGroup, false)
})

test('REST 发送形状：URL/头/msg_type=0/msg_id/msg_seq 递增（跨 msg_id 各自从 1）', async () => {
  FakeWebSocket.instances.length = 0
  const handle = makeTransport()
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  await connect(handle.t, ws)
  await handle.t.sendGroupText('g1', '第一条', { msgId: 'm1' })
  await handle.t.sendGroupText('g1', '第二条', { msgId: 'm1' })
  await handle.t.sendGroupText('g1', '别的消息', { msgId: 'm2' })
  await handle.t.sendPrivateText('u1', '私聊', { msgId: 'm3' })
  const sends = handle.calls.filter((c) => c.url.includes('/messages'))
  assert.equal(sends.length, 4)
  assert.equal(sends[0].url, 'https://api.bot.qq.com/v2/groups/g1/messages')
  assert.equal(sends[0].headers.authorization, 'QQBot tok-1')
  assert.deepEqual(JSON.parse(sends[0].init.body), { msg_type: 0, content: '第一条', msg_seq: 1, msg_id: 'm1' })
  assert.deepEqual(JSON.parse(sends[1].init.body), { msg_type: 0, content: '第二条', msg_seq: 2, msg_id: 'm1' }, '同 msg_id 递增')
  assert.deepEqual(JSON.parse(sends[2].init.body), { msg_type: 0, content: '别的消息', msg_seq: 1, msg_id: 'm2' }, '新 msg_id 从 1')
  assert.equal(sends[3].url, 'https://api.bot.qq.com/v2/users/u1/messages', '私聊端点')
  assert.equal(handle.t.pendingReplies, 3)
  // LRU：>200 条裁最旧
  for (let i = 0; i < 210; i++) handle.t.nextSeq(`bulk-${i}`)
  assert.ok(handle.t.pendingReplies <= 200, 'seq map 有界')
})

test('HTTP 200 但 body code≠0 → 显式报错（业务错误不看 HTTP 状态）', async () => {
  FakeWebSocket.instances.length = 0
  const handle = makeTransport({ onCall: (call) => (call.url.includes('/messages') ? { status: 200, json: { code: 40054007, message: '消息长度超限' } } : undefined) })
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  await connect(handle.t, ws)
  await assert.rejects(
    handle.t.sendGroupText('g1', 'x', { msgId: 'm1' }),
    /code=40054007 消息长度超限/,
    '业务错误显式抛（红线 7）',
  )
})

test('401 → 强刷 token 重试一次（重试 seq 递增不撞去重）', async () => {
  FakeWebSocket.instances.length = 0
  let sendCalls = 0
  const handle = makeTransport({
    onCall: (call) => {
      if (!call.url.includes('/messages')) return undefined
      sendCalls += 1
      return sendCalls === 1 ? { status: 401, json: { code: 100001, message: 'token invalid' } } : undefined
    },
  })
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  await connect(handle.t, ws)
  await handle.t.sendGroupText('g1', '重试后送达', { msgId: 'm1' })
  const sends = handle.calls.filter((c) => c.url.includes('/messages'))
  assert.equal(sends.length, 2, '失败一次 + 重试一次')
  assert.deepEqual(JSON.parse(sends[0].init.body).msg_seq, 1)
  assert.deepEqual(JSON.parse(sends[1].init.body).msg_seq, 2, '重试 seq 已递增（不撞 40054005）')
  const tokenCalls = handle.calls.filter((c) => c.url.includes('/app/getAppAccessToken'))
  assert.equal(tokenCalls.length, 2, '初始 + 强刷一次')
})

test('心跳：按 Hello 周期上行 op1（d=最新 s）；op11 记账；op9 → 退避重连', async () => {
  FakeWebSocket.instances.length = 0
  let now = 0
  const handle = makeTransport({ clock: () => (now += 1) })
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  await connect(handle.t, ws, { helloInterval: 45_000 })
  ws.serverSend({ op: 0, t: 'GROUP_AT_MESSAGE_CREATE', s: 7, d: { id: 'm1', author: { id: 'u1' }, content: 'x', group_openid: 'g1' } })
  await flush()
  handle.timers.fire(45_000)
  const heartbeat = JSON.parse(ws.sent.at(-1))
  assert.deepEqual(heartbeat, { op: 1, d: 7 }, '心跳带上最新序列号')
  ws.serverSend({ op: 11 })
  assert.ok(handle.t.lastHeartbeatAt > 0, 'op11 记账')
  // op9 → Invalid Session → 退避重连
  handle.timers.fire(45_000) // 清掉心跳定时器再触发重连路径（避免 pending 断言混入）
  ws.serverSend({ op: 9, d: {} })
  await flush()
  assert.equal(handle.t.state, 'connecting')
  assert.equal(handle.t.reconnects, 1)
  handle.timers.fire(1_000) // 退避表第一档
  for (let i = 0; i < 20 && FakeWebSocket.instances.length < 2; i++) await flush()
  assert.equal(FakeWebSocket.instances.length, 2, '已重连（新 ws 实例）')
})

test('stop 清理：心跳定时器摘除 + 状态 disconnected + 不再重连', async () => {
  FakeWebSocket.instances.length = 0
  const handle = makeTransport()
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  await connect(handle.t, ws)
  const heartbeats = handle.timers.pending().length
  assert.ok(heartbeats >= 1, '连接后有 心跳 定时器')
  handle.t.stop()
  assert.equal(handle.t.state, 'disconnected')
  assert.equal(handle.timers.pending().filter((x) => x.ms === 45_000).length, 0, '心跳定时器已摘')
  const reconn = handle.t.reconnects
  ws.emit('close', { code: 1000, reason: 'plugin-stop' })
  await flush()
  assert.equal(handle.t.reconnects, reconn, 'stop 后 close 不触发重连')
})

test('网关拉取失败回落官方常量 ws 地址；token 获取失败 → 退避重连留痕', async () => {
  FakeWebSocket.instances.length = 0
  const handle = makeTransport({
    onCall: (call) => (call.url.includes('/gateway/bot') ? { status: 502, json: { code: -1, message: 'bad gateway' } } : undefined),
  })
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  assert.equal(ws.url, 'wss://api.bot.qq.com/websocket', '回落常量地址')
  assert.ok(handle.logs.some((l) => l.includes('回落官方常量')), '回落显式留痕')

  const failHandle = makeTransport({
    fetch: fakeFetch({
      onCall: (call) => (call.url.includes('/app/getAppAccessToken') ? { status: 200, json: { code: 100016, message: 'invalid appid or secret' } } : undefined),
    }),
  })
  failHandle.t.start()
  await flush(); await flush(); await flush()
  assert.equal(failHandle.t.state, 'connecting', 'token 失败 = 退避等待（不是 error 也不是静默）')
  assert.equal(failHandle.t.reconnects, 1)
  assert.ok(failHandle.logs.some((l) => l.includes('100016')), '业务错误码进日志（红线 7）')
})

test('group-openid 含特殊字符时 URL 编码', async () => {
  FakeWebSocket.instances.length = 0
  const handle = makeTransport()
  handle.t.start()
  await flush(); await flush()
  const ws = FakeWebSocket.instances.at(-1)
  await connect(handle.t, ws)
  await handle.t.sendGroupText('g / ?=1', 'x', { msgId: 'm1' })
  const send = handle.calls.find((c) => c.url.includes('/messages'))
  assert.equal(send.url, 'https://api.bot.qq.com/v2/groups/g%20%2F%20%3F%3D1/messages')
})
