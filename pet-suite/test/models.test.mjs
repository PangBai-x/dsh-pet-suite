/**
 * D49（2026-11-26）：聊天模型配置供应商化。
 *
 * 两件事必须机器守着：
 *   1. 模型目录只读宿主 llm 服务（缺 llm / 某供应商枚举失败都要显式降级，
 *      绝不因此拒绝挂载或让整页空白）；
 *   2. chatChain 环里不再有推理等级（存量配置里的 reasoningEffort 读取时忽略，
 *      不迁移）——推理等级按通道配（channelDefaults）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildModels } from '../package/dist/api.js'
import { normalizeConfig } from '../package/dist/config.js'

function ctxWith(llm) {
  return {
    get: (name) => (name === 'llm' ? llm : undefined),
  }
}

test('buildModels：列出供应商与其模型（id/name 兜底）', async () => {
  const llm = {
    listProviders: () => [{ id: 'apiling', name: 'Apiling' }, { id: 'deepseek-account' }],
    listModels: async (provider) => (provider === 'apiling'
      ? [{ id: 'glm-5.3-flash', name: 'GLM 5.3 Flash' }, { id: 'glm-5.3' }]
      : []),
  }
  const catalog = await buildModels(ctxWith(llm), 1000)
  assert.equal(catalog.ok, true)
  assert.deepEqual(catalog.providers.map((p) => p.id), ['apiling', 'deepseek-account'])
  assert.deepEqual(catalog.providers[0].models, [
    { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash' },
    { id: 'glm-5.3', name: 'glm-5.3' },
  ])
  assert.equal(catalog.providers[1].name, 'deepseek-account', 'name 缺失时回落 id')
})

test('buildModels：缺 llm 服务 = ok:false + 原因（不抛、不拒绝挂载）', async () => {
  const catalog = await buildModels(ctxWith(undefined), 1000)
  assert.equal(catalog.ok, false)
  assert.deepEqual(catalog.providers, [])
  assert.match(catalog.reason, /llm/)
})

test('buildModels：单个供应商枚举失败只标自己，其它照常', async () => {
  const llm = {
    listProviders: () => [{ id: 'broken' }, { id: 'good' }],
    listModels: async (provider) => {
      if (provider === 'broken') throw new Error('401 unauthorized')
      return [{ id: 'm1', name: 'M1' }]
    },
  }
  const catalog = await buildModels(ctxWith(llm), 1000)
  assert.equal(catalog.ok, true)
  const broken = catalog.providers.find((p) => p.id === 'broken')
  const good = catalog.providers.find((p) => p.id === 'good')
  assert.deepEqual(broken.models, [])
  assert.match(broken.error, /401/)
  assert.deepEqual(good.models, [{ id: 'm1', name: 'M1' }])
  assert.equal(good.error, undefined)
})

test('buildModels：listProviders 抛异常 = ok:false + 原因（显式，不静默）', async () => {
  const llm = {
    listProviders: () => { throw new Error('boom') },
    listModels: async () => [],
  }
  const catalog = await buildModels(ctxWith(llm), 1000)
  assert.equal(catalog.ok, false)
  assert.match(catalog.reason, /boom/)
})

test('normalizeConfig：chatChain 忽略存量 reasoningEffort（D49 不迁移）', () => {
  const cfg = normalizeConfig({
    chatChain: [
      { provider: 'apiling', model: 'glm-5.3-flash', reasoningEffort: 'low' },
      { provider: '', model: 'x' },
      { provider: 'p2', model: 'm2' },
    ],
  })
  assert.deepEqual(cfg.chatChain, [
    { provider: 'apiling', model: 'glm-5.3-flash' },
    { provider: 'p2', model: 'm2' },
  ])
})

test('normalizeConfig：D101 蒸馏专用模型（provider/model 任一为空 = 未配置，跟随链首）', () => {
  const configured = normalizeConfig({ distill: { model: { provider: 'milionseek', model: 'deepseek-v4.1-flash-free' } } })
  assert.deepEqual(configured.distill.model, { provider: 'milionseek', model: 'deepseek-v4.1-flash-free' })
  // 半配置 / volatile 引用解包后为空 = 不产出 model 字段 → selectModel 回退 chatChain[0]
  const empty = normalizeConfig({ distill: { model: { provider: 'milionseek', model: '' } } })
  assert.equal(empty.distill.model, undefined)
  const volatile = normalizeConfig({ distill: { model: { get: () => ({ provider: 'p', model: 'm' }) } } })
  assert.deepEqual(volatile.distill.model, { provider: 'p', model: 'm' })
  const absent = normalizeConfig({})
  assert.equal(absent.distill.model, undefined)
})

test('normalizeConfig：D108 最小上下文门槛（0/合法/越界钳制）', () => {
  assert.equal(normalizeConfig({}).minContextWindow, 0, '出厂关闭')
  assert.equal(normalizeConfig({ minContextWindow: 400000 }).minContextWindow, 400000)
  assert.equal(normalizeConfig({ minContextWindow: -5 }).minContextWindow, 0)
  assert.equal(normalizeConfig({ minContextWindow: 3_000_000 }).minContextWindow, 2_000_000)
  const volatile = normalizeConfig({ minContextWindow: { get: () => 198000 } })
  assert.equal(volatile.minContextWindow, 198000, 'volatile 引用解包')
})
