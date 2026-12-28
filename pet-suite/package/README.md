# dsh-pet-suite（core row，M1）

鲸鱼娘 × DSH 多通道组合包。本包 M1 交付 **core row**（根行）：会话映射、人格档（D22）、
档级模型绑定（D20）、记忆分区、管理员命令、`/pet/v1` API。**TTS 服务随 core 常驻
（M4 / D53，D74 归并）**：`openai-speech` / `breeze-tts`（D152）/ `mimo-chat`（D145）三种协议
（`edge-tts` 已于 2026-12-21 删除，免费兜底归桌宠本地引擎）、`ttsChain` 供应商列表（排第一 = 未绑定档的默认；
一句话只认一环、失败同环重试，不逐家回退）、`POST /pet/v1/tts` + `GET /pet/v1/tts/{key}.mp3` 内容哈希缓存、
档级 D22 闸门。视觉模型（D83）在 设置 → 鲸鱼娘 → 聊天配置 · 聊天模型 单独配置，
`pet-shot` / `pet-screen` 两个识图入口优先使用。**D77 起全部配置面收敛到 设置 → 鲸鱼娘**（现行五域，D130 重排：
必备配置 / 聊天配置〔聊天模型·STT·TTS·记忆蒸馏·主动唤醒·卡库·档与入口〕/ 聊天软件 / 直播 / 桌宠连接；
D79 的六页签与「可选组件」看板已随 D130 退役）——插件页的行**不再有「配置」入口**，`plugins.row.config`
槽位全部退役。

## 安装与更新

- **GitHub Releases（推荐；当前唯一可用的安装源）**：每个 `v<version>` tag 会生成 Release，资产含 `dsh-pet-suite-<version>.tgz` 与 `.sha256`。
  在 DSH 插件管理安装框直接填直链即可（不需要解压），例如：
  `https://github.com/PangBai-x/dsh-pet-suite/releases/download/v0.3.0/dsh-pet-suite-0.3.0.tgz`；
  也可下载后用 `dsh plugin --profile web add <tgz 绝对路径或 URL>` 安装；或解压后选内层 `package` 目录（含 `package.json` 那层）。
  tarball / 本地目录安装不参与自动版本检查，升级需卸载后装新版。
- **npm（尚未发布）**：包名计划用 `dsh-pet-suite`，但**截至 2026-12-28 还没发到 npm**（`npm view` 仍 404；本机无 npm 登录、
  网页注册被 Cloudflare 拦截，见主仓 `docs/pet-suite-changes.md` 2026-12-19）——现在
  `dsh plugin --profile web add dsh-pet-suite` 会 404，请先用上面的 Release 直链。发布后改用：
  在 DSH 插件管理里输入 `dsh-pet-suite`，或命令行 `dsh plugin --profile web add dsh-pet-suite`；
  装完重启 DSH Web，之后由插件管理检查更新。
- **本地源码**：profile 里 `"dsh-pet-suite": "link:<仓库>/pet-suite/package"`，改完 `npm run build` 后重启 DSH。
- **发版**：先对齐 `package.json` 的 `version`，`npm run release -- --dry-run` 预演，`npm run release` 发布到 npm；
  推 `v<version>` tag 触发 `.github/workflows/release-plugin.yml` 打 tarball 并挂到 GitHub Release。
  `prepack` 会自动执行 `build`（tsc）和全量测试。

**D130/D131/D132 补充**：顶栏按「必备配置 / 聊天配置 / 聊天软件 / 直播 / 桌宠连接」分域——聊天软件下的 QQ 再分通用配置 / OneBot / 官方 Bot 三页，直播下为 BiliBili / 抖音；「可选组件」看板已删（组件启停仍在 Plugins 页）。聊天配置里「卡库」独立成页签，不再和档挤在一起。四条链的供应商都能起名；档卡模型绑定只选供应商（模型 id 从对应链带出）；TTS 档卡绑定只留一个供应商（2026-12-21 起，不再多绑定 / 逐环回退，Edge 兜底已删）：未绑档走语音合成链首，已绑档只走绑定环，失败同环重试；音色下拉与语音合成页同源（可隐藏/添加的目录同步）；直播三窗显示名为 b站-礼物 / b站-主人 / b站-弹幕；QQ 私聊入口改叫「QQ 主人」，多个管理员 QQ 号 / 多个主人 openid 都算同一个主人、私聊共用同一入口。
**D143/D174 补充**：主人称呼在档卡里按档设置（留空 = 不注入，由角色卡决定），可填多个别名、用逗号 / 顿号分隔（每个 ≤32 字、最多 6 个）；只进 persona 的【称呼】段作为口吻偏好，不改 D116 身份/信任/记忆归属。桌宠 / QQ 主人 / 直播主人窗与 QQ 群会话注入；`dm:*`（别人的私聊）、直播礼物窗与观众弹幕窗不注入，避免把别人叫成主人。
**§9.4 通道旋钮已接线（D62，D129 归位）**：channelDefaults（search/reasoning 按通道）经 agentbind
落 live agent——search off = 工具表摘除 + 显式 deny / auto = 可见 / always = persona 区
每轮注入先搜后答指令；reasoning = 通道默认 > 出厂矩阵（D132 起档卡不再有推理等级；存量档里旧的档级值在重新保存前仍优先，重存即清）（走
`agent.model.select`）；scope 覆盖（粘性）= `/pet 搜索`、`/pet 推理`（平台拒中文
命令名，故挂 /pet 子命令 + /pet-search /pet-reasoning ASCII 别名）。通道枚举含
`pet / web / qq / live`——**QQ 官方 Bot 与 OneBot 共用 `qq` 一份**（D129；老
`qq-official` / `qq-onebot` 键只读兼容）；设置界面按功能区归位：桌宠旋钮在「桌宠连接」、
QQ 在「聊天软件 · QQ」、直播在「直播 · BiliBili / 抖音」，聊天模型页只管模型链与视觉模型。
**qq 子行已落地第一刀（M5 / D60）：OneBot 11 文本闭环**——正向 ws 客户端连 NotRainMeow 类
协议端、D23 群闸门（@ 触发 / 冷却 / 单群窗口 / 忙线 owner 待办）、D22 未绑档静默丢、
群他人消息 `<untrusted>` 包裹、生成失败显式降级；`GET /pet/v1/qq/status` + 配置面
（设置 → 鲸鱼娘 → 聊天软件 · QQ）。
**第二刀（M5 / D61）：QQ 语音链（silk）**——silk-wasm 双向（24k 惯例→16k 重采样）+
ffmpeg 管道（`ffmpegPath` 显式→PATH，零系统安装可用 .venv 内嵌 imageio-ffmpeg）；
语音输入 = record 段（base64:// / file:/// / http(s)://）→ silk→16k WAV → 复用 core
`sttChain`（D22 档级闸门与 `/pet/v1/stt` 同口径，群语音限频 `voicePerGroupPerMinute`
防成本攻击面）→「【语音转写】」进会话；语音输出 = 回复 → TTS（slotId 档映射）→ mp3 →
ffmpeg → silk → record 段（text+voice 先文后语 / voice 纯语音），**任何语音失败显式
降级补发文本**（红线 7）。官方 Bot 传输 / 命令解析留 M5 后续刀。
**收尾刀（M5 / D70；语音收发 D142 补齐）：官方 Bot 传输（与 OneBot 可并存）**——开放平台 v2
ws 事件 + REST 发送（token 自动刷新 / op 状态机 / 事件归一 / per-msgId msg_seq 递增
防去重）；主人识别 = `official.ownerOpenids`（openid 从状态卡「最近 openid」复制），
主人私聊与 OneBot 共用 `qq-private` 同一份记忆，群入口 `qq-official-group:<openid>`
独立绑定；群机器人只收 @ 消息（平台特性，D23 atRequired 天然满足）；**D142 语音收发**：
收用附件 `asr_refer_text`（平台 ASR）/ `voice_wav_url`（STT 兜底），发用咱们 TTS → silk →
`msg_type=7` 富媒体；凭据到位前的全链路可用
`test/fixtures/qq-official-mock.mjs` 预演（握手/命令/生成/未绑档/幂等五段已验）；
真机联调注意点见 DEVELOPMENT §9 #37（intents 开通 / 沙箱 / 30qpm / 被动窗口径）。
**M1.5 第一刀（D63）：记忆蒸馏全链**——`src/distill.ts`（L2 日摘要 / L3 事实抽取写回
MemoryStore）：喂料只认 owner 入口（pet-*/qq-private；群/dm/live 永不进——红线 3
保守化）；自动触发 = `distill.enabled`（出厂 false）×（每日 04:00 / 攒够 40 条），
手动 `/pet 记忆 提炼` 不受门控；每档常驻**隐藏蒸馏会话**（「记忆蒸馏」，
绑 chatChain 链首）；**注入面** = persona 区尾部【记忆】段（昨日+今日摘要 + 近 5 条
事实，空零噪音）；设置页「记忆蒸馏」页签（聊天配置下的子页签）。平台事实：slash 命令不经 prompt
通道（#60）、`ctx.interval` 需 inject 'timer'（#61）。
live row 已落地（D66 插件半 + D67/D69 桌宠半表达侧与呈现面收尾，见上方「已知限制」B 站 -352 条目）。
**主动唤醒（R26，推翻 D7「主动搭话不做」）**——`src/proactive.ts`：在设置 → 鲸鱼娘 → 聊天配置 → 主动唤醒
里逐条勾选对话，距「上次有人说话 / 上次主动」满一个随机间隔（出厂 60–360 分钟，免打扰 23:00–08:00）后，
在该对话自己的真实会话里注入一回合唤醒指令（`requestId` 前缀 `pet-proactive-`），人格 / 记忆 / 字数 /
模型照常生效；QQ 对话不带 msg_id、按 QQ 行的输出模式发送（text / voice / text+voice，语音失败补文本；
档级字数上限与按档计的 TTS 闸门都与聊天回复走同一条路；官方 Bot = 主动消息，D139 接口自此有触发场景），
桌宠对话进待取件（`POST /pet/v1/proactive/claim`，桌宠取走后气泡，桌宠开着「念出回复」就朗读）。
指令行不记成主人的话：档内对话日志、蒸馏喂料、
聊天窗历史三处按 `source.rpcId` 前缀跳过，只留她说的那句（DSH Web 里打开该会话仍会看到指令行）。
可选范围 = 桌宠四条 / `qq-private` / QQ 群；直播三窗与非主人私聊 `dm:*` 不列。主动唤醒自身不另设
文本 / 语音的限制，由各渠道的输出设置为准（2026-12-13 用户裁定，取代首版「只发文本」）。群入口里
任何人的消息都算「有人在说话」——她不在大家聊着的时候插话；「连续没人回」只数进到她这里的话
（官方 Bot 群看不到没 @ 她的普通聊天：平台只推 @ 消息）。
每次失败显式落状态 + 审计，失败冷却 6 小时。

设计权威：[docs/DSH原生人格与多通道-设计稿-v1.0.md](../../docs/DSH原生人格与多通道-设计稿-v1.0.md)；
开发入口：[docs/DEVELOPMENT.md](../../docs/DEVELOPMENT.md)（§8 有 M1 平台事实 10 条，改代码前必读）。

## 数据面（单一真源）

| 文件 | 内容 |
|---|---|
| `$DSH_HOME/pet-suite/pet-data.json` | 档/卡/入口绑定/会话映射/频次/审计（单文档 JSON，原子写，version=1） |
| `$DSH_HOME/pet-suite/memory/slot-<id>.mem.json` | L2 日摘要 / L3 长期事实（按档分区；D63 蒸馏 job 写入） |

入口绑定/档/卡**不进 config**——config（设置卡）只有链与白名单等部署面键。

## 配置（设置卡 schema，src/config.ts）

`workspacePath`（会话归属+沙箱边界，空 = 拒绝建会话）、`agentPreset`、`toolWhitelist`
（出厂 memory/attachment/todo，红线 5）、`chatChain`（D20 链首 = 回退默认）、`sttChain`（M3）、
`channelDefaults`（§9.4 矩阵，M5 消费）、`localToken`（D14 token 门，空 = 同机开放）。

**全部字段 `.volatile()`（2026-11-25）**：DSH 设置面只把 volatile 字段暴露成可写表单，也是
`ctx.configForms.get(<row id>)` 拿到 `form` 的前提（D77：表单按宿主插件 entry id 派生，与
`plugins.row.config` 槽位无关——槽位只管插件页是否画「配置」按钮，本项目已全部摘除）；保存写
profile patch 的 user 段，经 `loader/volatile-update` 热更新（不重挂 fiber、不重启），
`/pet/v1/health.revision` 可观察 +1。

**STT 配置（2026-11-25，D43；D77 起唯一入口 = 设置 → 鲸鱼娘 → 聊天配置 → 语音识别（D79 页签改名））**：每个环 =
**API 地址 → 协议下拉 → 明文 Key → 模型 id**（D147 顺序；D146 起不再提供凭据名输入框，`apiKeyEnv` 仅作兼容字段），链可增删/上下移。协议：
`funasr-local`（D46，进程内 sherpa-onnx 跑 FunASR SenseVoiceSmall；无地址/Key/模型，只有识别语言）、
`openai-chat`（OpenAI 兼容 `/chat/completions`；Qwen 兼容面也用这一项 + compatible-mode 地址）、
`dashscope-multimodal`（DashScope `/services/aigc/multimodal-generation/generation`，
Qwen-Audio-3.0/3.1 同协议）、`whisper-transcriptions`（`/audio/transcriptions` multipart，
Whisper 类转写端点）。旧 id `openai-chat-audio` 自动归一为 `openai-chat`（存量配置不破）；
原 `qwen-chat` 与 openai-chat 形状重复，已按用户口径删除。

## 管理命令（DSH 命令名只收小写 ASCII，中文 UX 走子命令——设计稿 §9.3 修订）

```
/pet 角色 [列表|卡名]        同档轻切换人设（记忆不动）
/pet 档位 [列表|档名|临时 <名>|回|新建 <名>|删除 <名>]
/pet 记忆 [状态|提炼|清空]   提炼=手动蒸馏（D63）；清空需二次确认（确认码 60s）
/pet 状态                    当前档/人设/模型/能力开关
/pet 主动唤醒 [开|关|立即|状态]  这条对话的主动唤醒（R26；别名 /pet-proactive）
（ASCII 快捷：/pet-role /pet-slot /pet-memory /pet-status）
```

## /pet/v1 API（契约见设计稿 §5）

M1 已交付：`GET health`（免鉴权）、`GET card`、`POST sessions`（(入口,档)→持久会话，
未绑定档 = 409 SLOT_NOT_CONFIGURED）、`GET sessions/{id}/messages`（倒序游标分页）、
`GET sessions`（映射总览）。调试面（非契约）：`GET debug/bindings`、`POST debug/model`。
鉴权：`config.localToken` 非空时校验 `authorization: Bearer`。

M2.2 增：`POST /pet/v1/sessions/{id}/messages`（`{text, client_msg_id}` → SSE 流式返回）。
SSE 事件：`token` `{text}` / `tool` `{phase:call|result, name?, callId, arguments?, isError?}` /
`done` `{reason, turn}` / `error` `{code, message}`；`: ping` 心跳注释帧 15s；
180s 无活动 / 15min 绝对时限 → error 事件显式断开（回合继续，回复落历史）。
幂等：`client_msg_id` 内存表 + 会话日志兜底扫描（requestId=`pet-<client_msg_id>`，跨重启有效），
重复 → `200 {ok, duplicate:true}`（不重复 prompt）。
管道（src/chat.ts）：`TurnGate` 纯状态机（landed → claimed(turn) → settled）+ `ChatHub`
仲裁（turn/start 判给最老 landed 订阅）+ 全局 `agent/assistant-stream` 监听（**必须
`{global:true}`**，agent scope 发射；start 帧登记 attemptId，chunk 按 attemptId 放行）。

R26 增（主动唤醒）：`POST /pet/v1/proactive/claim`（桌宠取走待发的主动消息，返回即移除；
`{ok, enabled, items:[{id, entry, slotId, text}]}`，30 分钟没人取则作废留痕）、
`POST /pet/v1/admin/proactive`（`{op:'set-target', key, enabled}` 勾选 / 取消某对话；
`{op:'run', key}` 立即唤醒，等生成与投递的结果）；`GET /pet/v1/admin/overview` 多了
`proactive.conversations[]`（可选对话清单与状态）和 `proactive.defaultPrompt`。

## M1 实测记录（2026-11-23，standalone 宿主 + Web GUI）

- 建会话 201 + 幂等复用；未绑定入口 409；health `coreReady:true`
- 人格注入：提示词内 `【当前人格】` 原文实证（会话日志 SEQ12），回复入戏
- 粘性换档：切换卡留痕 + 状态卡跟随；删档级联（会话映射/频次/绑定）+ 确认码流程
- D20：档绑模型 → `model/selection` 事件 + 下一轮 request header 换模型（SEQ146）；
  档无绑定 → 链首回退（SEQ159 selection，SEQ172 header 回 glm）
- 单测 33/33：`node --test pet-suite/test/`（model/store/slots/memory/wire/commands）

## M2.2 实测记录（2026-11-23，pet-probe profile 宿主 + curl）

- SSE 全链路：POST messages → `: pet-suite sse open` → token×18（UTF-8 正确，
  拼接 = 完整回复）→ `done{reason:completed, turn:12}`，~6s
- `tool` 事件：call/result 配对（callId 一致、arguments 原文截断 2000、isError）
- token gate：无/错 token 401；health `auth.mode:token`（profile patch 配 localToken）
- 幂等：同进程重发 duplicate；**跨重启**重发（上一进程发的 client_msg_id）→
  会话日志兜底扫描识别 duplicate
- 404 映射外会话 / 409 SLOT_NOT_CONFIGURED（D22，live 入口）/ 400 校验缺字段
- **红线 5 机制修复**（M1 假阳性）：`tools.restrict` 对未知名 throw → 整条失效
  （M1 只包了不可见的日志，pwsh 全套裸奔实测）；改 `intersectKnownTools` 交集 +
  fail-closed 零工具；生效证据 = request/header `config.tools` 缺席（SEQ394）+
  模型不再调用 pwsh + `debug/bindings` 新增 `appliedToolAllow` 观测面
- 单测 57/57（新增 chat 23 条 + intersectKnownTools 4 用例）

## 已知限制（M1）

- ~~L2/L3 记忆只读~~（**D63 已接蒸馏**：自动触发出厂关、手动 `/pet 记忆 提炼` 常开；
  真蒸馏落盘待账户额度恢复）；设置页 UI 已齐（2026-11-29：蒸馏页签 D63 + 档/卡编辑器 D64）
- TTS：合成链路与缓存已落地（D53）；**2026-12-21 起一句话只认一环**（推翻 D84 / D179 的逐环回退与 Edge 兜底）：未绑档走语音合成里排第一的供应商，已绑档只走档绑定的那一环（一个档只绑一个，D179 的有序多绑定退役、存量数据读第一项）；失败在同一环重试（首次 ≤12 秒、之后每次 ≤6 秒、最多 3 次，合计 30 秒 < 桌宠的 35 秒），重试耗尽回 502 `tts-failed`、由桌宠改用本地引擎（Web / QQ 只出文字）；每家音色各自配置，档里的音色下拉与语音合成目录同源。**R24 追加（2026-12-13，用户口径「只要和发声有关都按所属档走」）**：`POST /pet/v1/tts` 的归属除了 `session_id` 还认 `entry`（按该入口**当前绑定**的档——报时 / 提醒这类没有会话的出声用；桌宠侧每条请求都会带其中之一）；档关闭语音生成 / 额度用完回 **403 `tts-disabled`**（与 STT 同口径，不再混在 502「合成失败」里，桌宠据此只出文字、不退本地引擎）；缓存键跟**实际出声的那一环**（此前兜底出来的音频挂在链首的键下，主环恢复后同一句话一直播兜底音色），刚失败的环有冷却（慢失败 60 秒 / 快失败 10 秒，`TTS_RING_RETRY_MS` / `TTS_RING_RETRY_FAST_MS`），冷却期内直接回错、到期再问一次。真机出声验收待账户额度 + ttsChain 配置，§17-35 同口径。**括号里的动作不念（0.2.5 / 0.2.6，2026-12-21）**：送去合成与算缓存键的文本先去掉括号舞台指示（`stripSpeechActions`，与 Web 朗读客户端 `speech-text.mjs`、桌宠 4.4.72 的 `strip_actions` 逐字同口径，三处单测钉同一组固定向量）；整句都是括号 = 没有可念的话，回 **422 `tts-nothing-to-speak`**（QQ 语音模式补发文本，不算语音失败）。请求头 `x-pet-strips-actions: 1` 表示调用方已在客户端剥过；不带它的旧桌宠（≤ 4.4.71）仍按原文合成（过渡口径，两仓升级顺序无所谓）。两仓契约探针：主仓 `tools/probe-speech-actions-contract.mjs`。
- live 组件（D66 插件半 + D67 桌宠半表达侧 + D69 呈现面收尾）：三窗管线/节流/在线门/配置页全落地
  （插件单测 691/691（2026-12-28 实测，含抖音直播组件）；桌宠侧 `pet/live_relay.py` 轮询 + 仲裁 + 气泡分源 + 朗读
  优先级，vendor test_live_relay 33 条；**轮询即在线心跳**已在活宿主双向实测）；
  D69：弹幕气泡合并（p2 合并窗，配置 `bubbleMerge`/`bubbleMergeWindowMs`）与
  分源配色（`bubbleAccents` 三色）经 `LiveStatus.presentation` 下发——配置归插件、
  呈现归桌宠，改完约 3s（一轮轮询）生效；
  **端到端弹幕→生成被 B 站 -352 指纹级风控拦**——getDanmuInfo 强制 wbi 签名（已实现，
  配方与真浏览器抓包对照验证）但纯服务端匿名请求仍被客户端指纹层拦截（判别矩阵见
  DEVELOPMENT §9 #62）；可行解待用户裁定（设计稿 §17-36），风控放宽或接入路径落定后
  即通；被抑制弹幕暂不写会话上下文（§13.1 裁定 2）；主人弹幕暂不写 L2/L3（裁定 3）
- 抖音直播组件 `pet-suite-douyin`（2026-12-22，`dsh-pet-suite/douyin`）：与 B 站同构的三窗管线
  （`live:dy-<web_rid>:p0/p1/p2`，会话名「抖音-礼物 / 抖音-主人 / 抖音-弹幕」），基于
  `@elysionjs/dylive-ws`（MIT，只读消息流）动态加载；支持可选网页 Cookie、主人 UID 字符串、
  弹幕/礼物/粉丝团/关注归一，在线人数与点赞数进状态卡；`GET /pet/v1/douyin/status`；
  设置 → 鲸鱼娘 → 直播 → 抖音页签（配置表单 + 状态卡 + 入口绑定，与 B 站共用 live 通道旋钮）；
  组件出厂 `disabled: true`，在插件页「包含的组件」开启
- 删档清映射/频次/绑定/档记忆；**DSH 会话日志暂保留在工作区**（会话清理随 M2 接入）
- 工具白名单与宿主工具名取交集（M2.2 修复）：探针 profile 下交集为空 = **显式零工具**；
  `memory/attachment` 在宿主非工具（记忆=注入面、附件=M3 接口），真实工具名对准随 M1.5/M3
- 同会话并发多条在途 SSE（桌宠单窗口常态不会发生）：turn/start 仲裁判给最老 landed 订阅，
  第二条会等不到自己的轮 → 看门狗显式 error（D24 四窗 = 四会话互不相干，不受影响）
- 模型绑定切换下一轮生效（宿主语义：本轮 header 在 pre-step 前已定）
- provider 侧模型不存在时上游 404（如 apiling key 组无 deepseek-v4.1-flash-1017），显式报错卡

## 许可证

插件自研代码采用 **AGPL-3.0-or-later**（GNU Affero General Public License v3.0 或更高版本），全文见 [LICENSE](LICENSE)：
允许二次开发与商用；修改或分发（包括通过网络提供服务）必须按 AGPL-3.0 公开对应源码；必须保留原版权声明，并署名 [PangBai-x/dsh-pet-suite](https://github.com/PangBai-x/dsh-pet-suite)，详见 [NOTICE](NOTICE)。

第三方依赖各自遵循其许可；其中 `@tencent-connect/qqbot-connector`（官方 Bot 扫码连接）元数据为 `UNLICENSED`，对外分发前请自行确认授权。桌宠仓库（`vendor/dsh-pet-indesktop`）是独立仓库，自 v4.4.82 起同为 AGPL-3.0-or-later，并在其 `NOTICE` / `THIRD_PARTY_NOTICES.md` 第 0 节原样保留上游 MIT 版权与许可声明；旧 Release（≤ v4.4.77）已于 2026-12-22 撤回删除、历史重置为以单条 AGPL 初始提交为根（当前无软件 Release，仅素材 Release `assets-v1` 保留）。
