/**
 * dsh-pet-suite chat.ts 单测（M2.2）：SSE 帧格式、请求体校验、client_msg_id 幂等
 * 标记扫描、TurnGate 状态机（landed → claimed(turn) → settled 的发射规则）、
 * hub 轮次仲裁选主。运行：node --test pet-suite/test/
 *
 * 事件形状对照 0.2.2-rc.5 实测（docs/persistence-catalog + duet 实证）：
 *   session/event: user/message{data.source.rpcId} / tool/call{turn,callId,name,arguments}
 *                  / tool/result{turn,message:{toolCallId,isError}} / turn/end{turn,reason.kind}
 *   agent/assistant-stream payload {agent, frame}，frame{type:'chunk',turn,chunk:{type,text}}
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HEARTBEAT_MS,
  WATCHDOG_MS,
  DEADLINE_MS,
  MAX_TEXT,
  MAX_CLIENT_MSG_ID,
  REQUEST_PREFIX,
  sseFrame,
  sseComment,
  validateMessageBody,
  hasRequestMarker,
  requestIdOf,
  pickClaimForTurn,
  TurnGate,
} from '../package/dist/chat.js'

const AGENT_S1 = { id: 'agent-a', session: { id: 's1' } }

test('常量契约（SSE 心跳/看门狗/上限）', () => {
  assert.equal(HEARTBEAT_MS, 15_000)
  assert.equal(WATCHDOG_MS, 180_000)
  assert.equal(DEADLINE_MS, 900_000)
  assert.equal(MAX_TEXT, 20_000)
  assert.equal(MAX_CLIENT_MSG_ID, 128)
  assert.equal(REQUEST_PREFIX, 'pet-')
})

test('sseFrame: event + data(JSON) + 空行结尾', () => {
  assert.equal(sseFrame('token', { text: '你' }), 'event: token\ndata: {"text":"你"}\n\n')
  assert.equal(sseFrame('done', { reason: 'completed', turn: 3 }), 'event: done\ndata: {"reason":"completed","turn":3}\n\n')
})

test('sseComment: 心跳注释帧', () => {
  assert.equal(sseComment('ping'), ': ping\n\n')
})

test('validateMessageBody: 合法体（trim 归一）', () => {
  const r = validateMessageBody({ text: '  你好  ', client_msg_id: ' m-1 ' })
  assert.deepEqual(r, { ok: true, text: '你好', clientMsgId: 'm-1' })
})

test('validateMessageBody: 各类非法体显式报错', () => {
  for (const body of [null, undefined, 42, 'str', [], {}]) {
    const r = validateMessageBody(body)
    assert.equal(r.ok, false, `body=${JSON.stringify(body)}`)
    assert.ok(r.code && r.message, '需要 code + message')
  }
  assert.equal(validateMessageBody({ client_msg_id: 'm' }).code, 'missing-text')
  assert.equal(validateMessageBody({ text: '   ', client_msg_id: 'm' }).code, 'missing-text')
  assert.equal(validateMessageBody({ text: 'hi' }).code, 'missing-client-msg-id')
  assert.equal(validateMessageBody({ text: 'hi', client_msg_id: '  ' }).code, 'missing-client-msg-id')
  assert.equal(validateMessageBody({ text: 'x'.repeat(MAX_TEXT + 1), client_msg_id: 'm' }).code, 'text-too-large')
  assert.equal(validateMessageBody({ text: 'hi', client_msg_id: 'x'.repeat(MAX_CLIENT_MSG_ID + 1) }).code, 'client-msg-id-too-large')
})

test('requestIdOf: pet- 前缀 + client_msg_id', () => {
  assert.equal(requestIdOf('m-1'), 'pet-m-1')
})

test('hasRequestMarker: data.source.rpcId 命中（duet 实测形状）', () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: 'pet-m-9' } } },
  ]
  assert.equal(hasRequestMarker(events, 'pet-m-9'), true)
  assert.equal(hasRequestMarker(events, 'pet-m-8'), false)
})

test('hasRequestMarker: data.message.source.rpcId 兜底形状', () => {
  const events = [{ type: 'user/message', data: { message: { source: { rpcId: 'pet-m-1' } } } }]
  assert.equal(hasRequestMarker(events, 'pet-m-1'), true)
})

test('hasRequestMarker: 垃圾事件容忍 + 扫描上限', () => {
  const events = [null, 'x', 3, { type: 'user/message' }, { data: null }]
  assert.equal(hasRequestMarker(events, 'pet-x'), false)
  const tail = [{ type: 'user/message', data: { source: { rpcId: 'pet-deep' } } }]
  const many = [...Array.from({ length: 1_500 }, (_, i) => ({ type: 'user/message', data: { source: { rpcId: `pet-${i}` } } })), ...tail]
  assert.equal(hasRequestMarker(many, 'pet-deep'), true)
})

test('pickClaimForTurn: 最老 landed 未认领优先', () => {
  const mk = (landed, state) => ({ gate: { landed, state, turn: undefined } })
  const a = mk(true, 'landed')
  const b = mk(true, 'landed')
  const c = mk(true, 'claimed')
  const d = mk(false, 'awaiting')
  assert.equal(pickClaimForTurn([d, c, a, b]), a, '跳过 awaiting/claimed，取最老 landed')
  assert.equal(pickClaimForTurn([d, c]), undefined, '无可认领 → undefined')
  assert.equal(pickClaimForTurn([]), undefined)
  const settled = mk(true, 'settled')
  assert.equal(pickClaimForTurn([settled]), undefined, 'settled 不再参与')
})

test('TurnGate: 初始 awaiting，rpcId 命中 → landed（无发射）', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  assert.equal(gate.state, 'awaiting')
  const emits = gate.feedSessionEvent({ type: 'user/message', data: { source: { rpcId: 'pet-m-1' } } })
  assert.deepEqual(emits, [])
  assert.equal(gate.state, 'landed')
})

test('TurnGate: 他人 user/message 不落位', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.feedSessionEvent({ type: 'user/message', data: { source: { rpcId: 'pet-other' } } })
  assert.equal(gate.state, 'awaiting')
})

test('TurnGate: agent/inbox/spliced（queue 模式先于 turn/start）落位', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  // 实测事件序：inbox/spliced → turn/start → user/message；落位必须赶在 claim 前
  gate.feedSessionEvent({
    type: 'agent/inbox/spliced',
    data: { target: 'next-turn', start: 0, inserted: [{ content: [], source: { kind: 'user', rpcId: 'pet-m-1' }, role: 'user' }] },
  })
  assert.equal(gate.state, 'landed')
  gate.claim(7)
  gate.feedStream({ id: 'a', session: { id: 's1' } }, { type: 'start', attemptId: 'at9', revision: 1, turn: 7, step: 1 })
  assert.deepEqual(
    gate.feedStream({ id: 'a', session: { id: 's1' } }, { type: 'chunk', attemptId: 'at9', revision: 1, index: 0, time: 0, chunk: { type: 'text-delta', text: '嗨' } }),
    [{ event: 'token', data: { text: '嗨' } }],
  )
})

test('TurnGate: 他人 inbox/spliced / 无 inserted 不落位', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.feedSessionEvent({ type: 'agent/inbox/spliced', data: { inserted: [{ source: { rpcId: 'pet-other' } }] } })
  gate.feedSessionEvent({ type: 'agent/inbox/spliced', data: { removedCount: 1, inserted: [] } })
  gate.feedSessionEvent({ type: 'agent/inbox/spliced' })
  assert.equal(gate.state, 'awaiting')
})

test('TurnGate: start 帧登记 attemptId；chunk 按 attemptId 放行（真实帧形状）', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.feedSessionEvent({ type: 'user/message', data: { source: { rpcId: 'pet-m-1' } } })
  const chunkOf = (attemptId, chunk) => ({ type: 'chunk', attemptId, revision: 1, index: 0, time: 0, chunk })
  assert.deepEqual(gate.feedStream(AGENT_S1, chunkOf('at1', { type: 'text-delta', text: '早' })), [], '未认领不发射')
  gate.claim(3)
  assert.equal(gate.state, 'claimed')
  assert.equal(gate.turn, 3)
  // chunk 帧没有 turn 字段（实测）——start 之前 chunk 一律拒绝
  assert.deepEqual(gate.feedStream(AGENT_S1, chunkOf('at1', { type: 'text-delta', text: '你' })), [])
  assert.deepEqual(gate.feedStream(AGENT_S1, { type: 'start', attemptId: 'at1', revision: 1, turn: 3, step: 1 }), [])
  assert.deepEqual(gate.feedStream(AGENT_S1, chunkOf('at1', { type: 'text-delta', text: '你' })), [{ event: 'token', data: { text: '你' } }])
  assert.deepEqual(gate.feedStream(AGENT_S1, chunkOf('at1', { type: 'text-delta', text: '好' })), [{ event: 'token', data: { text: '好' } }])
  // 他人 attempt（turn 不符的 start）不放行
  assert.deepEqual(gate.feedStream(AGENT_S1, { type: 'start', attemptId: 'at2', revision: 1, turn: 4, step: 1 }), [])
  assert.deepEqual(gate.feedStream(AGENT_S1, chunkOf('at2', { type: 'text-delta', text: 'x' })), [])
  assert.deepEqual(gate.feedStream(AGENT_S1, { type: 'end', attemptId: 'at1', revision: 1, index: 2, outcome: { kind: 'committed', eventType: 'assistant/message', seq: 9 } }), [], 'end 帧不发射')
})

test('TurnGate: reasoning-delta / tool-call-delta chunk 不发射（text-delta 之外全静默）', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.claim(2)
  gate.feedStream(AGENT_S1, { type: 'start', attemptId: 'a', revision: 1, turn: 2, step: 1 })
  assert.deepEqual(gate.feedStream(AGENT_S1, { type: 'chunk', attemptId: 'a', revision: 1, index: 0, time: 0, chunk: { type: 'reasoning-delta', text: '想' } }), [])
  assert.deepEqual(gate.feedStream(AGENT_S1, { type: 'chunk', attemptId: 'a', revision: 1, index: 1, time: 0, chunk: { type: 'tool-call-delta', id: 't1', argumentsDelta: '{}' } }), [])
  assert.deepEqual(gate.feedStream(AGENT_S1, { type: 'chunk', attemptId: 'a', revision: 1, index: 2, time: 0, chunk: { type: 'text-delta', text: '' } }), [], '空 text 不发射')
})

test('TurnGate: 会话不匹配（session.id 与 agent.id 回退）不发射', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.claim(1)
  gate.feedStream(AGENT_S1, { type: 'start', attemptId: 'a', revision: 1, turn: 1, step: 1 })
  assert.deepEqual(gate.feedStream({ id: 'a', session: { id: 's2' } }, { type: 'chunk', attemptId: 'a', revision: 1, index: 0, time: 0, chunk: { type: 'text-delta', text: 'x' } }), [])
  assert.deepEqual(gate.feedStream({ id: 'agent-s1' }, { type: 'chunk', attemptId: 'a', revision: 1, index: 0, time: 0, chunk: { type: 'text-delta', text: 'x' } }), [])
})

test('TurnGate: tool/call → tool{phase:call}（arguments 截断），他人轮忽略', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.claim(3)
  assert.deepEqual(gate.feedSessionEvent({ type: 'tool/call', data: { turn: 3, callId: 'c1', name: 'memory', arguments: '{"q":"鲸鱼"}' } }), [
    { event: 'tool', data: { phase: 'call', name: 'memory', callId: 'c1', arguments: '{"q":"鲸鱼"}' } },
  ])
  assert.deepEqual(gate.feedSessionEvent({ type: 'tool/call', data: { turn: 9, callId: 'c2', name: 'x', arguments: '{}' } }), [])
  const long = 'a'.repeat(2_100)
  const [emit] = gate.feedSessionEvent({ type: 'tool/call', data: { turn: 3, callId: 'c3', name: 'x', arguments: long } })
  assert.ok(emit.data.arguments.startsWith('a'.repeat(2_000)))
  assert.ok(emit.data.arguments.includes('truncated'), '截断标记')
})

test('TurnGate: tool/result → tool{phase:result,isError}', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.claim(3)
  assert.deepEqual(
    gate.feedSessionEvent({ type: 'tool/result', data: { turn: 3, message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'boom' }] } } }),
    [{ event: 'tool', data: { phase: 'result', callId: 'c1', isError: true } }],
  )
  assert.deepEqual(gate.feedSessionEvent({ type: 'tool/result', data: { turn: 4, message: { toolCallId: 'c2', isError: false } } }), [])
})

test('TurnGate: turn/end 匹配 → done + settled；reason 映射', () => {
  for (const [kind, expect] of [['completed', 'completed'], ['aborted', 'aborted'], ['weird', 'unknown']]) {
    const gate = new TurnGate('s1', 'pet-m-1')
    gate.feedSessionEvent({ type: 'user/message', data: { source: { rpcId: 'pet-m-1' } } })
    gate.claim(7)
    const emits = gate.feedSessionEvent({ type: 'turn/end', data: { turn: 7, reason: { kind } } })
    assert.deepEqual(emits, [{ event: 'done', data: { reason: expect, turn: 7 } }])
    assert.equal(gate.state, 'settled')
  }
})

test('TurnGate: turn/end error → 显式 error 事件（带宿主 message/code，红线 7）', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.feedSessionEvent({ type: 'user/message', data: { source: { rpcId: 'pet-m-1' } } })
  gate.claim(7)
  const emits = gate.feedSessionEvent({
    type: 'turn/end',
    data: { turn: 7, reason: { kind: 'error', error: { code: 'PI_AI_ERROR', message: '服务繁忙，稍后再试' } } },
  })
  assert.deepEqual(emits, [{ event: 'error', data: { code: 'PI_AI_ERROR', message: '服务繁忙，稍后再试' } }])
  assert.equal(gate.state, 'settled')
  // 宿主没给 message/code 也要有兜底文案（不静默）
  const gate2 = new TurnGate('s2', 'pet-m-2')
  gate2.feedSessionEvent({ type: 'user/message', data: { source: { rpcId: 'pet-m-2' } } })
  gate2.claim(1)
  const bare = gate2.feedSessionEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } })
  assert.equal(bare[0].event, 'error')
  assert.equal(bare[0].data.code, 'turn-error')
  assert.match(bare[0].data.message, /回合失败/)
})

test('TurnGate: turn/end 不匹配 / 未认领时忽略', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.feedSessionEvent({ type: 'user/message', data: { source: { rpcId: 'pet-m-1' } } })
  assert.deepEqual(gate.feedSessionEvent({ type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } }), [], '未认领忽略')
  assert.equal(gate.state, 'landed')
  gate.claim(6)
  assert.deepEqual(gate.feedSessionEvent({ type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } }), [], '轮次不符忽略')
  assert.equal(gate.state, 'claimed')
})

test('TurnGate: settled 后一切事件静默', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  gate.claim(1)
  gate.feedStream(AGENT_S1, { type: 'start', attemptId: 'a', revision: 1, turn: 1, step: 1 })
  gate.feedSessionEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.deepEqual(gate.feedStream(AGENT_S1, { type: 'chunk', attemptId: 'a', revision: 1, index: 0, time: 0, chunk: { type: 'text-delta', text: 'x' } }), [])
  assert.deepEqual(gate.feedSessionEvent({ type: 'tool/call', data: { turn: 1, callId: 'c', name: 'n', arguments: '{}' } }), [])
  assert.deepEqual(gate.feedSessionEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }), [])
  assert.equal(gate.state, 'settled')
})

test('TurnGate: 垃圾事件容忍', () => {
  const gate = new TurnGate('s1', 'pet-m-1')
  for (const garbage of [null, undefined, 'x', 3, {}, { type: 'user/message' }, { type: 'turn/end' }]) {
    gate.feedSessionEvent(garbage)
  }
  assert.equal(gate.state, 'awaiting')
  gate.claim(1)
  assert.deepEqual(gate.feedStream(null, null), [])
  assert.deepEqual(gate.feedStream(AGENT_S1, null), [])
})
