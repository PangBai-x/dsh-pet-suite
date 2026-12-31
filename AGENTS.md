# Agent 指南 · 鲸鱼娘 × DSH 多通道（工作区级）

> 本文件是 AI 助手在本工作区活动的总指南。**完整开发文档：[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)（唯一入口）**。
> 注意：本文件原先是上游桌宠仓库的工程规范；那份规范已随源码 clone 回到它该在的地方——
> `vendor/dsh-pet-indesktop/AGENTS.md`，**只在改桌宠源码（vendor/）时生效**，与本文件互不替代。

## 这个工作区在做什么

把桌宠（基于 `MerZlin/dsh-pet-indesktop` 原作作品用 C++ 重构、分叉自养，源码在 `vendor/`）改造成 DSH 原生形态：

```
DSH = 唯一大脑（会话 / 人格 / 记忆 / 模型 / 工具）
桌宠 = 壳（渲染 + 播放 + 触发）
QQ 官方 Bot + OneBot(NotRainMeow) + B 站 / 抖音直播 = DSH 通道插件（组合包 dsh-pet-suite）
```

目标体验：桌宠、手机 QQ、DSH Web 背后是同一个人、同一份记忆；群聊/私聊/直播的记忆默认完全隔离。

## 文档地图（按序读，均已互链）

1. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) —— 开发入口：本机环境（实测）、里程碑、接口、红线、待验证清单
2. [docs/DSH原生人格与多通道-设计稿-v1.0.md](docs/DSH原生人格与多通道-设计稿-v1.0.md) —— 设计权威；与任何文档冲突时以它为准
3. [docs/pet-suite-changes.md](docs/pet-suite-changes.md) —— 本仓（插件 / 项目文档）变更记录（轻量、按日期追加）
4. [`vendor/dsh-pet-indesktop/UPSTREAM.md`](vendor/dsh-pet-indesktop/UPSTREAM.md) —— 桌宠来源说明与独立重构政策（动桌宠前必读；**桌宠仓自带**：同仓还有 `AGENTS.md`（工程规范 + fork 现状快照 + 全量测试跑法）、`docs/fork-deltas.md`（台账目录）/ `docs/fork-deltas-archive.md`（归档卷）、`scripts/ledger_index.py`）
5. [HANDOFF.md](HANDOFF.md) —— 交接快照（历史；当前状态以 DEVELOPMENT.md §0 为准）
6. （v0.1 设计稿已于 2026-11-21 删除；差异痕迹见设计稿 §18，禁止考古复活）

## 当前状态（2027-01-01）

- 上游源码已 clone（remote 名 `upstream`：只 fetch，永不 merge/push）；素材已定位（`%APPDATA%\dsh-pet-standalone-webm-chat\characters\shenshen`）
- **本项目宿主 = DSH 0.4.0-rc.1**（2026-12-28 切换，start-whale 脚本钉死，pet-suite 已适配；不再兼容旧版宿主）；另有桌面侧 DSH 0.2.2-rc.5 已装但**不纳入本项目**（桌面 profile 不装 pet-suite、不作为宿主；连接侧不探测——仅 agent 联动对桌面端做只读探测，范围修正见 D58）；`dsh` CLI 不在 PATH，用 `npx -y @deepseek-ai/dsh`（宿主脚本已自带版本号）
- 部署拓扑已定（设计稿 D14）：桌宠=个人电脑瘦客户端，DSH=常开机/WinServer；跨机走公网域名 + Nginx 反代 + SSL（D177），禁止裸 HTTP 公网
- **当前进度（快照）**：插件 **0.3.1 · 692/692**（2027-01-01 实测：抖音直播组件 `pet-suite-douyin`、AGPL-3.0 许可、适配 DSH 0.4.0-rc.1）；**配套桌宠 4.4.99**（未打包；旧 Releases 已撤回删除、历史自 2026-12-22 以单条 AGPL 初始提交为根继续演进，当前无软件 Release，仅素材 Release assets-v1）。**桌宠侧的一切改动 / 历史 / 现状 / 下一步只记桌宠仓**（`vendor/dsh-pet-indesktop` 的 `AGENTS.md` 与 `docs/fork-deltas-archive.md`），本仓不重复记录（2026-12-23 重申并清理）。**配套版本号不随桌宠发版更新（2026-12-23 用户裁定：桌宠发版彻底不碰主仓）**——「配套桌宠 4.4.99」为静态指路字样，桌宠当前版本一律以桌宠仓为准。插件 / 主仓侧历史改动见 [docs/pet-suite-changes.md](docs/pet-suite-changes.md)（2026-12-17 前的完整历史在桌宠仓台账）。**当前下一步（插件 / 项目侧）= §17-37 官方 Bot 真机联调余项（额度恢复后成功回复落 QQ + 群 @ 全链）/ B 站真机贴脚本端到端（§17-36）/ TTS 供应商配置后真机出声（含 0.2.4 + 4.4.70 单环重试、失败退本地引擎的听感确认，以及 0.2.6 + 4.4.72「括号里的动作不念」的听感确认，需先重启宿主（插件 0.3.1）+ 配套桌宠升级到 v4.4.99（静态指路，当前版本以桌宠仓为准、未打包；旧发布包已删除）**。
- **远端布局（2026-12-14 起两个仓库都在 GitHub 上；2026-12-16 核实两者均已公开、匿名可访问）**：本仓库 = [`PangBai-x/dsh-pet-suite`](https://github.com/PangBai-x/dsh-pet-suite)（插件本体 / 项目文档 pet-suite/pet-probe/mimo-pkg/tools/scripts），桌宠 = [`PangBai-x/dsh-pet-desktop-cpp`](https://github.com/PangBai-x/dsh-pet-desktop-cpp)（2026-12-29 由 `dsh-pet-indesktop` 改名；本地目录仍 `vendor/dsh-pet-indesktop`）（`vendor/`，remote `origin`；`upstream` 只 fetch；**桌宠源码 + 桌宠文档（台账 / UPSTREAM / PR 报告）都在它自己仓里**）。**推送纪律：只推 `main`，不推标签**——桌宠本地只剩 18 个上游 `v*` 标签 + `assets-v1` / `desktop-pet` 两个非版本标签（远端只剩 `assets-v1`；旧自建发布 tag `v4.4.61`–`v4.4.77` 已随旧 Release 删除），桌宠仓目前没有按 tag 自动构建的工作流（旧版 Python 的三条 `build-*.yml` 已随 Python 代码移出，C++ 的 `cpp-build-platforms.yml` 仅手动触发；本仓的 `release-plugin` 仍由 `v*` tag 触发）——**发版 tag 是唯一例外**（今后发版仍主动推送）；桌宠仓 `main` 历史自 2026-12-22 以单条 AGPL 初始提交为根（本机保留 `backup/pre-agpl-history` 备份分支，不推送）；PR 门禁已改成 push 不触发（R3 / 2026-12-14 追加）。`vendor/`（独立仓库；duet-pkg 参考 clone 已于 2026-11-24 移除，公开源码可随时重 clone；`prime-memory-pkg/` 参考包已于 2026-12-03 删除（npm 可取回））、`.venv`、构建产物在 `.gitignore`。**每笔改动随做随 commit，且改哪边就只提交哪边**（改桌宠只提交桌宠仓；改插件 / 本仓文档只提交本仓；跨两仓的改动两边各记各的）。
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

- **改桌宠源码（vendor/）**：**只提交桌宠仓（`vendor/dsh-pet-indesktop`），不触碰本仓文档**。纪律、台账、版本号、全量测试跑法全部以桌宠仓 [`AGENTS.md`](vendor/dsh-pet-indesktop/AGENTS.md) 与 [`UPSTREAM.md`](vendor/dsh-pet-indesktop/UPSTREAM.md) 为准——当前主线 C++ 走 `cpp/scripts/verify_all.py`（构建 + 12 套 QtTest + 自检），旧版 Python 参考实现已移出 git、仅本地 `python/` 保留（参考用；全量脚本 `python/scripts/run_*.py` 随迁但共享目录仍在仓库根，不保证直接可跑，7517 为迁出前历史基线）；每改一处记一笔到桌宠仓 `docs/fork-deltas-archive.md` 并跑 `python scripts/ledger_index.py` 刷新 `docs/fork-deltas.md`、版本号 `v4.5.N`（2026-12-28 起产品与 C++ 共用同号、新线自 `4.5.0` 开始；历史为 `v4.4.N`，2026-12-14 前写作 `v4.4.0-whale.N`，对照 `whale.N` = `4.4.N`；N = 变更序号，每合并一笔功能改动 +1、不进位）、项目许可 AGPL-3.0-or-later（自 4.4.82 起；上游原作 MIT 版权与许可原文原样保留在 `NOTICE` 与 `THIRD_PARTY_NOTICES.md` §0）。**全仓 grep 排查一律加 `--glob '!vendor/dsh-pet-indesktop/docs/'`**——该目录约 331 份文档（17MB，绝大多数是上游编年文档）满是 fork 已退役的旧口径（3080/音乐域/灵动岛/本地 LLM…），命中即噪音；改 vendor 时历史报告只读结论段，不整读（详见 vendor AGENTS「fork 阅读纪律」补注）。
- **改插件（pet-suite/）**：TypeScript + cordis；测试优先（`node --test pet-suite/test/`，纯函数单测）；长任务走 job；每 row 异常自行捕获；**先读 DEVELOPMENT.md §8 平台事实（M1 段 8 条 + §9 实证表编号至 #76）**（命令 input.hint、agent.ctx 服务访问、ctx.logger 不可见、ESM 禁 require 等实测坑；**`systemPrompt.context()` 不是 system 消息**——必须被模型遵守的硬规则走 `section()`，§9 #69；**行间依赖不保证 apply 顺序**——依赖 core 的子行对 core 缺席做有界轮询，勿同步 throw，§9 #56）；**客户端 UI**：列表增删/排序的事件处理器必须从**数据**（`source`）派生，不能从 `map` 出来的 VNode 数组派生（否则把 VNode 写回配置，见 §9 #53）；原生 `<select>` 的 `<option>` 必须显式带系统色（`Canvas`/`CanvasText`），只靠 `color: inherit` + 透明底会在深色主题下变成「浅底白字」看不见（§9 #48）。插件 / 本仓文档改动记进 [docs/pet-suite-changes.md](docs/pet-suite-changes.md)（按日期追加一段，不设编号 / 生成器），只提交本仓。
- **文档（分仓约定，2026-12-17 起）**：设计稿没覆盖的新需求，先改设计稿再写代码；本仓新文档互相链接并登记进 DEVELOPMENT.md §2。**本仓（插件 / 主仓文档）改动记 [docs/pet-suite-changes.md](docs/pet-suite-changes.md)（轻量、按日期追加）；桌宠侧改动记桌宠仓 `docs/fork-deltas-archive.md`（归档卷 = 桌宠侧唯一权威，`R<n>` 轮次制，[`docs/fork-deltas.md`](vendor/dsh-pet-indesktop/docs/fork-deltas.md) 由 `vendor/dsh-pet-indesktop/scripts/ledger_index.py` 生成，不手改）**。设计稿只在决策面变化时更新决策表行（新行用「日期 · 标题」或 `R<n> / 日期`——`R<n>` 指桌宠仓台账轮次）；AGENTS 当前状态与 DEVELOPMENT §0 只在里程碑级更新（版本 / 基线 / 下一步一行），禁止追加流水账——多份文档复述同一事实是「每笔同步多处」与口径漂移的根因（2026-12-04 快照化纪律）。
