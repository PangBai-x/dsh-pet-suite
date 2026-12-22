/**
 * 直播闸门纯状态机（M6 前置 / D66）：敏感词 → 抽样 → 冷却 → 忙线抑制。
 *
 * 设计依据：§13 节流（同用户 60s 冷却 / ≤50 字回复 / 敏感词丢 / 抽样旋钮一处 /
 * 不设全局频率上限——忙线抑制是天然限流）、§13.1 裁定（敏感词只拦弹幕输入，
 * 礼物/上舰/关注是事件型不过文本过滤；P0/P1 豁免忙线抑制；主人 UID 绕抽样/冷却/
 * 抑制）。全部纯函数 / 显式状态机，注入 clock/random 可测（AGENTS 时序测试纪律）。
 */
import type { MessageTrust } from './memory.js'

/** 闸门只看三件事：事件类型、说话人 ID（B 站数字 UID / 抖音字符串 UID 都吃）、弹幕文本。 */
export type LiveGateEvent = { kind: 'danmaku' | 'gift' | 'guard' | 'follow'; uid: number | string; text?: string }

/**
 * 内置敏感词底表（用户裁定：可配 + 内置底表）：只拦弹幕文本进生成链，防广告/
 * 诱导/违法内容被 LLM 复述（弹幕是零信任输入，红线 3）。config `sensitiveWords`
 * 在此之上叠加，全部子串匹配（ASCII 不分大小写）。
 */
export const BUILTIN_SENSITIVE_WORDS: readonly string[] = [
  '加微信',
  '加qq',
  '加v',
  '约炮',
  '裸聊',
  '招嫖',
  '代刷',
  '刷单',
  '博彩',
  '赌球',
  '六合彩',
  '外挂',
  '发卡网',
]

/** 命中返回该词（供留痕），未命中 null。配置词去首尾空白，ASCII 不分大小写。 */
export function containsSensitiveWord(text: string, extraWords: readonly string[] = []): string | null {
  const lower = text.toLowerCase()
  for (const word of [...BUILTIN_SENSITIVE_WORDS, ...extraWords]) {
    const w = word.toLowerCase().trim()
    if (w && lower.includes(w)) return w
  }
  return null
}

export interface LiveGateParams {
  /** 弹幕抽样率 0..1（只作用于弹幕输入；礼物/上舰/关注/主人不抽样）。 */
  sampleRate: number
  /** 同用户冷却秒数（§13 出厂 60s；owner 豁免）。 */
  userCooldownSec: number
  /** 敏感词附加表（在内置底表之上叠加）。 */
  sensitiveWords: readonly string[]
}

export type LiveGateReason = 'ok' | 'sensitive' | 'sampled' | 'cooldown' | 'busy'

export interface LiveGateDecision {
  reply: boolean
  reason: LiveGateReason
}

/** 每直播 row 一份的冷却记账（测试注入 clock/random）；键 = 字符串化的平台 UID
 *  （B 站数字 UID / 抖音 19 位字符串 UID 统一字符串化，避免跨安全整数丢精度）。 */
export class LiveGate {
  private readonly userLast = new Map<string, number>()

  constructor(
    private readonly params: LiveGateParams,
    private readonly clock: () => number = Date.now,
    private readonly random: () => number = Math.random,
  ) {}

  /**
   * 判定事件是否生成。序：敏感词（只弹幕）→ 抽样（只弹幕，owner 绕）→
   * 冷却（owner 豁免）→ 忙线抑制（只 p2 弹幕；礼物/主人豁免，§13 line 623）。
   * 纯判定无副作用——通过后由 commit 记账。
   */
  decide(event: LiveGateEvent, trust: MessageTrust, busy: boolean): LiveGateDecision {
    if (event.kind === 'danmaku') {
      if (containsSensitiveWord(event.text ?? '', this.params.sensitiveWords)) {
        return { reply: false, reason: 'sensitive' }
      }
      if (trust !== 'owner' && this.random() >= this.params.sampleRate) {
        return { reply: false, reason: 'sampled' }
      }
    }
    if (trust !== 'owner') {
      const key = this.userKey(event)
      const last = key ? this.userLast.get(key) : undefined
      if (last !== undefined && this.clock() - last < this.params.userCooldownSec * 1000) {
        return { reply: false, reason: 'cooldown' }
      }
    }
    if (busy && trust !== 'owner' && event.kind === 'danmaku') {
      return { reply: false, reason: 'busy' }
    }
    return { reply: true, reason: 'ok' }
  }

  /** 事件被接受后记账（冷却窗口起点）。uid 匿名/空（0 / ''）不记账。 */
  commit(event: LiveGateEvent, trust: MessageTrust): void {
    if (trust === 'owner') return
    const key = this.userKey(event)
    if (key) this.userLast.set(key, this.clock())
  }

  private userKey(event: LiveGateEvent): string {
    const raw = String(event.uid ?? '').trim()
    return raw && raw !== '0' ? raw : ''
  }

  snapshot(): { users: number } {
    return { users: this.userLast.size }
  }
}
