/**
 * persona 组合（纯函数）：把当前生效（档, 卡）渲染成每轮注入的 system 块。
 * 红线 4：persona 与 preset 解耦，每轮注入 —— text() 每次提示词组装现算，
 * 换卡/换档下一轮自然生效（§9.2 硬规则 3：切换在下一轮生效）。
 */

import type { Capability, Card, Slot } from './model.js'
import { CAPABILITIES } from './model.js'

const CAPABILITY_LABELS: Record<Capability, string> = {
  stt: '语音识别',
  imagegen: '生图',
  videogen: '生视频',
  tts: '语音生成',
}

export interface PersonaInput {
  slot: Slot
  card: Card
  /** 入口显示名（如「桌宠·对话」）；缺省省略。 */
  entryLabel?: string
  /** D24：临时换档时 UI/模型都要知道当前生效档。 */
  temporary?: boolean
}

export function composePersonaBlock(input: PersonaInput): string {
  const { slot, card } = input
  const parts: string[] = []
  const head = input.temporary ? '【当前生效档（临时）】' : '【当前人格】'
  parts.push(`${head}档：${slot.name}｜角色：${card.name}${input.entryLabel ? `｜入口：${input.entryLabel}` : ''}`)
  if (card.personaPrompt.trim()) parts.push(card.personaPrompt.trim())
  if (card.style?.trim()) parts.push(`【表达风格】\n${card.style.trim()}`)
  if (card.taboos?.trim()) parts.push(`【禁忌】\n${card.taboos.trim()}`)
  if (card.examples?.trim()) parts.push(`【示例】\n${card.examples.trim()}`)
  // D22/D23 兜底说明：档级能力开关状态让模型知情（漏网指令由 persona 简短说明兜底）
  const disabled = CAPABILITIES.filter((c) => !slot.capabilities[c].enabled)
  if (disabled.length > 0) {
    parts.push(
      `【能力限制】当前档已禁用：${disabled.map((c) => CAPABILITY_LABELS[c]).join('、')}。` +
        `相关请求请简短说明当前档未开放该能力，不要长篇解释。`,
    )
  }
  return parts.join('\n\n')
}
