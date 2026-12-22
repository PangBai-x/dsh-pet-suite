/**
 * 语音合成按档（fork R24 追加；2026-12-21 改为单音色 + 同环重试）——用户口径
 * （2026-12-21）：「档未绑定 tts 就直接走语音合成链首，失败重试 3 次，还错就不再按供应商
 * 顺序逐个回退，直接走桌宠 edge；档绑定了 tts 就只走档绑定的那个，档绑定只能有一个。」
 *
 * 这里守的是：
 *  1. **一句话只认一环**：未绑档 = 链首，已绑档 = 档绑定的那一环；链首失败不会去问第二个
 *     供应商（那会让同一句话换声音）。失败在同一环上重试，耗尽后显式报错（红线 7）。
 *  2. 重试预算：首次 12 秒 + 最多 3 次 × 6 秒 = 30 秒，必须小于桌宠等插件的 35 秒——
 *     桌宠等得到插件的结论再决定要不要改用本地引擎（此前两边同时超时）。
 *  3. 重试耗尽后该环冷却（快失败 10 秒 / 慢失败 60 秒），冷却期内直接回错，不让每句都等满。
 *  4. 档关了语音生成 / 额度用完 = 明确的 `tts-disabled`（与 STT 的 403 同口径），不混在
 *     「合成失败」里——调用方（桌宠）据此只出文字，不退本地引擎。
 *  5. 缓存键跟**实际出声的那一环**；合成路由认 `entry`（没有会话的出声按入口当前绑定的档走）；
 *     响应带 `ringName`、`/pet/v1/debug/tts-trace` 留痕「这句是谁念的、重试了几次」。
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
import { ttsBindingOf } from '../package/dist/model.js'
import { SlotManager } from '../package/dist/slots.js'
import { PetStore } from '../package/dist/store.js'
import {
  TTS_FIRST_ATTEMPT_TIMEOUT_MS,
  TTS_RETRIES,
  TTS_RETRY_TIMEOUT_MS,
  TTS_RING_RETRY_FAST_MS,
  TTS_RING_RETRY_MS,
  TTS_TIMEOUT_MS,
  TtsGateError,
  TtsNothingToSpeakError,
  TtsRingError,
  createTtsService,
  setTtsService,
} from '../package/dist/tts.js'

const T0 = new Date(2026, 11, 21, 10, 0, 0).getTime()

const MAIN = { id: 'openai-speech', channelId: 'main', baseUrl: 'https://a.example/v1', apiKey: 'sk-a', apiKeyEnv: '', model: 'tts-1', voice: 'v-main', speed: 1 }
const BACKUP = { id: 'openai-speech', channelId: 'backup', baseUrl: 'https://b.example/v1', apiKey: 'sk-b', apiKeyEnv: '', model: 'tts-1', voice: 'v-backup', speed: 1 }
/** 存量配置里遗留的 Edge 环（协议已删除）：服务必须当它不存在。 */
const LEGACY_EDGE = { id: 'edge-tts', voice: 'zh-CN-YunxiNeural', speed: 1, pitch: 0 }
/** 桌宠等插件答复的上限（pet/tts/dsh.py `REQUEST_TIMEOUT_S`）：插件的总预算必须比它小。 */
const PET_REQUEST_TIMEOUT_MS = 35_000

/** 假音频：能看出是哪一环、哪把音色合的（标签夹在 ID3 头之后）。 */
function audio(label) {
  return new Uint8Array(Buffer.concat([Buffer.from('ID3'), Buffer.from(label, 'utf8'), Buffer.alloc(300)]))
}

function labelOf(bytes) {
  const match = /^ID3([^\u0000]*)/.exec(Buffer.from(bytes).toString('utf8'))
  return match ? match[1] : ''
}

function makeWorld({ chain = [MAIN, BACKUP, LEGACY_EDGE], binding } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-tts-slot-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const state = {
    down: new Set(), calls: [], commits: [], now: T0, binding,
    gate: () => ({ allowed: true }),
    /** true = 失败时把时钟拨到这一次尝试的时限（模拟撞满超时）。 */
    slow: false,
    /** 失败时抛的错（缺省 = 普通错误）。 */
    failWith: null,
  }
  const synth = async (ring, req, attempt) => {
    const who = String(ring.channelId || ring.id)
    state.calls.push({ who, voice: ring.voice, text: req.text, attempt })
    if (state.down.has(who)) {
      if (state.slow) state.now += attempt.timeoutMs
      throw state.failWith ? state.failWith() : new Error(`${who} down`)
    }
    return audio(`${ring.voice}:${req.text}`)
  }
  const service = createTtsService({
    cfg: () => ({ ttsChain: chain }),
    gate: (slotId) => state.gate(slotId),
    commit: (slotId) => state.commits.push(slotId),
    bindingOf: () => state.binding,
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

// ---------------------------------------------------------------- 只认一环 + 同环重试

test('未绑档只走链首：链首失败不会去问第二个供应商，重试耗尽后显式报错', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  world.state.down.add('main')
  await assert.rejects(
    world.service.synthesize({ text: '你好。' }),
    (error) => /合成失败（main，共试了 4 次）/.test(error.message) && /main down/.test(error.message),
    '原因与次数说清（红线 7）',
  )
  assert.deepEqual(world.state.calls.map((call) => call.who), ['main', 'main', 'main', 'main'], '只在链首上重试；第二个供应商与存量 Edge 环都不参与')
})

test('重试预算：首次 12 秒 + 最多 3 次 × 6 秒，合计 30 秒 < 桌宠等插件的 35 秒', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  world.state.down.add('main')
  world.state.slow = true
  await assert.rejects(world.service.synthesize({ text: '卡死。' }), /共试了 4 次/)
  assert.deepEqual(
    world.state.calls.map((call) => [call.attempt.index, call.attempt.timeoutMs]),
    [[0, TTS_FIRST_ATTEMPT_TIMEOUT_MS], [1, TTS_RETRY_TIMEOUT_MS], [2, TTS_RETRY_TIMEOUT_MS], [3, TTS_RETRY_TIMEOUT_MS]],
    '每次尝试带各自的时限',
  )
  assert.equal(world.state.now - T0, TTS_TIMEOUT_MS, '四次都撞满 = 30 秒')
  assert.equal(TTS_TIMEOUT_MS, TTS_FIRST_ATTEMPT_TIMEOUT_MS + TTS_RETRIES * TTS_RETRY_TIMEOUT_MS)
  assert.ok(TTS_TIMEOUT_MS < PET_REQUEST_TIMEOUT_MS, '插件必须先于桌宠给出结论，桌宠才来得及改用本地引擎')
})

test('同一环重试：第二次就成功 → 还是链首那把音色', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-tts-slot-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(dir, { recursive: true, force: true })
  })
  const attempts = []
  let left = 1
  const flaky = createTtsService({ cfg: () => ({ ttsChain: [MAIN, BACKUP] }), now: () => T0 }, async (ring, req, attempt) => {
    attempts.push(attempt)
    if (left > 0) {
      left -= 1
      throw new Error('连接被重置')
    }
    return audio(`${ring.voice}:${req.text}`)
  })
  const result = await flaky.synthesize({ text: '卡了一下。' })
  assert.equal(labelOf(result.bytes), 'v-main:卡了一下。', '不会因为第一次失败就换成别家的声音')
  assert.deepEqual(attempts.map((attempt) => [attempt.index, attempt.timeoutMs]), [[0, TTS_FIRST_ATTEMPT_TIMEOUT_MS], [1, TTS_RETRY_TIMEOUT_MS]])
  assert.equal(result.ringName, 'main')
  const last = flaky.trace().at(-1)
  assert.equal(last.attempts, 2, '留痕：这一句实际发了几次')
  assert.equal(last.ringName, 'main')
  assert.match(last.notes.join('；'), /「main」第 1 次失败：连接被重置/, '留痕：每一次失败的原因')
})

test('配置类错误不重试（Key 错 / 音色不存在）：限流与 5xx 照常重试', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  world.state.down.add('main')
  world.state.failWith = () => new TtsRingError('HTTP 401：invalid key', 401)
  await assert.rejects(world.service.synthesize({ text: '一句。' }), /合成失败（main，共试了 1 次）→ HTTP 401/)
  assert.equal(world.state.calls.length, 1, '4xx 只发一次：重试三次也是同一个答案')

  world.state.calls.length = 0
  world.state.now += TTS_RING_RETRY_MS + 1
  world.state.failWith = () => new TtsRingError('HTTP 429：rate limited', 429)
  await assert.rejects(world.service.synthesize({ text: '限流。' }), /共试了 4 次/)
  assert.equal(world.state.calls.length, 4, '429 是暂时的：照常重试')
})

test('没配供应商 / 档绑定的渠道已不在合成链里：都显式报错，不悄悄改用别的环', async (t) => {
  const empty = makeWorld({ chain: [LEGACY_EDGE] })
  t.after(empty.cleanup)
  await assert.rejects(empty.service.synthesize({ text: '没人。' }), /语音合成未配置/)
  assert.deepEqual(empty.state.calls, [], '存量 Edge 环不算供应商')

  const ghost = makeWorld({ binding: { channelId: 'ghost', voiceIds: ['v'] } })
  t.after(ghost.cleanup)
  await assert.rejects(ghost.service.synthesize({ text: '一句。', slotId: 'home' }), /档绑定的 TTS 渠道「ghost」不在合成链里/)
  assert.deepEqual(ghost.state.calls, [], '不退到链首的音色')
})

// ---------------------------------------------------------------- 冷却

test('重试耗尽后该环冷却 60 秒：后面的句子直接回错，不再每句等满 30 秒', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  world.state.down.add('main')
  world.state.slow = true
  await assert.rejects(world.service.synthesize({ text: '第一句。' }), /共试了 4 次/)

  world.state.calls.length = 0
  await assert.rejects(world.service.synthesize({ text: '第二句。' }), /「main」超时后冷却中，60 秒后再试/)
  assert.deepEqual(world.state.calls, [], '冷却期内一个请求都不发')
  const skipped = world.service.trace().at(-1)
  assert.match(skipped.notes.join('；'), /跳过「main」：上次超时/)

  world.state.now += TTS_RING_RETRY_MS
  world.state.down.clear()
  world.state.slow = false
  const back = await world.service.synthesize({ text: '第二句。' })
  assert.equal(labelOf(back.bytes), 'v-main:第二句。', '冷却到期再问：好了就回到这把音色')
  assert.deepEqual(world.state.calls.map((call) => call.who), ['main'])
})

test('秒回的失败（限流 / 连接被重置）只冷却 10 秒', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  world.state.down.add('main')
  await assert.rejects(world.service.synthesize({ text: '快失败。' }), /共试了 4 次/)
  assert.equal(world.state.now - T0, 0, '四次都是秒回')

  world.state.calls.length = 0
  world.state.now += TTS_RING_RETRY_FAST_MS + 1
  await assert.rejects(world.service.synthesize({ text: '快失败。' }), /共试了 4 次/)
  assert.equal(world.state.calls.length, 4, '10 秒不够 60 秒，但快失败只冷却 10 秒：过了就回问')
})

test('同句缓存：主环成功过的句子直接命中，不发请求、不计频次', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const first = await world.service.synthesize({ text: '好呀。', slotId: 'home' })
  assert.equal(first.cached, false)
  assert.equal(labelOf(first.bytes), 'v-main:好呀。')
  world.state.calls.length = 0
  const second = await world.service.synthesize({ text: '好呀。', slotId: 'home' })
  assert.equal(second.cached, true)
  assert.deepEqual(world.state.calls, [])
  assert.equal(second.key, first.key, '缓存键跟实际出声的环 + 音色 + 文本')
})

// ---------------------------------------------------------------- 朗读前去括号（2026-12-21）

test('括号里的动作不念：送去供应商与缓存键的都是剥掉括号之后的话', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const first = await world.service.synthesize({ text: '没有，那是系统自动加载的……你眼花了吧（尾巴僵直）。' })
  assert.equal(world.state.calls.length, 1)
  assert.equal(world.state.calls[0].text, '没有，那是系统自动加载的……你眼花了吧。', '供应商只收到说出口的话')
  assert.equal(labelOf(first.bytes), 'v-main:没有，那是系统自动加载的……你眼花了吧。')
  const trace = world.service.trace()
  assert.equal(trace.at(-1).text, '没有，那是系统自动加载的……你眼花了吧。'.slice(0, 30), '留痕记的是实际送出去的文本')
  world.state.calls.length = 0
  // Web 朗读（客户端已剥）与桌宠（整句原样送来）念的是同一句话 → 同一个键，不重复合成。
  const second = await world.service.synthesize({ text: '没有，那是系统自动加载的……你眼花了吧。' })
  assert.equal(second.cached, true, '带动作的整句与已剥的净句共用一份缓存')
  assert.equal(second.key, first.key)
  assert.deepEqual(world.state.calls, [])
})

test('整句都是括号（没有可念的话）：默认不合成，显式回 TtsNothingToSpeakError——这不是合成失败', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  await assert.rejects(world.service.synthesize({ text: '（尾巴僵直）' }), TtsNothingToSpeakError)
  await assert.rejects(world.service.synthesize({ text: '（尾巴卷起来）\n（鼓腮帮子）', slotId: 'home' }), TtsNothingToSpeakError)
  assert.deepEqual(world.state.calls, [], '供应商一次都不问')
  assert.deepEqual(world.service.trace(), [], '不是一次合成尝试，不进留痕')
})

test('过渡口径：还不会剥括号的旧桌宠（lenientNothingToSpeak）送来整句括号 → 按原文合成，不回错', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  // 旧桌宠把「合成文本为空」的 502 当普通失败、退本地引擎把动作念出来还冒泡报错——回错比念动作更糟。
  const result = await world.service.synthesize({ text: '（尾巴僵直）', lenientNothingToSpeak: true })
  assert.equal(world.state.calls.length, 1)
  assert.equal(world.state.calls[0].text, '（尾巴僵直）')
  assert.equal(labelOf(result.bytes), 'v-main:（尾巴僵直）')
})

test('路由：声明了「客户端已剥括号」的请求整句都是括号 → 422 tts-nothing-to-speak；没声明的旧桌宠 → 200 按原文', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  api.state.calls.length = 0
  const declared = await api.call('POST', '/pet/v1/tts', { body: { text: '（尾巴僵直）' }, headers: { 'x-pet-strips-actions': '1' } })
  assert.equal(declared.status, 422, JSON.stringify(declared.body))
  assert.equal(declared.body.error.code, 'tts-nothing-to-speak', '不是 tts-failed：桌宠不必为此退本地引擎')
  assert.deepEqual(api.state.calls, [])
  const legacy = await api.call('POST', '/pet/v1/tts', { body: { text: '（尾巴僵直）' } })
  assert.equal(legacy.status, 200, JSON.stringify(legacy.body))
  assert.equal(api.state.calls.length, 1, '旧桌宠照旧拿到音频（过渡口径）')
  // 带动作的整句两头一样：都只念说出口的话。
  const mixed = await api.call('POST', '/pet/v1/tts', { body: { text: '你眼花了吧（尾巴僵直）。' }, headers: { 'x-pet-strips-actions': '1' } })
  assert.equal(mixed.status, 200)
  assert.equal(api.state.calls.at(-1).text, '你眼花了吧。')
})

test('QQ 语音回复：带动作的回复只念说出口的话（文字回复照旧带动作）', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  api.state.calls.length = 0
  const response = await api.call('POST', '/pet/v1/tts', { body: { text: '你、你说什么呢！（尾巴卷起来夹住自己）', session_id: 'sess-pet' } })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.equal(api.state.calls.length, 1)
  assert.equal(api.state.calls[0].text, '你、你说什么呢！')
  assert.equal(response.body.ringName.length > 0, true)
})

// ---------------------------------------------------------------- 已绑档：只认绑定的那一环

test('已绑档只走绑定的那一环：失败显式报错，不回链首', async (t) => {
  const world = makeWorld({ binding: { channelId: 'backup', voiceIds: ['v-slot'] } })
  t.after(world.cleanup)
  const ok = await world.service.synthesize({ text: '在吗。', slotId: 'home' })
  assert.equal(labelOf(ok.bytes), 'v-slot:在吗。', '档绑定的音色')
  assert.deepEqual(world.state.calls.map((call) => call.who), ['backup'], '全局链首不参与')

  world.state.calls.length = 0
  world.state.down.add('backup')
  await assert.rejects(world.service.synthesize({ text: '另一句。', slotId: 'home' }), /合成失败（backup，共试了 4 次）→ backup down/)
  assert.deepEqual(world.state.calls.map((call) => call.who), ['backup', 'backup', 'backup', 'backup'], '不会退到链首的音色')
})

test('绑定音色留空 = 用该供应商自己的音色；没带档的直接请求才允许 voice 覆盖链首', async (t) => {
  const world = makeWorld({ binding: { channelId: 'backup', voiceIds: [] } })
  t.after(world.cleanup)
  await world.service.synthesize({ text: '留空。', slotId: 'home' })
  assert.equal(world.state.calls.at(-1).voice, 'v-backup')

  await world.service.synthesize({ text: '直接请求。', voice: 'req-voice' })
  assert.equal(world.state.calls.at(-1).voice, 'req-voice', 'Web / 设置页这类不带档的请求可以指定音色')
  assert.equal(world.state.calls.at(-1).who, 'main', '没带档 = 链首')

  world.state.binding = undefined
  await world.service.synthesize({ text: '带档未绑。', slotId: 'home', voice: 'req-voice' })
  assert.equal(world.state.calls.at(-1).voice, 'v-main', '带了档就不让请求里的 voice 越过档的配置')
})

test('存量有序多绑定（D179，已退役）：读取时只认第一项', () => {
  assert.deepEqual(
    ttsBindingOf({ ttsBindings: [{ channelId: 'backup', voiceIds: ['a'] }, { channelId: 'main', voiceIds: [] }] }),
    { channelId: 'backup', voiceIds: ['a'] },
  )
  assert.deepEqual(
    ttsBindingOf({ ttsBinding: { channelId: 'main', voiceIds: [] }, ttsBindings: [{ channelId: 'backup', voiceIds: [] }] }),
    { channelId: 'main', voiceIds: [] },
    '单绑定优先',
  )
  assert.equal(ttsBindingOf({ ttsBindings: [] }), undefined)
  assert.equal(ttsBindingOf({ ttsBinding: { channelId: ' ', voiceIds: [] } }), undefined)
  assert.equal(ttsBindingOf(undefined), undefined)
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

test('缓存命中不占档的频次，重试后才成功的那次只计一次', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  const { service, state } = world

  await service.synthesize({ text: '计数。', slotId: 'home' })
  await service.synthesize({ text: '计数。', slotId: 'home' })
  assert.deepEqual(state.commits, ['home'])

  let left = 1
  const flaky = createTtsService({
    cfg: () => ({ ttsChain: [MAIN] }),
    gate: () => ({ allowed: true }),
    commit: (slotId) => state.commits.push(slotId),
    now: () => T0,
  }, async (ring, req) => {
    if (left > 0) {
      left -= 1
      throw new Error('抖一下')
    }
    return audio(`${ring.voice}:${req.text}`)
  })
  await flaky.synthesize({ text: '重试后成功。', slotId: 'home' })
  assert.equal(state.commits.length, 2, '一次合成（内部重试过）= 这个档的一次')
})

// ---------------------------------------------------------------- 留痕

test('留痕里的音色：音色 ID 原样；MiMo 克隆样本只记类型 / 长度 / 指纹', async (t) => {
  const sample = `data:audio/wav;base64,${'UklGR'.padEnd(200_000, 'A')}`
  const world = makeWorld({
    chain: [{ id: 'mimo-chat', channelId: 'mimo', baseUrl: 'https://api.xiaomimimo.com/v1', apiKey: 'k', apiKeyEnv: '', model: 'mimo-v2.5-tts-voiceclone', voice: sample, speed: 1 }],
  })
  t.after(world.cleanup)
  await world.service.synthesize({ text: '样本。' })
  const voice = world.service.trace().at(-1).voice
  assert.match(voice, /^sample:wav:200000:[0-9a-f]{8}$/)
  assert.ok(!voice.includes('UklG'), '整段样本不进留痕（它有上 MB，还会经诊断接口原样吐出去）')

  const plain = makeWorld()
  t.after(plain.cleanup)
  await plain.service.synthesize({ text: '普通音色。' })
  assert.equal(plain.service.trace().at(-1).voice, 'v-main')
})

test('失败也留痕：错误与抛出的一致、环为空、每一次尝试都在', async (t) => {
  const world = makeWorld()
  t.after(world.cleanup)
  world.state.down.add('main')
  await assert.rejects(world.service.synthesize({ text: '没人能合。', scope: '入口 pet-ai' }), /合成失败（main，共试了 4 次）/)
  const last = world.service.trace().at(-1)
  assert.equal(last.ring, '')
  assert.equal(last.scope, '入口 pet-ai')
  assert.equal(last.attempts, 4)
  assert.match(last.error, /main down/)
  assert.deepEqual(last.notes, [1, 2, 3, 4].map((n) => `「main」第 ${n} 次失败：main down`))
})

// ---------------------------------------------------------------- 路由：认 entry、403、502

function makeRouteApi() {
  const world = makeWorld()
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
    cfg: () => ({ ttsChain: [MAIN, BACKUP, LEGACY_EDGE] }),
    gate: (slotId) => {
      gated.push(slotId)
      return world.state.gate(slotId)
    },
    bindingOf: (slotId) => world.state.binding,
    commit: () => {},
    now: () => world.state.now,
  }, async (ring, req, attempt) => {
    const who = String(ring.channelId || ring.id)
    world.state.calls.push({ who, voice: ring.voice, text: req.text, attempt })
    if (world.state.down.has(who)) {
      if (world.state.slow) world.state.now += attempt.timeoutMs
      throw new Error(`${who} down`)
    }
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
  assert.equal(api.gated.length, gatesBefore, '入口没绑档 / 都不带 = 未绑档口径（合成链首），不报错、不进闸门')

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

test('合成路由：重试耗尽是 502 tts-failed（原因与次数原样带回）——桌宠据此改用本地引擎', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  api.state.down.add('main')

  const failed = await api.call('POST', '/pet/v1/tts', {
    body: { text: '没人能合。', entry: 'pet-shot' }, headers: { 'x-pet-client-id': 'pet' },
  })

  assert.equal(failed.status, 502)
  assert.equal(failed.body.error.code, 'tts-failed', '与 403 tts-disabled 分开：这个要回退本地引擎，那个只出文字')
  assert.match(failed.body.error.message, /合成失败（main，共试了 4 次）→ main down/)
  assert.deepEqual(api.state.calls.map((call) => call.who), ['main', 'main', 'main', 'main'], '不会换成第二个供应商出声')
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

test('带档的请求按档的绑定出声，留痕写明归属', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  api.state.binding = { channelId: 'backup', voiceIds: ['v-slot'] }
  const bound = await api.call('POST', '/pet/v1/tts', {
    body: { text: '档绑的一句。', session_id: 'sess-pet' }, headers: { 'x-pet-client-id': 'pet' },
  })
  assert.equal(bound.status, 200, JSON.stringify(bound.body))
  assert.equal(bound.body.ringName, 'backup', '响应里写明实际出声的环（桌宠据此记「语音来源」）')
  assert.equal(labelOf(await api.service.cached(bound.body.key)), 'v-slot:档绑的一句。')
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
  assert.equal(api.gated.at(-1), 'work', '会话认不出 → 入口 pet-shot 当前绑定的档')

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
  assert.deepEqual(trace.body.retry, {
    firstAttemptTimeoutMs: TTS_FIRST_ATTEMPT_TIMEOUT_MS,
    retryTimeoutMs: TTS_RETRY_TIMEOUT_MS,
    retries: TTS_RETRIES,
    totalBudgetMs: TTS_TIMEOUT_MS,
  }, '诊断接口把重试预算一并给出，对账时知道「等了多久算失败」')
})

test('留痕：这句是谁念的、失败的那句重试了几次、冷却期内为什么没发请求，都查得到', async (t) => {
  const api = makeRouteApi()
  t.after(api.cleanup)
  const post = (body) => api.call('POST', '/pet/v1/tts', { body, headers: { 'x-pet-client-id': 'pet' } })

  const ok = await post({ text: '这句是谁念的。', session_id: 'sess-pet' })
  assert.equal(ok.body.ringName, 'main')
  assert.match((await api.call('GET', '/pet/v1/debug/tts-trace')).body.trace.at(-1).scope, /会话 sess-pet → pet-ai/)

  api.state.down.add('main')
  const failed = await post({ text: '失败的那句。', session_id: 'sess-pet' })
  assert.equal(failed.status, 502)
  let events = (await api.call('GET', '/pet/v1/debug/tts-trace')).body.trace.filter((event) => event.text === '失败的那句。')
  assert.equal(events.length, 1)
  assert.equal(events[0].ring, '')
  assert.equal(events[0].attempts, 4)
  assert.equal(events[0].notes.length, 4, '留痕：每一次失败的原因')

  const cooled = await post({ text: '失败的那句。', session_id: 'sess-pet' })
  assert.equal(cooled.status, 502)
  events = (await api.call('GET', '/pet/v1/debug/tts-trace')).body.trace.filter((event) => event.text === '失败的那句。')
  assert.equal(events.length, 2)
  assert.equal(events[1].attempts, 0, '冷却期内没发请求')
  assert.match(events[1].notes.join('；'), /跳过「main」/, '留痕：这一句为什么没问供应商')
  assert.match(events[1].error, /冷却中，10 秒后再试/)

  api.state.down.delete('main')
  api.state.now += TTS_RING_RETRY_FAST_MS + 1
  const back = await post({ text: '失败的那句。', session_id: 'sess-pet' })
  assert.equal(back.body.ringName, 'main', '秒回的失败只冷却 10 秒：过了就回到这把音色')
})
