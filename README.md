# 鲸鱼娘 × DSH 多通道

把桌宠改成 DSH 原生形态：**DSH 是唯一的大脑**（会话 / 人格 / 记忆 / 模型 / 工具），**桌宠只是壳**（渲染 + 播放 + 触发），QQ、B 站与抖音直播是 DSH 的**通道插件**。目标是桌宠、手机 QQ、DSH Web 背后是同一个人、同一份记忆；群聊 / 私聊 / 直播的记忆默认完全隔离。

本仓库放**通道插件 `dsh-pet-suite` 与插件 / 项目文档**。桌宠源码和它自己的文档（改动台账、UPSTREAM、PR 报告）在另一个仓库——两个仓的文档自 2026-12-17 起完全分开：**改桌宠只动桌宠仓，改插件只动本仓**。

## 两个仓库

| 仓库 | 内容 | 本地位置 |
|---|---|---|
| [`PangBai-x/dsh-pet-suite`](https://github.com/PangBai-x/dsh-pet-suite)（本仓库） | 组合包 `pet-suite/`、探针与参考包、设计稿、开发文档、部署教程、插件变更记录 | 工作区根 |
| [`PangBai-x/dsh-pet-desktop-cpp`](https://github.com/PangBai-x/dsh-pet-desktop-cpp)（原 `dsh-pet-indesktop`） | 桌宠源码 + 桌宠文档（`AGENTS.md`、`UPSTREAM.md`、`docs/fork-deltas*.md` 台账、`docs/PR-REPORT-*`），基于 [`MerZlin/dsh-pet-indesktop`](https://github.com/MerZlin/dsh-pet-indesktop) 原作作品用 C++ 重构（上游 MIT 版权与许可保留在其 `NOTICE`），分叉自养 | `vendor/dsh-pet-indesktop/` |

桌宠仓库不嵌在本仓库里（`.gitignore` 排除了 `vendor/`），要单独 clone 到 `vendor/` 下：

```bash
git clone https://github.com/PangBai-x/dsh-pet-suite.git 鲸鱼娘
cd 鲸鱼娘
git clone https://github.com/PangBai-x/dsh-pet-desktop-cpp.git vendor/dsh-pet-indesktop   # 仓库已改名 dsh-pet-desktop-cpp；本地目录沿用旧名
# 上游只 fetch 做对比，永不 merge、永不 push（见桌宠仓 UPSTREAM.md）
git -C vendor/dsh-pet-indesktop remote add upstream https://github.com/MerZlin/dsh-pet-indesktop
```

## 目录

```
├ AGENTS.md      工作区级 Agent 指南：项目在做什么、硬性红线、改动纪律
├ HANDOFF.md     早期交接快照（历史；当前状态看 docs/DEVELOPMENT.md §0）
├ docs/          开发指南、设计稿、插件变更记录（pet-suite-changes.md）、部署教程、角色卡
├ pet-suite/     dsh-pet-suite 组合包：package/ 插件本体（说明见其 README.md），test/ 纯函数单测
├ pet-probe/     M0 探针插件（协议验证的历史证据）
├ mimo-pkg/      dsh-mimo-tts 源码（web-tts row 的骨架参考）
├ scripts/       宿主启动脚本、HTTPS 反代、试听样本生成
├ tools/         文档检索、STT / TTS 契约探针
└ vendor/dsh-pet-indesktop/  桌宠仓（独立 clone，不入本仓）：源码 + AGENTS / UPSTREAM / 台账 fork-deltas* / PR 报告
```

## 从哪读起

1. [AGENTS.md](AGENTS.md)：半分钟知道项目是什么、不能碰什么。
2. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)：开发指南的唯一入口——环境、里程碑、红线、待验证清单。
3. [设计稿](docs/DSH原生人格与多通道-设计稿-v1.0.md)：设计权威；与其他文档冲突时以它为准。
4. [docs/pet-suite-changes.md](docs/pet-suite-changes.md)：本仓（插件 / 文档）变更记录；桌宠改动台账在桌宠仓 [docs/fork-deltas.md](https://github.com/PangBai-x/dsh-pet-desktop-cpp/blob/main/docs/fork-deltas.md)（目录，完整叙事在归档卷）。

## 开发环境

- **Python 3.11**（桌宠仓脚本 / 契约探针 / 本地保留的旧版 Python 桌宠；桌宠主线是 C++，工具链见桌宠仓 `cpp/README.md`）：虚拟环境放在工作区的 `.venv/`；调用一律走 `.venv\Scripts\python` 或 `py -3.11`。
- **Node.js 与 pnpm**（插件）：`dsh` 命令行用 `npx -y @deepseek-ai/dsh`。
- 版本、路径与实测记录见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) §3。

## 不入库的东西

用户数据、凭据、构建产物、虚拟环境一律不入库（见 `.gitignore`）。密钥与账号标识只放在 DSH home 的本地配置里。

## 许可证

本仓库自研插件代码（`pet-suite/package/`，`dsh-pet-suite`）采用 **AGPL-3.0-or-later**（GNU Affero General Public License v3.0 或更高版本），许可全文见 [LICENSE](LICENSE)：
- 允许二次开发、商用；
- 修改/分发（包括作为网络服务运行修改版）必须按 AGPL-3.0 开源对应源码；
- 必须保留原版权声明与仓库署名（`PangBai-x/dsh-pet-suite`），见 [NOTICE](NOTICE)。

桌宠仓库（`vendor/dsh-pet-indesktop`）自 **v4.4.82** 起与主仓同为 **AGPL-3.0-or-later**（见其 `LICENSE` / `NOTICE`），上游 `MerZlin/dsh-pet-indesktop` 的 MIT 版权与许可原文原样保留在其 `NOTICE` 与 `THIRD_PARTY_NOTICES.md` 第 0 节；旧 Release（v4.4.77 及更早）已于 2026-12-22 撤回删除、其历史重置为以单条 AGPL 初始提交为根（当前无软件 Release，仅素材 Release `assets-v1` 保留）；来源说明与独立重构政策见 [桌宠仓 UPSTREAM.md](https://github.com/PangBai-x/dsh-pet-desktop-cpp/blob/main/UPSTREAM.md)。
第三方依赖各自遵循其许可（其中 `@tencent-connect/qqbot-connector` 为 `UNLICENSED`，详见插件 README）。
