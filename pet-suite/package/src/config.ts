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

export interface SttRingBinding {
  /** 形态 id（§11.3）：'openai-chat-audio' | 'whisper-transcriptions' | 'dashscope-multimodal'。 */
  id: string
  baseUrl: string
  apiKey: string
  /** 凭据走宿主环境变量（DSH 凭据层）：apiKey 为空时生效。 */
  apiKeyEnv: string
  model: string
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
  /** D20：STT 供应商链（有序，不随档）。M3.3 接实现：openai-chat-audio 主形态
   *  （MiMo ASR 首发，§17-24 活测待余额）；duet realtime_v2 已实测否决（§17-23：
   *  无用户转写下行）。2026-11-24 增 dashscope-multimodal（Qwen-Audio-3.1-ASR，
   *  千问AI平台；§17-30 活测待 key）。apiKey 是凭据，明文存插件配置（与
   *  chatChain 同信任边界）。 */
  sttChain: SttRingBinding[]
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
  sttChain: z
    .array(
      z.object({
        id: z.string(),
        baseUrl: z.string().default(''),
        apiKey: z.string().default(''),
        apiKeyEnv: z.string().default(''),
        model: z.string().default(''),
      }),
    )
    .default([]),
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
    // sttChain：M3.3 新形状 = 环对象；M1 占位遗留的字符串环当未配置处理（无环参数不可用）
    sttChain: Array.isArray(cfg.sttChain)
      ? cfg.sttChain
          .filter(
            (r): r is SttRingBinding =>
              r != null && typeof r === 'object' && typeof (r as SttRingBinding).id === 'string',
          )
          .map((r) => ({
            id: r.id,
            baseUrl: typeof r.baseUrl === 'string' ? r.baseUrl : '',
            apiKey: typeof r.apiKey === 'string' ? r.apiKey : '',
            apiKeyEnv: typeof r.apiKeyEnv === 'string' ? r.apiKeyEnv : '',
            model: typeof r.model === 'string' ? r.model : '',
          }))
      : [],
    channelDefaults:
      cfg.channelDefaults && typeof cfg.channelDefaults === 'object' ? (cfg.channelDefaults as Record<string, ChannelKnobs>) : {},
    localToken: typeof cfg.localToken === 'string' ? cfg.localToken : '',
  }
}
