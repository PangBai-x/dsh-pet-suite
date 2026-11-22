/**
 * 管理员命令骨架（§9.3 最小集；本机入口 = 持管理级 token 的客户端 + Web GUI 会话总览）。
 *
 * 平台事实（0.2.2-rc.5 实测，设计稿 §9.3 修订）：dsh-commands 只接受小写 ASCII 命令名，
 * 中文命令名直接被拒。故注册：
 *   /pet <中文子命令> [参数]  —— 总命令，中文 UX（角色/档位/记忆/状态）
 *   /pet-role /pet-slot /pet-memory /pet-status —— ASCII 快捷别名（pet- 前缀防撞名）
 *
 * 注册为 DSH 用户命令（subsystems/commands）：不进模型、UI 直显结果。
 * 切换类操作产生留痕注释 → agent.inject 进当前会话（§9.2 硬规则 4）。
 * 每条操作写审计（§9.3）。直播间不注册任何命令（红线 3：弹幕昵称可伪造）。
 */

import { resolveEntry } from './model.js'
import type { EntryId } from './model.js'
import { injectNote, type AgentBindDeps } from './agentbind.js'
import { entryLabel } from './sessionmap.js'
import type { SlotManager } from './slots.js'
import type { MemoryStore } from './memory.js'
import type { PetStore } from './store.js'
import type { CommandResultLike, HostContext, PetAgentLike } from './hostservices.js'

export interface CommandDeps extends AgentBindDeps {
  slots: SlotManager
  memory: MemoryStore
  /** 会话映射反查：sessionId → (入口, 档)。 */
  entryOfSession(sessionId: string): EntryId | undefined
}

export type PetCommandKind = 'role' | 'slot' | 'memory' | 'status'

/** 中文子命令 → kind（/pet 后第一个词）。ASCII 同义词一并收口。 */
const CHINESE_SUBCOMMANDS: Record<string, PetCommandKind> = {
  角色: 'role',
  role: 'role',
  档位: 'slot',
  档: 'slot',
  slot: 'slot',
  记忆: 'memory',
  memory: 'memory',
  状态: 'status',
  status: 'status',
}

/**
 * 纯函数：把 /pet 的 rawInput（"角色 溟月"）拆成 kind + 余参。
 * 无输入 / 未知首词 → undefined（调用方回用法说明）。
 */
export function routePetInput(rawInput: string): { kind: PetCommandKind; rest: string } | undefined {
  const trimmed = rawInput.trim()
  if (!trimmed) return undefined
  const sp = trimmed.search(/\s/)
  const head = (sp === -1 ? trimmed : trimmed.slice(0, sp)).toLowerCase()
  const rest = sp === -1 ? '' : trimmed.slice(sp + 1).trim()
  const kind = CHINESE_SUBCOMMANDS[head]
  return kind ? { kind, rest } : undefined
}

/** 从会话映射反查入口（sessionMap 键 = entry|slot）。 */
export function entryOfSessionFromStore(sessionId: string, store: PetStore): EntryId | undefined {
  for (const [key, rec] of Object.entries(store.get().sessionMap)) {
    if (rec.sessionId === sessionId) return key.slice(0, key.indexOf('|')) as EntryId
  }
  return undefined
}

const NOT_PET = '本会话不是鲸鱼娘会话（桌宠/QQ 入口创建的对话才挂人格档）'

const PET_USAGE = [
  '鲸鱼娘管理命令：',
  '/pet 角色 [列表|卡名] —— 同档轻切换人设（记忆不动）',
  '/pet 档位 [列表|档名|临时 <名>|回|新建 <名>|删除 <名>]',
  '/pet 记忆 [状态|清空] —— 清空需二次确认',
  '/pet 状态 —— 当前档、人设、模型、能力开关',
  '（ASCII 快捷：/pet-role /pet-slot /pet-memory /pet-status）',
].join('\n')

/** 高危二次确认码：60 秒内有效（§9.3）。 */
const confirmCodes = new Map<string, { code: string; at: number }>()
function issueConfirmCode(action: string): string {
  const code = String(Math.floor(100000 + Math.random() * 900000))
  confirmCodes.set(action, { code, at: Date.now() })
  return code
}
function takeConfirmCode(action: string, input: string | undefined): string | undefined {
  const entry = confirmCodes.get(action)
  if (!entry) return undefined
  confirmCodes.delete(action)
  if (Date.now() - entry.at > 60_000) return undefined
  if (input !== undefined && input !== entry.code) return undefined
  return entry.code
}

function text(result: { ok: boolean; note?: string; error?: string; extra?: string }): CommandResultLike {
  if (!result.ok) return { kind: 'error', text: result.error ?? '操作失败' }
  const parts = [result.note, result.extra].filter((v): v is string => Boolean(v))
  return { kind: 'success', text: parts.join('\n') || '完成' }
}

interface PetDeps {
  slots: SlotManager
  memory: MemoryStore
  store: PetStore
  toolWhitelist(): readonly string[]
  entryOfSession(sessionId: string): EntryId | undefined
}

function handleRole(deps: PetDeps, agent: PetAgentLike, input: string): CommandResultLike {
  const entry = deps.entryOfSession(String(agent.session?.id ?? agent.id))
  if (!entry) return { kind: 'error', text: NOT_PET }
  if (!input || input === '列表') {
    const cards = deps.slots.listCards()
    const current = deps.store.binding(entry)?.cardId
    const lines = cards.map((c) => `${c.id === current ? '▶' : '·'} ${c.name}${c.personaPrompt ? '' : '（提示词为空）'}`)
    return { kind: 'success', text: `角色卡库：\n${lines.join('\n')}` }
  }
  const outcome = deps.slots.switchCard(entry, input)
  if (outcome.ok && outcome.note) injectNote(agent, outcome.note)
  return text(outcome)
}

function handleSlot(deps: PetDeps, agent: PetAgentLike, input: string): CommandResultLike {
  const entry = deps.entryOfSession(String(agent.session?.id ?? agent.id))
  if (!entry) return { kind: 'error', text: NOT_PET }
  const slots = deps.slots.listSlots()
  const describe = (): CommandResultLike => {
    const binding = deps.store.binding(entry)
    const lines = slots.map((s) => {
      const active = binding?.slotId === s.id
      const temp = active && binding?.restoredFrom ? '（临时）' : ''
      const model = s.chatModel ? `｜模型 ${s.chatModel.provider}/${s.chatModel.model}` : ''
      return `${active ? '▶' : '·'} ${s.name}${s.factory ? '（出厂）' : ''}${temp}${model}`
    })
    return { kind: 'success', text: `人格档（当前入口：${entryLabel(entry)}）：\n${lines.join('\n')}` }
  }
  if (!input || input === '列表') return describe()
  // /pet 档位 回 —— 退出临时换档
  if (input === '回' || input === '恢复') {
    const outcome = deps.slots.restoreBinding(entry)
    if (outcome.ok && outcome.note) injectNote(agent, outcome.note)
    return text(outcome)
  }
  const tempMatch = /^(?:临时)\s+(.+)$/.exec(input)
  if (tempMatch?.[1]) {
    const outcome = deps.slots.temporaryRebind(entry, tempMatch[1].trim())
    if (outcome.ok && outcome.note) injectNote(agent, outcome.note)
    return text(outcome)
  }
  const delMatch = /^(?:删除)\s+(.+)$/.exec(input)
  if (delMatch?.[1]) {
    const name = delMatch[1].trim()
    const slot = deps.slots.findSlotByName(name)
    if (!slot) return { kind: 'error', text: `没有这个档：${name}` }
    const code = issueConfirmCode(`slot.delete:${slot.id}`)
    return { kind: 'success', text: `⚠ 删档是高危操作：档「${name}」的记忆与对话将随档清理，不可恢复。\n60 秒内回复 /pet 档位 确认 ${code} 执行。` }
  }
  const confirmMatch = /^(?:确认)\s+(\d{6})$/.exec(input)
  if (confirmMatch?.[1]) {
    const pending = [...confirmCodes.entries()].find(([k]) => k.startsWith('slot.delete:'))
    if (!pending) return { kind: 'error', text: '没有待确认的删档操作' }
    const slotId = pending[0].slice('slot.delete:'.length)
    const code = takeConfirmCode(pending[0], confirmMatch[1])
    if (!code) return { kind: 'error', text: '确认码无效或已超时（60 秒）' }
    const outcome = deps.slots.deleteSlot(slotId, code, code)
    if (outcome.ok) deps.memory.clear(slotId) // L2/L3 记忆文件随档清理（映射/频次/绑定在 slots 内级联）
    return text(outcome)
  }
  const createMatch = /^(?:新建)\s+(\S+)(?:\s+(\S+))?$/.exec(input)
  if (createMatch?.[1]) {
    const outcome = deps.slots.createSlot(createMatch[1], createMatch[2])
    return text({ ...outcome, extra: outcome.ok ? '绑定当前入口：/pet 档位 ' + createMatch[1] : undefined })
  }
  // /pet 档位 <名> —— 正式换绑（粘性）
  const outcome = deps.slots.rebindSlot(entry, input)
  if (outcome.ok && outcome.note) injectNote(agent, outcome.note)
  return text(outcome)
}

function handleMemory(deps: PetDeps, agent: PetAgentLike, input: string): CommandResultLike {
  const entry = deps.entryOfSession(String(agent.session?.id ?? agent.id))
  if (!entry) return { kind: 'error', text: NOT_PET }
  const resolved = resolveEntry(entry, deps.store.get())
  if (!resolved.ok) return { kind: 'error', text: resolved.message }
  if (input === '清空') {
    const code = issueConfirmCode(`memory.clear:${resolved.slot.id}`)
    return { kind: 'success', text: `⚠ 清空档「${resolved.slot.name}」的 L2/L3 记忆不可恢复。\n60 秒内回复 /pet 记忆 确认 ${code} 执行。` }
  }
  const confirmMatch = /^确认\s+(\d{6})$/.exec(input)
  if (confirmMatch?.[1]) {
    const code = takeConfirmCode(`memory.clear:${resolved.slot.id}`, confirmMatch[1])
    if (!code) return { kind: 'error', text: '确认码无效或已超时（60 秒）' }
    deps.memory.clear(resolved.slot.id)
    deps.slots.setEntryBinding(entry, deps.store.binding(entry), 'admin') // 仅触发审计留痕
    return { kind: 'success', text: `档「${resolved.slot.name}」的 L2/L3 记忆已清空（L1 对话历史不动；会话清理走删档）` }
  }
  const stats = deps.memory.stats(resolved.slot.id)
  const lines = [
    `档「${resolved.slot.name}」记忆（L2/L3 按档分区）：`,
    `长期事实：${stats.facts} 条`,
    `日摘要：${stats.summaries} 天`,
    stats.latestSummary ? `最近：${stats.latestSummary}` : '最近：无摘要',
  ]
  return { kind: 'success', text: lines.join('\n') }
}

function handleStatus(deps: PetDeps, agent: PetAgentLike): CommandResultLike {
  const entry = deps.entryOfSession(String(agent.session?.id ?? agent.id))
  if (!entry) return { kind: 'error', text: NOT_PET }
  const resolved = resolveEntry(entry, deps.store.get())
  if (!resolved.ok) return { kind: 'error', text: resolved.message }
  const { slot, card, temporary } = resolved
  const caps = Object.entries(slot.capabilities)
    .map(([k, v]) => `${k}=${v.enabled ? '开' : '关'}${v.enabled && (v.cooldownSec > 0 || v.dailyLimit > 0) ? `(${v.cooldownSec}s/${v.dailyLimit}次)` : ''}`)
    .join(' ')
  const lines = [
    `入口：${entryLabel(entry)}${temporary ? '（临时换档）' : ''}`,
    `档：${slot.name}${slot.factory ? '（出厂）' : ''}`,
    `人设：${card.name}（卡库 /pet 角色 查看切换）`,
    `模型：${slot.chatModel ? `${slot.chatModel.provider}/${slot.chatModel.model}（effort=${slot.chatModel.reasoningEffort ?? 'default'}）` : '链首默认'}`,
    `TTS：${slot.ttsBinding ? `${slot.ttsBinding.channelId} 音色 ${slot.ttsBinding.voiceIds.join('/')}` : '链首默认'}`,
    `能力：${caps}`,
    `工具白名单：${deps.toolWhitelist().join(', ')}`,
  ]
  return { kind: 'success', text: lines.join('\n') }
}

export function registerCommands(ctx: HostContext, deps: CommandDeps): () => void {
  const disposers: Array<() => void> = []
  const commands = ctx.commands
  if (!commands) {
    ctx.logger?.warn?.('[pet-suite] commands 服务不可用，管理指令未注册（其余功能不受影响）')
    return () => {}
  }

  const dispatch = (agent: PetAgentLike, kind: PetCommandKind, rest: string): CommandResultLike => {
    switch (kind) {
      case 'role': return handleRole(deps, agent, rest)
      case 'slot': return handleSlot(deps, agent, rest)
      case 'memory': return handleMemory(deps, agent, rest)
      case 'status': return handleStatus(deps, agent)
    }
  }

  const define = (name: string, description: string, handler: (inv: { agent: PetAgentLike; rawInput: string }) => Promise<CommandResultLike> | CommandResultLike, input?: { hint: string }): void => {
    try {
      disposers.push(
        commands.register({
          name,
          description,
          ...(input ? { input: { hint: input.hint } } : {}),
          handler: async (invocation): Promise<CommandResultLike> => {
            try {
              return (await handler({ agent: invocation.agent, rawInput: invocation.rawInput ?? '' })) as CommandResultLike
            } catch (error) {
              return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
            }
          },
        }),
      )
    } catch (error) {
      // 显式告警不中断其余命令（红线 7）：撞名/格式问题可从这里看出。
      ctx.logger?.warn?.(`[pet-suite] 命令 /${name} 注册失败（不影响其余功能）`, error instanceof Error ? error.message : String(error))
    }
  }

  // 总命令：/pet <中文子命令> [参数]
  // input.hint 必须声明：客户端 matchEnter 对无 input 的命令只接受裸命令行，
  // 带参数的行（/pet 档位 新建 X）会静默掉进聊天（0.2.2-rc.5 实测）。
  define('pet', '鲸鱼娘管理命令（中文子命令）：/pet 角色|档位|记忆|状态 …', (inv) => {
    const routed = routePetInput(inv.rawInput)
    if (!routed) return { kind: 'success', text: PET_USAGE }
    return dispatch(inv.agent, routed.kind, routed.rest)
  }, { hint: '角色|档位|记忆|状态 [参数]' })

  // ASCII 快捷别名（pet- 前缀避免与内置命令撞名）
  define('pet-role', '鲸鱼娘：切换/查看角色卡（= /pet 角色）', (inv) => handleRole(deps, inv.agent, inv.rawInput.trim()), { hint: '[列表|卡名]' })
  define('pet-slot', '鲸鱼娘：切换/查看人格档（= /pet 档位）', (inv) => handleSlot(deps, inv.agent, inv.rawInput.trim()), { hint: '[列表|档名|临时 <名>|回|新建 <名>|删除 <名>]' })
  define('pet-memory', '鲸鱼娘：查看/清空当前档记忆（= /pet 记忆）', (inv) => handleMemory(deps, inv.agent, inv.rawInput.trim()), { hint: '[状态|清空]' })
  define('pet-status', '鲸鱼娘：当前档、人设、模型、能力开关（= /pet 状态）', (inv) => handleStatus(deps, inv.agent), { hint: '（本命令无参数）' })

  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
