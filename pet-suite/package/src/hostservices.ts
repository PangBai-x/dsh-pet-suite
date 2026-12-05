/**
 * DSH 宿主服务的结构化类型（最小面）：只声明 core row 实际触碰的成员。
 * 全部为 structural typing —— 不 import 任何 @deepseek-ai/* 运行时包；
 * 签名逐条对照 0.2.2-rc.5 官方 docs（subsystems/*.zh.md）与同版本插件
 * （dsh-duet / @dsh-pet/bridge / dsh-prime-memory）的实测用法。
 */

import type { Context } from './cordis.js'
import type { FileAttachmentRefLike, ImageAttachmentRefLike } from './model.js'

// ── 附件存储（M3.1 探针实证：saveImage/saveFile 精确签名，事实 38） ────────────

export interface AttachmentsServiceLike {
  saveImage?(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<ImageAttachmentRefLike>
  saveFile?(input: { data: Uint8Array; name?: string }): Promise<FileAttachmentRefLike>
}

// ── 会话/工作区（duet 实测：create({workspaceId}) / rename / prompt / cancel） ──

export interface WorkspaceControllerLike {
  create(request: { path: string }): Promise<{ workspace?: { workspaceId?: string } }>
  /** M2.3：删档级联的 DSH 会话清理（归档即失效；stopActivity 先停回合/子任务）。 */
  archiveSession?(request: { sessionId: string; stopActivity?: boolean }): Promise<unknown>
}

export interface SessionControllerLike {
  create(request: { workspaceId?: string; cwd?: string; agentPreset?: string }): Promise<{ sessionId: string }>
  rename(request: { sessionId: string; title: string }): Promise<{ title?: string }>
  /** D81：会话级模型选择（宿主 `session/selectModel`）——创建后立即落，第一轮
   *  就用档/链首模型。与 agent.model.select 不同：后者要到下一轮才生效。 */
  selectModel?(request: {
    sessionId: string
    provider: string
    model: string
    reasoningEffort?: string
  }): Promise<unknown>
  resolveAgent?(request: { sessionId: string }): Promise<unknown>
  /** 入队一条用户消息（duet 实测形状）：requestId 持久化在 inbox 输入上，
   *  以 source.rpcId 出现在 user/message 事件；返回入队回执（非回合结果）。
   *  M3.1：content 放宽为 llm ContentBlockMap 的 user 可用子集（text/image/file
   *  块——image/file 带 attachment ref，事实 38；只有 user 消息可带图）。 */
  prompt?(
    request: {
      requestId: string
      sessionId: string
      mode: 'queue' | 'steer'
      content: readonly { type: string; text?: string; attachment?: unknown }[]
    },
    signal?: AbortSignal,
  ): Promise<unknown>
  cancel?(request: { sessionId: string }): unknown
  list?(request: Record<string, never>, signal?: AbortSignal): Promise<{ items?: unknown[] }>
}

// ── 命令（docs subsystems/commands.zh.md） ─────────────────────────────────

export interface CommandInvocationLike {
  commandId: string
  agent: PetAgentLike
  rawInput: string
  attachments: readonly unknown[]
  signal: AbortSignal
}

export type CommandResultLike =
  | { kind: 'success'; text?: string; sourceEventSeq?: number }
  | { kind: 'error'; text: string }

export interface CommandDefinitionLike {
  definitionId?: string
  name: string
  description: string
  input?: { hint: string; attachments?: boolean }
  recordInput?: boolean
  handler: (invocation: CommandInvocationLike) => CommandResultLike | Promise<CommandResultLike>
}

export interface CommandsServiceLike {
  register(definition: CommandDefinitionLike): () => void
}

// ── Agent（docs subsystems/core.zh.md 的 Agent / Model / systemPrompt） ─────

export interface ModelSelectionLike {
  provider: string
  model: string
  reasoningEffort?: 'default' | 'low' | 'medium' | 'high'
}

export interface ModelHandleLike {
  current?(): ModelSelectionLike | undefined
  select(selection: ModelSelectionLike): void
}

export interface PetAgentLike {
  id: string
  session?: { id: string; cwd?: string }
  model: ModelHandleLike
  status: 'idle' | 'running'
  ctx: Context
  /** 排队 model-facing 注入（docs：queue model-facing context for the next pre-step）。 */
  inject(message: { id: string; role: 'user'; content: unknown; source?: unknown }): void
}

export interface AgentsServiceLike {
  list(): PetAgentLike[]
}

// ── systemPrompt（prime-memory 实测：agent.ctx.systemPrompt.context({...})） ──

export interface SystemPromptServiceLike {
  context(section: {
    name: string
    order: number
    interpolate: boolean
    text: () => string
  }): () => void
}

// ── tools（docs subsystems/tools.zh.md：restrict + register(when)） ─────────

export interface ToolsServiceLike {
  restrict(filter: { allow?: readonly string[]; deny?: readonly string[] }): () => void
  /** 当前可见工具定义（无参 = 全局视图；agentbind 与白名单取交集用）。 */
  definitions?(scope?: unknown): readonly unknown[]
}

// ── 会话/事件与 webServer（M0 已实证 webServer.register） ───────────────────

export interface WebServerLike {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void | Promise<void>
  }): () => void
  getOrigin(): string
}

/** connection 服务（M3.4 浏览器鉴权）：`requestRejection` 返回 401/403 = 拒绝，
 *  undefined = 浏览器会话已认证（dsh-host-open-in-app 同款用法，Host/Origin 栅栏
 *  + 登录 cookie 一处收口）。 */
export interface ConnectionLike {
  requestRejection?(request: { readonly headers: import('node:http').IncomingHttpHeaders }): 401 | 403 | undefined
}

// ── llm（D49 聊天模型目录：设置页只选供应商/模型，不配地址与密钥） ──────────

export interface LlmProviderInfoLike {
  /** provider 路由键（agent.model.select 的 provider）。 */
  id: string
  /** 人读名（下拉标签）。 */
  name?: string
}

export interface LlmModelInfoLike {
  id: string
  name?: string
  description?: string
}

/** 宿主 llm 服务的只读面（ctx.get('llm') 宽容读取，不进 inject——缺它不拒绝挂载）。 */
export interface LlmServiceLike {
  listProviders(): readonly LlmProviderInfoLike[]
  /** 可能触网（适配器的模型发现）；调用方必须加超时并降级。 */
  listModels(provider: string): Promise<readonly LlmModelInfoLike[]>
  /** D108：精确路由的元数据（含配置的 contextWindow）；缺失 = 无法判定。 */
  resolveModelInfo?(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<{ context?: { contextWindow?: number } }>
}

/** cordis Context 的最小面（运行时服务全部经 ctx.get 宽容读取或 inject）。 */
export interface HostContext extends Context {
  sessionController?: SessionControllerLike
  workspaceController?: WorkspaceControllerLike
  commands?: CommandsServiceLike
  agents?: AgentsServiceLike
  webServer?: WebServerLike
  connection?: ConnectionLike
  sessionQuery?: unknown
  attachments?: AttachmentsServiceLike
  /** cordis 注入子上下文（D44：settings.configure 声明自定义设置页）。 */
  inject?(deps: readonly string[], fn: (child: HostContext) => void): unknown
  fiber?: unknown
  settings?: { configure?(options: { auto: boolean }, fiber?: unknown): void }
  /** Loader 入口树（只读）：设置页组件状态用；不可用时 undefined。 */
  loader?: { entries?(): readonly { options?: { id?: string; name?: string; disabled?: boolean | null } }[] }
}

/** 宽容服务读取：缺失返回 undefined（prime-memory 同款；强依赖才进 inject）。 */
export function getService(ctx: HostContext, name: string): unknown {
  try {
    return ctx.get(name)
  } catch {
    return undefined
  }
}
