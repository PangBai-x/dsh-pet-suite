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

test('没有绕过 selectInput 手搓的 <select>（新下拉一律走同一套配色）', () => {
  // 允许的两处：STT 协议下拉（自定义选项标签）+ selectInput 本身。
  const selects = source.match(/h\('select',\s*\{/g) ?? []
  assert.equal(selects.length, 2, `新增下拉请走 selectInput；实际 h('select') 有 ${selects.length} 处`)
})
