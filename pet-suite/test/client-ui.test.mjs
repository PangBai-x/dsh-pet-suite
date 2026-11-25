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
    assert.match(tag, /style:\s*inputStyle/, `select 未共用 inputStyle —— ${tag.replace(/\s+/g, ' ')}`)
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
