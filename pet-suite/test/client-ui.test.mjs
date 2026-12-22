/**
 * 客户端 UI 的静态护栏（2026-11-26，DEVELOPMENT §9 #48）。
 *
 * 用户报障：深色主题下 STT 协议下拉的选项文字看不见 —— 根因是 `<select>` 用
 * `background: transparent; color: inherit`，而原生弹层不继承 select 的背景，
 * 结果「浅底 + 继承来的近白字」。修法 = 每个 `<option>` 显式带系统色
 * （`Canvas` / `CanvasText`，跟随页面 color-scheme）。
 *
 * 客户端 bundle 是纯 JS、没有 DOM 测试环境，所以这里做**源码级**护栏：
 * 新增下拉时忘了带 `style: optionStyle` 会当场红，避免同一个坑再踩。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const source = readFileSync(fileURLToPath(new URL('../package/client/voice.mjs', import.meta.url)), 'utf8')

test('每个 <option> 都带 optionStyle（否则深色主题下选项不可见）', () => {
  const tags = source.match(/h\('option',\s*\{[^}]*\}/g) ?? []
  assert.ok(tags.length >= 2, `应至少有两处 option（协议下拉 + selectInput），实际 ${tags.length}`)
  for (const tag of tags) {
    assert.match(tag, /style:\s*optionStyle/, `漏了 style: optionStyle —— ${tag.replace(/\s+/g, ' ')}`)
  }
})

test('optionStyle 用系统色 Canvas/CanvasText（跟随 color-scheme，明暗自适应）', () => {
  const decl = source.match(/const optionStyle\s*=\s*\{([^}]*)\}/)
  assert.ok(decl, '缺少 optionStyle 声明')
  assert.match(decl[1], /background:\s*'Canvas'/)
  assert.match(decl[1], /color:\s*'CanvasText'/)
})

test('每个 <select> 都用 inputStyle（同一套明暗配色，不另起一套）', () => {
  // 手搓 <select> 可以（如 STT 协议/语言下拉要自定义选项标签），但必须共用 inputStyle，
  // 否则会再出现「深色主题下控件不可读」这类问题（§9 #48）。
  const tags = source.match(/h\('select',\s*\{[^}]*\}/g) ?? []
  assert.ok(tags.length >= 2, `应至少有 2 处 select，实际 ${tags.length}`)
  for (const tag of tags) {
    assert.match(tag, /style:\s*[^}]*inputStyle/, `select 未共用 inputStyle —— ${tag.replace(/\s+/g, ' ')}`)
  }
})

test('聊天模型区块：供应商/模型下拉存在且从宿主模型目录取数（D49）', () => {
  assert.match(source, /fetch\('\/pet\/v1\/admin\/models'\)/, '必须从 /pet/v1/admin/models 拉供应商目录')
  // 环里不再有推理等级（D49：推理等级按通道配）
  assert.doesNotMatch(source, /item\.reasoningEffort/, '环级推理等级已删除')
  // 供应商/模型下拉都要带 optionStyle（下面的全局护栏也覆盖，这里锁住"确实用了下拉"）
  const chat = source.slice(source.indexOf('function ChatModelFieldsInner'), source.indexOf('function TtsFields'))
  assert.ok((chat.match(/h\('select'/g) || []).length >= 2, '聊天模型环至少有两个下拉（供应商 + 模型）')
  assert.match(chat, /style: optionStyle/, '下拉选项必须带 optionStyle')
})

test('聊天模型环的增删改排序必须从数据（source）派生，不能从渲染结果（chain）派生', () => {
  // 2026-11-26 实测坑：`chain` 是 map 出来的 VNode 数组，拿它 splice/filter 再
  // 写回配置，会把 VNode 存进 chatChain（provider/model 全变 undefined，保存后
  // 整条链被清空）。所有写操作必须用 source = base.chatChain。
  const chat = source.slice(source.indexOf('function ChatModelFieldsInner'), source.indexOf('function TtsFields'))
  assert.doesNotMatch(chat, /chain\.slice\(\)/, '禁止对 VNode 数组 chain 做 slice')
  assert.doesNotMatch(chat, /\[\.\.\.chain/, '禁止把 VNode 数组 chain 展开进配置')
  assert.match(chat, /source\.slice\(\)/, '排序必须从 source 派生')
})

test('聊天模型保存：不在 DSH 目录里的供应商会被移除（目录读不到时不删）', () => {
  // 用户口径（2026-11-26）：环里只留 DSH 已配置的供应商。目录读取失败
  // （providers 为空）时必须原样保留——不能因为一次网络失败清空用户配置。
  const chat = source.slice(source.indexOf('function ChatModelFieldsInner'), source.indexOf('function TtsFields'))
  assert.match(chat, /known\.has\(item\.provider\)/, '保存时必须过滤不在目录里的供应商')
  assert.match(chat, /providers\.length === 0 \|\|/, '目录为空（未读到）时不得删除任何环')
  assert.match(chat, /不在 DSH 目录里，保存时会被移除/, '界面必须显式列出将被移除的供应商')
})

test('D130/2026-12-21：TTS 音色下拉；Edge 与音调字段退役，首位供应商标「默认」', () => {
  const tts = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqStatusCard'))
  assert.match(tts, /fetch\('\/pet\/v1\/admin\/tts\/voices'\)/, '音色目录走管理端点')
  assert.doesNotMatch(tts, /value: ring\.voice, placeholder: protocol\.voice/, '旧的手填音色文本框已退役')
  assert.match(tts, /'data-voice-picker': ''/, '音色改为可展开的自定义下拉（× 删除需要按钮，原生 option 放不下）')
  assert.match(tts, /availableVoices\(ring, index, voiceEntry\)/, '下拉内容 = 服务端目录 + 手动音色 − 隐藏名单')
  assert.doesNotMatch(source, /音调（Hz，0 = 默认）|音调目前只对 Edge TTS 生效|启用 Edge TTS 兜底|edgeTtsFallback|pitch/, 'Edge 兜底开关与音调字段整个删除')
  assert.match(tts, /index === 0 \? '（默认）' : ''/, '排第一 = 未绑定档的默认，不再叫「主」')
  assert.doesNotMatch(tts, /（主）/, 'TTS 页不再有「主 / 备」口径（失败不换别家）')
  assert.match(tts, /排第一的供应商是未绑定档的默认/, '页面说明写清默认口径')
  assert.match(tts, /合成失败只在同一供应商上重试，不再换别家出声；重试仍失败时桌宠改用本地引擎，QQ \/ Web 只输出文字。/, '页面说明写清单环重试与回退去向')
})

test('D133：聊天软件 → QQ → 三页三级导航；群入口可删除；QQ 主人多 ID 口径', () => {
  const settings = source.slice(source.indexOf('function PetSuiteSettings'))
  assert.match(settings, /const \[qqTab, setQqTab\]/, 'QQ 内部三页状态')
  assert.match(settings, /tabButton\(\{ id: 'qq', title: 'QQ'/, '聊天软件下保留 QQ 菜单项')
  assert.match(settings, /'aria-label': 'QQ 配置页'/, 'QQ 三页是 QQ 的下级导航')
  assert.match(settings, /tab: qqTab/, 'QqConfigPage 接 QQ 内部 tab')
  const bindings = source.slice(source.indexOf('function EntryBindingSection'), source.indexOf('function guarded'))
  assert.match(bindings, /removeEntry/, '群入口有删除处理')
  assert.match(bindings, /'删除'\)/, '群入口行显示删除按钮')
  // D134：field 与裸按钮同排时按钮必须 32px + alignSelf:flex-end（贴输入框底边）
  assert.doesNotMatch(bindings, /style: buttonStyle/, '绑定区按钮不得用 30px 裸按钮样式')
  assert.match(bindings, /style: fieldButtonStyle, title: '从入口列表移除/, '删除按钮用与输入框等高的样式')
  assert.match(bindings, /style: fieldButtonStyle, onClick: addGroup/, '添加群入口按钮用与输入框等高的样式')
  assert.match(source, /const fieldButtonStyle = \{ \.\.\.buttonStyle, height: 32, alignSelf: 'flex-end' \}/, '公共定义：按钮与输入框同高且贴底对齐')
  assert.match(source, /QQ 主人 \/ 群聊/, '入口绑定标题改名')
  assert.match(source, /多个号都算同一个主人/, '管理员多 ID 主人口径写进界面')
})

test('D132：档卡推理等级删除（默认按模型 + 通道默认），卡库独立成聊天配置页签，QQ 分三页', () => {
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.doesNotMatch(editor, /推理等级/, '档卡不再重复推理等级')
  const settings = source.slice(source.indexOf('function PetSuiteSettings'))
  // `\s*\n\s*`：与下面同族断言同款——`\s*` 吃得下 CRLF 的 `\r`（git autocrlf 会把工作区规范成 CRLF，裸 `\n` 会红）
  assert.match(settings, /id: 'cards',\s*\n\s*title: '卡库'/, '卡库是聊天配置里的独立页签')
  assert.match(settings, /if \(modelTab === 'cards'\) return h\(CardsEditor, \{ reloadOverview \}\)/, '卡库页签接 CardsEditor')
  const slots = source.slice(source.indexOf('function SlotsEditor'), source.indexOf('function CardsEditor'))
  assert.doesNotMatch(slots, /function CardRow|＋ 新建卡/, '档与入口页不再含卡库')
  assert.match(settings, /title: '通用配置'/, 'QQ 通用配置页')
  assert.match(settings, /title: 'OneBot'/, 'QQ OneBot 页')
  assert.match(settings, /title: '官方 Bot'/, 'QQ 官方 Bot 页')
  const qq = source.slice(source.indexOf('function QqConfigPage'), source.indexOf('function LiveConfigPage'))
  assert.match(qq, /tab === 'general'/, 'QQ 页按 tab 分区')
  assert.match(qq, /tab === 'onebot'/, 'OneBot 分区')
  assert.match(qq, /tab === 'official'/, '官方 Bot 分区')
})

test('D131/2026-12-21：档卡只选模型供应商；TTS 只绑一个供应商 + 音色，音色目录与语音合成同源', () => {
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.doesNotMatch(editor, /field\('模型',/, '档卡不再让用户重选模型 id')
  assert.doesNotMatch(editor, /field\('语速|field\('音调/, '档卡不再重复语速/音调输入框')
  assert.match(editor, /configuredChatProviders\.find\(\(o\) => o\.value === provider\)/, '模型 id 从聊天链里已配的供应商带出')
  assert.match(editor, /field\('TTS 供应商', selectInput\(ttsDraft\?\.channelId \|\| ''/, '档卡只有一个 TTS 供应商下拉')
  assert.match(editor, /field\('音色', selectInput\(String\(ttsDraft\.voiceIds \|\| ''\), slotVoiceOptionsFor\(ttsDraft\)/, '该供应商下选一个音色')
  assert.doesNotMatch(editor, /＋ 添加 TTS 供应商|moveTts|ttsDrafts\b|setTtsDrafts\b/, '多绑定行与排序按钮退役')
  assert.doesNotMatch(editor, /ttsBindings|set-tts-bindings/, '不再读写多绑定字段')
  assert.match(editor, /op: 'set-tts-binding', slotId: slot\.id, ttsBinding: tts\.value/, '保存写单绑定 op')
  assert.match(editor, /voiceOptionsFor\(/, '音色下拉复用语音合成页同款目录')
  const slotEditor = source.slice(source.indexOf('function SlotsEditor'), source.indexOf('function CardsEditor'))
  assert.match(slotEditor, /data\.ttsChannels/, 'TTS 下拉融合总览渠道（patch 来的环不能漏）')
  assert.match(slotEditor, /ringKey: voiceRingKey\(ring, i\)/, '音色偏好 key 与语音合成页一致')
})

test('D183：Breeze 目录拉取失败时档卡显式提示，不把当前 voc_ 音色当全部', () => {
  const slots = source.slice(source.indexOf('function SlotsEditor'), source.indexOf('function CardsEditor'))
  assert.match(slots, /error: String\(voiceEntry\?\.error \|\| ''\)/, '目录错误随渠道带进档卡')
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.match(editor, /ttsVoiceError/, '档卡有目录失败提示')
  assert.match(editor, /音色目录读取失败：\$\{ttsVoiceError\}/, '提示文案带具体原因')
})

test('D182/2026-12-21：档卡 TTS 默认「未绑定」（= 语音合成里排第一的），一选供应商就出音色下拉', () => {
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.match(editor, /\{ value: '', label: '（未绑定，走语音合成里排第一的）' \}/, '未绑定有显式占位项')
  assert.match(editor, /if \(!channelId\) return null/, '未绑定存成 null（不写空渠道）')
  // `\s*\n\s*`：吃得下 CRLF 的 `\r`（同 D132 的同族断言）
  assert.match(editor, /ttsDraft\?\.channelId\s*\n\s*\? field\('音色', selectInput\(/, '选了供应商才出音色下拉')
  assert.match(editor, /const b = s\?\.ttsBinding\s*\n/, '草稿只读服务端下发的单个 ttsBinding')
  assert.match(editor, /const ttsKey = JSON\.stringify\(ttsDraftOf\(slot\)\)\s*\n\s*useEffect\(\(\) => \{ setTtsDraft\(ttsDraftOf\(slot\)\) \}, \[ttsKey\]\)/, '保存后草稿随服务端字段回写（不回显旧值）')
})

test('D181：档卡 TTS 下拉不列 Edge，音色目录随配置刷新且紧凑显示', () => {
  const slots = source.slice(source.indexOf('function SlotsEditor'), source.indexOf('function CardsEditor'))
  assert.match(slots, /configSnapshot\?\.value\?\.ttsChain \|\| \[\]\)\.filter\(\(ring\) => String\(ring\?\.id \|\| ''\)\.trim\(\) !== 'edge-tts'\)/, '档卡渠道列表过滤掉 Edge 环')
  assert.match(slots, /\}, \[reloadTick, configSnapshot\?\.revision\]\)/, '音色目录跟随配置 revision 重新拉取')
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.match(editor, /slotSelectFieldStyle = \{ flex: '0 1 200px'/, '档卡 TTS 下拉固定紧凑宽度')
  assert.match(editor, /shortVoice\(full, 22\)/, '超长音色名（样本 data URL）截断显示')
  assert.match(editor, /title: full/, '完整名称放 title 不丢失信息')
  assert.match(editor, /seen\.has\(o\.value\)/, '同名音色去重')
})

test('D180：换供应商/协议时音色 ID 不串用（各自重置，MiMo 样本例外）', () => {
  const tts = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqStatusCard'))
  assert.match(tts, /const nextVoice = sample && next\.id === 'mimo-chat' \? ring\.voice : \(next\.voice \|\| ''\)/, '语音合成页换协议 = 新协议默认音色')
  assert.doesNotMatch(tts, /ring\.voice \|\| next\.voice \|\| ''/, '不再把上一家音色带到新协议')
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.match(editor, /patchTts\(\{ channelId: v, voiceIds: '' \}\)/, '档卡换供应商清空已选音色')
})

test('D178：档卡音色下拉与「语音合成」页面共用同一目录口径（隐藏 / 手动添加即时同步）', () => {
  const shared = source.slice(source.indexOf('function voiceOptionsFor'), source.indexOf('function normalizeTtsRing'))
  assert.match(shared, /base\.filter\(\(v\) => !hidden\.includes\(v\.value\)\)/, '服务端目录去掉用户隐藏的音色')
  assert.match(shared, /custom\.filter\(\(v\) => !hidden\.includes\(v\.id\)\)/, '手动添加的音色进下拉')
  assert.match(shared, /ring\?\.voicePrefsKey \|\| voiceRingKey\(ring, index\)/, '档卡按供应商的偏好 key 复用同一份 localStorage')
  const tts = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqStatusCard'))
  assert.match(tts, /const availableVoices = \(ring, index, entry\) => voiceOptionsFor\(ring, index, entry, voicePrefs, ring\?\.voice\)/, '语音合成页也走共享函数')
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.match(editor, /loadVoicePrefs\(\)/, '档卡每次渲染读取同一份音色偏好')
  assert.match(editor, /'（用供应商默认音色）'/, '空音色 = 走环默认')
})

test('D130：四链供应商可命名，档卡绑定下拉读已配置的名字', () => {
  assert.match(source, /供应商名（显示名，空 = 用协议\/序号）/, 'STT 环有名字输入框')
  assert.match(source, /供应商名（档卡绑定下拉显示）/, 'TTS 环有名字输入框')
  assert.match(source, /供应商名（档卡模型下拉显示）/, '聊天链环有名字输入框')
  assert.match(source, /视觉供应商名（显示名）/, '视觉模型有名字输入框')
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.doesNotMatch(editor, /'＋ 绑定模型'|'＋ 绑定 TTS'/, '档卡不再有绑定按钮')
  assert.match(editor, /'（未绑定，走链首）'/, '聊天模型常驻下拉含未绑定项')
  assert.match(editor, /留空 = 用供应商默认音色。合成失败只在绑定的这个供应商上重试，不会换成别家/, 'TTS 绑定说明（单环重试，不逐家回退）')
  assert.match(editor, /configuredChatProviders/, '聊天下拉来自聊天链已配置供应商')
  assert.match(editor, /configuredTtsChannels/, 'TTS 下拉来自语音合成链已配置供应商')
})

test('D130：导航改为聊天软件/直播二级菜单，可选组件菜单退役', () => {
  assert.match(source, /const \[chatAppTab, setChatAppTab\]/, '聊天软件二级导航状态')
  assert.match(source, /const \[liveTab, setLiveTab\]/, '直播二级导航状态')
  assert.match(source, /title: '聊天软件'/, '顶栏一级 = 聊天软件')
  assert.match(source, /title: '直播'/, '顶栏一级 = 直播')
  assert.doesNotMatch(source, /title: '可选组件'/, '可选组件菜单删除')
  assert.doesNotMatch(source, /function ComponentsOverview/, '组件看板死代码删除')
  assert.match(source, /aria-label': '聊天软件'/, '聊天软件子导航语义')
  assert.match(source, /aria-label': '直播'/, '直播子导航语义')
})

test('D130：直播三窗对话名 = b站-礼物 / b站-主人 / b站-弹幕', () => {
  assert.match(source, /b站-礼物/, '礼物窗')
  assert.match(source, /b站-主人/, '主人窗')
  assert.match(source, /b站-弹幕/, '弹幕窗')
  assert.doesNotMatch(source, /直播 \$\{room\}\$\{name \? `·\$\{name\}` : ''\}/, '不再用「直播 房号·功能」当对话名')
})

test('D129：通道旋钮分散到各功能区——聊天模型页不再有通道默认，QQ 两种传输共用一份', () => {
  const chat = source.slice(source.indexOf('function ChatModelFieldsInner'), source.indexOf('function TtsFields'))
  assert.doesNotMatch(chat, /通道默认（联网搜索 \/ 推理等级）/, '聊天模型页不再堆通道旋钮')
  assert.doesNotMatch(chat, /base\.channelDefaults|path: \['channelDefaults'\]/, '通道旋钮保存不混在聊天模型保存里')
  assert.match(source, /function ChannelKnobFields/, '共用通道旋钮组件必须存在')
  assert.match(source, /path: \['channelDefaults'\]/, '旋钮写回 core config.channelDefaults')
  assert.match(source, /h\(ChannelKnobFields, \{ channel: 'pet'/, '桌宠页挂 pet 旋钮')
  assert.match(source, /h\(ChannelKnobFields, \{[\s\S]{0,80}channel: 'qq'/, 'QQ 页挂一份 qq 旋钮（官方 Bot + OneBot 共用）')
  assert.match(source, /h\(ChannelKnobFields, \{[\s\S]{0,80}channel: 'live'/, '直播页挂 live 旋钮')
  assert.doesNotMatch(source, /CHANNELS = \[[\s\S]{0,400}qq-official/, '不再把官方 Bot / OneBot 拆成两份配置')
  assert.match(source, /Web 是会话总览，不是绑定入口/, 'Web 旋钮不下放到功能区时给出显式说明')
})

/* ---------------------------------------------------------------- D59 Web 朗读按钮 */

const webtts = readFileSync(fileURLToPath(new URL('../package/client/webtts.mjs', import.meta.url)), 'utf8')
const pkgJson = JSON.parse(readFileSync(fileURLToPath(new URL('../package/package.json', import.meta.url)), 'utf8'))

test('朗读按钮：挂 assistant-actions 槽、同源调 /pet/v1/tts、再点停止（D59）', () => {
  assert.match(webtts, /conversation\.chat\.assistant-actions/, '必须挂官方助手动作行插槽')
  assert.match(webtts, /credentials:\s*'same-origin'/, '请求必须走同源 cookie 鉴权')
  assert.match(webtts, /\/pet\/v1\/tts/, '合成入口必须是 tts row 的 /pet/v1/tts')
  assert.match(webtts, /revokeObjectURL/, '停止路径必须释放 blob URL')
  assert.match(webtts, /splitSpeechChunks/, '长回复必须按句切段（服务端 600 字截断不能丢内容）')
  assert.match(webtts, /'x-pet-strips-actions':\s*'1'/, '客户端已剥括号舞台指示：请求头向服务端声明，服务端据此对「没话可念」直接回绝')
})

test('朗读按钮：服务常驻（D74 tts row 退役）恒渲染；失败显式报错（红线 7）', () => {
  assert.match(webtts, /tts row 退役（服务随 core 常驻）/, 'D74 口径：不再做组件预检')
  assert.match(webtts, /if \(!visible\) return null/, '显隐面保留（点击失败路径用）')
  assert.match(webtts, /error\?\.code/, '错误必须带 code（显式，不静默）')
  assert.match(webtts, /role:\s*'status'/, '错误文案必须可被读屏/状态区捕获')
})

test('voice.mjs 必须动态加载朗读按钮且失败不拖垮其余挂载', () => {
  assert.match(source, /import\('\/pet\/v1\/client\/webtts\.mjs'\)/, 'webtts 经 host 绝对路径加载')
  assert.match(source, /朗读按钮挂载失败/, '挂载失败必须显式留痕（红线 7）')
  assert.match(source, /webttsCleanup\(\)/, '卸载时必须停止播放')
})

test('package.json 必须注入 dsh-client-ui-chat（assistant-actions 插槽的宿主依赖）', () => {
  const inject = pkgJson?.dsh?.client?.inject ?? []
  assert.ok(inject.includes('@deepseek-ai/dsh-client-ui-chat'), `实际 inject = ${JSON.stringify(inject)}`)
})

/* ---------------------------------------------------------------- D60 QQ 配置页 */

test('QQ 配置页：只在设置 → 鲸鱼娘挂载，不注册 plugins.row.config（D77 收敛）', () => {
  assert.doesNotMatch(source, /ctx\.slots\.inject\('plugins\.row\.config'/, 'D77：各行不再挂插件页行配置槽（唯一入口 = 设置 → 鲸鱼娘）')
  assert.match(source, /h\(QqConfigPage, \{ view: 'page', tab: qqTab,[\s\S]{0,80}form: \{ state: qqSnapshot/, 'QqConfigPage 必须由设置 → 鲸鱼娘 QQ 页签挂载')
  assert.match(source, /function QqConfigPage/, 'QqConfigPage 必须存在')
  assert.match(source, /function QqStatusCard/, '连接状态卡必须存在')
  // 表单面字段齐全（红线 8：QQ 的 AI 相关配置全在 DSH 插件设置）
  assert.match(source, /协议端 ws 地址/, 'ws 地址字段')
  assert.doesNotMatch(source, /token 凭据名/, 'D146：token 凭据名输入框已移除')
  assert.match(source, /token（明文）/, 'token 明文字段')
  assert.match(source, /管理员 QQ 号/, '管理员 QQ（owner 判定）字段')
  assert.match(source, /单群每分钟回复上限/, 'D23 群闸门：窗口')
  assert.match(source, /同用户冷却（秒）/, 'D23 群闸门：冷却')
  // D119：回复字数上限的设置面迁到档卡（按档配置）——QQ 页不再放这个字段
  assert.doesNotMatch(source, /回复单条上限（字）/, 'D119：QQ / 直播页不再配置回复字数上限')
})

test('QQ 官方 Bot 传输配置面（D70）：appId/secret/ownerOpenids 落表单与 patch', () => {
  // 表单面（红线 8：官方 Bot 配置全在 DSH 插件设置）
  assert.match(source, /启用官方 Bot 传输（可与 OneBot 并存；文本 \+ 语音；收语音用平台识别、发语音用咱们的 TTS）/, '启用开关 + 能力边界口径（D142 语音已支持）')
  assert.match(source, /AppID/, 'appId 字段')
  assert.doesNotMatch(source, /AppSecret 凭据名/, 'D146：AppSecret 凭据名输入框已移除')
  assert.match(source, /AppSecret（明文）/, 'appSecret 字段')
  assert.match(source, /主人 openid 列表（逗号分隔；多个 ID 都算同一个主人/, 'ownerOpenids 字段')
  assert.match(source, /私聊机器人一句即出现在「添加」面板；也可手填/, 'openid 出处指引（添加面板联动）')
  // 草稿归一 + 保存 ops（照 onebot 整对象模式）
  assert.match(source, /official: \{\s*enabled: ofc\.enabled === true/, 'draft 归一：official 对象')
  assert.match(source, /\{ op: 'set', path: \['official'\], value: \{/, 'official 整对象落配置')
  assert.match(source, /ownerOpenidsText: saved\.official\.ownerOpenids\.join\(', '\)/, 'ownerOpenids 草稿态为逗号文本')
  // 能力边界与 D22 口径写进页面
  assert.match(source, /官方传输默认只收「@ 它」的群消息与「私聊它」的消息/, '平台特性口径')
  assert.match(source, /qq-official-group:\*/, '群入口形态可见（档与入口绑定指引）')
  assert.match(source, /被动回复每条消息最多 5 次/, '被动窗口径')
  // 状态卡 official 行
  assert.match(source, /function officialCard/, 'officialCard 必须存在')
  assert.match(source, /官方 Bot 传输/, '状态卡 official 标题')
  assert.match(source, /token 剩余 /, 'token 有效期展示')
})

test('QQ 全量群消息开关在通用配置（D140）：OneBot 与官方 Bot 共用', () => {
  assert.match(source, /获取群内全部消息（D140：OneBot 与官方 Bot 通用）/, '通用配置页开关')
  assert.match(source, /\{ op: 'set', path: \['groupMessages'\], value: base\.groupMessages === true \}/, '顶层保存 ops')
  assert.match(source, /「获取群内全部消息」开关已移至「通用配置」/, '官方页指向通用配置')
  assert.doesNotMatch(source, /checked: base\.official\.groupMessages/, '官方页不再有独立开关')
})

test('QQ 双传输分账与 openid 添加面板（D72/D73）', () => {
  // 计数分账：OneBot 块显 onebotCounters，official 块显 official.counters
  assert.match(source, /const c = data\.onebotCounters \|\| counters/, 'OneBot 块用 onebotCounters（分账）')
  assert.match(source, /const c = official\.counters \|\| \{\}/, 'official 块用 official.counters（分账）')
  assert.match(source, /各自分账，D72/, '分账口径写进页面')
  // 轮询上提（D73）：表单层轮询，状态卡纯渲染（表单与添加面板共用一份数据）
  assert.match(source, /function QqStatusCard\(\{ data = null, error = null, onPickOpenid, bindings = null, groupLinks = \[\] \} = \{\}\)/, '状态卡纯渲染（接收 data/error + 绑定数据）')
  assert.match(source, /h\(QqStatusCard, \{ data: qqStatusData, error: qqStatusError, bindings: overview\?\.bindings, groupLinks: base\.groupLinks \?\? \[\] \}\)/, '表单传入轮询数据 + 绑定数据')
  assert.match(source, /状态轮询上提到表单层（D73）/, '轮询上提注释在位')
  // openid 添加面板（D73）：字段右侧「添加」按钮 + 从新到旧 10 条 + 一键添加
  assert.match(source, /showOpenidPicker \? '收起 ▴' : '添加 ▾'/, '字段右侧添加/收起按钮')
  assert.match(source, /最近捕获（从新到旧，点「添加为主人」）：/, '面板从新到旧口径')
  assert.match(source, /already \? '已在列表' : '添加为主人'/, '一键添加 + 已在列表标灰')
  assert.match(source, /从新到旧，最多 10 条/, '空态指引（最多 10 条）')
  assert.match(source, /最近 openid（新→旧，一键添加入口在下方「主人 openid 列表」旁）：/, '状态卡纯展示（新→旧 + 指引）')
  assert.match(source, /最近群消息：\$\{official\.lastGroupDiag\.text/, 'D159：官方状态卡直显最近群消息判定轨迹（收了不回能看出卡在哪）')
  assert.match(source, /@识别 \$\{official\.lastGroupDiag\.atMe/, 'D159：@ 识别结果可见')
  assert.match(source, /入口 \$\{official\.lastGroupDiag\.entry/, 'D160：官方群入口钥匙（qq-official-group:openid）在状态卡直显')
  assert.match(source, /officialGroups: \(qqStatusData\?\.official\?\.recentGroups \?\? \[\]\)\s*\.filter/, 'D165：最近官方群作为 openid 下拉数据源（已归一的过滤掉）')
  assert.doesNotMatch(source, /lastGroupDiag\?\.entry \? \[qqStatusData\.official\.lastGroupDiag\.entry\]/, 'D163：不再自动新建入口（撤销 D160 自动并入）')
  assert.match(source, /已把 openid 加进主人列表（记得点保存）/, '一键填入的显式状态提示')
  assert.match(source, /该 openid 已在主人列表里/, '重复填入显式提示')
  // 多主人口径（qq-private 共用）
  assert.match(source, /主人支持填多个（逗号分隔）/, '多主人口径可见')
  assert.match(source, /私聊共用 qq-private 同一档同一份对话记忆/, '共用档/会话语义可见')
})

test('QQ 状态卡：10s 轮询 /pet/v1/qq/status 且带同源凭据；失败显式报错', () => {
  assert.match(source, /fetch\('\/pet\/v1\/qq\/status',\s*\{\s*credentials:\s*'same-origin'/, '状态轮询必须带 same-origin 凭据')
  assert.match(source, /QQ_STATUS_POLL_MS = 10_000/, '轮询间隔常量必须存在（10s）')
  assert.match(source, /setInterval\(load, QQ_STATUS_POLL_MS\)/, '必须用定时轮询')
  assert.match(source, /QQ 状态读取失败：/, '轮询失败必须显式显示（红线 7）')
  assert.match(source, /qq-component-disabled/, '组件未启用（404）必须给出去处提示')
})

test('QQ 输出模式下拉：三模式全可用且标注自动降级（D61 语音链，红线 7）', () => {
  const qq = source.slice(source.indexOf('const OUTPUT_MODES'), source.indexOf('function QqConfigPage'))
  assert.match(qq, /id: 'text', label: '[^']*', disabled: false/, 'text 模式存在且可用')
  assert.match(qq, /id: 'voice', label: '[^']*语音失败自动补发文本[^']*', disabled: false/, 'voice 模式可用且标注失败自动补文本')
  assert.match(qq, /id: 'text\+voice', label: '[^']*', disabled: false/, 'text+voice 模式可用')
})

test('QQ 语音链配置面（D61）：群语音转写上限 + ffmpeg 路径 + 降级文案', () => {
  // 语音链字段散布在 OUTPUT_MODES 之后的 normalizeQqDraft / save / 表单里，整文件匹配
  assert.match(source, /voicePerGroupPerMinute: num\(g\.voicePerGroupPerMinute, 3\)/, '草稿归一：群语音转写上限默认 3')
  assert.match(source, /voicePerGroupPerMinute: clampNum\(base\.gate\.voicePerGroupPerMinute, 3, 1, 60\)/, '保存钳制：1..60')
  assert.match(source, /单群每分钟语音转写上限/, '表单字段存在')
  assert.match(source, /value: String\(base\.ffmpegPath \|\| ''\)\.trim\(\)/, '保存：ffmpegPath 落配置')
  assert.match(source, /ffmpeg 路径（语音输出 silk 转码；留空 = 只查 PATH）/, 'ffmpeg 表单字段存在')
  assert.match(source, /任何语音失败都会自动降级补发文本/, '降级口径写进页面文案（红线 7）')
  assert.match(source, /voiceGroups\.length > 0 \? `群语音窗口：/, '状态卡展示群语音窗口（D21）')
})

test('记忆蒸馏（M1.5/D79/D101）：聊天配置子页签 + 开关/时刻/条数/模型字段 + 保存落 distill 路径', () => {
  assert.match(source, /id: 'distill',/, '蒸馏子页签必须在聊天配置里')
  assert.match(source, /function DistillFields/, 'DistillFields 组件必须存在')
  assert.match(source, /modelTab === 'distill'\) return h\(DistillFields, \{ snapshot, mutate \}\)/, '子页签切换必须接上 DistillFields')
  assert.match(source, /自动蒸馏（每日定时 \/ 攒够条数，只作用于已启用蒸馏的档）/, '自动触发开关字段（出厂关，用户裁定）')
  assert.match(source, /每日触发时刻（HH:MM）/, 'dailyAt 字段')
  assert.match(source, /攒够条数（提前触发）/, 'everyMessages 字段')
  assert.match(source, /path: \['distill'\]/, '保存写 config.distill（volatile 热更新）')
  assert.match(source, /绝不记成主人的事（红线 3）/, '喂料归属口径写进页面文案（D116）')
  // D101：蒸馏专用模型选择（同 DSH 目录 + 跟随聊天链清空）
  assert.match(source, /蒸馏模型（D101）/, '蒸馏模型配置区块可见')
  assert.match(source, /fetch\('\/pet\/v1\/admin\/models'\)[\s\S]*distill/, '蒸馏页签拉 DSH 模型目录')
  assert.match(source, /path: \['distill'\]/, '模型随 distill 路径一起保存')
  assert.match(source, /contextWindow，具体容量以 DSH 当前配置为准/, '上下文/压缩遵循 DSH 模型的口径写进页面（不写死数值）')
  assert.doesNotMatch(source, /当前 400k/, '不得写死 contextWindow 数值（口径漂移）')
})

/* ---------------------------------------------------------------- R26 主动唤醒 */

test('主动唤醒（R26，推翻 D7）：子页签 + 全局设置写 config.proactive + 逐对话勾选 / 立即唤醒走 admin/proactive', () => {
  assert.match(source, /id: 'proactive',/, '主动唤醒子页签必须在聊天配置里')
  assert.match(source, /function ProactiveFields/, 'ProactiveFields 组件必须存在')
  assert.match(source, /modelTab === 'proactive'\) return h\(ProactiveFields, \{ snapshot, mutate, overview: overviewOf\(\), reloadOverview \}\)/, '子页签切换必须接上 ProactiveFields（带总览与刷新回调）')
  // 全局设置：一次写整块（与记忆蒸馏同款），字段齐全
  assert.match(source, /path: \['proactive'\]/, '保存写 config.proactive（volatile 热更新）')
  for (const label of ['启用主动唤醒（总开关', '最短间隔（分钟）', '最长间隔（分钟）', '免打扰开始（HH:MM）', '免打扰结束（HH:MM）', '连续没人回的上限', '每个对话每天上限', '唤醒指令']) {
    assert.ok(source.includes(label), `字段文案：${label}`)
  }
  assert.match(source, /\{\{current_time\}\}/, '占位符说明写进页面')
  // 逐对话勾选 + 立即唤醒：走管理面；处理器只拿 key 与布尔（从数据派生，§9 #53）
  assert.match(source, /const PROACTIVE_ADMIN_API = '\/pet\/v1\/admin\/proactive'/, '管理路由')
  assert.match(source, /postAdmin\(PROACTIVE_ADMIN_API, \{ op: 'set-target', key, enabled: next \}\)/, '勾选')
  assert.match(source, /postAdmin\(PROACTIVE_ADMIN_API, \{ op: 'run', key \}\)/, '立即唤醒')
  assert.doesNotMatch(source, /toggle\(\{\s*key/, '勾选处理器不得从渲染节点取值（§9 #53）')
  // 可选范围口径写进页面
  assert.match(source, /直播三窗（插件发不了弹幕）和非主人的私聊（对方没同意过）不在可勾范围/, '可选范围说明')
  // 总开关关着时必须显式提醒（不静默）
  assert.match(source, /总开关现在是关的：下面勾了也不会自动发/, '总开关关闭提醒')
})

test('主动唤醒（R26 追加）：总览没取到不显示成「没有对话」——进页签重取、退避重试、到头给原因与重试按钮；发出方式跟随渠道设置', () => {
  // 起因是实测：宿主刚重启时页面先于插件路由就绪打开，首次取总览落空且外层不重取，
  // 清单一直显示「还没有任何对话」（实际有 3 条）。「没加载到」与「确实没有」必须分开。
  assert.match(source, /const overviewReady = Boolean\(overview\?\.proactive\)/, '以总览里有没有 proactive 判断加载到没有')
  assert.match(source, /const PROACTIVE_OVERVIEW_ATTEMPTS = 6/, '重试次数是具名常量')
  assert.match(source, /Math\.min\(1500 \* attempts, 6000\)/, '退避重试')
  assert.match(source, /setAttempts\(\(n\) => n \+ 1\); reloadOverview\?\.\(\)/, '每次重试都真的重取总览')
  assert.match(source, /正在加载档与入口总览…/, '加载中显式说')
  assert.match(source, /档与入口总览没取到：宿主可能刚重启/, '到头说明原因（不静默）')
  assert.match(source, /宿主里的插件没有主动唤醒服务/, '旧版宿主也能认出来')
  assert.match(source, /onClick: retryOverview \}, '重试'\)/, '给重试按钮')
  // 空态文案只在「总览已加载」的分支里
  assert.match(
    source,
    /!overviewReady\s*\n\s*\? h\('div'[\s\S]{0,1200}?\n\s*: groups\.length === 0\s*\n\s*\? h\('p', \{ style: hintStyle \}, '还没有任何对话/,
    '空态文案必须在 overviewReady 为真的分支之后',
  )
  // 发出方式跟随渠道设置：QQ 看 QQ 行的输出模式，桌宠看「念出回复」开关——不再写死成文本
  assert.match(source, /qq: 'QQ 消息（按 QQ 输出模式）'/, '投递徽标')
  assert.match(source, /桌宠开着「念出回复」就朗读；QQ 对话按 QQ 行的输出模式发（文本 \/ 语音/, '说明文案')
})

/* ---------------------------------------------------------------- D64 档卡编辑器 */

test('档卡编辑器（D64/D79）：SlotsEditor/SlotCard/CardRow 组件与聊天配置子页签接线', () => {
  assert.match(source, /function SlotsEditor/, 'SlotsEditor 必须存在')
  assert.match(source, /function SlotCard/, '单档编辑卡必须存在')
  assert.match(source, /function CardRow/, '卡库行编辑器必须存在')
  assert.match(source, /h\(SlotsEditor, \{ configSnapshot: snapshot, reloadOverview \}\)/, '「档与入口」子页签渲染位必须接上 SlotsEditor')
  assert.doesNotMatch(source, /SlotsOverview/, '旧只读 SlotsOverview 已退役（不留死代码）')
  assert.match(source, /可编辑档、模型与 TTS 供应商、能力开关/, '子页签 desc 必须声明可编辑')
  assert.match(source, /入口绑定在各自功能区/, '子页签 desc 必须指路功能区')
  assert.match(source, /卡库 = 全局角色卡，任意档可引用/, '卡库区必须存在')
})

test('档卡编辑器：三个 admin 写端点 + 数据源（overview/models）接线（D64）', () => {
  assert.match(source, /'\/pet\/v1\/admin\/slots'/, 'slots 写端点')
  assert.match(source, /'\/pet\/v1\/admin\/cards'/, 'cards 写端点')
  assert.match(source, /'\/pet\/v1\/admin\/bindings'/, 'bindings 写端点')
  assert.match(source, /fetch\('\/pet\/v1\/admin\/overview'\)/, '编辑器数据源 = overview')
  assert.match(source, /data\.ttsChannels/, 'TTS 渠道下拉数据源 = overview.ttsChannels')
  // 编辑器的 select 全走 selectInput helper（#48 护栏覆盖）；不得手搓 select
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.doesNotMatch(editor, /h\('select'/, '档编辑器不得手搓 select（统一 selectInput）')
})

test('档卡编辑器 D101：档级蒸馏总开关接线（勾=全参与，不勾=不蒸馏）', () => {
  assert.match(source, /op: 'set-distill-enabled'/, 'set-distill-enabled op 必须接上')
  assert.match(source, /slot\.distillEnabled === true \|\| slot\.distillGroups === true/, '开关读档级字段（兼容老 distillGroups，无字段=关）')
  // D115：本地乐观态——勾选立即回显，失败回滚，不被异步 reload 弹回
  assert.match(source, /setDistillOn\(next\)/, '勾选即时回显')
  assert.match(source, /if \(!data\?\.ok\) setDistillOn\(/, '保存失败回滚')
  assert.match(source, /checked: distillOn/, 'checkbox 绑定本地状态')
  assert.match(source, /启用蒸馏（勾选后本档所有会话/, '开关文案必须可见')
  // D116：身份口径进页面；「直播弹幕永不蒸馏」与代码相反（D102 起由档开关决定），不得复活
  assert.match(source, /认人只看 ID/, 'D116 身份口径文案在位')
  assert.match(source, /绝不记成主人的喜好或约定/, '他人话只记成「关于别人」记录的口径在位')
  assert.doesNotMatch(source, /永不蒸馏|永不进蒸馏/, '与代码相反的旧红线文案已清')
})

test('档卡编辑器：确认码两段式显式可见（红线 7，D64）', () => {
  assert.match(source, /function ConfirmPanel/, '确认面板组件必须存在')
  assert.match(source, /confirm-required/, '第一段：无码请求识别 confirm-required')
  assert.match(source, /confirmCode: pending\.code/, '第二段：带码重发')
  assert.match(source, /60 秒内有效/, '确认码时效文案必须显式')
  assert.match(source, /执行失败：\$\{data\.error/, '服务端拒绝必须回显到状态区（红线 7）')
  // D112：旧出厂档与新建档同待遇——删档按钮不再禁用（服务端不再拒绝）
  assert.doesNotMatch(source, /disabled: slot\.factory/, 'factory 档删档按钮不得禁用')
  assert.match(source, /旧出厂档同样可删/, '旧档标记文案必须说明可删')
})

test('档卡编辑器 D112/D129：新建档展开全表单即可设会话目录 + 卡库直接建卡 + 入口显式绑定', () => {
  assert.match(source, /workspaceFolder: '', ownerTitle: '', replyCharLimit: null/, '新建档模板含会话目录、称呼与完整配置')
  assert.match(source, /isNew: true, onCreate: createSlot/, '新建档复用完整档卡表单')
  assert.match(source, /field\('会话文件夹（在 workspace 下；空 = 用档名）'/, '展开后的表单里有会话目录输入框')
  assert.match(source, /op: 'create', name: draft\.name, personaPrompt: draft\.personaPrompt/, '卡库可直接新建卡（出厂无卡）')
  assert.match(source, /入口绑定已按通道归位/, '档与入口页不再堆绑定区，只留指路文案')
  assert.match(source, /出厂无预设/, '页面说明必须写明出厂无预设')
})

test('D129：档卡只有一个「保存」按钮（基本信息 / 模型 / TTS / 能力一次落盘）', () => {
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.match(editor, /const saveAll = async/, '统一保存入口必须存在')
  assert.doesNotMatch(editor, /'保存基本信息'|'保存模型绑定'|'保存 TTS 绑定'|'保存能力开关'/, '分段保存按钮全部退役')
  assert.match(editor, /onClick: saveAll,[\s\S]{0,80}justSaved \? '✓ 已保存' : \(isNew \? '保存（新建档）' : '保存'\)/, '只留一个「保存」按钮（带保存成功回显）')
  for (const op of ['rename', 'set-main-card', 'set-workspace-folder', 'set-owner-title', 'set-reply-char-limit', 'set-chat-model', 'set-tts-binding', 'set-capability']) {
    assert.match(editor, new RegExp(`op: '${op}'`), `统一保存必须覆盖 ${op}`)
  }
  assert.match(editor, /useEffect\(\(\) => \{ setCapsDraft/, '能力草稿随服务端字段同步（避免保存后回显旧值）')
})

test('D129：卡名 everywhere——新建档主卡下拉与卡库不再显示 card-xxx', () => {
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardsEditor'))
  assert.match(editor, /cards\.map\(\(c\) => \(\{ value: c\.id, label: c\.name \}\)\)/, '档卡主卡下拉用卡名做标签')
  assert.match(editor, /cardOptions = cards\.map/, '新建档主卡下拉同样按卡名渲染')
  assert.doesNotMatch(editor, /h\('code', \{ style: \{ fontSize: 11, opacity: 0\.7 \} \}, card\.id\)/, '卡库行不再露 card id')
  assert.match(source, /卡库显示卡名/, '卡库说明写明按卡名')
})

test('D129/D132：点新建档 / 新建卡直接展开全配置表单，删除旧的三框 / 两框快捷表单', () => {
  const slots = source.slice(source.indexOf('function SlotsEditor'), source.indexOf('function CardsEditor'))
  const cards = source.slice(source.indexOf('function CardsEditor'), source.indexOf('function PetConnection'))
  assert.match(slots, /const \[creatingSlot, setCreatingSlot\]/, '新建档展开状态')
  assert.match(cards, /const \[creatingCard, setCreatingCard\]/, '新建卡展开状态（已迁到卡库页）')
  assert.match(slots, /h\(SlotCard, \{[\s\S]{0,300}isNew: true/, '新建档复用完整档卡表单')
  assert.match(cards, /h\(CardRow, \{[\s\S]{0,200}isNew: true/, '新建卡复用完整卡表单')
  assert.doesNotMatch(slots, /field\('新档名'/, '旧「新档名 + 主卡 + 文件夹」三框快捷表单已删')
  assert.doesNotMatch(cards, /field\('新卡名'/, '旧「新卡名 + personaPrompt」两框快捷表单已删')
  assert.match(source, /op: 'create', name,[\s\S]{0,500}capabilities:/, '新建档保存一次带全套配置')
  assert.match(cards, /op: 'create', name: draft\.name, personaPrompt: draft\.personaPrompt,[\s\S]{0,80}style: draft\.style/, '新建卡保存一次带全字段')
  assert.match(source, /保存（新建档）/, '新建档按钮文案 = 保存即建档')
  assert.match(source, /保存（新建卡）/, '新建卡按钮文案 = 保存即建卡')
})

test('D113/D114：入口绑定一律显示中文名（不再露 pet-ai 等原始 id）', () => {
  assert.match(source, /const entryName = \(entry, labels\)/, '总览标签 → 中文名回退函数必须存在')
  assert.match(source, /const labelOf = \(entry\) => \{[\s\S]{0,80}labels\[entry\]/, '功能区绑定行显示中文名')
  assert.match(source, /entryName\(entry\.entry, entryLabels\)/, '档卡入口徽标显示中文名')
  assert.match(source, /option\.label \?\? option\.value/, '下拉支持中文标签')
  assert.doesNotMatch(source, /h\('code', \{ style: \{ fontSize: 12 \} \}, entry\)/, '入口绑定不得再直接渲染原始 id')
})

test('D114：入口绑定按通道分散到各自功能区（档与入口页不再长列表）', () => {
  assert.match(source, /function EntryBindingSection/, '共用绑定控件必须存在')
  assert.match(source, /title: '入口绑定（桌宠四窗）'/, '桌宠连接页含桌宠四窗')
  assert.match(source, /title: '入口绑定（QQ 主人 \/ 群聊）'/, 'QQ 页含主人 + 群聊')
  assert.match(source, /'入口绑定（b站-礼物 \/ b站-主人 \/ b站-弹幕）'/, '直播页含 B 站三窗')
  assert.match(source, /'入口绑定（抖音-礼物 \/ 抖音-主人 \/ 抖音-弹幕）'/, '直播页含抖音三窗')
  assert.match(source, /base\.roomId[\s\S]{0,200}live:dy-\$\{String\(base\.roomId\)\.trim\(\)\}:\$\{p\}[\s\S]{0,80}live:\$\{String\(base\.roomId\)\.trim\(\)\}:\$\{p\}/, '直播三窗按当前房号生成候选（B 站 / 抖音）')
  assert.match(source, /allowCustomGroup: true/, 'QQ 页可加未出现过的群号')
  assert.match(source, /op: 'unbind'/, '「未绑定」走显式解绑')
  assert.match(source, /h\(QqConfigPage[\s\S]{0,220}overview: overviewOf\(\)/, 'QQ 页拿到总览数据')
  assert.match(source, /h\(LiveConfigPage[\s\S]{0,220}overview: overviewOf\(\)/, '直播页拿到总览数据')
  assert.match(source, /h\(PetConnection, \{ enabled: petEnabled, overview: overviewOf\(\)/, '桌宠页拿到总览数据')
  const slotsEditor = source.slice(source.indexOf('function SlotsEditor'), source.indexOf('function ComponentsOverview'))
  assert.doesNotMatch(slotsEditor, /op: 'rebind'/, '档与入口页不得再出现换绑操作')
})

test('TtsFields 各档语音绑定：读 channelId/voiceIds，每档只显示一个绑定（2026-12-21 起无多绑定行）', () => {
  const fields = source.slice(source.indexOf('function TtsFieldsInner'), source.indexOf('function SlotCard'))
  assert.match(fields, /const bound = \(overview\.slots \|\| \[\]\)\.filter\(\(slot\) => slot\.ttsBinding\)/, '只列真正绑了 TTS 的档')
  assert.match(fields, /\$\{b\.channelId\}\$\{b\.voiceIds\?\.length \? `\(\$\{b\.voiceIds\[0\]\}\)` : ''\}/, '每档一行：渠道 + 首个音色')
  assert.match(fields, /一个档只绑一个供应商 \+ 音色；没绑的档走这里排第一的供应商/, '说明写清单绑定口径')
  assert.doesNotMatch(source, /slot\.ttsBindings/, '客户端不再读多绑定字段')
  assert.doesNotMatch(source, /slot\.ttsBinding\.voiceId\b/, '旧字段名 voiceId 已退役')
  assert.doesNotMatch(source, /slot\.ttsBinding\.channel\b/, '旧字段名 channel 已退役')
})

/* ---------------------------------------------------------------- D66 直播配置页 */

test('直播配置页（D74 改名 BiliBili）：只在设置 → 鲸鱼娘挂载，不注册 plugins.row.config（D77 收敛）', () => {
  assert.doesNotMatch(source, /ctx\.slots\.inject\('plugins\.row\.config'/, 'D77：bilibili 行不再挂插件页行配置槽')
  assert.match(source, /h\(LiveConfigPage, \{ view: 'page', platform: 'bilibili', form: \{ state: liveSnapshot/, 'B 站 LiveConfigPage 必须由设置 → 鲸鱼娘 → 直播页签挂载')
  assert.match(source, /h\(LiveConfigPage, \{ view: 'page', platform: 'douyin', form: \{ state: douyinSnapshot/, '抖音 LiveConfigPage 必须由设置 → 直播 → 抖音页签挂载')
  assert.match(source, /function DouyinStatusCard/, '抖音状态卡必须存在')
  assert.match(source, /function normalizeDouyinDraft/, '抖音草稿归一必须存在')
  assert.match(source, /function LiveConfigPage/, 'LiveConfigPage 必须存在')
  assert.match(source, /function LiveStatusCard/, '连接状态卡必须存在')
  assert.match(source, /function normalizeLiveDraft/, '草稿归一（字段白名单）必须存在')
  // 表单面字段齐全（红线 8：直播配置全在 DSH 插件设置）
  assert.match(source, /房间号（短号或真实号）/, '房间号字段')
  assert.match(source, /主人 B 站 UID（0 = 未配）/, '主人 UID 字段（p1 判定）')
  assert.match(source, /弹幕抽样率（0~1）/, '抽样旋钮（§13 一处）')
  assert.match(source, /同用户冷却（秒）/, '冷却字段')
  assert.match(source, /附加敏感词（逗号分隔；在内置底表之上叠加，只拦弹幕文本）/, '敏感词字段（用户裁定：可配 + 内置底表）')
  assert.match(source, /弹幕窗口条数（注入）/, '弹幕窗口注入条数（§13 跨会话上下文）')
})

test('直播状态卡（D66）：5s 轮询 /pet/v1/live/status + 在线门显式可见', () => {
  assert.match(source, /fetch\('\/pet\/v1\/live\/status',\s*\{\s*credentials:\s*'same-origin'/, '状态轮询必须带 same-origin 凭据')
  assert.match(source, /LIVE_STATUS_POLL_MS = 5_000/, '轮询间隔常量必须存在（5s）')
  assert.match(source, /setInterval\(load, LIVE_STATUS_POLL_MS\)/, '必须用定时轮询')
  assert.match(source, /直播状态读取失败：/, '轮询失败必须显式显示（红线 7）')
  assert.match(source, /live-component-disabled/, '组件未启用（404）必须给出去处提示')
  assert.match(source, /桌宠离线（暂停生成）/, '桌宠在线门（§13 唯一投递面）必须显式可见')
})

/* ---------------------------------------------------------------- D76 浏览器接力 */

test('浏览器接力卡（D76）：脚本生成纯函数 + 接力卡 + 状态卡接力行', () => {
  assert.match(source, /function buildLiveBridgeScript\(origin, roomId\)/, '脚本生成必须是纯函数（可单测）')
  assert.match(source, /\/pet\/v1\/live\/bridge/, '脚本必须 POST 到 bridge 端点')
  assert.match(source, /mode: "no-cors"/, '跨源环回直发必须 no-cors（B 站页面无 CORS 许可）')
  assert.match(source, /credentials: "include"/, 'getDanmuInfo 必须带页面 cookie（同站调用）')
  assert.match(source, /setInterval\(feed, 60000\)/, '60s 续喂（key 会轮换）')
  assert.match(source, /function LiveBridgeCard/, '接力卡组件必须存在')
  assert.match(source, /h\(LiveBridgeCard, \{ roomId: base\.roomId \}\)/, '接力卡必须挂进配置页并带当前房间号')
  assert.match(source, /conn\.bridgeActive/, '状态卡必须显示接力 key 在用')
  assert.match(source, /复制脚本/, '必须有一键复制')
  assert.match(source, /升级 http 请求|强制升级/, '跨机部署的 https 升级限制必须注明（诚实口径）')
})

test('直播保存面（D66）：全字段落 patch + sensitiveWords 数组化', () => {
  assert.match(source, /\{ op: 'set', path: \['roomId'\], value: roomId \}/, 'roomId 落配置')
  assert.match(source, /\{ op: 'set', path: \['ownerUid'\]/, 'ownerUid 落配置')
  assert.match(source, /\{ op: 'set', path: \['sampleRate'\]/, 'sampleRate 落配置')
  assert.match(source, /\{ op: 'set', path: \['sensitiveWords'\], value: words \}/, 'sensitiveWords 保存时解析回数组')
  assert.match(source, /\{ op: 'set', path: \['danmakuWindow'\]/, 'danmakuWindow 落配置')
  assert.match(source, /value: base\.enabled === true && roomId !== ''/, 'enabled 与房间号联动（空房间号不启用）')
})

test('直播呈现面（D69）：合并窗 + 三色可配落表单与 patch（配置归插件、呈现归桌宠）', () => {
  assert.match(source, /checked: base\.bubbleMerge, disabled: !writable, onChange: \(e\) => patch\(\{ bubbleMerge: e\.target\.checked \}\)/, '合并 checkbox（出厂开）')
  assert.match(source, /合并窗口（毫秒，0 = 不合并）/, '合并窗字段（0 = 不合并回归锁）')
  assert.match(source, /\{ op: 'set', path: \['bubbleMerge'\]/, 'bubbleMerge 落配置')
  assert.match(source, /\{ op: 'set', path: \['bubbleMergeWindowMs'\]/, '合并窗落配置')
  assert.match(source, /\{ op: 'set', path: \['bubbleAccents'\]/, '三色对象落配置')
  assert.match(source, /礼物气泡色（p0）/, 'p0 色字段')
  assert.match(source, /主人弹幕气泡色（p1）/, 'p1 色字段')
  assert.match(source, /弹幕回复气泡色（p2）/, 'p2 色字段')
  assert.match(source, /normalizeLiveDraft/, '草稿归一补 D69 字段')
  assert.match(source, /bubbleMerge: v\.bubbleMerge !== false/, 'draft 归一：出厂开')
  assert.match(source, /非法值按出厂色处理/, '非法色值回退口径可见')
})

test('直播页面文案（D66）：三窗 + D22 + 在线门口径写进页面', () => {
  assert.match(source, /「b站-主人」窗/, '主人窗口径')
  assert.match(source, /三窗出厂不绑档（D22 零自动建档）/, 'D22 口径')
  assert.match(source, /桌宠离线时暂停全部生成（桌宠是唯一投递面）/, '在线门口径')
})

/* ---------------------------------------------------------------- D77 配置入口收敛 */

test('配置入口收敛（D77）：插件页零行配置槽，唯一入口 = 设置 → 鲸鱼娘', () => {
  // 三处槽位注册全退役（core/qq/bilibili）；残留 = 字符串或注释也不允许出现在
  // 注册形状里（ctx.slots.inject('plugins.row.config'）
  assert.doesNotMatch(source, /ctx\.slots\.inject\('plugins\.row\.config'/, '三处 plugins.row.config 注册必须全删')
  assert.doesNotMatch(source, /dsh-pet-suite#pet-suite-(core|qq|bilibili)'/, '行配置槽 key 形状不得残留')
  // CoreRowConfigPage 死代码删除（其职责由设置段 model 页签承担）
  assert.doesNotMatch(source, /function CoreRowConfigPage/, 'CoreRowConfigPage 死代码必须删除')
  // 设置段照常自给自足：core/model/qq/live 各页签直接挂组件
  assert.match(source, /function PetSuiteSettings/, '设置 → 鲸鱼娘段必须存在')
  assert.match(source, /ctx\.configForms\?\.get\?\.\('pet-suite-core'\)/, '设置段从 configForms 取 core 表单（与槽位无关）')
  assert.match(source, /h\(CoreFields, \{ snapshot, mutate \}\)/, '必备配置页签挂 CoreFields')
  assert.match(source, /h\(ChatModelFields, \{ snapshot, mutate \}\)/, '模型配置页签挂 ChatModelFields')
  assert.match(source, /h\(SttConfigPage, \{ view: 'page', form: \{ state: snapshot, mutate \} \}\)/, 'STT 页签挂 SttConfigPage')
  assert.match(source, /h\(TtsConfigPage, \{ view: 'page', form: \{ state: snapshot, mutate \} \}\)/, 'TTS 页签挂 TtsConfigPage（TtsFields 内）')
})

/* ---------------------------------------------------------------- D79 聊天配置归拢 */

test('聊天配置（D79）：记忆蒸馏 / 档与入口 并入，顶部导航不再单列', () => {
  // 顶层 = 聊天配置（内含五个子页签）
  assert.match(source, /id: 'chat',\s*\n\s*title: '聊天配置'/, '顶部页签必须为「聊天配置」')
  assert.match(source, /'aria-label': '聊天配置'/, '子页签 tablist 语义名')
  // 五个子页签齐全
  assert.match(source, /id: 'chat',\s*\n\s*title: '聊天模型'/, '子页签：聊天模型')
  assert.match(source, /id: 'stt',\s*\n\s*title: '语音识别（STT）'/, '子页签：STT')
  assert.match(source, /id: 'tts',\s*\n\s*title: '语音合成（TTS）'/, '子页签：TTS')
  assert.match(source, /id: 'distill',\s*\n\s*title: '记忆蒸馏'/, '子页签：记忆蒸馏')
  assert.match(source, /id: 'proactive',\s*\n\s*title: '主动唤醒'/, '子页签：主动唤醒（R26）')
  assert.match(source, /id: 'slots',\s*\n\s*title: '档与入口'/, '子页签：档与入口')
  // 子页签渲染分支
  assert.match(source, /modelTab === 'slots'/, '档与入口子页签渲染分支')
  assert.match(source, /modelTab === 'distill'/, '记忆蒸馏子页签渲染分支')
  // 顶层旧分支与旧 id 已退役（不留双入口）
  assert.doesNotMatch(source, /active === 'distill'/, '顶层蒸馏页签分支必须删除')
  assert.doesNotMatch(source, /active === 'slots'/, '顶层档与入口页签分支必须删除')
  assert.doesNotMatch(source, /id: 'model',/, '旧「模型配置」页签 id 必须退役')
  // 顶层导航只剩六项
  const top = source.slice(source.indexOf('const sections = ['), source.indexOf('const modelTabs = ['))
  const ids = [...top.matchAll(/id: '([a-z-]+)',/g)].map((m) => m[1])
  assert.deepEqual(ids, ['core', 'chat', 'chat-apps', 'live', 'pet'], `顶层页签实际 = ${ids.join(',')}`)
})

/* ---------------------------------------------------------------- D83/D84 配置面 */

test('视觉模型（D83）：聊天配置里可单独选 provider + model，可清空跟随聊天链', () => {
  assert.match(source, /视觉模型（文件识别 \/ 截图提问 \/ 看看屏幕 \/ 主动识屏；QQ 与桌宠对话带图时也走它）/, '视觉模型卡标题（D151 纳入文件识别/QQ/对话带图）')
  assert.match(source, /path: \['visionModel'\]/, '视觉模型随聊天配置一起保存')
  assert.match(source, /清空（跟随聊天模型）/, '清空按钮 = 跟随聊天链')
})

test('TTS 去 Edge（2026-12-21，推翻 D179 的兜底开关）：协议下拉只有三家供应商，存量 edge 环读出来不展示', () => {
  const protocols = source.match(/const TTS_PROTOCOLS = \[([\s\S]*?)\n\s*\]/)
  assert.ok(protocols, '缺少 TTS_PROTOCOLS 声明')
  assert.deepEqual([...protocols[1].matchAll(/id: '([a-z-]+)'/g)].map((m) => m[1]), ['openai-speech', 'breeze-tts', 'mimo-chat'], '协议下拉 = 三家供应商，没有 edge-tts')
  assert.doesNotMatch(source, /TTS_SUPPLIER_PROTOCOLS|Edga TTS/, 'Edge 供应商环与「Edge 主环」注释口径一并退役')
  // 存量配置里的 edge 环：语音合成页与档卡渠道列表各在读取入口滤掉（保存时随之丢弃），所以恰好两处。
  assert.equal((source.match(/!== 'edge-tts'\)/g) || []).length, 2, '存量 edge 环在两个读取入口被滤掉')
  assert.match(source, /h\('label', \{ style: labelStyle \}, 'API Key（明文）'\)/, '供应商环只暴露明文 API Key（不再按 edge 分支）')
  assert.doesNotMatch(source, /凭据名/, 'D146：整个配置页不再出现凭据名字样')
})

test('D152：TTS 协议下拉新增 BreezeBlue，地址/音色提示按协议区分', () => {
  assert.match(source, /id: 'breeze-tts', label: 'BreezeBlue（\/text-to-speech\/\{voice_id\}）'/, '协议下拉含 BreezeBlue')
  assert.match(source, /BREEZE_TTS_BASE|api\.breeze\.blue\/v1/, '默认地址指向 BreezeBlue 官方')
  assert.match(source, /protocol\.id === 'breeze-tts' \? 'API 地址（不含 \/text-to-speech\/\{voice_id\}）'/, '地址标签提示 voice_id 走路径')
  assert.match(source, /intoBreeze/, '切到 BreezeBlue 时替换 OpenAI 地址/模型默认值')
  assert.match(source, /BreezeBlue 音色来自账号音色库/, '音色提示说明含克隆音色')
})

test('D147：STT / TTS 供应商卡字段顺序统一为 地址 → 协议 → Key → 模型', () => {
  const stt = source.slice(source.indexOf('function SttConfigPage'), source.indexOf('function TtsConfigPage'))
  const sttAddr = stt.indexOf("'API 地址（Base URL）'")
  const sttRest = stt.slice(sttAddr)
  const sttProto = sttRest.indexOf("'协议'")
  const sttKey = sttRest.indexOf("'API Key（明文；云端供应商必填）'")
  const sttModel = sttRest.indexOf("'模型'")
  assert.ok(sttAddr >= 0 && sttProto > 0 && sttKey > sttProto && sttModel > sttKey,
    `STT 顺序应为 地址→协议→Key→模型，实际 ${sttAddr}/${sttProto}/${sttKey}/${sttModel}`)

  const tts = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqConfigPage'))
  const ttsAddr = tts.indexOf('API 地址（不含')
  const ttsProto = tts.indexOf("h('label', { style: labelStyle }, '协议')")
  const ttsKey = tts.indexOf("'API Key（明文）'")
  const ttsModel = tts.indexOf("h('label', { style: labelStyle }, '模型')")
  assert.ok(ttsAddr >= 0 && ttsProto > ttsAddr && ttsKey > ttsProto && ttsModel > ttsKey,
    `TTS 顺序应为 地址→协议→Key→模型，实际 ${ttsAddr}/${ttsProto}/${ttsKey}/${ttsModel}`)
})

test('必备配置（D108/D110）：模型上下文最小限制字段与保存路径', () => {
  assert.match(source, /模型上下文最小限制（token；0 = 不限制，如 400000）/, '必备配置里有最小上下文输入框')
  assert.match(source, /path: \['minContextWindow'\]/, '保存写 config.minContextWindow（volatile 热更新）')
  assert.match(source, /窗口×80%.*压缩阈值.*新对话一律放行/, '动态判定口径写进页面文案')
})

test('档与入口（D109/D110）：会话文件夹字段、保存接线与草稿同步', () => {
  assert.match(source, /会话文件夹（在 workspace 下；空 = 用档名）/, '档卡里有会话文件夹输入框')
  assert.match(source, /op: 'set-workspace-folder'/, '保存基本信息时写档目录')
  assert.match(source, /标题只写功能名，不再带档名/, '标题口径写进页面文案')
  assert.match(source, /useEffect\(\(\) => \{ setFolderDraft\(slot\.workspaceFolder \|\| ''\) \}, \[slot\.workspaceFolder\]\)/, 'reload 后草稿跟随服务端字段同步（保存后不再显示空）')
})

test('档与入口（D119/D121）：回复字数上限按档配置、空 = 不限制——档卡字段、保存接线、草稿同步；通道页只留指路且不再回写已停用字段', () => {
  assert.match(source, /回复字数上限（字；空 = 不限制）/, '档卡里有回复字数上限输入框')
  assert.match(source, /op: 'set-reply-char-limit'/, '保存基本信息时写档级上限')
  assert.match(source, /useEffect\(\(\) => \{ setLimitDraft\(limitText\(slot\.replyCharLimit\)\) \}, \[slot\.replyCharLimit\]\)/, 'reload 后草稿跟随服务端字段同步（D110 同款）')
  assert.match(source, /回复字数上限要填 10–500 的整数（或留空）/, '非法输入前端先挡一道')
  assert.match(source, /留空 = 不限制，此时才由角色卡自行决定长短（QQ、直播、桌宠、Web 同一个口径，没有另外的默认值）/, '留空提示：不限制，交给角色卡（D121/D141）')
  assert.doesNotMatch(source, /replyCharDefaults|describeDefault|跟随通道默认/, 'D121：通道默认相关代码全部移除')
  assert.match(source, /回复 ≤\$\{slot\.replyCharLimit\} 字/, '档卡抬头直接显示已设上限')
  // 通道页：字段已迁走，保存也不再写已停用的 maxReplyChars（整组 gate 替换时直接不带这个键）
  assert.doesNotMatch(source, /maxReplyChars/, '客户端不再读写 maxReplyChars')
  assert.match(source, /回复字数上限按档设置，档与入口里每个档卡单独填/, 'QQ 页指路')
  assert.match(source, /回复字数上限按档设置（「档与入口」里每个档卡的「回复字数上限」；谢礼与弹幕回复同一口径），留空 = 不限制/, '直播页指路')
})

/* ---------------------------------------------------------------- D134 UI 反馈 */

test('D134：档编辑器保存按钮脏状态——无变化置灰不可点，保存后短暂回显', () => {
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.match(editor, /const dirty = \(\(\) => \{/, '整卡脏状态必须存在')
  assert.match(editor, /if \(isNew\) return true/, '新建档永远可保存')
  assert.match(editor, /if \(!dirty\) \{ setStatus\('没有需要保存的更改'\); return \}/, '无变化点击直接拦截')
  assert.match(editor, /disabled: !dirty/, '按钮随脏状态禁用')
  assert.match(editor, /opacity: dirty \? 1 : 0\.45/, '禁用态视觉置灰')
  assert.match(editor, /cursor: dirty \? 'pointer' : 'not-allowed'/, '禁用态光标提示')
  assert.match(editor, /title: dirty \? undefined : '没有需要保存的更改'/, '禁用原因可见')
  assert.match(editor, /justSaved \? '✓ 已保存'/, '保存成功按钮文案回显')
  assert.match(editor, /setJustSaved\(true\)/, '保存成功后设置回显标记')
  assert.match(editor, /setTimeout\(\(\) => setJustSaved\(false\), 1800\)/, '回显自动消失')
  assert.match(editor, /useEffect\(\(\) => \{ if \(dirty\) setJustSaved\(false\) \}, \[dirty\]\)/, '再次编辑立即取消回显')
  // 脏状态口径必须覆盖统一保存涉及的全部字段
  for (const field of ['nameDraft', 'folderDraft', 'limitDraft', 'mainCardDraft', 'readChat', 'readTts', 'readCaps']) {
    assert.match(editor, new RegExp(field), `脏状态覆盖 ${field}`)
  }
})

/* ------------------------------------------------- D137 新档即时出现在功能区 */

test('D137：建档/改卡后顶层总览同步刷新，功能区的档候选无需重开窗口', () => {
  assert.match(source, /function SlotsEditor\(\{ configSnapshot, reloadOverview \}\)/, '档编辑器接收总览刷新回调')
  assert.match(source, /function CardsEditor\(\{ reloadOverview \}\)/, '卡库接收总览刷新回调')
  const reloads = [...source.matchAll(/const reload = \(\) => \{\s*setReloadTick\(\(x\) => x \+ 1\)\s*reloadOverview\?\.\(\)\s*\}/g)]
  assert.equal(reloads.length, 2, '档编辑器与卡库的 reload 都广播刷新顶层总览')
  assert.match(source, /h\(SlotsEditor, \{ configSnapshot: snapshot, reloadOverview \}\)/, '档编辑器调用处传入刷新回调')
  assert.match(source, /h\(CardsEditor, \{ reloadOverview \}\)/, '卡库调用处传入刷新回调')
  const binding = source.slice(source.indexOf('function EntryBindingSection'), source.indexOf('function guarded'))
  assert.match(binding, /const slots = overview\?\.slots \?\? \[\]/, '入口绑定下拉读顶层总览的档列表')
})

/* ------------------------------------------------------- D143 档级主人称呼 */

test('D143：称呼已从必备配置移到档卡，各档独立设置（留空 = 由角色卡决定）', () => {
  const core = source.slice(source.indexOf('function CoreFieldsInner'), source.indexOf('function DistillFieldsInner'))
  assert.doesNotMatch(core, /ownerTitle/, '必备配置页不再有称呼字段')
  const editor = source.slice(source.indexOf('function SlotCard'), source.indexOf('function CardRow'))
  assert.match(editor, /const \[titleDraft, setTitleDraft\] = useState\(slot\.ownerTitle \|\| ''\)/, '档卡草稿读档级称呼')
  assert.match(editor, /useEffect\(\(\) => \{ setTitleDraft\(slot\.ownerTitle \|\| ''\) \}, \[slot\.ownerTitle\]\)/, '称呼草稿随服务端字段同步')
  assert.match(editor, /field\('主人称呼（本档专用；多个用逗号分隔；空 = 由角色卡决定）'/, '档卡有称呼输入框（支持多个）')
  assert.match(editor, /op: 'set-owner-title', slotId: slot\.id, title/, '保存写档级 set-owner-title')
  assert.match(editor, /ownerTitle: title,[\s\S]{0,80}replyCharLimit: limit\.value/, '新建档一次带上称呼')
  assert.match(editor, /const cleanTitle = \(value\) =>/, 'D174：前端多别名清洗')
  assert.match(editor, /split\(\/\[,，、\]\/\)/, '逗号 / 顿号分隔')
  assert.match(editor, /slice\(0, 32\)/, '每个称呼超长截断 32 字')
  assert.match(editor, /各档可不同/, '页面说明各档独立')
  assert.match(editor, /多个别名（逗号 \/ 顿号分隔，最多 6 个）/, '页面说明多个别名')
  const slots = source.slice(source.indexOf('function SlotsEditor'), source.indexOf('function CardsEditor'))
  assert.match(slots, /ownerTitle: '', replyCharLimit: null/, '新建档空白模板带称呼字段')
})

/* ------------------------------------------------------- D144 音色试听与自定义音色 */

test('D144/D145/D149：音色下拉旁试听/重置按钮 + MiMo 原生协议/样本导入', () => {
  const editor = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function CoreFieldsInner'))
  assert.match(editor, /const \[previewing, setPreviewing\] = useState\(-1\)/, '试听状态存在')
  assert.match(editor, /const previewVoice = async \(index\) =>/, '试听函数存在')
  assert.match(editor, /fetch\('\/pet\/v1\/admin\/tts\/preview'/, '试听打后端预览端点')
  assert.match(editor, /}, previewing === index \? '播放中…' : '试听'\)/, '音色下拉旁有试听按钮')
  assert.match(editor, /}, '重置'\)\)/, '试听旁有重置按钮')
  assert.match(editor, /new Audio\(url\)/, '试听直接播放音频')
  assert.match(source, /id: 'mimo-chat', label: 'OpenAI 兼容（\/chat\/completions）'/, 'MiMo 协议按后缀标注，不写厂商名')
  assert.match(source, /nextVoice = sample && next\.id === 'mimo-chat' \? ring\.voice : \(next\.voice \|\| ''\)/, '换协议重置为该协议默认音色，样本仅在 MiMo 内保留')
  assert.match(editor, /const importSampleForAdd = async \(event\) =>/, '克隆音色样本在「添加音色」表单里读入')
  assert.match(editor, /accept: '\.mp3,\.wav,audio\/mpeg,audio\/wav'/, '仅接受 mp3/wav 样本')
  assert.match(editor, /}, '导入样本'\)/, '导入样本按钮')
  assert.match(editor, /MiMo 官方没有按音色 ID 调用的通道/, '克隆音色不再误导为填 ID')
})

test('D149：音色下拉可 × 移除、底部添加、重置只恢复预置音色（手动添加不恢复）', () => {
  const tts = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqConfigPage'))
  assert.doesNotMatch(tts, /placeholder: '手填音色 ID\/名称'/, '手动输入音色框已彻底移除')
  assert.match(source, /VOICE_PREFS_KEY = 'whale\.tts\.voicePrefs\.v1'/, '隐藏/手动音色存浏览器本地，不进插件配置')
  assert.match(tts, /const \[voicePrefs, setVoicePrefs\] = useState\(loadVoicePrefs\)/, '偏好从本地恢复')
  assert.match(tts, /\}, '＋ 添加音色'\)\)/, '下拉底部有添加音色入口')
  assert.match(tts, /\}, '×'\)\)/, '每个音色右侧有 × 删除按钮')
  assert.match(tts, /const hideVoice = \(index, voiceId\) =>/, '× = 加进隐藏名单')
  assert.match(tts, /custom\[key\] = custom\[key\]\.filter\(\(v\) => v\.id !== voiceId\)/, '手动音色被 × = 真删，重置也回不来')
  assert.match(tts, /const resetVoices = \(index\) =>/, '重置函数存在')
  assert.match(tts, /hidden: \{ \.\.\.voicePrefs\.hidden, \[voiceRingKey\(ring, index\)\]: \[\] \}/, '重置只清隐藏名单，不动手动音色')
  assert.match(tts, /e\.stopPropagation\(\); hideVoice\(index, v\.value\)/, '点 × 不会误选该音色')
  assert.match(tts, /if \(!event\.target\?\.closest\?\.\('\[data-voice-picker\]'\)\) setOpenVoiceKey\(''\)/, '点下拉外部自动收起')
})

test('D148：MiMo 克隆音色样本上限按官方 base64 ≤10MB（原始文件 ≤7.5MB）', () => {
  const editor = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function CoreFieldsInner'))
  assert.match(source, /MIMO_SAMPLE_MAX_B64 = 10 \* 1024 \* 1024/, '常量 = 官方 10MB base64 口径')
  assert.match(editor, /file\.size > Math\.floor\(MIMO_SAMPLE_MAX_B64 \* 3 \/ 4\)/, '前端按 7.5MB 原始文件预检')
  assert.match(editor, /b64\.length > MIMO_SAMPLE_MAX_B64/, 'base64 生成后再精确校验 10MB')
  const api = readFileSync(fileURLToPath(new URL('../package/src/api.ts', import.meta.url)), 'utf8')
  assert.match(api, /readBody\(req, 11_000_000\)/, '试听请求体放宽到 11MB（10MB base64 + JSON 包裹）')
})

test('D150：导入样本存成 data URL（官方要 data:audio/…;base64，裸 base64 会 400）', () => {
  const editor = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqConfigPage'))
  assert.match(editor, /setNewVoiceId\(`data:\$\{mime\};base64,\$\{b64\}`\)/, '前端读入样本后补 data URL 前缀')
  assert.match(editor, /const mime = [\s\S]{0,160}'audio\/wav' : 'audio\/mpeg'/, '按扩展名/MIME 选 wav 或 mp3')
  assert.match(source, /const isSampleVoice = \(value\) =>/, '识别 data URL 与存量裸 base64')
  const tts = readFileSync(fileURLToPath(new URL('../package/src/tts.ts', import.meta.url)), 'utf8')
  assert.match(tts, /must be a data URL for voice clone model/, '源码记录真机 400 根因')
  assert.match(tts, /return `data:\$\{mime\};base64,\$\{raw\}`/, '后端把裸 base64 自动补前缀')
})

test('D153/2026-12-21：音调字段随 Edge 供应商环退役；MiMo 语速标注近似控制', () => {
  const editor = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqConfigPage'))
  assert.doesNotMatch(editor, /音调（Hz，0 = 默认）/, '音调输入已删')
  assert.doesNotMatch(editor, /音调目前只对 Edge TTS 生效/, '旧的无效提示文案已删')
  assert.match(editor, /MiMo 无数字语速参数，按官方提示词近似控制/, 'MiMo 语速给出近似说明')
  assert.match(source, /重试仍失败时桌宠改用本地引擎/, '档卡提示同步：失败回桌宠本地引擎')
})

test('D154：音色下拉无协议默认项、只显示名称不露 id、目录失败不红色报错', () => {
  const tts = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqConfigPage'))
  assert.doesNotMatch(tts, /value: '', label: '（用协议默认音色）'/, '下拉不再有协议默认音色选项')
  assert.doesNotMatch(tts, /（用协议默认音色）/, '连空态文案一并去掉')
  assert.match(tts, /'（未选音色）'/, 'voice 为空时按钮显示未选音色')
  const shared = source.slice(source.indexOf('function voiceOptionsFor'), source.indexOf('function normalizeTtsRing'))
  assert.match(shared, /label: String\(v\.name \|\| ''\)\.trim\(\) \|\| v\.id/, '服务端目录音色只显示 name')
  assert.doesNotMatch(shared, /`\$\{v\.name\}（\$\{v\.id\}）`/, '不再显示「名称（id）」')
  assert.match(shared, /label: String\(v\.label \|\| ''\)\.trim\(\) \|\| shortVoice\(v\.id\)/, '手动音色显示用户填的名称')
  assert.doesNotMatch(tts, /voiceEntry\?\.error \? h\('span', \{ style: \{ fontSize: 11\.5, color: 'var\(--destructive/, '目录拉取失败不再红色报错')
})

test('D155：音色下拉第一行搜索（名称/ID 过滤、无结果提示、不落配置）', () => {
  const tts = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqConfigPage'))
  assert.match(tts, /const \[voiceQuery, setVoiceQuery\] = useState\(''\)/, '搜索词是组件本地状态')
  assert.match(tts, /placeholder: '搜索音色（名称 \/ ID）'/, '下拉第一行是搜索框')
  assert.match(tts, /position: 'sticky', top: -4/, '搜索行滚动时吸顶')
  assert.match(tts, /String\(v\.label \|\| ''\)\.toLowerCase\(\)\.includes\(query\)/, '按显示名过滤')
  assert.match(tts, /String\(v\.value \|\| ''\)\.toLowerCase\(\)\.includes\(query\)/, '按 ID 过滤（自定义音色也找得到）')
  assert.match(tts, /'没有匹配的音色'/, '无结果显示空态而不是空白')
  assert.match(tts, /\.\.\.visibleVoiceList\.map/, '列表渲染过滤后的音色')
  assert.match(tts, /setVoiceQuery\(''\)/, '重开/选中/添加时清空搜索词')
})

test('D156：已移除音色不回到下拉；目录失败不把当前 voice_id 冒充音色名', () => {
  const editor = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqConfigPage'))
  const shared = source.slice(source.indexOf('function voiceOptionsFor'), source.indexOf('function normalizeTtsRing'))
  assert.match(shared, /currentVoice && !hidden\.includes\(currentVoice\) && !list\.some/, '隐藏的当前音色不再被「当前配置」兜底塞回列表')
  assert.match(editor, /candidates\.find\(\(id\) => id && id !== voiceId && !hidden\.includes\(id\)\)/, '× 当前音色时按本次 hidden 选下一个，不用异步旧 state')
  assert.match(editor, /音色已从列表移除/, '按钮不再把已移除音色的 ID 冒出来')
  assert.match(editor, /\}, \[view, snapshot\?\.revision\]\)/, '保存后按 revision 重拉目录，不用退出设置页')
  const tts = readFileSync(fileURLToPath(new URL('../package/src/tts.ts', import.meta.url)), 'utf8')
  assert.doesNotMatch(tts, /const own = current \? \[\{ id: current, name: current \}\] : \[\]/, '服务端不再伪造 name=ID 的当前音色项')
  assert.match(tts, /AbortSignal\.timeout\(8_000\)/, 'Breeze 目录超时放宽到 8s')
  assert.match(tts, /attempt < \(cacheKey\.startsWith.*\? 2 : 1\)/, '首个官方口径瞬时失败重试一次，其余候选不重复打')
})

test('D157：试听留住 Audio 引用 + 空音频拦截，避免偶发无声', () => {
  const editor = source.slice(source.indexOf('function TtsConfigPage'), source.indexOf('function QqConfigPage'))
  assert.match(editor, /const previewRef = useRef\(\{ audio: null, url: '', seq: 0 \}\)/, '试听 Audio 留在 ref 中')
  assert.match(editor, /useEffect\(\(\) => \(\) => \{ previewRef\.current\.seq\+\+; releasePreview\(\) \}, \[\]\)/, '组件卸载时释放试听并作废回调')
  assert.match(editor, /const seq = previewRef\.current\.seq \+ 1/, '多次试听用序号隔离旧回调')
  assert.match(editor, /blob\.size < 256/, '空/过短音频显式拦截')
  assert.match(editor, /试听播放失败（音频格式不支持或文件损坏）/, '播放失败给出明确原因')
  const tts = readFileSync(fileURLToPath(new URL('../package/src/tts.ts', import.meta.url)), 'utf8')
  assert.match(tts, /MIN_AUDIO_BYTES = 256/, '服务端同样拦截过短音频')
  assert.match(tts, /返回的不是可播放音频/, '非 MP3/WAV 的 200 响应不让静默通过')
  assert.match(tts, /rawAudio\.startsWith\('data:'\)/, 'MiMo data URL 音频先剥前缀')
})

test('D163：添加群入口改「群号 + 官方群 openid 下拉」双通道，删所属档标签并修对齐', () => {
  const binding = source.slice(source.indexOf('function EntryBindingSection'), source.indexOf('function guarded'))
  assert.match(binding, /allowCustomGroup, officialGroups = \[\], recentOpenids = \[\], groupLinks = \[\], onLinkGroups/, '绑定区接收官方群列表 + 状态卡最近 openid + 归一回调')
  assert.match(binding, /const \[customOfficial, setCustomOfficial\] = useState\(''\)/, '官方群下拉有独立选值')
  assert.match(binding, /entry = id \? `qq-group:/, '填群号 → 建 OneBot 入口')
  assert.match(binding, /`qq-official-group:\$\{official\}`/, '只选 openid → 建官方 Bot 入口')
  assert.match(binding, /const exists = all\.includes\(entry\)/, '已存在的入口不重复添加')
  assert.match(binding, /（不选，仅按群号绑 OneBot）/, '下拉空选项文案')
  assert.match(binding, /officialGroups\.map\(\(g\) => \(\{ value: g\.groupId/, '下拉选项来自最近官方群')
  assert.doesNotMatch(binding, /field\('所属档'/, '删掉「所属档」三字，不再用 field 上下两行结构')
  assert.match(binding, /alignItems: 'center', flexWrap: 'wrap'/, '入口行文字与下拉垂直居中对齐')
})

test('D165：双填群号 + openid 只建一条入口，对应关系随 QQ 配置保存', () => {
  assert.match(source, /groupLinks: Array\.isArray\(v\.groupLinks\)/, '草稿携带 openid→群号归一表')
  assert.match(source, /path: \['groupLinks'\]/, '保存时把归一表写进 QQ 配置')
  const section = source.slice(source.indexOf("title: '入口绑定（QQ 主人 / 群聊）'"), source.indexOf('h(ChannelKnobFields'))
  assert.match(section, /return !\(base\.groupLinks \?\? \[\]\)\.some\(\(l\) => l\.openid === oid\)/, '已归一的官方入口不再显示（避免孤儿入口）')
  assert.match(section, /onLinkGroups: \(openid, groupId\) => patch/, '双填时把对应关系写进草稿')
  assert.match(section, /recentGroups \?\? \[\]\)\s*\.filter/, '已归一的 openid 不再重复出现在下拉')
  const binding = source.slice(source.indexOf('function EntryBindingSection'), source.indexOf('function guarded'))
  assert.match(binding, /groupLinks = \[\], onLinkGroups, customEntries = \[\], onPersistEntries \}\)/, '绑定区接收归一回调 + 持久化入口回调')
  assert.match(binding, /if \(id && official\) \{[\s\S]{0,240}onLinkGroups\?\.\(official, id\)/, '双填走归一分支')
  assert.match(binding, /entry = `qq-group:\$\{id\}`/, '归一后只建数字群入口，不再建官方那一条')
})

test('D166：入口绑定区自带「保存入口」键——添加后就地保存，重开恢复', () => {
  const binding = source.slice(source.indexOf('function EntryBindingSection'), source.indexOf('function guarded'))
  // 草稿解析 + 保存 ops 带上 customEntries
  assert.match(source, /customEntries: Array\.isArray\(v\.customEntries\)/, 'normalizeQqDraft 解析持久化的入口清单')
  assert.match(source, /path: \['customEntries'\]/, '顶部保存也带上入口清单（兜底）')
  // 入口列表从已保存配置恢复（重开不丢的根基）
  assert.match(binding, /customEntries = \[\], onPersistEntries/, '绑定区接收持久化回调')
  assert.match(binding, /const \[extra, setExtra\] = useState\(customEntries\)/, '入口列表从已保存配置初始化（重开恢复）')
  assert.match(binding, /useEffect\(\(\) => \{ setExtra\(customEntries\) \}, \[customKey\]\)/, '保存后 snapshot 更新同步回本地')
  // 就地保存按钮：调用 saveEntries → onPersistEntries，成功/失败都有明确反馈
  assert.match(binding, /const saveEntries = async \(\) => \{/, '入口区就地保存函数')
  assert.match(binding, /const ok = await onPersistEntries\(extra\)/, '保存入口把当前清单一次性写配置')
  assert.match(binding, /入口已保存，重开设置页仍在/, '成功反馈')
  assert.match(binding, /保存失败：宿主拒绝或网络错误/, '失败反馈')
  assert.match(binding, /onPersistEntries[\s\S]{0,40}\? h\('button'[\s\S]{0,220}'保存入口'\)/, '入口区渲染「保存入口」按钮')
  // QQ 配置页：保存回调写 customEntries 单字段，成功后同步草稿
  const section = source.slice(source.indexOf("title: '入口绑定（QQ 主人 / 群聊）'"), source.indexOf('h(ChannelKnobFields'))
  assert.match(section, /onPersistEntries: async \(list\) => \{/, 'QQ 配置页提供落盘回调')
  assert.match(section, /form\.mutate\(\[\{ op: 'set', path: \['customEntries'\], value: list \}\]/, '写 customEntries 单字段')
  assert.match(section, /if \(ok\) patch\(\{ customEntries: list \}\)/, '成功后同步草稿，避免顶部保存回滚')
})

test('D167：状态卡「最近 openid」进 openid 下拉 + 手动输入项', () => {
  const section = source.slice(source.indexOf("title: '入口绑定（QQ 主人 / 群聊）'"), source.indexOf('h(ChannelKnobFields'))
  // 调用点把状态卡 lastOpenids 喂进 recentOpenids
  assert.match(section, /recentOpenids: \(qqStatusData\?\.official\?\.lastOpenids \?\? \[\]\)/, '状态卡最近 openid 作为下拉数据源传入')
  const binding = source.slice(source.indexOf('function EntryBindingSection'), source.indexOf('function guarded'))
  assert.match(binding, /recentOpenids = \[\]/, '绑定区接收状态卡最近 openid 列表')
  assert.match(binding, /\.\.\.recentOpenids\.map\(\(r\) => \(\{ value: r\.openid/, '状态卡 openid 合并进下拉选项')
  assert.match(binding, /value: '__manual__', label: '＋ 手动输入 openid'/, '下拉多一项手动输入 openid')
  assert.match(binding, /customOfficial === '__manual__'\s*\n?\s*\? textInput\(manualOfficial/, '选中手动输入后出现输入框')
  assert.match(binding, /customOfficial === '__manual__' \? manualOfficial : customOfficial/, '添加群入口时取手动输入的 openid')
})

test('D168：两个传输状态块各显示「已绑档入口数」', () => {
  assert.match(source, /function qqBoundCounts\(bindings, groupLinks = \[\]\)/, '按传输分已绑档数的 helper')
  assert.match(source, /filter\(\(\[, b\]\) => Boolean\(b\?\.slotId\)\)/, '只数真正绑了档的入口（有 slotId）')
  assert.match(source, /linkedGroups = new Set\(\(groupLinks \|\| \[\]\)\.map\(\(l\) => `qq-group:\$\{String\(l\.groupId\)\}`\)\)/, 'D165 归一群归一成数字群入口钥匙')
  assert.match(source, /onebot: bound\.filter\(\(e\) => e === 'qq-private' \|\| e\.startsWith\('dm:'\) \|\| e\.startsWith\('qq-group:'\)\)\.length/, 'OneBot 数：私聊 + 数字群（含归一）')
  assert.match(source, /official: bound\.filter\(\(e\) => e === 'qq-private' \|\| e\.startsWith\('qq-official-group:'\) \|\| linkedGroups\.has\(e\)\)\.length/, '官方数：私聊 + 官方群 openid + 归一群')
  assert.match(source, /已绑档入口：\$\{qqBoundCounts\(bindings, groupLinks\)\.onebot\} 个/, 'OneBot 块显示已绑档数')
  assert.match(source, /function officialCard\(official, boundCount = 0\)/, 'officialCard 接收已绑档数')
  assert.match(source, /已绑档入口：\$\{boundCount\} 个/, '官方块显示已绑档数')
})

test('R24 追加 → 2026-12-21 收口：msedge-tts 依赖整个删除（0.3.0 加载器崩溃的根因不再存在）', () => {
  // R24：0.3.0 的 app-boot ResolutionRouter 遇到 msedge-tts 的无扩展名 main
  // （./dist/index）会在 createRequire.resolve.paths 处抛错，当时靠延迟 import() 绕开。
  // 2026-12-21 用户裁定：插件不再有 Edge，免费兜底由桌宠本地引擎独自承担 → 依赖整个删掉，
  // 这条护栏反过来锁住「不许再把 msedge-tts 加回来」。
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
  assert.doesNotMatch(read('../package/src/tts.ts'), /msedge-tts|MsEdgeTTS|edgeSynth|synthesizeEdgeRing/, '源码不再引用 msedge-tts')
  assert.doesNotMatch(read('../package/dist/tts.js'), /msedge-tts/, 'dist 产物（真正加载的）不引用 msedge-tts')
  const pkg = JSON.parse(read('../package/package.json'))
  assert.equal(pkg.dependencies?.['msedge-tts'], undefined, '依赖已从 package.json 移除')
})

test('R24 追加（DSH 0.3.0 兼容）：/pet/v1 必须声明 auth 策略，否则桌宠 Bearer 在路由层被 401', async () => {
  // 0.3.0 把 webServer.register 的 auth 缺省值定为 required（0.2.2 无此概念），
  // 宿主的认证 provider 只认浏览器 cookie / 设备凭据 → 桌宠的 Authorization: Bearer
  // 会在进 handler 之前就被 401（health 也不例外）。护栏锁死：不许改成固定 'required'，
  // 也不许删掉策略选择器改回不声明（那会退回 0.3.0 上的全线 401）。
  const apiSource = readFileSync(fileURLToPath(new URL('../package/src/api.ts', import.meta.url)), 'utf8')
  assert.match(apiSource, /auth:\s*authPolicyFor/, '注册路由时声明 auth 选择器')
  assert.doesNotMatch(apiSource, /^\s*auth:\s*'required',/m, '不许写死 required（会挡掉桌宠）')

  const { authPolicyFor } = await import('../package/dist/api.js')
  const policy = (headers, url = '/pet/v1/health') => authPolicyFor({ headers, url })
  // health 恒匿名：桌宠靠它区分「网络不通」和「认证拒绝」
  assert.equal(policy({}), 'anonymous', 'health 免鉴权')
  assert.equal(policy({ authorization: 'Bearer x' }), 'anonymous', '带 Bearer 的 health 仍匿名（token 门在 handler 里）')
  // 程序化客户端（桌宠 / QQ 协议端）带 Authorization → 交回插件自己的 token 门
  assert.equal(policy({ authorization: 'Bearer x' }, '/pet/v1/sessions'), 'anonymous', '桌宠 Bearer 走插件 token 门')
  assert.equal(policy({ Authorization: 'bearer x' }, '/pet/v1/sessions'), 'anonymous', '头名大小写不敏感')
  // 浏览器（带 DSH 登录 cookie、不带 Authorization）→ 交宿主验 cookie
  assert.equal(policy({ cookie: 'dsh-auth-abc=1' }, '/pet/v1/admin/overview'), 'required', '浏览器走宿主 cookie 验证')
  // 两者都没有 → 匿名，由 handler 的 token 门决定（同机 local-open 保持 D14 语义）
  assert.equal(policy({}, '/pet/v1/sessions'), 'anonymous', '无凭据也不在路由层挡，保持 0.2.2 语义')
  // URL 两种形态与坏值
  assert.equal(authPolicyFor({ headers: {}, url: new URL('http://h/pet/v1/health') }), 'anonymous', '接受 URL 实例')
  assert.equal(policy({}, '/pet/v1/health/'), 'anonymous', '尾斜杠归一')
  assert.equal(policy({}, '/pet/v1/tts/key.mp3'), 'anonymous')
  assert.equal(authPolicyFor({ headers: {}, url: '::not a url::' }), 'anonymous', '坏 URL 不抛，回落匿名')
})
