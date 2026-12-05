/**
 * 朗读文本清洗与切段（纯函数，无 DOM / 无 import）——供 webtts.mjs 与 node:test 直测。
 *
 * 口径逐条对齐桌宠 `pet/chat_reply_voice.py` 的 clean_for_speech / split_sentences
 * （D53「念出回复」）：代码块不念（留占位说明）、图片删、链接只念文字、行内代码保内容、
 * 标题/引用/列表记号剥、表格分隔线删、强调记号剥、尖括号标签删、空白压缩；
 * **不去 emoji**（桌宠同口径）。切句丢弃纯标点碎片，避免空串白跑一次网络往返。
 *
 * 切段（splitSpeechChunks）：按句末标点断句，**逐句独立**（不聚合），单句超过
 * max 字再按就近标点/硬切拆。逐字对齐桌宠 `split_sentences`（D97+）：两者发给
 * `/pet/v1/tts` 的文本必须完全一致，才能命中同一份服务端内容哈希缓存——
 * 否则 DSH Web 朗读过的那条，桌宠再点会另算一次（跨端重复合成）。
 * 80 字远小于服务端单次 600 字截断（tts.ts MAX_TTS_CHARS），不聚合也不触发截断。
 */

const CODE_BLOCK_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g
const IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g
const LINK_RE = /\[([^\]]+)\]\([^)]*\)/g
const INLINE_CODE_RE = /`([^`]*)`/g
const HEADING_RE = /^[ \t]{0,3}#{1,6}[ \t]*/gm
const QUOTE_RE = /^[ \t]{0,3}>[ \t]?/gm
const BULLET_RE = /^[ \t]{0,3}(?:[-*+]|\d{1,2}[.)])[ \t]+/gm
const TABLE_RULE_RE = /^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/gm
const EMPHASIS_RE = /\*\*|__|~~|(?<!\*)\*(?!\*)|(?<!_)_(?!_)/g
const ANGLE_TAG_RE = /<[^>\n]{1,120}>/g
const SPACES_RE = /[ \t]{2,}/g
const SENTENCE_SPLIT_RE = /(?<=[。！？!?；;…])/
/** 硬切时的「就近切」位置：逗号、顿号、冒号、破折号、空格。 */
const SOFT_BREAK_RE = /[，,、：:\u2014\-—\s]/g

/** 把一段 markdown 回复清成「能念」的纯文本（与桌宠 clean_for_speech 同口径）。 */
export function cleanForSpeech(text) {
  const source = String(text ?? '')
  if (!source) return ''
  let result = source.replace(CODE_BLOCK_RE, ' 代码略 ')
  result = result.replace(IMAGE_RE, ' ')
  result = result.replace(LINK_RE, '$1')
  result = result.replace(INLINE_CODE_RE, '$1')
  result = result.replace(TABLE_RULE_RE, '')
  result = result.replace(HEADING_RE, '')
  result = result.replace(QUOTE_RE, '')
  result = result.replace(BULLET_RE, '')
  result = result.replace(EMPHASIS_RE, '')
  result = result.replace(ANGLE_TAG_RE, ' ')
  const lines = []
  for (const line of result.split(/\r?\n/)) {
    const collapsed = line.replace(SPACES_RE, ' ').trim()
    if (collapsed) lines.push(collapsed)
  }
  return lines.join('\n').trim()
}

/** 把超长的片段按就近标点切开，切不出来才硬切（照桌宠 _hard_split）。 */
function hardSplit(piece, maxChars) {
  const out = []
  let rest = piece
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars)
    let cut = null
    for (const match of window.matchAll(SOFT_BREAK_RE)) cut = match.index + match[0].length
    if (cut === null || cut < maxChars / 3) cut = maxChars
    const chunk = rest.slice(0, cut).trim()
    if (chunk) out.push(chunk)
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}

/**
 * 清洗 → 按句断句 → 逐句独立（超长句再拆），与桌宠 split_sentences 逐字同口径。
 * 纯空白 / 纯标点（无任何字母数字）的碎片丢弃；空文本返回 []。
 *
 * 默认 80 = 桌宠 chat_reply_voice.MAX_SENTENCE_CHARS。两端同文同段 ⇒ 服务端
 * ttsCacheKey（协议+地址+模型+音色+语速+文本）命中同一份缓存，跨端不重复合成。
 */
export function splitSpeechChunks(text, maxChars = 80) {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 80
  const cleaned = cleanForSpeech(text)
  if (!cleaned) return []
  const chunks = []
  for (const raw of cleaned.split(SENTENCE_SPLIT_RE)) {
    for (const paragraph of raw.split(/\r?\n/)) {
      const piece = paragraph.trim()
      if (!piece) continue
      if (![...piece].some((ch) => /[0-9a-zA-Z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch))) continue
      for (const part of hardSplit(piece, limit)) chunks.push(part)
    }
  }
  return chunks
}
