/**
 * OneBot 11 模拟协议端（M5 第一刀 / D60 测试资产）——活宿主端到端验收用。
 *
 * 零依赖的最小 RFC6455 ws 服务端（文本帧 + ping/pong + close，不做分片/扩展），
 * 插件（dsh-pet-suite qq row）作为 ws 客户端连进来；从 stdin 注入假事件、
 * 把插件发来的 action 打到 stdout 并按 OneBot 11 语义回执（retcode=0）。
 *
 * 用法：
 *   node test/fixtures/onebot-mock.mjs [--port 3001] [--self 888] [--token tok]
 *   # 然后在同进程 stdin 逐行输入（管道/交互均可）：
 *   private 10000 你好
 *   group 42 2001 [CQ:at,qq=888] 在吗
 *   status
 *
 * 行命令：
 *   private <user_id> <text…>            私聊消息事件（owner 判定看 adminQqs）
 *   group <group_id> <user_id> <text…>   群消息事件（@ 用 CQ 码写进 text）
 *   voice private <user_id> <silk文件>   私聊语音消息（record 段，base64 注入）
 *   voice group <group_id> <user_id> <silk文件>   群语音消息（@ 不需要，纯语音）
 *   failnext                             下一个 action 回 retcode=1200（失败路径）
 *   status                               打印连接与计数
 *   quit                                 退出
 *
 * record 回执（D61）：send_*_msg 的 record 段（base64://）落地 %TEMP% 并校验
 * #!SILK_V3 头，供人工核验语音输出链（TTS mp3 → ffmpeg → silk）。
 *
 * 验收序（设计稿 §17-35）：插件配置 ws://127.0.0.1:<port> 后——
 *   1. 启动本 mock → 插件应连上（本进程打印 connect）
 *   2. 注入 `private <管理员QQ> 你好` → 观察插件回 send_private_msg
 *      （生成失败时的显式错误文本也算全链通，额度用尽是已知外部条件）
 *   3. 注入 `group <gid> <非管理员QQ> [CQ:at,qq=888] …` → 验闸门/未绑档计数
 */
import http from 'node:http'
import crypto from 'node:crypto'
import readline from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/* ── 参数 ──────────────────────────────────────────────────────────────── */

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}
const PORT = Number(argValue('--port', 3001))
const SELF_ID = Number(argValue('--self', 888))
const TOKEN = String(argValue('--token', ''))
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/* ── 最小 RFC6455 编解码 ───────────────────────────────────────────────── */

function encodeText(str) {
  const payload = Buffer.from(str, 'utf8')
  const len = payload.length
  let header
  if (len < 126) {
    header = Buffer.from([0x81, len])
  } else if (len < 65536) {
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

/** 从缓冲里解出全部完整文本帧；返回 { frames, rest }。 */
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

let plugin = null // 当前插件连接（socket）
let buffer = Buffer.alloc(0)
let messageIdSeq = 9000
let failNext = false
const stats = { actionsIn: 0, eventsOut: 0, connects: 0 }

function sendToPlugin(obj) {
  if (!plugin) return false
  plugin.write(encodeText(JSON.stringify(obj)))
  stats.eventsOut += 1
  return true
}

function handlePluginText(text) {
  let frame
  try {
    frame = JSON.parse(text)
  } catch {
    console.log(`← 非JSON帧（忽略）：${text.slice(0, 120)}`)
    return
  }
  if (frame.echo !== undefined) {
    stats.actionsIn += 1
    const ok = !failNext
    failNext = false
    const retcode = ok ? 0 : 1200
    const recordFile = recordFileOf(frame.params)
    if (recordFile) {
      console.log(`← action ${frame.action}（record 语音）→ ${recordFile} → 回执 retcode=${retcode}`)
    } else {
      console.log(`← action ${frame.action} ${JSON.stringify(frame.params)} → 回执 retcode=${retcode}`)
    }
    plugin.write(encodeText(JSON.stringify({
      status: ok ? 'ok' : 'failed',
      retcode,
      data: ok ? { message_id: ++messageIdSeq } : null,
      echo: frame.echo,
    })))
    return
  }
  console.log(`← 未知帧：${JSON.stringify(frame).slice(0, 200)}`)
}

/** record 回执落地：message 数组里首个 record 段的 base64:// → %TEMP% 文件。
 *  校验 #!SILK_V3 头（QQ 语音标准形态）；非 silk 原样落盘并在名字上标注。 */
function recordFileOf(params) {
  const message = params?.message
  if (!Array.isArray(message)) return null
  const seg = message.find((s) => s?.type === 'record')
  const file = seg?.data?.file
  if (typeof file !== 'string' || !file.startsWith('base64://')) return null
  const bytes = Buffer.from(file.slice('base64://'.length), 'base64')
  const isSilk = bytes.subarray(0, 9).toString('latin1') === '#!SILK_V3'
  const name = `pet-qq-record-${Date.now()}-${bytes.length}b${isSilk ? '.silk' : '.NOTSILK.bin'}`
  try {
    const target = path.join(os.tmpdir(), name)
    fs.writeFileSync(target, bytes)
    console.log(`  ↳ record ${bytes.length}B silk=${isSilk} → ${target}`)
  } catch (error) {
    console.log(`  ↳ record ${bytes.length}B silk=${isSilk} 落地失败：${error.message}`)
  }
  return `${bytes.length}B silk=${isSilk}`
}

/** 造一段极短的正弦 PCM → 已由外部工具预生成 silk 文件时直接用；
 *  mock 本身不编 silk（零依赖），silk 文件由 scripts/make-voice-sample.mjs 产出。 */
function injectVoiceEvent(line) {
  const parts = line.split(/\s+/)
  // voice private <uid> <file> | voice group <gid> <uid> <file>
  if (parts[1] === 'private' && parts.length >= 4) {
    const userId = Number(parts[2])
    const file = parts[3]
    let bytes
    try {
      bytes = fs.readFileSync(file)
    } catch (error) {
      console.log(`? silk 文件读不到：${file}（${error.message}）`)
      return true
    }
    return sendToPlugin({
      post_type: 'message', message_type: 'private', time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID, user_id: userId, sub_type: 'friend', message_id: ++messageIdSeq,
      message: [{ type: 'record', data: { file: `base64://${bytes.toString('base64')}` } }],
    })
  }
  if (parts[1] === 'group' && parts.length >= 5) {
    const groupId = Number(parts[2])
    const userId = Number(parts[3])
    const file = parts[4]
    let bytes
    try {
      bytes = fs.readFileSync(file)
    } catch (error) {
      console.log(`? silk 文件读不到：${file}（${error.message}）`)
      return true
    }
    // 群语音默认带 @（requireAt 开着：群内仅 @ 触发，语音也不例外，D23）
    return sendToPlugin({
      post_type: 'message', message_type: 'group', time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID, user_id: userId, group_id: groupId, message_id: ++messageIdSeq,
      message: [
        { type: 'at', data: { qq: String(SELF_ID) } },
        { type: 'record', data: { file: `base64://${bytes.toString('base64')}` } },
      ],
    })
  }
  return false
}

function injectEvent(line) {
  const parts = line.split(/\s+/)
  const kind = parts[0]
  if (kind === 'voice') return injectVoiceEvent(line)
  if (kind === 'private' && parts.length >= 3) {
    const userId = Number(parts[1])
    const text = line.slice(line.indexOf(parts[2]))
    return sendToPlugin({
      post_type: 'message', message_type: 'private', time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID, user_id: userId, sub_type: 'friend', message_id: ++messageIdSeq,
      message: text,
    })
  }
  if (kind === 'group' && parts.length >= 4) {
    const groupId = Number(parts[1])
    const userId = Number(parts[2])
    const text = line.slice(line.indexOf(parts[3]))
    return sendToPlugin({
      post_type: 'message', message_type: 'group', time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID, user_id: userId, group_id: groupId, message_id: ++messageIdSeq,
      message: text,
    })
  }
  return false
}

/* ── ws 服务端 ─────────────────────────────────────────────────────────── */

const server = http.createServer((req, res) => {
  res.writeHead(426).end('websocket only')
})
server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost')
  const token = url.searchParams.get('access_token')
    ?? String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
  if (TOKEN && token !== TOKEN) {
    console.log(`✗ 鉴权失败（token 不匹配）`)
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
    socket.destroy()
    return
  }
  const key = String(req.headers['sec-websocket-key'] ?? '')
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  )
  buffer = Buffer.alloc(0)
  plugin = socket
  stats.connects += 1
  console.log(`✓ 插件已连接（第 ${stats.connects} 次）`)
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    const { frames, rest } = decodeFrames(buffer)
    buffer = rest
    for (const f of frames) {
      if (f.opcode === 1) handlePluginText(f.payload.toString('utf8'))
      else if (f.opcode === 8) socket.end()
      else if (f.opcode === 9) socket.write(encodeControl(10, f.payload))
    }
  })
  socket.on('close', () => {
    if (plugin === socket) {
      plugin = null
      console.log('✗ 插件连接已断开')
    }
  })
  socket.on('error', (err) => console.log(`✗ socket 错误：${err.message}`))
})
server.listen(PORT, '127.0.0.1', () => {
  console.log(`OneBot 11 mock 就绪：ws://127.0.0.1:${PORT}（self_id=${SELF_ID}${TOKEN ? '，token 已启用' : ''}）`)
  console.log('stdin 注入：private <uid> <text> | group <gid> <uid> <text> | voice private <uid> <silk文件> | voice group <gid> <uid> <silk文件> | failnext | status | quit')
})

/* ── 心跳 + stdin 命令 ─────────────────────────────────────────────────── */

setInterval(() => sendToPlugin({ post_type: 'meta_event', meta_event_type: 'heartbeat', time: Math.floor(Date.now() / 1000) }), 30_000).unref()

const rl = readline.createInterface({ input: process.stdin, terminal: false })
rl.on('line', (line) => {
  const text = line.trim()
  if (!text || text.startsWith('#')) return
  if (text === 'quit' || text === 'exit') {
    console.log(`bye（收 ${stats.actionsIn} action / 发 ${stats.eventsOut} 事件 / 连 ${stats.connects} 次）`)
    process.exit(0)
  }
  if (text === 'status') {
    console.log(`连接：${plugin ? '已连接' : '未连接'}；action 收 ${stats.actionsIn} / 事件发 ${stats.eventsOut} / 连接 ${stats.connects} 次`)
    return
  }
  if (text === 'failnext') {
    failNext = true
    console.log('下一个 action 将回 retcode=1200')
    return
  }
  if (!injectEvent(text)) console.log(`? 未识别命令：${text.slice(0, 80)}`)
})
