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
import { legacyFactoryData, seededStore } from './fixtures.mjs'
import { SlotManager } from '../package/dist/slots.js'
import { handleAdminSlots, handleAdminCards, handleAdminBindings } from '../package/dist/admin.js'
import { issueConfirmCode, takeConfirmCode } from '../package/dist/confirm.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-admin-'))
  const store = seededStore(T0, dir)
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
  // D112：新建档即可带会话目录；folder 别名同样收（兼容手写请求）
  const r3 = handleAdminSlots(deps, { op: 'create', name: '直播档', workspaceFolder: 'live-room' })
  assert.equal(r3.ok, true)
  assert.equal(mgr.findSlotByName('直播档').workspaceFolder, 'live-room')
  assert.match(r3.note, /会话目录 live-room/)
  assert.equal(handleAdminSlots(deps, { op: 'create', name: '群档', folder: 'qq-room' }).ok, true)
  assert.equal(mgr.findSlotByName('群档').workspaceFolder, 'qq-room')
  assert.equal(handleAdminSlots(deps, { op: 'create', name: '超长目录', workspaceFolder: 'x'.repeat(121) }).status, 400)
  // 校验错 = 400（空名在 HTTP 层被 need() 拦下：缺字段）
  assert.equal(handleAdminSlots(deps, { op: 'create' }).status, 400)
  assert.match(handleAdminSlots(deps, { op: 'create', name: '  ' }).error, /缺少字段：name/)
  // 未知 op = 400 且列出可用 op
  const bad = handleAdminSlots(deps, { op: 'nope' })
  assert.equal(bad.status, 400)
  assert.match(bad.error, /未知 op/)
  assert.match(bad.error, /create \/ rename/)
})

test('D129：slots create 一次带全套配置（新建档 = 配完保存即完成）', (t) => {
  const { mgr, deps, cleanup } = setup()
  t.after(cleanup)
  const card = mgr.createCard('溟月', '你是溟月。').value
  const r = handleAdminSlots(deps, {
    op: 'create', name: '全配档', mainCardId: card.id, workspaceFolder: 'full',
    replyCharLimit: 80,
    chatModel: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    ttsBinding: { channelId: 'c', voiceIds: ['alloy'] },
    capabilities: { stt: { enabled: false, cooldownSec: 5, dailyLimit: 2 } },
    distillEnabled: true,
  })
  assert.equal(r.ok, true, r.error)
  const slot = mgr.findSlotByName('全配档')
  assert.equal(slot.mainCardId, card.id, 'mainCardId 可直接按 id 绑定')
  assert.equal(slot.workspaceFolder, 'full')
  assert.equal(slot.replyCharLimit, 80)
  assert.deepEqual(slot.chatModel, { provider: 'p', model: 'm', reasoningEffort: 'low' })
  assert.deepEqual(slot.ttsBinding, { channelId: 'c', voiceIds: ['alloy'] })
  assert.deepEqual(slot.capabilities.stt, { enabled: false, cooldownSec: 5, dailyLimit: 2 })
  assert.equal(slot.capabilities.tts.enabled, true, '未给的能力沿用出厂值')
  assert.equal(slot.distillEnabled, true)
  assert.match(r.note, /全套配置/)
  // 校验仍走同一套 400 口径（脏值宁可拒绝，不静默落盘）
  assert.equal(handleAdminSlots(deps, { op: 'create', name: '坏模型', chatModel: { provider: '', model: 'm' } }).status, 400)
  assert.equal(handleAdminSlots(deps, { op: 'create', name: '坏字数', replyCharLimit: 9 }).status, 400)
  assert.equal(handleAdminSlots(deps, { op: 'create', name: '坏能力', capabilities: { stt: { enabled: true, cooldownSec: -1, dailyLimit: 0 } } }).status, 400)
  assert.equal(handleAdminSlots(deps, { op: 'create', name: '坏主卡', mainCardId: 'card-not-exist' }).status, 409)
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
  const { mgr, deps, store, cleanup } = setup()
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
  // 2026-12-21：多绑定写面退役——旧 op / 旧字段明确拒绝（0.2.3 的页面会发），不静默吞掉
  const retired = handleAdminSlots(deps, { op: 'set-tts-bindings', slotId: 'default', ttsBindings: [{ channelId: 'b', voiceIds: ['v1'] }] })
  assert.equal(retired.status, 400)
  assert.match(retired.error, /set-tts-bindings 已退役.*set-tts-binding/)
  assert.equal(store.slot('default').ttsBinding.channelId, 'mimo-main', '被拒的请求不落盘')
  assert.equal(handleAdminSlots(deps, { op: 'create', name: '旧页面档', ttsBindings: [{ channelId: 'b', voiceIds: ['v1'] }] }).status, 400, 'create 带多绑定内容 = 拒绝')
  assert.equal(mgr.findSlotByName('旧页面档'), undefined, '拒绝 = 不建档')
  assert.equal(handleAdminSlots(deps, { op: 'create', name: '空多绑定档', ttsBindings: [] }).ok, true, '空数组没有信息可丢，照常建档')
  assert.equal(store.slot(mgr.findSlotByName('空多绑定档').id).ttsBinding, undefined)
  // 单绑定：再设一次 = 换绑（顶替），null = 清除
  assert.equal(handleAdminSlots(deps, { op: 'set-tts-binding', slotId: 'default', ttsBinding: { channelId: 'b', voiceIds: ['v1'] } }).ok, true)
  assert.deepEqual(store.slot('default').ttsBinding, { channelId: 'b', voiceIds: ['v1'] })
  assert.equal(handleAdminSlots(deps, { op: 'set-tts-binding', slotId: 'default', ttsBinding: null }).ok, true, 'null 清除')
  assert.equal(store.slot('default').ttsBinding, undefined)
  // capability 白名单 + policy 非负
  const badCap = handleAdminSlots(deps, { op: 'set-capability', slotId: 'default', capability: 'teleport', policy: { enabled: true, cooldownSec: 0, dailyLimit: 0 } })
  assert.equal(badCap.status, 400)
  const badPolicy = handleAdminSlots(deps, { op: 'set-capability', slotId: 'default', capability: 'tts', policy: { enabled: true, cooldownSec: -1, dailyLimit: 0 } })
  assert.equal(badPolicy.status, 400)
  assert.equal(handleAdminSlots(deps, { op: 'set-capability', slotId: 'default', capability: 'tts', policy: { enabled: true, cooldownSec: 5, dailyLimit: 100 } }).ok, true)
})

test('slots delete：确认码三态 + 码空间与 /pet 命令同源（D64）', (t) => {
  const { mgr, store, deps, cleanup } = setup()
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
  // D112：旧出厂档同样走确认码两段式，对码即可删（与新建档同待遇）
  const factory = handleAdminSlots(deps, { op: 'delete', slotId: 'default' })
  assert.equal(factory.code, 'confirm-required')
  const factoryDone = handleAdminSlots(deps, { op: 'delete', slotId: 'default', confirmCode: factory.confirmCode })
  assert.equal(factoryDone.ok, true)
  assert.match(factoryDone.note, /已删除/)
  assert.equal(store.slot('default'), undefined)
  // 后续用例仍以 default 为固定夹具 id —— 这里原位恢复，避免测试间串扰
  const legacy = legacyFactoryData(T0)
  store.mutate((d) => {
    d.slots.default = legacy.slots.default
    d.bindings['pet-ai'] = legacy.bindings['pet-ai']
    d.bindings['qq-private'] = legacy.bindings['qq-private']
  })
})

/* ── /pet/v1/admin/cards ─────────────────────────────────────────────────── */

test('D129：cards create 一次带全字段（新建卡 = 配完保存即完成）', (t) => {
  const { mgr, deps, cleanup } = setup()
  t.after(cleanup)
  const r = handleAdminCards(deps, {
    op: 'create', name: '全配卡', personaPrompt: '你是冥月。', style: '沉稳',
    taboos: '不说自己是 AI', examples: '主人：你好\n冥月：嗯。',
  })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.value.style, '沉稳')
  assert.equal(r.value.taboos, '不说自己是 AI')
  assert.match(r.value.examples, /主人：你好/)
  assert.equal(mgr.findCardByName('全配卡').version, 1)
  assert.doesNotMatch(r.note, /提示词为空/, '带提示词时不得再说「提示词为空」')
})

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
  // D114：unbind 显式解绑（幂等），未知 op 才 400
  const ub = handleAdminBindings(deps, { op: 'unbind', entry: 'pet-ai' })
  assert.equal(ub.ok, true)
  assert.equal(store.get().bindings['pet-ai'], undefined)
  assert.equal(handleAdminBindings(deps, { op: 'unbind', entry: 'pet-ai' }).ok, true)
  assert.equal(handleAdminBindings(deps, { op: 'rebind', entry: 'pet-ai' }).status, 400)
  assert.equal(handleAdminBindings(deps, { op: 'no-such-op', entry: 'pet-ai' }).status, 400)
})

test('D101 admin slots set-distill-enabled：boolean 校验 + 落盘 + 清老字段', (t) => {
  const { deps, store, cleanup } = setup()
  t.after(cleanup)
  // 老字段先置上，开/关都要清掉（避免兼容读取造成双源）
  store.mutate((d) => { d.slots['default'].distillGroups = true })
  const on = handleAdminSlots(deps, { op: 'set-distill-enabled', slotId: 'default', enabled: true })
  assert.equal(on.ok, true)
  assert.equal(store.slot('default').distillEnabled, true)
  assert.equal(store.slot('default').distillGroups, undefined, '老字段同步清掉')
  const off = handleAdminSlots(deps, { op: 'set-distill-enabled', slotId: 'default', enabled: false })
  assert.equal(off.ok, true)
  assert.equal(store.slot('default').distillEnabled, undefined)
  const bad = handleAdminSlots(deps, { op: 'set-distill-enabled', slotId: 'default', enabled: 'yes' })
  assert.equal(bad.status, 400)
  assert.match(bad.error, /boolean/)
  const missing = handleAdminSlots(deps, { op: 'set-distill-enabled', enabled: true })
  assert.equal(missing.status, 400)
})

test('D109 admin slots set-workspace-folder：校验 + 持久化', (t) => {
  const { deps, store, cleanup } = setup()
  t.after(cleanup)
  const ok = handleAdminSlots(deps, { op: 'set-workspace-folder', slotId: 'default', folder: 'live-room' })
  assert.equal(ok.ok, true)
  assert.equal(store.slot('default').workspaceFolder, 'live-room')
  const cleared = handleAdminSlots(deps, { op: 'set-workspace-folder', slotId: 'default', folder: '' })
  assert.equal(cleared.ok, true)
  assert.equal(store.slot('default').workspaceFolder, undefined)
  const tooLong = handleAdminSlots(deps, { op: 'set-workspace-folder', slotId: 'default', folder: 'x'.repeat(121) })
  assert.equal(tooLong.status, 400)
  const missing = handleAdminSlots(deps, { op: 'set-workspace-folder', folder: 'x' })
  assert.equal(missing.status, 400)
})

test('D143 admin slots set-owner-title：字符串校验 + 落盘 + 空串清除', (t) => {
  const { deps, store, cleanup } = setup()
  t.after(cleanup)
  const ok = handleAdminSlots(deps, { op: 'set-owner-title', slotId: 'default', title: '  小主人  ' })
  assert.equal(ok.ok, true)
  assert.equal(store.slot('default').ownerTitle, '小主人')
  assert.match(ok.note, /只改口吻/)
  const cleared = handleAdminSlots(deps, { op: 'set-owner-title', slotId: 'default', title: '  ' })
  assert.equal(cleared.ok, true)
  assert.equal(store.slot('default').ownerTitle, undefined)
  for (const bad of [123, true, {}]) {
    assert.equal(handleAdminSlots(deps, { op: 'set-owner-title', slotId: 'default', title: bad }).status, 400, `非法值 ${String(bad)} → 400`)
  }
  assert.equal(handleAdminSlots(deps, { op: 'set-owner-title', slotId: 'default', title: 'x'.repeat(100) }).ok, true, '超长截断')
  assert.equal(store.slot('default').ownerTitle.length, 32)
  assert.equal(handleAdminSlots(deps, { op: 'set-owner-title', title: '主人' }).status, 400)
  const created = handleAdminSlots(deps, { op: 'create', name: '称呼档', ownerTitle: '老婆' })
  assert.equal(created.ok, true)
  assert.equal(store.slot(created.value.id).ownerTitle, '老婆', '建档即带称呼')
})

test('D119 admin slots set-reply-char-limit：10–500 整数校验 + 落盘 + null 清除', (t) => {
  const { deps, store, cleanup } = setup()
  t.after(cleanup)
  const ok = handleAdminSlots(deps, { op: 'set-reply-char-limit', slotId: 'default', limit: 200 })
  assert.equal(ok.ok, true)
  assert.equal(store.slot('default').replyCharLimit, 200)
  assert.match(ok.note, /回复字数上限：200 字/)
  const cleared = handleAdminSlots(deps, { op: 'set-reply-char-limit', slotId: 'default', limit: null })
  assert.equal(cleared.ok, true)
  assert.equal(store.slot('default').replyCharLimit, undefined)
  // 边界值合法
  assert.equal(handleAdminSlots(deps, { op: 'set-reply-char-limit', slotId: 'default', limit: 10 }).ok, true)
  assert.equal(handleAdminSlots(deps, { op: 'set-reply-char-limit', slotId: 'default', limit: 500 }).ok, true)
  for (const bad of [9, 501, 60.5, '200', true]) {
    const rejected = handleAdminSlots(deps, { op: 'set-reply-char-limit', slotId: 'default', limit: bad })
    assert.equal(rejected.status, 400, `非法值 ${String(bad)} → 400`)
  }
  assert.equal(store.slot('default').replyCharLimit, 500, '非法值不落盘')
  const missing = handleAdminSlots(deps, { op: 'set-reply-char-limit', limit: 50 })
  assert.equal(missing.status, 400)
  const noSlot = handleAdminSlots(deps, { op: 'set-reply-char-limit', slotId: 'nope', limit: 50 })
  assert.equal(noSlot.ok, false)
  assert.equal(noSlot.status, 409)
})

test('D122 bindings forget-session：两段式确认——无码发码、带码才归档并清映射；绑定与档不动', async (t) => {
  const { store, deps, cleanup } = setup()
  t.after(cleanup)
  store.mutate((d) => {
    d.sessionMap['pet-files|default'] = { sessionId: 'sess-forget', createdAt: 1, cardId: 'card-mingyue' }
  })
  // 缺 entry = 400
  assert.equal(handleAdminBindings(deps, { op: 'forget-session' }).status, 400)
  // 无码：confirm-required + 发码；映射还在
  const first = handleAdminBindings(deps, { op: 'forget-session', entry: 'pet-files' })
  assert.equal(first.ok, false)
  assert.equal(first.code, 'confirm-required')
  assert.ok(first.confirmCode)
  assert.equal(store.get().sessionMap['pet-files|default'].sessionId, 'sess-forget', '没带码不执行')
  // 错码：拒绝
  assert.equal(handleAdminBindings(deps, { op: 'forget-session', entry: 'pet-files', confirmCode: '000000' }).status, 400)
  // 重新发起 → 带码执行
  const second = handleAdminBindings(deps, { op: 'forget-session', entry: 'pet-files' })
  const done = handleAdminBindings(deps, { op: 'forget-session', entry: 'pet-files', confirmCode: second.confirmCode })
  assert.equal(done.ok, true)
  assert.match(done.note, /已归档/)
  assert.equal(store.get().sessionMap['pet-files|default'], undefined, '映射已清')
  assert.equal(store.get().bindings['pet-files'].slotId, 'default', '绑定不动')
  assert.ok(store.get().slots.default, '档不动')
  // 未绑定的入口：带有效码也拒绝（409）
  const ask = handleAdminBindings(deps, { op: 'forget-session', entry: 'qq-group:404' })
  const unbound = handleAdminBindings(deps, { op: 'forget-session', entry: 'qq-group:404', confirmCode: ask.confirmCode })
  assert.equal(unbound.status, 409)
  assert.match(unbound.error, /未绑定档/)
})
