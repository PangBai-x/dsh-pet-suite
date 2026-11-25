# fork-deltas · 桌宠 fork（vendor/dsh-pet-indesktop）改动台账

> 上游 `MerZlin/dsh-pet-indesktop` v4.4.0（remote `upstream`，只 fetch 不 merge/push）。
> 本文件按时间序记录**每一条** fork 对 vendor 的改动：改了什么、为什么、上游合并时
> 怎么处理（rebase 保留 / 上游已自带则弃）。改 vendor 源码的每笔提交都要在这里补一条。

## 版本方案

- fork 版本号：`v4.4.0-whale.N`（`pet/__init__.py`），每合并一笔功能改动 +1。
- upstream LICENSE（MIT）原样保留。

## Deltas

### D27 · 音乐模块整体摘除（2026-11-23，v4.4.0-whale.1）

> **vendor commit**：`2640cdb5`（main，本地；upstream remote 只 fetch 永不 push）

**动机**：DSH 原生形态下桌宠是瘦壳（渲染 + 播放 + 触发），音乐联动（歌词/唱歌/
播放器启动）是上游的整块独立功能域，DSH 侧没有对应角色（后续"听歌识曲/点歌"
若做，走 DSH 工具而非桌宠本地 SMTC）。设计稿 §14.4 D27 明确摘除，执行放 M2。

**执行口径**：设计稿写的是「feature 门控先关 → 删除」两步；实际合并为**一笔原子
改动**。理由：门控关闭期（不删除）会产生一段"功能域存在但永不激活"的过渡态，
gating 测试（`_freeze_all_but("music")` 系列 9 条）专门锁这个过渡态的行为——既然
终态是删除，过渡态测试就是死代码，保留只会让测试面虚胖。删除 + 测试同步撤 +
一次全量回归，语义上等价且可一次验收。

**内容**（终态 80 文件 +371/−15914：pet 源码 25 改 + 9 删、测试 39 = 15 删 + 24 改、requirements 1、scripts 1 删、vendor 文档 4：README/AGENTS/DEV-HANDOVER/INDEX+报告）：

- 删 `pet/music/` 整包 9 文件（detect/foobar/lyric/lyric_controller/now_playing/
  players/settings/title/`__init__`）。
- 摘接线：`features.py`（music FeatureSpec + MIGRATION_BASELINE 条目）、`app.py`
  （播放器路径预热链）、`config.py`（music 9 键：默认值/白名单/归一化/清洗器）、
  `window.py`（SING_ANIM + 唱歌定时器链）、`window_alerts.py`（检测四函数）、
  `window_optional_services.py`（歌词四件套）、`overlay_shell.py`（_MusicSingChain +
  歌词宿主 + 退出步骤）、`sprite_behavior.py`（唱歌续播）、`sprite_menu_facade.py`
  （音乐宿主面 + 菜单整组隐藏）、`context_menus/{registry,icons,shared}.py`
  （9 注册动作 + 音乐建造器块）、`settings_pet_controls.py` + `modern_settings_dialog.py`
  （控件/组装/保存链；设置页「显示与音乐」标签收敛为「显示」，标签键
  `display_music` → `display`）、`menu_templates/modern-default-v1.json`（音乐子菜单节点）。
- 依赖面：`requirements.txt` 摘 `pycaw` + `winrt-Windows.*` 5 条；`comtypes`
  从「pycaw 传递依赖」改为**直接声明**（`pet/tts/sapi.py` SAPI 语音报时仍消费；
  测试 `test_runtime_dependencies` 的 TRANSITIVE_ALLOWED 白名单条目同步撤）。
- 附带产品修复：`settings_widgets.sidebar_content_width` 对 `Ignored` 尺寸策略
  同 Expanding 口径（版本 footer 不再撑宽侧栏）——fork 版本号 `v4.4.0-whale.1`
  比 upstream 长，实测会把侧栏从 200px 顶到 212px。footer 自身加 `Ignored` 策略。
- 测试面：删音乐专属 15 文件；修 24 文件（gating 块 725-1206 摘除、menu_layout
  播放器节整删、pet_tabs/ia_first_cut/page_guide 标签收敛改写、config_schema
  music_player_paths 5 用例撤、lifecycle raiser 换目标、desktop_pet_features 根菜单
  清单摘「音乐」、update_feature 版本解析改走产品 `updater.version_parts` 等）。
- 复查追加清理（2026-11-23 晚）：`scripts/bench_music_lyric_align.py` 整删（被测
  对象已不存在，运行必炸）；vendor README 顶部 fork 注记、vendor AGENTS.md 摘
  music（feature 清单 + 代理指引的 `pet/music/lyric.py` 路径）、DEV-HANDOVER 依赖表
  pycaw→comtypes、chat_reply_voice/http_util 两处 docstring 对已删歌词链的表述修正
  （均行为零改动，针对性复跑绿）。

**验证**：ruff 全绿；全量 pytest（offscreen）相对基线零新增失败（基线 4 failed
均为环境/数据性失败：balance 节日数据 2027 元旦已收录 ×2 + memory 归档 round-trip
上游既有 ×2，详见 PR 报告）。导入性能：`import pet.app` 761ms → 453ms（-40%）。

**上游合并预案**：upstream 若重构音乐模块，先看本条；upstream 若改设置页标签
结构（`display_music` 键），需人工对齐我们的 `display` 改名。

### D28 · DSH 原生后端接入（2026-11-23，v4.4.0-whale.2）

> **vendor commit**：0df94787（Slice1 WIP）+ 9db18b33（M2.3 完成提交，main）

**动机**：桌宠是瘦壳（渲染+播放+触发），对话大脑在 DSH（dsh-pet-suite 插件
`/pet/v1`，M2.2 已交付 SSE 管道）。设计稿 §14.2 改造表第一行：`pet/chat/`
抽出后端接缝、新增 DshBackend（HTTP+SSE）、不保留本地 provider 回退。

**内容**（14 文件，+746/−8）：
- 新增 `pet/chat/dsh_backend.py`：`SseFrameParser` 增量帧解析 + `map_sse_event`
  纯映射（token→正文增量 / tool→StreamEvent('status') / done→收尾 / error→显式
  报错）+ `extract_user_text`（只发最新一条用户文本，历史留在 DSH）+
  `DshProvider`（provider 兼容 stream 生成器，ChatService._Worker 零改动）+
  `fetch_history`（GET messages 投影）+ `chat_provider_for` 工厂。
- `models.py`：`DshSettings` 连接面（enabled/base_url/token/entry）+
  `ChatSettings.dsh` 字段（chat 节是 config 特例键，机制零改动）。
- 三个 ChatService 实例化点（主窗/旧窗/快速对话）注入
  `chat_provider_for(settings)`：dsh.enabled → DshProvider（无本地回退）。
- `widgets.py`：`_refresh_history_from_dsh()`——开窗拉 DSH 最后一页覆盖本地
  缓存（红线 6：只读缓存绝不回写），失败显式降级缓存 + 空态标注。
- `ai_settings_page.py`：设置页新增"DSH 连接（原生后端）"区（红线 8 连接面）。
- 设置治理登记配套 7 文件：`modern_settings_dialog.py`（ai_sections claim 三行）、
  `config.py`（`_default_chat_data()` 补 `chat.dsh` 子节，token 凭据不进默认值）、
  `settings_default_marks.py`（行→配置键映射 ×2）、`settings_page_guide.py`
  （群组描述 ×1）、`test_settings_copy_lint.py`（白名单豁免 ×3）、
  `test_settings_default_marks.py`（NO_DEFAULT_ROWS + dsh_token）、
  `test_chat_subsystem.py`（桩工厂签名对齐 provider 参数）。
- 测试：`tests/test_chat_dsh_backend.py` 25 条（SSE 解析/映射/HTTP 桩端到端/
  取消/鉴权/历史投影/工厂选择）。
- 版本 `4.4.0-whale.2`；PR 报告 docs/PR-REPORT-DSH-BACKEND-2026-11-23.md
  （INDEX 已登记）。

**刻意不切**：文件识别/截图提问/看看屏幕仍走本地 provider——图片上 DSH 需要
M3 附件通道（POST attachments），M2.3 不动；四窗并行（D24）结构成立（各自
独立 ChatService/worker 线程；主窗+快速对话共用 pet-ai 会话）。

**验证**：ruff 全绿；dsh 专项 25 + chat 域回归 123 全绿；对真实宿主实测
health/会话解析/SSE 流式/人格回复/历史拉取/断线降级全通。全量 pytest 终值
**4 failed / 8619 passed / 16 skipped，与基线逐一同类零新增失败**（拆分跑法：
全量 --ignore=test_chat_themes.py 4/8599/16 + themes 单独 20 passed；全量进程
3 次在 themes 用例原生崩溃 = 上游 session_store 写线程环境性 flake，隔离运行
全绿，判定与拆分依据见 PR 报告回归表）。

**上游合并预案**：上游若重构 ChatService/provider 接口，先看本条；
`chat.dsh` 配置节随 ChatSettings.to_dict 往返，上游加键不冲突。

### D29 · 基线测试修零：两条上游"定时炸弹"拆除（2026-11-23，whale.2 后补）

> **vendor commit**：d063561b（whale.2 之后的测试修复提交，main）

**动机**：全量回归基线长期挂着 4 failed（balance ×2 + memory 归档 ×2，一直
登记为"环境/数据性失败"）。M2.3 收尾后定性：**全部是测试断言过期，产品代码
零缺陷**——
- balance ×2：上游断言写死「2027 起 lunar-python 内嵌安排表无数据 → 降级
  星期规则/未知」，但库更新后 2027-01-01（元旦节）已入库，定时炸弹按时引爆。
- memory ×2：测试假时钟写死 2026-10-21，而 `load()` 视图层（`_normalized_entry`）
  按设计用**真实墙上时钟**对 topic 做 14 天隐式过期——过期线 2026-11-04 一过，
  解归档断言恒假（逐步复现核实：盘上数据全程正确，纯视图层）。

**修法**（纯测试改动，`tests/test_balance.py` + `tests/test_memory_recall.py`，
产品代码零改动）：
- balance：新增 `_beyond_table_year()`——公共 API 逐年探测内嵌表边界（元旦
  每年必是放假日，问 1 月 1 日即可），两条用例改为对边界年之后的年份断言
  降级语义（星期规则按边界年元旦实际星期几分峰谷分支）；**以后库扩表不再炸**。
- memory：两条用例的假时钟从写死日期改为锚定 `datetime.now().astimezone()`，
  相对运算（过期 15 天等）全部保留；测试内文档注明定时炸弹成因。

**验证**：`pytest tests/test_balance.py tests/test_memory_recall.py` → **74
passed**（含两文件其余用例，无连带破坏）；ruff 全绿。全量基线 4 failed →
**0 failed 预期**（下次全量回归核实）。

**上游合并预案**：两条修法可直接提给上游（写死日期/写死库数据边界是同类
反模式）；上游若重构 `statutory_holiday_name` 或 `_normalized_entry` 的过期
语义，先看本条。

### D30 · M3.1 附件平台探针（2026-11-23，pet-probe 扩展 + spike）

> **vendor commit**：无（纯 workspace：pet-probe + 文档）；探针载体 = pet-probe profile

**动机**：M3.1 附件通道开工前，设计稿 §18 预留的待验证项「`attachment-local`
表面未确认 → 先做最小上传实验，再定协议」。文献面（随包 d.ts + capability-seams
服务表）+ 运行时面（探针路由对活宿主）双管齐下。

**内容**（pet-probe/package）：
- `index.js`：M3.1 debug 面——`GET /pet-probe/debug/services`（fileUploads /
  attachments / sessionController 服务面枚举，只读反射）+ `POST /pet-probe/debug/
  attach-explore`（对枚举出的服务做 JSON-args 最小调用实验；`{"$base64"}` 还原
  Buffer；结果 Buffer→head 截断安全 JSON 化）；独立前缀避开与 pet-suite 的
  `/pet/v1` 遮蔽（事实 39：prefix 分发单胜者，两个方向都实测）。
- `shared.js`：`normalizeConfig` 增 `allowUploadProbe`（写实验门，默认 false）、
  `legacyRoute`（/pet/v1 旧面开关，与 pet-suite 共存时必须关，默认 true）。
- spike profile（pet-probe）：probe 以 link 依赖 + bundle 登记进 profile
  package.json（此前 node_modules 只有 pet-suite——M2.2 重装时 probe 丢失）；
  覆盖层 `allowUploadProbe: true / authMode: open（仅本机）/ legacyRoute: false`，
  **M3 收尾时关闭 attach-explore 与 open**（探针代码内已注记）。
- 附带发现：带图 user 行在 pet-suite 消息投影里 `text` 空 + `attachments` 计数
  （M3.2 fetch_history 投影要适配）；llm ContentBlockMap「当前适配器 text-only
  输出 → 只有 user 消息可带图」。

**验证**：probe 11/11 测试绿；端到端实验全通——`saveImage({data, mediaType,
name})` → `ImageAttachmentRef{attachmentId:'sha256:…', width/height/bytes 实测}
→ prompt content 直通 `{type:'image', attachment}` → 模型回复准确报出
「probe-1x1.png（1×1 PNG，sha256 以 c414… 开头）」。协议定稿写入设计稿 §5
附件行 + DEVELOPMENT.md 事实 38/39；§18 两条待验证项消解。

### D31 · M3.1 附件通道·插件侧（2026-11-23，pet-suite）

> **vendor commit**：无（纯 workspace：pet-suite）；前置 = D30 探针 + 设计稿 §5 修订

**内容**（pet-suite/package 4 文件 + 测试 1）：
- `model.ts`：附件协议纯函数层——`sniffImageMediaType`（PNG/JPEG/GIF87a/89a/WEBP
  魔数嗅探，不信任客户端自报类型）+ `validateAttachmentUpload`（JSON+base64 体；
  base64 规范化往返校验拒垃圾输入——Node 解码宽松会静默跳非法字符；10MB 上限；
  name 剥路径分隔/控制字符，不解释为路径）+ `validateAttachmentRefs`（≤5/条、
  ref 形状校验）+ `buildPromptContent`（text 前置 + 附件块按序）。
- `wire.ts`：`matchAttachmentsPath`（/pet/v1/sessions/{id}/attachments 匹配）。
- `hostservices.ts`：`AttachmentsServiceLike`（saveImage/saveFile 结构类型，
  M3.1 探针实签）+ `HostContext.attachments`；`prompt` content 类型放宽为
  text/image/file 块。
- `api.ts`：`POST /pet/v1/sessions/{id}/attachments`（校验 → 映射外 404 / 解绑
  409 / 存储缺失 503 → saveImage/saveFile → **201 返回宿主 ref 原样**；readBody
  上限放宽到字节上限 ×2 容 base64 膨胀）+ `POST messages` 增 `attachments?` 引用
  字段（直通 prompt content，幂等/token 门零改动）。
- `test/attachments.test.mjs` 18 条（嗅探 5 + 上传校验 7 + 引用块 3 + content
  组装 2 + 路径匹配 2）；全套 **76/76 绿**（58 旧 + 18 新），tsc 干净。

**验证（活宿主，pet-probe profile）**：`POST attachments` 201 + ref
（`sha256:c414…`，同内容同 ID = 内容寻址复现）→ `POST messages` 带
attachments → SSE token 流 → 模型回复「附件文件名是 **pet-1x1.png**」→
GET messages 投影 `attachments` 计数正确。**已知形状**：带图 user 行在消息
投影里 `text` 空（`attachments` 计数在 assistant 行）——M3.2 fetch_history
投影要适配（图片占位渲染）。

**刻意不做**：multipart 面（桌宠自有客户端，JSON+base64 足够；§5 修订记录
理由）；fileUploads 暂存流（web 客户端通路，插件直通 saveImage/saveFile 更短）。

### D32 · M3.2 附件通道·桌宠侧（2026-11-23，vendor whale.3 + pet-suite 投影修复）

> **vendor commit**：见 vendor 仓库 main（whale.3 提交）；前置 = D30 探针 + D31 插件侧

**内容**：
- **pet-suite 投影修复**（真 bug，M2.2 起带病）：`wire.ts projectEvent` 对
  user/message 读 `data.message.content`，但会话日志实证 user/message 的
  content 直挂 `data.content`（与 assistant 的 message 包装**不对称**）——桌宠
  历史里 user 行全部渲染成空的根因。修复 + 宿主注入行（source.kind≠user，
  time-context 等）跳过 + 附件块计名透出（`attachmentNames`）。测试 +3（79/79）。
- **vendor `dsh_backend.py`**：`parse_user_message`/`_parse_data_url`（OpenAI
  多模态 data-URL 块解析，非图片/非内联跳过）+ `extract_user_text` 支持块内容
  （原来带图消息在 DSH 模式直接报"没有可发送的用户文本"）+ `upload_attachment`
  （M3.1 协议，name 按 mime 推导）+ `stream()` 多模态接缝：data-URL → 上传 →
  引用随 messages 直通（**调用方零改动**——主窗 `image_payloads()` 产物即输入）+
  `fetch_history` 占位渲染（`[图片 {name}]`；纯图行不跳过）。
- **vendor `file_interpret/__init__.py`**：dsh.enabled → `chat_provider_for`
  （DshProvider，无本地回退）+ 本地 api_key 门跳过（大脑在 DSH，红线 8）；
  service_factory 无参契约保持（测试替身兼容）。
- 版本 `4.4.0-whale.3`。

**验证**：插件 79/79（wire +3）；vendor dsh_backend 32（+7）+ file_interpret
22（+1）+ chat_subsystem 149 全绿，ruff 全绿。**活宿主全链路 ×2**：①
fetch_history 占位（`[图片 pet-1x1.png]`，time-context 噪声行消失）② stream
data-URL→上传→引用→SSE→模型准确回复附件名（`**image.png**`）。

**上游合并预案**：wire.ts 投影修复值得反提上游（user/message 事件形状）；上游
若改 ChatService provider 构造签名，先看本条 file_interpret 的例外分支。

### D33 · M3.3 语音通道·插件侧（2026-11-23，pet-suite）

> **vendor commit**：无（纯 workspace：pet-suite）；前置 = §17-23 duet 探针（否决）+ D19 三次修订链序

**前置实测（§17-23，改写链序）**：`tools/duet-stt-probe.mjs` fork 客户端直连
duet 活路由——连接面全通（授权门放行 / PCM 80ms 分片喂流无限流 / 不限单会话），
**但用户转写文本永不下行**：`response.output_text.delta` 是 avatar 回复文本、
`audio_text_delta_v1` 是口型对齐文本，ASR 结果云端内部消费不出协议面 → **duet 环
否决**（D19 预案「实测失败自动跳过该环」生效），链首落 `openai-chat-audio`。
设计稿 §11.3/§17-23/§17-24 已同步修订；事实 40/41 落 DEVELOPMENT.md。

**内容**（pet-suite/package 5 文件 + 测试 1）：
- `stt.ts`（新）：SttProvider 链——`parseWavHeader`（RIFF/PCM 44 字节头，桌宠
  录音直进校验）+ `transcribeChatAudio`（主形态：`chat/completions` +
  `input_audio` base64 data URL，wav 直进；**单轮纯转写纪律**：一条 user 消息、
  无历史、只取 `choices[0].message.content`，防润色污染人格管线）+
  `transcribeWhisper`（备形态：手拼 multipart `/audio/transcriptions`，Groq/
  SiliconFlow 形状）+ `SttChain`（按序降级；空链显式配置错误；全链失败聚合
  报错，红线 7）；`MAX_STT_BYTES` 8MB（60s 16k wav ≈1.9MB，≥2 倍裕量）。
- `config.ts`：`sttChain` 从 M1 字符串占位升级为 `SttRingBinding[]`（环对象
  `{id, baseUrl, apiKey, model}`；遗留字符串环当未配置过滤——无环参数不可用）。
- `wire.ts`：`matchVoicePath`（/pet/v1/sessions/{id}/voice 匹配）。
- `api.ts`：`POST /pet/v1/stt`（纯转写，不入会话——M3.4 Web 语音按钮消费）+
  `POST /pet/v1/sessions/{id}/voice`（语音输入：STT → 转写作为用户消息 →
  SSE 同 messages；`screenshot?` 可选同条进视觉路由（M3.1 附件协议复用）；
  幂等同 messages（client_msg_id? 缺省 `crypto.randomUUID()`）；错误分级——
  400 invalid-audio / 413 audio-too-large / **503 stt-unavailable（未配置，
  用户可修复态，与供应商失败分离）** / 403 stt-disabled（D22 闸门）/ 422
  stt-empty / 502 stt-failed；**STT 失败显式报错不入会话**，红线 7）。
- `core.ts`：`sttGate/sttCommit` 接线到 `PetCoreServiceImpl.checkSlotFrequency/
  commitSlotFrequency('stt')`——D22 频次按入口所属档计，**识别成功才 commit**
  （失败不计次）。
- `test/stt.test.mjs` 11 条（WAV 解包 2 + chat-audio 形态 3 + whisper 形态 1 +
  链降级 3 + 配置形状 1 + 上限 1）；全套 **90/90 绿**，tsc 干净。

**验证（活宿主，pet-probe profile）**：真 WAV（SAPI 16k mono）POST
`/pet/v1/stt` → **503 stt-unavailable**（空链，语义正确）；`/voice` 同语义；
垃圾字节 → **400 invalid-audio**（parseWavHeader live 路径）。供应商活测
（MiMo）被阻塞——`~/.dsh/.credentials.yaml` 无 `XIAOMI_API_KEY`（事实 41），
待用户提供后跑 §17-24 全项（型号/上限/价格/中文效果）。

**刻意不做**：duet 环（§17-23 否决）；whisper 备形态活测（无供应商账号，
适配器形状已单测覆盖）；音频压码（wav 直进，MiMo 原生收）。

**待续项**：M3.3 vendor 三热键 F9/F10/F11 + `QAudioSource` 录音（`whale.4`）；
M3.4 Web 语音按钮（D25，消费 `/pet/v1/stt`）。

### D34 · M3.3 语音通道·桌宠侧（2026-11-24，vendor whale.4）

> **vendor commit**：见 vendor 仓库 main（whale.4 提交）；前置 = D33 插件侧（`/voice` + `/stt`）+ D17 三热键定稿

**内容**（vendor 16 文件 + 测试 2 新）：

- **`pet/voice_input.py`（新，~470 行）**：语音输入编排层——`pcm_to_wav`
  （标准 44 字节头，16k 单声道 16bit）+ `VoiceStateMachine`（idle→recording→
  pending→sending；**纯逻辑零 Qt**：待发送中再按录音 = 覆盖上轮（D17 不设取消键）、
  发送中 F10/F11 显式拒绝、失败回 pending 音频保留可重试）+ `VoiceRecorder`
  （`QAudioSource` push 模式接缝：`source_factory` 注入，生产
  `qt_audio_source_factory`（16k mono Int16，默认输入设备，无设备/占用显式报错）；
  60s 上限按字节截断自动停；`pause_hook`/`resume_hook` 防漏音）+ 
  `VoiceInputController`（三热键回调 → 状态机 → 截图/provider/SSE → 气泡/朗读；
  发送可走工作线程，结果信号回 GUI 收口）。
- **`pet/chat/dsh_backend.py`**：`send_voice(audio, screenshot, cancel_event)`
  → `POST /pet/v1/sessions/{sid}/voice`（JSON+base64；截图同条进视觉路由）+
  SSE 消费环提取为 `_consume_sse`（stream / send_voice 共用，零行为变化）；
  空音频本地拒绝不出网；插件 503/403/422 与 SSE error 帧全部走 `DshBackendError`
  显式冒泡（红线 7）。
- **`pet/hotkeys.py`**：ACTIONS/ACTION_LABELS 增 `voice_record` /
  `voice_send` / `voice_capture_send`（配置键 `hotkey_voice_record` /
  `hotkey_voice_send` / `hotkey_voice_capture`）。
- **`pet/hotkey_spec.py`**：**裸 F1..F24 放行**（D17：F 区约定俗成不参与打字，
  吞键代价设计已接受）；裸字母/数字/其它命名键仍一律拒绝（原灾难纪律不动）；
  `canonical` 零修饰只对 F 区给规范写法。`parse` 单 token 分支先行判定。
- **`pet/settings_hotkeys.py`**：`chord_to_text` 对裸 F 键放行（与 parse 同口径）；
  三条 hint 文案（**无黑话**——copy lint 实测抓过 "DSH"/"AI"，改成"桌宠的大脑"）。
- **`pet/config.py`**：三键默认 `F9`/`F10`/`F11`；外部合并白名单 + 载入归一化
  循环补三键。
- **`pet/features.py`**：新 `voice_input` FeatureSpec（声音组、batch 3、
  requires chat、MENU_LESS（唯一触发面 = 三热键）、needs_network）；
  `MIGRATION_BASELINE` 增 `voice_input`（升级继承；新装默认关 = 不注册热键不吞键）。
- **`pet/voice/chime_service.py`**：`pause_for_recording` / 
  `resume_after_recording`（录音期间扬声器闭嘴：停当前段 + 四道出声闸全压住，
  含交互应答；与免打扰语义刻意不同——不进暂存、结束不补播）；类级
  `_recording_pause = False` 默认（替身 `object.__new__` 也有定义）。
- **`pet/app.py`**：`_VOICE_HOTKEY_ACTIONS` 双守（模块停用 → 不注册 + 回调早退）；
  `_apply_global_hotkeys` 空值不进绑定表（表 = 实际注册内容）；三回调 +
  懒建控制器（provider 读 `chat_settings().dsh`，**未启用 = 显式提示不出网**；
  截图 `vision.capture_screen_bytes`；朗读跟「助手回复朗读」门；气泡走 overlay）；
  退出收口 `shutdown()`。
- **`pet/__init__.py`**：版本 `4.4.0-whale.4`。

**验证**：
- 新增 `tests/test_voice_input.py` 20 条（WAV 头 1 + 状态机 5 + 录音器 6 +
  控制器 8）；`test_hotkeys.py` +9（裸 F 解析/拒绝面/canonical/normalize/
  ACTIONS/apply 全链/默认值/录入框）；`test_chat_dsh_backend.py` +6
  （send_voice 端到端/截图/HTTP 错误/SSE error/空音频/断流）；
  `test_feature_modules_gating.py` +1（voice_input 停用 → 不注册不吞键）。
- 受影响面全绿：features / feature_activation / settings_features /
  config_schema / voice_chime_service / settings_copy_lint / hotkeys /
  dsh_backend / voice_input = **286 passed**；ruff 全绿。
- 活宿主（pet-probe profile）：`DshProvider.send_voice(hello.wav)` →
  health OK → 会话复用 pet-ai → 插件 **503 stt-unavailable** 中文 detail
  原样冒泡（全链路到达 + 显式报错语义；STT 供应商活测待 `XIAOMI_API_KEY`）。
- 全量 pytest 拆分跑法结果见 vendor PR 报告（`docs/PR-REPORT-VOICE-INPUT-2026-11-24.md`）。

**已知边界**：真实麦克风采集与 RegisterHotKey 吞键实测需带窗 GUI 实机
（`QAudioSource` 在 offscreen 无设备，测试全走替身）；`QAudioSource` 在
PyInstaller 产物中的收集（§17-20）已由既有 `--collect-all PySide6.QtMultimedia`
覆盖，实机点按随 M3 验收一并做。

### D35 · M3.4 Web 语音按钮（2026-11-24，pet-suite 浏览器半）

> **vendor commit**：无（纯 workspace：pet-suite）；前置 = D33 `/pet/v1/stt` + D25 定稿

**开工前的平台调查（两个新事实，改写 D25 实施路径）**：

1. **DSH 发行包里带实验性语音输入 bundle（默认不启用）**：`app.asar` 内
   `@deepseek-ai/dsh-experimental-voice-input-bundle` / `-client-ui-voice-input` /
   `-speech-to-text` / `-api-speech-to-text` / `-speech-to-text-sensevoice` 均为
   `0.2.2-rc.5`，npm 有 `next` 标签同版本；三个 profile 的 bundles 都没它 →
   界面无麦克风。它提供 `ctx.speechToText` 可插拔 Provider 接口与
   `conversation.input.activity` 插槽实现。**结论：可参考、可择机启用，但本
   里程碑不依赖它**（provider 拿不到会话上下文，D22 按档闸门做不了）。
2. **duet 的「输入模式」= duet 云端 ASR + 它自己的 client 半直接写 DSH 输入框**：
   `src/host/plugin.mjs:1000-1115` 暴露 `PUT /duplex-control/api/sessions/{sid}/
   composer`（set/consume，带 `expected_revision`/`hash` 防覆盖）与 `/composer/
   submit`；`src/client/composer-bridge.mjs` 走 `ctx.conversation.input.for(scope)
   .setDraft()` 执行。**即 D19 探针「语音模式无转写下行」与用户实际体验「输入模式
   能用」并不矛盾**——文本存在，但由 duet 云端直接写进输入框，不经过我们，
   也不进会话协议。duet client 半是**纯 JS（`window.__ModuleLoader__`，无构建
   链）**，这直接给出了本项目浏览器半的可行形态与填入机制（§17-31 消解）。

**内容**（pet-suite/package 3 文件 + 资产 + 测试 1）：
- `client/wav.mjs`（新）：`encodeWav`（Float32 → 44 字节头 PCM16 16k 单声道，
  与插件侧 `parseWavHeader` 同口径）+ `toBase64` + `secondsLabel`。零 DOM，
  `node --test` 直测。
- `client/voice.mjs`（新）：`window.__ModuleLoader__.load` 纯 JS 浏览器半——
  `inject = ['slots','conversation']`；`apply(ctx)` 动态导入
  `/pet/v1/client/wav.mjs`（**client bundle 是 `/plugins/??…` 虚拟路径，相对
  import 实测 404**，必须走 host 绝对路径）→ `ctx.slots.inject('conversation.
  input.activity', …)` 注册 React 组件（`require('react')`，无 JSX/无构建）。
  组件：🎤 → `getUserMedia` → `MediaRecorder` → `decodeAudioData` +
  `OfflineAudioContext` 重采样 16k → WAV → `POST /pet/v1/stt`（带 `session_id`）
  → `inputActions.insertText(text, captureInsertion())` **填入草稿不自动发送**
  （冲突返回 false → 显式提示）；60s 上限自动停（**D38/whale.5 改：录音中 ✕
  取消 + 到上限整段取消丢弃**）；权限拒绝/设备缺失/识别失败
  全部显式显示（红线 7）；Esc/切页/卸载释放录音。
- `api.ts`：
  - `GET /pet/v1/client/wav.mjs`——浏览器半的静态资产（固定路径、无用户输入、
    无遍历面）。
  - **鉴权扩展**：`authorized()` 在 Bearer 之外接受**同源浏览器请求**——经
    `ctx.connection.requestRejection({headers})` 返回 undefined 判定已认证
    （D14 原文「connection.requestRejection 保留给浏览器路径」；dsh-host-open-in-app
    同款用法）。栅栏不可用 → fail-closed。
  - `POST /pet/v1/stt` 增可选 `session_id`：映射到档时按该档 **D22 stt 闸门**
    （403 stt-disabled）并成功 commit（D25「按钮所在会话属哪个档即按该档计」）；
    映射不到 = 不加闸门（纯转写不写记忆）。
- `package.json`：`exports['./client']` + `dsh.client = {inject:[dsh-client-ui-slots,
  dsh-client-ui-conversation], platform:'web'}`；`files` 增 `client`。
- `test/wav.test.mjs`（新，5 条）：头字段逐项、采样钳制、空采样、base64 与
  Buffer 一致、计时格式。

**验证（活宿主 + 真浏览器，2026-11-24）**：
- `npx tsc` 干净；`node --test pet-suite/test/` **95/95 绿**（90 + 5 新）。
- 浏览器（IAB 对 pet-probe profile `:3080`）：页面资源清单里
  `dsh-pet-suite/client.js` 已加载；`window.__petSuiteWav` 三函数就位；
  `[data-slot="conversation.input.activity"]` 内有我们的按钮
  （`data-pet-voice-input`，35×32，可见）。
- 点击 → 本机 IAB 麦克风权限为 denied → 按钮 title 与 `role="status"` 文本
  = 「麦克风权限被拒绝」（显式错误路径实测）。
- 页面内 `fetch('/pet/v1/stt', {audio: hello.wav})` → **503 stt-unavailable**
  （不是 401）——证明浏览器 cookie 路径过 `connection` 栅栏、命中 STT 路由；
  同时 Bearer 路径回归：curl 无 token → 401（fail-closed 不变）。

**待实机**：真实麦克风录音 → 转写 → `insertText` 全链路需带窗浏览器 + 已授权
麦克风（IAB 默认拒绝）+ STT 供应商（MiMo key，§17-24）；`insertText` 契约与
DSH 自带语音插件同 API，风险低。

**设计稿同步**：D25 实施路径改记为「自建纯 JS 浏览器半（仿 duet client 形态）」；
§17-31 消解（插槽名 + 填入机制 + 鉴权路径）。

**M3 收尾（同日）**：D30 的探针 spike 已关闭——`profiles/pet-probe/cordis.patch.yml`
里 `allowUploadProbe: false`（写实验门回默认）、`authMode: open` 删除（回 connection
栅栏）；复验 `GET /pet-probe/debug/services` 无会话 = 401（fail-closed 恢复）；
pet-suite 健康与浏览器半在新 token 下重新挂载正常（按钮 + wav 资产就位）。

### D36 · M3.3 STT 凭据解析：apiKeyEnv → DSH 凭据文件兜底（2026-11-24，pet-suite）

**背景**：MiMo 活测（§17-24）首轮两连败——先 `401 Invalid API Key`（只配
`apiKeyEnv`，宿主进程环境里没有该变量），后定位到更深一层：插件以 **ESM**
加载（`package.json type: module`），`stt.ts` 里 `require('node:fs')` 在 ESM
上下文是 undefined，被 `try/catch` 静默吞成空表 → 仍然 401。**静默 catch 掩盖
了模块系统的错**，这条进平台事实（DEVELOPMENT.md 42）。

**改动**：
- `stt.ts`：`SttRingConfig` 增 `apiKeyEnv?`；`ringApiKey()` 解析序 = 明文
  `apiKey` → `process.env[apiKeyEnv]` → **DSH 凭据文件**（`$DSH_HOME||~/.dsh`
  下 `.credentials.yaml` 的 `refs:` 段，`KEY: value` 行，按 home 一次性缓存）。
  文件读取改 **静态 `import * as fs/os/path from 'node:…'`**（ESM 下唯一正确形态）。
- `config.ts`：`SttRingBinding` / ConfigSchema / normalize 增 `apiKeyEnv`
  （默认 `''`；profile YAML 直接写）。
- `test/stt.test.mjs`：+3 条——优先级（明文 > 环境 > 文件）、环境生效、
  **临时 `DSH_HOME` 造凭据文件验证 refs 解析**（缓存按 home 区分，避免和真实
  文件串味）。
- `profiles/pet-probe/cordis.patch.yml`：`sttChain` 落 MiMo 环
  （`openai-chat-audio` + `mimo-v2.5-asr` + `apiKeyEnv: XIAOMI_API_KEY`）。

**验证（2026-11-24，活宿主）**：
- `npx tsc` 干净；插件测试 **98/98 绿**。
- 同一 WAV 经 `/pet/v1/stt` 的演进：**401 invalid_key（key 为空）→ 402
  insufficient_balance（key 已送达）**——402 是 MiMo 对有效 key 的真实计费
  拒绝，插件按红线 7 透出 `502 stt-failed` + 原文；**key 解析链与错误透传全部
  打通，仅剩账户余额**（用户已知「里面没有钱」）。
- 附注：本地 curl 活测必须 `--noproxy '*'`（本机 shell 的 `http_proxy` 会把
  127.0.0.1 请求劫持成 503）。

**待用户**：MiMo 充值后跑 §17-24 余项（中文短音频效果/延迟/上限/价格口径）。

### D37 · 语音输入交互改版：F9 取消 + 发送判定结束 + 气泡常驻 + 上限可调（2026-11-24，vendor whale.5）

> **vendor commit**：见 vendor 仓库 main（whale.5 提交）；前置 = D34（whale.4 语音输入）

**用户口径（2026-11-24 带窗实测后）**：F9 第一次 = 开始录音；录音中再按 F9 =
**取消并直接丢弃**（不再是停止）；结束录音由 F10/F11 判定——发送键在原行为前
**多一步结束录音**；录音期间桌宠气泡不消失；60 秒上限是建议不是写死 → 做成
**可调设置**（默认 60，10–240 秒）。

**内容**（vendor 6 文件 + 3 测试文件）：

- `pet/voice_input.py`：
  - 状态机：`toggle` 在 RECORDING → **IDLE + "cancel"**；`send`/`capture_send`
    在 RECORDING → "stop_send"/"stop_capture_send"（控制器先停录音收 wav 再发）。
    PENDING（仅发送失败保留，可重试）语义保留：F9 = 重新录，上段丢弃。
  - 录音器新增 `cancel()`：停设备、丢字节、**不发 stopped**、恢复 TTS 暂停钩子；
    `shutdown()` 改走 cancel（退出不再空发 wav）；**到上限走 cancel + `auto_cancelled`
    信号（整段丢弃，不截断、不进待发送）**。
  - 控制器：发送前 `_finish_recording_for_send()`（同步收 wav；设备失败中止）；
    `bubble_hold` 注入，开始录音提示走常驻气泡；`_on_recorder_auto_cancelled`
    回 idle + 显式气泡（含实际上限值）。
- `pet/app.py`：`_voice_bubble_hold()`（时长 = 上限 + 5s，覆盖整段录音；
  取消/发送/上限提示由普通气泡替换收尾）；三热键 docstring 同步。
- `pet/settings_hotkeys.py`：三条 hint 同步（F9 取消、发送键结束录音；
  无黑话、copy lint 口径）；新增「录音上限」SpinBox 行（`voiceMaxSecondsSpin`，
  10–240 秒、默认 60、统一保存链）。
- `pet/config.py`：新键 `voice_input_max_seconds`（默认 60；白名单 + 归一化 +
  `set()` 夹紧 10–240；240s×32KB/s≈7.68MB 留余量给插件 `MAX_STT_BYTES=8MB`）。
- `pet/app.py`：控制器 `max_seconds` 读配置；气泡常驻时长 = 配置上限 + 5s；
  外部保存链热更新上限（`_apply_external_config_change` → `set_max_seconds`，
  下次录音生效）。
- `pet/voice_input.py` 补充：录音提示写实际配置值（"最长 N 秒"，不写死 60）；
  `VoiceRecorder` / `VoiceInputController` 增 `set_max_seconds()`（设置变更后
  下次录音生效，不打断当前录音）。
- `pet/features.py`：功能卡片描述同步（F9 开始/再按取消；发送键结束录音；
  去实现术语）。
- `tests/test_voice_input.py`：状态机改版 4 条重写；录音器 +2（cancel 丢弃/幂等、
  到上限整段取消）；控制器 +13（F10/F11 录音中结束并发送、F9 取消、常驻气泡、
  配置上限写提示、到上限取消丢弃→发送键无事可做、覆盖重录、发送中守卫）。
- `tests/test_config_schema.py` / `tests/test_hotkeys.py`：快照 + 新键；默认/
  脏值/越界/set 归一化 6 条；行装配默认 60、保存 120 落盘。
- `pet/__init__.py`：`4.4.0-whale.5`。

**验证**：
- `tests/test_voice_input.py` **28 passed**；受影响面（voice_input/hotkeys/
  feature_modules_gating/features/settings_features/config_schema/
  settings_copy_lint/settings_default_marks/settings_page_guide）**347 passed**；
  ruff 全绿。
- 全量 pytest 拆分跑法：**8674 passed / 16 skipped（19m25s）+ test_chat_themes 20 passed
  = 8694 passed / 0 failed**（先清空 shell 代理变量；首轮 27 条 localhost 失败已
  复跑确认为 `http_proxy` 污染 fake HTTP 服务）。
- 带窗实机（真实麦克风/吞键）仍待用户按 §17-20 点按。

### D38 · Web 语音按钮：✕ 取消 + 到上限整段取消（2026-11-24，pet-suite 浏览器半）

**用户口径**：DSH Web 的麦克风按钮录音时，旁边多一个 ✕ 可取消；**超过上限不要
截断丢弃，直接取消本次整段丢弃**。

- `client/voice.mjs`：录音中渲染 `✕`（`data-pet-voice-cancel`）按钮；点击 =
  `cleanup()` + 回 idle（**丢弃录音、不转写、不发 `/pet/v1/stt`**）。麦克风键
  行为不变（停止并转写）。
- **到 60s 上限 = 整段取消**：定时器回调改为走同一条取消路径（不 stop/不转写/
  不发请求），`role="status"` 显式显示「录音超过上限（60 秒），已取消并丢弃」。
- 验证：`node --test` 98/98 不受影响（纯 UI 变更）；真浏览器（pet-probe `:3080`，
  `getUserMedia`/`MediaRecorder` 替身 + 加速 60s 定时器）实测：
  ① 手动 ✕ → 取消按钮消失、回 "🎤"、fetch 0、无错误文案；
  ② 到上限 → 同样回 "🎤"、fetch 0（未发 STT）、状态行原文显示上限取消；
  ③ 手动取消不误报（`onClick` 包一层，避免事件对象当 notice 参数）。
  真实麦克风全链路仍待带窗实机。

### D39 · STT 扩展：MiMo 官方文档对齐 + Qwen-Audio-3.1-ASR 可选环（2026-11-24，pet-suite）

**用户口径**：MiMo ASR 按官方文档 `mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/Speech-Recognition` 核对；把千问 `qwen-audio-3.1-asr-flash`（`platform.qianwenai.com` 官方页面）也加进 STT 链。

**一、MiMo 对齐（openai-chat-audio 适配器）**
- 官方文档（2026-11-24）现行模型 = **`mimo-v2.5-asr`**；此前设计稿/事实表"V2.5 已下线 → V2.6"的记载作废（活宿主已受理到计费层）。
- 请求体对齐：`content` **只放 `input_audio.data`**（删掉 `format` 字段与文字指令——ASR 专用模型官方示例即如此）；顶层加 `asr_options: { language: 'auto' }`（官方 `auto/zh/en`）。
- **Base64 上限**：官方"Base64 编码后的字符串大小上限为 10 MB"；新增 `MAX_AUDIO_BASE64_BYTES = 10_000_000`，按 4/3 膨胀在**出网前**拦截并显式报错（8MB 原始 WAV 会超；240s≈7.68MB 在边缘）。
- `stripBody` / 单轮纪律 / 链式降级不变。

**二、Qwen 可选环（新形态 `dashscope-multimodal`）**
- `POST {baseUrl}/services/aigc/multimodal-generation/generation`（例 `baseUrl=https://cn-beijing.maas.qianwenaiapi.com/api/v1`），`Authorization: Bearer $DASHSCOPE_API_KEY`，`X-DashScope-SSE: disable`。
- 请求：`input.messages[].content[].input_audio.data`（data URL）+ `parameters.format/sample_rate`；响应：`output.sentence.text`（兜底 `output.text`；兼容 `output.choices[].message.content`）。
- **投递方式警示**：官方 3.1 模型页示例只给公网 URL；同族 Qwen3-ASR 文档明确支持 Base64 Data URL，本实现按 data URL 发送——**§17-30 待 key 活测**；失败按红线 7 显式报错，链可降级。
- 端点判定：按用户提供的官方页面（`platform.qianwenai.com` 文档站）处理；此前"聚合站不可生产"注记作废。
- pet-probe `cordis.patch.yml` 已加该环（`apiKeyEnv: DASHSCOPE_API_KEY`）；未配 key 时该环显式报"未配置"，不静默。

**三、文件与验证**
- `package/src/stt.ts`（适配器 + 上限常量 + 形态清单）、`config.ts`（注释）、`api.ts`（未配置提示走 `STT_FORM_HINT`）。
- `test/stt.test.mjs`：chat-audio 请求形状断言改为官方口径；+Base64 超限出网前拒绝；+Qwen 请求/响应/错误/链降级 4 条。
- `tsc` 通过；`node --test pet-suite/test/` **102 passed / 0 failed**（原 98 + 4）。
- 活宿主：MiMo 仍 402（余额问题，未变）；Qwen 待 `DASHSCOPE_API_KEY`（当前 `~/.dsh/.credentials.yaml` 只有 `APILING_API_KEY` / `XIAOMI_API_KEY`）。

### D40 · 部署形态落定 + pet-suite 装进 Windows 桌面 profile（2026-11-24，**已被 D41 取代**）

> **历史记录 / 已作废**：本条的「Windows = DSH 桌面端」结论在当日被用户推翻——
> 统一只走 `dsh web`，DSH 桌面端不纳入本项目。desktop profile 的 pet-suite
> 集成已**完整回退**（见 D41）。保留本条仅作决策轨迹，不得据此部署。

**用户口径（2026-11-24）**：Windows 部署默认走 DSH 桌面端；Linux 才是 `dsh web`。开发期两端都要测；Windows 形态不再依赖另起 `:3080` 的 web 宿主。

**结论（同步设计稿 D14 / §17-17 / D26、DEVELOPMENT §0、服务器部署教程 v0.2）**：
- Windows = 桌面版（甲）：`profile=desktop`，autologon + 自启，pet-suite 装进该 profile；桌面 GUI 即主脑界面；手机访问走 mobile UI。
- Linux = `dsh web`（乙）：web profile + systemd；插件装进该 profile。
- `dsh web` 仍不能服务 desktop profile（§17-18 不变）；`pet-probe` 保留为 web 宿主开发替身。

**桌面 profile 改动（不在工作区 git，已备份）**：
- `C:\Users\<用户名>\.dsh\profiles\desktop\package.json`：bundles 增 `dsh-pet-suite`；dependencies 增 `link:F:/code/鲸鱼娘/pet-suite/package`。
- 同目录 `cordis.patch.yml`：新增 `- id: pet-suite-core` 覆盖层（workspace=`default-workspace`、chatChain=`apiling/deepseek-v4.1-flash`、`localToken=whale-dev-token`、sttChain=MiMo 主 + Qwen 备）。
- `pnpm install` 成功（lock 仅新增 pet-suite link）；备份文件：`package.json.bak-2026-11-24`、`cordis.patch.yml.bak-2026-11-24`、`pnpm-lock.yaml.bak-2026-11-24`。
- **重启桌面端后生效**；重启后验证：🎤 是否出现在桌面 GUI、Electron `dsh-app` secure scheme 下 `getUserMedia` 是否可用、`/pet/v1` 是否随桌面 host 服务。

**注意**：
- pet-suite 的 store 在 `~/.dsh/pet-suite/`，pet-probe 与 desktop 共用；生产只应有一个宿主在跑，避免双写。
- `localToken=whale-dev-token` 是本机开发值；上服务器前必须换（D14）。

### D41 · 统一 `dsh web`：DSH 桌面端整体出局 + 双支持折衷清理（2026-11-24，vendor whale.6）

> **vendor commit**：见 vendor 仓库 main（whale.6 提交）；前置 = D40（已作废）。
> **用户最终口径**：「算了，不再考虑桌面端了，统一都只走 dsh web……即便装了桌面端
> 也不影响桌宠这一套系统，win、linux 都只考虑 dsh web……已经实现的功能看有没有
> 为了同时兼顾 web 端和桌面端做考虑而设计的，或为了这个设计放弃了更好的路线的，
> 给优化一下，让项目性能更好。还未实现的也不要再考虑 dsh 桌面端了」。

**一、desktop profile 完整回退（本机，不在工作区 git）**
- `~/.dsh/profiles/desktop` 的 `package.json` / `cordis.patch.yml` / `pnpm-lock.yaml`
  从 `.bak-2026-11-24` 恢复；`node_modules/dsh-pet-suite` 链接删除；构建产物核验
  `pet-suite-core` 计数 0（桌面端 bundle 不再含 pet-suite）。
- 结论：桌面端即使装着、在跑，也与桌宠系统零交集（不装插件、不探测端口、不拉起、
  不终止）。

**二、vendor 去桌面端（10 个产品文件 + 文档/测试）**
- `pet/harness_launcher.py`：删除 `desktop` 目标与全部配套——注册表安装探测
  （`_strip_icon_index` / `_desktop_exe_from_registry` / `_display_name_matches`）、
  进程枚举（`desktop_processes` / `desktop_process_running`）、`_spawn_desktop`、
  `_SELF_LAUNCHED_KIND`（kind=desktop 的「只登记不杀」分支）、`unsupported` 状态、
  桌面端 GUI 气泡/错误文案。`LAUNCH_TARGETS = ("auto","service","web")`；存量
  `desktop` 在归一化时回退 auto（= service）。`launch_harness`/`launch_harness_gui`/
  `restart_harness` 文档与消息同步。
- `pet/app.py`：菜单删「启动桌面端界面」；自启 docstring/注释去掉桌面端分支。
- `pet/context_menus/shared.py`：右键子菜单删桌面端启动项（启动只剩 web）。
- `pet/config.py`：`harness_launch_target` 白名单只剩 auto/service/web。
- `pet/settings_pet_controls.py`：两句平台分流文案合并为单一 `HARNESS_TARGET_HINT`
  （不再提桌面端）；`harness_target_hint()` 去参数。
- `pet/modern_settings_dialog.py`：下拉删「桌面端界面」、去能力位置灰与 tooltip；
  存量 desktop 显示/保存两处回落 auto；「随桌宠启动」行说明去掉桌面端句子。
- `pet/settings_widgets.py`：置灰项注释去桌面端举例。
- `pet/agent_link/dsh_state.py`：端口候选 `{3080, 38080, 19387}` → `{3080, 38080}`。
- `pet/agent_link/__init__.py`：`_probe_online` 删桌面端进程在线旁路；
  `_real_profiles()` 排除 `desktop` profile（桥接安装/卸载不碰桌面端）。
- `pet/__init__.py`：`4.4.0-whale.6`。

**三、性能/路线优化（用户要求逐项审查）**
1. **在线探活少一次 TCP 连接**：每次探活不再连 19387；Windows 关闭端口的回环连接
   可能耗 ~250ms，本轮直接把候选从 3 个减到 2 个（探活本就在 worker 线程，不卡 GUI，
   但降低周期占用与日志噪音）。
2. **桥接安装面收窄**：装/卸 `@dsh-pet/bridge` 不再枚举 desktop profile，也不再对
   它跑 pnpm（每次安装少一次真实包管理器调用与 package.json 写入；且绝不改动
   桌面端 profile）。
3. **启动路径去双目标**：`auto` 不再保留「检测桌面端安装/进程」的历史分支，
   枚举注册表/进程的 OS 调用彻底消失；`launch_harness` 少一个不可达分支，
   路径更短、失败语义更单一（只有 not-found/error）。
4. **部署单宿主**：Windows/Linux 都只跑 `dsh web`；一个 store（`~/.dsh/pet-suite/`）
   只有一个写者，删掉「probe 与 desktop 双写」风险；手机/PC 浏览器同源会话天然
   不丢（不再需要 mobile UI 作为 Windows 浏览器口）。
5. **已实现功能复审**：pet-suite 源码无任何 desktop/19387 分支；Web 🎤（D35）本就
   按浏览器同源 cookie 设计，桌面端出局后不再需要为 Electron secure scheme 做
   额外适配（§17-18 的待验项直接删除）。未实现项（M4 TTS 等）一律按 `dsh web`
   单宿主设计。

**四、测试与文档**
- 测试：`test_harness_launcher` / `test_harness_ownership` / `test_harness_lifecycle`
  删桌面端用例并新增「desktop 回落 service / 菜单只剩三项」；`test_dsh_state` /
  `test_agent_link_subtraction` 钉 19387 不再探测；`test_agent_link` 钉 desktop
  profile 被排除；`test_requested_regressions` 改「桌面端项删除 + 存量回落」；
  `test_config_schema` 把 desktop 列入非法值回落；其余 monkeypatch 清理。
- 文档：设计稿 D14/§17-17/D26（已写）、DEVELOPMENT §0/事实表、部署教程 v0.3、
  AGENTS 状态行；D40 标记作废；PR 报告与 INDEX 见
  `docs/PR-REPORT-DESKTOP-REMOVAL-2026-11-24.md`。
- 证据：ruff 全绿；全量 pytest 拆分跑法 **8661 passed / 16 skipped（20m14s）+
  `test_chat_themes` 20 passed = 8681 passed / 0 failed**（首轮 28 条 localhost
  失败为本机 `http_proxy` 污染，另 1 条漏改菜单断言已同步）；受影响面逐组见
  `docs/PR-REPORT-DESKTOP-REMOVAL-2026-11-24.md`。

### D42 · 音乐残留文案收口（2026-11-25，v4.4.0-whale.7）

> **vendor commit**：见 vendor 仓库 main（whale.7 提交）；纯文案/注释改动（vendor AGENTS.md「豁免」条款：不改变运行行为）。

**背景**：D27 摘除音乐模块后，设置页「声音」分组描述仍向用户承诺「跟着音乐唱歌、显示歌词」——功能已不存在，属用户可见的陈旧文案（2026-11-25 残留审计发现）。

**改动**：
- `pet/settings_page_guide.py`：`SECTION_GUIDE["声音"]` = 「语音报时、台词朗读。」（删去音乐承诺）。
- `pet/settings_search.py`：别名说明注释「唱歌/歌词」条改为「音乐功能已按 D27 整体摘除（无对应设置行），无需别名」。
- `pet/__init__.py`：`4.4.0-whale.6` → `4.4.0-whale.7`。

**测试**：受影响面 156 passed（`test_settings_page_guide` / `test_settings_search_aliases` / `test_chat_roleplay` / `test_architecture` / `test_update_feature` / `test_settings_compat_layering`，offscreen）；ruff 通过。

### D43 · STT 协议可配 + 插件行配置页（2026-11-25，pet-suite 插件侧，不涉 vendor）

**背景**：用户口径——「STT 的配置不要写死，写成输入框填 API 地址，下面下拉可选 OpenAI 兼容（/v1/chat/completions）、Qwen 兼容、DashScope 兼容」；并确认 Qwen 接口是否匹配 `qwen-audio-3.0-asr-flash`。

**结论（协议核对）**：`qwen-audio-3.0-asr-flash` 与 3.1 **同协议**（DashScope `/services/aigc/multimodal-generation/generation`，`input.messages[].content[].input_audio.data` + `parameters.format/sample_rate`）→ 现有 `dashscope-multimodal` 适配器直接匹配，只换模型 id；Qwen 另有 OpenAI 兼容面 `/compatible-mode/v1/chat/completions`（请求形状同 `openai-chat`）→ 直接用 `openai-chat` + compatible-mode 地址覆盖。**曾加过独立 `qwen-chat` 协议，2026-11-25 按用户口径删除**（与 openai-chat 纯重复）。

**改动（`pet-suite/package/`）**：
- `src/stt.ts`：`STT_PROTOCOLS`（openai-chat / dashscope-multimodal / whisper-transcriptions）+ `canonicalSttProtocol()`（旧 `openai-chat-audio` → `openai-chat`，存量配置不破）；`FORMS` 表按协议分发；错误标签用归一化 id；docstring 同步 3.0/3.1 协议事实与 qwen-chat 删除原因。
- `src/config.ts`：`sttChain` 字段补描述/默认值；**全部字段 `.volatile()`**（DSH 设置面只把 volatile 字段暴露成可写表单，也是行配置页拿到 `form` 的前提）；`normalizeConfig` 支持解包 cordis `Volatile` 引用（`{ get() }`），热更新时同一引用读新值。
- `client/voice.mjs`：注册 `plugins.row.config`（**keyed 槽位用 `key`**：`dsh-pet-suite#pet-suite-core`），新增 STT 配置页：每环 API 地址输入框 + 协议下拉 + 模型 + 凭据名/明文 Key，链可增删/上下移；保存 = `form.mutate([{op:'set', path:['sttChain'], value}], revision)`，状态行显式回执。
- `src/api.ts`：`/pet/v1/health` 增 `revision`（store.version + volatileBump，非敏感诊断面）——设置页保存后不重启即可观察 +1。
- `test/stt.test.mjs`：协议枚举/旧 id 归一/兼容面分发/已删协议显式报错/volatile 解包等，**107/107 绿**；`tsc` 通过；`node --check client/voice.mjs` 通过。

**实机证据（whale home `dsh web`，真浏览器）**：Plugins → dsh-pet-suite → pet-suite-core → 配置，页面渲染两个已存环（MiMo 主 + Qwen 备）；改模型 → 保存 → `health.revision` 0→1，改回 → 2，`profiles/web/cordis.patch.yml` 同步写入（user 段），**全程未重启**。排障踩点：注册用 `id` 会抛错并连带同 mount 的语音按钮消失；无 `.volatile()` 字段时 `form` 为 undefined、按钮全 disabled——已记 DEVELOPMENT §9 #45。

### D44 · 插件组件化 + 设置页（2026-11-26，pet-suite 插件侧，不涉 vendor）

**用户口径（2026-11-26）**：只装一个插件；**core（会话/人格/记忆/STT/附件/API）是硬要求**，其余（桌宠/TTS/QQ/直播）是插件内**可选组件、默认不装/不启用**，按需开。桌宠是独立程序，但**聊天模型配置归 DSH 插件**，桌宠只留「DSH 连接」；桌宠的插件半**只做服务端**（连接/配对/状态），无浏览器半。设置入口注入到 **左下角头像 → 设置 → 左侧「鲸鱼娘」**。**档 = 项目 = 记忆单位**，入口绑档随时换；**组件 ≠ 档**：组件开关**不闸门任何入口**（撤回上一版 `PET_COMPONENT_DISABLED`）。

**改动（`pet-suite/package/`）**：
- `cordis.patch.yml`：core 启用；新增 `pet-suite-pet / pet-suite-tts / pet-suite-qq / pet-suite-live` 四条 `insert`，**全部 `disabled: true`**。
- `src/tts.ts|qq.ts|live.ts`：占位行从 throw 改**显式 warn + 惰性返回**（启用不红）；缺 core 仍显式拒绝挂载（D8）。
- `src/pet.ts`（新，服务端）：`Config`（volatile）= `clientToken`（空 = 回退 core `localToken`）+ `presenceTtlSec`（默认 60）；向 `coreregistry` 注册 `PetSurface{token,connection,status}`；**不闸门任何入口**。
- `src/coreregistry.ts`：新增 `PetSurface` / `setPetSurface` / `getPetSurface`（API 单前缀 #39 下，pet 路由由 core 转发）。
- `src/core.ts`：`PetCoreServiceImpl.touchClient/clients`（任意 `/pet/v1` 请求按 `x-pet-client-id`/`-version` 记 lastSeen，TTL 过滤）；`settings.configure({auto:false})` 声明本行有自定义页。
- `src/api.ts`：鉴权接受 pet token；`GET /pet/v1/pet/connection`、`GET /pet/v1/pet/status`（无 surface → 404 `pet-component-disabled`）；`GET /pet/v1/admin/overview`（档 + 入口绑定 + 档内会话 + 组件启用状态；组件清单「已知 5 行打底 + `loader.entries()` 覆盖」）。
- `client/voice.mjs`：注册 `settings.section`（**id `pet-suite-settings`**，见下坑）；**顶部按钮导航**（2026-11-26 用户口径：上面一排按钮，点哪个下面就出对应配置）——`role=tablist` 五个页签（必备配置 / **模型配置** / 档与入口 / 可选组件 / 桌宠连接），**默认展开「必备配置」**，点页签只换下方内容块（`aria-selected` 高亮），不再是一整页长滚动。**模型配置再分三个子按钮**（用户口径 2026-11-26）：聊天模型（chatChain 含 reasoningEffort + channelDefaults）、语音识别 STT（复用 D43 编辑器）、语音合成 TTS（组件状态 + 各档 `ttsBinding` 只读；渠道/音色随 M4）。其余：必备配置（workspacePath/agentPreset/工具白名单/localToken，模型相关已移出）、档与入口只读总览、可选组件状态、桌宠连接（地址/令牌来源/在线客户端/复制）。
- `package.json`：`exports` 加 `./pet`；`dsh.client.inject` 加 `@deepseek-ai/dsh-client-ui-settings`。
- `test/pet.test.mjs`（新 6 条）：surface 注册/token 优先级/无 token/缺 core 拒绝/Config volatile/overview 汇总。

**排障踩点（已记 DEVELOPMENT §9 #47）**：① 分区 id **不能叫 `pet-suite`**——宿主按插件名预占同名 section 行且无组件，撞 id 后页面渲染成 `data-slot-error` 空壳（**无异常、无日志**，只有导航项）；改 `pet-suite-settings` 即好。② 组件内部渲染异常同样被插槽边界吞成空白 → 各段自带 try/catch 显式报错（红线 7）；本批因此抓到 `CoreFields` 的 TDZ bug（`chain.length` 在 `chain` 初始化前被求值）。③ `loader.entries()` 未必列 disabled 行 → 组件状态面用已知清单打底。

**实机证据（whale home `dsh web`，真浏览器）**：设置 → 鲸鱼娘四段全渲染；可选组件 4 项默认「未启用」；插件页「包含的组件 共 5 个 · 1 运行中 · 4 已停用」，开 `pet` → `overview.components` 翻 true、`/pet/v1/pet/connection` 200（`{entry:'pet',tokenSource:'none'}`）、`/pet/v1/pet/status` 200、设置页「桌宠连接」显示地址/令牌/在线状态；关回默认。插件测试 **113/113 绿**、`tsc` 通过、`node --check client/voice.mjs` 通过。

### D45 · 桌宠本地 LLM 面清理 + 连接区修复（2026-11-26，v4.4.0-whale.8）

**背景**：D44 定了「DSH = 唯一大脑，桌宠 = 壳」。桌宠里所有本地 LLM 配置/记忆/扮演/联网搜索都要删掉；DSH 连接、通知、朗读、外观、TTS、文件解读、**视觉（本地例外）**、harness 保留。

**改动（`vendor/dsh-pet-indesktop/`，66 文件 +371/−8395）**：
- **删除模块**：`pet/chat/memory.py`（1104）、`memory_extract.py`（306）、`memory_recall.py`（531）、`web_search.py`（225）、`settings_dialog.py`（451，旧 `ChatSettingsDialog`）。
- **删除符号/配置键**：`ChatMemory`/`memory_payload`/`parse_remember_command`、`schedule_extraction`、`WebSearchSettings`、`ProviderConfig.web_search`、`ChatSettings.default_system_prompt|web_search|attach_runtime`、`ROLEPLAY_*`/`roleplay_context`；键 `roleplay_enabled|scene|cast`、`chat_memory_enabled|auto_extract|extract_interval`、`chat_system_prompt`（旧键读入即丢弃）、`chat.web_search`。
- **删除 UI/入口**：AI 设置页六组（API 列表/模型与连接/深度思考与联网/生成参数/记忆/场景扮演）→ 只剩 **DSH 连接 / 系统通知 / 助手回复朗读 / 视觉能力 / 外观**；托盘与右键「AI 设置」、认证失败回调打开旧对话框、气泡「钉为记忆」。
- **提示词**：`prompt.py` 删扮演段与记忆段（人格/场景全由 DSH 注入）；`ChatSession.system_prompt` 字段保留（旧会话文件兼容），新会话写 `""`，无 UI。
- **测试**：删 6 个整文件（memory/extract/recall/roleplay/thinking_web_search/api_provider_list），其余 20+ 文件按新行为改写（未整文件 skip）。

**顺手修复**：
1. `chat.dsh.token` → 系统钥匙串（ref `dsh/token`），`_redacted_data()` 剔除 `chat.dsh.token`，旧明文加载时一次性迁移；清空口令走 `SecretStore.delete`。
2. `DshProvider` 每请求带 `x-pet-client-id: pet` + `x-pet-client-version: 4.4.0-whale.8`（服务端 `/pet/v1/pet/status` 据此记在线）。
3. 设置页保存 DSH 连接后 `refresh_settings()` **重建 provider**（ChatService 只在开窗时构造一次），地址/口令/开关即时生效（在飞 worker 持旧引用不受影响）。
4. `harness_launcher.DEFAULT_PORT` 38080 → **3080**（与 `DshSettings.base_url` 默认一致；`DSH_PORT` 可覆盖），`agent_link/dsh_state.py` 探测 3080 优先、38080 兼容。

**验证**：`ruff check pet` 全绿；全量 `pytest -q`（offscreen）**8424 passed / 16 skipped / 0 failed**；我自己复跑 `ruff check pet` 全绿 + 受影响面 **1120 passed / 1 skipped**（`test_chat_* / test_config* / test_settings_* / test_tray_* / test_menu_layout`）。

**保留的取舍（待用户裁定，不阻塞）**：① 本地 `ProviderConfig`/`OpenAICompatibleProvider` 骨架还在（视觉本地例外要用；`dsh.enabled=false` 时聊天走它做过渡，但已无 UI 入口，空 key 会显式报错）——要不要把 `dsh.enabled` 恒置 True/直接删本地聊天回退；② `ChatSession.system_prompt` 字段留着只为旧文件兼容；③ 会话目录里的旧 `memory.json` 继续跳过（不删不改名，避免被当成损坏会话重命名）。

### D46 · STT 本地优先：FunASR/SenseVoice（2026-11-26，pet-suite 插件侧，不涉 vendor）

**用户口径（两轮）**：① 把 `Pal-AI-Lab/Coopanion` 的 FunASR 做法参考过来（用户实测其性能消耗很低）；② **「FunASR 默认安装，但是不启用。就按供应商的排序做兜底」**——模型随插件自动装好，但默认**不进链**，优先级完全由 `sttChain` 的顺序决定（放最后 = 兜底）。

**参考 clone**：`refs/Coopanion`（`--depth 1`，已 gitignore，不参与构建）。关键实现：`packages/cortico-world-desktop-pet/src/asr/sherpa.ts` —— **进程内** `sherpa-onnx-node`（N-API）跑 `OfflineRecognizer.createAsync({ senseVoice:{model, language, useInverseTextNormalization:1}, tokens, numThreads:2 })`，int8 模型，边说边出字靠每 500ms 重解码（我们整句提交，不需要）；模型清单/哈希见其 `runtime/store.ts`。

**改动（`pet-suite/package/`）**：
- `src/localstt.ts`（新）：模型规格（`model.int8.onnx` 239,233,841B + `tokens.txt` 315,894B，sha256 与 Coopanion 同源）+ ModelScope/HF 双源下载（`.part` → sha256 校验 → 改名，单飞任务 + 进度状态）+ `modelStatus()` + `LocalStt`（懒加载、语言/线程变更才重建、**进程级单例** `sharedLocalStt()`）+ `decodeWavPcm16()`（按块遍历 WAV）。
- `src/stt.ts`：`STT_PROTOCOLS` 增 `funasr-local` 并排第一；`SttChain` 命中本地环时走 `LocalStt`，其余走原 HTTP 适配器；全链失败聚合各环原因。
- `src/config.ts`：环字段增 `language`（仅本地环）；协议描述同步。
- `src/api.ts`：`GET /pet/v1/stt/local`（状态/进度）、`POST /pet/v1/stt/local/download`（202 + 幂等单飞）。
- `src/core.ts`：`ApiDeps.log` 接 logger（下载失败不许静默）。
- `client/voice.mjs`：STT 页新增「本地 FunASR 模型」卡片（已装/未装/下载进度/路径）+ 协议下拉首项「本地 FunASR（SenseVoice，不出网 / 零费用）」+ 本地环只显示「识别语言」。
- `package.json`：新增依赖 `sherpa-onnx-node@1.13.8`（按平台装 optional 包）。
- 本机 whale profile `sttChain` **保持云端两环**（MiMo 主 + Qwen 备）；`funasr-local` 不写进链（要用时在设置页加一环、摆到想要的顺序）。
- `autoInstallModel()`：插件启动时后台拉模型（每进程一次，失败只记日志，不影响识别链）。

**实测（本机，2026-11-26；验证时临时把本地环放链首）**：spike 直连 addon —— 模型载入 1105ms、6.6s 中文句解码 265–278ms（2 线程）、RSS 380MB；活宿主 `/pet/v1/stt` 端到端 **0.32s/句**（首句 1.5s 含载入），识别结果「你好，金鱼娘，今天天气不错，我们一起去海边玩吧。」（"鲸"→"金" 是同音，属 TTS 合成音频的发音问题）。

**两个坑（已记 DEVELOPMENT §9 #49）**：① `SttChain` 每请求新建 → 在里面 `new LocalStt()` 会每请求重载 239MB 模型（首版实测每次 1.5s），必须用模块单例；② Windows SAPI 写出的 WAV 带 `fact`/`LIST` 块，44 字节定长头解析会 `offset out of range`，改按块遍历 + 长度截断。

**测试**：`node --test pet-suite/test/` **121/121 绿**（新增本地环 5 条：语言映射/16k 校验、未装显式报错、本地命中不走网络、本地失败降级云端、全链失败聚合）；`tsc` 通过。

### D47 · 语音「开始录音」双击确认（2026-11-26，vendor `v4.4.0-whale.9`）

**用户口径**：录音热键改成按两下，避免误触；范围 = **只有开始录音**（录音中取消、F10 发送、F11 截图发送仍单击立即执行）。

**改动**：
- `pet/voice_input.py`：`VoiceInputController` 新增 `confirm_window_ms`（默认 `CONFIRM_WINDOW_MS=600`）与可注入 `clock`；`on_record_toggle()` 在 `IDLE` 态先过 `_confirm_record_press()`——首击记时间戳 + `_emit_notice("再按一次录音键开始录音（防误触）")`、状态机不动；窗口内第二击放行；超时后再按算新的首击。`on_send` / `on_capture_send` 清掉待确认状态。`confirm_window_ms<=0` = 旧行为（单击即录，测试与兼容用）。
- `pet/hotkeys.py` **未改**：回调本来就在事件循环里跑，且 F10/F11 不需要确认。

**测试**：`tests/test_voice_input.py` 新增 5 条（首击不开录且不创建录音器 / 窗口内二击开录 / 超时后二击不算确认 / 录音中单击取消 / 发送键清掉待确认 / 关闭确认 = 旧行为），既有 3 条单按流程用例改为「按两下」（生产语义），`_make_controller` 默认 `confirm_window_ms=0` 让其余流程用例逐位不变。**33/33 绿**。

### D48 · 全屏时鼠标穿透 + 不出现在截屏/录屏（2026-11-26，vendor `v4.4.0-whale.9`）

**用户口径**：像 Coopanion 一样可以设置全屏环境时鼠标穿透或自动隐藏；可设置不出现在截屏和录屏里，**不要影响直播的窗口捕捉**（追认：允许同时开、只警告）。

**改动**：
- `pet/config.py`：新增 `fullscreen_passthrough`（默认 False）、`hide_from_capture`（默认 False）；reload 白名单 + `_bool_or_default` 归一同步。
- `pet/platform_win.py`：新增 `_set_windows_display_affinity(hwnd, on, user32=None)`（`WDA_EXCLUDEFROMCAPTURE=0x11` / `WDA_NONE`，argtypes 声明，失败返回 False）。
- `pet/window_screen.py`：`on_fullscreen_changed` 增加穿透分支（**穿透优先于隐藏**，进入/退出都重算有效穿透）；新增 `set_fullscreen_passthrough` / `set_hide_from_capture` / `apply_capture_exclusion`；`watch_required` 把新键算进「需要全屏探测」。
- `pet/window.py`：构造期读两键 + `_auto_fullscreen_passthrough`；`_apply_effective_mouse_through` 三合一复合；`showEvent` 重放捕获排除（`_apply_capture_exclusion`）；`refresh_pet_settings` 读新键；两个 `set_*` 兼容委托。
- `pet/overlay_window.py`：`hide_from_capture` 属性 + `showEvent` 重放（Windows 分支）。
- `pet/overlay_shell.py`：`_apply_window_capabilities` 读两键、watcher 门把穿透算进去；`_apply_host_window_caps` 逐窗下发捕获排除 + 穿透复合；`_on_fullscreen_changed` 穿透分支（不隐藏、只置穿透，退出清除）。
- `pet/settings_pet_controls.py`：两个 `ToggleSwitch` + 三段文案（穿透说明 / 捕获排除说明 / **与直播捕获共存的红字警告**）+ `OVERLAY_WINDOW_SCOPE_IDS` 补两键。
- `pet/modern_settings_dialog.py`：窗口与系统组插两行（**在光标穿透之前**，保住组末两行断言）+ claim + `_write_config` 写回。

**测试**：新增 `tests/test_window_privacy.py` 9 条（API 调用形状/失败不抛、showEvent 重放、穿透优先不隐藏、退出恢复、隐藏模式不受影响、运行期开穿透、`set_*` 持久化与立即生效）；同步 `test_config_schema.py` 两份快照、`test_settings_compat_layering.py` 行集合与「搜组标题」用例（警告文案也含「直播捕获」，改为遍历到捕获行）、`test_architecture.py` 行数预算 2636→2647。

**风险（写进设置行）**：捕获排除无法只排除截图工具——OBS 窗口捕获同样看不到桌宠。

### D49 · 聊天模型配置供应商化（2026-11-26，pet-suite 插件侧）

**用户口径**：插件里聊天模型配置有问题——应该和 STT 一样是「添加供应商」；模型那里不用设推理等级（下面的通道可以配）。追问后确认：**供应商与模型都从 DSH 的模型配置里拉**（地址/协议/密钥属于 DSH 模型页，DSH 原生就是「一个地址 + 三种协议」）。

**改动**：
- `src/hostservices.ts`：新增 `LlmServiceLike`（`listProviders()` / `listModels(provider)`）。
- `src/api.ts`：新增 `GET /pet/v1/admin/models`（统一鉴权闸门之后）→ `buildModels(ctx)`：`ctx.get('llm')` 宽容读取；`listProviders()` 同步、逐供应商 `listModels()` 异步 + **4s 超时**；单供应商失败只标 `error`；缺 llm = `ok:false` + 原因（不拒绝挂载）。
- `src/config.ts`：`chatChain` 元素收敛为 `{provider, model}`；`normalizeConfig` 忽略存量 `reasoningEffort`，并丢弃 provider/model 为空的环。
- `src/agentbind.ts`：`chainDefault` 类型去掉 effort；档级绑定仍可带（D20 不变）。
- `client/voice.mjs`：`ChatModelFieldsInner` 重写为环卡片（供应商下拉 + 模型下拉 + ↑↓/删除 + 「＋ 添加供应商」），当前值不在目录里时保留为一项（不丢存量配置）；目录读取失败退化为手填；**环级推理等级删除**；「通道默认（联网/推理）」保留；页头说明地址/协议/密钥在 DSH「设置 → 模型」。
- 配置：`cordis.patch.yml` 出厂链去掉 effort；本机 whale profile patch 同步去掉 `reasoningEffort: low`（推理等级改由通道默认表达，默认值等价）。

**测试**：新增 `test/models.test.mjs` 5 条（目录正常/缺 llm/单供应商失败/目录抛异常/忽略存量 effort）；`client-ui.test.mjs` 增 1 条静态护栏（必须拉 `/pet/v1/admin/models`、环里不得再出现 `item.reasoningEffort`、聊天块至少两个带 `optionStyle` 的下拉）。**128/128 绿**。

**补充（2026-11-26 用户口径「删除不在 dsh 目录里的供应商」）**：
- `client/voice.mjs` 保存时过滤：`providers.length === 0 || known.has(item.provider)`——**目录读到且该供应商不在里面**才删，目录没读到（网络失败/llm 缺失）时原样保留，不能因为一次读取失败清空用户配置；界面上红字先列出将被移除的供应商名（不是静默删）。
- 本机 whale profile patch 的 `chatChain` 置空（`apiling` 未在 DSH 注册，已移除），链首为空 = 回退 DSH 默认模型。
- `client-ui.test.mjs` 再增 1 条护栏（必须有 `known.has(item.provider)` 过滤、必须有 `providers.length === 0 ||` 的「目录空不删」分支、必须有红字告知）。**插件 129/129 绿**。

### D50 · 光标隐藏自动穿透退役 + 隐藏优先于穿透（2026-11-26，vendor `v4.4.0-whale.10`）

**用户口径**：①「删除桌宠光标隐藏时自动穿透的功能」；②「隐藏桌宠优先级高于鼠标穿透」（推翻 D48 的「穿透优先」）。

**删除面（上游 `cursor_hidden_passthrough` 全套）**：
- `pet/config.py`：出厂默认键、reload 白名单、`_bool_or_default` 归一三处移除；改为 `self.data.pop("cursor_hidden_passthrough", None)`——存量配置键读取即丢弃（不做迁移，功能不存在了）。
- `pet/overlay_peripherals.py`：**整体重写**为只剩全屏一半的 `FullscreenWatcher`（原 `FullscreenCursorWatcher`）——删 20Hz 光标探测表、0.2s 去抖状态机、`OverlayVisibilityGate`（它只为光标表服务）、模块级 `visible_overlay_count`。
- `pet/multi_window_shared.py`：`SharedFullscreenWatcher` 删 `cursor_visibility_changed` 信号、`_any_cursor_wants()`、光标轮询节拍与 `vision_mod` 依赖。
- `pet/overlay_shell.py`：删 `_auto_cursor_hidden` / `_cursor_restore_pending` / `_converge_pending`、watcher 光标接线、`set_cursor_enabled` 调用、`_cursor_transition_blocked` / `_converge_auto_cursor_hidden` / `_on_cursor_visibility_changed` 三个方法、grab 收尾的光标冲刷。
- `pet/overlay_window.py`：删 `_shown_cb` 回调与 `note_overlay_visibility` 登记（import 一并消失）。
- `pet/window.py`：删 `cursor_visibility_changed` 信号、`_auto_cursor_hidden` / `_cursor_visibility` / `_cursor_hidden_since` / `_cursor_restore_pending` 字段与信号接线、四段兼容委托、`refresh_pet_settings` 里那段、`_apply_effective_mouse_through` 里的自动项。
- `pet/window_screen.py`：删 `cursor_hidden_passthrough_enabled` / `cursor_transition_blocked` / `on_cursor_visibility_changed` / `set_cursor_hidden_passthrough`；`fs_watch_loop` 退回 1Hz 纯全屏探测（不再兼职光标）。
- `pet/app.py`：删 `_on_shared_cursor` 薄回调。
- 设置面：`settings_pet_controls.py`（`OVERLAY_WINDOW_SCOPE_IDS` 与 `cursor_hidden_passthrough_check`）、`modern_settings_dialog.py`（SettingRow + claim + 写回）三处移除。

**隐藏优先（D48 修正）**：
- `pet/window_screen.py::on_fullscreen_changed`：命中全屏时先看 `fullscreen_passthrough and not auto_hide_fullscreen` —— 仅隐藏档关着才走穿透；否则照旧隐藏（且进入穿透档时主动 `show()` 回来，避免上一档留下的隐藏态把穿透吞掉）。
- `pet/overlay_shell.py::_on_fullscreen_changed`：穿透分支补 `and not self._auto_hide_fullscreen`；`_apply_window_capabilities` 运行期置位同口径。

**测试**：删 `tests/test_cursor_visibility.py`；`test_overlay_peripherals.py` 裁掉 O2 闸门四例、`test_overlay_hidden_polling.py` 裁掉光标探测两例并去掉闸门 fixture、`test_overlay_window_capabilities.py` 裁掉 10 条自动穿透/收敛回归（`_end_drag` 协议两例保留但去掉光标前置）、`test_overlay_hosts_multiscreen.py` 拔屏会话用例去掉光标前置、`test_background_service_gates.py` 桩去掉 `_cursor_hidden_passthrough_enabled`；快照四处更新（`test_config_schema.py` 键表、`test_settings_compat_layering.py` 行集合 6→5、`test_settings_ia_first_cut.py` 末两行、`test_settings_overlay_copy.py` scope 键表）；`test_menu_layout.py` / `test_requested_regressions.py` 的「非 Windows 无游离开关」改钉 `fullscreen_passthrough_check` / `hide_from_capture_check`；`MODERN_SETTINGS_DIALOG_PY_LINE_BUDGET` 2647→2639（实测，带日期）。

**全量**：`ruff` 干净（改动文件）、`pytest` 全量 **8411 passed / 16 skipped**（0 失败；比 whale.9 基线 8438 少 27 条 = 随功能一起删掉的光标用例）、插件侧无关（129/129 不动）。

### （待续）
