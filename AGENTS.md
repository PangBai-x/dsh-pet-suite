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

## 当前状态（2026-12-17）

- 上游源码已 clone（remote 名 `upstream`：只 fetch，永不 merge/push）；素材已定位（`%APPDATA%\dsh-pet-standalone-webm-chat\characters\shenshen`）
- **本项目宿主 = DSH 0.3.0-rc.3**（2026-12-17 切换，start-whale 脚本钉死，pet-suite 已兼容；见归档卷 R24 追加）；另有桌面侧 DSH 0.2.2-rc.5 已装但**不纳入本项目**（桌面 profile 不装 pet-suite、不作为宿主；连接侧不探测——仅 agent 联动对桌面端做只读探测，范围修正见 D58）；`dsh` CLI 不在 PATH，用 `npx -y @deepseek-ai/dsh`（宿主脚本已自带版本号）
- 部署拓扑已定（设计稿 D14）：桌宠=个人电脑瘦客户端，DSH=常开机/WinServer；跨机走公网域名 + Nginx 反代 + SSL（D177），禁止裸 HTTP 公网
- **当前进度（快照；每笔 delta 的完整叙事唯一权威 = [docs/fork-deltas-archive.md](docs/fork-deltas-archive.md) 归档卷、目录在 [docs/fork-deltas.md](docs/fork-deltas.md)，本文件不再复述历史）**：M0–M6 + M1.5 全部完成（M2 摘音乐+SSE+DshBackend；M3 附件/语音/Web 语音；M4 TTS 迁 DSH + Web 朗读；M5 QQ 四刀含官方 Bot 传输真机第一轮全通；M6 B 站 live 表达侧）；D78 起为交互/设置页/功能开关/多通道链路的多轮收口（D91–D96 设置页二级收口；D97–D102 语音与蒸馏链路；D103–D107 侧栏投影/对话日志/直播事件；D108–D122 上下文门槛/档目录/出厂零预设/回复字数档级化；D123–D124 废弃代码清理+ 本地 LLM 路径整体删除；D125 起多轮收口（测试兜底/文件解读/档与入口/QQ 多通道/TTS/会话标题/部署 HTTPS 反代等，逐笔见台账）），逐笔细节见台账。版本 = vendor `pet/__init__.py` 的 `__version__`（当前 `v4.4.58`）；全量基线 pytest **7220 passed / 15 skipped**（R28 / 2026-12-17 追加树，收集 7235；单进程仍经 vendor `scripts/run_full_suite.py` 跑——带看门狗，不要裸跑后台等；本地提速走 vendor `scripts/run_parallel_suite.py`，并发随核数（上限 8、下限 2），本机 8 并发实测 ≈164s）、插件 **644/644**（R24 追加实测）。**当前下一步 = 重启 DSH Web 与桌宠到当前构建（v4.4.58）后真机验证「所有出声按所属档的 TTS 链」（R24 追加，清单见 vendor `docs/PR-REPORT-TTS-SLOT-CHAIN-2026-12-13.md`）与主动唤醒（R26，清单见归档卷）/ §17-37 官方 Bot 真机联调余项（额度恢复后成功回复落 QQ + 群 @ 全链）/ B 站真机贴脚本端到端（§17-36）/ TTS 供应商配置后真机出声**（M3 收尾余带窗实机麦克风/热键点按，§17-20）。
- **远端布局（2026-12-14 起两个仓库都在 GitHub 上；2026-12-16 核实两者均已公开、匿名可访问）**：本仓库 = [`PangBai-x/dsh-pet-suite`](https://github.com/PangBai-x/dsh-pet-suite)（台账/文档/自研包 pet-suite/pet-probe/mimo-pkg/tools/scripts），桌宠 = [`PangBai-x/dsh-pet-indesktop`](https://github.com/PangBai-x/dsh-pet-indesktop)（`vendor/`，remote `origin`；`upstream` 只 fetch）。**推送纪律：只推 `main`，不推标签**——桌宠本地带着 20 个上游 `v*` 标签，推上去会触发三端自动构建发布；PR 门禁已改成 push 不触发（R3 / 2026-12-14 追加）。`vendor/`（独立仓库；duet-pkg 参考 clone 已于 2026-11-24 移除，公开源码可随时重 clone；`prime-memory-pkg/` 参考包已于 2026-12-03 删除（npm 可取回））、`.venv`、构建产物在 `.gitignore`。每笔 fork delta / 里程碑随做随 commit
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

- **改桌宠源码（vendor/）**：遵守 `vendor/dsh-pet-indesktop/AGENTS.md` 全部纪律（`feature_activation` 门控、测试先行、交付三份证据、ruff + 全量 pytest——**单进程一律经 vendor `scripts/run_full_suite.py` 跑**：带看门狗，崩溃后不动 / 卡死 / 超时会结束整棵进程树并报原因，不要裸跑 `python -m pytest -q` 在后台等（2026-12-13 一次原生崩溃后进程冻住，干等了 37 分钟）；本地想快可走 vendor `scripts/run_parallel_suite.py`（并发随核数，上限 8、下限 2，本机 ≈2.7 分钟，崩溃自动对半拆分重跑，单任务超时 + 总时长上限，断言失败不重试）、`QT_QPA_PLATFORM=offscreen`）；每改一处记一笔——写进 `docs/fork-deltas-archive.md`（归档卷）里所属的轮次条目末尾、不另开条也**不占号**（写成 `**R<n> / <日期> 追加：标题**`，指代用「R<n> / 日期」；D 编号已冻结在 D190，不再领），再跑 `py -3.11 tools/ledger_index.py` 刷新目录 `docs/fork-deltas.md`；版本号 `v4.4.N`（N = fork 序号，每合并一笔功能改动 +1；三段各自是十进制整数、不进位；2026-12-14 前写作 `v4.4.0-whale.N`，对照 `whale.N` = `4.4.N`）；保留上游 LICENSE（MIT）。**全仓 grep 排查一律加 `--glob '!vendor/dsh-pet-indesktop/docs/'`**——该目录约 280 份上游编年文档（16MB）满是 fork 已退役的旧口径（3080/音乐域/灵动岛/本地 LLM…），命中即噪音；改 vendor 时历史报告只读结论段，不整读（详见 vendor AGENTS「fork 阅读纪律」补注）。
- **改插件（pet-suite/）**：TypeScript + cordis；测试优先（`node --test pet-suite/test/`，纯函数单测）；长任务走 job；每 row 异常自行捕获；**先读 DEVELOPMENT.md §8 平台事实（M1 段 8 条 + §9 实证表编号至 #71）**（命令 input.hint、agent.ctx 服务访问、ctx.logger 不可见、ESM 禁 require 等实测坑；**`systemPrompt.context()` 不是 system 消息**——必须被模型遵守的硬规则走 `section()`，§9 #69；**行间依赖不保证 apply 顺序**——依赖 core 的子行对 core 缺席做有界轮询，勿同步 throw，§9 #56）；**客户端 UI**：列表增删/排序的事件处理器必须从**数据**（`source`）派生，不能从 `map` 出来的 VNode 数组派生（否则把 VNode 写回配置，见 §9 #53）；原生 `<select>` 的 `<option>` 必须显式带系统色（`Canvas`/`CanvasText`），只靠 `color: inherit` + 透明底会在深色主题下变成「浅底白字」看不见（§9 #48）。
- **文档**：设计稿没覆盖的新需求，先改设计稿再写代码；新文档互相链接并登记进 DEVELOPMENT.md §2。**每笔 delta 的完整叙事只写 [docs/fork-deltas-archive.md](docs/fork-deltas-archive.md) 一处（归档卷 = 唯一权威，**按主题一条，一个主题 = 一轮（轮次号 `R<n>`）；小改动写进所属轮次的末尾，不另开条、不占号**；[docs/fork-deltas.md](docs/fork-deltas.md) 是 `tools/ledger_index.py` 从归档卷生成的目录，不要手改）；设计稿只在决策面变化时更新决策表行；AGENTS 当前状态与 DEVELOPMENT §0 只在里程碑级更新（版本/基线/下一步一行），禁止追加流水账**——多份文档复述同一事实是「每笔同步 4–6 处」与口径漂移的根因（2026-12-04 快照化纪律）。
