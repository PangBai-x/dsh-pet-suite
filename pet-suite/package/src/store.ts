/**
 * 持久层：pet-suite 全量数据（档/卡/绑定/会话映射/频次/审计）单文档 JSON。
 *
 * 形状 = model.ts 的 PetData（version 1）。读取时做防御性归一：文件缺失 → 出厂预置；
 * 字段缺失 → 补空容器；version 不认识 → 显式报错（不静默猜格式）。
 * 写入 = 内存态整体原子落盘（util.atomicWriteJson）；调用方（core fiber）是唯一写者。
 */

import { join } from 'node:path'
import { atomicWriteJson, dataDir, readJsonIfExists } from './util.js'
import {
  factoryData,
  type AuditRecord,
  type Card,
  type EntryBinding,
  type EntryId,
  type FrequencyState,
  type PetData,
  type SessionMapRecord,
  type Slot,
} from './model.js'

const FILE = 'pet-data.json'

/** 归一化：容忍部分字段缺失（手工编辑/旧版本），拒绝未知版本。 */
function normalize(raw: unknown): PetData {
  if (raw == null || typeof raw !== 'object') {
    throw new Error('pet-suite: 数据文件损坏（不是对象）')
  }
  const doc = raw as { version?: number }
  if (doc.version !== 1) {
    throw new Error(`pet-suite: 数据文件版本不支持（version=${String(doc.version)}），拒绝读取以避免静默改写`)
  }
  const d = doc as Partial<PetData> & { version: 1 }
  return {
    version: 1,
    slots: d.slots ?? {},
    cards: d.cards ?? {},
    bindings: d.bindings ?? {},
    sessionMap: d.sessionMap ?? {},
    frequency: d.frequency ?? {},
    knobs: d.knobs ?? {},
    distill: d.distill ?? {},
    proactive: d.proactive ?? {},
    audit: Array.isArray(d.audit) ? d.audit : [],
  }
}

export class PetStore {
  private data: PetData
  private readonly path: string
  private dirty = false
  /** 数据修订号：mutate/putFrequency/audit 每次成功变更 +1（绑定层 revision 感知源）。 */
  private versionCounter = 0

  constructor(now: number, dir: string = dataDir()) {
    this.path = join(dir, FILE)
    const raw = readJsonIfExists<unknown>(this.path)
    if (raw === undefined) {
      this.data = factoryData(now)
      this.save()
    } else {
      this.data = normalize(raw)
    }
  }

  /** 只读快照（调用方不得改写；改写走 mutate）。 */
  get(): PetData {
    return this.data
  }

  /** 修订号：任何成功变更都会 +1（agentbind 据此重应用模型/工具）。 */
  get version(): number {
    return this.versionCounter
  }

  /** 事务式变更：回调内改草稿，正常返回才落盘；抛错则内存态回滚、不落盘。 */
  mutate<T>(fn: (draft: PetData) => T): T {
    const draft = structuredClone(this.data)
    const result = fn(draft)
    this.data = draft
    this.save()
    this.versionCounter += 1
    return result
  }

  save(): void {
    atomicWriteJson(this.path, this.data)
    this.dirty = false
  }

  // ── 便捷读写（薄封装；复杂事务仍走 mutate） ─────────────────────────────

  slot(slotId: string): Slot | undefined {
    return this.data.slots[slotId]
  }

  card(cardId: string): Card | undefined {
    return this.data.cards[cardId]
  }

  binding(entry: EntryId): EntryBinding | undefined {
    return this.data.bindings[entry]
  }

  sessionRecord(key: string): SessionMapRecord | undefined {
    return this.data.sessionMap[key]
  }

  frequency(key: string): FrequencyState | undefined {
    return this.data.frequency[key]
  }

  putFrequency(key: string, state: FrequencyState): void {
    this.data.frequency[key] = state
    this.save()
    this.versionCounter += 1
  }

  /** §9.4 scope 旋钮覆盖（D62）：patch 只合入显式键；val 清空 = 删键（回通道默认）。 */
  putKnob(entry: EntryId, patch: import('./knobs.js').KnobOverride): void {
    const prev = this.data.knobs[entry] ?? {}
    const next = { ...prev }
    if ('search' in patch) {
      if (patch.search === undefined) delete next.search
      else next.search = patch.search
    }
    if ('reasoning' in patch) {
      if (patch.reasoning === undefined) delete next.reasoning
      else next.reasoning = patch.reasoning
    }
    this.mutate((draft) => {
      if (Object.keys(next).length === 0) delete draft.knobs[entry]
      else draft.knobs[entry] = next
    })
  }

  knob(entry: EntryId): import('./knobs.js').KnobOverride | undefined {
    return this.data.knobs[entry]
  }

  /** M1.5 蒸馏状态只读（缺档 = 空游标，不落盘）。 */
  distillState(slotId: string): import('./model.js').DistillState {
    return this.data.distill[slotId] ?? { cursors: {} }
  }

  audit(record: AuditRecord): void {
    this.data.audit.push(record)
    // 审计上限：保留最近 500 条（防无限增长；完整审计留痕要求记录的是"谁/何时/何事/结果"）
    if (this.data.audit.length > 500) {
      this.data.audit = this.data.audit.slice(-500)
    }
    this.save()
    this.versionCounter += 1
  }
}
