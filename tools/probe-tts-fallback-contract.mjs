/**
 * 语音合成「失败回退」两仓契约探针（2026-12-21，配套插件 0.2.4 / 桌宠 4.4.70）。
 *
 * 走**真实**的两头，只把上游供应商换成回环假服务器——不碰运行中的宿主与桌宠，
 * 不调任何付费接口：
 *
 *   桌宠 pet/tts/dsh.py（真实 provider，真实 urllib）
 *     → HTTP 回环 → 插件 dist/api.js 的 POST /pet/v1/tts（真实路由 + 真实 TTS 服务 + 真实 fetch）
 *                     → HTTP 回环 → 假上游（卡死 / 第二次恢复 / 秒失败）
 *
 * 桌宠侧走的是旧版 Python 实现——R87（2026-12-30）起它只保留在本地
 * vendor/dsh-pet-indesktop/python/（不进 git），--pet-root 缺省即指向那里；
 * 当前 C++ 主线的同口径实现在桌宠仓 cpp/src/core/SpeechText.* 与 DshTts.*。
 *
 * 要回答的是两仓之间那两条约定（改任一侧的超时常量后必须重跑）：
 *   1. 插件一句话的总预算（首次 12 秒 + 重试 3 次各 6 秒 = 30 秒）必须小于桌宠的
 *      REQUEST_TIMEOUT_S（35 秒）——上游卡死时桌宠等到的是插件的**结论**，不是自己先超时；
 *   2. 插件回 502 tts-failed（同环重试耗尽）时，桌宠拿到的是 DshTtsError（退本地引擎），
 *      只有 403 tts-disabled 才是 TtsRefused（停链、只出文字）。
 *
 * 用法（工作区根目录；先用 .venv，禁裸 python）：
 *   node tools/probe-tts-fallback-contract.mjs [--venv-python <path>] [--pet-root <旧版 Python 桌宠根>]
 * 退出码 0 = 两条约定都成立。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const args = process.argv.slice(2)
const argOf = (flag, fallback) => {
  const index = args.indexOf(flag)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const PYTHON = argOf('--venv-python', join(ROOT, '.venv', 'Scripts', 'python.exe'))
const PET_ROOT = resolve(argOf('--pet-root', join(ROOT, 'vendor', 'dsh-pet-indesktop', 'python')))

// 缓存目录必须落在临时目录：不写真实的 DSH home（默认 ~/.dsh/pet-suite/tts-cache）。
const home = mkdtempSync(join(tmpdir(), 'tts-fallback-probe-'))
process.env.DSH_HOME = home

const { registerApi } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/api.js')).href)
const { ChatHub } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/chat.js')).href)
const { MemoryStore } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/memory.js')).href)
const { SlotManager } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/slots.js')).href)
const { PetStore } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/store.js')).href)
const { createTtsService, setTtsService, TTS_TIMEOUT_MS } = await import(
  pathToFileURL(join(ROOT, 'pet-suite/package/dist/tts.js')).href)

const T0 = Date.parse('2026-11-22T10:00:00+08:00')
const AUDIO = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(600, 1)]) // ≥256 字节 + MP3 (ID3) 头，过插件的音频准入
const listen = (server) => new Promise((ok) => { server.listen(0, '127.0.0.1', () => ok(server.address().port)) })

// ── 假上游：一个 openai-speech 供应商 ──────────────────────────────────────
const upstream = { mode: 'hang', hits: 0, aborted: 0 }
const upstreamServer = createServer((req, res) => {
  upstream.hits += 1
  const hit = upstream.hits
  req.on('data', () => {})
  req.on('end', () => {
    const stalled = upstream.mode === 'hang' || (upstream.mode === 'recover' && hit % 2 === 1)
    if (stalled) {
      // 模拟 BreezeBlue 那类卡死：读完了请求但永远不回。客户端掐断时计一笔。
      res.on('close', () => { upstream.aborted += 1 })
      return
    }
    if (upstream.mode === 'fail') {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'upstream exploded' } }))
      return
    }
    setTimeout(() => {
      if (res.destroyed) return
      res.writeHead(200, { 'content-type': 'audio/mpeg' })
      res.end(AUDIO)
    }, 300)
  })
})
const upstreamPort = await listen(upstreamServer)

// ── 插件：真实路由 + 真实 TTS 服务 ────────────────────────────────────────
const storeDir = mkdtempSync(join(tmpdir(), 'tts-fallback-probe-store-'))
const store = new PetStore(T0, storeDir)
const card = { id: 'c', name: '卡', personaPrompt: '你是鲸鱼娘', version: 1, createdAt: T0, updatedAt: T0 }
store.mutate((d) => {
  d.cards.c = card
  d.slots.home = { id: 'home', name: 'home', mainCardId: 'c', capabilities: {}, createdAt: T0 }
  d.bindings['pet-ai'] = { slotId: 'home', cardId: 'c' }
})
const gate = { disabled: false }
let currentVoice = 'alloy'
setTtsService(createTtsService({
  cfg: () => ({ ttsChain: [{ id: 'openai-speech', channelId: 'supplier-1', baseUrl: `http://127.0.0.1:${upstreamPort}/v1`, apiKey: 'probe', model: 'tts-1', voice: currentVoice, speed: 1 }] }),
  gate: () => (gate.disabled ? { allowed: false, reason: '当前档未开放此能力（tts）' } : { allowed: true }),
  commit: () => {},
  bindingOf: () => undefined,
}))
let handler
const dispose = registerApi({
  webServer: { register: (route) => { handler = route.handler; return () => {} }, getOrigin: () => '' },
  effect: (fn) => fn(),
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  sessionQuery: { listSessions: async () => [], readSurface: async () => ({ events: [] }) },
  get: () => undefined,
  loader: { entries: () => [] },
}, {
  store,
  memory: new MemoryStore(join(storeDir, 'mem')),
  sessions: { resolve: async () => ({ sessionId: 'sess-pet' }) },
  slots: new SlotManager(store, { now: () => T0, audit: () => {} }),
  chat: new ChatHub(),
  config: () => ({ localToken: '' }),
  revision: () => 0,
  clientEntry: () => undefined,
})
const pluginServer = createServer((req, res) => { handler(req, res) })
const pluginPort = await listen(pluginServer)

// ── 桌宠：真实 provider（子进程，venv python） ────────────────────────────
const outDir = mkdtempSync(join(tmpdir(), 'tts-fallback-probe-out-'))
const PET_SNIPPET = `
import json, os, sys, time
sys.path.insert(0, os.environ["PROBE_PET_ROOT"])
from pet.tts import dsh
class _D:
    enabled = True; base_url = os.environ["PROBE_URL"]; token = ""; entry = "pet-ai"
class _S:
    dsh = _D()
class _C:
    def chat_settings(self):
        return _S()
dsh.configure(_C())
out = os.path.join(os.environ["PROBE_OUT_DIR"], os.environ["PROBE_TEXT"] + ".mp3")
started = time.perf_counter()
try:
    final = dsh.PROVIDER.synth(os.environ["PROBE_TEXT"], {}, out)
    result = {"outcome": "audio", "bytes": os.path.getsize(final or out)}
except Exception as exc:
    result = {"outcome": type(exc).__name__, "code": getattr(exc, "code", ""),
              "category": getattr(exc, "category", ""), "message": str(exc)[:150]}
result["elapsed_s"] = round(time.perf_counter() - started, 2)
result["request_timeout_s"] = dsh.REQUEST_TIMEOUT_S
print(json.dumps(result, ensure_ascii=False))
`
const speak = (text) => new Promise((ok, reject) => {
  // 回环流量不许进代理：带代理环境变量时 urllib 连 127.0.0.1 也会送去系统代理
  //（urllib 的环境变量代理不认 Windows 的本地地址例外表），请求根本到不了插件。
  const env = { ...process.env, PROBE_PET_ROOT: PET_ROOT, PROBE_URL: `http://127.0.0.1:${pluginPort}`, PROBE_OUT_DIR: outDir, PROBE_TEXT: text, PYTHONIOENCODING: 'utf-8' }
  for (const key of Object.keys(env)) {
    if (/^https?_proxy$|^all_proxy$|^zcode_http_proxy$/i.test(key)) delete env[key]
  }
  // 必须用异步 spawn：同步版会堵死本进程的事件循环，同一个进程里的插件服务就再也应答不了。
  const child = spawn(PYTHON, ['-c', PET_SNIPPET], { env, windowsHide: true })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.on('error', reject)
  child.on('close', (code) => {
    if (code !== 0) {
      reject(new Error(`桌宠 provider 子进程失败（exit ${code}）：\n${stderr}\n${stdout}`))
      return
    }
    try {
      ok(JSON.parse(stdout.trim().split('\n').at(-1)))
    } catch (error) {
      reject(new Error(`桌宠 provider 输出不是 JSON：${stdout}\n${stderr}`, { cause: error }))
    }
  })
})

const results = []
const check = (name, ok, detail) => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`) }
// 每个场景换一把音色 = 换一个「环身份」：上一场失败留下的冷却不会串到下一场。
const useVoice = (voice) => { currentVoice = voice }

try {
  console.log(`插件一句话总预算 TTS_TIMEOUT_MS = ${TTS_TIMEOUT_MS} ms；上游 127.0.0.1:${upstreamPort}，插件 127.0.0.1:${pluginPort}`)

  // ① 第一次卡、第二次正常：桌宠约 12 秒后拿到音频（同一把音色，不换供应商）
  useVoice('alloy')
  Object.assign(upstream, { mode: 'recover', hits: 0, aborted: 0 })
  const recovered = await speak('卡一次就好的一句。')
  console.log(`  首次卡、重试恢复 → ${JSON.stringify(recovered)}；上游收到 ${upstream.hits} 次请求、被插件掐断 ${upstream.aborted} 次`)
  check('恢复：第二次尝试拿到音频', recovered.outcome === 'audio' && upstream.hits === 2, `outcome=${recovered.outcome} hits=${upstream.hits} bytes=${recovered.bytes}`)
  check('恢复：总耗时落在首次 12 秒 + 一点余量内', recovered.elapsed_s >= 12 && recovered.elapsed_s < 14, `${recovered.elapsed_s}s`)

  // ② 上游秒失败（500）：4 次都在毫秒级，立即回错；随后 10 秒冷却期内再问直接回错、不碰上游
  useVoice('nova')
  Object.assign(upstream, { mode: 'fail', hits: 0, aborted: 0 })
  const failed = await speak('上游报错的一句。')
  const cooled = await speak('冷却期内的另一句。')
  console.log(`  秒失败 → ${JSON.stringify(failed)}\n  冷却中 → ${JSON.stringify(cooled)}；上游共收到 ${upstream.hits} 次请求`)
  check('秒失败：立即回错（DshTtsError），不空等', failed.outcome === 'DshTtsError' && failed.elapsed_s < 2 && upstream.hits === 4, `elapsed=${failed.elapsed_s}s hits=${upstream.hits}`)
  check('冷却：冷却期内不再碰上游', /冷却中/.test(cooled.message) && upstream.hits === 4, `hits=${upstream.hits} category=${cooled.category}`)

  // ③ 上游一直卡死：插件 12 + 6 + 6 + 6 秒后回 502，桌宠拿到结论（没到自己的 35 秒）
  useVoice('shimmer')
  Object.assign(upstream, { mode: 'hang', hits: 0, aborted: 0 })
  const stuck = await speak('上游一直卡着的一句。')
  console.log(`  上游卡死 → ${JSON.stringify(stuck)}；上游收到 ${upstream.hits} 次请求、被插件掐断 ${upstream.aborted} 次`)
  check('卡死：插件问满 4 次（首次 + 重试 3 次）才放弃', upstream.hits === 4 && upstream.aborted === 4, `hits=${upstream.hits} aborted=${upstream.aborted}`)
  check('卡死：桌宠等到的是插件的结论（DshTtsError，不是自己超时）', stuck.outcome === 'DshTtsError' && stuck.category === '插件合成失败（重试后仍失败）', `outcome=${stuck.outcome} category=${stuck.category}`)
  check('卡死：桌宠耗时 < REQUEST_TIMEOUT_S', stuck.elapsed_s < stuck.request_timeout_s, `${stuck.elapsed_s}s < ${stuck.request_timeout_s}s`)

  // ④ 档关了语音生成（403 tts-disabled）：唯一的停链结论
  useVoice('fable')
  gate.disabled = true
  Object.assign(upstream, { mode: 'recover', hits: 0, aborted: 0 }) // 上游正常，也不该被问到
  const disabled = await speak('这个档按设置不念。')
  console.log(`  档关闭 → ${JSON.stringify(disabled)}；上游收到 ${upstream.hits} 次请求`)
  check('档关闭：TtsRefused(tts-disabled) 停链，上游一次都没被问', disabled.outcome === 'TtsRefused' && disabled.code === 'tts-disabled' && upstream.hits === 0, `outcome=${disabled.outcome} code=${disabled.code}`)
} finally {
  pluginServer.close()
  upstreamServer.closeAllConnections?.()
  upstreamServer.close()
  dispose()
  setTtsService(undefined)
  rmSync(home, { recursive: true, force: true })
  rmSync(storeDir, { recursive: true, force: true })
  rmSync(outDir, { recursive: true, force: true })
}

const failedChecks = results.filter((row) => !row.ok)
console.log(failedChecks.length === 0 ? '\n两条契约都成立。' : `\n有 ${failedChecks.length} 条不成立。`)
process.exit(failedChecks.length === 0 ? 0 : 1)
