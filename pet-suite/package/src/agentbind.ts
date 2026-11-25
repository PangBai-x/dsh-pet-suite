/**
 * per-agent 绑定应用：把（入口 → 档 → 卡/模型/能力）落到 live agent 上。
 *
 * 三件事（全部 agent 作用域注册，agent 销毁随 ctx 自动清理）：
 *   1. persona：agent.ctx.systemPrompt.context —— text() 每次提示词组装现读
 *      当前绑定（红线 4 每轮注入；切换下一轮生效，无需重建会话）。
 *      服务取用 = agent.ctx 属性访问（per-agent 层注册，system-prompt 官方语义）；
 *      ctx.get() 取到的是宿主单例，会在全局层注册（0.2.2-rc.5 实测）。
 *   2. 模型：agent.model.select(slot.chatModel) —— D20 档级绑定，持久投影；
 *      绑定变更时重 select。
 *   3. 工具：agent.ctx.tools.restrict({allow}) —— 红线 5 白名单 ∩ D22 档级裁剪；
 *      restrict 要求 scoped context（agent.ctx），全局层会 throw。
 *
 * 变更感知：全局 revision（SlotManager 每次变更 +1）。pre-step 与 text() 里做
 * revision 比对，变更则重应用 —— 切换对下一轮步骤立即生效。
 */

import { randomUUID } from 'node:crypto'
import { composeToolAllowlist, intersectKnownTools, resolveEntry, type EntryId } from './model.js'
import { composePersonaBlock } from './persona.js'
import { entryLabel } from './sessionmap.js'
import type { PetStore } from './store.js'
import type { PetAgentLike, SystemPromptServiceLike, ToolsServiceLike } from './hostservices.js'

export interface AgentBindDeps {
  store: PetStore
  /** 全局配置修订号：任何档/绑定/白名单变更 +1。 */
  revision(): number
  toolWhitelist(): readonly string[]
  /** D20 链首默认（chatChain[0]）：档未绑模型时回退，避免会话残留上档记录模型。
   *  D49：链环不再带推理等级（按通道配），档级绑定仍可带。 */
  chainDefault?(): { provider: string; model: string } | undefined
  /** 显式日志（红线 7：绑定失败绝不静默）。 */
  log?(level: 'info' | 'warn' | 'error', message: string): void
}

interface AppliedState {
  revision: number
  restrictDisposer?: () => void
  personaDisposer?: () => void
  /** 最近一次成功应用的白名单（debug/bindings 观测面；红线 5 验收用）。 */
  toolAllow?: string[]
}

/** agent.id → 已应用状态。agent 销毁由 disposeRegistry 清理（WeakRef 不必要：量小）。 */
const applied = new Map<string, AppliedState>()

export function createUserMessage(content: { type: string; text: string }[], source: { kind: string; form?: string }) {
  return { id: randomUUID(), role: 'user' as const, content, source }
}

/** 给 live agent 注入留痕系统注释（§9.2 硬规则 4：切换要留痕）。 */
export function injectNote(agent: PetAgentLike, note: string): void {
  if (!note) return
  agent.inject(
    createUserMessage([{ type: 'text', text: `（系统注释：${note}）` }], { kind: 'plugin:pet-suite', form: 'note' }),
  )
}

/** 会话映射反查入口（sessionMap 键 = entry|slot）。 */
export function entryOfAgent(agent: PetAgentLike, deps: AgentBindDeps): EntryId | undefined {
  const sessionId = String(agent.session?.id ?? agent.id)
  for (const [key, rec] of Object.entries(deps.store.get().sessionMap)) {
    if (rec.sessionId === sessionId) return key.slice(0, key.indexOf('|')) as EntryId
  }
  return undefined
}

/** agent/created 或首次需要时调用：注册 persona 上下文 + 应用模型/工具。 */
export function bindAgent(agent: PetAgentLike, deps: AgentBindDeps): void {
  const sessionId = String(agent.session?.id ?? agent.id)
  if (applied.has(sessionId)) {
    deps.log?.('info', `[pet-suite] agent 已绑定，跳过（session=${sessionId}）`)
    return
  }
  const log = (msg: string): void => deps.log?.('info', `[pet-suite] ${msg}（session=${sessionId}）`)

  // persona 稳定区注册（一次；text() 内部每次现算，切换即下一轮生效）
  // 服务取用走 agent.ctx 属性访问 —— per-agent 层注册；get() 会拿宿主单例（全局层）。
  const anyCtx = agent.ctx as unknown as Record<string, unknown>
  const systemPrompt = (anyCtx?.systemPrompt ?? agent.ctx.get?.('systemPrompt')) as SystemPromptServiceLike | undefined
  if (!systemPrompt?.context) {
    deps.log?.('warn', `[pet-suite] systemPrompt 服务不可用，persona 未注入（session=${sessionId}）`)
  } else {
    try {
      const personaDisposer = systemPrompt.context({
        name: 'pet-suite:persona',
        order: 520,
        interpolate: false,
        text: () => personaTextFor(sessionId, deps),
      })
      applied.set(sessionId, { revision: -1, personaDisposer })
      log('已注册 pet-suite:persona 上下文（agent 层）')
    } catch (error) {
      deps.log?.('error', `[pet-suite] persona 注册失败（session=${sessionId}）: ${error instanceof Error ? error.message : String(error)}`)
      applied.set(sessionId, { revision: -1 })
    }
  }
  if (!applied.has(sessionId)) applied.set(sessionId, { revision: -1 })
  applyModelAndTools(agent, sessionId, deps, applied.get(sessionId)!)
}

/**
 * 每步（pre-step）调用：未绑定则补绑；revision 变了就重应用模型/工具
 * （切换对下一轮生效）。留痕注入由 commands 直接 agent.inject，这里只管重应用。
 */
export function onPreStep(agent: PetAgentLike, deps: AgentBindDeps): void {
  const sessionId = String(agent.session?.id ?? agent.id)
  let state = applied.get(sessionId)
  if (!state) {
    // announce 错过（如 agent 在监听器挂上前创建）：就地补绑，本轮提示词即生效
    deps.log?.('info', `[pet-suite] pre-step 发现未绑定，补绑（session=${sessionId}）`)
    bindAgent(agent, deps)
    state = applied.get(sessionId)
    if (!state) return
  }
  if (state.revision !== deps.revision()) {
    applyModelAndTools(agent, sessionId, deps, state)
  }
}

function personaTextFor(sessionId: string, deps: AgentBindDeps): string {
  const data = deps.store.get()
  // 会话映射键反查：sessionMap 是 (entry|slot) 键，找含本 sessionId 的记录
  for (const [key, rec] of Object.entries(data.sessionMap)) {
    if (rec.sessionId !== sessionId) continue
    const entry = key.slice(0, key.indexOf('|')) as EntryId
    const resolved = resolveEntry(entry, data)
    if (!resolved.ok) return ''
    return composePersonaBlock({
      slot: resolved.slot,
      card: resolved.card,
      entryLabel: entryLabel(entry),
      temporary: resolved.temporary,
    })
  }
  return ''
}

function applyModelAndTools(agent: PetAgentLike, sessionId: string, deps: AgentBindDeps, state: AppliedState): void {
  const data = deps.store.get()
  let entry: EntryId | undefined
  for (const [key, rec] of Object.entries(data.sessionMap)) {
    if (rec.sessionId === sessionId) {
      entry = key.slice(0, key.indexOf('|')) as EntryId
      break
    }
  }
  if (!entry) {
    deps.log?.('warn', `[pet-suite] 模型/工具应用跳过：会话不在映射中（session=${sessionId}）`)
    state.revision = deps.revision()
    return
  }
  const resolved = resolveEntry(entry, data)
  if (!resolved.ok) {
    deps.log?.('warn', `[pet-suite] 模型/工具应用跳过：${resolved.message}（session=${sessionId}）`)
    state.revision = deps.revision()
    return
  }
  const { slot } = resolved

  // 2. 模型绑定（D20）：档绑定 > 链首默认；select 写会话级持久投影，下一轮生效
  const target = slot.chatModel ?? deps.chainDefault?.()
  try {
    if (target) {
      const selection = { provider: target.provider, model: target.model }
      // D49：推理等级只在**档级绑定**上可能带（链环已无该字段）
      const effort = (target as { reasoningEffort?: 'default' | 'low' | 'medium' | 'high' }).reasoningEffort
      agent.model.select(
        effort && effort !== 'default' ? { ...selection, reasoningEffort: effort } : selection,
      )
      deps.log?.('info', `[pet-suite] 模型已绑定 ${target.provider}/${target.model}${slot.chatModel ? '（档绑定）' : '（链首回退）'}（session=${sessionId}）`)
    }
  } catch (error) {
    deps.log?.('warn', `[pet-suite] 模型 select 失败（不阻塞对话）: ${error instanceof Error ? error.message : String(error)}`)
  }

  // 3. 工具裁剪（红线 5 + D22）：换 restriction = dispose 旧 → 注册新。
  //    M2.2 实测：宿主 restrict 对 allow 未知名 throw（整条失效 → 全工具裸奔），
  //    故先与宿主已知全局工具名取交集，dropped 名显式日志；交集为空仍 restrict
  //    到零工具（fail-closed，绝不跳过）。
  try {
    state.restrictDisposer?.()
    state.restrictDisposer = undefined
    state.toolAllow = undefined
    const anyCtx = agent.ctx as unknown as Record<string, unknown>
    const tools = (anyCtx?.tools ?? agent.ctx.get?.('tools')) as ToolsServiceLike | undefined
    if (tools?.restrict) {
      const composed = composeToolAllowlist(deps.toolWhitelist(), slot)
      const known = ((tools.definitions?.() ?? []) as unknown[])
        .map((d) => (d as { name?: unknown } | null | undefined)?.name)
        .filter((n): n is string => typeof n === 'string')
      const { allow, dropped } = intersectKnownTools(composed, known)
      if (dropped.length > 0) {
        deps.log?.('warn', `[pet-suite] 白名单含宿主未知工具名，已丢弃 [${dropped.join(', ')}]（宿主现有 [${known.join(', ')}]）`)
      }
      state.restrictDisposer = tools.restrict({ allow })
      state.toolAllow = allow
      deps.log?.('info', `[pet-suite] 工具白名单已应用 [${allow.join(', ')}]（session=${sessionId}）`)
    } else {
      deps.log?.('warn', `[pet-suite] tools 服务不可用，白名单未应用（session=${sessionId}）`)
    }
  } catch (error) {
    deps.log?.('warn', `[pet-suite] 工具 restrict 失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  state.revision = deps.revision()
}

/** fiber 卸载清理（core.apply 的 effect disposer 调用）。 */
export function disposeAllBindings(): void {
  for (const state of applied.values()) {
    try {
      state.restrictDisposer?.()
      state.personaDisposer?.()
    } catch {
      /* 卸载尽力而为 */
    }
  }
  applied.clear()
}

export function appliedSessionIds(): string[] {
  return [...applied.keys()]
}

/** 会话 → 最近应用的工具白名单（红线 5 观测面；未应用的会话不出现在表里）。 */
export function appliedToolAllow(): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [sessionId, state] of applied) {
    if (state.toolAllow) out[sessionId] = state.toolAllow
  }
  return out
}
