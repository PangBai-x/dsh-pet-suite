# Agent 指南 · 鲸鱼娘 × DSH 多通道（工作区级）

> 本文件是 AI 助手在本工作区活动的总指南。**完整开发文档：[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)（唯一入口）**。
> 注意：本文件原先是上游桌宠仓库的工程规范；那份规范已随源码 clone 回到它该在的地方——
> `vendor/dsh-pet-indesktop/AGENTS.md`，**只在改桌宠源码（vendor/）时生效**，与本文件互不替代。

## 这个工作区在做什么

把上游桌宠（`MerZlin/dsh-pet-indesktop` v4.4.0，已 clone 到 `vendor/`，分叉自养）改造成 DSH 原生形态：

```
DSH = 唯一大脑（会话 / 人格 / 记忆 / 模型 / 工具）
桌宠 = 壳（渲染 + 播放 + 触发）
QQ 官方 Bot + OneBot(SnowLuma) + B 站直播 = DSH 通道插件（组合包 dsh-pet-suite）
```

目标体验：桌宠、手机 QQ、DSH Web 背后是同一个人、同一份记忆；群聊/私聊/直播的记忆默认完全隔离。

## 文档地图（按序读，均已互链）

1. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) —— 开发入口：本机环境（实测）、里程碑、接口、红线、待验证清单
2. [docs/DSH原生人格与多通道-设计稿-v1.0.md](docs/DSH原生人格与多通道-设计稿-v1.0.md) —— 设计权威；与任何文档冲突时以它为准
3. [UPSTREAM.md](UPSTREAM.md) —— fork / 对齐政策（动 vendor/ 前必读）
4. [HANDOFF.md](HANDOFF.md) —— 交接快照（历史；当前状态以 DEVELOPMENT.md §0 为准）
5. （v0.1 设计稿已于 2026-11-21 删除；差异痕迹见设计稿 §18，禁止考古复活）

## 当前状态（2026-11-23）

- 上游源码已 clone（remote 名 `upstream`：只 fetch，永不 merge/push）；素材已定位（`%APPDATA%\dsh-pet-standalone-webm-chat\characters\shenshen`）
- DSH 0.2.2-rc.5 已装；**本项目不纳入桌面版**（桌面 profile 恢复原状、不探测/不装插件）；`dsh` CLI 不在 PATH，用 `npx -y @deepseek-ai/dsh`
- 部署拓扑已定（设计稿 D14）：桌宠=个人电脑瘦客户端，DSH=常开机/WinServer；组网优先（Tailscale/WireGuard），禁止裸 HTTP 公网
- **M0 探针 `dsh-pet-probe` 完成（2026-11-22）；M1 core row `dsh-pet-suite` 完成全部验收（2026-11-23）**——`/pet/v1` API、`/pet` 中文命令、人格每轮注入、粘性换档、记忆分区、D20 模型绑定（含链首回退）、D22 未配置档 409 全部实测。**M2 全部完成（2026-11-23）**：D27 音乐摘除（`v4.4.0-whale.1`，80 文件 +371/−15914）+ M2.2 插件侧 SSE（token/tool/done/error 流、token gate、跨重启幂等、红线 5 白名单交集修复）+ M2.3 桌宠 `DshBackend`（`v4.4.0-whale.2`，14 文件 +746/−8：DshProvider 接缝 + 开窗拉历史只读缓存 + 三窗 provider 注入 + 设置"DSH 连接"区 + 删档级联 DSH 会话归档），台账见 [docs/fork-deltas.md](docs/fork-deltas.md)；插件纪律 = TypeScript + cordis + 测试先行；平台事实见 DEVELOPMENT.md §8 平台事实（M1 段）+ §9 实证表（编号至 #54）。**M3 完成链路：M3.1/M3.2 附件通道完成（D30 探针 + D31 插件侧 + D32 桌宠侧 `v4.4.0-whale.3`，截图/拖图/看屏全量切 DSH 调用方零改动）；M3.3 语音两端完成（2026-11-23/24，D33 插件侧 + D34 桌宠侧 `v4.4.0-whale.4`）：§17-23 duet 探针实测否决（协议无用户转写下行）→ `stt.ts` 主备链 + `/pet/v1/stt` + `/voice` + D22 闸门（插件 90/90）；桌宠 `voice_input.py`（状态机 + `QAudioSource` 录音 + 控制器）+ `send_voice` + **F9/F10/F11 裸 F 区热键**（`hotkey_spec` 放行 F1..F24，其余裸键仍拒）+ `voice_input` 功能门 + 录音期间 chime 静音（vendor 受影响面 286 绿、活宿主 503 语义实测）；**M3 全部完成**：M3.4 Web 语音按钮（D35：纯 JS 浏览器半注册 `conversation.input.activity` + `/pet/v1/stt` 带 session_id 的 D22 闸门 + 同源浏览器 cookie 鉴权，插件 95/95 绿 + 真浏览器挂载实测）；M3.3 凭据修正（D36，2026-11-24：`apiKeyEnv` → DSH 凭据文件兜底 + ESM 禁 `require`，插件 98/98；活宿主 MiMo 401→**402 余额不足**，key 解析链已通）；**语音交互改版（D37/D38，whale.5，2026-11-24）**：桌宠 F9 录音中再按=取消丢弃、F10/F11 结束录音再发送、录音期气泡常驻、录音上限可调（默认 60s，10–240s）且**到上限整段取消丢弃**；Web 麦克风录音中出 ✕ 取消、到上限同样整段取消（vendor 28 条/受影响面 347 绿，浏览器实测 ✕ 与到上限均零请求）；**插件组件化 + 设置页（D44，2026-11-26）**：单包内 core 硬要求、pet/tts/qq/live 可选组件（默认 `disabled: true`，插件页「包含的组件」逐个开关）；**组件 ≠ 档**，组件开关不闸门入口；桌宠插件半只做服务端（`/pet/v1/pet/*`）；设置入口 = 头像 → 设置 → 左侧「鲸鱼娘」（`settings.section` id `pet-suite-settings`，四段；id 撞插件名会渲染成空壳，见 DEVELOPMENT §9 #47）；新增 `GET /pet/v1/admin/overview`（插件 113/113 + 真浏览器实测）。**桌宠本地 LLM 面清理（D45，2026-11-26，vendor `v4.4.0-whale.8`）**：删本地记忆/提炼/召回、联网搜索、场景扮演、本地系统提示词、AI 设置六组与旧 `ChatSettingsDialog`（66 文件 +371/−8395），保留 DSH 连接/通知/朗读/外观/TTS/文件解读/视觉（本地例外）；`chat.dsh.token` 入钥匙串、`DshProvider` 带 `x-pet-client-id/version`、保存连接后重建 provider、`harness_launcher` 默认端口 38080→3080（全量 pytest 8424 passed / 16 skipped）。**STT 本地 FunASR（D46，2026-11-26）**：本地环 = SenseVoiceSmall（sherpa-onnx 进程内，2 线程），**模型默认自动安装（239MB，sha256 校验，ModelScope/HF 双源）但不默认进链**；**链序 = `sttChain` 供应商顺序**（前一个失败换下一个，最后 = 兜底），无隐式优先级。实测载入 1.1s、6.6s 句 270ms、常驻 +380MB、端到端 0.32s/句（插件 121/121；参考 `refs/Coopanion`，已 gitignore）。**交互与隐私三件套（D47/D48/D49，2026-11-26，vendor `v4.4.0-whale.9` + 插件）**：① F9 **开始录音要连按两下**（600ms 窗口，首击只提示；录音中取消/F10/F11 仍单击）；② 新增「全屏时鼠标穿透」（`fullscreen_passthrough`；与全屏隐藏同开时**隐藏优先**，D50 修正）与「不出现在截屏/录屏」（`hide_from_capture`=`WDA_EXCLUDEFROMCAPTURE`，与直播捕获同开只警告），均在设置 → 窗口与系统；③ 聊天模型配置改**供应商环卡片**（供应商/模型下拉从宿主 `llm` 目录拉，`GET /pet/v1/admin/models`），**删掉环级推理等级**（按通道配），地址/协议（chat-completions / Responses / messages）/密钥归 DSH 设置 → 模型（插件 129/129 绿）。**光标隐藏自动穿透退役（D50，2026-11-26，vendor `v4.4.0-whale.10`）**：删上游「光标隐藏时自动穿透」全套（20Hz 光标探测/去抖/可见性闸门/自动穿透态），键读取即丢弃、设置行删除；「全屏穿透」与「全屏隐藏」同开时改**隐藏优先**；插件侧「不在 DSH 目录的供应商保存时移除」（目录读不到不清配置）（vendor 全量 8411 passed / 16 skipped、插件 129/129）；**当前下一步 = M4 tts row**（M3 收尾补测：带窗实机麦克风/热键点按 + 四窗并行压测，列为 M4 前置）；**D41 桌面端出局（2026-11-24，vendor whale.6）**：桌面端启动目标/注册表与进程探测/19387 端口/desktop profile 桥接安装/设置页与菜单入口全删，存量 `harness_launch_target=desktop` 回落 auto（=service），离线探活 1501.6→1001.4ms；MiMo 识别质量待用户充值（§17-24）；真实麦克风/热键吞键需带窗实机（§17-20）；**STT 扩展（D39，2026-11-24）**：MiMo 官方文档对齐（`mimo-v2.5-asr`、请求只 `input_audio` + `asr_options`、10MB Base64 出网前拦截）+ Qwen-Audio-3.1-ASR 可选环 `dashscope-multimodal`（插件 102/102；pet-probe 已加，待 `DASHSCOPE_API_KEY` 活测，§17-30）；**STT 协议可配（D43，2026-11-25）**：用户口径"不写死"——Plugins → dsh-pet-suite → pet-suite-core 行配置页（`plugins.row.config`，key=`dsh-pet-suite#pet-suite-core`）= **API 地址输入框 + 协议下拉**（openai-chat / dashscope-multimodal / whisper-transcriptions）+ 模型 + 凭据名，链可增删/上下移；配置字段全 `.volatile()` → 保存写 profile patch、`loader/volatile-update` 热更新（health.revision 0→1→2 实测，不重启）；旧 id `openai-chat-audio` 归一 `openai-chat`；Qwen 3.0/3.1 同 DashScope 协议，Qwen 兼容面用 `openai-chat` + compatible-mode 地址（冗余的 `qwen-chat` 已按用户口径删除）（插件 107/107 绿，真浏览器渲染+保存实测；排障点见 DEVELOPMENT §9 #45）；**部署形态（2026-11-24 最终，D14）**：**Windows/Linux 统一 `dsh web`**（web profile + 常驻服务；Windows 由桌宠/任务计划拉起），**DSH 桌面端不纳入**（不装 pet-suite、不探测其端口；本机 desktop profile 已恢复原状）；手机/PC 浏览器同一服务端会话；~~开发/验收唯一宿主 = `pet-probe`~~；**DSH_HOME 双 home 隔离（2026-11-25，用户裁定"完全独立、零会话共享"）**：鲸鱼娘整套系统切独立数据根 `%USERPROFILE%\.dsh-whale`（sessions/storages/凭据/pet-suite store 全套独立，实测旧 `~/.dsh` 零增长），profile 固定 `web`（`dsh web` 默认 profile，插件配置在 `profiles/web/cordis.patch.yml`），启动脚本 [scripts/start-whale.cmd](scripts/start-whale.cmd) / [.sh](scripts/start-whale.sh)；`pet-probe` 留在桌面侧 `~/.dsh` 作桌面侧探针（不再承载鲸鱼娘验收）；实踩记录见 DEVELOPMENT.md §9 #44。M1.5 蒸馏+设置卡可插队**
- **工作区 git 仓库已建（2026-11-23，`main`，仅本地不推远端）**：台账/文档/自研包（pet-suite/pet-probe/mimo-pkg/tools）入库；`vendor/`（独立仓库；duet-pkg 参考 clone 已于 2026-11-24 移除，公开源码可随时重 clone）、`prime-memory-pkg/`（npm 可取回）、`.venv`、构建产物在 `.gitignore`。每笔 fork delta / 里程碑随做随 commit
- Python 3.11 venv 已就绪：`F:\code\鲸鱼娘\.venv`（依赖已装入）；本机另装有 3.15 且为 `py`/裸 `python` 的默认值——**开发一律走 `.venv\Scripts\python` 或 `py -3.11`，禁止裸 `python`**

## 硬性红线（违反 = 返工；逐条依据见 DEVELOPMENT.md §7）

1. 记忆命名空间 = 档；入口（桌宠/QQ私聊/群N/直播）各自绑定档（Web 是所有档的会话总览，非绑定入口），默认桌宠+私聊同绑档_default（出厂预置，一体开箱）、群/直播**不预置档 = 不可用（D22），需显式配置** → 默认隔离；共享/解耦必须显式改绑（审计+留痕+可断开），绝无隐式共享，**运行期零自动建档**；同档换角色卡不清记忆
2. 一个 scope 只有一个记忆 owner（只有 core 写记忆）；桌宠本地 `chat_memory_*` 删除
3. 弹幕 / 群里他人消息 = 不可信输入：不进长期记忆，`<untrusted>` 包裹，直播间不解析管理指令
4. 人设与 preset 解耦：preset 固定（工具白名单），模型随档绑定（D20），persona 每轮注入
5. 聊天 preset 工具白名单默认只有 `memory / attachment / todo`
6. 桌宠聊天窗只做"当前会话"；本地历史降级为只读缓存，绝不回写
7. 一切失败显式报错 + 降级路径（语音失败补文字、掉线自动重连），绝不静默
8. 所有 AI 配置在 DSH 插件设置；桌宠设置只留非 LLM 功能

## 改动纪律

- **改桌宠源码（vendor/）**：遵守 `vendor/dsh-pet-indesktop/AGENTS.md` 全部纪律（`feature_activation` 门控、测试先行、交付三份证据、ruff + 全量 pytest、`QT_QPA_PLATFORM=offscreen`）；每改一处记一条到 `docs/fork-deltas.md`；版本号 `v4.4.0-whale.N`；保留上游 LICENSE（MIT）。
- **改插件（pet-suite/）**：TypeScript + cordis；测试优先（`node --test pet-suite/test/`，纯函数单测）；长任务走 job；每 row 异常自行捕获；**先读 DEVELOPMENT.md §8 平台事实（M1 段 8 条 + §9 实证表编号至 #54）**（命令 input.hint、agent.ctx 服务访问、ctx.logger 不可见、ESM 禁 require 等实测坑）；**客户端 UI**：列表增删/排序的事件处理器必须从**数据**（`source`）派生，不能从 `map` 出来的 VNode 数组派生（否则把 VNode 写回配置，见 §9 #53）；原生 `<select>` 的 `<option>` 必须显式带系统色（`Canvas`/`CanvasText`），只靠 `color: inherit` + 透明底会在深色主题下变成「浅底白字」看不见（§9 #48）。
- **文档**：设计稿没覆盖的新需求，先改设计稿再写代码；新文档互相链接并登记进 DEVELOPMENT.md §2。
