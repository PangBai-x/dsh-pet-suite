/**
 * 档管理（设计稿 §9.2 人格档 / §9.3 管理员 / D20 / D22 / D24）。
 *
 * 全部变更走 PetStore.mutate 事务；返回 note 文本供调用方注入会话留痕
 * （§9.2 硬规则 4：切换要留痕）。高频高危操作（删档/删卡）带二次确认码。
 */

import type {
  AuditRecord,
  Capability,
  CapabilityPolicy,
  Card,
  EntryBinding,
  EntryId,
  ModelBinding,
  PetData,
  Slot,
  TtsBinding,
} from './model.js'
import { CAPABILITIES, isValidEntryId, normalizeOwnerTitle, normalizeReplyCharLimit, REPLY_CHAR_LIMIT_MAX, REPLY_CHAR_LIMIT_MIN, sessionMapKey } from './model.js'
import type { PetStore } from './store.js'

/** D129：新建档时随 create 一次落盘的可选配置（设置页「配完点保存即建档」）。 */
export interface SlotInitial {
  /** 直接按卡 id 指定主卡；比 mainCardName 优先。 */
  mainCardId?: string
  chatModel?: ModelBinding | null
  ttsBinding?: TtsBinding | null
  ttsBindings?: TtsBinding[] | null
  capabilities?: Partial<Record<Capability, CapabilityPolicy>>
  replyCharLimit?: number | null
  /** D143：档级主人称呼（空 = 不注入，由角色卡决定）。 */
  ownerTitle?: string
  distillEnabled?: boolean
}

export interface MutationOutcome<T = undefined> {
  ok: boolean
  /** 留痕系统注释文本（成功且有状态变化时给出）。 */
  note?: string
  /** 用户可读的错误说明（失败时）。 */
  error?: string
  value?: T
}

export function auditOf(actor: string, entry: string, action: string, result: 'ok' | 'error', detail?: string): AuditRecord {
  return { at: Date.now(), actor, entry, action, result, ...(detail ? { detail } : {}) }
}

/** 时间戳/审计注入点（测试可替换）。 */
export interface SlotManagerDeps {
  now(): number
  audit(actor: string, entry: string, action: string, result: 'ok' | 'error', detail?: string): void
  /** M2.3：DSH 会话清理（删档级联）——archiveSession({sessionId, stopActivity:true})。
   *  异步尽力而为：失败由实现方显式日志（红线 7），不阻塞删档本身。 */
  archiveSession?(sessionId: string): Promise<void>
  /** D64：删档级联清 L2/L3 记忆文件（原由命令层调用方做，内聚进 deleteSlot）。 */
  memory?: { clear(slotId: string): void }
  /** D113：删档级联清该档对话日志（蒸馏喂料来源）；失败不阻塞删档。
   *  D122：`pruneSession` 供入口会话重置——只摘掉那一个会话的行（可选，老实现没有就不摘）。 */
  conversations?: { clear(slotId: string): void; pruneSession?(slotId: string, sessionId: string): number }
  /** D127：删档顺手注销 DSH 工作区登记（只摘登记，不删文件夹、不动会话）。
   *  第二个参数是本次随档归档的会话 id——实现方据此判定「登记里只剩本档的会话」。
   *  同一目录被别的档共用时不该调用（登记是目录级的，摘掉会把别的档的会话一起从侧栏弄丢）。
   *  异步尽力而为：返回 false / 抛错都不阻塞删档（实现方负责显式日志，红线 7）。 */
  releaseWorkspace?(slot: Pick<Slot, 'name' | 'workspaceFolder'>, archivedSessionIds: readonly string[]): Promise<boolean>
}

export class SlotManager {
  constructor(
    private readonly store: PetStore,
    private readonly deps: SlotManagerDeps = {
      now: () => Date.now(),
      audit: (actor, entry, action, result, detail) =>
        store.audit(auditOf(actor, entry, action, result, detail)),
    },
  ) {}

  // ── 查询 ────────────────────────────────────────────────────────────────

  listSlots(): Slot[] {
    return Object.values(this.store.get().slots).sort((a, b) => a.createdAt - b.createdAt)
  }

  listCards(): Card[] {
    return Object.values(this.store.get().cards).sort((a, b) => a.createdAt - b.createdAt)
  }

  findCardByName(name: string): Card | undefined {
    const all = this.listCards()
    return all.find((c) => c.name === name) ?? all.find((c) => c.id === name)
  }

  findSlotByName(name: string): Slot | undefined {
    const all = this.listSlots()
    return all.find((s) => s.name === name) ?? all.find((s) => s.id === name)
  }

  /** 入口在该档下上次用的卡（存档语义）；无历史 = 档主卡。 */
  lastCardFor(entry: EntryId, slotId: string): string {
    const rec = this.store.get().sessionMap[sessionMapKey(entry, slotId)]
    return rec?.cardId ?? this.store.slot(slotId)?.mainCardId ?? ''
  }

  // ── /角色：同档轻切换（存档语义；记忆不动） ──────────────────────────────

  switchCard(entry: EntryId, cardName: string, actor = 'admin'): MutationOutcome {
    const binding = this.store.binding(entry)
    if (!binding) return { ok: false, error: '该入口未绑定档，先 /档位 选择档' }
    const card = this.findCardByName(cardName)
    if (!card) {
      this.deps.audit(actor, entry, 'card.switch', 'error', `卡不存在: ${cardName}`)
      return { ok: false, error: `没有这张卡：${cardName}（/角色 列表 查看卡库）` }
    }
    const old = this.store.card(binding.cardId)
    this.store.mutate((d) => {
      d.bindings[entry] = { ...binding, cardId: card.id }
    })
    const at = this.formatNow
    const note = `人设于 ${at} 切换为「${card.name}」（记忆不变）`
    this.deps.audit(actor, entry, 'card.switch', 'ok', `${old?.name ?? '?'} → ${card.name}`)
    return { ok: true, note }
  }

  /** D114：显式解绑入口（功能区「未绑定」选项）；幂等。 */
  unbindEntry(entry: EntryId, actor = 'admin'): MutationOutcome {
    if (!this.store.binding(entry)) return { ok: true, note: `入口 ${entry} 本来就没有绑定` }
    this.store.mutate((d) => {
      delete d.bindings[entry]
    })
    this.deps.audit(actor, entry, 'entry.unbind', 'ok', '解除绑定')
    return { ok: true, note: `入口 ${entry} 已解除绑定（消息将按 D22 静默丢弃，直到重新绑档）` }
  }

  // ── /档位：入口换绑档（人格+记忆整体换，粘性） ──────────────────────────

  rebindSlot(entry: EntryId, slotName: string, actor = 'admin'): MutationOutcome {
    const binding = this.store.binding(entry)
    if (!binding) {
      // D22：未绑定入口可以通过管理指令显式绑定（显式配置优先），但仍不走自动建档
      const slot = this.findSlotByName(slotName)
      if (!slot) {
        this.deps.audit(actor, entry, 'slot.rebind', 'error', `档不存在: ${slotName}`)
        return { ok: false, error: `没有这个档：${slotName}（/档位 查看列表）` }
      }
      const cardId = this.lastCardFor(entry, slot.id) || slot.mainCardId
      this.store.mutate((d) => {
        d.bindings[entry] = { slotId: slot.id, cardId }
      })
      const note = `入口 ${entry} 于 ${this.formatNow} 绑定档「${slot.name}」（当前人设「${this.store.card(cardId)?.name ?? cardId}」）`
      this.deps.audit(actor, entry, 'slot.rebind', 'ok', `→ ${slot.id}`)
      return { ok: true, note }
    }
    if (binding.restoredFrom) {
      return { ok: false, error: `当前处于临时换档，先 /档位 回 再切换` }
    }
    const slot = this.findSlotByName(slotName)
    if (!slot) {
      this.deps.audit(actor, entry, 'slot.rebind', 'error', `档不存在: ${slotName}`)
      return { ok: false, error: `没有这个档：${slotName}（/档位 查看列表）` }
    }
    if (slot.id === binding.slotId) return { ok: true, note: undefined }
    const cardId = this.lastCardFor(entry, slot.id) || slot.mainCardId
    this.store.mutate((d) => {
      d.bindings[entry] = { slotId: slot.id, cardId }
    })
    const oldSlot = this.store.slot(binding.slotId)
    const note = `档位于 ${this.formatNow} 切换：${oldSlot?.name ?? binding.slotId} → ${slot.name}（人格+记忆整体切换）`
    this.deps.audit(actor, entry, 'slot.rebind', 'ok', `${binding.slotId} → ${slot.id}`)
    return { ok: true, note }
  }

  /** D24 临时换档：临时期间的对话记入目标档；restoredFrom 保存原绑定。 */
  temporaryRebind(entry: EntryId, slotName: string, actor = 'admin'): MutationOutcome {
    const binding = this.store.binding(entry)
    if (!binding) return { ok: false, error: '该入口未绑定档，无原档可回，用 /档位 <名> 直接绑定' }
    if (binding.restoredFrom) return { ok: false, error: '已在临时换档中，先 /档位 回' }
    const slot = this.findSlotByName(slotName)
    if (!slot) return { ok: false, error: `没有这个档：${slotName}` }
    if (slot.id === binding.slotId) return { ok: false, error: `已在档「${slot.name}」` }
    const cardId = this.lastCardFor(entry, slot.id) || slot.mainCardId
    this.store.mutate((d) => {
      d.bindings[entry] = {
        slotId: slot.id,
        cardId,
        restoredFrom: { slotId: binding.slotId, cardId: binding.cardId },
      }
    })
    const note = `临时换档于 ${this.formatNow}：→ ${slot.name}（对话记入该档；/档位 回 切回 ${this.store.slot(binding.slotId)?.name ?? binding.slotId}）`
    this.deps.audit(actor, entry, 'slot.temp-rebind', 'ok', `${binding.slotId} ⇢ ${slot.id}`)
    return { ok: true, note }
  }

  /** D24：退出临时换档，恢复原绑定与原卡。 */
  restoreBinding(entry: EntryId, actor = 'admin'): MutationOutcome {
    const binding = this.store.binding(entry)
    if (!binding?.restoredFrom) return { ok: false, error: '当前不在临时换档中' }
    const from = binding.restoredFrom
    this.store.mutate((d) => {
      d.bindings[entry] = { slotId: from.slotId, cardId: from.cardId }
    })
    const note = `临时换档结束于 ${this.formatNow}：回到 ${this.store.slot(from.slotId)?.name ?? from.slotId}（人设「${this.store.card(from.cardId)?.name ?? from.cardId}」）`
    this.deps.audit(actor, entry, 'slot.restore', 'ok', `→ ${from.slotId}`)
    return { ok: true, note }
  }

  // ── 档 CRUD（显式操作；删除高危二次确认） ────────────────────────────────

  createSlot(name: string, mainCardName?: string, actor = 'admin', workspaceFolder?: string, entries: readonly string[] = [], initial: SlotInitial = {}): MutationOutcome<Slot> {
    const trimmed = name.trim()
    if (!trimmed) return { ok: false, error: '档名不能为空' }
    if (this.findSlotByName(trimmed)) return { ok: false, error: `档「${trimmed}」已存在` }
    // D114：建档时可直接绑定入口；非法 id 显式拒绝（不静默丢弃）。
    const boundEntries = [...new Set(entries.map((e) => String(e).trim()).filter(Boolean))]
    const invalid = boundEntries.filter((e) => !isValidEntryId(e))
    if (invalid.length) return { ok: false, error: `入口 id 不合法：${invalid.join('、')}` }
    let mainCardId: string
    if (initial.mainCardId) {
      const card = this.store.card(initial.mainCardId)
      if (!card) return { ok: false, error: `主卡不存在：${initial.mainCardId}` }
      mainCardId = card.id
    } else if (mainCardName) {
      const card = this.findCardByName(mainCardName)
      if (!card) return { ok: false, error: `主卡不存在：${mainCardName}` }
      mainCardId = card.id
    } else {
      // D112：出厂没有 default 档可继承；优先兼容旧数据的 default 主卡，
      // 否则取卡库首卡。没有卡时显式报错，不静默建档（红线 7）。
      mainCardId = this.store.get().slots.default?.mainCardId || this.listCards()[0]?.id || ''
      if (!mainCardId) return { ok: false, error: '没有可用主卡，先到卡库建卡' }
    }
    // D112：新建档时可指定会话目录（单级相对名；清洗规则与 set-workspace-folder 一致，
    // 真正的路径穿越防护在 sessionmap.sanitizeWorkspaceFolder）。空 = 用档名。
    const folder = String(workspaceFolder ?? '').trim()
    const ownerTitle = normalizeOwnerTitle(initial.ownerTitle)
    const now = this.deps.now()
    // D129：能力未给的项沿用出厂值（全不限），其余配置由 admin 层校验后一次落盘。
    const capabilities = this.factoryCapabilities()
    for (const key of CAPABILITIES) {
      const policy = initial.capabilities?.[key]
      if (policy) capabilities[key] = { ...policy }
    }
    const slot: Slot = {
      id: `slot-${now.toString(36)}`,
      name: trimmed,
      mainCardId,
      capabilities,
      createdAt: now,
      ...(folder ? { workspaceFolder: folder } : {}),
      ...(initial.chatModel ? { chatModel: { ...initial.chatModel } } : {}),
      ...(initial.ttsBinding ? { ttsBinding: { ...initial.ttsBinding, voiceIds: [...initial.ttsBinding.voiceIds] } } : {}),
      ...(initial.ttsBindings?.length ? { ttsBindings: initial.ttsBindings.map((b) => ({ channelId: b.channelId, voiceIds: [...b.voiceIds] })) } : {}),
      ...(initial.replyCharLimit != null ? { replyCharLimit: initial.replyCharLimit } : {}),
      ...(ownerTitle ? { ownerTitle } : {}),
      ...(initial.distillEnabled === true ? { distillEnabled: true } : {}),
    }
    this.store.mutate((d) => {
      d.slots[slot.id] = slot
      for (const entry of boundEntries) {
        d.bindings[entry as EntryId] = { slotId: slot.id, cardId: mainCardId }
      }
    })
    this.deps.audit(actor, 'global', 'slot.create', 'ok', `${slot.id}${folder ? ` · 目录 ${folder}` : ''}${boundEntries.length ? ` · 入口 ${boundEntries.join(',')}` : ''}`)
    const configured = Object.keys(initial).filter((key) => {
      if (key === 'replyCharLimit' || key === 'chatModel' || key === 'ttsBinding' || key === 'ttsBindings') return initial[key as keyof SlotInitial] != null
      if (key === 'ownerTitle') return Boolean(normalizeOwnerTitle(initial.ownerTitle))
      if (key === 'capabilities') return Object.keys(initial.capabilities || {}).length > 0
      if (key === 'distillEnabled') return initial.distillEnabled === true
      return true
    })
    return {
      ok: true,
      value: slot,
      note: `已新建档「${trimmed}」（空白人生，不继承任何记忆${folder ? `；会话目录 ${folder}` : ''}${boundEntries.length ? `；绑定入口 ${boundEntries.length} 个` : ''}${configured.length ? '；全套配置已写入' : ''}）`,
    }
  }

  /** D114：编辑档时一次性设置该档的入口绑定（新增/解绑，保持已有入口的当前卡不变）。 */
  setSlotEntries(slotId: string, entries: readonly string[], actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    const next = [...new Set(entries.map((e) => String(e).trim()).filter(Boolean))]
    const invalid = next.filter((e) => !isValidEntryId(e))
    if (invalid.length) return { ok: false, error: `入口 id 不合法：${invalid.join('、')}` }
    const current = Object.entries(this.store.get().bindings)
      .filter(([, b]) => b.slotId === slotId)
      .map(([entry]) => entry)
    const added = next.filter((e) => !current.includes(e))
    const removed = current.filter((e) => !next.includes(e))
    if (!added.length && !removed.length) return { ok: true, note: `档「${slot.name}」入口绑定未变化` }
    this.store.mutate((d) => {
      for (const entry of removed) delete d.bindings[entry as EntryId]
      for (const entry of added) d.bindings[entry as EntryId] = { slotId, cardId: slot.mainCardId }
    })
    this.deps.audit(actor, 'global', 'slot.entries', 'ok', `${slotId}: +${added.join(',') || '无'} -${removed.join(',') || '无'}`)
    return {
      ok: true,
      note: `档「${slot.name}」入口绑定已更新（新增 ${added.length} 个、解除 ${removed.length} 个）`,
    }
  }

  /** 改名（D64）：重名拒绝；审计 slot.rename。D112 起旧出厂档同样可删。 */
  renameSlot(slotId: string, name: string, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    const trimmed = name.trim()
    if (!trimmed) return { ok: false, error: '档名不能为空' }
    if (trimmed === slot.name) return { ok: true, note: `档名未变化（${trimmed}）` }
    const clash = this.findSlotByName(trimmed)
    if (clash && clash.id !== slotId) return { ok: false, error: `档「${trimmed}」已存在` }
    this.store.mutate((d) => {
      d.slots[slotId]!.name = trimmed
    })
    this.deps.audit(actor, 'global', 'slot.rename', 'ok', `${slotId}: ${slot.name} → ${trimmed}`)
    return { ok: true, note: `档「${slot.name}」已改名「${trimmed}」（记忆/绑定不动）` }
  }

  /** 主卡改绑（D64）：档绑主卡 = 新入口绑入时的起步人格（§9.2 两层卡绑定）。 */
  setMainCard(slotId: string, cardNameOrId: string, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    const card = this.findCardByName(cardNameOrId)
    if (!card) return { ok: false, error: `卡不存在：${cardNameOrId}` }
    if (slot.mainCardId === card.id) return { ok: true, note: `档「${slot.name}」主卡已是「${card.name}」` }
    this.store.mutate((d) => {
      d.slots[slotId]!.mainCardId = card.id
    })
    this.deps.audit(actor, 'global', 'slot.main-card', 'ok', `${slotId}: ${slot.mainCardId || '空'} → ${card.id}`)
    return { ok: true, note: `档「${slot.name}」主卡切换为「${card.name}」（只影响新入口的起步人格；各入口当前卡不动）` }
  }

  /**
   * D122：重置入口会话——归档该入口当前的 DSH 会话、清掉映射、摘掉它在档内对话日志里的行。
   * 入口回到「从没用过」的状态：绑定 / 当前卡 / 档 / 记忆都不动（记忆按档存，与单个会话无关），
   * 下一条消息自动新建会话。高危二次确认（同删档 / 删卡）：对话历史归档后不可由插件恢复。
   *
   * 用途：① 清掉测试 / 作废的会话；② 补上「连着 DSH 时没法清空对话」的缺口（D103 起桌宠侧的
   * 新建 / 清空在连上 DSH 后停用）。注意：直接在 DSH 界面删会话**不走这里**——映射会继续
   * 指着已归档的会话，该入口随后发消息报「发送失败」；要清对话请用这个操作。
   */
  forgetSession(entry: EntryId, confirmCode: string | undefined, expectedCode: string, actor = 'admin'): MutationOutcome<{ sessionId: string }> {
    const binding = this.store.binding(entry)
    if (!binding) return { ok: false, error: `入口未绑定档：${entry}` }
    if (confirmCode !== expectedCode) {
      return { ok: false, error: `高危操作需二次确认：确认码不匹配（60 秒内回复 ${expectedCode}）` }
    }
    const key = sessionMapKey(entry, binding.slotId)
    const rec = this.store.get().sessionMap[key]
    if (!rec) return { ok: true, note: `入口 ${entry} 还没有会话，无需重置`, value: { sessionId: '' } }
    const sessionId = rec.sessionId
    this.store.mutate((d: PetData) => {
      delete d.sessionMap[key]
      // R26：这条对话的主动唤醒状态一并清（入口会话重置后又是新的对话，旧计数不该带过来）
      delete d.proactive[key]
    })
    this.deps.audit(actor, entry, 'session.forget', 'ok', sessionId)
    // 与删档级联同一口径：DSH 侧会话归档（stopActivity 先停回合），异步尽力而为。
    void Promise.resolve()
      .then(() => this.deps.archiveSession?.(sessionId))
      .catch(() => {})
    // 它在档内对话日志里的行一并摘掉——否则已归档会话的对话还会进【本档对话】注入与蒸馏喂料。
    try {
      this.deps.conversations?.pruneSession?.(binding.slotId, sessionId)
    } catch {
      /* 摘行失败不阻塞重置（红线 7 由实现方留痕） */
    }
    return {
      ok: true,
      note: `入口会话已重置：${sessionId} 已归档，下一条消息会新建会话（绑定 / 档 / 记忆不变）`,
      value: { sessionId },
    }
  }

  /**
   * 删档：高危二次确认（confirmCode 60 秒内有效由调用方生成/校验）。
   * 删除 = 档 + 该档全部会话映射 + 频次计数 + 解绑所有绑定该档的入口（解绑后不可用）
   * + 蒸馏状态/隐藏蒸馏会话 + 对话日志 + L2/L3 记忆（D64/D113）。
   */
  deleteSlot(slotId: string, confirmCode: string | undefined, expectedCode: string, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    // D112：出厂预设可删（旧 factory 标记只是存量元数据，不再享有保护）；
    // 高危二次确认照旧，级联清理照旧。
    if (confirmCode !== expectedCode) {
      return { ok: false, error: `高危操作需二次确认：确认码不匹配（60 秒内回复 ${expectedCode}）` }
    }
    const affectedEntries = Object.entries(this.store.get().bindings)
      .filter(([, b]) => b.slotId === slotId)
      .map(([entry]) => entry)
    // D113：蒸馏游标/运行留痕与它那条例外会话都按档存，删档必须一并清；
    // 否则重建同名档会继承旧游标，DSH 侧还会留一个「记忆蒸馏」。
    const distillSessionId = this.store.get().distill[slotId]?.distillSessionId
    const removedSessions: string[] = []
    this.store.mutate((d: PetData) => {
      delete d.slots[slotId]
      for (const [key, rec] of Object.entries(d.sessionMap)) {
        if (key.endsWith(`|${slotId}`)) {
          removedSessions.push(rec.sessionId)
          delete d.sessionMap[key]
        }
      }
      // R26：这些对话的主动唤醒状态随档删（否则重建同名档会继承旧计数）
      for (const key of Object.keys(d.proactive)) {
        if (key.endsWith(`|${slotId}`)) delete d.proactive[key]
      }
      for (const key of Object.keys(d.frequency)) {
        if (key.startsWith(`${slotId}|`)) delete d.frequency[key]
      }
      delete d.distill[slotId]
      for (const entry of affectedEntries) {
        delete d.bindings[entry as EntryId]
      }
    })
    if (distillSessionId && !removedSessions.includes(distillSessionId)) {
      removedSessions.push(distillSessionId)
    }
    // DSH 会话清理（M2.3）：映射已删，DSH 侧会话同步归档（stopActivity 先停回合）。
    // 异步尽力而为：实现方应自行 catch + 显式日志（红线 7）；这里再兜一层防
    // unhandledRejection（钩子实现质量不可控）。
    for (const sessionId of removedSessions) {
      void Promise.resolve()
        .then(() => this.deps.archiveSession?.(sessionId))
        .catch(() => {})
    }
    // D127：档的会话文件夹在 DSH 里是一条「工作区」登记——只归档会话不摘登记，侧栏会留一个
    // 空项目（D122 连带发现）。只摘登记、不动文件夹与会话文件；同目录被别的档共用时由
    // 实现方跳过。异步尽力而为，失败不阻塞删档。
    void Promise.resolve()
      .then(() => this.deps.releaseWorkspace?.({ name: slot.name, workspaceFolder: slot.workspaceFolder }, removedSessions))
      .catch(() => {})
    // L2/L3 记忆文件随档清理（D64 内聚；映射/频次/绑定在上面的事务里级联）
    try {
      this.deps.memory?.clear(slotId)
    } catch {
      /* 清理失败不阻塞删档（文件残留可手工删，红线 7 由实现方日志兜） */
    }
    // D113：蒸馏喂料来源（本档对话日志）随档清空，避免旧对话继续喂下一次蒸馏
    try {
      this.deps.conversations?.clear(slotId)
    } catch {
      /* 同上：清理失败不阻塞删档 */
    }
    this.deps.audit(actor, 'global', 'slot.delete', 'ok', `${slotId}（解绑入口: ${affectedEntries.join(',') || '无'}；DSH 会话归档: ${removedSessions.length} 条；蒸馏状态已清；工作区登记注销: 已请求）`)
    return { ok: true, note: `档「${slot.name}」已删除（档记忆与蒸馏随档清理、不可恢复；解绑入口：${affectedEntries.join('、') || '无'}；DSH 会话归档 ${removedSessions.length} 条、工作区登记随档注销，失败见审计日志）` }
  }

  // ── 卡 CRUD ─────────────────────────────────────────────────────────────

  createCard(
    name: string,
    personaPrompt = '',
    actor = 'admin',
    extra: { style?: string; taboos?: string; examples?: string } = {},
  ): MutationOutcome<Card> {
    const trimmed = name.trim()
    if (!trimmed) return { ok: false, error: '卡名不能为空' }
    if (this.findCardByName(trimmed)) return { ok: false, error: `卡「${trimmed}」已存在` }
    const now = this.deps.now()
    // D129：新建卡即全字段编辑——配完点保存直接落盘，不再建完再补。
    const card: Card = {
      id: `card-${now.toString(36)}`, name: trimmed, personaPrompt,
      ...(extra.style !== undefined ? { style: extra.style } : {}),
      ...(extra.taboos !== undefined ? { taboos: extra.taboos } : {}),
      ...(extra.examples !== undefined ? { examples: extra.examples } : {}),
      version: 1, createdAt: now, updatedAt: now,
    }
    this.store.mutate((d) => {
      d.cards[card.id] = card
    })
    this.deps.audit(actor, 'global', 'card.create', 'ok', card.id)
    return { ok: true, value: card, note: `已新建卡「${trimmed}」（${personaPrompt ? '提示词已写入，' : '提示词为空，'}下一轮对话生效）` }
  }

  /** 卡编辑（D64，§9.2「设置页编辑、版本化发布」）：全文本字段，version+1。 */
  updateCard(
    cardId: string,
    patch: { name?: string; personaPrompt?: string; style?: string; taboos?: string; examples?: string },
    actor = 'admin',
  ): MutationOutcome<Card> {
    const card = this.store.card(cardId)
    if (!card) return { ok: false, error: `卡不存在：${cardId}` }
    const name = patch.name !== undefined ? patch.name.trim() : card.name
    if (!name) return { ok: false, error: '卡名不能为空' }
    const clash = this.findCardByName(name)
    if (clash && clash.id !== cardId) return { ok: false, error: `卡「${name}」已存在` }
    const next: Card = {
      ...card,
      name,
      personaPrompt: patch.personaPrompt ?? card.personaPrompt,
      style: patch.style ?? card.style,
      taboos: patch.taboos ?? card.taboos,
      examples: patch.examples ?? card.examples,
      version: card.version + 1,
      updatedAt: this.deps.now(),
    }
    this.store.mutate((d) => {
      d.cards[cardId] = next
    })
    this.deps.audit(actor, 'global', 'card.update', 'ok', `${cardId} v${card.version}→v${next.version}（字段: ${Object.keys(patch).join(',') || '无'}）`)
    return { ok: true, value: next, note: `卡「${name}」已更新（v${card.version}→v${next.version}；下一轮对话生效）` }
  }

  deleteCard(cardId: string, confirmCode: string | undefined, expectedCode: string, actor = 'admin'): MutationOutcome {
    const card = this.store.card(cardId)
    if (!card) return { ok: false, error: `卡不存在：${cardId}` }
    const usedBy = Object.entries(this.store.get().bindings).filter(([, b]) => b.cardId === cardId)
    if (usedBy.length > 0) {
      return { ok: false, error: `卡「${card.name}」正被 ${usedBy.length} 个入口使用，先 /角色 切走再删` }
    }
    if (confirmCode !== expectedCode) {
      return { ok: false, error: `高危操作需二次确认：确认码不匹配（60 秒内回复 ${expectedCode}）` }
    }
    this.store.mutate((d) => {
      delete d.cards[cardId]
      for (const slot of Object.values(d.slots)) {
        if (slot.mainCardId === cardId) slot.mainCardId = ''
      }
    })
    this.deps.audit(actor, 'global', 'card.delete', 'ok', cardId)
    return { ok: true, note: `卡「${card.name}」已删除` }
  }

  // ── 档级配置（D20 绑定 / D22 开关频次） ─────────────────────────────────

  setChatModel(slotId: string, binding: ModelBinding | undefined, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    this.store.mutate((d) => {
      const target = d.slots[slotId]!
      if (binding) target.chatModel = binding
      else delete target.chatModel
    })
    this.deps.audit(actor, 'global', 'slot.chat-model', 'ok', binding ? `${binding.provider}/${binding.model}` : '(清除)')
    return { ok: true, note: binding ? `档「${slot.name}」聊天模型绑定：${binding.provider}/${binding.model}` : `档「${slot.name}」聊天模型绑定已清除（回到链首）` }
  }

  setTtsBinding(slotId: string, binding: TtsBinding | undefined, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    this.store.mutate((d) => {
      const target = d.slots[slotId]!
      if (binding) target.ttsBinding = binding
      else delete target.ttsBinding
    })
    this.deps.audit(actor, 'global', 'slot.tts-binding', 'ok', binding ? `${binding.channelId}（音色 ${binding.voiceIds.join('/') || '空'}）` : '(清除)')
    return {
      ok: true,
      note: binding
        ? `档「${slot.name}」TTS 绑定：${binding.channelId}（音色 ${binding.voiceIds.join('/') || '链默认'}）`
        : `档「${slot.name}」TTS 绑定已清除（回到链首）`,
    }
  }

  /** D179：档级 TTS 多绑定（有序）。空 = 清除，执行面回到语音合成链 + Edge 兜底。 */
  setTtsBindings(slotId: string, bindings: TtsBinding[] | undefined, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    const clean = (bindings || []).map((b) => ({ channelId: b.channelId.trim(), voiceIds: b.voiceIds.map((v) => v.trim()).filter(Boolean) })).filter((b) => b.channelId)
    this.store.mutate((d) => {
      const target = d.slots[slotId]!
      if (clean.length) target.ttsBindings = clean
      else delete target.ttsBindings
      // 新口径写入时清掉旧单绑定，避免两处数据源打架。
      delete target.ttsBinding
    })
    const detail = clean.length ? clean.map((b) => `${b.channelId}[${b.voiceIds.join('/') || '默认'}]`).join(' → ') : '(清除)'
    this.deps.audit(actor, 'global', 'slot.tts-bindings', 'ok', detail)
    return { ok: true, note: clean.length ? `档「${slot.name}」TTS 绑定（按序）：${detail}` : `档「${slot.name}」TTS 绑定已清除（走语音合成链）` }
  }

  /** D102：档级蒸馏总开关。关（默认）= 该档一律不蒸馏；
   *  开 = 该档所有会话（桌宠 / QQ 私聊 / QQ 群 / dm / live:p0|p1|p2）都参与蒸馏，
   *  来源群号写进 prompt 供蒸馏器区分同名人物。进不进完全由这个开关决定，
   *  代码里没有按入口的额外排除。D100 老字段 distillGroups 同步清理（迁移到 distillEnabled）。 */
  setDistillEnabled(slotId: string, enabled: boolean, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    this.store.mutate((d) => {
      const target = d.slots[slotId]!
      if (enabled) target.distillEnabled = true
      else delete target.distillEnabled
      // 老字段一并归一：开时清掉避免双源；关时必须清掉（否则兼容读取仍视为开）
      delete target.distillGroups
    })
    this.deps.audit(actor, 'global', 'slot.distill-enabled', 'ok', enabled ? 'on' : 'off')
    return {
      ok: true,
      note: enabled
        ? `档「${slot.name}」蒸馏已开启：本档所有会话（桌宠/QQ主人/QQ群/他人私聊/直播）参与记忆蒸馏（多个主人 ID 算同一个人；别人的话带身份 ID，只记成关于那个人的记录）`
        : `档「${slot.name}」蒸馏已关闭：本档不再参与任何记忆蒸馏`,
    }
  }

  /** D109：档工作区子目录名（单级相对路径；空 = 回退用档名）。
   *  只影响**新建**会话：老会话已在旧 workspace 注册，切目录不迁移历史。 */
  setWorkspaceFolder(slotId: string, folder: string, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    const clean = folder.trim()
    this.store.mutate((d) => {
      const target = d.slots[slotId]!
      if (clean) target.workspaceFolder = clean
      else delete target.workspaceFolder
    })
    this.deps.audit(actor, 'global', 'slot.workspace-folder', 'ok', clean || '(跟随档名)')
    return {
      ok: true,
      note: clean
        ? `档「${slot.name}」会话目录：${clean}（仅新会话生效，老会话留在原工作区）`
        : `档「${slot.name}」会话目录已清空（新会话用档名）`,
    }
  }

  /** D119：档级回复字数上限（10–500 的整数；undefined = 清除 = 不限制，D121 起没有通道默认）。
   *  提示词（【回复长度·硬性限制】system 段）与 QQ 发送侧截断同读 `resolveReplyLimit`。 */
  setReplyCharLimit(slotId: string, limit: number | undefined, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    if (limit !== undefined && normalizeReplyCharLimit(limit) !== limit) {
      return { ok: false, error: `回复字数上限必须是 ${REPLY_CHAR_LIMIT_MIN}–${REPLY_CHAR_LIMIT_MAX} 的整数（收到：${limit}）` }
    }
    this.store.mutate((d) => {
      const target = d.slots[slotId]!
      if (limit === undefined) delete target.replyCharLimit
      else target.replyCharLimit = limit
    })
    this.deps.audit(actor, 'global', 'slot.reply-char-limit', 'ok', limit === undefined ? '(不限制)' : String(limit))
    return {
      ok: true,
      note: limit === undefined
        ? `档「${slot.name}」回复字数上限已清除：本档所有入口（桌宠 / QQ / 直播 / Web）不限制`
        : `档「${slot.name}」回复字数上限：${limit} 字（本档所有入口——桌宠 / QQ / 直播——的提示词同步，QQ 发送侧按它截断）`,
    }
  }

  /** D143：档级主人称呼（≤32 字；空 = 清除 = 不注入，由角色卡决定）。
   *  只影响本档入口的 persona，不改身份判定。persona 每轮现读，保存后下一轮生效。 */
  setOwnerTitle(slotId: string, title: string, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    const clean = normalizeOwnerTitle(title)
    this.store.mutate((d) => {
      const target = d.slots[slotId]!
      if (clean) target.ownerTitle = clean
      else delete target.ownerTitle
    })
    this.deps.audit(actor, 'global', 'slot.owner-title', 'ok', clean ?? '(交给角色卡)')
    return {
      ok: true,
      note: clean
        ? `档「${slot.name}」主人称呼：${clean}（本档所有入口生效；只改口吻，不改身份判定）`
        : `档「${slot.name}」主人称呼已清除：本档不注入称呼规则，由角色卡决定`,
    }
  }

  setCapability(slotId: string, capability: Capability, policy: CapabilityPolicy, actor = 'admin'): MutationOutcome {
    const slot = this.store.slot(slotId)
    if (!slot) return { ok: false, error: `档不存在：${slotId}` }
    this.store.mutate((d) => {
      d.slots[slotId]!.capabilities[capability] = { ...policy }
    })
    this.deps.audit(actor, 'global', 'slot.capability', 'ok', `${capability}=${JSON.stringify(policy)}`)
    return {
      ok: true,
      note: `档「${slot.name}」能力 ${capability}：${policy.enabled ? '开' : '关'}${policy.enabled && (policy.cooldownSec > 0 || policy.dailyLimit > 0) ? `（冷却 ${policy.cooldownSec}s / 日限 ${policy.dailyLimit} 次）` : ''}`,
    }
  }

  setEntryBinding(entry: EntryId, binding: EntryBinding | undefined, actor = 'admin'): MutationOutcome {
    this.store.mutate((d) => {
      if (binding) d.bindings[entry] = binding
      else delete d.bindings[entry]
    })
    this.deps.audit(actor, entry, 'entry.bind', 'ok', binding?.slotId ?? '(解绑)')
    return { ok: true }
  }

  private get formatNow(): string {
    const d = new Date(this.deps.now())
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  }

  private factoryCapabilities() {
    return {
      stt: { enabled: true, cooldownSec: 0, dailyLimit: 0 },
      imagegen: { enabled: true, cooldownSec: 0, dailyLimit: 0 },
      videogen: { enabled: true, cooldownSec: 0, dailyLimit: 0 },
      tts: { enabled: true, cooldownSec: 0, dailyLimit: 0 },
    }
  }
}
