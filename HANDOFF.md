# HANDOFF · 鲸鱼娘 × DSH 多通道项目

> 给「下一台机器 / 下一个 AI」的交接说明。读完这一页就能接着干，不必回看聊天记录。
> 最后更新：2026-11-21
>
> **2026-11-21 起：规范开发文档已生成，日常入口改走 `docs/DEVELOPMENT.md`**（环境实测、里程碑、接口、红线、待验证清单全在那里，且状态更新）。本文件保留为交接快照——**仅项目背景、红线与 fork 策略供参考；其中环境、命令、状态、待验证内容全部失效**。
>
> ## ⚠️ 本文已严重过时（2026-11-24 标注；2026-11-25 补充）
>
> 下方「当前状态」写的是 2026-11-21 的现场（"没有一行产品代码""插件尚未创建"）——**该描述已全部作废**：M0 探针、M1 core、M2 桌宠后端、M3 附件+语音三端均已完成。**任何状态判断只以 [docs/DEVELOPMENT.md §0](docs/DEVELOPMENT.md) 为准**；本文仅作历史快照，读前先假定其中"当前状态""下一步"章节均已过期。
>
> 2026-11-25 起：鲸鱼娘已切**独立 DSH_HOME**（`%USERPROFILE%\.dsh-whale`）+ `web` profile + `scripts/start-whale.cmd/.sh`；本文所有 `~/.dsh` / `--profile desktop` / pet-probe 宿主命令均已失效（`pet-probe` 仅留桌面侧）。
>
> 2026-12-17 起文档分仓：`UPSTREAM.md`、`docs/fork-deltas*.md`、台账生成器已迁入桌宠仓 `vendor/dsh-pet-indesktop/`（本文中这些路径均为历史引用）；本仓插件 / 文档侧变更记 [docs/pet-suite-changes.md](docs/pet-suite-changes.md)。

## 一、这个项目要做什么

把现有的「蓝色大肥鱼」桌面宠物（`MerZlin/dsh-pet-indesktop`，v4.4.0，MIT）改造成 **DSH 原生**的形态：

```
DSH = 唯一大脑（会话 / 人格 / 记忆 / 模型 / 工具）
桌宠 = 壳（渲染 + 播放 + 触发）
QQ 官方 Bot + QQ OneBot + 直播 = 通道插件
```

目标体验：不管在桌宠里、在手机 QQ 里、在 DSH 网页里跟她说话，**都是同一个人、同一份记忆**；群聊/私聊/直播的记忆互相隔离。

## 二、当前状态（2026-11-21 实测，最新状态以 DEVELOPMENT.md §0 为准）

- 仍然**没有一行产品代码**；插件（`dsh-pet-suite`）尚未创建。
- ✅ 桌宠源码已 clone 到 `vendor/dsh-pet-indesktop/`（main = v4.4.0 + 1 个元数据提交；remote 已按 fork 政策改名 `upstream`）。
- ✅ 素材包已定位：`%APPDATA%\dsh-pet-standalone-webm-chat\characters\shenshen`（1.5 GB，完整可用）；桌宠安装版在 `E:\Program Files\dsh-pet-standalone-webm-chat`。
- ✅ DSH 0.2.2-rc.5 桌面版在用（profile=`desktop`；与设计目标版本一致）。
- ⚠️ 本机缺 Python 3.11（M2 前补齐即可）。
- 设计 v1.0 定稿，**未评审、未实现**。

## 三、先读哪份文档

| 文件 | 作用 |
|---|---|
| `docs/DEVELOPMENT.md` | **规范开发文档（日常入口）**：本机环境实测、工作区地图、里程碑、接口摘要、红线、待验证清单对照 |
| `docs/DSH原生人格与多通道-设计稿-v1.0.md` | **唯一权威设计稿**。所有决策、接口、数据模型、里程碑、风险、待验证清单都在里面 |
| `UPSTREAM.md` | fork 来源与对齐政策（动 `vendor/` 前必读） |
| ~~docs/云端人格与双通道-设计稿-v0.1.md~~ | 已于 2026-11-21 删除；与 v1.0 的差异痕迹见设计稿 §18 |

## 四、下一件事：M0（只读验证，不改桌宠源码）

写一个最小 DSH 插件 `dsh-pet-probe`，在 DSH 的 webserver 上暴露：

```
GET /pet/v1/health
GET /pet/v1/sessions
GET /pet/v1/sessions/{id}/messages
```

验收：
1. 浏览器能列出真实会话与消息；
2. 不修改 profile 其它行，可随时禁用/删除。

**为什么先做这个**：先坐实「插件能注册 HTTP 路由 + 能读到会话历史」这两个技术前提（§17 待验证第 1、3 条），再动桌宠，否则后面全是空中楼阁。

## 五、环境前提（2026-11-21 实测，详见 DEVELOPMENT.md §3）

- ✅ DSH `0.2.2-rc.5` 桌面版已装且在用（pending 安装包 `deepseek-harness-0.2.2-rc.5-win-x64.exe` 坐实版本）；profile 是 **`desktop`**（不是设计稿示例的 `web`，命令一律 `--profile desktop`）
- ✅ Node `v26.13.0` + npm 11.20 + pnpm（`D:\environment\nodejs`）；`dsh` CLI 不在 PATH，用 `npx -y @deepseek-ai/dsh`
- ⚠️ **Python 3.11 未安装**（`python`/`py` 均无）：M2 前执行 `winget install Python.Python.3.11`，再 `pip install -r vendor/dsh-pet-indesktop/requirements.txt`
- ✅ 素材包在 `%APPDATA%\dsh-pet-standalone-webm-chat\characters\`（已下载好，shenshen 1.5 GB）
- ℹ️ 桌宠安装版内嵌 Python 3.11 + imageio-ffmpeg 0.6.0（开发期 ffmpeg 可用 wheel 替代，系统 PATH 无 ffmpeg）

## 六、硬性约束（别踩）

1. **人设与 preset 解耦**：preset 固定（工具 + 模型），人设每轮注入——否则中途换角色会失败。
2. **记忆挂 scope，不挂 persona**：换角色不清记忆；群/私聊/直播三份记忆默认完全隔离。
3. **一个 scope 只有一个记忆 owner**，绝不允许双写。
4. **直播弹幕、群里的他人消息 = 不可信输入**：不进 L2/L3 长期记忆，工具白名单里不给危险工具。
5. **桌宠聊天窗只做"当前会话"**，会话管理交给 DSH。
6. 所有 AI 配置在 DSH 插件设置，桌宠设置只留非 LLM 功能。
7. 改桌宠必须遵守其仓库 `AGENTS.md`：功能挂 `feature_activation`、测试先行、交付三份证据、ruff + pytest 门禁。

## 七、已知阻塞 / 待验证

- 插件能否在 `ctx.webServer` 注册自定义路由（M0 的关键）
- 会话历史的读取入口（`session-query-sqlite` vs `session` service）
- `agent/pre-step` 能否按轮裁剪工具表 / 注入 system 块 / 覆盖 reasoningEffort
- 官方 QQ Bot 的语音格式与消息范围、主动消息配额
- SILK 转码按设计稿 D13 顺序验证（协议端自带 → silk-wasm → Python sidecar，不引入 Python 依赖）
- host 生命周期：`dsh web` 能否脱离桌面端独立常驻（2026-11-21 实测 desktop profile 下 host 是桌面端子进程，桌面端退出全下线；设计稿 §17-17）
- webserver 绑定：实测全部端口绑 `127.0.0.1`，跨机不可达；LAN 直连/绑定开启方式待验证（设计稿 §17-18）
- 本机直连 GitHub 不稳定（`api.github.com` 常 403，`raw`/`codeload` 常断）；npm、PyPI 可用

完整清单见设计稿 §17。

## 八、工作区结构（当前实况）

```
鲸鱼娘/
 ├ HANDOFF.md                    ← 本文件（交接快照）
 ├ AGENTS.md                     ← 工作区级 Agent 指南（上游规范已回 vendor/）
 ├ UPSTREAM.md                   ← ✅ fork 来源、对齐策略、许可证声明
 ├ docs/                         ← 设计稿 + DEVELOPMENT.md（规范开发文档）
 ├ docs/fork-deltas.md           ← 待建（改桌宠后逐条记）
 ├ pet-suite/                    ← 待建：将来写插件（core / tts / qq / live）
 └ vendor/dsh-pet-indesktop/     ← ✅ 桌宠源码（已 clone，remote=upstream）
 └ mimo-pkg / mobile-pkg / prime-memory-pkg / ppy-readme.md  ← ✅ DSH 插件参考材料
```

## 九、Fork 策略（桌宠源码）

本项目**分叉自养**：不跟随上游更新，上游仅作参考。

```
origin    = 我们自己的仓库        ← 只往这里推
upstream  = MerZlin/dsh-pet-indesktop   ← 只 fetch 做对比，永不 merge、永不 push
```

- **永不执行 `git merge upstream/main`**；上游有新修复时，看 `git diff upstream/main -- <我们动过的路径>`，手动摘取。
- 改动尽量集中在少数模块（`pet/chat/`、`features.py`、设置页、菜单），避免重命名与大改目录结构——这是将来能手动对齐的前提。
- **每改一处就记一条**到 `docs/fork-deltas.md`（按模块一句话：改了什么、为什么）。半年后 `git diff` 全是噪音，只有这份清单还能用。
- 保留上游 `LICENSE` 与版权声明（MIT 硬要求），并注明修改来源。
- 版本号建议 `v4.4.0-whale.N`，与上游区分。

## 十、协作约定

- 任何新功能都先对齐设计稿 §3 的组件划分（`core` / `tts` / `qq` / `live`），不要临时加 row。
- 桌宠侧改动遵守其仓库 `AGENTS.md`（feature_activation、测试先行、三份证据、ruff + pytest）。
- 遇到「设计稿没覆盖」的新需求，先改设计稿再写代码，避免代码与文档分叉。
