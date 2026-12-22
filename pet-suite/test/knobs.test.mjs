/**
 * dsh-pet-suite knobs.ts 单测（D62 / §9.4）：入口→通道映射、出厂矩阵、
 * 解析链（scope 覆盖 > 通道配置 > 出厂矩阵）、逐键溯源、宽容校验。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  channelOfEntry,
  entryScene,
  factoryKnobs,
  resolveKnobs,
  sanitizeOverride,
} from '../package/dist/knobs.js'

test('channelOfEntry：入口 → 通道映射（D129：官方Bot + OneBot 共用 qq）', () => {
  assert.equal(channelOfEntry('qq-private'), 'qq')
  assert.equal(channelOfEntry('dm:12345'), 'qq')
  assert.equal(channelOfEntry('qq-group:42'), 'qq')
  assert.equal(channelOfEntry('qq-official:c123'), 'qq')
  assert.equal(channelOfEntry('qq-official-group:abc'), 'qq')
  assert.equal(channelOfEntry('live:12345:p0'), 'live')
  assert.equal(channelOfEntry('pet-ai'), 'pet')
  assert.equal(channelOfEntry('pet-files'), 'pet')
  assert.equal(channelOfEntry('pet-shot'), 'pet')
  assert.equal(channelOfEntry('pet-screen'), 'pet')
})

test('entryScene：qq 通道分私聊/群；其余 default', () => {
  assert.equal(entryScene('qq-group:42'), 'group')
  assert.equal(entryScene('qq-private'), 'private')
  assert.equal(entryScene('dm:12345'), 'private')
  assert.equal(entryScene('pet-ai'), 'default')
  assert.equal(entryScene('live:1:p0'), 'default')
})

test('factoryKnobs：出厂矩阵（qq 群 off/low；qq 私聊 auto/default；live off/low；pet auto/default）', () => {
  assert.deepEqual(factoryKnobs('qq', 'group'), { search: 'off', reasoning: 'low' })
  assert.deepEqual(factoryKnobs('qq', 'private'), { search: 'auto', reasoning: 'default' })
  assert.deepEqual(factoryKnobs('qq', 'default'), { search: 'auto', reasoning: 'default' })
  assert.deepEqual(factoryKnobs('live', 'default'), { search: 'off', reasoning: 'low' })
  assert.deepEqual(factoryKnobs('pet', 'default'), { search: 'auto', reasoning: 'default' })
  assert.deepEqual(factoryKnobs('web', 'default'), { search: 'auto', reasoning: 'default' })
})

test('解析链：channelDefaults 缺项 = 出厂矩阵兜底（来源 factory）', () => {
  const r = resolveKnobs('qq-group:42', {})
  assert.deepEqual({ search: r.search, reasoning: r.reasoning }, { search: 'off', reasoning: 'low' })
  assert.equal(r.searchSource, 'factory')
  assert.equal(r.reasoningSource, 'factory')
  assert.equal(r.channel, 'qq')
})

test('解析链：channelDefaults[通道] 逐键生效，缺键逐键回退出厂', () => {
  // 只配 search（半组配置不整组作废）
  const r = resolveKnobs('qq-private', { qq: { search: 'off', reasoning: 'default' } })
  assert.equal(r.search, 'off')
  assert.equal(r.searchSource, 'channel')
  assert.equal(r.reasoning, 'default')
  assert.equal(r.reasoningSource, 'channel')

  const r2 = resolveKnobs('qq-private', { qq: { search: 'off', reasoning: 'invalid' } })
  assert.equal(r2.search, 'off', '合法键生效')
  assert.equal(r2.reasoningSource, 'factory', '非法 reasoning 键回退出厂')
})

test('D129：官方 Bot 与 OneBot 共用 qq 配置；老配置键逐键兜底（qq-onebot 优先）', () => {
  const a = resolveKnobs('qq-private', { qq: { search: 'always', reasoning: 'low' } })
  const b = resolveKnobs('qq-official-group:abc', { qq: { search: 'always', reasoning: 'low' } })
  assert.deepEqual([a.search, a.reasoning], [b.search, b.reasoning], '两种传输共用同一份配置')

  const old = resolveKnobs('qq-private', { 'qq-onebot': { search: 'always' }, 'qq-official': { search: 'off' } })
  assert.equal(old.search, 'always', '老 qq-onebot 优先于 qq-official')
  assert.equal(old.searchSource, 'channel')
  const onlyOfficial = resolveKnobs('qq-official:c1', { 'qq-official': { reasoning: 'high' } })
  assert.equal(onlyOfficial.reasoning, 'high', '只有旧 qq-official 时照读')
  const mixed = resolveKnobs('qq-group:42', { qq: { search: 'auto' }, 'qq-onebot': { search: 'off' } })
  assert.equal(mixed.search, 'auto', '新键 qq 优先于老键')
})

test('解析链：scope 覆盖 > 通道配置 > 出厂（逐键独立溯源）', () => {
  const r = resolveKnobs(
    'qq-group:42',
    { qq: { search: 'auto', reasoning: 'low' } },
    { reasoning: 'high' },
  )
  assert.equal(r.search, 'auto', 'search 走通道配置')
  assert.equal(r.searchSource, 'channel')
  assert.equal(r.reasoning, 'high', 'reasoning 被 scope 覆盖')
  assert.equal(r.reasoningSource, 'scope')
})

test('解析链：owner 群（qq-group 也是 group 场景）出厂即 off/low（§9.4 成本闸门）', () => {
  const r = resolveKnobs('qq-group:42', {}, undefined)
  assert.deepEqual({ search: r.search, reasoning: r.reasoning }, { search: 'off', reasoning: 'low' })
})

test('sanitizeOverride：宽容校验，非法键丢弃；全非法 = undefined', () => {
  assert.deepEqual(sanitizeOverride({ search: 'off', reasoning: 'low' }), { search: 'off', reasoning: 'low' })
  assert.deepEqual(sanitizeOverride({ search: 'bogus', reasoning: 'high' }), { reasoning: 'high' })
  assert.deepEqual(sanitizeOverride({ search: 'auto' }), { search: 'auto' })
  assert.equal(sanitizeOverride({ search: 'xxx', reasoning: 'y' }), undefined)
  assert.equal(sanitizeOverride('nonsense'), undefined)
  assert.equal(sanitizeOverride(undefined), undefined)
})
