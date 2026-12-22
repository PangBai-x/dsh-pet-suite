/**
 * SlotManager 单测：切卡存档语义 / 换绑粘性 / 临时换档 / 删档二次确认与级联清理。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PetStore } from '../package/dist/store.js'
import { legacyFactoryData, seededStore } from './fixtures.mjs'
import { SlotManager } from '../package/dist/slots.js'
import { normalizeOwnerTitle, ownerTitleList, resolveEntry, sessionMapKey, ttsBindingOf } from '../package/dist/model.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-slots-'))
  const store = seededStore(T0, dir)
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
  // D112：旧出厂档同样可删（仍走二次确认 + 级联）
  const factoryDel = mgr.deleteSlot('default', 'CODE123', 'CODE123')
  assert.equal(factoryDel.ok, true)
  assert.equal(store.slot('default'), undefined)
  assert.equal(store.get().bindings['pet-ai'], undefined, '删旧出厂档解绑其入口')
  // 后续用例仍以 default 为固定夹具 id —— 原位恢复避免串扰
  store.mutate((d) => {
    d.slots.default = legacyFactoryData(T0).slots.default
    d.bindings['pet-ai'] = legacyFactoryData(T0).bindings['pet-ai']
  })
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
  const store = seededStore(T0, dir)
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
  // 旧出厂档：可改名（D112 起也可删）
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
  const store = seededStore(T0, dir)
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

test('D113：删档清蒸馏状态 + 归档隐藏蒸馏会话 + 清本档对话日志', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-slots-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = seededStore(T0, dir)
  const archived = []
  const clearedLogs = []
  const mgr = new SlotManager(store, {
    now: () => T0,
    audit: () => {},
    archiveSession: async (sessionId) => { archived.push(sessionId) },
    conversations: { clear: (slotId) => clearedLogs.push(slotId) },
  })
  const slot = mgr.createSlot('蒸馏档').value
  store.mutate((d) => {
    d.sessionMap[`pet-ai|${slot.id}`] = { sessionId: 's-normal', createdAt: T0, cardId: 'card-x' }
    d.distill[slot.id] = { cursors: { 's-normal#0': 12 }, distillSessionId: 's-distill', lastStatus: 'ok' }
  })
  const r = mgr.deleteSlot(slot.id, 'CODE88', 'CODE88')
  assert.equal(r.ok, true)
  assert.equal(store.get().distill[slot.id], undefined, '蒸馏游标/留痕随档删除')
  assert.deepEqual(clearedLogs, [slot.id], '本档对话日志（蒸馏喂料）随档清空')
  assert.match(r.note, /蒸馏随档清理/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(archived.sort(), ['s-distill', 's-normal'], '隐藏蒸馏会话与档内会话一并归档')
})

test('D114：建档带入口绑定 / setSlotEntries 批量换绑 / unbindEntry 幂等解绑', (t) => {
  const { mgr, store, cleanup } = setup()
  t.after(cleanup)
  const created = mgr.createSlot('直播档', undefined, 'admin', 'live-room', ['live:123:p0', 'live:123:p1', 'live:123:p2', 'qq-group:42'])
  assert.equal(created.ok, true)
  assert.match(created.note, /绑定入口 4 个/)
  const slotId = created.value.id
  assert.equal(store.get().bindings['live:123:p0'].slotId, slotId)
  assert.equal(store.get().bindings['qq-group:42'].cardId, created.value.mainCardId)
  // 批量：保留一条、解掉其余、新增一条（从别的档抢过来）
  const changed = mgr.setSlotEntries(slotId, ['live:123:p0', 'pet-ai'])
  assert.equal(changed.ok, true)
  assert.equal(store.get().bindings['live:123:p1'], undefined)
  assert.equal(store.get().bindings['pet-ai'].slotId, slotId)
  assert.equal(store.get().bindings['live:123:p0'].cardId, created.value.mainCardId, '已在档内的入口当前卡不动')
  // 非法 id 显式拒绝，不静默写入
  assert.match(mgr.setSlotEntries(slotId, ['bad entry']).error, /入口 id 不合法/)
  assert.equal(mgr.createSlot('坏档', undefined, 'admin', '', ['bad|id']).ok, false)
  // 解绑幂等
  assert.equal(mgr.unbindEntry('pet-ai').ok, true)
  assert.equal(store.get().bindings['pet-ai'], undefined)
  assert.equal(mgr.unbindEntry('pet-ai').ok, true)
})

// ── D101：档级蒸馏总开关 ─────────────────────────────────────────────────
test('D101：setDistillEnabled 开关持久化 + 审计留痕 + 清老字段；默认关', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  assert.equal(store.slot('default')?.distillEnabled, undefined, '默认关（老数据无字段）')

  // 老字段置上，开关变更时同步归一
  store.mutate((d) => { d.slots['default'].distillGroups = true })
  const on = mgr.setDistillEnabled('default', true)
  assert.equal(on.ok, true)
  assert.equal(store.slot('default').distillEnabled, true)
  assert.equal(store.slot('default').distillGroups, undefined, '老字段同步清掉')
  assert.match(on.note, /蒸馏已开启/)
  assert.equal(audits.at(-1).action, 'slot.distill-enabled')
  assert.equal(audits.at(-1).detail, 'on')

  const off = mgr.setDistillEnabled('default', false)
  assert.equal(off.ok, true)
  assert.equal(store.slot('default').distillEnabled, undefined, '关闭 = 删字段（不是写 false）')
  assert.equal(audits.at(-1).detail, 'off')

  const bad = mgr.setDistillEnabled('nope', true)
  assert.equal(bad.ok, false)
  assert.match(bad.error, /档不存在/)
})

test('D109 setWorkspaceFolder：档工作区子目录落盘/清空 + 审计', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  const set = mgr.setWorkspaceFolder('default', '工作档', 'tester')
  assert.equal(set.ok, true)
  assert.equal(store.slot('default').workspaceFolder, '工作档')
  assert.equal(audits.at(-1).action, 'slot.workspace-folder')
  assert.equal(audits.at(-1).detail, '工作档')
  const clear = mgr.setWorkspaceFolder('default', '  ')
  assert.equal(clear.ok, true)
  assert.equal(store.slot('default').workspaceFolder, undefined, '空值删字段（回退用档名）')
  assert.equal(audits.at(-1).detail, '(跟随档名)')
  assert.equal(mgr.setWorkspaceFolder('nope', 'x').ok, false)
})

// ── D119：档级回复字数上限 ─────────────────────────────────────────────────
test('D119 setReplyCharLimit：落盘 / 清除 / 审计 + 非法值拒绝且不落盘', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  assert.equal(store.slot('default')?.replyCharLimit, undefined, '默认未设（不限制）')
  const set = mgr.setReplyCharLimit('default', 200, 'tester')
  assert.equal(set.ok, true)
  assert.equal(store.slot('default').replyCharLimit, 200)
  assert.match(set.note, /200 字/)
  assert.equal(audits.at(-1).action, 'slot.reply-char-limit')
  assert.equal(audits.at(-1).detail, '200')
  for (const bad of [0, 9, 501, 60.5, NaN]) {
    const rejected = mgr.setReplyCharLimit('default', bad)
    assert.equal(rejected.ok, false, `非法值 ${bad} 被拒绝`)
    assert.equal(store.slot('default').replyCharLimit, 200, `非法值 ${bad} 不落盘`)
  }
  const clear = mgr.setReplyCharLimit('default', undefined)
  assert.equal(clear.ok, true)
  assert.equal(store.slot('default').replyCharLimit, undefined, '清除 = 删字段（不是写 0）')
  assert.equal(audits.at(-1).detail, '(不限制)')
  assert.equal(mgr.setReplyCharLimit('nope', 50).ok, false)
})

// ── D143：档级主人称呼 ─────────────────────────────────────────────────────
test('D143 setOwnerTitle：落盘 / 清除 / 32 字截断 / 审计 + 建档即设', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  assert.equal(store.slot('default')?.ownerTitle, undefined, '默认未设（交给角色卡）')
  const set = mgr.setOwnerTitle('default', '  小主人  ', 'tester')
  assert.equal(set.ok, true)
  assert.equal(store.slot('default').ownerTitle, '小主人')
  assert.match(set.note, /只改口吻/)
  assert.equal(audits.at(-1).action, 'slot.owner-title')
  assert.equal(audits.at(-1).detail, '小主人')
  const long = mgr.setOwnerTitle('default', 'x'.repeat(100))
  assert.equal(long.ok, true)
  assert.equal(store.slot('default').ownerTitle.length, 32, '超长截断 32 字')
  const clear = mgr.setOwnerTitle('default', '   ')
  assert.equal(clear.ok, true)
  assert.equal(store.slot('default').ownerTitle, undefined, '清除 = 删字段（不是空串）')
  assert.equal(audits.at(-1).detail, '(交给角色卡)')
  assert.equal(mgr.setOwnerTitle('nope', '主人').ok, false)
  const created = mgr.createSlot('称呼档', undefined, 'admin', undefined, [], { ownerTitle: '  老婆  ' })
  assert.equal(created.ok, true)
  assert.equal(store.slot(created.value.id).ownerTitle, '老婆', '建档时即可设称呼')
})

test('D174：主人称呼可设多个别名（逗号 / 顿号分隔，去重，最多 6 个）', (t) => {
  const { mgr, store, cleanup } = setup()
  t.after(cleanup)
  const set = mgr.setOwnerTitle('default', ' 主人, 小主人，老公、主人 ', 'tester')
  assert.equal(set.ok, true)
  assert.equal(store.slot('default').ownerTitle, '主人、小主人、老公', '多别名归一 + 去重')
  assert.match(set.note, /主人、小主人、老公/)
  const six = mgr.setOwnerTitle('default', 'a,b,c,d,e,f,g')
  assert.equal(six.ok, true)
  assert.equal(store.slot('default').ownerTitle, 'a、b、c、d、e、f', '最多保留 6 个')
  assert.deepEqual(ownerTitleList(' 主人 , 主人，小主人、'), ['主人', '小主人'], '解析去空去重')
  assert.equal(normalizeOwnerTitle('主人, 小主人'), '主人、小主人', '多别名用顿号拼回')
})

test('档 TTS 绑定只留一个（2026-12-21）：setTtsBinding 落盘 / 换绑顶替 / 清除 / 顶掉存量多绑定', (t) => {
  const { mgr, store, audits, cleanup } = setup()
  t.after(cleanup)
  // 存量多绑定（0.2.3 的 D179 有序表）只读兼容：生效的是第一项。
  store.mutate((d) => {
    d.slots.default.ttsBindings = [{ channelId: 'b', voiceIds: ['b-voice'] }, { channelId: 'a', voiceIds: [] }]
  })
  assert.deepEqual(ttsBindingOf(store.slot('default')), { channelId: 'b', voiceIds: ['b-voice'] }, '存量多绑定读第一项')
  const set = mgr.setTtsBinding('default', { channelId: ' a ', voiceIds: [' a-voice ', ''] }, 'tester')
  assert.equal(set.ok, true)
  assert.deepEqual(store.slot('default').ttsBinding, { channelId: 'a', voiceIds: ['a-voice'] }, '去空白、丢空音色')
  assert.equal(store.slot('default').ttsBindings, undefined, '写单绑定时清掉存量多绑定（不留两处数据源）')
  assert.deepEqual(ttsBindingOf(store.slot('default')), { channelId: 'a', voiceIds: ['a-voice'] })
  assert.equal(audits.at(-1).action, 'slot.tts-binding')
  assert.equal(audits.at(-1).detail, 'a（音色 a-voice）')
  // 再设一次 = 换绑（顶替），不是追加
  assert.match(mgr.setTtsBinding('default', { channelId: 'c', voiceIds: [] }).note, /c（音色 链默认）/)
  assert.deepEqual(store.slot('default').ttsBinding, { channelId: 'c', voiceIds: [] })
  assert.equal(mgr.setTtsBinding('default', undefined).ok, true)
  assert.equal(store.slot('default').ttsBinding, undefined, '清除 = 删字段（回到语音合成里排第一的）')
  assert.equal(ttsBindingOf(store.slot('default')), undefined)
  assert.match(audits.at(-1).detail, /清除/)
  assert.equal(mgr.setTtsBinding('nope', { channelId: 'a', voiceIds: [] }).ok, false)
})

test('D112 新建档即带会话目录 + 无 default 时主卡回退卡库首卡', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-create-folder-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new PetStore(T0, dir) // 出厂空白：无档无卡
  assert.deepEqual(store.get().slots, {})
  const mgr = new SlotManager(store, { now: () => T0, audit: () => {} })
  // 没有卡 → 显式拒绝，不静默建档
  assert.match(mgr.createSlot('空卡档').error, /先到卡库建卡/)
  const card = mgr.createCard('起步卡', '你是起步卡。')
  assert.equal(card.ok, true)
  // 主卡省略：没有 default 档时取卡库首卡
  const created = mgr.createSlot('工作档', undefined, 'admin', ' work-room ')
  assert.equal(created.ok, true)
  assert.equal(created.value.mainCardId, card.value.id)
  assert.equal(created.value.workspaceFolder, 'work-room')
  assert.match(created.note, /会话目录 work-room/)
  assert.equal(store.slot(created.value.id).workspaceFolder, 'work-room')
  // 空目录 = 不写字段（回退用档名）
  const plain = mgr.createSlot('创作档', '起步卡', 'admin', '  ')
  assert.equal(plain.ok, true)
  assert.equal(plain.value.workspaceFolder, undefined)
})

// ── D122：入口会话重置 ─────────────────────────────────────────────────────
test('D122 forgetSession：归档入口会话 + 清映射 + 摘对话日志行；绑定 / 档 / 其它会话不动', async (t) => {
  const { store, audits, cleanup } = setup()
  t.after(cleanup)
  const archived = []
  const pruned = []
  const mgr = new SlotManager(store, {
    now: () => Date.now(),
    audit: (actor, entry, action, result, detail) => audits.push({ actor, entry, action, result, detail }),
    archiveSession: async (sessionId) => { archived.push(sessionId) },
    conversations: { clear: () => {}, pruneSession: (slotId, sessionId) => { pruned.push([slotId, sessionId]); return 3 } },
  })
  store.mutate((d) => {
    const cardId = Object.keys(d.cards)[0]
    d.sessionMap['pet-files|default'] = { sessionId: 'sess-a', createdAt: 1, cardId }
    d.sessionMap['pet-ai|default'] = { sessionId: 'sess-b', createdAt: 1, cardId }
  })
  // 高危二次确认：码不匹配 = 拒绝，且什么都不动
  const denied = mgr.forgetSession('pet-files', '000000', '123456', 'tester')
  assert.equal(denied.ok, false)
  assert.equal(store.sessionRecord('pet-files|default')?.sessionId, 'sess-a')
  const out = mgr.forgetSession('pet-files', '424242', '424242', 'tester')
  assert.equal(out.ok, true)
  assert.equal(out.value.sessionId, 'sess-a')
  assert.equal(store.sessionRecord('pet-files|default'), undefined, '映射已清（下一条消息会新建会话）')
  assert.equal(store.sessionRecord('pet-ai|default')?.sessionId, 'sess-b', '同档其它入口的会话不动')
  assert.equal(store.binding('pet-files')?.slotId, 'default', '绑定不动')
  assert.ok(store.slot('default'), '档不动')
  assert.equal(audits.at(-1).action, 'session.forget')
  assert.equal(audits.at(-1).detail, 'sess-a')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(archived, ['sess-a'], 'DSH 侧会话归档')
  assert.deepEqual(pruned, [['default', 'sess-a']], '档内对话日志摘掉该会话的行')
  // 没有会话的入口：幂等成功；未绑定的入口：拒绝
  assert.equal(mgr.forgetSession('pet-shot', '1', '1').ok, true)
  assert.equal(mgr.forgetSession('qq-group:404', '1', '1').ok, false)
  assert.deepEqual(archived, ['sess-a'], '上面两次都不触发归档')
})

// ── D127：删档顺手注销 DSH 工作区登记 ───────────────────────────────────────
test('D127 删档：请求注销该档的 DSH 工作区登记（只摘登记；失败不阻塞删档）', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-slots-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = seededStore(T0, dir)
  const released = []
  const archived = []
  const mgr = new SlotManager(store, {
    now: () => T0,
    audit: () => {},
    archiveSession: async (sessionId) => { archived.push(sessionId) },
    releaseWorkspace: async (slot, sessionIds) => { released.push({ slot, sessionIds: [...sessionIds] }); return true },
  })
  const created = mgr.createSlot('要删的档', '', 'admin', 'old-room')
  const slotId = created.value.id
  store.mutate((d) => {
    d.sessionMap[`pet-ai|${slotId}`] = { sessionId: 'session-a', createdAt: T0, cardId: 'card-x' }
    d.sessionMap[`qq-private|${slotId}`] = { sessionId: 'session-b', createdAt: T0, cardId: 'card-x' }
    d.distill[slotId] = { cursors: {}, distillSessionId: 'session-distill' }
  })
  const r = mgr.deleteSlot(slotId, 'CODE1', 'CODE1')
  assert.equal(r.ok, true)
  assert.match(r.note, /工作区登记随档注销/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(released.length, 1, '删档只请求一次注销')
  assert.deepEqual(released[0].slot, { name: '要删的档', workspaceFolder: 'old-room' }, '带档目录信息（实现方拼 cwd）')
  assert.deepEqual(released[0].sessionIds.sort(), ['session-a', 'session-b', 'session-distill'], '随档归档的会话 id 一并给出（判定登记里只剩本档会话）')
  assert.deepEqual(archived.sort(), ['session-a', 'session-b', 'session-distill'], '会话归档照旧')

  // 注销抛错 / 返回 false：删档本身不受影响
  const failing = new SlotManager(store, {
    now: () => T0,
    audit: () => {},
    releaseWorkspace: async () => { throw new Error('host down') },
  })
  const created2 = failing.createSlot('要删的档2', '', 'admin', 'old-room')
  const r2 = failing.deleteSlot(created2.value.id, 'CODE2', 'CODE2')
  assert.equal(r2.ok, true, '注销失败不阻塞删档')
  await new Promise((resolve) => setImmediate(resolve))

  // 没配 releaseWorkspace（老实现 / 测试夹具）：删档照常，不报错
  const plain = new SlotManager(store, { now: () => T0, audit: () => {} })
  const created3 = plain.createSlot('要删的档3', '', 'admin', 'old-room')
  assert.equal(plain.deleteSlot(created3.value.id, 'CODE3', 'CODE3').ok, true)
  await new Promise((resolve) => setImmediate(resolve))
})

test('D127 接线护栏：core 删档时按目录注销 DSH 工作区登记，共用目录 / 有外来未归档会话时不摘', () => {
  const core = readFileSync(new URL('../package/src/core.ts', import.meta.url), 'utf8')
  // 注销入口必须是 workspaceController.delete（只摘登记，不删文件夹与会话文件）
  assert.match(core, /workspaceController\.delete\(\{ workspaceId: target\.id \}\)/, '注销走宿主 delete')
  // 同目录还有别的档在用 → 不摘（登记是目录级的）
  assert.match(core, /const stillUsed = Object\.values\(store\.get\(\)\.slots\)[\s\S]{0,200}sameWorkspacePath\(slotWorkspacePath\(base, other\), cwd\)/, '共用目录保护')
  // 登记里还有不属于本档的未归档会话 → 不摘
  assert.match(core, /const foreign = \(target\.sessionIds \?\? \[\]\)\.filter\(\(id\) => !archived\.has\(id\)\)/, '外来会话保护')
  assert.match(core, /foreign\.length > 0[\s\S]{0,200}return false/, '有外来会话就不注销')
  // 失败显式留痕（红线 7），不静默——日志 + 审计两处都有
  assert.match(core, /工作区登记注销失败/, '注销失败要留痕')
  assert.match(core, /宿主没有 workspaceRegistry/, '宿主缺查登记的服务也要留痕（不静默跳过）')
  assert.match(core, /'slot\.workspace-release'/, '注销结果进审计（跳过 / 失败都留痕）')
})
