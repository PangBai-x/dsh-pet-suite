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

import { normalizeReplyCharLimit, resolveEntry, sessionMapKey, ttsBindingOf } from './model.js'
import type { EntryId } from './model.js'
import { injectNote, type AgentBindDeps } from './agentbind.js'
import { entryLabel } from './sessionmap.js'
import { auditOf, type SlotManager } from './slots.js'
import type { MemoryStore } from './memory.js'
import type { PetStore } from './store.js'
import { resolveKnobs, sanitizeOverride, type SearchMode } from './knobs.js'
import { isOwnerEntry, isDistillEnabledForSlot, isDistillRunning } from './distill.js'
import type { ProactiveService } from './proactive.js'
import type { CommandResultLike, HostContext, PetAgentLike } from './hostservices.js'

export interface CommandDeps extends AgentBindDeps {
  slots: SlotManager
  memory: MemoryStore
  /** 会话映射反查：sessionId → (入口, 档)。 */
  entryOfSession(sessionId: string): EntryId | undefined
  /** M1.5 蒸馏服务（core 挂载；缺失 = 提炼命令显式报错）。 */
  distill?: import('./distill.js').DistillService
  /** D104 档内对话日志（core 挂载；缺失 = 回查命令显式报错）。 */
  conversations?: import('./conversationlog.js').ConversationLog
  /** R26 主动唤醒服务（core 挂载；缺失 = 主动唤醒命令显式报错）。 */
  proactive?: ProactiveService
}

export type PetCommandKind = 'role' | 'slot' | 'memory' | 'status' | 'search' | 'reasoning' | 'proactive'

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
  // §9.4（D62）：中文命令名被平台拒（小写 ASCII only），搜索/推理挂 /pet 子命令
  搜索: 'search',
  search: 'search',
  推理: 'reasoning',
  reasoning: 'reasoning',
  // R26：主动唤醒（作用于当前这条对话）
  主动唤醒: 'proactive',
  proactive: 'proactive',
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

/* ── D65：QQ 通道命令解析（插件内自解析，§9 #60：slash 命令不经 prompt 通道） ──
 * 全形态（§12 管理员指令条）：/pet <子命令> + ASCII 别名 + 裸中文 /角色 等。
 * 边界在调用方（qq.ts）：只认 admin_qqs（owner）、群 @ 必需、名单外静默忽略。 */

/** ASCII 别名（pet- 前缀避免与内置命令撞名——与 GUI 注册面同款）。 */
const ASCII_ALIASES: Record<string, PetCommandKind> = {
  'pet-role': 'role',
  'pet-slot': 'slot',
  'pet-memory': 'memory',
  'pet-status': 'status',
  'pet-search': 'search',
  'pet-reasoning': 'reasoning',
  'pet-proactive': 'proactive',
}

/**
 * 纯函数：QQ 消息文本是否为 /pet 命令（全形态）。命中 → 返回 routePetInput
 * 可直接消费的 rawInput（如「状态」「角色 溟月」）；非命令 / 未知命令 → undefined。
 */
export function matchPetCommandText(rawText: string): string | undefined {
  const text = rawText.trim()
  if (!text.startsWith('/')) return undefined
  const body = text.slice(1).trim()
  if (!body) return undefined
  const sp = body.search(/\s/)
  const head = (sp === -1 ? body : body.slice(0, sp)).toLowerCase()
  const rest = sp === -1 ? '' : body.slice(sp + 1).trim()
  if (head === 'pet') return rest // '/pet 状态' → '状态'；裸 '/pet' → ''（用法说明）
  const alias = ASCII_ALIASES[head]
  if (alias) return `${alias}${rest ? ` ${rest}` : ''}`
  if (CHINESE_SUBCOMMANDS[head]) return body // 裸中文：'/角色 溟月' → '角色 溟月'
  return undefined
}

/** 命令执行上下文：入口直传（QQ 侧不经 agent 反查）；notify = 会话内留痕（GUI=injectNote，QQ 无 agent 句柄不传）。 */
export interface PetCommandContext {
  entry: EntryId
  notify?: (note: string) => void
}

/** 纯命令层（D65）：GUI 注册面与 QQ 通道共用的执行入口。 */
export function runPetCommand(deps: PetDeps, ctx: PetCommandContext, rawInput: string): CommandResultLike {
  const routed = routePetInput(rawInput)
  if (!routed) return { kind: 'success', text: PET_USAGE }
  return dispatchCommand(deps, ctx, routed.kind, routed.rest)
}

function dispatchCommand(deps: PetDeps, ctx: PetCommandContext, kind: PetCommandKind, rest: string): CommandResultLike {
  switch (kind) {
    case 'role': return handleRole(deps, ctx, rest)
    case 'slot': return handleSlot(deps, ctx, rest)
    case 'memory': return handleMemory(deps, ctx, rest)
    case 'status': return handleStatus(deps, ctx)
    case 'search': return handleSearch(deps, ctx, rest)
    case 'reasoning': return handleReasoning(deps, ctx, rest)
    case 'proactive': return handleProactive(deps, ctx, rest)
  }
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
  '/pet 记忆 [状态|提炼|清空] —— 提炼=手动蒸馏（M1.5）；清空需二次确认',
  '/pet 状态 —— 当前档、人设、模型、能力开关',
  '/pet 搜索 [关|自动|总是|清除] —— 本入口联网搜索（§9.4，粘性；清除=回通道默认）',
  '/pet 推理 [默认|低|中|高|清除] —— 本入口推理等级（§9.4，粘性）',
  '/pet 主动唤醒 [开|关|立即|状态] —— 这条对话的主动唤醒（R26）',
  '（ASCII 快捷：/pet-role /pet-slot /pet-memory /pet-status /pet-search /pet-reasoning /pet-proactive）',
].join('\n')

// 高危二次确认码（§9.3）：D64 起抽到 src/confirm.ts 共享模块——设置页 admin API
// 的删档/删卡与命令共用同一码空间（同 action key 同时效）。
import { issueConfirmCode, takeConfirmCode, findPendingAction } from './confirm.js'

function text(result: { ok: boolean; note?: string; error?: string; extra?: string }): CommandResultLike {
  if (!result.ok) return { kind: 'error', text: result.error ?? '操作失败' }
  const parts = [result.note, result.extra].filter((v): v is string => Boolean(v))
  return { kind: 'success', text: parts.join('\n') || '完成' }
}

export interface PetDeps {
  slots: SlotManager
  memory: MemoryStore
  store: PetStore
  toolWhitelist(): readonly string[]
  /** §9.4 通道默认矩阵（D62）：搜索/推理的解析与 /pet 状态展示用。 */
  channelDefaults(): Record<string, import('./config.js').ChannelKnobs | undefined>
  entryOfSession(sessionId: string): EntryId | undefined
  /** M1.5 蒸馏服务（core 挂载；缺失 = 提炼命令显式报错）。 */
  distill?: import('./distill.js').DistillService
  /** D104 档内对话日志（core 挂载；缺失 = 回查命令显式报错）。 */
  conversations?: import('./conversationlog.js').ConversationLog
  /** R26 主动唤醒服务（core 挂载；缺失 = 命令显式报错）。 */
  proactive?: ProactiveService
}

function handleRole(deps: PetDeps, ctx: PetCommandContext, input: string): CommandResultLike {
  const entry = ctx.entry
  if (!input || input === '列表') {
    const cards = deps.slots.listCards()
    const current = deps.store.binding(entry)?.cardId
    const lines = cards.map((c) => `${c.id === current ? '▶' : '·'} ${c.name}${c.personaPrompt ? '' : '（提示词为空）'}`)
    return { kind: 'success', text: `角色卡库：\n${lines.join('\n')}` }
  }
  const outcome = deps.slots.switchCard(entry, input)
  if (outcome.ok && outcome.note) ctx.notify?.(outcome.note)
  return text(outcome)
}

function handleSlot(deps: PetDeps, ctx: PetCommandContext, input: string): CommandResultLike {
  const entry = ctx.entry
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
    if (outcome.ok && outcome.note) ctx.notify?.(outcome.note)
    return text(outcome)
  }
  const tempMatch = /^(?:临时)\s+(.+)$/.exec(input)
  if (tempMatch?.[1]) {
    const outcome = deps.slots.temporaryRebind(entry, tempMatch[1].trim())
    if (outcome.ok && outcome.note) ctx.notify?.(outcome.note)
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
    const pending = findPendingAction('slot.delete:')
    if (!pending) return { kind: 'error', text: '没有待确认的删档操作' }
    const slotId = pending.slice('slot.delete:'.length)
    const code = takeConfirmCode(pending, confirmMatch[1])
    if (!code) return { kind: 'error', text: '确认码无效或已超时（60 秒）' }
    // L2/L3 记忆清理已内聚进 deleteSlot（D64：deps.memory；映射/频次/绑定在 slots 内级联）
    return text(deps.slots.deleteSlot(slotId, code, code))
  }
  const createMatch = /^(?:新建)\s+(\S+)(?:\s+(\S+))?$/.exec(input)
  if (createMatch?.[1]) {
    const outcome = deps.slots.createSlot(createMatch[1], createMatch[2])
    return text({ ...outcome, extra: outcome.ok ? '绑定当前入口：/pet 档位 ' + createMatch[1] : undefined })
  }
  // /pet 档位 <名> —— 正式换绑（粘性）
  const outcome = deps.slots.rebindSlot(entry, input)
  if (outcome.ok && outcome.note) ctx.notify?.(outcome.note)
  return text(outcome)
}

function handleMemory(deps: PetDeps, ctx: PetCommandContext, input: string): CommandResultLike {
  const entry = ctx.entry
  const resolved = resolveEntry(entry, deps.store.get())
  if (!resolved.ok) return { kind: 'error', text: resolved.message }
  // D104：回查本档对话日志更早原文（窗口外的内容靠这个查，不靠蒸馏）
  const dialogueMatch = /^对话\s+(.+)$/.exec(input)
  if (dialogueMatch?.[1]) {
    if (!deps.conversations) return { kind: 'error', text: '本档对话日志不可用（core 未挂载 ConversationLog）' }
    const hits = deps.conversations.search(resolved.slot.id, dialogueMatch[1], 20)
    if (!hits.length) return { kind: 'success', text: `本档对话日志里没有包含「${dialogueMatch[1]}」的原文（只查已落盘的对话）` }
    const lines = hits.map((r) => {
      const who = r.role === 'event' ? '事件' : r.role === 'user' ? '主人/他人' : '助手'
      const d = new Date(r.at)
      const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      return `[${hhmm}][${entryLabel(r.entry as EntryId)}] ${who}: ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`
    })
    return { kind: 'success', text: `本档对话日志命中 ${hits.length} 条（最近优先）：\n${lines.join('\n')}` }
  }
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
  // M1.5：手动蒸馏（§10.1；enabled 只门控自动触发）。命令入口只认主人入口（红线 3：
  // 群聊/直播里不解析管理指令，D101）——蒸哪些会话由档开关决定，与命令从哪个入口发无关；
  // 在这里显式拒绝而不是跑出"无内容"。
  if (input === '提炼' || input === '蒸馏') {
    if (!deps.distill) return { kind: 'error', text: '蒸馏服务不可用（core 未挂载 DistillService）' }
    if (!isOwnerEntry(entry)) {
      return { kind: 'error', text: '群聊/直播入口不能发起记忆提炼（红线 3：管理指令只在桌宠或 QQ 主人入口可用）——请在主人入口使用' }
    }
    if (!isDistillEnabledForSlot(deps.store.get(), resolved.slot.id)) {
      return { kind: 'error', text: `档「${resolved.slot.name}」未开启蒸馏：请在 档与入口 勾选该档的「启用蒸馏」后重试` }
    }
    if (isDistillRunning(resolved.slot.id)) {
      return { kind: 'success', text: '该档蒸馏已在进行中，请稍后 /pet 记忆 状态 查看' }
    }
    void deps.distill
      .runSlot(resolved.slot.id, { manual: true })
      .then((outcome) => ctx.notify?.(`【记忆蒸馏】${outcome.ok ? '完成' : '失败'}：${outcome.message}${outcome.warn ? `（${outcome.warn}）` : ''}`))
      .catch((error) => ctx.notify?.(`【记忆蒸馏】失败：${error instanceof Error ? error.message : String(error)}`))
    return {
      kind: 'success',
      text: `已启动档「${resolved.slot.name}」蒸馏（含今天的增量；每次蒸馏是一次模型调用）。\n完成后 /pet 记忆 状态 查看，结果也会以系统注释留痕。`,
    }
  }
  const stats = deps.memory.stats(resolved.slot.id)
  const st = deps.store.distillState(resolved.slot.id)
  const distillDesc = isDistillRunning(resolved.slot.id)
    ? '进行中'
    : st.lastStatus
      ? st.lastStatus === 'ok'
        ? `上次成功（${st.lastDays?.join('、') ?? ''}，${new Date(st.lastRunAt ?? 0).toLocaleString('zh-CN')}）`
        : st.lastStatus === 'empty'
          ? '上次无新内容'
          : `上次失败：${st.lastError ?? '未知错误'}`
      : '未运行过（/pet 记忆 提炼 手动触发）'
  const lines = [
    `档「${resolved.slot.name}」记忆（L2/L3 按档分区）：`,
    // D116：他人相关事实单列条数——主人看得出记忆里有多少是「关于别人」的
    `长期事实：${stats.facts} 条${stats.otherFacts ? `（其中关于别人的 ${stats.otherFacts} 条，注入时单独成组）` : ''}`,
    `日摘要：${stats.summaries} 天`,
    stats.latestSummary ? `最近：${stats.latestSummary}` : '最近：无摘要',
    `蒸馏：${distillDesc}`,
  ]
  return { kind: 'success', text: lines.join('\n') }
}

/** R26：`/pet 主动唤醒 开|关|立即|状态`——作用于发命令的这条对话（入口 × 档）。 */
function handleProactive(deps: PetDeps, ctx: PetCommandContext, input: string): CommandResultLike {
  const entry = ctx.entry
  const resolved = resolveEntry(entry, deps.store.get())
  if (!resolved.ok) return { kind: 'error', text: resolved.message }
  if (!deps.proactive) return { kind: 'error', text: '主动唤醒服务不可用（core 未挂载 ProactiveService）' }
  const key = sessionMapKey(entry, resolved.slot.id)
  const arg = input.trim().toLowerCase()
  if (arg === '开' || arg === '开启' || arg === 'on') return text(deps.proactive.setTarget(key, true, 'admin'))
  if (arg === '关' || arg === '关闭' || arg === 'off') return text(deps.proactive.setTarget(key, false, 'admin'))
  if (arg === '立即' || arg === '唤醒' || arg === 'now') {
    // 命令层是同步的：先回执，生成在后台跑；结果 = 她直接在这里说出来的那句话（GUI 另有注释留痕）。
    void deps.proactive.run(key, { manual: true, actor: 'admin' })
      .then((outcome) => ctx.notify?.(`【主动唤醒】${outcome.ok ? '已发出' : '未发出'}：${outcome.message}`))
      .catch((error) => ctx.notify?.(`【主动唤醒】失败：${error instanceof Error ? error.message : String(error)}`))
    return {
      kind: 'success',
      text: `已发起「${entryLabel(entry)}」的主动唤醒（跳过间隔与免打扰，不占自动额度）。\n她说的话会直接出现在这里；没出现的话用 /pet 主动唤醒 状态 看原因。`,
    }
  }
  if (arg === '' || arg === '状态' || arg === 'status') return { kind: 'success', text: deps.proactive.statusText(key) }
  return { kind: 'success', text: '/pet 主动唤醒 [开|关|立即|状态]' }
}

function handleStatus(deps: PetDeps, ctx: PetCommandContext): CommandResultLike {
  const entry = ctx.entry
  const resolved = resolveEntry(entry, deps.store.get())
  if (!resolved.ok) return { kind: 'error', text: resolved.message }
  const { slot, card, temporary } = resolved
  const caps = Object.entries(slot.capabilities)
    .map(([k, v]) => `${k}=${v.enabled ? '开' : '关'}${v.enabled && (v.cooldownSec > 0 || v.dailyLimit > 0) ? `(${v.cooldownSec}s/${v.dailyLimit}次)` : ''}`)
    .join(' ')
  // §9.4（D62）：搜索/推理当前生效值 + 逐键来源（scope 覆盖 / 通道默认 / 出厂矩阵）
  const knobs = resolveKnobs(entry, deps.channelDefaults(), sanitizeOverride(deps.store.knob(entry)))
  // D119/D121：档级回复字数上限（本档所有入口同一口径）；未设 = 不限制（D121 起没有通道默认）。
  const replyLimit = normalizeReplyCharLimit(slot.replyCharLimit)
  const tts = ttsBindingOf(slot)
  const lines = [
    `入口：${entryLabel(entry)}${temporary ? '（临时换档）' : ''}`,
    `档：${slot.name}${slot.factory ? '（出厂）' : ''}`,
    `人设：${card.name}（卡库 /pet 角色 查看切换）`,
    `模型：${slot.chatModel ? `${slot.chatModel.provider}/${slot.chatModel.model}（effort=${slot.chatModel.reasoningEffort ?? 'default'}）` : '链首默认'}`,
    `TTS：${tts ? `${tts.channelId} 音色 ${tts.voiceIds[0] || '渠道默认'}` : '链首默认'}`,
    `能力：${caps}`,
    `回复上限：${replyLimit ? `${replyLimit} 字（档级，本档所有入口同一口径）` : '未设（不限制）'}`,
    `搜索：${knobs.search}（${SRC_LABEL[knobs.searchSource]}）· 推理：${knobs.reasoning}（${SRC_LABEL[knobs.reasoningSource]}）`,
    `工具白名单：${deps.toolWhitelist().join(', ')}`,
  ]
  return { kind: 'success', text: lines.join('\n') }
}

/** §9.4 搜索模式字面量（D62）：中文 UX → 枚举；'清除' = 删 scope 覆盖。 */
function parseSearchMode(input: string): { mode?: SearchMode; clear?: boolean } | undefined {
  const v = input.trim().toLowerCase()
  if (!v) return {}
  if (v === '关' || v === 'off') return { mode: 'off' }
  if (v === '自动' || v === 'auto') return { mode: 'auto' }
  if (v === '总是' || v === 'always') return { mode: 'always' }
  if (v === '清除' || v === 'clear') return { clear: true }
  return undefined
}

const SRC_LABEL: Record<string, string> = { scope: '本入口覆盖', channel: '通道默认', factory: '出厂矩阵' }

const SEARCH_LABEL: Record<SearchMode, string> = { off: '关（工具表不可见）', auto: '自动（按需搜索）', always: '总是（先搜索再回答）' }

function handleSearch(deps: PetDeps, ctx: PetCommandContext, input: string): CommandResultLike {
  const entry = ctx.entry
  if (!resolveEntry(entry, deps.store.get()).ok) return { kind: 'error', text: '入口未绑定档，先 /pet 档位 配置' }
  const parsed = parseSearchMode(input)
  if (parsed === undefined) {
    return { kind: 'error', text: '用法：/pet 搜索 [关|自动|总是|清除]（清除 = 回通道默认）' }
  }
  const before = resolveKnobs(entry, deps.channelDefaults(), sanitizeOverride(deps.store.knob(entry)))
  if (parsed.clear) {
    if (before.searchSource !== 'scope') {
      return { kind: 'success', text: `本入口没有搜索覆盖（当前 ${SEARCH_LABEL[before.search]} 来自${before.searchSource === 'channel' ? '通道默认' : '出厂矩阵'}），无需清除` }
    }
    deps.store.putKnob(entry, { search: undefined })
  } else if (parsed.mode !== undefined) {
    deps.store.putKnob(entry, { search: parsed.mode })
  }
  const after = resolveKnobs(entry, deps.channelDefaults(), sanitizeOverride(deps.store.knob(entry)))
  ctx.notify?.(`联网搜索 → ${SEARCH_LABEL[after.search]}（入口 ${entryLabel(entry)}，来源 ${SRC_LABEL[after.searchSource]}，下一轮生效）`)
  deps.store.audit(auditOf('admin', entry, 'knob.search', 'ok', `search=${after.search}（${after.searchSource}）`))
  return {
    kind: 'success',
    text: `本入口联网搜索：${SEARCH_LABEL[after.search]}（来源 ${SRC_LABEL[after.searchSource]}，下一轮生效）${parsed.mode === 'always' ? '\n⚠ always 每轮强制搜索：贵且慢，只建议临时用' : ''}`,
  }
}

const REASONING_LABEL: Record<string, string> = { default: '默认', low: '低', medium: '中', high: '高' }

/** §9.4 推理等级字面量（D62）：中文 UX → 枚举；'清除' = 删 scope 覆盖。 */
function parseReasoningLevel(input: string): { level?: 'default' | 'low' | 'medium' | 'high'; clear?: boolean } | undefined {
  const v = input.trim().toLowerCase()
  if (!v) return {}
  if (v === '默认' || v === 'default') return { level: 'default' }
  if (v === '低' || v === 'low') return { level: 'low' }
  if (v === '中' || v === 'medium') return { level: 'medium' }
  if (v === '高' || v === 'high') return { level: 'high' }
  if (v === '清除' || v === 'clear') return { clear: true }
  return undefined
}

function handleReasoning(deps: PetDeps, ctx: PetCommandContext, input: string): CommandResultLike {
  const entry = ctx.entry
  if (!resolveEntry(entry, deps.store.get()).ok) return { kind: 'error', text: '入口未绑定档，先 /pet 档位 配置' }
  const parsed = parseReasoningLevel(input)
  if (parsed === undefined) {
    return { kind: 'error', text: '用法：/pet 推理 [默认|低|中|高|清除]（清除 = 回通道默认）' }
  }
  const before = resolveKnobs(entry, deps.channelDefaults(), sanitizeOverride(deps.store.knob(entry)))
  if (parsed.clear) {
    if (before.reasoningSource !== 'scope') {
      return { kind: 'success', text: `本入口没有推理覆盖（当前 ${REASONING_LABEL[before.reasoning]} 来自${before.reasoningSource === 'channel' ? '通道默认' : '出厂矩阵'}），无需清除` }
    }
    deps.store.putKnob(entry, { reasoning: undefined })
  } else if (parsed.level !== undefined) {
    deps.store.putKnob(entry, { reasoning: parsed.level })
  }
  const after = resolveKnobs(entry, deps.channelDefaults(), sanitizeOverride(deps.store.knob(entry)))
  ctx.notify?.(`推理等级 → ${REASONING_LABEL[after.reasoning]}（入口 ${entryLabel(entry)}，来源 ${SRC_LABEL[after.reasoningSource]}，下一轮生效）`)
  deps.store.audit(auditOf('admin', entry, 'knob.reasoning', 'ok', `reasoning=${after.reasoning}（${after.reasoningSource}）`))
  return {
    kind: 'success',
    text: `本入口推理等级：${REASONING_LABEL[after.reasoning]}（来源 ${SRC_LABEL[after.reasoningSource]}，下一轮生效）`,
  }
}

export function registerCommands(ctx: HostContext, deps: CommandDeps): () => void {
  const disposers: Array<() => void> = []
  const commands = ctx.commands
  if (!commands) {
    ctx.logger?.warn?.('[pet-suite] commands 服务不可用，管理指令未注册（其余功能不受影响）')
    return () => {}
  }

  // D65：GUI handler 只做 agent → entry 反查 + injectNote 绑定，命令主体在
  // runPetCommand/dispatchCommand（与 QQ 通道共用同一纯命令层）。
  const guiCtx = (agent: PetAgentLike): PetCommandContext | undefined => {
    const entry = deps.entryOfSession(String(agent.session?.id ?? agent.id))
    if (!entry) return undefined
    return { entry, notify: (note) => injectNote(agent, note) }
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
    const commandCtx = guiCtx(inv.agent)
    if (!commandCtx) return { kind: 'error', text: NOT_PET }
    return dispatchCommand(deps, commandCtx, routed.kind, routed.rest)
  }, { hint: '角色|档位|记忆|状态|搜索|推理|主动唤醒 [参数]' })

  // ASCII 快捷别名（pet- 前缀避免与内置命令撞名）
  define('pet-role', '鲸鱼娘：切换/查看角色卡（= /pet 角色）', (inv) => {
    const commandCtx = guiCtx(inv.agent)
    if (!commandCtx) return { kind: 'error', text: NOT_PET }
    return handleRole(deps, commandCtx, inv.rawInput.trim())
  }, { hint: '[列表|卡名]' })
  define('pet-slot', '鲸鱼娘：切换/查看人格档（= /pet 档位）', (inv) => {
    const commandCtx = guiCtx(inv.agent)
    if (!commandCtx) return { kind: 'error', text: NOT_PET }
    return handleSlot(deps, commandCtx, inv.rawInput.trim())
  }, { hint: '[列表|档名|临时 <名>|回|新建 <名>|删除 <名>]' })
  define('pet-memory', '鲸鱼娘：查看/清空当前档记忆（= /pet 记忆）', (inv) => {
    const commandCtx = guiCtx(inv.agent)
    if (!commandCtx) return { kind: 'error', text: NOT_PET }
    return handleMemory(deps, commandCtx, inv.rawInput.trim())
  }, { hint: '[状态|清空]' })
  define('pet-status', '鲸鱼娘：当前档、人设、模型、能力开关（= /pet 状态）', (inv) => {
    const commandCtx = guiCtx(inv.agent)
    if (!commandCtx) return { kind: 'error', text: NOT_PET }
    return handleStatus(deps, commandCtx)
  }, { hint: '（本命令无参数）' })
  define('pet-search', '鲸鱼娘：本入口联网搜索开关（= /pet 搜索，§9.4 粘性）', (inv) => {
    const commandCtx = guiCtx(inv.agent)
    if (!commandCtx) return { kind: 'error', text: NOT_PET }
    return handleSearch(deps, commandCtx, inv.rawInput.trim())
  }, { hint: '[关|自动|总是|清除]' })
  define('pet-reasoning', '鲸鱼娘：本入口推理等级（= /pet 推理，§9.4 粘性）', (inv) => {
    const commandCtx = guiCtx(inv.agent)
    if (!commandCtx) return { kind: 'error', text: NOT_PET }
    return handleReasoning(deps, commandCtx, inv.rawInput.trim())
  }, { hint: '[默认|低|中|高|清除]' })
  define('pet-proactive', '鲸鱼娘：这条对话的主动唤醒（= /pet 主动唤醒，R26）', (inv) => {
    const commandCtx = guiCtx(inv.agent)
    if (!commandCtx) return { kind: 'error', text: NOT_PET }
    return handleProactive(deps, commandCtx, inv.rawInput.trim())
  }, { hint: '[开|关|立即|状态]' })

  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
