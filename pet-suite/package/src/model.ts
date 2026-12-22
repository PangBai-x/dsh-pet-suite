/**
 * dsh-pet-suite core row —— 数据模型与纯函数（设计稿 v1.0 §9.2 人格档 / D20 / D22 / D24）。
 *
 * 术语（设计稿 §9.2，2026-11-22 修订版）：
 *   档（slot） = 记忆的一等单位：主卡引用 + L2/L3 记忆 + 该档全部会话 + 聊天模型/TTS 绑定 的打包单位。
 *   入口（entry）= 对话通道（桌宠四窗 / qq-private / qq-group:<id> / dm:<qq> / live:<room>:pN），
 *               通过绑定指向档；记忆键 = 档，隔离由默认绑定保证。
 *   卡（card）  = 全局卡库的一张角色卡，档绑主卡，入口记当前卡（/角色 存档语义）。
 *
 * 本文件全部为纯类型与纯函数：不碰 fs、不碰 ctx —— test/ 直测（测试优先纪律）。
 */

// ── 入口枚举（D24：桌宠四对话 + §9.2 通道枚举） ──────────────────────────────

export const PET_ENTRIES = ['pet-ai', 'pet-files', 'pet-shot', 'pet-screen'] as const
export type PetEntry = (typeof PET_ENTRIES)[number]

/** D114：设置页可绑定的入口 id 校验（与 sessionMapKey 的 `|` 分隔符约定一致）。 */
const ENTRY_ID_RE = /^(pet-ai|pet-files|pet-shot|pet-screen|qq-private|dm:[^|<]+|qq-group:[^|<]+|qq-official-group:[^|<]+|live:[^|<]+:p[012])$/

export function isValidEntryId(value: string): value is EntryId {
  return ENTRY_ID_RE.test(value.trim())
}

export type EntryId =
  | PetEntry
  | 'qq-private'
  | `qq-group:${string}`
  | `qq-official-group:${string}`
  | `dm:${string}`
  | `live:${string}:p0`
  | `live:${string}:p1`
  | `live:${string}:p2`

/** D83/D151：视觉入口（文件识别 / 截图提问 / 看看屏幕）——会话模型优先落 core
 *  config 的 visionModel；主动识屏复用 pet-screen 会话，同样走这一条。
 *  D151：文件识别纳入——拖进来的图片要靠视觉模型读，文本附件也不因换模型受损。 */
export function isVisionEntry(entry: EntryId | undefined): boolean {
  return entry === 'pet-files' || entry === 'pet-shot' || entry === 'pet-screen'
}

// ── 能力开关与频次（D22） ──────────────────────────────────────────────────

/** D22 四项能力：语音识别 / 生图 / 生视频 / 语音生成（TTS）。 */
export const CAPABILITIES = ['stt', 'imagegen', 'videogen', 'tts'] as const
export type Capability = (typeof CAPABILITIES)[number]

export interface CapabilityPolicy {
  /** 开关关 = 工具表裁剪 / 输入拒绝 / 输出拒绝（执行点在 core 管线层）。 */
  enabled: boolean
  /** 单次成功触发后的冷却时长（秒）；0 = 不限。 */
  cooldownSec: number
  /** 每日上限次数；0 = 不限。两参数都填 0 = 不限制。 */
  dailyLimit: number
}

export const UNLIMITED_POLICY: Readonly<CapabilityPolicy> = {
  enabled: true,
  cooldownSec: 0,
  dailyLimit: 0,
}

/** 出厂默认全 0（不限），可调（D22）。 */
export function factoryCapabilities(): Record<Capability, CapabilityPolicy> {
  return {
    stt: { ...UNLIMITED_POLICY },
    imagegen: { ...UNLIMITED_POLICY },
    videogen: { ...UNLIMITED_POLICY },
    tts: { ...UNLIMITED_POLICY },
  }
}

// ── 模型绑定（D20） ────────────────────────────────────────────────────────

/** D20：档级聊天模型绑定 = 从链中选首选；STT 不随档（输入基础设施）。 */
export interface ModelBinding {
  provider: string
  model: string
  reasoningEffort?: 'default' | 'low' | 'medium' | 'high'
  /** D130：只用于聊天链 / 视觉模型配置里的显示名；档级绑定不写这个字段。 */
  name?: string
}

/** D20：TTS 绑定 = 先选渠道，再从该渠道音色列表选音色 id。
 *  2026-12-21 起一个档只绑一个（渠道 + 第一个音色）；`voiceIds` 保持数组形状只为存量数据兼容。 */
export interface TtsBinding {
  channelId: string
  voiceIds: string[]
}

/** 档生效的 TTS 绑定（一个档最多一个）：读 `ttsBinding`；存量数据只有 D179 有序多绑定时取第一项。
 *  返回 undefined = 未绑档（合成走链首）。 */
export function ttsBindingOf(slot: { ttsBinding?: TtsBinding | null; ttsBindings?: TtsBinding[] | null } | undefined | null): TtsBinding | undefined {
  if (!slot) return undefined
  if (slot.ttsBinding && String(slot.ttsBinding.channelId || '').trim()) return slot.ttsBinding
  const first = Array.isArray(slot.ttsBindings) ? slot.ttsBindings[0] : undefined
  return first && String(first.channelId || '').trim() ? first : undefined
}

// ── 角色卡（全局卡库） ────────────────────────────────────────────────────

export interface Card {
  id: string
  name: string
  /** persona_prompt：每轮作为 system 块注入（红线 4），不进 preset。 */
  personaPrompt: string
  style?: string
  taboos?: string
  examples?: string
  version: number
  createdAt: number
  updatedAt: number
}

// ── 人格档 ────────────────────────────────────────────────────────────────

export interface Slot {
  id: string
  name: string
  /** 档绑主卡：这段人生的默认人格，新入口绑入时以其起步（§9.2 两层卡绑定）。 */
  mainCardId: string
  chatModel?: ModelBinding
  /** 档级 TTS 绑定（一个档只绑一个渠道 + 音色；缺省 = 未绑档，合成走链首）。 */
  ttsBinding?: TtsBinding
  /** @deprecated D179 的有序多绑定，2026-12-21 退役：只为读存量数据保留，生效的是第一项
   *  （见 `ttsBindingOf`）；写入一律走 `ttsBinding`，保存时清掉本字段。 */
  ttsBindings?: TtsBinding[]
  capabilities: Record<Capability, CapabilityPolicy>
  createdAt: number
  /** D109：该档在工作区根路径下的文件夹名（相对单级；留空 = 用档名）。
   *  每个档的 DSH 会话/蒸馏会话都注册到这个子目录，不再全挤在同一个工作区。 */
  workspaceFolder?: string
  /** @deprecated 存量数据里的旧出厂档标记（D112 起不再产出）。保留仅为兼容读取，
   *  不享有任何特殊待遇——旧出厂档与新建档一样可删（仍走高危二次确认）。 */
  factory?: boolean
  /** D102：档级蒸馏总开关（默认关 = 该档不参与任何蒸馏）。
   *  开 = 该档所有会话（桌宠 / QQ 私聊 / QQ 群 / dm / live:p0|p1|p2）都参与蒸馏——
   *  进不进完全由这个开关说了算，代码里没有按入口的额外排除。
   *  老数据无此字段 = 关（store 原样保留）。 */
  distillEnabled?: boolean
  /** @deprecated D100 旧字段（群聊蒸馏开关），D101 语义并入 distillEnabled；
   *  仅作存量数据兼容读取（distillGroups=true 视为 distillEnabled=true），写面不再产出。 */
  distillGroups?: boolean
  /** D119：档级回复字数上限（10–500 的整数）。**D121 起这是回复长度的唯一来源**：设了就
   *  写进本档所有入口的提示词（【回复长度·硬性限制】system 段），QQ 发送侧的截断也按它走
   *  （提示词与截断必须是同一个数）；未设 = 不限制——QQ / 直播行原先的 `maxReplyChars`
   *  通道默认已停用（那是 D23 自定的出厂值，不是平台约束，用户裁定不再兜底）。 */
  replyCharLimit?: number
  /** D143：档级主人称呼（≤32 字；本档所有入口——桌宠 / QQ / 直播 / Web 共用）。
   *  只改口吻，不改身份/信任/记忆归属（D116）。空 / 未设 = 不注入【称呼】段，
   *  怎么称呼完全由角色卡的 personaPrompt / style 决定（D141 口径）。 */
  ownerTitle?: string
}

/** D174：主人称呼支持多个别名（英文/中文逗号、顿号分隔），最多 6 个、每个 ≤32 字。
 *  写面（建档 / set-owner-title）与读面（persona 注入）共用，避免脏数据进 prompt。 */
export const MAX_OWNER_TITLES = 6
export function ownerTitleList(raw: unknown): string[] {
  if (typeof raw !== 'string') return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/[,，、]/)) {
    const title = part.trim().slice(0, 32)
    if (!title || seen.has(title)) continue
    seen.add(title)
    out.push(title)
    if (out.length >= MAX_OWNER_TITLES) break
  }
  return out
}

/** D143/D174：档级称呼清洗——多个别名用「、」拼回一个字符串，空 = 未设。
 *  单称呼仍原样保存（兼容旧配置与现有测试）。 */
export function normalizeOwnerTitle(raw: unknown): string | undefined {
  const titles = ownerTitleList(raw)
  return titles.length ? titles.join('、') : undefined
}

// ── 入口绑定 ──────────────────────────────────────────────────────────────

export interface EntryBinding {
  /** 绑定的档 id。缺记录 = 该入口未绑定 = 不可用（D22，运行期零自动建档）。 */
  slotId: string
  /** 入口当前卡（/角色 存档语义：切回恢复该入口上次用的卡）。 */
  cardId: string
  /** 临时换档前的原绑定（D24 临时换档模式）：非空 = 当前处于临时绑定。 */
  restoredFrom?: { slotId: string; cardId: string }
}

// ── 会话映射（D24：每 (入口, 档) 对一条持久 DSH 会话） ────────────────────

export interface SessionMapRecord {
  sessionId: string
  createdAt: number
  /** 该入口在该档下最后一次用的卡（存档语义：切回恢复此卡）。 */
  cardId: string
  /** DSH 会话标题（D80）：创建时写入的规范标题或最近一次读到的实时投影；
   *  旧记录缺省时 API 按 `<入口名>` 现算（D136 去掉品牌前缀）。 */
  title?: string
  /** D81：会话级模型是否已落（create 后一次性 selectModel）。缺省 = 尚未落——
   *  老会话首次解析时补一次，否则第一轮会撞宿主默认路由（无密钥即 MISSING_CREDENTIAL）。 */
  modelApplied?: boolean
}

// ── 频次状态（D22：成功触发才计数，冷却自成功时刻起算，跨自然日重置） ─────

export interface FrequencyState {
  /** 'YYYY-MM-DD'（本地时区）——跨自然日重置的依据。 */
  day: string
  used: number
  /** 最后一次成功触发的 epoch ms（冷却计时起点）。 */
  lastSuccessAt: number
}

// ── 审计（§9.3：每条管理操作写日志：谁/何时/哪个 scope/改了什么/结果） ─────

export interface AuditRecord {
  at: number
  actor: string
  entry: string
  action: string
  detail?: string
  result: 'ok' | 'error'
}

// ── 持久化根文档（store.ts 的载荷形状；版本化，升级走 compatibleVersions 语义） ──

export interface PetData {
  version: 1
  slots: Record<string, Slot>
  cards: Record<string, Card>
  bindings: Record<string, EntryBinding>
  sessionMap: Record<string, SessionMapRecord>
  frequency: Record<string, FrequencyState>
  /** §9.4 scope 级旋钮覆盖（/搜索 /推理 粘性写入；D62）。键 = 入口，只存显式键。 */
  knobs: Record<string, import('./knobs.js').KnobOverride>
  /** M1.5 蒸馏作业状态（§10.1）：键 = 档 id。游标按会话记（seq 是会话内语义）。 */
  distill: Record<string, DistillState>
  /** R26 主动唤醒：键 = `入口|档`（sessionMapKey）；只存勾选过的对话。 */
  proactive: Record<string, ProactiveConvState>
  audit: AuditRecord[]
}

/** R26：一条对话的主动唤醒状态（红线 7：每次结果显式落盘，不静默）。 */
export interface ProactiveConvState {
  /** 用户在设置页 / 命令里勾了这条对话。 */
  enabled: boolean
  /** 上一次尝试（成功或失败）的时间；调度以「上次有人说话 / 上次主动」较晚者为起点。 */
  lastRunAt?: number
  /** 连续主动之后这个对话里没人回过话的次数；有人说话清零。到上限即停。 */
  unanswered: number
  /** 每日计数（本地日 'YYYY-MM-DD'）；跨日重算。 */
  day: string
  used: number
  lastStatus?: ProactiveStatus
  lastError?: string
  /** 桌宠入口的待发消息（生成好了、桌宠还没来取）。 */
  outbox?: ProactiveOutboxItem
}

export type ProactiveStatus = 'sent' | 'queued' | 'error' | 'empty' | 'stale'

export interface ProactiveOutboxItem {
  id: string
  text: string
  createdAt: number
}

/** 单档蒸馏游标与最近运行留痕（红线 7：错误显式落盘，不静默）。 */
export interface DistillState {
  /** 每会话喂料游标：已蒸馏到的最大事件 seq（档可挂多个 owner 会话）。 */
  cursors: Record<string, number>
  /** 常驻隐藏蒸馏会话（§10.1：D136 起标题「记忆蒸馏」，档由目录区分）。 */
  distillSessionId?: string
  /** D136：旧标题（鲸鱼娘｜记忆蒸馏）已迁移过，避免每次蒸馏都白打一次 rename。 */
  titleMigrated?: boolean
  lastRunAt?: number
  lastStatus?: 'ok' | 'error' | 'empty'
  lastError?: string
  /** 最近一次运行处理的本地日（dayKey）。 */
  lastDays?: string[]
}

// ── 纯函数：会话映射键 ────────────────────────────────────────────────────

/** (入口, 档) 对 → 会话映射键。'<'/'|' 不出现在合法入口与档 id 中（parseEntry 保障）。 */
export function sessionMapKey(entry: EntryId, slotId: string): string {
  return `${entry}|${slotId}`
}

// ── 纯函数：频次闸门（D22） ───────────────────────────────────────────────

/** 本地时区 'YYYY-MM-DD'。单独导出以便测试注入时钟。 */
export function dayKeyOf(now: number): string {
  const d = new Date(now)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export interface FrequencyGateResult {
  allowed: boolean
  /** 拒绝时的显式提示（红线 7：频次命中 = 拒绝并显式提示剩余冷却或剩余次数）。 */
  reason?: string
  /** 命中闸门时调用方在**成功后**调用 commitFrequency 更新计数。 */
  state: FrequencyState
}

/**
 * 频次闸门（纯函数）：开关在调用方先判（enabled=false 直接拒，不走这里也可），
 * 这里只管冷却 + 每日上限。成功触发才计数 —— 调用方在动作**成功后**才 commit；
 * 失败重试不消耗额度（D22）。
 */
export function checkFrequency(
  policy: CapabilityPolicy,
  state: FrequencyState | undefined,
  now: number,
): FrequencyGateResult {
  const day = dayKeyOf(now)
  const current: FrequencyState =
    state && state.day === day ? { ...state } : { day, used: 0, lastSuccessAt: 0 }
  if (policy.cooldownSec > 0 && current.lastSuccessAt > 0) {
    const elapsedSec = Math.floor((now - current.lastSuccessAt) / 1000)
    if (elapsedSec < policy.cooldownSec) {
      const remain = policy.cooldownSec - elapsedSec
      return {
        allowed: false,
        reason: `冷却中：还需约 ${remain >= 60 ? `${Math.ceil(remain / 60)} 分钟` : `${remain} 秒`}`,
        state: current,
      }
    }
  }
  if (policy.dailyLimit > 0 && current.used >= policy.dailyLimit) {
    return {
      allowed: false,
      reason: `今日额度已用完（上限 ${policy.dailyLimit} 次，明日重置）`,
      state: current,
    }
  }
  return { allowed: true, state: current }
}

/** 成功提交一次触发（调用方在动作成功后调用）。 */
export function commitFrequency(state: FrequencyState, now: number): FrequencyState {
  return { day: state.day, used: state.used + 1, lastSuccessAt: now }
}

// ── 纯函数：工具白名单合成（红线 5 / §9.1 / D22 执行点） ───────────────────

/**
 * 合成某会话最终可见工具表（ctx.tools.restrict 的 allow 列表）：
 * preset 级白名单（红线 5：默认 memory/attachment/todo）
 * ∩ 档级能力开关（开关关 = 对应工具从工具表裁剪，D22 执行点）。
 *
 * 能力 → 工具名映射（M1 数据模型占位；具体工具名随 M3/M4 落地时对准）：
 *   imagegen → 'imagegen'；videogen → 'videogen'；tts 的输出拒绝在管线层（不在工具表）；
 *   stt 是输入设施（不随档），不进工具表。
 */
export function composeToolAllowlist(
  presetWhitelist: readonly string[],
  slot: Slot,
): string[] {
  const allow = new Set<string>()
  for (const name of presetWhitelist) {
    const n = name.trim()
    if (n) allow.add(n)
  }
  // 档级开关裁剪（D22）：开关关 → 白名单内的对应工具移除
  if (!slot.capabilities.imagegen.enabled) allow.delete('imagegen')
  if (!slot.capabilities.videogen.enabled) allow.delete('videogen')
  return [...allow].sort()
}

/**
 * 白名单 ∩ 宿主已知全局工具名（M2.2 实测：dsh-tools restrict 对未知名 throw
 * "names unknown global tool"，整条 restrict 失效 → 全工具面裸奔）。未命中名
 * 显式上报 dropped（红线 7 由调用方落日志）；交集为空 = 显式零工具（fail-closed，
 * 绝不跳过 restrict 回落全量）。
 */
export function intersectKnownTools(
  allow: readonly string[],
  known: readonly string[],
): { allow: string[]; dropped: string[] } {
  const knownSet = new Set(known)
  const keep: string[] = []
  const dropped: string[] = []
  for (const name of allow) (knownSet.has(name) ? keep : dropped).push(name)
  return { allow: keep.sort(), dropped: dropped.sort() }
}

// ── 纯函数：回复字数上限（D119） ───────────────────────────────────────────

export const REPLY_CHAR_LIMIT_MIN = 10
export const REPLY_CHAR_LIMIT_MAX = 500

/** 档级回复字数上限的合法化：只有 10–500 的整数才认（浮点向下取整）；
 *  其余（0 / 负数 / 超界 / NaN / 非数字）= 未设。存量数据与配置读取都过它，脏值不炸。 */
export function normalizeReplyCharLimit(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const n = Math.floor(value)
  return n >= REPLY_CHAR_LIMIT_MIN && n <= REPLY_CHAR_LIMIT_MAX ? n : undefined
}

/** 生效的回复字数上限：只认档级 `replyCharLimit`（D121：取消通道默认兜底——未设 = 不限制，
 *  桌宠 / QQ / 直播同一个口径；脏值当未设）。 */
export function resolveReplyLimit(slot: Pick<Slot, 'replyCharLimit'> | undefined): number | undefined {
  return normalizeReplyCharLimit(slot?.replyCharLimit)
}

// ── 纯函数：绑定解析 ──────────────────────────────────────────────────────

export interface ResolvedEntry {
  ok: true
  slot: Slot
  card: Card
  /** true = 当前处于临时换档（D24）；restoredFrom 指回原绑定。 */
  temporary: boolean
  restoredFrom?: { slotId: string; cardId: string }
}

export type ResolveFailure =
  | { ok: false; code: 'SLOT_NOT_CONFIGURED'; message: string }
  | { ok: false; code: 'SLOT_MISSING'; message: string }
  | { ok: false; code: 'CARD_MISSING'; message: string }

/**
 * 解析入口的当前生效（档, 卡）。
 * D22：无绑定记录 = 不可用 —— 调用方（API/命令/会话映射）必须显式报错，绝不静默建档。
 */
export function resolveEntry(
  entry: EntryId,
  data: Pick<PetData, 'bindings' | 'slots' | 'cards'>,
): ResolvedEntry | ResolveFailure {
  const binding = data.bindings[entry]
  if (!binding) {
    return {
      ok: false,
      code: 'SLOT_NOT_CONFIGURED',
      message: `该入口（${entry}）未绑定人格档，去 DSH 插件设置页配置后再用`,
    }
  }
  const slot = data.slots[binding.slotId]
  if (!slot) {
    return {
      ok: false,
      code: 'SLOT_MISSING',
      message: `入口绑定指向了不存在的档（${binding.slotId}），数据损坏，请检查存储`,
    }
  }
  const card = data.cards[binding.cardId]
  if (!card) {
    return {
      ok: false,
      code: 'CARD_MISSING',
      message: `入口当前卡不存在（${binding.cardId}），请在 /角色 里重新选择`,
    }
  }
  return {
    ok: true,
    slot,
    card,
    temporary: binding.restoredFrom != null,
    ...(binding.restoredFrom ? { restoredFrom: binding.restoredFrom } : {}),
  }
}

// ── 纯函数：出厂数据（D112：零预设，全空白） ──────────────────────────────

/**
 * 生成全新安装的数据：空档、空卡、空绑定（D112）。「出厂没有预设」——
 * 不再塞占位卡、默认档或五入口预绑；用户在设置页先建卡、再建档、再绑入口。
 * 运行期零自动建档，本函数只是空容器工厂，旧出厂数据仍按原样读取可改可删。
 */
export function factoryData(_now: number): PetData {
  return {
    version: 1,
    slots: {},
    cards: {},
    bindings: {},
    sessionMap: {},
    frequency: {},
    knobs: {},
    distill: {},
    proactive: {},
    audit: [],
  }
}

// ── 附件协议（M3.1，设计稿 §5 附件行 2026-11-23 修订；平台事实 38） ────────────
// 写 = ctx.attachments.saveImage/saveFile（M3.1 探针实证，sha256 内容寻址）；
// 引用 = user content 块 {type:'image'|'file', attachment: ref} 直通 prompt。
// 本节全部为纯函数：test/attachments.test.mjs 直测。

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_ATTACHMENTS_PER_MESSAGE = 5
export const MAX_ATTACHMENT_NAME = 200

/** 宿主 ImageAttachmentRef（随包 d.ts 实签；上传响应原样透传，调用方回传引用）。 */
export interface ImageAttachmentRefLike {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name?: string
}

/** 宿主 FileAttachmentRef。 */
export interface FileAttachmentRefLike {
  attachmentId: string
  name: string
  bytes: number
}

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

/** 图片魔数嗅探（不信任客户端自报 mediaType；四种宿主准入类型之外 → null）。 */
export function sniffImageMediaType(data: Uint8Array): ImageMediaType | null {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg'
  }
  if (data.length >= 6) {
    const head = String.fromCharCode(...data.subarray(0, 6))
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (data.length >= 12) {
    const riff = String.fromCharCode(...data.subarray(0, 4))
    const webp = String.fromCharCode(...data.subarray(8, 12))
    if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp'
  }
  return null
}

/** POST /attachments 上传体：{kind:'image'|'file', data:<base64>, name?}。 */
export type AttachmentUpload =
  | { ok: true; kind: 'image' | 'file'; data: Uint8Array; name?: string }
  | { ok: false; code: string; message: string }

export function validateAttachmentUpload(body: unknown): AttachmentUpload {
  const raw = (body ?? {}) as { kind?: unknown; data?: unknown; name?: unknown }
  const kind = raw.kind
  if (kind !== 'image' && kind !== 'file') {
    return { ok: false, code: 'invalid-kind', message: "kind 必须是 'image' 或 'file'" }
  }
  if (typeof raw.data !== 'string' || raw.data === '') {
    return { ok: false, code: 'invalid-data', message: 'data 必须是非空 base64 字符串' }
  }
  let data: Uint8Array
  try {
    // Node 的 base64 解码是宽松的（非法字符被静默跳过）——用规范化往返校验拒绝垃圾输入
    const compact = raw.data.replace(/\s/g, '')
    const decoded = Buffer.from(compact, 'base64')
    if (decoded.length === 0 || decoded.toString('base64').replace(/=+$/, '') !== compact.replace(/=+$/, '')) {
      return { ok: false, code: 'invalid-data', message: 'data 不是合法 base64' }
    }
    data = new Uint8Array(decoded)
  } catch {
    return { ok: false, code: 'invalid-data', message: 'data 不是合法 base64' }
  }
  if (data.length === 0) {
    return { ok: false, code: 'invalid-data', message: 'data 解码后为空' }
  }
  if (data.length > MAX_ATTACHMENT_BYTES) {
    return { ok: false, code: 'attachment-too-large', message: `附件超过上限 ${MAX_ATTACHMENT_BYTES} 字节` }
  }
  let name: string | undefined
  if (raw.name != null) {
    if (typeof raw.name !== 'string' || raw.name.length > MAX_ATTACHMENT_NAME) {
      return { ok: false, code: 'invalid-name', message: `name 必须是 ≤${MAX_ATTACHMENT_NAME} 字符的字符串` }
    }
    // 显示名不解释为路径：剥掉路径分隔与控制字符（宿主同样不信任 name）
    name = raw.name.replace(/[\\/\u0000-\u001f]/g, '_') || undefined
  }
  return { ok: true, kind, data, name }
}

/** prompt 引用块（llm ContentBlockMap 的 user 可用子集；只有 user 消息可带图——事实 38）。 */
export type AttachmentRefBlock =
  | { type: 'image'; attachment: ImageAttachmentRefLike }
  | { type: 'file'; attachment: FileAttachmentRefLike }

/** POST messages 的 attachments 字段：[{kind:'image'|'file', attachment:<上传返回的 ref 原样>}]。 */
export type RefsValidation =
  | { ok: true; refs: AttachmentRefBlock[] }
  | { ok: false; code: string; message: string }

export function validateAttachmentRefs(value: unknown): RefsValidation {
  if (value == null) return { ok: true, refs: [] }
  if (!Array.isArray(value)) {
    return { ok: false, code: 'invalid-attachments', message: 'attachments 必须是数组' }
  }
  if (value.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return { ok: false, code: 'too-many-attachments', message: `单条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件` }
  }
  const refs: AttachmentRefBlock[] = []
  for (const item of value) {
    const raw = (item ?? {}) as { kind?: unknown; attachment?: { attachmentId?: unknown } }
    const attachmentId = raw.attachment?.attachmentId
    if (typeof attachmentId !== 'string' || !attachmentId) {
      return { ok: false, code: 'invalid-attachment-ref', message: '每个附件引用需要 attachment.attachmentId（上传响应原样回传）' }
    }
    if (raw.kind === 'image') refs.push({ type: 'image', attachment: raw.attachment as ImageAttachmentRefLike })
    else if (raw.kind === 'file') refs.push({ type: 'file', attachment: raw.attachment as FileAttachmentRefLike })
    else return { ok: false, code: 'invalid-attachment-ref', message: "附件 kind 必须是 'image' 或 'file'" }
  }
  return { ok: true, refs }
}

/** prompt content 组装：文本在前，附件块按序追加。 */
export function buildPromptContent(
  text: string,
  refs: AttachmentRefBlock[],
): Array<{ type: string; text?: string; attachment?: unknown }> {
  return [{ type: 'text', text }, ...refs.map((ref) => ({ type: ref.type, attachment: ref.attachment }))]
}

/**
 * D151：按「本条消息是否带图」挑会话模型——让图片走视觉模型，但纯文本对话仍用聊天模型。
 *
 * 视觉入口（pet-files / pet-shot / pet-screen）由 SessionMap/agentbind 固化成视觉模型，
 * 这里返回 undefined 表示「不要按消息再切」；QQ / pet-ai 这类混合入口才需要逐条切。
 * 优先级：带图且有视觉模型 > 档绑定 > 链首；调用方在 prompt 前 selectModel（不落 store，
 * 仅影响当前会话），所以下一条纯文本会自然切回聊天模型。
 */
export function modelForPrompt(params: {
  entry: EntryId | undefined
  hasImages: boolean
  visionModel?: ModelBinding
  slotChatModel?: ModelBinding
  chainDefault?: ModelBinding
}): ModelBinding | undefined {
  if (!params.entry || isVisionEntry(params.entry)) return undefined
  const vision = params.hasImages ? params.visionModel : undefined
  if (vision && vision.provider && vision.model) return vision
  if (params.slotChatModel && params.slotChatModel.provider && params.slotChatModel.model) return params.slotChatModel
  return params.chainDefault && params.chainDefault.provider && params.chainDefault.model ? params.chainDefault : undefined
}
