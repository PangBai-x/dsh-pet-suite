## Context

上一版计划把「组件」和「档」混在一起了，按你的更正重写。已确认的模型：

- **档 = 项目 = 记忆单位**：主卡 + L2/L3 记忆 + 该档全部会话 + 聊天模型/TTS 绑定 + 四项能力开关。
- **入口靠绑定指向档，随时可换**：`pet-ai / pet-files / pet-shot / pet-screen`、`qq-private`、`qq-group:<群号>`、`live:<房间>:p0/p1/p2`。出厂 `档_default` 预绑桌宠四对话 + `qq-private`；群/直播默认不绑（D22）。
- **一个档里多条对话对应不同功能**：桌宠档四条、直播档三条、每群一条、每个私聊入口一条；会话按 `(入口, 档)` 持久，切走不删、切回续用。
- **记忆以档为主**：绑同一档的入口共享 L2/L3；L1 逐字对话按入口独立；群友消息仍不进 L2/L3（红线 3）。私聊绑进 QQ 群档 = 共享该档所有群的记忆。
- **组件 ≠ 档**：`pet / tts / qq / live` 是能力组件，默认关闭、按需启用；**不再用组件开关闸门 pet 通道**（撤回上一版的 `PET_COMPONENT_DISABLED`）。
- 桌宠：独立程序，本地只留 DSH 连接；聊天模型/深度思考/联网/记忆/场景扮演归 DSH。桌宠组件**只作为服务端**（连接/配对/在线状态），无浏览器半。
- 设置入口：左下角头像 → 设置 → 左侧「鲸鱼娘」；档/项目本次做**只读总览**。

## 实施步骤

### P1 设计稿先行
`docs/DSH原生人格与多通道-设计稿-v1.0.md`：
- 新增 **D44 组件化与设置归属**：core 必备；pet/tts/qq/live 为可选组件、默认 `disabled`（DSH 只能包级安装、行级启停）；组件与档解耦；桌宠组件服务端化。
- §9.2：修正入口表里过时的「群/直播自动专属档」，明确「档=项目、档内多对话、记忆以档为主、私聊可绑任意档（含 QQ 群档）」；补一句「组件开关不影响入口绑定」。
- §4 设置归属：AI 配置全在「设置 → 鲸鱼娘」；桌宠设置只留 DSH 连接 + 非 LLM；深度思考=`chatChain.reasoningEffort`、联网=`channelDefaults.search`。
- §9 补角色卡/档/人格三者关系，注明桌宠「场景扮演」删除。
- §11.3 配置入口改为设置页（Plugins 行配置页保留为同一组件快捷入口）。

### P2 插件组件化（`pet-suite/package/`）
- `cordis.patch.yml`：`core` 启用；新增 `pet-suite-pet / pet-suite-tts / pet-suite-qq / pet-suite-live` 四条 insert，全部 `disabled: true`。
- `src/tts.ts|qq.ts|live.ts`：占位行从 throw 改为显式 warn + 惰性返回，避免一启用就红。
- `src/pet.ts`（新，服务端，无浏览器半）：Config（volatile）= `clientToken`（可选，覆盖 core localToken）、`presenceTtlSec`（默认 60）。提供：
  - `GET /pet/v1/pet/connection` → `{baseUrl, entry:'pet', tokenConfigured, tokenSource}`
  - `GET /pet/v1/pet/status` → 在线客户端（core 在任意 `/pet/v1` 请求按 `x-pet-client-id` 记 lastSeen）
  - **不闸门任何入口**；禁用只影响连接管理与状态面。
- `src/core.ts`：记录 client lastSeen；把组件启用状态放进 `coreregistry` 供设置页读取；`settings.configure({ auto:false })`。
- 单测：组件默认关闭、pet 通道不受影响、lastSeen/status、clientToken 优先级、占位行 inert。

### P3 设置页（`client/voice.mjs`）
- 注册 `settings.section`：`id:'pet-suite'`、`order:30`、`label:'鲸鱼娘'`；`inject` 加 `configForms`；`package.json` 的 `dsh.client.inject` 加 `@deepseek-ai/dsh-client-ui-settings`。
- 页内四段：
  1. **必备**：workspacePath、agentPreset、toolWhitelist、chatChain（含 reasoningEffort）、sttChain（复用现有编辑器）、channelDefaults（每通道 search/reasoning）、localToken。
  2. **档与入口（只读总览）**：档列表（主卡/模型/TTS/能力开关）、每档绑定的入口、每档下的对话（入口 + 会话 id + 最近活动）；换绑仍用 `/pet 档位`，UI 注明。
  3. **可选组件**：pet/tts/qq/live 状态卡，提示「在插件页组件列表启用/停用」。
  4. **桌宠连接**：连接地址、令牌状态（不显明文）、在线状态、复制连接信息。
- 新增只读 API：`GET /pet/v1/admin/overview`（slots + bindings + session map，token 门）。
- 保留 `plugins.row.config`（`dsh-pet-suite#pet-suite-core`）指向同一 STT 组件。

### P4 桌宠侧清理（vendor，whale.8）
删除：AI 页「API 列表 / 模型与连接 / 深度思考与联网 / 生成参数 / 记忆 / 场景扮演」六组及控件/草稿/测试连接；旧 `ChatSettingsDialog` + 托盘「AI 设置」入口 + 认证失败回调入口；`chat_memory_*`、`memory_extract`、本地 `web_search`、`default_system_prompt`、`roleplay_*`；对应 guide/search/default-marks/features 条目与别名。
保留：DSH 连接组（enabled/base_url/token + 新增连接测试与状态）、系统通知、回复朗读、对话外观、TTS、文件解读、**视觉（本地例外）**、harness。
顺手修：`chat.dsh.token` 改存系统钥匙串并让 `_redacted_data()` 剔除；`DshProvider` 请求带 `x-pet-client-id: pet` + 版本；保存连接后重建 ChatService；`harness_launcher.DEFAULT_PORT` 38080→3080；版本 `4.4.0-whale.8`；ruff + 受影响面 pytest。

### P5 文档与验证
- DEVELOPMENT §0/§9 新增事实（组件默认 disabled 的开关语义、`settings.section`、档/入口只读总览、桌宠组件不闸门入口）。
- fork-deltas：D44 插件组件化与设置页；D45 vendor whale.8。
- AGENTS 状态行。
- 验证：`tsc` + `node --test pet-suite/test/`；真浏览器：设置左侧「鲸鱼娘」、四段渲染、组件默认关闭、档总览正确显示 `_default` 的 5 个入口与各自会话；`/pet 档位` 换绑后总览跟随；vendor ruff + 受影响 pytest；重启宿主 smoke `/pet/v1/health`、`/pet/v1/admin/overview`、`/pet/v1/pet/status`。

## 风险与取舍
- **M1.5 记忆蒸馏未落地**：删本地提炼后长期记忆提炼暂时为空，建议这批后立刻做 M1.5。
- **视觉仍是本地例外**：桌宠保留明确标注的「视觉（本地）」组，不参与聊天。
- **组件启用≠下载**：DSH 只支持包级安装、行级启停；真正点一下下载需拆子包+组件商店，本次不做。
- **桌宠组件不闸门入口**：禁用只隐藏连接管理/状态，桌宠仍能通过 core 连接；这是为了不破坏「档/入口随时换绑」的模型。