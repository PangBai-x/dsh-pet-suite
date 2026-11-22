/**
 * dsh-pet-probe 纯函数半：配置归一化、surface 事件 → 消息投影、倒序游标分页、
 * 路由路径解析。无任何副作用，供 index.js 与 test/ 共用（mimo-pkg 同款「零
 * @deepseek-ai/* 依赖」纪律：只用数据形状，不 import 宿主包）。
 */

export const PKG_NAME = 'dsh-pet-probe'
export const ROUTE = '/pet/v1'
/** M3.1 探针独立前缀：/pet/v1/* 会与 pet-suite 的 prefix 冲突（pet-suite 拿到分发权），
 *  debug 端点（services 枚举 / attach-explore 最小上传实验）改挂本前缀避开遮蔽。 */
export const DEBUG_ROUTE = '/pet-probe/debug'
/** 每条消息文本上限（超出截断并带标记）；tool 结果更紧。 */
export const TEXT_CAP = 4000
export const TOOL_TEXT_CAP = 1000
export const DEFAULT_PAGE_LIMIT = 50

/** authMode：connection=逐请求 requestRejection（默认）；open=不鉴权（仅可信内网实测用）。
 *  allowUploadProbe：M3.1 附件探针（POST /pet/v1/debug/attach-explore）开关，默认 false——
 *  开启后允许对 fileUploads/attachments 两个服务做**最小写入实验**（其余服务仍只读）。
 *  legacyRoute：是否注册 /pet/v1 旧面（M0 面）。默认 true；与 pet-suite 共存时必须
 *  关掉——webServer 的 prefix 分发只有一个胜者，双注册会互相遮蔽（M3.1 实测：
 *  probe 在前则 pet-suite 的 POST 全被只读闸口拦 405）。 */
export function normalizeConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {}
  const authMode = cfg.authMode === 'open' ? 'open' : 'connection'
  const pageLimit = clampInt(cfg.pageLimit, 1, 1000, 200)
  const textCap = clampInt(cfg.textCap, 64, 100000, TEXT_CAP)
  const toolTextCap = clampInt(cfg.toolTextCap, 64, 100000, TOOL_TEXT_CAP)
  const allowUploadProbe = cfg.allowUploadProbe === true
  const legacyRoute = cfg.legacyRoute !== false
  return { authMode, pageLimit, textCap, toolTextCap, allowUploadProbe, legacyRoute }
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

/** URL 路径解析：返回 { pathname }，畸形 % 转义返回 null（上层回 400）。 */
export function parsePath(rawUrl) {
  try {
    return new URL(rawUrl ?? '/', 'http://probe.internal').pathname
  } catch {
    return null
  }
}

/**
 * Message.content（string | 块数组）→ { text, attachments }。
 * text 块按换行拼接；非 text 块计数为 attachments（M0 不内联图片等）。
 */
export function extractContent(content) {
  if (typeof content === 'string') return { text: content, attachments: 0 }
  if (Array.isArray(content)) {
    const parts = []
    let attachments = 0
    for (const block of content) {
      if (block && typeof block === 'object') {
        if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
        else attachments += 1
      } else if (typeof block === 'string') {
        parts.push(block)
      } else {
        attachments += 1
      }
    }
    return { text: parts.join('\n'), attachments }
  }
  return { text: '', attachments: 0 }
}

function truncate(text, cap) {
  if (typeof text !== 'string' || text.length <= cap) return text
  return `${text.slice(0, cap)}…[truncated ${text.length - cap} chars]`
}

/**
 * 一条当前 surface 事件 → 消息行（或 null = 不上屏，只计数）。
 * 投影规则与 Session.deriveMessages 对齐：空内容 assistant 跳过（interrupted 除外）。
 */
export function projectEvent(event, caps) {
  if (!event || typeof event !== 'object' || typeof event.seq !== 'number') return null
  const data = event.data
  if (!data || typeof data !== 'object') return null
  if (event.type === 'user/message') {
    const { text, attachments } = extractContent(data.message?.content ?? data.content)
    return {
      seq: event.seq,
      time: event.time,
      role: 'user',
      source: typeof data.source === 'string' ? data.source : 'user',
      text: truncate(text, caps.textCap),
      attachments,
    }
  }
  if (event.type === 'assistant/message') {
    const msg = data.message ?? {}
    const { text, attachments } = extractContent(msg.content)
    const interrupted = data.interrupted === true
    if (!text && !attachments && !interrupted) return null
    const row = {
      seq: event.seq,
      time: event.time,
      role: 'assistant',
      text: truncate(text, caps.textCap),
      attachments,
      interrupted,
    }
    if (typeof msg.provider === 'string') row.provider = msg.provider
    if (typeof msg.model === 'string') row.model = msg.model
    if (data.usage && typeof data.usage === 'object') row.usage = data.usage
    return row
  }
  if (event.type === 'tool/result') {
    const msg = data.message ?? {}
    const { text } = extractContent(msg.content)
    const row = {
      seq: event.seq,
      time: event.time,
      role: 'tool',
      callId: msg.toolCallId ?? msg.tool_use_id ?? msg.callId ?? data.callId ?? null,
      isError: msg.isError === true,
      text: truncate(text, caps.toolTextCap),
    }
    return row
  }
  return null
}

/**
 * 倒序游标分页：surface 事件列表（升序）→ 最新一页消息（页内升序）。
 * before = 排他上界 seq；返回 { messages, nextBefore, hasMore, counts }。
 * nextBefore = 本页最旧一条的 seq（下一页的 before）；无更旧消息时为 null。
 */
export function paginateMessages(events, { before, limit }, caps) {
  const cap = clampInt(limit, 1, caps.pageLimit, DEFAULT_PAGE_LIMIT)
  const rows = []
  const counts = { total: 0, user: 0, assistant: 0, tool: 0, other: 0 }
  for (const event of Array.isArray(events) ? events : []) {
    counts.total += 1
    const row = projectEvent(event, caps)
    if (!row) {
      counts.other += 1
      continue
    }
    counts[row.role] += 1
    if (Number.isFinite(before) && row.seq >= before) continue
    rows.push(row)
  }
  const page = rows.length > cap ? rows.slice(rows.length - cap) : rows
  const olderExists = page.length > 0 && rows.some((r) => r.seq < page[0].seq)
  return {
    messages: page,
    nextBefore: olderExists ? page[0].seq : null,
    hasMore: olderExists,
    counts,
  }
}

/** /pet/v1/sessions/{id}/messages 路径匹配；不匹配返回 null。 */
export function matchMessagesPath(pathname, route = ROUTE) {
  const prefix = `${route}/sessions/`
  if (!pathname?.startsWith(prefix)) return null
  const rest = pathname.slice(prefix.length)
  const m = /^([^/]+)\/messages$/.exec(rest)
  if (!m) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return null
  }
}
