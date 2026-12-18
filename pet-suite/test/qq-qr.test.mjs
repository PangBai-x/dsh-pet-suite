/**
 * 官方 Bot「扫码连接」（2026-12-18）：/pet/v1/admin/qq/qr/* 会话管理器与路由级测试。
 * 不触网：starter / renderQr 注入；默认二维码渲染单独用真实 qrcode-generator 验证（纯本地）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { QqQrManager } from '../package/dist/qq-qr.js'
import { registerApi } from '../package/dist/api.js'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const waitFor = async (check, timeoutMs = 500) => {
  const started = Date.now()
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function fakeStarter() {
  const calls = []
  const starter = (callbacks, options) => {
    const record = { callbacks, options, stopped: 0 }
    calls.push(record)
    return () => { record.stopped += 1 }
  }
  return { starter: () => starter, calls }
}

test('扫码会话：pending → 二维码就绪 → 过期换码 → 成功拿到 AppID/AppSecret', async () => {
  const { starter, calls } = fakeStarter()
  let renderSeq = 0
  const mgr = new QqQrManager({
    starter,
    source: 'dsh-pet-suite',
    renderQr: (url) => `data:image/svg+xml;base64,${Buffer.from(`QR:${url}`).toString('base64')}:${++renderSeq}`,
  })
  const first = await mgr.start()
  assert.equal(first.state, 'pending')
  assert.equal(first.qr, undefined, '二维码异步生成，start 立即返回 pending')
  await waitFor(() => calls.length === 1)
  assert.equal(calls[0].options.displayQrCodeToConsole, false, '不许往宿主控制台打 ASCII 二维码')
  assert.equal(calls[0].options.source, 'dsh-pet-suite')

  const url1 = 'https://q.qq.com/qqbot/openclaw/connect.html?task_id=a&_wv=2'
  calls[0].callbacks.onQrDisplayed(url1)
  await waitFor(() => mgr.status(first.id)?.qr)
  const shown = mgr.status(first.id)
  assert.equal(shown.state, 'pending')
  assert.equal(shown.url, url1)
  assert.match(shown.qr, /^data:image\/svg\+xml;base64,/)

  // 二维码过期：SDK 自动换新码（refreshes 计数、QR 跟着新链接重渲染）
  const url2 = 'https://q.qq.com/qqbot/openclaw/connect.html?task_id=b&_wv=2'
  calls[0].callbacks.onQrExpired()
  calls[0].callbacks.onQrDisplayed(url2)
  await waitFor(() => mgr.status(first.id)?.url === url2 && mgr.status(first.id)?.qr?.endsWith(':2'))
  assert.equal(mgr.status(first.id).refreshes, 1)
  assert.notEqual(mgr.status(first.id).qr, shown.qr)

  calls[0].callbacks.onSuccess([{ appId: '102000001', appSecret: 'sec-xyz', userOpenid: 'u1' }])
  const done = mgr.status(first.id)
  assert.equal(done.state, 'success')
  assert.equal(done.appId, '102000001')
  assert.equal(done.appSecret, 'sec-xyz')
  assert.equal(calls[0].stopped, 1, '成功后停掉 SDK 轮询')
  assert.equal(done.error, undefined)

  // 终态后的迟到回调一律忽略（SDK abort 可能再补一个 onFailure）
  calls[0].callbacks.onFailure(new Error('已取消'))
  calls[0].callbacks.onQrDisplayed('https://example.invalid/late')
  await tick()
  assert.equal(mgr.status(first.id).state, 'success')
  assert.equal(mgr.status(first.id).url, url2)
  mgr.dispose()
})

test('扫码失败 / 凭据为空 / 二维码渲染失败：显式报错（红线 7）', async () => {
  const fail = fakeStarter()
  const mgr = new QqQrManager({ starter: fail.starter, renderQr: () => 'data:,qr' })
  await mgr.start()
  await waitFor(() => fail.calls.length === 1)
  fail.calls[0].callbacks.onFailure(new Error('用户拒绝授权'))
  const failed = mgr.status()
  assert.equal(failed.state, 'failed')
  assert.match(failed.error, /用户拒绝授权/)
  assert.equal(fail.calls[0].stopped, 1)

  // 凭据不全 → failed，不把半截凭据当成功下发
  const empty = fakeStarter()
  const mgr2 = new QqQrManager({ starter: empty.starter })
  await mgr2.start()
  await waitFor(() => empty.calls.length === 1)
  empty.calls[0].callbacks.onSuccess([{ appId: '', appSecret: '' }])
  assert.equal(mgr2.status().state, 'failed')
  assert.match(mgr2.status().error, /未返回 AppID/)
  assert.equal(mgr2.status().appSecret, undefined)

  // 二维码渲染炸了 → failed（不静默留一个没图的 pending）
  const renderFail = fakeStarter()
  const mgr3 = new QqQrManager({ starter: renderFail.starter, renderQr: () => { throw new Error('boom') } })
  await mgr3.start()
  await waitFor(() => renderFail.calls.length === 1)
  renderFail.calls[0].callbacks.onQrDisplayed('https://q.qq.com/x')
  await waitFor(() => mgr3.status().state === 'failed')
  assert.match(mgr3.status().error, /二维码生成失败：boom/)

  // SDK 加载失败 → failed 且信息可读（不拖垮 core）
  const mgr4 = new QqQrManager({ starter: () => { throw new Error('无法加载扫码连接 SDK') } })
  await mgr4.start()
  await waitFor(() => mgr4.status().state === 'failed')
  assert.match(mgr4.status().error, /无法加载扫码连接 SDK/)
})

test('取消 / 重新生成 / 超时：旧会话停轮询，status 只认当前会话', async () => {
  const { starter, calls } = fakeStarter()
  const mgr = new QqQrManager({ starter, ttlMs: 60_000, renderQr: () => 'data:,qr' })
  const first = await mgr.start()
  await waitFor(() => calls.length === 1)
  assert.equal(mgr.status('wrong-id'), null, 'id 不匹配不泄露当前会话')

  const canceled = mgr.cancel()
  assert.equal(canceled.id, first.id)
  assert.equal(canceled.state, 'canceled')
  assert.equal(calls[0].stopped, 1)
  assert.equal(mgr.status(first.id).state, 'canceled', '取消后状态保留可查')

  // 重新生成：旧会话被中止，新会话接棒
  const second = await mgr.start()
  await waitFor(() => calls.length === 2)
  const third = await mgr.start()
  await waitFor(() => calls.length === 3)
  assert.equal(calls[1].stopped, 1, '重新生成会停掉上一轮轮询')
  assert.notEqual(third.id, second.id)
  assert.equal(mgr.status(second.id), null, '旧 id 查不到新会话')
  assert.equal(mgr.status(third.id).state, 'pending')

  // 超时：显式 timeout，SDK 轮询被停掉
  const short = new QqQrManager({ starter: () => starter(), ttlMs: 25, renderQr: () => 'data:,qr' })
  await short.start()
  await waitFor(() => short.status().state === 'timeout', 1000)
  assert.match(short.status().error, /超时/)
  assert.equal(calls[3].stopped, 1, '超时停掉 SDK 轮询')
  mgr.dispose()
  short.dispose()
})

test('默认二维码渲染：本地 qrcode-generator 出白底 SVG data URL（不触网）', async () => {
  const { starter, calls } = fakeStarter()
  const mgr = new QqQrManager({ starter })
  const session = await mgr.start()
  await waitFor(() => calls.length === 1)
  const url = 'https://q.qq.com/qqbot/openclaw/connect.html?task_id=test&_wv=2'
  calls[0].callbacks.onQrDisplayed(url)
  const shown = await waitFor(() => {
    const snap = mgr.status(session.id)
    return snap?.qr ? snap : null
  })
  assert.match(shown.qr, /^data:image\/svg\+xml;base64,/)
  const svg = Buffer.from(shown.qr.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8')
  assert.match(svg, /^<svg /)
  assert.match(svg, /fill="white"/, '白底 rect：深色主题下二维码仍可扫')
  assert.match(svg, /<path d="M/)
  mgr.dispose()
})

function fakeManager() {
  let session = null
  const calls = { start: 0, cancel: 0, dispose: 0, statusIds: [] }
  return {
    calls,
    setSession(next) { session = next },
    async start() { calls.start += 1; session = { id: 'qr-1', state: 'pending', createdAt: 1, updatedAt: 1 }; return session },
    status(id) { calls.statusIds.push(id ?? null); return id && session && session.id !== id ? null : session },
    cancel() { calls.cancel += 1; return session },
    dispose() { calls.dispose += 1 },
  }
}

function makeApi(qrManager, { localToken = '' } = {}) {
  let handler
  const errors = []
  const ctx = {
    webServer: { register: (route) => { handler = route.handler; return () => {} }, getOrigin: () => '' },
    effect: (fn) => fn(),
    logger: { info: () => {}, warn: () => {}, error: (message) => errors.push(String(message)) },
    get: () => undefined,
  }
  const dispose = registerApi(ctx, {
    config: () => ({ localToken }),
    revision: () => 0,
    clientEntry: () => undefined,
    qqQr: qrManager,
  })
  const call = (method, url, { headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = { method, url, headers, async *[Symbol.asyncIterator]() {} }
    const res = {
      req,
      status: 0,
      writeHead(status) { this.status = status },
      end(data) {
        const text = data ?? ''
        resolve({ status: res.status, body: text ? JSON.parse(text) : null })
      },
      destroy() { reject(new Error('响应被中断')) },
    }
    handler(req, res)
  })
  return { call, dispose, errors }
}

test('路由：/pet/v1/admin/qq/qr/{start,status,cancel} 走管理面鉴权并驱动管理器', async () => {
  const mgr = fakeManager()
  const api = makeApi(mgr, { localToken: 'secret-token' })
  const auth = { authorization: 'Bearer secret-token' }

  // 管理面鉴权：无 token 401
  assert.equal((await api.call('POST', '/pet/v1/admin/qq/qr/start')).status, 401)
  assert.equal((await api.call('GET', '/pet/v1/admin/qq/qr/status')).status, 401)
  assert.equal(mgr.calls.start, 0, '未鉴权不触发起码会话')

  const started = await api.call('POST', '/pet/v1/admin/qq/qr/start', { headers: auth })
  assert.equal(started.status, 200)
  assert.equal(started.body.ok, true)
  assert.equal(started.body.session.id, 'qr-1')
  assert.equal(mgr.calls.start, 1)

  mgr.setSession({ id: 'qr-1', state: 'success', appId: '102', appSecret: 'sec', createdAt: 1, updatedAt: 2 })
  const status = await api.call('GET', '/pet/v1/admin/qq/qr/status?id=qr-1', { headers: auth })
  assert.equal(status.body.session.state, 'success')
  assert.equal(status.body.session.appId, '102')
  assert.equal(status.body.session.appSecret, 'sec')
  assert.equal(mgr.calls.statusIds.at(-1), 'qr-1')

  const mismatch = await api.call('GET', '/pet/v1/admin/qq/qr/status?id=qr-old', { headers: auth })
  assert.equal(mismatch.body.session, null, '旧会话 id 不返回新会话')

  const canceled = await api.call('POST', '/pet/v1/admin/qq/qr/cancel', { headers: auth })
  assert.equal(canceled.status, 200)
  assert.equal(mgr.calls.cancel, 1)

  // 卸载：停轮询 + 丢凭据（dispose 管理器）
  api.dispose()
  assert.equal(mgr.calls.dispose, 1)
  assert.deepEqual(api.errors, [], '全程没有落到 500 internal-error')
})

test('源码护栏：扫码 SDK / 二维码库只许动态 import（交给 0.3.0 加载器 + 缺依赖不拖垮 core）', () => {
  const src = readFileSync(fileURLToPath(new URL('../package/src/qq-qr.ts', import.meta.url)), 'utf8')
  const dist = readFileSync(fileURLToPath(new URL('../package/dist/qq-qr.js', import.meta.url)), 'utf8')
  for (const [name, text] of [['src', src], ['dist', dist]]) {
    assert.doesNotMatch(
      text,
      /^\s*import\s+[^t][^;]*from\s*['"](?:@tencent-connect\/qqbot-connector|qrcode-generator)['"]/m,
      `${name} 不许顶层静态 import 扫码 SDK / 二维码库`,
    )
    assert.doesNotMatch(text, /^\s*import\s*['"](?:@tencent-connect\/qqbot-connector|qrcode-generator)['"]/m)
  }
  assert.match(dist, /import\(['"]?@tencent-connect\/qqbot-connector['"]?\)|import\(SDK_PACKAGE\)|@tencent-connect\/qqbot-connector/i, 'dist 必须保留动态加载 SDK')
  assert.match(dist, /qrcode-generator/i, 'dist 必须保留动态加载二维码库')
})

test('客户端：官方 Bot 页有扫码连接入口，成功后自动填 AppID/AppSecret 并提示保存', () => {
  const voice = readFileSync(fileURLToPath(new URL('../package/client/voice.mjs', import.meta.url)), 'utf8')
  assert.match(voice, /\/pet\/v1\/admin\/qq\/qr\/start/)
  assert.match(voice, /\/pet\/v1\/admin\/qq\/qr\/status\?id=/)
  assert.match(voice, /\/pet\/v1\/admin\/qq\/qr\/cancel/)
  assert.match(voice, /生成二维码（扫码连接）/)
  assert.match(voice, /alt:\s*'QQ 机器人扫码连接二维码'/)
  assert.match(voice, /appId:\s*s\.appId \|\| cur\.official\.appId/)
  assert.match(voice, /appSecret:\s*s\.appSecret \|\| cur\.official\.appSecret/)
  assert.match(voice, /enabled:\s*true/)
  assert.match(voice, /点「保存」后生效/, '扫码成功不等于已保存，必须提示')
  assert.match(voice, /qrPanel/)
  // hooks 规则：扫码轮询 useEffect 必须在 QqConfigPage 的 `if (view === 'summary')` early return 之前
  const pageStart = voice.indexOf('function QqConfigPage')
  assert.ok(pageStart > 0, '找不到 QqConfigPage')
  const effA = voice.indexOf('const sid = qrSession?.id\n          if (!sid) return undefined', pageStart)
  const effB = voice.indexOf('const sid = qrSession?.id\r\n          if (!sid) return undefined', pageStart)
  const pos = Math.max(effA, effB)
  const earlyReturn = voice.indexOf("if (view === 'summary') {", pageStart)
  assert.ok(pos > pageStart, '找不到扫码轮询 effect')
  assert.ok(earlyReturn > pos, '扫码轮询 effect 必须在 early return 之前（否则 hooks 顺序错乱）')
})
