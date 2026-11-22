/**
 * 会话映射（D24）：每 (入口, 档) 对一条**持久** DSH 会话 —— 入口切走不删不归档，
 * 切回续用原对话与历史。缺记录时按需创建（workspace → create → rename）。
 *
 * D22：入口未绑定档 = 不可用 —— 这里对未绑定入口显式抛 SlotNotConfiguredError，
 * 绝不自动建档（零运行期建档路径）。
 */

import { resolveEntry, sessionMapKey, type EntryId } from './model.js'
import type { PetStore } from './store.js'
import type { SessionControllerLike, WorkspaceControllerLike } from './hostservices.js'

export class SlotNotConfiguredError extends Error {
  readonly code = 'SLOT_NOT_CONFIGURED'
  constructor(message: string) {
    super(message)
    this.name = 'SlotNotConfiguredError'
  }
}

export class SessionMapError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SessionMapError'
    this.code = code
  }
}

/** 入口显示名（会话标题与 persona 头部用）。 */
export function entryLabel(entry: EntryId): string {
  if (entry === 'pet-ai') return '桌宠·对话'
  if (entry === 'pet-files') return '桌宠·文件识别'
  if (entry === 'pet-shot') return '桌宠·截图提问'
  if (entry === 'pet-screen') return '桌宠·看看屏幕'
  if (entry === 'qq-private') return 'QQ 私聊'
  if (entry.startsWith('qq-group:')) return `QQ 群 ${entry.slice('qq-group:'.length)}`
  if (entry.startsWith('dm:')) return `私聊 ${entry.slice('dm:'.length)}`
  if (entry.startsWith('live:')) {
    const rest = entry.slice('live:'.length)
    const [room, phase] = rest.split(':')
    const phaseLabel = phase === 'p0' ? '礼物' : phase === 'p1' ? '主人' : phase === 'p2' ? '弹幕' : (phase ?? '')
    return `直播 ${room}${phaseLabel ? `·${phaseLabel}` : ''}`
  }
  return entry
}

export interface SessionMapDeps {
  sessionController: SessionControllerLike
  workspaceController?: WorkspaceControllerLike
  /** core 设置里的 workspace 路径（§9.1：会话归属 + 沙箱读写边界）。 */
  workspacePath: () => string
  /** §9.1 agent preset 名（能力面）；空 = 部署默认 preset。 */
  agentPreset: () => string
  now(): number
}

export class SessionMap {
  constructor(
    private readonly store: PetStore,
    private readonly deps: SessionMapDeps,
  ) {}

  /**
   * 取（或建）该 (入口, 档) 对的持久会话。绑定记录里的 cardId 同步进映射记录
   * （存档语义：切回该档恢复该入口上次用的卡）。
   */
  async resolve(entry: EntryId): Promise<{ sessionId: string; created: boolean }> {
    const resolved = resolveEntry(entry, this.store.get())
    if (!resolved.ok) throw new SlotNotConfiguredError(resolved.message)
    const key = sessionMapKey(entry, resolved.slot.id)
    const existing = this.store.sessionRecord(key)
    const currentCard = resolved.card.id
    if (existing) {
      if (existing.cardId !== currentCard) {
        this.store.mutate((d) => {
          d.sessionMap[key] = { ...existing, cardId: currentCard }
        })
      }
      return { sessionId: existing.sessionId, created: false }
    }
    const sessionId = await this.createSession()
    this.store.mutate((d) => {
      d.sessionMap[key] = { sessionId, createdAt: this.deps.now(), cardId: currentCard }
    })
    // 新会话打标题（失败不影响映射；自动标题可能稍后覆盖，属宿主行为）
    await this.titleSession(sessionId, entry, resolved.slot.name)
    return { sessionId, created: true }
  }

  private async createSession(): Promise<string> {
    const { sessionController, workspaceController } = this.deps
    const cwd = this.deps.workspacePath().trim()
    let workspaceId: string | undefined
    // duet 实测注记：当前 DSH 只对"已注册 workspace 拥有的会话"启用空白会话编辑器；
    // cwd 直建会产生孤儿会话。配置了 workspacePath 就先确保 workspace 注册。
    if (cwd && workspaceController?.create) {
      try {
        const result = await workspaceController.create({ path: cwd })
        workspaceId = result.workspace?.workspaceId
      } catch (error) {
        throw new SessionMapError(
          'WORKSPACE_RESOLUTION_FAILED',
          `DSH 未能解析 workspace（${cwd}）：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    if (!workspaceId && !cwd) {
      throw new SessionMapError(
        'WORKSPACE_NOT_CONFIGURED',
        'core 设置里 workspacePath 为空：会话归属与沙箱边界无法确定，请在插件设置页填写',
      )
    }
    let sessionId: string
    try {
      const preset = this.deps.agentPreset().trim()
      const request = workspaceId ? { workspaceId } : { cwd }
      const created = await sessionController.create(preset ? { ...request, agentPreset: preset } : request)
      sessionId = created.sessionId
    } catch (error) {
      throw new SessionMapError(
        'SESSION_CREATE_FAILED',
        `DSH 会话创建失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    return sessionId
  }

  /** 给 (入口, 档) 会话打标题：鲸鱼娘｜<档名>｜<入口名>（幂等，仅在新建时调用）。 */
  async titleSession(sessionId: string, entry: EntryId, slotName: string): Promise<void> {
    try {
      await this.deps.sessionController.rename({
        sessionId,
        title: `鲸鱼娘｜${slotName}｜${entryLabel(entry)}`,
      })
    } catch {
      /* 标题失败不影响功能（红线 7：非致命路径不静默吞 —— 记日志由调用方处理） */
    }
  }
}
