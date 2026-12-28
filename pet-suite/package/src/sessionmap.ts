/**
 * 会话映射（D24）：每 (入口, 档) 对一条**持久** DSH 会话 —— 入口切走不删不归档，
 * 切回续用原对话与历史。缺记录时按需创建（workspace → create → rename）。
 *
 * D22：入口未绑定档 = 不可用 —— 这里对未绑定入口显式抛 SlotNotConfiguredError，
 * 绝不自动建档（零运行期建档路径）。
 */

import { existsSync, mkdirSync } from 'node:fs'
import { isVisionEntry, resolveEntry, sessionMapKey, type EntryId, type ModelBinding } from './model.js'
import type { PetStore } from './store.js'
import type { SessionControllerLike, WorkspaceControllerLike, WorkspaceRegistryLike } from './hostservices.js'
import type { ModelPolicy } from './modelpolicy.js'

export class SlotNotConfiguredError extends Error {
  readonly code = 'SLOT_NOT_CONFIGURED'
  constructor(message: string) {
    super(message)
    this.name = 'SlotNotConfiguredError'
  }
}

/**
 * (入口, 档) 会话的规范标题：创建时写入 DSH 的同一串（D80）。
 * D136 起标题只有功能名（档已由工作区文件夹区分，品牌前缀也去掉）；
 * 旧版第二参数保留仅为兼容调用点（忽略）。
 */
export function sessionTitleFor(entry: EntryId, _slotName?: string): string {
  return entryLabel(entry)
}

/** D109：档文件夹名 → 单级安全片段（拒绝路径分隔/盘符/控制字符）。 */
export function sanitizeWorkspaceFolder(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
}

/** D109：工作区根路径 + 档文件夹 → 该档会话的 cwd（纯函数，测试直测）。 */
export function slotWorkspacePath(base: string, slot: { name: string; workspaceFolder?: string }): string {
  const root = String(base ?? '').trim().replace(/[\\/]+$/, '')
  const folder = sanitizeWorkspaceFolder(slot.workspaceFolder || slot.name) || 'default'
  return root ? `${root}/${folder}` : ''
}

/** D127：工作区路径比较。DSH 登记的是 `realpath` 规范化后的绝对路径，插件的 cwd 是
 *  「根路径 + 档文件夹」直接拼出来的——两边只差分隔符写法，Windows 上还差大小写。 */
export function sameWorkspacePath(a: string, b: string): boolean {
  const norm = (value: string): string => String(value ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const left = norm(a)
  const right = norm(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/**
 * D127：按目录找 DSH 的工作区登记（删档时注销用）。
 * 优先 `resolveByPath`（与 create 同一套 realpath canon，能对上符号链接/`..`）；
 * 目录已被删掉时 realpath 会抛 ENOENT，回退到 `list()` 的字面比较。找不到 = undefined。
 */
export async function findWorkspaceByPath(
  registry: Pick<WorkspaceRegistryLike, 'list' | 'resolveByPath' | 'environments'> | undefined,
  cwd: string,
): Promise<{ id: string; sessionIds?: readonly string[] } | undefined> {
  if (!registry || !cwd) return undefined
  if (typeof registry.resolveByPath === 'function') {
    try {
      const found = await registry.resolveByPath(cwd)
      if (found) return found
    } catch {
      /* 目录不存在 / 未登记：回退字面比较 */
    }
  }
  // DSH 0.4：Workspace 不再带 path，主目录由 defaultEnvironmentId -> environments.mainDirectory 取
  const mainDirectoryOf = (workspace: { defaultEnvironmentId?: string }): string => {
    const id = workspace.defaultEnvironmentId
    if (!id || typeof registry.environments?.mainDirectory !== 'function') return ''
    try {
      return registry.environments.mainDirectory(id) ?? ''
    } catch {
      return ''
    }
  }
  return registry.list?.().find((workspace) => sameWorkspacePath(mainDirectoryOf(workspace), cwd))
}

export class SessionMapError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SessionMapError'
    this.code = code
  }
}

/**
 * D117：在 cwd 上注册 DSH workspace，返回 workspaceId（没有 workspace 服务 / cwd 为空 = undefined）。
 *
 * DSH 只肯在**已存在**的目录上建 workspace（活宿主实测：`cannot create a Workspace at "…":
 * ENOENT`）。D109 起每个档一个会话子文件夹，而新建档的文件夹在磁盘上要等到第一次建会话
 * 才需要——此前没有任何代码去建它，结果是新建档的桌宠/QQ/直播/蒸馏会话**全部**创建失败。
 * 现在：注册失败且目录不存在 → 建目录后重试一次；目录已存在仍失败、或建目录本身失败
 * （无权限等）= 原样抛出，由调用方包成显式错误（红线 7）。
 */
export async function registerWorkspace(
  controller: Pick<WorkspaceControllerLike, 'create'> | undefined,
  cwd: string,
): Promise<string | undefined> {
  if (!cwd || !controller?.create) return undefined
  try {
    return (await controller.create({ path: cwd }))?.workspace?.workspaceId
  } catch (first) {
    if (existsSync(cwd)) throw first
    mkdirSync(cwd, { recursive: true })
    return (await controller.create({ path: cwd }))?.workspace?.workspaceId
  }
}

/** 入口显示名（会话标题与 persona 头部用）。 */
export function entryLabel(entry: EntryId): string {
  if (entry === 'pet-ai') return '桌宠·对话'
  if (entry === 'pet-files') return '桌宠·文件识别'
  if (entry === 'pet-shot') return '桌宠·截图提问'
  if (entry === 'pet-screen') return '桌宠·看看屏幕'
  // D133：入口名 = 主人（不是「私聊」）——这个入口只接主人私聊，多个主人 ID 共用它。
  if (entry === 'qq-private') return 'QQ 主人'
  if (entry.startsWith('qq-group:')) return `QQ 群 ${entry.slice('qq-group:'.length)}`
  if (entry.startsWith('qq-official-group:')) return `QQ 群 ${entry.slice('qq-official-group:'.length)}（官方）`
  if (entry.startsWith('dm:')) return `私聊 ${entry.slice('dm:'.length)}`
  if (entry.startsWith('live:')) {
    // D130：对话名只写功能（房号已在档目录里），p0/p1/p2 换成人看得懂的 b站-* / 抖音-*。
    // 2026-12-22：抖音入口用 `live:dy-<web_rid>:pN` 作房间 token（避免与 B 站数字房号撞车）。
    const parts = entry.slice('live:'.length).split(':')
    const roomToken = parts[0] ?? ''
    const phase = parts[1]
    const prefix = roomToken.startsWith('dy-') ? '抖音' : 'b站'
    const name = phase === 'p0' ? '礼物' : phase === 'p1' ? '主人' : phase === 'p2' ? '弹幕' : (phase ?? '')
    return `${prefix}-${name}`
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
  /** D81：档未绑模型时的链首默认（chatChain[0]）。会话级 selectModel 用它，
   *  否则第一轮会落到宿主部署默认路由（未配密钥即 MISSING_CREDENTIAL）。 */
  modelDefault?: () => { provider: string; model: string } | undefined
  /** D83：视觉入口（pet-shot / pet-screen）的独立模型；空 = 跟随档绑定/链首。 */
  visionModel?: () => ModelBinding | undefined
  /** D108：最小上下文门槛；低于门槛的候选跳过，按链序回退。 */
  modelPolicy?: Pick<ModelPolicy, 'eligible'>
  /** D81：显式日志（红线 7；模型落失败不阻塞会话，但必须留痕）。 */
  log?: (level: 'info' | 'warn', message: string) => void
  /** D120：会话映射就绪后立刻通知（created = 本次新建）。宿主在 `sessionController.create()`
   *  **内部**就创建并宣告 agent——那时映射还没写，`agent/created` 监听查不到入口；等 pre-step
   *  再绑又晚于宿主的提示词组装（先 assemble、后 pre-step），第一回合的人格 / 工具白名单 /
   *  回复长度规则全都赶不上。core 在这里按 sessionId 找已存活的 agent 立即绑定。 */
  onMapped?: (sessionId: string, created: boolean) => void
  now(): number
}

export class SessionMap {
  constructor(
    private readonly store: PetStore,
    private readonly deps: SessionMapDeps,
  ) {}

  /**
   * 取（或建）该 (入口, 档) 对的持久会话。绑定记录里的 cardId 同步进映射记录
   * （存档语义：切回该档恢复该入口上次用的卡）。D80：回传会话标题（映射记录
   * 里的已知值，缺省按规范标题现算）——实时投影由 API 层按需读取，避免
   * QQ/直播等高频 resolve 每次多打一轮宿主。
   */
  async resolve(entry: EntryId): Promise<{ sessionId: string; created: boolean; title: string }> {
    const resolved = resolveEntry(entry, this.store.get())
    if (!resolved.ok) throw new SlotNotConfiguredError(resolved.message)
    const key = sessionMapKey(entry, resolved.slot.id)
    const existing = this.store.sessionRecord(key)
    const currentCard = resolved.card.id
    const canonical = sessionTitleFor(entry, resolved.slot.name)
    if (existing) {
      // D109/D111/D136：只迁移「我们自己的旧规范标题」，用户手改的标题一律保留。
      // 三代规范都认：鲸鱼娘｜档名｜功能名、鲸鱼娘｜档id｜功能名、鲸鱼娘｜功能名。
      const oldTitles = new Set([
        `鲸鱼娘｜${resolved.slot.name}｜${entryLabel(entry)}`,
        `鲸鱼娘｜${resolved.slot.id}｜${entryLabel(entry)}`,
        `鲸鱼娘｜${entryLabel(entry)}`,
      ])
      oldTitles.delete(canonical)
      const legacy = oldTitles.has((existing.title ?? '').trim())
      const title = legacy || !(existing.title ?? '').trim()
        ? canonical
        : (existing.title ?? '').trim()
      if (existing.cardId !== currentCard || existing.title !== title) {
        this.store.mutate((d) => {
          d.sessionMap[key] = { ...existing, cardId: currentCard, title }
        })
        if (legacy) await this.titleSession(existing.sessionId, entry)
      }
      // D81：老会话（D81 前创建）首次解析补一次会话级模型——否则第一轮仍是
      // 宿主部署默认路由（未配密钥 = MISSING_CREDENTIAL，用户看到「发送失败」）。
      if (existing.modelApplied !== true) await this.ensureModel(existing.sessionId, resolved.slot.id, resolved.slot, entry)
      this.notifyMapped(existing.sessionId, false)
      return { sessionId: existing.sessionId, created: false, title }
    }
    const sessionId = await this.createSession(resolved.slot)
    this.store.mutate((d) => {
      d.sessionMap[key] = { sessionId, createdAt: this.deps.now(), cardId: currentCard, title: canonical }
    })
    this.notifyMapped(sessionId, true)
    // 新会话打标题（失败不影响映射；自动标题可能稍后覆盖，属宿主行为）
    await this.titleSession(sessionId, entry)
    // D81：会话级模型在第一条 prompt 之前落好（档绑定 > 链首默认）。
    // D83：视觉入口优先用 core config 的 visionModel。
    await this.ensureModel(sessionId, resolved.slot.id, resolved.slot, entry)
    return { sessionId, created: true, title: canonical }
  }

  /** D120：映射就绪通知（见 SessionMapDeps.onMapped）。绑定失败不能拖垮会话解析，但要留痕。 */
  private notifyMapped(sessionId: string, created: boolean): void {
    try {
      this.deps.onMapped?.(sessionId, created)
    } catch (error) {
      this.deps.log?.(
        'warn',
        `[pet-suite] 会话映射后的 agent 绑定失败（第一回合可能缺人格与回复长度规则）：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /** D81：按 sessionId 回写 modelApplied（不依赖调用时知道 map key）。 */
  private markModelApplied(sessionId: string): void {
    this.store.mutate((d) => {
      for (const [key, rec] of Object.entries(d.sessionMap)) {
        if (rec.sessionId === sessionId) d.sessionMap[key] = { ...rec, modelApplied: true }
      }
    })
  }

  /** D81：把「会话级模型」的落点抽成可等待版本（创建路径要等它先于首轮）。
   *  D83：视觉入口（pet-shot / pet-screen）优先落设置页的视觉模型，其余不变。 */
  private async ensureModel(
    sessionId: string,
    slotId: string,
    slot: { chatModel?: ModelBinding },
    entry: EntryId,
  ): Promise<void> {
    const vision = isVisionEntry(entry) ? this.deps.visionModel?.() : undefined
    const candidates = [vision, slot.chatModel, this.deps.modelDefault?.()].filter(
      (c): c is ModelBinding | { provider: string; model: string } => Boolean(c && c.provider && c.model),
    )
    const target = this.deps.modelPolicy
      ? await this.deps.modelPolicy.eligible(candidates, { slotId, sessionId })
      : candidates[0]
    if (!target) return
    const selectModel = this.deps.sessionController.selectModel
    if (typeof selectModel !== 'function') {
      this.deps.log?.('warn', '[pet-suite] 宿主无 session/selectModel：会话模型未落，第一轮用宿主默认模型')
      return
    }
    try {
      await selectModel.call(this.deps.sessionController, {
        sessionId,
        provider: target.provider,
        model: target.model,
      })
      this.markModelApplied(sessionId)
      this.deps.log?.('info', `[pet-suite] 会话模型已落 ${target.provider}/${target.model}（session=${sessionId}）`)
    } catch (error) {
      this.deps.log?.(
        'warn',
        `[pet-suite] 会话模型落失败（第一轮可能用宿主默认模型）：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /**
   * 读 DSH 会话标题的实时投影（D80）：`sessionController.list()` 摘要行的
   * `projections.values.title` 与 DSH 界面显示的同一串（含用户在 DSH 里改名）。
   * 宿主不提供 list / 投影缺失 / 读失败 → undefined，调用方回退规范标题。
   */
  async liveTitle(sessionId: string): Promise<string | undefined> {
    const list = this.deps.sessionController.list
    if (typeof list !== 'function') return undefined
    try {
      // 绑定宿主服务对象调用（方法可能依赖 this；拆出引用会丢上下文）
      const result = await list.call(this.deps.sessionController, {}, undefined)
      const items = Array.isArray(result?.items) ? result.items : []
      for (const item of items) {
        if (!item || typeof item !== 'object') continue
        const row = item as {
          sessionId?: unknown
          projections?: { values?: { title?: unknown } }
        }
        if (row.sessionId !== sessionId) continue
        const title = typeof row.projections?.values?.title === 'string'
          ? row.projections.values.title.trim()
          : ''
        return title || undefined
      }
    } catch {
      /* 标题只是展示面：投影读失败回退规范标题（非致命，不阻塞会话解析） */
    }
    return undefined
  }

  private async createSession(slot: { name: string; workspaceFolder?: string }): Promise<string> {
    const { sessionController, workspaceController } = this.deps
    // D109：每档一个子文件夹（根路径仍由必备配置 workspacePath 指定）。
    const cwd = slotWorkspacePath(this.deps.workspacePath(), slot)
    let workspaceId: string | undefined
    // duet 实测注记：当前 DSH 只对"已注册 workspace 拥有的会话"启用空白会话编辑器；
    // cwd 直建会产生孤儿会话。配置了 workspacePath 就先确保 workspace 注册
    //（D117：档文件夹不存在时先建目录再重试）。
    if (cwd) {
      try {
        workspaceId = await registerWorkspace(workspaceController, cwd)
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

  /** 给 (入口, 档) 会话打标题：D136 起只有 `<入口名>`（档由文件夹区分）。 */
  async titleSession(sessionId: string, entry: EntryId): Promise<void> {
    try {
      await this.deps.sessionController.rename({
        sessionId,
        title: sessionTitleFor(entry),
      })
    } catch {
      /* 标题失败不影响功能（红线 7：非致命路径不静默吞 —— 记日志由调用方处理） */
    }
  }
}
