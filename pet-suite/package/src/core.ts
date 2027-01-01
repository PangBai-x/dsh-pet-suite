/**
 * dsh-pet-suite core row（根 row，设计稿 §3）：会话映射、人格作用域（每轮注入）、
 * 人格档（D22）、记忆分区、管理员骨架、/pet/v1 API。
 *
 * 服务提供：petCore（cordis Service）—— tts/qq/live 子行 inject 它，缺失即
 * PENDING（缺 core 拒绝挂载并给出明确原因，D8）。
 * inject：sessionController / workspaceController / workspaceRegistry / commands / agents / webServer /
 *         connection / sessionQuery —— DSH 0.4.0-rc.1 全部实证存在（M0 + duet + bridge），
 *         2027-01-02 在 0.4.0-rc.2 复验：这些宿主服务端包在 rc.1 → rc.2 之间除版本号外逐字节一致。
 */

import { ConfigSchema, normalizeConfig, type CoreConfig } from './config.js'
import { modelForPrompt, resolveEntry, type EntryId } from './model.js'
import { findWorkspaceByPath, sameWorkspacePath, SessionMap, entryLabel, slotWorkspacePath } from './sessionmap.js'
import { SlotManager, auditOf } from './slots.js'
import { PetStore } from './store.js'
import { MemoryStore } from './memory.js'
import { ConversationLog, bindConversationLog } from './conversationlog.js'
import { registerApi } from './api.js'
import { registerCommands, entryOfSessionFromStore } from './commands.js'
import { ChatHub, bindChatListeners } from './chat.js'
import { bindAgent, bindLiveAgent, disposeAllBindings, onPreStep, type AgentBindDeps } from './agentbind.js'
import { DistillService, autoDueSlots, isDistillRunning, DISTILL_TICK_MS, type DistillDeps } from './distill.js'
import { bindProactive, isProactiveEvent, ProactiveService, PROACTIVE_TICK_MS, type ProactiveChannel } from './proactive.js'
import { installTts } from './tts.js'
import { getLiveService } from './live.js'
import { getDouyinLiveService } from './douyin-live.js'
import { getQqService } from './qq.js'
import { setPetCore } from './coreregistry.js'
import { autoInstallModel } from './localstt.js'
import type { PetAgentLike, HostContext, LlmServiceLike, WorkspaceRegistryLike } from './hostservices.js'
import { getService } from './hostservices.js'
import { ModelPolicy } from './modelpolicy.js'

// ── petCore 服务（子行依赖面；cordis Service 类形态，教程 03） ───────────────

/** R26：桌宠在线判定窗口（秒）——桌宠取件轮询 60 秒 / 5 秒一次，这里留足余量。 */
const PET_PRESENCE_TTL_SEC = 90

export interface PetCoreService {
  store: PetStore
  memory: MemoryStore
  slots: SlotManager
  sessions: SessionMap
  /** 聊天流式管道 hub（M2.2）：子行（D60 QQ）register 非 HTTP 收集器复用同一分发/仲裁。 */
  chat: ChatHub
  config(): CoreConfig
  revision(): number
  /** D22 频次闸门：调用方成功后 commit。 */
  checkSlotFrequency(slotId: string, capability: keyof import('./model.js').Slot['capabilities'], now?: number): { allowed: boolean; reason?: string }
  commitSlotFrequency(slotId: string, capability: keyof import('./model.js').Slot['capabilities'], now?: number): void
  /** 桌宠在线状态（D44）：任意 /pet/v1 请求按 x-pet-client-id 记 lastSeen。 */
  touchClient(id: string, version?: string, now?: number): void
  clients(ttlSec: number, now?: number): Array<{ id: string; lastSeen: number; version?: string }>
  /** M1.5 蒸馏服务（D65 上服务面：QQ 通道 owner 私聊 `/pet 记忆 提炼` 用）。 */
  readonly distill?: DistillService
  /** D104 档内对话日志（同档所有会话共享；persona【本档对话】段 + 手工回查）。 */
  readonly conversations?: ConversationLog
  /** R26 主动唤醒（设置页清单 / 管理 op / `/pet 主动唤醒` 命令共用这一个服务）。 */
  readonly proactive?: ProactiveService
}

class PetCoreServiceImpl {
  private readonly seen = new Map<string, { lastSeen: number; version?: string }>()
  constructor(
    public readonly store: PetStore,
    /** 聊天流式管道 hub（M2.2）：子行（D60 QQ）register 非 HTTP 收集器复用同一分发/仲裁。 */
    public readonly chat: ChatHub,
    public readonly memory: MemoryStore,
    public readonly slots: SlotManager,
    public readonly sessions: SessionMap,
    private readonly cfg: () => CoreConfig,
    private readonly rev: () => number,
    /** M1.5 蒸馏服务（D65 上服务面：QQ 通道命令 `/pet 记忆 提炼` 用）。 */
    public readonly distill?: DistillService,
    /** D104 档内对话日志。 */
    public readonly conversations?: ConversationLog,
    /** R26 主动唤醒。 */
    public readonly proactive?: ProactiveService,
  ) {}

  config(): CoreConfig {
    return this.cfg()
  }

  revision(): number {
    return this.rev()
  }

  touchClient(id: string, version?: string, now = Date.now()): void {
    const key = String(id ?? '').trim()
    if (!key) return
    this.seen.set(key, { lastSeen: now, ...(version ? { version } : {}) })
  }

  clients(ttlSec: number, now = Date.now()): Array<{ id: string; lastSeen: number; version?: string }> {
    const ttl = Math.max(0, ttlSec) * 1000
    const out: Array<{ id: string; lastSeen: number; version?: string }> = []
    for (const [id, state] of this.seen) {
      if (ttl > 0 && now - state.lastSeen > ttl) continue
      out.push({ id, lastSeen: state.lastSeen, ...(state.version ? { version: state.version } : {}) })
    }
    return out.sort((a, b) => b.lastSeen - a.lastSeen)
  }

  checkSlotFrequency(slotId: string, capability: 'stt' | 'imagegen' | 'videogen' | 'tts', now = Date.now()) {
    const slot = this.store.slot(slotId)
    if (!slot) return { allowed: false, reason: `档不存在：${slotId}` }
    const policy = slot.capabilities[capability]
    if (!policy.enabled) return { allowed: false, reason: `当前档未开放该能力（${capability}）` }
    const key = `${slotId}|${capability}`
    const gate = checkFrequency(policy, this.store.frequency(key), now)
    if (!gate.allowed) return { allowed: false, reason: gate.reason }
    return { allowed: true }
  }

  commitSlotFrequency(slotId: string, capability: 'stt' | 'imagegen' | 'videogen' | 'tts', now = Date.now()): void {
    const key = `${slotId}|${capability}`
    const state = this.store.frequency(key) ?? { day: dayKeyOf(now), used: 0, lastSuccessAt: 0 }
    this.store.putFrequency(key, commitFrequency(state.day === dayKeyOf(now) ? state : { day: dayKeyOf(now), used: 0, lastSuccessAt: 0 }, now))
  }
}

// 上面的类用到两个纯函数，直接 import —— 避免 petCore 类型里再嵌一层
import { checkFrequency, commitFrequency, dayKeyOf } from './model.js'

// ── Config（设置卡） ───────────────────────────────────────────────────────

export { ConfigSchema as Config }
export interface Config extends CoreConfig {}

// ── apply ─────────────────────────────────────────────────────────────────



export const name = 'dsh-pet-suite'
export const inject = ['sessionController', 'workspaceController', 'workspaceRegistry', 'commands', 'agents', 'webServer', 'connection', 'sessionQuery']

export function apply(ctx: HostContext, rawConfig: unknown): void {
  const cfg = normalizeConfig(rawConfig)
  // volatile 配置快照：设置页改字段不重挂 fiber —— loader/volatile-update 时更新。
  let currentConfig = cfg
  const cfgRef = () => currentConfig
  // D104 档内对话日志（提前建：D110 门槛要按本会话已有上下文动态判定）
  const conversations = new ConversationLog()
  // D108/D110：模型上下文最小限制（按 DSH llm.resolveModelInfo 的容量 +
  // 本会话已有上下文是否与模型的 80% 压缩阈值相撞来判定，新对话一律放行）
  const modelPolicy = new ModelPolicy({
    minContextWindow: () => cfgRef().minContextWindow,
    llm: getService(ctx, 'llm') as LlmServiceLike | undefined,
    currentTokensOf: (slotId, sessionId) => conversations.estimateTokens(slotId, sessionId),
    log: (level, message) => logger?.[level]?.(message),
  })
  // 红线 7：日志不可静默丢失 —— 插件 ctx.logger 缺失时回退 console（boot.log 可见）
  const hostLogger = ctx.logger
  const logger = hostLogger ?? {
    info: (message: string, ...args: unknown[]) => console.log('[pet-suite]', message, ...args),
    warn: (message: string, ...args: unknown[]) => console.warn('[pet-suite]', message, ...args),
    error: (message: string, ...args: unknown[]) => console.error('[pet-suite]', message, ...args),
  }
  const store = new PetStore(Date.now())
  const memory = new MemoryStore()
  const slots = new SlotManager(store, {
    now: () => Date.now(),
    audit: (actor, entry, action, result, detail) =>
      store.audit(auditOf(actor, entry, action, result, detail)),
    // D64：删档级联清 L2/L3 记忆文件（内聚进 deleteSlot；命令层不再外调）
    memory: {
      clear: (slotId) => memory.clear(slotId),
    },
    // D113：删档级联清蒸馏喂料（本档对话日志）；D122：入口会话重置只摘那一个会话的行
    conversations: {
      clear: (slotId) => conversations.clear(slotId),
      pruneSession: (slotId, sessionId) => conversations.pruneSession(slotId, sessionId),
    },
    // M2.3：删档级联的 DSH 会话清理（归档 + 停回合）；失败显式日志，不阻塞删档
    archiveSession: async (sessionId) => {
      try {
        await ctx.workspaceController?.archiveSession?.({ sessionId, stopActivity: true })
        logger?.info?.(`[pet-suite] DSH 会话已归档（session=${sessionId}）`)
      } catch (error) {
        logger?.error?.(`[pet-suite] DSH 会话归档失败（session=${sessionId}）: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
    // D127：删档顺手注销该档会话文件夹在 DSH 的「工作区」登记——只摘登记、不删文件夹、
    // 不动会话文件（与 DSH 界面「删除工作区」同语义；不摘的话侧栏会一直留一个空项目）。
    // 两种情况不摘：① 同目录还有别的档在用（登记是目录级的，摘掉会连带别人）；② 登记里
    // 还有不属于本档的未归档会话（用户在 DSH 里手动建的）——留给人，只留痕。
    releaseWorkspace: async (slot, archivedSessionIds) => {
      // 结果一并进审计（note 里说的「失败见审计日志」对这条也成立；跳过也要留痕）
      const trace = (result: 'ok' | 'error', detail: string): void => {
        store.audit(auditOf('core', 'global', 'slot.workspace-release', result, detail))
      }
      const base = cfgRef().workspacePath
      const cwd = slotWorkspacePath(base, slot)
      if (!cwd) return false
      const registry = getService(ctx, 'workspaceRegistry') as WorkspaceRegistryLike | undefined
      const stillUsed = Object.values(store.get().slots)
        .some((other) => sameWorkspacePath(slotWorkspacePath(base, other), cwd))
      if (stillUsed) {
        logger?.info?.(`[pet-suite] 会话目录仍被其它档共用，保留 DSH 工作区登记（${cwd}）`)
        trace('ok', `${cwd}（其它档共用，保留）`)
        return false
      }
      // 宿主没有按目录查登记的服务 = 想摘也摘不了，显式留痕（红线 7），不静默跳过
      const canLookup = typeof registry?.resolveByPath === 'function' || typeof registry?.list === 'function'
      if (!canLookup) {
        logger?.warn?.(`[pet-suite] 宿主没有 workspaceRegistry，删档未能定位 DSH 工作区登记（${cwd}）`)
        trace('error', `${cwd}（宿主无 workspaceRegistry，未注销）`)
        return false
      }
      // 找不到登记 = 这个档从没建过会话（D117 才注册工作区），不是失败，不留痕
      const target = await findWorkspaceByPath(registry, cwd)
      if (!target) return false
      const archived = new Set([...archivedSessionIds, ...(registry?.archivedSessionIds ?? [])])
      const foreign = (target.sessionIds ?? []).filter((id) => !archived.has(id))
      if (foreign.length > 0) {
        logger?.warn?.(`[pet-suite] 工作区登记里还有 ${foreign.length} 条不属于本档的未归档会话，保留登记（${cwd}）`)
        trace('ok', `${cwd}（登记里还有 ${foreign.length} 条外来未归档会话，保留）`)
        return false
      }
      try {
        if (typeof ctx.workspaceController?.delete === 'function') {
          await ctx.workspaceController.delete({ workspaceId: target.id })
        } else if (typeof registry?.delete === 'function') {
          await registry.delete(target.id)
        } else {
          logger?.warn?.(`[pet-suite] 宿主没有工作区注销接口，删档未注销 DSH 工作区登记（${cwd}）`)
          trace('error', `${cwd}（宿主无工作区注销接口）`)
          return false
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger?.warn?.(`[pet-suite] DSH 工作区登记注销失败（${cwd}）: ${message}`)
        trace('error', `${cwd}（注销失败：${message}）`)
        return false
      }
      logger?.info?.(`[pet-suite] DSH 工作区登记已注销（${cwd}；文件夹与会话文件保留）`)
      trace('ok', `${cwd}（已注销；文件夹与会话文件保留）`)
      return true
    },
  })
  const sessions = new SessionMap(store, {
    sessionController: ctx.sessionController!,
    workspaceController: ctx.workspaceController,
    workspacePath: () => cfgRef().workspacePath,
    agentPreset: () => cfgRef().agentPreset,
    // D81：会话级模型在创建/首次解析时落（档绑定 > 链首默认）——否则第一轮
    // 走宿主部署默认路由（未配密钥 = MISSING_CREDENTIAL，用户看到「发送失败」）。
    modelDefault: () => cfgRef().chatChain[0],
    // D83：视觉入口（截图提问/看看屏幕）优先落设置页的视觉模型
    visionModel: () => cfgRef().visionModel,
    // D108：最小上下文门槛（低于门槛的候选跳过，按链序回退）
    modelPolicy,
    log: (level, message) => logger?.[level]?.(message),
    // D120：映射一落盘就绑已存活的 agent——宿主在 create() 内部就宣告了 agent，那时映射
    // 还没写；等 pre-step 再绑晚于宿主的提示词组装，新会话第一回合会没有人格 / 白名单 /
    // 回复长度规则（活宿主实测：档限 30 字，第一回合回 14054 字）。
    onMapped: (sessionId) => {
      bindLiveAgent(agents, sessionId, bindDeps())
    },
    now: () => Date.now(),
  })

  // volatile 配置：设置页改字段不重挂 fiber —— loader/volatile-update 时更新快照。
  // revision = store.version + volatileBump：store 变更与配置变更两个单调源之和，
  // agentbind 据此感知"任何影响模型/工具的变更"（单一口径，无接线遗漏）。
  let volatileBump = 0
  ctx.on('loader/volatile-update', () => {
    currentConfig = normalizeConfig(rawConfig)
    volatileBump += 1
    modelPolicy.invalidate() // D108：门槛或模型目录变了，容量缓存作废
    logger?.info?.('[pet-suite] 配置更新（volatile），volatileBump → %d', volatileBump)
  })
  ctx.on?.('llm/models-changed', () => modelPolicy.invalidate())
  const revision = (): number => store.version + volatileBump

  // 聊天流式管道（M2.2）：全局 session/event 监听 → hub 分发 → SSE 订阅；
  // agent/assistant-stream 走 agent 作用域（agentbind 内注册，全局层收不到）。
  // D60：hub 前移进 petCore 服务面 —— qq/live 子行 register 非 HTTP 收集器，
  // 与 SSE 共用同一分发与 turn/start 仲裁（ChatSink 泛型面）。
  const chat = new ChatHub()

  // D104 档内对话日志：全局 session/event 监听 → 按 sessionId 反查档 → 落档日志。
  // 蒸馏隐藏会话不在 sessionMap 里 → resolve 不到 → 天然排除，不污染档对话。
  const resolveConversationSession = (sessionId: string): { slotId: string; entry: string } | undefined => {
    for (const [key, rec] of Object.entries(store.get().sessionMap)) {
      if (rec.sessionId !== sessionId) continue
      const entry = key.slice(0, key.indexOf('|')) as EntryId
      const binding = store.binding(entry)
      return binding ? { slotId: binding.slotId, entry } : undefined
    }
    return undefined
  }

  // agent 列表句柄（distillDeps 与 agent 生命周期共用；缺失 = 绑定/蒸馏降级面见各自日志）
  const agents = ctx.agents

  // M1.5 记忆蒸馏（§10.1）：隐藏蒸馏会话 + 定时触发。enabled 出厂 false 只门控
  // 自动触发；手动 /pet 记忆 提炼 走同一个 DistillService（不受门控）。
  // D65：创建前移到 petCore 服务构造之前——distill 上服务面，QQ 通道命令
  // `/pet 记忆 提炼`（owner 私聊）经 getPetCore().distill 可达。
  const distillDeps: DistillDeps = {
    store,
    memory,
    sessionController: ctx.sessionController!,
    workspaceController: ctx.workspaceController,
    workspacePath: () => cfgRef().workspacePath,
    // D109：蒸馏隐藏会话也落档自己的文件夹
    workspacePathForSlot: (slotId) => {
      const slot = store.slot(slotId)
      return slot ? slotWorkspacePath(cfgRef().workspacePath, slot) : cfgRef().workspacePath
    },
    agentPreset: () => cfgRef().agentPreset,
    chainDefault: () => cfgRef().chatChain[0],
    modelPolicy, // D108
    config: () => cfgRef().distill,
    sessionQuery: ctx.sessionQuery as DistillDeps['sessionQuery'],
    chat,
    agents,
    log: (level, message) => {
      if (level === 'info') logger?.info?.(message)
      else if (level === 'warn') logger?.warn?.(message)
      else logger?.error?.(message)
    },
  }
  const distill = new DistillService(distillDeps)

  // R26 主动唤醒（推翻 D7）：调度与生成都在 DSH（唯一大脑）。QQ 经 qq row 的主动发送面
  // （不带 msg_id），桌宠经待取件（POST /pet/v1/proactive/claim 取走后气泡 + 朗读）。
  // proactive.enabled 出厂 false，只门控自动触发；手动「立即唤醒」不受它门控。
  // 桌宠在线 = 90 秒内有任意桌宠客户端请求过（桌宠的取件轮询本身就是心跳：没开任何
  // 桌宠对话时 60 秒一次，开了 5 秒一次——比 pet row 的 presence TTL 宽一点，防临界抖动）。
  const proactive = new ProactiveService({
    store,
    sessions,
    sessionController: ctx.sessionController!,
    chat,
    conversations,
    config: () => cfgRef().proactive,
    qq: (): ProactiveChannel | undefined => {
      const qq = getQqService()
      return qq && {
        acquire: (entry) => qq.proactiveAcquire(entry),
        release: (entry) => qq.proactiveRelease(entry),
        capability: (entry) => qq.proactiveCapability(entry),
        deliver: (entry, text) => qq.sendProactive(entry, text),
      }
    },
    petOnline: () => service.clients(PET_PRESENCE_TTL_SEC).length > 0,
    // 与发消息同口径落模型（D151 modelForPrompt）：纯文本 → 聊天模型（档绑定 > 链首）；
    // 视觉入口返回 undefined = 不动那条会话自己的视觉模型。
    chatModelOf: (entry) => {
      const cfg = cfgRef()
      const resolved = resolveEntry(entry as EntryId, store.get())
      return modelForPrompt({
        entry: entry as EntryId,
        hasImages: false,
        visionModel: cfg.visionModel,
        slotChatModel: resolved.ok ? resolved.slot.chatModel : undefined,
        chainDefault: cfg.chatChain[0],
      })
    },
    log: (level, message) => {
      if (level === 'info') logger?.info?.(message)
      else if (level === 'warn') logger?.warn?.(message)
      else logger?.error?.(message)
    },
    audit: (actor, entry, action, result, detail) => store.audit(auditOf(actor, entry, action, result, detail)),
  })

  // petCore 服务提供（同进程模块单例：coreregistry；子行经 getPetCore() 读取，
  // 缺 core = 显式报错拒绝挂载，D8。升级 cordis Service 语义待宿主包解析实证。）
  const service = new PetCoreServiceImpl(store, chat, memory, slots, sessions, cfgRef, revision, distill, conversations, proactive)
  setPetCore(service)

  // D74：TTS 服务随 core 常驻（tts row 退役）——installTts 自带 volatile bump 与
  // effect 卸载；cfgRef 的 ttsChain 即唯一配置面（设置页三处编辑面同写它）。
  installTts(service, ctx, cfgRef)

  // 设置面声明：本行有自定义页面（设置 → 鲸鱼娘），不要让宿主再自动生成一份
  // （D44；autoGenerate 本版本客户端不消费，仅语义声明，与官方插件同款写法）。
  ctx.inject?.(['settings'], (child: HostContext) => {
    child.effect?.(() => child.settings?.configure?.({ auto: false }, ctx.fiber), 'dsh-pet-suite: settings page')
  })

  // agent 生命周期：pet 会话的 agent 创建即绑定（persona/模型/工具）
  const bindDeps = (): AgentBindDeps => ({
    store,
    revision,
    toolWhitelist: () => cfgRef().toolWhitelist,
    chainDefault: () => cfgRef().chatChain[0],
    // D83：视觉入口（pet-shot / pet-screen）优先用设置页的视觉模型
    visionModel: () => cfgRef().visionModel,
    modelPolicy, // D108
    // §9.4 通道旋钮默认矩阵（D62）：agentbind 按入口解析（scope 覆盖存 store.knobs）
    channelDefaults: () => cfgRef().channelDefaults,
    // M1.5 记忆注入面（§10.1）：persona 区【记忆】段
    memoryOf: () => memory,
    // D66/D105 直播弹幕窗口（§13 跨会话上下文）：persona 区【弹幕】段（D105 起档级门控，
    // 见 agentbind）；B 站与抖音两个直播组件同时启用时合并注入（空串跳过）。
    liveWindowOf: () => [getLiveService()?.danmakuWindow(), getDouyinLiveService()?.danmakuWindow()]
      .map((text) => String(text ?? '').trim()).filter(Boolean).join('\n'),
    // D102/D105 礼物共享窗：与弹幕窗同注入门控（B 站 + 抖音合并）。
    giftWindowOf: () => [getLiveService()?.giftWindow(), getDouyinLiveService()?.giftWindow()]
      .map((text) => String(text ?? '').trim()).filter(Boolean).join('\n'),
    // D104 档内对话日志：同档所有会话共享的持久对话（persona【本档对话】段）
    conversationLogOf: () => conversations,
    conversationWindow: () => cfgRef().conversationWindow,
    log: (level, message) => {
      if (level === 'info') logger?.info?.(message)
      else if (level === 'warn') logger?.warn?.(message)
      else logger?.error?.(message)
    },
  })
  const bindIfPetSession = (agent: PetAgentLike): void => {
    const sessionId = String(agent.session?.id ?? agent.id)
    const entry = entryOfSessionFromStore(sessionId, store)
    if (!entry) return
    logger?.info?.(`[pet-suite] agent/created 命中 pet 会话（entry=${entry} session=${sessionId}），开始绑定`)
    bindAgent(agent, bindDeps())
  }
  const disposers: Array<() => void> = []
  if (agents) {
    for (const agent of agents.list()) bindIfPetSession(agent)
    disposers.push(
      // D120：agent/created 在 agent 作用域发射（dsh-agent announce：ctx.serial(entry.carrier, …)），
      // 监听按作用域过滤；同类的 agent/assistant-stream 实测不带 global 收不到（DEVELOPMENT §9 #33）。
      // 这里显式 global，不赌可见性。
      // 老会话的 agent 是消息到达时才创建的：这里绑上了，重启后的第一回合才带人格与规则。
      // 新建会话的 agent 在 create() 内部就宣告了（映射还没写）——那条路由 SessionMap.onMapped 负责。
      ctx.on<{ agent: PetAgentLike }>('agent/created', (payload) => {
        bindIfPetSession(payload.agent)
      }, { global: true }) as unknown as () => void,
    )
    // pre-step：未绑定补绑 + revision 变化重应用（切换下一轮生效，§9.2 硬规则 3）
    disposers.push(
      ctx.on('agent/pre-step', async (payload: { agent: PetAgentLike }, next?: () => Promise<unknown>) => {
        onPreStep(payload.agent, bindDeps())
        return next ? next() : undefined
      }) as unknown as () => void,
    )
  } else {
    logger?.warn?.('[pet-suite] agents 服务缺失：persona/模型/工具绑定未挂载（petCore 数据面仍可用）')
  }

  const distillTick = (): void => {
    void autoDueSlots(distillDeps, Date.now())
      .then((due) => {
        for (const slotId of due) {
          if (isDistillRunning(slotId)) continue
          void distill.runSlot(slotId).then((outcome) => {
            // 'empty' 是日窗尚无新内容的常态（enabled 全天 tick），只有真实失败才显式日志
            if (!outcome.ok && outcome.code !== 'busy' && outcome.code !== 'empty') {
              logger?.warn?.(`[pet-suite] 自动蒸馏未完成（slot=${slotId}）：${outcome.message}`)
            }
          })
        }
      })
      .catch((error) => logger?.error?.(`[pet-suite] 蒸馏 tick 失败：${error instanceof Error ? error.message : String(error)}`))
  }
  // 周期 tick：setInterval + unref + effect 清理（localstt 下载任务同款纪律）。
  // 不用 ctx.interval —— 它内部读 cordis timer 服务，要求 inject 'timer'
  //（0.2.2-rc.5 实测：不声明 = boot 抛 "cannot get property timer without inject"）。
  const distillTimer = setInterval(distillTick, DISTILL_TICK_MS)
  distillTimer.unref?.()
  disposers.push(() => clearInterval(distillTimer))

  // R26 主动唤醒 tick（同上纪律）：到期判定全在内存里，到期才起回合。
  const proactiveTick = (): void => {
    void proactive.tick()
      .catch((error) => logger?.error?.(`[pet-suite] 主动唤醒 tick 失败：${error instanceof Error ? error.message : String(error)}`))
  }
  const proactiveTimer = setInterval(proactiveTick, PROACTIVE_TICK_MS)
  proactiveTimer.unref?.()
  disposers.push(() => clearInterval(proactiveTimer))
  // 会话事件 → 记「上次有人说话」+ 主人回话后清未回复数（指令行自己不算）
  disposers.push(bindProactive(ctx, proactive, (m) => logger?.warn?.(m)))

  // 管理员命令（直播间不注册任何命令 —— 红线 3，本文件不区分：命令挂在 Web/桌宠
  // 可达的 agent 上，直播档的会话里命令同样可用，但直播入口的消息不解析指令由
  // live row 闸门负责，M6 落地）
  const clientEntryOf = (clientId: string): EntryId | undefined => {
    // client_id → 入口约定（D14：每客户端 token 分发时登记）；M1 用直传 entry 优先
    return /^pet-/.test(clientId) ? (clientId as EntryId) : undefined
  }
  disposers.push(
    registerCommands(ctx, {
      store,
      slots,
      memory,
      revision,
      toolWhitelist: () => cfgRef().toolWhitelist,
      channelDefaults: () => cfgRef().channelDefaults,
      entryOfSession: (sessionId) => entryOfSessionFromStore(sessionId, store),
      // M1.5：手动蒸馏（/pet 记忆 提炼）走同一 DistillService
      distill,
      // D104：/pet 记忆 对话 <关键词> 回查本档对话日志
      conversations,
      // R26：/pet 主动唤醒 开|关|立即|状态
      proactive,
    }) as unknown as () => void,
  )

  // 聊天流式管道（M2.2）：全局事件监听 → hub 分发 → SSE 订阅
  disposers.push(bindChatListeners(ctx, chat, (m) => logger?.info?.(m)) as unknown as () => void)

  // D104 档内对话日志写入（conversationWindow 配置只门控注入，日志始终落盘）
  disposers.push(bindConversationLog(ctx, {
    log: conversations,
    resolve: resolveConversationSession,
    enabled: () => true,
    logWarn: (m) => logger?.warn?.(m),
    // R26：主动唤醒的指令行不是主人的话——不落档内日志（她的回复照常落）
    skip: (event) => isProactiveEvent(event),
  }) as unknown as () => void)

  // /pet/v1 API
  disposers.push(
    registerApi(ctx, {
      store,
      memory,
      sessions,
      slots,
      chat,
      config: cfgRef,
      revision,
      clientEntry: clientEntryOf,
      // M3.3 /voice：D22 stt 频次闸门按入口所属档计（识别成功才 commit，失败不计次）
      sttGate: (slotId) => service.checkSlotFrequency(slotId, 'stt'),
      sttCommit: (slotId) => service.commitSlotFrequency(slotId, 'stt'),
      // D44 桌宠在线状态
      touchClient: (id, version) => service.touchClient(id, version),
      // D46 本地识别模型下载等后台任务日志（红线 7）
      log: (message) => logger?.warn?.(message),
      // R26：overview 对话清单 / 管理 op / 桌宠取件
      proactive,
    }) as unknown as () => void,
  )

  // 会话创建事件 → 给新建的 (入口,档) 会话打标题 + 触发绑定
  // （session/created 由 sessions.resolve 创建路径间接触发 agent/created，标题在 resolve 时打）

  ctx.effect(() => {
    return () => {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          /* 卸载尽力而为 */
        }
      }
      disposeAllBindings()
    }
  }, 'dsh-pet-suite: lifecycle')

  // D46：本地识别模型默认安装（后台），但**不进链**——链序由用户在 sttChain 里排。
  autoInstallModel((message) => logger?.info?.(message))

  logger?.info?.(
    `[pet-suite] core row 就绪（revision=${revision()}，档=${Object.keys(store.get().slots).length}，卡=${Object.keys(store.get().cards).length}，入口绑定=${Object.keys(store.get().bindings).length}）`,
  )
  void entryLabel
}
