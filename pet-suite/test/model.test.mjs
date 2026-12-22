/**
 * dsh-pet-suite core 纯函数单测（node --test）。覆盖：出厂预置 / 绑定解析
 * （D22 不可用语义）/ 频次闸门（D22 冷却+日限+跨日重置）/ 工具白名单合成（红线5+D22）。
 * 运行：node --test pet-suite/test/（针对 tsc 产物 dist；由 run-tests 脚本先构建）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { legacyFactoryData } from './fixtures.mjs'
import {
  checkFrequency,
  commitFrequency,
  composeToolAllowlist,
  dayKeyOf,
  factoryCapabilities,
  factoryData,
  intersectKnownTools,
  normalizeReplyCharLimit,
  resolveEntry,
  resolveReplyLimit,
  sessionMapKey,
} from '../package/dist/model.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')

test('factoryData: 出厂无预设——空档/空卡/空绑定（D112）', () => {
  const data = factoryData(T0)
  assert.deepEqual(data.slots, {})
  assert.deepEqual(data.cards, {})
  assert.deepEqual(data.bindings, {})
  assert.deepEqual(data.sessionMap, {})
  assert.equal(data.version, 1)
})

test('resolveEntry: 未绑定 = 不可用（D22）', () => {
  const data = legacyFactoryData(T0)
  const fail = resolveEntry('qq-group:123456', data)
  assert.equal(fail.ok, false)
  assert.equal(fail.code, 'SLOT_NOT_CONFIGURED')
  assert.match(fail.message, /未绑定人格档/)
})

test('resolveEntry: 正常 / 档缺失 / 卡缺失 / 临时换档', () => {
  const data = legacyFactoryData(T0)
  const ok = resolveEntry('pet-ai', data)
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.slot.id, 'default')
    assert.equal(ok.card.id, 'card-mingyue')
    assert.equal(ok.temporary, false)
  }
  // 档缺失 = 数据损坏显式报错
  data.bindings['pet-ai'].slotId = 'ghost'
  assert.equal(resolveEntry('pet-ai', data).code, 'SLOT_MISSING')
  // 卡缺失
  data.bindings['pet-ai'].slotId = 'default'
  data.bindings['pet-ai'].cardId = 'ghost'
  assert.equal(resolveEntry('pet-ai', data).code, 'CARD_MISSING')
  // 临时换档（D24）
  data.bindings['pet-ai'].cardId = 'card-mingyue'
  data.bindings['pet-ai'].restoredFrom = { slotId: 'default', cardId: 'card-mingyue' }
  const tmp = resolveEntry('pet-ai', data)
  assert.equal(tmp.ok, true)
  if (tmp.ok) assert.deepEqual(tmp.restoredFrom, { slotId: 'default', cardId: 'card-mingyue' })
})

test('checkFrequency: 不限制 / 冷却 / 日限 / 跨日重置', () => {
  const unlimited = { enabled: true, cooldownSec: 0, dailyLimit: 0 }
  assert.equal(checkFrequency(unlimited, undefined, T0).allowed, true)
  // 冷却 60s：40s 前成功过 → 拒绝并提示剩余
  const cooled = { enabled: true, cooldownSec: 60, dailyLimit: 0 }
  const state = { day: dayKeyOf(T0), used: 1, lastSuccessAt: T0 - 40_000 }
  const blocked = checkFrequency(cooled, state, T0)
  assert.equal(blocked.allowed, false)
  assert.match(blocked.reason, /冷却/)
  assert.equal(checkFrequency(cooled, state, T0 + 61_000).allowed, true)
  // 日限 2：用满 → 拒绝
  const limited = { enabled: true, cooldownSec: 0, dailyLimit: 2 }
  const full = { day: dayKeyOf(T0), used: 2, lastSuccessAt: T0 - 5000 }
  const capped = checkFrequency(limited, full, T0)
  assert.equal(capped.allowed, false)
  assert.match(capped.reason, /额度/)
  // 跨自然日：used 归零
  const nextDay = T0 + 24 * 3600 * 1000
  assert.equal(checkFrequency(limited, full, nextDay).allowed, true)
  assert.equal(checkFrequency(limited, full, nextDay).state.used, 0)
})

test('commitFrequency: 成功才计数，冷却起点=成功时刻（D22）', () => {
  const gated = checkFrequency({ enabled: true, cooldownSec: 30, dailyLimit: 5 }, undefined, T0)
  const committed = commitFrequency(gated.state, T0)
  assert.equal(committed.used, 1)
  assert.equal(committed.lastSuccessAt, T0)
  const again = checkFrequency({ enabled: true, cooldownSec: 30, dailyLimit: 5 }, committed, T0 + 10_000)
  assert.equal(again.allowed, false)
})

test('composeToolAllowlist: 红线5白名单 ∩ D22 档级开关裁剪', () => {
  const slot = legacyFactoryData(T0).slots.default
  const base = composeToolAllowlist(['memory', 'attachment', 'todo'], slot)
  assert.deepEqual(base, ['attachment', 'memory', 'todo'])
  // 白名单里勾上生图工具 → 档开关开着则可见
  const withGen = composeToolAllowlist(['memory', 'attachment', 'todo', 'imagegen', 'videogen'], slot)
  assert.deepEqual(withGen, ['attachment', 'imagegen', 'memory', 'todo', 'videogen'])
  // 关生图/生视频 → 工具表裁掉（D22 执行点）
  const cappedSlot = {
    ...slot,
    capabilities: {
      ...slot.capabilities,
      imagegen: { enabled: false, cooldownSec: 0, dailyLimit: 0 },
      videogen: { enabled: false, cooldownSec: 0, dailyLimit: 0 },
    },
  }
  assert.deepEqual(composeToolAllowlist(['memory', 'attachment', 'todo', 'imagegen', 'videogen'], cappedSlot), [
    'attachment',
    'memory',
    'todo',
  ])
  // 开关关但白名单没勾 → 本来就不可见
  assert.deepEqual(composeToolAllowlist(['memory'], cappedSlot), ['memory'])
})

test('sessionMapKey: (入口,档) 二元组键', () => {
  assert.equal(sessionMapKey('pet-ai', 'default'), 'pet-ai|default')
  assert.equal(sessionMapKey('qq-group:123', 'work'), 'qq-group:123|work')
})

test('intersectKnownTools: 白名单 ∩ 宿主已知工具（restrict 未知名会 throw，先取交集）', () => {
  // 部分命中：命中的保留（排序），未命中显式上报 dropped
  assert.deepEqual(intersectKnownTools(['todo', 'pwsh', 'memory'], ['pwsh', 'read', 'todo_write']), {
    allow: ['pwsh'],
    dropped: ['memory', 'todo'],
  })
  // 全命中：dropped 空
  assert.deepEqual(intersectKnownTools(['read', 'glob'], ['glob', 'read']), { allow: ['glob', 'read'], dropped: [] })
  // 全未命中（探针 profile：memory/attachment/todo 都不存在）→ 零工具（红线 5 fail-closed）
  assert.deepEqual(intersectKnownTools(['memory', 'attachment', 'todo'], ['pwsh', 'read', 'todo_write']), {
    allow: [],
    dropped: ['attachment', 'memory', 'todo'],
  })
  // 宿主零工具 → 零交集
  assert.deepEqual(intersectKnownTools(['memory'], []), { allow: [], dropped: ['memory'] })
})

/* ------------------------------------------------- D119：回复字数上限解析 */

test('D119 normalizeReplyCharLimit：只认 10–500 的有限数（向下取整）；其余 = 未设', () => {
  assert.equal(normalizeReplyCharLimit(50), 50)
  assert.equal(normalizeReplyCharLimit(10), 10, '下边界')
  assert.equal(normalizeReplyCharLimit(500), 500, '上边界')
  assert.equal(normalizeReplyCharLimit(480.9), 480, '浮点向下取整')
  for (const bad of [9, 501, 0, -5, NaN, Infinity, '50', null, undefined, {}]) {
    assert.equal(normalizeReplyCharLimit(bad), undefined, `非法值 ${String(bad)} = 未设`)
  }
})

test('D119/D121 resolveReplyLimit：只认档级上限，未设 = 不限制（没有通道默认）', () => {
  assert.equal(resolveReplyLimit({ replyCharLimit: 200 }), 200, '档级生效')
  assert.equal(resolveReplyLimit({}), undefined, '档未设 = 不限制')
  assert.equal(resolveReplyLimit(undefined), undefined)
  assert.equal(resolveReplyLimit({ replyCharLimit: 5 }), undefined, '档级脏值 = 当未设')
  assert.equal(resolveReplyLimit({ replyCharLimit: 480.9 }), 480)
})
