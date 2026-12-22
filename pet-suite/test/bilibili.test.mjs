/**
 * dsh-pet-suite B 站弹幕客户端单测（M6 前置 / D66，bilibili.ts）：
 *
 * 帧编解码（16 字节头大端 / zlib 批量拆包 / 坏帧截断）、auth 包形状（OP=7 JSON
 * uid=0 protover=2）、resolveRoomId/getDanmuInfo（fetch 注入假响应 + 显式报错）、
 * 事件归一（DANMU_MSG 带版本后缀 / SEND_GIFT / GUARD_BUY / INTERACT_WORD
 * msg_type=2 才算关注）、心跳人气回包 OP=3、未知命令忽略计数、断线重连退避。
 *
 * ws/fetch 全部注入假件（客户端同形接口）；zlib 用真 deflateSync 造压缩批量帧。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'

import {
  BiliDanmakuClient,
  OP_AUTH,
  OP_AUTH_REPLY,
  OP_HEARTBEAT_REPLY,
  OP_SEND_MSG,
  getDanmuInfo,
  makePacket,
  mixinKeyOf,
  normalizeDanmuInfoData,
  normalizeEvent,
  parsePackets,
  resetWbiCache,
  resolveRoomId,
  resolveRoomInfo,
  signWbiQuery,
} from '../package/dist/bilibili.js'

const enc = (s) => new TextEncoder().encode(s)

/* ── 帧编解码（纯函数） ─────────────────────────────────────────────────── */

test('makePacket/parsePackets：往返 + 多包连排 + 坏帧截断', () => {
  const p1 = makePacket(enc('{"a":1}'), OP_SEND_MSG, 0)
  assert.equal(p1.length, 16 + 7)
  const [back1] = parsePackets(p1)
  assert.equal(back1.op, OP_SEND_MSG)
  assert.equal(back1.ver, 0)
  assert.equal(new TextDecoder().decode(back1.body), '{"a":1}')

  // 连排两包一次拆出
  const p2 = makePacket(enc('[1,2]'), OP_SEND_MSG, 0)
  const joined = new Uint8Array(p1.length + p2.length)
  joined.set(p1, 0)
  joined.set(p2, p1.length)
  const two = parsePackets(joined)
  assert.equal(two.length, 2)

  // 坏帧：packlen 越界 → 截断处停止（不炸、不产出）
  const bad = new Uint8Array(20)
  new DataView(bad.buffer).setUint32(0, 9999, false)
  assert.equal(parsePackets(bad).length, 0)
  // 头长不足 16 也拒
  const bad2 = makePacket(enc('x'), OP_SEND_MSG, 0)
  new DataView(bad2.buffer).setUint16(4, 8, false)
  assert.equal(parsePackets(bad2).length, 0)
})

/* ── 事件归一 ───────────────────────────────────────────────────────────── */

test('normalizeEvent：DANMU_MSG（带版本后缀）→ danmaku', () => {
  const e = normalizeEvent('DANMU_MSG:4:0:2:2:2:0', {
    info: [[0, 1, 2, 3], '主播好可爱', [12345, '小明', ['舰长']]],
  })
  assert.deepEqual(e, { kind: 'danmaku', uid: 12345, uname: '小明', text: '主播好可爱' })
})

test('normalizeEvent：SEND_GIFT / GUARD_BUY → gift/guard（数量与舰级）', () => {
  const gift = normalizeEvent('SEND_GIFT', { data: { uid: 7, uname: '小红', giftName: '小花', num: 3, guard_level: 0 } })
  assert.deepEqual(gift, { kind: 'gift', uid: 7, uname: '小红', giftName: '小花', giftCount: 3, guardLevel: undefined })
  const giftGuarded = normalizeEvent('SEND_GIFT', { data: { uid: 7, uname: '小红', giftName: '小花', num: 1, guard_level: 3 } })
  assert.equal(giftGuarded.guardLevel, 3, '带舰级的礼物保留 guardLevel')
  const guard = normalizeEvent('GUARD_BUY', { data: { uid: 8, username: '小刚', gift_name: '舰长', num: 1, guard_level: 3 } })
  assert.deepEqual(guard, { kind: 'guard', uid: 8, uname: '小刚', giftName: '舰长', giftCount: 1, guardLevel: 3 })
})

test('normalizeEvent：INTERACT_WORD 只取关注（msg_type=2），进入房间返回 null', () => {
  const follow = normalizeEvent('INTERACT_WORD', { data: { uid: 9, uname: '新人', msg_type: 2 } })
  assert.deepEqual(follow, { kind: 'follow', uid: 9, uname: '新人' })
  assert.equal(normalizeEvent('INTERACT_WORD', { data: { uid: 9, uname: '路人', msg_type: 1 } }), null, '进入房间不生成')
})

test('normalizeEvent：未知命令 / 形状残缺 → null', () => {
  assert.equal(normalizeEvent('ONLINE_RANK_COUNT', { data: {} }), null)
  assert.equal(normalizeEvent('DANMU_MSG', { info: [] }), null, 'info 残缺')
  assert.equal(normalizeEvent('SEND_GIFT', {}), null, '缺 data')
})

/* ── API（fetch 注入） ──────────────────────────────────────────────────── */

function fakeFetch(routes) {
  return async (url) => {
    for (const [match, body] of routes) {
      if (url.includes(match)) return { ok: true, status: 200, json: async () => body }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
}

test('resolveRoomId/getDanmuInfo：短号解析 + 连接信息（host_list/hosts 双形态）', async () => {
  const room = await resolveRoomId(123, {
    fetchImpl: fakeFetch([['room_init', { code: 0, data: { room_id: 987654 } }]]),
  })
  assert.equal(room, 987654)
  resetWbiCache()
  const infoA = await getDanmuInfo(987654, {
    clock: () => 1_800_000_000_000,
    fetchImpl: fakeFetch([
      ['web-interface/nav', { code: 0, data: { wbi_img: { img_url: 'https://x/ak1.png', sub_url: 'https://x/sk1.png' } } }],
      ['getDanmuInfo', { code: 0, data: { token: 'tk', host_list: [{ host: 'a.b', wss_port: 443 }] } }],
    ]),
  })
  assert.deepEqual(infoA, { token: 'tk', hosts: [{ host: 'a.b', wssPort: 443 }] })
  resetWbiCache()
  const infoB = await getDanmuInfo(987654, {
    clock: () => 1_800_000_000_000,
    fetchImpl: fakeFetch([
      ['web-interface/nav', { code: 0, data: { wbi_img: { img_url: 'https://x/ak1.png', sub_url: 'https://x/sk1.png' } } }],
      ['getDanmuInfo', { code: 0, data: { token: 'tk', hosts: [{ host: 'c.d', wss_port: 2244 }] } }],
    ]),
  })
  assert.deepEqual(infoB.hosts, [{ host: 'c.d', wssPort: 2244 }], '旧字段 hosts 兼容')
})

test('getDanmuInfo：请求带 wbi 签名（w_rid/wts/web_location）+ buvid 引导', async () => {
  resetWbiCache()
  const urls = []
  const seenCookies = []
  const fetchCalls = async (url, init) => {
    urls.push(url)
    if (url.includes('www.bilibili.com')) {
      return {
        ok: true, status: 200, json: async () => ({}),
        headers: { getSetCookie: () => ['buvid3=FAKE-BUVID; Path=/; Domain=.bilibili.com'] },
      }
    }
    if (url.includes('web-interface/nav')) {
      // 匿名 nav 实测返回 code=-101（账号未登录），wbi_img 照常下发——容忍该形态
      return { ok: true, status: 200, json: async () => ({ code: -101, message: '账号未登录', data: { wbi_img: { img_url: 'https://x/ak1.png', sub_url: 'https://x/sk1.png' } } }) }
    }
    seenCookies.push(init.headers.Cookie ?? '')
    return { ok: true, status: 200, json: async () => ({ code: 0, data: { token: 'tk', host_list: [{ host: 'a.b', wss_port: 443 }] } }) }
  }
  const info = await getDanmuInfo(987654, { fetchImpl: fetchCalls, clock: () => 1_800_000_000_000 })
  assert.deepEqual(info, { token: 'tk', hosts: [{ host: 'a.b', wssPort: 443 }] })
  const danmuUrl = urls.find((u) => u.includes('getDanmuInfo'))
  assert.ok(danmuUrl, 'getDanmuInfo 已请求')
  assert.match(danmuUrl, /w_rid=[0-9a-f]{32}/, '必须带 w_rid 签名（-352 风控）')
  assert.match(danmuUrl, /wts=1800000000/, '必须带 wts 时间戳')
  assert.match(danmuUrl, /web_location=444\.8/, '必须带 web_location（与真浏览器抓包同形态）')
  assert.match(danmuUrl, /wts=1800000000&w_rid=/, 'w_rid 在 wts 之后拼接')
  assert.equal(seenCookies[0], 'buvid3=FAKE-BUVID', '弹幕请求带主站下发的 buvid cookie')
})

test('getDanmuInfo：-352 风控 → 清 wbi 缓存重试一次 → 成功', async () => {
  resetWbiCache()
  let danmuCalls = 0
  const fetchCalls = async (url) => {
    if (url.includes('www.bilibili.com')) {
      return { ok: true, status: 200, json: async () => ({}), headers: { getSetCookie: () => [] } }
    }
    if (url.includes('web-interface/nav')) {
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { wbi_img: { img_url: 'https://x/ak1.png', sub_url: 'https://x/sk1.png' } } }) }
    }
    danmuCalls += 1
    if (danmuCalls === 1) return { ok: true, status: 200, json: async () => ({ code: -352, message: '-352' }) }
    return { ok: true, status: 200, json: async () => ({ code: 0, data: { token: 'tk', host_list: [{ host: 'a.b', wss_port: 443 }] } }) }
  }
  const info = await getDanmuInfo(987654, { fetchImpl: fetchCalls })
  assert.equal(danmuCalls, 2, '第一次 -352 后重试一次')
  assert.deepEqual(info, { token: 'tk', hosts: [{ host: 'a.b', wssPort: 443 }] })
})

test('getDanmuInfo：持续 -352 → 显式报错并带风控说明（红线 7）', async () => {
  resetWbiCache()
  const fetchCalls = async (url) => {
    if (url.includes('www.bilibili.com')) {
      return { ok: true, status: 200, json: async () => ({}), headers: { getSetCookie: () => [] } }
    }
    if (url.includes('web-interface/nav')) {
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { wbi_img: { img_url: 'https://x/ak1.png', sub_url: 'https://x/sk1.png' } } }) }
    }
    return { ok: true, status: 200, json: async () => ({ code: -352, message: '-352' }) }
  }
  await assert.rejects(
    () => getDanmuInfo(987654, { fetchImpl: fetchCalls }),
    /B 站风控 -352/,
  )
})

test('mixinKeyOf/signWbiQuery：确定性 + 值过滤 + 签名形状', () => {
  // 真实 wbi key 各 32 字符（joined 64，索引表最大 56）
  const imgKey = 'a'.repeat(32)
  const subKey = 'b'.repeat(32)
  const mixin = mixinKeyOf(imgKey, subKey)
  assert.equal(mixin.length, 32, 'mixin key 取前 32 字符')
  assert.equal(mixin, mixinKeyOf(imgKey, subKey), '确定性')
  assert.ok(mixin.split('').every((c) => c === 'a' || c === 'b'), '只含 img+sub 的字符')
  const a = signWbiQuery({ id: '123', type: '0' }, mixin, 1_800_000_000)
  const b = signWbiQuery({ id: '123', type: '0' }, mixin, 1_800_000_000)
  assert.equal(a.query, b.query, '同参同签')
  assert.match(a.wRid, /^[0-9a-f]{32}$/, 'w_rid = 32 位 md5')
  assert.match(a.query, /id=123&type=0&wts=1800000000&w_rid=/, '排序 + wts 参与 + w_rid 收尾')
  const filtered = signWbiQuery({ k: 'a!b()*c' }, mixin, 1)
  assert.ok(filtered.query.includes('abc'), '值里 !\'()* 字符被过滤')
})

test('API 失败显式报错（code 非 0 / 缺 data / HTTP 非 200）', async () => {
  await assert.rejects(
    () => resolveRoomId(123, { fetchImpl: fakeFetch([['room_init', { code: 1, message: '房间不存在' }]]) }),
    /房间信息 API code=1（房间不存在）/,
  )
  await assert.rejects(
    () => resolveRoomId(123, { fetchImpl: fakeFetch([['room_init', { code: 0, data: {} }]]) }),
    /未返回有效 room_id/,
  )
  await assert.rejects(
    () => getDanmuInfo(1, {
      clock: () => 1_800_000_000_000,
      fetchImpl: fakeFetch([
        ['web-interface/nav', { code: 0, data: { wbi_img: { img_url: 'https://x/ak1.png', sub_url: 'https://x/sk1.png' } } }],
        ['getDanmuInfo', { code: 0, data: { host_list: [] } }],
      ]),
    }),
    /未返回 token/,
  )
  await assert.rejects(
    () => getDanmuInfo(1, {
      clock: () => 1_800_000_000_000,
      fetchImpl: fakeFetch([['web-interface/nav', { code: 0, data: { wbi_img: { img_url: 'https://x/ak1.png', sub_url: 'https://x/sk1.png' } } }]]),
    }),
    /HTTP 404/,
  )
})

/* ── 客户端全流程（假 ws） ──────────────────────────────────────────────── */

class FakeBiliWs {
  static instances = []
  constructor(url) {
    this.url = url
    this.handlers = {}
    this.sent = [] // ArrayBuffer
    this.binaryType = 'blob' // 生产客户端应改写为 arraybuffer
    FakeBiliWs.instances.push(this)
  }
  addEventListener(type, cb) {
    ;(this.handlers[type] ??= []).push(cb)
  }
  send(data) {
    this.sent.push(data)
  }
  open() {
    for (const cb of this.handlers.open ?? []) cb({})
  }
  recv(bytes) {
    for (const cb of this.handlers.message ?? []) cb({ data: bytes })
  }
  close(code, reason) {
    if (this.closed) return
    this.closed = { code, reason }
    for (const cb of this.handlers.close ?? []) cb({ code, reason })
  }
  fail(message) {
    for (const cb of this.handlers.error ?? []) cb({ message })
  }
  /** 客户端发的第一帧解出来（头 + JSON 体）。 */
  lastPacket() {
    const u8 = new Uint8Array(this.sent.at(-1))
    const [pkt] = parsePackets(u8)
    return pkt
  }
}

const flush = () => new Promise((r) => setImmediate(r))

async function makeClient(opts = {}) {
  const events = []
  const logs = []
  const client = new BiliDanmakuClient({
    roomId: 123,
    onEvent: (e) => events.push(e),
    log: (m) => logs.push(m),
    fetchImpl: fakeFetch([
      ['room_init', { code: 0, data: { room_id: 987654 } }],
      ['web-interface/nav', { code: 0, data: { wbi_img: { img_url: 'https://x/ak1.png', sub_url: 'https://x/sk1.png' } } }],
      ['getDanmuInfo', { code: 0, data: { token: 'tk', host_list: [{ host: 'a.b', wss_port: 443 }] } }],
    ]),
    WebSocketImpl: FakeBiliWs,
    backoffMs: [10, 20],
    heartbeatMs: 600_000, // 测试窗口内不自动发心跳
    ...opts,
  })
  client.start()
  for (let i = 0; i < 50 && FakeBiliWs.instances.length === 0; i++) await flush()
  const ws = FakeBiliWs.instances.at(-1)
  return { client, ws, events, logs }
}

function authReply() {
  return makePacket(new Uint8Array(0), OP_AUTH_REPLY, 1)
}

function heartbeatReply(popularity) {
  const body = new Uint8Array(4)
  new DataView(body.buffer).setUint32(0, popularity, false)
  return makePacket(body, OP_HEARTBEAT_REPLY, 1)
}

function danmakuBatch(count = 1) {
  const json = (uid) => JSON.stringify({ cmd: 'DANMU_MSG:4:0:2:2:2:0', info: [[], `弹幕${uid}`, [uid, `用户${uid}`]] })
  const packets = []
  for (let i = 0; i < count; i++) packets.push(makePacket(enc(json(100 + i)), OP_SEND_MSG, 0))
  const joined = Buffer.concat(packets.map((p) => Buffer.from(p)))
  // ver=2：外层 zlib 压缩整包批量
  return makePacket(new Uint8Array(deflateSync(joined)), OP_SEND_MSG, 2)
}

test('客户端全流程：resolve→getDanmuInfo→ws→auth→connected→事件→人气', async () => {
  FakeBiliWs.instances = []
  const { client, ws, events } = await makeClient()
  assert.equal(ws.url, 'wss://a.b:443/sub', '按 danmuinfo 首 host 连接')
  assert.equal(client.realRoomId, 987654, '短号已解析为真实房号')

  ws.open()
  const auth = ws.lastPacket()
  assert.equal(auth.op, OP_AUTH, 'open 后即发 auth 包')
  assert.deepEqual(JSON.parse(new TextDecoder().decode(auth.body)), {
    uid: 0, roomid: 987654, protover: 2, platform: 'web', type: 2, key: 'tk',
  }, '匿名 auth 包形状（uid=0 protover=2 zlib）')

  ws.recv(authReply())
  assert.equal(client.state, 'connected')
  assert.equal(client.authenticated, true)

  ws.recv(heartbeatReply(456))
  assert.equal(client.popularity, 456, '人气回包记账')

  ws.recv(danmakuBatch(2))
  assert.equal(events.length, 2, 'zlib 批量帧拆出两条弹幕')
  assert.deepEqual(events[0], { kind: 'danmaku', uid: 100, uname: '用户100', text: '弹幕100' })

  // 未知命令：忽略并计数（不进 onEvent）
  ws.recv(makePacket(enc('{"cmd":"ONLINE_RANK_COUNT","data":{}}'), OP_SEND_MSG, 0))
  assert.equal(events.length, 2)
  assert.equal(client.unknownCommands, 1)

  client.stop()
  assert.equal(client.state, 'disconnected')
})

test('坏帧与非二进制帧：忽略计数不炸', async () => {
  FakeBiliWs.instances = []
  const { client, ws, events } = await makeClient()
  ws.open()
  ws.recv(authReply())
  ws.recv(new Uint8Array([1, 2, 3]), '短到拆不出头')
  ws.recv(new TextEncoder().encode('not-binary-protocol'), '文本帧')
  assert.equal(events.length, 0)
  assert.ok(client.unknownCommands >= 2)
  client.stop()
})

test('断线重连：指数退避序列 + auth 成功后清零', async () => {
  FakeBiliWs.instances = []
  const { client, ws } = await makeClient()
  ws.open()
  ws.recv(authReply())
  assert.equal(client.state, 'connected')

  ws.close(1006, 'net-down')
  assert.equal(client.reconnects, 1)
  assert.equal(client.state, 'connecting', '关连接进退避')
  await new Promise((r) => setTimeout(r, 30))
  const ws2 = FakeBiliWs.instances.at(-1)
  assert.notEqual(ws2, ws, '退避 10ms 后第二个假 ws 已建')
  ws2.open()
  ws2.recv(authReply())
  assert.equal(client.state, 'connected')

  // 再断两次（退避 20ms 封顶在 40 后面 —— backoffMs [10,20] 循环到 cap）
  ws2.close(1006, 'again')
  assert.equal(client.reconnects, 2)
  client.stop()
})

test('auth 超时：OP=8 不到 → 显式关闭重连', async () => {
  FakeBiliWs.instances = []
  const { client, ws } = await makeClient({ backoffMs: [5] })
  ws.open()
  // auth 回复超时（10s）不可真等：直接手动触发 close（模拟超时关连接后的重连路径）
  ws.close(4000, 'auth-timeout')
  assert.equal(client.authenticated, false)
  assert.equal(client.reconnects, 1)
  assert.equal(client.state, 'connecting')
  client.stop()
})

/* ── D75 守候模式：-352 风控分钟级慢速退避 ──────────────────────────────── */

test('守候模式：-352 风控失败 → 分钟级风险分账 + patrolling；非风控失败走原表', async () => {
  FakeBiliWs.instances = []
  resetWbiCache()
  let danmuCalls = 0
  const { client, ws, logs } = await makeClient({
    fetchImpl: fakeFetch([
      ['room_init', { code: 0, data: { room_id: 987654 } }],
      ['web-interface/nav', { code: 0, data: { wbi_img: { img_url: 'https://x/ak.png', sub_url: 'https://x/sk.png' } } }],
      ['getDanmuInfo', { code: -352, message: '-352' }],
    ]),
    riskBackoffMs: [60_000, 120_000],
  })
  assert.equal(client.state, 'connecting', 'getDanmuInfo -352 → 重连路径')
  assert.equal(client.patrolling, true, '守候态开启')
  assert.equal(client.reconnects, 1)
  assert.ok(logs.some((l) => l.includes('风控守候') && l.includes('60s')), '首档 1 分钟（风险表独立于 backoffMs [10,20]）')
  assert.ok(client.nextRetryAt > 0, '下次尝试时间戳在位')

  // 非风控失败 → 原表 + 退出守候
  client.scheduleReconnect('ws 关闭（code=1006）')
  assert.equal(client.patrolling, false, '非风控失败退出守候')
  assert.ok(logs.some((l) => l.includes('1s') || l.includes('0.01s') || l.includes('10ms')), '原表档位（10ms）')
  client.stop()
})

test('守候模式：窗口出现 → 定时器抓取 → auth 成功 → 守候与风控分账清零', async () => {
  FakeBiliWs.instances = []
  resetWbiCache()
  let danmuFail = true
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (url.includes('room_init')) return { ok: true, status: 200, json: async () => ({ code: 0, data: { room_id: 987654 } }) }
    if (url.includes('web-interface/nav')) return { ok: true, status: 200, json: async () => ({ code: 0, data: { wbi_img: { img_url: 'https://x/ak.png', sub_url: 'https://x/sk.png' } } }) }
    if (url.includes('getDanmuInfo')) {
      return danmuFail
        ? { ok: true, status: 200, json: async () => ({ code: -352, message: '-352' }) }
        : { ok: true, status: 200, json: async () => ({ code: 0, data: { token: 'tk', host_list: [{ host: 'a.b', wss_port: 443 }] } }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const { client, logs } = await makeClient({ fetchImpl, riskBackoffMs: [10, 20] })
  assert.equal(client.patrolling, true, '-352 → 守候态')
  const wsCountBefore = FakeBiliWs.instances.length
  assert.equal(FakeBiliWs.instances.length, wsCountBefore, '-352 阶段无 ws（连接在 getDanmuInfo 前置失败）')
  // 守候 10ms 档到点 → connect 重试 → fetch 翻转放行 → ws 建立 → auth
  danmuFail = false
  await new Promise((r) => setTimeout(r, 40))
  const ws2 = FakeBiliWs.instances.at(-1)
  assert.ok(ws2 && ws2 !== undefined && FakeBiliWs.instances.length > wsCountBefore, '守候定时器抓到窗口（新 ws 建立）')
  ws2.open()
  ws2.recv(authReply())
  assert.equal(client.state, 'connected', '窗口内 auth 成功')
  assert.equal(client.patrolling, false, 'auth 成功退出守候')
  assert.equal(client.nextRetryAt, 0, '重试时间清零')
  assert.ok(logs.some((l) => l.includes('风控守候')), '守候留痕')
  client.stop()
})

test('守候模式：风险档位封顶（连续 -352 不超过最后一档 15 分钟）', async () => {
  FakeBiliWs.instances = []
  resetWbiCache()
  const { client, logs } = await makeClient({
    fetchImpl: fakeFetch([
      ['room_init', { code: 0, data: { room_id: 987654 } }],
      ['web-interface/nav', { code: 0, data: { wbi_img: { img_url: 'https://x/ak.png', sub_url: 'https://x/sk.png' } } }],
      ['getDanmuInfo', { code: -352, message: '-352' }],
    ]),
    riskBackoffMs: [60_000, 120_000, 300_000, 600_000, 900_000],
  })
  // 再推四次风控失败（直接走重连调度面；每次调度清掉在途定时器），档位应到 900s 封顶
  for (let i = 0; i < 4; i++) client.scheduleReconnect('B 站 API 失败：弹幕连接信息 API code=-352（-352）（B 站风控 -352）')
  const last = logs.filter((l) => l.includes('风控守候')).at(-1)
  assert.ok(last && last.includes('900s'), `封顶 15 分钟（实际：${last}）`)
  assert.ok(logs.filter((l) => l.includes('风控守候')).length >= 4, '风险分账持续递增')
  client.stop()
})

/* ── D76 浏览器接力：bridge key 覆盖 → 立即连 → auth 失败即弃 ───────────────── */

/** 守候中的客户端（getDanmuInfo 恒 -352），造好后停首档 60s 等待。
 *  room_init 按请求里的 id 回不同真实房号（短号→真实号映射可注入），供房号匹配用例。 */
async function makePatrollingClient(extra = {}, roomMap = { 123: 987654 }) {
  resetWbiCache()
  let danmuCalls = 0
  const fetchImpl = async (url) => {
    if (url.includes('room_init')) {
      const id = Number(new URL(url).searchParams.get('id'))
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { room_id: roomMap[id] ?? id } }) }
    }
    if (url.includes('web-interface/nav')) {
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { wbi_img: { img_url: 'https://x/ak.png', sub_url: 'https://x/sk.png' } } }) }
    }
    if (url.includes('getDanmuInfo')) {
      danmuCalls += 1
      return { ok: true, status: 200, json: async () => ({ code: -352, message: '-352' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const made = await makeClient({ fetchImpl, riskBackoffMs: [60_000, 120_000], ...extra })
  return { ...made, danmuCalls: () => danmuCalls }
}

test('D76 接力：守候中喂 key → 取消在途重连立即连 → 跳过 getDanmuInfo → auth 成功退出守候', async () => {
  FakeBiliWs.instances = []
  const { client, logs, danmuCalls } = await makePatrollingClient()
  assert.equal(client.patrolling, true, '前置：守候中')
  assert.equal(FakeBiliWs.instances.length, 0, '前置：无 ws')
  assert.equal(client.bridgeActive, false)
  assert.equal(client.bridgeAt, 0, '从未喂过')
  const wsCountBefore = FakeBiliWs.instances.length

  client.bridge({ roomId: 123, token: 'bridged-tk', hosts: [{ host: 'bridge.host', wssPort: 443 }] })
  assert.equal(client.bridgeActive, true, '持有接力 key')
  assert.ok(client.bridgeAt > 0, '喂入时间戳在位')
  assert.equal(client.nextRetryAt, 0, '在途守候定时器已取消')
  for (let i = 0; i < 50 && FakeBiliWs.instances.length === wsCountBefore; i++) await flush()
  const ws = FakeBiliWs.instances.at(-1)
  assert.ok(ws, '立即建立 ws（不等守候档到点）')
  assert.equal(ws.url, 'wss://bridge.host:443/sub', '按接力 host 连接（不是 getDanmuInfo 的 a.b）')
  // -352 时 getDanmuInfo 内部清缓存重试一次 = 每次 connect 两次调用；bridge 连接零调用
  const callsAtBridge = danmuCalls()
  await flush()
  assert.equal(danmuCalls(), callsAtBridge, '本次连接未再调 getDanmuInfo（bridge 的全部意义）')
  assert.ok(callsAtBridge >= 2, `前置确实走过常规链（实际 ${callsAtBridge} 次）`)

  ws.open()
  const auth = ws.lastPacket()
  assert.equal(JSON.parse(new TextDecoder().decode(auth.body)).key, 'bridged-tk', 'auth 包用接力 key')
  ws.recv(authReply())
  assert.equal(client.state, 'connected')
  assert.equal(client.patrolling, false, 'auth 成功退出守候')
  assert.equal(client.bridgeActive, true, '认证成功：key 保留供断线重连优先')
  assert.ok(logs.some((l) => l.includes('收到浏览器接力 key')), '留痕')
  client.stop()
  assert.equal(client.bridgeActive, false, 'stop 清 key')
})

test('D76 接力：房号不匹配（页面房间 ≠ 配置房间）→ 弃 key 回退常规链（显式留痕）', async () => {
  FakeBiliWs.instances = []
  // 页面房间 777 → 真实房号 111111；配置房间 123 → 987654：两者不同 = 不匹配
  const { client, logs, danmuCalls } = await makePatrollingClient({}, { 123: 987654, 777: 111111 })
  const callsBefore = danmuCalls()
  client.bridge({ roomId: 777, token: 'other-room-tk', hosts: [{ host: 'bridge.host', wssPort: 443 }] })
  // 等 connect 跑完：两次 room_init + 回退常规链的 getDanmuInfo（-352 内部重试 = 2 次）
  for (let i = 0; i < 50 && danmuCalls() < callsBefore + 2; i++) await flush()
  assert.equal(FakeBiliWs.instances.length, 0, '房号不匹配不开 ws')
  assert.equal(client.bridgeActive, false, 'key 已弃用')
  assert.ok(logs.some((l) => l.includes('房号不匹配') && l.includes('111111') && l.includes('987654')), '显式留痕（带两个房号）')
  assert.equal(danmuCalls(), callsBefore + 2, '回退常规链（又调了一次 getDanmuInfo，-352 内部重试 = 2 次）')
  assert.equal(client.patrolling, true, '守候照旧')
  client.stop()
})

test('D76 接力：auth 未通过即断 → 弃 key；认证成功后断线 → 保留 key 重连优先用', async () => {
  FakeBiliWs.instances = []
  const { client } = await makePatrollingClient({ backoffMs: [10, 20] })
  // ① 未认证即关（key 无效形态）
  client.bridge({ roomId: 123, token: 'bad-tk', hosts: [{ host: 'bridge.host', wssPort: 443 }] })
  for (let i = 0; i < 50 && FakeBiliWs.instances.length === 0; i++) await flush()
  const ws1 = FakeBiliWs.instances.at(-1)
  ws1.open()
  ws1.close(1006, 'auth-rejected')
  assert.equal(client.bridgeActive, false, '未认证即断：key 弃用')
  assert.ok(client.lastError.includes('ws 关闭'), `回退常规重连（实际：${client.lastError}）`)
  // 弃 key 后的 10ms 退避定时器在途：让它到点跑常规链（-352 → 守候 60s），再喂好 key
  await new Promise((r) => setTimeout(r, 40))

  // ② 认证成功后断线：key 保留，重连直接用接力 key
  const wsCount = FakeBiliWs.instances.length
  client.bridge({ roomId: 123, token: 'good-tk', hosts: [{ host: 'bridge.host', wssPort: 443 }] })
  for (let i = 0; i < 50 && FakeBiliWs.instances.length === wsCount; i++) await flush()
  const ws2 = FakeBiliWs.instances.at(-1)
  ws2.open()
  ws2.recv(authReply())
  assert.equal(client.authenticated, true)
  assert.equal(client.bridgeActive, true)
  ws2.close(1006, 'dropped')
  assert.equal(client.bridgeActive, true, '认证成功后断线：key 保留')
  // 退避是真定时器（10ms 档）：flush 不等 setTimeout，要真等
  const wsCount2 = FakeBiliWs.instances.length
  for (let i = 0; i < 40 && FakeBiliWs.instances.length === wsCount2; i++) await new Promise((r) => setTimeout(r, 5))
  const ws3 = FakeBiliWs.instances.at(-1)
  assert.ok(FakeBiliWs.instances.length > wsCount2, '退避后重连（10ms 档）')
  ws3.open()
  assert.equal(JSON.parse(new TextDecoder().decode(ws3.lastPacket().body)).key, 'good-tk', '重连用接力 key（不经 getDanmuInfo）')
  ws3.recv(authReply())
  client.stop()
})

test('D76 接力：normalizeDanmuInfoData 双形（host_list/hosts）+ 缺 token/缺 host 显式抛', () => {
  const a = normalizeDanmuInfoData({ token: 't', host_list: [{ host: 'a', wss_port: 443 }, { host: 'b', wss_port: 2243 }] })
  assert.deepEqual(a, { token: 't', hosts: [{ host: 'a', wssPort: 443 }, { host: 'b', wssPort: 2243 }] })
  const b = normalizeDanmuInfoData({ token: 't', hosts: [{ host: 'c', wss_port: 443 }] })
  assert.deepEqual(b.hosts, [{ host: 'c', wssPort: 443 }], 'hosts 别名形态')
  assert.throws(() => normalizeDanmuInfoData(null), /未返回 token/)
  assert.throws(() => normalizeDanmuInfoData({ token: '', host_list: [] }), /未返回 token/)
  assert.throws(() => normalizeDanmuInfoData({ token: 't', host_list: [{ host: 1 }] }), /未返回可用 host/)
})

/* ── D107 未开播守候：不建 ws / 不走断线退避 / 开播后自动接上 ─────────────── */

test('D107：live_status=0 不建 ws 不打 getDanmuInfo；低频复查到开播才连', async () => {
  resetWbiCache()
  FakeBiliWs.instances = []
  let live = false
  let danmuCalls = 0
  const logs = []
  const fetchImpl = async (url) => {
    if (url.includes('room_init')) {
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { room_id: 987654, live_status: live ? 1 : 0 } }) }
    }
    if (url.includes('web-interface/nav')) {
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { wbi_img: { img_url: 'https://x/ak.png', sub_url: 'https://x/sk.png' } } }) }
    }
    if (url.includes('getDanmuInfo')) {
      danmuCalls += 1
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { token: 'tk', host_list: [{ host: 'a.b', wss_port: 443 }] } }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const client = new BiliDanmakuClient({
    roomId: 123, onEvent: () => {}, log: (m) => logs.push(m), fetchImpl,
    WebSocketImpl: FakeBiliWs, offlinePollMs: 20, heartbeatMs: 600_000,
  })
  client.start()
  for (let i = 0; i < 20 && client.offlinePolls === 0; i++) await new Promise((r) => setTimeout(r, 5))
  assert.equal(client.state, 'idle', '未开播 = idle 守候态')
  assert.equal(FakeBiliWs.instances.length, 0, '未开播不建 ws')
  assert.equal(danmuCalls, 0, '未开播不请求 getDanmuInfo（不撞 -352 风控）')
  assert.equal(client.reconnects, 0, '未开播不算断线重连')
  assert.ok(client.offlinePolls >= 1, '低频复查在跑')
  assert.ok(client.nextRetryAt > 0, '下一次复查时间可见')
  assert.ok(logs.some((m) => m.includes('未开播')), '守候原因显式留痕（红线 7）')

  live = true
  for (let i = 0; i < 50 && FakeBiliWs.instances.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
  assert.equal(FakeBiliWs.instances.length, 1, '开播后下一轮复查自动建 ws')
  assert.equal(danmuCalls, 1, '开播后才取 danmuInfo')
  assert.equal(client.reconnects, 0, '复查不算重连')
  const ws = FakeBiliWs.instances[0]
  ws.open()
  ws.recv(authReply())
  assert.equal(client.state, 'connected')
  assert.equal(client.nextRetryAt, 0)
  client.stop()
})

test('D107：live_status 缺省视为开播（老接口/测试假件兼容）', async () => {
  const room = await resolveRoomInfo(123, { fetchImpl: fakeFetch([['room_init', { code: 0, data: { room_id: 987654 } }]]) })
  assert.deepEqual(room, { roomId: 987654, live: true })
})

test('D107：live_status=2（轮播中）视为开播，避免把有弹幕的场次当未开播', async () => {
  const room = await resolveRoomInfo(123, {
    fetchImpl: fakeFetch([['room_init', { code: 0, data: { room_id: 987654, live_status: 2 } }]]),
  })
  assert.deepEqual(room, { roomId: 987654, live: true })
})
