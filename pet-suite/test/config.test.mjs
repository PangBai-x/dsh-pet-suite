/**
 * core config 归一护栏（D130）：四条链的供应商名字必须能从配置里读回来。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { userInfo } from 'node:os'
import fs, { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeConfig } from '../package/dist/config.js'

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '../package')

test('D130：chatChain / visionModel / sttChain / ttsChain 的 name 都能读回', () => {
  const cfg = normalizeConfig({
    chatChain: [{ provider: 'p', model: 'm', name: ' 主模型 ' }],
    visionModel: { provider: 'vp', model: 'vm', name: '看图模型' },
    sttChain: [{ id: 'openai-chat', name: '识别一号', baseUrl: 'https://x.example/v1' }],
    ttsChain: [{ id: 'openai-speech', name: '晓晓合成', voice: 'zh-CN-XiaoxiaoNeural' }],
  })
  assert.equal(cfg.chatChain[0].name, '主模型')
  assert.equal(cfg.visionModel.name, '看图模型')
  assert.equal(cfg.sttChain[0].name, '识别一号')
  assert.equal(cfg.ttsChain[0].name, '晓晓合成')
})

test('D130：老配置没有 name = 空串，不丢原值也不造默认值', () => {
  const cfg = normalizeConfig({
    chatChain: [{ provider: 'p', model: 'm' }],
    sttChain: [{ id: 'funasr-local' }],
  })
  assert.equal(cfg.chatChain[0].name, undefined)
  assert.equal(cfg.sttChain[0].name, '')
})

test('2026-12-21：Edge 兜底开关与 edge 环退役——老配置里的值读不回来（不报错、不残留）', () => {
  // D179 的 edgeTtsFallback 默认 true；现在开关不存在了，不能读回也不能造默认值。
  assert.equal(normalizeConfig({}).edgeTtsFallback, undefined)
  assert.equal(normalizeConfig({ edgeTtsFallback: true }).edgeTtsFallback, undefined, '开关已删：老配置里的 true 不复活')
  assert.equal(normalizeConfig({ edgeTtsFallback: false }).edgeTtsFallback, undefined)
  // 存量 edge 环（0.2.3 的兜底环会随保存落进配置）归一化时丢弃，其余环保序。
  const cfg = normalizeConfig({
    ttsChain: [
      { id: 'edge-tts', name: 'Edge 兜底', voice: 'zh-CN-XiaoxiaoNeural' },
      { id: 'openai-speech', name: '合成一号', baseUrl: 'https://x.example/v1', apiKey: 'k', voice: 'alloy', pitch: 50 },
    ],
  })
  assert.deepEqual(cfg.ttsChain.map((ring) => ring.id), ['openai-speech'], 'edge 环丢弃，供应商环保留')
  assert.equal(cfg.ttsChain[0].name, '合成一号')
  assert.equal(cfg.ttsChain[0].pitch, undefined, '音调随 Edge 退役')
})

test('D141：ownerTitle 默认空（不注入称呼段，由角色卡判断），显式值清洗、超长截断', () => {
  assert.equal(normalizeConfig({}).ownerTitle, '')
  assert.equal(normalizeConfig({ ownerTitle: '  小主人  ' }).ownerTitle, '小主人')
  assert.equal(normalizeConfig({ ownerTitle: '   ' }).ownerTitle, '')
  assert.equal(normalizeConfig({ ownerTitle: 'x'.repeat(100) }).ownerTitle.length, 32)
})

test('2026-12-29：出厂 patch 与打包产物不含本机测试供应商/路径/凭据', () => {
  const patch = readFileSync(join(pkgDir, 'cordis.patch.yml'), 'utf8')
  assert.ok(patch.includes('chatChain: []'), '出厂 chatChain 为空，不预置任何测试供应商')
  assert.ok(patch.includes('sttChain: []'))
  assert.ok(patch.includes('ttsChain: []'))
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  const walk = (dir) => readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])
  const files = ['package.json', 'cordis.patch.yml', 'README.md', 'LICENSE', 'NOTICE']
    .map((f) => join(pkgDir, f))
    .concat(pkg.files.filter((f) => !['README.md', 'LICENSE', 'NOTICE'].includes(f))
      .flatMap((f) => fs.statSync(join(pkgDir, f)).isDirectory() ? walk(join(pkgDir, f)) : [join(pkgDir, f)]))
  const forbidden = [/apiling/i, /glm-5\.3-flash/i, /whale-workspace/i, /\.dsh-whale/i]
  // 本机用户名运行期取，不把字面量写进仓库：用户名含数字时直接查子串（不会撞通用词），
  // 否则只查路径上下文（C:\Users\<name> / /home/<name>），避免 "runner" 这类通用词误报。
  const user = userInfo().username || ''
  const escaped = user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const userPatterns = !user ? []
    : /\d/.test(user) ? [new RegExp(escaped)]
      : [new RegExp(`(?:Users|home)[\\\\/]${escaped}(?![^\\\\/])`, 'i')]
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    for (const p of [...forbidden, ...userPatterns]) {
      assert.doesNotMatch(text, p, `打包文件 ${f} 命中本机测试残留 ${p}`)
    }
  }
})
