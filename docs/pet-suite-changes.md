# pet-suite-changes · 插件 / 主仓变更记录

> 本仓（[`PangBai-x/dsh-pet-suite`](https://github.com/PangBai-x/dsh-pet-suite)）的改动记录：组合包 `pet-suite/`、`pet-probe/`、`mimo-pkg/`、`scripts/`、`tools/`，以及本仓文档（设计稿 / [DEVELOPMENT.md](DEVELOPMENT.md) / 部署教程 / 角色卡等）。**轻量**：按日期追加，不设编号、不设生成器。
>
> **桌宠侧（`vendor/dsh-pet-indesktop/`，独立仓库 [`PangBai-x/dsh-pet-indesktop`](https://github.com/PangBai-x/dsh-pet-indesktop)）的改动不记这里**：见桌宠仓的 [`docs/fork-deltas.md`](https://github.com/PangBai-x/dsh-pet-indesktop/blob/main/docs/fork-deltas.md)（目录）/ [`docs/fork-deltas-archive.md`](https://github.com/PangBai-x/dsh-pet-indesktop/blob/main/docs/fork-deltas-archive.md)（归档卷，只追加）、`UPSTREAM.md` 与 `AGENTS.md`。**2026-12-17 文档分仓前的旧台账整本留在桌宠仓**——它同帐记录了 2026-12-17 前的插件 / 文档侧改动（如 D 编号段、R7/R9/R12–R25 等），可按 D/R 编号去那边搜，不拆不回写。
>
> **分仓约定（2026-12-17 起）**：**改桌宠只提交桌宠仓；改插件 / 本仓文档只提交本仓。** 跨两仓的改动，两边各记自己那部分。

## 怎么记

- 在下方「记录」末尾按日期追加一段：`**YYYY-MM-DD · 一句话标题**`。正文写清「改了什么 + 为什么 + 验证结果」，一两段即可；同日多笔就多段。
- 改了插件版本号 / 宿主兼容矩阵 / 部署命令的，把版本写进同一段。
- 设计稿决策表的新行：D 编号冻结在 D190，新行用「日期 · 标题」或 `R<n> / 日期`（`R<n>` 指桌宠仓台账的轮次；本仓改动直接写日期或标题，不再领新 R 轮次）。

## 记录

**2026-12-13 · 插件侧「所有出声按所属档的 TTS 链」**：`POST /pet/v1/tts` 认 `entry`（按入口当前绑定档，`session_id` 优先）；档关闭语音生成 / 额度用完回 `403 tts-disabled`；缓存键改跟实际出声的那一环、逐环先查缓存再合成、失败环冷却 60s、缓存键进版本位。插件单测 642/642、`tsc` 净。桌宠侧配套（带档朗读、缓存键跟档跟音色、插件拒绝后不退本地引擎）与完整叙事见桌宠仓台账 `R24 / 2026-12-13`。

**2026-12-14 · 插件兼容 DSH 0.3.0-rc.1**：`msedge-tts` 顶层静态 import 触发 0.3.0 加载器崩溃（`createRequire.resolve.paths`）→ 改 `import type` + 缓存动态 `import()`（`loadMsEdge`），双版本兼容；新增源码护栏。插件 643/643。

**2026-12-14 · 宿主版本钉切到 0.3.0-rc.1**：`scripts/start-whale.sh/.cmd`、DEVELOPMENT §3/§4、两份部署教程、AGENTS 同步；`.sh` 加 Node 基线提示。真机 profile 需同步升级 `dshmarket@1.88.1` / `@xrn1997/dsh-session-delete@0.17.0`（否则 0.3.0 跳过这两个插件）。

**2026-12-14 · 0.3.0 的 `/pet/v1` 全线 401 修复（兼容复查）**：0.3.0 `webServer.register` 的 `auth` 缺省改成 `required`，桌宠 Bearer 在 handler 之前被挡；`api.ts` 注册 `/pet/v1` 时声明 `auth: authPolicyFor` 选择器（`/pet/v1/health` 恒 anonymous；带 `Authorization` 头交回插件 token 门；只带 cookie 走宿主 `required`），handler 收 `peer`；0.2.2 不破。插件 644/644。

**2026-12-16 · 宿主升级 DSH 0.3.0-rc.2（保留 rc.1 / 0.2.2-rc.5 兼容）**：逐包核查无破坏性变更，插件源码不改；版本钉与兼容范围同步，三版（rc.2 / rc.1 / 0.2.2-rc.5）隔离 HOME 实测通过。插件 644/644。

**2026-12-16 · 插件改成可发布 npm 包 + GitHub Release 流水线**：`pet-suite/package` 可 `npm pack`（prepack = build + test，`scripts/publish.mjs`）；`.github/workflows/release-plugin.yml` 由 tag `v*` 触发打 tgz + sha256 挂 GitHub Release。详见桌宠仓台账 `R25 / 2026-12-16`。

**2026-12-17 · 宿主升级 DSH 0.3.0-rc.3（保留 rc.2 / rc.1 / 0.2.2-rc.5）**：`dsh.compatibility.dshReleases` 增 `0.3.0-rc.3: compatible`（矩阵 4 项）；版本钉切 rc.3（start-whale 脚本 / 部署教程 / DEVELOPMENT / AGENTS）。rc.3 联网实测（health / overview / client bundle / cards / dump-config）通过，插件 644/644。

**2026-12-17 · 插件发版 0.2.0（tag `v0.2.0` → GitHub Release）**：`package.json` 0.1.0 → 0.2.0（含 0.3.0 兼容、状态卡 openid 绑定等）；`tsc` 净、`node --test` 644/644、`npm pack` 产出 `dsh-pet-suite-0.2.0.tgz`；Release 资产与 digest 一致。

**2026-12-17 · 文档分仓（R29）**：桌宠台账（归档卷 / 目录 / 生成器 `scripts/ledger_index.py`）、`UPSTREAM.md`、桌宠版本与 pytest 基线快照、全量测试标准跑法整体迁入桌宠仓；本仓删掉对应文件，新建本记录，`AGENTS.md` / `DEVELOPMENT.md` / `README.md` / 设计稿的引用改指桌宠仓。此后改桌宠只提交桌宠仓、改插件只提交本仓。同日整体排查：`AGENTS.md` 的 vendor `docs/` 计数校准为实测（约 289 份 / 17MB），删掉空的 `tools/__pycache__`；详见桌宠仓台账 R29 追加。

**2026-12-18 · 清理主仓重复的桌宠打包条**：分仓时 `AGENTS.md` 留下一条「打包桌宠 Windows 包」，与桌宠仓 `AGENTS.md` 的权威规则重复；一个会话改桌宠打包时顺手同步了它并提交本仓，造成「插件仓提交桌宠文档」。本笔删掉该重复条与本仓变更记录里的对应段；桌宠打包规则只在桌宠仓 `AGENTS.md` / `docs/ONEDIR_PACKAGING.md` 维护，本仓不再复述。纯文档，不涉代码 / pytest。

**2026-12-18 · 本机 Node 升级 26.15.1 兼容核实（插件不需功能性迭代）**：用系统 Node v26.15.1 / npm 11.21.3（`D:/environment/nodejs`）复跑插件：`tsc -p .` 净、`node --test` **644/644**（加 `--throw-deprecation` 亦全过，无弃用告警）、四个运行依赖（schemastery / msedge-tts / silk-wasm / sherpa-onnx-node）在 26 下均可加载；已发布的 v0.2.0 Release tarball 在 26 下 `npm install` + `import('dsh-pet-suite')` 正常。DSH 0.3.0-rc.3 engines = `^24.22.3 || >=26.13.1`，26.15.1 在支持范围。改动仅工程面：`package.json` / lock 的 `engines` 补 `"node": ">=24.9.0"`（插件兼容矩阵横跨 0.2.2-rc.5 → 0.3.0-rc.3，取下限最低的 0.2.2-rc.5 的 engines 线；插件代码本身 Node 22 亦可跑，本机 22.23.4 复跑同为 644/644）；`release-plugin.yml` 拆出 `test` job 跑 Node 24 + 26 矩阵，`release` 依赖它；DEVELOPMENT 环境快照与三份部署教程的 Node 版本 / DSH engines 口径同步（原教程写的 `>=24.9.0` 是 DSH 0.2.2 的旧值，已改为 0.3.0-rc.3 的 `^24.22.3 || >=26.13.1`；三份教程状态头补 2026-12-18 同步注记）。不改版本号、不发新版（0.2.0 产物在 26 下已验证可用）。

**2026-12-18 · 两仓整体排查（Node 26 / 三端 Chat 变体落库后）**：主仓 Node/engines 口径对齐（三份教程状态头、变更记录笔误修正），`release-plugin.yml` 语法与 matrix 校验通过（test 24/26 + release needs test）；`D:\environment\nodejs` 实测 v26.15.1 / npm 11.21.3；插件在系统 Node 22.23.4 下 `node --test` 仍 644/644；主仓 Markdown 相对链接 0 失效。桌宠仓无改动、工作树干净，台账 `--check` 30 轮 / 213 段一致，三端只出 `webm-chat` 文档与守卫（`test_ci_workflows.py`）一致、无悬空引用。

**2026-12-18 · 两仓整体排查（R31 落地后首轮）**：桌宠仓 R31（4.4.62–4.4.65）落地后复核两仓——版本号 / 快照（7312 passed / 15 skipped，收集 7327）/ README 变更日志一致；桌宠侧清理「SAPI 已删」后的旧注释与文档口径（`ADDING-A-TTS-PROVIDER.md`、`DEV-HANDOVER.md`、`ONEDIR_PACKAGING.md`、bench / verify 脚本与 5 个测试注释）、文档计数（290 份 / 17MB、INDEX 229KB）与并行实测数字，记桌宠仓台账 R31 追加；本仓 `AGENTS.md` 的 vendor docs 计数同步 290 份。本仓无指向已删路径的悬空引用、Markdown 相对链接 0 失效，两仓工作树已提交干净。**遗留关闭**：用户裁定补录——桌宠仓已补合并交付证据报告 `docs/PR-REPORT-TTS-GATE-4.4.62-4.4.65-2026-12-18.md`（四笔提交合并三份证据，实现 47 / 测试 31 / 文档 20 文件次，+1336 / −967 行；已登记桌宠仓 `docs/INDEX.md`）。

**2026-12-18 · 官方 Bot「扫码连接」**：QQ 官方 Bot 设置页新增「生成二维码（扫码连接）」——接 QQ 开放平台第三方 Agent 扫码 SDK（`@tencent-connect/qqbot-connector` 1.2.0）在服务端起一轮绑定任务，手机 QQ 扫码并选择机器人后平台下发 AppID / AppSecret；客户端轮询 `/pet/v1/admin/qq/qr/{start,status,cancel}`，成功后自动填入 AppID / AppSecret 并勾选启用，仍需点底部「保存」生效。二维码在本地用 `qrcode-generator` 渲染成白底 SVG data URL（不走外部图床）；会话 5 分钟超时、二维码过期由 SDK 自动换新码、取消 / 重新生成即停旧轮询、AppSecret 只在内存活到本轮会话结束且不写日志。两个新依赖均为缓存动态 `import()`（沿用 R24 护栏：不顶层静态 import，缺依赖只让扫码这一步显式报错，不拖垮 core row / 0.3.0 加载器）；三个路由走原管理面鉴权。插件 `tsc` 净、单测 **651/651**（新增 `test/qq-qr.test.mjs` 7 条：会话生命周期 / 失败显式报错 / 取消·重开·超时 / 默认二维码渲染 / 路由鉴权 / 源码与 hooks 护栏）；真实 SDK 冒烟（未扫码，生成真实二维码链接后取消）通过。版本号不动（0.2.0，未发新版）。

**2026-12-19 · Windows 启动脚本切局域网模式（跨机桌宠联调）**：`scripts/start-whale.cmd` 由 `--host 127.0.0.1` 改为绑本机内网 IP `192.168.1.166` 并加 `--trusted-host`（DSH web 拒绝 `0.0.0.0`，必须具体网卡地址；默认 IP 可用 `set WHALE_HOST=<新 IP>` 覆盖，DHCP 变动需重设）；保持 ASCII-only + CRLF。另一台桌宠的 `base_url` 须显式设 `http://192.168.1.166:3001`（默认 loopback 不可跨机），Windows 防火墙需入站放行 TCP 3001。Linux 脚本不动（服务器继续 loopback + Nginx 反代）。DEVELOPMENT §4 同步；插件代码 / 版本不动。

**2026-12-19 · 宿主升级 DSH 0.3.0-rc.4（保留 rc.3 / rc.2 / rc.1 / 0.2.2-rc.5）+ 插件 0.2.1**：rc.3→rc.4 实包对比：388 包统一升版本，真正有代码改动的仅 10 个包（dsh-client-ui-tool / dsh-tool-bash / dsh-client-modules〔仅 commit 常量〕/ dsh-client-ui-connectors / settings-account / settings-general / sidebar / timeline / dsh-exec-host / dsh-cua-windows 原生二进制），无新增升级指南条目（README 最新节仍是 v0.3.0-rc.2），engines 仍 `^24.22.3 || >=26.13.1`；插件用到的接口面（web-app / plugin-manager / client-connection / cordis-host-runner / ui-slots / ui-settings / ui-conversation / ui-chat）零变更 → 插件源码不改。改：`package.json` 增 `0.3.0-rc.4: compatible`（矩阵 5 项）、版本 0.2.0→0.2.1（lock 同步）；版本钉切 rc.4（start-whale 脚本、三份部署教程、DEVELOPMENT §3/§4、AGENTS、README 直链示例 v0.2.1）。验证：隔离 HOME + 真机 web profile 副本：rc.4 启动无 skipping/failed import，health 200 / overview 200（4 组件 enabled）/ 客户端资产 200 / 合并 client bundle 200（含 dsh-pet-suite/client.js）/ cards create 200 / dump-config 4 行 pet-suite；旧版 rc.3、rc.1、0.2.2-rc.5 冒烟 health 200 + overview 200 + 4 组件 enabled + 无 skipping；Node 26 下 tsc 净、全量 651/651。

**2026-12-19 · 插件发版 0.2.1（tag `v0.2.1` → GitHub Release）**：main 推送 `5227f77`（Windows 启动脚本局域网模式）+ `628d4ff`（DSH 0.3.0-rc.4 兼容）；推 tag `v0.2.1` 触发 release-plugin 流水线（Node 24/26 测试矩阵 + npm pack + sha256），Release 资产 `dsh-pet-suite-0.2.1.tgz`（372,853 B，sha256 `5627424035f7e9f711e0316b75e7954b212853bde69aa6b84b819d8e13ca5506`，与 `.sha256` 一致）与 `.sha256` 均已可下载；包内 version 0.2.1、兼容矩阵 5 项。npm 发布未做（本机无 npm 登录且网页注册被 Cloudflare 拦截）。

**2026-12-19 · 插件 0.2.2（`/voice` 纯截图 + TTS 缓存共用验证，配套桌宠 4.4.66）**：① `pet-suite/package/src/api.ts` `/voice`：新增 `hasAudio` / `hasScreenshot` 判定，两者都空才回 400 `invalid-audio`；仅在 `hasAudio` 时解码校验 WAV、检查 `sttChain`、过 `sttGate`、调 STT 与 `sttCommit`；`content` 改为 `buildPromptContent(transcript.trim() ? transcript : '请看这张截图。', refBlocks)`——修复桌宠未录音直接「截图并发送」时附带一句「你好」（桌宠 4.4.66 静音丢弃 + 纯截图只发截图）。② 新增 `pet-suite/test/voice-route.test.mjs`（4 条：纯截图放行且不触 STT/闸门、闸门关闭也放行、既无 audio 又无 screenshot 400、有 audio 但 STT 未配置 503）；`pet-suite/test/tts-slot.test.mjs` 追加缓存共用用例（同档同文跨 `session_id` / `entry` 只合成一次、key 相同——`ttsCacheKey` 本就只含最终生效环 + 音色 + 文本，不含 `slotId`，未改实现）。③ 版本 0.2.1 → 0.2.2（`package.json` + `package-lock.json` 两处）；`npm run build`（`tsc -p .`）净、`npm test` 656/656。④ 配套桌宠 4.4.66（vendor 仓 `3e08240`，已推 main）：联动桥接插件版本自检（桥接版本保持 0.2.0，仅桥接插件自身需要适配 DSH 变化等改动时才迭代）、安装器 `PrepareToInstall` 先停进程、LOL 全屏热键 `WH_KEYBOARD_LL` 回退（全屏置顶不修）、静音丢弃/纯截图发送、语音回复朗读带会话归属 + `_Worker` 工具打断补换行使桌宠/AI 对话/Web 朗读共用同一条 TTS 缓存、托盘「全屏时自动隐藏」。未打包、未发 Release、未推 tag。
**2026-12-19 · 插件 0.2.3（语音归属退入口 + 合成留痕 + 快慢失败冷却，配套桌宠 4.4.69）**：用户反馈「偶现音色与设定不一致，甚至有时候是 tts 的声音，但不知道这个 tts 是插件那边的还是桌宠这边的（另一台电脑连本机时出现）」。本机实况：语音链 `breeze → mimo → Edge 兜底`，两个档都没绑 TTS（出声一律走全局链各环自己的音色）。① `pet-suite/package/src/api.ts`：抽 `speechScopeOf` / `speechSlotOf`，`POST /pet/v1/tts` 与 `POST /pet/v1/stt` 在会话不在映射里时退到请求给的入口（此前悄悄按「未绑档」走——另一台桌宠新建过会话时，本机缓存的会话 id 就过期了，正好踩这条路）；响应新增 `ringName`（实际出声的环在设置里的名字）；新增 `GET /pet/v1/debug/tts-trace`（最近 60 次合成的留痕：谁念的 / 哪些环被跳过或失败及原因 / 归属怎么落到档，附冷却参数）——`ctx.logger` 对 boot.log 不可见（DEVELOPMENT §8 M1-6），此前环回退、冷却跳过零日志。② `pet-suite/package/src/tts.ts`：冷却分快慢失败——`TTS_SLOW_FAIL_MS`（5 秒）内回错的只冷却 `TTS_RING_RETRY_FAST_MS`（10 秒），撞满超时才 `TTS_RING_RETRY_MS`（60 秒）；此前任一环失败一次就冷却 60 秒，期间句句是备环甚至 Edge 的音色。`TtsService` 新增 `trace()`（环形缓冲 `TTS_TRACE_MAX` = 60）、`synthesize` 入参加 `scope`（只进留痕）、`TtsResult` 加 `ringName`；`failedAt` 连带记「是不是慢失败」。③ `pet-suite/test/tts-slot.test.mjs` +4（会话过期退入口并留痕、`ringName` + 留痕记原因、慢失败才冷却 60 秒、全链失败也留痕）。④ 版本 0.2.2 → 0.2.3（`package.json` + `package-lock.json` 两处）；`npm run build`（`tsc -p .`）净、`npm test` 660/660。⑤ 配套桌宠 4.4.69（vendor 仓 R32）：TTS / STT 请求一直带入口、桌宠超时 30 → 35 秒（比插件单环超时略长）、每句记「语音来源」、退本地引擎时冒泡说明。未打包、未发 Release、未推 tag；插件改动要宿主重启才生效（本轮不重启 3001）。
