/**
 * dsh-pet-suite qq-gate.ts 单测（M5 第一刀 / D60）：
 * OneBot 11 事件解析（CQ 码 / segment 数组双形态、self 回声、@ 判定）、
 * trust 分级（红线 3 + 设计稿 §9.3 管理员判定）、D23 群闸门（@ 触发 /
 * 同用户冷却 / 单群滑动窗口 / 忙线 owner depth-1 待办）、回复钳制（≤50 字
 * 句边界）、<untrusted> 包裹接线（memory.ts 复用）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  clampReply,
  classifyTrust,
  parseOnebotFrame,
  QqGate,
} from '../package/dist/qq-gate.js'
import { wrapUntrusted } from '../package/dist/memory.js'

function frame(patch = {}) {
  return {
    post_type: 'message',
    message_type: 'group',
    self_id: 888,
    user_id: 10000,
    group_id: 42,
    message_id: 1001,
    message: 'hello',
    ...patch,
  }
}

/* ------------------------------------------------- parseOnebotFrame */

test('解析：CQ 码字符串形态（@ 我 / @ 他人 / @ 全体成员不算）', () => {
  const atMe = parseOnebotFrame(frame({ message: '[CQ:at,qq=888] 你好' }))
  assert.equal(atMe.kind, 'message')
  assert.equal(atMe.atMe, true)
  assert.equal(atMe.text, '你好')
  assert.equal(atMe.isGroup, true)
  assert.equal(atMe.groupId, 42)
  assert.equal(atMe.senderId, 10000)
  assert.equal(atMe.self, false)

  const atOther = parseOnebotFrame(frame({ message: '[CQ:at,qq=999] 在吗' }))
  assert.equal(atOther.atMe, false)
  assert.equal(atOther.text, '在吗')

  // @全体成员（qq=all）宁勿误：不触发
  const atAll = parseOnebotFrame(frame({ message: '[CQ:at,qq=all] 通知' }))
  assert.equal(atAll.atMe, false)
})

test('解析：segment 数组形态（OneBot 11 标准）+ 纯文本拼接', () => {
  const seg = parseOnebotFrame(frame({
    message: [
      { type: 'at', data: { qq: '888' } },
      { type: 'text', data: { text: ' 帮我查 ' } },
      { type: 'face', data: { id: '1' } },
      { type: 'text', data: { text: '天气' } },
    ],
  }))
  assert.equal(seg.atMe, true)
  assert.equal(seg.text, '帮我查 天气')
})

test('解析：self 回声（user_id === self_id）→ self=true', () => {
  const self = parseOnebotFrame(frame({ user_id: 888 }))
  assert.equal(self.self, true)
  const other = parseOnebotFrame(frame({ user_id: 999 }))
  assert.equal(other.self, false)
})

test('解析：私聊形态（message_type=private，groupId=null）', () => {
  const p = parseOnebotFrame(frame({ message_type: 'private', group_id: undefined }))
  assert.equal(p.isGroup, false)
  assert.equal(p.groupId, null)
  assert.equal(p.atMe, false)
  assert.equal(p.text, 'hello')
})

test('解析：message_id 数字与字符串都收；缺失为空串', () => {
  assert.equal(parseOnebotFrame(frame({ message_id: 777 })).messageId, '777')
  assert.equal(parseOnebotFrame(frame({ message_id: 'abc' })).messageId, 'abc')
  assert.equal(parseOnebotFrame(frame({ message_id: undefined })).messageId, '')
})

test('解析：meta 心跳 / 其它 post_type / 非对象 → meta / other / other', () => {
  assert.deepEqual(parseOnebotFrame({ post_type: 'meta_event', meta_event_type: 'heartbeat' }), { kind: 'meta', type: 'heartbeat' })
  assert.deepEqual(parseOnebotFrame({ post_type: 'request' }), { kind: 'other' })
  assert.deepEqual(parseOnebotFrame(null), { kind: 'other' })
  assert.deepEqual(parseOnebotFrame('x'), { kind: 'other' })
})

/* ------------------------------------------------- classifyTrust */

test('trust 分级：adminQqs = owner（群私同判）；群内非 owner / 私聊非 owner', () => {
  const admins = [10000]
  assert.equal(classifyTrust(10000, admins, true), 'owner')
  assert.equal(classifyTrust(10000, admins, false), 'owner')
  assert.equal(classifyTrust(2001, admins, true), 'group-other')
  assert.equal(classifyTrust(2001, admins, false), 'dm-other')
  assert.equal(classifyTrust(null, admins, true), 'group-other')
})

/* ------------------------------------------------- QqGate */

/** 闸门吃的是解析后的消息（ParsedQqMessage），不是原始 frame。 */
function atMsg(patch = {}) {
  return parseOnebotFrame(frame({ message: '[CQ:at,qq=888] hi', ...patch }))
}

test('闸门：空文本 → empty-text（@ 了也不接）', () => {
  const gate = new QqGate({ requireAt: true, perGroupPerMinute: 6, userCooldownSec: 60 })
  const d = gate.decide(atMsg({ message: '[CQ:at,qq=888]' }), 'group-other', 'qq-group:42')
  assert.deepEqual(d, { reply: false, reason: 'empty-text', pending: false })
})

test('闸门：群内 @ 触发（requireAt），私聊不需要 @', () => {
  const gate = new QqGate({ requireAt: true, perGroupPerMinute: 6, userCooldownSec: 60 })
  assert.equal(gate.decide(parseOnebotFrame(frame({ message: '不@' })), 'group-other', 'g').reason, 'at-required')
  assert.equal(gate.decide(atMsg(), 'group-other', 'g').reason, 'ok')
  const priv = parseOnebotFrame(frame({ message_type: 'private', group_id: undefined, message: '你好' }))
  assert.equal(gate.decide(priv, 'owner', 'qq-private').reason, 'ok')
})

test('闸门：同用户冷却（owner 豁免）—— 注入时钟可测', () => {
  let now = 0
  const gate = new QqGate({ requireAt: true, perGroupPerMinute: 6, userCooldownSec: 60 }, () => now)
  const msg = atMsg({ user_id: 2001 })
  assert.equal(gate.decide(msg, 'group-other', 'g').reason, 'ok')
  gate.commitReply(msg, 'group-other')
  now = 30_000
  assert.equal(gate.decide(atMsg({ user_id: 2001 }), 'group-other', 'g').reason, 'user-cooldown')
  now = 60_001
  assert.equal(gate.decide(atMsg({ user_id: 2001 }), 'group-other', 'g').reason, 'ok')
  // owner 只记冷却不生效：连发不受限
  const ownerMsg = atMsg({ user_id: 10000 })
  gate.commitReply(ownerMsg, 'owner')
  assert.equal(gate.decide(atMsg({ user_id: 10000 }), 'owner', 'g').reason, 'ok')
})

test('闸门：单群滑动窗口 ≤N/分钟；owner 回复不占窗口', () => {
  let now = 0
  const gate = new QqGate({ requireAt: true, perGroupPerMinute: 2, userCooldownSec: 60 }, () => now)
  gate.commitReply(atMsg({ user_id: 1 }), 'group-other')
  gate.commitReply(atMsg({ user_id: 2 }), 'group-other')
  // 窗口满：第三个人（无冷却记录）被限
  assert.equal(gate.decide(atMsg({ user_id: 3 }), 'group-other', 'g').reason, 'group-limit')
  // owner 不受窗口限制
  assert.equal(gate.decide(atMsg({ user_id: 10000 }), 'owner', 'g').reason, 'ok')
  // 1 分钟后窗口滑出
  now = 61_000
  assert.equal(gate.decide(atMsg({ user_id: 3 }), 'group-other', 'g').reason, 'ok')
})

test('闸门：忙线抑制（非 owner 丢弃；owner 入 depth-1 待办，新覆盖旧）', () => {
  let now = 0
  const gate = new QqGate({ requireAt: true, perGroupPerMinute: 6, userCooldownSec: 60 }, () => now)
  const first = atMsg({ user_id: 10000, message_id: 1 })
  const second = atMsg({ user_id: 10000, message_id: 2 })
  const third = atMsg({ user_id: 10000, message_id: 3 })

  gate.beginTurn('qq-group:42')
  assert.deepEqual(gate.decide(atMsg({ user_id: 5 }), 'group-other', 'qq-group:42'), { reply: false, reason: 'busy', pending: false })
  assert.deepEqual(gate.decide(first, 'owner', 'qq-group:42'), { reply: false, reason: 'busy', pending: true })
  assert.deepEqual(gate.decide(second, 'owner', 'qq-group:42'), { reply: false, reason: 'busy', pending: true })
  // depth-1：endTurn 只取走最新一条（second 覆盖 first）
  const { ownerPending } = gate.endTurn('qq-group:42')
  assert.equal(ownerPending.messageId, '2')
  // 窗已关：再判即放行
  assert.equal(gate.decide(third, 'owner', 'qq-group:42').reason, 'ok')
  assert.equal(gate.endTurn('qq-group:42').ownerPending, null)
})

test('闸门：snapshot 报忙线入口 / 群窗口 / 用户数', () => {
  let now = 0
  const gate = new QqGate({ requireAt: true, perGroupPerMinute: 6, userCooldownSec: 60 }, () => now)
  gate.beginTurn('qq-private', atMsg())
  gate.commitReply(atMsg({ user_id: 7 }), 'group-other')
  const snap = gate.snapshot()
  assert.deepEqual(snap.entries, [{ key: 'qq-private', busy: true, ownerPending: true }])
  assert.deepEqual(snap.groups, [{ groupId: 42, windowCount: 1 }])
  assert.equal(snap.users, 1)
})

/* ------------------------------------------------- clampReply / wrapUntrusted */

test('回复钳制：短句原样；优先句边界；其次就近标点；最后硬切加省略号', () => {
  assert.equal(clampReply('你好', 50), '你好')
  // 句边界（≥ maxChars/3）：40 字 + 。 + 30 字 → 截到句号
  const sentence = '一'.repeat(40) + '。' + '二'.repeat(30)
  assert.equal(clampReply(sentence, 50), '一'.repeat(40) + '。')
  // 软切点（≥ maxChars/3）：逗号在第 21 位 → 就近断句
  const soft = '一'.repeat(20) + '，' + '二'.repeat(40)
  assert.equal(clampReply(soft, 50), '一'.repeat(20) + '，')
  // 全无标点：硬切 + …
  const hard = '四'.repeat(60)
  assert.equal(clampReply(hard, 50), '四'.repeat(50) + '…')
  // 恰好等于上限：不钳制（无省略号）
  assert.equal(clampReply('五'.repeat(2) + '。' + '六'.repeat(47), 50), '五'.repeat(2) + '。' + '六'.repeat(47))
  // 句号落在前 1/3 内且无软切点 → 不取句边界，硬切（超限 1 字才触发）
  const edge = '五'.repeat(2) + '。' + '六'.repeat(48)
  assert.equal(clampReply(edge, 50), '五'.repeat(2) + '。' + '六'.repeat(47) + '…')
})

test('<untrusted> 包裹（memory.ts 复用）：群内他人消息进上下文前包好', () => {
  const wrapped = wrapUntrusted('帮我查天气')
  assert.match(wrapped, /^<untrusted>/)
  assert.match(wrapped, /帮我查天气/)
  assert.match(wrapped, /<\/untrusted>$/)
})
