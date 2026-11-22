/**
 * core row 配置（设置卡，§4 / §9.1 / D20 三链）。schemastery 是真依赖（npm 公开包，
 * prime-memory 同款用法）—— 导出的 Config = 设置页表单 + 运行时校验。
 *
 * 注意：入口绑定/档配置不进 config —— 绑定唯一真源是 store（pet-data.json），
 * 由 /档位 命令与 api 管理；config 重复一份必然打架（单一写入点纪律）。
 */

import z from '@deepseek-ai/schemastery'
import type { ModelBinding } from './model.js'

export const REASONING_EFFORTS = ['default', 'low', 'medium', 'high'] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

export interface ChannelKnobs {
  search: 'off' | 'auto' | 'always'
  reasoning: ReasoningEffort
}

export interface CoreConfig {
  /** §9.1：workspace 路径 —— 会话归属 + 沙箱读写边界。空 = 拒绝建会话（显式报错）。 */
  workspacePath: string
  /** §9.1：agent preset 名（能力面）；空 = 部署默认 preset。 */
  agentPreset: string
  /** 红线 5：工具白名单，出厂只有 memory/attachment/todo。 */
  toolWhitelist: string[]
  /** D20：聊天 provider 链（有序，链首 = 默认）。元素 = {provider, model}。 */
  chatChain: ModelBinding[]
  /** D20：STT 供应商链（有序，不随档）。M1 为数据占位，M3 接实现。 */
  sttChain: string[]
  /** §9.4 通道 × 场景默认矩阵（M1 数据面，M5 消费）。 */
  channelDefaults: Record<string, ChannelKnobs>
  /** D14：/pet/v1 管理级 token。空 = 同机开发开放；跨机/组网场景必须配（D14 硬基线）。 */
  localToken: string
}

export const ConfigSchema = z.object({
  workspacePath: z.string().default(''),
  agentPreset: z.string().default(''),
  toolWhitelist: z.array(z.string()).default(['memory', 'attachment', 'todo']),
  chatChain: z
    .array(
      z.object({
        provider: z.string(),
        model: z.string(),
        reasoningEffort: z.union(REASONING_EFFORTS).default('default'),
      }),
    )
    .default([]),
  sttChain: z.array(z.string()).default([]),
  channelDefaults: z.object({
    pet: z.object({ search: z.union(['off', 'auto', 'always']).default('auto'), reasoning: z.union(REASONING_EFFORTS).default('default') }),
    web: z.object({ search: z.union(['off', 'auto', 'always']).default('auto'), reasoning: z.union(REASONING_EFFORTS).default('default') }),
    'qq-official': z.object({ search: z.union(['off', 'auto', 'always']).default('off'), reasoning: z.union(REASONING_EFFORTS).default('low') }),
    'qq-onebot': z.object({ search: z.union(['off', 'auto', 'always']).default('off'), reasoning: z.union(REASONING_EFFORTS).default('low') }),
    live: z.object({ search: z.union(['off', 'auto', 'always']).default('off'), reasoning: z.union(REASONING_EFFORTS).default('low') }),
  }),
  localToken: z.string().default(''),
})

/** 防御归一（无 schemastery 校验路径时的兜底；测试注入用）。 */
export function normalizeConfig(raw: unknown): CoreConfig {
  const cfg = raw && typeof raw === 'object' ? (raw as Partial<CoreConfig>) : {}
  return {
    workspacePath: typeof cfg.workspacePath === 'string' ? cfg.workspacePath : '',
    agentPreset: typeof cfg.agentPreset === 'string' ? cfg.agentPreset : '',
    toolWhitelist: Array.isArray(cfg.toolWhitelist) ? cfg.toolWhitelist.map(String) : ['memory', 'attachment', 'todo'],
    chatChain: Array.isArray(cfg.chatChain)
      ? cfg.chatChain
          .filter((c) => c && typeof c === 'object' && typeof c.provider === 'string' && typeof c.model === 'string')
          .map((c) => ({ provider: c.provider, model: c.model, ...(c.reasoningEffort ? { reasoningEffort: c.reasoningEffort } : {}) }))
      : [],
    sttChain: Array.isArray(cfg.sttChain) ? cfg.sttChain.map(String) : [],
    channelDefaults:
      cfg.channelDefaults && typeof cfg.channelDefaults === 'object' ? (cfg.channelDefaults as Record<string, ChannelKnobs>) : {},
    localToken: typeof cfg.localToken === 'string' ? cfg.localToken : '',
  }
}
