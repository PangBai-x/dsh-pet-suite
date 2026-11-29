/**
 * 档/卡编辑器写面单测（M1.5 第二刀 / D64，设计稿 §9.2.1）：
 * `POST /pet/v1/admin/slots | cards | bindings` 的 op 处理器（纯函数，HTTP 壳薄）。
 *
 * 覆盖：全部 op 的成功路径、校验错 400、业务冲突 409、高危操作确认码三态
 * （无码 → confirm-required + 码；错码 → 拒绝且码被消费；对码 → 执行）、
 * usedBy 守卫（入口正在用的卡不可删）、确认码与 /pet 命令共用同一码空间。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PetStore } from '../package/dist/store.js'
import { SlotManager } from '../package/dist/slots.js'
import { handleAdminSlots, handleAdminCards, handleAdminBindings } from '../package/dist/admin.js'
import { issueConfirmCode, takeConfirmCode } from '../package/dist/confirm.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-admin-'))
  const store = new PetStore(T0, dir)
  let clock = T0
  const mgr = new SlotManager(store, {
    now: () => (clock += 1000),
    audit: () => {},
  })
  const deps = { slots: mgr, issueConfirm: issueConfirmCode, takeConfirm: takeConfirmCode }
  return { dir, store, mgr, deps, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/* ── /pet/v1/admin/slots ─────────────────────────────────────────────────── */

test('slots create：成功落盘 + 缺字段 400 + 未知 op 400（D64）', (t) => {
  const { mgr, deps, cleanup } = setup()
  t.after(cleanup)
  const r = handleAdminSlots(deps, { op: 'create', name: '工作档' })
  assert.equal(r.ok, true)
  assert.match(r.note, /已新建档「工作档」/)
  assert.ok(mgr.findSlotByName('工作档'))
  // 主卡可带（name 或 id 形态，findCardByName 兜底）
  mgr.createCard('溟月', '你是溟月。')
  const r2 = handleAdminSlots(deps, { op: 'create', name: '创作档', mainCardName: '溟月' })
  assert.equal(r2.ok, true)
  assert.equal(mgr.findSlotByName('创作档').mainCardId, mgr.findCardByName('溟月').id)
  // 校验错 = 400（空名在 HTTP 层被 need() 拦下：缺字段）
  assert.equal(handleAdminSlots(deps, { op: 'create' }).status, 400)
  assert.match(handleAdminSlots(deps, { op: 'create', name: '  ' }).error, /缺少字段：name/)
  // 未知 op = 400 且列出可用 op
  const bad = handleAdminSlots(deps, { op: 'nope' })
  assert.equal(bad.status, 400)
  assert.match(bad.error, /未知 op/)
  assert.match(bad.error, /create \/ rename/)
})

test('slots rename/set-main-card：重名 409、卡不存在 409（D64）', (t) => {
  const { mgr, deps, cleanup } = setup()
  t.after(cleanup)
  handleAdminSlots(deps, { op: 'create', name: '甲档' })
  handleAdminSlots(deps, { op: 'create', name: '乙档' })
  const ok = handleAdminSlots(deps, { op: 'rename', slotId: mgr.findSlotByName('甲档').id, name: '甲改' })
  assert.equal(ok.ok, true)
  assert.match(ok.note, /已改名「甲改」/)
  // 重名 = 409
  const clash = handleAdminSlots(deps, { op: 'rename', slotId: mgr.findSlotByName('乙档').id, name: '甲改' })
  assert.equal(clash.ok, false)
  assert.equal(clash.status, 409)
  assert.match(clash.error, /已存在/)
  // set-main-card：卡不存在 = 409
  const ghost = handleAdminSlots(deps, { op: 'set-main-card', slotId: 'default', card: '不存在' })
  assert.equal(ghost.status, 409)
  assert.match(ghost.error, /卡不存在/)
  // 缺字段 = 400
  assert.equal(handleAdminSlots(deps, { op: 'rename', slotId: 'default' }).status, 400)
})

test('slots set-chat-model / set-tts-binding / set-capability：校验 400 面（D64）', (t) => {
  const { deps, cleanup } = setup()
  t.after(cleanup)
  // chatModel 形状
  assert.equal(handleAdminSlots(deps, { op: 'set-chat-model', slotId: 'default', chatModel: { provider: 'apiling', model: 'glm-5.3-flash', reasoningEffort: 'low' } }).ok, true)
  assert.equal(handleAdminSlots(deps, { op: 'set-chat-model', slotId: 'default', chatModel: null }).ok, true, 'null = 清除绑定')
  const badModel = handleAdminSlots(deps, { op: 'set-chat-model', slotId: 'default', chatModel: { provider: '', model: 'x' } })
  assert.equal(badModel.status, 400)
  // ttsBinding 形状（voiceIds 数组或逗号串都收）
  assert.equal(handleAdminSlots(deps, { op: 'set-tts-binding', slotId: 'default', ttsBinding: { channelId: 'mimo-main', voiceIds: 'wanwan, echo' } }).ok, true)
  const badTts = handleAdminSlots(deps, { op: 'set-tts-binding', slotId: 'default', ttsBinding: { channelId: '' } })
  assert.equal(badTts.status, 400)
  assert.match(badTts.error, /channelId/)
  // capability 白名单 + policy 非负
  const badCap = handleAdminSlots(deps, { op: 'set-capability', slotId: 'default', capability: 'teleport', policy: { enabled: true, cooldownSec: 0, dailyLimit: 0 } })
  assert.equal(badCap.status, 400)
  const badPolicy = handleAdminSlots(deps, { op: 'set-capability', slotId: 'default', capability: 'tts', policy: { enabled: true, cooldownSec: -1, dailyLimit: 0 } })
  assert.equal(badPolicy.status, 400)
  assert.equal(handleAdminSlots(deps, { op: 'set-capability', slotId: 'default', capability: 'tts', policy: { enabled: true, cooldownSec: 5, dailyLimit: 100 } }).ok, true)
})

test('slots delete：确认码三态 + 码空间与 /pet 命令同源（D64）', (t) => {
  const { mgr, deps, cleanup } = setup()
  t.after(cleanup)
  handleAdminSlots(deps, { op: 'create', name: '短命档' })
  const slotId = mgr.findSlotByName('短命档').id
  const action = `slot.delete:${slotId}`
  // ① 无码 → confirm-required + 码（不执行）
  const first = handleAdminSlots(deps, { op: 'delete', slotId })
  assert.equal(first.ok, false)
  assert.equal(first.code, 'confirm-required')
  assert.match(first.confirmCode, /^\d{6}$/)
  assert.ok(mgr.findSlotByName('短命档'), '第一段不删档')
  // 码在同一码空间可验（命令与 API 共用）
  assert.equal(takeConfirmCode(action, first.confirmCode), first.confirmCode)
  // （上一步已消费）② 同码重放也拒绝 = 一次性语义（400）
  const second = handleAdminSlots(deps, { op: 'delete', slotId, confirmCode: first.confirmCode })
  assert.equal(second.ok, false)
  assert.equal(second.status, 400)
  assert.match(second.error, /确认码无效或已超时/)
  // ③ 重新发码 → 对码 → 执行
  const third = handleAdminSlots(deps, { op: 'delete', slotId })
  assert.equal(third.code, 'confirm-required')
  const done = handleAdminSlots(deps, { op: 'delete', slotId, confirmCode: third.confirmCode })
  assert.equal(done.ok, true)
  assert.match(done.note, /已删除/)
  assert.equal(mgr.findSlotByName('短命档'), undefined)
  // 出厂档：同样走确认码，但删档本体拒绝（409）
  const factory = handleAdminSlots(deps, { op: 'delete', slotId: 'default' })
  assert.equal(factory.code, 'confirm-required')
  const factoryDone = handleAdminSlots(deps, { op: 'delete', slotId: 'default', confirmCode: factory.confirmCode })
  assert.equal(factoryDone.ok, false)
  assert.equal(factoryDone.status, 409)
  assert.match(factoryDone.error, /出厂预置/)
})

/* ── /pet/v1/admin/cards ─────────────────────────────────────────────────── */

test('cards create/update/delete：全字段编辑 version+1 + usedBy 守卫（D64）', (t) => {
  const { mgr, store, deps, cleanup } = setup()
  t.after(cleanup)
  const created = handleAdminCards(deps, { op: 'create', name: '溟月', personaPrompt: '你是溟月。' })
  assert.equal(created.ok, true)
  assert.match(created.note, /已新建卡「溟月」/)
  const cardId = created.value.id
  // update：patch 至少一字段，否则 400
  assert.equal(handleAdminCards(deps, { op: 'update', cardId, patch: {} }).status, 400)
  const upd = handleAdminCards(deps, { op: 'update', cardId, patch: { personaPrompt: '第二版', style: '冷静' } })
  assert.equal(upd.ok, true)
  assert.match(upd.note, /v1→v2/)
  assert.equal(upd.value.version, 2)
  // 重名 409
  handleAdminCards(deps, { op: 'create', name: '另一张' })
  assert.equal(handleAdminCards(deps, { op: 'update', cardId, patch: { name: '另一张' } }).status, 409)
  // delete 确认码两段式
  const first = handleAdminCards(deps, { op: 'delete', cardId })
  assert.equal(first.code, 'confirm-required')
  // usedBy 守卫：入口正在用的卡不可删（先删另一张卡走通确认码，再验守卫）
  const usedCardId = mgr.findCardByName('溟月').id
  mgr.setEntryBinding('pet-web', { slotId: 'default', cardId: usedCardId })
  const guardFirst = handleAdminCards(deps, { op: 'delete', cardId: usedCardId })
  assert.equal(guardFirst.code, 'confirm-required')
  const guarded = handleAdminCards(deps, { op: 'delete', cardId: usedCardId, confirmCode: guardFirst.confirmCode })
  assert.equal(guarded.ok, false)
  assert.equal(guarded.status, 409)
  assert.match(guarded.error, /正被 1 个入口使用/)
  // 未被使用的卡：对码即删
  const otherId = mgr.findCardByName('另一张').id
  const delFirst = handleAdminCards(deps, { op: 'delete', cardId: otherId })
  const delDone = handleAdminCards(deps, { op: 'delete', cardId: otherId, confirmCode: delFirst.confirmCode })
  assert.equal(delDone.ok, true)
  assert.equal(store.card(otherId), undefined)
  // 未知 op
  assert.equal(handleAdminCards(deps, { op: 'patch' }).status, 400)
})

/* ── /pet/v1/admin/bindings ──────────────────────────────────────────────── */

test('bindings rebind/switch-card/temp-rebind/restore（D64）', (t) => {
  const { mgr, store, deps, cleanup } = setup()
  t.after(cleanup)
  mgr.createCard('溟月', 'x')
  handleAdminSlots(deps, { op: 'create', name: '工作档' })
  // switch-card：入口当前卡
  const sw = handleAdminBindings(deps, { op: 'switch-card', entry: 'pet-ai', cardName: '溟月' })
  assert.equal(sw.ok, true)
  assert.match(sw.note, /切换为「溟月」/)
  // rebind：换档 = 人格+记忆整体换
  const rb = handleAdminBindings(deps, { op: 'rebind', entry: 'pet-ai', slotName: '工作档' })
  assert.equal(rb.ok, true)
  assert.match(rb.note, /人格\+记忆整体切换/)
  assert.equal(store.get().bindings['pet-ai'].slotId, mgr.findSlotByName('工作档').id)
  // temp-rebind + restore
  handleAdminBindings(deps, { op: 'switch-card', entry: 'pet-ai', cardName: '溟月' }) // 粘住当前卡
  const tmp = handleAdminBindings(deps, { op: 'temp-rebind', entry: 'pet-ai', slotName: 'default' })
  assert.equal(tmp.ok, true)
  assert.match(tmp.note, /临时换档/)
  const back = handleAdminBindings(deps, { op: 'restore', entry: 'pet-ai' })
  assert.equal(back.ok, true)
  assert.equal(store.get().bindings['pet-ai'].restoredFrom, undefined)
  // 非临时态 restore = 409
  const badRestore = handleAdminBindings(deps, { op: 'restore', entry: 'pet-ai' })
  assert.equal(badRestore.ok, false)
  assert.equal(badRestore.status, 409)
  assert.match(badRestore.error, /不在临时换档中/)
  // 缺字段 400 + 未知 op 400
  assert.equal(handleAdminBindings(deps, { op: 'rebind', entry: 'pet-ai' }).status, 400)
  assert.equal(handleAdminBindings(deps, { op: 'unbind', entry: 'pet-ai' }).status, 400)
})
