/**
 * QQ 闸门纯函数（M5 第一刀 / D60）：OneBot 11 事件解析、trust 分级、群节流。
 *
 * 设计依据：D23（同用户 60s 冷却 / 回复单条 ≤50 字 / 单群 ≤N 条每分钟滑动窗口 /
 * 忙线抑制——主人不受抑制、入 depth-1 待办）、§12.3（owner 判定 = QQ 号 ∈ admin_qqs）、
 * 红线 3（群内他人消息 <untrusted> 包裹，复用 memory.ts 的 wrapUntrusted）。
 * 全部纯函数 / 显式状态机，注入 clock 可测（AGENTS 时序测试纪律）。
 */

import type { MessageTrust } from './memory.js'

// ── OneBot 11 事件解析 ───────────────────────────────────────────────────────

export type OnebotFrameKind = 'message' | 'meta' | 'other'

export interface ParsedQqMessage {
  kind: 'message'
  /** 机器人自己的消息（回声）→ 调用方直接忽略，防自环。 */
  self: boolean
  /** 事件来源传输（D70）：回复发送按它路由到对应传输。 */
  source: 'onebot' | 'official'
  isGroup: boolean
  /** OneBot message_id（幂等键：requestId = pet-qq-<message_id>）。 */
  messageId: string
  selfId: number | null
  /** OneBot = QQ 号（数字）；官方传输 = openid（字符串，每 appid 独立但稳定）。 */
  senderId: number | string | null
  /** 发送者显示名（D116，仅为提示词里的附注；身份一律以 senderId 为准）：
   *  OneBot = 群名片 > 昵称 > 匿名昵称；官方 = author.username（常缺）。缺省 = 空串。 */
  senderName?: string
  /** OneBot = 群号（数字）；官方传输 = group_openid（字符串）。 */
  groupId: number | string | null
  /** 纯文本正文（CQ 码剥离 / segment 拼接）；纯语音消息为空串。 */
  text: string
  /** 群内 @ 了机器人（@全体成员不算，宁勿误）。 */
  atMe: boolean
  /** 语音消息（D61）：首个 record 段的 data.file（base64:// / file:/// / http(s)）。 */
  voice: string | null
  /** D151：随消息收到的图片引用（image 段的 file/url；官方 Bot = attachments 图片 URL）。
   *  仅取引用字符串，真正的下载/魔数校验在 qq.ts 侧做；群里他人图片同样带身份标签。 */
  images: string[]
  /** D139：全量群消息（后台开通「获取群内全部消息」后的观察窗）——只记档日志供复盘，
   *  不进 LLM、不占闸门/幂等、不回复。与 atMe 无关：即便正文里 @ 了机器人也只记不回
   *  （真正要回的 @ 消息由 GROUP_AT_MESSAGE_CREATE 单独推一次，避免双发）。 */
  observeOnly?: boolean
  /** D159：官方群消息原文（剥 @ 之前）——仅用于状态卡诊断「@ 没识别到」，不进提示词。 */
  rawContent?: string
}

export interface ParsedQqMeta {
  kind: 'meta'
  type: string
}

export type ParsedQqFrame = ParsedQqMessage | ParsedQqMeta | { kind: 'other' }

interface CqSegment {
  type: string
  data: Record<string, unknown>
}

/** 消息体两种形态都吃：CQ 码字符串（go-cqhttp 传统）与 segment 数组（OneBot 11 标准）。 */
function messageSegments(message: unknown): CqSegment[] {
  if (typeof message === 'string') {
    const out: CqSegment[] = []
    const re = /\[CQ:([a-zA-Z]+)((?:,[^\[\]]*)?)\]/g
    let last = 0
    for (const m of message.matchAll(re)) {
      const text = message.slice(last, m.index ?? last)
      if (text) out.push({ type: 'text', data: { text } })
      const data: Record<string, unknown> = {}
      for (const pair of (m[2] ?? '').split(',')) {
        const idx = pair.indexOf('=')
        if (idx > 0) data[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim()
      }
      out.push({ type: m[1] ?? '', data })
      last = (m.index ?? last) + m[0].length
    }
    const tail = message.slice(last)
    if (tail) out.push({ type: 'text', data: { text: tail } })
    return out
  }
  if (Array.isArray(message)) {
    return message
      .filter((s): s is CqSegment => Boolean(s) && typeof s === 'object')
      .map((s) => ({ type: String((s as CqSegment).type ?? ''), data: ((s as CqSegment).data ?? {}) as Record<string, unknown> }))
  }
  return []
}

function segmentText(segments: readonly CqSegment[]): string {
  return segments
    .filter((s) => s.type === 'text' && typeof s.data.text === 'string')
    .map((s) => String(s.data.text))
    .join('')
    .trim()
}

function atTargets(segments: readonly CqSegment[]): string[] {
  return segments
    .filter((s) => s.type === 'at')
    .map((s) => String(s.data.qq ?? ''))
    .filter(Boolean)
}

function firstRecordFile(segments: readonly CqSegment[]): string | null {
  const hit = segments.find((s) => s.type === 'record')
  if (!hit) return null
  const file = hit.data.file
  return typeof file === 'string' && file ? file : null
}

/** D151：image 段的 file（base64:// / file:/// / http(s)）优先，url 兜底。 */
function imageFiles(segments: readonly CqSegment[]): string[] {
  return segments
    .filter((s) => s.type === 'image')
    .map((s) => {
      const file = typeof s.data.file === 'string' ? s.data.file.trim() : ''
      if (file) return file
      const url = typeof s.data.url === 'string' ? s.data.url.trim() : ''
      return url
    })
    .filter(Boolean)
}

/** 解析一条 OneBot 11 ws 帧；非消息/心跳帧归 `other`。 */
export function parseOnebotFrame(frame: unknown): ParsedQqFrame {
  if (!frame || typeof frame !== 'object') return { kind: 'other' }
  const f = frame as Record<string, unknown>
  const postType = String(f.post_type ?? '')
  if (postType === 'meta_event') {
    return { kind: 'meta', type: String(f.meta_event_type ?? '') }
  }
  if (postType !== 'message') return { kind: 'other' }
  const messageType = String(f.message_type ?? '')
  if (messageType !== 'private' && messageType !== 'group') return { kind: 'other' }
  const selfId = typeof f.self_id === 'number' ? f.self_id : null
  const senderId = typeof f.user_id === 'number' ? f.user_id : null
  const groupId = messageType === 'group' && typeof f.group_id === 'number' ? f.group_id : null
  const segments = messageSegments(f.message)
  const text = segmentText(segments)
  const atMe = messageType === 'group'
    && selfId !== null
    && atTargets(segments).some((q) => q === String(selfId))
  const self = selfId !== null && senderId !== null && senderId === selfId
  const messageId = typeof f.message_id === 'number' || typeof f.message_id === 'string'
    ? String(f.message_id)
    : ''
  // D116：显示名（匿名消息用匿名昵称，不外露真名片/昵称）；只是附注，身份看 senderId。
  const sender = (f.sender && typeof f.sender === 'object' ? f.sender : {}) as Record<string, unknown>
  const anonymous = (f.anonymous && typeof f.anonymous === 'object' ? f.anonymous : null) as Record<string, unknown> | null
  const nameOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const senderName = nameOf(anonymous?.name) || nameOf(sender.card) || nameOf(sender.nickname)
  return {
    kind: 'message',
    self,
    source: 'onebot',
    isGroup: messageType === 'group',
    messageId,
    selfId,
    senderId,
    ...(senderName ? { senderName } : {}),
    groupId,
    text,
    atMe,
    voice: firstRecordFile(segments),
    images: imageFiles(segments),
  }
}

// ── trust 分级（红线 3 + §9.3 管理员判定） ──────────────────────────────────

/**
 * 来源信任：owner = 发送者 ∈ admin_qqs（只看 QQ 号，群聊私聊同判）；
 * 群内非 owner = group-other（<untrusted> 包裹进上下文；蒸馏时只记成带身份 ID 的
 * 「关于别人」记录，不记成主人的事——D116）；
 * 私聊非 owner = dm-other（按人独立入口，原文进上下文；蒸馏时同样只记成「关于别人」）。
 */
export function classifyTrust(senderId: number | string | null, adminQqs: readonly number[], isGroup: boolean): MessageTrust {
  // D133：主人可以有多个 QQ 号（都算同一个人）；OneBot 正常给 number，兼容字符串形态。
  const id = Number(senderId)
  if (senderId !== null && Number.isFinite(id) && adminQqs.includes(id)) return 'owner'
  return isGroup ? 'group-other' : 'dm-other'
}

// ── 群节流（D23） ────────────────────────────────────────────────────────────

export interface QqGateParams {
  requireAt: boolean
  /** 单群每分钟回复上限（D23 出厂建议 6，M5 实测定）。 */
  perGroupPerMinute: number
  /** 同用户冷却秒数（D23：60s）。 */
  userCooldownSec: number
  /** 单群每分钟语音转写上限（D21：防 STT 成本攻击面，出厂 3）。 */
  voicePerGroupPerMinute: number
}

export type GateReason =
  | 'ok'
  | 'at-required'
  | 'user-cooldown'
  | 'group-limit'
  | 'voice-limit'
  | 'busy'
  | 'empty-text'

export interface GateDecision {
  reply: boolean
  reason: GateReason
  /** 仅 reason === 'busy' 且 trust === 'owner' 时为 true（主人消息入待办）。 */
  pending: boolean
}

interface BusyWindow {
  inFlight: boolean
  ownerPending: ParsedQqMessage | null
}

/** 每入口一份的节流与忙线状态（QQ row 持有实例，测试注入 clock）。 */
export class QqGate {
  private readonly windows = new Map<number | string, number[]>()
  /** 群语音转写窗口（D21：与回复窗口分开计，防 STT 成本攻击面）。 */
  private readonly voiceWindows = new Map<number | string, number[]>()
  private readonly userLast = new Map<number | string, number>()
  private readonly busy = new Map<string, BusyWindow>()

  constructor(
    private readonly params: QqGateParams,
    private readonly clock: () => number = Date.now,
  ) {}

  /** 判定该消息是否接话。唯一副作用：忙线窗口内主人的待办登记（depth-1）。 */
  decide(msg: ParsedQqMessage, trust: MessageTrust, entryKey: string, opts: { isVoice?: boolean } = {}): GateDecision {
    // D151：图片也算有效内容（纯图片消息 text 为空但要走视觉模型，不能当空消息丢）。
    if (!msg.text && !msg.voice && !(msg.images && msg.images.length > 0)) return { reply: false, reason: 'empty-text', pending: false }
    if (msg.isGroup && this.params.requireAt && !msg.atMe) {
      return { reply: false, reason: 'at-required', pending: false }
    }
    const window = this.busy.get(entryKey)
    if (window?.inFlight) {
      if (trust === 'owner') {
        // 主人不受抑制（D23）：不丢弃，入 depth-1 待办（新覆盖旧），endTurn 取走
        window.ownerPending = msg
        return { reply: false, reason: 'busy', pending: true }
      }
      return { reply: false, reason: 'busy', pending: false }
    }
    if (trust !== 'owner') {
      const last = this.userLast.get(msg.senderId ?? -1)
      if (last !== undefined && this.clock() - last < this.params.userCooldownSec * 1000) {
        return { reply: false, reason: 'user-cooldown', pending: false }
      }
      const now = this.clock()
      const stamps = this.windows.get(msg.groupId ?? -1) ?? []
      const recent = stamps.filter((t) => now - t < 60_000)
      if (recent.length >= Math.max(1, this.params.perGroupPerMinute)) {
        return { reply: false, reason: 'group-limit', pending: false }
      }
      // D21：群语音单独限频（转写有真实成本），owner 豁免
      if (opts.isVoice) {
        const vstamps = this.voiceWindows.get(msg.groupId ?? -1) ?? []
        const vrecent = vstamps.filter((t) => now - t < 60_000)
        if (vrecent.length >= Math.max(1, this.params.voicePerGroupPerMinute)) {
          return { reply: false, reason: 'voice-limit', pending: false }
        }
      }
    }
    return { reply: true, reason: 'ok', pending: false }
  }

  /** 开忙线窗（生成在途）；owner 待办随窗携带，endTurn 时取走。 */
  beginTurn(entryKey: string, ownerPending: ParsedQqMessage | null = null): void {
    this.busy.set(entryKey, { inFlight: true, ownerPending })
  }

  /** R26：这个入口此刻是否正忙（生成在途）。主动唤醒据此决定要不要占窗，不抢正在进行的回复。 */
  isBusy(entryKey: string): boolean {
    return this.busy.get(entryKey)?.inFlight === true
  }

  /** 回合收尾：关窗并取走主人待办（depth-1，新覆盖旧）。 */
  endTurn(entryKey: string): { ownerPending: ParsedQqMessage | null } {
    const window = this.busy.get(entryKey)
    this.busy.delete(entryKey)
    return { ownerPending: window?.ownerPending ?? null }
  }

  /** 回复发出后记账（冷却 + 群窗口）。owner 只记冷却，不占群窗口。 */
  commitReply(msg: ParsedQqMessage, trust: MessageTrust): void {
    if (msg.senderId !== null) this.userLast.set(msg.senderId, this.clock())
    if (msg.groupId !== null && trust !== 'owner') {
      const stamps = this.windows.get(msg.groupId) ?? []
      stamps.push(this.clock())
      this.windows.set(msg.groupId, stamps)
    }
  }

  /** 语音转写成功后记账（D21 群语音窗口；owner 不占）。 */
  commitVoice(msg: ParsedQqMessage, trust: MessageTrust): void {
    if (msg.groupId !== null && trust !== 'owner') {
      const stamps = this.voiceWindows.get(msg.groupId) ?? []
      stamps.push(this.clock())
      this.voiceWindows.set(msg.groupId, stamps)
    }
  }

  snapshot(): {
    entries: Array<{ key: string; busy: boolean; ownerPending: boolean }>
    groups: Array<{ groupId: number | string; windowCount: number }>
    voiceGroups: Array<{ groupId: number | string; windowCount: number }>
    users: number
  } {
    return {
      entries: [...this.busy.entries()].map(([key, w]) => ({
        key,
        busy: w.inFlight,
        ownerPending: w.ownerPending !== null,
      })),
      groups: [...this.windows.entries()]
        .map(([groupId, stamps]) => {
          const now = this.clock()
          return { groupId, windowCount: stamps.filter((t) => now - t < 60_000).length }
        })
        .filter((g) => g.windowCount > 0),
      voiceGroups: [...this.voiceWindows.entries()]
        .map(([groupId, stamps]) => {
          const now = this.clock()
          return { groupId, windowCount: stamps.filter((t) => now - t < 60_000).length }
        })
        .filter((g) => g.windowCount > 0),
      users: this.userLast.size,
    }
  }
}

/** 回复长度钳制（D23 起：优先句边界，其次就近标点，最后硬切）。上限必须显式给——D121 起没有
 *  「默认 50」这回事（那是自定的出厂值，不是平台约束）；上限未设的入口走 clampReplyTo。 */
export function clampReply(text: string, maxChars: number): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  const window = clean.slice(0, maxChars)
  const sentenceEnd = Math.max(window.lastIndexOf('。'), window.lastIndexOf('！'), window.lastIndexOf('？'),
    window.lastIndexOf('.'), window.lastIndexOf('!'), window.lastIndexOf('?'))
  if (sentenceEnd >= Math.floor(maxChars / 3)) return clean.slice(0, sentenceEnd + 1).trim()
  const softBreak = Math.max(window.lastIndexOf('，'), window.lastIndexOf('、'), window.lastIndexOf('；'),
    window.lastIndexOf(';'), window.lastIndexOf(' '), window.lastIndexOf(':'), window.lastIndexOf('：'))
  if (softBreak >= Math.floor(maxChars / 3)) return clean.slice(0, softBreak + 1).trim()
  return `${window}…`
}

/** D121：按档级上限截断；上限未设（undefined）= 不限制，原样返回（只去首尾空白）。 */
export function clampReplyTo(text: string, maxChars: number | undefined): string {
  return maxChars === undefined ? text.trim() : clampReply(text, maxChars)
}

/** 普通截断（D118：通知 / 报错用）：到上限硬切加省略号，不找句读。诊断信息里的路径、
 *  冒号、错误码必须完整送达——clampReply 的句边界逻辑会把它们切在 `C:` 这种冒号上。 */
export function clipText(text: string, maxChars = 400): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, maxChars)}…`
}
