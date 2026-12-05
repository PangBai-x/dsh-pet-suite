/**
 * §9.4 通道旋钮（search / reasoning）解析链（D62）。
 *
 * 解析顺序（后者覆盖前者，设计稿 §9.4）：
 *   出厂矩阵（代码兜底）→ channelDefaults 配置（按通道）→ scope 覆盖（store.knobs，
 *   /搜索 /推理 粘性写入）。
 *
 * 通道枚举（D129 修订）：pet｜web｜qq｜live。入口 → 通道映射：
 *   pet-ai/pet-files/pet-shot/pet-screen → pet；qq-private / dm:* / qq-group:* /
 *   qq-official:* / qq-official-group:* → qq（官方 Bot 与 OneBot 共用一份配置）；
 *   live:*:pN → live。web 不是绑定入口（红线 1：Web 是会话总览），agentbind 不触及，
 *   本模块不管 web。存量配置里的 qq-official / qq-onebot 两键仍按 qq-onebot 优先逐键读取，
 *   新写入只落 qq 一个键。
 *
 * 两个旋钮的执行面（D62 实证口径）：
 *   reasoning → agent.model.select({reasoningEffort})（档级绑定显式带 effort 时
 *   优先于通道默认——显式配置压默认）；'default' = 不传参（适配器自己的默认）。
 *   search → 见 agentbind（off = 工具表不可见；auto = 可用由模型自判；always =
 *   persona 区每轮注入「先搜索再回答」指令）。
 *
 * 全部纯函数；来源标注（scope/channel/factory）供 /pet 状态留痕（红线 7 可观测）。
 */

import type { ChannelKnobs } from './config.js'

export type Channel = 'pet' | 'web' | 'qq' | 'live'
/** D129：存量配置的两份旧 QQ 键（只读兜底，不再产出）。 */
type LegacyQqChannel = 'qq-official' | 'qq-onebot'
export type SearchMode = 'off' | 'auto' | 'always'
export type KnobSource = 'scope' | 'channel' | 'factory'

export interface ResolvedKnobs {
  channel: Channel
  search: SearchMode
  reasoning: ChannelKnobs['reasoning']
  searchSource: KnobSource
  reasoningSource: KnobSource
}

/** scope 覆盖（粘性，存 store.knobs[entry]）：只存显式设置的键。 */
export interface KnobOverride {
  search?: SearchMode
  reasoning?: ChannelKnobs['reasoning']
}

const SEARCH_MODES: readonly SearchMode[] = ['off', 'auto', 'always']
const REASONING_LEVELS = ['default', 'low', 'medium', 'high'] as const

/** 入口 → 通道（未知形态按 pet 兜底——pet-* 四入口之外只可能是显式新类型）。 */
export function channelOfEntry(entry: string): Channel {
  // D129：官方 Bot 与 OneBot 只是两条传输，行为旋钮共用一份 qq 配置。
  if (entry === 'qq-private' || entry.startsWith('dm:') || entry.startsWith('qq-group:') || entry.startsWith('qq-official')) return 'qq'
  if (entry.startsWith('live:')) return 'live'
  return 'pet'
}

/** 入口场景（§9.4 出厂矩阵的 qq 通道分私聊/群两行）。 */
export function entryScene(entry: string): 'private' | 'group' | 'default' {
  if (entry.startsWith('qq-group:')) return 'group'
  if (entry === 'qq-private' || entry.startsWith('dm:')) return 'private'
  return 'default'
}

/** §9.4 出厂矩阵（channelDefaults 配置缺该通道时的兜底，不落盘）。 */
export function factoryKnobs(channel: Channel | LegacyQqChannel, scene: 'private' | 'group' | 'default'): ChannelKnobs {
  if (channel === 'qq' || channel === 'qq-onebot' || channel === 'qq-official') {
    if (scene === 'group') return { search: 'off', reasoning: 'low' }
    return { search: 'auto', reasoning: 'default' }
  }
  if (channel === 'live') return { search: 'off', reasoning: 'low' }
  return { search: 'auto', reasoning: 'default' }
}

function validSearch(v: unknown): v is SearchMode {
  return typeof v === 'string' && (SEARCH_MODES as readonly string[]).includes(v)
}

function validReasoning(v: unknown): v is ChannelKnobs['reasoning'] {
  return typeof v === 'string' && (REASONING_LEVELS as readonly string[]).includes(v)
}

/** channelDefaults[channel] 宽容校验：字段缺失/非法 = 该键按出厂矩阵（不整组作废）。 */
function sanitizedChannelKnobs(raw: unknown): Partial<ChannelKnobs> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const out: Partial<ChannelKnobs> = {}
  if (validSearch(r.search)) out.search = r.search
  if (validReasoning(r.reasoning)) out.reasoning = r.reasoning
  return Object.keys(out).length > 0 ? out : undefined
}

/** 宽容校验 store.knobs[entry]（旧数据 / 手改文件不炸）。 */
export function sanitizeOverride(raw: unknown): KnobOverride | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const out: KnobOverride = {}
  if (validSearch(r.search)) out.search = r.search
  if (validReasoning(r.reasoning)) out.reasoning = r.reasoning
  return Object.keys(out).length > 0 ? out : undefined
}

/** D129：qq 配置只写一个键；老配置里若还有两份，新键优先，否则 qq-onebot 优先。 */
function configuredKnobs(
  channelDefaults: Record<string, ChannelKnobs | undefined>,
  channel: Channel,
): ChannelKnobs | undefined {
  if (channel !== 'qq') return channelDefaults[channel]
  return channelDefaults.qq ?? channelDefaults['qq-onebot'] ?? channelDefaults['qq-official']
}

/**
 * §9.4 解析链：scope 覆盖 > channelDefaults[通道] > 出厂矩阵。逐键独立溯源
 * （scope 只覆盖它显式设置的键；channelDefaults 缺键也逐键回退出厂矩阵）。
 */
export function resolveKnobs(
  entry: string,
  channelDefaults: Record<string, ChannelKnobs | undefined>,
  override?: KnobOverride,
): ResolvedKnobs {
  const channel = channelOfEntry(entry)
  const scene = entryScene(entry)
  const factory = factoryKnobs(channel, scene)
  const configured = sanitizedChannelKnobs(configuredKnobs(channelDefaults, channel))
  const ov = override ?? {}
  return {
    channel,
    search: ov.search ?? configured?.search ?? factory.search,
    reasoning: ov.reasoning ?? configured?.reasoning ?? factory.reasoning,
    searchSource: ov.search !== undefined ? 'scope' : configured?.search !== undefined ? 'channel' : 'factory',
    reasoningSource:
      ov.reasoning !== undefined ? 'scope' : configured?.reasoning !== undefined ? 'channel' : 'factory',
  }
}
