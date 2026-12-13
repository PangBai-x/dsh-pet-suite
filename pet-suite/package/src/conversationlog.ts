/**
 * D104 档内对话日志：每个档一份**持久**对话记录，绑同档的所有会话（桌宠/QQ私聊/
 * QQ群/live p0|p1|p2）都往里写、也都能读到彼此的——档 = 共享边界。
 *
 * - 写入点：全局 `session/event` 监听（M2.2 已实证路径），user/message + assistant/message
 *   经 projectEvent 投影后按 sessionId 反查 slotId 落盘；tool/宿主注入行跳过。
 * - 去重：按 `sessionId#seq`（事件重放/重复投递不重复写）；蒸馏隐藏会话不在 sessionMap
 *   里 → 反查不到 slotId → 天然排除，不污染档对话。
 * - 读取：recent(slotId, N) 给 persona【本档对话】段；search(slotId, q) 给手工回查更早原文。
 * - 上限：每档环形截断（默认 5000 条，可配），防止无限增长；超出丢最老的——但 5000 条
 *   远超 persona 注入量，配合蒸馏 L2/L3 摘要，「过了就忘」在 N 条窗口外仍有摘要兜底。
 * - 失败显式日志（红线 7）：写失败不阻塞对话，但留痕。
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteJson, dataDir } from './util.js'
import { projectEvent } from './wire.js'

export type ConversationRole = 'user' | 'assistant' | 'event'

export interface ConversationRow {
  at: number
  sessionId: string
  entry: string
  /** D106：'event' = 直播事件行（弹幕/礼物/上舰/关注），全量落盘供下播复盘。 */
  role: ConversationRole
  text: string
  seq: number
}

interface SlotConversation {
  rows: ConversationRow[]
}

const DEFAULT_CAP = 5000

/** 档内对话日志（每档一个 JSON 文件，内存缓存 + 原子落盘）。 */
export class ConversationLog {
  private readonly dir: string
  private readonly cache = new Map<string, SlotConversation>()

  constructor(dir: string = join(dataDir(), 'conversations')) {
    this.dir = dir
    mkdirSync(this.dir, { recursive: true })
  }

  private pathFor(slotId: string): string {
    return join(this.dir, `${slotId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`)
  }

  private load(slotId: string): SlotConversation {
    const hit = this.cache.get(slotId)
    if (hit) return hit
    let doc: SlotConversation = { rows: [] }
    const path = this.pathFor(slotId)
    if (existsSync(path)) {
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as SlotConversation
        if (parsed && Array.isArray(parsed.rows)) doc = parsed
      } catch {
        /* 损坏显式留空但不删原件（红线 7：原件保留供人工恢复） */
      }
    }
    this.cache.set(slotId, doc)
    return doc
  }

  private persist(slotId: string, doc: SlotConversation): void {
    atomicWriteJson(this.pathFor(slotId), doc)
  }

  /** 写一条；按 sessionId#seq 去重（重复投递不重复写）。返回是否真的新增。 */
  record(slotId: string, row: ConversationRow, cap = DEFAULT_CAP): boolean {
    const doc = this.load(slotId)
    const key = `${row.sessionId}#${row.seq}`
    if (doc.rows.some((r) => `${r.sessionId}#${r.seq}` === key)) return false
    doc.rows.push(row)
    doc.rows.sort((a, b) => a.at - b.at || a.seq - b.seq)
    if (doc.rows.length > cap) doc.rows.splice(0, doc.rows.length - cap)
    this.persist(slotId, doc)
    return true
  }

  /** 最近 N 条（按时间升序）。 */
  recent(slotId: string, limit: number): ConversationRow[] {
    const doc = this.load(slotId)
    const n = Math.max(0, Math.min(limit, doc.rows.length))
    return doc.rows.slice(doc.rows.length - n).map((r) => ({ ...r }))
  }

  /** D110：当前会话已积累的上下文 token 粗估（给模型上下文最小限制用）。
   *
   * 口径：只数本会话的行（不混其它会话），按「2 字符 ≈ 1 token」折算。
   * DSH 的真实计数由 tokenMeter 在压缩时算，插件拿不到那一份；这里故意
   * 偏保守——估算不到 / 偏小只会「少跳过」，让 DSH 自己的 80% 压缩兜底，
   * 不会误杀能用的模型（红线：宁可放行不可错杀）。
   */
  estimateTokens(slotId: string, sessionId?: string): number {
    const doc = this.load(slotId)
    let chars = 0
    for (const row of doc.rows) {
      if (sessionId && row.sessionId !== sessionId) continue
      chars += row.text.length
    }
    return Math.ceil(chars / 2)
  }

  /** 回查更早原文：大小写不敏感的子串匹配，最多返回 limit 条（命中靠后的优先）。 */
  search(slotId: string, query: string, limit = 20): ConversationRow[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const doc = this.load(slotId)
    const hits = doc.rows.filter((r) => r.text.toLowerCase().includes(q))
    const n = Math.max(0, Math.min(limit, hits.length))
    return hits.slice(hits.length - n).map((r) => ({ ...r }))
  }

  clear(slotId: string): void {
    this.cache.delete(slotId)
    atomicWriteJson(this.pathFor(slotId), { rows: [] })
  }

  /** D122：移除某个会话在该档日志里的全部行（入口会话被重置 / 归档后，它的对话不该再进
   *  【本档对话】注入或蒸馏喂料）。返回移除的条数。 */
  pruneSession(slotId: string, sessionId: string): number {
    const doc = this.load(slotId)
    const kept = doc.rows.filter((r) => r.sessionId !== sessionId)
    const removed = doc.rows.length - kept.length
    if (removed === 0) return 0
    doc.rows = kept
    this.persist(slotId, doc)
    return removed
  }
}

export interface ConversationLogDeps {
  log: ConversationLog
  /** sessionId → (slotId, entry)；查不到 = 不记录（蒸馏隐藏会话天然排除）。 */
  resolve: (sessionId: string) => { slotId: string; entry: string } | undefined
  /** 是否启用（配置 conversationWindow > 0 时开）；关闭 = 监听仍在但不写盘。 */
  enabled(): boolean
  /** R26：逐事件跳过钩子——主动唤醒的指令行不落盘（它不是主人的话，她的回复照常落）。 */
  skip?(event: unknown): boolean
  cap?(): number
  logWarn(message: string): void
}

type CtxLike = {
  on(event: string, cb: (a?: unknown, b?: unknown) => void, options?: { global?: boolean }): unknown
}

/** 监听全局 session/event，把对话行写进对应档日志。返回 disposer。 */
export function bindConversationLog(ctx: CtxLike, deps: ConversationLogDeps): () => void {
  const dispose = ctx.on('session/event', (session?: unknown, event?: unknown) => {
    try {
      if (!deps.enabled()) return
      const sessionId = typeof (session as { id?: unknown } | null | undefined)?.id === 'string'
        ? (session as { id: string }).id
        : ''
      if (!sessionId) return
      if (deps.skip?.(event)) return
      const row = projectEvent(event)
      if (!row || (row.role !== 'user' && row.role !== 'assistant') || !row.text.trim()) return
      const resolved = deps.resolve(sessionId)
      if (!resolved) return
      deps.log.record(resolved.slotId, {
        at: row.time || Date.now(),
        sessionId,
        entry: resolved.entry,
        role: row.role,
        text: row.text,
        seq: row.seq,
      }, deps.cap?.())
    } catch (error) {
      deps.logWarn(`[pet-suite][conversationlog] 写入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }) as unknown as () => void
  return () => {
    try { dispose() } catch { /* 卸载尽力而为 */ }
  }
}
