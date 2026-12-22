/**
 * D108/D110 模型上下文最小限制：必备配置里的 `minContextWindow`（token 数，0 = 关闭）。
 *
 * D110 起不再是「模型上下文 < 门槛就一律跳过」——那样新对话上下文=0 时也会把
 * 198k 模型掐掉，没必要（DSH 自己会在 198k×80% 触发自动压缩）。新口径：
 *
 * - 模型窗口 W >= 门槛 M：直接可用。
 * - W < M：看当前会话已积累的上下文 C：
 *   - C < W × 压缩比例（DSH dsh-compaction-basic 出厂 0.8）→ 还不会触发压缩，放行；
 *   - C >= W × 压缩比例 → 马上要被压缩，跳过，按链序试下一个。
 * - C 估算不到 / 为 0（新会话）→ 一律放行（宁可放行不可错杀）。
 *
 * 容量来源：DSH `llm.resolveModelInfo(provider, model)` 的 `context.contextWindow`
 * （60s 缓存、3s 超时）。当前上下文 C 由档内对话日志按 sessionId 粗估（2 字符≈1 token）。
 *
 * 边界（如实留痕，红线 7）：
 * - 宿主没有 resolveModelInfo / 查询失败 / 元数据缺失 = 无法判定，按原选择放行并 warn；
 * - 全部候选都不可用 = 不落会话级模型，显式 error 说明将用宿主默认路由。
 */
import type { LlmServiceLike } from './hostservices.js'

export interface ModelRoute {
  provider: string
  model: string
}

/** 选模型时的会话上下文：给了就直接用，否则走 deps.currentTokensOf 估算。 */
export interface EligibleContext {
  slotId?: string
  sessionId?: string
  currentTokens?: number
}

export interface ModelPolicyDeps {
  /** 必备配置里的门槛（token）；0 = 不启用过滤。 */
  minContextWindow(): number
  /** DSH llm 服务（ctx.get('llm') 宽容读取，可缺）。 */
  llm?: LlmServiceLike | null
  log?(level: 'info' | 'warn' | 'error', message: string): void
  /** 当前会话已积累上下文（token）；拿不到 = 0（新会话/未知），放行。 */
  currentTokensOf?(slotId: string, sessionId?: string): number | Promise<number>
  /** 自动压缩触发比例（默认 0.8，对齐 DSH dsh-compaction-basic 出厂值）。 */
  compactionRatio?: number
  /** 单次元数据查询超时（默认 3s）。 */
  timeoutMs?: number
  clock?: () => number
}

interface CacheEntry {
  at: number
  /** undefined = 元数据不可用/查询失败（按原选择放行）。 */
  window?: number
  warned: boolean
}

const CACHE_TTL_MS = 60_000
const DEFAULT_TIMEOUT_MS = 3_000
const DEFAULT_COMPACTION_RATIO = 0.8

export class ModelPolicy {
  private readonly cache = new Map<string, CacheEntry>()

  constructor(private readonly deps: ModelPolicyDeps) {}

  get enabled(): boolean {
    return this.deps.minContextWindow() > 0
  }

  /** volatile 配置变更（门槛变了）或宿主模型目录变更时丢弃缓存。 */
  invalidate(): void {
    this.cache.clear()
  }

  /** 查一个路由的上下文容量；结果缓存，失败/未知 = undefined（不抛）。 */
  async contextWindowOf(route: ModelRoute): Promise<number | undefined> {
    if (!this.enabled) return undefined
    const key = `${route.provider}|${route.model}`
    const now = (this.deps.clock ?? Date.now)()
    const hit = this.cache.get(key)
    if (hit && now - hit.at < CACHE_TTL_MS) return hit.window

    const resolve = this.deps.llm?.resolveModelInfo
    let window: number | undefined
    if (typeof resolve !== 'function') {
      if (!hit?.warned) {
        this.deps.log?.('warn', `[pet-suite] 宿主无 llm.resolveModelInfo，无法校验上下文容量（${key}），按原选择调用`)
      }
    } else {
      const timeoutMs = this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const info = await Promise.race([
          Promise.resolve(resolve.call(this.deps.llm!, route.provider, route.model, AbortSignal.timeout(timeoutMs))),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`resolveModelInfo 超时（${timeoutMs}ms）`)), timeoutMs)
          }),
        ])
        const raw = info?.context?.contextWindow
        window = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined
      } catch (error) {
        if (!hit?.warned) {
          this.deps.log?.('warn', `[pet-suite] 模型上下文查询失败（${key}）：${error instanceof Error ? error.message : String(error)}`)
        }
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
    if (window === undefined && !hit?.warned) {
      this.deps.log?.('warn', `[pet-suite] 模型 ${key} 未公布 contextWindow，无法按上下文最小限制过滤，按原选择调用`)
    }
    this.cache.set(key, { at: now, window, warned: true })
    return window
  }

  /**
   * 按链序取第一个可用候选（泛型原样回传，便于调用方保留 reasoningEffort/标签）。
   * D110：低于门槛的模型只在「当前上下文已达其压缩阈值」时跳过；新/短对话放行。
   */
  async eligible<T extends ModelRoute>(candidates: readonly T[], context: EligibleContext = {}): Promise<T | undefined> {
    const min = this.deps.minContextWindow()
    if (!(min > 0)) return candidates[0]
    const ratio = this.deps.compactionRatio ?? DEFAULT_COMPACTION_RATIO
    const rawCurrent = context.currentTokens ?? await this.deps.currentTokensOf?.(context.slotId ?? '', context.sessionId) ?? 0
    const current = Number.isFinite(rawCurrent) ? Math.max(0, rawCurrent) : 0

    for (const candidate of candidates) {
      if (!candidate || !candidate.provider || !candidate.model) continue
      const window = await this.contextWindowOf(candidate)
      if (window === undefined) return candidate
      const key = `${candidate.provider}/${candidate.model}`
      if (window >= min) return candidate
      const compactAt = Math.floor(window * ratio)
      if (current < compactAt) {
        this.deps.log?.(
          'info',
          `[pet-suite] 模型 ${key} 上下文 ${window} < 最小限制 ${min}，但当前上下文 ${current} < 压缩阈值 ${compactAt}，本次放行`,
        )
        return candidate
      }
      this.deps.log?.(
        'warn',
        `[pet-suite] 跳过模型 ${key}：上下文 ${window} < 最小限制 ${min}，且当前上下文 ${current} 已达压缩阈值 ${compactAt}`,
      )
    }
    if (candidates.length > 0) {
      this.deps.log?.('error', `[pet-suite] 没有可用的模型（最小限制 ${min}，当前上下文 ${current}），沿用宿主默认路由（请调整模型链或门槛）`)
    }
    return undefined
  }
}
