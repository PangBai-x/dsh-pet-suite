/**
 * 档/卡编辑器写面（M1.5 第二刀 / D64，设计稿 §9.2.1）：`POST /pet/v1/admin/slots |
 * cards | bindings` 的 op 处理器（纯函数，HTTP 壳薄）。
 *
 * - 高危二次确认（删档/删卡）复用命令同款码空间（src/confirm.ts，60 秒 TTL 一次性）：
 *   无码请求返回 `{ok:false, code:'confirm-required', confirmCode}` → UI 显码确认 →
 *   带码重发执行（命令「发码→确认」流程的 UI 同构）。
 * - 每次变更走 SlotManager（审计 + 留痕 note 全在 slots.ts 内）；错误映射：
 *   校验类 400 / 业务冲突 409（重名、restoredFrom 拒绝、usedBy 拒绝等）。
 */

import { CAPABILITIES, normalizeOwnerTitle, normalizeReplyCharLimit, REPLY_CHAR_LIMIT_MAX, REPLY_CHAR_LIMIT_MIN, type Capability, type CapabilityPolicy, type EntryId, type ModelBinding, type TtsBinding } from './model.js'
import type { SlotManager } from './slots.js'
import type { ProactiveService } from './proactive.js'
import type { issueConfirmCode, takeConfirmCode } from './confirm.js'

export interface AdminOpDeps {
  slots: SlotManager
  issueConfirm(action: string): string
  takeConfirm(action: string, code: string | undefined): string | undefined
}

export interface AdminOpResult {
  ok: boolean
  /** confirm-required = 高危操作第一段（confirmCode 已发，等带码重发）。 */
  code?: 'confirm-required'
  confirmCode?: string
  error?: string
  note?: string
  /** HTTP 状态（ok=true → 200；缺省错误 = 409 业务冲突，校验类显式 400）。 */
  status?: number
  value?: unknown
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

function readBody(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
}

function need(body: Record<string, unknown>, field: string): string | undefined {
  const value = str(body[field]).trim()
  return value ? undefined : `缺少字段：${field}`
}

// ── 校验（400 面） ─────────────────────────────────────────────────────────

function validateChatModel(raw: unknown): ModelBinding | undefined | 'invalid' {
  if (raw === null || raw === undefined || raw === '') return undefined
  if (typeof raw !== 'object') return 'invalid'
  const obj = readBody(raw)
  const provider = str(obj.provider).trim()
  const model = str(obj.model).trim()
  if (!provider || !model) return 'invalid'
  const effortRaw = str(obj.reasoningEffort).trim()
  const reasoningEffort = ['default', 'low', 'medium', 'high'].includes(effortRaw)
    ? (effortRaw as ModelBinding['reasoningEffort'])
    : undefined
  return { provider, model, ...(reasoningEffort && reasoningEffort !== 'default' ? { reasoningEffort } : {}) }
}

function validateTtsBinding(raw: unknown): TtsBinding | undefined | 'invalid' {
  if (raw === null || raw === undefined || raw === '') return undefined
  if (typeof raw !== 'object') return 'invalid'
  const obj = readBody(raw)
  const channelId = str(obj.channelId).trim()
  if (!channelId) return 'invalid'
  const voiceIds = Array.isArray(obj.voiceIds)
    ? obj.voiceIds.map((v) => str(v).trim()).filter(Boolean)
    : str(obj.voiceIds)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  return { channelId, voiceIds }
}

function validateTtsBindings(raw: unknown): TtsBinding[] | undefined | 'invalid' {
  if (raw === null || raw === undefined || raw === '') return undefined
  if (!Array.isArray(raw)) return 'invalid'
  const out: TtsBinding[] = []
  for (const item of raw) {
    const one = validateTtsBinding(item)
    if (one === 'invalid' || !one) return 'invalid'
    out.push(one)
  }
  return out
}

function validateCapabilityPolicy(raw: unknown): CapabilityPolicy | 'invalid' {
  if (typeof raw !== 'object') return 'invalid'
  const obj = readBody(raw)
  const cooldownSec = Number(obj.cooldownSec)
  const dailyLimit = Number(obj.dailyLimit)
  if (!Number.isFinite(cooldownSec) || cooldownSec < 0 || !Number.isFinite(dailyLimit) || dailyLimit < 0) return 'invalid'
  return { enabled: obj.enabled === true, cooldownSec: Math.floor(cooldownSec), dailyLimit: Math.floor(dailyLimit) }
}

/** D129：create 与 set-reply-char-limit 共用同一口径；null / 空 = 清除（不限制）。 */
function parseReplyLimit(raw: unknown): { ok: true; value: number | undefined } | { ok: false } {
  const isClear = raw === null || raw === undefined || raw === ''
  if (isClear) return { ok: true, value: undefined }
  const limit = typeof raw === 'number' ? raw : undefined
  if (limit === undefined || normalizeReplyCharLimit(limit) !== limit) return { ok: false }
  return { ok: true, value: limit }
}

// ── 高危确认两段式 ─────────────────────────────────────────────────────────

function confirmGuard(
  deps: AdminOpDeps,
  action: string,
  confirmCode: unknown,
): { code?: string; result?: AdminOpResult } {
  const provided = str(confirmCode).trim()
  if (!provided) {
    return { result: { ok: false, code: 'confirm-required', confirmCode: deps.issueConfirm(action), error: '高危操作需要二次确认（60 秒内带码重发）' } }
  }
  const taken = deps.takeConfirm(action, provided)
  if (!taken) {
    return { result: { ok: false, error: '确认码无效或已超时（60 秒），请重新发起', status: 400 } }
  }
  return { code: taken }
}

// ── /pet/v1/admin/slots ────────────────────────────────────────────────────

const SLOT_OPS = ['create', 'rename', 'set-main-card', 'set-chat-model', 'set-tts-binding', 'set-tts-bindings', 'set-distill-enabled', 'set-workspace-folder', 'set-reply-char-limit', 'set-owner-title', 'set-capability', 'set-entries', 'delete'] as const

export function handleAdminSlots(deps: AdminOpDeps, rawBody: unknown): AdminOpResult {
  const body = readBody(rawBody)
  const op = str(body.op).trim()
  if (!SLOT_OPS.includes(op as never)) {
    return { ok: false, error: `未知 op：${op || '（空）'}（可用：${SLOT_OPS.join(' / ')}）`, status: 400 }
  }
  switch (op) {
    case 'create': {
      const missing = need(body, 'name')
      if (missing) return { ok: false, error: missing, status: 400 }
      // D112：新建档即可指定会话文件夹（与 set-workspace-folder 同口径，≤120 字符）。
      const folder = str(body.workspaceFolder ?? body.folder ?? '').trim()
      if (folder.length > 120) return { ok: false, error: 'workspaceFolder 不能超过 120 字符', status: 400 }
      const entries = Array.isArray(body.entries) ? body.entries.map((e) => String(e).trim()) : []
      // D129：设置页「新建档」= 展开完整档卡后点一次保存；create 一次带全套可选配置。
      const mainCardId = str(body.mainCardId).trim()
      const limit = parseReplyLimit(body.replyCharLimit)
      if (!limit.ok) return { ok: false, error: `replyCharLimit 需要是 ${REPLY_CHAR_LIMIT_MIN}–${REPLY_CHAR_LIMIT_MAX} 的整数（或 null 清除）`, status: 400 }
      // D143：档级称呼——非字符串显式拒绝（空 / 空白 = 不注入），超长由 normalizeOwnerTitle 截断。
      if (body.ownerTitle !== undefined && body.ownerTitle !== null && typeof body.ownerTitle !== 'string') {
        return { ok: false, error: 'ownerTitle 需要是字符串（或留空 = 由角色卡决定）', status: 400 }
      }
      const ownerTitle = normalizeOwnerTitle(body.ownerTitle)
      const chatModel = validateChatModel(body.chatModel)
      if (chatModel === 'invalid') return { ok: false, error: 'chatModel 需要 {provider, model}（或 null 清除）', status: 400 }
      const ttsBinding = validateTtsBinding(body.ttsBinding)
      if (ttsBinding === 'invalid') return { ok: false, error: 'ttsBinding 需要 {channelId, voiceIds[]}（或 null 清除）', status: 400 }
      const ttsBindings = validateTtsBindings(body.ttsBindings)
      if (ttsBindings === 'invalid') return { ok: false, error: 'ttsBindings 需要 [{channelId, voiceIds[]}]（或 null 清除）', status: 400 }
      const capabilities: Record<string, CapabilityPolicy> = {}
      if (body.capabilities !== undefined) {
        if (typeof body.capabilities !== 'object' || body.capabilities === null) {
          return { ok: false, error: 'capabilities 需要 {stt/imagegen/videogen/tts: {enabled, cooldownSec, dailyLimit}}', status: 400 }
        }
        const caps = readBody(body.capabilities)
        for (const key of CAPABILITIES) {
          if (caps[key] === undefined) continue
          const policy = validateCapabilityPolicy(caps[key])
          if (policy === 'invalid') return { ok: false, error: `capabilities.${key} 需要 {enabled, cooldownSec≥0, dailyLimit≥0}`, status: 400 }
          capabilities[key] = policy
        }
      }
      if (body.distillEnabled !== undefined && typeof body.distillEnabled !== 'boolean') {
        return { ok: false, error: 'distillEnabled 需要 boolean', status: 400 }
      }
      const outcome = deps.slots.createSlot(
        str(body.name).trim(), str(body.mainCardName).trim() || undefined, 'admin', folder, entries,
        {
          ...(mainCardId ? { mainCardId } : {}),
          ...(body.chatModel !== undefined && body.chatModel !== null && body.chatModel !== '' ? { chatModel } : {}),
          ...(body.ttsBinding !== undefined && body.ttsBinding !== null && body.ttsBinding !== '' ? { ttsBinding } : {}),
          ...(ttsBindings?.length ? { ttsBindings } : {}),
          replyCharLimit: limit.value,
          ...(ownerTitle ? { ownerTitle } : {}),
          capabilities,
          distillEnabled: body.distillEnabled === true,
        },
      )
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, value: outcome.value, status: outcome.ok ? undefined : 409 }
    }
    case 'rename': {
      const missing = need(body, 'slotId') ?? need(body, 'name')
      if (missing) return { ok: false, error: missing, status: 400 }
      const outcome = deps.slots.renameSlot(str(body.slotId).trim(), str(body.name))
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-main-card': {
      const missing = need(body, 'slotId') ?? need(body, 'card')
      if (missing) return { ok: false, error: missing, status: 400 }
      const outcome = deps.slots.setMainCard(str(body.slotId).trim(), str(body.card).trim())
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-chat-model': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      const binding = validateChatModel(body.chatModel)
      if (binding === 'invalid') return { ok: false, error: 'chatModel 需要 {provider, model}（或 null 清除）', status: 400 }
      const outcome = deps.slots.setChatModel(str(body.slotId).trim(), binding)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-tts-binding': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      const binding = validateTtsBinding(body.ttsBinding)
      if (binding === 'invalid') return { ok: false, error: 'ttsBinding 需要 {channelId, voiceIds[]}（或 null 清除）', status: 400 }
      const outcome = deps.slots.setTtsBinding(str(body.slotId).trim(), binding)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-tts-bindings': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      const bindings = validateTtsBindings(body.ttsBindings)
      if (bindings === 'invalid') return { ok: false, error: 'ttsBindings 需要 [{channelId, voiceIds[]}]（或 null 清除）', status: 400 }
      const outcome = deps.slots.setTtsBindings(str(body.slotId).trim(), bindings)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-distill-enabled': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      if (typeof body.enabled !== 'boolean') return { ok: false, error: 'enabled 需要 boolean', status: 400 }
      const outcome = deps.slots.setDistillEnabled(str(body.slotId).trim(), body.enabled)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-workspace-folder': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      const folder = String(body.folder ?? '').trim()
      if (folder.length > 120) return { ok: false, error: 'folder 不能超过 120 字符', status: 400 }
      const outcome = deps.slots.setWorkspaceFolder(str(body.slotId).trim(), folder)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-reply-char-limit': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      // D119：null / 空串 = 清除（= 不限制，D121 起没有通道默认）；否则必须是 10–500 的整数。
      const limit = parseReplyLimit(body.limit)
      if (!limit.ok) {
        return { ok: false, error: `limit 需要是 ${REPLY_CHAR_LIMIT_MIN}–${REPLY_CHAR_LIMIT_MAX} 的整数（或 null 清除）`, status: 400 }
      }
      const outcome = deps.slots.setReplyCharLimit(str(body.slotId).trim(), limit.value)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-owner-title': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      // D143：title 空 / 空白 = 清除（不注入，由角色卡决定）；非字符串显式拒绝。
      if (body.title !== undefined && body.title !== null && typeof body.title !== 'string') {
        return { ok: false, error: 'title 需要是字符串（或留空 = 由角色卡决定）', status: 400 }
      }
      const outcome = deps.slots.setOwnerTitle(str(body.slotId).trim(), str(body.title).trim())
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-capability': {
      const missing = need(body, 'slotId') ?? need(body, 'capability')
      if (missing) return { ok: false, error: missing, status: 400 }
      const capability = str(body.capability).trim() as Capability
      if (!CAPABILITIES.includes(capability)) {
        return { ok: false, error: `capability 只能是 ${CAPABILITIES.join(' / ')}`, status: 400 }
      }
      const policy = validateCapabilityPolicy(body.policy)
      if (policy === 'invalid') return { ok: false, error: 'policy 需要 {enabled, cooldownSec≥0, dailyLimit≥0}', status: 400 }
      const outcome = deps.slots.setCapability(str(body.slotId).trim(), capability, policy)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'set-entries': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      // 空数组 = 解绑该档全部入口，不能用 need() 判空。
      if (!Array.isArray(body.entries)) return { ok: false, error: 'entries 需要字符串数组', status: 400 }
      const outcome = deps.slots.setSlotEntries(str(body.slotId).trim(), body.entries.map((e) => String(e).trim()))
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'delete': {
      const missing = need(body, 'slotId')
      if (missing) return { ok: false, error: missing, status: 400 }
      const slotId = str(body.slotId).trim()
      const guard = confirmGuard(deps, `slot.delete:${slotId}`, body.confirmCode)
      if (guard.result) return guard.result
      const outcome = deps.slots.deleteSlot(slotId, guard.code, guard.code!)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
  }
  return { ok: false, error: `未知 op：${op}`, status: 400 }
}

// ── /pet/v1/admin/cards ────────────────────────────────────────────────────

const CARD_OPS = ['create', 'update', 'delete'] as const

export function handleAdminCards(deps: AdminOpDeps, rawBody: unknown): AdminOpResult {
  const body = readBody(rawBody)
  const op = str(body.op).trim()
  if (!CARD_OPS.includes(op as never)) {
    return { ok: false, error: `未知 op：${op || '（空）'}（可用：${CARD_OPS.join(' / ')}）`, status: 400 }
  }
  switch (op) {
    case 'create': {
      const missing = need(body, 'name')
      if (missing) return { ok: false, error: missing, status: 400 }
      // D129：新建卡展开全字段表单后一次保存，不再「建完再编辑」。
      const extra: { style?: string; taboos?: string; examples?: string } = {}
      for (const field of ['style', 'taboos', 'examples'] as const) {
        if (body[field] !== undefined) extra[field] = str(body[field])
      }
      const outcome = deps.slots.createCard(str(body.name).trim(), str(body.personaPrompt), 'admin', extra)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, value: outcome.value, status: outcome.ok ? undefined : 409 }
    }
    case 'update': {
      const missing = need(body, 'cardId')
      if (missing) return { ok: false, error: missing, status: 400 }
      const patch = readBody(body.patch)
      const clean: { name?: string; personaPrompt?: string; style?: string; taboos?: string; examples?: string } = {}
      for (const field of ['name', 'personaPrompt', 'style', 'taboos', 'examples'] as const) {
        if (patch[field] !== undefined) clean[field] = str(patch[field])
      }
      if (Object.keys(clean).length === 0) return { ok: false, error: 'patch 至少给一个字段（name/personaPrompt/style/taboos/examples）', status: 400 }
      const outcome = deps.slots.updateCard(str(body.cardId).trim(), clean)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, value: outcome.value, status: outcome.ok ? undefined : 409 }
    }
    case 'delete': {
      const missing = need(body, 'cardId')
      if (missing) return { ok: false, error: missing, status: 400 }
      const cardId = str(body.cardId).trim()
      const guard = confirmGuard(deps, `card.delete:${cardId}`, body.confirmCode)
      if (guard.result) return guard.result
      const outcome = deps.slots.deleteCard(cardId, guard.code, guard.code!)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
  }
  return { ok: false, error: `未知 op：${op}`, status: 400 }
}

// ── /pet/v1/admin/bindings ─────────────────────────────────────────────────

const BINDING_OPS = ['rebind', 'switch-card', 'temp-rebind', 'restore', 'unbind', 'forget-session'] as const

export function handleAdminBindings(deps: AdminOpDeps, rawBody: unknown): AdminOpResult {
  const body = readBody(rawBody)
  const op = str(body.op).trim()
  if (!BINDING_OPS.includes(op as never)) {
    return { ok: false, error: `未知 op：${op || '（空）'}（可用：${BINDING_OPS.join(' / ')}）`, status: 400 }
  }
  switch (op) {
    case 'rebind': {
      const missing = need(body, 'entry') ?? need(body, 'slotName')
      if (missing) return { ok: false, error: missing, status: 400 }
      const outcome = deps.slots.rebindSlot(str(body.entry).trim() as EntryId, str(body.slotName).trim())
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'switch-card': {
      const missing = need(body, 'entry') ?? need(body, 'cardName')
      if (missing) return { ok: false, error: missing, status: 400 }
      const outcome = deps.slots.switchCard(str(body.entry).trim() as EntryId, str(body.cardName).trim())
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'temp-rebind': {
      const missing = need(body, 'entry') ?? need(body, 'slotName')
      if (missing) return { ok: false, error: missing, status: 400 }
      const outcome = deps.slots.temporaryRebind(str(body.entry).trim() as EntryId, str(body.slotName).trim())
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'restore': {
      const missing = need(body, 'entry')
      if (missing) return { ok: false, error: missing, status: 400 }
      const outcome = deps.slots.restoreBinding(str(body.entry).trim() as EntryId)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'unbind': {
      const missing = need(body, 'entry')
      if (missing) return { ok: false, error: missing, status: 400 }
      const outcome = deps.slots.unbindEntry(str(body.entry).trim() as EntryId)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, status: outcome.ok ? undefined : 409 }
    }
    case 'forget-session': {
      // D122：重置入口会话（归档 + 清映射）——高危二次确认，与删档 / 删卡同两段式。
      const missing = need(body, 'entry')
      if (missing) return { ok: false, error: missing, status: 400 }
      const entry = str(body.entry).trim() as EntryId
      const guard = confirmGuard(deps, `session.forget:${entry}`, body.confirmCode)
      if (guard.result) return guard.result
      const outcome = deps.slots.forgetSession(entry, guard.code, guard.code!)
      return { ok: outcome.ok, error: outcome.error, note: outcome.note, value: outcome.value, status: outcome.ok ? undefined : 409 }
    }
  }
  return { ok: false, error: `未知 op：${op}`, status: 400 }
}

// ── /pet/v1/admin/proactive（R26 主动唤醒）─────────────────────────────────

export interface AdminProactiveDeps {
  proactive?: Pick<ProactiveService, 'setTarget' | 'run'>
}

const PROACTIVE_OPS = ['set-target', 'run'] as const

/** 勾选 / 取消某条对话（`set-target`）、立即唤醒（`run`）。run 要等生成与投递的结果，所以是 async。 */
export async function handleAdminProactive(deps: AdminProactiveDeps, rawBody: unknown): Promise<AdminOpResult> {
  const body = readBody(rawBody)
  const op = str(body.op).trim()
  if (!PROACTIVE_OPS.includes(op as never)) {
    return { ok: false, error: `未知 op：${op || '（空）'}（可用：${PROACTIVE_OPS.join(' / ')}）`, status: 400 }
  }
  const key = str(body.key).trim()
  if (!key) return { ok: false, error: '缺少字段：key', status: 400 }
  const service = deps.proactive
  if (!service) return { ok: false, error: '主动唤醒服务不可用（core 未就绪）', status: 503 }
  if (op === 'set-target') {
    if (typeof body.enabled !== 'boolean') return { ok: false, error: 'enabled 需要是布尔值', status: 400 }
    const outcome = service.setTarget(key, body.enabled, 'admin')
    return {
      ok: outcome.ok,
      error: outcome.error,
      note: outcome.note,
      status: outcome.ok ? undefined : /不存在/.test(outcome.error ?? '') ? 404 : 409,
    }
  }
  const outcome = await service.run(key, { manual: true, actor: 'admin' })
  if (!outcome.ok) return { ok: false, error: outcome.message, status: outcome.code === 'busy' ? 409 : 400 }
  return { ok: true, note: outcome.message, value: { text: outcome.text } }
}
