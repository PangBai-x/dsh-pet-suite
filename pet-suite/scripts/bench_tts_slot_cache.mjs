/**
 * 语音合成缓存键跟实际出声的环（fork R24 追加）的性能实测——插件侧。
 *
 * 改动：合成从「只查链首的键、命中即返回」变成「逐环先查缓存、再合成」，并给刚失败的
 * 环加了一段冷却。本脚本量的是这条路上每一步的进程内开销（不出网：合成接缝注入假实现，
 * 缓存目录指向临时目录）：
 *
 *  A. 链首命中（最常见）：一次请求从进门到返回缓存音频
 *  B. 链首冷却中 + 第二环命中（链首挂了之后的常态）
 *  C. 链首未冷却、缓存未命中 + 第二环命中（多付一次 ENOENT）
 *  D. 单步：缓存键哈希、一次命中的读文件、一次未命中的读文件、冷却表查询
 *  E. 改前的参照：只算链首键 + 读一次（旧实现的全部工作量）
 *
 * 用法（仓库根目录）：
 *     node pet-suite/scripts/bench_tts_slot_cache.mjs
 *
 * 输出一段 JSON。
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import os from 'node:os'

import { createTtsService, ttsCacheKey, TTS_RING_RETRY_MS, planTtsRings } from '../package/dist/tts.js'

const MAIN = { id: 'openai-speech', channelId: 'main', baseUrl: 'https://a.example/v1', apiKey: 'sk-a', apiKeyEnv: '', model: 'tts-1', voice: 'v-main', speed: 1 }
const BACKUP = { id: 'openai-speech', channelId: 'backup', baseUrl: 'https://b.example/v1', apiKey: 'sk-b', apiKeyEnv: '', model: 'tts-1', voice: 'v-backup', speed: 1 }
const EDGE = { id: 'edge-tts', voice: 'zh-CN-YunxiNeural', speed: 1, pitch: 0 }
const CHAIN = [MAIN, BACKUP, EDGE]

const dir = mkdtempSync(join(tmpdir(), 'pet-suite-bench-tts-slot-'))
const prev = process.env.DSH_HOME
process.env.DSH_HOME = dir

function stats(samples) {
  const xs = [...samples].sort((a, b) => a - b)
  const pick = (q) => xs[Math.min(xs.length - 1, Math.max(0, Math.floor(xs.length * q) - 1))]
  const mean = xs.reduce((sum, value) => sum + value, 0) / xs.length
  return {
    n: xs.length,
    mean_us: Number((mean).toFixed(2)),
    p50_us: Number((xs[Math.floor(xs.length / 2)]).toFixed(2)),
    p99_us: Number((pick(0.99)).toFixed(2)),
    max_us: Number((xs[xs.length - 1]).toFixed(2)),
  }
}

function timed(fn, n) {
  const out = new Array(n)
  for (let i = 0; i < n; i += 1) {
    const t0 = process.hrtime.bigint()
    fn()
    out[i] = Number(process.hrtime.bigint() - t0) / 1e3
  }
  return stats(out)
}

async function timedAsync(fn, n) {
  const out = new Array(n)
  for (let i = 0; i < n; i += 1) {
    const t0 = process.hrtime.bigint()
    await fn()
    out[i] = Number(process.hrtime.bigint() - t0) / 1e3
  }
  return stats(out)
}

const audio = (label) => new Uint8Array(Buffer.concat([Buffer.from('ID3'), Buffer.from(label, 'utf8'), Buffer.alloc(24_000)]))
let now = 1_700_000_000_000
let synthCalls = 0

const service = createTtsService({
  cfg: () => ({ ttsChain: CHAIN, edgeTtsFallback: true }),
  now: () => now,
  // gate / commit 不给：这段量的是缓存判定，与档的闸门无关
}, async (ring, req) => {
  synthCalls += 1
  if (ring.channelId === 'main' && mainDown) throw new Error('main down')
  return audio(`${ring.voice}:${req.text}`)
})
let mainDown = false

const report = { env: { node: process.version, platform: `${os.platform()} ${os.release()}`, arch: os.arch(), ring_retry_ms: TTS_RING_RETRY_MS } }

try {
  // 预热缓存：「主环命中」那句由主环合过；「第二环命中」那句由链首失败落到备环合过。
  await service.synthesize({ text: '链首命中。' })
  mainDown = true
  await service.synthesize({ text: '备环命中。' })
  mainDown = false

  report.A_head_hit = await timedAsync(() => service.synthesize({ text: '链首命中。' }), 20_000)

  // 链首冷却中（刚失败过）+ 第二环命中
  mainDown = true
  await service.synthesize({ text: '触发一次链首失败。', slotId: undefined })
  const callsBefore = synthCalls
  report.B_head_cooling_second_hit = await timedAsync(() => service.synthesize({ text: '备环命中。' }), 20_000)
  report.B_head_cooling_second_hit.synth_calls = synthCalls - callsBefore

  // 链首未冷却（冷却到期）且键未命中 → 真去问链首（这里假实现让它成功一次，随后又回到 A 的形态）。
  // 为了量「多付一次 ENOENT」的纯查找开销，这里直接量两次 cached()：
  const order = planTtsRings(CHAIN.filter((r) => r.id !== 'edge-tts'), undefined, undefined, { enabled: true, ring: EDGE }).order
  const keys = order.map((ring) => ttsCacheKey(ring, { text: '备环命中。' }))
  const missKey = ttsCacheKey(MAIN, { text: '从没合过的一句话。' })
  report.C_two_lookups_first_miss_second_hit = timed(() => (service.cached(missKey), service.cached(keys[1])), 20_000)

  report.D_single_steps = {
    tts_cache_key_sha256: timed(() => ttsCacheKey(MAIN, { text: '链首命中。' }), 200_000),
    cached_hit_readfile_24kb: timed(() => service.cached(keys[0]), 200_000),
    cached_miss_enoent: timed(() => service.cached(missKey), 200_000),
    map_lookup_cooling_table: timed(() => {
      const m = new Map(); m.set('a', 1); m.get('a')
    }, 200_000),
  }
  report.D_single_steps.note = 'map_lookup 一栏含新建 Map 的成本，是上界'

  report.E_before_single_lookup_reference = timed(() => (ttsCacheKey(MAIN, { text: '链首命中。' }), service.cached(keys[0])), 200_000)

  // 冷却到期：只多问一次链首
  now += TTS_RING_RETRY_MS + 1
  const beforeRetry = synthCalls
  await service.synthesize({ text: '备环命中。' })
  report.cooling_expiry_retries_head_once = { synth_calls: synthCalls - beforeRetry }

  const cacheDir = join(dir, 'pet-suite', 'tts-cache')
  mkdirSync(cacheDir, { recursive: true })
  const files = readdirSync(cacheDir).filter((name) => name.endsWith('.mp3'))
  report.cache = { files: files.length, bytes: files.reduce((sum, name) => sum + statSync(join(cacheDir, name)).size, 0) }
  report.cooling_table_entries_bound = '≤ 合成链里的环数（每个环一条，与文本无关）'
} finally {
  if (prev === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = prev
  rmSync(dir, { recursive: true, force: true })
}

process.stdout.write(JSON.stringify(report, null, 2) + '\n')
