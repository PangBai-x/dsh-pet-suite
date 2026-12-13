/**
 * core row 配置（设置卡，§4 / §9.1 / D20 三链）。schemastery 是真依赖（npm 公开包，
 * prime-memory 同款用法）—— 导出的 Config = 设置页表单 + 运行时校验。
 *
 * 注意：入口绑定/档配置不进 config —— 绑定唯一真源是 store（pet-data.json），
 * 由 /档位 命令与 api 管理；config 重复一份必然打架（单一写入点纪律）。
 */

import z from '@deepseek-ai/schemastery'
import type { ModelBinding } from './model.js'
import { canonicalSttProtocol } from './stt.js'
import type { DistillConfig } from './distill.js'
import { DEFAULT_PROACTIVE_PROMPT, normalizeProactiveConfig, type ProactiveConfig } from './proactive.js'
import { TTS_FORM_HINT, normalizeTtsConfig, type TtsRingConfig } from './tts.js'

export const REASONING_EFFORTS = ['default', 'low', 'medium', 'high'] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

export interface ChannelKnobs {
  search: 'off' | 'auto' | 'always'
  reasoning: ReasoningEffort
}

export interface SttRingBinding {
  /** 协议 id（§11.3）：funasr-local（本地，链首首选）| openai-chat |
   *  dashscope-multimodal | whisper-transcriptions；旧 openai-chat-audio 归一化为 openai-chat。 */
  id: string
  /** D130：供应商名字（界面显示；空 = 用协议/序号）。 */
  name?: string
  /** API 地址（Base URL，不含协议路径）；适配器按 id 追加对应 endpoint。本地环忽略。 */
  baseUrl: string
  apiKey: string
  /** 凭据走宿主环境变量（DSH 凭据层）：apiKey 为空时生效。 */
  apiKeyEnv: string
  model: string
  /** 仅本地环（funasr-local）：识别语言 zh/en/ja/ko/yue，空 = 自动。 */
  language?: string
}

export interface CoreConfig {
  /** §9.1：workspace 路径 —— 会话归属 + 沙箱读写边界。空 = 拒绝建会话（显式报错）。 */
  workspacePath: string
  /** §9.1：agent preset 名（能力面）；空 = 部署默认 preset。 */
  agentPreset: string
  /** 红线 5：工具白名单，出厂只有 memory/attachment/todo。 */
  toolWhitelist: string[]
  /** D20：聊天 provider 链（有序，链首 = 默认）。元素 = {provider, model}。
   *  D49（2026-11-26）：环级不再设推理等级——推理等级按通道配（channelDefaults），
   *  地址/协议/密钥归 DSH「设置 → 模型」。 */
  chatChain: ModelBinding[]
  /** D83：视觉模型（截图提问 / 看看屏幕 / 主动识屏）。从 DSH llm 目录选
   *  provider + model；空/缺省 = 视觉入口跟随聊天链（档绑定 > 链首）。
   *  地址/协议/密钥仍在 DSH 设置 → 模型（D49 同口径）。 */
  visionModel?: ModelBinding
  /** D20：STT 供应商链（有序，不随档）。2026-11-25 起协议与地址全部可配：
   *  openai-chat / qwen-chat / dashscope-multimodal / whisper-transcriptions；
   *  apiKey 是凭据，明文存插件配置（与 chatChain 同信任边界）。 */
  sttChain: SttRingBinding[]
  /** §9.4 通道 × 场景默认矩阵（M1 数据面，M5 消费）。D129：QQ 两种传输共用 qq 一个键；
   *  qq-official / qq-onebot 仅作存量配置兼容读取，代码不再写入。 */
  channelDefaults: Record<string, ChannelKnobs>
  /** M1.5 记忆蒸馏（§10.1）：enabled 出厂 false（自动触发烧模型额度，用户裁定）；
   *  手动 /pet 记忆 提炼 不受门控。 */
  distill: DistillConfig
  /** R26 主动唤醒：按对话勾选，到期在该对话的真实会话里主动说一句（enabled 出厂 false——
   *  每次主动是一次模型调用 + 一条真的发出去的消息）。哪些对话开在 store（设置页清单勾选）。 */
  proactive: ProactiveConfig
  /** D74：TTS 供应商链（自 tts row 归并——服务随 core 常驻，组件清单不再出现）。
   *  环形状与 tts.ts TtsRingConfig 同源（id/channelId/baseUrl/apiKey/apiKeyEnv/model/voice/speed）。 */
  ttsChain: TtsRingConfig[]
  /** D179：Edge TTS 只作为最低优先级兜底开关，不参与供应商排序；默认开。 */
  edgeTtsFallback: boolean
  /** D104：档内对话日志注入条数（persona【本档对话】段，0 = 不注入）。日志仍完整落盘可查。 */
  conversationWindow: number
  /** D108/D110：模型上下文最小限制（token，0 = 不启用）。低于此值的模型只在
   *  当前会话上下文已达其 80% 压缩阈值时跳过；新/短对话放行。 */
  minContextWindow: number
  /** @deprecated D143：称呼已移到档级 `slot.ownerTitle`（各档独立）。本字段仅保留兼容
   *  存量配置读取，不再注入 persona；设置页也不再展示。 */
  ownerTitle: string
  /** D14：/pet/v1 管理级 token。空 = 同机开发开放；跨机/组网场景必须配（D14 硬基线）。 */
  localToken: string
}

export const ConfigSchema = z.object({
  // 全部字段 volatile（2026-11-25）：DSH 设置面只把 volatile 字段暴露成可写表单
  // （dsh-settings volatileForm），也是 Plugins 行配置页拿到 `form` 的前提；
  // 改字段走 loader/volatile-update 热更新，不重挂 fiber（core.ts 已有监听）。
  workspacePath: z.string().default('').volatile(),
  agentPreset: z.string().default('').volatile(),
  toolWhitelist: z.array(z.string()).default(['memory', 'attachment', 'todo']).volatile(),
  chatChain: z
    .array(
      // D49：只留 provider + model（推理等级归 channelDefaults，见下）
      z.object({
        provider: z.string(),
        model: z.string(),
        // D130：给「供应商 1/2」起名字，档卡绑定下拉显示这个名字。
        name: z.string().default(''),
      }),
    )
    .default([])
    .volatile(),
  // D83：视觉模型（空 provider/model = 跟随聊天链）。与 chatChain 同为 volatile，
  // 保存即热更新；桌面识图系统跟随这一份（桌宠设置不再提供视觉模型配置）。
  visionModel: z
    .object({
      provider: z.string().default('').description('视觉模型供应商（DSH 设置 → 模型 里已配的那些）'),
      model: z.string().default('').description('视觉模型 id；留空 = 跟随聊天链'),
      name: z.string().default('').description('这个视觉供应商的名字（界面显示）'),
    })
    .default({ provider: '', model: '' })
    .volatile(),
  sttChain: z
    .array(
      z.object({
        id: z
          .string()
          .default('openai-chat')
          .description('识别协议：funasr-local（本地 FunASR，链首首选）/ openai-chat / dashscope-multimodal / whisper-transcriptions'),
        name: z.string().default('').description('供应商名字（界面显示；空 = 用协议/序号）'),
        baseUrl: z.string().default('').description('API 地址（Base URL，不含 /chat/completions 等协议路径）'),
        apiKey: z.string().default('').description('API Key（明文；本地 funasr-local 环不需要）'),
        apiKeyEnv: z.string().default('').description('凭据名（兼容字段，界面已不提供；明文 Key 为空时兜底读环境变量 / .credentials.yaml）'),
        model: z.string().default('').description('模型 id（如 mimo-v2.5-asr / qwen-audio-3.0-asr-flash；funasr-local 环忽略）'),
        language: z
          .string()
          .default('')
          .description('仅本地环：识别语言 zh / en / ja / ko / yue，空 = 自动'),

      }),
    )
    .default([])
    .volatile(),
  channelDefaults: z
    .object({
      pet: z.object({ search: z.union(['off', 'auto', 'always']).default('auto'), reasoning: z.union(REASONING_EFFORTS).default('default') }),
      web: z.object({ search: z.union(['off', 'auto', 'always']).default('auto'), reasoning: z.union(REASONING_EFFORTS).default('default') }),
      // D129：新写入只落 qq 一个键；老键保留读取兼容，但不能给 qq 造默认值，
      // 否则存量 qq-official / qq-onebot 配置会被界面对齐成出厂值（实际运行仍读老键）。
      qq: z.object({ search: z.union(['off', 'auto', 'always']).default('auto'), reasoning: z.union(REASONING_EFFORTS).default('default') }).required(false),
      'qq-official': z.object({ search: z.union(['off', 'auto', 'always']).default('off'), reasoning: z.union(REASONING_EFFORTS).default('low') }).required(false),
      'qq-onebot': z.object({ search: z.union(['off', 'auto', 'always']).default('off'), reasoning: z.union(REASONING_EFFORTS).default('low') }).required(false),
      live: z.object({ search: z.union(['off', 'auto', 'always']).default('off'), reasoning: z.union(REASONING_EFFORTS).default('low') }),
    })
    .volatile(),
  distill: z
    .object({
      enabled: z.boolean().default(false).description('自动蒸馏总开关（每日 04:00 / 攒够 40 条触发；每次蒸馏是一次模型调用）'),
      dailyAt: z.string().default('04:00').description('每日触发时刻（本地时区 HH:MM）'),
      everyMessages: z.number().default(40).description('增量条数兜底：owner 新消息攒够即提前蒸馏'),
      // D101：蒸馏专用模型（空 = 跟随聊天链首）。地址/密钥仍在 DSH 设置 → 模型
      model: z
        .object({
          provider: z.string().default('').description('蒸馏模型供应商（DSH 设置→模型 里已配的那些）；留空 = 跟随聊天链'),
          model: z.string().default('').description('蒸馏模型 id；留空 = 跟随聊天链'),
        })
        .default({ provider: '', model: '' }),
    })
    .volatile(),
  // R26 主动唤醒（推翻 D7）：总开关出厂关；哪些对话开在设置页「主动唤醒」的清单里逐个勾。
  proactive: z
    .object({
      enabled: z.boolean().default(false).description('主动唤醒总开关（出厂关；每次主动唤醒是一次模型调用）'),
      minIntervalMin: z.number().default(60).description('距上次对话多久之后才可能主动（分钟，下限）'),
      maxIntervalMin: z.number().default(360).description('距上次对话多久之后才可能主动（分钟，上限）'),
      quietStart: z.string().default('23:00').description('免打扰起始时刻（本地时区 HH:MM）'),
      quietEnd: z.string().default('08:00').description('免打扰结束时刻（本地时区 HH:MM；可跨夜）'),
      maxUnanswered: z.number().default(3).description('连续主动却没人回的上限（到了就停，有人说话后清零）'),
      dailyLimit: z.number().default(5).description('每个对话每天最多主动几次'),
      prompt: z.string().default(DEFAULT_PROACTIVE_PROMPT).description('唤醒指令模板（占位符：{{current_time}} {{idle}} {{unanswered}} {{entry}} {{slot}}）'),
    })
    .volatile(),
  // D104：档内对话日志注入条数（0 = 不注入；日志始终落盘）
  conversationWindow: z.number().default(100).volatile(),
  // D108/D110：模型上下文最小限制（token；0 = 关闭；如 400000）
  minContextWindow: z.number().default(0).volatile(),
  // D138/D141：称呼只是口吻偏好（进 persona 的【称呼】段），不影响身份/信任/记忆归属。
  // D141：留空 = 不注入称呼段，怎么称呼完全交给角色卡（留白而非回退「主人」）。
  ownerTitle: z.string().default('').description('D143 起停用：称呼已移到档级 slot.ownerTitle；保留仅为兼容存量配置').volatile(),
  localToken: z.string().default('').volatile(),
  ttsChain: z
    .array(
      // D74：TTS 供应商链（自 tts row 归并进 core config；环形状与 TtsRingConfig 同源）
      z.object({
        id: z.string().default('openai-speech').description(`合成协议：${TTS_FORM_HINT}`),
        channelId: z.string().default('').description('渠道 id（档级 TTS 绑定引用；多环时建议显式命名，如 mimo-main）'),
        baseUrl: z.string().default('').description('API 地址（Base URL，不含 /audio/speech 或 /chat/completions）'),
        apiKey: z.string().default('').description('API Key（明文存插件配置；Edge 环不需要）'),
        apiKeyEnv: z.string().default('').description('凭据名（兼容字段，界面已不提供；明文 Key 为空时兜底读环境变量 / .credentials.yaml）'),
        model: z.string().default('tts-1').description('模型 id'),
        voice: z.string().default('alloy').description('默认音色 id（档级绑定可覆盖）'),
        speed: z.number().default(1).description('语速倍率（0.5–2.0）'),
      }),
    )
    .default([])
    .volatile(),
  edgeTtsFallback: z.boolean().default(true).description('D179：Edge TTS 兜底开关（最低优先级，不参与供应商排序）').volatile(),
})

/** 读一个配置字段：volatile 字段是 cordis 的 `{ get() }` 引用，普通配置是原值。
 *  apply() 拿到的是引用（schemastery `.volatile()`），热更新时同一引用返回新值。 */
function valueOf<T>(input: unknown): T | undefined {
  if (input !== null && typeof input === 'object' && typeof (input as { get?: unknown }).get === 'function') {
    return (input as { get: () => T }).get()
  }
  return input as T | undefined
}

/** 防御归一（无 schemastery 校验路径时的兜底；测试注入用）。 */
export function normalizeConfig(raw: unknown): CoreConfig {
  const source = valueOf<Record<string, unknown>>(raw)
  const cfg = source && typeof source === 'object' ? source : {}
  const workspacePath = valueOf<unknown>(cfg.workspacePath)
  const agentPreset = valueOf<unknown>(cfg.agentPreset)
  const toolWhitelist = valueOf<unknown>(cfg.toolWhitelist)
  const chatChain = valueOf<unknown>(cfg.chatChain)
  const visionModelRaw = valueOf<unknown>(cfg.visionModel)
  const sttChain = valueOf<unknown>(cfg.sttChain)
  const channelDefaults = valueOf<unknown>(cfg.channelDefaults)
  const distillRaw = valueOf<unknown>(cfg.distill)
  const distillObj = (distillRaw && typeof distillRaw === 'object' ? distillRaw : {}) as Record<string, unknown>
  const distillModelRaw = valueOf<unknown>(distillObj.model)
  const distillModelObj = (distillModelRaw && typeof distillModelRaw === 'object' ? distillModelRaw : {}) as Record<string, unknown>
  const distillModelProvider = typeof distillModelObj.provider === 'string' ? distillModelObj.provider.trim() : ''
  const distillModelId = typeof distillModelObj.model === 'string' ? distillModelObj.model.trim() : ''
  const localToken = valueOf<unknown>(cfg.localToken)
  const ownerTitleRaw = valueOf<unknown>(cfg.ownerTitle)
  const visionObj = (visionModelRaw && typeof visionModelRaw === 'object' ? visionModelRaw : {}) as Record<string, unknown>
  const visionProvider = typeof visionObj.provider === 'string' ? visionObj.provider.trim() : ''
  const visionModelId = typeof visionObj.model === 'string' ? visionObj.model.trim() : ''
  return {
    workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
    agentPreset: typeof agentPreset === 'string' ? agentPreset : '',
    toolWhitelist: Array.isArray(toolWhitelist) ? toolWhitelist.map(String) : ['memory', 'attachment', 'todo'],
    chatChain: Array.isArray(chatChain)
      ? (chatChain as Array<Partial<ModelBinding>>)
          // 空 provider/model 的环不可用（与设置页保存口径一致），读取时直接丢弃
          .filter((c) => c && typeof c === 'object'
            && typeof c.provider === 'string' && c.provider.trim()
            && typeof c.model === 'string' && c.model.trim())
          // D49：环级 reasoningEffort 已废弃——存量配置里的该字段直接忽略（不迁移）
          .map((c) => ({
            provider: c.provider!, model: c.model!,
            ...(typeof c.name === 'string' && c.name.trim() ? { name: c.name.trim() } : {}),
          }))
      : [],
    // D83：视觉模型——provider/model 任一为空 = 未配置（视觉入口跟随聊天链）
    visionModel: visionProvider && visionModelId
      ? {
        provider: visionProvider, model: visionModelId,
        ...(typeof visionObj.name === 'string' && visionObj.name.trim() ? { name: visionObj.name.trim() } : {}),
      }
      : undefined,
    // sttChain：M3.3 新形状 = 环对象；M1 占位遗留的字符串环当未配置处理（无环参数不可用）
    sttChain: Array.isArray(sttChain)
      ? (sttChain as unknown[])
          .filter(
            (r): r is SttRingBinding =>
              r != null && typeof r === 'object' && typeof (r as SttRingBinding).id === 'string',
          )
          .map((r) => ({
            id: canonicalSttProtocol(r.id),
            name: typeof r.name === 'string' ? r.name.trim() : '',
            baseUrl: typeof r.baseUrl === 'string' ? r.baseUrl : '',
            apiKey: typeof r.apiKey === 'string' ? r.apiKey : '',
            apiKeyEnv: typeof r.apiKeyEnv === 'string' ? r.apiKeyEnv : '',
            model: typeof r.model === 'string' ? r.model : '',
            ...(typeof r.language === 'string' && r.language ? { language: r.language } : {}),
          }))
      : [],
    channelDefaults:
      channelDefaults && typeof channelDefaults === 'object' ? (channelDefaults as Record<string, ChannelKnobs>) : {},
    distill: {
      enabled: distillObj.enabled === true,
      dailyAt: typeof distillObj.dailyAt === 'string' && /^\d{1,2}:\d{2}$/.test(distillObj.dailyAt.trim()) ? distillObj.dailyAt.trim() : '04:00',
      everyMessages: Number.isFinite(Number(distillObj.everyMessages))
        ? Math.min(500, Math.max(5, Math.floor(Number(distillObj.everyMessages))))
        : 40,
      // D101：蒸馏专用模型——provider/model 任一为空 = 未配置（跟随聊天链首）
      ...(distillModelProvider && distillModelId ? { model: { provider: distillModelProvider, model: distillModelId } } : {}),
    },
    proactive: normalizeProactiveConfig(valueOf<unknown>(cfg.proactive)),
    conversationWindow: (() => {
      const n = Number(valueOf<unknown>(cfg.conversationWindow))
      return Number.isFinite(n) ? Math.min(500, Math.max(0, Math.floor(n))) : 100
    })(),
    // D108：0 = 关闭；上限 200 万 token（防手滑填满整块）
    minContextWindow: (() => {
      const n = Number(valueOf<unknown>(cfg.minContextWindow))
      return Number.isFinite(n) ? Math.min(2_000_000, Math.max(0, Math.floor(n))) : 0
    })(),
    // D141：空白/非字符串 = 空串（不注入称呼段，由角色卡决定），超长截断（防一段话灌进 prompt）
    ownerTitle: typeof ownerTitleRaw === 'string' ? ownerTitleRaw.trim().slice(0, 32) : '',
    localToken: typeof localToken === 'string' ? localToken : '',
    // D74/D130：ttsChain 归并进 core config——复用 tts.ts 的归一（edge 环没有 baseUrl 也要保留，
    // 名字 / 音调随环读回）。
    ttsChain: normalizeTtsConfig({ ttsChain: valueOf<unknown>(cfg.ttsChain) }).ttsChain,
    edgeTtsFallback: valueOf<unknown>(cfg.edgeTtsFallback) !== false,
  }
}
