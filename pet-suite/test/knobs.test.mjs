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

test('channelOfEntry：入口 → 通道映射（qq 系 / live / pet 系）', () => {
  assert.equal(channelOfEntry('qq-private'), 'qq-onebot')
  assert.equal(channelOfEntry('dm:12345'), 'qq-onebot')
  assert.equal(channelOfEntry('qq-group:42'), 'qq-onebot')
  assert.equal(channelOfEntry('qq-official:c123'), 'qq-official')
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
  assert.deepEqual(factoryKnobs('qq-onebot', 'group'), { search: 'off', reasoning: 'low' })
  assert.deepEqual(factoryKnobs('qq-onebot', 'private'), { search: 'auto', reasoning: 'default' })
  assert.deepEqual(factoryKnobs('qq-official', 'group'), { search: 'off', reasoning: 'low' })
  assert.deepEqual(factoryKnobs('live', 'default'), { search: 'off', reasoning: 'low' })
  assert.deepEqual(factoryKnobs('pet', 'default'), { search: 'auto', reasoning: 'default' })
  assert.deepEqual(factoryKnobs('web', 'default'), { search: 'auto', reasoning: 'default' })
})

test('解析链：channelDefaults 缺项 = 出厂矩阵兜底（来源 factory）', () => {
  const r = resolveKnobs('qq-group:42', {})
  assert.deepEqual({ search: r.search, reasoning: r.reasoning }, { search: 'off', reasoning: 'low' })
  assert.equal(r.searchSource, 'factory')
  assert.equal(r.reasoningSource, 'factory')
  assert.equal(r.channel, 'qq-onebot')
})

test('解析链：channelDefaults[通道] 逐键生效，缺键逐键回退出厂', () => {
  // 只配 search（半组配置不整组作废）
  const r = resolveKnobs('qq-private', { 'qq-onebot': { search: 'off', reasoning: 'default' } })
  assert.equal(r.search, 'off')
  assert.equal(r.searchSource, 'channel')
  assert.equal(r.reasoning, 'default')
  assert.equal(r.reasoningSource, 'channel')

  const r2 = resolveKnobs('qq-private', { 'qq-onebot': { search: 'off', reasoning: 'invalid' } })
  assert.equal(r2.search, 'off', '合法键生效')
  assert.equal(r2.reasoningSource, 'factory', '非法 reasoning 键回退出厂')
})

test('解析链：scope 覆盖 > 通道配置 > 出厂（逐键独立溯源）', () => {
  const r = resolveKnobs(
    'qq-group:42',
    { 'qq-onebot': { search: 'auto', reasoning: 'low' } },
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
