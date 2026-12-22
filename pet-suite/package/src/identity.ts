/**
 * 第三方说话人的身份与说话人判定（D116，设计稿 §10 来源规则）。
 *
 * 昵称只是显示附注——可能重复、可能随时改动；方括号里的稳定 ID 才是身份
 * （QQ 号 / openid / B 站 UID）。ID 相同 = 同一个人（换昵称、换群都还是他），
 * 昵称相同 ≠ 同一个人。进提示词、礼物窗、档内事件日志的他人一律用这里的
 * 标签，各处不自己拼，免得一处带 ID 一处不带。
 */

export type PersonKind = 'qq' | 'qq-official' | 'bili' | 'douyin'

const KIND_TAG: Record<PersonKind, string> = { qq: 'QQ', 'qq-official': 'openid', bili: 'UID', douyin: 'UID' }

/** openid 太长（32 位），标签里只留前 12 位——同一机器人下不会撞，提示词省字。 */
const OPENID_LABEL_CHARS = 12

/**
 * 昵称清洗：剥尖括号/方括号（防在提示词里伪造 untrusted 标签或别人的 ID 标签）、
 * 控制字符与换行（防伪造对话行），限长 32。
 */
export function sanitizeDisplayName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[<>[\]]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32)
    // 截断可能切在代理对中间，去掉留下的孤立代理项（否则落盘变 U+FFFD）
    .replace(/[\ud800-\udfff]$/, '')
    .trim()
}

/** 身份标签：`昵称[QQ:123456]` / `昵称[openid:E8CF3D98D13C]` / `昵称[UID:42]`。
 *  没有昵称就只有 ID 标签；两者都没有（不应出现）= 「未知」。 */
export function personLabel(kind: PersonKind, id: string | number | null | undefined, name?: unknown): string {
  const raw = String(id ?? '').trim()
  const idText = kind === 'qq-official' ? raw.slice(0, OPENID_LABEL_CHARS) : raw
  const tag = idText ? `[${KIND_TAG[kind]}:${idText}]` : ''
  const display = sanitizeDisplayName(name)
  if (display && tag) return `${display}${tag}`
  return tag || display || '未知'
}

/** 说话人角色：由**入口**静态判定（L1 事件不携带 trust 标记）。 */
export type SpeakerRole = 'owner' | 'member' | 'dm' | 'viewer' | 'event'

export const SPEAKER_LABEL: Record<SpeakerRole, string> = {
  owner: '主人',
  member: '群成员',
  dm: '私聊对方',
  viewer: '观众',
  event: '事件',
}

/**
 * 入口 → 说话人角色（蒸馏喂料标注与注入共用同一口径）：
 * - `pet-*` / `qq-private` / `live:*:p1` = 主人（主人自己的对话与弹幕）；
 * - `qq-group:*` / `qq-official-group:*` = 群成员；
 * - `dm:*` = 私聊对方；
 * - `live:*:p2` = 观众；`live:*:p0` = 事件（谢礼会话的 user 行是礼物/上舰通知）。
 * 认不出的入口按「群成员」处理——宁可把主人错当别人，也不能把别人当主人。
 */
export function speakerRoleOf(entry: string): SpeakerRole {
  if (entry === 'qq-private' || entry === 'pet' || entry.startsWith('pet-')) return 'owner'
  if (entry.startsWith('qq-group:') || entry.startsWith('qq-official-group:')) return 'member'
  if (entry.startsWith('dm:')) return 'dm'
  if (entry.startsWith('live:')) {
    if (/:p1$/.test(entry)) return 'owner'
    if (/:p0$/.test(entry)) return 'event'
    return 'viewer'
  }
  return 'member'
}

/** 群会话里「成员发言」的行首形态：`昵称[QQ:号码]：<untrusted>`，或（D116 之前的旧会话）
 *  直接 `<untrusted>`。包裹由 qq.ts 在入口加——成员去不掉也伪造不了（正文里再出现的
 *  同名标签先被 memory.neutralizeUntrustedTags 中和成全角）。
 *  前缀必须长得像插件拼的标签（不含换行/尖括号/方括号的昵称 ≤32 字 + 至多一个 [ID] 标签
 *  + 全角冒号），主人原文里随便出现一个 `<untrusted>` 不会被当成成员。 */
const GROUP_MEMBER_ROW = /^(?:(?:[^\n<>[\]]{0,32}(?:\[[^\n<>[\]]{1,40}\])?)：)?<untrusted>/

/**
 * D116：**逐行**说话人（蒸馏喂料标注与【本档对话】注入共用）。
 * - 群会话（qq-group / qq-official-group）里主人与成员共用一个会话：主人发言 = 原文，
 *   成员发言 = 必带身份前缀 + <untrusted> 包裹（qq.ts 入口分叉）——按行首区分，主人挂在
 *   群里说的话仍记成主人，成员的话不会被当成主人。
 * - 其余入口按 speakerRoleOf 静态判定。
 * - 非 user 行（助手 / 工具）= undefined。
 */
export function speakerOfRow(entry: string, role: string, text: string): SpeakerRole | undefined {
  if (role !== 'user') return undefined
  if (entry.startsWith('qq-group:') || entry.startsWith('qq-official-group:')) {
    return GROUP_MEMBER_ROW.test(text.trimStart()) ? 'member' : 'owner'
  }
  return speakerRoleOf(entry)
}

/** speakerOfRow 的中文标注（主人 / 群成员 / 观众 / 私聊对方 / 事件）。 */
export function speakerLabelOfRow(entry: string, role: string, text: string): string | undefined {
  const speaker = speakerOfRow(entry, role, text)
  return speaker ? SPEAKER_LABEL[speaker] : undefined
}
