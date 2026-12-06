/**
 * core config 归一护栏（D130）：四条链的供应商名字必须能从配置里读回来。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../package/dist/config.js'

test('D130：chatChain / visionModel / sttChain / ttsChain 的 name 都能读回', () => {
  const cfg = normalizeConfig({
    chatChain: [{ provider: 'p', model: 'm', name: ' 主模型 ' }],
    visionModel: { provider: 'vp', model: 'vm', name: '看图模型' },
    sttChain: [{ id: 'openai-chat', name: '识别一号', baseUrl: 'https://x.example/v1' }],
    ttsChain: [{ id: 'edge-tts', name: '晓晓合成', voice: 'zh-CN-XiaoxiaoNeural' }],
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
