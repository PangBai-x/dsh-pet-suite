/**
 * D104 档内对话日志单测：按档落盘、sessionId#seq 去重、recent(N) 最近对话、
 * search 关键词回查、环形截断、bindConversationLog 监听 session/event 按档写入
 * （蒸馏隐藏会话反查不到 slotId 天然排除）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConversationLog, bindConversationLog } from '../package/dist/conversationlog.js'
import { normalizeConfig } from '../package/dist/config.js'

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'pet-convlog-'))
}

const row = (sessionId, seq, text, role = 'user', entry = 'pet-ai', at = 1000 + seq) => ({ at, sessionId, entry, role, text, seq })

test('D104 落盘 + 去重 + recent：按档隔离、最近 N 条、重复 seq 不重复写', () => {
  const dir = tmpDir()
  try {
    const log = new ConversationLog(join(dir, 'conv'))
    assert.equal(log.record('default', row('s1', 1, '甲')), true)
    assert.equal(log.record('default', row('s1', 1, '甲')), false, 'sessionId#seq 去重')
    log.record('default', row('s2', 1, '乙', 'assistant', 'qq-private', 2000))
    log.record('other', row('s3', 1, '丙'))
    assert.deepEqual(log.recent('default', 10).map((r) => r.text), ['甲', '乙'], '按时间升序')
    assert.deepEqual(log.recent('default', 1).map((r) => r.text), ['乙'], 'recent 取最近 N 条')
    assert.deepEqual(log.recent('other', 10).map((r) => r.text), ['丙'], '档隔离')
    assert.deepEqual(log.recent('missing', 10), [], '未知档空')
    // 重启（新实例读同一目录）
    const reopened = new ConversationLog(join(dir, 'conv'))
    assert.deepEqual(reopened.recent('default', 10).map((r) => r.text), ['甲', '乙'], '持久化可读')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('D104 search 关键词回查（窗口外原文）+ 环形截断', () => {
  const dir = tmpDir()
  try {
    const log = new ConversationLog(join(dir, 'conv'))
    log.record('default', row('s1', 1, '主人喜欢蓝色'))
    log.record('default', row('s1', 2, '今天聊了火箭'))
    log.record('default', row('s1', 3, '蓝色的天空'))
    assert.deepEqual(log.search('default', '蓝色').map((r) => r.seq), [1, 3])
    assert.deepEqual(log.search('default', '蓝色', 1).map((r) => r.seq), [3], '最近命中优先')
    assert.deepEqual(log.search('default', '不存在'), [])
    assert.deepEqual(log.search('default', '  '), [], '空查询不返回')
    // cap=2：只留最近 2 条
    for (let i = 4; i <= 6; i++) log.record('default', row('s1', i, `第${i}条`), 2)
    assert.deepEqual(log.recent('default', 10).map((r) => r.seq), [5, 6], '环形截断丢最老')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('D104 bindConversationLog：session/event 按 slotId 写入；反查不到（蒸馏会话）跳过；关闭不写', () => {
  const dir = tmpDir()
  try {
    const log = new ConversationLog(join(dir, 'conv'))
    const listeners = {}
    const ctx = { on: (event, cb) => { listeners[event] = cb; return () => { delete listeners[event] } } }
    const resolve = (sessionId) => {
      if (sessionId === 's-pet') return { slotId: 'default', entry: 'pet-ai' }
      if (sessionId === 's-live') return { slotId: 'live-slot', entry: 'live:123:p2' }
      return undefined // 蒸馏隐藏会话
    }
    let enabled = true
    const dispose = bindConversationLog(ctx, { log, resolve, enabled: () => enabled, logWarn: () => {} })
    const userEvent = { type: 'user/message', seq: 1, time: 5000, data: { content: [{ type: 'text', text: '主人说' }], source: { kind: 'user' } } }
    const toolEvent = { type: 'tool/result', seq: 2, time: 6000, data: { message: { content: [{ type: 'text', text: '工具' }] } } }
    listeners['session/event']({ id: 's-pet' }, userEvent)
    listeners['session/event']({ id: 's-pet' }, toolEvent)
    listeners['session/event']({ id: 's-distill-hidden' }, { ...userEvent, seq: 9 })
    listeners['session/event']({ id: 's-pet' }, { type: 'user/message', seq: 3, time: 7000, data: { content: [{ type: 'text', text: '' }], source: { kind: 'user' } } })
    assert.deepEqual(log.recent('default', 10).map((r) => r.text), ['主人说'], '只记 user 非空消息；tool/空文本/蒸馏会话都不写')
    listeners['session/event']({ id: 's-live' }, { ...userEvent, seq: 4, data: { content: [{ type: 'text', text: '弹幕甲' }], source: { kind: 'user' } } })
    assert.deepEqual(log.recent('live-slot', 10).map((r) => r.text), ['弹幕甲'], 'live 会话按自己的档写')
    enabled = false
    listeners['session/event']({ id: 's-pet' }, { ...userEvent, seq: 5, data: { content: [{ type: 'text', text: '关闭后' }], source: { kind: 'user' } } })
    assert.deepEqual(log.recent('default', 10).map((r) => r.text), ['主人说'], 'enabled=false 不写')
    dispose()
    assert.equal(listeners['session/event'], undefined, 'disposer 摘除监听')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('D104 normalizeConfig：conversationWindow 钳制 0..500，默认 100', () => {
  assert.equal(normalizeConfig({}).conversationWindow, 100)
  assert.equal(normalizeConfig({ conversationWindow: 0 }).conversationWindow, 0)
  assert.equal(normalizeConfig({ conversationWindow: 999 }).conversationWindow, 500)
  assert.equal(normalizeConfig({ conversationWindow: -5 }).conversationWindow, 0)
})

test('D110 estimateTokens：只数指定会话的行，2 字符≈1 token，空档=0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-conv-tokens-'))
  try {
    const log = new ConversationLog(dir)
    assert.equal(log.estimateTokens('default'), 0, '空档 = 新对话上下文 0')
    log.record('default', { at: 1, sessionId: 's-a', entry: 'pet-ai', role: 'user', text: '一二三四', seq: 1 })
    log.record('default', { at: 2, sessionId: 's-a', entry: 'pet-ai', role: 'assistant', text: '五六七', seq: 2 })
    log.record('default', { at: 3, sessionId: 's-b', entry: 'pet-ai', role: 'user', text: '别的会话很长很长', seq: 1 })
    assert.equal(log.estimateTokens('default'), 8, '全档 4+3+8=15 字符 → 8 token')
    assert.equal(log.estimateTokens('default', 's-a'), 4, '只数本会话 7 字符 → 4 token')
    assert.equal(log.estimateTokens('default', 's-c'), 0, '未知会话按新对话放行')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('D122 pruneSession：只摘掉指定会话的行（其余会话与档不动，落盘可读）', () => {
  const dir = tmpDir()
  try {
    const log = new ConversationLog(join(dir, 'conv'))
    log.record('default', row('s1', 1, '甲'))
    log.record('default', row('s2', 1, '乙', 'assistant', 'qq-private', 2000))
    log.record('default', row('s1', 2, '丙', 'assistant', 'pet-ai', 3000))
    log.record('other', row('s1', 3, '丁'))
    assert.equal(log.pruneSession('default', 's1'), 2, '摘掉 s1 在 default 档的两行')
    assert.deepEqual(log.recent('default', 10).map((r) => r.text), ['乙'], '别的会话保留')
    assert.deepEqual(log.recent('other', 10).map((r) => r.text), ['丁'], '别的档不动')
    assert.equal(log.pruneSession('default', 's1'), 0, '没有可摘的 = 0')
    const reopened = new ConversationLog(join(dir, 'conv'))
    assert.deepEqual(reopened.recent('default', 10).map((r) => r.text), ['乙'], '落盘可读')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
