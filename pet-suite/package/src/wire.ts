/**
 * HTTP 线路纯函数（probe 实证版移植）：路径解析、消息投影、倒序游标分页。
 * 零副作用，wire 单测覆盖（M0 probe 的 shared.js 同款逻辑，M1 收编进 core）。
 */

export const DEFAULT_PAGE_LIMIT = 50
export const MAX_PAGE_LIMIT = 200
export const TEXT_CAP = 4000
export const TOOL_TEXT_CAP = 1000

/** URL 路径解析：畸形转义返回 null（上层 400）。 */
export function parsePath(rawUrl: string | undefined): string | null {
  try {
    return new URL(rawUrl ?? '/', 'http://pet.internal').pathname
  } catch {
    return null
  }
}

/** /pet/v1/sessions/{id}/attachments 匹配 → sessionId（M3.1；/messages 同款形状）。 */
export function matchAttachmentsPath(pathname: string | null, route = '/pet/v1'): string | null {
  const prefix = `${route}/sessions/`
  if (!pathname?.startsWith(prefix)) return null
  const rest = pathname.slice(prefix.length)
  const m = /^([^/]+)\/attachments$/.exec(rest)
  if (!m?.[1]) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return null
  }
}

/** /pet/v1/sessions/{id}/voice 匹配 → sessionId（M3.3 语音输入，D17）。 */
export function matchVoicePath(pathname: string | null, route = '/pet/v1'): string | null {
  const prefix = `${route}/sessions/`
  if (!pathname?.startsWith(prefix)) return null
  const rest = pathname.slice(prefix.length)
  const m = /^([^/]+)\/voice$/.exec(rest)
  if (!m?.[1]) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return null
  }
}

/** /pet/v1/sessions/{id}/messages 匹配 → sessionId；段级 decodeURIComponent。 */
export function matchMessagesPath(pathname: string | null, route = '/pet/v1'): string | null {
  const prefix = `${route}/sessions/`
  if (!pathname?.startsWith(prefix)) return null
  const rest = pathname.slice(prefix.length)
  const m = /^([^/]+)\/messages$/.exec(rest)
  if (!m?.[1]) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return null
  }
}

/** Message.content（string | 块数组）→ {text, attachments, attachmentNames?}。
 *  attachmentNames：附件块（image/file）的显示名（M3.1：桌宠历史占位渲染用）。 */
export function extractContent(content: unknown): { text: string; attachments: number; attachmentNames?: string[] } {
  if (typeof content === 'string') return { text: content, attachments: 0 }
  if (Array.isArray(content)) {
    const parts: string[] = []
    let attachments = 0
    const names: string[] = []
    for (const block of content) {
      if (block && typeof block === 'object') {
        const b = block as { type?: unknown; text?: unknown; attachment?: { name?: unknown } }
        if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
        else if (b.type === 'image' || b.type === 'file') {
          attachments += 1
          if (typeof b.attachment?.name === 'string' && b.attachment.name) names.push(b.attachment.name)
        } else attachments += 1
      } else if (typeof block === 'string') {
        parts.push(block)
      } else {
        attachments += 1
      }
    }
    return { text: parts.join('\n'), attachments, ...(names.length > 0 ? { attachmentNames: names } : {}) }
  }
  return { text: '', attachments: 0 }
}

function truncate(text: string, cap: number): string {
  if (text.length <= cap) return text
  return `${text.slice(0, cap)}…[truncated ${text.length - cap} chars]`
}

export interface MessageRow {
  seq: number
  time: number
  role: 'user' | 'assistant' | 'tool'
  text: string
  attachments?: number
  source?: string
  provider?: string
  model?: string
  interrupted?: boolean
  usage?: unknown
  callId?: unknown
  isError?: boolean
}

/** 一条 surface 事件 → 消息行（或 null = 不上屏）。与 Session.deriveMessages 规则对齐。 */
export function projectEvent(event: unknown): MessageRow | null {
  if (!event || typeof event !== 'object') return null
  const e = event as { type?: unknown; seq?: unknown; time?: unknown; data?: unknown }
  if (typeof e.seq !== 'number' || !e.data || typeof e.data !== 'object') return null
  const data = e.data as Record<string, unknown>
  if (e.type === 'user/message') {
    // 事件形状（M3.1 会话日志实证，与 assistant/message 不对称）：user/message 的
    // content 直接在 data.content（data.message 不存在）；source = {kind, rpcId?}。
    // source.kind !== 'user' 的行是宿主注入（time-context 等），不是用户对话面 → 跳过。
    const source = (data.source ?? {}) as { kind?: unknown }
    if (typeof source.kind === 'string' && source.kind !== 'user') return null
    const holder = (data.content !== undefined ? data : (data.message ?? {})) as { content?: unknown }
    const { text, attachments, attachmentNames } = extractContent(holder.content)
    return {
      seq: e.seq,
      time: typeof e.time === 'number' ? e.time : 0,
      role: 'user',
      text: truncate(text, TEXT_CAP),
      ...(attachments > 0 ? { attachments } : {}),
      ...(attachmentNames ? { attachmentNames } : {}),
      ...(typeof data.source === 'string' ? { source: data.source } : {}),
    }
  }
  if (e.type === 'assistant/message') {
    const msg = (data.message ?? {}) as { content?: unknown; provider?: unknown; model?: unknown }
    const { text, attachments } = extractContent(msg.content)
    const interrupted = data.interrupted === true
    if (!text && !attachments && !interrupted) return null
    return {
      seq: e.seq,
      time: typeof e.time === 'number' ? e.time : 0,
      role: 'assistant',
      text: truncate(text, TEXT_CAP),
      ...(attachments > 0 ? { attachments } : {}),
      interrupted,
      ...(typeof msg.provider === 'string' ? { provider: msg.provider } : {}),
      ...(typeof msg.model === 'string' ? { model: msg.model } : {}),
      ...(data.usage && typeof data.usage === 'object' ? { usage: data.usage } : {}),
    }
  }
  if (e.type === 'tool/result') {
    const msg = (data.message ?? {}) as { content?: unknown; toolCallId?: unknown; isError?: unknown }
    const { text } = extractContent(msg.content)
    return {
      seq: e.seq,
      time: typeof e.time === 'number' ? e.time : 0,
      role: 'tool',
      callId: msg.toolCallId ?? data.callId ?? null,
      isError: msg.isError === true,
      text: truncate(text, TOOL_TEXT_CAP),
    }
  }
  return null
}

export interface Paged {
  messages: MessageRow[]
  nextBefore: number | null
  hasMore: boolean
  counts: { total: number; user: number; assistant: number; tool: number; other: number }
}

/** 倒序游标分页：升序 surface 事件 → 最新一页（页内升序）+ nextBefore。 */
export function paginateMessages(events: readonly unknown[], { before, limit }: { before?: number; limit?: number }): Paged {
  const cap = Math.min(Math.max(1, Math.floor(limit ?? DEFAULT_PAGE_LIMIT)), MAX_PAGE_LIMIT)
  const rows: MessageRow[] = []
  const counts = { total: 0, user: 0, assistant: 0, tool: 0, other: 0 }
  for (const event of events) {
    counts.total += 1
    const row = projectEvent(event)
    if (!row) {
      counts.other += 1
      continue
    }
    counts[row.role] += 1
    if (before !== undefined && row.seq >= before) continue
    rows.push(row)
  }
  const page = rows.length > cap ? rows.slice(rows.length - cap) : rows
  const olderExists = page.length > 0 && rows.some((r) => r.seq < page[0]!.seq)
  return {
    messages: page,
    nextBefore: olderExists ? page[0]!.seq : null,
    hasMore: olderExists,
    counts,
  }
}
