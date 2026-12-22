/**
 * dsh-pet-probe 纯函数单测（node --test）。
 * 覆盖：配置归一化、content 提取、事件投影（含空 assistant 跳过规则）、
 * 倒序游标分页、路径匹配。运行：node --test pet-probe/test/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PAGE_LIMIT,
  matchMessagesPath,
  normalizeConfig,
  paginateMessages,
  parsePath,
  extractContent,
  projectEvent,
} from '../package/shared.js'

test('normalizeConfig: 默认 connection + 上限', () => {
  const cfg = normalizeConfig(undefined)
  assert.equal(cfg.authMode, 'connection')
  assert.equal(cfg.pageLimit, 200)
  assert.equal(cfg.textCap, 4000)
  assert.equal(cfg.toolTextCap, 1000)
})

test('normalizeConfig: open 显式开启，非法值回落 connection', () => {
  assert.equal(normalizeConfig({ authMode: 'open' }).authMode, 'open')
  assert.equal(normalizeConfig({ authMode: 'yes' }).authMode, 'connection')
})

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
  const caps = normalizeConfig({})
  const user = projectEvent({ type: 'user/message', seq: 3, time: 100, data: { source: 'user', message: { content: 'hi' } } }, caps)
  assert.equal(user.role, 'user')
  assert.equal(user.text, 'hi')
  const assistant = projectEvent(
    { type: 'assistant/message', seq: 4, time: 110, data: { message: { content: 'yo', provider: 'apiling', model: 'glm' }, usage: { totalTokens: 9 } } },
    caps,
  )
  assert.equal(assistant.role, 'assistant')
  assert.equal(assistant.model, 'glm')
  assert.deepEqual(assistant.usage, { totalTokens: 9 })
  const tool = projectEvent({ type: 'tool/result', seq: 5, time: 120, data: { callId: 'c1', message: { content: 'res', isError: false, toolCallId: 'c1' } } }, caps)
  assert.equal(tool.role, 'tool')
  assert.equal(tool.callId, 'c1')
})

test('projectEvent: 空 assistant 跳过、interrupted 保留、非消息事件为 null', () => {
  const caps = normalizeConfig({})
  assert.equal(projectEvent({ type: 'assistant/message', seq: 1, time: 0, data: { message: { content: '' } } }, caps), null)
  const interrupted = projectEvent({ type: 'assistant/message', seq: 1, time: 0, data: { message: { content: '' }, interrupted: true } }, caps)
  assert.equal(interrupted.interrupted, true)
  assert.equal(projectEvent({ type: 'turn/start', seq: 2, time: 0, data: { turn: 1 } }, caps), null)
})

test('paginateMessages: 最新页 + 倒序游标', () => {
  const caps = normalizeConfig({})
  const events = []
  for (let i = 0; i < 7; i++) events.push({ type: 'user/message', seq: i + 1, time: i, data: { source: 'user', message: { content: `m${i + 1}` } } })
  const first = paginateMessages(events, { limit: 3 }, caps)
  assert.equal(first.messages.length, 3)
  assert.deepEqual(first.messages.map((m) => m.text), ['m5', 'm6', 'm7'])
  assert.equal(first.nextBefore, 5)
  assert.equal(first.hasMore, true)
  const second = paginateMessages(events, { limit: 3, before: 5 }, caps)
  assert.deepEqual(second.messages.map((m) => m.text), ['m2', 'm3', 'm4'])
  assert.equal(second.nextBefore, 2)
  assert.equal(second.hasMore, true)
  const third = paginateMessages(events, { limit: 3, before: 2 }, caps)
  assert.deepEqual(third.messages.map((m) => m.text), ['m1'])
  assert.equal(third.nextBefore, null)
  assert.equal(third.hasMore, false)
})

test('paginateMessages: before 排他上界 + 非 $message 事件只计数', () => {
  const caps = normalizeConfig({})
  const events = [
    { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: 1, data: { source: 'user', message: { content: 'a' } } },
    { type: 'assistant/message', seq: 3, time: 2, data: { message: { content: '' } } },
    { type: 'user/message', seq: 4, time: 3, data: { source: 'agent.inject', message: { content: 'ctx' } } },
  ]
  const page = paginateMessages(events, { before: 4, limit: 10 }, caps)
  assert.equal(page.messages.length, 1)
  assert.equal(page.messages[0].text, 'a')
  assert.equal(page.counts.total, 4)
  assert.equal(page.counts.other, 2)
})

test('paginateMessages: limit 缺省与上限', () => {
  const caps = normalizeConfig({})
  const events = []
  for (let i = 0; i < 80; i++) events.push({ type: 'user/message', seq: i + 1, time: i, data: { source: 'user', message: { content: `m${i + 1}` } } })
  const page = paginateMessages(events, {}, caps)
  assert.equal(page.messages.length, DEFAULT_PAGE_LIMIT)
  const big = []
  for (let i = 0; i < 250; i++) big.push({ type: 'user/message', seq: i + 1, time: i, data: { source: 'user', message: { content: `m${i + 1}` } } })
  const capped = paginateMessages(big, { limit: 9999 }, caps)
  assert.equal(capped.messages.length, caps.pageLimit)
  assert.equal(capped.messages[0].text, 'm51')
})

test('parsePath: 正常与畸形', () => {
  assert.equal(parsePath('/pet/v1/health?x=1'), '/pet/v1/health')
  // URL.pathname 保留百分号编码；解码发生在 matchMessagesPath 的段级 decodeURIComponent
  assert.equal(parsePath('/pet/v1/sessions/abc%2Fdef/messages'), '/pet/v1/sessions/abc%2Fdef/messages')
  // URL 容忍路径里的非法 % 序列（原样保留），畸形段在 matchMessagesPath 解码失败 → 404
  assert.equal(parsePath('/pet/v1/%ZZ'), '/pet/v1/%ZZ')
})

test('matchMessagesPath: 段级解码', () => {
  assert.equal(matchMessagesPath('/pet/v1/sessions/abc%2Fdef/messages'), 'abc/def')
  assert.equal(matchMessagesPath('/pet/v1/sessions/abc%ZZ/messages'), null)
})

test('matchMessagesPath: 匹配与拒绝', () => {
  assert.equal(matchMessagesPath('/pet/v1/sessions/session-1/messages'), 'session-1')
  assert.equal(matchMessagesPath('/pet/v1/sessions/session-1/others'), null)
  assert.equal(matchMessagesPath('/pet/v1/sessions//messages'), null)
  assert.equal(matchMessagesPath('/api/other'), null)
})
