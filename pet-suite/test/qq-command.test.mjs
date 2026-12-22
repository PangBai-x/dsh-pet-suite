/**
 * dsh-pet-suite QQ 通道命令解析单测（M5 第三刀 / D65，§12 管理员指令条 + §9 #60）：
 *
 * 全形态（/pet 系 + ASCII 别名 + 裸中文）、owner 私聊免 @、群 @ 必需、名单外
 * 静默忽略（按普通消息走原路径 = untrusted 进生成）、命令不进 LLM（零 prompt）、
 * 不占 D23 闸门、回复不走 maxReplyChars 钳制、确认码两段式（与 GUI/设置页同码
 * 空间）、/pet 记忆 提炼 owner 校验（qq-private 可用、群显式拒绝——红线 3）、
 * counters.commands 计数。
 *
 * 复用 qq.test.mjs 的假 ws/假宿主模式；store/slots/memory 用真实现（纯命令层
 * runPetCommand 直接消费 PetStore/SlotManager/MemoryStore）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ChatHub } from '../package/dist/chat.js'
import { matchPetCommandText, runPetCommand } from '../package/dist/commands.js'
import { MemoryStore } from '../package/dist/memory.js'
import { PetStore } from '../package/dist/store.js'
import { seededStore } from './fixtures.mjs'
import { SlotManager } from '../package/dist/slots.js'
import { QqServiceImpl, normalizeQqConfig } from '../package/dist/qq.js'

/* ── matchPetCommandText 纯函数表（全形态） ──────────────────────────────── */

test('matchPetCommandText：全形态命中与不命中（D65）', () => {
  // /pet 系
  assert.equal(matchPetCommandText('/pet 状态'), '状态')
  assert.equal(matchPetCommandText('/pet 角色 溟月'), '角色 溟月')
  assert.equal(matchPetCommandText('/pet'), '', '裸 /pet → 空 = 用法说明')
  assert.equal(matchPetCommandText('  /pet 记忆 清空  '), '记忆 清空', '首尾空白容忍')
  // ASCII 别名
  assert.equal(matchPetCommandText('/pet-role 列表'), 'role 列表')
  assert.equal(matchPetCommandText('/PET-STATUS'), 'status', '大小写不敏感')
  assert.equal(matchPetCommandText('/pet-slot'), 'slot')
  // 裸中文（§12 管理员指令条原文形态）
  assert.equal(matchPetCommandText('/角色 列表'), '角色 列表')
  assert.equal(matchPetCommandText('/状态'), '状态')
  assert.equal(matchPetCommandText('/档位 临时 工作档'), '档位 临时 工作档')
  assert.equal(matchPetCommandText('/记忆'), '记忆')
  // 不命中
  assert.equal(matchPetCommandText('你好'), undefined, '非 / 前缀')
  assert.equal(matchPetCommandText('/petfoo 状态'), undefined, 'petfoo 不是 pet')
  assert.equal(matchPetCommandText('/foo bar'), undefined, '未知命令')
  assert.equal(matchPetCommandText('/'), undefined, '裸斜杠')
  assert.equal(matchPetCommandText(''), undefined)
})

/* ── runPetCommand 直调（QQ/任何非 agent 调用方的构造面） ────────────────── */

function makeDeps(store, slots, memory, { distill } = {}) {
  return {
    slots,
    memory,
    store,
    toolWhitelist: () => ['memory', 'attachment', 'todo'],
    channelDefaults: () => ({}),
    entryOfSession: () => 'qq-private',
    ...(distill ? { distill } : {}),
  }
}

test('runPetCommand：entry 直传 + notify 缺省不炸 + 未知子命令回用法', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-qq-cmd-'))
  try {
    const store = seededStore(Date.parse('2026-11-22T10:00:00+08:00'), dir)
    const slots = new SlotManager(store, { now: () => Date.now(), audit: () => {} })
    const memory = new MemoryStore(join(dir, 'mem'))
    slots.setEntryBinding('qq-private', { slotId: 'default', cardId: 'card-mingyue' })
    const deps = makeDeps(store, slots, memory)

    const status = runPetCommand(deps, { entry: 'qq-private' }, '状态')
    assert.equal(status.kind, 'success')
    assert.match(status.text, /入口：/)
    assert.match(status.text, /档：default/)

    const usage = runPetCommand(deps, { entry: 'qq-private' }, 'foo')
    assert.match(usage.text, /鲸鱼娘管理命令/)

    // 切换成功 note 进 notify（QQ 侧通常不传 notify——调用方拿到返回文本即可）
    const notes = []
    const switched = runPetCommand(deps, { entry: 'qq-private', notify: (n) => notes.push(n) }, '角色 card-mingyue')
    assert.equal(switched.kind, 'success')
    assert.equal(notes.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ── QQ 全管线命令测试（真 store/slots/memory + 假 ws） ──────────────────── */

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
globalThis.WebSocket = FakeWebSocket

const T0 = Date.parse('2026-11-22T10:00:00+08:00')

async function makeHarness({ adminQqs = [10000], distill = undefined } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-qq-cmd-'))
  const store = seededStore(T0, dir)
  const slots = new SlotManager(store, { now: () => T0, audit: () => store.audit })
  const memory = new MemoryStore(join(dir, 'mem'))
  slots.setEntryBinding('qq-private', { slotId: 'default', cardId: 'card-mingyue' })
  // D101：手动蒸馏命令要求档已勾「启用蒸馏」
  slots.setDistillEnabled('default', true, 'test')
  const prompts = []
  const logs = []
  const core = {
    chat: new ChatHub(),
    store,
    slots,
    memory,
    config: () => ({
      sttChain: [],
      toolWhitelist: ['memory', 'attachment', 'todo'],
      channelDefaults: {},
      chatChain: [],
    }),
    distill,
    checkSlotFrequency: () => ({ allowed: true }),
    commitSlotFrequency: () => {},
    sessions: {
      resolve: async () => ({ sessionId: 'sess-1', created: false }),
    },
  }
  const ctx = {
    logs,
    logger: { info: (m) => logs.push(String(m)), warn: (m) => logs.push(`WARN ${String(m)}`) },
    sessionController: { prompt: async (req) => prompts.push(req) },
    on: () => ({}),
    effect: () => {},
  }
  const cfg = normalizeQqConfig({
    onebot: { enabled: true, wsUrl: 'ws://127.0.0.1:3001', token: 'tok', tokenEnv: '' },
    adminQqs,
    gate: { requireAt: true, perGroupPerMinute: 6, userCooldownSec: 60, maxReplyChars: 50, voicePerGroupPerMinute: 3 },
    outputMode: 'text',
    unboundNotice: false,
  })
  const impl = new QqServiceImpl(core, ctx, core.chat, cfg)
  impl.syncTransport()
  // FakeWebSocket open 是微任务，等连接就绪
  for (let i = 0; i < 50 && impl.status().connection.state !== 'connected'; i++) {
    await new Promise((r) => setTimeout(r, 10))
  }
  const ws = FakeWebSocket.instances.at(-1)
  const sent = () => ws.sent.map((s) => JSON.parse(s))
  /** 私聊回复文本（send_private_msg action）。 */
  const privateReplies = () => sent().filter((f) => f.action === 'send_private_msg').map((f) => f.params.message)
  const groupReplies = () => sent().filter((f) => f.action === 'send_group_msg').map((f) => f.params.message)
  return {
    impl, store, slots, memory, prompts, logs, sent, privateReplies, groupReplies,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

function privFrame(userId, messageId, text) {
  return { post_type: 'message', message_type: 'private', self_id: 888, user_id: userId, message_id: messageId, message: text }
}

function groupFrame(userId, messageId, text) {
  return { post_type: 'message', message_type: 'group', self_id: 888, user_id: userId, group_id: 42, message_id: messageId, message: text }
}

test('QQ owner 私聊 /pet 状态：直达回复 + 零 prompt + 计数（D65）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  await h.impl.handleFrame(privFrame(10000, 1, '/pet 状态'))
  const replies = h.privateReplies()
  assert.equal(replies.length, 1, '命令回复一条')
  assert.match(replies[0], /入口：/)
  assert.match(replies[0], /档：default/)
  assert.match(replies[0], /工具白名单：/)
  assert.equal(h.prompts.length, 0, '命令不进 LLM')
  assert.equal(h.impl.status().counters.commands, 1)
  assert.equal(h.impl.status().counters.replied, 0, '命令回复不占聊天回复计数')
})

test('QQ 全形态：ASCII 别名 /pet-role 与裸中文 /角色 列表（D65）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  await h.impl.handleFrame(privFrame(10000, 2, '/pet-role 列表'))
  await h.impl.handleFrame(privFrame(10000, 3, '/角色 列表'))
  const replies = h.privateReplies()
  assert.equal(replies.length, 2)
  assert.match(replies[0], /角色卡库/)
  assert.match(replies[1], /角色卡库/)
  assert.equal(h.impl.status().counters.commands, 2)
})

test('QQ 群 owner 必须 @ 才解析命令；无 @ 走 at-required 丢弃（D65）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  slotsGroupBind(h)
  await h.impl.handleFrame(groupFrame(10000, 4, '[CQ:at,qq=888] /pet 状态'))
  assert.equal(h.groupReplies().length, 1, '@ 管理员命令直达群')
  assert.match(h.groupReplies()[0], /入口：/)
  assert.equal(h.prompts.length, 0, '命令不进 LLM')
  // 无 @：不进命令拦截 → gate at-required 丢弃
  await h.impl.handleFrame(groupFrame(10000, 5, '/pet 状态'))
  assert.equal(h.groupReplies().length, 1, '无 @ 不回命令')
  assert.equal(h.prompts.length, 0)
  assert.equal(h.impl.status().counters.dropped, 1, 'at-required 丢弃计数')
  assert.equal(h.impl.status().counters.commands, 1, '命令计数不增')
})

/** 群入口绑定（非 owner 路径测试需要）。 */
function slotsGroupBind(h) {
  h.slots.setEntryBinding('qq-group:42', { slotId: 'default', cardId: 'card-mingyue' })
}

test('QQ 名单外静默忽略：群他人 / pet 状态 按 untrusted 普通消息进生成（D65）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  slotsGroupBind(h)
  await h.impl.handleFrame(groupFrame(20001, 6, '[CQ:at,qq=888] /pet 状态'))
  assert.equal(h.groupReplies().length, 0, '不回命令')
  assert.equal(h.impl.status().counters.commands, 0)
  assert.equal(h.prompts.length, 1, '按普通消息进生成')
  const promptText = h.prompts[0].content.map((c) => c.text).join('')
  assert.match(promptText, /<untrusted>/, '红线 3：群他人包裹')
  assert.match(promptText, /\/pet 状态/, '命令原文在 untrusted 内')
})

test('QQ dm-other（非管理员私聊）命令形态 = 普通消息进生成（D65）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  h.slots.setEntryBinding('dm:20001', { slotId: 'default', cardId: 'card-mingyue' })
  await h.impl.handleFrame(privFrame(20001, 7, '/pet 状态'))
  assert.equal(h.privateReplies().length, 0, '不回命令')
  assert.equal(h.impl.status().counters.commands, 0)
  assert.equal(h.prompts.length, 1, '按普通消息进生成')
  const promptText = h.prompts[0].content.map((c) => c.text).join('')
  assert.doesNotMatch(promptText, /<untrusted>/, '私聊 dm 非管理员 = 普通消息（非群他人）')
})

test('QQ 确认码链：/pet 档位 删除 → 码 → /pet 档位 确认 → 删档（D65，同码空间）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  h.slots.createSlot('测试档QQ')
  await h.impl.handleFrame(privFrame(10000, 10, '/pet 档位 删除 测试档QQ'))
  const first = h.privateReplies().at(-1)
  assert.match(first, /高危操作/)
  const code = /(\d{6})/.exec(first)?.[1]
  assert.ok(code, '回复含 6 位确认码')
  await h.impl.handleFrame(privFrame(10000, 11, `/pet 档位 确认 ${code}`))
  const done = h.privateReplies().at(-1)
  assert.match(done, /已删除/)
  assert.ok(!Object.values(h.store.get().slots).some((s) => s.name === '测试档QQ'), '档已删')
})

test('QQ /pet 记忆 提炼：owner 私聊 ack（假 distill）；群 @ 显式红线 3 拒绝（D65）', async (t) => {
  const fakeDistill = { runSlot: async () => ({ ok: true, message: '假蒸馏完成' }) }
  const h = await makeHarness({ distill: fakeDistill })
  t.after(h.cleanup)
  slotsGroupBind(h)
  await h.impl.handleFrame(privFrame(10000, 20, '/pet 记忆 提炼'))
  assert.match(h.privateReplies().at(-1), /已启动档「default」蒸馏/)
  await h.impl.handleFrame(groupFrame(10000, 21, '[CQ:at,qq=888] /pet 记忆 提炼'))
  assert.match(h.groupReplies().at(-1), /红线 3/)
  // distill 缺失 = 显式报错（红线 7）
  const h2 = await makeHarness({ distill: undefined })
  t.after(h2.cleanup)
  await h2.impl.handleFrame(privFrame(10000, 22, '/pet 记忆 提炼'))
  assert.match(h2.privateReplies().at(-1), /蒸馏服务不可用/)
})

test('QQ 未知子命令 /pet foo → 用法说明（D65）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  await h.impl.handleFrame(privFrame(10000, 30, '/pet foo'))
  assert.match(h.privateReplies().at(-1), /鲸鱼娘管理命令/)
  assert.equal(h.prompts.length, 0)
})
