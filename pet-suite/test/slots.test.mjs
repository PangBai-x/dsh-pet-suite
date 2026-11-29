/**
 * SlotManager 单测：切卡存档语义 / 换绑粘性 / 临时换档 / 删档二次确认与级联清理。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PetStore } from '../package/dist/store.js'
import { SlotManager } from '../package/dist/slots.js'
import { resolveEntry, sessionMapKey } from '../package/dist/model.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-slots-'))
  const store = new PetStore(T0, dir)
  let clock = T0
  const audits = []
  const mgr = new SlotManager(store, {
    now: () => (clock += 1000),
    audit: (actor, entry, action, result, detail) => audits.push({ actor, entry, action, result, detail }),
  })
  return {
    dir,
    store,
    mgr,
    audits,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('/角色：同档切卡，记忆不动，留痕文本生成', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  mgr.createCard('溟月', '你是溟月。')
  const r = mgr.switchCard('pet-ai', '溟月')
  assert.equal(r.ok, true)
  assert.match(r.note, /切换为「溟月」/)
  assert.match(r.note, /记忆不变/)
  assert.equal(store.get().bindings['pet-ai'].cardId, mgr.findCardByName('溟月').id)
  assert.equal(store.get().bindings['pet-ai'].slotId, 'default')
  assert.equal(audits.at(-1).action, 'card.switch')
  // 不存在的卡显式报错
  assert.equal(mgr.switchCard('pet-ai', '不存在').ok, false)
})

test('/档位：换绑粘性 + 存档语义（切回恢复上次卡）', (t) => {
  const { mgr, store, cleanup } = setup()
  t.after(cleanup)
  mgr.createCard('溟月', '你是溟月。')
  mgr.switchCard('pet-ai', '溟月') // pet-ai 在 default 的当前卡 = 溟月
  // 记录 pet-ai 在 default 的会话（含当前卡快照）
  store.mutate((d) => {
    d.sessionMap[sessionMapKey('pet-ai', 'default')] = { sessionId: 'session-x', createdAt: T0, cardId: mgr.findCardByName('溟月').id }
  })
  mgr.createSlot('工作模式')
  // 换绑到工作模式：起步卡 = 该入口在该档的上次卡（无历史）= 档主卡（default 的主卡）
  const r = mgr.rebindSlot('pet-ai', '工作模式')
  assert.equal(r.ok, true)
  assert.match(r.note, /人格\+记忆整体切换/)
  const after = store.get().bindings['pet-ai']
  assert.equal(after.slotId, mgr.findSlotByName('工作模式').id)
  assert.equal(after.cardId, 'card-mingyue') // 档主卡起步
  // 切回 default：存档语义恢复「溟月」
  mgr.rebindSlot('pet-ai', 'default')
  assert.equal(store.get().bindings['pet-ai'].cardId, mgr.findCardByName('溟月').id)
  // 切换粘性：绑定落盘，resolveEntry 反映新档
  assert.equal(resolveEntry('pet-ai', store.get()).ok, true)
})

test('/档位 临时：临时期间记入目标档，/档位 回 恢复原卡（D24）', (t) => {
  const { mgr, store, cleanup } = setup()
  t.after(cleanup)
  mgr.createCard('溟月', 'x')
  mgr.switchCard('pet-ai', '溟月')
  mgr.createSlot('群A档')
  const r = mgr.temporaryRebind('pet-ai', '群A档')
  assert.equal(r.ok, true)
  assert.match(r.note, /临时换档/)
  const tmp = store.get().bindings['pet-ai']
  assert.equal(tmp.restoredFrom.slotId, 'default')
  assert.equal(tmp.restoredFrom.cardId, mgr.findCardByName('溟月').id)
  // 临时期间再 /档位 正式切换 → 被拒
  assert.match(mgr.rebindSlot('pet-ai', 'default').error, /临时换档/)
  // 回：恢复原绑定
  const back = mgr.restoreBinding('pet-ai')
  assert.equal(back.ok, true)
  const restored = store.get().bindings['pet-ai']
  assert.equal(restored.slotId, 'default')
  assert.equal(restored.cardId, mgr.findCardByName('溟月').id)
  assert.equal(restored.restoredFrom, undefined)
  // 再回 → 显式报错
  assert.match(mgr.restoreBinding('pet-ai').error, /不在临时换档中/)
})

test('删档：二次确认 + 级联清理会话映射/频次/解绑入口（高危）', (t) => {
  const { mgr, store, cleanup } = setup()
  t.after(cleanup)
  mgr.createSlot('短命档')
  const slotId = mgr.findSlotByName('短命档').id
  mgr.setEntryBinding('qq-group:10001', { slotId, cardId: 'card-mingyue' })
  store.mutate((d) => {
    d.sessionMap[sessionMapKey('qq-group:10001', slotId)] = { sessionId: 'session-y', createdAt: T0, cardId: 'card-mingyue' }
    d.frequency[`${slotId}|tts`] = { day: '2026-11-22', used: 3, lastSuccessAt: T0 }
  })
  // 无确认码 → 拒绝
  assert.match(mgr.deleteSlot(slotId, undefined, 'CODE123').error, /二次确认/)
  // 错确认码 → 拒绝
  assert.match(mgr.deleteSlot(slotId, 'WRONG', 'CODE123').error, /确认码不匹配/)
  // 正确确认码 → 删除 + 级联
  const r = mgr.deleteSlot(slotId, 'CODE123', 'CODE123')
  assert.equal(r.ok, true)
  assert.match(r.note, /解绑入口/)
  assert.equal(store.get().slots[slotId], undefined)
  assert.equal(store.get().bindings['qq-group:10001'], undefined)
  assert.equal(store.get().sessionMap[sessionMapKey('qq-group:10001', slotId)], undefined)
  assert.equal(store.get().frequency[`${slotId}|tts`], undefined)
  // 出厂档不可删
  assert.match(mgr.deleteSlot('default', 'CODE123', 'CODE123').error, /出厂预置/)
})

test('档级能力开关与模型绑定 setter（D20/D22）+ 审计', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  const r = mgr.setCapability('default', 'imagegen', { enabled: false, cooldownSec: 0, dailyLimit: 0 })
  assert.equal(r.ok, true)
  assert.equal(store.get().slots.default.capabilities.imagegen.enabled, false)
  const m = mgr.setChatModel('default', { provider: 'apiling', model: 'glm-5.3-flash', reasoningEffort: 'low' })
  assert.equal(m.ok, true)
  assert.equal(store.get().slots.default.chatModel.model, 'glm-5.3-flash')
  // 频次 setter 落盘
  assert.ok(audits.some((a) => a.action === 'slot.capability'))
  assert.ok(audits.some((a) => a.action === 'slot.chat-model'))
})

test('删档级联：DSH 会话归档钩子逐条触发（M2.3），失败不阻塞删档', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-slots-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new PetStore(T0, dir)
  const archived = []
  const mgr = new SlotManager(store, {
    now: () => T0,
    audit: () => {},
    // M2.3 归档钩子：记录 sessionId（stopActivity 由 core.ts 实现方决定）
    archiveSession: async (sessionId) => {
      archived.push(sessionId)
    },
  })
  // 建档 + 两个入口的会话映射 + 绑定
  const created = mgr.createSlot('todelete', '', 'admin')
  const slotId = created.value.id
  store.mutate((d) => {
    d.sessionMap[`pet-ai|${slotId}`] = { sessionId: 'session-a', createdAt: T0, cardId: 'card-x' }
    d.sessionMap[`qq-private|${slotId}`] = { sessionId: 'session-b', createdAt: T0, cardId: 'card-x' }
    d.bindings['pet-ai'] = { slotId, cardId: 'card-x', updatedAt: T0 }
  })
  const r = mgr.deleteSlot(slotId, 'CODE42', 'CODE42')
  assert.equal(r.ok, true)
  assert.match(r.note, /DSH 会话归档 2 条/)
  await new Promise((resolve) => setImmediate(resolve))  // 归档钩子是微任务，先放行
  assert.deepEqual(archived.sort(), ['session-a', 'session-b'])

  // 归档钩子抛错 → 删档本身仍成功（异步尽力而为，实现方负责显式日志）
  const created2 = mgr.createSlot('todelete2', '', 'admin')
  store.mutate((d) => {
    d.sessionMap[`pet-ai|${created2.value.id}`] = { sessionId: 'session-c', createdAt: T0, cardId: 'card-x' }
    d.bindings['pet-ai'] = { slotId: created2.value.id, cardId: 'card-x', updatedAt: T0 }
  })
  const mgr2 = new SlotManager(store, {
    now: () => T0,
    audit: () => {},
    archiveSession: async () => {
      throw new Error('host gone')
    },
  })
  const r2 = mgr2.deleteSlot(created2.value.id, 'CODE42', 'CODE42')
  assert.equal(r2.ok, true, '归档失败不阻塞删档')
  assert.equal(store.get().sessionMap[`pet-ai|${created2.value.id}`], undefined)
})

/* ---------------------------------------------------------------- D64 M1.5 第二刀 */

test('renameSlot：改名 + 重名/空名拒绝 + 同名 no-op + factory 可改名（D64）', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  mgr.createSlot('旧名')
  const slotId = mgr.findSlotByName('旧名').id
  const r = mgr.renameSlot(slotId, '新名')
  assert.equal(r.ok, true)
  assert.match(r.note, /已改名「新名」/)
  assert.match(r.note, /记忆\/绑定不动/)
  assert.equal(store.get().slots[slotId].name, '新名')
  assert.ok(audits.some((a) => a.action === 'slot.rename' && a.detail.includes('旧名 → 新名')))
  // 重名（别的档）拒绝
  mgr.createSlot('另一档')
  assert.match(mgr.renameSlot(mgr.findSlotByName('另一档').id, '新名').error, /已存在/)
  // 空名拒绝
  assert.match(mgr.renameSlot(slotId, '   ').error, /档名不能为空/)
  // 同名 no-op（显式说明，不算失败）
  const same = mgr.renameSlot(slotId, '新名')
  assert.equal(same.ok, true)
  assert.match(same.note, /未变化/)
  // 出厂档：可改名、不可删（D64 文案承诺）
  assert.equal(mgr.renameSlot('default', '主档').ok, true)
  assert.equal(store.get().slots.default.name, '主档')
})

test('setMainCard：主卡改绑（name/id 双形态）+ 卡不存在拒绝 + 同卡 no-op（D64）', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  mgr.createCard('溟月', '你是溟月。')
  const card = mgr.findCardByName('溟月')
  const r = mgr.setMainCard('default', '溟月')
  assert.equal(r.ok, true)
  assert.match(r.note, /主卡切换为「溟月」/)
  assert.match(r.note, /只影响新入口的起步人格/)
  assert.equal(store.get().slots.default.mainCardId, card.id)
  assert.ok(audits.some((a) => a.action === 'slot.main-card'))
  // id 形态等价
  assert.equal(mgr.setMainCard('default', card.id).ok, true)
  // 同卡 no-op
  const same = mgr.setMainCard('default', '溟月')
  assert.equal(same.ok, true)
  assert.match(same.note, /已是/)
  // 卡不存在显式报错
  assert.match(mgr.setMainCard('default', '不存在的卡').error, /卡不存在/)
  // 档不存在显式报错
  assert.match(mgr.setMainCard('ghost', '溟月').error, /档不存在/)
})

test('updateCard：全字段编辑 version+1 + 审计 card.update（D64）', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  mgr.createCard('溟月', '初版提示词')
  const cardId = mgr.findCardByName('溟月').id
  const r = mgr.updateCard(cardId, { personaPrompt: '第二版', style: '冷静', taboos: '不谈政治', examples: '示例' })
  assert.equal(r.ok, true)
  assert.match(r.note, /v1→v2/)
  assert.match(r.note, /下一轮对话生效/)
  const card = store.get().cards[cardId]
  assert.equal(card.version, 2)
  assert.equal(card.personaPrompt, '第二版')
  assert.equal(card.style, '冷静')
  assert.equal(card.taboos, '不谈政治')
  assert.equal(card.examples, '示例')
  assert.ok(audits.some((a) => a.action === 'card.update' && a.detail.includes('v1→v2')))
  // 局部 patch：只动一个字段，其余保留
  const r2 = mgr.updateCard(cardId, { style: '更冷静' })
  assert.equal(r2.ok, true)
  assert.equal(store.get().cards[cardId].style, '更冷静')
  assert.equal(store.get().cards[cardId].personaPrompt, '第二版')
  assert.equal(store.get().cards[cardId].version, 3)
  // 重名拒绝 + 空名拒绝 + 卡不存在
  mgr.createCard('别的卡')
  assert.match(mgr.updateCard(cardId, { name: '别的卡' }).error, /已存在/)
  assert.match(mgr.updateCard(cardId, { name: '  ' }).error, /卡名不能为空/)
  assert.match(mgr.updateCard('card-ghost', { style: 'x' }).error, /卡不存在/)
})

test('deleteSlot 内聚记忆清理：deps.memory.clear 随删档触发（D64）', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-slots-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new PetStore(T0, dir)
  const cleared = []
  const mgr = new SlotManager(store, {
    now: () => T0,
    audit: () => {},
    memory: { clear: (slotId) => cleared.push(slotId) },
  })
  mgr.createSlot('带记忆的档')
  const slotId = mgr.findSlotByName('带记忆的档').id
  const r = mgr.deleteSlot(slotId, 'CODE77', 'CODE77')
  assert.equal(r.ok, true)
  assert.deepEqual(cleared, [slotId])
  // 记忆清理失败不阻塞删档（红线 7 由调用方日志兜）
  const mgr2 = new SlotManager(store, {
    now: () => T0,
    audit: () => {},
    memory: { clear: () => { throw new Error('fs gone') } },
  })
  mgr2.createSlot('清理失败的档')
  const slotId2 = mgr2.findSlotByName('清理失败的档').id
  assert.equal(mgr2.deleteSlot(slotId2, 'CODE77', 'CODE77').ok, true)
  assert.equal(store.get().slots[slotId2], undefined)
})
