/**
 * D44：桌宠服务端组件（pet row）+ 档/入口只读总览。
 *
 * 边界纪律：pet 组件只做连接/配对/在线状态，**不闸门任何入口**；
 * 档/绑定/会话全在 core store（记忆以档为主）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply as applyPet, Config as PetConfig } from '../package/dist/pet.js'
import { getPetSurface, setPetCore, setPetSurface } from '../package/dist/coreregistry.js'
import { buildOverview } from '../package/dist/api.js'

function fakeCtx(log = []) {
  return {
    logger: { info: (m) => log.push(['info', m]), warn: (m) => log.push(['warn', m]), error: (m) => log.push(['error', m]) },
    on: () => () => {},
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
  }
}

function fakeCore(overrides = {}) {
  return {
    ...overrides,
    config: () => ({ localToken: overrides.localToken ?? '', sttChain: [] }),
    clients: overrides.clients ?? (() => []),
  }
}

test('pet row：注册连接/状态面；clientToken 优先于 core localToken', () => {
  setPetCore(fakeCore({ localToken: 'core-token' }))
  setPetSurface(undefined)
  const ctx = fakeCtx()
  applyPet(ctx, { clientToken: { get: () => 'pet-token' }, presenceTtlSec: { get: () => 30 } })
  const surface = getPetSurface()
  assert.ok(surface)
  assert.equal(surface.token(), 'pet-token')
  assert.deepEqual(surface.connection(), { entries: ['pet-ai', 'pet-files', 'pet-shot', 'pet-screen'], tokenConfigured: true, tokenSource: 'pet' })
  assert.equal(surface.status().ttlSec, 30)
})

test('pet row：clientToken 为空 → 回退 core localToken（tokenSource=core）', () => {
  setPetCore(fakeCore({ localToken: 'core-token' }))
  setPetSurface(undefined)
  applyPet(fakeCtx(), { clientToken: { get: () => '' }, presenceTtlSec: { get: () => 60 } })
  assert.deepEqual(getPetSurface().connection(), { entries: ['pet-ai', 'pet-files', 'pet-shot', 'pet-screen'], tokenConfigured: true, tokenSource: 'core' })
})

test('pet row：两处都没配 → tokenSource=none（同机开放语义由 core 决定）', () => {
  setPetCore(fakeCore())
  setPetSurface(undefined)
  applyPet(fakeCtx(), {})
  assert.deepEqual(getPetSurface().connection(), { entries: ['pet-ai', 'pet-files', 'pet-shot', 'pet-screen'], tokenConfigured: false, tokenSource: 'none' })
})

test('pet row：缺 core 硬依赖 → 不挂 surface、显式留痕等待（D74 有界轮询，替代同步 throw）', () => {
  setPetCore(undefined)
  setPetSurface(undefined)
  const log = []
  const ctx = fakeCtx(log)
  assert.doesNotThrow(() => applyPet(ctx, {}), 'D74 起不再同步 throw（boot 竞态治理，§9 #56 同款）')
  assert.equal(getPetSurface(), undefined, 'core 缺席期间不挂 surface')
  assert.ok(log.some(([, m]) => m.includes('core 行尚未装载')), '显式留痕（红线 7）')
  assert.ok(log.some(([, m]) => m.includes('100ms 轮询等待')), '有界轮询口径可见')
})

test('pet Config：字段默认值与 volatile 元数据（设置面可写的前提）', () => {
  assert.equal(PetConfig.dict.clientToken.meta.volatile, true)
  assert.equal(PetConfig.dict.presenceTtlSec.meta.volatile, true)
  assert.equal(PetConfig.dict.presenceTtlSec.meta.default, 60)
})

test('buildOverview：档、绑定、档内对话、组件状态', () => {
  const store = {
    get: () => ({
      slots: {
        _default: {
          id: '_default',
          name: '默认档',
          mainCardId: 'card-1',
          capabilities: { stt: { enabled: true, cooldownSec: 0, dailyLimit: 0 } },
          distillEnabled: true,
          factory: true,
        },
      },
      cards: { 'card-1': { id: 'card-1' } },
      bindings: {
        'pet-ai': { slotId: '_default', cardId: 'card-1' },
        'qq-private': { slotId: '_default', cardId: 'card-1', restoredFrom: { slotId: 'work', cardId: 'card-1' } },
        'qq-official-group:abc': { slotId: 'ghost-slot', cardId: 'card-1' },
      },
      sessionMap: {
        'pet-ai|_default': { sessionId: 's1', createdAt: 1, cardId: 'card-1' },
        'qq-private|_default': { sessionId: 's2', createdAt: 2, cardId: 'card-1' },
        'qq-group:1|_default': { sessionId: 's3', createdAt: 3, cardId: 'card-1' },
      },
    }),
  }
  const deps = {
    store,
    config: () => ({}),
    revision: () => 0,
    clientEntry: () => undefined,
  }
  const ctx = {
    loader: {
      entries: () => [
        { options: { id: 'pet-suite-core', name: 'dsh-pet-suite', disabled: false } },
        { options: { id: 'pet-suite-pet', name: 'dsh-pet-suite/pet', disabled: true } },
        { options: { id: 'other', name: 'other-plugin', disabled: false } },
      ],
    },
  }
  const out = buildOverview(ctx, deps)
  assert.equal(out.slots.length, 1)
  const slot = out.slots[0]
  assert.equal(slot.entries.length, 2)
  assert.equal(slot.entries.find((e) => e.entry === 'qq-private').temporary, true)
  assert.equal(slot.sessions.length, 3) // 同档三条对话（含群）
  // D115：蒸馏总开关必须下发，否则设置页 checkbox 永远读不到、勾不上
  assert.equal(slot.distillEnabled, true)
  assert.equal(slot.distillGroups, false)
  // D113：入口中文标签与会话标题同源，存量群入口也进绑定列表
  assert.equal(out.entryLabels['pet-ai'], '桌宠·对话')
  assert.equal(out.entryLabels['qq-private'], 'QQ 私聊')
  assert.equal(out.entryLabels['qq-group:1'], 'QQ 群 1')
  assert.equal(out.entryLabels['qq-official-group:abc'], 'QQ 群 abc（官方）')
  assert.ok(out.knownEntries.includes('qq-group:1'))
  // 已知组件清单打底 + 实测行覆盖：可选组件即使禁用也在列（设置页要显示开关状态）
  assert.deepEqual(
    out.components.map((c) => [c.id, c.enabled]),
    [
      ['pet-suite-core', true],
      ['pet-suite-pet', false],
      ['pet-suite-qq', false],
      ['pet-suite-bilibili', false],
    ],
  )
  assert.deepEqual(out.counts, { slots: 1, cards: 1, sessions: 3 })
})
