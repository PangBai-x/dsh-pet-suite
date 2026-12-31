# 鲸鱼娘 × DSH 多通道

把桌宠改成 DSH 原生形态：**DSH 是唯一的大脑**（会话 / 人格 / 记忆 / 模型 / 工具），**桌宠只是壳**（渲染 + 播放 + 触发），QQ、B 站与抖音直播是 DSH 的**通道插件**。目标是桌宠、手机 QQ、DSH Web 背后是同一个人、同一份记忆；群聊 / 私聊 / 直播的记忆默认完全隔离。

本仓库放**通道插件 `dsh-pet-suite` 与插件 / 项目文档**。

> **配套桌宠**：独立仓库 [`PangBai-x/dsh-pet-desktop-cpp`](https://github.com/PangBai-x/dsh-pet-desktop-cpp)（源码与文档均在那边）。

## 目录

```
├ AGENTS.md      工作区级 Agent 指南：项目在做什么、硬性红线、改动纪律
├ HANDOFF.md     早期交接快照（历史；当前状态看 docs/DEVELOPMENT.md §0）
├ docs/          开发指南、设计稿、插件变更记录（pet-suite-changes.md）、部署教程、角色卡
├ pet-suite/     dsh-pet-suite 组合包：package/ 插件本体（说明见其 README.md），test/ 纯函数单测
├ pet-probe/     M0 探针插件（协议验证的历史证据）
├ mimo-pkg/      dsh-mimo-tts 源码（web-tts row 的骨架参考）
├ scripts/       宿主启动脚本、HTTPS 反代、试听样本生成
└ tools/         文档检索、STT / TTS 契约探针
```

## 从哪读起

1. [AGENTS.md](AGENTS.md)：半分钟知道项目是什么、不能碰什么。
2. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)：开发指南的唯一入口——环境、里程碑、红线、待验证清单。
3. [设计稿](docs/DSH原生人格与多通道-设计稿-v1.0.md)：设计权威；与其他文档冲突时以它为准。
4. [docs/pet-suite-changes.md](docs/pet-suite-changes.md)：本仓（插件 / 文档）变更记录。

## 开发环境

- **Python 3.11**（契约探针等脚本）：虚拟环境放在工作区的 `.venv/`；调用一律走 `.venv\Scripts\python` 或 `py -3.11`。
- **Node.js 与 pnpm**（插件）：`dsh` 命令行用 `npx -y @deepseek-ai/dsh`。
- 版本、路径与实测记录见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) §3。

## 不入库的东西

用户数据、凭据、构建产物、虚拟环境一律不入库（见 `.gitignore`）。密钥与账号标识只放在 DSH home 的本地配置里。

## 许可证

本仓库自研插件代码（`pet-suite/package/`，`dsh-pet-suite`）采用 **AGPL-3.0-or-later**（GNU Affero General Public License v3.0 或更高版本），许可全文见 [LICENSE](LICENSE)：
- 允许二次开发、商用；
- 修改/分发（包括作为网络服务运行修改版）必须按 AGPL-3.0 开源对应源码；
- 必须保留原版权声明与仓库署名（`PangBai-x/dsh-pet-suite`），见 [NOTICE](NOTICE)。

第三方依赖各自遵循其许可（其中 `@tencent-connect/qqbot-connector` 为 `UNLICENSED`，详见插件 README）。
