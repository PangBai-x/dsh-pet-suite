/**
 * dsh-pet-suite 直播闸门单测（M6 前置 / D66，live-gate.ts）：
 *
 * 敏感词（内置底表 + 配置叠加，只拦弹幕文本）、抽样（rate 两态 + random 注入、
 * owner 绕）、同用户冷却（owner 豁免、窗口过期）、忙线抑制（p2 只拦、p0/p1
 * 豁免——礼物/主人不受抑制，§13 line 623）、snapshot。时钟/random 全注入可测。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { BUILTIN_SENSITIVE_WORDS, LiveGate, containsSensitiveWord } from '../package/dist/live-gate.js'

const danmaku = (text = '你好呀', uid = 100) => ({ kind: 'danmaku', uid, uname: `用户${uid}`, text })
const gift = (uid = 100) => ({ kind: 'gift', uid, uname: `用户${uid}`, giftName: '小花', giftCount: 1 })
const follow = (uid = 100) => ({ kind: 'follow', uid, uname: `用户${uid}` })

function makeGate({ sampleRate = 1, userCooldownSec = 60, sensitiveWords = [], clockNow = 1_000_000, random = () => 0 } = {}) {
  let now = clockNow
  const gate = new LiveGate({ sampleRate, userCooldownSec, sensitiveWords }, () => now, random)
  return {
    gate,
    advance: (ms) => { now += ms },
    now: () => now,
  }
}

/* ── 敏感词 ─────────────────────────────────────────────────────────────── */

test('containsSensitiveWord：内置底表命中 + 配置叠加 + ASCII 大小写不敏感', () => {
  assert.equal(containsSensitiveWord('来加微信详聊'), '加微信', '内置底表')
  assert.equal(containsSensitiveWord('快加QQ群'), '加qq', 'ASCII 不分大小写')
  assert.equal(containsSensitiveWord('正常弹幕内容'), null)
  assert.equal(containsSensitiveWord('这是自定义词测试', [' 自定义词 ']), '自定义词', '配置叠加 + 去空白')
  assert.ok(BUILTIN_SENSITIVE_WORDS.length >= 10, '底表非空且有一定覆盖')
})

test('decide：敏感词命中直接丢（reason=sensitive，与抽样无关）', () => {
  const { gate } = makeGate({ sampleRate: 1, sensitiveWords: ['自定义违禁词'] })
  assert.equal(gate.decide(danmaku('加微信刷单'), 'danmaku', false).reason, 'sensitive', '内置底表')
  assert.equal(gate.decide(danmaku('自定义违禁词'), 'danmaku', false).reason, 'sensitive', '配置叠加')
})

test('decide：敏感词只拦弹幕输入——礼物/关注事件不过文本过滤', () => {
  const { gate } = makeGate({ sampleRate: 1, sensitiveWords: ['小花'] })
  // 礼物名即使含配置词也不拦（事件元数据非自由文本）
  assert.equal(gate.decide(gift(), 'danmaku', false).reason, 'ok')
  assert.equal(gate.decide(follow(), 'danmaku', false).reason, 'ok')
})

/* ── 抽样 ───────────────────────────────────────────────────────────────── */

test('decide：抽样两态（rate=0 全丢 / rate=1 全过）+ owner 绕抽样', () => {
  const zero = makeGate({ sampleRate: 0 }).gate
  assert.equal(zero.decide(danmaku(), 'danmaku', false).reason, 'sampled')
  assert.equal(zero.decide(danmaku(), 'owner', false).reason, 'ok', '主人弹幕绕抽样（§13 P1）')
  assert.equal(zero.decide(gift(), 'danmaku', false).reason, 'ok', '礼物不抽样（事件型）')

  const one = makeGate({ sampleRate: 1 }).gate
  assert.equal(one.decide(danmaku(), 'danmaku', false).reason, 'ok')
})

test('decide：random 注入可测——random >= rate 即丢', () => {
  // random 恒返 0.9：rate 0.5 → 0.9>=0.5 丢；rate 0.95 → 过
  assert.equal(makeGate({ sampleRate: 0.5, random: () => 0.9 }).gate.decide(danmaku(), 'danmaku', false).reason, 'sampled')
  assert.equal(makeGate({ sampleRate: 0.95, random: () => 0.9 }).gate.decide(danmaku(), 'danmaku', false).reason, 'ok')
})

/* ── 冷却 ───────────────────────────────────────────────────────────────── */

test('decide/commit：同用户冷却 60s（过期放行、他人不受牵连、owner 豁免）', () => {
  const t = makeGate({ userCooldownSec: 60 })
  assert.equal(t.gate.decide(danmaku('第一次', 100), 'danmaku', false).reason, 'ok')
  t.gate.commit(danmaku('第一次', 100), 'danmaku')
  assert.equal(t.gate.decide(danmaku('冷却期内', 100), 'danmaku', false).reason, 'cooldown')
  assert.equal(t.gate.decide(danmaku('别人不牵连', 200), 'danmaku', false).reason, 'ok')
  assert.equal(t.gate.decide(danmaku('主人绕冷却', 100), 'owner', false).reason, 'ok')
  t.advance(60_001)
  assert.equal(t.gate.decide(danmaku('过期放行', 100), 'danmaku', false).reason, 'ok')
})

test('decide/commit：冷却对礼物事件同样生效（谢礼风暴也要节流）', () => {
  const t = makeGate({})
  t.gate.commit(gift(), 'danmaku')
  assert.equal(t.gate.decide(gift(), 'danmaku', false).reason, 'cooldown', '同用户 60s 内第二份礼物不再生成谢礼')
})

/* ── 忙线抑制（§13 line 623：p2 只拦、p0/p1 豁免） ───────────────────────── */

test('decide：忙线窗内 p2 弹幕抑制，礼物/主人弹幕豁免', () => {
  const { gate } = makeGate({})
  assert.equal(gate.decide(danmaku('被抑制', 300), 'danmaku', true).reason, 'busy')
  assert.equal(gate.decide(danmaku('主人不受抑制', 999), 'owner', true).reason, 'ok')
  assert.equal(gate.decide(gift(300), 'danmaku', true).reason, 'ok', 'p0 礼物豁免忙线抑制')
  assert.equal(gate.decide(follow(300), 'danmaku', true).reason, 'ok')
})

/* ── 判定序 ─────────────────────────────────────────────────────────────── */

test('decide 判定序：敏感词 > 抽样 > 冷却 > 忙线（先到先报）', () => {
  const t = makeGate({ sampleRate: 0 }) // 全丢档
  t.gate.commit(danmaku('冷却中', 100), 'danmaku')
  assert.equal(t.gate.decide(danmaku('加微信', 100), 'danmaku', true).reason, 'sensitive', '敏感词最优先')
  assert.equal(t.gate.decide(danmaku('普通话', 100), 'danmaku', true).reason, 'sampled', '其次抽样')
  t.advance(1_000)
  // rate=1 冷却中 → cooldown（还没到忙线判定）
  const t2 = makeGate({ sampleRate: 1 })
  t2.gate.commit(danmaku('冷却中', 100), 'danmaku')
  assert.equal(t2.gate.decide(danmaku('普通话', 100), 'danmaku', true).reason, 'cooldown', '冷却先于忙线')
})

/* ── snapshot ───────────────────────────────────────────────────────────── */

test('snapshot：冷却用户计数', () => {
  const t = makeGate({})
  assert.deepEqual(t.gate.snapshot(), { users: 0 })
  t.gate.commit(danmaku('hi', 100), 'danmaku')
  t.gate.commit(danmaku('hi', 200), 'danmaku')
  t.gate.commit(danmaku('hi', 100), 'owner') // owner 不记账
  assert.deepEqual(t.gate.snapshot(), { users: 2 })
})
