/**
 * 朗读去括号「两仓契约」探针（2026-12-21，配套插件 0.2.6 / 桌宠 4.4.72）。
 *
 * 走**真实**的两头，只把上游供应商换成回环假服务器——不碰运行中的宿主与桌宠，
 * 不调任何付费接口：
 *
 *   桌宠 pet/chat_reply_voice.py（真实清洗 + 切段）
 *     → pet/tts/dsh.py（真实 provider，真实 urllib，带 x-pet-strips-actions）
 *       → HTTP 回环 → 插件 dist/api.js 的 POST /pet/v1/tts（真实路由 + 真实 TTS 服务 + 真实 fetch）
 *                     → HTTP 回环 → 假上游（记下每次收到的文本）
 *
 * 桌宠侧走的是旧版 Python 实现——R87（2026-12-30）起它只保留在本地
 * vendor/dsh-pet-indesktop/python/（不进 git），--pet-root 缺省即指向那里；
 * 当前 C++ 主线的同口径实现在桌宠仓 cpp/src/core/SpeechText.* 与 DshTts.*。
 *
 * 要回答的是两仓之间的约定（改任一侧的清洗规则或请求头后必须重跑）：
 *   1. 桌宠切段后不再有「整段都是括号动作」的段，送去的每一段都不含括号动作；
 *   2. 整条回复都是动作 → 桌宠零段，上游零请求（不白跑合成）；
 *   3. 请求头 `x-pet-strips-actions: 1` = 调用方已在客户端剥过：整句都是括号的请求被插件
 *      回绝（422 `tts-nothing-to-speak`，上游零请求）；不带头的旧桌宠（< 4.4.72）按原文
 *      合成（200，过渡口径——回错会让它退本地引擎把动作念出来还冒泡报错）；
 *   4. 带动作的整句与剥完的净句命中同一份缓存（同一个 key，上游只合成一次）。
 *
 * 用法（工作区根目录；先用 .venv，禁裸 python）：
 *   node tools/probe-speech-actions-contract.mjs [--venv-python <path>] [--pet-root <旧版 Python 桌宠根>]
 * 退出码 0 = 全部约定成立。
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
const home = mkdtempSync(join(tmpdir(), 'speech-actions-probe-'))
process.env.DSH_HOME = home

const { registerApi } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/api.js')).href)
const { ChatHub } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/chat.js')).href)
const { MemoryStore } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/memory.js')).href)
const { SlotManager } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/slots.js')).href)
const { PetStore } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/store.js')).href)
const { createTtsService, setTtsService } = await import(pathToFileURL(join(ROOT, 'pet-suite/package/dist/tts.js')).href)

const T0 = Date.parse('2026-11-22T10:00:00+08:00')
const AUDIO = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(600, 1)]) // ≥256 字节 + MP3 (ID3) 头，过插件的音频准入
const listen = (server) => new Promise((ok) => { server.listen(0, '127.0.0.1', () => ok(server.address().port)) })

// ── 假上游：一个 openai-speech 供应商，记下每次收到的文本 ──────────────────
const upstream = { texts: [] }
const upstreamServer = createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => { chunks.push(chunk) })
  req.on('end', () => {
    try {
      upstream.texts.push(String(JSON.parse(Buffer.concat(chunks).toString('utf8')).input ?? ''))
    } catch {
      upstream.texts.push('<non-json>')
    }
    res.writeHead(200, { 'content-type': 'audio/mpeg' })
    res.end(AUDIO)
  })
})
const upstreamPort = await listen(upstreamServer)

// ── 插件：真实路由 + 真实 TTS 服务 ────────────────────────────────────────
const storeDir = mkdtempSync(join(tmpdir(), 'speech-actions-probe-store-'))
const store = new PetStore(T0, storeDir)
const card = { id: 'c', name: '卡', personaPrompt: '你是鲸鱼娘', version: 1, createdAt: T0, updatedAt: T0 }
store.mutate((d) => {
  d.cards.c = card
  d.slots.home = { id: 'home', name: 'home', mainCardId: 'c', capabilities: {}, createdAt: T0 }
  d.bindings['pet-ai'] = { slotId: 'home', cardId: 'c' }
})
setTtsService(createTtsService({
  cfg: () => ({ ttsChain: [{ id: 'openai-speech', channelId: 'supplier-1', baseUrl: `http://127.0.0.1:${upstreamPort}/v1`, apiKey: 'probe', model: 'tts-1', voice: 'alloy', speed: 1 }] }),
  gate: () => ({ allowed: true }),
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
const BASE = `http://127.0.0.1:${pluginPort}`

// ── 桌宠：子进程跑真实代码（venv python） ─────────────────────────────────
const outDir = mkdtempSync(join(tmpdir(), 'speech-actions-probe-out-'))

/** 子进程环境：回环流量不许进代理（urllib 的环境变量代理不认 Windows 的本地地址例外表）。 */
function childEnv(extra) {
  const env = { ...process.env, PROBE_PET_ROOT: PET_ROOT, PYTHONIOENCODING: 'utf-8', ...extra }
  for (const key of Object.keys(env)) {
    if (/^https?_proxy$|^all_proxy$|^zcode_http_proxy$/i.test(key)) delete env[key]
  }
  return env
}

function runPython(source, extraEnv) {
  return new Promise((resolveRun, reject) => {
    // 必须用异步 spawn：同步版会堵死本进程的事件循环，同一个进程里的插件服务就再也应答不了。
    const child = spawn(PYTHON, ['-c', source], { env: childEnv(extraEnv), windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`桌宠子进程失败（exit ${code}）：\n${stderr}\n${stdout}`))
        return
      }
      try {
        resolveRun(JSON.parse(stdout.trim().split('\n').at(-1)))
      } catch (error) {
        reject(new Error(`桌宠子进程输出不是 JSON：${stdout}\n${stderr}`, { cause: error }))
      }
    })
  })
}

/** 真实 `split_sentences`（内部先走真实 `clean_for_speech`）切出来的段。 */
const splitInPet = (text) => runPython(
  'import json, os, sys\n'
  + 'sys.path.insert(0, os.environ["PROBE_PET_ROOT"])\n'
  + 'from pet.chat_reply_voice import split_sentences\n'
  + 'print(json.dumps(split_sentences(os.environ["PROBE_TEXT"]), ensure_ascii=False))\n',
  { PROBE_TEXT: text },
)

/** 真实 provider（真实 urllib + 真实请求头）把一段文字送去真实的插件路由。 */
const speakInPet = (text) => runPython(
  'import json, os, sys, time\n'
  + 'sys.path.insert(0, os.environ["PROBE_PET_ROOT"])\n'
  + 'from pet.tts import dsh\n'
  + 'class _D:\n'
  + '    enabled = True; base_url = os.environ["PROBE_URL"]; token = ""; entry = "pet-ai"\n'
  + 'class _S:\n'
  + '    dsh = _D()\n'
  + 'class _C:\n'
  + '    def chat_settings(self):\n'
  + '        return _S()\n'
  + 'dsh.configure(_C())\n'
  + 'out = os.path.join(os.environ["PROBE_OUT_DIR"], "probe.mp3")\n'
  + 'try:\n'
  + '    dsh.PROVIDER.synth(os.environ["PROBE_TEXT"], {}, out)\n'
  + '    result = {"outcome": "audio", "header": dsh.STRIPS_ACTIONS_HEADER}\n'
  + 'except Exception as exc:\n'
  + '    result = {"outcome": type(exc).__name__, "message": str(exc)[:150]}\n'
  + 'print(json.dumps(result, ensure_ascii=False))\n',
  { PROBE_URL: BASE, PROBE_OUT_DIR: outDir, PROBE_TEXT: text },
)

/** 直接打插件路由（模拟不带 / 带能力头的调用方）。 */
async function post(text, headers = {}) {
  const res = await fetch(`${BASE}/pet/v1/tts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ text }),
  })
  return { status: res.status, body: await res.json().catch(() => null) }
}

const PAREN = /[（(][^（）()]*[）)]/
const results = []
const check = (name, ok, detail) => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`) }

// 实测句式（2026-12-21，真实会话里 13 处括号中有 2 处是这种「句末标点后补一个尾巴动作」）。
const REPLY = '你、你说什么呢！看片就看片，谁要跟你生小小鲸啊……（尾巴卷起来夹住自己）'
const ALL_ACTION = '（尾巴卷起来）（鼓腮帮子）'
const MIXED = '没有，那是系统自动加载的……你眼花了吧（尾巴僵直）。'
const STRIPPED = '没有，那是系统自动加载的……你眼花了吧。'

try {
  console.log(`上游 127.0.0.1:${upstreamPort}，插件 127.0.0.1:${pluginPort}，桌宠源码 ${PET_ROOT}`)

  // ① 真实桌宠切段：尾巴动作不再单独成段
  const sentences = await splitInPet(REPLY)
  console.log(`  「${REPLY}」\n  → 桌宠切段：${JSON.stringify(sentences)}`)
  check('切段：句末的尾巴动作不再单独成段', sentences.length === 2 && sentences.every((s) => !PAREN.test(s)), JSON.stringify(sentences))
  check('切段：说出口的话一句不少', sentences.join('') === '你、你说什么呢！看片就看片，谁要跟你生小小鲸啊…', `拼接=${sentences.join('')}`)

  // ② 每一段经真实 provider → 真实插件路由 → 上游：上游收到的就是剥完的段，不含括号动作
  for (const sentence of sentences) {
    const spoken = await speakInPet(sentence)
    if (spoken.outcome !== 'audio') check('出声：桌宠 provider 拿到音频', false, JSON.stringify(spoken))
  }
  check('出声：每段都经真实 provider + 真实路由拿到音频', upstream.texts.length === 2, `上游收到 ${upstream.texts.length} 段`)
  check('出声：上游收到的文本不含括号动作', JSON.stringify(upstream.texts) === JSON.stringify(sentences), JSON.stringify(upstream.texts))

  // ③ 整条回复都是动作：桌宠零段，上游零请求
  const none = await splitInPet(ALL_ACTION)
  console.log(`  「${ALL_ACTION}」→ 桌宠切段：${JSON.stringify(none)}`)
  check('整条都是动作：桌宠零段，不出声也不白跑合成', none.length === 0 && upstream.texts.length === 2, `段数=${none.length} 上游请求数=${upstream.texts.length}`)

  // ④ 调用方没在客户端剥、直送带动作的整句（带能力头）：插件服务端兜底，上游只收到说出口的话
  const direct = await speakInPet(MIXED)
  check('服务端兜底：带动作的整句 → 上游只收到说出口的话', direct.outcome === 'audio' && upstream.texts.at(-1) === STRIPPED, `outcome=${direct.outcome} 上游收到=${JSON.stringify(upstream.texts.at(-1))}`)
  check('能力头：桌宠真实请求带 x-pet-strips-actions', direct.header === 'x-pet-strips-actions', `header=${direct.header}`)

  // ⑤ 整句都是括号的请求：带能力头 → 422 回绝；不带头的旧桌宠 → 200 按原文（过渡口径）
  const before = upstream.texts.length
  const refused = await post('（尾巴僵直）', { 'x-pet-strips-actions': '1' })
  console.log(`  带能力头、整句括号 → HTTP ${refused.status} ${JSON.stringify(refused.body)}`)
  check('回绝：声明已剥括号的调用方送来整句括号 → 422 tts-nothing-to-speak，上游零请求', refused.status === 422 && refused.body?.error?.code === 'tts-nothing-to-speak' && upstream.texts.length === before, `status=${refused.status} code=${refused.body?.error?.code}`)
  const legacy = await post('（尾巴僵直）')
  console.log(`  不带头（旧桌宠 < 4.4.72）、整句括号 → HTTP ${legacy.status} cached=${legacy.body?.cached}`)
  check('过渡口径：旧桌宠送来整句括号 → 200 按原文合成（回错会让它退本地引擎念动作还报错）', legacy.status === 200 && upstream.texts.at(-1) === '（尾巴僵直）', `status=${legacy.status} 上游收到=${JSON.stringify(upstream.texts.at(-1))}`)

  // ⑥ 缓存共用：带动作的整句与剥完的净句是同一句话（这里换一句没合成过的，保证第一次真的问上游）
  const RAW2 = '哼……也不是不想啦（尾巴尖偷偷摆了一下），先说好。'
  const CLEAN2 = '哼……也不是不想啦，先说好。'
  const hits = upstream.texts.length
  const fromRaw = await post(RAW2, { 'x-pet-strips-actions': '1' })
  const fromClean = await post(CLEAN2, { 'x-pet-strips-actions': '1' })
  check('缓存共用：带动作的整句与剥完的净句同一个键，上游只合成一次', fromRaw.status === 200 && fromRaw.body?.cached === false && fromClean.body?.cached === true && fromClean.body?.key === fromRaw.body?.key && upstream.texts.length === hits + 1, `raw.cached=${fromRaw.body?.cached} clean.cached=${fromClean.body?.cached} key 相同=${fromClean.body?.key === fromRaw.body?.key}`)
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
console.log(failedChecks.length === 0 ? '\n全部约定成立。' : `\n有 ${failedChecks.length} 条不成立。`)
process.exit(failedChecks.length === 0 ? 0 : 1)
