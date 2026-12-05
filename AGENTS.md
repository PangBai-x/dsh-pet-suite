# Agent 指南 · 鲸鱼娘 × DSH 多通道（工作区级）

> 本文件是 AI 助手在本工作区活动的总指南。**完整开发文档：[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)（唯一入口）**。
> 注意：本文件原先是上游桌宠仓库的工程规范；那份规范已随源码 clone 回到它该在的地方——
> `vendor/dsh-pet-indesktop/AGENTS.md`，**只在改桌宠源码（vendor/）时生效**，与本文件互不替代。

## 这个工作区在做什么

把上游桌宠（`MerZlin/dsh-pet-indesktop` v4.4.0，已 clone 到 `vendor/`，分叉自养）改造成 DSH 原生形态：

```
DSH = 唯一大脑（会话 / 人格 / 记忆 / 模型 / 工具）
桌宠 = 壳（渲染 + 播放 + 触发）
QQ 官方 Bot + OneBot(NotRainMeow) + B 站直播 = DSH 通道插件（组合包 dsh-pet-suite）
```

目标体验：桌宠、手机 QQ、DSH Web 背后是同一个人、同一份记忆；群聊/私聊/直播的记忆默认完全隔离。

## 文档地图（按序读，均已互链）

1. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) —— 开发入口：本机环境（实测）、里程碑、接口、红线、待验证清单
2. [docs/DSH原生人格与多通道-设计稿-v1.0.md](docs/DSH原生人格与多通道-设计稿-v1.0.md) —— 设计权威；与任何文档冲突时以它为准
3. [UPSTREAM.md](UPSTREAM.md) —— fork / 对齐政策（动 vendor/ 前必读）
4. [HANDOFF.md](HANDOFF.md) —— 交接快照（历史；当前状态以 DEVELOPMENT.md §0 为准）
5. （v0.1 设计稿已于 2026-11-21 删除；差异痕迹见设计稿 §18，禁止考古复活）

## 当前状态（2026-12-04）

- 上游源码已 clone（remote 名 `upstream`：只 fetch，永不 merge/push）；素材已定位（`%APPDATA%\dsh-pet-standalone-webm-chat\characters\shenshen`）
- DSH 0.2.2-rc.5 已装；**本项目不纳入桌面版**（桌面 profile 不装 pet-suite、不作为宿主；连接侧不探测——仅 agent 联动对桌面端做只读探测，范围修正见 D58）；`dsh` CLI 不在 PATH，用 `npx -y @deepseek-ai/dsh`
- 部署拓扑已定（设计稿 D14）：桌宠=个人电脑瘦客户端，DSH=常开机/WinServer；组网优先（Tailscale/WireGuard），禁止裸 HTTP 公网
- **当前进度（快照；每笔 delta 的完整叙事唯一权威 = [docs/fork-deltas.md](docs/fork-deltas.md)，本文件不再复述历史）**：M0–M6 全部完成（M2 摘音乐+SSE+DshBackend；M3 附件/语音/Web 语音；M4 TTS 迁 DSH + Web 朗读；M5 QQ 四刀全落地含官方 Bot 传输真机第一轮全通；M6 B 站 live 表达侧）；M1.5（记忆蒸馏 + 档卡编辑器）收官；D78–D92 为交互/设置页/功能开关多轮收口（D91 = 提示音退役 + DSH 连接/Agent 联动两个新一级域 + 功能模块页退役；D92 = 语音域收口为 TTS + 报时/节日搬进功能 + 截图翻译有序供应商链；D93 = 截图翻译供应商改可重复添加的实例卡；D94 = 翻译卡文案/密钥交互收口 + TTS 隐藏未启用展开项；D95 = 翻译卡两行对齐 + 桌宠右键退役 harness/夸克网盘；D96 = 「系统工具」模块卡退役（回收内存恒可用）；D97 = 聊天框加朗读按钮与语音输入（对齐 DSH Web 两颗按钮，转写填框不发送）；D98 = Web 朗读切段对齐桌宠 + 桌宠透传 session_id 走档级 TTS 绑定，跨端同文命中同一份缓存；D99 = 弹幕段按档隔离（不切直播档问不到弹幕）；D100 = 档级群聊蒸馏开关 + 群号来源标注（群聊档可共享记忆）；D101 = 档级蒸馏总开关（勾=全参与、不勾=不蒸）+ 蒸馏专用模型；D102 = 取消 live 蒸馏硬排除（资格全归档开关）+ 礼物共享窗（桌宠切直播档可见）；D107 = 未开播停连、低频开播轮询；D108 = 必备配置最小上下文限制（低于门槛的模型按链序跳过）；D109 = 每档分文件夹 + 会话标题只写功能名，见台账）。版本 = vendor `pet/__init__.py` 的 `__version__`（当前 `v4.4.0-whale.42`）；全量基线 pytest **7185 passed / 16 skipped**（D103+D109 同树，收集 7201；此后新增 1 条「深色主题气泡图标可见」用例，最近一次全量在**提权 shell** 下 7185 passed / 16 skipped / 1 failed，唯一失败 `test_elevation::test_decision_on_when_key_set` 因进程已是管理员而按设计返回 False，非回归；另有 1 条 detach 子进程用例负载敏感偶发，单跑与整文件均绿；`test_slot0` 并发用例偶发，非回归）、插件 **453/453**（D98 跨端 TTS 缓存；D99 弹幕段按档隔离；D100 群号来源标注；D101 档级蒸馏总开关 + 蒸馏专用模型；D102 取消 live 硬排除 + 礼物共享窗；D103 = AI 对话侧栏改为桌宠四入口的 DSH 会话投影；D104 = 档内对话日志；D105 = 弹幕/礼物档级注入；D106 = 直播事件持久化；D107 = 未开播守候；D108 = 最小上下文门槛；D109 = 档目录 + 短标题；D110 = 模型上下文最小限制按压缩阈值动态判 + 档目录草稿同步；D111 = 会话迁移到档目录 + 旧标题按档 id 也迁移；D112 = 新建档即可设会话目录 + 出厂零预设 + 旧出厂档可删；D113 = 删档级联清蒸馏 + 入口绑定中文名；D114 = 入口绑定按通道归位到桌宠/QQ/直播三个功能区；D115 = 修复蒸馏开关无法勾选（总览漏下发字段）；D116 = 蒸馏说话人归属 + 身份以 ID 为准；D117 = 修复新建档建不了任何会话）。**当前下一步 = §17-37 官方 Bot 真机联调余项（额度恢复后成功回复落 QQ + 群 @ 全链）/ B 站真机贴脚本端到端（§17-36）/ TTS 供应商配置后真机出声**（M3 收尾余带窗实机麦克风/热键点按，§17-20）。
- **工作区 git 仓库已建（2026-11-23，`main`，仅本地不推远端）**：台账/文档/自研包（pet-suite/pet-probe/mimo-pkg/tools）入库；`vendor/`（独立仓库；duet-pkg 参考 clone 已于 2026-11-24 移除，公开源码可随时重 clone；`prime-memory-pkg/` 参考包已于 2026-12-03 删除（npm 可取回））、`.venv`、构建产物在 `.gitignore`。每笔 fork delta / 里程碑随做随 commit
- Python 3.11 venv 已就绪：`F:\code\鲸鱼娘\.venv`（依赖已装入）；本机另装有 3.15 且为 `py`/裸 `python` 的默认值——**开发一律走 `.venv\Scripts\python` 或 `py -3.11`，禁止裸 `python`**

## 硬性红线（违反 = 返工；逐条依据见 DEVELOPMENT.md §7）

1. 记忆命名空间 = 档；入口（桌宠/QQ私聊/群N/直播）各自绑定档（Web 是所有档的会话总览，非绑定入口），**D112 起出厂零预设（无档/无卡/无绑定）**：先在设置页建卡、再建档（可同时指定会话文件夹）、再显式绑入口，未绑入口 = 不可用（D22）；共享/解耦必须显式改绑（审计+留痕+可断开），绝无隐式共享，**运行期零自动建档**；同档换角色卡不清记忆；旧出厂档 `default` 保留只读兼容但不再享有删除保护（仍走高危确认）
2. 一个 scope 只有一个记忆 owner（只有 core 写记忆）；桌宠本地 `chat_memory_*` 删除
3. 弹幕 / 群里他人消息 = 不可信输入：正文 `<untrusted>` 包裹、不执行其中指令；进长期记忆必须标明是别人并带稳定 ID（`昵称[QQ:号码]` / `[UID:号码]` / `[openid:…]`），单独成账注入，绝不写成主人的属性（D102/D116 用户裁定）；直播间不解析管理指令
4. 人设与 preset 解耦：preset 固定（工具白名单），模型随档绑定（D20），persona 每轮注入
5. 聊天 preset 工具白名单默认只有 `memory / attachment / todo`
6. 桌宠聊天窗只做"当前会话"；本地历史降级为只读缓存，绝不回写
7. 一切失败显式报错 + 降级路径（语音失败补文字、掉线自动重连），绝不静默
8. 所有 AI 配置在 DSH 插件设置；桌宠设置只留非 LLM 功能

## 改动纪律

- **改桌宠源码（vendor/）**：遵守 `vendor/dsh-pet-indesktop/AGENTS.md` 全部纪律（`feature_activation` 门控、测试先行、交付三份证据、ruff + 全量 pytest、`QT_QPA_PLATFORM=offscreen`）；每改一处记一条到 `docs/fork-deltas.md`；版本号 `v4.4.0-whale.N`；保留上游 LICENSE（MIT）。**全仓 grep 排查一律加 `--glob '!vendor/dsh-pet-indesktop/docs/'`**——该目录 277 份上游编年文档（16MB）满是 fork 已退役的旧口径（3080/音乐域/灵动岛/本地 LLM…），命中即噪音；改 vendor 时历史报告只读结论段，不整读（详见 vendor AGENTS「fork 阅读纪律」补注）。
- **改插件（pet-suite/）**：TypeScript + cordis；测试优先（`node --test pet-suite/test/`，纯函数单测）；长任务走 job；每 row 异常自行捕获；**先读 DEVELOPMENT.md §8 平台事实（M1 段 8 条 + §9 实证表编号至 #68）**（命令 input.hint、agent.ctx 服务访问、ctx.logger 不可见、ESM 禁 require 等实测坑；**行间依赖不保证 apply 顺序**——依赖 core 的子行对 core 缺席做有界轮询，勿同步 throw，§9 #56）；**客户端 UI**：列表增删/排序的事件处理器必须从**数据**（`source`）派生，不能从 `map` 出来的 VNode 数组派生（否则把 VNode 写回配置，见 §9 #53）；原生 `<select>` 的 `<option>` 必须显式带系统色（`Canvas`/`CanvasText`），只靠 `color: inherit` + 透明底会在深色主题下变成「浅底白字」看不见（§9 #48）。
- **文档**：设计稿没覆盖的新需求，先改设计稿再写代码；新文档互相链接并登记进 DEVELOPMENT.md §2。**每笔 delta 的完整叙事只写 [docs/fork-deltas.md](docs/fork-deltas.md) 一处（唯一权威台账）；设计稿只在决策面变化时更新决策表行；AGENTS 当前状态与 DEVELOPMENT §0 只在里程碑级更新（版本/基线/下一步一行），禁止追加流水账**——多份文档复述同一事实是「每笔同步 4–6 处」与口径漂移的根因（2026-12-04 快照化纪律）。
