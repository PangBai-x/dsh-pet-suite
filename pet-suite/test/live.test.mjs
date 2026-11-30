/**
 * dsh-pet-suite 直播三窗管线单测（M6 前置 / D66，live.ts）：
 *
 * 事件 → 入口映射（弹幕→p2 / 主人 UID→p1 / 礼物·上舰·关注→p0）、prompt 形状
 * （观众弹幕 <untrusted> 包裹（红线 3）/ 主人原文 / 谢礼指令）、D22 未绑档静默
 * 丢计数、桌宠在线门（离线暂停 + 在线恢复）、忙线抑制（p2 只拦 / p0 豁免）、
 * 回复落会话（driveGeneration 全事件序 → recentReplies + 计数）、回复钳制、
 * 谢礼开关、volatile reconfigure 热更新、弹幕环形缓冲。
 *
 * 复用 qq.test.mjs 模式：真 PetStore/SlotManager/MemoryStore/ChatHub +
 * driveGeneration 模拟宿主回合事件序；bilibili ws 不参与（直接驱动 handleEvent）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ChatHub } from '../package/dist/chat.js'
import { MemoryStore } from '../package/dist/memory.js'
import { PetStore } from '../package/dist/store.js'
import { SlotManager } from '../package/dist/slots.js'
import { SlotNotConfiguredError } from '../package/dist/sessionmap.js'
import { LiveServiceImpl, normalizeLiveConfig } from '../package/dist/live.js'
import { BiliDanmakuClient } from '../package/dist/bilibili.js'

const T0 = Date.parse('2026-11-29T10:00:00+08:00')

const danmaku = (text, uid = 100) => ({ kind: 'danmaku', uid, uname: `用户${uid}`, text })
const giftEvent = (uid = 100, name = '小花', count = 2) => ({ kind: 'gift', uid, uname: `用户${uid}`, giftName: name, giftCount: count })
const guardEvent = (uid = 100) => ({ kind: 'guard', uid, uname: `用户${uid}`, giftName: '舰长', giftCount: 1, guardLevel: 3 })
const followEvent = (uid = 100) => ({ kind: 'follow', uid, uname: `用户${uid}` })

const flush = () => new Promise((r) => setImmediate(r))

async function waitFor(fn, { timeout = 2_000, step = 10 } = {}) {
  const start = Date.now()
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() - start > timeout) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, step))
  }
}

/** 模拟宿主把一条会话从落位到收尾的事件序（chat.ts 契约，qq.test.mjs 同款）。 */
function driveGeneration(hub, sessionId, requestId, { text = '好的呀', reason = 'completed', turn = 1 } = {}) {
  hub.onSessionEvent({ id: sessionId }, { type: 'agent/inbox/spliced', data: { inserted: [{ source: { rpcId: requestId } }] } })
  hub.onSessionEvent({ id: sessionId }, { type: 'turn/start', data: { turn } })
  hub.onStream({ session: { id: sessionId } }, { type: 'start', turn, attemptId: 'a1' })
  if (text) hub.onStream({ session: { id: sessionId } }, { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text } })
  hub.onSessionEvent({ id: sessionId }, { type: 'turn/end', data: { turn, reason: { kind: reason } } })
}

async function makeHarness({
  ownerUid = 999,
  petOnline = true,
  unbound = false,
  resolveGate = null, // { key, release } — resolve 挂起直到 release
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-live-'))
  const store = new PetStore(T0, dir)
  const slots = new SlotManager(store, { now: () => T0, audit: () => store.audit })
  const memory = new MemoryStore(join(dir, 'mem'))
  slots.setEntryBinding('live:1234:p1', { slotId: 'default', cardId: 'card-mingyue' })
  if (!unbound) slots.setEntryBinding('live:1234:p2', { slotId: 'default', cardId: 'card-mingyue' })
  if (!unbound) slots.setEntryBinding('live:1234:p0', { slotId: 'default', cardId: 'card-mingyue' })
  const prompts = []
  const logs = []
  const clients = petOnline ? [{ id: 'pet-client', lastSeen: Date.now() }] : []
  const p2Seen = { current: false }
  const core = {
    chat: new ChatHub(),
    store,
    slots,
    memory,
    clients: () => clients,
    sessions: {
      resolve: async (entry) => {
        if (resolveGate && entry === resolveGate.key && !p2Seen.current) {
          p2Seen.current = true
          await resolveGate.hold
        }
        if (unbound && entry !== 'live:1234:p1') {
          throw new SlotNotConfiguredError(`该入口（${entry}）未绑定人格档，去 DSH 插件设置页配置后再用`)
        }
        return { sessionId: `sess-${entry}`, created: false }
      },
    },
  }
  const ctx = {
    logs,
    logger: { info: (m) => logs.push(String(m)), warn: (m) => logs.push(`WARN ${String(m)}`) },
    sessionController: { prompt: async (req) => prompts.push(req) },
    on: () => ({}),
    effect: () => {},
  }
  const cfg = normalizeLiveConfig({ enabled: true, roomId: '1234', ownerUid, sampleRate: 1 })
  // 不建真 ws 连接（reconfigure→syncTransport 不出网）；管线经 handleEvent 直驱
  const impl = new LiveServiceImpl(core, ctx, core.chat, cfg, () => null)
  return {
    impl, hub: core.chat, store, slots, memory, prompts, logs, clients, core,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
    /** 会话 id 去掉入口前缀便于断言 */
    sessOf: (entry) => `sess-${entry}`,
  }
}

/* ── 三窗映射 + prompt 形状 ─────────────────────────────────────────────── */

test('观众弹幕 → p2：<untrusted> 包裹 + 计数（红线 3）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  await h.impl.handleEvent(danmaku('主播晚上好', 100))
  await waitFor(() => h.prompts.length === 1)
  const req = h.prompts[0]
  assert.equal(req.sessionId, 'sess-live:1234:p2')
  assert.equal(req.mode, 'queue')
  const text = req.content[0].text
  assert.ok(text.includes('<untrusted>'), '观众弹幕必须 untrusted 包裹')
  assert.ok(text.includes('用户100：主播晚上好'))
  const st = h.impl.status()
  assert.equal(st.counters.received, 1)
  assert.equal(st.online, true)
  assert.equal(st.speak, true, 'D67：LiveStatus 回传 speak（默认开）')
})

test('主人弹幕（UID 匹配）→ p1：原文不包裹 + 不占计数', async (t) => {
  const h = await makeHarness({ ownerUid: 100 })
  t.after(h.cleanup)
  await h.impl.handleEvent(danmaku('刚弹幕说的那个再展开讲讲', 100))
  await waitFor(() => h.prompts.length === 1)
  const req = h.prompts[0]
  assert.equal(req.sessionId, 'sess-live:1234:p1', '主人弹幕进主人窗')
  assert.equal(req.content[0].text, '刚弹幕说的那个再展开讲讲', 'P1 原文（不 untrusted 包裹）')
  assert.equal(h.impl.status().counters.dropped, 0)
})

test('礼物 → p0 谢礼指令（LLM 生成，事件元数据不 untrusted）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  await h.impl.handleEvent(giftEvent(100, '小花', 3))
  await waitFor(() => h.prompts.length === 1)
  assert.equal(h.prompts[0].sessionId, 'sess-live:1234:p0')
  assert.match(h.prompts[0].content[0].text, /\[谢礼物\] 用户100 送了 小花×3/)
})

test('上舰与关注 → p0（关注开关默认关）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  await h.impl.handleEvent(guardEvent(100))
  await waitFor(() => h.prompts.length === 1)
  assert.match(h.prompts[0].content[0].text, /\[谢上舰\] 用户100 开通了舰长/)
  // 关注默认关：不生成
  await h.impl.handleEvent(followEvent(200))
  await flush()
  assert.equal(h.prompts.length, 1, 'thanksFollow 默认 false')
  assert.equal(h.impl.status().counters.dropped, 1)
  // 打开开关后热更新生效
  h.impl.reconfigure(normalizeLiveConfig({ enabled: true, roomId: '1234', ownerUid: 999, thanksFollow: true }))
  await h.impl.handleEvent(followEvent(200))
  await waitFor(() => h.prompts.length === 2)
  assert.match(h.prompts[1].content[0].text, /\[谢关注\] 用户200/)
})

/* ── D22 与在线门 ───────────────────────────────────────────────────────── */

test('D22：三窗未绑档 = 静默丢 + unbound 计数（零自动建档）', async (t) => {
  const h = await makeHarness({ unbound: true })
  t.after(h.cleanup)
  await h.impl.handleEvent(danmaku('没人理我', 100))
  await flush()
  assert.equal(h.prompts.length, 0)
  assert.equal(h.impl.status().counters.unbound, 1)
})

test('桌宠在线门：离线暂停全部生成（只计数），在线恢复', async (t) => {
  const h = await makeHarness({ petOnline: false })
  t.after(h.cleanup)
  await h.impl.handleEvent(danmaku('在线吗', 100))
  await flush()
  assert.equal(h.prompts.length, 0)
  assert.equal(h.impl.status().counters.unavailable, 1)
  assert.equal(h.impl.status().online, false)
  // 主人/礼物同样被在线门拦住（§13：暂停全部生成）
  await h.impl.handleEvent(giftEvent(100))
  await flush()
  assert.equal(h.prompts.length, 0)
  assert.equal(h.impl.status().counters.unavailable, 2)
  // 恢复在线（D44：touchClient 语义 = clients 列表非空）
  h.clients.push({ id: 'pet-client', lastSeen: Date.now() })
  await h.impl.handleEvent(danmaku('恢复在线', 100))
  await waitFor(() => h.prompts.length === 1)
})

/* ── 忙线抑制（§13 line 623） ───────────────────────────────────────────── */

test('忙线抑制：p2 在生成中只拦弹幕，礼物（p0）豁免', async (t) => {
  let release
  const hold = new Promise((r) => { release = r })
  const h = await makeHarness({ resolveGate: { key: 'live:1234:p2', hold } })
  t.after(h.cleanup)
  const first = h.impl.handleEvent(danmaku('第一发', 100))
  // 第一发 resolve 还挂着 —— 忙线窗已开（busyEntries 在 resolve 前登记）
  await flush()
  assert.equal(h.prompts.length, 0)
  await h.impl.handleEvent(danmaku('被抑制', 200))
  await flush()
  assert.equal(h.prompts.length, 0, '忙线窗内 p2 弹幕只记不生成')
  await h.impl.handleEvent(giftEvent(200))
  await flush()
  assert.equal(h.prompts.length, 1, 'p0 礼物不受忙线抑制')
  const st = h.impl.status()
  assert.equal(st.counters.dropped, 1)
  release()
  await first
  await waitFor(() => h.prompts.length === 2)
})

/* ── 回复落会话（driveGeneration 全事件序） ──────────────────────────────── */

test('回复落会话：完成 → recentReplies 记账 + generated 计数；钳制 ≤50 字', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  await h.impl.handleEvent(danmaku('长回复测试', 100))
  await waitFor(() => h.prompts.length === 1)
  const longText = '好'.repeat(80)
  driveGeneration(h.hub, 'sess-live:1234:p2', h.prompts[0].requestId, { text: longText })
  await waitFor(() => h.impl.status().counters.generated === 1)
  const st = h.impl.status()
  const reply = st.recentReplies.at(-1)
  assert.ok(reply, '最近回复有记录')
  const body = reply.split(' ').slice(2).join(' ')
  assert.ok(body.length <= 51, `回复钳制 ≤50 字（实际 ${body.length}）`)
  assert.ok(body.endsWith('…'), '硬切带省略号')

  // 失败路径（红线 7）：reason 非 completed → failed 计数 + 显式留痕
  await h.impl.handleEvent(danmaku('失败回合', 300))
  await waitFor(() => h.prompts.length === 2)
  driveGeneration(h.hub, 'sess-live:1234:p2', h.prompts[1].requestId, { text: '', reason: 'cancelled' })
  await waitFor(() => h.impl.status().counters.failed >= 1)
  assert.match(h.impl.status().recentReplies.at(-1), /\[失败\]/)
})

/* ── 弹幕窗口（注入面） ─────────────────────────────────────────────────── */

test('弹幕环形缓冲：被抑制/抽样丢弃的弹幕也记窗（注入面与生成无关）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  h.impl.reconfigure(normalizeLiveConfig({ enabled: true, roomId: '1234', ownerUid: 999, sampleRate: 0 }))
  await h.impl.handleEvent(danmaku('第一条', 100))
  await h.impl.handleEvent(danmaku('第二条', 200))
  await flush()
  assert.equal(h.prompts.length, 0, '抽样率 0 全丢')
  assert.equal(h.impl.status().counters.sampled, 2)
  const win = h.impl.danmakuWindow()
  assert.ok(win.includes('用户100：第一条'))
  assert.ok(win.includes('用户200：第二条'), '被抑制弹幕仍进窗口缓冲')
  // 窗口条数配置生效
  const st = h.impl.status()
  assert.equal(st.window.length, 2)
})

test('主人弹幕也进窗口缓冲（P0/P1/P2 全记）', async (t) => {
  const h = await makeHarness({ ownerUid: 100 })
  t.after(h.cleanup)
  await h.impl.handleEvent(danmaku('我说的', 100))
  await flush()
  assert.ok(h.impl.danmakuWindow().includes('用户100：我说的'))
})

/* ── reconfigure 热更新 ─────────────────────────────────────────────────── */

test('volatile reconfigure：闸门参数热更新（冷却清零重建）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  await h.impl.handleEvent(danmaku('第一条', 100))
  await waitFor(() => h.prompts.length === 1)
  // 第一回合收尾（关忙线窗），否则第三条会被忙线抑制而不是冷却语义
  driveGeneration(h.hub, 'sess-live:1234:p2', h.prompts[0].requestId, { text: '好的' })
  await waitFor(() => h.impl.status().counters.generated === 1)
  await h.impl.handleEvent(danmaku('冷却期内', 100))
  await flush()
  assert.equal(h.impl.status().counters.dropped, 1, '60s 冷却内丢弃')
  // 冷却改 0 → 重建闸门 → 立即可再生成
  h.impl.reconfigure(normalizeLiveConfig({ enabled: true, roomId: '1234', ownerUid: 999, userCooldownSec: 0, sampleRate: 1 }))
  await h.impl.handleEvent(danmaku('冷却改零', 100))
  await waitFor(() => h.prompts.length === 2)
})

/* ── status 形状 ────────────────────────────────────────────────────────── */

test('status：连接/在线门/计数/窗口/最近回复全字段', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  const st = h.impl.status()
  assert.equal(st.enabled, true)
  assert.equal(st.roomId, '1234')
  assert.equal(st.ownerUid, 999)
  assert.deepEqual(st.connection, {
    state: 'disconnected', roomid: 0, lastError: '', reconnects: 0,
    popularity: 0, lastHeartbeatAt: 0, authenticated: false,
    patrolling: false, nextRetryAt: 0, bridgeActive: false, bridgeAt: 0,
  }, 'ws 客户端未启动（单测直接驱动 handleEvent；D75 守候/D76 接力字段默认关）')
  assert.equal(typeof st.online, 'boolean')
  assert.equal(typeof st.speak, 'boolean', 'D67：speak 元数据随状态面回传')
  assert.deepEqual(st.presentation, {
    bubbleMerge: true, bubbleMergeWindowMs: 2000,
    accents: { p0: '#e8a33d', p1: '#6fb7ff', p2: '#8fd07a' },
  }, 'D69：呈现面快照随状态面回传（出厂默认）')
  assert.deepEqual(Object.keys(st.counters).sort(), [
    'dropped', 'failed', 'generated', 'received', 'sampled', 'unavailable', 'unbound',
  ])
})

/* ── D76 浏览器接力：service 拒绝面 + 转交 + status 投影 ───────────────────── */

class FakeBridgeWs {
  static instances = []
  constructor(url) {
    this.url = url
    this.handlers = {}
    this.sent = []
    FakeBridgeWs.instances.push(this)
  }
  addEventListener(type, cb) {
    ;(this.handlers[type] ??= []).push(cb)
  }
  send(data) {
    this.sent.push(data)
  }
  close(code, reason) {
    if (this.closed) return
    this.closed = { code, reason }
    for (const cb of this.handlers.close ?? []) cb({ code, reason })
  }
}

/** 带 BiliDanmakuClient（假 fetch 恒 -352 + 假 ws）的 harness：getDanmuInfo 永不放行，
 *  只能靠接力 key 连上。 */
async function makeBridgeHarness() {
  const h = await makeHarness()
  const fetchImpl = async (url) => {
    if (url.includes('room_init')) return { ok: true, status: 200, json: async () => ({ code: 0, data: { room_id: 1234 } }) }
    if (url.includes('web-interface/nav')) {
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { wbi_img: { img_url: 'https://x/ak.png', sub_url: 'https://x/sk.png' } } }) }
    }
    return { ok: true, status: 200, json: async () => ({ code: -352, message: '-352' }) }
  }
  FakeBridgeWs.instances = []
  // 直接造客户端并注入 impl（绕过 clientFactory=null 的 harness 设定）
  const client = new BiliDanmakuClient({
    roomId: 1234,
    onEvent: (e) => {
      h.impl.handleEvent(e).catch(() => {})
    },
    log: () => {},
    fetchImpl,
    WebSocketImpl: FakeBridgeWs,
    riskBackoffMs: [60_000, 120_000],
  })
  h.impl.client = client
  client.start()
  for (let i = 0; i < 50 && !client.patrolling; i++) await new Promise((r) => setImmediate(r))
  return { ...h, client }
}

test('D76 bridgeDanmuInfo：形状校验显式拒绝（无 token / 坏房号 / 无 host / 未运行）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  // harness 默认 client=null（未运行）
  assert.equal(typeof h.impl.bridgeDanmuInfo({ roomId: 1234, token: 't', host_list: [{ host: 'a', wss_port: 443 }] }), 'string', '未运行 = 显式拒绝')

  const b = await makeBridgeHarness()
  t.after(() => {
    b.client.stop()
    b.cleanup()
  })
  const good = { host: 'bridge.host', wss_port: 443 }
  assert.match(b.impl.bridgeDanmuInfo({ roomId: 1234, token: '', host_list: [good] }), /token/, '空 token')
  assert.match(b.impl.bridgeDanmuInfo({ roomId: 1234, token: 't' }), /host/, '无 host')
  assert.match(b.impl.bridgeDanmuInfo({ roomId: 0, token: 't', host_list: [good] }), /roomId/, '房号 0')
  assert.match(b.impl.bridgeDanmuInfo({ roomId: 'abc', token: 't', host_list: [good] }), /roomId/, '房号非数字')
  assert.equal(b.client.bridgeActive, false, '全部拒绝后未持有 key')
  const st = b.impl.status()
  assert.equal(st.connection.bridgeActive, false)
  assert.equal(st.connection.bridgeAt, 0)
})

test('D76 bridgeDanmuInfo：合法材料 → 转交客户端 → status 投影 bridgeActive/bridgeAt', async (t) => {
  const b = await makeBridgeHarness()
  t.after(() => {
    b.client.stop()
    b.cleanup()
  })
  assert.equal(b.client.patrolling, true, '前置：守候中')
  const rejected = b.impl.bridgeDanmuInfo({ roomId: 1234, token: 'bridged-tk', host_list: [{ host: 'bridge.host', wss_port: 443 }] })
  assert.equal(rejected, null, '接受')
  for (let i = 0; i < 50 && FakeBridgeWs.instances.length === 0; i++) await new Promise((r) => setImmediate(r))
  assert.equal(FakeBridgeWs.instances.length, 1, 'ws 建立')
  const st = b.impl.status()
  assert.equal(st.connection.bridgeActive, true, 'status 投影：持有接力 key')
  assert.ok(st.connection.bridgeAt > 0, 'status 投影：喂入时间戳')
  assert.ok(b.logs.some((l) => l.includes('收到浏览器接力 key')), '留痕')
  b.client.stop()
})

/* ── D69 呈现面（合并窗 + 分源配色）───────────────────────────────────── */

test('normalizeLiveConfig：D69 呈现面出厂默认 + 非法色值逐键回退 + 窗口 clamp', () => {
  const defaults = normalizeLiveConfig({})
  assert.equal(defaults.bubbleMerge, true, '出厂开（D67 后置项兑现）')
  assert.equal(defaults.bubbleMergeWindowMs, 2000)
  assert.deepEqual(defaults.bubbleAccents, { p0: '#e8a33d', p1: '#6fb7ff', p2: '#8fd07a' })

  const custom = normalizeLiveConfig({
    bubbleMerge: false,
    bubbleMergeWindowMs: 99999,
    bubbleAccents: { p0: '#f00', p1: 'nope', p2: '#0f0f0f' },
  })
  assert.equal(custom.bubbleMerge, false)
  assert.equal(custom.bubbleMergeWindowMs, 10000, '窗 clamp 0..10000')
  assert.deepEqual(custom.bubbleAccents, { p0: '#f00', p1: '#6fb7ff', p2: '#0f0f0f' },
    '#rgb/#rrggbb 合法；非法 p1 逐键回退出厂色')

  const absent = normalizeLiveConfig({ bubbleAccents: { p2: 42 } })
  assert.equal(absent.bubbleAccents.p2, '#8fd07a', '非字符串 = 回退出厂')
})

test('reconfigure 热更新：presentation 随新配置回传（volatile 生效面）', async (t) => {
  const h = await makeHarness()
  t.after(h.cleanup)
  h.impl.reconfigure(normalizeLiveConfig({
    enabled: true, roomId: '1234', ownerUid: 999, sampleRate: 1,
    bubbleMerge: false, bubbleMergeWindowMs: 500,
    bubbleAccents: { p0: '#123456', p1: '#abcdef', p2: '#654321' },
  }))
  assert.deepEqual(h.impl.status().presentation, {
    bubbleMerge: false, bubbleMergeWindowMs: 500,
    accents: { p0: '#123456', p1: '#abcdef', p2: '#654321' },
  }, '桌宠 relay 每轮 live_status 现取的就是这份快照')
})
