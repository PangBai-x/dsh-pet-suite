/**
 * 主动唤醒（R26，推翻 D7）：按对话勾选，到期在该对话的真实会话里起一回合并发出去。
 *
 * 覆盖：配置归一、store 顶层键、纯函数（免打扰 / 间隔 / 模板 / 投递方式 / 指令行识别）、
 * 到期判定全条件、QQ 忙线窗、失败冷却、桌宠待取件（含过期）、手动立即唤醒、
 * 勾选与清单、重启后从档内日志补「上次有人说话」、指令行三处跳过、管理 op。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildOverview } from '../package/dist/api.js'
import { ChatHub } from '../package/dist/chat.js'
import { matchPetCommandText, routePetInput, runPetCommand } from '../package/dist/commands.js'
import { ConversationLog, bindConversationLog } from '../package/dist/conversationlog.js'
import { normalizeConfig } from '../package/dist/config.js'
import { collectFeed, countPendingOwnerRows } from '../package/dist/distill.js'
import { dayKeyOf, factoryData, modelForPrompt } from '../package/dist/model.js'
import { MemoryStore } from '../package/dist/memory.js'
import { SlotManager } from '../package/dist/slots.js'
import { PetStore } from '../package/dist/store.js'
import { handleAdminProactive } from '../package/dist/admin.js'
import {
  DEFAULT_PROACTIVE_PROMPT,
  PROACTIVE_OUTBOX_TTL_MS,
  PROACTIVE_REQUEST_PREFIX,
  PROACTIVE_TICK_MS,
  ProactiveService,
  deliveryKindOf,
  filterProactiveEvents,
  formatIdle,
  isProactiveEvent,
  isQuietTime,
  pickWaitMs,
  renderProactivePrompt,
} from '../package/dist/proactive.js'

/* ── 配置归一 ─────────────────────────────────────────────────────────────── */

test('配置：出厂关、间隔 60–360 分钟、免打扰 23:00–08:00、未回复 3、每日 5、内置模板', () => {
  const p = normalizeConfig({}).proactive
  assert.equal(p.enabled, false)
  assert.equal(p.minIntervalMin, 60)
  assert.equal(p.maxIntervalMin, 360)
  assert.equal(p.quietStart, '23:00')
  assert.equal(p.quietEnd, '08:00')
  assert.equal(p.maxUnanswered, 3)
  assert.equal(p.dailyLimit, 5)
  assert.equal(p.prompt, DEFAULT_PROACTIVE_PROMPT)
})

test('配置：脏值归一（min>max 对调、越界钳制、非法时刻回出厂、空模板回内置），且幂等', () => {
  const once = normalizeConfig({
    proactive: { enabled: true, minIntervalMin: 300, maxIntervalMin: 120, quietStart: '25:99', quietEnd: 'abc', maxUnanswered: 999, dailyLimit: 0, prompt: '   ' },
  }).proactive
  assert.equal(once.enabled, true)
  assert.equal(once.minIntervalMin, 120, 'min>max → 对调')
  assert.equal(once.maxIntervalMin, 300)
  assert.equal(once.quietStart, '23:00')
  assert.equal(once.quietEnd, '08:00')
  assert.equal(once.maxUnanswered, 50, '上限钳到 50')
  assert.equal(once.dailyLimit, 1, '每日至少 1')
  assert.equal(once.prompt, DEFAULT_PROACTIVE_PROMPT)
  assert.deepEqual(normalizeConfig({ proactive: once }).proactive, once, '幂等')
})

/* ── store 顶层键 ─────────────────────────────────────────────────────────── */

test('store：出厂带空 proactive；旧数据文件没有这个键 → 读成空容器；往返', () => {
  assert.deepEqual(factoryData(0).proactive, {})
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-proactive-'))
  try {
    const legacy = {
      version: 1, slots: {}, cards: {}, bindings: {}, sessionMap: {}, frequency: {}, knobs: {}, distill: {}, audit: [],
    }
    writeFileSync(join(dir, 'pet-data.json'), JSON.stringify(legacy), 'utf8')
    const store = new PetStore(0, dir)
    assert.deepEqual(store.get().proactive, {})
    store.mutate((d) => { d.proactive['pet-ai|default'] = { enabled: true, unanswered: 0, day: '', used: 0 } })
    assert.equal(new PetStore(0, dir).get().proactive['pet-ai|default'].enabled, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ── 纯函数 ───────────────────────────────────────────────────────────────── */

test('isProactiveEvent：只认 user/message 的 source.rpcId 前缀', () => {
  const base = { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text: 'x' }] } }
  assert.equal(isProactiveEvent({ ...base, data: { ...base.data, source: { kind: 'user', rpcId: `${PROACTIVE_REQUEST_PREFIX}abc` } } }), true)
  assert.equal(isProactiveEvent({ ...base, data: { ...base.data, source: { kind: 'user', rpcId: 'pet-abc' } } }), false)
  assert.equal(isProactiveEvent({ ...base, data: { ...base.data, source: { kind: 'user' } } }), false)
  assert.equal(isProactiveEvent({ ...base, type: 'assistant/message', data: { ...base.data, source: { kind: 'user', rpcId: `${PROACTIVE_REQUEST_PREFIX}abc` } } }), false)
  assert.equal(isProactiveEvent(null), false)
  assert.equal(isProactiveEvent('x'), false)
  assert.deepEqual(filterProactiveEvents([{ i: 1 }, { i: 2 }]), [{ i: 1 }, { i: 2 }])
})

test('isQuietTime：跨夜、同日、起止相同 = 不免打扰', () => {
  const at = (d, h, m) => new Date(2026, 0, d, h, m).getTime()
  assert.equal(isQuietTime('23:00', '08:00', at(5, 23, 0)), true)
  assert.equal(isQuietTime('23:00', '08:00', at(6, 3, 0)), true)
  assert.equal(isQuietTime('23:00', '08:00', at(6, 8, 0)), false, '到点即结束')
  assert.equal(isQuietTime('23:00', '08:00', at(6, 12, 0)), false)
  assert.equal(isQuietTime('12:00', '13:00', at(6, 12, 30)), true)
  assert.equal(isQuietTime('12:00', '13:00', at(6, 13, 0)), false)
  assert.equal(isQuietTime('08:00', '08:00', at(6, 8, 0)), false)
  assert.equal(isQuietTime('bad', '08:00', at(6, 3, 0)), false, '非法 = 不启用免打扰')
})

test('pickWaitMs / formatIdle：落在区间内；min>max 对调', () => {
  assert.equal(pickWaitMs(60, 360, () => 0), 60 * 60_000)
  assert.equal(pickWaitMs(60, 360, () => 1), 360 * 60_000)
  assert.equal(pickWaitMs(60, 360, () => 0.5), 210 * 60_000)
  assert.equal(pickWaitMs(360, 60, () => 0), 60 * 60_000)
  const r = pickWaitMs(60, 360)
  assert.ok(r >= 60 * 60_000 && r <= 360 * 60_000)
  assert.equal(formatIdle(3 * 3_600_000 + 20 * 60_000), '3 小时 20 分钟')
  assert.equal(formatIdle(5 * 60_000), '5 分钟')
  assert.equal(formatIdle(3_600_000), '1 小时')
  assert.equal(formatIdle(30_000), '不到 1 分钟')
})

test('renderProactivePrompt：占位符全部替换，未知占位符原样保留', () => {
  const now = new Date(2026, 11, 13, 14, 5).getTime()
  const out = renderProactivePrompt('{{current_time}}|{{idle}}|{{unanswered}}|{{entry}}|{{slot}}|{{nope}}', {
    now, idleMs: 2 * 3_600_000, unanswered: 0, entry: '桌宠·对话', slot: '冥月',
  })
  assert.equal(out, '14:05|2 小时|0|桌宠·对话|冥月|{{nope}}')
  assert.match(renderProactivePrompt(DEFAULT_PROACTIVE_PROMPT, { now, idleMs: 60_000, unanswered: 2, entry: 'QQ 主人', slot: '冥月' }), /2/, '未回复次数进模板')
})

test('deliveryKindOf：桌宠与 QQ 可发；直播与非主人私聊不主动', () => {
  for (const e of ['pet-ai', 'pet-files', 'pet-shot', 'pet-screen']) assert.equal(deliveryKindOf(e), 'pet', e)
  for (const e of ['qq-private', 'qq-group:123', 'qq-official-group:abc']) assert.equal(deliveryKindOf(e), 'qq', e)
  for (const e of ['dm:42', 'live:1000:p0', 'live:1000:p2', 'web', '']) assert.equal(deliveryKindOf(e), undefined, e)
})

/* ── 服务 ─────────────────────────────────────────────────────────────────── */

const MIN = 60_000
const HOUR = 3_600_000
/** 本地时间 2026-12-13 10:00（不在出厂免打扰 23:00–08:00 里）。 */
const T0 = new Date(2026, 11, 13, 10, 0, 0).getTime()

let seqCounter = 1
const userEvent = (time, text = '在吗', rpcId = 'pet-abc') => ({
  type: 'user/message', seq: seqCounter++, time,
  data: { content: [{ type: 'text', text }], source: { kind: 'user', rpcId } },
})

function baseProactive() {
  return { enabled: true, unanswered: 0, day: '', used: 0 }
}

/**
 * 一个最小世界：档 default 绑了五类入口，各有一条会话；qq-private 已勾选。
 * rand 恒 0 → 等待恒等于 min（60 分钟），时钟可拨。
 */
function makeWorld({ cfg = {}, state = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-proactive-'))
  const store = new PetStore(T0, dir)
  const now0 = T0
  store.mutate((d) => {
    d.cards['card-mingyue'] = { id: 'card-mingyue', name: '冥月', personaPrompt: '你是冥月', version: 1, createdAt: now0, updatedAt: now0 }
    d.slots.default = { id: 'default', name: 'default', mainCardId: 'card-mingyue', capabilities: {}, createdAt: now0, distillEnabled: true }
    for (const entry of ['pet-ai', 'pet-shot', 'qq-private', 'qq-group:999999', 'dm:42', 'live:1000:p0']) {
      d.bindings[entry] = { slotId: 'default', cardId: 'card-mingyue' }
    }
    const sid = { 'pet-ai': 'sess-pet', 'pet-shot': 'sess-shot', 'qq-private': 'sess-priv', 'qq-group:999999': 'sess-group', 'dm:42': 'sess-dm', 'live:1000:p0': 'sess-live' }
    for (const [entry, sessionId] of Object.entries(sid)) {
      d.sessionMap[`${entry}|default`] = { sessionId, createdAt: now0, cardId: 'card-mingyue' }
    }
    d.proactive['qq-private|default'] = { ...baseProactive(), ...state }
  })
  const sessionIds = { 'pet-ai': 'sess-pet', 'pet-shot': 'sess-shot', 'qq-private': 'sess-priv', 'qq-group:999999': 'sess-group', 'dm:42': 'sess-dm', 'live:1000:p0': 'sess-live' }
  const sessions = {
    resolve: async (entry) => {
      const sessionId = sessionIds[entry]
      if (!sessionId) throw new Error(`SLOT_NOT_CONFIGURED：${entry}`)
      return { sessionId, created: false, title: '' }
    },
  }
  const calls = { generate: [], deliver: [], acquire: [], release: [], selects: [] }
  const world = {
    dir, store, calls, sessions,
    now: T0,
    cfg: { ...normalizeConfig({}).proactive, enabled: true, ...cfg },
    petOnline: true,
    qqBusy: false,
    generateResult: { ok: true, text: '  主动说的一句话  ', code: '', message: '' },
    logs: [],
    // 落模型用的两项目录（与 core 接线同口径：modelForPrompt）
    visionModel: { provider: 'vision-p', model: 'vision-m' },
    chatChain: [{ provider: 'chain-p', model: 'chain-m' }],
    selectFails: false,
  }
  const qq = {
    acquire: (entry) => { calls.acquire.push(entry); return !world.qqBusy },
    release: (entry) => { calls.release.push(entry) },
    capability: () => ({ ok: true }),
    deliver: async (entry, text) => { calls.deliver.push({ entry, text }) },
  }
  const deps = {
    store, sessions,
    conversations: new ConversationLog(join(dir, 'conversations')),
    chat: new ChatHub(),
    sessionController: {
      prompt: async () => ({}),
      selectModel: async (req) => { world.calls.selects.push(req); if (world.selectFails) throw new Error('select 挂了') },
    },
    chatModelOf: (entry) => modelForPrompt({
      entry,
      hasImages: false,
      visionModel: world.visionModel,
      slotChatModel: world.store.get().slots.default?.chatModel,
      chainDefault: world.chatChain[0],
    }),
    config: () => world.cfg,
    qq: () => qq,
    petOnline: () => world.petOnline,
    clock: () => world.now,
    rand: () => 0,
    log: (level, message) => { world.logs.push({ level, message }) },
    audit: (actor, entry, action, result, detail) => store.audit({ at: world.now, actor, entry, action, result, detail }),
    generate: async (sessionId, requestId, prompt) => {
      calls.generate.push({ sessionId, requestId, prompt })
      return world.generateResult
    },
  }
  const service = new ProactiveService(deps)
  // 注意：必须返回同一个 world 对象（不是展开拷贝）——deps 里的闭包读的就是它，
  // 测试里改 w.qqBusy / w.petOnline / w.generateResult 才能生效。
  Object.assign(world, {
    service, deps,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
    /** 某人在这个会话里说一句话（时钟一并拨到那一刻）。 */
    speak: (sessionId, at, text) => { world.now = at; service.onSessionEvent(sessionId, userEvent(at, text)) },
    setNow: (at) => { world.now = at },
  })
  return world
}

test('从没聊过的对话不主动；总开关关 = 整体不动', async () => {
  const w = makeWorld()
  try {
    w.setNow(T0 + 10 * HOUR)
    await w.service.tick()
    assert.equal(w.calls.generate.length, 0, '没人说过话 → 没有起点')
    w.speak('sess-priv', T0 + 10 * HOUR)
    w.cfg.enabled = false
    w.setNow(T0 + 12 * HOUR)
    await w.service.tick()
    assert.equal(w.calls.generate.length, 0)
  } finally { w.cleanup() }
})

test('到期才主动：间隔内不动；过了间隔生成 → 占忙线窗 → 发送 → 放窗 → 记状态与审计', async () => {
  const w = makeWorld()
  try {
    w.speak('sess-priv', T0)                                 // 10:00
    w.setNow(T0 + 59 * MIN); await w.service.tick()          // 10:59 未到
    assert.equal(w.calls.generate.length, 0)
    w.setNow(T0 + 60 * MIN); await w.service.tick()          // 11:00 到点
    assert.equal(w.calls.generate.length, 1)
    assert.equal(w.calls.generate[0].sessionId, 'sess-priv')
    assert.match(w.calls.generate[0].requestId, /^pet-proactive-/)
    assert.match(w.calls.generate[0].prompt, /上一次有人说话是 1 小时之前/, '距上次说话的时长渲染进指令')
    assert.doesNotMatch(w.calls.generate[0].prompt, /冥月|桌宠·对话/, '默认指令不带内部叫法（档名 / 入口名），免得被她顺嘴带出来')
    assert.deepEqual(w.calls.deliver, [{ entry: 'qq-private', text: '主动说的一句话' }], '已 trim')
    assert.deepEqual(w.calls.acquire, ['qq-private'])
    assert.deepEqual(w.calls.release, ['qq-private'], '发送后放窗')
    const st = w.store.get().proactive['qq-private|default']
    assert.equal(st.lastStatus, 'sent')
    assert.equal(st.lastRunAt, T0 + 60 * MIN)
    assert.equal(st.unanswered, 1)
    assert.equal(st.used, 1)
    const audit = w.store.get().audit.filter((a) => a.action === 'proactive.run')
    assert.equal(audit.length, 1)
    assert.equal(audit[0].result, 'ok')
    assert.equal(audit[0].entry, 'qq-private')
    // 主动之后也要再等满一个间隔
    w.setNow(T0 + 119 * MIN); await w.service.tick()
    assert.equal(w.calls.generate.length, 1)
    w.setNow(T0 + 120 * MIN); await w.service.tick()
    assert.equal(w.calls.generate.length, 2)
    assert.equal(w.store.get().proactive['qq-private|default'].unanswered, 2)
    assert.equal(w.service.nextAtOf('qq-private|default'), T0 + 180 * MIN)
  } finally { w.cleanup() }
})

test('免打扰：到点但在 23:00–08:00 里不发，过了免打扰再发', async () => {
  const w = makeWorld()
  try {
    const at = (d, h, m) => new Date(2026, 11, d, h, m).getTime()
    w.speak('sess-priv', at(13, 22, 30))
    w.setNow(at(13, 23, 31)); await w.service.tick()
    assert.equal(w.calls.generate.length, 0, '23:31 免打扰')
    w.setNow(at(14, 7, 59)); await w.service.tick()
    assert.equal(w.calls.generate.length, 0, '07:59 仍免打扰')
    w.setNow(at(14, 8, 0)); await w.service.tick()
    assert.equal(w.calls.generate.length, 1)
  } finally { w.cleanup() }
})

test('连续未回复到上限就停；对话里有人说话后清零并恢复', async () => {
  const w = makeWorld()
  try {
    w.speak('sess-priv', T0)
    for (let i = 1; i <= 3; i++) { w.setNow(T0 + i * 60 * MIN); await w.service.tick() }
    assert.equal(w.calls.generate.length, 3, '出厂上限 3')
    w.setNow(T0 + 4 * 60 * MIN); await w.service.tick()
    assert.equal(w.calls.generate.length, 3, '没人回 → 不再主动')
    w.speak('sess-priv', T0 + 4 * 60 * MIN + 5 * MIN, '我回来了')
    assert.equal(w.store.get().proactive['qq-private|default'].unanswered, 0, '主人说话 → 清零')
    w.setNow(T0 + 5 * 60 * MIN + 5 * MIN); await w.service.tick()
    assert.equal(w.calls.generate.length, 4, '又满了间隔 → 恢复')
  } finally { w.cleanup() }
})

test('每日上限：当天到量就停，跨日重新计', async () => {
  const w = makeWorld({ cfg: { dailyLimit: 2, maxUnanswered: 9 } })
  try {
    w.speak('sess-priv', T0)
    w.setNow(T0 + 60 * MIN); await w.service.tick()
    w.setNow(T0 + 120 * MIN); await w.service.tick()
    assert.equal(w.calls.generate.length, 2)
    w.setNow(T0 + 180 * MIN); await w.service.tick()
    assert.equal(w.calls.generate.length, 2, '当天已 2 条')
    assert.equal(w.store.get().proactive['qq-private|default'].used, 2)
    const nextDay = new Date(2026, 11, 14, 12, 0).getTime()
    w.setNow(nextDay); await w.service.tick()
    assert.equal(w.calls.generate.length, 3, '跨日重新计')
    assert.equal(w.store.get().proactive['qq-private|default'].used, 1)
  } finally { w.cleanup() }
})

test('QQ 入口正忙不抢忙线窗（不生成、不放窗）；QQ 通道没起来 = 不生成并说明', async () => {
  const w = makeWorld()
  try {
    w.speak('sess-priv', T0)
    w.setNow(T0 + 60 * MIN)
    w.qqBusy = true
    const busy = await w.service.run('qq-private|default')
    assert.equal(busy.ok, false)
    assert.equal(busy.code, 'busy')
    assert.equal(w.calls.generate.length, 0, '没占到窗不生成')
    assert.deepEqual(w.calls.release, [], '没占到窗不放窗')
    w.qqBusy = false
    w.deps.qq = () => undefined
    const gone = await w.service.run('qq-private|default')
    assert.equal(gone.ok, false)
    assert.match(gone.message, /QQ 通道未运行/)
    assert.equal(w.calls.generate.length, 0)
  } finally { w.cleanup() }
})

test('通道不可投递 = 不生成，原因写进状态（红线 7）', async () => {
  const w = makeWorld()
  try {
    w.speak('sess-priv', T0)
    w.setNow(T0 + 60 * MIN)
    w.deps.qq = () => ({ capability: () => ({ ok: false, reason: 'OneBot 与官方 Bot 传输都未运行' }), deliver: async () => {} })
    const out = await w.service.run('qq-private|default')
    assert.equal(out.ok, false)
    assert.equal(out.code, 'skipped')
    assert.match(out.message, /传输都未运行/)
    assert.equal(w.calls.generate.length, 0)
  } finally { w.cleanup() }
})

test('生成失败：状态写 error + 原因，审计留痕，6 小时内不再试；冷却过了再试', async () => {
  const w = makeWorld()
  try {
    w.speak('sess-priv', T0)
    w.setNow(T0 + 60 * MIN)
    w.generateResult = { ok: false, text: '', code: 'turn-error', message: '模型报错' }
    const out = await w.service.run('qq-private|default')
    assert.equal(out.ok, false)
    assert.equal(out.code, 'error')
    let st = w.store.get().proactive['qq-private|default']
    assert.equal(st.lastStatus, 'error')
    assert.equal(st.lastError, '模型报错')
    assert.equal(st.unanswered, 0, '失败不计未回复')
    assert.equal(st.used, 0, '失败不耗当日额度')
    assert.equal(w.store.get().audit.filter((a) => a.action === 'proactive.run' && a.result === 'error').length, 1)
    assert.deepEqual(w.calls.release, ['qq-private'], '失败也放窗')
    w.setNow(T0 + 5 * HOUR); await w.service.tick()
    assert.equal(w.calls.generate.length, 1, '冷却中')
    w.generateResult = { ok: true, text: '缓过来了', code: '', message: '' }
    w.setNow(T0 + 6 * HOUR + 60 * MIN); await w.service.tick()
    assert.equal(w.calls.generate.length, 2)
    st = w.store.get().proactive['qq-private|default']
    assert.equal(st.lastStatus, 'sent')
    assert.equal(st.lastError, undefined)
  } finally { w.cleanup() }
})

test('生成成功但没有文本 = empty：不发、不计数，但同样花了一次模型调用 → 6 小时内不再试', async () => {
  const w = makeWorld()
  try {
    w.speak('sess-priv', T0)
    w.setNow(T0 + 60 * MIN)
    w.generateResult = { ok: true, text: '   ', code: '', message: '' }
    const out = await w.service.run('qq-private|default')
    assert.equal(out.code, 'empty')
    assert.equal(w.calls.deliver.length, 0)
    const st = w.store.get().proactive['qq-private|default']
    assert.equal(st.lastStatus, 'empty')
    assert.equal(st.used, 0, '没说话不耗当日额度')
    // 冷却：否则每个间隔都会白试一轮
    w.generateResult = { ok: true, text: '这次有了', code: '', message: '' }
    w.setNow(T0 + 5 * HOUR); await w.service.tick()
    assert.equal(w.calls.generate.length, 1, '冷却中')
    w.setNow(T0 + 6 * HOUR + 60 * MIN); await w.service.tick()
    assert.equal(w.calls.generate.length, 2, '冷却过了再试')
    assert.equal(w.store.get().proactive['qq-private|default'].lastStatus, 'sent')
  } finally { w.cleanup() }
})

test('发送失败（平台配额等）= error 留痕，不静默', async () => {
  const w = makeWorld()
  try {
    w.speak('sess-priv', T0)
    w.setNow(T0 + 60 * MIN)
    w.deps.qq = () => ({
      acquire: () => true, release: () => {}, capability: () => ({ ok: true }),
      deliver: async () => { throw new Error('HTTP 200 code=40054012 主动消息配额用尽') },
    })
    const out = await w.service.run('qq-private|default')
    assert.equal(out.code, 'error')
    assert.match(out.message, /40054012/)
    const st = w.store.get().proactive['qq-private|default']
    assert.equal(st.lastStatus, 'error')
    assert.match(st.lastError, /40054012/)
    assert.equal(st.unanswered, 0)
  } finally { w.cleanup() }
})

test('桌宠对话：桌宠离线不生成；在线 → 进待取件；claim 取走即清；过期作废留痕', async () => {
  const w = makeWorld({ state: {} })
  try {
    w.store.mutate((d) => { d.proactive['pet-ai|default'] = baseProactive() })
    w.speak('sess-pet', T0)
    w.setNow(T0 + 60 * MIN)
    w.petOnline = false
    const off = await w.service.run('pet-ai|default')
    assert.equal(off.ok, false)
    assert.match(off.message, /桌宠不在线/)
    assert.equal(w.calls.generate.length, 0)
    w.petOnline = true
    const out = await w.service.run('pet-ai|default')
    assert.equal(out.ok, true)
    assert.equal(out.code, 'queued')
    assert.equal(w.calls.deliver.length, 0, '桌宠不走 QQ')
    assert.deepEqual(w.calls.acquire, [], '桌宠入口没有忙线窗')
    let st = w.store.get().proactive['pet-ai|default']
    assert.equal(st.lastStatus, 'queued')
    assert.equal(st.outbox.text, '主动说的一句话')
    // 待取件没取走之前不再生成（手动「立即唤醒」也拦）
    w.setNow(T0 + 61 * MIN)
    const again = await w.service.run('pet-ai|default', { manual: true })
    assert.equal(again.ok, false)
    assert.equal(again.code, 'pending')
    assert.match(again.message, /还没取走/)
    assert.equal(w.calls.generate.length, 1)
    const claimed = w.service.claimOutbox()
    assert.equal(claimed.enabled, true, '有桌宠对话勾选 → 桌宠走快轮询')
    assert.equal(claimed.items.length, 1)
    assert.equal(claimed.items[0].entry, 'pet-ai')
    assert.equal(claimed.items[0].slotId, 'default')
    assert.equal(claimed.items[0].text, '主动说的一句话')
    assert.equal(w.store.get().proactive['pet-ai|default'].outbox, undefined)
    assert.deepEqual(w.service.claimOutbox().items, [], '取走即清，不重复')
    // 过期：30 分钟没人取 → 作废 + 留痕
    w.setNow(T0 + 120 * MIN)
    assert.equal((await w.service.run('pet-ai|default')).ok, true, '距上次主动又满一个间隔')
    assert.equal(w.store.get().proactive['pet-ai|default'].outbox !== undefined, true)
    w.setNow(T0 + 120 * MIN + PROACTIVE_OUTBOX_TTL_MS + 1000)
    const expired = w.service.claimOutbox()
    assert.deepEqual(expired.items, [])
    st = w.store.get().proactive['pet-ai|default']
    assert.equal(st.outbox, undefined)
    assert.equal(st.lastStatus, 'stale')
    assert.ok(w.store.get().audit.some((a) => a.action === 'proactive.outbox-expired'))
  } finally { w.cleanup() }
})

test('取件节奏：有桌宠对话勾选 → 快轮询（不看总开关，手动「立即唤醒」不受总开关管）；一条都没勾 → 慢轮询', () => {
  const w = makeWorld()
  try {
    assert.deepEqual(w.service.claimOutbox(), { enabled: false, items: [] })
    w.store.mutate((d) => { d.proactive['pet-ai|default'] = baseProactive() })
    assert.equal(w.service.claimOutbox().enabled, true)
    w.cfg.enabled = false
    assert.equal(w.service.claimOutbox().enabled, true)
    w.store.mutate((d) => { d.proactive['pet-ai|default'].enabled = false })
    assert.equal(w.service.claimOutbox().enabled, false)
  } finally { w.cleanup() }
})

test('手动「立即唤醒」落在没勾选的对话上：发是发了，但不会顺手把这条对话变成已勾选', async () => {
  const w = makeWorld()
  try {
    w.setNow(T0)
    const out = await w.service.run('qq-group:999999|default', { manual: true })
    assert.equal(out.ok, true, out.message)
    let st = w.store.get().proactive['qq-group:999999|default']
    assert.equal(st.enabled, false, '手动一次 ≠ 勾选')
    assert.equal(st.lastStatus, 'sent')
    // 之后自动调度不会碰它
    w.speak('sess-group', T0)
    w.setNow(T0 + 10 * HOUR); await w.service.tick()
    assert.equal(w.calls.deliver.filter((d) => d.entry === 'qq-group:999999').length, 1, '没勾选 = 自动不发')
    // 桌宠对话：手动放进待取件的消息要能被取走（不看勾没勾选），并说明要等慢轮询
    const pet = await w.service.run('pet-ai|default', { manual: true })
    assert.equal(pet.ok, true, pet.message)
    assert.match(pet.message, /一分钟/)
    const claimed = w.service.claimOutbox()
    assert.deepEqual(claimed.items.map((i) => i.entry), ['pet-ai'], '没勾选的对话，待取件照样取得走')
    st = w.store.get().proactive['pet-ai|default']
    assert.equal(st.enabled, false)
    assert.equal(st.outbox, undefined)
    assert.equal(w.service.claimOutbox().enabled, false, '取走后回到慢轮询')
    // 勾选一条桌宠对话之后，手动的那句就是「几秒内冒泡」
    assert.equal(w.service.setTarget('pet-ai|default', true).ok, true)
    w.setNow(T0 + 10 * HOUR + 61_000)
    const fast = await w.service.run('pet-ai|default', { manual: true })
    assert.match(fast.message, /几秒内冒泡/)
  } finally { w.cleanup() }
})

test('落模型：纯文本入口主动说话前把会话模型落回聊天模型（档绑定 > 链首）；视觉入口不动；落失败不阻塞', async () => {
  const w = makeWorld()
  try {
    w.store.mutate((d) => { d.slots.default.chatModel = { provider: 'slot-p', model: 'slot-m' } })
    w.setNow(T0)
    await w.service.run('qq-private|default', { manual: true })
    assert.deepEqual(w.calls.selects, [{ sessionId: 'sess-priv', provider: 'slot-p', model: 'slot-m' }])
    await w.service.run('pet-shot|default', { manual: true })
    assert.equal(w.calls.selects.length, 1, '视觉入口（pet-shot）那条会话用自己的视觉模型，不落聊天模型')
    w.selectFails = true
    const out = await w.service.run('qq-group:999999|default', { manual: true })
    assert.equal(out.ok, true, '落模型失败沿用当前模型，照常生成')
    assert.ok(w.logs.some((l) => /会话模型切换失败/.test(l.message)), '失败留痕')
    // 档没绑模型 → 落链首
    w.store.mutate((d) => { delete d.slots.default.chatModel })
    w.selectFails = false
    await w.service.run('qq-private|default', { manual: true })
    assert.deepEqual(w.calls.selects.at(-1), { sessionId: 'sess-priv', provider: 'chain-p', model: 'chain-m' })
  } finally { w.cleanup() }
})

test('入口在生成前被改绑到别的档：resolve 拿到的不是这条对话的会话 → 不发，忙线窗照放', async () => {
  const w = makeWorld()
  try {
    w.setNow(T0)
    const other = new ProactiveService({ ...w.deps, sessions: { resolve: async () => ({ sessionId: 'sess-other' }) } })
    const out = await other.run('qq-private|default', { manual: true })
    assert.equal(out.ok, false)
    assert.equal(out.code, 'missing')
    assert.equal(w.calls.generate.length, 0)
    assert.deepEqual(w.calls.release, ['qq-private'])
  } finally { w.cleanup() }
})

test('手动立即唤醒：跳过间隔 / 免打扰 / 上限，但不占自动额度；60 秒内刚说过话则让路', async () => {
  const w = makeWorld({ cfg: { dailyLimit: 1 }, state: { unanswered: 9, used: 5, day: dayKeyOf(T0) } })
  try {
    const night = new Date(2026, 11, 13, 23, 30).getTime()
    // 没人说话也能手动：间隔 / 免打扰 / 未回复与每日上限一律跳过
    w.setNow(night)
    const out = await w.service.run('qq-private|default', { manual: true })
    assert.equal(out.ok, true, out.message)
    assert.equal(w.calls.deliver.length, 1)
    const st = w.store.get().proactive['qq-private|default']
    assert.equal(st.unanswered, 9, '手动不加未回复')
    assert.equal(st.used, 5, '手动不耗每日额度')
    // 刚说过话（60 秒内）→ 让路
    w.speak('sess-priv', night + 10 * MIN)
    assert.equal(w.store.get().proactive['qq-private|default'].unanswered, 0, '有人说话 → 清零')
    const soon = await w.service.run('qq-private|default', { manual: true })
    assert.equal(soon.ok, false)
    assert.match(soon.message, /60 秒/)
    assert.equal(w.calls.deliver.length, 1)
    w.setNow(night + 10 * MIN + 61_000)
    assert.equal((await w.service.run('qq-private|default', { manual: true })).ok, true)
    assert.ok(w.store.get().audit.some((a) => a.action === 'proactive.run' && /手动/.test(a.detail ?? '')), '手动留痕')
  } finally { w.cleanup() }
})

test('勾选与取消：只接受可选对话；非主人私聊 / 直播 / 未知键显式拒绝', () => {
  const w = makeWorld()
  try {
    assert.equal(w.service.setTarget('pet-ai|default', true).ok, true)
    assert.equal(w.store.get().proactive['pet-ai|default'].enabled, true)
    const dm = w.service.setTarget('dm:42|default', true)
    assert.equal(dm.ok, false)
    assert.match(dm.error, /非主人的私聊/)
    const live = w.service.setTarget('live:1000:p0|default', true)
    assert.equal(live.ok, false)
    assert.match(live.error, /直播/)
    assert.equal(w.service.setTarget('nope|default', true).ok, false, '未知键')
    assert.equal(w.service.setTarget('qq-private|zzz', true).ok, false, '档不存在')
    const off = w.service.setTarget('qq-private|default', false)
    assert.equal(off.ok, true)
    assert.equal(w.store.get().proactive['qq-private|default'], undefined, '取消 = 清掉该对话的状态')
  } finally { w.cleanup() }
})

test('入口改绑到别的档后，旧 (入口, 档) 的勾选不再生效', async () => {
  const w = makeWorld()
  try {
    w.speak('sess-priv', T0)
    w.store.mutate((d) => { d.slots.work = { id: 'work', name: '工作', mainCardId: 'card-mingyue', capabilities: {}, createdAt: T0 }; d.bindings['qq-private'] = { slotId: 'work', cardId: 'card-mingyue' } })
    w.setNow(T0 + 60 * MIN)
    await w.service.tick()
    assert.equal(w.calls.generate.length, 0)
    const out = await w.service.run('qq-private|default')
    assert.equal(out.code, 'missing')
  } finally { w.cleanup() }
})

test('清单：每个 (入口, 档) 对话一行，带投递方式与不可选原因；能勾的排前面、不能主动的沉底', () => {
  const w = makeWorld()
  try {
    const list = w.service.listConversations()
    const byKey = Object.fromEntries(list.map((row) => [row.key, row]))
    assert.equal(list.length, 6)
    assert.deepEqual(list.map((row) => row.selectable), [true, true, true, true, false, false])
    assert.equal(byKey['pet-ai|default'].delivery, 'pet')
    assert.equal(byKey['pet-ai|default'].selectable, true)
    assert.equal(byKey['pet-ai|default'].entryLabel, '桌宠·对话')
    assert.equal(byKey['qq-private|default'].enabled, true)
    assert.equal(byKey['qq-group:999999|default'].delivery, 'qq')
    assert.equal(byKey['dm:42|default'].selectable, false)
    assert.match(byKey['dm:42|default'].deliveryReason, /非主人的私聊/)
    assert.equal(byKey['live:1000:p0|default'].selectable, false)
    assert.match(byKey['live:1000:p0|default'].deliveryReason, /直播/)
    assert.equal(byKey['pet-ai|default'].slotName, 'default')
    assert.equal(byKey['pet-ai|default'].sessionId, 'sess-pet')
    assert.match(w.service.statusText('qq-private|default'), /已开启/)
    assert.match(w.service.statusText('pet-ai|default'), /未开启/)
  } finally { w.cleanup() }
})

test('指令行不算「有人说话」；重启后从档内对话日志补出上次说话时间', async () => {
  const w = makeWorld()
  try {
    // 旧进程：主人说过话，行已落档内日志
    w.deps.conversations.record('default', { at: T0, sessionId: 'sess-priv', entry: 'qq-private', role: 'user', text: '在吗', seq: 1 })
    // 指令行（requestId 前缀）不算活动
    w.service.onSessionEvent('sess-priv', userEvent(T0 + 1000, '【主动唤醒】', `${PROACTIVE_REQUEST_PREFIX}x`))
    // 新进程（重启）：内存里的活动时间没了
    const fresh = new ProactiveService(w.deps)
    w.setNow(T0 + 59 * MIN); await fresh.tick()
    assert.equal(w.calls.generate.length, 0)
    w.setNow(T0 + 60 * MIN); await fresh.tick()
    assert.equal(w.calls.generate.length, 1, '从档内日志补出 10:00 那句 → 11:00 到期')
  } finally { w.cleanup() }
})

test('同一条对话不并发；tick 等全部到期对话跑完才返回', async () => {
  const w = makeWorld()
  try {
    w.store.mutate((d) => { d.proactive['qq-group:999999|default'] = baseProactive() })
    w.speak('sess-priv', T0)
    w.speak('sess-group', T0)
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const original = w.deps.generate
    w.deps.generate = async (...args) => { await gate; return original(...args) }
    w.setNow(T0 + 60 * MIN)
    const ticking = w.service.tick()
    const second = await w.service.run('qq-private|default')
    assert.equal(second.code, 'busy', '进行中不并发')
    let settled = false
    void ticking.then(() => { settled = true })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(settled, false, 'tick 等生成')
    release()
    await ticking
    assert.equal(w.calls.generate.length, 2, '两条对话各一次')
  } finally { w.cleanup() }
})

/* ── 指令行不记成「主人说的话」 ─────────────────────────────────────────── */

test('档内对话日志：监听带 skip 时指令行不落盘，她的回复照常落', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-proactive-'))
  try {
    const log = new ConversationLog(join(dir, 'c'))
    const handlers = []
    const ctx = { on: (_event, cb) => { handlers.push(cb); return () => {} } }
    bindConversationLog(ctx, {
      log, resolve: () => ({ slotId: 'default', entry: 'pet-ai' }), enabled: () => true, logWarn: () => {},
      skip: (event) => isProactiveEvent(event),
    })
    handlers[0]({ id: 'sess-pet' }, { type: 'user/message', seq: 7, time: T0, data: { content: [{ type: 'text', text: '【主动唤醒】…' }], source: { kind: 'user', rpcId: `${PROACTIVE_REQUEST_PREFIX}a` } } })
    handlers[0]({ id: 'sess-pet' }, { type: 'user/message', seq: 8, time: T0, data: { content: [{ type: 'text', text: '主人自己的话' }], source: { kind: 'user', rpcId: 'pet-abc' } } })
    handlers[0]({ id: 'sess-pet' }, { type: 'assistant/message', seq: 9, time: T0, data: { message: { content: [{ type: 'text', text: '她主动说的' }] } } })
    assert.deepEqual(log.recent('default', 10).map((r) => [r.role, r.text]), [['user', '主人自己的话'], ['assistant', '她主动说的']])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('蒸馏喂料与自动触发条数：指令行既不当主人台词、也不计数', async () => {
  const w = makeWorld()
  try {
    const events = [
      { type: 'user/message', seq: 1, time: T0 - 86_400_000, data: { content: [{ type: 'text', text: '主人说过的话' }], source: { kind: 'user', rpcId: 'pet-abc' } } },
      { type: 'assistant/message', seq: 2, time: T0 - 86_400_000, data: { message: { content: [{ type: 'text', text: '她主动说的' }] } } },
      { type: 'user/message', seq: 3, time: T0 - 86_400_000, data: { content: [{ type: 'text', text: '【主动唤醒】…' }], source: { kind: 'user', rpcId: `${PROACTIVE_REQUEST_PREFIX}a` } } },
    ]
    const deps = {
      store: w.store,
      sessionQuery: { readSurface: async (id) => (id === 'sess-priv' ? { events } : { events: [] }) },
      log: () => {},
    }
    const feed = await collectFeed(deps, 'default', {}, T0)
    assert.deepEqual(feed.rows.map((r) => [r.row.role, r.row.text]), [
      ['user', '主人说过的话'],
      ['assistant', '她主动说的'],
    ])
    assert.equal(await countPendingOwnerRows(deps, 'default', {}, T0), 2, '指令行不计数')
  } finally { w.cleanup() }
})

/* ── 管理 op ──────────────────────────────────────────────────────────────── */

test('admin/proactive：set-target 与 run（run 等结果并带出状态）', async () => {
  const w = makeWorld()
  try {
    const deps = { proactive: w.service }
    assert.equal((await handleAdminProactive(deps, { op: 'set-target', key: 'pet-ai|default', enabled: true })).ok, true)
    assert.equal(w.store.get().proactive['pet-ai|default'].enabled, true)
    assert.equal((await handleAdminProactive(deps, { op: 'set-target', key: 'pet-ai|default', enabled: 'yes' })).status, 400, 'enabled 必须是布尔')
    assert.equal((await handleAdminProactive(deps, { op: 'set-target', enabled: true })).status, 400, '缺 key')
    assert.equal((await handleAdminProactive(deps, { op: 'nope' })).status, 400)
    assert.equal((await handleAdminProactive({}, { op: 'run', key: 'pet-ai|default' })).ok, false, '服务缺席显式报错')
    w.setNow(T0 + 60 * MIN)
    const run = await handleAdminProactive(deps, { op: 'run', key: 'pet-ai|default' })
    assert.equal(run.ok, true, run.error)
    assert.equal(w.calls.generate.length, 1)
    assert.match(run.note ?? '', /桌宠/)
  } finally { w.cleanup() }
})

test('常量：60 秒一跳、待取件 30 分钟过期', () => {
  assert.equal(PROACTIVE_TICK_MS, 60_000)
  assert.equal(PROACTIVE_OUTBOX_TTL_MS, 30 * 60_000)
})

test('状态命令把运行时门槛说出来（QQ 上「立即」是先回执后后台跑，失败不能静默）', () => {
  const w = makeWorld()
  try {
    w.setNow(T0)
    w.speak('sess-priv', T0)
    assert.match(w.service.statusText('qq-private|default'), /现在发了也不出去：这条对话 60 秒内还有新消息/)
    w.setNow(T0 + MIN)
    const original = w.deps.qq
    w.deps.qq = () => undefined
    assert.match(w.service.statusText('qq-private|default'), /现在发了也不出去：QQ 通道未运行/)
    w.deps.qq = () => ({ capability: () => ({ ok: false, reason: '还不知道主动私聊发给谁' }), deliver: async () => {} })
    assert.match(w.service.statusText('qq-private|default'), /现在发了也不出去：还不知道主动私聊发给谁/)
    w.deps.qq = original
    assert.match(w.service.statusText('qq-private|default'), /现在发了也不出去：还没到间隔/, '门槛都过了 = 说自动触发的时间条件')
    // 桌宠对话：桌宠离线
    w.store.mutate((d) => { d.proactive['pet-ai|default'] = baseProactive() })
    w.petOnline = false
    assert.match(w.service.statusText('pet-ai|default'), /现在发了也不出去：桌宠不在线/)
  } finally { w.cleanup() }
})

/* ── 命令 / 清单 / 清理 / 接线 ──────────────────────────────────────────── */

function commandDeps(w, extra = {}) {
  return {
    slots: new SlotManager(w.store, { now: () => w.now, audit: () => w.store.audit }),
    memory: new MemoryStore(join(w.dir, 'mem')),
    store: w.store,
    toolWhitelist: () => [],
    channelDefaults: () => ({}),
    entryOfSession: () => 'pet-ai',
    proactive: w.service,
    ...extra,
  }
}

test('命令 /pet 主动唤醒：三种写法都认；开 / 关 / 状态同步回，立即 = 先回执后后台跑', async () => {
  const w = makeWorld()
  try {
    assert.equal(routePetInput('主动唤醒 开').kind, 'proactive')
    assert.equal(matchPetCommandText('/pet 主动唤醒 立即'), '主动唤醒 立即')
    assert.equal(matchPetCommandText('/主动唤醒 状态'), '主动唤醒 状态')
    assert.equal(matchPetCommandText('/pet-proactive 状态'), 'proactive 状态')
    const deps = commandDeps(w)
    const on = runPetCommand(deps, { entry: 'pet-ai' }, '主动唤醒 开')
    assert.equal(on.kind, 'success')
    assert.match(on.text, /已开启/)
    assert.equal(w.store.get().proactive['pet-ai|default'].enabled, true)
    assert.match(runPetCommand(deps, { entry: 'pet-ai' }, '主动唤醒 状态').text, /已开启/)
    assert.equal(runPetCommand(deps, { entry: 'pet-ai' }, '主动唤醒 关').kind, 'success')
    assert.equal(w.store.get().proactive['pet-ai|default'], undefined)
    // 非主人私聊 / 直播入口：显式拒绝
    const dm = runPetCommand(deps, { entry: 'dm:42' }, '主动唤醒 开')
    assert.equal(dm.kind, 'error')
    assert.match(dm.text, /非主人的私聊/)
    // 立即：命令层同步回执，后台跑完后经 notify 回结果
    const notes = []
    const now = runPetCommand(deps, { entry: 'pet-ai', notify: (n) => notes.push(n) }, '主动唤醒 立即')
    assert.equal(now.kind, 'success')
    assert.match(now.text, /已发起/)
    for (let i = 0; i < 50 && notes.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(notes.length, 1)
    assert.match(notes[0], /已发出/)
    assert.equal(w.calls.generate.length, 1)
    assert.equal(w.store.get().proactive['pet-ai|default'].enabled, false, '手动一次不等于勾选（刚才已经关掉了）')
    assert.equal(runPetCommand(deps, { entry: 'pet-ai' }, '主动唤醒 随便').text, '/pet 主动唤醒 [开|关|立即|状态]')
    const gone = runPetCommand({ ...deps, proactive: undefined }, { entry: 'pet-ai' }, '主动唤醒 状态')
    assert.equal(gone.kind, 'error')
    assert.match(gone.text, /主动唤醒服务不可用/)
  } finally { w.cleanup() }
})

test('overview.proactive.conversations：服务在 = 清单；服务缺席 = 空清单（设置页不至于报错）', () => {
  const w = makeWorld()
  try {
    const withService = buildOverview({}, { store: w.store, proactive: w.service })
    assert.equal(withService.proactive.conversations.length, 6)
    assert.equal(withService.proactive.defaultPrompt, DEFAULT_PROACTIVE_PROMPT, '内置指令原文给设置页「填入默认指令」用')
    assert.deepEqual(buildOverview({}, { store: w.store }).proactive.conversations, [])
  } finally { w.cleanup() }
})

test('重置入口会话 / 删档：对应对话的主动唤醒状态一并清掉', () => {
  const w = makeWorld()
  try {
    const slots = new SlotManager(w.store, { now: () => w.now, audit: () => w.store.audit })
    assert.equal(slots.forgetSession('qq-private', 'abc', 'abc').ok, true)
    assert.equal(w.store.get().proactive['qq-private|default'], undefined)
    w.store.mutate((d) => { d.proactive['pet-ai|default'] = baseProactive() })
    assert.equal(slots.deleteSlot('default', 'abc', 'abc').ok, true)
    assert.deepEqual(w.store.get().proactive, {})
  } finally { w.cleanup() }
})

test('接线护栏：core 挂了 tick / 会话监听 / 档内日志 skip / QQ 发送面；api 挂了取件、管理、历史过滤', () => {
  const read = (name) => readFileSync(new URL(`../package/src/${name}`, import.meta.url), 'utf8')
  const core = read('core.ts')
  assert.match(core, /setInterval\(proactiveTick, PROACTIVE_TICK_MS\)/, '60 秒一跳')
  assert.match(core, /bindProactive\(ctx, proactive,/, '会话事件接进服务')
  assert.match(core, /skip: \(event\) => isProactiveEvent\(event\)/, '档内对话日志跳过指令行')
  assert.match(core, /deliver: \(entry, text\) => qq\.sendProactive\(entry, text\)/, 'QQ 走主动发送面（不带 msg_id）')
  assert.match(core, /acquire: \(entry\) => qq\.proactiveAcquire\(entry\)/, '先占忙线窗')
  assert.match(core, /chatModelOf: \(entry\) => \{[\s\S]{0,320}?modelForPrompt\(\{/, '与发消息同口径落模型')
  const api = read('api.ts')
  assert.match(api, /paginateMessages\(filterProactiveEvents\(/, '聊天窗历史滤掉指令行')
  assert.match(api, /normalized === '\/pet\/v1\/proactive\/claim'/, '桌宠取件路由')
  assert.match(api, /normalized === '\/pet\/v1\/admin\/proactive'/, '管理路由')
  assert.match(api, /conversations: deps\.proactive\?\.listConversations\(\) \?\? \[\]/, 'overview 带清单')
  const distill = read('distill.ts')
  assert.equal((distill.match(/if \(isProactiveEvent\(event\)\) continue/g) ?? []).length, 2, '蒸馏喂料与条数都跳过指令行')
  const qq = read('qq.ts')
  assert.match(qq, /await this\.sendByOutputMode\(\s*entry, found\.target,/, '主动消息走与聊天回复同一条输出模式路径（R26 追加）')
  assert.match(qq, /if \(msg\.isGroup\) this\.core\.proactive\?\.noteActivity\(entry, Date\.now\(\)\)/, '群里任何消息都通知主动唤醒（R26 追加）')
})

/* ── R26 追加：跟随渠道的输出设置 / 群里的普通聊天也算有人说话 ────────────── */

test('R26 追加：QQ 行是语音模式而语音没发出去 → 文本已补发，结果里把原因说出来（降级不静默）', async () => {
  const w = makeWorld()
  try {
    w.deps.qq().deliver = async () => ({ voiceError: 'TTS 余额不足' })
    w.speak('sess-priv', T0)
    w.setNow(T0 + 60 * MIN)
    const out = await w.service.run('qq-private|default')
    assert.equal(out.ok, true)
    assert.match(out.message, /语音没发出去，按输出模式改为文本/)
    assert.match(out.message, /TTS 余额不足/)
    assert.equal(out.text, '主动说的一句话')
    assert.equal(w.store.get().proactive['qq-private|default'].lastStatus, 'sent')
    assert.match(w.service.statusText('qq-private|default'), /按 QQ 行的输出模式发文本 \/ 语音/, '状态文案说明发出方式跟随 QQ 输出模式')
  } finally { w.cleanup() }
})

test('R26 追加：群里没 @ 她的普通聊天也算「有人在说话」——推后下次最早、60 秒内不插话，但不动「连续没人回」', async () => {
  const w = makeWorld()
  try {
    w.service.setTarget('qq-group:999999|default', true)
    w.speak('sess-group', T0)                                             // 10:00 有人 @ 她
    w.setNow(T0 + 60 * MIN); await w.service.tick()                       // 11:00 到点 → 她主动一句
    assert.equal(w.calls.deliver.at(-1).entry, 'qq-group:999999')
    assert.equal(w.store.get().proactive['qq-group:999999|default'].unanswered, 1)
    assert.equal(w.service.nextAtOf('qq-group:999999|default'), T0 + 120 * MIN, '主动之后从主动那一刻起算')

    w.setNow(T0 + 70 * MIN)
    w.service.noteActivity('qq-group:999999', T0 + 70 * MIN)              // 11:10 群里有人普通聊天（没 @ 她）
    assert.equal(w.service.nextAtOf('qq-group:999999|default'), T0 + 130 * MIN, '从最近一次有人说话起算')
    assert.equal(w.store.get().proactive['qq-group:999999|default'].unanswered, 1, '不动「连续没人回」——大家自顾自聊不算回了她')

    w.setNow(T0 + 70 * MIN + 30_000)
    const blocked = await w.service.run('qq-group:999999|default', { manual: true })
    assert.equal(blocked.ok, false, '30 秒前还有人在说话：手动「立即」也不插话')
    assert.match(blocked.message, /秒内还有新消息/)

    w.service.noteActivity('qq-private', T0 + 125 * MIN)                  // 别的入口有人说话，与这条对话无关
    assert.equal(w.service.nextAtOf('qq-group:999999|default'), T0 + 130 * MIN)

    w.setNow(T0 + 130 * MIN); await w.service.tick()                      // 安静满一个间隔 → 又到点了
    assert.equal(w.calls.deliver.filter((c) => c.entry === 'qq-group:999999').length, 2)
    assert.equal(w.calls.generate.filter((c) => c.sessionId === 'sess-group')[1].prompt.includes('是 1 小时之前'), true, '指令里的「多久没人说话」从群普通聊天那一刻算')
  } finally { w.cleanup() }
})
