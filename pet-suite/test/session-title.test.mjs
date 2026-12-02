/**
 * 会话标题单测（D80）：桌宠 AI 对话的会话名与 DSH 一致。
 *
 * - resolve 新建 → 规范标题 `鲸鱼娘｜<档名>｜<入口名>` 写进映射记录，DSH rename 收到同一串；
 * - 旧记录（D80 前，无 title）→ 回退规范标题并持久化；
 * - liveTitle 读 DSH 摘要投影（用户在 DSH 改名后桌宠同步）；缺投影 / 读失败 /
 *   宿主无 list → undefined（调用方回退规范标题，非致命）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PetStore } from '../package/dist/store.js'
import { SessionMap, sessionTitleFor } from '../package/dist/sessionmap.js'
import { sessionMapKey } from '../package/dist/model.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')
const CANONICAL = '鲸鱼娘｜default｜桌宠·对话'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-title-'))
  const store = new PetStore(T0, dir)
  const controller = {
    created: 0,
    renames: [],
    items: [],
    failList: false,
    async create() {
      this.created += 1
      return { sessionId: 'session-new-1' }
    },
    async rename(request) {
      this.renames.push(request)
      return { title: request.title }
    },
    async list() {
      if (this.failList) throw new Error('list unavailable')
      return { items: this.items }
    },
  }
  const map = new SessionMap(store, {
    sessionController: controller,
    workspacePath: () => '/tmp/whale-workspace',
    agentPreset: () => '',
    now: () => T0 + 1000,
  })
  return { dir, store, controller, map, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('resolve 新建：规范标题落映射记录，DSH rename 同一串', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  const r = await map.resolve('pet-ai')
  assert.equal(r.created, true)
  assert.equal(r.title, CANONICAL)
  assert.equal(r.title, sessionTitleFor('pet-ai', 'default'))
  assert.deepEqual(controller.renames, [{ sessionId: 'session-new-1', title: CANONICAL }])
  assert.equal(store.sessionRecord(sessionMapKey('pet-ai', 'default')).title, CANONICAL)
})

test('resolve 旧记录无 title：回退规范标题并写回记录', async (t) => {
  const { store, map, cleanup } = setup()
  t.after(cleanup)
  store.mutate((d) => {
    d.sessionMap[sessionMapKey('pet-ai', 'default')] = {
      sessionId: 'session-old-1',
      createdAt: T0,
      cardId: 'card-mingyue',
    }
  })
  const r = await map.resolve('pet-ai')
  assert.equal(r.sessionId, 'session-old-1')
  assert.equal(r.created, false)
  assert.equal(r.title, CANONICAL)
  assert.equal(store.sessionRecord(sessionMapKey('pet-ai', 'default')).title, CANONICAL)
})

test('resolve 已有记录保留已知标题（实时投影由 API 层按需读取）', async (t) => {
  const { store, map, cleanup } = setup()
  t.after(cleanup)
  store.mutate((d) => {
    d.sessionMap[sessionMapKey('pet-ai', 'default')] = {
      sessionId: 'session-old-2',
      createdAt: T0,
      cardId: 'card-mingyue',
      title: '用户改过的名字',
    }
  })
  const r = await map.resolve('pet-ai')
  assert.equal(r.title, '用户改过的名字')
  assert.equal(store.sessionRecord(sessionMapKey('pet-ai', 'default')).title, '用户改过的名字')
})

test('liveTitle 优先 DSH 实时投影（用户在 DSH 改名后同步）', async (t) => {
  const { controller, map, cleanup } = setup()
  t.after(cleanup)
  controller.items = [
    { sessionId: 'session-other', projections: { values: { title: '别的会话' } } },
    { sessionId: 'session-x', projections: { values: { title: '改过名的会话' } } },
  ]
  assert.equal(await map.liveTitle('session-x'), '改过名的会话')
})

test('liveTitle 缺投影 / 空白 / 非字符串 → undefined', async (t) => {
  const { controller, map, cleanup } = setup()
  t.after(cleanup)
  controller.items = [
    { sessionId: 'session-a' },
    { sessionId: 'session-b', projections: { values: { title: '   ' } } },
    { sessionId: 'session-c', projections: { values: { title: 42 } } },
  ]
  assert.equal(await map.liveTitle('session-a'), undefined)
  assert.equal(await map.liveTitle('session-b'), undefined)
  assert.equal(await map.liveTitle('session-c'), undefined)
})

test('liveTitle list 抛错 → undefined（回退规范标题，非致命）', async (t) => {
  const { controller, map, cleanup } = setup()
  t.after(cleanup)
  controller.failList = true
  assert.equal(await map.liveTitle('session-x'), undefined)
})

test('liveTitle 宿主无 list 服务 → undefined', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-title-'))
  const store = new PetStore(T0, dir)
  try {
    const map = new SessionMap(store, {
      sessionController: {
        async create() {
          return { sessionId: 'session-y' }
        },
        async rename() {
          return {}
        },
      },
      workspacePath: () => '/tmp/whale-workspace',
      agentPreset: () => '',
      now: () => T0,
    })
    assert.equal(await map.liveTitle('session-y'), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})