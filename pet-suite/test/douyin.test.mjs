/**
 * Douyin live protocol layer tests (2026-12-22): event mapping, client lifecycle,
 * gate with string UIDs, entry labels, dynamic-import guard. No real network.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DouyinDanmakuClient, mapDouyinEvent, mapSdkStatus } from '../package/dist/douyin.js'
import { LiveGate } from '../package/dist/live-gate.js'
import { entryLabel } from '../package/dist/sessionmap.js'
import { personLabel } from '../package/dist/identity.js'
import { ChatHub } from '../package/dist/chat.js'
import { MemoryStore } from '../package/dist/memory.js'
import { SlotManager } from '../package/dist/slots.js'
import { SlotNotConfiguredError } from '../package/dist/sessionmap.js'
import { DouyinLiveServiceImpl, normalizeDouyinLiveConfig } from '../package/dist/douyin-live.js'
import { seededStore } from './fixtures.mjs'

test('mapDouyinEvent: chat, gift combo, follow, fansclub, non-pipeline events', () => {
  assert.deepEqual(
    mapDouyinEvent({ type: 'message', content: ' hello ', user: { id: '1234567890123456789', name: 'A' } }),
    { kind: 'danmaku', uid: '1234567890123456789', uname: 'A', text: 'hello' },
  )
  assert.equal(mapDouyinEvent({ type: 'message', content: '   ', user: { id: '1', name: 'x' } }), null)
  assert.equal(mapDouyinEvent({ type: 'member', user: { id: '1', name: 'x' }, memberCount: 99 }), null)
  assert.equal(mapDouyinEvent({ type: 'like', user: { id: '1', name: 'x' }, count: 2 }), null)
  assert.equal(mapDouyinEvent(null), null)

  const gift = {
    type: 'gift',
    user: { id: '42', name: 'G' },
    gift: { id: '900', name: 'Heart', combo: true },
    comboCount: 5,
    repeatCount: 5,
    groupCount: 3,
    repeatEnd: false,
  }
  assert.equal(mapDouyinEvent(gift), null, 'mid-combo push skipped')
  assert.deepEqual(
    mapDouyinEvent({ ...gift, repeatEnd: true }),
    { kind: 'gift', uid: '42', uname: 'G', giftName: 'Heart', giftCount: 5 },
  )
  assert.deepEqual(
    mapDouyinEvent({ type: 'gift', user: { id: '43', name: 'B' }, gift: { id: '7', combo: false }, repeatCount: 2 }),
    { kind: 'gift', uid: '43', uname: 'B', giftName: '礼物(7)', giftCount: 2 },
  )
  assert.deepEqual(
    mapDouyinEvent({ type: 'follow', user: { id: '44', name: 'C' } }),
    { kind: 'follow', uid: '44', uname: 'C' },
  )
  assert.deepEqual(
    mapDouyinEvent({ type: 'fansclub', action: 'join', user: { id: '45', name: 'D' } }),
    { kind: 'guard', uid: '45', uname: 'D', giftName: '粉丝团', giftCount: 1 },
  )
  assert.equal(
    mapDouyinEvent({ type: 'fansclub', action: 'upgrade', user: { id: '45', name: 'D' } })?.giftName,
    '粉丝团升级',
  )
})

test('mapSdkStatus maps SDK states', () => {
  assert.equal(mapSdkStatus('connected'), 'connected')
  assert.equal(mapSdkStatus('connecting'), 'connecting')
  assert.equal(mapSdkStatus('reconnecting'), 'connecting')
  assert.equal(mapSdkStatus('failed'), 'error')
  assert.equal(mapSdkStatus('stopped'), 'disconnected')
  assert.equal(mapSdkStatus('disposed'), 'disconnected')
  assert.equal(mapSdkStatus(undefined), 'disconnected')
})

function fakeSdkClient() {
  const listeners = new Map()
  const record = { options: null, started: 0, stopped: 0, disposed: 0, unsubs: 0 }
  return {
    record,
    client: {
      on(event, listener) {
        const set = listeners.get(event) ?? new Set()
        set.add(listener)
        listeners.set(event, set)
        return () => { record.unsubs += 1; set.delete(listener) }
      },
      emit(event, value) { for (const fn of [...(listeners.get(event) ?? [])]) fn(value) },
      async start() { record.started += 1 },
      async stop() { record.stopped += 1 },
      async dispose() { record.disposed += 1 },
    },
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

test('DouyinDanmakuClient: lifecycle, reconnects, events, stats, stop', async () => {
  const fake = fakeSdkClient()
  const events = []
  const stats = []
  const logs = []
  const client = new DouyinDanmakuClient({
    roomId: '63938949042',
    onEvent: (e) => events.push(e),
    onStats: (s) => stats.push(s),
    log: (m) => logs.push(m),
    createClientImpl: (options) => { fake.record.options = options; return fake.client },
  })
  client.start()
  assert.equal(client.state, 'connecting')
  await tick()
  assert.equal(fake.record.started, 1)
  assert.equal(fake.record.options.roomId, '63938949042')
  assert.equal('cookie' in fake.record.options, false)
  assert.equal(fake.record.options.reconnect.maxRetries, Number.POSITIVE_INFINITY)

  fake.client.emit('statusChange', { status: 'connected', resolvedRoomId: '7721798703497235235' })
  assert.equal(client.state, 'connected')
  assert.equal(client.resolvedRoomId, '7721798703497235235')

  fake.client.emit('event', { type: 'message', content: 'hi', user: { id: '99', name: 'user' } })
  assert.deepEqual(events, [{ kind: 'danmaku', uid: '99', uname: 'user', text: 'hi' }])
  assert.ok(client.lastEventAt > 0)
  fake.client.emit('event', { type: 'member', memberCount: 3721, user: { id: '1', name: 'x' } })
  assert.equal(client.memberCount, 3721)
  fake.client.emit('event', { type: 'like', total: 50000, user: { id: '1', name: 'x' } })
  assert.equal(client.likeTotal, 50000)
  fake.client.emit('event', { type: 'like', count: 3, user: { id: '1', name: 'x' } })
  assert.equal(client.likeTotal, 50003)
  assert.ok(stats.some((s) => s.memberCount === 3721))

  fake.client.emit('statusChange', { status: 'reconnecting' })
  assert.equal(client.reconnects, 1)
  assert.equal(client.state, 'connecting')
  fake.client.emit('error', new Error('ws closed'))
  assert.match(client.lastError, /ws closed/)
  assert.ok(logs.some((l) => l.includes('ws closed')))

  fake.client.emit('unknownCommand', { status: 'unknown' })
  fake.client.emit('schemaMismatch', { status: 'mismatch' })
  assert.equal(client.ignored, 2)

  client.stop()
  assert.equal(client.state, 'disconnected')
  assert.equal(fake.record.disposed, 1)
  assert.equal(fake.record.unsubs, 5)
  fake.client.emit('event', { type: 'message', content: 'late', user: { id: '99', name: 'user' } })
  assert.equal(events.length, 1)
})

test('DouyinDanmakuClient: cookie sanitized, SDK load failure explicit', async () => {
  const fake = fakeSdkClient()
  const c1 = new DouyinDanmakuClient({
    roomId: '63938949042',
    cookie: ' ttwid=abc; sec_uid=xyz \r\n',
    onEvent: () => {},
    createClientImpl: (options) => { fake.record.options = options; return fake.client },
  })
  c1.start()
  await tick()
  assert.equal(fake.record.options.cookie, 'ttwid=abc; sec_uid=xyz')
  c1.stop()

  const c2 = new DouyinDanmakuClient({
    roomId: '63938949042',
    onEvent: () => {},
    loadSdk: async () => { throw new Error('无法加载抖音直播 SDK（@elysionjs/dylive-ws）：boom') },
  })
  c2.start()
  await tick()
  assert.equal(c2.state, 'error')
  assert.match(c2.lastError, /无法加载抖音直播 SDK/)
})

test('entryLabel and identity for douyin entries', () => {
  assert.equal(entryLabel('live:1234:p0'), 'b站-礼物')
  assert.equal(entryLabel('live:1234:p2'), 'b站-弹幕')
  assert.equal(entryLabel('live:dy-777:p0'), '抖音-礼物')
  assert.equal(entryLabel('live:dy-777:p1'), '抖音-主人')
  assert.equal(entryLabel('live:dy-777:p2'), '抖音-弹幕')
  assert.equal(personLabel('douyin', '1234567890123456789', '甲'), '甲[UID:1234567890123456789]')
  assert.equal(personLabel('douyin', null, '路人'), '路人')
})

test('LiveGate supports string UIDs and anonymous ids', () => {
  let now = 1000
  const gate = new LiveGate({ sampleRate: 1, userCooldownSec: 60, sensitiveWords: [] }, () => now, () => 0)
  const a = { kind: 'danmaku', uid: '7000000000000000001', text: 'hi' }
  assert.equal(gate.decide(a, 'danmaku', false).reply, true)
  gate.commit(a, 'danmaku')
  now += 10_000
  const again = gate.decide(a, 'danmaku', false)
  assert.equal(again.reply, false)
  assert.equal(again.reason, 'cooldown')
  assert.equal(gate.decide({ ...a, uid: '7000000000000000002' }, 'danmaku', false).reply, true)
  gate.commit({ kind: 'danmaku', uid: '', text: 'x' }, 'danmaku')
  assert.equal(gate.snapshot().users, 1)
  assert.equal(gate.decide({ ...a, uid: '1' }, 'owner', false).reply, true)
})

test('source guard: douyin SDK only loaded via dynamic import', () => {
  const src = readFileSync(fileURLToPath(new URL('../package/src/douyin.ts', import.meta.url)), 'utf8')
  const dist = readFileSync(fileURLToPath(new URL('../package/dist/douyin.js', import.meta.url)), 'utf8')
  for (const text of [src, dist]) {
    assert.doesNotMatch(text, /^\s*import\s+[^t][^;]*from\s*['"]@elysionjs\/dylive-ws['"]/m)
  }
  assert.match(src, /await\s+import\('@elysionjs\/dylive-ws'\)/)
})
// part 1
const T0 = Date.parse('2026-12-22T10:00:00+08:00')
const ROOM = '63938949042'
const dyDanmaku = (text, uid = '7000000000000000100') => ({ kind: 'danmaku', uid, uname: 'user' + uid.slice(-3), text })
const dyGift = (uid = '7000000000000000100', name = 'heart', count = 2) => ({ kind: 'gift', uid, uname: 'user' + uid.slice(-3), giftName: name, giftCount: count })
const dyGuard = (uid = '7000000000000000100') => ({ kind: 'guard', uid, uname: 'user' + uid.slice(-3), giftName: 'fansclub', giftCount: 1 })
const dyFollow = (uid = '7000000000000000100') => ({ kind: 'follow', uid, uname: 'user' + uid.slice(-3) })
const flush = () => new Promise((r) => setImmediate(r))

async function waitFor(fn, { timeout = 2000, step = 10 } = {}) {
  const start = Date.now()
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() - start > timeout) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, step))
  }
}

function driveGeneration(hub, sessionId, requestId, { text = 'ok', reason = 'completed', turn = 1 } = {}) {
  hub.onSessionEvent({ id: sessionId }, { type: 'agent/inbox/spliced', data: { inserted: [{ source: { rpcId: requestId } }] } })
  hub.onSessionEvent({ id: sessionId }, { type: 'turn/start', data: { turn } })
  hub.onStream({ session: { id: sessionId } }, { type: 'start', turn, attemptId: 'a1' })
  if (text) hub.onStream({ session: { id: sessionId } }, { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text } })
  hub.onSessionEvent({ id: sessionId }, { type: 'turn/end', data: { turn, reason: { kind: reason } } })
}

async function makeDouyinHarness({ ownerUid = '7000000000000000999', petOnline = true, unbound = false, eventPairs = null, cfgOverrides = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-douyin-'))
  const store = seededStore(T0, dir)
  const slots = new SlotManager(store, { now: () => T0, audit: () => store.audit })
  const memory = new MemoryStore(join(dir, 'mem'))
  slots.setEntryBinding(`live:dy-${ROOM}:p1`, { slotId: 'default', cardId: 'card-mingyue' })
  if (!unbound) {
    slots.setEntryBinding(`live:dy-${ROOM}:p2`, { slotId: 'default', cardId: 'card-mingyue' })
    slots.setEntryBinding(`live:dy-${ROOM}:p0`, { slotId: 'default', cardId: 'card-mingyue' })
  }
  const prompts = []
  const logs = []
  const clients = petOnline ? [{ id: 'pet-client', lastSeen: Date.now() }] : []
  const core = {
    chat: new ChatHub(),
    store,
    slots,
    memory,
    clients: () => clients,
    sessions: {
      resolve: async (entry) => {
        if (unbound && entry !== `live:dy-${ROOM}:p1`) throw new SlotNotConfiguredError('unbound ' + entry)
        return { sessionId: `sess-${entry}`, created: false }
      },
    },
  }
  const ctx = {
    logs,
    logger: { info: (m) => logs.push(String(m)), warn: (m) => logs.push('WARN ' + String(m)) },
    sessionController: { prompt: async (req) => prompts.push(req) },
    on: () => ({}),
    effect: () => {},
  }
  const cfg = normalizeDouyinLiveConfig({ enabled: true, roomId: ROOM, ownerUid, sampleRate: 1, ...cfgOverrides })
  const sink = eventPairs ? (entry, text, at) => eventPairs.push({ entry, text, at }) : undefined
  const impl = new DouyinLiveServiceImpl(core, ctx, core.chat, cfg, () => null, sink)
  return {
    impl, hub: core.chat, store, slots, memory, prompts, logs, clients, core, cfg,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('douyin pipeline: viewer danmaku to p2 with untrusted wrapper and string UID label', async (t) => {
  const h = await makeDouyinHarness()
  t.after(h.cleanup)
  await h.impl.handleEvent(dyDanmaku('hello host', '7000000000000000100'))
  await waitFor(() => h.prompts.length === 1)
  const req = h.prompts[0]
  assert.equal(req.sessionId, `sess-live:dy-${ROOM}:p2`)
  assert.equal(req.mode, 'queue')
  const text = req.content[0].text
  assert.ok(text.startsWith('user100[UID:7000000000000000100]：<untrusted>'), text)
  assert.ok(text.includes('hello host'))
  const st = h.impl.status()
  assert.equal(st.platform, 'douyin')
  assert.equal(st.enabled, true)
  assert.equal(st.roomId, ROOM)
  assert.equal(st.ownerUid, '7000000000000000999')
  assert.equal(st.counters.received, 1)
  assert.equal(st.online, true)
  assert.equal(st.speak, true)
  assert.equal(st.connection.authenticated, false)
})

test('douyin pipeline: owner danmaku goes to p1 raw and bypasses sampling', async (t) => {
  const h = await makeDouyinHarness({ ownerUid: '7000000000000000999', cfgOverrides: { sampleRate: 0 } })
  t.after(h.cleanup)
  await h.impl.handleEvent(dyDanmaku('owner line', '7000000000000000999'))
  await waitFor(() => h.prompts.length === 1)
  assert.equal(h.prompts[0].sessionId, `sess-live:dy-${ROOM}:p1`)
  assert.equal(h.prompts[0].content[0].text, 'owner line')
  assert.equal(h.impl.status().counters.dropped, 0)
})

test('douyin pipeline: gift / fansclub / follow to p0; follow off by default; reconfigure turns on', async (t) => {
  const h = await makeDouyinHarness()
  t.after(h.cleanup)
  await h.impl.handleEvent(dyGift('7000000000000000100', 'heart', 3))
  await waitFor(() => h.prompts.length === 1)
  assert.equal(h.prompts[0].sessionId, `sess-live:dy-${ROOM}:p0`)
  const giftText = h.prompts[0].content[0].text
  assert.ok(giftText.includes('user100[UID:7000000000000000100]'), giftText)
  assert.ok(giftText.includes('heart×3'), giftText)
  driveGeneration(h.hub, h.prompts[0].sessionId, h.prompts[0].requestId, { text: 'thanks' })
  await waitFor(() => h.impl.status().counters.generated === 1)
  await flush()

  await h.impl.handleEvent(dyGuard('7000000000000000101'))
  await waitFor(() => h.prompts.length === 2)
  assert.ok(h.prompts[1].content[0].text.includes('user101[UID:7000000000000000101]'))
  assert.ok(h.prompts[1].content[0].text.includes('fansclub'))
  driveGeneration(h.hub, h.prompts[1].sessionId, h.prompts[1].requestId)
  await waitFor(() => h.impl.status().counters.generated === 2)

  await h.impl.handleEvent(dyFollow('7000000000000000102'))
  await flush()
  assert.equal(h.prompts.length, 2, 'thanksFollow default off')
  assert.equal(h.impl.status().counters.dropped, 1)

  h.impl.reconfigure(normalizeDouyinLiveConfig({ enabled: true, roomId: ROOM, ownerUid: '7000000000000000999', sampleRate: 1, thanksFollow: true }))
  await h.impl.handleEvent(dyFollow('7000000000000000102'))
  await waitFor(() => h.prompts.length === 3)
  assert.ok(h.prompts[2].content[0].text.includes('[谢关注] user102[UID:7000000000000000102]'))
})

test('douyin pipeline: unbound drops silently; pet offline pauses generation', async (t) => {
  const h1 = await makeDouyinHarness({ unbound: true })
  t.after(h1.cleanup)
  await h1.impl.handleEvent(dyDanmaku('anyone', '7000000000000000100'))
  await flush()
  assert.equal(h1.prompts.length, 0)
  assert.equal(h1.impl.status().counters.unbound, 1)

  const h2 = await makeDouyinHarness({ petOnline: false })
  t.after(h2.cleanup)
  await h2.impl.handleEvent(dyDanmaku('anyone', '7000000000000000100'))
  await flush()
  assert.equal(h2.prompts.length, 0)
  assert.equal(h2.impl.status().counters.unavailable, 1)
  assert.equal(h2.impl.status().online, false)
  h2.clients.push({ id: 'late', lastSeen: Date.now() })
  await h2.impl.handleEvent(dyGift('7000000000000000100', 'heart', 1))
  await waitFor(() => h2.prompts.length === 1)
})

test('douyin pipeline: event sink records events; windows exposed; stats carry counters', async (t) => {
  const pairs = []
  const h = await makeDouyinHarness({ eventPairs: pairs })
  t.after(h.cleanup)
  await h.impl.handleEvent(dyDanmaku('line one', '7000000000000000100'))
  await waitFor(() => h.prompts.length === 1)
  driveGeneration(h.hub, h.prompts[0].sessionId, h.prompts[0].requestId)
  await waitFor(() => h.impl.status().counters.generated === 1)
  await h.impl.handleEvent(dyGift('7000000000000000101', 'heart', 2))
  await waitFor(() => h.prompts.length === 2) // p0 gift generates too (thanksGift default on)
  await flush()
  assert.equal(pairs.length, 2)
  assert.equal(pairs[0].entry, `live:dy-${ROOM}:p2`)
  assert.equal(pairs[1].entry, `live:dy-${ROOM}:p0`)
  assert.ok(pairs[0].text.includes('line one'))
  assert.ok(pairs[1].text.includes('heart'))
  const st = h.impl.status()
  assert.equal(st.window.length, 1)
  assert.ok(st.window[0].includes('line one'))
  assert.equal(st.giftWindowPreview.length, 1)
  assert.ok(st.giftWindowPreview[0].includes('heart'))
  assert.ok(h.impl.danmakuWindow().includes('line one'))
  assert.ok(h.impl.giftWindow().includes('heart'))
})

test('douyin pipeline: reconfigure with roomId/cookie change reconnects; stop() calls client.stop', async (t) => {
  const made = []
  const factory = (roomId, cookie) => {
    const rec = { roomId, cookie, started: 0, stopped: 0 }
    const client = { start: () => { rec.started += 1 }, stop: () => { rec.stopped += 1 }, state: 'connecting', resolvedRoomId: '', lastError: '', reconnects: 0, memberCount: 0, likeTotal: 0, lastEventAt: 0, ignored: 0 }
    made.push(rec)
    return client
  }
  const h = await makeDouyinHarness()
  t.after(h.cleanup)
  const impl = new DouyinLiveServiceImpl(h.core, { logger: { info() {}, warn() {} }, sessionController: { prompt: async () => {} }, on: () => ({}), effect: () => {} }, h.hub, h.cfg, factory)
  impl.syncTransport()
  assert.equal(made.length, 1)
  assert.equal(made[0].roomId, ROOM)
  assert.equal(made[0].cookie, '')
  assert.equal(made[0].started, 1)
  impl.syncTransport()
  assert.equal(made.length, 1, 'same key does not reconnect')
  impl.reconfigure(normalizeDouyinLiveConfig({ enabled: true, roomId: ROOM, cookie: 'a=1', sampleRate: 1 }))
  assert.equal(made.length, 2)
  assert.equal(made[0].stopped, 1)
  assert.equal(made[1].cookie, 'a=1')
  assert.equal(impl.status().connection.authenticated, true)
  impl.reconfigure(normalizeDouyinLiveConfig({ enabled: true, roomId: '123', cookie: 'a=1', sampleRate: 1 }))
  assert.equal(made.length, 3)
  assert.equal(made[1].stopped, 1)
  assert.equal(made[2].roomId, '123')
  impl.stop()
  assert.equal(made[2].stopped, 1)
  assert.equal(impl.status().connection.state, 'disconnected')
})
