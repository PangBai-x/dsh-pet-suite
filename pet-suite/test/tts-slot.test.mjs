/**
 * 语音合成按档（fork R24 追加）——用户口径（2026-12-13）：「只要和发声有关，都按所属
 * 档的 TTS 链走：档没绑 TTS = 合成链逐个（各自音色）→ Edge 兜底 → 文本；档绑了 TTS =
 * 档内顺序（各自音色）→ Edge 兜底 → 文本。」
 *
 * 链本身 D179 已经做对；这里守的是这一轮补上的三件事：
 *  1. 缓存键跟**实际出声的那一环**。此前兜底出来的音频挂在链首的键下，主环恢复之后
 *     同一句话还是一直播兜底音色（对同一句常见短回复，等于永远离开了档里配的音色）；
 *     同时刚失败过的环有短暂冷却，不让每一句都先去撞一次超时。
 *  2. 档关了语音生成 / 额度用完 = 明确的 `tts-disabled`（与 STT 的 403 同口径），
 *     不再混在「合成失败」里——调用方（桌宠）据此只出文字，不退本地引擎。
 *  3. 合成路由认 `entry`：没有会话的出声（报时 / 提醒 / 只知道入口的回复）按这个入口
 *     当前绑定的档走，不再一律按「未绑档」。
 *
 * 2026-12-19 追加（用户反馈「偶现音色与设定不一致，不知道是插件还是桌宠的 TTS」）：
 *  4. 会话不在映射里时退到请求给的入口；响应带 `ringName`、`/pet/v1/debug/tts-trace`
 *     留痕「这句是谁念的、为什么不是链首」。
 *  5. 冷却分快慢失败：限流 / 5xx 这类秒回的错只冷却 10 秒，撞满超时才 60 秒。
 *
 * 不出网：合成接缝注入假实现，缓存目录指向临时目录（DSH_HOME）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { registerApi } from '../package/dist/api.js'
import { ChatHub } from '../package/dist/chat.js'
import { MemoryStore } from '../package/dist/memory.js'
import { SlotManager } from '../package/dist/slots.js'
import { PetStore } from '../package/dist/store.js'
import {
  TTS_RING_RETRY_FAST_MS,
  TTS_RING_RETRY_MS,
  TtsGateError,
  createTtsService,
  setTtsService,
} from '../package/dist/tts.js'

const T0 = new Date(2026, 11, 13, 10, 0, 0).getTime()

const MAIN = { id: 'openai-speech', channelId: 'main', baseUrl: 'https://a.example/v1', apiKey: 'sk-a', apiKeyEnv: '', model: 'tts-1', voice: 'v-main', speed: 1 }
const BACKUP = { id: 'openai-speech', channelId: 'backup', baseUrl: 'https://b.example/v1', apiKey: 'sk-b', apiKeyEnv: '', model: 'tts-1', voice: 'v-backup', speed: 1 }
const EDGE = { id: 'edge-tts', voice: 'zh-CN-YunxiNeural', speed: 1, pitch: 0 }

/** 假音频：能看出是哪一环、哪把音色合的（标签夹在 ID3 头之后）。 */
function audio(label) {
  return new Uint8Array(Buffer.concat([Buffer.from('ID3'), Buffer.from(label, 'utf8'), Buffer.alloc(300)]))
}

function labelOf(bytes) {
  const match = /^ID3([^\u0000]*)/.exec(Buffer.from(bytes).toString('utf8'))
  return match ? match[1] : ''
}

function makeWorld({ chain = [MAIN, BACKUP, EDGE], edge = true, bindings } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-tts-slot-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const state = { down: new Set(), calls: [], commits: [], now: T0, gate: () => ({ allowed: true }) }
  const synth = async (ring, req) => {
    const who = String(ring.id || '').trim() === 'edge-tts' ? 'edge-tts' : String(ring.channelId || ring.id)
    state.calls.push({ who, voice: ring.voice, text: req.text })
    if (state.down.has(who)) throw new Error(`${who} down`)
    return audio(`${ring.voice}:${req.text}`)
  }
  const service = createTtsService({
    cfg: () => ({ ttsChain: chain, edgeTtsFallback: edge }),
    gate: (slotId) => state.gate(slotId),
    commit: (slotId) => state.commits.push(slotId),
    bindingOf: bindings ? () => bindings : undefined,
    now: () => state.now,
  }, synth)
  return {
    dir, state, service,
    cleanup: () => {
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

// ---------------------------------------------------------------- 服务：缓存键跟实际出声的环

test('主环失败落到备环之后，主环一恢复就回到档里配的音色（不再卡在兜底那份缓存上）', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const { service, state } = world

  state.down.add('main')
  const first = await service.synthesize({ text: '好呀。' })
  assert.equal(first.cached, false)
  assert.equal(labelOf(first.bytes), 'v-backup:好呀。', '主环挂了 → 按顺序落到备环')

  state.calls.length = 0
  const second = await service.synthesize({ text: '好呀。' })
  assert.equal(second.cached, true, '同一句：直接用备环那份')
  assert.equal(labelOf(second.bytes), 'v-backup:好呀。')
  assert.deepEqual(state.calls, [], '刚失败过的主环在冷却窗内，不再每句都去撞一次')

  state.down.delete('main')
  state.now += TTS_RING_RETRY_MS + 1
  const third = await service.synthesize({ text: '好呀。' })
  assert.equal(third.cached, false, '主环恢复且冷却到期：这一句要重新按顺序问，而不是吃兜底的旧缓存')
  assert.equal(labelOf(third.bytes), 'v-main:好呀。', '回到主环 = 档里排在前面的那家、那把音色')
  assert.deepEqual(state.calls.map((call) => call.who), ['main'])

  state.calls.length = 0
  const fourth = await service.synthesize({ text: '好呀。' })
  assert.equal(fourth.cached, true)
  assert.equal(labelOf(fourth.bytes), 'v-main:好呀。')
  assert.deepEqual(state.calls, [])
})

test('Edge 兜底出来的音频也按 Edge 自己的键存：主环恢复后同样回到主环', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const { service, state } = world

  state.down.add('main').add('backup')
  const first = await service.synthesize({ text: '嗯嗯。' })
  assert.equal(first.ring, 'edge-tts')
  assert.equal(labelOf(first.bytes), 'zh-CN-YunxiNeural:嗯嗯。')

  state.calls.length = 0
  const cached = await service.synthesize({ text: '嗯嗯。' })
  assert.equal(cached.cached, true)
  assert.equal(labelOf(cached.bytes), 'zh-CN-YunxiNeural:嗯嗯。')
  assert.deepEqual(state.calls, [])

  state.down.clear()
  state.now += TTS_RING_RETRY_MS + 1
  const back = await service.synthesize({ text: '嗯嗯。' })
  assert.equal(labelOf(back.bytes), 'v-main:嗯嗯。', '链恢复了，这句话就不再一直用 Edge 的声音')
})

test('冷却到期后只重试一次：主环仍然失败就重新冷却，不每句都付一次超时', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const { service, state } = world

  state.down.add('main')
  await service.synthesize({ text: '早。' })
  state.now += TTS_RING_RETRY_MS + 1
  state.calls.length = 0
  await service.synthesize({ text: '早。' })
  assert.deepEqual(state.calls.map((call) => call.who), ['main'], '冷却到期：再去问一次主环')
  state.calls.length = 0
  state.now += 1_000
  await service.synthesize({ text: '早。' })
  await service.synthesize({ text: '早。' })
  assert.deepEqual(state.calls, [], '这次又失败了 → 重新冷却，后面的句子直接用备环缓存')
})

test('已绑档只走档内顺序：绑定环 → Edge 兜底，不回全局链', async (t) => {
  const world = makeWorld({ bindings: [{ channelId: 'backup', voiceIds: ['v-slot'] }] })
  t.after(world.cleanup)
  const { service, state } = world

  const ok = await service.synthesize({ text: '在吗。', slotId: 'home' })
  assert.equal(labelOf(ok.bytes), 'v-slot:在吗。', '档绑定的音色')
  assert.deepEqual(state.calls.map((call) => call.who), ['backup'], '全局链上的主环不参与')

  state.calls.length = 0
  state.down.add('backup')
  const fallen = await service.synthesize({ text: '另一句。', slotId: 'home' })
  assert.equal(labelOf(fallen.bytes), 'zh-CN-YunxiNeural:另一句。', '绑定环失败直接 Edge 兜底')
  assert.deepEqual(state.calls.map((call) => call.who), ['backup', 'edge-tts'], '不回全局链')
})

test('Edge 兜底关着 + 全链失败 = 显式报错（只出文本的那一步）', async (t) => {
  const world = makeWorld({ chain: [MAIN], edge: false })
  t.after(world.cleanup)
  world.state.down.add('main')
  await assert.rejects(
    world.service.synthesize({ text: '没人能合。' }),
    (error) => /全部合成供应商失败/.test(error.message) && /main：main down/.test(error.message),
    '逐环原因要说清（红线 7）',
  )
})

// ---------------------------------------------------------------- 服务：档的语音开关与频次

test('档关了语音生成 = tts-disabled（不是「合成失败」）：不合成、不落缓存、不计频次', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const { service, state } = world
  state.gate = (slotId) => (slotId === 'work' ? { allowed: false, reason: '当前档未开放此能力（tts）' } : { allowed: true })

  await assert.rejects(
    service.synthesize({ text: '这个档不念。', slotId: 'work' }),
    (error) => error instanceof TtsGateError && error.code === 'tts-disabled' && /未开放/.test(error.message),
    '要能按类型认出「按设置不出声」，调用方才好只出文字',
  )
  assert.deepEqual(state.calls, [], '开关关着就不该向任何供应商发请求')
  assert.deepEqual(state.commits, [])

  const other = await service.synthesize({ text: '这个档念。', slotId: 'home' })
  assert.equal(labelOf(other.bytes), 'v-main:这个档念。', '别的档不受影响')
})

test('缓存命中不占档的频次，真合成成功才计一次', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const { service, state } = world

  await service.synthesize({ text: '计数。', slotId: 'home' })
  await service.synthesize({ text: '计数。', slotId: 'home' })
  assert.deepEqual(state.commits, ['home'])

  state.down.add('main')
  await service.synthesize({ text: '兜底。', slotId: 'home' })
  assert.equal(state.commits.at(-1), 'home', '兜底环真合成了，也算这个档的一次')
  assert.equal(state.commits.length, 2)
})

// ---------------------------------------------------------------- 路由：认 entry、403、502

function makeRouteApi({ edge = true } = {}) {
  const world = makeWorld({ edge })
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-tts-route-'))
  const store = new PetStore(T0, dir)
  const card = { id: 'c', name: '卡', personaPrompt: '你是鲸鱼娘', version: 1, createdAt: T0, updatedAt: T0 }
  store.mutate((d) => {
    d.cards.c = card
    d.slots.home = { id: 'home', name: 'home', mainCardId: 'c', capabilities: {}, createdAt: T0 }
    d.slots.work = { id: 'work', name: 'work', mainCardId: 'c', capabilities: {}, createdAt: T0 }
    d.bindings['pet-ai'] = { slotId: 'home', cardId: 'c' }
    d.bindings['pet-shot'] = { slotId: 'work', cardId: 'c' }
    // 只有桌宠主对话有过会话；截图提问这个入口从没聊过、没有会话
    d.sessionMap['pet-ai|home'] = { sessionId: 'sess-pet', createdAt: T0, cardId: 'c' }
  })
  const gated = []
  const service = createTtsService({
    cfg: () => ({ ttsChain: [MAIN, BACKUP, EDGE], edgeTtsFallback: edge }),
    gate: (slotId) => {
      gated.push(slotId)
      return world.state.gate(slotId)
    },
    commit: () => {},
    now: () => world.state.now,
  }, async (ring, req) => {
    const who = String(ring.id || '').trim() === 'edge-tts' ? 'edge-tts' : String(ring.channelId || ring.id)
    world.state.calls.push({ who, voice: ring.voice, text: req.text })
    if (world.state.down.has(who)) throw new Error(`${who} down`)
    return audio(`${ring.voice}:${req.text}`)
  })
  setTtsService(service)
  const errors = []
  let handler
  const ctx = {
    webServer: { register: (route) => { handler = route.handler; return () => {} }, getOrigin: () => '' },
    effect: (fn) => fn(),
    logger: { info: () => {}, warn: () => {}, error: (message) => errors.push(String(message)) },
    sessionQuery: { listSessions: async () => [], readSurface: async () => ({ events: [] }) },
    get: () => undefined,
    loader: { entries: () => [] },
  }
  const dispose = registerApi(ctx, {
    store,
    memory: new MemoryStore(join(dir, 'mem')),
    sessions: { resolve: async () => ({ sessionId: 'sess-pet' }) },
    slots: new SlotManager(store, { now: () => T0, audit: () => {} }),
    chat: new ChatHub(),
    config: () => ({ localToken: '' }),
    revision: () => 0,
    clientEntry: () => undefined,
  })
  const call = (method, url, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = {
      method,
      url,
      headers: { ...(payload ? { 'content-length': String(payload.length) } : {}), ...headers },
      async *[Symbol.asyncIterator]() { if (payload) yield payload },
    }
    const res = {
      req,
      status: 0,
      writeHead(status) { this.status = status },
      end(data) {
        const text = data ?? ''
        resolve({ status: res.status, body: text ? JSON.parse(text) : null })
      },
      destroy() { reject(new Error('响应被中断')) },
    }
    handler(req, res)
  })
  return {
    ...world, call, gated, errors,
    cleanup: () => { setTtsService(undefined); dispose(); world.cleanup(); rmSync(dir, { recursive: true, force: true }) },
  }
}

test('合成路由认 entry：没有会话的出声按这个入口当前绑定的档走', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  const synth = async (body) => {
    const response = await api.call('POST', '/pet/v1/tts', { body, headers: { 'x-pet-client-id': 'pet' } })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.match(response.body.url, /^\/pet\/v1\/tts\/[0-9a-f]{8,64}\.mp3$/)
    assert.equal(typeof response.body.key, 'string')
    return response.body
  }

  await synth({ text: '带会话的一句。', session_id: 'sess-pet' })
  assert.equal(api.gated.at(-1), 'home', '会话 → 它所属入口绑定的档')

  await synth({ text: '只知道入口的一句。', entry: 'pet-shot' })
  assert.equal(api.gated.at(-1), 'work', '入口 → 当前绑定的档（没聊过、没有会话也一样）')

  // 映射不到档 = 不进任何档的闸门（闸门调用次数不变）
  const gatesBefore = api.gated.length
  await synth({ text: '入口没绑档。', entry: 'pet-screen' })
  await synth({ text: '什么都不带。' })
  await synth({ text: '不认识的入口。', entry: 'not-an-entry' })
  assert.equal(api.gated.length, gatesBefore, '入口没绑档 / 都不带 = 未绑档口径（合成链 + Edge 兜底），不报错、不进闸门')

  await synth({ text: '两个都带。', session_id: 'sess-pet', entry: 'pet-shot' })
  assert.equal(api.gated.at(-1), 'home', '会话优先于入口')
})

test('合成路由：档关了语音生成 → 403 tts-disabled（与 STT 同口径），原因原样带回', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  api.state.gate = (slotId) => (slotId === 'work' ? { allowed: false, reason: '当前档未开放此能力（tts）' } : { allowed: true })
  api.state.calls.length = 0

  const refused = await api.call('POST', '/pet/v1/tts', {
    body: { text: '这个档不念。', entry: 'pet-shot' }, headers: { 'x-pet-client-id': 'pet' },
  })

  assert.equal(refused.status, 403, '不是 502「合成失败」——这是用户自己的设置')
  assert.equal(refused.body.error.code, 'tts-disabled')
  assert.match(refused.body.error.message, /当前档未开放此能力/)
  assert.deepEqual(api.state.calls, [], '不向供应商发请求')
  assert.deepEqual(api.errors, [])
})

test('合成路由：全链失败仍是 502 tts-failed（逐环原因原样带回）', async (t) => {
  const api = makeRouteApi({ edge: false })
  t.after(api.cleanup)
  api.state.down.add('main').add('backup')

  const failed = await api.call('POST', '/pet/v1/tts', {
    body: { text: '没人能合。', entry: 'pet-shot' }, headers: { 'x-pet-client-id': 'pet' },
  })

  assert.equal(failed.status, 502)
  assert.equal(failed.body.error.code, 'tts-failed')
  assert.match(failed.body.error.message, /全部合成供应商失败/)
  assert.match(failed.body.error.message, /main down/)
})

test('TTS 缓存按「最终生效环 + 音色 + 文本」共用：同档同文只合成一次', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  const synth = async (body) => {
    const response = await api.call('POST', '/pet/v1/tts', { body, headers: { 'x-pet-client-id': 'pet' } })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body
  }
  api.state.calls.length = 0
  const first = await synth({ text: '同一句回复。', session_id: 'sess-pet' })
  assert.equal(first.cached, false)
  const second = await synth({ text: '同一句回复。', session_id: 'sess-pet' })
  assert.equal(second.cached, true, '桌宠回复朗读与 Web 朗读同会话同文本 → 直接命中同一份缓存')
  assert.equal(second.key, first.key)
  const byEntry = await synth({ text: '同一句回复。', entry: 'pet-ai' })
  assert.equal(byEntry.cached, true, '只知道入口但落到同一档 → 同一个键')
  assert.equal(byEntry.key, first.key)
  assert.equal(api.state.calls.length, 1, '同一段文本只合成了一次')
})

// ---------------------------------------------------------------- 2026-12-19：音色对账

test('会话不在映射里时退到请求给的入口：按入口当前绑定的档，不悄悄按未绑档走（留痕写明）', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)

  // 另一台桌宠新建过会话 → 本机缓存的会话 id 已不在映射里；桌宠同时带着入口名
  const stale = await api.call('POST', '/pet/v1/tts', {
    body: { text: '过期的会话。', session_id: 'sess-stale', entry: 'pet-shot' }, headers: { 'x-pet-client-id': 'pet' },
  })
  assert.equal(stale.status, 200, JSON.stringify(stale.body))
  assert.equal(api.gated.at(-1), 'work', '会话认不出 → 入口 pet-shot 当前绑定的档（旧版悄悄按未绑档：全局链的音色）')

  // 真的什么都不带才是未绑档口径
  const gatesBefore = api.gated.length
  const orphan = await api.call('POST', '/pet/v1/tts', {
    body: { text: '没人认的会话。', session_id: 'sess-stale' }, headers: { 'x-pet-client-id': 'pet' },
  })
  assert.equal(orphan.status, 200)
  assert.equal(api.gated.length, gatesBefore, '不进任何档的闸门')

  const trace = await api.call('GET', '/pet/v1/debug/tts-trace')
  assert.equal(trace.status, 200)
  const byText = (text) => trace.body.trace.find((event) => event.text === text)
  assert.match(byText('过期的会话。').scope, /sess-stale 不在映射里 → 入口 pet-shot → 档 work/)
  assert.match(byText('没人认的会话。').scope, /不在映射里且未给入口：按未绑档口径/)
  assert.equal(trace.body.cooldown.fastFailureMs, TTS_RING_RETRY_FAST_MS)
  assert.equal(trace.body.cooldown.slowFailureMs, TTS_RING_RETRY_MS)
})

test('响应带 ringName、留痕记原因：这句是谁念的、为什么不是链首，都查得到', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  const synth = async (body) => {
    const response = await api.call('POST', '/pet/v1/tts', { body, headers: { 'x-pet-client-id': 'pet' } })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body
  }
  api.state.down.add('main')
  const first = await synth({ text: '这句是谁念的。', session_id: 'sess-pet' })
  assert.equal(first.ring, 'openai-speech')
  assert.equal(first.ringName, 'backup', '不是链首出的声：响应里写明实际出声的环（桌宠据此记「语音来源」）')
  const second = await synth({ text: '这句是谁念的。', session_id: 'sess-pet' })
  assert.equal(second.ringName, 'backup')

  const { body } = await api.call('GET', '/pet/v1/debug/tts-trace')
  const events = body.trace.filter((event) => event.text === '这句是谁念的。')
  assert.equal(events.length, 2)
  assert.equal(events[0].ringName, 'backup')
  assert.match(events[0].notes.join('；'), /「main」失败：main down/, '留痕：链首为什么没出声')
  assert.match(events[0].scope, /会话 sess-pet → pet-ai/)
  assert.equal(events[1].ringName, 'backup')
  assert.equal(events[1].cached, true)
  assert.match(events[1].notes.join('；'), /跳过「main」/, '留痕：这一句为什么没问链首')

  api.state.down.delete('main')
  api.state.now += TTS_RING_RETRY_FAST_MS + 1
  const back = await synth({ text: '这句是谁念的。', session_id: 'sess-pet' })
  assert.equal(back.ringName, 'main', '秒回的失败只冷却 10 秒：过了就回问链首，不再一分钟都是备环的音色')
})

test('慢失败（撞满超时）才冷却 60 秒：别让每一句先等 30 秒超时', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const { state } = world
  const slow = createTtsService({
    cfg: () => ({ ttsChain: [MAIN, BACKUP, EDGE], edgeTtsFallback: true }),
    now: () => state.now,
  }, async (ring, req) => {
    const who = String(ring.id || '').trim() === 'edge-tts' ? 'edge-tts' : String(ring.channelId || ring.id)
    state.calls.push({ who })
    if (state.down.has(who)) {
      state.now += 30_000            // 撞满单环超时才回错
      throw new Error(`${who} timed out`)
    }
    return audio(`${ring.voice}:${req.text}`)
  })
  state.down.add('main')
  await slow.synthesize({ text: '慢失败。' })
  assert.match(slow.trace().at(-1).notes.join('；'), /「main」超时：main timed out/, '留痕区分超时与普通失败')

  state.calls.length = 0
  state.now += TTS_RING_RETRY_FAST_MS + 1
  await slow.synthesize({ text: '慢失败。' })
  assert.deepEqual(state.calls, [], '11 秒不够：慢失败继续跳过主环（吃备环缓存），不让每句先等 30 秒')

  state.now += TTS_RING_RETRY_MS
  await slow.synthesize({ text: '慢失败。' })
  assert.deepEqual(state.calls.map((call) => call.who), ['main'], '60 秒冷却到期才回问')
})

test('全部失败也留痕：错误与抛出的一致，环为空', async (t) => {
  const world = makeWorld({ edge: false })
  t.after(world.cleanup)
  world.state.down.add('main').add('backup')
  await assert.rejects(world.service.synthesize({ text: '没人能合。', scope: '入口 pet-ai' }), /全部合成供应商失败/)
  const last = world.service.trace().at(-1)
  assert.equal(last.ring, '')
  assert.equal(last.scope, '入口 pet-ai')
  assert.match(last.error, /main down/)
  assert.match(last.notes.join('；'), /「backup」失败：backup down/)
})
