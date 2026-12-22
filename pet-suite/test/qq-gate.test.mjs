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
  clipText,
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

test('D116 解析：senderName = 匿名昵称 > 群名片 > 昵称；都没有就不带该字段（身份以 senderId 为准）', () => {
  assert.equal(parseOnebotFrame(frame({ sender: { card: '群名片张三', nickname: '张三' } })).senderName, '群名片张三', '群名片优先')
  assert.equal(parseOnebotFrame(frame({ sender: { card: '', nickname: '张三' } })).senderName, '张三', '空名片回退昵称')
  assert.equal(parseOnebotFrame(frame({ sender: { nickname: '张三' }, anonymous: { name: '匿名者', id: 'a1' } })).senderName, '匿名者',
    '匿名消息用匿名昵称，不外露真昵称')
  assert.equal(parseOnebotFrame(frame()).senderName, undefined, '没有 sender 对象 = 不带字段')
  assert.equal(parseOnebotFrame(frame({ sender: { card: '', nickname: '  ' } })).senderName, undefined, '全空白 = 不带字段')
  assert.equal(parseOnebotFrame(frame({ sender: { card: 123 } })).senderName, undefined, '非字符串忽略')
  assert.equal(parseOnebotFrame(frame({ sender: { card: 'x' } })).senderId, 10000, 'senderId 仍只来自 user_id')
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

test('D133：多个主人 / 管理员 ID 都判成 owner（同一个人的多个号）；字符串号码也认', () => {
  const admins = [10000, 12345, 999]
  for (const id of admins) {
    assert.equal(classifyTrust(id, admins, false), 'owner', `私聊 ${id} 是主人`)
    assert.equal(classifyTrust(id, admins, true), 'owner', `群聊 ${id} 是主人`)
    assert.equal(classifyTrust(String(id), admins, false), 'owner', `字符串 ${id} 也是主人`)
  }
  assert.equal(classifyTrust(2001, admins, false), 'dm-other')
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

test('D118 clipText：通知/报错的普通截断——不找句读，路径冒号不被切断', () => {
  // 活宿主真实报错（D117 实测撞出）：此前套 50 字聊天钳制，句边界逻辑断在了路径的冒号上
  const err = 'DSH 未能解析 workspace（C:\\Users\\me\\Documents\\whale-workspace\\你好）：cannot create a Workspace'
  assert.equal(clampReply(err, 50), 'DSH 未能解析 workspace（C:', '对照：聊天钳制会把报错切成半句')
  assert.equal(clipText(err), err, '上限内原样（默认 400）')
  assert.equal(clipText(err, 30), `${err.slice(0, 30)}…`, '超限硬切 + 省略号，不断在句读/冒号上')
  assert.equal(clipText(err, 400), err, '恰好不超限：无省略号')
  assert.equal(clipText('  短  ', 400), '短', '两端空白修掉')
})

test('<untrusted> 包裹（memory.ts 复用）：群内他人消息进上下文前包好', () => {
  const wrapped = wrapUntrusted('帮我查天气')
  assert.match(wrapped, /^<untrusted>/)
  assert.match(wrapped, /帮我查天气/)
  assert.match(wrapped, /<\/untrusted>$/)
})

/* ------------------------------------------------- 语音（D61） */

test('语音解析：record 段双形态（segment 数组 / CQ 码）→ voice 字段；纯语音 text 为空', () => {
  const seg = parseOnebotFrame(frame({
    message: [{ type: 'record', data: { file: 'base64://AAAA' } }],
  }))
  assert.equal(seg.kind, 'message')
  assert.equal(seg.text, '')
  assert.equal(seg.voice, 'base64://AAAA')

  const cq = parseOnebotFrame(frame({
    message: '[CQ:record,file=abc.silk]',
  }))
  assert.equal(cq.voice, 'abc.silk')
  assert.equal(cq.text, '')

  // 文本 + 语音混排：两字段都有（转写后以文本为主、voice 为辅）
  const mixed = parseOnebotFrame(frame({
    message: [{ type: 'text', data: { text: '听这个' } }, { type: 'record', data: { file: 'a.silk' } }],
  }))
  assert.equal(mixed.text, '听这个')
  assert.equal(mixed.voice, 'a.silk')

  const none = parseOnebotFrame(frame({ message: '纯文本' }))
  assert.equal(none.voice, null)
})

function voiceMsg(patch = {}) {
  // decide/commitVoice 吃的是 ParsedQqMessage（camelCase），不是裸 OneBot 帧
  return {
    kind: 'message', self: false, isGroup: true, messageId: '1001',
    selfId: 888, senderId: 20001, groupId: 42,
    text: '', voice: 'base64://AAAA', atMe: false,
    ...patch,
  }
}

test('群语音限频（D21）：voicePerGroupPerMinute=1 → 第二发（他人）voice-limit', () => {
  const gate = new QqGate({
    requireAt: false,
    perGroupPerMinute: 6,
    userCooldownSec: 60,
    voicePerGroupPerMinute: 1,
  }, () => 1000)
  const opts = { isVoice: true }
  assert.equal(gate.decide(voiceMsg({ senderId: 20001 }), 'group-other', 'qq-group:42', opts).reason, 'ok')
  gate.commitVoice(voiceMsg({ senderId: 20001 }), 'group-other')
  // 换人发：回复窗口没满，但语音窗口满了 → voice-limit（防 STT 成本攻击面）
  assert.equal(gate.decide(voiceMsg({ senderId: 20002 }), 'group-other', 'qq-group:42', opts).reason, 'voice-limit')
  // 文本消息不受语音窗口影响
  const textMsg = { ...frame(), text: 'hello', voice: null, senderId: 20002 }
  assert.equal(gate.decide(textMsg, 'group-other', 'qq-group:42').reason, 'ok')
})

test('群语音限频：owner 豁免；窗口滑动 60s 过期', () => {
  let now = 1000
  const gate = new QqGate({
    requireAt: false,
    perGroupPerMinute: 6,
    userCooldownSec: 60,
    voicePerGroupPerMinute: 1,
  }, () => now)
  const opts = { isVoice: true }
  assert.equal(gate.decide(voiceMsg(), 'group-other', 'qq-group:42', opts).reason, 'ok')
  gate.commitVoice(voiceMsg(), 'group-other')
  assert.equal(gate.decide(voiceMsg({ senderId: 20002 }), 'group-other', 'qq-group:42', opts).reason, 'voice-limit')
  // owner 语音不受限频（且不占窗口）
  assert.equal(gate.decide(voiceMsg(), 'owner', 'qq-group:42', opts).reason, 'ok')
  gate.commitVoice(voiceMsg(), 'owner')
  assert.equal(gate.snapshot().voiceGroups.length, 1, 'owner 不占群语音窗口')
  now += 61_000
  assert.equal(gate.decide(voiceMsg({ senderId: 20002 }), 'group-other', 'qq-group:42', opts).reason, 'ok', '窗口过期后放行')
})

test('纯语音不算 empty-text：decide 放行进转写管线', () => {
  const gate = new QqGate({ requireAt: false, perGroupPerMinute: 6, userCooldownSec: 60, voicePerGroupPerMinute: 3 }, () => 1000)
  const empty = gate.decide({ ...frame(), text: '', voice: null, senderId: 20001 }, 'group-other', 'qq-group:42')
  assert.equal(empty.reason, 'empty-text')
  const voice = gate.decide({ ...frame(), text: '', voice: 'f.silk', senderId: 20001 }, 'group-other', 'qq-group:42', { isVoice: true })
  assert.equal(voice.reason, 'ok')
})

test('snapshot 带 voiceGroups（/pet/v1/qq/status 闸门面）', () => {
  const gate = new QqGate({ requireAt: false, perGroupPerMinute: 6, userCooldownSec: 60, voicePerGroupPerMinute: 3 }, () => 1000)
  gate.commitVoice(voiceMsg(), 'group-other')
  const snap = gate.snapshot()
  assert.deepEqual(snap.voiceGroups, [{ groupId: 42, windowCount: 1 }])
})

/* ------------------------------------------------- D151 图片解析与闸门 */

test('D151：OneBot image 段（CQ 码/数组）提成 images，file 优先 url 兜底', () => {
  const cq = parseOnebotFrame(frame({
    message: '[CQ:image,file=base64://AAAA,url=https://x/a.png]文字[CQ:image,url=https://x/b.jpg]',
  }))
  assert.deepEqual(cq.images, ['base64://AAAA', 'https://x/b.jpg'], 'file 优先，无 file 用 url')

  const arr = parseOnebotFrame(frame({
    message: [
      { type: 'text', data: { text: '看图' } },
      { type: 'image', data: { file: 'base64://BBBB' } },
      { type: 'record', data: { file: 'base64://voice' } },
    ],
  }))
  assert.deepEqual(arr.images, ['base64://BBBB'], '数组形态只收 image 段，record 不混入')
  assert.equal(arr.voice, 'base64://voice', '语音仍单独识别')
  assert.equal(arr.text, '看图')
})

test('D151：闸门把「纯图片无文字」当有效内容，不再误判 empty-text', () => {
  const gate = new QqGate({ requireAt: false, perGroupPerMinute: 6, userCooldownSec: 0, voicePerGroupPerMinute: 3 }, () => 0)
  const msg = {
    kind: 'message', self: false, source: 'onebot', isGroup: false, messageId: 'm1',
    selfId: 888, senderId: 10000, groupId: null, text: '', atMe: false, voice: null,
    images: ['https://x/a.png'],
  }
  assert.equal(gate.decide(msg, 'owner', 'qq-private').reason, 'ok', '纯图片消息放行')
  const empty = { ...msg, images: [] }
  assert.equal(gate.decide(empty, 'owner', 'qq-private').reason, 'empty-text', '真空消息仍拒绝')
})
