/**
 * D59（2026-11-29）：Web 朗读按钮的文本清洗与切段纯函数。
 *
 * 口径必须与桌宠 pet/chat_reply_voice.py 的 clean_for_speech / split_sentences
 * 同源（D53「念出回复」）：代码块占位、链接保文字、记号剥除、纯标点丢弃；
 * 切段逐句独立、单句超长按就近标点拆——与桌宠 split_sentences 逐字同口径，
 * 两端同文同段方能命中同一份服务端缓存（D97+，跨端不重复合成）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { cleanForSpeech, splitSpeechChunks } from '../package/client/speech-text.mjs'

test('cleanForSpeech：代码块 → 占位，图片删，链接保文字', () => {
  const md = '看这段：\n```python\nprint("hi")\n```\n![截图](https://x/y.png) 再看[文档](https://dsh.dev) 与 `code here`。'
  const out = cleanForSpeech(md)
  assert.ok(out.includes('代码略'), '代码块必须变成占位说明')
  assert.ok(!out.includes('print'), '代码本体不得出现')
  assert.ok(!out.includes('y.png'), '图片必须删除')
  assert.ok(out.includes('文档'), '链接文字必须保留')
  assert.ok(!out.includes('https://dsh.dev'), '链接目标不念')
  assert.ok(out.includes('code here'), '行内代码保内容')
})

test('cleanForSpeech：标题/引用/列表/表格线/强调/尖括号标签剥除', () => {
  const md = [
    '## 结论',
    '> 引用一句',
    '- 要点一',
    '1. 要点二',
    '| 名称 | 值 |',
    '|---|---|',
    '| a | b |',
    '**重点** 与 ~~删除线~~ 与 <span>标签内</span>',
    '',
  ].join('\n')
  const out = cleanForSpeech(md)
  assert.ok(out.includes('结论') && out.includes('引用一句'), '正文保留')
  assert.ok(!out.includes('##'), '标题记号剥除')
  assert.ok(!out.includes('>'), '引用记号剥除')
  assert.ok(!out.startsWith('-'), '列表记号剥除')
  assert.ok(!out.includes('---'), '表格分隔线剥除')
  assert.ok(out.includes('重点') && !out.includes('**'), '强调记号剥除')
  assert.ok(out.includes('标签内') && !out.includes('<span>'), '尖括号标签剥除')
})

test('cleanForSpeech：空白压缩与空输入', () => {
  assert.equal(cleanForSpeech('  a   b\t\tc  '), 'a b c')
  assert.equal(cleanForSpeech(''), '')
  assert.equal(cleanForSpeech(null), '')
})

test('splitSpeechChunks：空/纯标点输入', () => {
  assert.deepEqual(splitSpeechChunks(''), [])
  assert.deepEqual(splitSpeechChunks('。。。！！'), [], '纯标点碎片丢弃，不白跑请求')
})

test('splitSpeechChunks：跨端固定向量与桌宠 split_sentences 逐字一致', () => {
  // D97+：这组输入实测两端（JS splitSpeechChunks / Python split_sentences）
  // 输出逐字相同。钉住契约——两端同文同段才能命中同一份服务端内容哈希缓存。
  const md = '看这段：\n```python\nprint("hi")\n```\n![截图](https://x/y.png) 再看[文档](https://dsh.dev) 与 `code here`。'
  assert.deepEqual(splitSpeechChunks(md), [
    '看这段：',
    '代码略',
    '再看文档 与 code here。',
  ])
  assert.deepEqual(splitSpeechChunks('这是第一句。这是第二句，带个逗号。这是第三句？第四句！'), [
    '这是第一句。', '这是第二句，带个逗号。', '这是第三句？', '第四句！',
  ])
  assert.deepEqual(splitSpeechChunks('短句无标点也成段'), ['短句无标点也成段'])
})

test('splitSpeechChunks：逐句独立，不聚合（与桌宠 split_sentences 同口径）', () => {
  const sentences = ['第一句。', '第二句！', '第三句？']
  assert.deepEqual(splitSpeechChunks(sentences.join('')), sentences,
    '每句独立成段：跨端发给 /pet/v1/tts 的文本必须逐字一致才能命中同一缓存')
})

test('splitSpeechChunks：30 句逐句成段，句序与内容零丢失', () => {
  const sentences = Array.from({ length: 30 }, (_, i) => `这是第${i + 1}句，内容足够长一些以便聚合测试。`)
  const chunks = splitSpeechChunks(sentences.join(''))
  assert.equal(chunks.length, 30, '30 句 = 30 段，不再聚合')
  for (const chunk of chunks) assert.ok(chunk.length <= 80, `每段 ≤80 字，实际 ${chunk.length}`)
  const joined = chunks.join('')
  for (const s of sentences) assert.ok(joined.includes(s), '句序与内容零丢失')
})

test('splitSpeechChunks：单句超限按就近标点/硬切，不丢字符', () => {
  const longSentence = `超长句子开头，${'甲'.repeat(600)}，结尾。`
  const chunks = splitSpeechChunks(longSentence, 100)
  assert.ok(chunks.length >= 6, '600+ 字单句必须切多段')
  assert.ok(chunks.every((c) => c.length <= 100), `每段 ≤100，实际 ${chunks.map((c) => c.length)}`)
  assert.ok(chunks.join('').includes('结尾'), '结尾不丢')
})

test('splitSpeechChunks：多段 markdown 回复（代码块 + 长文）端到端', () => {
  const md = '回答如下：\n\n```js\nconst a = 1\n```\n\n' + '正文的解释句子。'.repeat(120)
  const chunks = splitSpeechChunks(md)
  assert.ok(chunks.length >= 2, '长回复必须分段')
  const first = chunks[0]
  assert.ok(first.includes('代码略') || first.includes('回答如下'), '首段含开头')
  assert.ok(!chunks.some((c) => c.includes('const a')), '代码本体不出现在任何段')
})
