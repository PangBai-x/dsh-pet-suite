/**
 * overview 读面单测（D169）：卡库编辑页要能回填四个字段内容。
 *
 * 历史 bug：buildOverview 的 cards 只下发了 personaPromptChars/styleChars/...
 * 字数，没下发内容本身；CardRow 读 card.personaPrompt 永远是 undefined，
 * 所以「保存过、config 里也有，但重开卡库编辑就是空的」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildOverview } from '../package/dist/api.js'
import { seededStore } from './fixtures.mjs'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')

test('D169：overview.cards 下发 personaPrompt/style/taboos/examples 内容（编辑页回填）', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-overview-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = seededStore(T0, dir)
  // 直接改 store 里的卡，补齐 D129 全字段内容。
  const cardId = Object.keys(store.get().cards)[0]
  store.mutate((draft) => {
    const card = draft.cards[cardId]
    card.personaPrompt = '你是冥月，测试人格。'
    card.style = '温柔、机敏'
    card.taboos = '不谈政治'
    card.examples = '主人：你好\n冥月：欢迎回来'
  })
  const card = store.get().cards[cardId]

  const overview = buildOverview({}, { store })
  const got = overview.cards.find((c) => c.id === card.id)
  assert.ok(got, '卡片出现在 overview.cards')
  assert.equal(got.personaPrompt, card.personaPrompt, 'personaPrompt 内容可读')
  assert.equal(got.style, card.style, 'style 内容可读')
  assert.equal(got.taboos, card.taboos, 'taboos 内容可读')
  assert.equal(got.examples, card.examples, 'examples 内容可读')
  // 字数仍保留供列表展示。
  assert.equal(got.personaPromptChars, card.personaPrompt.length, '字数保留')
})
