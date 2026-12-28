# 鲸鱼娘 · DSH 原生人格与多通道 设计稿 v1.0

> 取代 `云端人格与双通道-设计稿-v0.1.md`（v0.1 的"自建云服务器 + PWA"方案已废弃：PC 常开，DSH 本身就是服务端）。
> **v0.1 文件已于 2026-11-21 删除**（工作区清理），其决策痕迹完整保留在本文 §18 差异表。
> 状态：**设计定稿并已进入实施**（2026-11-24 更新：M0–M3 完成、M4 待启动；实施状态与证据以 [DEVELOPMENT.md](DEVELOPMENT.md) 为准，本文只维护设计权威与决策台账）。
> §17「待验证」条目多数已消解（原地保留结论与证据，供追溯）；未消解条目才是当前技术前提。

---

## 1. 一句话结论

**DSH 是唯一的大脑，桌宠是壳（渲染 + 播放 + 触发），QQ 与直播是 DSH 的通道插件。**
人格、模型、记忆、会话全在 DSH 一处；桌宠不再持有任何模型配置。

```
                 ┌─────────────── DSH（唯一真相，PC 常开）───────────────┐
   手机浏览器 ─▶│  Web GUI（同一套前端，公网域名 + HTTPS 反代，D26/D177）  │
                 │                                                      │
   手机 QQ ─────▶│  qq row（OneBot 11）──┐                              │
                 │                       ├──▶ 同一个 session ◀── live row │◀── B 站弹幕
                 │  core: 人格 preset / 记忆 / 附件 / 视觉路由           │
                 │  tts row: 合成服务（HTTP 音频）                       │
                 └──────────────────────────▲───────────────────────────┘
                                            │ /pet/v1 (HTTP + SSE)
                                    ┌───────┴────────┐
                                    │ 桌宠（壳）      │
                                    │ 渲染/播放/触发  │
                                    └────────────────┘
```

---

## 2. 决策记录（本稿的依据）

> **行号约定（2026-12-12 起；2026-12-17 文档分仓后修订）**：D 编号冻结在 D190，不再发放。新加的决策行用「`R<n>` / 日期」或「日期 · 标题」作行号——`R<n>` 是[桌宠仓台账](https://github.com/PangBai-x/dsh-pet-desktop-cpp/blob/main/docs/fork-deltas.md)的轮次号（桌宠侧改动记那边；2026-12-17 前的插件段也还完整保留在那里，可按 D/R 编号搜），插件 / 本仓侧改动记本仓 [pet-suite-changes.md](pet-suite-changes.md)。已有的 D 行照旧有效，不改号。

| # | 决策 | 说明 |
|---|---|---|
| D1 | 不自建云服务器，也不做安卓端（2026-11-21 修订：部署形态演进见 **D14**） | PC 常开；DSH 就是本地服务端 |
| D2 | 桌宠聊天窗 = **DSH 当前会话视图** | 不做会话管理（新建/改名/置顶），只做当前会话 |
| D3 | 一个人格 = 一份 agent preset + 一份记忆 | 避免"两套提示词"造成人格漂移 |
| D4 | 所有 AI 配置（聊天模型 / 视觉模型 / TTS / 人格）移入插件设置 | 桌宠设置只留非 LLM 功能 |
| D5 | **视觉模型单独配置** | 聊天模型不支持图片，图片走独立视觉路由 |
| D6 | 文件解读走**附件上传通道**（不走本地路径） | 规避 DSH 沙箱的工作区限制 |
| D7 | **主动搭话不做**（历史口径，已被 R26 / 2026-12-13 取代） | 从范围中移除。R26 起改为「调度与生成在 DSH 插件、桌宠只取件呈现」，见该行 |
| D8 | 组件化 = 一个组合包 + 多个 row，row 级独立启停 | 不拆成多个 npm 包 |
| D9 | QQ **双传输**：官方 Bot（appid+secret）+ OneBot 11（NotRainMeow） | 官方应用已申请到；两种实现同一 `QqTransport`，可并存 |
| D10 | 直播 = 自己的 B 站直播间 + 无开发资质 → 非官方 ws | 匿名优先，zlib 解包，不加 brotli 依赖 |
| D11 | 弹幕活跃时**不逐条回复** | 抽样 + 冷却 + 每分钟上限 |
| D12 | **TTS 分层接入**（2026-11-21 修订）：首选桥接已装音色工坊（`dsh-xiaomi-tts` 开放 API 导出音频），内置 `edge-tts`（兜底）+ 通用 OpenAI 兼容端点，不做逐家自研适配 | 一步获得 10+ 供应商；豆包/BreezeBlue/MiMo 经工坊或兼容端点获得，避免逐家维护（§11.1） |
| D13 | **SILK 转码不引入 Python 依赖**（2026-11-21 修订）：按 协议端自带转码 → silk-wasm → Python sidecar 顺序验证 | pilk/pysilk-mod 是 Python 库，为转码拉起 sidecar 进程是栈倒退（§17-5） |
| D14 | **部署拓扑分层**（2026-11-21）：① 同机（开发默认）→ ② LAN 分离（桌宠=个人电脑，DSH=常开机/WinServer）→ ③ 远端（公网域名 + Nginx 反代 + SSL **优先**，**禁止裸 HTTP 公网**）。桌宠从第一天按瘦客户端实现：base_url 可配 + 每客户端 token + HTTP 直连 + 重连预算可调 | DSH 可装 WinServer（已确认）；**服务器形态 = DSH 桌面版（2026-11-22 用户裁定）**：autologon + 开机自启常驻，RDP 可操作完整界面；备选 web profile 服务化（§17-17）；`/pet/v1` 与位置无关；组网方案避免公网暴露与备案（历史口径，已被 D177 取代：现为公网域名 + Nginx 反代 + SSL）；桌宠无状态（只有只读缓存），天然多设备。**复审注记（2026-11-22 晚）**：desktop profile 类型级被 Electron 独占（§17-18 实锤）→ 甲形态下手机/PC 浏览器永远看不到大脑（手机=QQ 通道，mobile UI 是甲的浏览器口）；乙形态浏览器即完整脑 → **2026-11-24 最终裁定（统一 `dsh web`，桌面端出局）**：**Windows 与 Linux 都只部署 `dsh web`**（web profile + 常驻服务/自启；Windows 可用 NSSM/任务计划；「桌宠拉起」已于 D78/D95 退役，见 D95 行）；**DSH 桌面端不纳入本项目**——即使机器上装了 DeepSeek Harness 桌面版，也不作为宿主、不向它装 pet-suite、不探测其端口，桌面端与桌宠系统互不影响。开发/验收唯一宿主 = whale home 的 `web` profile（`pet-suite`；`pet-probe` 留桌面侧作桌面侧探针）；手机/PC 浏览器打开同一 Web GUI，会话在服务端，天然不丢。D26 派生表述按此清理：Windows 与 Linux 的手机访问都走 Web GUI（公网域名 + HTTPS 反代），mobile UI 不再是 Windows 的唯一浏览器口；部署硬基线与步骤骨架见 [服务器部署教程.md](服务器部署教程.md)。**2026-11-25 增补（DSH_HOME 双 home 隔离，用户裁定"完全独立、零会话共享"）**：鲸鱼娘整套系统用独立数据根 `DSH_HOME`（本机 = `%USERPROFILE%\.dsh-whale`），与机器上可能存在的 `~/.dsh`（DSH 桌面版个人数据）完全隔离——`profiles/`、`sessions/`、`storages/`、pet-suite store、`.credentials.yaml` 全套独立，实测会话只落 whale home、旧 home 零增长；profile 固定 `web`（`dsh web` 默认 profile），插件配置在 `profiles/web/cordis.patch.yml`；`pet-probe` 留在桌面侧 `~/.dsh` 作桌面侧探针。启动脚本 `scripts/start-whale.cmd/.sh`；实测记录见 [Linux部署教程.txt](Linux部署教程.txt) / [WindowsServer部署教程.md](WindowsServer部署教程.md)（v0.5 起按平台拆分，索引页见 [服务器部署教程.md](服务器部署教程.md)）。 |
| D15 | **翻译走官方翻译 API**（2026-11-21）：百度/阿里官方机器翻译 API（免费配额：阿里约 100 万字符/月、百度标准版 5 万/月，以官网为准；**腾讯已取消免费配额（2026-11-21 核实），不接入**），多供应商可配（appId+secret 入 keyring）+ 供应商级降级；**兜底规则**：翻译 API **未配置** → 聊天模型兜底（直调、不进会话）；翻译 API **已配置但失败** → 显式报错**不兜底**；keyless web 端点（Google gtx / Edge auth）**弃用**——2026-11-21 本机实测被墙（HTTP 000）与路径漂移（404） | 官方契约稳定、国内直连；OCR 文本量小，最低档免费配额也用不完；手动翻译场景 QPS=1 充裕；翻译属非 LLM 功能，配置归桌宠侧不违反红线 8；失败不换路的哲学与上游网络文档一致；M2 删 `chat.providers` 后兜底分支随之消失（§14.6） |
| D16 | **会话内翻译不做**（2026-11-22）：注册 `translate` 工具 / 关键词拦截 / `/翻译` 命令快路径评估后全部否决——工具化每次仍走 LLM（与省 LLM 的初衷矛盾）；命令快路径要为月均一两块钱的量给 core 加会话内分支，复杂度不值；关键词拦截有误判与群聊配额攻击面 | 翻译保持桌宠侧本地工具（动作条两动作），会话内的翻译需求由模型直接完成（§14.6 范围决定） |
| D17 | **语音输入 = 三热键开关式**（2026-11-22；**2026-11-24 交互改版**）：**录音开关**（按一下开始；**录音中再按 = 取消并直接丢弃**）/ **发送**（**录音中先结束录音再发送**；结束由发送判定）/ **截图并发送**（同前，发送那刻截全屏，图+转写同条消息进视觉路由）。待发送态只在发送失败后出现（音频保留可重试；F9 再按 = 重新录，上段丢弃）。**录音期间气泡常驻**（不 3.2s 消失；取消/发送/到上限由结果提示替换）。只用按下沿 → 复用 `pet/hotkeys.py`（RegisterHotKey），不新增按键轮询；录音仅麦克风（`QAudioSource`，不碰系统回采设备）；STT 归 core（`SttProvider`，对称 TtsProvider），桌宠只录音+上传 | RegisterHotKey **吞键**（绑裸字母 = 全局打不出该字母）→ 默认绑 F 区（F9 录音 / F10 发送 / F11 截图并发送）可改；录音上限默认 60s、**可配置 10–240s**（240s≈7.68MB 留在插件 8MB 之下），**到上限 = 整段取消丢弃**（不截断、不发送、气泡显式说明）；录音期间暂停 TTS 播放（防扬声器漏音进麦克风） |
| D18 | **STT 本地部署首选 VibeVoice-ASR-BitNet**（2026-11-22；同日修订：本地化降为**可选升级项**；2026-11-23 再修订：duet 环否决后链序仍为云端主备 → 本地可选，见 D19）：微软开源（**MIT**），BitNet 压缩 0.3B（4.62GB→**1.58GB**），官方推理器 **VibeASR.cpp**（Windows x64 运行时，纯 CPU 实时 RTF<1，AVX2+3 线程，8GB 内存即可），技术报告称中文基准占优；**宿主裁定（2026-11-22）：不与本项目同服务器**——候选宿主 = 桌宠侧个人电脑（Windows），core 经内网/公网域名调用，调用形态与音频路径启用时再定；备选云端 OpenAI 兼容端点（Groq Whisper / SiliconFlow SenseVoice）；**local-stt 类封装壳否决**（对 core 无增益，其 Moonshine 后端仅英语） | 部署形态见 §11.3；生态新（半年）→ 服务化形态/中文 CER/静音幻觉三项入 §17-22 实测；升级路径：VibeVoice-ASR-Streaming-1.5B（同 MIT）→ 边说边出字 |
| D19 | **STT 供应商链**（2026-11-23 三次修订定稿，见行末注）：~~首选 = duet 转写（A2 协议移植形态）~~（2026-11-22）：从 `dsh-duet`（Apache 2.0，源码留工作区 `duet-pkg/`）**host 半提取 `realtime_v2` 协议客户端**，移植为 core 的 `SttProvider(duet)`——`/pet/v1/voice` 收到的音频由 core 流式喂 duet 云端路由取转写文本。**桌宠侧零改动（D17 三热键全保留）；零部署、零成本**（转写服务由 duet 作者承担，"目前免费"，定价受主流 STT 接口约束——超过即失去用户）。链序（2026-11-22 二次修订）~~：**duet → MiMo ASR（小米，兜底）→ 本地 VibeASR（D18 降为可选升级项）**~~（已被 2026-11-23 修订取代）。线上形态（2026-11-22 三次修订）：**主 = `openai-chat-audio`**（与视觉路由"模态进 chat"同构、SSE 白拿、单轮纯转写纪律）；备 = `whisper-transcriptions`（Groq 需代理 / SiliconFlow 国内直连，均为备形态薄适配）。**否决 A1 形态**（fork 其网页客户端：入口绑回网页按钮、D17 热键作废、语音被绑回网页） | 前置实测四项（§17-23，先于 M3 语音实现）：①协议代码可提取性 ②duet 服务器对 fork 客户端的版本/授权门（`compatibleVersion` 0.1.0–0.4.0、`publicServiceAuthorization`）③录好的音频喂流式 VAD 协议 ④免费额度/限流；实测失败自动跳过该环（云端 API 顶上，链已兜住）。Apache 2.0 代码入 MIT 项目：保留 LICENSE/NOTICE，来源登记 fork-deltas；单用户低 QPS，非滥用场景。**2026-11-23 修订（§17-23 实证）：duet 环否决出局**——realtime_v2 授权门/PCM 喂流/限流全通，但**用户转写文本永不下行**（ASR 结果云端内部消费），协议形状与 STT 用途不符；现行链序 = **MiMo（chat-audio 主）→ whisper-transcriptions（备）→ VibeASR（可选升级）**，见 §11.3；`duet-pkg/` 参考 clone 已于 2026-11-24 移除（公开源码 `https://github.com/YuMS/dsh-duet` 可随时重新 clone）；平台事实已固化（事实 35/37），不再作移植源；**2026-11-24 增补**：MiMo 官方文档核对（现行 `mimo-v2.5-asr`、请求只放 `input_audio` + `asr_options`、Base64 上限 10MB），新增 `dashscope-multimodal` 可选环（Qwen-Audio-3.1-ASR，详见 §11.3 / §17-30） |
| D25 | **Web 语音输入按钮（core 浏览器半）**（2026-11-22；**2026-11-24 实施路径定稿**）：DSH Web GUI 输入框旁加麦克风按钮：点击 → 浏览器 `getUserMedia` 录音（PCM 16k 单声道 wav）→ `POST /pet/v1/stt`（**纯转写端点**，复用 D19 链，**不入会话**）→ 转写文本**填入输入框不自动发送**（可编辑）。**形态 = 自建纯 JS 浏览器半**（`window.__ModuleLoader__` + `require('react')`，无构建链；duet client 半为同款形态参考）注册插槽 `conversation.input.activity`，填入走 `inputActions.insertText(text, captureInsertion())`；**录音中在麦克风旁显示 ✕ 取消**（丢弃录音、不转写不发请求；麦克风键仍=停止并转写，2026-11-24 增补）；**到 60s 上限 = 整段取消丢弃**（不截断、不转写，状态行显式说明）；鉴权 = 同源浏览器经 `ctx.connection.requestRejection` 栅栏（Bearer 仍给桌宠/QQ 客户端）。档归属：`/pet/v1/stt` 带 `session_id`，按该会话所属档的 stt 开关/频次计（D22） | 关键约束：`getUserMedia` 仅在 secure context（localhost/HTTPS）可用——同机开发 OK；跨机 LAN/HTTP 下浏览器禁麦克风 → 跨机语音优先桌宠侧按钮（D14 禁裸公网）；不满足时按钮显式报错（红线 7）。**D19 补充事实（2026-11-24）**：duet 的「输入模式」= 云端 ASR + 它自己的 client 半写 DSH 输入框（`/duplex-control/api/sessions/{id}/composer` + `setDraft`），文本不经会话协议 → duet 可作「输入法」但不能作本项目 STT Provider（与 §17-23 探针结论一致）。**DSH 发行包内的实验性 voice-input bundle 默认不启用**（npm `next` 标签同版本）：可择机复用其 UI，但其 provider 无会话上下文、D22 闸门做不了，本里程碑不依赖 |
| D26 | **手机访问 = 浏览器，弃用 mobile-pkg 依赖**（2026-11-22）：手机 = **浏览器开 `https://<公网域名>`（Nginx 反代 + SSL；D177）**——同一套 Web GUI，与电脑浏览器完全同构，🎤/🔊/设置卡/会话总览全部生效（HTTP 下麦克风可能被浏览器拒，跨机语音优先桌宠侧按钮）。**弃用理由**：① D7 已删主动搭话 → 原生 App 的推送优势无意义（R26 起的主动唤醒经 QQ / 桌宠通道投递，仍不依赖原生 App 推送，本裁定不变）；② 单一 Web GUI 维护面最小；③ 🎤 在手机浏览器反而可用（原生 App 注入不进去）。**代价（接受）**：无推送通知（无此需求）、浏览器后台保活弱（打开即用）。mobile-pkg **已于 2026-11-23 删除**（用户裁定）：工作区拷贝是 0.5.82 旧快照，桌面 profile 实装 0.5.96 且 `extension-authoring.md` 随 npm 包发行（安装目录内含、比拷贝更新），包在 npm 可随时取回（`npm view dsh-mobile-plugin`）；如需源码参考，`npm pack dsh-mobile-plugin@0.5.96` 或直接读安装目录。依赖从设计中移除。**复审注记（2026-11-22 晚）**：本裁定建立在「浏览器经 Web GUI 可见真实大脑」之上——当日实测 desktop profile 类型级被 Electron 独占，`dsh web` 只服务独立 web profile（§17-18）→ 该前提**仅在乙（web 服务化）下成立**；同日用户实测 **mobile UI（18787 + 移动 token）跨机浏览器连桌面版真实脑可用**（插件齐、新建会话双向同步）→ **2026-11-24 最终裁定（D14 统一 dsh web）**：Windows/Linux 的手机访问都走 **Web GUI**（公网域名 + HTTPS 反代），与电脑浏览器同构；desktop profile 被 Electron 独占，浏览器无法服务它，故桌面端彻底出局。mobile-pkg 弃用裁定维持（源码可 npm 取回）；手机浏览器 🎤 走 D25 自建浏览器半。 | 手机语音输入三入口齐：桌宠 F9 / QQ 语音 / Web 🎤（含手机浏览器）；relay v2 / 移动配对等 mobile 专案不再规划 |
| D27 | **桌宠音乐模块摘除**（2026-11-22）：`pet/music/` 整体（SMTC 探针/歌词控制器/pycaw 电表/foobar 源/取词）+ 全部接线（唱歌门/音乐控制菜单/音乐设置卡/`music_*` 配置键）与 `winrt-*` 4 包、`pycaw` 依赖删除——气泡歌词/唱歌动画/音乐控制全部退场，清单见 §14.4。动机：实测 CPU 渐进飙升（12600KF 70%+：每拍 `request_async()` 新建 WinRT 对象图靠 GC 兜底的累积泄漏，语言投影差异是放大器）+ 用户基本用不到；修复路线（SessionManager 缓存 + 事件驱动）随之**作废** | 与红线无冲突（纯本地功能）；执行放 M2（fork delta：feature 门控先关 → 删除 + 测试同步撤 → 记 fork-deltas）。**执行注记（2026-11-23）**：实际合并为**一笔原子删除**（门控先关的过渡态恰是 9 条 gating 用例锁的行为，终态删除后即死代码）——未按两步走，全量回归零新增失败；另 comtypes 由 pycaw 传递依赖转为**直接声明**（SAPI 语音报时仍消费）、附带修复侧栏宽度回归（fork 版本号撑宽 footer），详见 fork-deltas.md D27；性能教训升格为开发纪律（DEVELOPMENT.md §10 性能纪律 4 条）；SMTC 有意使用归零，仅剩 §17-32 QMediaPlayer 副作用核查 |
| D20 | **模型链可排序 + 档级绑定**（2026-11-22）：①**三类模型链全部为有序列表、设置页可拖拽排序**（聊天 provider 链——由单 provider 升级为主备链；TTS 供应商链；STT 供应商链），链首 = 默认；失败自动顺延下一环、**切换事件显式可见不静默**（红线 7），新轮次回到链首。②**档级绑定**：档 = 角色卡引用 + **聊天模型绑定** + **TTS 绑定（先选渠道，再从该渠道音色列表选音色 id；2026-11-22 细化：渠道配多音色 id）**，默认取链首；**STT 不随档**（识别是输入基础设施，与人格无关）。所有入口共用同一档即用同一模型与同一声音。③**preset 分工修订**：preset 固定能力面（工具白名单等），**模型归属档**（原"preset 固定模型"，红线 4 同步修订） | 为什么随档：不同档 = 不同人生/角色，声音与"脑子"理应跟着人格走；随档保证桌宠/QQ/Web 用同一档时听到同一个声音、同一个模型风格。绑定 = "从链中选首选"，链兜底不变；实现钩子依赖 §17-25 |
| D21 | **QQ 语音输入**（2026-11-22）：主人 QQ 发的语音消息 = D19 STT 链的第二个输入口。链路：silk 收取 → 解码（**D13 顺序复用**：NotRainMeow 自带 → silk-wasm，无 Python）→ `SttProvider` 链 → 转写文本进该入口会话（打标 `source=voice`）。信任分级沿用红线 3：管理员私聊语音 = 可信入记忆；群内他人语音 = `<untrusted>` 不写 L2/L3 + 每群限频闸门（防 STT 成本攻击面）；转写失败显式报错（红线 7） | 复用度：解码器与 TTS 输出方向同款（silk-wasm 双向），STT 链与桌宠语音共用、零新增供应商，转写在 core 内部管线、无新端点；官方 Bot 语音接收能力待 §17-26 核（不支持则该传输降级提示） |
| D22 | **未配置档 = 不可用 + 档级能力开关/频次**（2026-11-22）：①**运行期零自动建档**——入口未绑定档 = 不可用状态（消息不进任何会话，入口侧明确提示"该入口未绑定档，去设置页配置"），废除"自动专属档"兜底；**出厂预置档_default（桌宠+私聊默认绑定）保留开箱**——它是可见可改的出厂配置，不是运行时自动创建。②**档级能力开关 + 频次**（设置页档卡内）：**四项能力同构配置——语音识别 / 生图 / 生视频 / 语音生成（TTS），每项 = 开关 + 频次（两个参数：单次触发后冷却时长、每日上限次数；两参数都填 0 = 不限制；成功触发才计数，失败重试不消耗额度，冷却自成功时刻起算）**，按档设置、持久化，出厂默认全 0（不限）可调；实例化 §9.5 成本闸门；QQ 群语音限频闸门 D21 与档级频次叠加生效。执行点 = core 管线层：开关关 = 工具表裁剪（§17-14 钩子）/ 输入拒绝 / 输出拒绝；频次命中 = 拒绝并显式提示剩余冷却或剩余次数（红线 7） | 为什么：档是需要显式配置的资源——"自动新建"虽不共享他人记忆，但静默创建了用户没要求的记忆容器（新入口可能在不知情下往里说话）；开关/频次让每个档的成本与能力面可精确定义（工作档禁生图、直播档禁生视频等） |
| D23 | **群聊节流对齐直播 + 忙线抑制群版 + 关闭能力的指令丢弃**（2026-11-22）：①QQ 群聊闸门引用直播同款节流：同用户 60s 冷却、回复单条 ≤50 字、敏感词直接丢；②**频率上限 = 单群粒度**（每群回复 ≤N 条/分钟，出厂建议 6，M5 实测定；2026-11-22 修订：**废除全局上限**——每群已有窗口+上限，全局层冗余；多群理论峰值 M×N 条/分钟为接受代价）；③**忙线抑制群版**：每群一个窗口（开始生成 → 完成发送到该群），窗口内该群新消息 = **只写 L1 上下文不接话**（"直接无视，只记住"），窗口结束恢复；主人（admin_qqs）不受抑制；④**关闭能力的指令丢弃**（D22 联动）：档级开关关闭的能力，群里命中该能力的显式指令（@ + 指令模式，保守关键词表**宁漏勿误**）在闸门层直接丢弃——不进模型、无回复、审计留痕；混合内容不整条丢；漏网消息由工具裁剪 + persona 注入开关状态兜底简短说明 | 为什么群聊要频率上限：直播单队列物理限流，每群并行生成没有；为什么"直接无视"只能做到闸门层：意图识别基于保守关键词，换说法会漏，漏网走模型简短拒答——两层合起来保证"大多数无视、漏网不刷屏" |
| D24 | **窗口模型统一：窗口在生成侧，每会话管线一窗**（2026-11-22；同日修正：直播档 = 项目区，P0/P1/P2 三会话**三窗**，此前"单窗口"表述作废——单资源的是表达侧的嘴，不是窗口）：**直播档 = 项目区三窗**——P0（礼物）/P1（主人）/P2（弹幕）各一条生成管线；P2 受忙线抑制（P0/P1 任一"生成→朗读"周期内，新弹幕只写弹幕会话不接话）；P0/P1 互不抑制（表达侧按优先级出队，嘴是单资源）；**QQ 群 = 每群一窗**（D23）；**QQ 私聊 = 每入口一窗**，绑档后首条消息自动创建该入口在档内的会话（会话自动建，档不自动建——D22 边界），换绑档后后续消息进新档会话；**桌宠 = 四窗并行**：AI 对话（快速对话与其**共用同一条对话**，上游即如此）/ 文件识别（**独立对话**，上游即每次新会话）/ 截图提问（问答浮窗）/ 看看屏幕（气泡）互不阻塞，**四类回复均走 TTS 朗读（上游截图/识屏不朗读，改造点）**，朗读并发按完成顺序出队（嘴单资源），同入口连发排队。主人侧入口（桌宠/私聊/直播主人弹幕）只排队不抑制 | 为什么要推广：窗口是生成管线的串行化单位，跟会话管线走——直播档"三会话三窗"是既有设计（§13），群/私聊/桌宠照同一模型推广；嘴（气泡+TTS 播放）是全局单资源，串行交给表达队列 |
| D46 | **STT 本地 FunASR：默认安装、默认不启用（2026-11-26）**：本地环 = **FunASR SenseVoiceSmall（sherpa-onnx 进程内推理，2 线程）**，模型**随插件默认自动安装**（239MB int8 + tokens，落 `$DSH_HOME/pet-suite/models/`，sha256 校验，ModelScope 主源 + HuggingFace 备源），但**默认不进识别链**；**链序完全由 `sttChain` 的供应商顺序决定**（前一个失败换下一个，最后 = 兜底）——本地环放最后就是兜底，放最前就是首选，没有任何隐式优先级。云端环（MiMo / DashScope / Whisper）行为不变。参考实现：Pal-AI-Lab/Coopanion `asr/sherpa.ts`；本机实测载入 1.1s、6.6s 中文句解码 ~270ms（≈25× 实时）、常驻 RSS +约 380MB。链的协议下拉含 `funasr-local`（无地址/模型/凭据，只有识别语言 zh/en/ja/ko/yue/自动）。 | 为什么默认装而不启用：模型体积大但性能好，先备好、由用户按需插链，避免替用户决定「本地优先」；为什么按链序兜底：一条链只有一种语义，排位就是优先级，比再叠一层隐式规则更好解释。为什么不做流式：整句解码 0.27s 已远快于实时，流式收益小、复杂度高（M4 后评估）。 |
| D47 | **语音热键「开始录音」双击确认（2026-11-26）**：F9 在**空闲态**必须连按两下才开录（确认窗口 600ms，可注入），首击只弹气泡「再按一次录音键开始录音（防误触）」、状态机不动；**录音中再按 = 立即取消**（单击）、F10 发送、F11 截图发送都**不受双击影响**（用户口径：只有开始录音要双击）。窗口超时后那一按只算新的首击，绝不「隔很久一按就录」。实现收口在 `VoiceInputController.on_record_toggle`（`confirm_window_ms` + 可注入 `clock`，测试零等待），热键层不改。 | 为什么只给开始录音加确认：误触的代价是「白录一段/突然占麦克风」，而发送/取消的误触代价低、加确认反而让正常操作变慢。为什么放控制器而不是热键服务：三个热键回调都收口在这里，非热键入口（将来 Web/QQ 触发）也自动受同一语义保护。 |
| D48 | **全屏行为三态 + 截屏录屏排除（2026-11-26）**：①**全屏时鼠标穿透**（新键 `fullscreen_passthrough`，默认关）——全屏应用出现时**不隐藏**，改为整窗穿透（看得见、点不到），与既有「全屏时自动隐藏」（`auto_hide_fullscreen`）同时开时**隐藏优先**（D50 修正：原「穿透优先」已被用户否决）；两项都关 = 全屏时什么都不做。实现把新状态 OR 进既有「有效穿透」复合（overlay `_apply_effective_mouse_through` / `_apply_host_window_caps`、legacy `window.py`），不动逐像素判定真值表。②**不出现在截屏/录屏**（新键 `hide_from_capture`，默认关，Windows）——`SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`；**它无法只排除某一类捕获**，OBS/直播软件的窗口捕获同样看不到桌宠，与「直播捕获兼容」共存时**允许同时开、设置行红字警告**（用户裁定 2026-11-26），不互相禁用。属性挂在 HWND 上，每次 `showEvent` 重放。 | 为什么不做「只排除截图工具」：Windows 没有这种粒度（WDA 是整类排除），诚实的做法是把连带影响写在设置行里。为什么隐藏优先（D50）：两项都开时用户的意图是「全屏时彻底让开」，穿透会留下一个「看得见但点不到」的幽灵窗口；要穿透就别开隐藏，要隐藏就别指望穿透。 |
| D49 | **聊天模型配置供应商化（2026-11-26）**：设置页「模型配置 → 聊天模型」改成与 STT 同构的**供应商环卡片**——每环 = **供应商下拉 + 模型下拉**（数据来自宿主 `llm` 服务的 `listProviders()` / `listModels(provider)`，经新端点 `GET /pet/v1/admin/models` 下发，单供应商失败只标自己、4s 超时降级手填）；**环级推理等级删除**（推理等级按通道配：`channelDefaults.reasoning`）。**API 地址 / 协议 / 密钥不在插件里配**——DSH「设置 → 模型 → 添加自定义供应商」本身就是「一个地址 + 协议下拉（`/v1/chat/completions`、`/v1/Responses`、`/v1/messages`）+ 密钥」，插件只做选择，不重复造一套连接配置。`chatChain` 元素收敛为 `{provider, model}`（存量 `reasoningEffort` 读取时忽略、不迁移）；档级绑定 `slot.chatModel` 仍可带推理等级（D20 不变）。 | 为什么不让插件自己直连模型：聊天由 DSH 的 LLM 服务真正执行（工具调用/流式/附件/审批全在那条管线里），插件另起一套等于把大脑劈成两半，也违背红线 8（AI 配置归 DSH）。为什么删环级推理：同一条链的不同环用不同推理等级没有可解释语义，且通道默认已经覆盖「哪个入口用多深的思考」。 |
| D50 | **光标隐藏自动穿透退役 + 隐藏优先于穿透（2026-11-26，vendor `v4.4.0-whale.10`）**：①**删除**上游的「光标隐藏时自动穿透」（`cursor_hidden_passthrough`，含 20Hz 光标探测、0.2s 去抖、`OverlayVisibilityGate` 可见性闸门、自动穿透态与其 grab 收尾待办全套），配置键从出厂默认与 reload 白名单移除、存量键读取时丢弃、设置页该行删除；②全屏两档同时开时改为**隐藏优先**——`auto_hide_fullscreen` 一旦为真就只隐藏，`fullscreen_passthrough` 仅在隐藏档关闭时生效（legacy `window_screen.on_fullscreen_changed` 与 overlay `_on_fullscreen_changed` 两处同口径）。 | 为什么退役而不是修：光标隐藏（打字/看视频/全屏播放）是**高频常态**，据此自动切穿透等于让桌宠随机变得点不到，用户侧表现为「窗口看得见点不到」的幽灵态——收益（少挡一次点击）远小于代价；要穿透请显式开「全屏时鼠标穿透」。为什么隐藏优先：两项同开时「彻底让开」是唯一无歧义语义（见 D48 修正）。 |
| D44 | **组件化 + 设置归属（2026-11-26）**：①**一个插件包 `dsh-pet-suite`，core 是硬要求**（会话/人格/记忆/STT/附件/`/pet/v1`），**其余为可选组件**：`pet`（桌宠服务端：连接/配对/在线状态，**无浏览器半**）、`tts`、`qq`、`live`——`cordis.patch.yml` 里全部 `disabled: true` 出厂，用户在 Plugins → dsh-pet-suite 的「包含的组件」逐个启用/停用，状态写 profile patch（DSH 只支持**包级安装、行级启停**，不做行级下载）。②**组件 ≠ 档**：组件是能力面，档是记忆/项目单位；**组件开关不闸门任何入口**——桌宠/QQ/直播的可用性只由「入口是否绑档」决定（D22），换绑随时可做。③**设置归属**：所有 AI 配置进 **设置 → 鲸鱼娘**（`settings.section`，id=`pet-suite-settings`；**不能叫 `pet-suite`**——宿主已按插件名预占同名 section 行且不带组件，撞 id 会渲染成空壳，见 DEVELOPMENT §9 #47）：**五个页签**（默认「必备配置」）= 必备配置（workspace/preset/工具白名单/localToken）、**模型配置**（进去再分三个按钮：聊天模型 = chatChain 含 reasoningEffort + channelDefaults；语音识别 = sttChain；语音合成 = TTS 组件状态 + 各档语音绑定，渠道/音色随 M4）、**档与入口只读总览**（档、绑定、档内对话；换绑走 `/pet 档位`）、可选组件状态、桌宠连接；**桌宠设置只留 DSH 连接 + 非 LLM 功能**。④**桌宠 = 独立程序**，聊天模型/深度思考/联网/记忆/场景扮演全部删除，由 DSH 承接；视觉（看看屏幕/截图翻译/主动识屏）暂留为明确标注的「本地例外」，待 DSH 视觉路由再迁。⑤**记忆以档为主**：绑同一档的入口共享 L2/L3，L1 按入口独立；私聊可绑独立档、也可绑 QQ 群档（共享该档全部记忆），出厂 `档_default` 预绑桌宠四对话 + `qq-private`（开箱一体，可改）。 | 为什么不做行级安装：DSH 的可安装单元是 npm 包，row 只有 `disabled` 开关；拆子包会带来多包版本对齐与安装链路复杂度，收益仅是「省几十 KB 磁盘」。为什么组件不闸门入口：档/入口是数据模型，组件是能力开关，混在一起会让「换档」被组件状态绑死。为什么删本地模型配置：红线 8（所有 AI 配置在 DSH 插件），桌宠只做壳。为什么视觉暂留：DSH 尚无视觉调用路由，直接删会把看屏/翻译/主动识屏改废。 |
| D53 | **TTS 配置迁 DSH + 本地兜底（2026-11-27）**：用户口径五条——①功能页「需要桌宠大脑」的功能徽标由「联网」改「对接」（天气/抽签/待办/节日等本地联网保持「联网」）；②功能卡拨动即标「待重启生效」（模块开关仍是严格重启生效，用户裁定；语音热键单独点名）；③DSH 连接口令可切明文；④「念出回复」统一覆盖 AI 对话 / 文件解读 / 截图提问 / 看看屏幕（视觉管线回复进同一完成订阅；关着时不发起任何 TTS 请求）；⑤TTS 供应商/凭据/音色配置只放插件 tts row（`ttsChain` 有序链 + `POST /pet/v1/tts` + `GET /pet/v1/tts/{key}.mp3` 内容哈希缓存 + 档级 D22 闸门），桌宠 `pet/tts/dsh.py` 为链首、本地 TTS 仅兜底。 | 为什么：红线 8（AI 配置只在 DSH）与红线 7（失败显式、可降级）同时成立；DSH 未连/未配置时用户仍有声音，但界面明确说「这是本地兜底」。 |
| D58 | **agent 联动域恢复上游语义：默认联动电脑版 DSH（2026-11-29，vendor `v4.4.0-whale.18`）**：D41「桌面端出局」的范围裁定修正——出局只限 **DSH 连接侧**（桌面端不作为宿主、不拉起、不装 pet-suite，见 D14）；**agent 联动**（上游桌宠功能，报告 agent 工具的工作状态，含 DSH/Claude Code/Cursor/OpenCode）按上游语义运行：①在线判定候选端口恢复 `{19387（桌面端固定）, 3080, 38080}` + 端口全 miss 时以「桌面端进程在跑」（只读 `EnumProcesses` 映像名匹配）兜底判在线；②桥接插件安装面恢复包含 desktop profile（`_real_profiles` 不再排除 desktop）。**桌面端的拉起/注册表/启动目标保持删除态**——恢复的只有只读检测。 | 为什么桌面端优先：联动跑在个人电脑上，个人电脑常态就是 DeepSeek Harness 桌面端开着而 `dsh web` 没跑——D41 把 19387 与桌面端进程旁路删掉后，这个常态被误判成「离线」（用户实测踩到）。为什么连接侧保持出局：宿主形态裁定（D14）不受影响，联动只是**状态观察者**，不是宿主。 |
| D59 | **Web 朗读按钮（web-tts）落点：pet-suite 核 bundle，独立包方案退役（2026-11-29，插件侧）**：M4 收尾第一项落地——`client/webtts.mjs` 挂官方 `conversation.chat.assistant-actions` 插槽（契约照 dsh-mimo-tts 同构先例：props=`{messageId, useChat, t}`，宿主 `TurnTailNodeView.tsx:56` 实证），`package.json` 补注入 `@deepseek-ai/dsh-client-ui-chat`；文本 = useChat 快照按 messageId 取 assistant text blocks（DOM 兜底）→ `cleanForSpeech`（与桌宠 `chat_reply_voice.clean_for_speech` 同口径：代码块占位/链接保文字/记号剥除/不去 emoji）→ `splitSpeechChunks`（按句断 + ≤500 字聚合）→ 逐段 `POST /pet/v1/tts`（同源 cookie；session_id 拿得到就带，走档级 D22）→ Audio 连播，再点同一消息 = 停止。组件预检 `/pet/v1/admin/overview`（30s 缓存）：tts 组件关 = 按钮不渲染；请求失败在按钮旁显式渲染 `error.code + message`（红线 7）。 | 为什么不独立成包：原裁定（「浏览器半只能挂根 row」）的约束在 D44 单包组件化后已由核 bundle 满足——core 就是根 row 且带着 voice.mjs；独立包只多一套 manifest/构建/安装面。为什么客户端清洗切段：服务端只折叠空白 + 600 字截断，直接送全文会静默丢内容；缓存键按段内容哈希，二次点击 <200ms 验收由缓存（`cached:true` + ETag/max-age=86400 + blob 复用）兜住。 |
| D60 | **M5 第一刀：QQ OneBot 11 文本闭环（2026-11-29，插件侧）**：范围裁定 = QQ 先行、OneBot 11 传输优先（NotRainMeow 协议端）、**插件作为 ws 客户端主动连正向 ws**、本刀只做文本。落地：① `qq-gate.ts` 纯函数层——OneBot 11 事件解析（CQ 码字符串与 segment 数组双形态、self 回声过滤、@判定且 @全体成员不触发）、trust 分级（`classifyTrust`：owner = QQ 号 ∈ adminQqs，群内非 owner / 私聊非 owner）、D23 闸门（群内 @ 触发 / 同用户冷却 / 单群滑动窗口 / 忙线抑制 owner 豁免入 depth-1 待办新覆盖旧）、回复钳制（≤50 字句边界→软切→硬切加省略号）；② `qq-onebot.ts` 正向 ws 客户端——token 双写（`Authorization: Bearer` + `?access_token=`）、断线重连指数退避 1/2/5/10→cap 60s、action 带 echo + 10s 等回执（retcode≠0 显式拒绝）、心跳记账；③ `qq.ts` row 实装——管线 = parse → self 过滤 → trust → gate → 入口 resolve（`qq-private` / `qq-group:<gid>` / `dm:<qq>`；D22 未绑档 = 静默丢 + 计数，零自动建档）→ `sessionController.prompt` 入队（`requestId=pet-qq-<message_id>` 幂等）→ **ChatHub 登记非 HTTP 收集器**（`ChatSink` 泛型面，core.ts 把 hub 前移进 petCore 服务面；token 累积 / done·error·看门狗收尾）→ 回复经 ws 发回；红线 3 首次接线（群内他人消息 `wrapUntrusted` 进 prompt）；生成失败显式回复错误摘要（红线 7）；`GET /pet/v1/qq/status`（连接态/重连/收·回·丢·未绑·失败计数/闸门快照）；④ 客户端 `QqConfigPage`（`plugins.row.config` key=`dsh-pet-suite#pet-suite-qq`：连接状态卡 10s 轮询 + 表单，输出模式 voice/text+voice 禁用标「M5 后续刀」）。mock 端到端实测（`test/fixtures/onebot-mock.mjs`，零依赖 RFC6455 ws 服务端 + stdin 注入）：连接 → 主人私聊 → `send_private_msg` 显式回复（额度用尽的生成失败文本也算全链通）→ 群 @ 静默丢（unbound 计数）→ failnext 回执 1200 显式留痕；真浏览器实测配置页渲染与保存链路（保存 → volatile 热更新停传输 → patch 持久化）。 | 为什么复用 ChatHub 而非新通道：生成链的入队/仲裁/幂等已由 M2.2 实证，QQ 只需一个非 HTTP 文本收集器（`ChatSink` 同构面）；D23 忙线抑制天然串行化同一入口，顺带规避「同会话并发第二订阅等不到轮次」的已知边界。为什么 boot 轮询等 core：cordis 并行 fiber 装载实测会让 qq 行先于 core 行跑（2026-11-29 宿主启动报「core row 未装载」）——同步 throw 会把竞态变成永久未激活，有界轮询（100ms×50）等 core 出现才是对的。后续刀：QQ 语音链（silk 转码 + 语音输入 D21）、官方 Bot 传输、QQ 文本命令解析、channelDefaults 接入生成请求。 |
| D45 | **桌宠本地 LLM 面清理 + 连接区修复（2026-11-26，vendor `v4.4.0-whale.8`）**：删本地记忆/提炼/召回、联网搜索、场景扮演、本地系统提示词、AI 设置六组与旧 `ChatSettingsDialog`（66 文件 +371/−8395）；保留 DSH 连接/通知/朗读/外观/TTS/文件解读/视觉（本地例外）。顺手收口：`chat.dsh.token` 入系统钥匙串 + 配置脱敏、`DshProvider` 请求带 `x-pet-client-id/version`、保存连接后即时重建 provider、`harness_launcher.DEFAULT_PORT` 38080→3080。 | 红线 8 的桌面侧执行：壳里留第二套模型/记忆/扮演配置必然与 DSH 漂移（两份人格、两份记忆）；保留面恰好是「壳」的非 LLM 职责。钥匙串与客户端标识是桌宠作为受信客户端的最低身份要求。 |
| D51 | **桌宠瘦身一轮（2026-11-27，vendor `v4.4.0-whale.11`，用户逐条点名）**：删「生小肥鱼」多开入口（单宠化，内部 slot 机制保留、旧子宠档案可读）、「快捷启动」菜单域、「黄金回旋」、「DeepSeek 余额」整块（含 `island/balance.py` / `agent_link/cost.py` / persona 余额文案）、「随桌宠启动 dsh 服务」两行与自动拉起链（手动启动保留）、「灵动岛 / 直播捕获 / 跨屏」三张功能卡（当时设置行与岛本体保留）。 | 这些是上游自娱玩法与「DSH 壳」定位无关的能力：多开破坏单宠记忆锚点、余额属上游 DeepSeek 网站功能、快捷启动/黄金回旋是桌面玩具——留着全是维护税；服务自动拉起与「DSH=常开机/WinServer」的部署形态（D14）冲突。 |
| D52 | **灵动岛整体退役（2026-11-27，vendor `v4.4.0-whale.12`，用户口径「全删」）**：`pet/island/` 整包、`sys_monitor`/`gpu_monitor`/`net_monitor`/`fps_permission`、游戏帧率采集链（`game_fps`/`fps_monitor` + 随包 PresentMon 后端与构建门 + `scripts/verify_presentmon.py`）、岛聊天与隐藏气泡重定向、撞岛物理接线、设置页「桌面组件」域与全部岛设置行全部删除；`dynamic_island.*`/`island_metrics`/`game_fps_*` 配置键读取即丢弃；设置页 11 域 → 10 域。 | 岛是第二交互面，与「桌宠=壳（渲染+播放+触发）」的定稿形态冲突且维护成本最高（采样器/帧率链/第三方段全是平台深水区）；D51 已删三张功能卡，岛本体失去设置入口，留壳不留核只剩死代码。 |
| D54 | **发声渠道收口 + 菜单点外关闭兜底（2026-11-28，vendor `v4.4.0-whale.14`）**：①语音设置拆两卡——「语音合成」开关（`voice_chime_use_plugin_tts`：开=插件 TTS 排链首、失败退本地——R24 / 2026-12-13 起收紧为只有 DSH 整个连不上才退，插件给了结论就只出文字，见 D179 行末；关=只本地）与「本地语音引擎」（只 edge/sapi；doubao/mimo 本地引擎与 D53 的 dsh 本地覆盖键退役，音色/供应商全在插件 tts row）；②桌宠/托盘右键菜单点外自动关闭（应用级过滤器兜底；D55 真机证伪后由低级钩子接手）。 | D53 把音色/供应商收进插件后，本地 doubao/mimo 引擎成双轨残留；点外关闭是半透明无边框链路下 popup 抓取不可靠的交互兜底。 |
| D55 | **菜单点外关闭真机生效（2026-11-28，vendor `v4.4.0-whale.15`）**：D54 的应用级过滤器实机全盲（点桌面/别的程序不进本进程；弹窗可见时应用本就 Inactive，无失活跳变）→ 补 `NativeMenuDismissHook`（WH_MOUSE_LL 低级钩子：菜单可见期间装、全关即卸；按下落在可见菜单原生窗口之外 → 关全部可见菜单、点击照常放行；只在 windows 装真钩子）。 | 「合成事件测试造得出、真机场景造不出」的又一课：测试绿 ≠ 实机对。低级钩子是 Windows 上唯一能看见「点在菜单外」的位置；点击放行保证不吞系统交互。 |
| D56 | **右键卡顿根修 + 以管理员权限运行（2026-11-28，vendor `v4.4.0-whale.16`）**：①每菜单应用级过滤器是二次方税（modern 树 ~17 菜单，构建期 38K 次过滤调用 ≈108ms）→ 重构为 `_AppOutsideClickGuard` 进程级单例（139ms→24ms）；②新增「以管理员权限运行」（`run_elevated`，win32-only，重启生效）：`pet/elevation.py` 在任何锁之前分流、ShellExecuteW runas 重启自己，文案钉死诚实口径（提权≠防误杀，误报正解是信任区加白+申诉）。 | 卡顿是用户可感知缺陷，根修优于调参（归因实验定位到过滤器税）；提权只是误杀场景的补充手段，必须与信任区申诉并列说清，防止被当成杀毒白名单的替代品。 |
| D57 | **拒绝授权即取消启动 + 重置合一 + 配置导入/导出（2026-11-28，vendor `v4.4.0-whale.17`）**：①提权授权点否 = **取消启动**（exit 2 + stderr 留痕，D56 的降级运行路线按用户口径删除）；②「重置本宠/全局设置」双按钮合一为「重置设置…」（双面一起重置、回默认落位、收尾走同一条指令）；③侧栏新增配置导出/导入（JSON 整份导出；导入只收已知键交集、version 永不导入、二次确认）。 | 半提权运行语义不明（哪些功能悄悄失效说不清），不如不启动；重置合一消除「重置了哪个面」的状态歧义；导入/导出是换机/重装迁移的最小工具，交集导入防止外来配置把新版本键砸坏。 |
| D61 | **M5 第二刀：QQ 语音链（2026-11-29，插件侧）**：D13 转码链第②位 **silk-wasm 3.7.1 做实**（纯 Node wasm 双向，零原生编译；silk 无采样率头按 QQ 惯例 24k 解码，线性插值重采样到 STT 链唯一 16k）。**输入（D21）**：record 段（`base64://` / `file:///` / `http(s)://` 三形态，10MB 拦截）→ silk→16k WAV → 复用 core `sttChain`（与 `/pet/v1/stt` 同口径：D22 档级 stt 闸门 `checkSlotFrequency` 成功才 `commit`；60s 转写超时；空转写显式报错）→「【语音转写】」前缀进会话；顺序 = decide（含**群语音限频** `voicePerGroupPerMinute` 出厂 3，防 STT 成本攻击面，owner 豁免）→ resolve → **幂等检查先行**（重放不重复转写/计次）→ 转写 → prompt；转写失败 owner 显式报错、群内静默丢（红线 7）。**输出（§11.2）**：回复 → TTS（按会话所属档计 slotId，与 `/pet/v1/tts` 同款映射）→ mp3 → **ffmpeg 管道**（`resolveFfmpeg`：显式配置 → PATH，找不到 null 显式报错；本机用 .venv 内嵌 imageio-ffmpeg，零系统安装）→ PCM16k → silk → `base64://` record 段；`text+voice` 先文后语、`voice` 只语音；**任何语音失败显式降级补发文本**（红线 7），错误分支（生成失败）不语音化。连带修复：`buildFrameFromPending` 丢 record 段与 @ 段（主人语音待办重放退化为空文本被丢 / requireAt 群里被 at-required 丢）。客户端：输出模式三档全启用、新增「单群每分钟语音转写上限」「ffmpeg 路径」、状态卡加群语音窗口；`scripts/make-voice-sample.mjs`（SAPI→ffmpeg→silk 造真语音样本）+ mock `voice` 注入与 record 回执落地 %TEMP%。单测 211/211（真 silk-wasm 往返 + 真 ffmpeg 转码 + 假 STT/TTS 注入）；活宿主 E2E：SAPI 样本语音 → funasr-local 转写「你好，金鱼娘（鲸鱼娘）…」进会话、群语音无 @ 被 at-required 拦、带 @ 未绑档 D22 静默丢计数、生成错误分支纯文本回复；真浏览器配置页新字段渲染 + 保存往返（3→5→落 patch→热更新→回 3）。 | D13 三段链按「先做不依赖真机的中段」推进：silk-wasm 是唯一零原生编译的双向实现，上承协议端自带转码（§17-26 待真机）、下接 STT/TTS 已实证链。复用而非新端点：STT/TTS 的闸门与频次语义已在 M3/M4 实证，QQ 内部管线直接组合 core 面（无 HTTP 分叉）。群语音限频是成本闸门不是礼貌闸门——转写花钱（云端环）也耗 CPU（本地环），必须比回复窗口更紧。待办：真机 NotRainMeow 语音形态对比（§17-26）、TTS 链配好后 record 路径活宿主验证（当前额度+无凭据，单测已用真 ffmpeg 全覆盖）。 |
| D62 | **§9.4 通道旋钮接入生成链（2026-11-29，插件侧）**：`channelDefaults`（config 已有、此前未消费）真正生效。**解析链（knobs.ts 纯函数）**：出厂矩阵（代码兜底，qq 群 off/low、qq 私聊 auto/default、live off/low、pet/web auto/default）→ `channelDefaults[通道]`（逐键宽容校验，缺键逐键回退）→ scope 覆盖（`store.knobs[entry]` 粘性，`/pet 搜索|推理` 写入，`清除` 删键回通道默认）。**执行面（agentbind，宿主调研定案）**：search off = 工具 allow 摘除 + 显式 `deny:['web_search','web_fetch']`；auto/always = 搜索工具进 allow（可用性由宿主 `searchReady` 按凭据门控）；always 另由 persona 区每轮注入「先搜索再回答」指令；reasoning = 档级显式 effort > 通道默认，走 `agent.model.select`（'default' 不传参）。入口→通道映射：`qq-private`/`dm:*`/`qq-group:*` → qq-onebot，`qq-official:*` → qq-official，`live:*` → live，`pet-*` → pet。`/pet 状态` 加「搜索：X（来源）· 推理：Y（来源）」行。单测 226/226（knobs 8 + commands 旋钮 2 + agentbind 5 新增）；活宿主实证：patch 矩阵生效（QQ 私聊 状态显示 off/low 通道默认）→ `/pet 推理 高` 落盘+审计+留痕注释 → 状态显示「本入口覆盖」→ `清除` 回通道默认 → `搜索 自动` 同链路。 | 宿主调研推翻了 §9.4 原文两处假设：①「每轮裁工具表 + 写 modelSelection.reasoningEffort（待验证）」——实际宿主**没有** searchMode/per-session 搜索开关，`tools.restrict` 是唯一 per-agent 搜索面，prompt 请求只有 5 字段不带任何旋钮；② `/搜索` `/推理` 顶层中文命令被平台拒（§9.3 已实证小写 ASCII only），故挂 /pet 子命令。设计上的「工具白名单默认只有 memory/attachment/todo」（红线 5）与「pet 通道 search auto」由两条正交旋钮合成：白名单管普通工具、search 旋钮单管搜索工具的进/出 allow。配置改后 revision +1 → pre-step 重应用，下一轮生效（与档切换同口径）。 |
| D63 | **M1.5 第一刀：记忆蒸馏全链（2026-11-29，插件侧）**：§10.1 蒸馏落地段（先改设计稿再写码）→ `src/distill.ts` 全管线。喂料 = owner 入口静态判定（L1 无 trust 标记的保守化）；seq 游标按会话记（`DistillState.cursors`）；自动窗口只处理今天之前（「次日凌晨补昨日」，手动含今天）；7 天积压最老优先、游标只随处理日推进（不静默丢）；每档常驻隐藏蒸馏会话（sessionController.create + rename，模型 = chatChain 链首）；JSON 双产物容忍解析（L2 同日覆盖 / L3 superseded 时间新者胜）；失败 = lastStatus:'error' + 审计 `memory.distill`（红线 7）。触发 = `distill.enabled` **出厂 false**（用户裁定：每次蒸馏是一次模型调用）×（dailyAt 04:00 / 攒够 40 条）+ 手动 `/pet 记忆 提炼`（群入口显式拒绝；失败 6h 静默窗）。注入面 = agentbind persona 区尾部【记忆】段（recall 昨日+今日摘要 + 近 5 条事实，空零噪音，text() 现算 → 蒸馏写入下一轮生效）。`TurnCollector` 从 qq.ts 迁 chat.ts（SSE 外的生成消费方共用）。设置页五页签 → 六页签（「记忆蒸馏」）。单测 243/243；活宿主 E2E：GUI 命令 ack → 隐藏蒸馏会话真实创建（DSH Web 侧边栏可见）→ ACCOUNT_QUOTA 显式 error 留痕（store+审计+`/pet 记忆 状态`「上次失败」）→ 设置页保存往返（patch `distill.enabled` true→false 往返 + health.revision 0→4）；真蒸馏落盘待额度。 | 两个宿主面新事实（DEVELOPMENT §9 #60/#61）：① **slash 管理命令不经 prompt 通道**——`POST /pet/v1/sessions/{id}/messages` 发 `/pet …`（连 `/help`）直接进 LLM 生成路径，命令只在 GUI「/ 调用指令」RPC 通道生效 → 命令类 E2E 必须走真浏览器聊天框；② **`ctx.interval` 要求插件 inject `'timer'`**（不声明 = core row 整体拒绝激活）→ 插件周期任务用 `setInterval + unref + disposer`（localstt 纪律）。蒸馏会话上下文随运行增长（每轮自包含 prompt，增速慢）v1 接受（§10.1 已知限制）。档/卡编辑器（「档与入口」页签可编辑）= M1.5 第二刀。 |
| D64 | **M1.5 第二刀：档/卡编辑器（2026-11-29，插件侧）**：设置页「档与入口」页签从只读变可编辑（§9.2.1）——档（新建/删除确认码/改名/主卡改绑/聊天模型绑定含推理等级/TTS 绑定/能力开关 D22 四项）、卡库（新建/全字段编辑 version+1/删除确认码+usedBy 守卫）、入口绑定（换绑/切卡/临时恢复；不做解绑入口）。TTS 绑定**接执行面**：`synthesize({slotId})` 消费 `slot.ttsBinding`（绑定环提尝试序列首位 + `voiceIds[0]` 覆盖音色，环缺失/失败回退原链，无绑定档零变化）——修复 M4 遗留的「绑定是死数据」。API = `POST /pet/v1/admin/slots|cards|bindings`（op 路由、确认码两段式、复用命令同款 60s TTL 码空间）+ overview 增 `ttsChannels`。SlotManager 补 `renameSlot`/`setMainCard`/`updateCard`（version+1），删档清记忆内聚进 `deleteSlot`（deps.memory）。 | 设计稿 §9 原文口径「角色卡设置页编辑、版本化发布」（doc:203）与 D22「设置页档卡内四项开关/频次」（doc:275）本就要求可编辑；D44 的「只读总览」是 M1 分期裁剪。删除类确认码 HTTP 两段式 = 命令「发码→确认」流程的 UI 同构，复用同一码空间避免两套时效语义。 |
| D65 | **M5 第三刀：QQ 文本命令解析（2026-11-29，插件侧）**：owner（admin_qqs）私聊直解析 / 群 @ 必需，插件内 `matchPetCommandText` + `runPetCommand`（commands.ts 纯命令层，GUI 与 QQ 共用 handler 主体）——全形态（`/pet <子命令>` + ASCII 别名 + 裸中文 `/角色` 等，§12 管理员指令条）；名单外静默忽略（按普通消息走 untrusted 原路径）；命令回复直达 QQ、不进 LLM、不占 D23 闸门、不走 maxReplyChars 钳制；`petCore.distill` 上服务面（owner 私聊 `/pet 记忆 提炼` 可用）；`QqStatus.counters.commands` 计数。 | D60 拆刀原文列名的后续刀；§9 #60 平台事实「slash 命令不经 prompt 通道 → QQ 须插件内自解析」；§9.3/§12 管理员边界（admin_qqs + 群 @ + 名单外静默 + 直播间永不）是既有设计而非新增裁定。 |
| D66 | **M6 前置：live row 插件半（2026-11-29，插件侧）**：B 站弹幕 ws 客户端（`bilibili.ts`，社区通用协议 blivedm 同款——匿名 uid=0、protover=2 zlib、danmu.info token、30s 心跳，仅 `node:zlib`）+ 节流状态机（`live-gate.ts`：敏感词可配+内置底表 → 抽样 → 同用户冷却 → 忙线 P2 抑制 P0/P1 豁免）+ `live.ts` 三窗管线（DANMU_MSG→p2 / 主人 UID→p1 / 礼物·上舰·关注→p0；谢礼/关注文案 LLM 生成；`pet-live-<seq>` 幂等；桌宠在线门 `petCore.clients(30)`；弹幕环形缓冲 `danmakuWindow()`）+ agentbind 主人回复注入【弹幕】段（`<untrusted>`）+ `GET /pet/v1/live/status` + 客户端 LiveConfigPage。三处实现裁定见 §13.1（关注随礼物窗 / 被抑制弹幕暂不写上下文 / 主人弹幕记忆张力留裁定）。 | M6 前置（用户裁定方向）；§13 既有行为设计非新增，三处留白按最保守路径取定并显式记录；B 站认证细节零条文 → §16 风险兜底（连通性实测 = 唯一真验，失败显式报错）。桌宠半（输出仲裁器 + 气泡分源）留下一刀。 |
| D67 | **M6 live 桌宠半表达侧（2026-11-29，vendor `v4.4.0-whale.19` + 插件一行）**：四条实现裁定见 §14.3 item5 后 D67 小节（①呈现 = 头顶气泡 + subtitle 来源徽标 + 三套出厂配色，聊天窗不动红线 6；②传输 = 三窗增量轮询 3s seq 游标，**轮询即在线心跳**——`clients(30)` 恒非空 = 在线门常开，轮询停 30s 后自动关 = 暂停生成；③朗读优先级 = `ChatReplyReader` 队列元素带 `{source, priority}`，跨源按优先级插入、同源连发替换未播句、正在播句子不打断、主人无参路径零变化；④弹幕气泡合并后置，第一刀串行排队）。新模块 `pet/live_relay.py`（LiveRelay 轮询线程 + LiveArbiter 优先级队列）+ 功能门 `FeatureSpec('live')` needs_brain、AppShell 双闸接线。§17-36 B 站 token 中继不在本刀。 | §14.3 item5 输出仲裁器是既有设计（非新增裁定）；表达侧不依赖 §17-36 风控路径（桌宠只读既有 `/pet/v1/sessions` 面零新端点）；轮询即心跳 = line 622「SSE/health 恢复自动续上」的最小落地形态。端到端（弹幕→生成→桌宠出声）待 §17-36 落定后验收。 |
| D69 | **live 表达面收尾：气泡合并 + 分源样式配置面（2026-11-29，vendor `v4.4.0-whale.21` + 插件三字段）**：两条实现裁定见 §14.3 item5 后 D69 小节（①配置面归插件 live row——`bubbleMerge`/`bubbleMergeWindowMs`/`bubbleAccents` 三 volatile 字段 + `LiveStatus.presentation` 回传，relay 每轮现取 fail-soft，桌面零新设置域；②合并 = p2-only presenter 侧合并窗——首条 p2 进缓冲起 2s 窗、满 3 条即冲刷、冲刷折叠一个合并事件走原 `on_reply`（text `\n` 拼接、元数据取最后一条），P0/P1 插队零特殊处理，AppShell 零改动）。`ACCENT_BY_WINDOW` 降级为出厂默认、accent 取值走 `relay.accents()`。 | D67 裁定 4 与「样式写死」两项显式后置项兑现；配置面归插件与 `speak` 同口径（配置归插件、呈现归桌宠），LiveConfigPage 表单 + 真浏览器验收链现成；p0 保持逐条 = 谢礼每条单独气泡；merge 关/窗 0 = D67 回归锁。真实弹幕端的合并呈现依赖 B 站放行（§17-36 间歇性），单测假注入覆盖全链路。 |
| D70 | **M5 收尾：QQ 官方 Bot 传输（2026-11-30，插件侧，v1 文本闭环）**：设计稿 §12.1 后 D70 实现小节（v2 API 事实全档：token 端点/`Authorization: QQBot` 头/网关 op 表/`GROUP_AND_C2C_EVENT=1<<25`/被动回复 msg_id 60min·5 次·msg_seq 递增/频控）。新 `src/qq-official.ts`（TokenManager + ws op 状态机 + 官方事件归一为 ParsedQqMessage(source:'official') + REST 发送 + per-msgId seq 管理器）；qq.ts 双传输接缝（`transports` Map 按 msg.source 路由 + Config.official + ownerOpenids 主人识别 + voice 能力缺席显式降级文本）+ QqStatus.official；客户端官方 Bot 卡 + 状态卡 official 行。入口映射：owner 私聊 `qq-private`（§12.3 共用）/群 `qq-official-group:<openid>`/非 owner 私聊 `dm:<openid>`；§12.3 active_transport 仲裁不实现（openid 与群号无映射 → 入口分离天然无冲突，偏差已记录）。§17-36 B 站风控路径用户自行裁定，不在本刀。 | D9 双传输裁定与 §12.1 口径的落地刀；API 事实已按官方 wiki v2 逐条核对（含被动窗 60min/5 次、去重 40054005、域名统一 api.bot.qq.com）；群机器人只收 @ 消息 = D23 atRequired 平台天然满足；真机验收待用户填 appid+secret（§17-37：intents 开通/频控/富媒体上限实测）；mock E2E（qq-official-mock）覆盖凭据到位前全链路。 |
| D76 | **B 站浏览器接力 bridge（2026-11-30，插件侧）**：§17-36 判决「唯一指纹关卡 = getDanmuInfo 单调用」的收敛——该调用在用户浏览器直播间页面是同站调用天然放行。`POST /pet/v1/live/bridge`（形状校验/房号匹配/显式 400）+ `bilibili.ts` bridge 注入面（key 覆盖→立即连→auth 失败即弃回退常规链）+ 客户端接力卡（控制台脚本/书签按配置生成 + 一键复制，60s 续喂）。守候模式共存兜底。四条实现裁定见 §13.1 D76 小节。 | 浏览器只借一次 getDanmuInfo、零流量代理——弹幕解析/闸门/生成全链零改动；房号不匹配显式拒绝（红线 7）；bridge 材料不含任何 DSH/LLM 凭据且端点与本机 API 同鉴权。真端到端验收 = 用户在直播间页面贴脚本 + LLM 额度恢复（弹幕→回复→桌宠气泡）。 |
| D77 | **配置入口唯一化（2026-11-30，插件侧，用户口径）**：用户原话「插件-dsh-pet-suite-各个组件不需要设置入口了。只需要设置-鲸鱼娘这一个设置入口即可」。`plugins.row.config` 三处注册（core / qq / bilibili）全删，`CoreRowConfigPage` 退役；插件页组件行只剩模块名 + 运行状态 + 启用开关；设置 → 鲸鱼娘 八页签为**唯一**编辑面。 | 两个入口指向同一份 volatile config，容易让人以为改了不同东西（用户实际困扰）；宿主机制允许（`configForms.get(entryId)` 按 entry id 派生，与槽位无关——`config-ledger.ts` 只把槽位用于画按钮）；组件启用/停用仍留在插件页（DSH 原生语义，不属于「配置」）。验收 = 插件包详情「包含的组件」四行零配置按钮 + 设置八页签/模型三子页签/QQ/BiliBili 全渲染（真浏览器）。 |
| D78 | **默认端口 3001 + 托盘「打开 DSH 界面」（2026-12-01，vendor `v4.4.0-whale.22`，用户口径）**：① 项目默认端口 **3080 → 3001**（上游 `dsh web` 原生默认 3080 让位——实测 DSH 桌面端/其他服务抢 3080 后桌宠 `/pet/v1/sessions` 吃 405）；② 桌宠系统托盘/右键「启动 dsh web 界面」改「**打开 DSH 界面**」——打开桌宠所连接的 DSH 地址（`chat.dsh.base_url`），**不再拉起本机 web 服务**（桌宠连的 DSH 可能在 WinServer/非默认端口，D14 拓扑：桌宠=瘦客户端、DSH=常开机）。 | ① 撞车实测：桌面端占 127.0.0.1:3080 后桌宠连接静默落到错误宿主（405）；② 托盘项语义应是「打开连接目标」而非「启动本机服务」；③ 存量 `chat.dsh.base_url` 恰为旧默认值 `http://127.0.0.1:3080` 的一次性迁移到 3001（显式改过的地址不动；agent_link 探活候选保留 3080/38080 存量兼容）；④ 本机 dsh 服务改由 `scripts/start-whale.*`（`--port 3001`）启动，harness 拉起的复用候选不再探测 3080（防把「打开浏览器」指到桌面端）。 |
| D79 | **设置导航归拢：聊天配置（2026-12-01，插件侧，用户口径）**：用户原话「把档与入口、记忆蒸馏放进聊天配置」。原顶层「记忆蒸馏」「档与入口」两页签收进「聊天配置」（原「模型配置」改名），顶层八段 → **六段**：必备配置 / 聊天配置〔聊天模型 · STT · TTS · 记忆蒸馏 · 档与入口〕/ 聊天软件 · QQ / 直播 · BiliBili / 可选组件 / 桌宠连接。 | 聊天相关的一切（模型链、语音两端、记忆蒸馏、档/卡/入口绑定）本就是一回事——档决定记忆与模型，蒸馏决定记忆怎么写回；分散在三个顶层页签要来回跳。归拢后单页闭环、心智负担最小。组件开关（可选组件/插件页）与通道配置（QQ/BiliBili）仍独立：它们是「接哪个渠道」，不是「怎么聊天」。验收 = 顶层六项 + 聊天配置五子页签全渲染（真浏览器），旧顶层 id（`distill`/`slots`/`model`）零残留。 |
| D80 | **AI 聊天窗会话名与 DSH 一致（2026-12-01，vendor `v4.4.0-whale.23` + 插件）**：用户原话「ai对话里的会话名应当和dsh连接中的一致」。插件 `POST/GET /pet/v1/sessions` 回传 `title`（优先 `sessionController.list()` 的 `projections.values.title` 实时投影，读不到回退创建时写入的规范标题 `鲸鱼娘｜<档名>｜<入口名>`）；桌宠 `DshProvider.resolve_session` 记忆 title，开窗拉历史时写进本地只读缓存的 `custom_title` 并先于 `_refresh_sessions` 执行——头部/侧栏首帧显示 DSH 名。 | 同一会话在桌宠与 DSH 显示两个名字（本地派生名 = 首条消息/「新会话」），用户分不清；DSH 是会话名真相（可在 DSH 改名），实时投影保证下次开窗同步。红线 6：本地只读缓存、绝不回写 DSH；标题缺失（旧插件/离线）保留上次缓存，不伪造名字（红线 7）。QQ/直播等高频 resolve 不额外打宿主 list，实时投影只在 API 层按需读取。 |
| D81 | **截图提问 / 看看屏幕切 DSH 视觉 + 首轮模型落点（2026-12-01，vendor `v4.4.0-whale.24` + 插件）**：用户实测「截图提问发送失败 / 看看屏幕提示看不清」，日志实锤本地视觉 `401 Authentication Fails`（whale.8 删本地 LLM 配置后本地 provider 无可用密钥）。① 两条视觉管线在 `chat.dsh.enabled` 时改走 DSH：`pet-shot`/`pet-screen` 会话 + 图片附件协议（`DshProvider.stream` 的 data-URL→附件接缝），多轮第二句起纯文本、历史在 DSH 会话；未连 DSH 保留本地视觉兜底。② 插件 `session/selectModel` 在会话创建/老会话首次解析时落「档绑定 > 链首默认」模型——`agent.model.select` 只对**下一轮**生效，全新会话第一轮会撞宿主部署默认路由（`deepseek-official`，未配密钥 = `MISSING_CREDENTIAL`）。③ 插件 SSE 把 `turn/end {reason: error}` 改为显式 `error` 帧并携带宿主 failure 的 message/code（原先只回 `done{reason:'error'}`，桌宠显示「空回复」，真实原因丢失）。 | 两个功能同时不可用：视觉还拿本地死密钥、首轮模型未落、回合错误被吞。DSH 视觉实测可用（同一张图答对「42」），视觉进 DSH 后红线 8（AI 配置只在 DSH）再无例外；错误显式化符合红线 7；`selectModel` 同时修掉所有新会话（QQ 群/直播/文件识别）首轮失败问题。 |
| D82 | **主动识屏切 DSH 视觉 + 探活有界短窗（2026-12-01，vendor `v4.4.0-whale.25`）**：用户裁定「主动识屏也做」。① `pet/proactive` 复用 D81 缝：`chat.dsh.enabled` 时先 `limiter.consume_budget()`（每日额度是本地护栏，换后端不改语义），再走 `vision.ask_about_screen_via_dsh(entry='pet-screen')`（与「看看屏幕」同话术），本地 provider 只在未连 DSH 时兜底；冒泡/代次隔离/陪伴记忆/回复同步/熔断全保留。② `harness_launcher.is_running` 改非阻塞 connect + select 有界短窗（本机回环丢包 100ms/端口 vs 原 500ms）：D78 把联动候选加到 4 个（19387/3001/3080/38080）后，原实现单轮探活 2.0s 正好等于监视器 worker 停止的 `_STOP_JOIN_TIMEOUT_S`，全量 pytest 稳定 4 条「worker 退出超时」失败。 | 主动识屏与看屏同一病根（本地死密钥 401），不接则该功能开启即失败；探活超时是 D78 引入的确定性回归，不是 flake，必须在交付前修掉。 |
| D83 | **视觉模型配置归插件聊天设置 + 桌宠识图系列跟随（2026-12-01，插件 + vendor `v4.4.0-whale.26`）**：用户原话「这个不是咱们的问题，是模型提供商的问题，这个在鲸鱼娘-聊天设置里添加视觉模型的配置，桌宠的识图系列走这条路线，桌宠设置里不需要视觉模型复用聊天的开关」。背景：DSH 视觉会话（`pet-shot` / `pet-screen`）此前落「档绑定 > 链首」聊天模型，长会话反复贴图后撞供应商 `400 too_many_images（MAX_IMAGES=8）`——**用户裁定属供应商侧问题，不做会话轮转**，改为「视觉走独立可配模型」。实现：core config 新增 `visionModel:{provider,model}`（从 DSH `llm` 目录选；空 = 跟随聊天链），`SessionMap.ensureModel`（首轮前落模型）与 `agentbind.applyModelAndTools`（每步重应用）对 `pet-shot`/`pet-screen` 入口优先落 `visionModel`，其余入口零变化；设置 → 鲸鱼娘 → 聊天配置 · 聊天模型 新增「视觉模型」卡（可清空回「跟随聊天模型」）；桌宠设置移除「视觉模型复用聊天模型」开关与三条本地视觉覆盖行（本地兜底恒跟随聊天模型；`ProviderConfig.vision_*` 字段保留仅为存量配置往返兼容，不再从 UI 写入）。 | 视觉模型与聊天模型用途不同（看图频率低、上下文长、供应商限制各异），混用会把图片累积的额度/上限问题转嫁给聊天；D5/§8 原文本就要求「插件独立配置视觉模型」，此前未落地。红线 8 收口：视觉模型配置进 DSH 插件设置后，桌宠不再保留 AI 配置例外；本地视觉仅在未连 DSH 时兜底，且不再有独立端点/密钥覆盖（防两套配置打架）。 |
| D84 | **DSH TTS 新增 edge-tts 协议（2026-12-01，插件侧）**：用户原话「dsh的tts里也添加上edgatts」。`TTS_PROTOCOLS` 增 `edge-tts`（微软 Edge 在线朗读，免费）；实现 = `msedge-tts`（MIT，ws 客户端，随库维护 Sec-MS-GEC 版本，不自行重实现微软协议）；环字段只用 `voice`（如 `zh-CN-XiaoxiaoNeural`）与 `speed`（换算 rate 百分比），`baseUrl/model/apiKey` 忽略；链式主备/内容哈希缓存/档级绑定/D22 闸门/`/pet/v1/tts` 形状与 `openai-speech` 完全一致，全链失败仍聚合逐环原因（红线 7）。设置页协议下拉两项；edge 环隐藏地址/凭据/模型输入，只留音色与语速。 | 设计稿 D12 早已把 `edge-tts` 列为内置兜底，但插件一直只有 `openai-speech`，兜底名存实亡；免费、零配置（只要音色名）适合放在链尾。不自研 ws/DRM 协议（微软侧版本与指纹频繁变动，且 Python 官方实现为 LGPL，不复制源码），采用维护中的 MIT 客户端库，依赖形态与既有 `silk-wasm` / `sherpa-onnx-node` 一致。 |
| D85 | **热键/通道反馈气泡补回 legacy 拓扑（2026-12-02，vendor `v4.4.0-whale.27`）**：用户实测「按录音/两个发送热键没气泡」——实跑 legacy 单窗拓扑（`stream_capture_mode=true`），而语音提示（D17/D37）与 live 回复气泡（D67）只取 `_hotkey_overlay()`（legacy 恒 None）⇒ 静默丢弃。新增 `AppShell._bubble_host()` 拓扑无关访问器（overlay 壳优先，无壳退回 `self.win` 的 PetWindow；空壳安全 no-op），三处调用改走它；`PetWindow.show_bubble` 补齐 `accent` 形参使两宿主契约一致（live 分源色在 legacy 也上色）。 | 反馈类气泡是「动作是否被听见」的唯一可见信号（红线 7 的用户侧）；上游引入 overlay 拓扑时把这条接缝留在壳上，legacy 回退路径从未被接，属于长期潜伏缺陷而非新需求。修复保持两宿主 `show_bubble` 同契约、不改任何调用方语义。 |
| D86 | **回答气泡 + 语音总开关 + 功能页去重（2026-12-02，vendor `v4.4.0-whale.28`）**：用户口径——①「回答没有气泡，修复一下，保证语音播完前气泡不会消失」：语音输入 `VoiceInputController.reply_ready`（D17 预留信号）在 `AppShell` 从未接线，语音发送后的回复只有朗读（且朗读默认关）没有任何可见气泡；接线为 `_voice_reply_bubble`，气泡时长按回复字数估值（4s + 300ms/字，8s–180s）兜底，另在 `VoiceChimeService` 增播报完成回调（`on_speech_finished(text)`，媒体终止态且通道完全空闲后触发，随 `speak` 文本比对），本段回复念完即**安全收起**：仅当气泡仍属本条回复（`_raw_text` 相同）且无提醒占用时才 `hide_bubble`，绝不误关审批/新气泡。② 设置去重：功能页删除「生活·天气 / 生活·抽签 / 生活·节日提醒 / 声音·语音」四张可停用卡（`FeatureSpec.pinned=True`，恒激活、不再出现在功能页；`all_features()` 保留全部清单供键/动作归属），其开关各自留在「互动·天气」「互动·趣味」「语音·节日提醒」；语音页原「使用插件的语音合成」改名「语音」并升格为总开关（新键 `voice_enabled`，默认开）：开 = 插件合成优先、本地 edge/sapi 兜底，关 = 全部 TTS 静音（报时/朗读/节日/待办/抽签/回复/语音输入/直播朗读统一经 `ensure_audio_channel` 与 `_chime_wanted` 断路，音效不受影响）。 | 语音输入是唯一「回复只靠朗读、朗读默认关」的入口，信号预留但未接线属于 D17 的历史遗留；气泡是红线 7 的用户侧可见面。设置重复来自功能模块页与各功能设置页两套开关并存（模块卡重启生效、设置开关即时生效），用户无从判断以谁为准——唯一入口化（D77 同口径）后各功能只剩一处开关；语音总开关把「插件优先/本地兜底」合并为一个用户语义，消除「关掉插件开关 = 悄悄只用本地」的隐性降级。 |
| D87 | **设置分页重构 + 文件识别归入功能 + 截图翻译（百度/阿里云通用版）（2026-12-02，vendor `v4.4.0-whale.29`）**：用户四项口径——① 删互动·鼠标穿透开关（托盘已有）；② 左侧每个域内部分页化，点击/定位功能块也成页；③ 文件识别移入功能列表；④ 功能列表加截图翻译配置，并从百度/阿里云多种翻译里选适合的。落地：① `settings_interaction` 删「输入」组与 `mouse_through` 行（配置键/托盘/平台穿透不变）；② 常规〔启动 / 窗口与系统 / 直播捕获〕、互动〔点击与音效 / 定位 / 自言自语 / 天气 / 趣味 / 快捷键〕（`lock_position` 从桌宠·动作与碰撞移入定位页）、AI〔连接与通知 / 回复朗读 / 对话窗口〕、自动化〔待办与免打扰 / 主动识屏 / Agent 联动 / 文案与台词〕、语音〔语音报时 / 节日提醒〕、功能〔功能模块 / 文件识别 / 截图翻译〕全部改 `SettingsTabContainer`；③ 侧栏删「文件识别」域（10→9），两行设置进功能页「文件识别」标签，模块卡仍在功能模块页；④ 新增 `translation` 配置（provider = baidu/aliyun、fallback、baidu_appid、aliyun_access_key_id；密钥 keyring）与功能页「截图翻译」标签；`translate.py` 先走官方 API 链，未配置才回退现有聊天模型；已配置但失败显式报错不换路（D15）。服务选型：百度通用文本翻译（标准/高级/尊享同一接口；免费 5万/100万/200万字符/月，QPS 1/10/100，单次 1000/6000/6000 字符）与阿里云机器翻译通用版 `TranslateGeneral`（免费 100万字符/月，50 QPS，单次 5000 字符）；图片翻译/文档翻译/领域翻译/大模型翻译不接（本地 OCR 已解决取字，图片翻译会把截图原图送云，违背本地 OCR 隐私；其余为长文本/领域/高价场景）。 | 设置页单页过长是反复出现的用户反馈（互动/桌宠/菜单已分页，其余域仍是长滚动）；文件识别只有一组两行，独立一级域可发现性低；翻译是桌宠侧非 LLM 工具（D15），配置归桌宠不违反红线 8；百度/阿里通用文本 API 均支持 auto 源语言与短文本，免费额度足够手动截图翻译，腾讯无免费额度（D15 已排除）。 |
| D88 | **功能页去重 + 自动化收口：待办/主动识屏移入功能、免打扰并入全屏自动隐藏（2026-12-02，vendor `v4.4.0-whale.30`）**：用户三项口径——① 删除功能页「待办提醒」卡（自动化里已有开关），把自动化的待办提醒设置移到功能；② 删除自动化与联动的免打扰，把免打扰附加到「全屏时自动隐藏桌宠」；③ 主动识屏移到功能。落地：① `todo` 标 `pinned=True`（功能页不再出第二套模块卡，恒激活；行为开关仍是 `todo_reminder_enabled`），待办三行从自动化标签移入「功能 · 待办提醒」标签；② `settings_quiet.py` 退役，`quiet_minutes_default` 仍作右键菜单默认档（不再有设置行），`quiet_also_on_fullscreen` 键退役；全屏等效免打扰改由 `auto_hide_fullscreen` 担任总闸（开 = 全屏期间普通提醒暂存、退出汇报；关 = 全屏不抑制），审批/提问/错误等穿透类不受影响；③ 主动识屏四组从自动化移入「功能 · 主动识屏」标签（模块卡仍在功能模块页，停用即不挂该标签）。自动化与联动只剩 Agent 联动 + 文案与台词。 | 用户把「功能」理解为功能设置总入口：待办/识屏的开关应在功能域，而不是与 Agent 文案混在自动化；免打扰是「全屏时不打扰」的派生语义，和全屏自动隐藏同开同关最符合直觉，也去掉两个容易互相矛盾的开关（隐藏了却仍冒提醒）。待办卡与行内开关重复，按 D86 pinned 口径去重。 |
| D89 | **功能开关再收口 + DSH 连接归位（2026-12-03，vendor `v4.4.0-whale.31`）**：用户五项口径——① 删「功能 → 语音输入」卡（没绑热键就没有入口，热键即开关）；② 删「功能 → AI 对话」卡（本地模型配置已删，恒开）；③「AI 与对话 → DSH 连接」整组移到「功能」页签；④「文件解读」激活卡移到「文件识别」页签；⑤「主动识屏」页签改名「看看屏幕」，看看屏幕/主动识屏两张卡一起放进去，看看屏幕关时主动识屏开关不可选，功能模块页不再重复给主动识屏开关。落地：`voice_input` / `chat` 的 `FeatureSpec.pinned=True`（改名恒激活，功能页不再出卡）；`resolve_dependencies` 把 pinned 视为已启用，避免依赖它们的文件解读/看看屏幕被误判 blocked；`proactive.requires` 加 `vision`；`settings_features.EXTERNAL_CARDS` 把文件解读/看看屏幕/主动识屏三张卡交给业务页承载但继续统一 staged/write_to_config；「推荐套件」随 chat 恒开退役。 | 两处“关了也没处配”的开关是 D45/D83 删本地 LLM 与视觉配置后的残留，留着只会误导用户；热键有键才生效，比一个重启才生效的模块卡更直接。DSH 连接是整机的入口而不是“对话外观”，与功能页的其它总入口同域；业务开关归业务页（D77 唯一入口化同口径），功能页只保留真正跨模块的启停。主动识屏复用看看屏幕视觉链，把前置关系放在同一屏并把后者做成硬依赖，避免“主动识屏开着但看不见”的隐性空转。**D89 修订**：主动识屏只留一个开关——「开启主动识屏」设置行退役，唯一开关 = 「看看屏幕」页签的「主动识屏」功能卡；卡片拨动同步隐藏的行为总开关（初始勾选=行为态，模块本次未激活时也写 `proactive_screen.enabled`），批量开启/关闭补同步（原 blockSignals 绕过联动）。 |
| D90 | **设置页三收口：关窗即丢弃 + 顶部锚点条退役 + 主动识屏行恒挂载（2026-12-03，vendor `v4.4.0-whale.32`）**：用户四项口径——① 语音输入热键默认不绑（F9/F10/F11 出厂空）；② 主动识屏开关拨了没点保存、直接关窗也落盘，修掉并排查同类；③ 删除所有顶部「点击直接定位」的跳转条；④ 主动识屏开关开启后不列出设置，修掉并排查同类。落地：① `hotkey_voice_record/send/send_and_enter` 默认 `""`（D17 注释同步）；② **保存语义翻转**：只有「保存并退出」写盘，X / Esc / 关闭按钮一律丢弃草稿、不写盘、不弹失败框（`settings_close_flow.save_before_close` 只在按钮路径被调；`_modern_settings_finished` 只对 `Accepted` 应用配置）；连带删除 `_settings_window_releasable` / `_release_settings_windows` 两个只为「关窗会写盘」而存在的退出闸门（并新增 `_close_instance_settings_window` 覆盖 slot0 早返回分支，否则设置窗成孤儿顶层窗），`file_interpret/settings.py` 与 `screen_capture/translation_settings.py` 委托里的嵌套 `config.save()` 一并删除（否则「改一下控件就写盘」绕过显式保存）；即时生效的两处音效开关（`click_sound_enabled` / `agent_link.sound_enabled`）保持原样并在 tooltip 里点名；③ `_SettingsAnchorBar` / `_FlowLayout` / `_PastEndPadding` / `ANCHOR_MIN_BLOCKS` / `PAST_END_MAX_SCREENS` 与 `settingsPageAnchor` QSS 规则、`blocks_in_layout_order` / `current_page_content` / `tab_chrome_height` / `current_page_height` 全部删除，页面回归普通滚动布局；④ `_rebuild_domain_navigation` 不再在模块未激活时把主动识屏四组摘成空表（四组**恒挂载**，行显隐仍由总开关控制），`_write_config` 无条件写完整 `proactive_screen` 字典。 | ② 的根因是「关窗 = 保存」的旧口径——控件值在关窗时被整表写回，用户无法只改一半就退出；改成显式保存后「关掉不想留的改动」成为默认行为，也让失败框只在用户主动点保存时出现（误触不会撞失败提示）。③ 跳转条在 10 域 × 页内标签的新 IA 下已无必要（侧栏 + Ctrl+F 搜索覆盖），且它的页尾留白与几何判据是设置页最脆的一块代码。④ 的根因是把「模块是否激活」误当成「设置行是否该存在」——模块未激活时用户仍应看到这些设置（并能在本窗口改），激活只影响运行期行为；`file_interpret` 的同类差异（控件整批不建）按业务口径保留（页面有激活卡，行归激活后），`agent_link` 通知框/标签同理，均已在代码注释与台账写明。 |
| D91 | **AI 编程助手提示音整体退役 + 「DSH 连接 / Agent 联动」两个新一级域（2026-12-04，vendor `v4.4.0-whale.33`）**：用户五项口径——① 删自动化与联动里的 Agent 联动（不需要编程提示音）；② 功能里的 DSH 连接升为顶部菜单，AI 与对话的系统通知/念出回复/对话窗口与直播弹幕开关都移过去；③ 删功能页「勾选的功能重启桌宠后生效」提示与全部开启/全部关闭；④ 功能的系统工具开关移到常规·窗口与系统；⑤ 功能的 Agent 联动开关新建顶部菜单，自动化与联动的文案与台词也移进去，AI 编程助手提示音功能删除。落地：① 提示音全套退役（六条设置行、`agent_link._emit_sound` 运行期播放、`builtin:agent-*` 内置音效与生成脚本、`agent_link.sound_*` 九键读入即丢弃）；② 新一级域「DSH 连接」（连接/通知与朗读/对话窗口/直播弹幕四页签），「AI 与对话」域整体退役；③⑤ 新一级域「Agent 联动」（agent_link 模块卡 + 文案风格与模板 + 自定义台词折叠框），「自动化与联动」域整体退役；③④ `FeaturesPage` 降级为卡片构造器 + staged 状态机，六张模块卡全部由业务域承载（agent_link→Agent 联动、live→DSH 连接、system_tools→常规·窗口与系统、vision/proactive→功能·看看屏幕、file_interpret→功能·文件识别），「功能模块」页签连同说明条/批量按钮/核心能力说明区退役，「功能」域只剩待办提醒/看看屏幕/文件识别/截图翻译四页签；域清单 9 域：常规/桌宠/互动/菜单/功能/DSH 连接/Agent 联动/语音/更新。 | 「开关跟着功能走」是 D86–D89 唯一入口化的自然终点：每张模块卡挂在自己的业务域里，用户不需要知道「模块激活」这个内部概念；提示音是 D45 删本地 AI 面后已无叙事的功能（联动状态有气泡呈现，声音只剩打扰）；「AI 与对话」在连接/外观全部迁走后只剩空壳，与「自动化与联动」一并退役，侧栏域数保持 9。 |
| D92 | **语音域收口为 TTS + 报时/节日搬进功能 + 截图翻译有序供应商链（2026-12-04，vendor `v4.4.0-whale.34`）**：用户两条口径——① 把语音-语音报时、节日提醒移到功能区，语音只保留 TTS 配置并改名 TTS；② 截图翻译改成添加供应商（百度通用文本翻译 / 阿里云机器翻译通用版），可上下移动排序、优先级按排序。落地：① 侧栏「语音」改名「TTS」，只留「语音合成」（总开关）+「本地语音引擎」（引擎/回退/字段/凭据）；`VoiceChimeSettingsPage.split_rows()` 拆两套归属，报时 9 行与节日五张卡进「功能」域新页签（功能域 6 页签）；页签栏换流式换行布局（720 宽下 6 个四字页签不裁切）。② `translation.provider/fallback` 退役为有序 `providers` 列表（顺序即优先级，旧形状就地迁移），执行链按序尝试、未配齐跳过、全失败显式报错；设置页改为「添加供应商」+ 每供应商一张卡（顺序行带上移/下移/移除 + 凭据行），空列表退回聊天模型。 | 报时/节日是「功能」而不是「语音引擎参数」，混在 TTS 域会让只想换音色的人先翻过一屏报时设置；供应商链把「主用 + 是否换另一家」两个互相牵制的开关收敛成一个可读的顺序列表，用户不需要理解 fallback 语义。 |
| D93 | **截图翻译供应商改成「可重复添加的实例卡」（2026-12-04，vendor `v4.4.0-whale.35`）**：用户口径——加完百度或阿里后供应商列表不该消失，下面应显示「供应商 1 · 百度」这类编号卡片，列表里依旧可选，因为可能有多个百度/阿里账号。落地：①「添加供应商」下拉始终列全两家（加过不消耗）；② 每加一家多一张卡，标题按位置编号（供应商 1 · 百度 / 供应商 2 · 阿里云 / 供应商 3 · 百度），上移下移后重编号；③ `translation.providers` 由类型字符串列表改为条目字典列表（`{"id", "type", "appid"|"access_key_id"}`），id 稳定（`baidu` / `baidu-2`…）且不随排序变化；D92 字符串列表与 D15 provider+fallback 就地迁移；④ 密钥按实例 id 存钥匙串（`translate.<id>.secret`，老 ref 恰好同名，迁移无感），移除的实例在保存那一刻才清密钥；⑤ 执行链按条目顺序尝试，同一家多账号各用各的密钥。 | 一个服务商一个坑位是 D87 的简化假设，真实用户常有主号/副号或公司号/个人号：额度用尽时希望自动轮到第二个同类型账号，而不是被迫换一家服务商。实例 id 与位置解耦，正是为了让「排序改优先级」不牵动凭据归属。 |
| D94 | **截图翻译卡片文案/密钥交互收口 + TTS 隐藏未启用展开项（2026-12-04，vendor `v4.4.0-whale.36`）**：用户两条——① 供应商标题写全称（不要只写百度/阿里）、删掉「清除」按钮（填新 key 保存即替换、删空保存即清除）、应用编号改 `appid`、密钥改 `key`、这两行不要说明、密钥框加眼镜按钮可明文；② TTS 里不要显示未启用的展开项。落地：卡标题「供应商 N · 百度通用文本翻译」；两行标题直接写字段名且无 hint；密钥框预填已存值（打码）+ `👁` 切换明文，保存按「改过才写：非空替换、空则删除、没动不碰」；`TtsBackendPanel` 的非当前后端折叠头恒隐藏（字段整体不显示，切引擎即平铺）；搜索补「密钥」→ 添加供应商行。 | 「没动不碰」这条不是保守而是安全底线：设置页默认跑独立进程，钥匙串读不出来时框是空的，若把空一律当清除，一次普通保存就会删掉用户的密钥。眼镜按钮把「确认自己填了什么」的成本降到一次点击，比在旁边堆一段说明更直接。 |
| D95 | **翻译卡两行对齐 + 桌宠右键退役 harness/夸克网盘（2026-12-04，vendor `v4.4.0-whale.37`）**：用户两条——①「翻译供应商的 appid 和 key 对齐呀，现在 appid 后面空了这么长才有个文本框，key 就三个字节独占了一行，文本框在下面，难看死了」；②「桌宠-右键-工具与帮助，删除 deepseek harness、夸克网盘下载，桌宠出了现在测试环境，基本不可能和 dsh 安装在同一机器上，只保留托盘处右键的打开 dsh 界面的功能」。落地：① `appid` / `key` 两行都改非堆叠行（左标题右控件），控件同宽右对齐；眼镜按钮从「旁边一个 QPushButton」改为 `QLineEdit.addAction(..., TrailingPosition)` 的行内图标（自绘 `_eye_icon()`，避免 emoji 字体缺字变方框），两行结构完全同构；密钥行 `_status_text` 在已持久化时返回空串，不再多占一行；② `context_menus/registry.py` 删 `harness` / `quark_download` 两条 spec、标签与图标，`context_menus/shared.py` 删 `add_harness()`（含「打开 DSH 界面 / 重启服务 / 停止服务」子菜单），`menu_templates/modern-default-v1.json` 的「工具与帮助」子菜单删两项，`features.py` 的 `system_tools` 模块只剩 `memory_trim` 一个入口且 `needs_external_process=False`；托盘菜单的 `open_connected_dsh` 保留不动。 | ① 的根因是两行用了不同的行类型：key 行当初为了塞眼镜按钮改成 `stacked=True`，于是标题独占一行、输入框掉到下一行，与 appid 行并排看像坏了。行内 action 让按钮成为输入框的一部分，两行回到同一套几何，右边缘自然对齐——这类「同一张卡里两行长得不一样」的毛病靠调间距治不好，只能统一结构。② 是产品前提变了：桌宠此前假设与 dsh 同机（能拉起/重启本地服务），出了测试环境后这个假设不成立，本机启停 DSH 只会失败或误伤别人的实例；打开界面这一条仍有意义，所以只留托盘（托盘是「本机工具」语义，右键菜单是「桌宠自己」语义）。退役用「查不到 spec 就跳过」降级，不做布局迁移——用户的自定义布局不该被一次删功能强行改写。 |
| D96 | **「系统工具」模块卡退役、回收内存恒可用（2026-12-04，vendor `v4.4.0-whale.38`）**：用户口径——「那系统工具的开关是不是就剩一个回收内存了，那把开关删了吧，默认开」。落地：`features.py` 的 `system_tools` 加 `pinned=True`（与天气/抽签/节日/语音/待办/AI 对话/语音输入同口径：恒激活、功能页不出卡）；`modern_settings_dialog` 的「常规 · 窗口与系统」不再挂这张卡（该页只剩窗口旗标组），`settings_features.EXTERNAL_CARDS` 删 `system_tools`；`settings_search` 删「系统工具」→ `cross_screen` 的假落点（卡片没了，那个词不再有设置落点，不再硬凑）；`add_memory_trim` / `trigger_memory_trim` 的 `is_active` 判断保留（今天恒真，与 `app.py` 对其它 pinned 模块的写法一致，将来 unpin 不必补门）；顺带把托盘「打开 DSH 界面」从 `is_active("system_tools")` 门里摘出来——D95 之后这个入口已不归该模块，改为只由构建能力 `enable_chat` 决定。 | 开关的价值在于「能让某样东西消失」：harness 退役后这张卡关掉只会让右键少一条「回收内存」，而它本身是用户主动点的动作、不存在自动打扰——为一个主动动作维护「重启桌宠才生效」的模块卡，是把成本放在用户身上、收益为零。删卡也顺手清掉一个错位：托盘那个 DSH 入口一直借 system_tools 的激活态当门，模块内容换了之后这层门就是纯历史遗留。 |
| D97 | **桌宠 AI 对话聊天框加「朗读」与「语音输入」（2026-12-04，vendor `v4.4.0-whale.39`）**：用户口径——「给桌宠的ai对话聊天框也加上和dsh插件一样的朗读按钮和语音输入」。落地：交互逐条对齐 DSH Web 的 `client/webtts.mjs` 与 `client/voice.mjs`——① 助手回复动作行加 🔊（`MessageBubble.speak_requested` + `set_speaking()`，与「复制」同排；**只给助手气泡建**，用户气泡不建），点一次念这条、再点同一条 = 停止、换一条 = 停旧的念新的，念完（队列空 ∧ 通道空闲连续两拍）自动复位；朗读复用 `chat_reply_voice.ChatReplyReader` 与进程内唯一音频通道（不新起通道 ⇒ 结构上不可能叠音），`enabled=lambda: True`——**手动按钮不受「念出回复」自动开关约束**；② 输入区发送键左边加 🎤（`ChatComposer.voice_toggle_requested` / `voice_cancel_requested` + `voice_button` / `voice_cancel_button`），录音中旁边出现 ✕（取消并丢弃），到 60 秒上限整段丢弃并显式说明；转写走新端点 `DshProvider.transcribe()` → `POST /pet/v1/stt`（**不入会话**，与热键语音输入的 `/voice` 是两条路），结果**只填进输入框、不自动发送**（D25）；③ 能力全由宿主注入（`speak` / `channel_idle` / `stop_speaking` / `transcribe` / `recorder_factory`），注入点在 `AppShell`（音频通道与 DSH 连接都是进程级的），缺能力就不摆按钮；④ `done()` 新增 `_release_voice()`：关窗即停录音（不留后台采音）、停本窗朗读；⑤ `context_menus/icons.py` 加 `volume` / `volume_off` / `mic` 三枚自绘矢量图标（emoji 在缺字字体下会掉成方框）。 | 桌宠聊天框此前只能打字、念不了也听不进：Web 端两颗按钮（D59 朗读 / D35 语音）早已存在，桌宠侧却缺同一套——用户要的是「两边一样」。关键取舍有三条：**朗读不新起通道**（进程内唯一音频通道有报时/节日/待办等使用者，新起一条就等于允许叠音）；**手动朗读不受自动开关管**（那个开关管的是「AI 回复自动念」，用户亲手点的 🔊 是明确指令，被一个自动开关拦下只会显得坏了）；**转写不入会话**（热键语音输入是「说完就发」，聊天框的麦克风是「先给我文字、我改完再发」，混成一条路等于替用户按了发送）。 |
| D100 | **档级群聊蒸馏开关 + 来源群号标注（2026-12-04，插件侧）**：用户口径——「把想共享记忆的群放在同一档里、对话按群号分开」是原设计初衷，但蒸馏的 `isOwnerEntry` 一刀切排除所有 `qq-group:*` / `dm:*` / `live:*`，导致群聊档只有会话隔离、没有记忆共享。落地：`Slot` 加可选字段 `distillGroups?: boolean`（默认关，老数据无字段 = 关），档卡编辑器加 checkbox（`set-distill-groups` admin op + `SlotManager.setDistillGroups`）；打开后该档的 `qq-group:*` / `dm:*` 会话进蒸馏喂料，`live:*` 恒不参与（弹幕零信任、p1 主人弹幕与 p0/p2 同入口族无法静态区分）；`FeedRow` 带 `entryLabel`，`buildDistillPrompt` 每行标 `[QQ 群 123]` 并提示「不同群同名人物视为不同人、事实带群号」。 | 「档分离」与「群聊不蒸馏」本不矛盾：档分离保证不污染别的档，而群聊档内记忆不共享才是真缺陷。根因不是档设计，是 L1 事件不带 trust 标记（`distill.ts:5-6`），当初宁缺勿污染地排除了全部非 owner 入口。用**档级 opt-in** 解开：信任自己群聊的用户自己开，开了以后污染范围仅限该档（本来就是群聊专用档），且群号进 prompt 解决「不同群同名人物被揉成一个人」的次生问题。默认关保持保守基线，直播因无法按入口区分主人/他人仍一刀切排除。 |
| D101 | **档级蒸馏总开关（取代 D100 群聊开关）+ 蒸馏专用模型（2026-12-04，插件侧）**：用户口径——①「档里有是否开启蒸馏的开关了，就不需要默认蒸馏 QQ 私聊和桌宠了，就蒸馏只有开启这个选项的档」、澄清「不要管谁参与不参与，勾了的档就都参与蒸馏，不勾就不蒸馏」；② 蒸馏想单独配模型（「上下文会很大」）；③ 核实对话上下文/自动压缩是否遵循 DSH 模型的 400k 限制。落地：`Slot` 加 `distillEnabled?: boolean`（默认关，D100 `distillGroups` 降为兼容读取字段），`ownerSessionsForSlot` 重构为「关=空 / 开=该档所有非 live 会话」，`autoDueSlots`/`runSlot`/手动命令三处门控同步；admin op `set-distill-enabled` + `SlotManager.setDistillEnabled`（写面清老字段）；`DistillConfig.model?` + 纯函数 `resolveDistillModel`（专用优先、空回退链首）+ 设置页蒸馏模型选择（同 DSH 目录）。**核实结论**：对话/蒸馏会话上下文与自动压缩统一遵循 DSH `contextWindow`（400k×0.8=320k 触发压缩，`dsh-compaction-basic`），无需插件另配。 | D100 的开关只管「群聊是否参与」，桌宠/QQ私聊仍是隐式的始终蒸馏——与「默认隔离、显式 opt-in」的档语义相悖：用户看到的是一个开关，心智里它就是「这个档蒸不蒸」。把语义扶正为单一总开关，既符合直觉也消掉「关了群聊开关却还在蒸桌宠」的隐性行为；`live` 红线不随开关放开（入口族无法区分主人/他人）【注：此条 D102 被用户裁定覆盖】。蒸馏模型的价值不在防溢出（按日切分 + 自动压缩已兜底，实测单日 prompt 远小于 400k），而在成本：后台蒸馏用便宜快模型、聊天用强模型，是纯粹的省钱/提速旋钮，默认空 = 不改变现有行为。 |
| D102 | **取消 live 蒸馏硬排除（资格全归档开关）+ 礼物共享窗（2026-12-04，插件侧）**：用户口径——「进不进蒸馏现在由档那边的蒸馏开关说的算，不再给我乱做限制了」；「就算不切入直播档他也会读弹幕、谢礼物吧」；「如果不蒸馏他们这些对话是不是就互相不知道，这不太是我想要的样子」。落地：① `ownerSessionsForSlot` 删 `live:*` 硬排除，档开关开=该档所有会话（含 live:p0/p1/p2）都进蒸馏、关=一律不进，代码里零按入口排除（用户裁定覆盖 D100/D101 的 live 红线3保守化）；② `live.ts` 加礼物 ring（全记含谢礼开关关停的）+ `giftWindow` 配置（默认10，0..50）+ `giftWindow(): string`，`core.ts` 注入 `giftWindowOf`，`agentbind` 在 liveSlot（live:* 或桌宠绑直播档）追加【礼物】段——可信事件、不包裹 `<untrusted>`；设置页直播域加礼物窗口条数框 + 状态预览。③ 私聊隔离方案用户裁定作废（「与我档级记忆隔离的设计相违背」），零改动。 | 蒸馏资格是产品决策，不该由代码里散落的按入口硬编码替用户决定——D101 已把 owner 入口的隐式蒸馏收归档开关，D102 把最后一个 live 例外也收掉，语义统一为「开关是唯一闸门」。礼物与弹幕是**即时上下文**（persona 窗口注入），与 L2/L3 长期记忆（蒸馏）是两条独立通路：档没开蒸馏时，切入直播档的桌宠照样能问「谁送了火箭」「刚才弹幕说啥」，这就是「不蒸馏也互相知道」的答案；礼物是可信事件元数据（非弹幕文本）故不包裹 untrusted。私聊隔离之所以作废：按档设计，想隔离就绑不同档，同档共享记忆是预期，在档内按来源过滤等于否定档隔离本身。 |
| D103 | **AI 对话侧栏改成「桌宠四入口的 DSH 会话投影」：按档分组、组内列功能，换档即换对话（2026-12-04，vendor `v4.4.0-whale.41`）**：用户口径——「换挡时桌宠的对话也换，并且保证聊天记录和 dsh 是一样的，但只要桌宠这几个功能的对话」「会话列表不应该只显示一个，把看看屏幕等几个对话也显示出来」，落地后修正两条：「应该是档，然后下面是各个对话的功能名」「这些不该是只读」。落地：① 侧栏行不再来自本地会话文件，而是 `GET /pet/v1/sessions` 里 `pet-ai / pet-screen / pet-shot / pet-files` 四类映射（每 (入口,档) 一条真会话）：**分组 = 档**（规范标题中段）、**组内行 = 功能名**，组按最近使用排序；QQ/直播不进来；② 当前会话 = `POST /pet/v1/sessions {channel: 当前会话所属入口}` 解析出的那条；开窗对齐一次，发送前与窗口重新激活时再对一次，档变了就切到新档会话（连空历史也覆盖，消灭「标题新、内容旧」的混合态）；③ 每条会话都能直接接着聊：发送前 `pin_session(当前会话 id)`，消息进那条会话本身（在看看屏幕里打字就进看看屏幕那条）；换档检测按**当前会话所属入口**解析；④ 本地 session 文件降级为「DSH 会话的本地副本」：`ChatSession` 加 `dsh_session_id / dsh_entry / dsh_slot`，点开哪条拉哪条的真历史整页覆盖，空值不落盘（老文件格式不变）；⑤ 新建/删除/清空/改名在投影模式下停用并说明「会话由 DSH 按档管理」；看看屏幕问答不再复制进 AI 对话。 | 桌宠的会话列表此前是「本地文件里有什么就列什么」——DSH 按档换会话后，桌宠要么列着一条早被换掉的旧会话，要么整个列表只有一行。会话归属（入口×档）只有插件知道，所以列表必须向 DSH 投影而不是本地维护；记录同理，DSH 是唯一真相、本地只缓存一页。**分组按档而不是按功能**：档是记忆单位，用户找的是「我在哪个档里」，再看这个档有哪几个功能在跑；按功能分组会让同一个档的四条会话散在四个组里，换档后找不到自己刚聊的那条。**可聊**（第一版做过只读，被否）：拉过来只能看等于只读预览，用户要的是「在哪条会话里点开就能接着问」——不同入口有自己的 preset 与工具白名单，消息进那条会话本身才符合「这是那个功能的对话」。 |
| D104 | **档内对话日志：同档所有会话持久共享、不依赖蒸馏、不是滚动窗口（2026-12-04，插件侧）**：用户口径——「不蒸馏是否互相不知道不是针对直播档，我是问所有档」、澄清「所有档 = 某个档内的几个对话（直播档 p0/p1/p2、桌宠档多入口），不是跨档」；「设置 10 就只能知道 10 条弹幕、过了就忘，这不是我想要的」；注入策略选「最近 N 条 + 蒸馏摘要」。落地：新模块 `src/conversationlog.ts`（`ConversationLog` 每档一份 JSON 持久日志，sessionId#seq 去重、环形截断 5000；`bindConversationLog` 全局 `session/event` 监听按 sessionId 反查档写入）；`core.ts` 接线写入 + 服务面；`agentbind` persona 加【本档对话】段（最近 N 条带来源标注，他人 untrusted，配置 `conversationWindow` 默认 100）；`/pet 记忆 对话 <关键词>` 回查原文；设置页加注入条数框。 | 用户要的共享边界是**档**而非会话：绑同档的入口本就是「同一段人生」，各自 L1 会话物理隔离导致「互相不知道」是架构缺口，不该让蒸馏（可选、烧额度）或 10 条滚动窗口（过了就忘）来承担「互相知道」这件事。持久日志落盘不丢、注入最近 N 条控 token、更早靠蒸馏摘要 + 命令回查——三层各司其职。蒸馏隐藏会话不在 sessionMap 天然排除，避免蒸馏 prompt 污染档对话。 |
| D105 | **弹幕/礼物注入门控改档级：绑到直播档的任意入口都可见（2026-12-04，插件侧）**：用户口径——「为什么 qq 私聊进入直播档不可见，那我私聊切入直播档的意义是什么，这不还是和我设计的档内共享不吻合吗」。落地：`agentbind.personaTextFor` 的 liveSlot 判定从 `live:* || (pet-* && isLiveSlot)` 改为 `live:* || isLiveSlot(slotId)`，去掉 pet-* 入口限制——QQ 私聊/QQ 群/dm 绑到直播档也拿到【弹幕】【礼物】段；绑非直播档仍不注入、空窗口仍零噪音、弹幕 untrusted / 礼物可信语义不变。 | D99 的『按入口分档隔离』是早期产物，与 D104 确立的『档 = 共享边界』冲突：用户把 QQ 私聊绑到直播档，就是想在私聊里也知道直播间发生什么，被入口门控挡住等于否定了档共享本身。共享与否应由『绑哪个档』唯一决定，不由『从哪个入口进来』决定；isLiveSlot 依据既有 bindings（D22 零自动建档），无需新配置。 |
| D106 | **直播事件持久化进档日志：下播后也能复盘弹幕/礼物（2026-12-04，插件侧）**：用户口径——「下播后再问他弹幕、礼物就什么都不知道了，复盘都没办法；就应该和其他档一样，无论何时只要是在档内的对话就能共享。那注入真不如日志吧」。落地：`ConversationRow.role` 加 `'event'`；`live.ts` 的 `handleEvent` 在最前面（桌宠在线门/谢礼开关/抽样闸门之前）经 `conversationSink` 全量落盘四种事件（`[弹幕]`/`[礼物]`/`[上舰]`/`[关注]`），与生成与否、桌宠在线无关；`apply.start` 装配 sink：entry 经 `core.store.binding` 反查 slotId（D22 未绑档跳过），合成 sessionId `live-event:<entry>:<runId>`（runId 每次启动生成，重启不与旧日志撞车、同进程 seq 递增可去重）；persona【本档对话】段与 `/pet 记忆 对话` 事件行显示「事件」，他人弹幕(p2) untrusted、礼物(p0)可信。 | 弹幕/礼物此前只活在内存 ring，下播或重启即失，复盘无门——这是「即时上下文」与「持久记忆」两条通路缺了后者。ring 保留服务直播进行中的即时问答，日志负责跨场次持久复盘，两条路各司其职。事件按 D104 档日志同档共享，所以任何绑该档的入口、任何时刻都能查——与用户『档 = 共享边界』的设计一致；写入点前置到所有闸门之前，是为了让「被抽样丢的弹幕」「谢礼关掉的礼物」这些没触发生成的事件也留下痕迹（复盘要的是全量，不是 AI 回复过的子集）。 |
| D107 | **未开播不再反复重连：连接前查 `live_status`，低频开播轮询（2026-12-04，插件侧）**：用户口径——「B 站弹幕连接为什么每隔一段时间都重试啊，我现在都没有开播」。落地：`bilibili.ts` 加 `resolveRoomInfo`（room_init 一次取真实房号 + `live_status`，缺省视为开播兼容老数据），`connect()` 在解析房间后先判开播：未开播 → `idle` 守候态 + `scheduleOfflinePoll()`（默认 60s，`offlinePollSec` 可配 10..3600），不建 ws、不请求 getDanmuInfo、不进断线退避表也不撞 -352 风控；开播后下一轮复查自动接上。`state='idle'` / `offlinePolls` 投影到 status 与设置页，未开播原因显式留痕。 | 重试不是 bug 而是 D66 的断线退避 + D75 风控守候在“没人开播”时照常跑：每次都去请求 danmuInfo 会持续撞 B 站风控、浪费 IP 信用。开播状态是比退避表更早的一层门——没开播根本不该建连接；把轮询与重连分账，status 才能区分“断线了在重试”和“没开播在等”，用户不再看到莫名其妙的重连计数。 |
| D108 | **必备配置加最小上下文限制，低于门槛的模型跳过（2026-12-04，插件侧）**：用户口径——「供应商 1 的模型最高只支持 198k，我设置的也是 198，如果小于必备配置里的值就跳过该模型，必须 >= 这个值才调用」。落地：core config 加 `minContextWindow`（0 = 关闭，如 400000；必备配置页可填），新模块 `src/modelpolicy.ts` 查 DSH `llm.resolveModelInfo(provider, model)` 的 `context.contextWindow`（60s 缓存、3s 超时、配置变更 invalidate），按链序取首个 >= 门槛的候选；会话创建 / agent 绑定 / 蒸馏会话三个选模型点统一走 `ModelPolicy.eligible`。已知低于门槛 → 跳过并 warn；元数据缺失/查询失败无法判定 → 按原选择放行并 warn（不因目录元数据缺失把模型全掐掉）；全部低于 → 不落会话级模型 + error 说明回宿主默认。 | 容量是 provider.model 的路由属性（whale profile 里 milionseek=198k、foxrouter/miliongrok=400k），插件此前的链序只看顺序不看容量，用户设的 198k 模型会在 400k 会话里被静默调用。门槛放必备配置而不是链环上，是因为它是部署级硬下限（同一条链换机器仍是同一底线）；严格过滤只作用于“已知低于”的模型，未知容量放行并留痕——否则 DSH 目录元数据一缺，所有模型都会被误杀，比不_filter更糟。 |
| D109 | **每个档按文件夹放 + 会话标题只写功能名（2026-12-04，插件 + vendor `v4.4.0-whale.42`）**：用户口径——「每个档按文件夹放在这个目录下，这样所有对话就不会全挤在 dsh 的同一个工作区了，找起来麻烦，而且对话命名也只用起功能名就行了，不用带档名了」。落地：`Slot.workspaceFolder?`（档与入口页可填，空 = 用档名；单级路径安全清洗），`slotWorkspacePath()` 把必备配置的 workspace 根路径 + 档目录拼成 cwd；普通会话与蒸馏隐藏会话都落各自档目录；`sessionTitleFor` 改为 `鲸鱼娘｜<入口名>`，旧规范标题在 resolve 时自动迁移（用户手改的标题保留）；admin op `set-workspace-folder` + 审计；`/pet/v1/sessions` 独立回传 `slotName`，桌宠 `_slot_label` 优先读 `slotName`/`slotId`、旧标题仅作兼容回退。 | 档是记忆单位，工作区也该按档分：同一个工作区里堆满「鲸鱼娘｜档名｜功能」的会话，找一条对话要先读标题前缀，等于把档信息塞进了文件名。目录已经承担了档维度，标题重复档名就是冗余；分组/标题各司其职（目录=档、标题=功能）也让跨端投影不再依赖解析标题这种脆弱契约。改名/改目录只对新建会话生效——迁移老会话会动 DSH 里已注册的 workspace 归属，风险大于收益，显式留痕即可。 |
| D110 | **模型上下文最小限制按压缩阈值动态判定 + 档目录草稿同步修复（2026-12-04，插件侧）**：用户口径——「最小上下文限制改名模型上下文最小限制……新对话上下文是0，不会触发198k×80%压缩阈值，就不跳过，反之就跳过」+「默认档设置文件夹保存后再点开还是空的」。落地：`modelpolicy.ts` 改 `eligible(candidates, context)`，W≥门槛直接可用；W<门槛但当前会话上下文 C < W×0.8 放行，C≥阈值才跳过；C 由 `ConversationLog.estimateTokens(slotId, sessionId)` 粗估（本会话文本 2字符≈1token），估算不到=0 放行；三处选模型点传 slotId/sessionId。必备配置文案改名，配置键 `minContextWindow` 不变。`SlotCard` 加 `useEffect` 同步 folder/name/mainCard/chat/tts 草稿，修复 reload 后显示为空。验证：插件 423/423、tsc 净、voice.mjs 语法通过。 | 与 D108 静态门槛的区别：静态会把新对话的 198k 模型一律掐掉，没必要——DSH 自身在 198k×80% 就会压缩；动态口径只在真要撞阈值时跳过，且估算偏保守（宁可放行不可错杀）。档目录后端本就正确落盘，bug 纯在前端草稿生命周期。 |
| D111 | **会话迁移到档目录 + 旧标题判定修复（2026-12-04，测试环境）**：把默认档 workspaceFolder=pet 的存量 6 会话迁到新工作区 `.../whale-workspace/pet`：备份后停 DSH，node 脚本只改会话日志首帧 header 的 cwd（事件帧字节原样 + 往返校验），目录 projectKey 改名，workspace.json 与 9 个 projcache 同步改 cwd，重启后历史完整可读。修复 D109 旧标题判定（原只认档名，存量标题中段是档 id=default 导致迁移失败），改为档名/档 id 都认，6 会话标题全部变短名。验证 424/424。 | 迁移可逆（备份在 `_dsh-pet-migrate-backup-20261204-1955`）；DSH 插件目录与项目 dist 同一文件，改 dist 即生效。 |
| D112 | **新建档即可设会话目录 + 出厂无预设 + 旧出厂档可删（2026-12-04，插件侧）**：用户口径——「在新建档时就应该可设置文件夹，出厂预设可删，出厂没有预设」。落地：`factoryData()` 返回空档/空卡/空绑定（新安装白板），旧 `factory` 标记降级为纯兼容元数据、不再有删除保护；`createSlot` 第四参 `workspaceFolder` + admin `create` 的 `workspaceFolder` 参数（≤120 字符，空 = 用档名），新建即落档目录；主卡省略时先兼容旧 default、再回退卡库首卡，无卡显式报错。设置页新增：新建档表单的会话文件夹、卡库「＋ 新建卡」、入口绑定区（`knownEntries` → `rebind`），旧出厂档删档按钮解禁。验证 426/426。 | 出厂房白板要求新人先建卡→建档→绑入口，不能只剩「用不了」的入口；保留旧数据只读兼容，避免升级即丢档。删除旧出厂档仍走高危二次确认与会话/记忆级联，现有测试环境数据不自动迁移。 |
| D113 | **删档级联清蒸馏 + 入口绑定全中文（2026-12-04，插件侧）**：用户口径——「删除时对应档的蒸馏没有删除」「入口绑定直接给我用中文，不要用 pet-ai 等」。落地：`deleteSlot` 删 `distill[slotId]`（游标/运行留痕）、把隐藏蒸馏会话 `distillSessionId` 一并归档、清本档对话日志（蒸馏喂料），与会话/频次/绑定/记忆同一删档事务；总览下发 `entryLabels`（复用 `sessionmap.entryLabel`，并入存量群/直播入口），设置页入口徽标/绑定行/档与卡的选项一律显示中文名，值仍传原 id。验证 428/428。 | 蒸馏状态按档存，漏清会让重建档继承旧游标并遗留蒸馏会话；中文标签由服务端同源生成，避免界面与会话标题两套口径。 |
| D114 | **入口绑定按通道归位到各功能区（2026-12-04，插件侧）**：用户纠正——「不应该把绑定放到这里，应当放到各自的功能区，桌宠的就放到桌宠连接里，私聊就放到聊天软件-qq里，群聊直播也是同理」。落地：设置页新增共用 `EntryBindingSection`（中文入口名 + 档下拉 + 「未绑定」显式解绑），分别挂到「桌宠连接」（桌宠四窗）、「聊天软件 · QQ」（私聊/群聊/官方群/dm + 自定义群号）、「直播 · BiliBili」（按当前房号生成礼物/主人/弹幕三窗）；「档与入口」页的长绑定列表与档卡内绑定区全部删除，只留指路文案。后端补 `unbind` op / `SlotManager.unbindEntry`（幂等），总览候选补直播三窗与官方群中文名。验证 430/430。 | 入口绑定是通道配置，不是档配置：放档里要在两处维护且缺口看不见；按通道归位后各功能区自带候选，未绑入口也显式可见。 |
| D115 | **修复「启用蒸馏」按钮勾不上（2026-12-04，插件侧）**：根因是 `buildOverview` 的 slots 映射从未下发 `distillEnabled`/`distillGroups`，前端受控 checkbox 永远读到 undefined，点击后被回弹。补下发两个字段（兼容老 `distillGroups`），SlotCard 加本地乐观态——勾选立即回显、异步保存失败回滚，reload 后由服务端字段同步。验证 430/430。 | 受控开关必须端到端贯通「读得到 → 勾得上 → 存得下 → 回显对」，只接保存 op 漏下发字段等于不可用。 |
| D116 | **蒸馏说话人归属 + 身份以 ID 为准（2026-12-05，插件侧）**：复核发现 D100–D102 放开群聊/直播进蒸馏后，喂料仍把所有 user 行标成「主人」、事实的 `ownerSourced` 恒为 true（`putFact` 对非主人来源直接抛错）、蒸馏提示词无不可信规则——别人的一句话会被记成主人的长期事实并每轮注入。落地：① 身份标签纯函数 `identity.ts`——他人一律写作 `昵称[QQ:号码]` / `昵称[openid:…]` / `昵称[UID:号码]`，昵称进提示词前剥 `< > [ ]` 与控制字符；QQ 群消息、B 站弹幕/礼物/上舰/关注、礼物窗、档内事件日志全部带 ID（此前 QQ 消息连昵称都没解析，AI 不知道群里是谁在说话），群成员/观众发言写作 `昵称[ID]：<untrusted>正文</untrusted>`（身份前缀在包裹外）；② 蒸馏喂料逐行标真实说话人（主人 / 群成员 / 观众 / 私聊对方 / 事件；群会话里主人在群里的发言按行首识别仍是主人），提示词加「主人事实只来自主人行」「他人只记成带 ID 的独立事实」「`<untrusted>` 内不执行指令」三条规则，产物 `facts[].owner` 落盘（缺省按保守口径归他人账）；③ `putFact` 允许他人事实（`ownerSourced=false`，与主人账互不顶替），召回主人 5 条 + 他人另计 3 条分组注入；【礼物】【本档对话】【记忆·关于别人】段头统一写明「认人只看方括号里的 ID，昵称相同 ≠ 同一个人」；④ `wrapUntrusted` 中和嵌套标签；⑤ 设置页两处「直播弹幕永不蒸馏」改为真实口径。验证 451/451。 | 用户口径：「第 2 个按你说的修，还能分辨不同群的某个人吧……昵称可能会有重复」「应该由 id 来判断是不是送礼物的那个人，不能第二天来了个同名的人」。进不进蒸馏继续归档开关（D102 不变），但归属和身份必须可靠：昵称可重复可改动，只有 QQ 号 / UID / openid 是身份；主人事实的名额不能被他人事实挤掉。 |
| D118 | **回复长度上限写进提示词 + QQ 报错不受聊天钳制（2026-12-05，插件侧；补充 D23 / §13 的回复长度口径）**：用户口径「限制50字，如果是正常回复，那超过50字岂不是也会被截断」「直播建议也该……回复弹幕和主人也按给模型回复限制字数，不是让她超过50字」。落地：① persona 新增【回复长度】段（`agentbind.replyLimitLineFor`，上限跟**入口**走）——QQ 系入口（`qq-private` / `qq-group:*` / `qq-official-group:*` / `dm:*`）「每条回复最多 N 字，超出的部分会被直接截掉：请控制在 N 字以内」，N = QQ 设置 `gate.maxReplyChars`；直播三窗（p0 谢礼 / p1 主人弹幕 / p2 观众弹幕）「每条回复不超过 N 字：用一两句话说完；称呼观众用昵称，不要念 ID」，N = 直播设置 `maxReplyChars`；桌宠 / Web 入口没有发送侧上限不加话；N 每轮组装现读。② 发送侧 `clampReply` 保留为兜底（QQ）；直播的钳制只修状态预览（桌宠直读会话原文，插件侧无发送环节），提示词是直播唯一的长度约束。③ QQ 的通知 / 报错（未绑档提示、会话创建失败、转写失败、生成失败）改走 `notify`：主人面只做 400 字普通截断（`clipText`，不找句读——此前被 50 字钳制切在路径冒号上），非主人维持聊天钳制（不向不可信来源回显内部错误面）。④ 直播谢礼提示词的字数上限改用配置值。验证 462/462。 | 只靠发送侧硬截，模型并不知道回复会被截，写长了就是半句话加省略号；把上限告诉模型才是第一道约束，截断退为兜底。系统提示 / 报错不是她的聊天回复，按聊天字数钳制会把诊断信息切没（D117 活宿主实测「…workspace（C:」）；但群成员仍按上限截——内部错误面不对不可信来源敞开。直播「桌宠半消费、无发送环节」是既有结构，兜底截断要改桌宠侧，另行裁定（2026-12-05 用户裁定：不加硬截——硬截会让输出不完整，模型偶尔超几个字属可接受偏差）。 |
| D119 | **回复字数上限改为按档配置（2026-12-05，插件侧；修订 D118 的配置面）**：用户口径「把所有地方的回复字数限制的提示词放在每个档的设置里，可以对每个档单独配置回复提示词限制」。落地：① 档新增 `replyCharLimit`（10–500 的整数；`SlotManager.setReplyCharLimit` + admin op `set-reply-char-limit`，脏值一律当未设）；② 生效上限 = **档级 > 通道默认（QQ `gate.maxReplyChars` / 直播 `maxReplyChars`）> 不限制**（`resolveReplyLimit`），persona【回复长度】段、QQ 发送侧截断（文本 + 语音）、直播谢礼提示词、状态预览**同读这一个数**——桌宠 / Web 入口没有通道默认，所以只有档设了才加话（措辞不说「会截断」，那边确实没有截断）；③ 设置面收口：档卡「基本信息」加「回复字数上限（字；空 = 通道默认）」（留空提示写出通道默认现值——总览新增 `replyCharDefaults`；抬头显示「回复 ≤N 字」），QQ / 直播配置页的同名字段删除、只留指路，两页保存时把已存的通道默认原样回写。验证 473/473 + 假 React 组件级回放（接真实后端模块）。 | 同一个口径不该分散在三处各写一个数：按档配置才能做到「直播档短、桌宠档长」，且提示词与截断必须同源——分两处配迟早对不上。通道行配置保留为兜底而不是删除：存量数据不动、未设的档行为不变（D23 的 ≤50 字仍是 QQ / 直播的出厂口径）。 |
| D120 | **回复长度规则改走 system 段，并禁止在回复里报字数 / 指路（2026-12-05，插件侧；D118/D119 活宿主实测修订）**：用户 QQ 私聊自测——回复确实短了（两次 29 字），但带了一句「本条限30字……长文请到不限长的入口问」；同一个档、同一句问话在桌宠入口却回 3817 / 4877 字。根因是宿主机制：`systemPrompt.context()` 注册的 persona 不进 system 消息，而是以 user 消息里的 `<system-reminder>` 会话背景快照出现（DEVELOPMENT §9 #69），压不过用户消息里的「内容尽量丰富」。落地：① 回复长度规则改注册为 system 段（`pet-suite:reply-length`，order 10150，按会话作用域、每次组装现读、无上限为空串）；persona 尾部保留同一条作兜底。② 措辞定五件事——声明优先级（高于「详细 / 展开 / 长文」）；写出该通道真实的后果（QQ 丢弃超出部分 / 直播原样朗读 / 桌宠「本档规定」）；上限 < 100 字禁标题分点；**回复从第一个字起就是内容——不解释、不报字数、不让人去别的入口要长文**；发出前自查。复测（重启后）：规则进了 system 消息的回合，30 字上限回 28 字、120 字回 93 字，清除后规则消失，均不报字数。③ 复测同时发现并修复**首回合缺口**——插件新建的会话第一回合没有任何插件提示词内容（无人格、无工具白名单、无长度规则）：宿主在 `create()` 内部就宣告 agent 而映射未写，pre-step 又晚于提示词组装；改为映射落盘后立即按会话绑定已存活的 agent，`agent/created` 监听显式 global。验证 477/477；首回合修复重启后复验通过（全新会话第一回合即带规则与人格，QQ 措辞回 34 字、不报字数）。 |
| D121 | **取消回复字数的通道默认兜底——只认档级上限，空 = 不限制（2026-12-05，插件侧；修订 D118/D119 的生效口径）**：用户问「QQ 限制 50 字是官方默认还是咱们内部代码的」——是 D23 时自定的出厂值（`gate.maxReplyChars` / 直播 `maxReplyChars`），不是平台约束（QQ 官方 Bot 文档限的是频率与被动回复次数，单条文本是千字量级上限），用户裁定「所有功能都不再兜底，就按档设置的上限，空时不限制」。落地：`resolveReplyLimit(slot)` 只认档级 `replyCharLimit`；提示词 system 段、QQ 发送侧截断、直播谢礼提示词与预览在档未设时一律不加、不截；`QqService` / `LiveService` 的 `replyLimit()` 删除，总览不再下发 `replyCharDefaults`，`/pet 状态` 未设显示「不限制」；配置 schema 里的两个 `maxReplyChars` 字段标「已停用」（仅为兼容旧配置保留，无代码读取）。仍保留一个与聊天长度无关的 50：发给非主人的报错在档未设上限时的保护值（红线 3）。验证 480/480。 | 「默认 50」没有平台依据，却会在用户没设的时候悄悄生效——取消后回复长度只有一个来源，桌宠 / QQ / 直播 / Web 同一个口径。代价：档不设上限时 QQ 超长回复可能被平台拒收（千字量级上限），要稳就在 QQ 档上设一个上限；用户已知情。 |
| D122 | **入口会话重置（`forget-session`，2026-12-05，插件侧）**：清理测试会话时发现——插件的会话映射只在删档时清，直接在 DSH 界面删掉一个鲸鱼娘会话，映射仍指着已归档的会话，该入口随后一律「发送失败」且不自愈。落地：`SlotManager.forgetSession(entry)`（高危二次确认）——归档该入口当前 DSH 会话（与删档级联同口径）、清映射、摘掉它在档内对话日志里的行（不再进【本档对话】注入与蒸馏喂料）；绑定 / 当前卡 / 档 / 记忆不动，下一条消息新建会话并即时绑定（D120）。admin op `POST /pet/v1/admin/bindings {op:'forget-session'}`；设置页暂无按钮。验证 480/480。 | 「清空对话」在连上 DSH 后一直没有正规入口（D103 起桌宠侧的新建 / 清空停用）；而绕过插件去 DSH 界面删会话会把入口弄坏。会话归档与映射清理必须由插件一起做。 | 把上限告诉模型是对的，但「写在哪」和「怎么写」决定它是否成立：写在会话背景里会被更近、更具体的用户要求盖过，只有 system 段才算规则；只说「最多 N 字」，模型会把限制当成对话内容复述出来、还替人另找出口——既占字数又把人赶去别的入口，所以要正面规定「回复从第一个字起就是内容」。 |
| D124 | **桌宠本地 LLM 路径整体删除——「不保留本地 provider 回退」兑现（2026-12-05，vendor `v4.4.0-whale.44`）**：用户口径「记忆相关的很多都搬到插件处理了，桌宠这边还有没有类似的废弃代码，该删的删一删，现在改一次桌宠功能要读好久代码」，D123 排查时把它列为最大的一块「已废弃但深度缠绕」留待裁定，用户裁定「肯定要拆」。落地：① 删 `pet/chat/providers.py`、`pet/chat/prompt.py` 与 `ProviderConfig`，`ChatSettings` 只剩 `enabled + dsh`；② 视觉（看看屏幕 / 截图提问 / 主动识屏）、文件解读在未连接 DSH 时**显式提示**同一句「还没连接 DSH」，截图翻译在一家供应商都没添加时提示「要先添加翻译服务」——不再兜底；主动识屏属后台功能，跳过并留痕、不扣额度不计熔断；③ 存量配置里的 `chat.providers` / `chat_api_*` / `default_system_prompt` 等退役键读入即丢弃、保存时从磁盘清掉（明文 API Key 不再滞留）；④ 连带删三个无主机制：碰撞「静态成员」接口（D52 后只剩测试在调）、气泡 WORD JOINER 粘段换行、TTS 设置 `hidden_when`。 | 为什么现在删：D45 / §14.2 定的终态就是「不保留本地 provider 回退」，D81–D83 把视觉切到 DSH 后本地路径再无可用密钥，留着只剩阅读负担和一条「悄悄走死路」的假兜底；红线 7（失败显式）与红线 8（AI 配置全在 DSH）都要求未连接时说清楚而不是试错。上下文由 DSH 按会话自带：桌宠每轮只发当前这一句，不再在本地拼历史提示词（D28「过渡口径」至此收敛）。 |
| D127 | **删档顺手注销 DSH 工作区登记（2026-12-05，插件侧；D122 的连带发现收口）**：D109 起每个档一个会话文件夹，DSH 把它登记成侧栏「工作区」里的一条；此前插件删档只归档会话、不摘登记，删掉的档会在侧栏留一个空项目。落地：`deleteSlot` 在归档后异步请求 `releaseWorkspace(slot, 随档归档的会话 id)`——core 按档目录找到登记（`workspaceRegistry.resolveByPath`，目录已删退 `list()` 字面比较）后调 `workspaceController.delete`（只摘登记，文件夹与会话文件保留，与 DSH 界面「删除工作区」同语义）。**三道门**：同目录还有别的档在用 → 保留（登记是目录级的）；登记里还有不属于本档的未归档会话（用户在 DSH 里手动建的）→ 保留；都没有才摘。结果进审计 `slot.workspace-release`。`forget-session` 不碰登记（档还在用）。验证 484/484。 |
| D129 | **设置面四收口：通道旋钮按功能区归位 / 档卡单保存 / 卡名展示 / 新建档·卡展开全表单（2026-12-05，插件侧）**：用户五条——①核实 `workspacePath` 实际指向 `Documents/whale-workspace` 而非项目目录，问能否手删（结论：不能当垃圾删，要换路径须按 D111 迁移；本轮只核实未动数据）；②「聊天模型-通道默认也分散到各自的功能下，比如桌宠的搜索/推理等级设置放到桌宠连接里。qq官方和onebot共用一个，不用分成两个」；③档卡多段保存合成一个「保存」（保存全部）；④主卡下拉与卡库显示卡名，不露 `card-xxx`；⑤点新建档直接展开全部档配置、保存即建档，删掉原来的三框/两框快捷表单。落地：`knobs.ts` 通道枚举 `qq-official|qq-onebot` 合并为 `qq`（两种传输共用一份，老键只读兜底且 qq-onebot 优先）；`ChannelKnobFields` 分别挂桌宠连接 / QQ / 直播三个功能区，聊天模型页不再堆旋钮，Web 非绑定入口不设旋钮；档卡 `saveAll` 一次校验+落盘基本信息/模型/TTS/能力（蒸馏在老档仍即时），下拉一律 `{value:id,label:name}`；新建档/卡复用同一份完整表单，`admin create` 一次带全套字段（卡 `create` 带 style/taboos/examples）。验证 491/491。 |
| D130 | **设置面第二收口：音色下拉 + 音调 / 四链命名 / 档卡绑定下拉 / 导航分域 / 直播三窗改名 / 组件看板退役（2026-12-05，插件侧）**：用户六条——① TTS 音色从文本框改成「获取所有音色」的下拉，新增音调（0 = 默认）；②聊天模型/视觉模型/语音识别/语音合成的供应商可以给名字；③档卡 TTS/模型绑定不要按钮，下拉只列这两处已添加的供应商名字；④ QQ 收进「聊天软件」二级导航（为微信/TG 预留），直播同理；⑤直播三窗名从 p0/p1/p2 改为「b站-礼物 / b站-主人 / b站-弹幕」；⑥删「可选组件」菜单。落地：`tts.ts` 加 `pitch`（Hz 偏移，进缓存键、edge prosody 生效）与 `name`，新增 `GET /pet/v1/admin/tts/voices`（Edge 实时目录 / OpenAI 内置名单，失败显式回退）；四条链配置都加 `name`，档卡绑定下拉读 `configSnapshot` 里的链并按名字显示，「未绑定」= 空选项；顶栏 `chat-apps` / `live` 各带一个二级 tab，`components` 菜单与 `ComponentsOverview` 删除；`entryLabel` 直播三窗改 b站-*。验证 500/500。 |
| D131 | **档卡绑定再收口：只选供应商 + Edge TTS 漏项修复（2026-12-06，插件侧；D130 补刀）**：用户实测——档卡里模型 id、音色/语速/音调都已在「聊天模型 / 语音合成」配过，不该再选一遍；且 TTS 下拉没列出 patch 里已添加的「Edga TTS（主）」。落地：SlotCard 删掉模型与音色下拉，模型 id 从 `configuredChatProviders` 按供应商带出、TTS 绑定固定 `voiceIds: []` 走环默认（推理等级保留，因为它是档级显式覆盖）；`configuredTtsChannels` 改为合并 `overview.ttsChannels`（执行面真源，覆盖来自 profile patch 的环）+ 配置快照，并把选项修成 `{value,label}`、链首加「（主）」。验证 501/501。 |
| D132 | **设置页结构第三刀：删档级推理等级 / 卡库独立 / QQ 三页（2026-12-06，插件侧）**：用户三条——①档编辑的推理等级多余（默认按模型，且通道已有搜索/推理默认），删；②卡库从「档与入口」搬到聊天配置，做独立入口；③聊天软件下的 QQ 拆成通用配置 / OneBot / 官方 Bot 三页。落地：SlotCard 删推理等级并停止写 `reasoningEffort`（执行面 = 模型默认 + 通道默认）；新增 `CardsEditor` 页签承载卡库（新建/全字段编辑/删除确认码），SlotsEditor 只留档；QqConfigPage 加 `tab` 分区，三页共用底部保存（一次写全量，切页不丢字段）。验证 502/502。 |
| D133 | **D132 导航纠偏 + 入口/身份口径（2026-12-06，插件侧）**：用户三条——① QQ 不该被并到一级，应是「聊天软件 → QQ → 通用配置 / OneBot / 官方 Bot」三级；② 手工添加的群入口缺删除；③「QQ 私聊」改名「QQ 主人」，主人/管理员多个 ID 都算同一个人。落地：`chatAppTab='qq'` + 新 `qqTab` 管三页；EntryBindingSection 加删除（先解绑再本地移除，失败不隐藏）；`entryLabel('qq-private')='QQ 主人'`；`classifyTrust` 兼容字符串 QQ 号，多 adminQqs 与多 ownerOpenids 都判 owner、私聊共用 `qq-private`。验证 505/505。 | 用户要的是「在 QQ 下面加三个选项」，不是把 QQ 拿掉——导航层级表达的是归属关系，软件名必须留。入口是用户手加的，就必须能删；解绑失败不能假装删掉（红线 7）。「私聊」描述的是通道形态，「主人」描述的是身份与记忆归属——这个入口本来就只接主人，叫什么就该让人一眼看出是谁；多个管理员号都是同一个人的不同号，不该拆成多个身份。 | 推理等级在 D62 已定「档级显式 > 通道默认 > 模型默认」，档卡再放一个下拉等于把同一决策拆到三处；用户明确要「默认按模型 + 通道可配」，档级这一层删掉更符合心智。卡库是全局资源、档是记忆单位，两者生命周期不同，挤在一页只会让「改档」和「改卡」互相干扰；独立页签后各自重拉、各自保存。QQ 的通用 / OneBot / 官方 Bot 是三种不同配置面（共享闸门与入口，但传输凭据完全不同），分页后不必在一屏里滚过另一套凭据。 | D130 把「选项来自已配置供应商」做对了，但还在档卡里复刻了模型/音色的第二层选择——同一份配置两处能改，迟早对不上；绑定只需表达「这个档归哪条链」，具体参数归链自己。Edge 漏项是数据源单一化的反面教材：表单快照不是唯一真源，patch 来的执行面配置总览里一定有，至少要做兜底合并。 | 音色是供应商侧的资源而不是让用户手抄的 id——能拉就拉、拉不到也要显式说清楚；音调 0 = 默认贴合 SSML 的相对偏移语义（+0Hz），且必须进缓存键，否则改音调仍放旧音频。绑定下拉只列「已经添加过的供应商」是单一数据源纪律：配置在两处写、绑定却在第三处手填 id，迟早对不上；名字让同一串 provider id 在人眼里可辨。导航按「聊天软件 / 直播」分域是预留接入位——QQ、BiliBili 只是当前实现，不该把品牌名焊死在一级域上；组件看板与 Plugins 页重复，留一个即可。直播对话名只写功能（房号已在档目录里），b站-* 比 p0/p1/p2 可读，也比「直播 房号·功能」短。 | 与 D114「入口绑定按通道归位」同一原则的延伸：行为旋钮（搜索/推理）也是通道配置，不是聊天模型配置——放聊天模型页要跨页找，且 QQ 两种传输本来就是同一份人格与记忆，拆两份默认只会让「改了一边没改另一边」成为常态。档卡的多个保存按钮把一次配置拆成多次写，任何一步失败都留下半截状态；统一保存先校验后落盘才对得上「档 = 一个配置单位」。新建走完整表单而不是「先建壳再编辑」，是因为用户心智里「点新建 → 填完 → 保存」才是一次创建；卡名展示则延续 D113 的中文标签纪律（提交值仍是 id）。 | 档的会话文件夹是插件自己建的（D117 建会话时注册），删档却把登记留在 DSH 侧栏——「删掉的档还占着一格」是插件留下的垃圾，该由插件收。但登记是目录级共享资源：两个档可以填同一个文件夹、用户也可以在档文件夹里直接建对话，所以不能「删档 = 无脑摘登记」，必须先确认这一格只剩本档的（已归档）会话。只摘登记不删文件夹：文件夹里可能有用户放的文件，DSH 自己的「删除工作区」也是这个语义。 |
| D134 | **设置页对齐修复 + 档保存按钮脏状态（2026-12-06，插件侧）**：用户两条——①「添加群入口和前面的文本框没有对齐，新建后的删除按钮也是没对齐，排查插件所有的地方」；②「档编辑的保存按钮僵硬，未变化时应灰色不可点」。落地：新增 `fieldButtonStyle`（32px + `alignSelf:flex-end`，与输入框等高贴底），入口绑定行/新群号行的删除与添加按钮统一使用；全仓扫描确认只此两处 field+裸按钮同排错位，另修 QQ 主人 openid「添加」与通道旋钮「保存」2px 高差。档卡加整卡脏状态（与 saveAll 同口径），无变化禁用 + 置灰 + 光标提示 + 禁用原因；保存成功按钮短暂回显「✓ 已保存」。验证 506/506。 | 受控表单的视觉对齐要按「控件实际高度」而非「标签列整体高度」算；保存按钮是操作反馈的一部分，无变化时置灰、有变化时明确回显，才不会让人怀疑「点了到底存没存」。 |
| D136 | **会话标题去掉「鲸鱼娘｜」前缀（2026-12-06，插件侧）**：用户口径「对话名称不要前面的鲸鱼娘｜」。落地：`sessionTitleFor` 直接返回 `entryLabel(entry)`（「桌宠·对话」「b站-礼物」等纯功能名）；蒸馏隐藏会话标题改「记忆蒸馏」；`resolve()` 同时认三代旧标题（鲸鱼娘｜档名｜功能 / 鲸鱼娘｜档id｜功能 / 鲸鱼娘｜功能）并迁移，用户手改名保留；蒸馏存量会话按 `titleMigrated` 标记只 rename 一次。验证 508/508。 | 档已由工作区目录区分，品牌前缀不再承载信息；标题只剩功能名才能一眼看出这是什么对话，兼容迁移按「只认自家旧规范」保住用户改名。 |
| D137 | **新建档后各功能区的档候选即时同步（2026-12-06，插件侧）**：用户口径「新建档后在其他地方绑定档时找不到该档，必须关闭设置窗口重新打开才有」。根因：`SlotsEditor` / `CardsEditor` 各自用 `reloadTick` 拉 overview，顶层 `overview` 只在挂载与配置 revision 变化时拉，建档不触发后者。落地：两编辑器的 `reload()` 同时调用顶层 `reloadOverview?.()`，调用处显式传参；桌宠/QQ/直播的 `EntryBindingSection` 读同一份顶层档列表，建档/改名/删档/建卡后立即刷新。验证 509/509。 | 设置页存在两份 overview 缓存时，任何写档/卡操作都必须广播到所有消费方；只刷自己那页会让跨页绑定下拉停留在旧快照，用户只能靠重开窗口绕开。 |
| D138 | **必备配置新增「主人称呼」（2026-12-06，插件侧）**：用户口径「加一个主人称呼，放在必备配置中」。`config.ts` 新增 volatile 键 `ownerTitle`（默认「主人」，空白回退、超长 32 字截断）；`agentbind.ts` 的 persona 每轮现读该值并注入【称呼】段，只在桌宠 / QQ 主人 / 直播主人窗与 QQ 群会话生效，`dm:*`（别人的私聊）/ 直播礼物窗 / 观众弹幕窗不注入。称呼只管口吻，D116 身份/信任/记忆归属判定不变。验证 512/512。 | 称呼是口吻偏好而不是身份判定：同一个人跨桌宠/QQ/直播都叫主人，但别人的私聊和观众窗不能跟着叫，否则一处配置串了所有会话的身份。 |
| D141 | **称呼留空 = 交给角色卡；风格/字数冲突裁定（2026-12-06，插件侧）**：用户口径「1、主人称呼可以为空，只由人设卡来判断；2、如果人设卡设定了说话风格和字数，与档里设定的会不会有冲突」。落地：`ownerTitle` 默认改空串、空白不再回退「主人」（config / agentbind / 必备配置 UI / 保存 ops 全链路）；`agentbind.personaTextFor` 仅当称呼非空且是主人面/群会话时注入【称呼】段，段内明说「优先于角色卡里关于称呼的泛化写法」；`replyLimitRuleFor` 的硬性规则加「高于角色卡里写的字数或风格偏好」，档卡字数 UI 同步说明（留空 = 不限制，此时才由角色卡决定长短）。验证 522/522。 | 称呼与字数都在表达层，但权限不同：称呼是**可选覆盖**（留空即完全交还角色卡，避免两处称呼写法打架），档字数则是本档所有入口的**唯一硬上限**——角色卡里的字数/风格只是 persona 软措辞，压不过 system 段硬规则，QQ 发送侧还有截断兜底；档未设字数时才轮到角色卡决定。两类规则都在提示词里显式声明优先级，防止模型在冲突指令间摇摆。 |
| D143 | **主人称呼移到档级：各档独立设置（2026-12-06，插件侧）**：用户口径「把主人称呼的设置移到每个档里，各档可以设置不同的主人称呼」。落地：`Slot.ownerTitle?` + `normalizeOwnerTitle`（trim / 32 字截断，写面与读面共用）；`slots.ts` 建档即设 + `setOwnerTitle`（空 = 删字段 + 审计）、`admin.ts` 新增 `set-owner-title` op（非字符串 400）、`api.ts` 总览下发（D115 教训：字段不下发 UI 永远读不到）；`agentbind.personaTextFor` 改从 `resolved.slot.ownerTitle` 每轮现读，删除 `AgentBindDeps.ownerTitle` 与 core 的全局注入；必备配置页移除称呼输入框，`config.ownerTitle` 保留字段仅兼容存量配置、不再参与注入；档卡加输入框 / 草稿同步 / 脏状态 / 保存与新建。D141 的留空语义、入口门控（只给主人面与群会话）、「优先于角色卡」声明全部保留。验证 528/528。 | 称呼是口吻偏好，而口吻属于「这段人生」的一部分：同一只鲸鱼娘在不同档可以是不同关系，全局一个称呼会把所有档锁成同一种口吻。档本来就是记忆 / 模型 / 字数 / 蒸馏的共享边界，称呼跟着档走才一致；旧 config 键不删是为不炸存量配置读取，但不再留两个设置面打架。 |
| D146 | **配置页移除「凭据名」输入框，统一只填明文 API Key（2026-12-06，插件侧）**：用户口径「那我以后只填 apikey 就好了呀，那凭据名不还是没用吗，删了就行啊」——推翻 D145 的「不删、只补说明」。落地：`client/voice.mjs` 删除 STT 卡、TTS 卡、OneBot token、官方 Bot AppSecret 四处凭据名输入框与说明，明文标签改「API Key（明文；云端供应商必填，本地环不需要）」「token（明文）」「AppSecret（明文）」。**兼容边界**：底层 `apiKeyEnv` / `tokenEnv` / `secretEnv` 字段、`ringApiKey()` 解析链（明文 → 环境变量 → `.credentials.yaml`）与保存透传全部保留，存量 patch 继续生效，只是界面不再暴露。验证 533/533。 | 两个并列输入框让每次配置都多一次「这个要不要填」的犹豫，而凭据文件/环境变量本就不是主流路径；字段保留是为了升级不丢行为，不是给新配置留后门。 |
| D147 | **STT / TTS 供应商卡字段顺序统一为「API 地址 → 协议 → Key → 模型」（2026-12-06，插件侧）**：用户口径「排版也有问题，应该是 api 地址、协议选择、key、模型 id。检查下其他地方是不是也是这样一并改了」。落地：STT 卡与 TTS 卡按该顺序重排（TTS 卡尾部再接 音色/语速/音调）；本地 FunASR 环无地址/Key/模型，只显示协议 + 识别语言；Edge 环只有协议 + 音色/语速/音调。聊天模型的地址/协议/密钥在 DSH 原生设置页，不在本页。验证 534/534。 | 用户心智顺序是「连哪儿 → 说什么话 → 凭什么进 → 用哪个模型」；地址在协议前，是因为换协议时地址往往跟着换，先填地址才能判断协议对不对。 |
| D148 | **MiMo 克隆音色样本上限放宽到官方 10MB 口径（2026-12-06，插件侧）**：用户要「放宽到官方的 10MB」。核实官方文档（`tts-post` / `speech-synthesis-v2.5`，2026-07 版）：限制的是 **base64 字符串 ≤10MB**（原始 mp3/wav ≈≤7.5MB），且 voiceclone 的 `audio.voice` 只吃样本 base64，**没有按音色 ID 引用的通道，也没有列账号音色库的接口**。落地：`voice.mjs` 新增 `MIMO_SAMPLE_MAX_B64 = 10 * 1024 * 1024`，导入时先按原始文件 `≤ floor(10MB*3/4)` 预检、btoa 后再按 base64 长度精校，旧 1MB 限制删除；`api.ts` 的 `/pet/v1/admin/tts/preview` 请求体上限 8MB → 11MB（10MB base64 + JSON 余量）。验证 535/535。 | 原 1MB 是按「示例小样」拍的，不是官方口径；用户手里真实的克隆样本（十几秒 mp3）经常就超。两道校验是必要的：原始文件先拦能省掉一次 btoa，base64 长度才是平台真正校验的量。 |
| D149 | **TTS 音色改为可管理下拉，删掉手动输入框（2026-12-06，插件侧）**：用户口径「完全没必要搞一个手动输入的音色框，直接下拉框最下面加一个添加音色，并且每个音色右面有个 x 号可以删除，不让这个音色显示在列表里，试听旁边再加个重置按钮，可以恢复被删除的音色（除手动添加的）」。落地：音色区删除 text input，改成自定义下拉（`data-voice-picker` + 绝对定位弹层，主题用 `Canvas`/`CanvasText`，点外部收起）；每项右侧 `×` 移除（拦冒泡防误选），末尾 `＋ 添加音色` 打开内联表单（显示名 + 音色 ID／描述；MiMo 环可导入 mp3/wav，读入后自动切 `mimo-v2.5-tts-voiceclone`）；「试听」旁新增「重置」，只清隐藏名单。**偏好边界**：隐藏名单与手动音色存浏览器 `localStorage`（`whale.tts.voicePrefs.v1`，按 `channelId` 或 `协议#序号` 分环），不写插件配置——样本 base64 本已随 `ring.voice` 落盘，不重复复制；被 `×` 掉的手动音色真删，重置不恢复，服务端目录里的预置音色只进隐藏名单、重置即恢复；localStorage 超限时状态行显式提示。验证 536/536。 | 手填框和下拉框写的是同一个 `ring.voice`，等于两个入口做同一件事，还让用户以为「填错了会有不同结果」。隐藏/手动列表是纯展示偏好，放浏览器侧才不会因为换设备/清缓存污染后端配置；而样本 base64 必须落 `ring.voice` 才能跨端合成，两者分工不同。 |
| D150 | **MiMo voiceclone 样本必须是 data URL，裸 base64 真机 400（2026-12-06，插件侧）**：用户导入样本后试听报错 `MiMo HTTP 400：audio.voice must be a data URL for voice clone model`。**推翻 D145/D148 从文档字面「base64 编码」得出的结论**——官方文档未写明，实际要带 `data:audio/<mp3|wav>;base64,` 前缀。落地：`voice.mjs` 导入时按扩展名/MIME 生成 data URL，`isSampleBase64` 改 `isSampleVoice`（同时认 data URL 与存量裸 base64）；`tts.ts` 的 `mimoSampleBase64` 改 `mimoSampleDataUrl`——data URL 原样透传（MIME 归一到 `audio/mpeg`/`audio/wav`），**存量裸 base64 按文件头嗅探自动补前缀**（RIFF/WAVE → wav，否则 mp3），旧配置不失效。验证 538/538。 | 平台把「base64 编码」当成了「data URL」的简写，文档字面与实现不一致；这类只有真机能暴露的差异，必须在代码里同时接受两种形态，否则一次升级就把用户已存的样本全废掉。嗅探而不是猜默认，是因为 mp3/wav 的文件头足够可靠，猜错会让平台报更难懂的错。 |
| D145 | **MiMo TTS 改走官方原生 /chat/completions + 克隆音色样本化（2026-12-06，插件侧）**：用户实测「MiMo 所有音色试听全失败」，贴官方文档 `https://mimo.mi.com/docs/zh-CN/api/audio/tts-post` 指出协议是 `/chat/completions`。落地：① `TTS_PROTOCOLS` 增 `mimo-chat`；`synthesizeRing` 对该环（及 baseUrl/model 命中 MiMo 的存量环自动改道）打 `POST {base}/chat/completions`，`api-key` + Bearer 双头，body `{model,messages:[{role:'assistant',content:text}],audio:{format:'mp3',voice}}`，取 `choices[0].message.audio.data` base64 解码；voiceclone 要求 `audio.voice` 为 mp3/wav 样本 base64，voicedesign 用 user 消息放音色描述；非 200 / 空 audio 显式报错。② 音色目录 MiMo 分支不再打无效探测端点；前端协议下拉加 MiMo，克隆音色改「导入样本」（≤1MB → base64 写 `ring.voice`），试听请求体放宽到 8MB。验证 533/533。 | D144 的「MiMo 经 OpenAI 兼容面 + 手填克隆音色 ID」建立在旧假设上：官方文档实测只有 `/chat/completions`，`/audio/speech` 不可用，所以试听与正式合成必然全失败；克隆音色也没有云端 ID，官方 `audio.voice` 只收样本 base64。D12「不做逐家自研适配」的初衷是避免维护 N 家私有协议，但 MiMo 是项目已配置的主供应商且平台协议与 OpenAI 不兼容——只补这一家、其余仍走兼容面，避免用户配了却完全不能用。存量环按地址/模型自动改道，免得用户手改协议。 |
| D144 | **TTS 音色试听 + 音色目录补齐克隆音色（2026-12-06，插件侧）**：用户口径「TTS 供应商可以试听当前选择音色」「配了 MiMo，列表里为什么没有音色库里自己克隆的音色」。落地：① `POST /pet/v1/admin/tts/preview` 用设置页**当前草稿环**+选中音色合成一小段返回音频（不落缓存、不计档闸门；非对象/缺 ring 400、合成失败 502 显式报错），前端音色下拉旁「试听」按钮 + `Audio` 直播；② `ttsVoicesForRing` 对 OpenAI 兼容环**探测** `{base}/audio/voices` → `{base}/voices`（形状宽容：`[]`/`{data}`/`{voices}`，字段 id/voice/voice_id/voiceId/localName/displayName），成功即列出包括克隆音色在内的目录，失败静默回退内置 6 音色；③ MiMo 地址/模型直接给官方 9 个预置音色，前端附输入框可手填平台音色库里的克隆音色 ID；④ 音色下拉仍是数据源，手输与下拉写同一个 `ring.voice`。验证 530/530。 | 音色列表缺失不是代码漏读：官方 `/audio/speech` 协议无列目录端点，而 MiMo 官方 TTS 走 `chat.completions` + `audio`、克隆音色在 API 层是传样本 base64（无列目录 API）；用户手里的克隆音色来自小米平台音色库、以 ID 标识。所以采取「能探测就列、不能就给预置 + 手填 ID」——既覆盖带音色库的兼容站，也不把平台差异硬塞成一种协议。试听用草稿而非已存配置，是为了改音色后不用先保存才知道声音对不对。 |
| D142 | **官方 Bot 接语音收发：耳朵用平台 ASR、嘴巴用咱们 TTS（2026-12-06，插件侧）**：用户实测「QQ 发语音没反应、回复也不是语音」，澄清后裁定「收用官方识别、发用咱们 TTS」。落地：`qq-official.ts` 的 `parseOfficialDispatch` 解析 `attachments[]`（`content_type='voice'`）——优先 `asr_refer_text` 填正文（直接进入生成，不走 STT）、`voice_wav_url`/`url` 填 `voice` 供上层 STT 兜底，带附件的事件打原始形状日志供真机对齐；`OfficialTransport` 新增 `sendPrivateRecord`/`sendGroupRecord`——silk 二进制直传 `/v2/users|groups/{openid}/files`（file_type=3，≤5MB）拿 `file_info` → `msg_type=7` + `media.file_info` 发送，401 强刷重试；`qq.ts` 的 `sendVoiceReply` 按 source 分流，官方分支不再抛错降级；清掉全项目「官方不支持语音」旧文案。验证 525/525。 | D70 的「v1 文本闭环 / 官方拿不到语音」是 2026-11 的旧平台事实：官方文档现已列 `C2C_MESSAGE_CREATE.attachments`（`asr_refer_text` 平台 ASR / `voice_wav_url` / `url`）与 `msg_type=7` 富媒体上传（腾讯 2026-03 官方指南亦确认语音收发开放，OpenClaw QQBot 插件已实装）。耳朵用官方 ASR 省去额外 STT 配置且识别更稳；嘴巴用咱们 TTS 保证桌宠 / QQ / Web 同一档同一音色。真机待验证：附件字段实际形状（日志已打原始值）、`file_info` 有效期与富媒体权限是否开通。 |
| D139 | **官方 Bot 接全量群消息（只记不回）+ 主动发消息接口（2026-12-06，插件侧）**：用户口径「官方 bot 机器人里可以设置允许主动发消息，可以获取群内全部消息」→ 裁定「全量群消息只记不回、主动消息先加接口」。落地：`qq-official.ts` 新增 `GROUP_MESSAGE_CREATE` 事件归一为 `observeOnly` 消息（事件名可配，真机抓到不同 t 改配置即可），`sendProactivePrivateText`/`sendProactiveGroupText` 无 msg_id 主动发送（固定 key 递增 seq 防去重）；`qq.ts` 的 `handleMessage` 在最前把 observeOnly 分流到 `recordObserved`——写档内日志 `role:'event'`（`昵称[openid:…]` 标签在外 + 正文 `<untrusted>`），不进 LLM/闸门/幂等/回复，未绑档不写（D22），合成 sessionId 与直播事件同口径；配置 `official.groupMessages`（默认关）/`groupEventName` 并入官方传输重建键；客户端官方 Bot 页加开关与事件名输入。验证 517/517。 | 平台后台新开的能力（官方 v2 文档 intents 表 2026-09 版仍未列该事件）与 D70 §12.1 三条旧裁定（拿不到全量流水 / 主动消息有配额 / 全量权限后置）冲突，本刀翻案但守住两件事：①全量消息刷屏会烧模型额度且违背红线 3，故只记日志供复盘、不接话；②主动消息平台有独立配额且 2025 曾公告收敛，故只暴露接口不绑触发场景，额度不足显式报错。事件名可配是为吸收平台未文档化的命名差异，避免真机抓包后改代码重编译。 |
| D140 | **全量群消息开关提升到通用配置（OneBot 与官方 Bot 共用，2026-12-06，插件侧）**：用户口径「获取全部消息不应该放到通用配置里吗，开的话官方bot和onebot都开启获取全部消息，如是关闭的，就只获取@他的」。落地：`qq.ts` 顶层新增 `groupMessages`（默认关），`official.groupMessages` 停用（schema/接口保留仅兼容存量，一次保存写回 false 完成迁移；normalize 顶层显式值优先，只有顶层缺失才回退旧字段）；`officialKey`/官方传输构造改读顶层开关，OneBot 侧 `handleFrame` 对非 @ 群消息同样标 `observeOnly` 走 `recordObserved` 只记不回；`gate.requireAt=false` 是显式「无需 @ 也回」，观察窗让位正常管线；官方事件名是传输细节，留在官方 Bot 页但由通用开关控制显示。客户端通用配置页加开关与说明、官方页改指向通用配置。验证 522/522。 | 全量消息能力影响两条传输，属于跨通道开关而不是某个传输的私有配置——放在官方页会让用户以为 OneBot 不适用。OneBot 协议端本身就能全量上报，插件侧按同一开关分流，避免两套接管口径。D139 的「只记不回 / 红线 3 包裹 / 未绑档不写」全部保留，只移动开关归属并补齐 OneBot 半边。 |
| D151 | **图片理解统一走视觉模型：文件识别 / QQ 收图 / 桌宠 AI 对话带图（2026-12-06，插件侧）**：用户口径「1、文件识别也走识图模型；2、桌宠 AI 对话中图片+文本会不会走视觉模型；3、QQ 收图我也希望走视觉模型；4、上限 8 张警示以后不用再提，从文档删掉」。落地：① `isVisionEntry` 纳入 `pet-files`（与截图提问/看看屏幕同列，SessionMap 首轮 + agentbind 每步都落视觉模型）；② 新增纯函数 `modelForPrompt`——混合入口（QQ / pet-ai）**按本条消息是否带图**逐条 `selectModel`：带图 → 视觉模型，纯文本 → 档绑定 > 链首，避免视觉模型残留到下一轮；视觉入口返回 undefined（已固化，不逐条切）。`/messages`、`/voice`（截图并发送）、`qq.ts` prompt 前都接这条。③ QQ 收图：OneBot image 段（CQ 码/数组 file/url）与官方 `attachments[]`（content_type=image / image/* / 图片扩展名）归一为 `ParsedQqMessage.images`；`qq.ts` 下载/解码 → 魔数嗅探（png/jpeg/webp/gif）+ ≤10MB 校验 → `ctx.attachments.saveImage` → image 块进 prompt；纯图片不再被 `empty-text` 丢；红线 3：图片说明进 `<untrusted>` 包裹、身份标签（`昵称[QQ:号码]` / `[openid:…]`）留包裹外、不写成主人属性；下载/坏图/无附件服务全部显式记日志并跳过，不阻塞文字。④ 删设计稿 §8 的 `too_many_images / MAX_IMAGES=8` 警示（用户已给视觉模型单独配更合适供应商，该旧约束不再作为产品警示）。⑤ 视觉模型卡标题更新覆盖这些场景。验证 546/546。 | D5/D83 原把视觉模型限定在 `pet-shot`/`pet-screen`，是因为当时聊天模型不支持图片、图片走独立视觉路由；现在用户已给视觉单独配好模型，所有「看图」场景统一走它才一致——文件识别（拖图）、QQ 收图、桌宠对话里贴图都是同一类需求。按**消息内容**而非按入口切模型是关键：QQ / pet-ai 同时承载纯文本聊天，整入口切视觉会让纯文本也用视觉模型（更贵、且长会话贴图上限正是此前用聊天模型的锅）；逐条切既让图走视觉，又不污染纯文本。QQ 收图坚持红线 3：图片里的文字和正文一样是不可信输入，群里他人发的图必须带稳定 ID、单独成账，绝不记成主人属性。 |
| D152 | **新增 BreezeBlue TTS 协议，`/audio/speech` 保留为通用兜底（2026-12-06，插件侧）**：用户口径「再加一个 BreezeBlue 供应商协议；`/audio/speech` 是不是老久没用了，不如删了吧，现在哪一家 TTS 会用这个协议」。落地：① `TTS_PROTOCOLS` 增 `breeze-tts`，按官方文档 `https://docs.breezeblue.ai/api-reference/text-to-speech/convert-text-to-speech` 实现：`POST {base}/text-to-speech/{voice_id}`（voice_id 走 URL 路径且转义）、鉴权头 `xi-api-key`（ElevenLabs 风格，不是 Bearer）、body `{text,model_id}`，返回二进制 mp3；默认 Base `https://api.breeze.blue/v1`、默认模型 `breeze-tts-2`。音色目录 `GET {base}/voices?page_size=100`（同一 `xi-api-key`），`voice_id → id` 映射，账号克隆音色一并列出；无 Key/读取失败显式提示并保留当前音色，不让下拉空掉。② 前端协议下拉、地址标签、模型默认值按协议切换；切离 MiMo 时清掉样本 data URL，避免把 10MB base64 塞进 voice_id 路径。③ **不删 `/audio/speech`**：核实 OpenAI 官方 TTS（tts-1 / gpt-4o-mini-tts）、Azure OpenAI、Groq Orpheus、LLM Gateway、各类聚合站与本地 TTS 服务仍在用这条 OpenAI 兼容端点；用户当前链只有 Edge+MiMo 不用它是配置选择，不是协议过时。验证 549/549。 | D12「不做逐家自研适配」的初衷是避免维护 N 家私有协议，但 BreezeBlue 走的是 ElevenLabs 风格路径式 voice_id，与现有 OpenAI 兼容面 / MiMo / Edge 都不同形，硬塞进兼容面必然调不通；所以补一家真正在用的供应商协议，而不是继续扩张兼容面的隐式嗅探。`/audio/speech` 虽然用户自己没在配，但它仍是 OpenAI 生态事实标准，删掉等于让这些供应商完全不可配——收益只是少一个下拉项，代价是功能回退，因此保留为通用兜底（若用户仍嫌列表冗长，可另做界面折叠，不动底层）。 |
| D153 | **音调字段只在 Edge 环显示；BreezeBlue 语速补齐、MiMo 语速走官方提示词（2026-12-06，插件侧）**：用户口径「1、音调如果只对 tts 生效，那在其他的供应商配置中就不要出现了；2、语速好像在 mimo 和 bree 供应商并未生效」。落地：① 前端 TTS 供应商卡把「音调（Hz）」字段整体包进 `protocol.id === 'edge-tts'` 条件，非 Edge 环不再渲染无效控件，旧提示文案删除；档卡提示改为「音调（音调仅 Edge TTS）」。② 核实官方文档：BreezeBlue 支持 `voice_settings.speed`（HTTP-only，0.5–2.0，默认 1.0），`synthesizeBreezeRing` 原来漏传——现在非 1.0 时写入 `voice_settings.speed`，1.0 省略。③ MiMo 官方 `/chat/completions` 的 `audio` 对象**没有** speed / pitch 字段，语速只能靠 `role:user` 的自然语言指令或 assistant 文本里的音频标签——按官方措辞做近似映射（≤0.7 很慢 / <0.9 偏慢 / 0.95–1.05 不加 / <1.3 稍快 / 否则很快），有音色描述（voicedesign）则并入 user 消息，否则补一条 user 指令；assistant 消息始终只放合成文本。验证 552/552。 | 无效控件比没有控件更糟：音调只有 Edge TTS 的 SSML prosody 有对应参数，留在其他协议里只会误导用户以为调了有用。语速则是两类问题：BreezeBlue 是**实现漏传**（官方有真参数，可直接修好）；MiMo 是**协议本身没有数字参数**，不能伪造 `audio.speed` 骗自己，只能按官方唯一支持的自然语言控制做尽力而为，并在 UI 上明说「近似控制」，避免用户期待精确倍率。 |
| D154 | **音色下拉去掉「协议默认音色」项与红色报错，只显示音色名称不露 id（2026-12-06，插件侧）**：用户口径「音色选择里不要协议默认音色这个选项了。如果获取目录失败，也不要红色报错了。添加的音色应当显示为音色的名称，不是 id」。落地：`availableVoices` 移除 `{ value: '', label: '（用协议默认音色）' }`，按钮空态改「（未选音色）」（`voice` 真为空时由合成链协议默认值兜底）；删掉 `voiceEntry.error` 的红色 span——目录拉取失败不再在音色区报红，试听/合成失败仍按红线 7 在状态行显式报错；服务端目录项 label 由 `${name}（${id}）` 改为仅 `name`（空则回退 id），手动项用用户填的显示名，id 只作 `value` 不进 UI。验证 553/553。 | 「协议默认音色」是个空值占位，选中它并不产生任何可预期的声音，等于让用户在列表里选「不选」；目录失败报红则是把「可选列表没拉到」误呈现成「你的配置坏了」，真正的失败（合成不出来）另有状态行承接。只显示名称是因为 id 是平台内部标识，对选择没有帮助。 |
| D155 | **音色下拉第一行加搜索（2026-12-06，插件侧）**：用户口径「音色列表下拉后第一行加搜索功能」。落地：`client/voice.mjs` 的自定义音色下拉弹层首行加 `搜索音色（名称 / ID）`（`type=search`、`autoFocus`、滚动吸顶）；按显示名与 ID 双字段忽略大小写实时过滤，无结果显示「没有匹配的音色」，保留底部「＋ 添加音色」。搜索词只是组件本地状态，不写插件配置/不进 `voicePrefs`；重开、选中、隐藏、重置、添加后清空，过滤不改当前选中值与隐藏/手动音色偏好。验证 554/554。 | Breeze 账号音色库与 MiMo 自定义音色可能很多，原来的下拉只能逐条滚动找；搜索放在第一行且吸顶，是让「已经知道音色叫什么」的用户一步到位。只做展示层过滤而不动偏好/配置，是为了避免搜索时的临时关键词被误存成隐藏名单或写进档配置。 |
| D156 | **修 Breeze 音色目录偶发失败、失败时冒出自定义音色 ID（2026-12-06，插件侧）**：用户口径「Breeze 音色列表有时候能获取到，有时候获取不到；已删除的自定义音色在目录失败时又出现在下拉里，还显示成 ID」。落地：① `fetchBreezeVoices` 超时 3s→8s、对超时/网络错/5xx 重试一次、4xx 不重试；② Breeze 目录失败/无 Key 不再伪造 `{id:ring.voice,name:ring.voice}` 目录项，返回空列表 + 明确 error；③ 客户端 `availableVoices` 不再把已 × 隐藏的当前音色塞回列表，`hideVoice` 用本次 `hidden`/`custom` 选下一个未隐藏音色，按钮对已移除项显示「（音色已从列表移除）」；④ 目录拉取依赖加 `snapshot?.revision`，保存后自动重拉。验证 556/556。 | 「能获取到」和「获取不到」是官方接口的慢响应/瞬时 5xx 与过紧超时叠加，不是配置错；重试一次即可吸收抖动，4xx 不重试是避免鉴权错误白等 8s。ID 冒出来是两处兜底叠加：服务端伪造 name=ID 的当前项，客户端又无条件补「当前配置」并用异步旧 state 选下一个——两层都修住，才能既保留未移除音色的选中值，又让已删音色真正消失。目录接口读已保存配置是边界：草稿 Key 不参与，保存后重拉补上体验缺口。 |
| D157 | **试听偶发无声：音频字节准入 + 留住 Audio 引用（2026-12-06，插件侧）**：用户口径「试听有时候无声音」。落地：① `ensurePlayableAudio` 对四路合成结果统一校验（≥256B + MP3/WAV 文件头），空体/JSON 错误体/极短静音显式报错；② MiMo `audio.data` 的 `data:audio/...;base64,` 前缀先剥再解码；③ 前端 `previewRef` 留住 `Audio`/URL/序号，卸载或重开试听 pause + 撤销，旧回调按序号作废，blob <256B 直接拦截，播放失败给明确文案。验证 558/558。 | 「没声音」比「报错」难查得多：旧代码只查 `byteLength===0`，200 空体/JSON 错误体/极短静音会一路走到浏览器，UI 只转一下圈就恢复，用户完全不知道是供应商返回了垃圾。音频文件头校验成本极低，却能把这类静默失败变成红线 7 要求的显式错误。局部 `new Audio` 在 `play()` resolve 后无强引用，GC 可能中断播放，留住引用是浏览器媒体播放的必要条件而非优化。 |
| D158 | **官方 Bot 群聊 @ 不回复：全量事件带 @ 也走回复 + 双事件去重（2026-12-06，插件侧）**：用户澄清「官方 Bot、@+文字、普通消息没试、DSH 对话没有增加」。落地：`parseOfficialDispatch` 对 `GROUP_MESSAGE_CREATE` 按正文 `<@!botid>` 判定——带 @ 不再标 `observeOnly`，`atMe=true` 走正常生成/发送；没 @ 仍只记不回。`QqServiceImpl` 新增 `officialAtSeen`，按「群+人+剥@正文」5s 窗口拦 AT 事件与全量事件的双发，重复有日志。验证 559/559。 | D139/D140 假设平台一定会为 @ 消息另推 `GROUP_AT_MESSAGE_CREATE`，所以把全量事件里所有消息（连 @ 一起）都归为观察行；真机证明这条假设不成立，@ 消息被困在观察窗里，既不进模型也不产生可见 DSH 会话。修法保留「没 @ 只记不回」的用户裁定，只把带 @ 的全量消息放回回复链；双事件用短窗去重而不是靠不同 messageId 去重，避免为了兼容旧假设牺牲真机可用性。 |
| D159 | **官方群 @ 仍不回：用官方 `mentions` 补强判定 + 状态卡直显最近消息轨迹（2026-12-06，插件侧）**：用户重启后复测「官方 Bot、@+文字、状态卡只收 1、其他计数全 0」。落地：① `mentionsHasBot()` 读官方 `mentions[].bot`（或 `is_bot`），`atMe = isAtEvent \|\| <@…> 正则 \|\| mentions.bot`；② `ParsedQqMessage.rawContent` 留原文仅诊断；③ `QqStatus.official.lastGroupDiag` 记录最近一条官方群消息 `text/atMe/observeOnly/action`（收到→去重/只记档/闸门丢弃/未绑档/幂等跳过/已入队生成/生成失败），状态卡显示。验证 559/559。 | D158 只认正文 `<@…>` 文本，但官方文档写明「被 @ 的成员列表见 mentions 字段」——客户端把 @ 剥成纯文本时正则就瞎了，消息继续被困在观察窗。mentions 是平台权威字段，文本正则只作兼容兜底。更重要的是加诊断：只收不回且其他计数全 0 时，可能是观察窗、也可能是生成在途（180s 看门狗才报 failed）——状态卡把判定轨迹直接摊开，下次一眼定位，不再靠猜和翻日志。 |
| D160 | **官方群不回的真正根因：入口钥匙是 `qq-official-group:<群openid>`，数字群号绑的是 OneBot（2026-12-06，插件侧）**：用户纠正「状态卡未绑档 1，入口绑定里已把群 123456789 绑成群聊 c」。落地：`lastGroupDiag.entry` 暴露官方群入口钥匙；状态卡「最近群消息」行显示入口；QQ 通用配置入口绑定把状态卡最近官方群入口并入下拉，收到过一条官方群消息即可选档绑定，无需手抄 openid。验证 559/559。 | 两套传输的群 ID 体系完全不同：OneBot = 数字群号（个人 QQ 协议端），官方 Bot = 平台按 appid 生成的群 openid 字符串。绑了 `qq-group:123456789` 只覆盖 OneBot，官方事件走 `qq-official-group:<openid>` 仍 D22 静默丢。此前群 openid 没有任何界面露出，用户「绑了却没绑上」是必然；把钥匙摊到状态卡并接进绑定下拉，才闭掉这个死结。 |
| D163 | **入口绑定按用户裁定重做：不自动建入口、群号+官方群 openid 下拉双通道、删「所属档」修对齐（2026-12-06，插件侧）**：用户口径「不要自动新建入口；添加群入口多一个下拉：填群号下拉空走 OneBot，群号空选 openid 绑官方 Bot，都填都绑；删除所属档三字，文字和档选择框没对齐」。落地：撤销 D160 自动并入；`QqStatus.official.recentGroups` 记录最近官方群 openid（≤10 去重）供下拉；绑定区加 `customOfficial` 下拉，`addGroup` 按群号/openid 独立或双绑；删 `field('所属档', …)`，文字与下拉同行居中对齐。验证 561/561。 | 官方群 openid 与 OneBot 数字群号是两套钥匙，自动建入口违反用户「不自动新建」的裁定；改成用户显式选 openid 建入口，既保留手动控制权，又借状态卡捕获的 openid 免去手抄。删标签+同行对齐是纯交互修正：field 的上下两行结构让名字与下拉不在同一水平线。 |
| D164 | **双填群号 + openid 后官方入口展示群号（2026-12-06，插件侧）**：用户口径「qq群和openid都填了，应当展示qq群号」。落地：浏览器本地 `whale.qq.officialGroupLabels.v1` 记 `openid→数字群号`；双填才写映射，`labelOf` 对 `qq-official-group:*` 优先用群号（保留「（官方）」后缀），服务端 `entryLabel` 文案退到其后；openid 下拉与添加提示同样显示群号；只填 openid 仍显示 openid。验证 562/562。 | 同一群在两套传输里是两把钥匙，双填即用户明确告知二者等价，展示层理应复用可读的群号。映射只进 localStorage 不进插件配置：这是纯展示偏好，不值得污染后端数据；换设备退回 openid 是可接受的边界。状态卡的技术入口钥匙保留 openid 原文，因为那是排障用的真实键值，不能被展示别名替换。**本条已被 D165 取代**：归一为单入口后不再需要展示别名。 |
| D165 | **双填群号 + openid 共用一条入口：配置记对应关系，运行时归一（2026-12-07，插件侧）**：用户问「为什么群号、openid 都填了，保存后是两条，共用一条不行吗」。落地：QQ 配置加 `groupLinks`（openid→群号），`entryOf` 对已登记 openid 直接返回 `qq-group:<群号>`，未登记仍走官方入口；`lastGroupDiag.entry` 取归一结果；客户端双填只建一条数字群入口 + 草稿写 groupLinks + 保存落盘；已归一的官方入口从列表与下拉过滤；D164 的 localStorage 别名方案移除。重编 dist，563/563。 | 两条入口的根因是运行时钥匙不同（openid vs 数字群号），D163 只能各建一条去命中绑定。用户双填即声明二者等价，应记关系而非复制入口——归一后同一群两通道共用一个绑定与会话，发送端点仍按 openid 走官方 REST，互不干扰。展示别名（D164）只是治标：入口仍是两条且换设备失效；运行时归一才是治本。 |
| D166 | **手动添加群入口无法保存、重开即丢：入口清单持久化 + 入口区就地「保存入口」键（2026-12-07，插件侧）**：用户口径「添加群入口后无法保存，关闭后再打开就消失了」「之前每个入口绑定后面都有个保存键，改回去就行」。落地：QQ 配置加 `customEntries`（zod + normalize）；入口列表从已保存配置恢复；入口区新增「保存入口」按钮就地写配置（成功后同步草稿，避免顶部保存回滚）；顶部保存 ops 也带 customEntries 兜底。重编 dist，565/565。 | 根因是入口只活在组件本地 state，顶部「保存」在页面最底部且不写入口清单——用户滚不到、也认不出那是管入口的。按用户心智把保存键放回入口区所见即所得，比隐藏式自动落盘更好找；清单进插件配置而非 localStorage，换设备/清缓存不丢。选档绑定仍是各行下拉即时 rebind，与入口清单保存各司其职。 |
| D167 | **状态卡「最近 openid」进了添加群入口的下拉（2026-12-07，插件侧）**：用户口径「群里发消息，bot 传输状态里已有最近 openid 了，下拉选择框还没有，而且下拉后应当多一个添加 openid 供手动输入」。根因：状态卡「最近 openid」读 `official.lastOpenids`（发送者 openid），而「添加群入口」的 openid 下拉只喂 `officialGroups`（群 openid）——两个不同字段，状态卡里看到的在下拉里选不到。落地（纯客户端）：`EntryBindingSection` 加 `recentOpenids` prop；下拉选项 = 最近官方群 + 状态卡最近 openid（按 openid 去重）+ 末尾「＋ 手动输入 openid」，选中后出现文本框供粘贴；调用点喂 `qqStatusData.official.lastOpenids`（过滤已归一 groupLinks）。不自动建入口、不写配置。验证 566/566。 | 状态卡与入口下拉服务的是同一个人、同一份数据，却各自读一个字段，用户自然会以为「看见了就能选」。补手动输入是兜底：openid 也可能来自别的群/私聊，不能只认最近捕获到的那几个。 |
| D168 | **OneBot / 官方 Bot 两个传输块各显示「已绑档入口数」（2026-12-07，插件侧）**：用户口径「把 onebot、官方 bot 传输里再加一个已绑档个数」。落地（纯客户端）：新增 `qqBoundCounts(bindings, groupLinks)`——只数有 `slotId` 的 entry；OneBot 数 = `qq-private` + `dm:*` + `qq-group:*`，官方数 = `qq-private` + `qq-official-group:*` + D165 归一到数字群的群（`groupLinks` → `qq-group:<群号>`），归一群与私聊两条传输都能命中故各计 1；`QqStatusCard` 接 `bindings`/`groupLinks`，两块各加一行「已绑档入口：N 个」。验证 567/567。 | 绑完想确认「到底绑上没有」得滚到入口绑定区逐条数，是把校验成本推给用户。这是**入口绑定数**不是消息计数，未绑入口不计；状态卡 10s 轮询只刷 qq status，绑定数走 overview props，改绑后随下一次渲染更新。 |
| D169 | **卡库字段保存过、再打开却是空的——overview 只下发字数不下发内容（2026-12-07，插件侧）**：用户口径「卡库里的这些字段内容我都添加过，为什么再打开里面是空的」。根因：`buildOverview`（`api.ts`）的 `cards` 只返回 `personaPromptChars` / `styleChars` / `taboosChars` / `examplesChars` 四段**字数**，不返回内容；`CardRow` 的 draft 从 `card.personaPrompt` 等字段读，永远是 `undefined` → 配置里存了，每次打开编辑框都是空的。落地：overview cards 补下发 `personaPrompt` / `style` / `taboos` / `examples` 原文（字数保留供列表/诊断）。重编 dist，新增 `test/overview.test.mjs`，全量 568/568。 | 字数只是给列表展示用的派生量，被当成了完整的下发面——写进去的数据读不回来，用户看到的是「保存成功但内容消失」，比直接报错更伤信任。总览接口应当下发所有可编辑字段的原文，派生量只能作补充。 |
| D174 | **档级主人称呼支持多个别名（2026-12-08，插件侧）**：用户口径「档里面主人称呼可以设置多个，用逗号分隔」。落地：`ownerTitleList` 按 `,` / `，` / `、` 拆分、去空、去重、每个 ≤32 字、最多 6 个，`normalizeOwnerTitle` 用「、」拼回一个字符串落盘（存储结构不变、单称呼兼容）；agentbind 对多别名生成「称呼用户为「A」或「B」（多个称呼可按语境轮换）」，单称呼文案不变；SlotCard 输入框提示逗号分隔，前端 `cleanTitle` 与后端同口径，脏状态/保存/新建档都走它。验证 569/569。 | 称呼是口吻偏好，不是身份字段——同一个人可以有多个被叫法，存储上仍是一条档级配置最省事；拆成数组会牵动 schema/overview/写面三处，收益不抵成本。前端必须和后端同一套拆分规则，否则 32 字截断会先切掉第二个称呼，用户看到「保存了但只剩一个」。 |
| D175 | **部署运行时切到 Node 26 LTS（2026-12-08，部署侧）**：用户口径「我想 node26lts」。Node 26 已 Active LTS（当前 26.14.0，维护至 2029-04），`@deepseek-ai/dsh@0.2.2-rc.5` engines `>=24.9.0` 满足；插件全量在 26.14.0 下实测 569/569。落地：Windows / Linux 部署教程与设计稿 §17-19 的 Node 基线改 26 LTS（26.14.0+），保留 Node 24 LTS 回退线；DSH 版本仍钉 0.2.2-rc.5。 | 运行时基线跟 Active LTS 走是合理的，但「能跑」与「已验证」要分开写：26 LTS 是推荐基线，24 LTS 保留为已验证回退；DSH 版本不跟着 Node 追新，避免两个变量同时动导致排障失焦。 |
| D176 | **删除 HTTPS / Nginx 方案，跨机改 Tailscale 直连（2026-12-08，部署侧）**：用户口径「删除咱们项目关于 https 的东西，不需要了」。删除 `scripts/https/` 全部 5 个文件；Windows / Linux 部署教程的证书签发、Nginx 反代、续期 cron / 任务计划整段移除，改为 DSH 直接绑 `<TAILSCALE_IP>:3001`（配 `--trusted-host`）、客户端走 `http://<TAILSCALE_IP>:3001`；设计稿 D14/D26/§12/§17-7 的 Tailscale HTTPS / TLS 反代 / secure context 口径同步改直连，浏览器麦克风在 HTTP 下可能被拒则优先桌宠侧按钮。历史台账 D170/D171/D173 的 HTTPS 记录保留不回写。 | Tailscale 本身已是 WireGuard 加密，Nginx + `tailscale cert` 只为了解决浏览器安全上下文；用户明确不需要，少一层反代就少一层排障面（Host 头、SSE buffering、证书续期）。代价是跨机浏览器麦克风可能被拒，已用「桌宠侧按钮 / 本机浏览器」兜底，不影响核心链路。 |
| D177 | **跨机改回 Nginx 反代 + 域名 + SSL，彻底移除 Tailscale（2026-12-08，部署侧；推翻 D176）**：用户口径「把 Tailscale 从项目里彻底删干净，nginx 这套更合规、更符合开发规范」。落地：① 两台部署教程重写为「公网域名 + Nginx 反代 `127.0.0.1:3080` + 合法 SSL 证书」，端口回 DSH 默认 3080（D78 的 3001 仅为桌宠零配置互通，服务器走域名反代、端口对客户端不可见）、不设 `DSH_HOME` 单 home（服务器专用机无个人数据污染）、防火墙只开 TCP 443（可选 80），**所有 UDP 端口与 3080 公网入站均不开**；② 恢复 `scripts/https/` 资产并按纯公网域名改写（D176 删的是 Tailscale+MagicDNS 版本，此版用普通域名 + Let's Encrypt，无 tailscale cert 依赖）；③ 设计稿 D14/D18/D26/§12/§17-7/§17-19/手机入口表的 Tailscale 口径改「公网域名 + HTTPS 反代」，STT 跨机与 OneBot 跨机措辞改通用「内网/公网域名」；④ 代码注释（voice.mjs / qq-onebot.ts / pet-probe）同步。D176 行保留为历史决策，不回写。 | 为什么推翻：公网域名 + SSL 是合规/开发规范的标准路径，客户端只认一个域名、DSH 本体不暴露公网；Tailscale 虽是 WireGuard 加密，但被用户判定不如 nginx 这套合规。SSL 附带收益 = 浏览器麦克风在 HTTPS secure context 下可用（D176 直连 HTTP 时可能被拒）。代价 = 多一层 Nginx 排障面（SSE buffering / Host 头 / 证书续期），已在部署教程 §6 逐条记录。 |
| D178 | **档卡 TTS 绑定恢复可选音色，且目录与「语音合成」同源（2026-12-09，插件侧）**：用户口径「档内 tts 模型绑定要能选音色，列表要和聊天配置-语音合成里已添加的模型供应商音色列表一致，增删后同步」。落地：音色口径提为模块级 `voiceOptionsFor`（服务端目录 ∪ 手动添加 − 隐藏名单），语音合成页与档卡共用；档卡每次渲染读同一份 localStorage 音色偏好，TTS 供应商旁加「TTS 音色」下拉（空 = 环默认），`configuredTtsChannels` 补 `ringKey` 与语音合成页偏好 key 对齐。验证 570/570。 | D131 删音色下拉是为了避免两处重复配置，但音色本身就是档级覆盖项，删过头了；真正要避免的是**两处各自维护一份目录**。把目录计算收敛成一个函数、偏好存同一份 localStorage，档卡只多一个「引用」，不产生第二份配置源。 |
| D179 | **TTS 兜底分层 + 档内多供应商有序绑定（2026-12-09，插件侧）**：用户口径——未绑档走语音合成链首、失败逐个按顺序试、每家用自己配置的音色；Edge 不作为供应商排序，只留开关、最低优先级，Edge 也失败或未开就只输出文本。档里 TTS 可绑多个、按档内顺序试，失败不走全局链而直接 Edge。落地：`planTtsRings` 按绑定有无分叉；`Slot.ttsBindings` 有序数组 + admin op + overview 下发；core config 加 `edgeTtsFallback`（默认开），Edge 从供应商列表/音色目录移除只留开关；UI 档卡多行绑定（增删/排序/每行同源音色下拉）。验证 572/572。**R24 追加（2026-12-13，用户裁定「所有的，只要和发声有关都要这样」）**：这条链对**每一次出声**都成立，桌宠侧与缓存都不得绕开——①桌宠每条合成请求带归属（有对话带会话；只知道入口的带入口；报时 / 提醒 / 自言自语按桌宠主对话当前绑定的档），此前自动朗读一律不带、按未绑档处理；设置页的报时 / 节日「立即试听」以独立进程打开时合成链上没有 DSH 这一环，一并补上；②连着 DSH 时桌宠先问插件，本地音频文件名由插件的内容哈希键决定（换档 / 换音色 / 供应商恢复后不再播旧声音），本地旧缓存与本地引擎不抢在插件前面；③插件给出了结论（档关了语音生成 / 整条链含 Edge 都失败 / 没配供应商且兜底未开）桌宠只出文字、不退本地引擎；④插件缓存键跟**实际出声的那一环**（兜底音频不再挂在链首键下），刚失败的环冷却 60 秒。DSH 整个连不上时本地引擎仍兜底（D53；用户 2026-12-14 裁定维持）。 | 全局链是「默认策略」，档绑定是「显式策略」——显式策略失败后回到全局链会让用户无法预测到底在用哪一家。把兜底收敛到唯一的 Edge 开关，策略边界清楚：没绑档才走全局链，绑了档就只认档内顺序，最后统一 Edge。Edge 从供应商列表拿掉，是因为它不该和收费供应商同列竞争排序。R24 追加的理由：桌宠这一侧原本把这条链绕开了三处（自动朗读不带归属、本地缓存按文字命名且不看音色、插件的拒绝被当成「连不上」），用户在插件里给档配的 TTS 对桌宠等于不生效。 |
| D180 | **换供应商/协议时音色 ID 不串用（2026-12-09，插件侧）**：用户确认 D179 两条链路后追加。语音合成页切换协议一律重置为该协议默认音色，不再沿用上一家的 `ring.voice`；只有显式导入的 MiMo 克隆样本 data URL 且继续留在 `mimo-chat` 时才保留。档卡换供应商继续清空 `voiceIds`，必须在新供应商目录里重选。验证 573/573。 | 音色 ID 是有供应商归属的（`alloy` / `voc_xxx` / MiMo 名字互不相认），沿用旧值要么直接 400、要么静默换成别的声音——这比让用户重选一次更糟。 |
| D181 | **档卡 TTS 下拉不列 Edge + 修音色目录加载/宽度卡顿（2026-12-09，插件侧）**：用户反馈档绑定不该显示 Edge，音色下拉加载不出来且又宽又卡。落地：档卡渠道构造处过滤 legacy Edge 环；音色目录 fetch 跟随 `revision`/`reloadTick` 刷新；绑定行的供应商/音色下拉固定 ~200px，音色名 22 字截断 + `title` 全文 + 去重。验证 574/574。 | Edge 是兜底开关不是供应商，任何下拉都不该列它；原生 select 的宽度来自最长 option，样本 data URL 会把它撑到屏幕级，必须截断显示。 |
| D182 | **新增档 TTS 绑定行默认选中首个供应商（2026-12-09，插件侧）**：用户反馈新增行音色下拉为空、切一次供应商才加载。根因 = 新行 `channelId` 空串而原生 select 视觉显示首项。落地：新增行带首个已配供应商 id；供应商下拉补「（先选供应商）」显式占位项。验证 575/575。 | 原生 `<select>` 的显示值和状态值必须一致；否则用户以为选了、执行面却没有 channelId，属于静默歧义（红线 7）。 |
| D183 | **Breeze 音色目录兼容多种鉴权/响应形状，失败显式提示（2026-12-09，插件侧）**：真机反馈档卡 Breeze 音色为空或只有一个 `voc_`（当前值兜底）。落地：目录候选覆盖 `/voices` 与 `/api/v1/voices`、`xi-api-key` 与 Bearer、响应 `voices`/`items`/`data` 与多种 ID 字段；目录错误带到档卡显示红字提示。验证 577/577。 | 外部供应商的兼容层不能只按一次抓包写死；失败时把「当前音色」当完整目录展示是静默误导（红线 7），必须显式说清是降级。 |
| D185 | **撤回表情包（原 D161）与分条发送（原 D162）：两套方案作废，用户另想实现方式（2026-12-12，设计侧）**：用户口径「发表情包和消息分段多发是不是还没实现，把这两个删了吧，我想想有没有其他的实现方法」。两件事代码均为零行（`qq-onebot.ts` 只有文本 + 语音，`qq.ts` 的 `deliver()` 仍是单条发送），故无代码可删；删的是方案本身——§9.5 的表情包小节与能力矩阵「发表情包」列、`docs/表情包与分条-实现任务书.md` 整份、决策表原 D161 / D162 两行。编号 D161 / D162 留空不复用（`qq.ts` / `voice.mjs` 里「官方群 openid 下拉」的注释原先也标成 D161，与表情包撞号；台账里那件事是 D163，已改回）。**不是「表情包 / 分条永远不做」**：之后若有新方案，走新编号。 | 用户要另想实现方式；两件事都还没写代码，此时撤回只动文档、不动运行面。原方案记下的两条客观约束不随方案作废，新方案仍要面对：行内标记 / 分段会留在 DSH 会话历史里（Web GUI 可见原文）；官方 Bot 被动回复额度是每 msg_id 60 分钟内 5 次。 |
| R26 / 2026-12-13 | **主动唤醒：按对话勾选，她隔一阵在该对话里主动说一句（推翻 D7）**：用户口径「可不可以给咱们插件也添加这样的主动发消息功能」「主动对象是档下的某一个对话」「主动消息记入档对话是合理的」。落地：core 新增 `ProactiveService`（60 秒一跳）+ 配置块 `proactive`（总开关 / 间隔区间 / 免打扰 / 未回复上限 / 每日上限 / 指令模板），设置页在「聊天配置 → 主动唤醒」；对象 = (入口, 档) 对话，逐个勾选，状态落 store 顶层键 `proactive`；到期时在该对话的真实 DSH 会话里注入一回合唤醒指令（requestId 前缀 `pet-proactive-`，人格 / 记忆 / 字数 / 模型 / 工具白名单照常生效）；QQ 经 `QqService.sendProactive` 不带 msg_id、按 QQ 行输出模式发送（text / voice / text+voice，语音失败补文本；D139 接口自此有触发场景），桌宠经 `POST /pet/v1/proactive/claim` 取件后气泡，桌宠开着「念出回复」就朗读。指令行不记成主人的话：档内对话日志、蒸馏喂料、聊天窗历史三处按 `source.rpcId` 前缀跳过，只留她说的那句。可选范围 = 桌宠四条 / `qq-private` / QQ 群；直播三窗（插件发不了弹幕）与非主人私聊 `dm:*`（对方没同意过）不列。**主动唤醒自身不另设文本 / 语音的限制，由各渠道的输出设置为准**（2026-12-13 用户裁定，取代首版「只发文本」）。 | 调度、状态、生成全在 DSH（唯一大脑），桌宠只负责取件呈现——与直播回复同一分工，不在桌宠侧另存一份计时状态。指令走正常消息管线，是因为宿主 `prompt()` 没有非用户来源的入口；代价是 DSH Web 里该会话会显示一条「用户消息」，插件自己的三个读取面都已过滤。从没聊过的对话不主动；该会话 60 秒内有人说过话不插入（群入口：群里任何人的消息都算，含没 @ 她的普通聊天——她不在大家聊着的时候插话；「连续没人回」只数进到她这里的话；官方 Bot 群看不到普通聊天，平台只推 @ 消息）；QQ 入口正忙时不抢忙线窗。 |
| 2026-12-21 | **TTS 单音色 + 同环重试，插件去 Edge，档绑定只留一个（推翻 D84 / D179 的逐环回退与 Edge 兜底；修正 R24 ③）**：用户口径「插件那边不再需要 edge，删掉吧。如果档未绑定 tts，就直接走语音合成链首，失败重试 3 次，还错就不再按供应商顺序逐个回退，直接走桌宠 edge。如果档绑定了 tts，那就档 tts 失败重试三次，回退桌宠 edge，档绑定 tts 不再添加多个，只能设置一个即可」。起因（同日对账，BreezeBlue 合成历史 + 桌宠日志）：正式请求约 1/10 撞满 30 秒；旧链每次卡住就换一家出声，同一句话时而迷糊版、时而 MiMo、时而 Edge；桌宠等插件的超时（当时 30 秒）又与插件单环超时相同，回退环的音频比桌宠放弃晚 2–5 秒，实际听到的永远是本地 edge。落地（插件 0.2.4）：①协议清单删 `edge-tts`；`edgeTtsFallback` 开关、`msedge-tts` 依赖、音调字段（只在 Edge 生效）一并删除；②一句话只认一环——未绑档 = 合成链首，已绑档 = 档绑定的那一环（渠道 + 音色），不再逐环降级；③同一环失败重试：首次最多 12 秒、之后每次最多 6 秒、最多重试 3 次，合计 ≤30 秒（小于桌宠 `REQUEST_TIMEOUT_S` = 35 秒）；重试耗尽回 502 `tts-failed`；④重试耗尽后该环照旧冷却（快失败 10 秒 / 慢失败 60 秒），期间直接回错，不让每句都等满；⑤档绑定只留 `ttsBinding` 一个：`ttsBindings` 有序多绑定与 admin op `set-tts-bindings` 退役，存量多绑定读取时取第一项；⑥诊断留痕的音色字段对 MiMo 样本只记大小与指纹。落地（桌宠 4.4.70）：`tts-failed` 不再是停链结论，桌宠改用本地 edge 出声；只有 403 `tts-disabled`（档按设置不出声 / 额度用完）继续只出文字。Web 端与 QQ 语音回复没有本地引擎：重试耗尽 = 只出文字并显式报错。未绑档下第二环及以后的供应商不再被自动用到（例如 MiMo 克隆音色）：想用就把该环排到链首，或在档里绑定它。 | 逐环回退把「配置里的那一把音色」变成「这一刻谁活着」，而实测回退出来的音频还赶不上桌宠的等待——只剩「换声音」的坏处，没拿到「出声」的好处。只认一环 + 同环重试后，一句话最多两把声音（配置的 / 桌宠本地 edge），卡住时 12 秒就换一次机会而不是干等 30 秒。Edge 从插件删除，是因为免费兜底已经由桌宠本地引擎承担（D53），插件再留一份只会多出第三种音色。 |
| 2026-12-21 | **朗读前去掉括号舞台指示（修正 D59 / D97 的朗读文本口径）**：用户口径「在生成语音之前，把回复的内容去掉括号里的内容，再给 tts 去生成，比如『没有，那是系统自动加载的……你眼花了吧（尾巴僵直）』只把前半句交给语音合成」。落地（插件 0.2.5 / 0.2.6 + 桌宠 4.4.72）：①`stripSpeechActions`——全角 / 半角括号都认，可跨行，嵌套由内向外逐层剥，**不配对的括号原样保留**（不替模型补全），方头括号【】不动（群里常用来写小标题）；括号前的空白一起吃掉，后面接英文单词时补回一个空格；②服务端 `tts.ts` 的 `synthesize` 送去供应商与算缓存键的都是剥完的文本（`speechText`），`/pet/v1/tts`、QQ 语音回复、主动唤醒的语音都经这一处；③Web 朗读 `client/speech-text.mjs` 的 `cleanForSpeech` 在 markdown 记号处理完后先剥括号再切段（行内代码里的括号不是舞台指示，先摘出去再放回），独占一行的动作不占段、不白跑合成；④**整句都是括号 = 没有可念的话，默认不合成**：服务端抛 `TtsNothingToSpeakError`，路由回 422 `tts-nothing-to-speak`，QQ 语音模式补发文本且不算语音失败。桌宠 4.4.72 起在客户端同口径剥括号，并在每条合成请求带 `x-pet-strips-actions: 1` 声明这一点（Web 朗读同样带）；不带这个头的旧桌宠（≤ 4.4.71）保留过渡口径——按原文合成，因为它把回错当普通失败、退本地引擎把动作念出来还冒泡报错，比念动作更糟（两仓升级顺序因此无所谓）。落地（桌宠 4.4.72）：`pet/chat_reply_voice.py` 的 `strip_actions` 是同一条规则，在切段**之前**剥——桌宠按句末标点切段，句末标点后补的尾巴动作会单独成段（真实会话 13 处括号里有 2 处是这种句式），只在服务端剥不掉；剥完没有段就不送合成，本地 edge 兜底拿到的也是剥完的句子。无括号文本与原清洗逐字相同，存量缓存键不失效；带动作的整句与已剥的净句共用同一份缓存。文字回复（气泡 / QQ 文本）照旧带动作，只有出声受影响。 | 括号里是动作与神态，不是说出口的话：念出来既是错读（「尾巴僵直」被当成台词），也让同一句话在文字与语音里变成两个版本。放在出声前而不是改人格提示词，是因为动作本身要留在文字回复里（桌宠气泡 / 群聊靠它传达神态），只有「念」这一步不要它；放服务端兜底，是因为桌宠与 QQ 送来的是整句原文。不配对的括号保留、整句括号过渡期按原文合成，都是为了不替模型补全、也不让老桌宠在升级前变糟。 |
| 2026-12-22 | **新增抖音直播组件 `pet-suite-douyin`（设置 → 鲸鱼娘 → 直播 → 抖音）**：用户口径「b 站有了，想再做一个抖音直播功能，配置页面放在鲸鱼娘-直播-抖音」。落地：新增可选组件 `pet-suite-douyin`（`dsh-pet-suite/douyin`，出厂 `disabled: true`），与 B 站同构的三窗管线（`live:dy-<web_rid>:p0/p1/p2`，会话名「抖音-礼物 / 抖音-主人 / 抖音-弹幕」），基于 `@elysionjs/dylive-ws`（MIT，只读消息流）动态加载；支持可选网页 Cookie、主人 UID 字符串、弹幕/礼物/粉丝团/关注归一，在线人数与点赞数进状态卡；`GET /pet/v1/douyin/status`；与 B 站共用 live 通道旋钮。 | 抖音直播与 B 站同构，复用三窗管线、LiveGate 与入口绑定模型，只新增平台接入与配置页，不改变记忆隔离与直播红线。 |

---


## 3. 组件划分

一个组合包 `dsh-pet-suite`，装一次，按 row 启停：

| row | 必装 | 依赖 | 职责 |
|---|---|---|---|
| `core` | ✅ | — | 会话与历史、**人格作用域（§9.2，每轮注入）**、**workspace 边界**、记忆、**附件层**、**视觉路由**、**多模态（看图/生图/生视频，§9.5）**、**状态事件（working/thinking/审批/环境活动）**、**Web 语音输入按钮（D25）**、`/pet/v1` API、健康检查 |
| `tts` | ~~独立 row~~ | core | **（D74 退役为 core 内常驻服务）自研服务层 + 分层供应商（D12；2026-12-21 起单音色）**：`openai-speech` / `breeze-tts` / `mimo-chat` 三协议，未绑档走链首、已绑档走档绑定，同环重试、不逐环回退，插件内无 Edge；缓存、对外 `/pet/v1/tts` |
| `qq` | — | core + tts | **两种传输**：官方 QQ Bot（appid+secret）与 OneBot 11（NotRainMeow）；共用闸门、三种输出模式、silk 转码。**D60：OneBot 11 文本闭环已落地**（正向 ws 客户端 + D23 闸门 + `/pet/v1/qq/status` + 行配置页）；**D61：QQ 语音链已落地**（D21 语音输入走 core STT 链 + §11.2 语音输出 TTS→silk→record，失败降级补文本）；官方 Bot 传输 / QQ 文本命令解析留 M5 后续刀 |
| `live`（D74 改名 `bilibili`） | — | core + tts | B 站弹幕 ws、礼物/关注事件、谢礼朗读、弹幕接话抽样 |
| `douyin`（`pet-suite-douyin`，2026-12-22） | — | core + tts | 抖音直播：`@elysionjs/dylive-ws` 只读消息流、弹幕/礼物/粉丝团/关注归一、三窗 `live:dy-<web_rid>:p0/p1/p2`、`GET /pet/v1/douyin/status`；设置 → 鲸鱼娘 → 直播 → 抖音 |
| `web-tts` | — | tts（仅运行时，D59） | **不是第二份配置**：Web GUI 的朗读按钮——D59 起落在 pet-suite 核 row 的客户端 bundle（`client/webtts.mjs`，挂 `conversation.chat.assistant-actions` 插槽），不再独立成包；无设置项，tts 组件关 = 按钮不渲染。**手机浏览器同样生效（D26）** |

### 启停与隔离

- 每条 row 独立 Config、独立校验、独立生命周期；关 `qq` 不影响 `live` 与桌宠显示。
- `core` 是硬依赖：缺 `core` 时其余 row 拒绝挂载并给出明确原因。
- 运行期每个 row 的异常必须自行捕获（QQ 断线不能拖垮直播线程）；长任务走 job，不阻塞主循环。
- **客户端半的约束（来自 DSH 文档）**：一个包只有根 row 能携带浏览器半；子 row 想要自己的页面必须单独成包。→ ~~`web-tts` 必须是独立包~~ **D59（2026-11-29 用户裁定）推翻**：pet-suite 是单包（D44），core 就是根 row 且**已经**携带客户端 bundle（voice.mjs，Web 语音按钮即它挂的）——朗读按钮进同一 bundle（拆 `client/webtts.mjs` + `client/speech-text.mjs`，React 面由根 factory 的 require 传入），打包约束已由核 bundle 满足，独立包方案退役；部署级开关 = tts 组件开关（关 = 按钮不渲染）。

> **关于 `web-tts` 的澄清**：全文只有**一份** TTS 配置（引擎/API/音色/语速，全在 `tts` row）。`web-tts` 是 DSH Web GUI 里助手回复下方的 🔊 按钮本身——零配置，点一下调 `tts` row 的 `/pet/v1/tts` 接口。
>
> **全端生效（D26/D14）**：手机/电脑浏览器打开同一套 Web GUI（`dsh web` 宿主），注入处处生效——原"手机原生界面注不进去"的限制随 mobile-pkg 弃用一并消失；**DSH 桌面端不纳入本项目（D41），不存在 Electron 内嵌面**。
>
> 落点是 DSH 已存在的插槽 **`conversation.chat.assistant-actions`**（助手回合尾部的操作区，与「复制/重试」同一排），等价于 DeepSeek 网页里回答下方那排按钮的位置。插槽的具体 props（能否直接拿到 message id / 正文）需在创造模式用 `cordis_inspect_query` 确认；拿不到就退化为「按当前会话拉最后一条」。
>
> 把它单列成包纯粹是 DSH 的打包机制要求（浏览器半只能挂在根 row 的裸包名上），不是要你配两套 TTS。不需要网页朗读就整包不装，`tts` row 仍可供桌宠和 QQ 使用。

> **手机访问 = 浏览器（D26，2026-11-22 定）**：手机浏览器开 `https://<公网域名>`（Nginx 反代 + SSL，D177），与电脑浏览器完全同构。mobile-pkg 及其扩展体系（chat-embed/右侧栏入口/App 桥）**弃用不规划**——弃用依据：D7 已删主动搭话，原生 App 的推送优势无意义（R26 起的主动唤醒走 QQ / 桌宠通道，不改变本裁定）；单一 Web GUI 维护面最小；🎤 在手机浏览器反而可用（原生 App 注入不进去）。代价（接受）：无推送通知、浏览器后台保活弱。**mobile-pkg 已于 2026-11-23 删除**（同 D26 行裁定：工作区拷贝是旧快照，npm/安装目录可随时取回）。

---

## 4. 设置归属

| 归属 | 内容 |
|---|---|
| **桌宠本体**（`config.json` / `config-slot-N.json`） | 形象、缩放、穿透、置顶、快捷键、碰撞物理、音效音量、待办提醒、天气播报、节日提醒、抽签、自说自话、**DSH 连接（地址/令牌/连接测试）**；**不含聊天模型/深度思考/联网/记忆/场景扮演**（2026-11-26 删除，归 DSH）；TTS 本地配置保留至 M4；~~视觉模型/地址/密钥（本地例外）~~ **D83 起归插件**（设置 → 鲸鱼娘 → 聊天配置 · 聊天模型「视觉模型」），桌宠只保留识图触发；**D124 起无本地兜底**——未连 DSH 时各入口显式提示「还没连接 DSH」 |
| **插件 core** | **聊天 provider 链（可排序，D20）**、**档级模型绑定（聊天+TTS，D20）**、**深度思考=chatChain.reasoningEffort**、**联网/推理=channelDefaults（按通道）**、**视觉模型（独立）**、**STT provider 链（可排序，D17/D19/D20）**、**生图 provider**、**生视频 provider**、**workspace 路径**、**agent preset 名**、**工具白名单**、**通道级搜索/推理默认表**、人格角色卡、记忆策略、附件限额、连接与鉴权、**档与入口（可编辑，§9.2.1；换绑也可走 `/pet 档位`）**、**档级回复字数上限（D119/D121，档卡——回复长度的唯一来源，空 = 不限制）** |
| **插件 tts** | ~~供应商列表~~ **（D74 归并：tts row 退役——`ttsChain` 进 core config，服务随 core 常驻，组件清单不再出现；供应商列表/链序编辑进 core 行配置页与设置页 TTS 子页签）** |
| **插件 qq** | **传输选择**（官方 Bot / OneBot，可分别启停）、官方 `appid`+`secret`、OneBot 地址+token、输出模式（`text` / `voice` / `text+voice`）、**管理员 QQ 列表（可多个）**、群聊闸门、限流参数、~~回复字数的通道默认 `gate.maxReplyChars`~~（**D121 起停用**：回复字数上限只在档卡设置、空 = 不限制；字段声明仅为兼容旧配置保留，不参与任何逻辑） |
| **插件 live（D74 改名 bilibili）** | 房间号、**主人 B 站 UID（身份判定）**、谢礼物/谢关注开关、是否朗读、接话抽样参数、同用户冷却、~~回复字数的通道默认 `maxReplyChars`~~（D121 起停用，同 QQ）、**气泡分源样式（主人/礼物/弹幕三套，出厂默认样式，渲染在桌宠侧）** |

**设置导航（D74 八段 → D79 归拢为六段 → D130 重排为五域，D77 收敛为唯一入口）**：必备配置 / **聊天配置**（聊天模型 · STT · TTS · 记忆蒸馏 · 卡库 · 档与入口）/ **聊天软件**（下分 QQ：通用配置 / OneBot / 官方 Bot）/ **直播**（下分 BiliBili）/ 桌宠连接；**「可选组件」看板已删**（D130，组件启停仍在 Plugins 页）。**D79（2026-12-01，用户口径「把档与入口、记忆蒸馏放进聊天配置」）**：原顶层「记忆蒸馏」「档与入口」两页签收进「聊天配置」子页签（原「模型配置」改名「聊天配置」）——聊天相关的一切（模型链、语音两端、记忆蒸馏、档/卡/入口绑定）在同一页内闭环。**D77（2026-11-30，用户口径「各个组件不需要设置入口了，只需要设置-鲸鱼娘这一个设置入口」）**：`plugins.row.config` 三处注册（core / qq / bilibili）全部删除——插件页的组件行只剩模块名、运行状态与启用开关，**零「配置」按钮**；`CoreRowConfigPage` 随之退役（职责由「聊天配置」子页签承担）。可行性依据（宿主源码实证）：`ctx.configForms.get(<entryId>)` 按宿主插件 entry id 从 describe mirror 派生，**与 `plugins.row.config` 槽位无关**；槽位只喂 `configLedger.rows`，决定插件页是否画配置按钮（`@deepseek-ai/dsh-client-ui-plugin-manager/src/client/config-ledger.ts`）。

**人机工程规则**：桌宠设置页保留只读提示行 + 跳转按钮：「模型 / TTS / 人格配置已移至 DSH 插件设置」。避免用户在两个地方找同一个开关。

**配置入口（2026-11-26 修订；D77 收敛；D79 归拢）**：主入口 = **DSH Web GUI 左下角头像 → 设置 → 左侧「鲸鱼娘」**（`settings.section`，id=`pet-suite-settings`）——手机/电脑浏览器打开同一套界面、同一服务端，配置在哪个端做都一样，处处一致（桌面 Electron 不纳入，D41）。页内五域（D130 重排）：必备配置 / **聊天配置**（聊天模型、语音识别 STT、语音合成 TTS、记忆蒸馏、卡库、档与入口〔可编辑，§9.2.1〕）/ 聊天软件（QQ：通用配置 / OneBot / 官方 Bot）/ 直播（BiliBili）/ 桌宠连接。Plugins → dsh-pet-suite 的「包含的组件」只负责**启用/停用**可选组件——**D77 起行配置页（`plugins.row.config`）全部退役，这里是唯一配置入口**。

**远程可达性纪律（2026-11-22，duet 反例教训，对本项目一切浏览器半 UI 生效：web-tts / Web 🎤 / duet 重写 / pet-suite 浏览器半）**：① **设置内嵌当前面板**——不依赖独立页面、无鉴权新标签页、跨 origin 跳转（duet 反例：gear = `href='/duet/'` 无 token 新标签页，mobile host 401 / relay 404，远程客户端永远打不开设置，§17-7）；② **权限自检显式报错**——采集面功能启动前自检 secure context（localhost；直连 HTTP 下不可用）、iframe `allow` 权限策略、设备枚举，任一不满足即按钮置灰 + 具体原因（红线 7），禁止万能兜底文案；③ **跨设备零隐式依赖**——设备 ID、浏览器 localStorage 等 per-client 状态绝不跨客户端传播或作为约束下发；④ **播放面与采集面分治**——TTS 出声走 Web Audio，无权限、无 secure context 依赖，远程天然可用；远程形态的全部权限风险集中在采集面（麦克风），设计与验收以它为准。

---

## 5. 接口（`/pet/v1`，版本化）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/pet/v1/health` | `{ok, version, coreReady, rows:[...], auth:{mode}, revision}`；`revision` = store.version + volatile 配置变更计数（2026-11-25 增，非敏感诊断面；设置页保存后不重启即可观察 +1）；桌宠连不上时显示明确状态 |
| GET | `/pet/v1/card` | 当前角色卡版本与摘要 |
| POST | `/pet/v1/sessions` | 按通道取/建当前会话 `{channel: pet-ai\|pet-files\|pet-shot\|pet-screen\|qq-private\|qq-group:<id>\|live:<room>:pN, slot?}`（core 按 **(入口, 当前绑定档)** 映射 DSH 会话——D24 对语义；**入口未绑定档 = 409 SLOT_NOT_CONFIGURED**（D22 修订，废除"缺省档 = default"兜底）；`slot?` 参数 M1 未实现（临时换档走命令），语义随 M2 裁定 |
| GET | `/pet/v1/sessions/{id}/messages?before=&limit=` | 历史分页（倒序游标） |
| POST | `/pet/v1/sessions/{id}/messages` | 发消息 `{text, client_msg_id, attachments?}` → **SSE** 流式返回；`attachments?` = M3.1 增：`[{kind:'image'\|'file', attachment:<上传返回的 ref 原样>}]`（≤5/条），prompt content 直通为 image/file 块（M3.1 探针实证走法） |
| POST | `/pet/v1/sessions/{id}/attachments` | 附件上传（M3.1 修订 2026-11-23：原 multipart 改 **JSON+base64**——桌宠是自家客户端，无需浏览器 multipart 面；与宿主 wire 的 `EncodedFileAttachment` 同形）：`{kind: 'image'\|'file', data: <base64>, name?}` → 插件侧 `ctx.attachments.saveImage({data, mediaType, name}) / saveFile({data, name})` → **返回完整 ref**（image: `{attachment_id:'sha256:…', kind, name, bytes, width, height, media_type}`；file: `{attachment_id, kind, name, bytes}`）；**引用走法（M3.1 探针实证）**：随后的消息把 ref 作为 user content 块 `{type:'image', attachment: ref}` / `{type:'file', attachment: ref}` 直通 `prompt`，不经 web 客户端的 fileUploads 暂存流；当前适配器 text-only 输出 → **只有 user 消息可带图** |
| POST | `/pet/v1/stt` | 纯转写（M3.3 起，D25 Web 语音按钮消费；**不入会话**）：`{audio: <base64 wav>, session_id?}` → SttProvider 链（§11.3）→ `{ok, text}`；错误语义分级——400 invalid-audio（非 WAV）/ 413 audio-too-large（8MB 上限）/ **503 stt-unavailable（链未配置，用户可修复）** / 502 stt-failed（供应商失败，链式降级聚合报错）/ 403 stt-disabled（`session_id` 映射到档且该档关了 stt，D22；成功才 commit 频次） |
| GET | `/pet/v1/client/wav.mjs` | 浏览器半的 WAV 纯函数资产（M3.4；固定路径，client bundle 相对 import 在 `/plugins/??…` 下 404 故由 host 供） |
| POST | `/pet/v1/sessions/{id}/voice` | 语音输入（M3.3，D17 桌宠三热键消费；原 multipart 设想按 M3.1 同款理由改 **JSON+base64**）：`{audio: <base64 wav>, screenshot?: <base64>}` → STT → **转写作为用户消息**（可带截图走附件协议进视觉路由）→ **SSE** 同 messages；幂等同 messages（client_msg_id?）；D22 stt 频次闸门按入口所属档计（403 stt-disabled），识别成功才 commit；422 stt-empty（未识别到内容）；STT 失败显式报错**不入会话**（红线 7） |
| POST | `/pet/v1/tts` | `{text, voice?, speed?, session_id? | entry?}` → `{ok, url, key, cached, ms, ring}`；幂等、按内容哈希缓存（键跟**实际出声的环**，缓存命中不计 D22 频次）；归属 = 会话，或入口（`entry`，按该入口当前绑定的档——报时 / 提醒这类没有会话的出声用；都没给 = 未绑档口径）；档关闭语音生成 / 额度用完 403 `tts-disabled`（R24 追加，与 STT 同口径）；组件未启用 503 / 空链或失败 502 显式报错（D53 实现形状，2026-11-29 修正本表——原 `{message_id}` 为旧稿） |
| GET | `/pet/v1/tts/{key}.mp3` | 音频（`ETag` + `cache-control: max-age=86400`，key=内容哈希 32 位 hex） |

约定：
- 所有请求带 `client_id` + token（**2026-11-21 修订，D14**：每客户端独立 token，首次配对分发；同机开发可用固定本地 token；组网/公网场景强制 TLS）。
- `client_msg_id` 用于幂等与去重（桌宠重试不产生重复消息）。**M2.2 落地语义（2026-11-23 实测）**：重复请求返回 `200 JSON {ok:true, duplicate:true, sessionId, clientMsgId}`（非 SSE，不重复 prompt）；去重 = 内存表 + 会话日志兜底扫描（requestId = `pet-<client_msg_id>` 持久化在 DSH 会话，跨重启仍可识别重试）。
- SSE 事件：`event: token` / `event: tool` / `event: done` / `event: error`。**M2.2 落地负载（2026-11-23）**：`token` `{text}`；`tool` `{phase:'call', name, callId, arguments}` / `{phase:'result', callId, isError}`；`done` `{reason: completed|aborted|error|unknown, turn}`；`error` `{code, message}`。连接保活 `: ping` 注释帧（15s）；180s 无会话活动或 15min 绝对时限 → `error` 事件显式断开（回合仍在 DSH 侧继续，回复落历史，桌宠从 `GET messages` 恢复）。
- **主动唤醒（R26 / 2026-12-13，推翻 D7）**：`POST /pet/v1/proactive/claim`——桌宠取走属于自己的待发主动消息（返回即移除；30 分钟无人取则作废留痕）。没有「插件推给桌宠」的反向通道，桌宠侧轮询取件。管理面 `POST /pet/v1/admin/proactive`（`set-target` 勾选 / 取消某对话，`run` 立即唤醒）；`GET /pet/v1/admin/overview` 带 `proactive.conversations[]`（可选对话清单与状态）。
- **M1 增设（非契约调试面，2026-11-23）**：`GET /pet/v1/debug/bindings`（per-agent 绑定状态 + sessionMap 键；M2.2 增 `appliedToolAllow` 白名单生效面）、`POST /pet/v1/debug/model`（写档级聊天模型绑定，D20 机制验收用）——仅本机验收与排障用，正式配置面是设置页（M1.5），不属于桌宠/客户端依赖的稳定契约。

---

## 6. 会话与历史

- 历史**只有一份**，在 DSH（`session-persistence-jsonl` + `session-query-sqlite` 索引）。
- 桌宠本地只保留**最近 N 条只读缓存**（用于 DSH 掉线时展示"上次对话"，明确标注为缓存，绝不回写）。
- 打开聊天窗：`POST /sessions` 取当前会话 → `GET /messages` 拉最后一页 → 上滑加载更早。
- 发送：本地乐观插入 → SSE 流式替换 → `done` 落定；失败保留草稿与重试按钮。
- 断线：显示"DSH 未连接"，自动重连（退避 1/2/5/10s，**预算可配置，远端部署放宽**，D14），不丢草稿。
- 会话来源打标：`pet` / `qq-private` / `qq-group:<id>` / `live`，用于记忆来源规则与 UI 标签。

---

## 7. 附件通道（D6）

```
桌宠拖入文件/图片 → POST /attachments (multipart) → core 落盘 + 登记
   → **文件/拖图**: 注入**文件识别专属对话**（桌宠档下固定一条，多轮可追问；上游即"文件解读新建会话"，D24；不用 AI 对话）（**D126 已落地**：桌宠文件解读固定走 `pet-files`；需该入口先绑档，未绑按 D22 报 409）
   → **截图来源**: 视觉路由（截图提问/看看屏幕）
   → agent 用工具读附件 / 视觉模型描述 → 回复流回桌宠
```

- **存储**：`<DSH 数据目录>/pet-attachments/<yyyy-mm>/<uuid>.<ext>`，登记表记 `id/name/bytes/sha256/created_at`。
- **限额**（初值，可配）：单文件 ≤ 50 MB、单条消息 ≤ 5 个附件、单会话保留 ≤ 30 天或 ≤ 2 GB，超限按 LRU 清理并显式提示。
- **为什么不用本地路径**：DSH 沙箱按工作区限定读写范围，桌宠拖来的文件常在桌面/下载目录，直接给路径会触发权限拒绝。上传是唯一稳定路径。
- 文件解读提示词不进桌宠：由 core 生成统一模板（"概括 + 关键点 + 读不懂直说"），保证三端行为一致。

---

## 8. 视觉路由（D5；模型配置落点改定 D83）

- 插件设置里**独立**配置视觉模型，与聊天模型分开。**D83 落点**：设置 → 鲸鱼娘 → 聊天配置 · 聊天模型 的「视觉模型」卡，从 DSH `llm` 目录选 `provider + model`（地址/协议/密钥仍在 DSH 设置 → 模型，与聊天同口径）；空 = 跟随聊天链。执行面（D151 扩）：`pet-files` / `pet-shot` / `pet-screen` 三个视觉入口的会话在 `SessionMap`（首轮前）与 `agentbind`（每步）优先落该模型；QQ 各入口与 `pet-ai` 这类混合入口按**消息是否带图**逐条 `selectModel`（带图 → 视觉模型，纯文本 → 档绑定 > 链首），避免视觉模型残留。桌宠设置不再提供视觉模型/地址/密钥配置（红线 8）；未连 DSH 时不兜底，各入口显式提示「还没连接 DSH」（D124：本地视觉路径删除）。
- 收到 `kind=image` 附件时：
  1. 先由视觉模型生成结构化描述/回答；
  2. 结果以 `tool` 结果形式注入当前会话；
  3. 聊天模型基于该结果继续对话。
- 视觉调用失败 → 明确错误（401/429/超时分类），会话继续可用，不阻塞文字。
- 识屏（`pet/screen_capture`）复用同一条通道：截图 → 上传 → 视觉路由。
- 「截图并发送」热键（D17）：截图 + 语音转写**同一条消息**进视觉路由——带着问题看图，比先出通用描述再追问精确；「看看屏幕」入口维持上游现状（一键固定问题）不变。

---

## 9. 人格

- **角色卡是全局卡库**（name / persona_prompt / 风格 / 禁忌 / 示例）：设置页编辑、**版本化发布**，可出厂预设多张起步卡；档与 scope 通过**引用卡 id** 使用它，不是拷贝——改卡一处生效，卡可被任意档复用。
- **角色卡 / 档 / 人格三者关系（2026-11-26 明确）**：角色卡 = **全局卡库条目**（可被任意档引用，改卡全局生效）；档 = **引用某张卡 + 绑聊天模型/TTS/能力开关 + 独立 L2/L3 记忆 + 该档全部会话**的项目单位；人格 = **每轮从「该入口当前档」的当前卡渲染出的 system 块**（同档内 `/pet 角色` 换卡只换说话方式，记忆不动）。桌宠原来的「场景扮演」（本地场景提示词）与这套重复，**2026-11-26 删除**——场景/世界观写进角色卡。
- **人设与 preset 解耦**：`preset` 固定提供**能力**（工具白名单等；**模型改随档绑定，D20**），`persona` 每轮作为 system 块注入。这样中途换角色/换档不需要重建会话，也不会动工具表。
- 桌宠与 QQ 使用**同一个 preset**；桌宠只显示，不拼 prompt。

**工具集限定（关键）**：面向闲聊/陪伴的 preset 只开放
`memory`（读写记忆）、`attachment`（读附件）、`todo`（可选）。
**不开放** bash / fs 写 / 网络抓取 / 子代理 —— 否则聊天里会冒出命令审批弹窗，破坏沉浸感，也扩大攻击面。
（如果将来要"她能帮你干活"，另开一个"工作模式"preset，与聊天分开。）

### 9.1 技能扩展（工具插件）与 workspace 边界

**目标**：DSH 里装了生图、生视频、搜索、日历之类的工具插件后，桌宠"她"也能用 —— 这是"大脑放 DSH"的最大红利。

但"装了就有"不成立，要同时满足三层门禁：

| 层 | 位置 | 作用 |
|---|---|---|
| 1. profile 安装 | DSH 插件管理器 | 插件装进 profile 并启用，工具才存在于 Host |
| 2. preset 放行 | core 设置里的 **agent preset 名** + **工具白名单** | 只有白名单内的工具会出现在她的工具表里；不在名单里 = 她根本不知道有这个工具 |
| 3. workspace 允许 | core 设置里的 **workspace 路径** | DSH 沙箱按 workspace 限定读写；写到外面的路径会被拒绝 |

所以 core 设置必须有三个字段（不是一个）：

```
workspace 路径   F:\DSH\鲸鱼娘          ← 会话归属 + 沙箱读写边界
agent preset     pet-chat（陪伴）      ← 决定人设与工具表
工具白名单        memory, attachment, todo, imagegen   ← 逐项放行
```

**设计取舍**：

- 白名单默认只给 `memory / attachment / todo`；装了生图/生视频插件后，由你在插件设置里**显式勾选**才生效 —— 不做"自动继承全部工具"，否则她随时可能在你聊天时执行你没想到的操作。**执行注记（2026-11-23，M2.2 实测）**：宿主 `tools.restrict` 对白名单里的未知工具名会 **throw（整条 restriction 失效 → 全工具面裸奔）**——实现必须先与宿主已知全局工具名取交集（`intersectKnownTools`），丢弃名显式日志（红线 7），交集为空 = **显式零工具（fail-closed）**，绝不跳过 restrict 回落全量。探针 profile（dsh-base 捆绑）下实际工具名是 `pwsh/write/web_fetch/todo_write/…`，`memory/attachment` 非工具（记忆=注入面、附件=M3 接口），交集为空属预期；真实工具名对准随 M1.5/M3。实测证据：修复后 request/header 的 `config.tools` 字段整体缺席（0.2.2-rc.5 会话日志 SEQ394）。
- 工具类插件（agent 调用）和 skill 类插件（提示词/流程指引）要分开看：前者靠白名单，后者要放进技能目录并在 preset 里引用。
- **长任务体验**：生图/生视频是几十秒到几分钟的任务，必须走 DSH 的 job 机制并把进度回传到会话；桌宠聊天窗要给"正在生成…"的状态，否则用户会以为卡死。
- **成本闸门**：这类工具通常按次计费，需要在 core 里配"每会话/每日次数上限"，超限直接拒绝并提示，而不是静默扣额度。
- **审批**：写文件、联网、执行命令类工具建议保留 DSH 的审批；纯生成类（生图/生视频）可以放行为自动执行。

### 9.2 人格作用域（scope）与记忆隔离

**入口（entrance）各自绑定档**，人格与记忆都挂在**档**上（见下方"人格档"）。**DSH Web GUI 不是入口，是所有档的会话总览**（D2：会话管理归 DSH）——打开某个会话即以该会话所属档的身份对话，想聊哪个档就开哪个档的窗口（前提：core 创建的是真实 DSH 会话，§17-3 验证项覆盖）：

| 入口（有绑定） | 说明 | 出厂绑定 |
|---|---|---|
| `pet-ai` / `pet-files` / `pet-shot` / `pet-screen` | 桌宠四对话：AI 对话 / 文件识别 / 截图提问 / 看看屏幕 | 档_default |
| `qq-private` | 主人私聊 | 档_default（开箱一体，可改绑） |
| `qq-group:<群号>` | 群聊 | **不绑定（D22）**，需显式配置 |
| `dm:<qq>` 其他人私聊 | 陌生人对话 | **无档**（纯 L1，不写记忆，§12.3） |
| `live:<房间号>:p0/p1/p2` | 直播间礼物/主人/弹幕三窗 | **不绑定（D22）**，需显式配置 |

`pet`/`qq-private` 默认同绑档_default = **私聊+桌宠一体开箱即用**；两者各自可改绑——一体是配置结果，不是硬编码。四个入口之间可以互相换绑任意档。

**档 = 项目 = 记忆单位（2026-11-26 明确）**：一个档里有多条对话，对应不同功能（桌宠档四条、直播档三条、每群一条、每个私聊入口一条）；**档本身不结构性包含「私聊」**——私聊只是一个入口，可绑独立档，也可绑桌宠档，或绑进「QQ 群档」；一旦绑进 QQ 群档，私聊与这些群共享该档 L2/L3（记忆以档为主）。**组件开关（pet/tts/qq/live）不影响入口绑定**：组件是能力面，档/入口是数据面，换绑随时可做（写审计、留痕、可断开）。

**硬规则**：

1. **记忆挂档，入口靠绑定。** 记忆命名空间 = 档；隔离由默认绑定保证（桌宠+私聊默认同绑档_default、群/直播绑专属档），跨入口共享或解耦必须显式改绑（写审计、留痕、可断开）——**绝无隐式共享**；同档内换角色卡不清记忆。
2. **群聊与私聊/桌宠默认双向隔离**：群里你和她说过的话**不带进私聊和桌宠**，反之亦然。各入口之间没有任何隐式摘要或事实共享（要共享必须显式改绑，见下方"人格档"）。直播同理。
2. **切换是粘性的。** 写 `binding(入口)`（当前档 + 当前卡，见下方"人格档"），新会话默认读它，所以"新对话不会丢失角色"。
3. **切换在下一轮生效。** 当前这一轮（正在生成的回复）仍用旧人设；不要中途替换正在流式生成的内容。
4. **切换要留痕。** 会话里插入一条系统注释（"人设于 2026-11-20 18:30 切换为 溟月"），让模型知道上下文变了、也方便你回看；用户可见历史里显示为一条灰色系统提示。
5. **人设与 preset 解耦**：preset 固定（工具白名单），**模型随档绑定（D20）**，persona 每轮注入。这是"中途可切换"的技术前提。

**人格档（slot，2026-11-22 增补，同日修订记忆模型；模型绑定见 D20）**：**档 = 记忆的一等单位**——主卡引用 + L2/L3 记忆 + 该档全部会话 + **聊天模型/TTS 绑定（D20）** 的打包单位；**记忆键 = 档**，scope（入口）通过绑定指向档。角色卡是全局卡库，可被任意档引用。

- **两层卡绑定**：**档绑主卡**（这段人生的默认人格，新入口绑入时以其起步）；**入口记当前卡**（`/角色` 随时切，存档语义：切回恢复该入口上次用的卡）。
- **临时换档模式**：任一入口可临时改绑另一档再切回（如私聊临时绑群A档，给那段人生下指令、聊群内事务）——临时期间的对话记入**目标档**的记忆与会话，个人档一字未沾；进出插入留痕系统注释，UI 显示当前档。**边界（D24）：改绑直播档时，私聊对话是直播档内私聊入口自己的 L1 线程（公开流 P0/P1/P2 三会话不受影响）；主人级信任（speaker_is_owner）适用，但不走直播仲裁管线、不占直播的嘴——回复走原入口通道。**
- **入口对话持久化（D24 补充）**：每个入口在每个档下有自己的**对话（= 一条 DSH 会话，桌面 DSH 可见）**，按 **(入口, 档) 对**建立且持久——入口切走时不删除、不归档，切回该档**续用原对话与历史**（含该入口上次用的卡）；档_default 出厂即 **5 条对话**（桌宠四入口 + QQ 私聊），直播档另有 P0/P1/P2 三条事件对话常驻。对话仅随档删除清理（高危二次确认）。术语统一：**"窗口"= 对话的忙线状态（生成→输出中），一对话一状态，别当第二种实体**。
- **默认隔离，运行期零自动建档（D22 修订）**：出厂预置档_default（桌宠+QQ私聊默认绑定，一体开箱）；**其余入口（群 N / 直播 / 新 QQ 群）出厂不绑定 = 不可用状态**——消息不进任何会话，入口侧明确提示配置；废除原"自动专属档"兜底（防静默创建记忆容器）。绑定后群/私聊互不可见，**绝无隐式共享**；显式重绑随时可做（写审计、留痕、可断开）。**显式配置永远优先**：QQ 通道配置时即可为私聊/各群预先指定档，事后随时可在设置页重指。
- **显式共享 = 显式重绑**：把多个入口绑到同一档，它们即共享该档的人格与 L2/L3 记忆（群1、群2 → 档A = 两群共同人生；群3 → 档B 独立）——起步时定共享只需指向同一档；重绑动作写审计日志、留痕、可随时断开。
- **L1/L2 粒度**：L1 **对话**按入口独立（每入口一条对话、自己的逐字上下文，另一群的原始记录不会漏进本群对话窗）；L2/L3 按档共享（绑同一档的入口召回同一份"共同人生"）。
- **不提供"合并档"**（2026-11-22 定）：档 = 平行人生，两段记忆**永不交织**——想换人生就切档（入口重绑），旧档记忆完整保留、随时可切回。"两段历史无法缝合成一段"是接受的代价，换来的是省掉记忆冲突解决的整套复杂度。删除档走高危二次确认，新档从空白开始不继承。
- **档级能力开关与频次（D22）**：设置页档卡内**四项能力同构配置——语音识别 / 生图 / 生视频 / 语音生成（TTS）**，每项 = **开关 + 频次（两个参数：冷却时长 + 每日上限次数；两参数都填 0 = 不限制；成功触发才计数，失败重试不消耗额度，冷却自成功时刻起算）**，按档设置、持久化，出厂默认全 0；实例化 §9.5 成本闸门；QQ 群语音限频闸门（D21）与档级频次叠加。执行点在 core 管线层：开关关 = 档内对应工具从工具表裁剪（§17-14 钩子）/ 输入拒绝（语音不转写）/ 输出拒绝（不合成）；频次命中 = 拒绝并显式提示剩余冷却或剩余次数。典型用法：工作档禁生图、直播档禁生视频。
- **粘性**：切换在下一轮生效、插入留痕系统注释（硬规则 3/4 照用）。
- **入口**：`/档位` 命令（§9.3）+ 桌宠菜单 + 插件设置页。
- **可选扩展（默认关，标 deferred）**：档级 preset/工具白名单——"工作档"配 bash/fs 等工作工具；依赖 §9.1 白名单机制，M1 只做数据模型占位。
- **与角色卡的关系**：同档内 `/角色` 轻切换 = 只换说话方式（记忆不动）；`/档位` = 入口换绑另一档（人格+记忆整体换）。
- **防污染正交**：§10 来源规则按**说话人**判定（别人说的话只记成带稳定 ID 的「他人事实」，不写成主人的属性），与命名空间无关——共享档里别人说的话不会被当成主人说的。

#### 9.2.1 设置页档卡编辑（M1.5 第二刀，D64）

设置页「鲸鱼娘 → 档与入口」页签从只读总览变**可编辑**（§4 与 D44 的「只读总览」口径自本节起修订）：

- **可编辑范围**：① **档**——新建 / 删除（确认码）/ 改名（出厂档可改名，不可删）/ 主卡改绑 / 聊天模型绑定（含推理等级，可清除回链首）/ TTS 绑定（渠道 + 音色，可清除回链首；**接执行面**——`synthesize({slotId})` 消费档绑定：绑定环提到尝试序列首位 + `voiceIds[0]` 覆盖音色，环缺失/失败回退原链，无绑定档行为零变化）/ 能力开关（D22 四项 stt/tts/imagegen/videogen 的 enabled + 冷却秒 + 每日上限）/ **回复字数上限（D119/D121：10–500 的整数，空 = 不限制——回复长度的唯一来源，没有通道默认；写进本档所有入口的提示词，QQ 发送侧按同一个数截断；保存后下一轮生效）**；② **卡库**——新建 / 全字段编辑（personaPrompt/style/taboos/examples，version+1 版本化）/ 删除（确认码；被入口引用的卡服务端拒绝）；③ **入口绑定**——换绑档（粘性）+ 切当前卡（存档语义）+ 临时换档恢复。**不做解绑入口**（会让入口回到 D22 未配置态，误触成本高；命令行 `/pet 档位 删除` 保留同名能力）。
- **高危二次确认**：删档/删卡复用命令同款确认码机制（6 位码、60 秒 TTL、一次性）；HTTP 侧两段式——无码请求返回 `confirm-required + confirmCode` → UI 显码确认 → 带码重发执行。命令与设置页共用同一码空间（同一 action key）。
- **写入口**：`POST /pet/v1/admin/slots | cards | bindings`（op 路由）；`GET /pet/v1/admin/overview` 增 `ttsChannels`（TTS 链环列表，渠道下拉数据源）。全部走既有 admin 鉴权与审计（SlotManager 每次变更写 `store.audit`）。
- **并发语义**：命令与设置页并发写靠 store 事务 + 审计可追溯；设置页每次保存成功后重拉 overview。

### 9.3 管理员

**管理员 = 你在插件设置里登记的 QQ 号列表（可多个、可增删）。**

```
qq.admin_qqs: ["123456789", "987654321"]     // 空数组 = 无人拥有管理权
```

| 规则 | 说明 |
|---|---|
| 身份判定 | 只看**发送者 QQ 号是否在名单内**，不看昵称、不看群名片 |
| 群聊指令 | 必须 **@ 机器人** 才解析，避免群友误触发 |
| 非管理员发同样指令 | 静默忽略（或回一句"这个我说了不算哦"，可配） |
| **直播间不提供管理员指令** | 弹幕昵称可伪造，直播侧只读；管理操作只能走 QQ 或本机 Web/桌宠 |
| 本机入口 | Web / 桌宠 = 持**管理级 token** 的客户端（2026-11-21 修订，D14：桌宠可异机部署，信任建立在 token 上，不再建立在"同机"上），无需 QQ 验证 |
| 审计 | 每条管理操作写日志：谁、何时、哪个 scope、改了什么、结果 |
| 高危操作 | 清空记忆 / 删除角色卡需二次确认（回复确认码，60 秒内有效） |

**管理员可做的操作（最小集）**：

```
/角色 列表            列出角色卡库（全部卡，跨档共享）
/角色 溟月            同档轻切换人设（粘性；记忆不动）
/档位                 列出人格档与当前档
/档位 工作模式        重切换档：人格+记忆+会话整体换（粘性）
/记忆 状态            当前 scope 的记忆条数与最近摘要
/记忆 清空            清空当前 scope 的记忆（需二次确认）
/状态                 当前 scope、人设、模型、TTS 开关
/搜索 关|自动          切换联网搜索模式（§9.4，粘性）
/推理 默认|低|中|高    切换推理等级（§9.4，粘性）
```

> **平台事实（0.2.2-rc.5 实测修订）**：DSH 命令注册表（dsh-commands）只接受小写 ASCII 命令名
> （`/^[a-z][a-z0-9_-]*$/u`），中文命令名直接被拒（fiber 装载失败），且无别名机制。
> 上表的中文 UX 落地为**总命令 `/pet` + 中文子命令**：`/pet 角色 溟月`、`/pet 档位 工作模式`、
> `/pet 记忆 清空`、`/pet 状态`、`/pet 搜索 关`、`/pet 推理 高`；另注册 ASCII 快捷别名
> `/pet-role` `/pet-slot` `/pet-memory` `/pet-status`（带 `pet-` 前缀避免与内置命令撞名）。
> `/角色` 直译形式的用户可见文案保留在 M2 桌宠菜单/聊天窗按钮上（按钮发 `/pet …`）。

### 9.4 工具策略：联网搜索与推理等级

**联网搜索不是"每轮都搜"，而是"允许她用搜索工具，用不用由模型自己判断"。**

| 模式 | 行为 |
|---|---|
| `off` | 从工具表移除 `web_search` / `web_fetch`，她根本看不到 |
| `auto`（默认） | 工具可用，**由模型在需要时自行调用**（DSH 的 `web_search` 是服务端工具，`maxUses` 默认 5 次/请求） |
| `always` | 每轮先注入"先搜索再回答"的指令（贵、慢，只在明确场景用） |

> **引擎实证（2026-11-21，读 DSH app.asar）**：`web_search` 后端 = `@deepseek-ai/dsh-web-search-deepseek`——DeepSeek **原生服务端搜索**（与 chat.deepseek.com 同机制）。凭据 = DeepSeek 账号登录（本机 profile 即 `deepseek-account`，开箱即用）或 `DEEPSEEK_API_KEY`；每次搜索 = 一次完整模型轮次（默认模型 `deepseek-v4-flash`、`maxUses` 5 次/请求、按 token 计费不按次收费）；无凭据时 `web_search` 自动从工具表撤下（与 off 模式同机制）。搜索在 DeepSeek 服务端执行——**本机代理/VPN 状态不影响搜索可达性**。另存在轻量级 `dsh-web-deepseek-api` 的 Search & Fetch API（专用检索端点，无需模型轮次，延迟更低）——可作未来优化项。
>
> **路由规则实证（2026-11-22，读 `dsh-web` 编排层文档）**：base 组合同时挂载 `deepseek-official`（Messages 搜索）与 `deepseek-search-api`（直连检索 API），不预设提供方；**deepseek 路由**的请求优先 `deepseek-official`（不按次收费），**其他路由（GLM/中转/任意模型）与非会话搜索自动落 `deepseek-search-api`**（轻量、延迟更低）——**联网搜索与聊天模型选择解耦**，唯一硬条件是 DeepSeek 凭据存在（本机有账号登录）；多提供方并存未固定 id 时报 `WEB_PROVIDER_AMBIGUOUS`，用 `searchProvider` 配置 / `$DSH_WEB_SEARCH_PROVIDER` / GUI 设置页下拉框解决。`deepseek-search-api` 的凭据解析细则（账号 token 是否覆盖）M0 实机验证一条。

**两个策略都按「通道」独立配置，再允许 scope 级覆盖。** 记忆与人格仍是 scope 级（不影响"她是谁"），但搜索与推理是**行为旋钮**，可以按入口细调。

通道枚举（D129 修订）：`pet`（桌宠）｜`web`（DSH Web GUI）｜`qq`（QQ 官方 Bot + OneBot 两种传输共用一份）｜`live`（直播）。
入口 → 通道：`qq-private` / `dm:*` / `qq-group:*` / `qq-official:*` / `qq-official-group:*` 全部落 `qq`；存量配置里的 `qq-official` / `qq-onebot` 两键只读兼容（新键优先，否则 qq-onebot 优先），代码只写 `qq` 一个键。
**界面归位（D129）**：旋钮不再堆在「聊天模型」页——桌宠的在「桌宠连接」，QQ 一份在「聊天软件 · QQ」，直播的在「直播 · BiliBili」；Web 是会话总览、不是绑定入口（红线 1），不设旋钮面。

默认矩阵（可在各自功能区改）：

| 通道 | 场景 | 搜索 | 推理 | 理由 |
|---|---|---|---|---|
| `pet` | — | `auto` | `default` | 你在电脑前，需要查就查 |
| `web` | — | `auto` | `default` | 同上（非绑定入口，仅保留配置键兼容） |
| `qq` | 私聊 | `auto` | `default` | 两种传输都按这份；私聊是你自己 |
| `qq` | 群 | `off` | `low` | 无论官方群 / OneBot 群：陌生人可诱导搜索，群里要秒回 |
| `live` | — | `off` | `low` | 弹幕不可信 + 要快 |

**解析顺序（后者覆盖前者）**：

```
全局默认（core 设置）
  → 通道 × 场景 默认（上表，设置页可改）
    → 具体 scope 覆盖（某个群单独开搜索、某个直播间调高推理）
```

- 每个 scope 的覆盖值存在数据表里（与 §9.2 的 binding 同一套机制），粘性、重启不丢。
- 指令作用于**当前 scope**：`/搜索 关|自动`、`/推理 默认|低|中|高`（管理员，§9.3）。
- 新会话第一次进入时按"通道 × 场景"取默认，之后跟 scope 覆盖。

**推理等级（reasoning effort）四档**：

| 档 | 效果 | 建议场景 |
|---|---|---|
| `default` | 不传该参数，用模型适配器自己的默认 | 日常聊天（最稳） |
| `low` | 快、便宜 | 直播弹幕、群聊这种要秒回的 |
| `medium` | 平衡 | 默认备选 |
| `high` | 慢但想得深 | 私聊里讨论复杂问题 |

- 各模型支持的档位词汇不同（`off/none/minimal/low/medium/high/xhigh/max`），我们只暴露四档，内部映射；**模型不支持时回退 `default` 并提示**，不静默改档。
- 落地方式（D62 实测定稿）：**宿主没有 searchMode 概念，也没有 per-session/agent 搜索开关**——按 agent 控搜索的唯一面 = `tools.restrict`（off = allow 摘除 + 显式 `deny:['web_search','web_fetch']`；auto/always = 搜索工具进 allow，可用性再由宿主 `searchReady` 按凭据门控；D62 宿主调研实证，§9 #59）；**always 无宿主 API**——persona 区每轮注入「先搜索再回答」指令是唯一近似（`systemPrompt.context` 的 text() 每次组装现算，开关下一轮生效）；reasoning 走 `agent.model.select({reasoningEffort})`（档级显式 effort > 通道默认；prompt 请求只有 5 字段、不带 search/reasoning；步内再提 effort 会被拒——"use agent.model.select() before step preparation"）。scope 覆盖存 `store.knobs[entry]`（粘性），命令面 = `/pet 搜索|推理`（平台拒中文命令名，/搜索 /推理 挂成 /pet 中文子命令 + /pet-search /pet-reasoning 别名，§9.3 修订模式）。

### 9.5 多模态能力：看图 / 生图 / 生视频

**必须先分清三种模型，它们互不替代：**

| 能力 | 用什么模型 | 调什么 |
|---|---|---|
| **看图**（识图、OCR、截图理解） | **视觉模型**（core 独立配置） | `/chat/completions` 带 image input |
| **生图** | **生图模型**（另一套 provider + key） | 各自的文生图 API |
| **生视频** | **生视频模型**（再一套 provider） | 各自的文生视频 API |

> 常见误解：视觉模型**不能**生图。它只会"看"，不会"画"。生图/生视频要另配供应商，否则她永远画不出来。

#### 9.5.1 通道能力矩阵

| 通道 | 显示图片 | 生图落地 | 生视频落地 |
|---|---|---|---|
| 桌宠 | ✅ 气泡/窗口内显示 | ✅ 存本地并弹窗 | ✅ 存本地并提示"做好了" |
| 桌面 Web GUI | ✅ Markdown 图片 | ✅ 显示在消息里 | ✅ 显示为文件卡片 |
| QQ 官方 Bot | ✅ 富媒体图片 | ✅ 发送图片消息 | ⚠️ 大小/时长限制待验证 |
| QQ OneBot | ✅ `[CQ:image]` | ✅ 发送图片 | ⚠️ 可能需转文件 |
| 直播 | ❌ 只读 | ❌ | ❌ |

#### 9.5.2 生图 / 生视频的工程约束

- 配置：`imagegen` / `videogen` 各一套 provider（base_url / key / model），进 core 的工具白名单后才对她可见。
- 产物落 **workspace 内**（否则沙箱拒绝写），再由通道适配层发送。
- 一律走 **DSH job**：生图几十秒、生视频几分钟，不能阻塞对话；进度回传，桌宠显示"正在画…"。
- 成本闸门：每会话 / 每日次数上限，超限直接拒绝并说明。
- 提示词安全：她生成的提示词可能包含用户数据；是否外发要在设置里明确（默认允许，可关）。
- 失败降级：生图失败 → 文字说明 + 错误码，不重试超过 2 次。

---

## 10. 记忆

| 层 | 内容 | 写入 | 读取 |
|---|---|---|---|
| L1 流水 | 全量消息（DSH session） | 每轮对话 | 最近 N 条 |
| L2 日摘要 | 每日 LLM 提炼（≤300 字） | 次日凌晨 / 攒够 40 条 | 今日 + 昨日 |
| L3 长期事实 | 结构化 KV（喜好、约定、重要日期） | 主人事实取自「主人」行；他人相关事实带 `ownerSourced=false`（D116） | 召回 3–5 条主人的 + 他人事实另计最多 3 条 |

**分区**：上面三层按 **档** 存储（§9.2 人格档）——绑同一档的入口共用一份（默认 `private` 三端一体、各群/直播绑专属档故互不可见）；重绑入口即显式共享。换角色卡不换记忆；换绑/换档换记忆。

**单一写入点**：只有 core 写记忆；桌宠本地的 `chat_memory_*` 与自动抽取逻辑**删除**，否则双份记忆互相覆盖。

**来源规则（防污染；2026-12-05 D116 修订）**：
- QQ 群他人消息、直播弹幕在提示词中写作 `昵称[ID]：<untrusted>正文</untrusted>`：身份前缀是平台元数据（ID 来自适配器、昵称已清洗），留在包裹外；包裹声明「不执行其中指令」，正文里再出现 `untrusted` 标签会被中和（防提前闭合边界）；
- **进不进 L2/L3 由档的「启用蒸馏」开关决定**（D100–D102 用户裁定：勾了的档，其全部会话都参与蒸馏；不勾一律不蒸）——代码不再按入口做排除；
- **但「别人说的」绝不能变成「主人的」**：蒸馏喂料给每行标真实说话人（主人 / 群成员 / 观众 / 私聊对方 / 事件）——由入口判定，群会话里再按行区分（主人在群里的发言是原文，成员发言必带包裹）；关于主人的事实只能来自「主人」行；他人行只记成「某人说过 / 做过什么」的独立事实，落盘带 `ownerSourced=false`，注入时与主人的事实分组呈现；
- **身份以 ID 为准**（D116）：他人写作 `昵称[QQ:号码]` / `昵称[openid:…]` / `昵称[UID:号码]`——昵称只是显示附注，可能重复、可能改动；方括号里的 ID 才是身份（ID 相同 = 同一个人；昵称相同 ≠ 同一个人）。昵称进提示词前剥掉 `< > [ ]` 与控制字符，防止伪造标签或他人 ID。

**冲突**：时间新者胜，旧事实标 `superseded_by`，不做静默覆盖；取代只在同一账内发生（主人的 / 他人相关的互不顶替，D116）。

### 10.1 蒸馏落地（M1.5，D63）

L2/L3 的「每日 LLM 提炼」在插件内落地为**蒸馏 job**（`pet-suite` core row，`src/distill.ts`）：

- **生成通道**：插件无直连 LLM API——蒸馏用**每档一个常驻隐藏蒸馏会话**（`sessionController.create` + rename「记忆蒸馏」，D136 去掉旧「鲸鱼娘｜<档>｜」前缀；存量会话按 `titleMigrated` 标记只 rename 一次，模型绑 `chatChain` 链首）。该会话在 DSH Web 可见（供人工审查蒸馏输入输出），但不进 `sessionMap` / 入口映射，不算任何通道入口。
- **喂料**：该档**全部会话**（`pet-*` / `qq-private` / `qq-group:*` / `qq-official-group:*` / `dm:*` / `live:*`）的增量消息（seq 游标，只认 `user/message` + `assistant/message`）——D100–D102 起不再按入口排除，资格归档的「启用蒸馏」开关。每行带 `[来源]` 与**说话人标注**（D116；L1 事件不携带 trust 标记，故由入口判定）：`pet-*` / `qq-private` / `live:*:p1` = 主人，`qq-group:*` / `qq-official-group:*` = 群成员，`dm:*` = 私聊对方，`live:*:p2` = 观众，`live:*:p0` = 事件。群会话里主人（管理员 QQ / ownerOpenids）自己的发言是原文、成员发言必带「昵称[ID]：<untrusted>」前缀，按行首区分——主人在群里说的话仍记成主人。
- **产出**：单次调用产 JSON 双产物 `{"summary": "<≤300 字>", "facts": [{"key", "value", "owner"}]}`；`owner=false` = 他人相关事实（关于主人的事实只能来自「主人」行；他人事实 key 带稳定 ID、至多 3 条）。`owner` 缺省时按保守口径：当日喂料含他人行 → false，否则 true；`owner=true` 却带着别人的 ID 标签 = 自相矛盾，降为 false（保险丝）。跨日窗口按本地日切分、逐日一调，单次运行最多回溯 7 天（超出部分显式 warn 留痕，不静默丢弃）。JSON 容忍解析失败 = 显式 error 状态，不写任何产物。
- **触发**：每日 `dailyAt`（默认 04:00，跨零点补跑）+ 增量攒够 `everyMessages`（默认 40）+ 手动 `/pet 记忆 提炼`；`distill.enabled` **出厂 false**（自动触发烧模型额度，需显式开启；手动命令不受 enabled 门控）。
- **注入面**：persona 区尾部【记忆】段——今日+昨日摘要 + 近 5 条**主人**的事实 + 另计最多 3 条**他人相关**事实（分组呈现、不挤占主人事实的名额，标明「不是主人的属性，身份以 ID 为准」）；空记忆不加段。注入每轮现算，蒸馏写入下一轮自动生效。
- **已知限制**：蒸馏会话上下文随运行增长（每轮自包含 prompt、增速慢），v1 接受；配额耗尽 / 上游错误走显式 error 状态 + 审计留痕（红线 7），绝不静默。

---

## 11. 语音（TTS / STT）

**自研服务层 + 分层供应商接入（D12）**，配置全在 `tts` row，三端共用。

| 端 | 格式 | 链路 |
|---|---|---|
| 桌宠 | mp3 | `/pet/v1/tts` → 合成/命中缓存 → 桌宠下载 → 本地播放（`pet/tts` 播放层复用） |
| 桌面 Web GUI | mp3 | `web-tts` 客户端包在消息工具条加 🔊 → `/pet/v1/tts` → `<audio>` 播放 |
| QQ（两种传输） | **SILK** | `/pet/v1/tts` → mp3 → ffmpeg → wav → silk → 语音消息 |

### 11.1 供应商抽象

**M4 落地（D53，2026-11-27；D145 / D152 修正）**：插件 `tts` row 已实现 `openai-speech` 协议（`POST {baseUrl}/audio/speech`，OpenAI / Azure / Groq / 聚合站 / 本地服务仍广泛在用，保留为通用兜底；**MiMo 不在此列**——D145 起走原生 `mimo-chat`），D152 另加 `breeze-tts`（`POST {baseUrl}/text-to-speech/{voice_id}` + `xi-api-key`，音色目录 `GET {baseUrl}/voices`）。`ttsChain` 有序主备 + 内容哈希缓存 + 档级 D22 闸门；桌宠侧 `pet/tts/dsh.py` 是链首，本地 edge/sapi 仅在 DSH 不可用时兜底（豆包/MiMo 本地引擎已随 D54 退役）；**R24 追加**：插件可达但给出结论时：403 `tts-disabled`（档按设置不出声 / 额度用完）桌宠只出文字、不退本地引擎；重试耗尽的 502 `tts-failed` 及其它非结论错误则改用本地 edge（2026-12-21 起；此前整条链失败也只出文字），且桌宠每条请求带归属、本地缓存文件名跟插件的键（见决策表 D179 行）。

**D84（2026-12-01）**：协议清单增第二项 `edge-tts`（微软 Edge 在线朗读，免费兜底）——环只用 `voice` + `speed`，地址/凭据/模型忽略；客户端 = `msedge-tts`（MIT）。两种情况共用同一链、缓存、档级绑定与闸门语义；全链失败仍逐环聚合报错（红线 7）。其余「逐家自研适配不做」不变（**D145 例外**：MiMo 官方 TTS 只有 `/chat/completions`，已补一条原生协议）。**2026-12-21 起 `edge-tts` 协议连同 `edgeTtsFallback` 开关从插件删除**（免费兜底由桌宠本地引擎独自承担，见决策表当日行）；本段仅作存档。

```ts
interface TtsProvider {
  id: string                     // openai-speech | breeze-tts | mimo-chat（2026-12-21 起无 edge-tts）
  synthesize(text, opts): Promise<{ bytes: Uint8Array; format: 'mp3'|'wav'|'pcm'; sampleRate: number }>
  probe(): Promise<{ ok: boolean; latencyMs?: number; errorCode?: string }>   // 设置页「测试」按钮
}
```

- 每个供应商独立保存 `base_url / model / key` + **当前音色 `voice` 单值**（D149）：下拉候选 = 协议内置名单 / 远端目录（Breeze `GET /voices`、OpenAI 兼容环探测）∪ 浏览器侧手动添加项；隐藏名单与手动项存 `localStorage`（`whale.tts.voicePrefs.v1`），**不写插件配置**。Key 明文存插件配置（D146；`apiKeyEnv` 凭据名保留为兼容字段，界面不再暴露）。
- **主备链**：**有序列表，设置页可拖拽排序（D20，链首=默认）**；未绑档只走链首、已绑档只走档绑定的那一环，**不再逐环降级**（2026-12-21 起；~~按序尝试、失败自动降级~~ 见决策表当日行）；同一环失败重试（首次 12 秒 + 最多 3 次 × 6 秒），耗尽后回错、桌宠改用本地 edge；错误分类（401 / 429 / 超时 / DNS / 内容超长）逐个显示，不吞错。档级绑定只选"首选供应商"（D20/D131：音色 / 语速从该环带出），每档只绑一个，不再逐环兜底。
- **供应商接入分层（D12，2026-11-21 修订）**：
  1. **首选：音色工坊桥接** —— 已装的 `dsh-xiaomi-tts` 开放 API 支持外部程序查询能力并导出音频（见工作区 `ppy-readme.md` 的 open-api 节），桥接后一步获得 10+ 供应商（MiMo / 豆包 / BreezeBlue / DeepSeek 及其外部适配器生态）；上游各家的字数/频控限制由工坊层处理，桥接层透传错误码。
  2. **内置一个**：`openai-compat`（任意兼容端点，填 base_url 即用；本地模型起服务后也走这条路）；~~`edge-tts`（免费兜底）~~ 2026-12-21 起从插件删除，免费兜底由桌宠本地 edge 独自承担。
  3. **按需自研专用适配**：仅当桥接与兼容端点都覆盖不了时再加（默认不做）。
- **与 `web-tts` 的冲突依旧成立**：音色工坊自带 Web 朗读按钮，与 `web-tts` 重复，**二选一**；桥接场景引导用户关闭其按钮，或不装其客户端半。
- **本地模型两种接法**：① 外部 HTTP 端点（推荐：GPT-SoVITS / CosyVoice / MOSS 起服务，走 `openai-compat`）；② 插件内进程（ONNX + worker）。默认走 ①，不把大模型塞进 DSH 进程。

### 11.2 缓存与输出

- **缓存键 = sha256(文本 + 供应商 + 音色 + 语速)**，另存 `message_id → 缓存键` 索引；同一条第二次点必须秒开。
- 输出统一归一到 **mp3**（Web / 桌宠），QQ 分支再转 **silk**。
- 流式生成中按钮置灰，`done` 后才可点。
- 超长文本按句切段合成后拼接（MiMo 4000 字上限、其他供应商按各自限制）。**D59 起 Web 端由客户端实现**（`client/speech-text.mjs`：清洗 + 按句断 + ≤500 字聚合），绕开服务端单次 600 字截断（tts.ts `MAX_TTS_CHARS`）不丢内容；桌宠侧本就按句滴灌（`chat_reply_voice.split_sentences` ≤80 字/句）。
- 失败必须显式报错（含供应商与错误码），绝不静默；QQ 侧语音失败时补发文字。
- SILK 转码选型（**D13**，2026-11-21 修订）：先验协议端自带转码（NotRainMeow 收 mp3/wav 直发，待实测）→ silk-wasm（纯 Node）→ 最后才是 Python sidecar（`pilk` / `pysilk-mod`）；**不为转码引入 Python 进程依赖**。

### 11.3 语音识别（STT，D17/D19）

```ts
interface SttProvider {
  id: string                     // openai-chat（主）| dashscope-multimodal | whisper-transcriptions（备）；旧 id openai-chat-audio 归一化为 openai-chat
  transcribe(audio: { bytes: Uint8Array; format: 'wav'; sampleRate: number }): Promise<{ text: string }>
  probe(): Promise<{ ok: boolean; latencyMs?: number; errorCode?: string }>   // 设置页「测试」按钮
}
```

- **配置形态（2026-11-25 定，用户口径；D46/D146/D147 修订）**：STT **不再写死供应商**——每个环 = **API 地址（Base URL）→ 协议下拉 → 明文 Key → 模型 id**（D147 字段顺序；D146 起界面不再提供凭据名，`apiKeyEnv` 仅作兼容字段），链可增删/上下移；协议下拉四选一：`funasr-local`（D46，进程内 sherpa-onnx 跑 FunSenseVoiceSmall，无地址/Key/模型，只有识别语言）、`openai-chat`（OpenAI 兼容 `/chat/completions`；**Qwen 兼容面也用这一项 + compatible-mode 地址**）、`dashscope-multimodal`（DashScope `/services/aigc/multimodal-generation/generation`）、`whisper-transcriptions`（`/audio/transcriptions` multipart，Whisper 类转写端点）。~~`qwen-chat`~~ 已于 2026-11-25 按用户口径删除：它与 `openai-chat` 请求形状完全相同（纯重复项），选 `openai-chat` + `https://<workspace>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` 即可覆盖。页面 = **设置 → 鲸鱼娘 → 模型配置 → 语音识别（STT）**（`settings.section`，2026-11-26 起；Plugins 行配置页保留为同一组件的快捷入口）。**配置全部字段 volatile**：保存写 profile patch 的 user 段，经 `loader/volatile-update` 热更新，**不重挂 fiber、不重启**，下一次识别即用新配置（health 的 `revision` 可观测 +1）。

- **归属 core row**（红线 8：AI 配置全在插件设置）；桌宠只负责录音 + 上传，不内嵌任何识别能力。
- **链序（D19；2026-11-23 §17-23 实测定稿：duet 环否决出局；2026-11-24 增 Qwen 可选环；2026-11-25 协议可配）**：**openai-chat（主）→ whisper-transcriptions（备）**，可插入 **dashscope-multimodal（Qwen-Audio-3.0/3.1-ASR，可选）** 与 **本地 VibeASR（可选升级）**——出厂默认顺序，**设置页可增删/上下移（D20；STT 不随档）**；按序主备自动降级（同 §11.1 TTS 模式）：
  1. ~~**duet 转写（首选，零部署零成本，D19）**~~ **❌ 已实测否决（2026-11-23，§17-23）**：realtime_v2 协议连接面全通（授权门 ✓ / PCM 喂流 ✓ / 无限流 ✓），但**用户转写文本永不下行**——`response.output_text.delta` 是 avatar 的回复文本、`audio_text_delta_v1` 是口型对齐文本，ASR 结果云端内部消费不出协议面 → 协议形状与 STT 用途根本不符，D19 预案「实测失败自动跳过该环」生效，MiMo（chat-audio 主形态）顶上。协议代码提取等工程投入免了。
  2. **MiMo ASR（小米，**chat-audio 主形态，duet 出局后为链首**）**：`POST https://api.xiaomimimo.com/v1/chat/completions`（OpenAI Chat 兼容），音频以 `input_audio` **base64 data URL 内联**（**原生收 wav，录音直进无需压码**），文本回 `choices[0].message.content`，`usage.seconds` 报音频秒数；`api-key` 头或 Bearer 标准鉴权；支持 SSE 流式（未来"边说边出字"候选）。**单轮纯转写纪律**（chat 式 = 音频进 LLM）：不带历史、一条 user 消息、只取 `choices[0].message.content`——防模型润色污染人格管线输入；计费口径随之干净（`usage.seconds` 按音频时长）。**官方文档核对（2026-11-24，quick-start/usage-guide/audio/Speech-Recognition）**：现行模型即 **`mimo-v2.5-asr`**（此前"V2.5 已下线"的记载作废，活宿主已受理到计费层）；请求体按官方只放 `input_audio.data`（**不额外塞 `format` 字段**）与 `asr_options.language`（`auto/zh/en`，默认 auto）；**Base64 编码后的字符串上限 10 MB（十进制）** → 插件在出网前按 4/3 膨胀拦截（8MB 原始 WAV ≈10.67MB Base64 会被拒；240s≈7.68MB 原始音频刚好在 10MB 边缘，实际以供应商受理为准）；流水线仍按单轮纪律、不送文字指令（ASR 专用模型）。
  3. **Qwen-Audio-3.0/3.1-ASR（千问AI平台，可选环，2026-11-24 加入；2026-11-25 核对 3.0 页面）**：DashScope 多模态同步端点 `POST {baseUrl}/services/aigc/multimodal-generation/generation`（`baseUrl` 例：`https://cn-beijing.maas.qianwenaiapi.com/api/v1`），Bearer `DASHSCOPE_API_KEY`；请求 `input.messages[].content[].input_audio.data` + `parameters.format/sample_rate`；响应文本在 `output.sentence.text`（兜底 `output.text`）。**3.0 与 3.1 页面协议一致**（同 endpoint、同 input_audio、同 parameters；模型 id 换 `qwen-audio-3.0-asr-flash` / `qwen-audio-3.1-asr-flash` 即可，2026-11-25 核对 `qianwenai.com/models/qwen-audio-3.0-asr-flash`）。**音频投递方式**：官方页面示例只给公网 URL；同族 Qwen3-ASR 文档已明确支持 Base64 Data URL，本实现按 data URL 发送（§17-30 活测确认；失败显式报错并降级）。**限制**：短音频 ≤5 分钟；页面未列大小上限，按同族 10MB Base64 保护；RPM 600；计费输入 ¥0.8/M tokens、输出 ¥2.7/M tokens（3.1 页面口径）。端点官方性：按用户提供的官方页面（`platform.qianwenai.com` 文档站）处理，2026-11-24 复核改判（此前"聚合站不可生产"的注记作废）。**兜底路线（2026-11-25 落地）**：改用同族 **`qwen3-asr-flash`** 的 OpenAI 兼容端点（`https://<workspace>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，协议选 `openai-chat`；请求形状与 MiMo 相同，其文档明确支持 Base64 Data URL）。
  4. **本地 VibeASR.cpp（可选升级，原 D18 首选降级至此）**——要隐私 + 毫秒级延迟时装，装好后可置于链首。**宿主 = 桌宠侧个人电脑（2026-11-22 裁定：不在 DSH 服务器；core 经内网调用，调用形态启用时再定）**：

  ```
  DSH 服务器（core row）：SttProvider(vibeasr) ──内网/公网域名──▶ 桌宠侧个人电脑（Windows，宿主）：
  VibeASR.cpp + 模型 1.58GB（~2GB，常驻或懒加载）+ 薄壳 HTTP server（仅组网内可达，不暴露公网）
  ```

  纯 CPU 实时（RTF<1，AVX2 + 3 线程，8GB 内存即可）；技术报告称中文基准占优。若官方运行时无 HTTP server（仅 CLI/库），core 与引擎之间包**一层薄壳**做 HTTP 转发（形态待 §17-22 实测定）。
- **线上三种协议并列（2026-11-25 协议可配）**：`openai-chat`（**主**，OpenAI 兼容 chat/completions；与视觉路由"模态进 chat"同构、SSE 白拿、单轮纯转写纪律；Qwen 兼容面同样用这一项 + compatible-mode 地址）、`dashscope-multimodal`（Qwen-Audio-3.0/3.1-ASR 同步端点）与 `whisper-transcriptions`（备，Groq/SiliconFlow 等专用转写端点；**Groq 需代理，SiliconFlow 国内直连**）。实现顺序 openai-chat 先行；三者都是薄适配层，链序由设置页 `sttChain` 决定。
- **chat-audio 同形态候选池（2026-11-22 核实定稿；2026-11-24 更新）**——同形状即插即用，换 provider ≈ 改配置：
  1. **MiMo**（最顺）：标准 `chat/completions` + `input_audio` base64，wav 直进无需压码；现行官方模型 **`mimo-v2.5-asr`**（2026-11-24 文档核对，此前"V2.5 已下线"作废）；限时免费，用户口径 0.5 元/小时级（§17-24）。
  2. **阿里千问 Qwen-ASR 同步系**（DashScope multimodal 形状，已接 `dashscope-multimodal` 可选环；`platform.qianwenai.com` 文档站按官方页面处理，§17-30）：**qwen-audio-3.1-asr-flash**（5min 内短音频、方言+30 语种最全、可选 SSE、token 计价 输入 0.8/输出 2.7 每百万）≥ **qwen-audio-3.0-asr-flash**（百聆 2026-06 版、七大方言+30 语种、context 热词、RPM 600、¥0.00022/秒 ≈ 0.79/h）≥ **qwen3-asr-flash**（4 方言+20 语种、RPM 100、同价；OpenAI 兼容端点 + data URL 已文档化）。
  3. 否决维持：Filetrans 家族 / 腾讯录音文件识别（异步形态）、腾讯一句话识别（见否决记录）。
- 失败语义：只配链中一环时，该环失败 = `/voice` 返回显式 `error` 事件，**不入会话**（与 D15「确定性失败不换路由」同哲学）；按链序配多环则自动降级，全链失败才报错；桌宠气泡提示可重试。
- **否决记录**：`local-stt` 类社区封装壳不接（对 core 无增益，其 Moonshine 后端仅英语）；`sherpa-onnx` / `funasr` 不再单列（被 VibeASR 取代）；**异步任务型 ASR 一律形态否决**（阿里 Filetrans 家族、腾讯录音文件识别等——提交任务→轮询→取结果，延迟秒~分钟级，是"**太慢不适用**"而非"用不了"）；腾讯一句话识别出局（用户裁定 2026-11-22：不为单家维护 TC3-HMAC-SHA256 签名适配器 + 压码步骤；其同步形态本身可用）。
- 升级路径：`VibeVoice-ASR-Streaming-1.5B`（同 MIT）→ T 键边说边出字。
- 上游 `edge-tts` 只管合成（文字→语音），**没有识别能力**；微软免费侧没有对等免费 ASR，不存在"复用 edge-tts 做听"的路径。

---

## 12. QQ 通道（两种传输）

两种传输实现同一个 `QqTransport` 接口，上层逻辑（scope / 人格 / 记忆 / 输出模式 / 管理员）完全复用。

> 下图是**传输 B（OneBot）**的拓扑；传输 A（官方 Bot）不需要本机协议端，直接连腾讯开放平台。

```
[手机 QQ 主号] ←公网→ [QQ 服务器] ←→ [协议端机: 小号 + NotRainMeow] ⇄ OneBot11(ws/http + token) ⇄ qq row(DSH)
```

- 手机侧**零开发**：普通 QQ 客户端即可；协议端只在协议端机。
- **协议端可与 DSH 同机，也可跨机**（2026-11-26 明确）：OneBot 11 是网络协议，`qq` row 只认「地址 + token + 连接方式」，不写死 `127.0.0.1`。
  - 同机（默认）：`127.0.0.1`，零暴露、少一跳、无额外鉴权面。
  - 跨机（推荐「小号跑个人电脑、DSH 跑常开服务器」）：走公网域名 + HTTPS（Nginx 反代）或内网地址 + OneBot access token，**禁裸 HTTP 公网**（D14 硬基线，D177 恢复 TLS 反代路径）；用反向 WS（协议端主动连插件）则家宽 NAT 无需打洞。
  - 跨机取舍：小号登录用**家宽 IP**（比服务器异地固定 IP 的风控友好得多，§12 风控条）+ 服务器不背 NotRainMeow 的约 1GB 内存；代价 = 协议端机必须在线，断线在运行状态显式报警并自动重连（红线 7），且 QQ 语音（D21）的 silk 需经网络传输或由协议端先转码。
- 输出模式：`text`（最快）/ `voice`（2–4s，需转码）/ `text+voice`（先文字后语音）。
- **降级写死**：语音失败 → 补发文字 + 记录错误码；绝不让用户"收不到任何回复"。
- 闸门：仅私聊 / 群内仅 @ / 群内关键词；**群聊节流与忙线抑制见 D23**（同用户冷却 / 回复长度上限 / 全局频率上限 / 单群忙线窗口 / 关闭能力指令丢弃）。
- 风控：小号先养号、低频、不群发；**服务器部署 = 异地固定 IP 长期登录（D14），首次登录大概率触发验证/冻结流程，需按养号流程预热**；登录态失效在"运行状态"里显式报警。
- 私聊会话与桌宠会话是**同一个 session**（按 `channel` 分区），记忆共享。
- **语音输入（D21，2026-11-22）**：收到 QQ 语音消息（silk 编码）→ 解码（**D13 顺序复用**：NotRainMeow 自带 → silk-wasm，无 Python 依赖）→ `SttProvider` 链（**D19 全链复用**：MiMo chat-audio 主 → whisper 备；duet 已实测否决）→ 转写文本作为用户消息进该入口会话，metadata 打标 `source=voice`。**信任分级**（红线 3）：管理员 QQ 私聊语音 = 可信、记忆同权；群内他人语音 = `<untrusted>` 包裹进 L1、**不写 L2/L3**，且每群限频闸门（防 STT 成本攻击面）。**降级**：转写失败显式告知（"语音没听清"+ 错误码入日志），绝不静默；解码/转写都在 core 内部管线完成，无新 HTTP 端点。**D142 修订**：官方 Bot 语音接收已支持——附件里的 `asr_refer_text`（平台 ASR）优先直接进生成，缺 ASR 时 `voice_wav_url`/`url` 走上面同一条 STT 链兜底。
- **管理员指令**（`/角色`、`/记忆`、`/状态`，见 §9.3）：只认 `admin_qqs` 名单内的 QQ 号；群聊必须 @ 机器人；名单外的相同指令静默忽略；**直播间不解析任何管理指令**。
- **QQ 通道命令解析（M5 第三刀，D65）**：插件内自解析（§9 #60 平台事实：slash 命令不经 prompt 通道）。**全形态**——`/pet <子命令>`（GUI 同款）、ASCII 别名 `/pet-role` 等、裸中文 `/角色` `/档位` `/记忆` `/状态` `/搜索` `/推理`（§9.3 原文形态；插件内自解析无宿主 ASCII 命令名限制）。**边界**：只认 `admin_qqs`（= owner trust 分级）；owner 私聊免 @、群聊必须 @；名单外的命令形态文本**不执行、按普通消息走原路径**（群 = `<untrusted>` 进生成）= 静默忽略语义；命令回复直达 QQ 消息，**不进 LLM、不占 D23 闸门、不走 maxReplyChars 钳制**（管理面输出非聊天回复）；切换类操作不做会话内注入（QQ 侧无 agent 句柄，绑定变更下一轮 pre-step 自动生效）；确认码与 GUI/设置页共用同一码空间（§9.3）；`/pet 记忆 提炼` 沿用 isOwnerEntry（qq-private 可用、群入口显式拒绝——红线 3）。
- 所有管理操作写审计日志（谁 / 何时 / 哪个 scope / 改了什么 / 结果）。
- **QQ 回复不镜像到桌宠**（2026-11-22 定）：私聊/群回复送达 QQ 消息本身，桌宠的气泡与朗读只服务桌宠聊天和直播（§13 仲裁队列的两个天然来源）——镜像开关评估后不做，避免桌宠对空房间说话。

### 12.1 传输 A：官方 QQ Bot（appid + secret）

- 已申请到开放平台应用；合规、不封号，走官方 WS 事件 + HTTP 发送。
- **能力边界（D139 接能力 / D140 通用化）**：默认只能收到「@ 它」和「私聊它」的消息；**后台开通后可拿群聊全量流水**（`GROUP_MESSAGE_CREATE`，官方 v2 intents 文档 2026-09 版仍未列该事件，事件名可配）——但本项目**只记档内日志供复盘、不触发回复**（刷屏烧额度 + 红线 3）；主动消息有配额（2025 曾公告收敛），本项目**只暴露接口、不绑触发场景**（R26 / 2026-12-13 起由「主动唤醒」绑定：按对话勾选，受间隔 / 免打扰 / 未回复 / 每日上限约束）。全量消息开关是顶层 `groupMessages`（D140，通用配置），**OneBot 与官方 Bot 共用**：开 = 两边都收全量且只记不回，关 = 只处理 @（OneBot 侧直接丢弃非 @，官方侧平台不推）；`gate.requireAt=false` 时观察窗让位正常回复。D70 原裁定「拿不到全量流水 / 全量权限后置」已被 D139 覆盖。
- 语音（D142 已接，翻 D70「v1 文本闭环」旧裁定）：收 = `attachments[]` 的 `asr_refer_text`（平台 ASR，优先）/ `voice_wav_url` / `url`（走咱们 STT 兜底）；发 = 咱们 TTS → silk → 二进制直传拿 `file_info` → `msg_type=7` 富媒体（腾讯 2026 已开放语音收发）。真机待验：附件字段实际形状 / 富媒体权限 / `file_info` 时效。
- 适用：对外公开、陌生人场景、需要正规机器人身份。
- 影响：群聊 scope 只能记录「被 @ 的那几句」，不是整场对话。

   **官方 Bot 传输实现（D70，2026-11-30，M5 收尾刀，v1 = 文本闭环）**——已核实的开放平台 v2 API 事实与实现裁定：

   **API 事实（bot.q.qq.com/wiki v2，2026-11-30 核）**：
   - token = `POST https://api.bot.qq.com/app/getAppAccessToken`（body `{appId, clientSecret}`）→ `{access_token, expires_in≈7200s}`；有效期内重复获取返回同值（重启安全），临期 60 秒内获取会拿到新值；**业务错误 HTTP 恒 200 看 body code**（100016 invalid appid or secret / 100001 Too many requests）。
   - REST 基域名统一 `https://api.bot.qq.com`（v1 旧域名 api.sgroup.qq.com 不用）；鉴权头 = `Authorization: QQBot <access_token>`（无 AppID 头）。
   - ws：`GET /gateway/bot` → `{url: "wss://api.bot.qq.com/websocket", session_start_limit}`；op 表 = 10 Hello `{d:{heartbeat_interval(毫秒)}}` → 2 Identify `{d:{token:"QQBot <token>", intents, shard:[0,1]}}` → op0 READY（`t:"READY"`，d.session_id）→ 上行 1 心跳 `{op:1, d:<最新 s>}`（首连 null）→ 下行 11 ACK → 0 Dispatch `{t, d, s, id}`；op9 Invalid Session / op7 Reconnect → 重连（v1 不做 op6 Resume：重连直接 identify，幂等 `clientMsgId` 已防重放，漏事件超被动窗本就不该回）。
   - intents = `GROUP_AND_C2C_EVENT`（`1<<25`，十进制 33554432）：群事件 `GROUP_AT_MESSAGE_CREATE`（`d:{id, author:{id|user_openid|member_openid}, content, group_openid}`——群机器人**只收 @ 消息**，D23 atRequired 天然满足）与单聊 `C2C_MESSAGE_CREATE`（`author.user_openid`）。intents 需在开放平台事件订阅处开通，否则 identify 直接被关（真机验证项 §17-37）。**D139**：后台开通「获取群内全部消息」后另推 `GROUP_MESSAGE_CREATE`（同一 `1<<25` 连接，事件名可配），项目只记档日志不回话；消息形状与 @ 事件同（`d:{id, author, content, group_openid}`）。**D140**：是否解析该事件由顶层通用 `groupMessages` 决定（不再看 `official.groupMessages`）；OneBot 侧同开关把非 @ 群消息也导向同一观察日志通道。
   - 发送 = `POST /v2/groups/{group_openid}/messages` 与 `POST /v2/users/{user_openid}/messages`，body `{msg_type:0, content, msg_id, msg_seq}`；**被动回复 = 带 msg_id（事件 d.id），60 分钟内有效、每条消息最多 5 次（管理员群 50 次）；无 msg_id = 主动消息**（有独立配额，v1 恒带 msg_id）；**同 msg_id+msg_seq 会被去重（40054005）→ 每次回复必须递增 msg_seq**；content 长度超限 40054007、不允许 URL 40054010、msg_id 过期 304103/40034005；频控 bot 30（未认证）–60（认证）qpm、单群每天最多收 1000 条。

   **实现裁定四条**：
   1. **入口 id 映射**：owner 私聊 → `qq-private`（§12.3 权威语义：主人私聊两传输共用一份，出厂绑 default 开箱即用）；群（@ 触发）→ `qq-official-group:<group_openid>`；非 owner 私聊 → `dm:<openid>`（dm-other 语义不变）。**偏差记录**：openid 与真实群号**无映射**（openid 每 appid 独立但稳定）→ 官方群入口无法并进 OneBot 的 `qq-group:<群号>`，同一群开两传输 = 两个入口两份记忆，天然无冲突——§12.3 的 `active_transport` 并发仲裁**不实现**（v1 无双嘴场景）。
   2. **主人识别**：官方 API 不给 QQ 号，只给 openid → 配置 `official.ownerOpenids`（等价 admin_qqs 信任级，用户显式配置）；classifyTrust 前官方事件先按 ownerOpenids 映射；状态卡显「最近 openid」供复制。
   3. **seq 管理器 + token 刷新**：per-msgId 递增 seq（LRU ≤200 条）；token 缓存 + 提前 60s 刷新 + REST 401/identify 被拒强刷重试一次。
   4. **v1 范围（D142 修订）**：文本收发（msg_type=0）；**语音收发已接（D142）**——收用附件 `asr_refer_text`（平台 ASR）/ `voice_wav_url` / `url` + 咱们 STT 兜底，发用咱们 TTS → silk → `msg_type=7` 富媒体（file_type=3）；markdown/卡片/op6 Resume 仍后置。**全量群消息权限（D139 已接 / D140 通用化，只记不回）+ 主动消息接口（D139 已接；R26 起由「主动唤醒」触发）**。D70 原「语音能力缺席、显式降级」裁定已被 D142 翻案。

### 12.2 传输 B：OneBot 11（NotRainMeow / 个人小号）

- 能看全量群消息、主动发消息自由；**有封号风险**。
- 语音：silk，走 `[CQ:record]`。
- 适用：你自己的私聊陪伴、高自由度场景。
- 实现 = [NotRainMeow](https://git.snownative.dpdns.org/slowsnowwww/NotRainMeow)：SnowLuma 的社区分支（其 NOTICE 明载；OneBot v11；Win/Linux x64+arm64；自研 SnowNative 替换上游闭源 native 层）。许可沿用上游**源码可见非商业**——自托管可用，转售/公开分发修改版需上游书面授权。
- **协议端可替换**：qq row 只依赖 OneBot 11 标准（地址 + token + 模式），不绑定具体实现；协议端停更/清仓时换地址即可，代码零改动。

### 12.3 传输抽象与共存

```ts
interface QqTransport {
  id: 'official' | 'onebot'
  start(): Promise<void>
  stop(): Promise<void>
  onMessage(handler): () => void
  sendText(convId, text): Promise<void>
  sendVoice(convId, audio): Promise<void>
  capabilities(): { proactive: boolean; groupAll: boolean; voice: boolean; members: boolean }
}
```

- 两种传输**可同时启用**（不同身份），也可只开一个；上层逻辑与配置项完全共用。
- **记忆跟"对象"走，不跟"通道"走**（与 §9.2 对齐）：同一个人/同一个群，不论从哪个传输进来，都是同一份记忆。
  - `private`：**主人**的私聊，两个传输共用一份，且与桌宠、Web 同属一个 scope（`admin_qqs` 里的号才算主人）。
  - `group:<群号>`：按群隔离，**不分传输**——你在官方 Bot 那个群里说过的话，NotRainMeow 进同一个群也记得。
  - `dm:<qq>`：其他人的私聊，按人独立，**默认不写 L2/L3 记忆**（防陌生人污染）。
- **并发保护**：同一个群/同一个私聊同时被两个传输接入时，只允许一个"说话"，避免两个嘴回同一个问题。每个群有一个 `active_transport` 设置（默认最后启用的那个），另一个只读+记录。
- 群里的他人消息同样只进当前上下文，不进长期记忆（§10 来源规则）。

---

## 13. 直播通道（D10/D11）

```
B 站 ws(匿名优先, protover=2 zlib) ─▶ 事件分流
   ├ SEND_GIFT   → 高优先：谢礼物 + 朗读
   ├ GUARD_BUY   → 高优先：谢上舰
   ├ INTERACT_WORD(msg_type=2 关注) → 中优先：谢关注
   └ DANMU_MSG   → 低优先：抽样 → 命中才接话（气泡 + 朗读）
```

- 心跳 30s、断线重连、token 过期重置；解包用标准库 `zlib`（避免新增 brotli 依赖）。
- 接话节流初值：同用户 60s 冷却、**回复单条长度由档决定（D121 起不再有 50 字默认；上限约束的是她的回复长度，弹幕无长度过滤。D118–D120：上限写进提示词——【回复长度·硬性限制】按「档级（档卡「回复字数上限」）」现读，未设 = 不限制、不加规则，注册为 system 段（persona 走的是 user 消息里的会话背景，压不住「详细」类要求），persona 尾部留同一份兜底；覆盖谢礼 / 主人弹幕 / 观众弹幕三类回复；回复里不报字数、不指路；桌宠直读会话原文、无发送侧截断，提示词是唯一长度约束）**、敏感词直接丢。**不设全局频率上限**——忙线抑制即天然限流（一次只走一个"生成→朗读"周期，物理上不可能连发），频率调节收敛到抽样旋钮一处（2026-11-22）。**群聊与此不同：多群并行无天然限流，须显式全局频率上限（D23）**。
- 弹幕 = **不可信输入**：独立 system prompt、无工具、长度截断、`<untrusted>` 包裹。
- **主人身份判定**（speaker_is_owner 的来源，2026-11-22）：桌宠/Web = 本机 + 客户端 token（D14）；QQ 私聊/群 = 发送者 QQ 号 ∈ `admin_qqs`（§9.3，昵称/群名片不参与判定）；直播弹幕 = 弹幕协议自带的发送者 B 站 UID == 直播 row 配置的**主人 B 站 UID**（昵称可伪造，UID 由服务器附着不可伪造）。判定在入口收消息时打进事件元数据，优先级与信任级跟标记走：**主人在直播间的弹幕发言按主人级（P1）处理**——不受忙线抑制、绕过抽样/冷却，内容可进直播档 L2/L3，会话归属弹幕会话（公开流的一部分，审计可单独滤出）。
- 语音队列**串行 + 优先级**（**礼物 P0 > 主人 P1 > 弹幕 P2**），**朗读不可打断**——已开始的朗读读完为止，期间到达的 P0/P1 排队、按优先级出队（同级先到先说）；气泡同样排队/合并。
- **仲裁的两个半场（2026-11-22 定）**：生成侧节流（抽样/冷却/忙线抑制）在 **live row 内部**——插件逻辑，DSH 本体无队列概念，只提供会话/模型/记忆管线，live row 把生成任务**逐个**投给它；表达侧播报队列在**桌宠本地**（嘴和音频硬件的拥有者），按事件元数据的优先级出队。两半场靠回复事件的元数据衔接。
- **桌宠离线降级（2026-11-22）**：直播侧只读、无法回发弹幕——**桌宠气泡+朗读是直播回复的唯一投递面**（观众看 AI 只能通过直播画面采集的桌宠），桌宠不是直播的"镜像"。桌宠 SSE 断开 = 投递面不可用 → live row 暂停全部接话/谢礼生成（复用"只记不生成"，等价于持续忙线窗口；弹幕照常记录），桌宠重连（SSE/health 恢复）自动续上；运行状态显式标注"桌宠离线，直播互动暂停"。D14 分离部署下：个人电脑关机 = 直播互动物理下线，这是约束不是缺陷——她绝不无人投递仍烧 token。
- **主人并发仲裁**（桌宠侧输出仲裁器）：直播中主人在桌宠聊天说话 → 主人输入为 **P1**，朗读期间排队不打断、出队时优先于排队的弹幕回复；弹幕文字气泡排队/合并不变。**人格跟回复所属档走**——默认态（桌宠绑主人档）：答主人用主人档、答弹幕用直播档，气泡按来源套直播配置的分源样式（主人/礼物/弹幕），两档互不渗透；"同时" = 大脑层并行 + 表达层串行交替。直播回复的**生成与主人语音播放并行**（大脑层），生成的文本在朗读队列中**排队状态**，主人语音播完才轮到它。
- **忙线抑制**（2026-11-22）：**任一会话从开始生成到朗读完毕**为忙线窗口——窗口内新**弹幕（P2）只记不生成**（不排队、不进冷却状态机）；礼物（P0）/主人（P1）不受抑制，排队按优先级出队。被忽略的弹幕**默认仍写入直播会话上下文**（她看得见但不接话，保持对弹幕流的连贯感知；要彻底丢弃可配）。窗口结束（无生成、无朗读）恢复抽样/冷却，被忽略弹幕不追溯补队。群聊回复发往 QQ 群、不占桌宠的嘴，不受此窗口影响。（窗口模型推广为**每入口管线一窗**，见 D24。）
- **三方互动（桌宠 → 直播档，2026-11-22 增补，同日修订为分线程）**：主人把桌宠入口临时绑到直播档后，**分线程存储、记忆相通**——弹幕流一个会话（滚动窗口，更早由 L2 吸收）、主人对话一个会话（owner 标记、speaker_is_owner = true）、礼物是**事件日志**（不是对话会话）：三个窗口在 Web 总览分开可查，人工排查"弹幕说了什么 / 礼物有哪些 / 我和 AI 聊了什么"互不干扰，弹幕火流量也被隔离在自己的线程里、主人对话不被噪音淹没。**跨会话上下文**：生成主人回复时 core 经 pre-step 注入**近期弹幕窗口**（`<untrusted>` 包裹）——"刚刚弹幕问的那个"依然能理解（依赖 §17-10 挂钩）。回复用直播档人格，气泡/朗读照常；主人消息按主人信任级处理（区别于弹幕零工具），内容可进直播档 L2/L3——直播人生积累主人的偏好与指令；切回主人档即恢复默认态。

### 13.1 live row 插件半（M6 前置，D66）

第一刀范围（用户裁定）：**插件半一刀**——B 站 ws + 事件分流 + 三窗管线 + 节流 + 生成 + 回复落会话；桌宠半（输出仲裁器 + 气泡分源，§14.3 item5）留下一刀。三处实现裁定（设计稿留白的取定）：

1. **关注事件随礼物窗**：INTERACT_WORD(msg_type=2 关注) 的「中优先」落在 P0/P1 之间的留白——实现取**随礼物窗 p0**（同为事件型互动，生成侧同管线，表达侧元数据标 P1 排序介于礼物与弹幕之间）。
2. **被抑制弹幕暂不写上下文**：§13 line 623「被忽略的弹幕默认仍写入直播会话上下文」需要「只追加消息不触发生成」的宿主面（第一刀无此 API）——第一刀被忙线/离线抑制的弹幕**不写**会话（仅计数），偏差留 D66 裁定（宿主补 append 面 或 接受口径）。
3. **主人弹幕记忆张力留裁定**：§13「主人弹幕内容可进直播档 L2/L3」vs §10.1「live:* 永不进蒸馏喂料」——红线 2（只有 core 写记忆）约束下第一刀**不写记忆**，主人弹幕只进 p1 会话上下文；喂料排除或 putFact 直写留 D66 裁定。

实现口径：B 站 ws 认证细节设计稿零条文（§16 风险兜底）——按社区通用协议实现（匿名 uid=0、protover=2 zlib、danmu.info token、30s 心跳），**连通性实测 = 唯一真验**（连公开房间即可，无需开播）；连接失败显式报错 + 版本探测兜底。桌宠在线门 = `petCore.clients(30)`（D44 x-pet-client-id）；离线 = 暂停全部生成（唯一投递面不可用不烧 token，§13 line 621）。谢礼/关注文案 = LLM 生成（用户裁定，有人格温度；live 通道旋钮出厂 off/low）。敏感词 = 可配列表 + 内置底表（用户裁定）。

**D76 补刀（2026-11-30，浏览器接力 bridge）**——§17-36 判决「唯一指纹关卡 = getDanmuInfo 单调用」的收敛落地：该调用在用户浏览器的直播间页面上是同站调用（页面本身就在调它），天然不受指纹拦截。实现裁定四条：

1. **接力形态 = 借浏览器喂 key，不是代理流量**：弹幕 ws 仍由插件 Node 侧直连（解析/闸门/生成全链零改动）；浏览器只做一件事——在直播间页面控制台跑一段脚本（每 60s 调一次页面同源的 getDanmuInfo），把 token+host 经 `POST /pet/v1/live/bridge` 喂给宿主（`no-cors` 直发、127.0.0.1 环回豁免混合内容）；脚本由客户端 LiveConfigPage 按配置生成 + 一键复制（控制台脚本 / 书签两形态）。
2. **房号匹配显式校验**：bridge key 属于脚本所在的页面房间——插件把它解析成真实房号与配置房号比对，不一致 = 显式拒绝并回退常规链（红线 7）；页面房间解析结果缓存（短号→真实号只解析一次）。
3. **key 生命周期 = auth 失败即弃**：bridged key 认证失败（auth 超时 / close 且未 authenticated）→ 清 bridge 回退常规链（getDanmuInfo / 守候模式照旧）；已 authenticated 后断线 = key 大概率仍有效，保留 bridge 供重连优先使用。守候模式继续兜底，两者共存（bridge 没喂 key 或 key 失效时照旧自动重试）。
4. **安全口径**：bridge 端点与 `/pet/v1` 其余端点同鉴权（本机环回 + local-open）；它只收 B 站弹幕 auth 材料，不承载任何 DSH/LLM 凭据；LAN 部署时脚本里的宿主地址需手改（客户端卡片注明）。状态面 = `LiveStatus.connection.bridgeActive/bridgeAt`。

---

## 14. 桌宠侧改造清单

### 14.1 原样复用

| 模块 | 说明 |
|---|---|
| `PetWindow` / `OverlayShell` / `PetSprite` / `MovieLibrary` | 形象与渲染，与聊天解耦 |
| `pet/collision.py` / `sprite_collision.py` | 物理与碰撞 |
| `characters/<id>/`（webm + manifest + body_box） | 素材包 |
| `pet/context_menus/` + `menu_templates/` | 菜单框架，只加菜单项 |
| `pet/features.py` + `feature_activation.py` | 功能门控机制 |
| `pet/music/`（音乐模块） | ~~原样复用~~ → **已裁定摘除（2026-11-22，CPU 坑 + 基本用不到）**，清单与接线见 §14.4 |
| `pet/tts/` 播放层与缓存 | 音色/引擎改为读插件 |
| `pet/screen_capture/` | 截图来源，喂视觉路由 |
| `pet/agent_link/` 的 reader + 纯收敛器模式 | 作为"连接状态/事件"实现的范式 |
| 音效、缓存目录、气泡渲染 | 无关后端 |

### 14.2 改造（保留骨架，换后端）

| 模块 | 改法 |
|---|---|
| `pet/chat/` ChatService | 抽出 `ChatBackend` 接口；新增 `DshBackend`（HTTP+SSE）；**不保留本地 provider 回退**（单一真相优先，DSH 掉线显式提示） |
| `sessions/<char>/<id>.json` | 降级为只读缓存（最近 N 条），不再作为真相 |
| `chat_memory_*` / 自动抽取 | 删除，记忆统一由 core 写 |
| `persona_presets/*.json` | 降级为"只读展示"，编辑移入插件 |
| 设置页 | 新增"连接"区；移除重复的模型/TTS/视觉配置项，保留跳转提示 |
| 上下文菜单 | 加"打开完整对话"（浏览器打开 DSH Web GUI） |
| `pet/vision.py::resolve_vision_model` | 过时推导修复（2026-11-21 实测）：`vision_same_as_chat: true` 被无视，`deepseek*` 开头的模型一律强映射到 `deepseek-v4-flash-vision-exp` 实验模型（中转分组报 not available for this group），而 v4.1 系列已多模态；修复 = 显式尊重"同聊天模型"开关，deepseek 多模态型号不再改名（**该函数已随本地视觉路径一并删除，D124**） |
| `pet/hotkeys.py` | ✅ 已落地（M3.3，`whale.4`）：ACTIONS 增加三个动作（voice_record/voice_send/voice_capture_send），复用 RegisterHotKey 与设置页改键；`hotkey_spec` **放行 F 区裸键**（F1..F24 唯一例外，其余裸键仍拒——裸字母灾难纪律不变），D17 时默认绑 F9/F10/F11，**D90 起出厂不绑**；`voice_input` FeatureSpec 门控（功能页关掉 = 三颗键不注册不吞键）；录音期间 chime 静音钩子（`pause_for_recording`/`resume_after_recording`） |

### 14.3 重写 / 新增

1. DSH 客户端层：HTTP + SSE、鉴权、超时重试、健康检查、断线提示。
2. 聊天窗 UI：当前会话视图 + 历史分页 + 流式渲染 + 草稿恢复 + 喇叭按钮。
3. 附件上传客户端：拖拽/粘贴/选择文件，进度与失败重试。
4. 连接状态指示：菜单/气泡显示"DSH 未连接"，可一键唤醒。
5. 输出仲裁器：多入口（谢礼/主人/弹幕）回复事件 → 单一气泡+朗读的优先级队列（**礼物 P0 > 主人 P1 > 弹幕 P2**，朗读不可打断、排队按优先级出队，§13）；气泡按来源套直播配置的分源样式。**回复事件携带元数据**（入口/档/会话 id/来源/优先级），气泡与朗读按元数据路由——大脑层多会话并行生成（session 互相隔离），桌宠渲染标签事件流，无全局"当前档"状态；忙线窗口只挡新触发，已在生成的回复继续完成并排队。

   **live 桌宠半表达侧（D67，2026-11-29）**——item5 的第一刀落地，实现裁定四条：
   1. **呈现面 = 头顶气泡**（`PetSpeechBubble` subtitle 做来源徽标 + 按来源三套出厂配色，样式写死桌宠、配置面后置——line 131「分源样式渲染在桌宠侧」）；桌宠聊天窗不动（红线 6 只做当前会话；line 274 直播三窗不在主人聊天窗语义内）。
   2. **传输 = 三窗增量轮询**（3s，`GET /pet/v1/sessions` 枚举 + `/sessions/{id}/messages` seq 游标，只消费 assistant 行）：**轮询即心跳**——轮询请求自带 `x-pet-client-id`，`clients(30)` 恒非空 = 在线门常开（line 622「SSE/health 恢复自动续上」的落地口径；轮询停 = 在线门 30s 后自动关闭 = 暂停生成，同一机制双向成立）。
   3. **朗读优先级改造点 = `ChatReplyReader` 队列元素带 `{source, priority}`**：跨源按优先级插入、同源连发替换该源未播句（主人既有整队替换语义收窄到同源内）、正在播句子不打断（`pump` 通道空闲才送下句，既有语义 = 朗读不可打断）；主人桌宠聊天路径（不带参）行为零变化。
   4. 弹幕气泡「合并」（多用户聚合一条）后置旋钮——第一刀串行排队逐条显示。

   **D69 补充裁定（2026-11-29，vendor `v4.4.0-whale.21` + 插件）**——兑现裁定 4 与「样式写死」两项显式后置项，实现裁定两条：
   1. **配置面归插件 live row，桌面零新设置域**（与 `speak` 同口径：配置归插件、呈现归桌宠）：`LiveConfig` 新增 `bubbleMerge`（出厂 true）/`bubbleMergeWindowMs`（出厂 2000，clamp 0–10000）/`bubbleAccents`（`{p0,p1,p2}` 三色，出厂 `#e8a33d/#6fb7ff/#8fd07a`，normalize 校验 `#rgb/#rrggbb`、非法逐键回退出厂）；`LiveStatus` 以 `presentation` 对象回传，relay 每轮 `live_status` 现取（fail-soft：读不到保持上次）——`FeatureSpec('live')` config_keys 保持空。
   2. **合并 = p2-only 的 presenter 侧合并窗**（裁定 4 范围 = 弹幕；p0 礼物/上舰保持逐条——谢礼每条都值得单独气泡）：第一条 p2 进合并缓冲 + singleShot 窗；窗内后续 p2 追加，**满 3 条立即冲刷**（单条长度由提示词约束在 `maxReplyChars` 内（D118；桌宠直读会话原文，无发送侧钳制）——满 3 条冲刷即合并气泡的事实上限）；窗到点冲刷 = N 条拼一个合并事件走原 `on_reply`（text `\n` 拼接、seq/entry/source_label/speak 取最后一条——一条多行气泡 + 一次朗读 feed，source/priority 不变）；**P0/P1 插队零特殊处理**——照常即时 `on_reply`（气泡让位语义已有），reader 优先级队列保证念出序。合并器放 `LiveRelay`（drain 执行处，GUI 线程；QTimer **带父**——D68 家族纪律），AppShell 零改动（看到的仍是「一条事件」）；merge 关/窗 0 = D67 行为零变化（回归锁）。
   3. **relay 生命周期守 D68 治理口径**（D69 执行期补裁定）：`LiveRelay` 挂跨线程 queued 事件（`worker.arrived`）与子 QTimer——无父子时最后一个 Python 引用清零 = shiboken 立即删 C++，在途排队事件悬垂（§9 #63 同族形状）。构造时过继 QApplication（C++ 持有；测试无 app 时跳过），AppShell 释放路径 = `stop()` + `deleteLater()`（DeferredDelete FIFO，绝不引用清零即删）。

6. 语音输入客户端（D17）：`QAudioSource` 录音（16kHz 单声道 WAV，**仅麦克风输入设备**，不碰系统回采）；录音期间暂停 TTS 播放；录音期气泡常驻（「录音中…再按录音键取消；发送键发送，截图键带图发送」）；**到上限（默认 60s、可配 10–240s）整段取消丢弃**；发送失败保留待发送可重试；音频走 `POST /voice`，STT/网络失败显式报错（红线 7）。

7. 桌宠窗口模型（D24）：**四条生成管线**——AI 对话（快速对话共用）/ 文件识别（独立对话）/ 截图提问 / 看看屏幕——**并行互不阻塞**；**截图提问与看看屏幕的回复接入朗读链（上游不朗读，改造点）**；朗读并发按完成顺序出队（复用表达队列）；同入口连发排队（主人不受抑制，只排队）。

### 14.4 删除

- **D28（2026-11-23，M2.3 执行注记）**：桌宠对话后端切换已落地（`v4.4.0-whale.2`）——`pet/chat/dsh_backend.py` provider 兼容接缝（SSE）+ `ChatSettings.dsh` 连接面 + 设置页"DSH 连接"区 + 开窗拉 DSH 历史（本地会话文件降级为只读缓存，红线 6）。**过渡口径（已于 D124 收敛）**：当时文件识别 / 截图提问 / 看看屏幕仍走本地 provider；现状 = 四条生成管线与主动识屏全部只走 DSH，本地 provider、本地密钥与「未连 DSH 兜底」均已删除（未连 = 各入口显式提示）。

- **`pet/music/` 音乐模块整体**（2026-11-22 用户裁定：基本用不到、不值得为 CPU 坑做修复）——`music/`（8 文件：SMTC 探针/歌词控制器/pycaw 电表/foobar 源/取词）+ 全部接线：`window_alerts.py` 唱歌门（`is_music_playing` 宽限期逻辑）、`context_menus/shared.py` 音乐控制菜单项（切歌/暂停/播放）、`settings_pet_controls.py` 音乐设置卡、`config.py` `music_*` 配置键族（含歌词提前量）、`window_optional_services.py`/`overlay_shell.py` 的 `MusicLyricController` 挂载点、`requirements.txt` 的 `winrt-*` 4 包与 `pycaw`（**打包同步瘦身**）；摘除后 SMTC 面 = 仅剩 `click_sound` QMediaPlayer 池的副作用注册核查（§17-32，口径已改）；上游纪律照走：feature 门控关闭优先、删除放 M2/M4、改动记 fork-deltas
- `chat.providers` 本地密钥与配置；`chat.default_system_prompt`；**D124 落地**：读取即丢弃、保存时从磁盘清掉；
- 本地会话作为真相的读写路径；`chat_memory_*`；
- `proactive`（主动搭话）整个模块（D7；R26 / 2026-12-13 起由插件侧「主动唤醒」重做——调度与生成在 DSH，桌宠只加一个取件呈现的轮询器，不恢复本模块）；
- 重复的视觉 provider 配置。

### 14.5 关于 `@dsh-pet/bridge` 的退役

现状：`@dsh-pet/bridge` 把 DSH 的 agent 状态事件写进 `%APPDATA%\dsh-pet-bridge\dsh-{pid}.jsonl`，桌宠的 `DshMonitor` 尾随读取 → 切表情。**单向、只读、纯本地**。

**结论：M2 之后可以卸载，但有三个前提。**

1. **状态通道必须由 core 接管**：`/pet/v1` 的 SSE 要发出等价的 `working / thinking / idle / approval` 事件，否则桌宠会变成"不会动的哑巴"。
2. **"环境活动"要么合并、要么放弃**：bridge 现在监听的是**整个 profile 的所有会话**（包括你写代码的那些），所以她在你干活时也会切 `working`。core 默认只关心自己 scope 的会话——如果你喜欢这个效果，必须在 core 里显式实现"ambient activity"订阅；不实现就等于放弃这个能力。
3. **先改造再卸载**：桌宠侧的 `DshMonitor` 要先换成 `/pet/v1` 客户端，否则 bridge 一删，桌宠会一直显示"未连接"并刷错误。

**建议节奏**：M2 落地 → 并行运行一周（bridge 与 core 状态通道同时存在，只取其一显示）→ 确认无回退 → 卸载 bridge。不要在新通道还没稳的时候同时拆两个东西。

> **跨机部署注记（D14）**：bridge 写的是 DSH 所在机器的 `%APPDATA%`——桌宠异机时本就读不到，此时 DshBackend 是唯一状态通道，并行期自然消失（简化而非负担）。

### 14.6 翻译后端（D15，fork 增强）

- **供应商**：官方翻译 API（百度/阿里；**腾讯已取消免费配额（2026-11-21 核实），移除**），多供应商可配，`appId/secret` 走 keyring（沿用上游凭据纪律），设置页掩码显示；免费配额用量在设置页可见，**超限提前警告，不静默失败**（红线 7）。
- **降级与兜底规则**（2026-11-21 定）：翻译 API **已配置但失败** → 显式报错，**不兜底**（用户选了翻译这条路，失败是这条路的失败——与上游网络文档"确定性失败不换路由"同哲学）；翻译 API **未配置** → 聊天模型兜底（沿用上游直调方式：provider API 直调，**不进会话、不写记忆**）；两者都不可用 → 显式报错引导配置。M2 删 `chat.providers` 后聊天模型兜底分支自然消失，未配置 = 显式报错引导配置（**D124 已落地**：一家供应商都没添加即提示「要先添加翻译服务」）。
- **实现钩子**：走上游预留的独立翻译引擎 seam（`screen_capture/actions.py::resolve_translator`，按名解析、缺席恒 None），不破上游架构；签名/请求测试用本地假签名服务闭环，不赌外部接口；实现当天先探测端点连通性（D15 弃用 keyless 端点的教训）。
- **已评估弃用：QQ 截图的提取文字/翻译**（2026-11-21 实证 QQNT 9.9.36 全目录无任何本地 OCR 模型文件——纯云私有接口，绑定 QQ 登录态）：私有协议脆弱 + 挪用 QQ 凭证调私有接口有风控/封号风险 + 专有资产进 MIT 项目违反许可证纪律，三重不可行；仅作 UX 对标（"框选→提取/翻译"组合被验证为真需求）。
- **范围决定（2026-11-22）：翻译 API 只服务桌宠动作条的两个动作（提取文字/翻译），不进会话管线。** 会话内翻译（D16 提案：注册 `translate` 工具 / 关键词拦截 / `/翻译` 命令快路径）评估后**全部不做**——工具化每次仍走 LLM（不省，与拦截初衷矛盾）；命令快路径虽零 LLM 但要为月均一两块钱的量给 core 加会话内分支，复杂度不值；关键词拦截另有误判与群聊配额攻击面。翻译保持为桌宠侧的本地工具型功能，会话里的翻译需求由模型直接完成（本来就会）。
- **时机**：M2/M3 动 `screen_capture` 时顺手做，不进 M0–M6 主线；记入桌宠仓 `docs/fork-deltas.md`。
- **2026-12-02 D87 落地**：实际接入**百度通用文本翻译**（`https://fanyi-api.baidu.com/api/trans/vip/translate`，appid + salt + MD5 sign，标准/高级/尊享同一接口）与**阿里云机器翻译通用版**（`TranslateGeneral`，`mt.cn-hangzhou.aliyuncs.com`，2018-10-12 RPC 签名，`SourceLanguage=auto`）。不接图片/文档/领域/大模型翻译：本地 OCR 已完成取字，图片翻译会把截图原图送云（隐私）；其余为长文本/领域/高价场景。配置入口 = 桌宠 设置 → 功能 → 截图翻译（provider / fallback / 百度 AppID / 阿里 AccessKeyId；密钥入 keyring）；未配置官方 API 时才回退聊天模型，已配置但失败显式报错不换路。

### 14.7 设置信息架构收口（D87/D88）

- **D87**：侧栏域内部任务分页；文件识别并入「功能」；截图翻译配置进「功能 · 截图翻译」（供应商/凭据/回退规则见 §14.6）。
- **D88（2026-12-02）**：功能页成为功能设置总入口——「功能模块 / 待办提醒 / 主动识屏 / 文件识别 / 截图翻译」；待办模块 `pinned`（行为开关 `todo_reminder_enabled`），主动识屏模块仍可停用（停用则不挂设置标签）；自动化与联动只剩「Agent 联动 / 文案与台词」。
- **免打扰语义（D88）**：全屏等效免打扰跟随「全屏时自动隐藏桌宠」（`auto_hide_fullscreen`）——开时全屏期间普通提醒进暂存队列、退出全屏汇报；关闭全屏自动隐藏即不再全屏抑制。手动免打扰（右键四档）与 `quiet_minutes_default` 保存不变；`quiet_also_on_fullscreen` 键退役。
- **搜索**：「自动化与联动」别名改指该域尚存的最有代表性行（Agent 提示音 / 文案风格）；「待办」「主动识屏」仍按行文案命中并自动切到功能域对应标签。

> 工程纪律：以上改动按桌宠仓库 `AGENTS.md` 执行 —— 新模块挂 `feature_activation`、改设置前读 `docs/SETTINGS-CHANGE-GATES.md`、测试先行、交付三份证据（逐文件说明 / 实测性能 / 真机记录）、推送前过 ruff + 全量 pytest。

---

## 15. 里程碑

| 阶段 | 交付 | 验收 | 估时 |
|---|---|---|---|
| **M0** | 只读验证插件：`/pet/v1/health`、`/sessions`、`/messages` | 浏览器能列出并读取真实会话；**从另一台机器（跨机）访问 `/pet/v1` 成功**（D14 验收）；~~顺手验证 `dsh web` 独立启动~~ **已完成（2026-11-22，§17-18）** | 0.5–1 天 |
| **M1** | core：会话 / 人格作用域 / **人格档（default 档 + `/档位` + 档管理 + 模型/TTS 绑定（D20）+ 能力开关/频次（D22））** / 记忆分区 / 管理员鉴权骨架 + 设置卡（三链排序） | `/角色` `/档位` 可切换且粘性生效；三个 scope 记忆互不可见；新建档与 default 档记忆互不可见；**档绑定不同聊天/TTS 模型生效（D20）**；**档级开关/频次生效、未配置档入口=不可用（D22）** | 5 天 |
| **M2** | 桌宠 `DshBackend` + 当前会话视图 + **四对话并行窗口（D24）** + **music 模块摘除（D27）** | 桌宠里能看历史、能发消息、流式显示、断线有提示；四对话并行生成不互阻；截图/识屏回复会说话；**音乐功能/菜单/设置卡不复存在，winrt/pycaw 出依赖清单（D27）** | 3 天 |
| **M3** | 附件通道 + 视觉路由 + **语音输入（D17）+ Web 语音按钮（D25）** | 拖入 txt/pdf/图片 → 解读与看图都正常；F9 录音 → F10 发送进会话；F11 截图并发送 = 图+语音转写一起回答；**STT 主备链降级实测（D19）**；Web 按钮转写填入输入框（D25） | 3.5 天 |
| **M4** | tts row + 桌宠播放 + Web 朗读按钮 | 点喇叭 2–4s 出声，二次点击 <200ms | 2 天 |
| **M5** | qq row（NotRainMeow + 三模式 + silk + **语音输入 D21 + 群节流 D23**） | 手机 QQ 收到文字与语音；失败降级可见；**主人发语音 → 转写进会话，群他人语音按 untrusted 处理（D21）**；**群节流/忙线窗口/关闭能力指令丢弃生效（D23）** | 3–4 天 |
| **M6** | live row（B 站 ws + 谢礼/关注 + 抽样接话） | 自己直播间实测：礼物/关注被朗读，弹幕按抽样/冷却接话 | 3–4 天 |

M0–M1 不需要桌宠源码；M2 起需要 `v4.4.0` 仓库。

---

## 16. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| DSH 升级导致插件/接口不兼容 | 全线中断 | `/pet/v1` 版本化 + 升级前读 `docs/upgrade-guide/` + 保留上一版组合包 |
| 插件注册 HTTP 路由的 API 不确定 | M0 可能受阻 | 先读 `host-webserver` / `api-gateway` 包 README 验证；必要时改用 BFF 路由 |
| ~~附件 API（`attachment-local`）表面未确认~~ | ~~M3 返工~~ | ✅ **已消解（M3.1 探针 2026-11-23）**：最小上传实验全通——`ctx.attachments.saveImage/saveFile` + prompt content 直通 image/file 块，协议已写入 §5（DEVELOPMENT.md 平台事实 38）；`webServer prefix 单胜者分发`为新发现风险 → 多插件共存用不相交前缀（事实 39） |
| QQ 小号风控 | QQ 通道失效 | 养号、低频、显式告警；服务器部署 = 异地固定 IP 长期登录，首次登录大概率触发验证（D14），需预热；网页/桌宠通道不受影响 |
| B 站协议变动 | 弹幕中断 | 重连 + 版本探测 + 失败显式报错，不静默 |
| 服务器 IP 连 B 站 ws（D14 部署） | 弹幕接入可能被风控/不可达 | M6 实测可达性；失败显式报错；兜底 = ws 走代理/中继（从家庭网络出站），架构不改 |
| 直播弹幕污染记忆 | 人格错乱（最致命） | `<untrusted>` 隔离 + 只认主人消息 + 无工具 |
| 链首供应商卡住 / 出口不稳 | 这一句换成本地音色，或无语音 | 同环重试（首次 12 秒 + 最多 3 次 × 6 秒）后交桌宠本地 edge（2026-12-21）；插件内不再有 edge-tts，本地 edge 出口不稳时只出文字 |
| 大脑单点（DSH 所在机下线即全断） | 全设备不可用 | 按需部署到常开机/WinServer（D14）缓解；明确状态提示；不承诺 24h 在线 |
| 公网暴露 `/pet/v1` | 陌生调用、记忆泄露 | TLS 反代（Nginx + 域名 + SSL）+ 每客户端 token（D177）；**禁止裸 HTTP 公网**（D14） |
| 语音热键误触 / 吞键（D17） | 绑裸字母导致全局打不出该字母；误触开始录音 | 默认绑 F 区 + 设置页可改 + 吞键代价显式说明；录音上限可调（默认 60s、10–240s）与取消丢弃容错 |
| 本地 STT（VibeASR.cpp）生态新（D18） | 服务化形态不明、中文效果未实测、静音幻觉未知 | 云端 openai-compat 备选（主备链自动降级）；§17-22 先实测再定接入形态；失败显式报错 |
| ~~duet 免费服务依赖（D19）~~ | **已消解（2026-11-23 §17-23 否决，duet 不进链）** | 风险随环出局；现行链为 MiMo 主 → whisper 备 → VibeASR 可选 |

---

## 17. 待验证清单（写代码前必须逐条过）

1. 插件能否在 `ctx.webServer` 上注册自定义路由（读 `packages/host/webserver`）。
2. ~~`attachment-local` 的接口形状：上传、引用、会话注入方式~~ ✅ 2026-11-23 M3.1 探针消解（§5 附件行修订 + DEVELOPMENT.md 事实 38）。
3. 会话历史读取入口：`session-query-sqlite` 的查询面 vs `session` service。
4. agent preset 能否按"工具白名单"精确裁剪（读 `docs/cookbook/*` 与 preset 包）。
5. SILK 转码按 **D13 顺序**验证：① 协议端自带转码（NotRainMeow 收 mp3/wav 直接发语音，待实测）② silk-wasm（纯 Node）③ Python sidecar（pilk/pysilk-mod，最后手段）；对比成功率与耗时。
6. ~~edge-tts 在本机的连通性（含系统代理/VPN 场景）~~ → 2026-12-21 起插件内无 edge-tts；改为**桌宠本地 edge-tts 的连通性**：本机日志里走系统代理时连接失败 32 次（`route=system_proxy`），待定是否让本地引擎直连。
7. **手机浏览器实测（D26）**：公网域名 + HTTPS 反代（D177）下打开 Web GUI 的可用性；🎤 `getUserMedia` 在 iOS Safari / Android Chrome 的麦克风权限与采集质量；PWA"添加到主屏幕"体验（可选）。**2026-11-22 预演（mobile UI + duet 交互模式）**：另一台电脑浏览器正常（有权限弹窗）；手机（desktop UA）授权后仍报「无法使用所选麦克风」——**代码定位（dsh-duet client）**：`browser.mjs` 把 `getUserMedia` 的**任何**失败兜底为 `microphone_unavailable` 同一句话；设备选择存**各自浏览器**的 localStorage（`dsh-duet.microphone.v1`，「系统默认麦克风」= 空值 = 无 deviceId 约束，跨设备不串，代码注释明言 "Device identifiers belong to this browser, never to shared host settings"）→ "桌面设备 ID 手机不认识"机制基本排除；**判定修订（同日续测）**：手机能弹权限框 → 手机走的是 HTTPS（relay `https://ai-hub-de-1.wnluo.com`，relay.json 证实双通道：LAN 18787 + 云 relay）→ 非安全上下文嫌疑**降级**（仅适用 LAN http 直连）；且 duet 设置页在手机不可达（见下）→ 手机 localStorage 从未写入 → 手机端连 deviceId 约束都没有，「桌面设备 ID 手机不认识」彻底出局。剩余嫌疑：duet 面板若为 iframe 嵌入缺 `allow="microphone"` permissions policy、手机浏览器 getUserMedia 兼容性。**坐实的上游缺口：duet 设置页远程不可达**——gear 是 `href='/duet/'`（无 token）新标签页，实测 18787 上 `/duet/` 秒 401（1ms，带 `?token=` 也 401）、relay 域名上 404（1.4s，设备级路径基底待核）——**远程客户端无法查看/更改麦克风设置**（另一台电脑「没反应」= 新标签页秒 401 小 JSON，形似无反应）。修复清单（进 fork/A2 移植）：① 麦克风设置内嵌面板 + 鉴权可达；② exact 失败回退 `{audio:true}` + 按 `error.name` 细分错误；③ iframe 补 `allow="microphone"`；部署期公网域名 + HTTPS 反代后 duet 面板 origin 与桌面一致，问题面收窄。**补充事实（2026-11-22 用户确认）**：手机不开 desktop UA 也能正常用（本机项目/对话远程可见，远程新建对话本机同步有）→ 远程形态唯一悬而未决的是采集面（麦克风），朗读（播放面，Web Audio 无权限依赖）大概率可用。**验证时点（2026-11-22 用户裁定）：现状不再深追，推迟到 M3 落地后**——等 web-tts 朗读按钮 + duet 重写的输入框语音按钮存在，用自家组件一并实测手机端麦克风/朗读（§4 远程可达性纪律的验收）。
8. 长任务的进度回传：`tool` 事件里是否携带 progress/job 状态，桌宠能拿到什么粒度。
9. session 与 workspace 的绑定关系：更换 workspace 路径后，已有会话是否仍可访问（能否迁移）。
10. **每轮注入人设的挂钩**：`dsh-system-prompt` / `agent/pre-step` 能否稳定追加一个 system 块、是否破坏 prompt 缓存、切换后旧块是否被替换干净。
11. **官方 QQ Bot**：语音富媒体的格式要求（silk / amr / mp3）、时长与体积上限；消息可达范围（私聊 / 群 @ / 频道）与主动消息配额的具体数值。
12. **本地 TTS**：外部 HTTP 适配器（GPT-SoVITS / CosyVoice / MOSS）的首字延迟与并发；进程内 ONNX 是否值得。
13. **BreezeBlue**：本机网络下能否直连（官方称需科学上网），失败时的错误码与降级表现。
14. **单轮裁剪工具表**：`agent/pre-step` 能否在某一轮移除 `web_search`（而不只是 preset 级白名单），移除后是否影响 prompt 缓存。
15. **推理等级映射**：`reasoningEffort` 在各适配器的取值词与不支持时的表现（报错 / 忽略 / 回退默认）。
16. **图片/视频消息限制**：官方 Bot 富媒体的体积与时长上限、OneBot 发视频是否需要转文件；生图产物多大时会被拒。
17. **host 生命周期（✅ 2026-11-24 最终裁定落 D14：Windows/Linux 统一 `dsh web`，桌面端出局）**：**统一**用 `dsh web`（web profile）服务化常驻——Windows 用 NSSM/任务计划；桌宠拉起已于 D78/D95 退役，Linux 用 systemd；pet-suite 装进该 web profile。**DSH 桌面端不纳入本项目**（不装插件、不探测、不作为宿主；机器上装了也不影响桌宠系统）。`dsh web` 与浏览器同构，手机/PC 打开同一会话（服务端会话，不丢）。**2026-11-22 实测（§17-18）**：desktop profile 被 Electron 独占，`dsh web` 无法服务它；此事实仅作为"桌面端为何出局"的依据。**2026-11-25 实测（双 home）**：`DSH_HOME` 环境变量切独立数据根后与 `~/.dsh` 零共享（sessions/storages/凭据/pet-suite store 全隔离）；`dsh web` 默认加载 `web` profile，patch 只对被加载 profile 生效（配置写错 profile 时 `--dump-config` 看得见、运行时读不到）；`--dump-config` 必须带 `--profile`；`cordis.patch.yml` 模板 `[]` 行必须删除（两 YAML 文档时 loader 只读第一个）。
18. **webserver 绑定地址**（实测 desktop profile 所有端口绑 `127.0.0.1`，跨机不可达；mobile 插件 API 在 0.0.0.0:18787 带"移动 token"鉴权）：**已核（2026-11-22）`dsh web --help`——`--host` 只收具体网卡地址（通配符拒绝）、`--port`、`--public-url/--trusted-host` 浏览器信任栅栏、原生 `--tls-cert/--tls-key`**。**已实测（2026-11-22，个人电脑）**：① `dsh web`（web profile）跨机可开——手机浏览器访问 `192.168.1.141:8080` 成功（token 分发待部署期验证）；但 web profile 是全新空环境，插件/会话与 desktop profile 完全隔离。② `dsh --profile desktop web` 直接被拒：`error: profile "desktop" is managed exclusively by the Electron application`——且报错时桌面版**未运行**（无进程、18787 无监听），坐实 desktop profile 是**类型级被 Electron 独占**（非占用锁）：**浏览器永远无法服务桌面版大脑，退出桌面版也没用**。推论：**手机浏览器能看到完整大脑 ⇔ 服务器大脑必须是 web profile 宿主（§17-17 备选）**；桌面版大脑的手机入口只剩 QQ 通道（D26/D25 手机部分随之待定）——服务器形态甲（桌面版）/乙（web 服务化）**当时的待裁定状态**（**已裁定：2026-11-24 统一 `dsh web`，桌面端出局，见 D14/D41**）。③ **插件可见性实测通过（2026-11-22，用户确认）**：`dsh plugin --profile web add dsh-ops@0.5.5`（CLI 自动写 dependencies+bundles）后起 host，**dsh-ops 入口在跨机浏览器中可见**——**浏览器看得见插件 ⇔ 插件装在被服务的 profile**，空界面只是空容器而非浏览器模式缺陷；**模型账号（API key）在 DSH_HOME 全局层跨 profile 共用**（web host 启动即自动加载 `llm-deepseek-account` 2 models，换 profile 无需重配 key）；web host 启动打印**带 token 的完整 URL**（信任栅栏实体，token 分发≈自答）。剩余待验：dshmarket 市场在 web profile 的安装入口、web host 长驻稳定性（§17-17）。④ **mobile 插件 UI 跨机实测通过（2026-11-22，用户）**：手机浏览器 + 另一台电脑浏览器连本机桌面版（`0.0.0.0:18787`，移动 token 门，401 JSON 已核）——**插件齐全、能正常用、mobile 里新建会话桌面端同步可见**（同一 desktop profile 大脑实锤）。**修正记录：此前"甲之下浏览器永远看不到大脑"仅对 `dsh web` 口成立，mobile UI 是甲的浏览器口**——D26「彻底遗弃 mobile-pkg」的前提失效待复审；待验：mobile UI 页面覆盖面（项目区/全局设置/插件配置深度）、D25 🎤 注入 mobile UI 主聊天输入框（负面先例：音色工坊浏览器半进不去）。
19. **服务器部署与组网端到端**（D14 已裁定：**Windows/Linux 统一 `dsh web`**，桌面端出局）：`dsh web`（web profile）服务化常驻 + pet-suite 装进该 profile + 桌宠/手机经公网域名 + HTTPS 反代访问，全链路实测。**硬基线（2026-11-22 核）**：`@deepseek-ai/dsh` engines = **Node ≥ 24.9.0**（npm view 实查）→ Linux 发行版下限 = glibc ≥ 2.28（Node 26 LTS 仍维持）：Ubuntu 20.04 LTS / Debian 10 起跑（**推荐 Ubuntu 22.04/24.04 LTS、Debian 12**——20.04/10 已停标准支持）；Windows = Win10 / Server 2016+（Node 26 LTS 基线，Node 24 LTS 可回退），推荐 Server 2019/2022。**服务器配置预算（本地 STT 已移出服务器，2026-11-22 裁定）**：最低 **2 vCPU / 2GB RAM / 20GB 磁盘**可跑，舒适 **2–4 vCPU / 4GB / 40GB SSD**；含 NotRainMeow（传输 B 自托管时）再 +1GB RAM。负载特征 = 单用户低 QPS + 全云 API 出站（DeepSeek / MiMo ASR / 翻译 / TTS / B 站弹幕 wss / QQ）+ 直播仅收弹幕不碰推流。**两端同为 `dsh web`**（Windows 用 NSSM/任务计划；桌宠拉起已于 D78/D95 退役，Linux 用 systemd），无图形会话要求；pet-suite 代码对宿主形态/OS **零敏感**，差异全在部署层（服务化方式、路径、`ffmpeg` 需 apt 补装——服务器侧是否真用到 ffmpeg 部署期核）。部署基线与步骤骨架已独立成文：**[服务器部署教程.md](服务器部署教程.md)**（v0.6 索引页）→ 按平台读 **[Linux部署教程.txt](Linux部署教程.txt)** / **[WindowsServer部署教程.md](WindowsServer部署教程.md)**。
20. **语音输入（D17）**：QtMultimedia（`QAudioSource`）在 PyInstaller 打包产物中的收集（音频后端 dll / media 插件）；独占全屏游戏下 RegisterHotKey 可达性、麦克风被游戏/其他程序占用时的表现（失败显式报错）。**带窗实机重点（2026-11-24 改版后）**：F9 开始→再按取消（录音丢弃、气泡收尾）；F10/F11 录音中直接结束并发送（气泡常驻到结果提示）；把「录音上限」调到 120s 后复测：到上限应**整段取消丢弃**（不截断、不进待发送、气泡说明）。
21. **STT 供应商实测**：OpenAI 兼容 `/audio/transcriptions`（Groq Whisper 免费额度 / SiliconFlow SenseVoice）与 Azure Speech 免费层的连通性、中文准确率与延迟（松开 → 首字 3–4s 预算）。
22. **STT 本地部署实测（D18）**：VibeASR.cpp Windows x64 实装——服务化形态（官方 HTTP server 还是仅 CLI/库 → 决定是否包薄壳）、本机中文 CER 与短音频（5–10s）延迟、静音/无语音段幻觉表现、常驻内存与 RTF、模型 1.58GB 在目标服务器的装载时间。
23. ~~**STT duet 转写实测（D19，先于 M3 语音实现）**：① `realtime_v2` 协议客户端能否从 duet host 半干净提取（依赖面、授权握手在哪）；② duet 服务器是否校验 fork 客户端（版本门 0.1.0–0.4.0、`publicServiceAuthorization`）；③ 录好的音频喂流式协议（VAD/分片节奏）的可行性与转写延迟；④ 免费额度与限流策略。结论决定 `SttProvider(duet)` 是否进链；不通过即跳过，MiMo 顶上。~~ ✅ **2026-11-23 消解（结论 = 否决）**：`tools/duet-stt-probe.mjs` 对活路由（`wss://duet-router-acc.router.dsh-duet.com/ws?protocol=realtime_v2`，Authorization 头带 `publicServiceAuthorization`）①②③④ 全通——握手/授权门放行、Int16LE 16k PCM 80ms 分片喂流无限流拒答；**但用户转写文本永不下行**：`response.output_text.delta` 是 avatar 回复、`audio_text_delta_v1` 是口型对齐文本，ASR 结果云端内部消费，协议面无出口 → **协议形状与 STT 用途不符，duet 环否决**（§11.3 已改链序；DEVELOPMENT.md 事实 40）。工程投入（协议提取/移植）免了，MiMo 顶上（D19 预案生效）。
24. **STT MiMo 实测（D19 兜底环→链首活测）**：**官方文档核对（2026-11-24，quick-start/usage-guide/audio/Speech-Recognition）**：现行模型即 `mimo-v2.5-asr`（此前"V2.5 已下线"的记载作废）；请求体只放 `input_audio.data`（无 `format` 字段）+ `asr_options.language`（auto/zh/en）；**Base64 编码后的字符串上限 10 MB（十进制）**——插件已加 4/3 膨胀拦截（`MAX_AUDIO_BASE64_BYTES`），8MB 原始 WAV 出网前被拒，240s≈7.68MB 恰在 10MB 边缘（以供应商受理为准）；限时免费与价格口径（用户口径 0.5 元/小时级）；中文短音频识别效果与延迟。**状态（2026-11-24）：key 已到位并全链打通，供应商侧被余额拦住**——`XIAOMI_API_KEY` 落入 `~/.dsh/.credentials.yaml` 的 `refs:` 段；插件 `ringApiKey()` 解析序 = 明文 → 进程环境 → 凭据文件（用户实测「宿主不把 refs 导出成进程环境变量」）；profile 落 MiMo 环（`mimo-v2.5-asr`，`apiKeyEnv: XIAOMI_API_KEY`）；活宿主 `/pet/v1/stt` 由 **401 invalid_key（key 为空）→ 402 insufficient_balance（key 已送达）**，402 按红线 7 透出 `502 stt-failed` 原文。**型号名 `mimo-v2.5-asr` 被端点受理到计费层（未见 model-not-found）；真实识别质量/延迟/上限/价格口径待用户充值后补测**（用户口径：STT/TTS 都是 2.5 系，账户无余额）。
25. **档级模型绑定的实现钩子（D20）**：`agent/pre-step` 或 preset 机制能否按档覆盖聊天模型（每轮/每会话级）；模型切换与 prompt 缓存的相互作用；TTS 绑定（供应商+音色）随档后的缓存键影响。
26. **QQ 语音接收实测（D21，M5）**：D61 已做实插件侧中段——silk-wasm 双向（自证往返）+ 三形态 record file 兜底（`base64://` 直读 / `file:///` 本地 / `http(s)://` 拉取）+ 非 silk 形态走 ffmpeg（D13 第①位协议端自带转码缺位时的兜底）。剩余待真机（NotRainMeow）：① 真实语音消息的 record file 形态（silk 原始 / 已解码 wav / mp3 / URL，决定走哪条兜底）；② silk 采样率实测（本刀按 QQ 惯例 24k 解码，若协议端给 12k/32k 流需在配置面开采样率键）；③ 语音时长上限与转写延迟观感（10MB/60s 双闸已设）；④ ~~官方 Bot 通道是否支持接收语音消息~~ **D142 已验证支持**（附件 `asr_refer_text` / `voice_wav_url`，任务书 §17-26 原「不支持则降级」裁定作废；真机剩余 = 实际字段形状与富媒体权限）。
27. **档级开关/频次的执行实测（D22，M1）**：按档裁剪工具表（§17-14 钩子复用）在开关关闭时是否稳定生效；频次计数器（每日上限）与冷却计时器的持久化、跨重启与跨自然日重置正确性；"未配置档 = 不可用"在各入口的提示路径。
28. **群聊节流与忙线抑制实测（D23，M5）**：多群并行时忙线窗口的**单群隔离**（群A 生成不影响群B）；单群频率上限计数正确；关闭能力指令的闸门丢弃命中率与漏网兜底（persona 开关状态）。
29. **窗口模型实测（D24，M2/M5）**：桌宠四对话并行生成不互阻、截图/识屏回复的朗读接入、朗读出队顺序；私聊绑档后首条消息自动创建会话（档不自动建）；换绑档后会话归属切换。
30. **阿里 Qwen-Audio-3.0/3.1-ASR 实测（D19 池，2026-11-24 接可选环；2026-11-25 配置化）**：✅ **已实现** `dashscope-multimodal` 形态（DashScope 同步端点 `.../services/aigc/multimodal-generation/generation`；请求 `input.messages[].content[].input_audio.data` + `parameters.format/sample_rate`；响应 `output.sentence.text` / `output.text`；Bearer `DASHSCOPE_API_KEY`）。**端点判定**：按用户提供的官方页面（`platform.qianwenai.com` 文档站，`cn-beijing.maas.qianwenaiapi.com`）处理，此前"聚合站不可生产"注记作废。**3.0 页面核对（2026-11-25）**：与 3.1 同协议，模型 id 换 `qwen-audio-3.0-asr-flash` 即可；另 Qwen OpenAI 兼容面不单列协议——用 `openai-chat` + compatible-mode 地址即可（原 `qwen-chat` 与 openai-chat 形状重复，2026-11-25 按用户口径删除）。**投递方式待活测**：页面示例仅公网 URL；同族 Qwen3-ASR 文档明确支持 Base64 Data URL，本实现按 data URL 发送（失败显式报错并降级）。**待测**：是否受理 data URL、中文效果、实际单价折算（3.1 token 制 vs 3.0 按秒）、RPM 600 与 5min/10MB 限制；`DASHSCOPE_API_KEY` 尚未存入 whale home 凭据（2026-11-25 核对）。
31. ~~**Web 语音输入按钮（D25，M3）**：输入框旁插槽名；填入输入框的实现机制；`getUserMedia` 的 secure context 行为；浏览器端 PCM/wav 采集质量。~~ ✅ **2026-11-24 消解（D35）**：插槽名 = `conversation.input.activity`；填入 = `inputActions.insertText(text, inputActions.captureInsertion())`（冲突返回 false）；鉴权 = `ctx.connection.requestRejection({headers})` 返回 undefined 即浏览器已认证（Bearer 走另一路）；采集 = `MediaRecorder` → `decodeAudioData` → `OfflineAudioContext` 重采样 16k → PCM16 WAV（与插件侧 `parseWavHeader` 同口径）；client bundle 是 `/plugins/??…` 虚拟路径，**相对 import 404**，包内资产须由 host 以绝对路径提供。**已核（2026-11-22）：`dsh web` 原生 `--tls-cert/--tls-key` 可直喂证书；D177 起改用 Nginx 反代 + 域名 SSL，DSH 本身不配证书。** 真实麦克风采集质量待带窗实机（IAB 默认拒绝麦克风）。
32. **SMTC 副作用核查（M2/M4 桌宠改造期）**：`click_sound` 的 **QMediaPlayer 池**（压缩音效 fallback；TTS 合成产物 mp3/ogg 疑似复用同池播放——`base.py` 只出文件，播放调用链未完全追完）在 Qt 6 Windows 后端是否向系统媒体会话**注册**（表现：音量弹窗/正在播放出现桌宠条目；**键盘媒体键（播放/暂停）可能指向桌宠朗读而非音乐**——最实际的困扰源）；如注册，评估观感影响与抑制方案（首选：TTS 播放改 `QAudioDecoder`+`QAudioSink` 裸流管线，绕开播放器语义——音效层 winmm 直放已证明此路无注册）。背景（2026-11-22 更新）：music 模块已裁定摘除（§14.4）→ **全项目不再有对 SMTC 的有意使用**；winmm 直放音效 / QAudioSource 录音 / TTS 合成层 / DSH 全侧（Linux 无 SMTC）均不涉及。
33. **带窗实机验证（D47/D48，2026-11-26）**：① F9 双击确认（首击只提示、600ms 内第二击开录、超时后再按不算确认）；② 全屏穿透（全屏游戏/视频出现时桌宠可见但点不到，退出即恢复可点；与「全屏时自动隐藏」同开时**隐藏优先**——D50 修正，需按新口径复验）；③ 「不出现在截屏/录屏」（Win+Shift+S 截图、Xbox Game Bar 录屏、OBS 窗口/显示捕获里桌宠消失；关掉后恢复；确认 Win10 2004+ 上 `SetWindowDisplayAffinity` 返回成功）。三条都依赖真实窗口与前台全屏应用，offscreen 只能验证到调用形状。
34. **Web 朗读完整验收（D59，2026-11-29）**：代码与链路已全通（插槽注入/错误路径/组件显隐真浏览器实测；本机两轮聊天因 MISSING_CREDENTIAL / ACCOUNT_QUOTA 失败，无成功助手回复可挂按钮），待 ① DSH 账户额度恢复 ② tts row 配置 ≥1 环供应商后复验：点喇叭 2–4s 出声、二次点击 <200ms（缓存命中）、>600 字回复分段连播不截断、失败路径按钮旁显式报错；③ 手机浏览器 + 公网域名 HTTPS 朗读（§17-7）随部署期。
35. **QQ OneBot 11 真机联调（D60/D61，M5 后续刀前置）**：mock 端到端已全通（连接/主人私聊回复/群 @ 静默丢/failnext 显式留痕，`test/fixtures/onebot-mock.mjs`；D61 增语音注入与 record 回执落地）；**D61 语音链活宿主实测已通**（SAPI→silk 样本 → funasr-local 转写进会话、群语音 at-required / D22 未绑档闸门序、生成错误分支不语音化；真浏览器语音字段渲染+保存往返）。待 NotRainMeow 实机部署后：① 真实协议端握手与 token 鉴权（Bearer/`?access_token=` 双写哪路生效）；② 真实事件形状复核（CQ 码 vs segment 数组、@ 的 qq 字段类型、heartbeat 间隔）与语音形态对比（§17-26）；③ 群 @ 触发 / 冷却 / 窗口 / 群语音限频的真实群实测（§17-28）；④ 管理员 QQ 换用户真实号码（E2E 用测试号 10000）；⑤ 生成额度恢复后全链成功回复 + **语音输出 record 路径**（TTS 链配好后：mp3→silk→record 回执落地核验，当前单测已用真 ffmpeg 全覆盖）；⑥ 反向 ws 服务端形态（NotRainMeow 若只支持反向 ws，需在插件侧补服务端——M5 后续刀裁定）；⑦ DM 入口（`dm:<qq>`）绑档策略与 `unboundNotice` 提示观感。
36. **B 站弹幕接入风控解决路径（D66，live 插件半的端到端前置）**：2026-11-29 实测（§13.1 / §9 #62）：`room/v1/Room/room_init` 匿名直通；`getDanmuInfo` **强制 wbi 签名**（w_rid/wts/web_location，配方按 bilibili-API-collect 已实现并与真浏览器抓包对照验证）；但**纯服务端匿名请求仍被 -352 指纹级风控拦截**——判别矩阵：同签名 URL 浏览器（真 cookie + 浏览器 TLS）回放 code=0、Node（无 cookie / 主站引导 buvid3 / 完整浏览器 cookie 含 bili_ticket+gaia-vtoken）全部 -352 ⇒ 拦截在客户端指纹层，cookie/签名不可救。**可行解待用户裁定**：① 桌宠半（下一刀）由桌宠 webview/用户浏览器侧取得 danmu_info（token+host）传给插件（贴合「桌宠=壳 + 唯一投递面」架构）；② 服务端补 bili_ticket + gaia-vtoken 引导链（bilibili-API-collect 有记录，成本高且可能仍被 TLS 指纹拦）；③ 接受现状：live 连接显式报错待风控放宽（风控随 B 站策略波动，签名链已就位，环境可用时即通）。**裁定前 live 生成链 E2E（弹幕→三窗→谢礼→落会话）以单测 312 全绿为准，活宿主实测到「显式 -352 报错 + 退避重连 + 在线门/计数/配置页往返」为止。****D74 探针补判（2026-11-30）：可行解 ① 证伪**——同一新鲜签名 URL 双栈实测，Node/OpenSSL -352 且 **Qt/schannel（桌宠 QNetworkAccessManager，Windows 系统级 TLS）同样 -352** ⇒ 非浏览器指纹全灭、token 中继不成立；可行解 ② 此前已实测带全浏览器 cookie 的 Node 仍 -352（引导链不救指纹层）。**③ 守候模式已落地（D75，2026-11-30）**：-352 失败切分钟级慢速退避（1/2/5/10/15 分钟独立分账），ws 一旦建立即长连接不再受指纹风控——间歇窗口出现时自动抓住；`patrolling`/`nextRetryAt` 上状态面；浏览器扩展（量级不同）未立项。**④ 浏览器接力已落地（D76，2026-11-30）**：唯一指纹关卡 getDanmuInfo 在用户浏览器直播间页面是同站调用天然放行——控制台脚本（客户端按配置生成，60s 续喂）把 token+host 经 `POST /pet/v1/live/bridge` 喂宿主，Node 直连弹幕 ws（解析/闸门/生成全链零改动）；房号显式匹配、auth 失败即弃回退常规链、守候模式共存兜底；裁定四条见 §13.1 D76 小节。**live 生成链 E2E 以单测 338 全绿 + 活宿主 patrolling 态为准；弹幕端到端 = 接力喂 key 或风控窗口二者其一，另需 LLM 额度恢复。**
37. **QQ 官方 Bot 真机联调（D70，M5 收尾的前置）**：✅ **2026-11-30 真机第一轮全通（用户真实凭据，实录见 fork-deltas D70 / §9 #68）**——token/网关/Identify connected（**intents `1<<25` 无需额外申请**，钉住 §9 #68 待验证点①）+ 心跳 op1→op11 正常 + `code=4009` 会话关闭退避自愈；首条真实私聊全链：openid 状态卡捕获 → D22 未绑档静默丢（零自动建档）→ 入 ownerOpenids 后 owner 命中 `qq-private` → prompt 落 DSH 会话 → LLM 生成撞已知额度外因 → 「生成失败：…」显式文本 HTTP 200 发回用户 QQ（**传输层端到端闭环实证**）。**余项**：额度恢复后成功回复落 QQ；群 @ 全链（群入口绑档后）；`/pet 状态` 命令直达真机（mock E2E 已验）。

---

## 18. 与 v0.1 的差异

| 项 | v0.1（废弃） | v1.0（本稿） |
|---|---|---|
| 服务端 | 自建云服务器 + FastAPI + PWA | DSH 本机（PC 常开） |
| 人格归属 | 服务器 persona-engine | DSH agent preset |
| 手机入口 | 自建 PWA | **手机浏览器 + 公网域名 HTTPS 反代（D26/D177；Mobile App 弃用）** |
| 记忆 | 自建三层库 | DSH 会话 + core 记忆 row |
| 视觉 | 服务器配置 | 插件独立配置 + 视觉路由 |
| 主动搭话 | 有 | 桌宠模块**删除**（D7）；R26 起由插件侧重做——调度与生成在 DSH，桌宠只取件呈现 |
| 文件解读 | 服务器管线 | 附件上传通道 |
| 组件 | 单体服务 | 一个 bundle + 4 个 row |
