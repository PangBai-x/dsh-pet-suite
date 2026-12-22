/**
 * D108/D110 模型上下文最小限制单测（纯函数式，llm.resolveModelInfo 注入假件）。
 * D110：低于门槛的模型只在当前上下文已达其 80% 压缩阈值时跳过；新对话放行。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ModelPolicy } from '../package/dist/modelpolicy.js'

const routes = [
  { provider: 'supplier1', model: 'small' },
  { provider: 'supplier2', model: 'big' },
]

function makePolicy({ min = 400_000, windows = {}, missing = [], logs = [], fail = false, currentTokens = 0 } = {}) {
  const llm = {
    resolveModelInfo: async (provider, model) => {
      if (fail) throw new Error('llm unavailable')
      const key = `${provider}/${model}`
      if (missing.includes(key)) return { provider, id: model, name: model }
      const value = windows[key]
      return value === undefined
        ? { provider, id: model, name: model }
        : { provider, id: model, name: model, context: { contextWindow: value } }
    },
  }
  const policy = new ModelPolicy({
    minContextWindow: () => min,
    llm,
    currentTokensOf: () => currentTokens,
    log: (level, message) => logs.push(`${level}:${message}`),
  })
  return { policy, logs, llm }
}

test('min=0 关闭门槛：不查 llm，直接取链首', async () => {
  const { policy, llm } = makePolicy({ min: 0 })
  let called = 0
  llm.resolveModelInfo = async () => { called += 1; return {} }
  assert.deepEqual(await policy.eligible(routes), routes[0])
  assert.equal(called, 0, '关闭时零查询开销')
})

test('D110：新对话上下文=0，低于门槛的 198k 模型照样放行', async () => {
  const { policy, logs } = makePolicy({ windows: { 'supplier1/small': 198_000, 'supplier2/big': 400_000 }, currentTokens: 0 })
  assert.deepEqual(await policy.eligible(routes), routes[0])
  assert.ok(logs.some((line) => line.startsWith('info:') && line.includes('压缩阈值 158400，本次放行')), logs.join('\n'))
})

test('D110：当前上下文已达 198k×80% 压缩阈值才跳过，按链序回退', async () => {
  const { policy, logs } = makePolicy({ windows: { 'supplier1/small': 198_000, 'supplier2/big': 400_000 }, currentTokens: 158_400 })
  assert.deepEqual(await policy.eligible(routes), routes[1])
  assert.ok(logs.some((line) => line.startsWith('warn:') && line.includes('已达压缩阈值 158400')), logs.join('\n'))
})

test('D110：差 1 token 没到阈值 → 放行（严格小于才跳）', async () => {
  const { policy } = makePolicy({ windows: { 'supplier1/small': 198_000, 'supplier2/big': 400_000 }, currentTokens: 158_399 })
  assert.deepEqual(await policy.eligible(routes), routes[0])
})

test('刚好等于门槛可用（>=）', async () => {
  const { policy } = makePolicy({ windows: { 'supplier1/small': 400_000, 'supplier2/big': 400_000 }, currentTokens: 399_999 })
  assert.deepEqual(await policy.eligible(routes), routes[0])
})

test('元数据缺失/查询失败：无法判定 → 按原选择放行并 warn（不静默掐掉所有模型）', async () => {
  const missing = makePolicy({ windows: { 'supplier2/big': 400_000 }, missing: ['supplier1/small'], currentTokens: 500_000 })
  assert.deepEqual(await missing.policy.eligible(routes), routes[0])
  assert.ok(missing.logs.some((line) => line.includes('未公布 contextWindow')))
  const failed = makePolicy({ fail: true, currentTokens: 500_000 })
  assert.deepEqual(await failed.policy.eligible(routes), routes[0])
  assert.ok(failed.logs.some((line) => line.includes('上下文查询失败')))
})

test('无 llm 服务：同样放行并 warn', async () => {
  const logs = []
  const policy = new ModelPolicy({ minContextWindow: () => 400_000, log: (level, m) => logs.push(`${level}:${m}`) })
  assert.deepEqual(await policy.eligible(routes), routes[0])
  assert.ok(logs.some((line) => line.includes('宿主无 llm.resolveModelInfo')))
})

test('全部达到压缩阈值：不落会话级模型 + error 留痕', async () => {
  const { policy, logs } = makePolicy({
    windows: { 'supplier1/small': 198_000, 'supplier2/big': 128_000 },
    currentTokens: 300_000,
  })
  assert.equal(await policy.eligible(routes), undefined)
  assert.ok(logs.some((line) => line.startsWith('error:') && line.includes('没有可用的模型')), logs.join('\n'))
})

test('显式 currentTokens 优先于 currentTokensOf', async () => {
  const { policy } = makePolicy({ windows: { 'supplier1/small': 198_000, 'supplier2/big': 400_000 }, currentTokens: 0 })
  assert.deepEqual(await policy.eligible(routes, { currentTokens: 200_000 }), routes[1])
})

test('缓存 + invalidate：同路由只查一次，配置变更后重查', async () => {
  let calls = 0
  const logs = []
  const llm = {
    resolveModelInfo: async () => {
      calls += 1
      return { provider: 'supplier1', id: 'small', name: 'small', context: { contextWindow: calls === 1 ? 198_000 : 400_000 } }
    },
  }
  const policy = new ModelPolicy({
    minContextWindow: () => 400_000,
    llm,
    currentTokensOf: () => 200_000,
    log: (l, m) => logs.push(`${l}:${m}`),
  })
  assert.equal(await policy.eligible([routes[0]]), undefined)
  assert.equal(await policy.eligible([routes[0]]), undefined)
  assert.equal(calls, 1, '60s 内命中缓存')
  policy.invalidate()
  assert.deepEqual(await policy.eligible([routes[0]]), routes[0])
  assert.equal(calls, 2, 'invalidate 后重查')
})
