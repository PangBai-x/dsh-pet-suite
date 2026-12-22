/**
 * QQ 主动发送（R26 主动唤醒的 QQ 投递面）：入口 → 对端的解析、忙线窗的占与放、
 * 不带 msg_id 的发送、字数按档级上限截断、发不了时显式给原因；主动消息跟随 QQ 行的
 * 输出模式（text / voice / text+voice，语音失败补文本）；群里任何消息都通知主动唤醒
 * 「有人在说话」。
 *
 * 假传输直接挂在 impl.transports 上（不出网）；主人消息走真实 handleFrame 管线。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

import { ChatHub } from '../package/dist/chat.js'
import { encodeWavPcm16 } from '../package/dist/silk.js'
import { setTtsService } from '../package/dist/tts.js'
import { QqServiceImpl, normalizeQqConfig } from '../package/dist/qq.js'

/** 本机 .venv 内嵌 ffmpeg（imageio-ffmpeg），无系统安装；不在则跳过转码类用例（qq.test.mjs 同款）。 */
const FFMPEG_PATH = (() => {
  try {
    const dir = fileURLToPath(new URL('../../.venv/Lib/site-packages/imageio_ffmpeg/binaries', import.meta.url))
    for (const name of readdirSync(dir)) {
      if (/^ffmpeg-.*\.exe$/.test(name)) return join(dir, name)
    }
  } catch {
    /* venv 不在 = 跳过 */
  }
  return null
})()

function sinePcm(freq, seconds, rate) {
  const out = new Int16Array(Math.floor(seconds * rate))
  for (let i = 0; i < out.length; i += 1) out[i] = Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 6000)
  return out
}

/** 产真 WAV 的假 TTS（ffmpeg 管道能读出）；记下每次合成的请求。 */
function fakeTts(captured) {
  return {
    synthesize: async (req) => {
      captured.push(req)
      return { bytes: encodeWavPcm16(sinePcm(300, 0.25, 16000), 16000), key: 'k', cached: false, ms: 1, ring: 'fake' }
    },
  }
}

function fakeTransport(name) {
  return {
    name,
    sent: [],
    async sendPrivateText(target, text, opts) { this.sent.push({ kind: 'private', target, text, msgId: opts?.msgId }) },
    async sendGroupText(target, text, opts) { this.sent.push({ kind: 'group', target, text, msgId: opts?.msgId }) },
    async sendPrivateRecord(target, file, opts) { this.sent.push({ kind: 'private-record', target, msgId: opts?.msgId, file }) },
    async sendGroupRecord(target, file, opts) { this.sent.push({ kind: 'group-record', target, msgId: opts?.msgId, file }) },
  }
}

function makeService({ onebot = true, official = true, adminQqs = [10000], ownerOpenids = ['openid-A'], replyCharLimit, outputMode = 'text', ffmpegPath = '' } = {}) {
  const prompts = []
  const card = { id: 'card-1', name: '卡', personaPrompt: 'x', version: 1, createdAt: 0, updatedAt: 0 }
  const data = {
    cards: { 'card-1': card },
    slots: { s: { id: 's', name: '档', mainCardId: 'card-1', capabilities: {}, createdAt: 0, ...(replyCharLimit ? { replyCharLimit } : {}) } },
    bindings: {
      'qq-private': { slotId: 's', cardId: 'card-1' },
      'qq-group:999999': { slotId: 's', cardId: 'card-1' },
      'qq-official-group:G-OPENID': { slotId: 's', cardId: 'card-1' },
    },
    sessionMap: {},
    frequency: {},
  }
  const core = {
    chat: new ChatHub(),
    store: { get: () => data, binding: (entry) => data.bindings[entry] },
    config: () => ({ sttChain: [], chatChain: [], toolWhitelist: [], channelDefaults: {} }),
    checkSlotFrequency: () => ({ allowed: true }),
    commitSlotFrequency: () => {},
    sessions: { resolve: async () => ({ sessionId: 'sess-1', created: false }) },
  }
  const logs = []
  const ctx = {
    logger: { info: (m) => logs.push(String(m)), warn: (m) => logs.push(`WARN ${String(m)}`) },
    sessionController: { prompt: async (req) => { prompts.push(req) } },
    on: () => ({}),
    effect: () => {},
  }
  const cfg = normalizeQqConfig({
    onebot: { enabled: false },
    official: { enabled: false, ownerOpenids },
    adminQqs,
    groupLinks: [{ openid: 'G-OPENID', groupId: '999999' }],
    gate: { requireAt: true, perGroupPerMinute: 6, userCooldownSec: 60, voicePerGroupPerMinute: 3 },
    outputMode,
    ffmpegPath,
    unboundNotice: false,
  })
  const impl = new QqServiceImpl(core, ctx, core.chat, cfg)
  const onebotTransport = onebot ? fakeTransport('onebot') : null
  const officialTransport = official ? fakeTransport('official') : null
  impl.transports = { onebot: onebotTransport, official: officialTransport }
  return { impl, core, prompts, logs, onebotTransport, officialTransport }
}

/** 替宿主把一回合从落位走到收尾（qq.test.mjs 同款）。 */
function driveGeneration(hub, sessionId, requestId, text = '好的呀') {
  hub.onSessionEvent({ id: sessionId }, { type: 'agent/inbox/spliced', data: { inserted: [{ source: { rpcId: requestId } }] } })
  hub.onSessionEvent({ id: sessionId }, { type: 'turn/start', data: { turn: 1 } })
  hub.onStream({ session: { id: sessionId } }, { type: 'start', turn: 1, attemptId: 'a1' })
  hub.onStream({ session: { id: sessionId } }, { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text } })
  hub.onSessionEvent({ id: sessionId }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
}

async function waitFor(fn, { timeout = 2_000, step = 10 } = {}) {
  const start = Date.now()
  for (;;) {
    if (fn()) return
    if (Date.now() - start > timeout) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, step))
  }
}

const privFrame = (userId, messageId, text) => ({ post_type: 'message', message_type: 'private', self_id: 888, user_id: userId, message_id: messageId, message: text })
const groupFrame = (userId, messageId, text, groupId = 999999) => ({ post_type: 'message', message_type: 'group', self_id: 888, user_id: userId, group_id: groupId, message_id: messageId, message: text })

/* ── R26 追加：主动消息跟随 QQ 行的输出模式 ─────────────────────────────── */

test('主动消息跟随 QQ 输出模式：voice = 只发 record；text+voice = 先文本后 record；都不带 msg_id，TTS 按这条对话所属的档计', { skip: FFMPEG_PATH ? false : 'venv ffmpeg 不在' }, async () => {
  const ttsCalls = []
  setTtsService(fakeTts(ttsCalls))
  try {
    const voice = makeService({ outputMode: 'voice', ffmpegPath: FFMPEG_PATH })
    const result = await voice.impl.sendProactive('qq-group:999999', '晚上好呀')
    assert.deepEqual(voice.onebotTransport.sent.map((s) => [s.kind, s.target, s.msgId]), [['group-record', 999999, undefined]], 'voice：只发语音，不带 msg_id')
    assert.match(voice.onebotTransport.sent[0].file, /^base64:\/\//)
    assert.deepEqual(result, { mode: 'voice', voiceError: '' })
    assert.equal(ttsCalls.length, 1)
    assert.equal(ttsCalls[0].slotId, 's', '语音按这条对话所属的档计 D22 tts 闸门（与聊天回复同口径）')
    assert.equal(ttsCalls[0].text, '晚上好呀')

    const both = makeService({ outputMode: 'text+voice', ffmpegPath: FFMPEG_PATH })
    await both.impl.sendProactive('qq-group:999999', '晚上好呀')
    assert.deepEqual(both.onebotTransport.sent.map((s) => [s.kind, s.msgId]), [['group', undefined], ['group-record', undefined]], 'text+voice：先文本后语音')

    const viaOfficial = makeService({ outputMode: 'voice', ffmpegPath: FFMPEG_PATH, onebot: false })
    await viaOfficial.impl.sendProactive('qq-group:999999', '晚上好呀')
    assert.deepEqual(viaOfficial.officialTransport.sent.map((s) => [s.kind, s.target, s.msgId]), [['group-record', 'G-OPENID', undefined]], '官方 Bot：不带 msg_id')

    const text = makeService({ outputMode: 'text', ffmpegPath: FFMPEG_PATH })
    await text.impl.sendProactive('qq-group:999999', '在忙吗')
    assert.deepEqual(text.onebotTransport.sent.map((s) => s.kind), ['group'], 'text 模式照旧只发文本')
    assert.equal(ttsCalls.length, 3, 'text 模式不合成语音（前面 voice / text+voice / 官方 voice 各一次）')
  } finally {
    setTtsService(undefined)
  }
})

test('主动消息的语音失败走聊天回复同一条降级路（红线 7）：voice 模式补发文本并留痕；text+voice 只留痕不重发', async () => {
  setTtsService(undefined) // 没有 TTS 服务 = 语音一定发不出
  try {
    const voice = makeService({ outputMode: 'voice' })
    const result = await voice.impl.sendProactive('qq-group:999999', '在吗')
    assert.deepEqual(voice.onebotTransport.sent.map((s) => [s.kind, s.msgId]), [['group', undefined]], '语音发不出 → 补发文本')
    assert.match(result.voiceError, /语音合成不可用/, '把原因带回去（调用方落状态 + 审计）')
    assert.ok(voice.logs.some((m) => m.includes('语音回复失败') && m.includes('降级补发文本')), `应留痕：${voice.logs.join(' | ')}`)

    const both = makeService({ outputMode: 'text+voice' })
    const r2 = await both.impl.sendProactive('qq-group:999999', '在吗')
    assert.deepEqual(both.onebotTransport.sent.map((s) => s.kind), ['group'], '文本已经发了，语音失败只留痕')
    assert.match(r2.voiceError, /语音合成不可用/)
    assert.equal(both.logs.some((m) => m.includes('降级补发文本')), false, 'text+voice 不算降级（文本本来就发）')
  } finally {
    setTtsService(undefined)
  }
})

test('群里任何人的消息都通知主动唤醒「有人在说话」（含没 @ 她的普通聊天）；私聊与未绑档不通知', async () => {
  const world = makeService()
  const seen = []
  world.core.proactive = { noteActivity: (entry, at) => seen.push({ entry, at }) }
  // 他人普通聊天（没 @ 她）：「仅 @ 触发」开着，进不了会话——但群里有人在说话
  await world.impl.handleFrame(groupFrame(20001, 701, '今天好冷'))
  // 主人 @ 她：会进会话，这里同样通知一次（多记一次无害，时间戳语义相同）
  await world.impl.handleFrame(groupFrame(10000, 702, '[CQ:at,qq=888] 在吗'))
  // 陌生人的私聊（未绑档）：不是群，不通知
  await world.impl.handleFrame(privFrame(20002, 703, '在吗'))
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(seen.map((s) => s.entry), ['qq-group:999999', 'qq-group:999999'])
  assert.ok(seen.every((s) => Number.isFinite(s.at) && s.at > 0))
})

test('对端解析：群入口按在跑的传输走；两条传输都没起来 / 没配对应关系 = 显式原因', () => {
  const both = makeService().impl
  assert.deepEqual(both.proactiveCapability('qq-group:999999'), { ok: true })
  assert.deepEqual(both.proactiveCapability('qq-official-group:G-OPENID'), { ok: true })
  assert.deepEqual(both.proactiveCapability('dm:42'), { ok: false, reason: '非主人的私聊不主动发消息' })
  assert.equal(both.proactiveCapability('pet-ai').ok, false, '桌宠入口不走 QQ')

  const onlyOfficial = makeService({ onebot: false }).impl
  assert.deepEqual(onlyOfficial.proactiveCapability('qq-group:999999'), { ok: true }, 'OneBot 没在跑 → 按 groupLinks 走官方')
  assert.equal(onlyOfficial.proactiveCapability('qq-official-group:G-OPENID').ok, true)
  assert.equal(onlyOfficial.proactiveCapability('qq-official-group:UNKNOWN').ok, true)

  const onlyOnebot = makeService({ official: false }).impl
  assert.equal(onlyOnebot.proactiveCapability('qq-official-group:G-OPENID').ok, false)
  assert.match(onlyOnebot.proactiveCapability('qq-official-group:G-OPENID').reason, /官方 Bot 传输未运行/)

  const none = makeService({ onebot: false, official: false }).impl
  assert.match(none.proactiveCapability('qq-group:999999').reason, /传输都未运行/)
})

test('主人私聊：两条传输都在跑且没收到过私聊 = 不知道发谁；只开一条 = 取它的第一个主人；收到过 = 发给最近那位', async () => {
  const both = makeService().impl
  const unknown = both.proactiveCapability('qq-private')
  assert.equal(unknown.ok, false)
  assert.match(unknown.reason, /不知道/)

  const onlyOfficial = makeService({ onebot: false })
  assert.equal(onlyOfficial.impl.proactiveCapability('qq-private').ok, true)
  await onlyOfficial.impl.sendProactive('qq-private', '在忙吗')
  assert.deepEqual(onlyOfficial.officialTransport.sent, [{ kind: 'private', target: 'openid-A', text: '在忙吗', msgId: undefined }], '官方：不带 msg_id = 主动消息')

  const onlyOnebot = makeService({ official: false })
  await onlyOnebot.impl.sendProactive('qq-private', '在忙吗')
  assert.deepEqual(onlyOnebot.onebotTransport.sent, [{ kind: 'private', target: 10000, text: '在忙吗', msgId: undefined }])

  const noOwner = makeService({ official: false, adminQqs: [] }).impl
  assert.match(noOwner.proactiveCapability('qq-private').reason, /未配置管理员 QQ 号/)

  // 主人从 OneBot 发来一条私聊 → 之后主动私聊走 OneBot 发给这位（哪怕官方也在跑）
  const world = makeService()
  await world.impl.handleFrame(privFrame(10000, 501, '你好'))
  await waitFor(() => world.prompts.length === 1)
  driveGeneration(world.core.chat, 'sess-1', 'pet-qq-501')
  await waitFor(() => world.impl.status().counters.replied === 1)
  assert.equal(world.impl.proactiveCapability('qq-private').ok, true)
  await world.impl.sendProactive('qq-private', '想起你了')
  const proactive = world.onebotTransport.sent.at(-1)
  assert.deepEqual(proactive, { kind: 'private', target: 10000, text: '想起你了', msgId: undefined })
  assert.equal(world.onebotTransport.sent[0].msgId, '501', '被动回复照旧带 msg_id（对照）')
  assert.equal(world.officialTransport.sent.length, 0)
})

test('发群：OneBot 发数字群号；字数按档级回复上限截；发不了抛错不静默', async () => {
  const world = makeService({ replyCharLimit: 12 })
  const source = '今天过得怎么样呀，想跟你说说话'
  await world.impl.sendProactive('qq-group:999999', source)
  assert.equal(world.onebotTransport.sent.length, 1)
  const out = world.onebotTransport.sent[0]
  assert.equal(out.kind, 'group')
  assert.equal(out.target, 999999)
  assert.equal(out.msgId, undefined)
  assert.ok(out.text.length <= 12, `应截到 12 字内，实际 ${out.text.length}`)
  assert.ok(source.startsWith(out.text), '从开头截（句读处收口）')
  assert.equal(world.impl.status().counters.replied, 1)

  const viaOfficial = makeService({ onebot: false })
  await viaOfficial.impl.sendProactive('qq-group:999999', '晚上好')
  assert.deepEqual(viaOfficial.officialTransport.sent, [{ kind: 'group', target: 'G-OPENID', text: '晚上好', msgId: undefined }])

  const broken = makeService()
  broken.impl.transports = { onebot: null, official: null }
  await assert.rejects(broken.impl.sendProactive('qq-group:999999', '嗨'), /传输都未运行/)
})

test('忙线窗：闲时能占到；正忙不抢；期间主人发来的消息在放窗后接着处理', async () => {
  const world = makeService()
  assert.equal(world.impl.proactiveAcquire('qq-private'), true)
  assert.equal(world.impl.proactiveAcquire('qq-private'), false, '已在途 = 不抢')
  // 主动回合进行中，主人发来一条 → 闸门记成待办，不另起回合
  await world.impl.handleFrame(privFrame(10000, 601, '我刚回来'))
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(world.prompts.length, 0, '忙线窗内主人消息先排着')
  assert.equal(world.impl.proactiveCapability('qq-private').ok, true, '占窗不影响能不能发')
  // 放窗 → 主人待办接着走（它自己再把窗占上）
  world.impl.proactiveRelease('qq-private')
  await waitFor(() => world.prompts.length === 1)
  assert.equal(world.prompts[0].requestId, 'pet-qq-601')
  assert.equal(world.impl.proactiveAcquire('qq-private'), false, '主人的回合在途 = 窗又被占上')
  driveGeneration(world.core.chat, 'sess-1', 'pet-qq-601')
  await waitFor(() => world.impl.status().counters.replied === 1)
  assert.equal(world.impl.proactiveAcquire('qq-private'), true, '主人回合结束 → 窗空出来')
  world.impl.proactiveRelease('qq-private')
  // 没有待办时放窗不出事
  assert.doesNotThrow(() => world.impl.proactiveRelease('qq-group:999999'))
})
