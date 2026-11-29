# 鲸鱼娘 × DSH 多通道 · 开发指南（唯一入口）

> **读者**：接手本项目的任何人或 AI。读完本文即可定位自己要干什么、去哪干、不能干什么。
> **文档关系**：本文是开发操作视图。**设计权威是 [DSH原生人格与多通道-设计稿-v1.0.md](./DSH原生人格与多通道-设计稿-v1.0.md)**（下称"设计稿"）；本文与其冲突时，以设计稿为准，并回改本文。
> **环境信息**：§3 全部为本机 2026-11-21 实测（含路径与版本，非设计值）。

---

## 0. 30 秒上手（给下一个 AI）

1. 读本文 §1–§3 了解目标与环境；
2. 读设计稿 §1–§3（架构与决策）、§9.2（scope 硬规则）、§14（桌宠改造清单）；
3. 查 §8 里程碑表 —— **M3/M4 已完成（M4 收尾含 Web 朗读 D59）；M5 已落地三刀（第一刀 QQ OneBot 11 文本闭环 D60、第二刀 QQ 语音链 silk D61、第三刀 QQ 文本命令解析 D65）+ §9.4 通道旋钮接入（D62）；M1.5 两刀全部完成（D63 记忆蒸馏全链 + D64 档/卡编辑器，M1.5 收官）；M6 前置第一刀完成（D66 live row 插件半：B 站 ws + wbi 签名 + 三窗管线 + 在线门 + 配置页）；**live 桌宠半表达侧完成（D67：live_relay 三窗轮询 + 输出仲裁器 + 气泡分源 + 功能门，端到端弹幕→生成→桌宠出声待 §17-36 风控裁定）**；**live 表达面收尾完成（D69：弹幕气泡合并 + 分源样式配置面，配置归插件 presentation、呈现归桌宠，AppShell 零改动）**；**quick_chat 悬垂引用根治完成（D68：gc.freeze 拐杖摘除，§9 #63）**；当前下一步 = M5 收尾（官方 Bot 传输，需开放平台 appid+secret）或 §17-36 风控路径裁定**（M3 收尾补测：带窗实机麦克风/热键点按 + 四窗并行压测，列为 M4 前置；QQ 真机联调待 NotRainMeow 部署，§17-35；真蒸馏落盘与 TTS 真机出声待账户额度，§17-35 同口径）；
4. 动手前过一遍 §7 红线与 §9 待验证清单。

**文档读取纪律（省 token，2026-11-24 立）**：① 设计稿 ≈110KB（≈30k tokens），**不要整读**——按 § 号 `grep -n` 定位后只读目标段（`Read offset/limit`）；② [fork-deltas.md](fork-deltas.md) 是追加式台账，只看**尾部最新条目**（头部说明 + 历史条目按需）；③ 本文 §9 的 ✅ 条目已消解，只在需要追溯时读；④ 临时诊断产物在 `.tmp-*/`（未入库），不要当文档读；⑤ 结论性状态优先看本文 §0 快照与 §8 里程碑表，细节再下钻。

**当前状态快照（2026-11-21；2026-11-22 增补 ×3；2026-11-23 M1+M2+M3.1/M3.2/M3.3插件侧；2026-11-24 M3.3 桌宠侧 + D41 桌面端出局；2026-11-25 复核 + STT 配置页；2026-11-26 D44–D50；2026-11-27/28 D51–D57（M4 tts row 落地）；2026-11-29 D58/D59/D60/D61/D62/D63/D64/D65/D66/D67/D68/D69）**：上游源码已 clone（`vendor/`）、素材已定位；**宿主 = `dsh web`（web profile），DSH 桌面端不纳入本项目（D41）**——本机桌面版仅作个人使用、不入本项目链路；**M0/M1/M2.1/M2.2/M2.3 全部完成验收**（证据见 §8 各行与 fork-deltas D27-D29）；**M3.1 附件通道完成（2026-11-23，D30 探针 + D31 插件侧 + D32 桌宠侧 `v4.4.0-whale.3`：截图/拖图/看屏全量切 DSH，调用方零改动）**；**M3.3 语音两端完成（2026-11-23/24，D33 插件侧 + D34 桌宠侧 `v4.4.0-whale.4`）**：§17-23 duet 探针否决出局 → `stt.ts` 主备链（openai-chat-audio / whisper-transcriptions）+ `/pet/v1/stt` + `/voice`（D22 stt 闸门）+ 桌宠 `voice_input.py`（状态机/`QAudioSource` 录音/控制器）+ `send_voice` + **F9/F10/F11 裸 F 区热键**（`hotkey_spec` 放行 F1..F24）+ `voice_input` 功能门 + 录音期间 chime 静音；插件 98/98、vendor 受影响面 286 绿、活宿主 503 语义实测。**M3.4 Web 语音按钮完成（D35）**；**M3.3 凭据解析修正（D36，2026-11-24）**：`apiKeyEnv` → DSH 凭据文件兜底 + ESM 禁 `require`，活宿主 MiMo 由 401 变 **402 insufficient_balance**（key 已送达，账户无余额，§17-24）；**语音交互改版（D37/D38，whale.5）**：F9 录音中再按 = 取消丢弃、F10/F11 结束录音再发送、录音期气泡常驻、**录音上限可调（默认 60s，10–240s）且到上限整段取消丢弃**；Web 按钮录音中出 ✕ 取消、到上限同样整段取消。**STT 供应商扩展（2026-11-24，D39）**：MiMo 官方文档对齐（`mimo-v2.5-asr`、请求只放 `input_audio` + `asr_options.language`、Base64 10MB 出网前拦截）+ 新增 `dashscope-multimodal` 可选环（Qwen-Audio-3.1-ASR，插件 102/102 绿；pet-probe `sttChain` 已加，待 `DASHSCOPE_API_KEY` 活测，§17-30）。**STT 配置页完成（2026-11-25，D43）**：用户口径"STT 不写死"落地——Plugins → dsh-pet-suite → pet-suite-core 行配置页（`plugins.row.config`，key=`dsh-pet-suite#pet-suite-core`）提供 **API 地址输入框 + 协议下拉（openai-chat / dashscope-multimodal / whisper-transcriptions）+ 模型 + 凭据名**，链可增删/上下移；配置字段全 `.volatile()` → 保存写 profile patch、`loader/volatile-update` 热更新（health.revision 0→1→2 实测）；协议 id 归一（旧 `openai-chat-audio` → `openai-chat`），Qwen 3.0/3.1 同 DashScope 协议，Qwen 兼容面用 `openai-chat` + compatible-mode 地址（冗余的 `qwen-chat` 已按用户口径删除）（插件 107/107 绿，真浏览器渲染+保存+热更新实测）。**插件组件化 + 设置页完成（2026-11-26，D44）**：单包 `dsh-pet-suite` 里 core 是硬要求，pet/tts/qq/live 为可选组件（bundle patch `insert` + `disabled: true`，插件页「包含的组件」逐个开关）；**组件 ≠ 档**——组件开关不闸门任何入口（撤回 `PET_COMPONENT_DISABLED`）；桌宠插件半只做服务端（`/pet/v1/pet/connection|status`，`x-pet-client-id` 记在线）；新增 `GET /pet/v1/admin/overview`（档/入口/会话/组件状态）；设置入口 = 头像 → 设置 → 左侧「鲸鱼娘」（`settings.section`，id `pet-suite-settings`，五页签：必备配置 / 模型配置（聊天模型、STT、TTS 三子页签）/ 档总览 / 可选组件 / 桌宠连接）。插件 113/113 绿 + 真浏览器四段渲染与开关实测（排障点见 §9 #47）。**STT 本地 FunASR（2026-11-26，D46）**：本地环 = SenseVoiceSmall（sherpa-onnx 进程内，2 线程），**模型默认自动安装但不默认进链**；链序 = `sttChain` 供应商顺序（前一个失败换下一个，最后 = 兜底），无隐式优先级。实测载入 1.1s、6.6s 句解码 270ms、常驻 RSS +380MB、端到端 0.32s/句（插件 121/121 绿）。**桌宠本地 LLM 面清理完成（2026-11-26，D45，vendor `v4.4.0-whale.8`）**：删本地记忆/提炼/召回、联网搜索、场景扮演、本地系统提示词、AI 设置六组与旧 `ChatSettingsDialog`（66 文件 +371/−8395）；保留 DSH 连接/通知/朗读/外观/TTS/文件解读/视觉（本地例外）/harness；顺手修 `chat.dsh.token` 入钥匙串 + 配置脱敏、`DshProvider` 带 `x-pet-client-id/version`、保存连接后重建 provider、`harness_launcher.DEFAULT_PORT` 38080→3080（全量 pytest 8424 passed / 16 skipped）。**桌宠交互与隐私三件套（2026-11-26，D47/D48 vendor `v4.4.0-whale.9` + D49 插件侧）**：① **F9 开始录音要连按两下**（600ms 确认窗口，首击只提示；录音中取消/F10/F11 仍单击）；② 新增 **全屏时鼠标穿透**（`fullscreen_passthrough`，优先于全屏隐藏）与 **不出现在截屏/录屏**（`hide_from_capture` = `WDA_EXCLUDEFROMCAPTURE`，与直播捕获共存只警告），两者都在「设置 → 窗口与系统」；③ 聊天模型配置改**供应商环卡片**：供应商/模型下拉从宿主 `llm` 目录拉取（`GET /pet/v1/admin/models`），**删掉环级推理等级**（按通道配），地址/协议（chat-completions / Responses / messages）/密钥归 DSH「设置 → 模型」（插件 128/128 绿；vendor 全量 8438 passed / 16 skipped，新增 `tests/test_window_privacy.py` 9 条）。**光标隐藏自动穿透退役 + 隐藏优先（2026-11-26，D50，vendor `v4.4.0-whale.10`）**：删除上游「光标隐藏时自动穿透」全套（20Hz 光标探测 / 0.2s 去抖 / `OverlayVisibilityGate` / 自动穿透态与 grab 收尾待办），配置键读取即丢弃、设置行删除；「全屏时鼠标穿透」与「全屏时自动隐藏」同开时改为**隐藏优先**（推翻 whale.9 的穿透优先）；插件侧补「不在 DSH 目录里的供应商保存时移除」（目录读不到时不清配置）；vendor 全量 **8411 passed / 16 skipped**、插件 **129/129**。**桌宠瘦身一轮（2026-11-27，D51，vendor `v4.4.0-whale.11`，用户逐条点名的删除面）**：① 「生小肥鱼」多开入口退役（单宠化：`AppShell.spawn_pet` 与托盘「生成 / 恢复 slot0」都只恢复 slot0；内部 slot 机制保留，旧活跃清单/子宠档案仍可读）；② 「快捷启动」菜单域与编辑面板删除；③ 「黄金回旋」点击玩法删除；④ **DeepSeek 余额能力整块退役**（点击显示余额 / 自动刷新 / 峰谷档 / 消费统计 / 岛余额段 / `island/balance.py` / `agent_link/cost.py` / persona 余额文案）；⑤ 「随桌宠启动 dsh 服务」两行与自动拉起链删除（右键/托盘的手动启动保留）；⑥ 「灵动岛 / 直播捕获 / 跨屏」三张**功能卡**删除（`FeatureSpec` 移除 ⇒ 门控恒真，设置行与岛本体原样保留）；用户误输入的「常规设置里的直播捕获」**未删**。**灵动岛整体退役（D52，2026-11-27，vendor `v4.4.0-whale.12`）**：用户口径「灵动岛我不要，全删」——`pet/island/` 整包、`sys_monitor.py`/`gpu_monitor.py`/`net_monitor.py`/`fps_permission.py`、游戏帧率采集链（`game_fps`/`fps_monitor` + 随包 `resources/presentmon/` 与 `scripts/verify_presentmon.py`、构建门与 `--add-data` 接线、`THIRD_PARTY_NOTICES.md` 的 PresentMon 小节）、岛聊天与隐藏气泡重定向、撞岛物理接线、设置页「桌面组件」域与全部岛设置行（11 域 → 10 域）、`dynamic_island.*`/`island_metrics`/`game_fps_*` 配置键全部删除（存量读取即丢弃；`network_info_menu_enabled` 保留）；台账 D52。**五项交互 / TTS 收口（D53，2026-11-27，vendor `v4.4.0-whale.13` + 插件 M4 tts row）**：① 功能徽标「需要桌宠大脑」→「对接」（天气/抽签/待办/节日等本地联网仍「联网」）；② 功能卡拨动即标「待重启生效」，说明条点名「关掉语音输入后 F9/F10/F11 与语音按钮要重启后才失效」（模块开关仍是严格重启生效）；③ DSH 连接口令眼睛按钮（明文/密文）；④「念出回复」统一覆盖 AI 对话 / 文件解读 / 截图提问 / 看看屏幕（视觉管线回复进同一 `ChatService` 完成订阅，关着时不发任何 TTS 请求）；⑤ **TTS 配置迁 DSH**：插件 `tts` row 从占位行变真实现（`openai-speech` 协议、`ttsChain` 有序主备、`POST /pet/v1/tts` + `GET /pet/v1/tts/{key}.mp3` 内容哈希缓存、档级 D22 闸门、Plugins 行配置页 `dsh-pet-suite#pet-suite-tts`），桌宠 `pet/tts/dsh.py` 为链首、本地 TTS 仅兜底（语音域「合成后端（本地兜底）」+ 指向 DSH 的说明）；插件 138/138 绿、vendor 全量 pytest 7056 passed / 16 skipped。**发声渠道收口 + 菜单点外关闭（D54，2026-11-28，vendor `v4.4.0-whale.14`）**：① 语音设置拆「语音合成」（新开关 `voice_chime_use_plugin_tts`：开=插件合成排链首、失败退本地；关=只发本地链）与「本地语音引擎」（edge/sapi，doubao/mimo 与 D53 的 dsh 本地覆盖键退役；凭据组按需出现）两卡——`TtsProvider.in_settings` + `tts.settings_providers()` 让插件合成不占引擎下拉；② 桌宠/托盘右键菜单点外自动关闭兜底（`OutsideClickDismissFilter`，半透明无边框 popup 抓取不可靠；按下在菜单树外或应用失活即收整棵树；新增 `tests/test_menu_outside_dismiss.py` 6 例）；全量 pytest **7036 passed / 16 skipped**——conftest 加 `gc.freeze()` 稳定化（quick_chat 切角色用例 4/4 崩原生：gc 触发点被收集期对象推进、踩中历史遗留悬垂引用；切片/单跑全绿，本体待根治）。**菜单点外关闭真机生效（D55，2026-11-28，vendor `v4.4.0-whale.15`）**：D54 的应用级过滤器实机无效——本进程外点击（桌面/别的程序）不进本进程，且只有弹窗可见时应用本就 Inactive（无失活跳变无事件）；补 `NativeMenuDismissHook`（WH_MOUSE_LL 低级钩子：菜单可见期间装、全关即卸；按下落在可见菜单原生窗口之外 → Queued close 全部可见菜单、点击照常放行；生命周期按 Show/Hide singleShot 自愈复核，pending 复位 try/finally；只在 platformName==windows 装真钩子）。单测 10 例 + 真机探针（SendInput 注入：点桌面关 / 点菜单内不关 / 钩子装卸干净）ALL PASS。**右键卡顿根修 + 提权开关（D56，2026-11-28，vendor `v4.4.0-whale.16`）**：① 右键弹菜单卡顿根修——D54/D55 每菜单应用级过滤器是二次方税（构建期 38K 次过滤调用 ≈108ms），重构为 `_AppOutsideClickGuard` 进程级单例并合并 D55 钩子 Show/Hide 自愈触发，菜单重建 139ms→24ms（6×，offscreen 基准）；② 常规→应用启动新增「以管理员权限运行」（`run_elevated` 全局键默认关、win32-only、重启生效）：`pet/elevation.py` 在 ``pet/__main__.py`` 任何锁之前分流，ShellExecuteW runas 重启自己，拒绝授权 = 显式留痕降级运行；文案钉死诚实口径（提权≠防误杀，正解是信任区加白+申诉；代价：授权弹窗 + UIPI 拖放失效）。**拒绝授权即取消启动 + 重置合一 + 配置导入/导出（D57，2026-11-28，vendor `v4.4.0-whale.17`）**：提权授权点否=取消启动（exit 2，非降级）；重置双按钮退役改单一「重置设置…」（双面重置、位置回默认落位、对齐指令单条全局）；侧栏新增配置导出/导入（并排一行；JSON 整份导出；导入只收已知键、version 永不导入、二次确认；按钮无图标无省略号以守住 200px 侧栏令牌——带图标并排会把侧栏撑到 253px、720 紧凑窗必裁切）。**真机交付实测提权链路全通（gate/日志/窗口），并抓到 D56 防环守卫失效——ShellExecuteW runas 不继承调用方环境变量（探针三验，§9 #55），防环标记改走 argv**。**agent 联动恢复桌面端优先（D58，2026-11-29，vendor `v4.4.0-whale.18`）**：用户裁定 D41 的「桌面端出局」只限 **DSH 连接侧**；联动（报告 agent 工具状态的观察者，默认联动电脑版）恢复上游语义——在线判定候选端口回 `{19387, 3080, 38080}` + 端口全 miss 时以「桌面端进程在跑」旁路兜底（harness_launcher **只读**恢复进程检测：EnumProcesses + 映像名匹配；拉起/注册表/启动目标保持删除态），桥接插件安装面恢复包含 desktop profile；设计稿 D58 行。**Web 朗读按钮完成（2026-11-29，D59，插件侧）**：用户裁定不建独立包——设计稿「浏览器半只能挂根 row」的约束在 D44 单包组件化后已由核 bundle 满足；`client/webtts.mjs` 挂 `conversation.chat.assistant-actions`（契约照 dsh-mimo-tts 先例，`package.json` 补注入 `dsh-client-ui-chat`）+ `client/speech-text.mjs`（清洗/切段与桌宠 `chat_reply_voice` 同口径，绕开服务端 600 字截断）；再点停止；tts 组件关 = 按钮不渲染，失败显式报错（红线 7）；真浏览器实测：turnTail 探针证注入链路、错误路径渲染、组件开关显隐（插件 149/149；完整出声验收待账户额度恢复 + ttsChain 配置，§17-34）。**M5 第一刀完成（2026-11-29，D60，插件侧）：QQ OneBot 11 文本闭环**——范围裁定 = QQ 先行 / OneBot 11 传输优先（NotRainMeow）/ 插件主动连正向 ws / 只做文本；`qq-gate.ts`（OneBot 11 事件解析 CQ+segment 双形态、trust 分级 owner/group-other/dm-other、D23 闸门 @触发+冷却+单群窗口+忙线 owner depth-1 待办、≤50 字钳制）+ `qq-onebot.ts`（正向 ws 客户端、token Bearer+query 双写、指数退避重连、action echo+10s 超时）+ `qq.ts` 实装（管线 = parse→trust→gate→D22 未绑档静默丢→prompt 入队 `pet-qq-<message_id>` 幂等→ChatHub 非 HTTP 收集器 ChatSink→回复；**红线 3 首次接线**（群他人 wrapUntrusted）；生成失败显式回复）+ `GET /pet/v1/qq/status` + 客户端 `QqConfigPage`（`dsh-pet-suite#pet-suite-qq`，状态卡 10s 轮询 + 表单，voice 模式禁用标后续刀）；**boot 装载竞态**（cordis 并行 fiber 让 qq 先于 core 跑）改有界轮询等 core（100ms×50）不再同步 throw；mock 端到端全通（`test/fixtures/onebot-mock.mjs` 零依赖 RFC6455：连接→主人私聊显式回复→群 @ 静默丢 unbound 计数→failnext 留痕；会话树出现「鲸鱼娘｜default｜QQ 私聊」）+ 真浏览器配置页渲染/保存/热更新停传输/patch 持久化实测（插件 191/191 绿；真机 NotRainMeow 联调待 §17-35）。**当前下一步 = M5 后续刀（官方 Bot 传输 / QQ 命令解析）或 M1.5 蒸馏 + 设置卡或 live 组件**（M3 收尾补测：带窗实机麦克风/热键点按 + 四窗并行压测，列为 M4 前置）；真实麦克风/吞键实机点按（§17-20）；MiMo 识别质量待用户充值（§17-24）。**M5 第二刀完成（2026-11-29，D61，插件侧）：QQ 语音链（silk）**——D13 转码链第②位做实：`src/silk.ts`（silk-wasm 3.7.1 双向 + 24k→16k 线性重采样 + 44 头 WAV + `resolveFfmpeg` 显式→PATH→显式报错 + mp3→PCM16k ffmpeg 管道，本机用 .venv 内嵌 imageio-ffmpeg 零系统安装）；**输入（D21）**= record 段三形态（base64:// / file:/// / http(s)://，10MB 拦截）→ silk→16k WAV → 复用 core sttChain（与 `/pet/v1/stt` 同口径：D22 档级闸门成功才 commit、60s 超时、空转写显式报错）→「【语音转写】」进会话，顺序 decide（含**群语音限频** `voicePerGroupPerMinute` 出厂 3，owner 豁免）→ resolve → **幂等先行**（重放不重复转写/计次）→ 转写；转写失败 owner 显式报错/群静默丢；**输出（§11.2）**= 回复 → TTS（slotId 档映射，与 /pet/v1/tts 同款）→ mp3 → ffmpeg → PCM16k → silk → `base64://` record 段；text+voice 先文后语、voice 只语音，**任何语音失败显式降级补文本**（红线 7），错误分支不语音化；连带修复 `buildFrameFromPending` 丢 record/@ 段（主人语音待办重放不再退化/不被 at-required 丢）；客户端三模式全启用 + 新增「单群每分钟语音转写上限」「ffmpeg 路径」+ 状态卡群语音窗口；mock 增 `voice` 注入与 record 回执落地 %TEMP%；新增 `scripts/make-voice-sample.mjs`（SAPI→ffmpeg→silk 真样本）。插件 **211/211** 绿（真 silk-wasm 往返 + 真 ffmpeg 转码 + 假 STT/TTS 注入）；活宿主 E2E：SAPI 样本语音 → funasr-local 转写「你好，金鱼娘（ASR 同音），请报告一下今天的天气。」进会话、群语音无 @ 被 at-required 拦、带 @ 未绑档 D22 静默丢计数（转写前拦截零出网）、生成错误分支纯文本（watchdog 180s + turn/error 两形态）；真浏览器新字段渲染 + 保存往返（3→5→patch 落盘→热更新→回 3）（真机语音形态对比待 §17-26，record 路径待额度+TTS 链 §17-35）。**§9.4 通道旋钮接入生成链完成（2026-11-29，D62，插件侧）**：`channelDefaults` 真正生效——knobs.ts 纯函数解析链（出厂矩阵→通道配置→scope 覆盖，逐键溯源）+ agentbind 执行面（search off = 工具 allow 摘除 + 显式 deny `web_search/web_fetch`；auto/always = 搜索工具进 allow；always 另由 persona 区每轮注入先搜后答指令；reasoning = 档级显式 effort > 通道默认走 `agent.model.select`）+ `store.knobs` 粘性覆盖 + `/pet 搜索|推理` 命令（中文命令名被平台拒 → /pet 子命令 + ASCII 别名）+ `/pet 状态` 旋钮行；宿主调研定案（§9 #59）：**宿主无 searchMode 概念、prompt 请求 5 字段不带旋钮、`tools.restrict` 是唯一 per-agent 搜索面**。插件 **226/226** 绿；活宿主实证：patch 矩阵生效（QQ 私聊状态 off/low）→ 推理覆盖落盘+审计+留痕 → 清除回退 → 搜索覆盖同链路。行为变化：pet/web 通道出厂 auto → 桌宠会话搜索工具从不可见变可见（按需，凭据门控）。**M1.5 第一刀完成（2026-11-29，D63，插件侧）：记忆蒸馏全链**——设计稿先补 §10.1（蒸馏落地方式）再写码；`TurnCollector` 从 qq.ts 迁 chat.ts（SSE 外的生成消费方共用）；`src/distill.ts`：喂料只认 owner 入口（pet-*/qq-private；群/dm/live 永不进——红线 3 保守化）、seq 游标按会话记、自动窗口只处理今天之前（「次日凌晨补昨日」，手动含今天）、7 天积压最老优先不静默丢、每档常驻隐藏蒸馏会话（「鲸鱼娘｜<档>｜记忆蒸馏」，丢失重建）绑链首模型、JSON 双产物容忍解析（L2 同日覆盖 / L3 superseded）、失败 lastStatus:'error'+审计显式留痕（红线 7）；触发 = distill.enabled（**出厂 false**，用户裁定）×（dailyAt 04:00 || 攒够 40 条）+ 手动 `/pet 记忆 提炼`（群入口显式拒绝；失败 6h 静默窗防 tick 刷审计）；**注入面** = agentbind persona 区尾部【记忆】段（recall 昨日+今日摘要 + 近 5 条事实，空零噪音，蒸馏写入下一轮自动生效）；设置页五页签→六页签（「记忆蒸馏」）；`TurnCollector` 迁移后 qq 回归全绿。插件 **243/243** 绿；活宿主 E2E（真浏览器）：GUI 命令通道 `/pet 记忆 提炼` ack → 隐藏蒸馏会话真实创建（侧边栏可见）→ ACCOUNT_QUOTA 显式 error 留痕（store+审计+`/pet 记忆 状态`「上次失败」）→ 设置页保存往返 patch 落盘 + revision 0→4；**§9 #60（slash 命令不经 prompt 通道，只走 GUI 命令 RPC）+ #61（ctx.interval 需 inject 'timer'，插件用 setInterval+unref+disposer）**；真蒸馏落盘待额度（§17-35 同口径）。**M1.5 第二刀完成（2026-11-29，D64，插件侧）：档/卡编辑器（M1.5 收官）**——设计稿先补 §9.2.1 再写码；`confirm.ts` 抽出共享码空间（命令与 API 同源 60s TTL 一次性）；SlotManager 补 `renameSlot`/`setMainCard`/`updateCard`（version+1），删档清记忆内聚进 `deleteSlot`（deps.memory）；`admin.ts` 三端点 `POST /pet/v1/admin/slots|cards|bindings`（op 路由 + 确认码两段式：无码 confirm-required → UI 显码 → 带码重发；400/409 分面）；overview 增 `cards[]` + `ttsChannels[]`；TTS 执行面 `applyTtsBinding`（TtsRingConfig 加 channelId、绑定环提首 + voiceIds[0] 音色、环缺失回退原链 + warn、缓存键前应用，无绑定档零变化）；客户端 SlotsOverview → SlotsEditor + CardRow + ConfirmPanel（新建/改名/主卡/模型目录下拉联动/能力开关四行/入口绑定/卡库全字段/确认码 alertdialog）；TtsFields 绑定行字段名 bug 修复（voiceId/channel → channelId/voiceIds）。插件 **261/261** 绿；活宿主真浏览器全流程：建档（继承主卡）→ 改名 → 能力开关落盘+审计 → 删档确认码（946310 → 执行 → 审计）→ 卡编辑 v1→v2 → 删卡 usedBy 显式拒绝 → 模型绑定保存/清除（卡头实时更新）；`setReload` 残留被页面显式报错当场抓到（红线 7 首功）。TTS 真机出声待额度（§17-35）。**M5 第三刀完成（2026-11-29，D65，插件侧）：QQ 文本命令解析**——用户三选一裁定（命令解析 / 官方 Bot 传输 / live 插件半）+ 全形态裁定；commands.ts 抽纯命令层（`matchPetCommandText` 全形态 + `runPetCommand(deps, ctx{entry, notify?}, input)`，GUI handler 变薄包装零变化）；`PetCoreService.distill` 上服务面（DistillService 创建前移）；qq.ts handleFrame 在 gate 前插命令拦截（owner 私聊免 @ / 群 @ 必需 / 名单外不进这段=按普通消息 untrusted 静默忽略；回复直达 QQ 不走 maxReplyChars 钳制、不占 D23 闸门/幂等）；`counters.commands` + 状态卡计数行。插件 **271/271** 绿（基线 261 + qq-command 10）；活宿主 mock E2E：`/pet 状态` 状态卡直达零 LLM、`/角色 列表` 裸中文、群 @ 换绑生效（审计 slot.rebind）、群他人命令形态 untrusted 进生成（「生成失败」= LLM 路径实证）、确认码两段式删档（级联解绑 + 会话归档审计）、`/pet foo` 用法说明；真浏览器状态卡「命令 N（D65）」渲染。官方 Bot 传输留 M5 收尾（需 appid+secret）。**M6 前置完成（2026-11-29，D66，插件侧）：live row 插件半**——用户三项裁定（插件半一刀 + 谢礼 LLM 生成 + 敏感词可配内置底表），设计稿先补 §13.1（三处实现裁定：关注随礼物窗 p0 / 被抑制弹幕暂不写上下文 / 主人弹幕记忆张力留裁定）；`src/bilibili.ts`（B 站弹幕 ws 客户端：社区协议 blivedm 同款、匿名 uid=0 protover=2 zlib、30s 心跳 + 人气记账、OP=5 帧四字节头 + ver=2 zlib 递归拆包、指数退避重连、事件归一 danmaku/gift/guard/follow、未知命令忽略计数；**getDanmuInfo 强制 wbi 签名已实现**——nav 匿名 -101 容容忍 + mixin 混排 + md5 签名 + web_location=444.8 + buvid 主站引导 + -352 清缓存重试一次，配方与真浏览器抓包对照验证）；`src/live-gate.ts`（纯状态机：敏感词内置底表+可配只拦弹幕 → 抽样 owner 绕 → 冷却 owner 豁免 → 忙线只拦 p2，礼物/主人豁免）；`src/live.ts` 重写（三窗管线：DANMU_MSG→p2 / owner UID→p1 / 礼物·上舰·关注→p0 谢礼指令；`pet-live-<seq>` 幂等；桌宠在线门 `clients(30)` 空 = 暂停全部生成只计数；弹幕环形缓冲 `danmakuWindow()`；回复落会话无新端点；`GET /pet/v1/live/status` + registry）；agentbind bindDeps 加 `liveWindowOf` + personaTextFor 尾部【弹幕】段（只 live:* 入口，`<untrusted>` 包裹，空零噪音）；客户端 LiveConfigPage（`dsh-pet-suite#pet-suite-live`：房间号/主人 UID/抽样率/冷却/上限/窗口条数/敏感词/三谢礼开关/speak + LiveStatusCard 5s 轮询连接态/人气/在线门/计数/窗口预览/最近回复，404 显式提示）。插件 **312/312** 绿（基线 271 + 41：bilibili 15（帧编解码/事件归一/API 注入/wbi 签名形状/-352 重试）、live-gate 10、live 12（三窗映射/prompt 形状/D22/在线门/忙线/落会话/reconfigure/缓冲）、client-ui 4）；活宿主：profile patch 启用 → row「运行中」→ 状态面全字段 → 真网链路 room_init ✓ / 签名 ✓ / getDanmuInfo **-352 指纹级风控拦**（显式报错含口径 + 退避重连留痕）→ 在线门（无头=离线暂停、带 x-pet-client-id=online true）→ 真浏览器 LiveConfigPage 渲染 + 保存往返（danmakuWindow 6→patch→还原 10）+ 状态卡实时错误显示；**端到端弹幕→生成待 §17-36 风控路径裁定（§9 #62 判别矩阵）**。**M6 live 桌宠半表达侧完成（2026-11-29，D67，vendor `v4.4.0-whale.19` + 插件一行）**：用户裁定只做表达侧（§17-36 中继留下一刀）；`pet/live_relay.py` 新模块（`_LivePollWorker` QThread 3s 轮询 + 指数退避、`LiveArbiter` P0>P1>P2 同级 FIFO、seq 游标**首轮只定位尾部不回放**、只吃 assistant 行、积压超页有界补齐、speak 快照 fail-soft、provider 随连接配置就地重建——顺带修掉 `_provider` 属性遮蔽同名方法的实做 bug）+ DshProvider 加 `list_sessions`/`live_status`（组件关 404→None）+ `ChatReplyReader.feed` 加 source/priority（**无参主人路径逐位一致**；同源连发只替换该源未播句、跨源按优先级稳定共存不得作废更高优先级、正在播不打断）+ 气泡分源（show_text/show/show_bubble 加 accent：边框 + 来源徽标三套出厂配色，每次 show_text 无条件重挂徽标样式表防残留，sticky 存/清/恢复）+ 功能门 `FeatureSpec('live')`（联动组第三批、requires chat、config_keys **刻意空**、**不进 MIGRATION_BASELINE**——test_features 按当年预案改子集断言）+ AppShell 双闸接线（`_live_relay_wanted` = 模块 ∧ DSH enabled；启动 + 两处设置保存路径 + 退出收口四处 `_sync_live_relay`/`_release_live_relay`；`_present_live_reply` = 气泡（徽标+accent）+ speak 快照 ×「念出回复」双闸投喂 reader）。插件一行：LiveStatus 加 `speak` 回传。测试：test_live_relay 19 条 + reader 多源 6 条 + 气泡 accent 3 条 + 受影响面四处同步（13 模块钉住）；**活宿主 offscreen 真 E2E：轮询 → live/status online:true，停轮询 35s → online:false（轮询即在线心跳双向成立）**；顺带实证上一宿主进程 B 站 ws **真连上收到 5 条弹幕**——-352 是间歇性指纹风控（§9 #62 更新），端到端真机出声待 §17-36。**quick_chat 悬垂引用根治完成（2026-11-29，D68，vendor `v4.4.0-whale.20`）**：D54 的 conftest `gc.freeze()` 拐杖摘除——两份只读探索定位同族根因（崩溃家族机理见 `docs/PR-REPORT-QT-LIFETIME-CRASH-FAMILY-2026-10-04.md` 实锤栈 + agent_link「跨线程 GC 删带连接 QObject 腐化事件队列」结论）；三处治理（产品行为零变化）：`ChatService._Worker` 过继 QApplication + `_release_worker`（discard+deleteLater，DeferredDelete FIFO 时序安全）——治「僵尸 QThread 每消息一只」（GlobalReceiver 强持 functor 连接 → 修复前既不被 GC 收也不被引用计数删）；`harness_launcher` bridge 治派发栈内 `holders.clear()` 自毁的真 UAF；`_UpdateBridge` 过继 + 旧 bridge deleteLater；新 `test_chat_worker_lifetime.py` 4 条；**复现实测：D54 崩点今日不复现（裸全量旧代码无 freeze 零原生崩溃，分配漂移）**，判据 = 确定性回归 + 修复后裸全量无 freeze 全绿（**7092 passed / 16 skipped，20:29 零崩**，= 7088 基线 + 4 条新回归）；新平台事实 **§9 #63**。**live 表达面收尾完成（2026-11-29，D69，vendor `v4.4.0-whale.21` + 插件三字段）**：兑现 D67 两项显式后置（裁定 4 弹幕气泡合并 + 三套 accent 色写死）——① 配置面归插件 live row（与 speak 同口径：配置归插件、呈现归桌宠）：`live.ts` 加 `bubbleMerge`（出厂 true）/`bubbleMergeWindowMs`（出厂 2000 clamp 0–10000）/`bubbleAccents` 三色（normalize 校验 `#rgb/#rrggbb` 非法逐键回退出厂）三个 volatile 字段 + `LiveStatus.presentation` 回传（api.ts 透传直达 `/pet/v1/live/status`）+ LiveConfigPage 合并 checkbox/窗口毫秒/三色输入；② 合并 = p2-only presenter 侧合并窗：`live_relay.py` `_refresh_speak` 泛化 `_refresh_presentation`（fail-soft，初值 = D67 行为回归锁）+ `_merge_buffer`/`_merge_timer=QTimer(self)`（singleShot 带父，D68 家族纪律）——首条 p2 起窗、满 3 条即冲刷、冲刷折叠一个 `LiveReplyEvent`（text `\n` 拼接元数据取最后一条）走原 on_reply，P0/P1 插队零特殊处理，`stop()` 冲缓冲不静默丢；`ACCENT_BY_WINDOW` 降级出厂默认 + `accents()`，`app.py` 仅 accent 取值一行改走 relay。插件 **315/315** 绿；桌面 test_live_relay 21→**33**（现有 21 条零改动全绿 = 初值回归锁实证；执行期抓到 voice.mjs 语法错误——tsc/单测双盲区，真浏览器拦下——与 `_release_live_relay` §9 #63 同族形状——relay 过继 app + deleteLater，设计稿 D69 裁定 3）+ 裸全量定稿 **7104 passed / 16 skipped**（18:44 零失败零崩）；真弹幕端合并呈现依赖 B 站放行（§17-36 间歇性）。**部署拓扑已定（设计稿 D14）**：桌宠=瘦客户端（个人电脑），DSH=常开机/WinServer；组网优先，禁止裸 HTTP 公网。**部署形态已定（D14/§17-17/D41，2026-11-24 最终）**：**Windows/Linux 统一 `dsh web`**（web profile + 常驻服务，Windows 可由桌宠拉起/任务计划），**桌面端不纳入**（不装 pet-suite、不探测其端口；本机 desktop profile 已恢复原状；vendor whale.6 已删除启动目标/探测/菜单/设置项，探活候选一度只剩 3080/38080——D58 起恢复 `{19387, 3080, 38080}`（agent 联动的只读检测；连接侧仍不探测，拉起/注册表保持删除））；手机/PC 浏览器同一会话（服务端会话）；~~开发/验收唯一宿主 = `pet-probe`~~（2026-11-25 双 home 后改为 whale home web profile，见下）。部署硬基线见 [服务器部署教程.md](服务器部署教程.md)（v0.4）。`dsh web` 独立启动验证已完成（设计稿 §17-18）。**DSH_HOME 双 home 隔离（2026-11-25，用户裁定"完全独立、零会话共享"）**：鲸鱼娘整套系统切独立数据根 `DSH_HOME=%USERPROFILE%\.dsh-whale`（profiles/sessions/storages/pet-suite store/凭据全套独立，实测会话只落 whale home、旧 `~/.dsh` 零增长）；profile 固定 `web`（`dsh web` 默认 profile），pet-suite 配置在 `profiles/web/cordis.patch.yml`（workspacePath = `C:/Users/<用户名>/Documents/whale-workspace` + chatChain 链首 + sttChain 双环）；`pet-probe` 留在桌面侧 `~/.dsh`（用户裁定"给桌面版的 pet-probe"）；启动脚本 = [scripts/start-whale.cmd](../scripts/start-whale.cmd) / [.sh](../scripts/start-whale.sh)。实踩记录：patch 只对被加载 profile 生效（写错 profile 时 dump 看得见、运行时读不到，§9 #44）。

---

## 1. 项目是什么

把现有桌宠（`MerZlin/dsh-pet-indesktop` v4.4.0，MIT，已 fork 分叉自养）改造成 **DSH 原生**形态：

```
DSH = 唯一大脑（会话 / 人格 / 记忆 / 模型 / 工具）
桌宠 = 壳（渲染 + 播放 + 触发）
QQ 官方 Bot + QQ OneBot(NotRainMeow) + B 站直播 = 通道插件
```

- 交付物是一个 DSH 组合包 **`dsh-pet-suite`**（core / tts / qq / live 四 row + web-tts 独立包），桌宠侧只做"换后端"改造。
- 目标体验：桌宠、手机 QQ、DSH Web 背后是**同一个人、同一份记忆**；群聊 / 私聊 / 直播的记忆默认**完全隔离**。
- 组件图见设计稿 §1；决策记录（为什么这样做/不做）见设计稿 §2（D1–D11）。

---

## 2. 工作区地图

```
鲸鱼娘/
├ AGENTS.md                ← 工作区级 Agent 指南（改桌宠时另有 vendor/ 里的上游规范）
├ HANDOFF.md               ← 交接快照（历史，状态以本文为准）
├ UPSTREAM.md              ← fork / 对齐政策（必读 §10 前）
├ docs/
│  ├ DEVELOPMENT.md        ← 本文
│  ├ DSH原生人格与多通道-设计稿-v1.0.md   ← 设计权威（v0.1 已删除，差异痕迹见设计稿 §18）
│  └ 服务器部署教程.md      ← 部署硬基线 + 安装步骤（v0.4：Windows/Linux 统一 dsh web + DSH_HOME 双 home；§5 步骤骨架，实机命令待部署期补齐）
├ vendor/dsh-pet-indesktop/ ← 上游桌宠源码（git clone，main = v4.4.0 + 1 个元数据提交）
│                            remote 已改名 upstream；改桌宠必须遵守其 AGENTS.md
├ mimo-pkg/                ← dsh-mimo-tts 源码：最小 DSH 插件完整形态（host 半 + client 半
│                            + cordis.patch.yml + locale），web-tts row 的起骨架参考
├ prime-memory-pkg/        ← dsh-prime-memory 0.26.66 源码 + ENGINEERING-NOTES.md 踩坑手册
│                            §9 待验证清单多条可在此就地核答案
├ pet-probe/               ← M0 探针插件 dsh-pet-probe（package/=插件本体，test/=纯函数单测，
│                            link-probe.cjs=Windows junction 兜底工具；实测记录在其 README）
├ pet-suite/               ← M1 core row dsh-pet-suite（package/=插件本体：src/*.ts + dist/，
│                            client/voice.mjs=浏览器半（语音按钮 + STT 行配置页），
│                            test/=106 条纯函数单测；cordis.patch.yml=出厂 insert 层；
│                            数据面 = $DSH_HOME/pet-suite/pet-data.json + memory/）
├ ppy-readme.md            ← dsh-xiaomi-tts（音色工坊）README：开放 API、TTS 桥接首选路径（设计稿 D12）
└ tools/                   ← list_docs.js（在 DSH 安装 docs 内搜关键词）+ duet-stt-probe.mjs
                             （§17-23 否决证据：直连 duet 活路由复现"无转写下行"）
```

[fork-deltas.md](fork-deltas.md) 已建（2026-11-23 首条 = D27 音乐摘除；改 vendor/ 每笔必记）。
宿主（2026-11-25 双 home 收尾）：**鲸鱼娘 = 独立 home `%USERPROFILE%\.dsh-whale` 的 `web` profile**
（`profiles/web`：bundles=[dsh-base, dsh-web-app, dsh-pet-suite]，插件配置在 `cordis.patch.yml`）；
启动 = `scripts/start-whale.cmd`（Windows）/ `scripts/start-whale.sh`（Linux），端口 **3080**（= `dsh web` 原生默认，也是桌宠默认 base_url 与探活候选，双方零配置互通）。
**`pet-probe` 留在桌面侧 `~/.dsh`**（用户裁定「给桌面版的 pet-probe」），只作桌面侧协议验证/M0 历史证据，不再承载鲸鱼娘验收。
provider key 在 `<DSH_HOME>/.credentials.yaml`（whale home 与桌面侧**各一份、不共享**——双 home 的代价，事实 44），宿主启动自行加载，**不需要 shell 传环境变量**（事实 41）。
STT 凭据：MiMo = `XIAOMI_API_KEY`、Qwen 可选环 = `DASHSCOPE_API_KEY`（未存，§17-30 待 key 活测）——均已写入 whale home 凭据副本（双 home 前从 `~/.dsh` 拷贝）。

> **Windows link: 安装坑（2026-11-22 实测）**：pnpm 对 `link:` 依赖建 symlink 会 `os error 5`（拒绝访问），且每次全新 install 都会重试。兜底 = 先手工建 junction/symlink（`pet-probe/link-probe.cjs`）再 `pnpm install`；lockfile 已就位时 pnpm 会接受现有链接。

---

## 3. 本机环境（2026-11-21 实测）

### 3.1 已就绪

| 组件 | 版本 | 位置 | 用于 |
|---|---|---|---|
| git | 2.56.0.windows.2 | PATH | fork 管理 |
| Node.js | v26.13.0 | `D:\environment\nodejs` | 插件开发 |
| npm / pnpm | 11.20.0 / 已装 shim | 同上 | 装 DSH CLI、构建插件 |
| **DSH Host（桌面侧）** | **0.2.2-rc.5**（= npm latest，精确同版） | `D:\Program Files\DeepSeekHarness\`，profile=`desktop`，个人使用（2026-11-24 起**不纳入本项目**，D41） | 仅桌面版个人数据 |
| 鲸鱼娘宿主 | 0.2.2-rc.5（start-whale 脚本钉死） | `%USERPROFILE%\.dsh-whale\profiles\web`（`dsh web`；bundles=[dsh-base, dsh-web-app, dsh-pet-suite]） | 本项目唯一宿主 |
| 桌宠安装 | E:\Program Files\dsh-pet-standalone-webm-chat | PyInstaller onedir | M2 联调 |
| **桌宠素材** | `%APPDATA%\dsh-pet-standalone-webm-chat\characters\shenshen`（1.5 GB，`2.0.0-base-640x360` + `frameseq`） | ✓ 完整 | M2 渲染 |
| winget | 可用 | PATH | 补装 Python/ffmpeg |

**DSH desktop profile 已装 bundles（历史记录，2026-11-24 起不纳入本项目）**（读自 `profiles/desktop/package.json`）：
`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@xrn1997/dsh-session-delete 0.9.0`、`dsh-mobile-plugin 0.5.96`、`dsh-ops 0.5.5`、`dshmarket 1.75.0`、`dsh-win-pwsh7`、**`@dsh-pet/bridge`**（link 到桌宠安装目录 `E:\...\_internal\integrations\dsh-pet-bridge`；该 profile 的 pet-suite 集成已于 2026-11-24 完整回退，桥也不应再装——`_real_profiles()` 已排除 desktop）。

> 三条重要的现成证据（对应设计稿 §17）：
> ① patch 层（`cordis.patch.yml`）已使用 `agent-default-model` + `reasoningEffort: high` —— 证明 `reasoningEffort` 配置键在 0.2.2-rc.5 上真实可用（§17-15）；
> ② `@dsh-pet/bridge` 已随桌宠链接进 profile —— 它的源码既在桌宠安装目录，也在 `vendor/dsh-pet-indesktop/integrations/dsh-pet-bridge/`，core 的 SSE 状态事件要复刻什么，读它的发射逻辑即可（§17 状态通道）。
> ③ host 是桌面端 Electron 的**子进程**、无系统服务/计划任务、全部端口绑 `127.0.0.1`（2026-11-21 实测，**历史证据**；桌面端已于 2026-11-24 出局）—— 桌面端退出即全下线、跨机不可达；独立常驻（`dsh web`）与 LAN 绑定是 §17-17/18 的验证项。

**360 安全卫士干扰（2026-11-23 实测，M3 轮）**：本机 360 会对 AI 助手的部分工具调用弹窗（触发面：`taskkill -F` 强杀进程树、`npx`/node 起宿主监听端口、pnpm 写 profile 目录等），**60 秒内无人确认即自动阻止**——用户不在电脑前时表现为"一次性、莫名失败/超时"。AI 助手对策：①失败先原样重试一次再深入诊断（一次性失败优先怀疑拦截，持续性失败才是代码 bug）；②高危强杀/重启宿主类操作合并、减少次数；③长效解 = 用户把 `F:\code\鲸鱼娘` 工作区 + node/python/DSH 进程加入 360 白名单（信任区）。

### 3.2 缺口与补法

| 缺口 | 影响 | 补法 |
|---|---|---|
| ~~Python 3.11 未安装~~ → **已装（2026-11-21）**：venv 在 **`F:\code\鲸鱼娘\.venv`**（3.11.9，依赖 `pip install -r vendor/dsh-pet-indesktop/requirements.txt` 装入其中） | — | **调用纪律**：本机另装有 Python 3.15 且它是 `py` 启动器与裸 `python`/`python3` 的默认值——**开发一律走 `.venv\Scripts\python` 或 `py -3.11`，禁止裸 `python`**。为什么钉 3.11：上游 CI 全平台钉 3.11（`.github/workflows/build-*.yml`）、安装包内嵌 python311.dll——fork 纪律 = 运行环境与上游完全一致；不追最新 CPython（编译型依赖与 PyInstaller 的 wheel 支持滞后数周~数月，且现有改造零新语法需求） |
| ffmpeg 不在 PATH | 桌宠开发用 `imageio-ffmpeg` wheel 即可自足（安装版内嵌 0.6.0 实证）；TTS silk 转码才需要系统 ffmpeg | 可 `winget install Gyan.FFmpeg`（M4/M5 前补） |
| `dsh` CLI 不在 PATH | 插件安装/管理命令 | 用 `npx -y @deepseek-ai/dsh <cmd>` 或 `pnpm dlx @deepseek-ai/dsh <cmd>` |
| ~~profile 是 `desktop` 不是设计稿示例的 `web`~~ | **已作废（D41）** | 历史：本机曾一律 `--profile desktop`。**现行**：鲸鱼娘 = `DSH_HOME=%USERPROFILE%\.dsh-whale` + `scripts/start-whale.*`（`web` profile）；桌宠默认连 `127.0.0.1:3080`，脚本端口同为 3080 |

---

## 4. 关键路径速查

| 什么 | 路径 |
|---|---|
| 桌宠源码（fork 基座） | `F:\code\鲸鱼娘\vendor\dsh-pet-indesktop`（main = v4.4.0，tag `59c8bda3`） |
| 桌宠上游规范 | `vendor/dsh-pet-indesktop/AGENTS.md`（改桌宠时必读，与工作区根 AGENTS.md 同源） |
| 素材包 | `%APPDATA%\dsh-pet-standalone-webm-chat\characters\shenshen\`（manifest + `frameseq/`） |
| 桌宠运行配置 | `%APPDATA%\dsh-pet-standalone-webm-chat\config.json` / `config-slot-*.json` |
| 鲸鱼娘 web profile（现行） | `%USERPROFILE%\.dsh-whale\profiles\web\`（`cordis.patch.yml` = pet-suite 配置：workspacePath/chatChain/sttChain） |
| 鲸鱼娘启动脚本 | `scripts/start-whale.cmd`（Windows）/ `scripts/start-whale.sh`（Linux）——DSH_HOME 写死 `.dsh-whale`，端口 3080 |
| 桌面侧 profile（个人，历史） | `%USERPROFILE%\.dsh\profiles\desktop\`（D41 起不纳入本项目；桌面侧 `pet-probe` 亦在此 home） |
| bridge 源码（两处同物） | `vendor/dsh-pet-indesktop/integrations/dsh-pet-bridge/index.js` ≈ `E:\...\_internal\integrations\dsh-pet-bridge\index.js` |
| DSH 安装 | 桌面侧 `D:\Program Files\DeepSeekHarness\`（Electron；内部文档在 `resources\app.asar`，用 `npx @electron/asar` 提取后再搜）；CLI 侧走 `npx -y @deepseek-ai/dsh@0.2.2-rc.5`（npx 缓存 `%LOCALAPPDATA%\npm-cache\_npx`） |

---

## 5. 组件划分（摘要，全文见设计稿 §3）

组合包 `dsh-pet-suite`，装一次，按 row 独立启停：

| row | 必装 | 职责 |
|---|---|---|
| `core` | ✅ | 会话/历史、人格作用域（每轮注入）、workspace 边界、记忆、附件层、视觉路由、多模态、语音识别（STT 链 MiMo chat-audio 主 → whisper 备；可选 `dashscope-multimodal`（Qwen-Audio-3.1-ASR），duet 已实测否决出局，D17/D19/D39）、**模型链可排序 + 档级绑定（D20）**、**Web 语音输入按钮（D25）**、状态事件、`/pet/v1` API |
| `tts` | — | 自研服务层 + 分层供应商（设计稿 D12：音色工坊桥接首选，edge-tts + openai-compat 内置兜底）、主备链、缓存、`/pet/v1/tts` |
| `qq` | — | 官方 Bot + OneBot 11 双传输、闸门 + **群节流/忙线抑制（D23）**、silk 转码（出）、**QQ 语音输入转写（D21）** |
| `live` | — | B 站弹幕 ws、谢礼/谢关注、抽样接话 |
| `web-tts`（独立包） | — | 桌面 Web GUI 的 🔊 按钮（DSH 打包机制要求：浏览器半只能挂根 row 裸包名） |

规则：缺 `core` 时其余 row 拒绝挂载；每 row 异常自行捕获，互不拖垮。

---

## 6. 接口规范（摘要，全文见设计稿 §5/§11/§12）

### `/pet/v1`（版本化，所有请求带 `client_id` + 一次性 token）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/pet/v1/health` | `{ok, version, coreReady, rows:[...], auth, revision}`（`revision` 含 volatile 配置变更计数，2026-11-25） |
| GET | `/pet/v1/card` | 当前角色卡版本与摘要 |
| POST | `/pet/v1/sessions` | 按通道取/建当前会话 `{channel: pet\|qq-private\|qq-group:<id>}` |
| GET | `/pet/v1/sessions/{id}/messages?before=&limit=` | 历史分页（倒序游标） |
| POST | `/pet/v1/sessions/{id}/messages` | 发消息 `{text, client_msg_id}` → SSE 流式返回 |
| POST | `/pet/v1/sessions/{id}/attachments` | multipart 上传 → `{attachment_id, ...}` |
| POST | `/pet/v1/sessions/{id}/voice` | 语音输入（D17）：multipart（WAV + 可选截图）→ core STT（转写链按设置页配置：`openai-chat` / `dashscope-multimodal`（Qwen-Audio-3.0/3.1）/ `whisper-transcriptions`，D19/D39/D43；duet 已实测否决）→ 用户消息 → SSE 同 `messages`；STT 失败显式报错不入会话 |
| POST | `/pet/v1/tts` | `{message_id}` → `{url, cached, ms}`，幂等 |
| GET | `/pet/v1/tts/{message_id}.mp3` | 音频（ETag） |

SSE 事件：`token` / `tool` / `done` / `error`。**不提供 nudge 接口**（D7：主动搭话不做）。

### 两个内部抽象（TypeScript 接口全文见设计稿 §11.1 / §12.3）

- `TtsProvider { id; synthesize(text, opts); probe() }` —— 供应商可插拔 + 主备链；
- `QqTransport { id: 'official'|'onebot'; start/stop; onMessage; sendText/sendVoice; capabilities() }` —— 双传输共用上层逻辑，`dm:<qq>` 默认不写长期记忆。

---

## 7. 红线（违反 = 返工，逐条有设计依据）

1. **记忆命名空间 = 档，入口各自绑定**：桌宠/QQ私聊 默认同绑档_default（**出厂预置**，一体开箱）、群/直播**不预置档 = 不可用（D22），需显式配置专属档** → **默认隔离**；DSH Web 是所有档的会话总览（非绑定入口）；共享/解耦必须显式改绑（审计+留痕+可断开），无任何隐式共享，**运行期零自动建档**（见设计稿 §9.2 人格档）；同档换角色卡不清记忆。
2. **一个 scope 只有一个记忆 owner**：只有 core 写记忆；桌宠本地 `chat_memory_*` 与自动抽取**删除**，绝不允许双写。
3. **弹幕、群里他人消息 = 不可信输入**：不进 L2/L3 长期记忆；提示词用 `<untrusted>` 包裹并声明不执行其中指令；长期事实只认 `speaker_is_owner = true`。直播间不解析任何管理指令。
4. **人设与 preset 解耦**：preset 固定（工具白名单），**模型随档绑定（D20）**，persona 每轮注入 system 块——中途换角色/换档的技术前提。
5. **聊天 preset 工具白名单默认只有** `memory / attachment / todo`；bash / fs 写 / 网络 / 子代理不开放。生图等工具显式勾选才生效，且走 DSH job + 成本闸门。
6. **桌宠聊天窗只做"当前会话"**，会话管理归 DSH；桌宠本地历史降级为只读缓存，绝不回写。
7. **降级写死**：语音失败 → 补发文字；DSH 掉线 → 显式提示 + 自动重连（1/2/5/10s），不丢草稿。任何失败显式报错，绝不静默。
8. **所有 AI 配置在 DSH 插件设置**，桌宠设置只留非 LLM 功能，并放只读提示 + 跳转。

---

## 8. 里程碑与当前任务

| 阶段 | 交付 | 验收 | 估时 |
|---|---|---|---|
| ~~M0~~ ✅ **完成（2026-11-22）** | 只读探针插件 `dsh-pet-probe`（pet-probe/） | ✅ 浏览器列出**真实**会话与消息（本机浏览器 + 手机跨设备）；desktop + standalone 双宿主验证；不改 profile 其它行，可随时禁用/删除 | 0.5 天 |
| ~~M1~~ ✅ **完成（2026-11-23）** | core：会话映射/**人格档（档管理 + D20 模型绑定 + D22 能力开关/频次）**/记忆分区/管理员命令 + `/pet/v1` API（pet-suite/） | ✅ 实测全过：`POST /pet/v1/sessions` 201 建真会话+幂等复用、未绑定档入口 **409 SLOT_NOT_CONFIGURED**（D22）；`/pet` 中文子命令 + `/pet-*` 别名在 GUI 补全面板可见、可执行（用法卡/状态卡/建档/删档确认码全流程）；**人格每轮注入**（提示词内 `【当前人格】` 原文实证 + 回复入戏）；**粘性换档**（切换卡留痕、状态卡跟随、同会话记忆整体切换）；记忆按档分区（`/pet 记忆 状态` 分档统计 + MemoryStore 单测）；**D20 模型绑定**：档绑模型 → `model/selection` 事件 + 下一轮 request header 换模型（SEQ146 deepseek）；档无绑定 → 链首回退（chatChain[0]，SEQ172 回 glm）；TTS 绑定 live 验测随 M4 | 5 天（实际含平台调查 ≈ 1.5 天有效工作量） |
| **M1.5** ✅ **完成（两刀：D63 蒸馏 job 全链——L2 日摘要 / L3 事实抽取写回 MemoryStore + 【记忆】注入面 + /pet 记忆 提炼 + 设置页蒸馏页签；D64 档/卡编辑器——「档与入口」页签可编辑 + TTS 绑定接执行面）** | LLM 蒸馏 job + 档/卡设置卡 UI（自定义 client 半） | 蒸馏 job 落盘 + `/pet 记忆 状态` 条数增长（**管线全链已验；真蒸馏落盘待额度，显式错误路径已验（D63）**）；设置页可编辑档/卡/模型/TTS（**✅ D64 真浏览器全流程：建档/改名/能力开关/删档确认码/卡编辑 v+1/usedBy 守卫/模型绑定往返；TTS 真机出声待额度**） | 2 天 |
| **M2.1** ✅ **完成（2026-11-23）** | music 模块摘除（D27）：`pet/music/` 9 文件 + 接线 25 文件 + music 9 配置键 + winrt/pycaw 依赖面整体摘除 + bench 脚本清理；设置页标签 `display_music`→`display`；`v4.4.0-whale.1` | ✅ ruff 全绿；全量 pytest 相对基线零新增失败（基线 4 failed = balance 节日数据 2027 ×2 + memory 归档 round-trip 上游既有 ×2，环境性）；`import pet.app` 761→453ms；台账 [fork-deltas.md](fork-deltas.md) D27 + vendor docs/PR-REPORT-MUSIC-REMOVAL-2026-11-23.md（三份证据 + INDEX 登记） | 0.5 天 |
| **M2.2** ✅ **完成（2026-11-23）** | 插件侧 `POST /pet/v1/sessions/{id}/messages` → SSE（token/tool/done/error；chat.ts 管道：TurnGate 状态机 + ChatHub 仲裁 + 幂等去重）| ✅ 实测全过：SSE 事件序列完整（token×N UTF-8 正确 → `done{reason,turn}`）；`tool` 事件 call/result 配对（callId/isError/arguments 截断）；token gate（无/错 token 401、health `auth.mode:token`）；幂等（同进程内存表 + **跨重启会话日志兜底扫描**均实测）；404 映射外会话 / 409 SLOT_NOT_CONFIGURED（D22）/ 400 校验；**附带修复 M1 红线 5 机制缺口**（restrict 未知名 throw → 整条失效全工具裸奔；改交集 + fail-closed 零工具，request/header 实证无 tools 字段） | 0.5 天 |
| **M2.3** ✅ **完成（2026-11-23）** | 桌宠 `DshBackend`（HTTP+SSE 换后端，`v4.4.0-whale.2`，14 文件 +746/−8）：`DshProvider` provider 兼容接缝（ChatService._Worker 零改动）+ 开窗拉 DSH 历史（本地只读缓存，红线 6）+ 三窗 provider 注入（主窗/旧窗/快速对话）+ 设置"DSH 连接"区（红线 8，全套治理登记）+ 插件侧删档级联 DSH 会话归档（slots.ts archiveSession） | ✅ 对真实宿主实测：health/会话解析（复用 pet-ai|default）/SSE 流式/人格回复「你好呀，小鲸鱼陪着你～」/历史拉取 4 行入缓存/断线空态显式标注；断流→`DshBackendError` 显式报错（红线 7）；插件 58 测试 + vendor dsh 专项 25 + chat 域回归 + settings 治理门禁全绿；四窗并行结构成立（独立 ChatService/worker，主窗+快速对话共用 pet-ai 会话），逐窗压测随 M3 附件接入一并做；全量回归终值 4 failed / 8619 passed / 16 skipped = 基线 4 条逐一同类零新增（全量进程存在上游 session_store 环境性 flake，拆分跑法与判定见 vendor PR 报告回归表） | ~2 天（实际 ≈ 1 天） |
| **M3** ✅ **完成（附件 + 语音三端，2026-11-24）** | 附件通道（D30 探针 + D31 插件 + D32 桌宠 `whale.3`）✅；语音 STT 插件侧（D33：§17-23 duet 否决 → `stt.ts` 主备链 + `/pet/v1/stt` + `/voice`）✅；语音桌宠侧（D34：`voice_input.py` 状态机/录音器/控制器 + `send_voice` + F9/F10/F11 裸 F 区热键 + `voice_input` 功能门 + chime 录音静音，`whale.4`）✅；Web 语音按钮（D35：纯 JS 浏览器半 + `/pet/v1/stt` 带 session_id 的 D22 闸门 + 浏览器 cookie 鉴权，插件 95/95 绿 + 真浏览器挂载实测）✅；交互改版（D37/D38，whale.5：F9 录音中取消丢弃、F10/F11 结束录音再发送、录音期气泡常驻、录音上限可调 10–240s 且到上限整段取消；Web 录音中 ✕ 取消 + 到上限整段取消，vendor 28 条 + 插件 98/98）✅；**STT 扩展（D39，2026-11-24：MiMo 官方文档对齐 + Qwen-Audio-3.1-ASR 可选环 `dashscope-multimodal`，插件 102/102）** ✅ | 拖入 txt/pdf/图片均正常（已实测附件端到端）；语音链路三端代码+单测+活宿主透传全通（MiMo key 已送达，账户余额 0 → 402 透出，D36）；**待带窗实机**：真实麦克风录音→转写→填入、热键吞键实测（§17-20），MiMo 识别质量待充值（§17-24）；Qwen 环待 `DASHSCOPE_API_KEY` 活测（§17-30） | 3.5 天 |
| M4（tts row ✅ D53；桌宠播放 ✅ D53/D54；Web 朗读 ✅ D59；**余 = QQ / live 组件**） | tts row + 桌宠播放 + Web 朗读 | 喇叭 2–4s 出声，二次点击 <200ms（出声与缓存命中待账户额度恢复 + ttsChain 配置后复验，§17-34） | 2 天 |
| M5（第一刀 ✅ D60：OneBot 11 文本闭环；第二刀 ✅ D61：QQ 语音链 silk（语音输入 D21 + 语音输出 §11.2 + 群语音限频）；✅ D62：§9.4 channelDefaults 接入生成链（search/reasoning 落 agent + /pet 搜索/推理 scope 覆盖）；第三刀 ✅ D65：QQ 文本命令解析（全形态插件内自解析，owner 私聊免 @ / 群 @ 必需 / 名单外静默 / 确认码同码空间）；余 = 官方 Bot 传输） | qq row（NotRainMeow + 三模式 + silk + 语音输入 D21 + 群节流 D23） | 文本闭环 mock 端到端已验（显式降级可见）；**语音输入活宿主实测已验（SAPI 样本 → funasr-local 转写进会话，D61）**；**channelDefaults 矩阵活宿主生效（QQ 私聊 off/low + scope 覆盖粘性，D62）**；**命令解析活宿主 mock E2E 已验（全形态直达回复/零 LLM/换绑生效/名单外 untrusted/确认码删档，D65）**；群语音限频/幂等/降级单测全覆盖；真机 NotRainMeow 待 §17-35（语音形态对比 §17-26）；record 输出路径待额度+TTS 链（§17-35⑤）；群节流/忙线窗口生效（D23，单测+mock 已验，真机待 §17-28） | 3–4 天 |
| M6（插件半 ✅ D66；桌宠半表达侧 ✅ D67；表达面收尾 ✅ D69；端到端真机验收待 §17-36） | live row 插件半：B 站弹幕 ws 客户端（社区协议 + wbi 签名 + buvid 引导 + 退避重连）+ 节流状态机（敏感词内置底表/抽样/冷却/忙线抑制）+ 三窗管线（`live:<房>:p0/p1/p2`，D22 零自动建档）+ 谢礼 LLM 生成 + 桌宠在线门（clients(30)）+ 弹幕环形缓冲 + agentbind【弹幕】注入 + `GET /pet/v1/live/status` + LiveConfigPage；**桌宠半（D67）**：`pet/live_relay.py`（3s 三窗增量轮询 + seq 游标 + 退避 + `LiveArbiter` P0>P1>P2）+ **轮询即在线心跳** + `ChatReplyReader` 多源优先级（礼物 P0>主人>弹幕 P2，正在播不打断）+ 气泡分源（来源徽标 + 三套出厂配色 accent）+ 功能门 `FeatureSpec('live')`（不进 MIGRATION_BASELINE）+ AppShell 双闸 + 插件 LiveStatus `speak` 回传；**D69 呈现面**：插件 `bubbleMerge`/`bubbleMergeWindowMs`/`bubbleAccents` 三 volatile 字段 + `LiveStatus.presentation` 回传；桌宠 p2-only 合并窗（首条起窗/满 3 条即冲刷/折叠一个事件走原 on_reply，P0/P1 插队零特殊处理，QTimer 带父）+ accent 取值走 `relay.accents()`（配置归插件、呈现归桌宠，AppShell 零改动） | 活宿主：row 挂载/状态面/真网 API 链（room_init ✓ → 签名 ✓ → -352 显式报错）/在线门（x-pet-client-id）/真浏览器保存往返；**D67 offscreen 真 E2E：轮询 → online:true、停轮询 35s → online:false（心跳双向）**；**D69：插件 315/315 + test_live_relay 33（合并窗/cap/插队/回归锁/accents/fail-soft/计时器形状/过继守卫）+ 裸全量 7104/16 零崩**；弹幕→生成→桌宠出声 E2E 待 §17-36 裁定（D66 期间曾真连上收到 5 条弹幕——-352 为间歇性） | 3–4 天（插件半 1 天、桌宠半 1 天） |

M0–M1 不需要桌宠源码与 Python；M2 起需要（补齐 §3.2 缺口）。

**M1 平台事实（0.2.2-rc.5 实测，写插件必读）**：
1. **命令名只收小写 ASCII**（`/^[a-z][a-z0-9_-]*$/u`，dsh-commands 硬校验，无别名机制）；中文 UX 落地 = `/pet` 总命令 + 中文子命令（设计稿 §9.3 已修订）。
2. **带参数命令必须声明 `input: { hint }`**：客户端 matchEnter 对无 input 的命令只接受裸命令行，`/pet 档位 新建 X` 这种带参行会**静默掉进聊天**发给模型（无报错）——M1 首轮实测踩坑。
3. **per-agent 服务注册走 `agent.ctx` 属性访问**（`agent.ctx.systemPrompt.context(...)` / `agent.ctx.tools.restrict(...)`）：`ctx.get(name)` 拿到的是宿主单例，会在**全局层**注册（restrict 直接 throw "requires a scoped context"）。persona/text() 每轮现读 = 切换即时生效。
4. **`tools.restrict()` 要求 scoped context 且禁空 filter**，未知工具名会 throw——包 try/catch + 显式日志（红线 7）。
5. **`model.select()` = 会话级持久投影**（append `model/selection` 事件 + 切换注释消息），**下一轮生效**（本轮 header 在 pre-step 前已定）。
6. **插件 `ctx.logger` 输出对 boot.log 不可见**（宿主吞掉）——关键状态观测走自有 API（`/pet/v1/debug/*`）与会话日志（`session.v4.jsonl.zstd`，fzstd 可解）。
7. **`workspaceController.create({path})` 按 path 复用已有工作区**——API 建的会话落进既有工作区（workspace.json 的 sessionIds 可核）；会话标题会被 first-prompt-llm 自动标题覆盖手动 rename。
8. **standalone 部署 session-query 索引 `openAt: "never"`**——全文搜索 RPC 报 SEARCH_DISABLED，**精确读（listSessions/readSurface）不受影响**。
9. pre-step 感知变更用 **store.version 单一源**（mutate/putFrequency/audit 各 +1）+ volatile 配置 bump 之和；不要在 SlotManager 里散布 bump。
10. API key 组与模型目录：桌面 profile 里列的模型（deepseek-v4.1-flash-1017）在 apiling 该 key 组下 404 `model_not_found`——**模型 ID 要按实际 key 的可用组核对**。

**M0 实操要点（历史记录，2026-11-22 当时以桌面 profile 为宿主；D41 后现行命令见 §2 与 §4）**：
- 目标 = 坐实设计稿 §17 第 1、3 条：插件能在 `ctx.webServer` 注册自定义路由 + 能读到会话历史；
- 历史命令 `--profile desktop`（当时本机唯一在用 profile——**已作废**，现行 `DSH_HOME=.dsh-whale` + `web` profile）；
- 插件形态参考 `mimo-pkg`（package.json `dsh` 段 + `cordis.patch.yml` + host 半入口）；注意 `dsh.plugin.json`（prime-memory 式）与 package.json exports（mimo 式）两种清单风格都存在，M0 先跑通一种；
- 只读不改：probe 不得写 profile 其它行，验收后即可整体禁用/删除。
- 验收含**跨机**（设计稿 D14）：从另一台机器/组网客户端访问 `/pet/v1` 成功；顺手验证 `dsh web` 独立启动（host 生命周期，§17-17）。

---

## 9. 待验证清单（设计稿 §17 × 本机证据）

写代码前逐条过；标注含义：✅=本机已有现成证据可核、⚠️=M0/M 阶段必须实测、🔗=去哪核。

| # | 待验证 | 状态 | 去哪核 |
|---|---|---|---|
| 1 | 插件在 `ctx.webServer` 注册路由 | ✅ **M0 实证（2026-11-22）**：`webServer.register({kind:'prefix', path:'/pet/v1', handler(req,res)})`，inject `['webServer','connection','sessionQuery']`，dsh-duet 同款 | `pet-probe/package/index.js`（写法）+ DSH docs `subsystems/web-server.zh.md`（正式 API） |
| 2 | `attachment-local` 接口形状 | ✅ **M3.1 已实测（2026-11-23，D30；探针写通道已于 2026-11-25 审计删除）**：`ctx.attachments.saveImage/saveFile` + user content `{type:'image',attachment}` 引用形状（详见 #38）；M3.2 插件侧与 M3.3 桌宠侧均已完成 | `pet-suite/package/src/wire.ts` + §9 #38 + docs/fork-deltas.md D30-D32 |
| 3 | 会话历史入口：`session-query-sqlite` vs `session` service | ✅ **M0 实证（2026-11-22）**：`ctx.sessionQuery`（dsh-base 内含 sqlite provider）= 正路：`listSessions` / `readSurface`（当前 model surface，聊天显示用）/ `readTitleSnapshots`（标题折叠）/ `readSession`（全量原始日志）；`sessionController` 是 Host 遥控面（duet 在用），读写两便 | `pet-probe/package/index.js` + DSH docs `subsystems/session-query.zh.md` |
| 4 | preset 按白名单裁剪工具 | ✅ **M2.2 修订实证（2026-11-23）**：`ctx.tools.restrict({allow})`（scoped 层）——**M1 的"实证"是假阳性**：restrict 对 allow 里宿主未知的工具名会 **throw，整条 restriction 失效 → 全工具面裸奔**（默认白名单 memory/attachment/todo 在探针 profile 一个都不存在，pwsh 全套可见）；M2.2 修复 = 白名单先与 `tools.definitions()` 取交集（`intersectKnownTools` 纯函数），dropped 显式日志，交集为空 = 显式零工具（fail-closed）；生效证据 = request/header `config.tools` 字段缺席 + 模型不再见 pwsh | pet-suite/package/src/agentbind.ts + model.test.mjs + 会话日志 SEQ394 |
| 5 | SILK 转码（设计稿 D13 顺序：协议端自带 → silk-wasm → Python sidecar） | ✅/⚠️ **第②位 silk-wasm 已做实（D61）**：双向往返 + 24k 惯例 + 16k 重采样实证（§9 #57）；第①位协议端自带转码仍待真机对比（NotRainMeow 语音形态实测）；第③位 Python sidecar 不再需要（中段已自足） |
| 6 | edge-tts 本机连通性（含代理/VPN） | ⚠️ M4 实测 | 参见上游 `docs/NETWORK-PROXY-AND-VPN-2026-09-22.md` |
| 7 | 手机浏览器 + Tailscale HTTPS（麦克风/界面可用性/保活） | ⚠️ 部署期实测 | iOS Safari / Android Chrome 实测（设计稿 §17-7、D26） |
| 8 | 长任务进度回传粒度 | ⚠️ M1.5/M2 实测（M1 未用到 job 机制） | job 机制 + SSE `tool` 事件 |
| 9 | session 与 workspace 绑定/迁移 | ⚠️ 实测 | DSH docs |
| 10 | 每轮注入人设的挂钩（`agent/pre-step`） | ✅ **M1 实证（2026-11-23）**：`agent/pre-step` waterfall 存在且插件 ctx 监听可达（payload `{agent, messages, turn, step, signal, modelSelection}`，`next()` 必调）；persona 用 `agent.ctx.systemPrompt.context({name, order, interpolate:false, text})` 注册（text() 每轮现读），提示词内 `【当前人格】` 原文实证 + 回复入戏 | pet-suite/package/src/agentbind.ts + 会话日志 SEQ12（§8 M1 平台事实 3/5） |
| 11 | 官方 QQ Bot 语音格式/配额 | ⚠️ M5 实测 | 腾讯开放平台文档 |
| 12 | 本地 TTS 外部 HTTP 适配 | ⚠️ M4 实测 | GPT-SoVITS/CosyVoice 首字延迟 |
| 13 | BreezeBlue 直连 | ⚠️ M4 实测 | 错误码与降级 |
| 14 | 单轮裁剪工具表 | ✅ **M2.2 修订实证（2026-11-23）**：同 #4（M1 版"未知工具名会 throw 已包显式日志"只防了崩溃没防裸奔——日志经 ctx.logger 不可见，红线 7 形同虚设；现在交集 + fail-closed + `/pet/v1/debug/bindings` 的 `appliedToolAllow` 观测面） | 同 #4 |
| 15 | `reasoningEffort` 各适配器取值 | 🔗✅ 已佐证 | 本机 patch 层在用（§3.1）；仅剩"不支持时回退"待验 |
| 16 | 图片/视频消息限制 | ⚠️ M5/M3 实测 | 官方 Bot 富媒体上限 |
| 17 | 部署形态：**Windows/Linux 统一 `dsh web`（2026-11-24 最终裁定）** | ✅ **已裁定（D14/§17-17/D41）**：web profile + 常驻服务（Windows：NSSM/任务计划/桌宠拉起；Linux：systemd）；pet-suite 装进该 web profile（**开发/验收宿主 = whale home 的 `web` profile**；`pet-probe` 留桌面侧，仅历史探针）。**DSH 桌面端不纳入本项目**（不装插件、不探测端口、不拉起/终止；桌面端装了也不影响桌宠系统）。`dsh web` 不能服务 desktop profile（事实 18）→ 桌面端彻底出局；手机/PC 浏览器打开同一 Web GUI（服务端会话） | 设计稿 §17-17/D14/D41 + 服务器部署教程 v0.4 |
| 18 | webserver 绑定 LAN + token 分发 | ✅ **M0 实证完成（2026-11-22）**：`--host <LAN-IP> --trusted-host <LAN-IP>` 绑定成功（自带明文 HTTP 告警）；逐路由 `ctx.connection.requestRejection` 未认证 → 401（desktop 宿主与 standalone 一致）；`GET /?token=<启动令牌>` 303 发 HttpOnly cookie（`dsh-auth-*`）→ 带 cookie 全通；真实浏览器全链路 + **第二台设备（手机，家庭 LAN）实测通过**。health 设为免认证存活口。**发现：形态甲（桌面端）无浏览器登录面**——桌面宿主不暴露带 token 的启动 URL（launchToken 为 BrowserAuth 私有），浏览器口=mobile 插件设备密钥，与 D14 复审一致；跨机浏览器路径走形态乙（`dsh web`） | `pet-probe/package/README.md` 实测记录 |
| 19 | WinServer + 组网端到端 | ⚠️ 部署期实测 | DSH 装 WinServer（已确认）+ Tailscale + 桌宠/手机全链路 |
| 20 | 语音输入（D17）：QtMultimedia 打包收集、独占全屏下热键与麦克风 | ⚠️ M3 实测 | 打包实验 + 游戏实测（设计稿 §17-20） |
| 21 | STT 供应商连通性/中文效果/延迟 | ⚠️ M3 实测 | Groq Whisper / SiliconFlow SenseVoice / Azure 免费层（设计稿 §17-21） |
| 22 | STT 本地部署（VibeASR.cpp）：服务化形态/中文 CER/延迟/幻觉/内存 | ⚠️ M3 实测 | microsoft/VibeVoice-ASR-BitNet（MIT）+ VibeASR.cpp Windows x64（设计稿 §17-22） |
| 23 | STT duet 转写（协议提取/授权门/喂录音/限流）——**先于 M3 语音实现** | ✅ **M3.3 实测消解（2026-11-23，结论 = 否决）**：连接/授权/PCM 喂流/限流全通，但**用户转写文本永不下行** → duet 环出局，链改 MiMo 主备（事实 #40） | ~~`duet-pkg/`~~ + `tools/duet-stt-probe.mjs` + 设计稿 §17-23 |
| 24 | STT MiMo 兜底环：官方型号（`mimo-v2.5-asr`）/请求形状/Base64 10MB 上限/价格/中文效果 | ⚠️ **M3 部分实测（2026-11-24）**：官方文档核对（quick-start/usage-guide/audio/Speech-Recognition）——请求体只放 `input_audio.data` + `asr_options.language`（无 `format`），Base64 编码后 ≤10MB，插件已加 4/3 膨胀出网前拦截；key 已存凭据层并全链打通（`ringApiKey` D36），端点受理 `mimo-v2.5-asr` 到计费层 → **402 insufficient_balance**（用户账户无余额）；中文效果/延迟/价格口径待充值后补测 | 活宿主 `/pet/v1/stt` + 设计稿 §17-24 |
| 25 | 档级模型绑定实现钩子（pre-step 覆盖模型/缓存相互作用） | ✅ **M1 实证（2026-11-23）**：`agent.model.select()` = append `model/selection` 会话事件（持久投影），**下一轮 request header 生效**；档绑模型 → header 换模型（SEQ146）；档无绑定 → 链首回退 chatChain[0]（SEQ159 selection + SEQ172 header 回 glm）；provider 侧模型不存在时显式 404 model_not_found 错误卡（红线 7） | pet-suite/package/src/agentbind.ts + 会话日志（§8 M1 平台事实 5/10） |
| 26 | QQ 语音接收（NotRainMeow 文件形态/官方 Bot 支持/时长上限） | ⚠️ M5 实测 | NotRainMeow + 官方 Bot 文档实测（设计稿 §17-26） |
| 27 | 档级开关/频次执行（工具裁剪/计数持久化/不可用提示） | ✅ **M1 部分实证（2026-11-23）**：`composeToolAllowlist(白名单∩档能力)` 纯函数单测覆盖（imagegen/videogen 随能力开关裁剪）；`agent.ctx.tools.restrict({allow})` 绑定时应用（scoped 层）；频次 gate（cooldown/dailyLimit/双 0=不限）纯函数单测覆盖。**live 频次实测随 M4**（TTS 才有真实用量） | pet-suite/test/model.test.mjs + slots.test.mjs（设计稿 §17-27） |
| 28 | 群聊节流与忙线抑制（单群窗口/单群上限/指令丢弃） | ⚠️ M5 实测 | NotRainMeow 实测（设计稿 §17-28） |
| 29 | 窗口模型（直播三窗/桌宠三窗并行/私聊自动建会话/换绑切换） | ⚠️ M2/M5 实测 | 实现后按入口实测（设计稿 §17-29） |
| 30 | Qwen-Audio-3.1-ASR（DashScope 同步端点/响应形状/data URL/端点判定） | ✅ **部分实现（2026-11-24，D39）**：新增 `dashscope-multimodal` 形态——`POST {baseUrl}/services/aigc/multimodal-generation/generation`；`input.messages[].content[].input_audio.data` + `parameters.format/sample_rate`；响应 `output.sentence.text`（兜底 `output.text`）；Bearer `DASHSCOPE_API_KEY`。3.1 页面示例仅公网 URL；同族 Qwen3-ASR 文档明确 Base64 Data URL，本实现按 data URL 发送 → **待 key 活测**；官方页面判定按用户提供的 `platform.qianwenai.com` 文档站（旧"聚合站不可生产"注记作废） | pet-suite/package/src/stt.ts + test/stt.test.mjs + 设计稿 §17-30 |
| 31 | Web 语音按钮（插槽名/填入机制/secure context/采集质量） | ✅ **M3.4 实证（2026-11-24，D35）**：插槽 `conversation.input.activity`；填入 `inputActions.insertText(text, captureInsertion())`；鉴权 `ctx.connection.requestRejection`；采集 `MediaRecorder→decodeAudioData→OfflineAudioContext 16k→WAV`；**真实麦克风采集质量待带窗实机** | pet-suite client 半 + 设计稿 §17-31 |
| 32 | 远程采集面实测：手机端麦克风（duet 重写/Web 🎤）+ 朗读播放面确认；现状不深追 | ⚠️ M3 后实测（2026-11-22 裁定推迟） | 自家组件落地后手机实测（设计稿 §17-7 + §4 远程可达性纪律） |
| 33 | 实时 token 流监听（M2.2 依赖） | ✅ **M2.2 实证（2026-11-23）**：`agent/assistant-stream` 在 **agent scope 发射**（`this: Scoped<Agent>`，dsh-agent dispatch.ts 经共享 bus 派发）——插件层监听**必须 `{global: true}`**（宿主 `SessionAssistantStreamsListener` 同款注册式；不带 global 收不到帧）；payload = `{agent, frame}`；frame 形状：`start` 带 `turn`，`chunk`/`end` **只带 `attemptId`（无 turn）**——归属判定 = start 帧 turn 匹配时登记 attemptId，chunk 按 attemptId 放行；`chunk.chunk.type==='text-delta'` 才是正文（reasoning/tool-call delta 不上屏） | pet-suite/package/src/chat.ts + docs/architecture.md + dsh-agent/src/dispatch.ts |
| 34 | queue 模式会话事件序（M2.2 依赖） | ✅ **M2.2 实证（2026-11-23）**：`agent/inbox/spliced`（含 inserted[].source.rpcId）→ `turn/start` → … → `user/message`——**turn/start 先于 user/message 落日志**，SSE 落位信号必须用 inbox/spliced（user/message 兜底保留），否则 turn/start 仲裁时订阅尚未 landed、永远收不到流；session/event 全局监听（无需 global）实测可达 | 同上 + 会话日志 SEQ178-187 |
| 35 | `sessionController.prompt` 调用契约 | ✅ **M2.2 实证（2026-11-23）**：`prompt({requestId, sessionId, mode:'queue', content:[{type:'text',text}]}, signal)`——**signal 必传**（宿主 `@Remote prompt` 首行 `signal.throwIfAborted()`，缺省 = TypeError）；requestId 持久化在 inbox 输入上，以 `source.rpcId` 出现在 user/message / inbox/spliced 事件（幂等兜底扫描的锚点）；返回 = 入队回执（非回合结果） | dsh-duet 0.3.2 实跑源码（参考 clone 已移除）+ dsh-api-session-controller/src/index.ts |
| 36 | client_msg_id 幂等的持久兜底 | ✅ **M2.2 实证（2026-11-23）**：内存表防同进程重试；跨重启用 `sessionQuery.readSurface` 扫最近 500 事件找 `user/message` 的 `source.rpcId === pet-<client_msg_id>`（实测：上一 host 进程发出的 t4 在重启后正确识别为 duplicate）；readSurface 不可用时不阻塞发送（显式日志） | pet-suite/package/src/chat.ts + api.ts |
| 37 | `workspaceController.archiveSession`（删档级联依赖） | ✅ **M2.3 实证（2026-11-23）**：rc.5 存在该方法且返回 `{archivedSessionIds}`（dsh-duet 同版本插件实跑路径 `plugin.mjs:1238`）；可选参 `stopActivity`（先停回合/子任务，host docs）；pet-suite 用法 = 可选链调用 + 异步尽力而为（失败显式 error 日志，不阻塞删档，红线 7），删档审计 note 记录归档条数 | pet-suite/package/src/core.ts + slots.ts + dsh-duet 0.3.2 实跑源码（参考 clone 已移除） |
| 38 | 附件写入/引用协议（M3 附件通道依赖） | ✅ **M3.1 探针实证（2026-11-23，pet-probe attach-explore 对活宿主；该临时写通道已于 2026-11-25 审计删除，结论保留）**：写 = `ctx.attachments.saveImage({data: Uint8Array, mediaType: 'image/png'\|'image/jpeg'\|'image/webp'\|'image/gif', name?}) → ImageAttachmentRef{attachmentId: 'sha256:…'（内容寻址）, mediaType, bytes, width, height, name?}`，`saveFile({data, name?}) → FileAttachmentRef{attachmentId, name, bytes}`（随包 d.ts 实签）；引用 = user 消息 content 直接带 `{type:'image', attachment: ref}` / `{type:'file', attachment: ref}`（llm ContentBlockMap，**当前适配器 text-only 输出 → 只有 user 消息可带图**；FileBlock 由请求组装投影为 handle 文本）；插件直通 `prompt({content:[…]})` 即可，**不必走 web 客户端的 fileUploads 暂存流**；端到端实测：saveImage 1×1 PNG → prompt → 模型回复准确报出附件名/尺寸/sha256 前缀；**带图 user 行投影形状（M3.1 发现、M3.2 修复）**：user/message 的 content 直挂 `data.content`（与 assistant 的 message 包装不对称），修复前桌宠历史 user 行全空；宿主注入行（source.kind=time-context 等）投影需跳过 | 历史证据：pet-probe/package/index.js（attach-explore，已删）+ dsh-attachment/dsh-attachment-local/dsh-llm 随包 d.ts + pet-suite wire.ts |
| 39 | webServer prefix 分发 = 单胜者（多插件共存纪律） | ✅ **M3.1 实测（2026-11-23，两个方向都踩到）**：`webServer.register({kind:'prefix'})` 同前缀多注册时**只有一个 handler 拿到分发权**（先装载者赢），后者整段路由 404/405——probe 与 pet-suite 同挂 `/pet/v1` 互相遮蔽；共存插件必须用不相交前缀（probe 的 M3.1 debug 面改挂 `/pet-probe/debug`，配置 `legacyRoute:false` 关旧面） | pet-probe/package/index.js + 桌面侧 `~/.dsh/profiles/pet-probe/cordis.patch.yml`（历史 M0 配置） |
| 40 | duet realtime_v2 无用户转写下行（STT 用途否决） | ✅ **M3.3 §17-23 探针实证（2026-11-23）**：fork 客户端直连活路由（`wss://duet-router-acc.router.dsh-duet.com/ws?protocol=realtime_v2`，Authorization 头带 `publicServiceAuthorization`）连接面全通——握手/授权门放行、Int16LE 16k mono 80ms 分片喂 PCM 无限流；**但协议面没有任何用户语音的转写文本下行**：`response.output_text.delta` 是 avatar 的回复文本、`audio_text_delta_v1` 是口型对齐文本，用户语音的 ASR 结果云端内部消费不外吐 → 协议形状与 STT 用途根本不符，duet 环否决（D19 预案「实测失败自动跳过」生效，chat-audio 主形态顶上）；探针脚本 `tools/duet-stt-probe.mjs` | duet-stt-probe.mjs + dsh-duet 0.3.2 协议源码（clone 已移除；结论固化于此） |
| 41 | DSH 凭据全局层 `<DSH_HOME>/.credentials.yaml`（宿主自行加载） | ✅ **M3.3 实证（2026-11-23 / 2026-11-24 补全；2026-11-25 双 home 收尾）**：provider key（如 `APILING_API_KEY`）存**该 home 的** `.credentials.yaml`，宿主启动自行加载——**起 host 不需要在 shell 传环境变量**（此前 `APILING_API_KEY=<key> npx …` 的写法是对"key 在 Windows 用户环境变量"的过时记载，已修 §2）。**双 home 后两个 home 各一份、互不共享**：鲸鱼娘 = `%USERPROFILE%\.dsh-whale\.credentials.yaml`；桌面侧 = `~/.dsh/.credentials.yaml`。**文件形状（2026-11-24 实测）**：顶层 `version/records/refs` 三段，**插件可用的 `KEY: value` 明文在 `refs:` 段下缩进两格**；`XIAOMI_API_KEY` 已按此存入。**关键事实：宿主加载凭据 ≠ 导出进程环境变量**——插件只配 `apiKeyEnv` 时 `process.env[NAME]` 仍为空（首轮 401 的直接原因）；dsh-pet-suite 的 `ringApiKey()` 因此补了凭据文件兜底（D36） | `~/.dsh-whale/.credentials.yaml`（鲸鱼娘）/ `~/.dsh/.credentials.yaml`（桌面侧）+ pet-suite/package/src/stt.ts + DEVELOPMENT.md §2 修订 |
| 42 | 插件模块系统 = ESM（`type: module`）→ 禁 `require()` | ✅ **M3.3 实证（2026-11-24，D36）**：`package.json` 带 `"type":"module"`，`tsc` 产物是 ESM；**在 ESM 模块里 `require` 未定义**，若被 `try/catch` 包住会**静默降级**（stt.ts 凭据读取就因此空表 → STT 一直 401，掩盖两轮）。纪律：插件源码一律 `import * as x from 'node:…'` / `import.meta.url`，禁止 `require`；catch 里不要吞掉 ReferenceError 类结构错误（至少留日志或窄化捕获） | pet-suite/package/src/stt.ts（D36）+ package.json |
| 43 | Qwen-Audio-3.1-ASR（DashScope 多模态同步端点） | ✅ **D39 实现（2026-11-24）**：`POST {baseUrl}/services/aigc/multimodal-generation/generation`，`Authorization: Bearer $DASHSCOPE_API_KEY`，`X-DashScope-SSE: disable`；请求 `input.messages[].content[].input_audio.data` + `parameters.format/sample_rate`；响应文本在 `output.sentence.text` / `output.text`（无 `choices`）。官方 3.1 页面示例只给公网 URL；同族 Qwen3-ASR 文档明确支持 Base64 Data URL，本实现按 data URL 发送（**活测待 key，§17-30**）。官方模型页：5min 内短音频、RPM 600、输入 ¥0.8/M tokens / 输出 ¥2.7/M tokens | pet-suite/package/src/stt.ts + test/stt.test.mjs + 设计稿 §17-30 |
| 44 | DSH_HOME 双 home 隔离 + patch 生效面（2026-11-25 双 home 落地实测） | ✅ **2026-11-25**：① `DSH_HOME` 环境变量切独立数据根，`profiles/`、`sessions/`、`storages/`、`pet-suite/`（store）、`.credentials.yaml` **全部 home 内独立**——实测 whale home 建会话落 `--C-Users-<用户名>-Documents-whale-workspace--`，旧 `~/.dsh/sessions` 三目录零增长；② **`dsh web` 默认加载 `web` profile**，patch 只对被加载 profile 生效：配置写进未被加载的自建 profile 时，`--dump-config --profile <那个>` 显示正确但运行时读不到（表现为 `workspacePath 为空` → `session-resolve-failed`）——排障方向 = 先确认运行 profile 再查 patch；③ `--dump-config` 必须带 `--profile`；④ `cordis.patch.yml` 模板 `[]` 行不删 = 两 YAML 文档，loader 只读第一个（空数组）；⑤ 杀 `npx` 包装层会残留 node 子进程占端口（`EADDRINUSE`），需 taskkill 清干净 | `C:\Users\<用户名>\.dsh-whale\profiles\web\cordis.patch.yml` + scripts/start-whale.cmd/.sh + 服务器部署教程 v0.4 §0/§3/§4 + 设计稿 D14/§17-17 |
| 45 | 插件行配置页（`plugins.row.config`）三个必踩前提 | ✅ **2026-11-25 实机实证（D42）**：① keyed 槽位注册用 **`key`**（不是 `id`）：`ctx.slots.register({name:'plugins.row.config', key:'dsh-pet-suite#pet-suite-core'}, Page)`——用 `id` 会抛校验错误，**同一次 mount 里先注册的语音按钮也会一起消失**（排障信号）；② 页面拿到的 `form` 仅当宿主 settings 镜像里有 **ns === row id**（`pet-suite-core`）的命名空间，而该命名空间来自 `volatileForm(schema)`——**Config 里至少要有 `.volatile()` 字段**，否则 `describe()` 直接跳过（全局插件列表为空、form=undefined、按钮全 disabled）；③ 写 = `form.mutate([{op:'set', path:['sttChain'], value:[...]}], revision)`，落盘到 profile patch 的 user 段，**经 `loader/volatile-update` 热更新**（`/pet/v1/health.revision` 0→1→2 实测，不重启即生效） | pet-suite/package/client/voice.mjs + src/config.ts + dsh-settings/src/schema.ts（volatileForm）+ dsh-client-ui-plugin-manager/src/client/PluginManagerPage.tsx（formFor）+ dsh-experimental-client-ui-forge/src/client/mount.ts（key 写法参考） |
| 48 | 客户端 UI 的明暗主题（原生控件配色） | ✅ **2026-11-26 实测（用户报障）**：`<select>` 上写 `background: transparent; color: inherit` 时，**原生下拉弹层不继承 select 的背景**——深色主题下弹层是浅底、文字却是继承来的近白色（`rgb(249,250,251)`），**选项文字看不见**（`<option>` 计算值 `background: rgba(0,0,0,0)`）。修法 = 每个 `<option>` 显式带系统色 `style={{background:'Canvas', color:'CanvasText'}}`：它跟随页面 `color-scheme`（DSH 在 `<html>` 上设了 `color-scheme: dark|light`），明暗两套都自适应且**主题切换无需重渲染**（实测 dark→`#121212`/白字，light→白底/黑字）。**纪律**：插件客户端新增原生控件（select/option/date 等）一律显式给前景+背景（系统色优先），不要只靠 `color: inherit` + `transparent`；改完在明暗两套主题下各看一次 | pet-suite/package/client/voice.mjs（`optionStyle`）+ 设计稿 §4 设置归属 |
| 49 | 本地 STT：sherpa-onnx 进程内跑 FunASR SenseVoiceSmall（D46） | ✅ **2026-11-26 本机实证**：① 依赖 `sherpa-onnx-node@1.13.8`（N-API，按平台装 optional 包 `sherpa-onnx-win-x64` 等，**无 win-arm64**），`createRequire(import.meta.url)('sherpa-onnx-node')` 在 ESM 插件里可用，宿主 Node 26 直接加载；② 模型 = k2-fsa 导出的 SenseVoiceSmall int8（`model.int8.onnx` 239,233,841B + `tokens.txt` 315,894B，sha256 与 Coopanion 同源），ModelScope 主源 / HF 备源，落 `$DSH_HOME/pet-suite/models/<id>/`；③ 实测：载入 1.1s，6.6s 中文句解码 **~270ms**（2 线程，≈25× 实时），**常驻 RSS +约 380MB**；④ **坑：识别器必须进程级单例**——`SttChain` 是每请求新建的，若在其中 `new LocalStt()` 会每请求重载 239MB 模型（首版实测每次 1.5s）；改成模块单例后 0.32s/句；⑤ **坑：WAV 解析要按块遍历**——Windows SAPI 等工具会插 `fact`/`LIST` 块，44 字节定长头会 `Buffer.readInt16LE` 越界（实测 `offset out of range`），`decodeWavPcm16` 按块走 + 长度截断；⑥ 失败语义：本地环未装/失败 → 链自动降级到云端环，全链失败时把本地原因一起聚合进错误 | pet-suite/package/src/localstt.ts + stt.ts（SttChain）+ test/stt.test.mjs + `refs/Coopanion`（参考实现，已 gitignore） |
| 53 | 客户端列表编辑必须从**数据**派生，不能从**渲染结果**派生 | ✅ **2026-11-26 实机抓到（D49 改造时）**：`chain = source.map((item) => h(...))` 之后，事件处理器里 `chain.slice()` / `[...chain]` 拿到的是**本轮 VNode 数组**；把它写回配置会把 VNode 存进 `chatChain`，`provider/model` 全变 undefined，保存时被过滤成空链（界面上表现为「加一环后第一环变成请选择供应商」）。正确写法 = 处理器闭包里用 `source`（= `base.chatChain` 数据）做 slice/filter/展开。已在 `test/client-ui.test.mjs` 加静态护栏：聊天模型区块禁止出现 `chain.slice()` 与 `[...chain` | pet-suite/package/client/voice.mjs + test/client-ui.test.mjs |
| 50 | Windows 捕获排除（`SetWindowDisplayAffinity`）与直播捕获的连带关系（D48） | ✅ **2026-11-26 本机实证（offscreen + 假 user32）**：① `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE=0x11)` 让窗口对**所有**捕获 API 不可见——截图工具、录屏、OBS 窗口/显示捕获一视同仁，**没有「只排除截图」的粒度**；② 需要 Win10 2004+，老系统返回 False（按尽力而为静默处理，不阻塞显示）；③ 属性挂在 HWND 上：`setWindowFlag`（置顶/穿透）重建原生窗口后丢失，**每次 `showEvent` 必须重放**（与 `_set_windows_non_rude_hwnd` 同一先例）；④ 与 `stream_capture_mode`（直播捕获兼容）语义冲突但**不互斥**（用户裁定只警告）：两个开关同开时 OBS 看不到桌宠，设置行红字写明；⑤ 全屏穿透走「有效穿透 = 用户手动 OR 全屏穿透」二合一复合（**原「OR 光标隐藏」已随 D50 退役**），不动 `passthrough_decision` 真值表（加带默认值参数会牵连 `test_platform_passthrough` 的关键字调用）；⑥ 与「全屏时自动隐藏」同开时**隐藏优先**（D50 修正） | vendor `pet/platform_win.py` + `pet/window.py` + `pet/overlay_window.py` + `pet/overlay_shell.py` + `tests/test_window_privacy.py` |
| 51 | 宿主 llm 模型目录的读取形状（D49） | ✅ **2026-11-26 本机核对（`@deepseek-ai/dsh-llm` 0.2.2-rc.5 源码 + 类型）**：① `ctx.get('llm')` 宽容读取即可，**不必进 inject**（进 inject 会变成硬依赖，缺 llm 时整行拒绝挂载）；② `listProviders()` 同步返回 `{id, name}`；`listModels(provider)` 是 **Promise** 且可能触网（适配器做模型发现）——必须加超时（本实现 4s）并**单供应商降级**，失败只标该行 `error`，不影响其它供应商与整页；③ `listConfigurableProviders()` 是另一张表（可配置供应商目录），本实现不用；④ 客户端 bundle 侧有 `ctx.remote.llm.listProviders()`，但我们的客户端是纯 JS 挂 `__ModuleLoader__`、inject 面不含 `remote`，故走自己的 `/pet/v1/admin/models` 端点（同源 cookie 鉴权，与其他 admin 面一致） | pet-suite/package/src/api.ts（`buildModels`）+ src/hostservices.ts（`LlmServiceLike`）+ test/models.test.mjs |
| 52 | 设置页加行的连带面（`modern_settings_dialog.py`） | ✅ **2026-11-26 实测（D48）**：加一行窗口开关要同步五处，否则红：① `_write_config` 写回；② claim 装配表（不 claim 会落「待分类（开发期）」）；③ `test_settings_compat_layering.py` 的**精确行集合**；④ `test_config_schema.py` 的 `RELOAD_WHITELIST_SNAPSHOT` + `DEFAULTS_SNAPSHOT`（外加 `config.py` 的 `_bool_or_default` 归一）；⑤ `test_architecture.py` 的 `MODERN_SETTINGS_DIALOG_PY_LINE_BUDGET`（2636→2647，按文件既有惯例校准并注日期）。另外 `test_settings_ia_first_cut.py` 锁了「窗口与系统」组末行 = `cross_screen`（D50 前是 `cursor_hidden_passthrough` / `cross_screen` 两行，光标行已退役），新行必须插在 `cross_screen` **之前**；`test_settings_default_marks.py` 要求每个 ToggleSwitch 都能解析出可比默认值（行键 = 顶层配置键时自动回落） | vendor `pet/modern_settings_dialog.py` + `pet/settings_pet_controls.py` + 上述四个测试 |
| 54 | **退役一个功能的连带面**（D50 删「光标隐藏自动穿透」实测） | ✅ **2026-11-26 实踩**：删一个功能不只是删产品代码，还要同步四类面，否则红得莫名其妙：① **测试桩的 import**——删掉类名（`FullscreenCursorWatcher` → `FullscreenWatcher`）后四个测试文件 `from pet.overlay_peripherals import ...` 直接 ImportError，pytest 表现为 **48 个 collection error**（不是 48 个失败，容易误判成环境坏了）；② **只为该功能服务的辅助类一起删**（`OverlayVisibilityGate` 只服务 20Hz 光标探测表，留着就是死代码）；③ **精确快照**（`test_config_schema.py` 键表 / `test_settings_compat_layering.py` 行集合 / `test_settings_ia_first_cut.py` 末行 / `test_settings_overlay_copy.py` scope 键表）；④ **依赖该键的「平台闸门」用例**——`dialog.cursor_hidden_passthrough_check is None` 这类断言在属性不存在时变 AttributeError，要改钉**仍存在**的 Windows 专属开关（本处改 `fullscreen_passthrough_check` / `hide_from_capture_check`）。另：配置键**读取时丢弃**（`self.data.pop(key, None)`）比留默认值干净——功能没了，键就不该出现在快照里 | vendor `pet/overlay_peripherals.py` + 5 个测试文件 + 4 处快照 |
| 55 | **ShellExecuteW "runas" 提权链的平台事实**（D57 真机交付实测，Win11 26300） | ✅ **2026-11-28 探针三验**：① 提权子进程**不继承调用方环境变量**（显式设置的自定义变量在提权进程里读不到；APPDATA 等系统级变量不受影响）——基于环境变量的防环守卫在真实 UAC 下是空防，防环标记必须走 **argv**（D57 修复：`--dsh-pet-elevation-attempted`）；② 直拉 python.exe 时 **cwd 正确继承**（`-m pet` 可用），经 cmd.exe 包装则 cwd 落 **System32**（"No module named pet" 是包装层造成，非提权链缺陷）；③ 提权实例拿 gate/写日志/建窗全链正常；④ UAC 弹窗期间 ShellExecuteW **阻塞调用方**（进程对可见存活数分钟直至用户处置）；⑤ venv stub→基础解释器的进程对**不是双开**（任何 .venv python 都如此，Win32_Process 看到两条 `-m pet` 属正常拓扑） | vendor `pet/elevation.py`（常量注释）+ `tests/test_elevation.py` + 本轮探针脚本（%TEMP% whale-*.py，已清） |
| 56 | **cordis 并行 fiber 装载的行间依赖**（D60 实测）：同包多行**不保证 apply 顺序** | ✅ **2026-11-29 宿主启动实测**：bundle patch 的 insert 顺序是 core→pet→tts→qq→live，但启用 qq 行随宿主 boot 装载时报 `dsh-pet-suite-qq: core row 未装载（缺 petCore）`——qq 行的 apply fiber **先于** core 行跑了（此前 pet/tts 行没踩到是因为都是 boot 后经「包含的组件」开关热挂载，core 早已就绪）。修法 = 依赖 core 的子行对 `getPetCore()` 缺席做**有界轮询**（100ms×50=5s，等不到才显式放弃留痕），**不能同步 throw**——那会把装载竞态变成「本行永久未激活」（loader 记 `1 entry did not activate`，设置页组件显示已启用实则没挂载）。另两个连带实证：① 行配置页入口 = 插件详情页组件行的 `button[aria-label="配置 <模块名>"]`（`X_2TxG_rowOpen`），点组件行 LI 本体不导航；② `stop()` 这类清理方法里的定时器取消**必须走注入的 clearTimeoutImpl**，用全局 clearTimeout 会让注入时钟的单测漏杀（qq-onebot 单测抓到） | pet-suite/package/src/qq.ts（apply 轮询段）+ test/qq.test.mjs + test/qq-onebot.test.mjs |
| 57 | **silk-wasm 3.7.1 双向与 QQ 语音 24k 惯例**（D61 实测） | ✅ **2026-11-29 自证往返 + 活宿主实测**：① `encode(pcm_s16le, 24000)` / `decode(silk, 24000)` 双向零原生编译，0.5s 正弦 2159B、SAPI 4.66s 句 16.1KB；silk 流**无采样率头**（`#!SILK_V3` 裸流），解码采样率由调用方给——本刀按 QQ 惯例 24k，编/解两侧必须同率（不同率 = 变速变调，不是报错）；② **幂等检查必须先于转写**——同 message_id 重放若先转写会重复调 STT 并双计频次（handleFrame 重排后 hasSeen 在 transcribeVoice 之前）；③ record 回执是验语音输出的唯一观测点（mock 落地 %TEMP% + `#!SILK_V3` 头校验）；④ 本机 ffmpeg 不在 PATH，`resolveFfmpeg` 指到 `.venv/Lib/site-packages/imageio_ffmpeg/binaries/ffmpeg-*.exe`（imageio-ffmpeg wheel 内嵌）零系统安装即够 `mp3→s16le` 管道 | pet-suite/package/src/silk.ts + src/qq.ts（transcribeVoice/deliver）+ scripts/make-voice-sample.mjs |
| 58 | **SAPI（System.Speech）可作零依赖中文语音样本源**（D61 实测） | ✅ **2026-11-29 实测**：PowerShell `System.Speech.SpeechSynthesizer` + `SpeechAudioFormatInfo(16000, Sixteen, Mono)` 合成中文 → ffmpeg 转码 24k mono s16le → silk-wasm 编码 → funasr-local 转写还原「你好，金鱼娘（ASR 同音），请报告一下今天的天气。」——**4.66s 句全链 <2s**（本地环零出网）；SAPI 中文音色读专名有同音字偏差（鲸→金），验链路够用、验识别质量需真人录音 | scripts/make-voice-sample.mjs + pet-suite/test/fixtures/voice-sample.silk |
| 59 | **DSH 宿主无搜索模式概念：per-agent 控搜索/推理的唯一面**（D62 调研定案，0.2.2-rc.5 dist 实证） | ✅ **2026-11-29 宿主调研**：① 全库无 `searchMode`/per-session 搜索开关——`dsh-tool-web` 启用 = 注册层 Config（search/fetch 布尔）+ 步级准入门 `ctx.web.searchReady(provider)`（凭据检查，无网络调用；按模型路由选 provider：deepseek 路由→deepseek-official Messages 搜索，其余→deepseek-search-api）+ **`tools.restrict` 可见性（唯一 per-agent 面）**；② `SessionPromptRequest` 只有 5 字段（requestId/sessionId/mode/content/clientTimeZone），search/reasoning 都不走 prompt；③ reasoning 插件级唯一入口 = `agent.model.select`（持久事件 `model/selection` 投影），步内再提 effort 会被拒（"use agent.model.select() before step preparation"）；④ 官方 UI「网页搜索与获取」页只选 provider（`web.searchProvider`），无 on/off 开关、无 per-session 持久化；⑤ `web_search` 是继承工具（agent preset 子树挂 tool-web，base 层 disabled）——`restrictableNames` 可命名、restrict 交集生效 | pet-suite/package/src/knobs.ts + src/agentbind.ts（search 三态工具面）+ dsh-tool-web/src/{index,search,fetch}.ts + dsh-web/src/index.ts + dsh-api-session-controller/src/types.ts |
| 60 | **slash 管理命令不经 prompt 通道**：`POST /pet/v1/sessions/{id}/messages` 发 `/pet …`（连 `/help` 一样）直接进 LLM 生成路径，命令子系统不拦截 | ✅ **2026-11-29 活宿主实测（D63）**：whale 宿主上经 API 与 GUI 双路径对照——API POST `/pet 状态` `/pet 记忆 提炼` `/help` 全部走 agent 生成（额度用尽 → ACCOUNT_QUOTA 错误卡）；同一命令在 GUI 聊天框输入（textbox「/ 调用指令」）→ 命令 RPC 短路 → 注册的 handler 回执（「已启动档…蒸馏」），不经 LLM。**E2E 命令类验收必须走真浏览器聊天框**（M1 以来「Web GUI 命令实测」的真正原因）；QQ 通道若要命令解析须在插件内自解析（M5 后续刀已知约束，**D65 已落地**：插件内 matchPetCommandText + runPetCommand 全形态自解析，不经宿主命令通道） | pet-suite/package/src/commands.ts + dsh-commands（宿主命令 RPC 通道）+ dsh-client-ui 聊天输入框 |
| 61 | **插件周期任务别用 `ctx.interval`**（cordis timer 服务未声明 inject = boot 即死） | ✅ **2026-11-29 活宿主实测（D63）**：core apply 里调 `ctx.interval(fn, ms)` → `Error: cannot get property "timer" without inject`，**core row 整体拒绝激活**（webServer 正常起、/pet/v1 全 503——比 qq 的 boot 竞态更致命）；修法 = 插件自带 `setInterval + unref + disposer`（localstt 下载任务同款纪律）；若确要用 ctx.interval 须把 `'timer'` 加进 `inject` 数组 | pet-suite/package/src/core.ts（distillTick 用 setInterval+unref+disposer）+ @deepseek-ai/cordis/lib/index.js（getTarget） |
| 62 | **B 站弹幕接入三重风控（D66 实测，2026-11-29）**：`getDanmuInfo` 强制 wbi 签名 + 客户端指纹校验，纯服务端匿名当前不可用 | ✅ **真网判别矩阵**：① `room/v1/Room/room_init` 匿名直通（注意社区旧文 `room_information?id=` 已不存在——code=1000003 方法未找到，正确路径 = `room_init?id=`）；② `getDanmuInfo` 未签名 = code -352；按 bilibili-API-collect 配方实现 wbi 签名（nav 匿名取 img/sub key——**匿名 nav 返回 code=-101「账号未登录」但 `data.wbi_img` 照常下发**，不能按 code===0 判定）+ 主站引导 buvid3 + web_location=444.8，与真浏览器抓包对照验证配方一致；③ 但 Node 服务端（无 cookie / 引导 buvid / 完整浏览器 cookie 含 bili_ticket+gaia-vtoken）全部仍 -352，同 URL 浏览器回放 code=0 ⇒ 拦截在客户端指纹层（TLS/HTTP2），签名与 cookie 均不可救。空 token 直连 `broadcastlv.chat.bilibili.com/sub` 也被拒（1006）。**D67 更新（2026-11-29）：风控是间歇性的**——D66 期间同一宿主进程曾真实连上（authenticated=true）并收到 5 条真实弹幕，之后新进程又 -352；通过与否取决于出口指纹当时的信用，可行解的价值 = 提高通过率而非解锁。可行解（桌宠半带 token / bili_ticket+gaia 引导链 / 等风控放宽）待用户裁定（设计稿 §17-36）；插件侧已实现完整签名链 + -352 清缓存重试一次 + 显式报错说清风控口径 | pet-suite/package/src/bilibili.ts（signWbiQuery/mixinKeyOf/getWbiKeys/ensureBuvid）+ test/bilibili.test.mjs |
| 63 | **PySide6 无父子 QObject 的 C++ 生命周期完全悬空（D68 实证）**：functor 连接被 GlobalReceiver 强持（`lambda w=obj` → wrapper），「引用清零即析构」与「循环 GC 收走」都不成立——对象僵尸永生（每条消息漏一只 QThread）；但**派发栈内清最后一个引用**（singleShot context / queued 回调里 `holders.clear()` 式写法）会立即触发 shiboken 删 C++，连带删正在派发其事件的子对象（真 UAF，返回 `QObject::event` 即访问已释放内存） | ✅ **治理口径**：带线程/带排队事件/作 singleShot context 的 QObject 一律 **setParent(QApplication)（C++ 持有，`_adopt_to_app_for_gc` 同款）+ 释放走 `deleteLater`**——DeferredDelete 排在该对象全部已排队事件之后按 FIFO 送达，销毁时序安全；**绝不写「在回调里清最后一个引用」**；QThread 销毁前必须确认收尾完（`isRunning→wait(有界)→仍在跑就不删`）。实证三处：`ChatService._Worker`（僵尸 QThread）/ `harness_launcher` bridge（派发栈内自毁）/ `_UpdateBridge`；QThread 例外面：`frameseq_clip._shared_threads` 钉表、`agent_link._adopt_to_app_for_gc` 先例齐备 | pet/chat/service.py `_release_worker` + pet/harness_launcher.py `_show` + pet/app.py `_UpdateBridge` + tests/test_chat_worker_lifetime.py |
| 47 | `settings.section` 分区 id **不能与插件名同名**；可选组件 `disabled: true` 的开关面 | ✅ **2026-11-26 实机实证（D44）**：① 注册 `ctx.slots.register({name:'settings.section', id, order, label}, Component)`；**id 用 `'pet-suite'` 会渲染成空壳**——宿主已按插件名（`dsh-pet-suite` → `pet-suite`）预占同名 section 行且**不带组件**，列表槽渲染该行时 `entry===undefined` → 输出 `<div data-slot-error="settings.section"></div>`，**不抛异常、不打日志**（排障信号：导航有「鲸鱼娘」、内容空白）；改用 `pet-suite-settings` 后正常。② 同类坑：组件内部渲染异常也被插槽边界吞成空白（`SlotAssemblyError` 直接 rethrow、不落 console），故设置页各段自带 try/catch 显式报错（红线 7）。③ 可选组件 = bundle patch `insert` + `disabled: true`；插件页「包含的组件」逐个开关，写 profile patch 的 `- id: pet-suite-pet / disabled: false`，loader 热挂载，`/pet/v1/admin/overview` 的 `components[].enabled` 跟随；**`loader.entries()` 未必列出 disabled 行** → 状态面要「已知清单打底 + 实测行覆盖」 | pet-suite/package/client/voice.mjs + src/api.ts（buildOverview）+ src/pet.ts + dsh-client-ui-settings-general/src/client/SettingsRoot.tsx（`renderSlot('settings.section', …, {only: active})`）+ dsh-cordis-client-runner/src/client/guard.ts |
| 46 | Qwen-Audio-3.0-ASR 协议与 3.1 是否一致 | ✅ **2026-11-25 文档核对**：`qianwenai.com/models/qwen-audio-3.0-asr-flash` 与 3.1 页面**同协议**——同 DashScope 同步端点 `/services/aigc/multimodal-generation/generation`、同 `input.messages[].content[].input_audio.data`、同 `parameters.format/sample_rate`；换模型 id 即切换（`qwen-audio-3.0-asr-flash` / `qwen-audio-3.1-asr-flash`）。另：Qwen 同时提供 OpenAI 兼容面（`/compatible-mode/v1/chat/completions`，请求形状同 `openai-chat`）→ 不单列协议，用 `openai-chat` + compatible-mode 地址即可（`qwen-chat` 因与 openai-chat 形状重复，2026-11-25 按用户口径删除）；3.0 模型本身**不**走 OpenAI 兼容面。活测仍待 `DASHSCOPE_API_KEY`（§17-30） | 设计稿 §11.3 + pet-suite/package/src/stt.ts（FORMS 分发）+ test/stt.test.mjs |

---

## 10. 协作纪律（所有 AI 必读）

**Fork 政策**（全文见 [UPSTREAM.md](../UPSTREAM.md)）：
- `vendor/` 的 remote 名为 `upstream`（MerZlin/dsh-pet-indesktop），**只 fetch，永不 merge、永不 push**；上游有新修复看 diff 手动摘取；
- 改动集中在少数模块（`pet/chat/`、`features.py`、设置页、菜单），避免大改目录结构；
- **每改一处桌宠 → 记一条到 `docs/fork-deltas.md`**；保留上游 LICENSE 与版权声明（MIT 硬要求）；版本号 `v4.4.0-whale.N`。

**改桌宠源码（vendor/）时**：遵守 `vendor/dsh-pet-indesktop/AGENTS.md` 全部纪律 —— 新模块挂 `feature_activation`、改设置前读其 `docs/SETTINGS-CHANGE-GATES.md`、测试先行、交付三份证据（逐文件说明 / 实测性能 / 真机记录）、推送前 ruff + 全量 pytest、`QT_QPA_PLATFORM=offscreen`。

**改插件（pet-suite/）时**：TypeScript + cordis；测试优先；长任务走 job；每 row 异常自行捕获。

**性能纪律（2026-11-22 立，出处 = 上游音乐模块 SMTC 实测 CPU 飙升事故，设计稿 §14.4）**——所有常驻后台任务（桌宠 fork 改造 / pet-suite / duet 重写）一律遵守：
1. **外部资源实例缓存复用**（连接、句柄、WinRT/COM 管理器、HTTP client）——禁止在周期循环里新建；「每拍一次 request/构造」= 累积泄漏签名（pywinrt/带事件处理器的对象尤甚：循环引用 → GC finalizer 风暴，Python 侧症状远重于 C# 的确定性释放）
2. **常驻循环事件驱动优先**于轮询；必须轮询时每次迭代必须有界等待（`wait(timeout)` / `sleep`），异常路径同样不许零间隔热重试（配退避）
3. **每拍工作便宜**（µs~ms 级）且**空闲时 CPU ≈ 0**：空闲自动退出/挂起（上游 SMTC 探针的 idle-exit 设计可抄）；长时间无响应的外部调用必须带超时（防线程被钉死）
4. **验收硬指标**：新常驻任务上机后任务管理器看基线 + 可疑时 py-spy 抓火焰图——「刚开始无感、几分钟后果飙升」= 累积型缺陷的典型签名，见到即按第 1 条排查

**文档纪律**：
- 设计稿没覆盖的新需求，**先改设计稿再写代码**；
- 新文档必须互相链接并在本文 §2 登记（工作区暂无 INDEX，本文即是索引）；
- 废弃文档直接删除（v0.1 已于 2026-11-21 删除，差异痕迹保留在设计稿 §18），禁止考古复活。

---

## 11. 参考资料索引

| 材料 | 用途 |
|---|---|
| [设计稿 v1.0](./DSH原生人格与多通道-设计稿-v1.0.md) | 设计权威：§5 接口、§9 人格/多模态、§10 记忆、§11–13 语音(TTS/STT)/QQ/直播、§14 桌宠改造、§16 风险、§17 待验证 |
| `prime-memory-pkg/package/ENGINEERING-NOTES.md` | 真实踩坑手册：schema DSL 白名单键、settings 注册三分支兼容、测试/编码坑——**§9 多条答案所在地** |
| `mimo-pkg/package/`（index.js/client.js/package.json） | 最小插件骨架：host 半 + client 半 + 插槽注入写法 |
| `~/.dsh/profiles/desktop/node_modules/dsh-mobile-plugin/docs/extension-authoring.md` | 手机扩展官方级作者文档（能力/协议/调试/已知做不到的事）——mobile-pkg 源码拷贝已删（2026-11-23，0.5.82 旧快照；npm 可随时取回，D26） |
| `ppy-readme.md` | 音色工坊开放 API（查询能力 / 导出音频）—— **TTS 首选桥接路径（设计稿 D12）**；`ctx.xiaomiMimoTts.play()`、`speechSynthesis` 注入 |
| `vendor/dsh-pet-indesktop/integrations/dsh-pet-bridge/` | 现行状态通道实现：core SSE 要复刻的事件集（working/thinking/idle/approval） |
| VibeVoice-ASR-BitNet（microsoft，MIT） | **STT 本地部署首选引擎（D18）**：VibeASR.cpp 运行时（Windows x64，纯 CPU 实时）+ 1.58GB 模型（Hugging Face `microsoft/VibeVoice-ASR-BitNet`）；技术报告含中文 CER 基准；升级路径 Streaming-1.5B（边说边出字） |
| `vendor/dsh-pet-indesktop/docs/` | 上游专项文档（SETTINGS-CHANGE-GATES、网络代理、打包等）——改桌宠对应模块前必读对应篇 |
| `vendor/dsh-pet-indesktop/CONTEXT.md` | 上游 ADR 索引 |
