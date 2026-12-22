/**
 * dsh-pet-suite wire.ts 单测（M0 probe 实证逻辑收编）：content 提取、事件投影、
 * 倒序游标分页、路径匹配。运行：node --test pet-suite/test/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  matchMessagesPath,
  paginateMessages,
  parsePath,
  extractContent,
  projectEvent,
} from '../package/dist/wire.js'

test('extractContent: string / 块数组 / 异形', () => {
  assert.deepEqual(extractContent('hello'), { text: 'hello', attachments: 0 })
  assert.deepEqual(
    extractContent([{ type: 'text', text: 'a' }, { type: 'image', id: 'x' }, { type: 'text', text: 'b' }]),
    { text: 'a\nb', attachments: 1 },
  )
  assert.deepEqual(extractContent(null), { text: '', attachments: 0 })
  assert.deepEqual(extractContent(42), { text: '', attachments: 0 })
})

test('projectEvent: user/assistant/tool 三类投影', () => {
  const user = projectEvent({ type: 'user/message', seq: 3, time: 100, data: { source: 'user', message: { content: 'hi' } } })
  assert.equal(user.role, 'user')
  assert.equal(user.text, 'hi')
  const assistant = projectEvent({
    type: 'assistant/message',
    seq: 4,
    time: 110,
    data: { message: { content: 'yo', provider: 'apiling', model: 'glm' }, usage: { totalTokens: 9 } },
  })
  assert.equal(assistant.role, 'assistant')
  assert.equal(assistant.model, 'glm')
  assert.deepEqual(assistant.usage, { totalTokens: 9 })
  const tool = projectEvent({ type: 'tool/result', seq: 5, time: 120, data: { callId: 'c1', message: { content: 'res', isError: false, toolCallId: 'c1' } } })
  assert.equal(tool.role, 'tool')
  assert.equal(tool.callId, 'c1')
})

test('projectEvent: 空 assistant 跳过、interrupted 保留、非消息事件为 null', () => {
  assert.equal(projectEvent({ type: 'assistant/message', seq: 1, time: 0, data: { message: { content: '' } } }), null)
  const interrupted = projectEvent({ type: 'assistant/message', seq: 1, time: 0, data: { message: { content: '' }, interrupted: true } })
  assert.equal(interrupted.interrupted, true)
  assert.equal(projectEvent({ type: 'turn/start', seq: 2, time: 0, data: { turn: 1 } }), null)
})

test('projectEvent: user/message 真实事件形状（data.content 直挂，M3.1 会话日志实证）', () => {
  // 与 assistant 不对称：user/message 没有 message 包装（M2.2 起投影读错层级，
  // user 行历史渲染全空——M3.1 修复 + 回归闸门）
  const ev = {
    type: 'user/message',
    seq: 424,
    time: 1795389965183,
    data: {
      content: [
        { type: 'text', text: '这条消息带了图片附件' },
        { type: 'image', attachment: { attachmentId: 'sha256:abc', mediaType: 'image/png', width: 1, height: 1, bytes: 70, name: 'pet-1x1.png' } },
      ],
      source: { kind: 'user', rpcId: 'pet-x' },
      role: 'user',
    },
  }
  const row = projectEvent(ev)
  assert.equal(row.role, 'user')
  assert.equal(row.text, '这条消息带了图片附件')
  assert.equal(row.attachments, 1)
  assert.deepEqual(row.attachmentNames, ['pet-1x1.png'])
})

test('projectEvent: 宿主注入行（time-context 等 source.kind≠user）跳过', () => {
  const ev = {
    type: 'user/message',
    seq: 425,
    time: 1795389965184,
    data: {
      content: [{ type: 'text', text: 'Time sampled while preparing turn 17…' }],
      source: { kind: 'time-context', form: 'snapshot', sections: [] },
      role: 'user',
    },
  }
  assert.equal(projectEvent(ev), null)
})

test('extractContent: 附件块计名（image/file）', () => {
  const r = extractContent([
    { type: 'image', attachment: { name: 'a.png' } },
    { type: 'file', attachment: { name: 'b.txt' } },
    { type: 'image', attachment: {} }, // 无名附件：计数不进名表
  ])
  assert.equal(r.attachments, 3)
  assert.deepEqual(r.attachmentNames, ['a.png', 'b.txt'])
})

test('paginateMessages: 最新页 + 倒序游标', () => {
  const events = []
  for (let i = 0; i < 7; i++) events.push({ type: 'user/message', seq: i + 1, time: i, data: { source: 'user', message: { content: `m${i + 1}` } } })
  const first = paginateMessages(events, { limit: 3 })
  assert.equal(first.messages.length, 3)
  assert.deepEqual(first.messages.map((m) => m.text), ['m5', 'm6', 'm7'])
  assert.equal(first.nextBefore, 5)
  assert.equal(first.hasMore, true)
  const second = paginateMessages(events, { limit: 3, before: 5 })
  assert.deepEqual(second.messages.map((m) => m.text), ['m2', 'm3', 'm4'])
  assert.equal(second.nextBefore, 2)
  assert.equal(second.hasMore, true)
  const third = paginateMessages(events, { limit: 3, before: 2 })
  assert.deepEqual(third.messages.map((m) => m.text), ['m1'])
  assert.equal(third.nextBefore, null)
  assert.equal(third.hasMore, false)
})

test('paginateMessages: before 排他上界 + 非 $message 事件只计数', () => {
  const events = [
    { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: 1, data: { source: 'user', message: { content: 'a' } } },
    { type: 'assistant/message', seq: 3, time: 2, data: { message: { content: '' } } },
    { type: 'user/message', seq: 4, time: 3, data: { source: 'agent.inject', message: { content: 'ctx' } } },
  ]
  const page = paginateMessages(events, { before: 4, limit: 10 })
  assert.equal(page.messages.length, 1)
  assert.equal(page.messages[0].text, 'a')
  assert.equal(page.counts.total, 4)
  assert.equal(page.counts.other, 2)
})

test('paginateMessages: limit 缺省与上限', () => {
  const big = []
  for (let i = 0; i < 250; i++) big.push({ type: 'user/message', seq: i + 1, time: i, data: { source: 'user', message: { content: `m${i + 1}` } } })
  const page = paginateMessages(big, {})
  assert.equal(page.messages.length, DEFAULT_PAGE_LIMIT)
  const capped = paginateMessages(big, { limit: 9999 })
  assert.equal(capped.messages.length, MAX_PAGE_LIMIT)
  assert.equal(capped.messages[0].text, 'm51')
})

test('parsePath / matchMessagesPath: 匹配与拒绝', () => {
  assert.equal(parsePath('/pet/v1/health?x=1'), '/pet/v1/health')
  assert.equal(matchMessagesPath('/pet/v1/sessions/session-1/messages'), 'session-1')
  assert.equal(matchMessagesPath('/pet/v1/sessions/abc%2Fdef/messages'), 'abc/def')
  assert.equal(matchMessagesPath('/pet/v1/sessions/session-1/others'), null)
  assert.equal(matchMessagesPath('/api/other'), null)
})
