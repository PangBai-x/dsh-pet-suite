/**
 * QQ 官方 Bot 开放平台模拟端（M5 收尾刀 / D70 测试资产）——真机联调前的端到端验收。
 *
 * 零依赖：同一 http 服务上挂官方 v2 的三个 REST 面（token / gateway / 发送）+
 * 升级同端口 ws 当网关（op10 Hello → 校验 op2 Identify → op0 READY）；从 stdin
 * 注入官方事件；把插件发来的 REST 回复打到 stdout 并按官方语义应答（HTTP 200
 * + `{id, timestamp}`，无 code 字段 = 成功）。
 *
 * 用法：
 *   node test/fixtures/qq-official-mock.mjs [--port 3099] [--token mock-tok]
 *   # 然后在同进程 stdin 逐行输入（管道/交互均可）：
 *   group g-open-1 openid-u1 你好呀
 *   c2c openid-owner 在吗
 *   status
 *
 * 行命令：
 *   group <group_openid> <用户openid> <text…>   GROUP_AT_MESSAGE_CREATE 事件
 *   c2c <用户openid> <text…>                    C2C_MESSAGE_CREATE 事件
 *   failnext                                    下一次发送回业务错误码 40054007
 *   status                                      打印连接与计数
 *   quit                                        退出
 *
 * 验收序（凭据到位前的全链路预演；真机序见 D70 台账）：
 *   1. 配置页启用官方传输：appId 任意、appSecret 任意、无 secretEnv
 *   2. 插件应完成 token → gateway → identify 握手（本进程打印 identify）
 *   3. 注入 `c2c <ownerOpenids 里的 openid> 你好` → 观察插件发
 *      POST /v2/users/<openid>/messages（msg_id/msg_seq 落 stdout）
 */
import http from 'node:http'
import crypto from 'node:crypto'
import readline from 'node:readline'

/* ── 参数 ──────────────────────────────────────────────────────────────── */

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}
const PORT = Number(argValue('--port', 3099))
const TOKEN = String(argValue('--token', 'mock-tok'))
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/* ── 最小 RFC6455 编解码（onebot-mock.mjs 同款，客户端帧带掩码） ────────── */

function encodeText(str) {
  const payload = Buffer.from(str, 'utf8')
  const len = payload.length
  let header
  if (len < 126) header = Buffer.from([0x81, len])
  else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

function encodeControl(opcode, payload = Buffer.alloc(0)) {
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload])
}

function decodeFrames(buf) {
  const frames = []
  let rest = buf
  for (;;) {
    if (rest.length < 2) break
    const opcode = rest[0] & 0x0f
    const masked = (rest[1] & 0x80) !== 0
    let len = rest[1] & 0x7f
    let offset = 2
    if (len === 126) {
      if (rest.length < 4) break
      len = rest.readUInt16BE(2)
      offset = 4
    } else if (len === 127) {
      if (rest.length < 10) break
      len = Number(rest.readBigUInt64BE(2))
      offset = 10
    }
    let maskKey = null
    if (masked) {
      if (rest.length < offset + 4) break
      maskKey = rest.subarray(offset, offset + 4)
      offset += 4
    }
    if (rest.length < offset + len) break
    const payload = Buffer.from(rest.subarray(offset, offset + len))
    if (maskKey) {
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= maskKey[i % 4]
    }
    frames.push({ opcode, payload })
    rest = rest.subarray(offset + len)
  }
  return { frames, rest }
}

/* ── 会话状态 ──────────────────────────────────────────────────────────── */

let gatewaySocket = null
let gatewayBuffer = Buffer.alloc(0)
let seq = 1
let failNext = false
const stats = { connects: 0, identifies: 0, eventsOut: 0, sendsIn: 0, tokenReqs: 0, gatewayReqs: 0 }
const sentMessages = []

function sendToGateway(frame) {
  if (!gatewaySocket) {
    console.log('[mock] 网关未连接，事件丢弃')
    return
  }
  gatewaySocket.write(encodeText(JSON.stringify(frame)))
  stats.eventsOut += 1
}

function handleIdentify(frame) {
  stats.identifies += 1
  const token = frame?.d?.token ?? ''
  const intents = frame?.d?.intents
  if (!token.startsWith(`QQBot ${TOKEN}`)) {
    console.log(`[mock] Identify token 不匹配（收到 ${token.slice(0, 24)}…）→ 回 op9 Invalid Session`)
    sendToGateway({ op: 9, d: {} })
    return
  }
  console.log(`[mock] Identify 通过（intents=${intents}，shard=${JSON.stringify(frame?.d?.shard ?? [])}）`)
  seq += 1
  sendToGateway({ op: 0, t: 'READY', s: seq, d: { session_id: 'mock-session-1', user: { id: 'mock-bot' } } })
}

function handleGatewayText(data) {
  let frame = null
  try {
    frame = JSON.parse(data)
  } catch {
    console.log(`[mock] ws 非JSON帧（忽略）：${String(data).slice(0, 120)}`)
    return
  }
  if (frame.op === 2) return handleIdentify(frame)
  if (frame.op === 1) console.log(`[mock] 心跳 op1（d=${JSON.stringify(frame.d)}）`)
  else if (frame.op === 11) console.log('[mock] 心跳回执 op11（不该上行，留痕）')
  else console.log(`[mock] 上行 op=${String(frame.op)}（留痕）`)
}

/* ── HTTP：token / gateway / 发送三面 ──────────────────────────────────── */

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(''))
  })
}

const server = http.createServer(async (req, res) => {
  const url = String(req.url ?? '')
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors)
    res.end()
    return
  }
  const sendJson = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...cors })
    res.end(JSON.stringify(body))
  }
  if (req.method === 'POST' && url.includes('/app/getAppAccessToken')) {
    stats.tokenReqs += 1
    const body = await readBody(req)
    let parsed = {}
    try {
      parsed = JSON.parse(body || '{}')
    } catch {
      /* 留痕用 */
    }
    console.log(`[mock] token 请求（appId=${parsed.appId ?? '?'}）→ mock-tok`)
    sendJson(200, { access_token: TOKEN, expires_in: 7200 })
    return
  }
  if (req.method === 'GET' && url.includes('/gateway/bot')) {
    stats.gatewayReqs += 1
    sendJson(200, { url: `ws://127.0.0.1:${PORT}/websocket`, shards: 1, session_start_limit: { remaining: 1000, total: 1000 } })
    return
  }
  if (req.method === 'POST' && /\/v2\/(groups|users)\/[^/]+\/messages/.test(url)) {
    stats.sendsIn += 1
    const body = await readBody(req)
    let parsed = {}
    try {
      parsed = JSON.parse(body || '{}')
    } catch {
      /* 留痕用 */
    }
    sentMessages.push({ url, body: parsed })
    const target = url.match(/\/v2\/(groups|users)\/([^/]+)\/messages/)
    console.log(
      `[mock] 回复 #${stats.sendsIn} → ${target?.[1] === 'groups' ? '群' : '私聊'} ${decodeURIComponent(target?.[2] ?? '')}`
      + `：content=${JSON.stringify(parsed.content ?? '')} msg_id=${parsed.msg_id ?? '(无)'} msg_seq=${parsed.msg_seq ?? 1}`,
    )
    if (failNext) {
      failNext = false
      console.log('[mock] failnext 命中 → 业务错误 40054007（HTTP 仍 200，官方语义）')
      sendJson(200, { code: 40054007, message: '消息长度超限' })
      return
    }
    sendJson(200, { id: `mock-msg-${stats.sendsIn}`, timestamp: new Date().toISOString() })
    return
  }
  sendJson(404, { code: 404, message: `mock 未实现的路径：${url}` })
})

server.on('upgrade', (req, socket) => {
  const url = String(req.url ?? '')
  const key = req.headers['sec-websocket-key']
  if (!key) {
    socket.destroy()
    return
  }
  const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  )
  if (!url.includes('/websocket')) {
    console.log(`[mock] ws 升级路径异常（${url}）——仍接受`)
  }
  gatewaySocket = socket
  stats.connects += 1
  console.log(`[mock] 网关连接 #${stats.connects}（ws 升级完成）→ 下发 op10 Hello`)
  sendToGateway({ op: 10, d: { heartbeat_interval: 45_000 } })
  socket.on('data', (chunk) => {
    gatewayBuffer = Buffer.concat([gatewayBuffer, chunk])
    const { frames, rest } = decodeFrames(gatewayBuffer)
    gatewayBuffer = rest
    for (const f of frames) {
      if (f.opcode === 1) handleGatewayText(f.payload.toString('utf8'))
      else if (f.opcode === 8) {
        console.log('[mock] 网关 close 帧')
        gatewaySocket = null
        socket.end()
      } else if (f.opcode === 9) socket.write(encodeControl(10))
    }
  })
  socket.on('close', () => {
    if (gatewaySocket === socket) gatewaySocket = null
    console.log('[mock] 网关断开')
  })
  socket.on('error', (error) => console.log(`[mock] 网关 socket 错误：${error.message}`))
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`QQ 官方 Bot mock 就绪：http://127.0.0.1:${PORT}（token=${TOKEN}；ws 同端口 /websocket）`)
})

/* ── stdin 行协议 ──────────────────────────────────────────────────────── */

readline.createInterface({ input: process.stdin, terminal: false }).on('line', (line) => {
  const text = line.trim()
  if (!text) return
  const [cmd, ...rest] = text.split(/\s+/)
  if (cmd === 'group') {
    const [groupId, uid, ...message] = rest
    if (!groupId || !uid) return console.log('用法：group <group_openid> <用户openid> <text…>')
    seq += 1
    sendToGateway({ op: 0, s: seq, t: 'GROUP_AT_MESSAGE_CREATE', id: `evt-${seq}`, d: { id: `mock-${seq}`, author: { id: uid }, content: `<@!mock-bot>${message.join(' ')}`, group_openid: groupId } })
    return
  }
  if (cmd === 'c2c') {
    const [uid, ...message] = rest
    if (!uid) return console.log('用法：c2c <用户openid> <text…>')
    seq += 1
    sendToGateway({ op: 0, s: seq, t: 'C2C_MESSAGE_CREATE', id: `evt-${seq}`, d: { id: `mock-${seq}`, author: { user_openid: uid }, content: message.join(' ') } })
    return
  }
  if (cmd === 'failnext') {
    failNext = true
    console.log('[mock] 下一次发送将回业务错误 40054007')
    return
  }
  if (cmd === 'status') {
    console.log(`[mock] 连接=${gatewaySocket ? '在' : '无'} identify=${stats.identifies} 事件下发=${stats.eventsOut} 回复捕获=${stats.sendsIn} token请求=${stats.tokenReqs}`)
    return
  }
  if (cmd === 'quit' || cmd === 'exit') {
    console.log('[mock] bye')
    process.exit(0)
    return
  }
  console.log(`[mock] 未知命令：${cmd}（支持 group/c2c/failnext/status/quit）`)
})

process.on('SIGINT', () => process.exit(0))
