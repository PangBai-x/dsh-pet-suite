/**
 * 会话标题单测（D80）：桌宠 AI 对话的会话名与 DSH 一致。
 *
 * - resolve 新建 → 规范标题 `<入口名>`（D136 起无品牌前缀）写进映射记录，DSH rename 收到同一串；
 * - 旧记录（D80 前，无 title）→ 回退规范标题并持久化；
 * - liveTitle 读 DSH 摘要投影（用户在 DSH 改名后桌宠同步）；缺投影 / 读失败 /
 *   宿主无 list → undefined（调用方回退规范标题，非致命）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PetStore } from '../package/dist/store.js'
import { seededStore } from './fixtures.mjs'
import {
  SessionMap, findWorkspaceByPath, registerWorkspace, sameWorkspacePath, sessionTitleFor,
  slotWorkspacePath, sanitizeWorkspaceFolder,
} from '../package/dist/sessionmap.js'
import { sessionMapKey } from '../package/dist/model.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')
const CANONICAL = '桌宠·对话'
const LEGACY = '鲸鱼娘｜default｜桌宠·对话'
const PREFIXED = '鲸鱼娘｜桌宠·对话'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-title-'))
  const store = seededStore(T0, dir)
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
  const store = seededStore(T0, dir)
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
/* ── D109：按档分文件夹 + 标题不带档名 ────────────────────────────────────── */

test('D109：slotWorkspacePath 每档一个子目录（含中文/安全清洗/空根路径）', () => {
  assert.equal(slotWorkspacePath('C:/Users/me/whale-workspace', { name: '工作' }), 'C:/Users/me/whale-workspace/工作')
  assert.equal(slotWorkspacePath('/tmp/whale/', { name: 'default', workspaceFolder: 'live-room' }), '/tmp/whale/live-room')
  assert.equal(slotWorkspacePath('/tmp/whale', { name: '../evil', workspaceFolder: '..\\evil' }), '/tmp/whale/_evil', '路径分隔符+前导点被清洗，不能穿越')
  assert.equal(slotWorkspacePath('/tmp/whale', { name: '', workspaceFolder: 'a/b' }), '/tmp/whale/a_b', '单级目录，分隔符改下划线')
  assert.equal(slotWorkspacePath('  ', { name: '工作' }), '', '根路径空 → 交给 createSession 显式报错')
  assert.equal(sanitizeWorkspaceFolder('  ..工作  '), '工作')
})

test('D109：新建会话落在档文件夹，标题只写功能名', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  store.mutate((d) => { d.slots.default.workspaceFolder = 'default-room' })
  // 捕获 create 请求（setup 的 controller.create 不记参数，这里直接包一层）
  const created = []
  const originalCreate = controller.create.bind(controller)
  controller.create = (req) => { created.push(req); return originalCreate(req) }
  const r = await map.resolve('pet-screen')
  assert.equal(r.title, '桌宠·看看屏幕', '标题只有功能名（档与品牌前缀都不带）')
  assert.equal(created.length, 1)
  assert.deepEqual(created[0], { cwd: '/tmp/whale-workspace/default-room' })
})

/* ── D117：档文件夹不存在 → 建目录后重试（活宿主实测发现的回归） ───────────── */

/** 复刻活宿主 DSH 的行为：只肯在**已存在**的目录上建 workspace。 */
function dshLikeWorkspace() {
  const calls = []
  return {
    calls,
    controller: {
      create: async ({ path }) => {
        calls.push(path)
        if (!existsSync(path)) throw new Error(`cannot create a Workspace at "${path}": ENOENT: no such file or directory`)
        return { workspace: { workspaceId: `ws-${path.length}` } }
      },
    },
  }
}

test('D117：新建档的会话文件夹磁盘上还没有 → 建目录后重试，会话创建成功（此前桌宠/QQ/直播全部建不了会话）', async (t) => {
  const { dir, store, cleanup } = setup()
  t.after(cleanup)
  const root = mkdtempSync(join(tmpdir(), 'pet-suite-d117-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const ws = dshLikeWorkspace()
  const map = new SessionMap(store, {
    sessionController: { create: async () => ({ sessionId: 'session-d117' }), rename: async () => ({}) },
    workspaceController: ws.controller,
    workspacePath: () => root,
    agentPreset: () => '',
    now: () => T0,
  })
  store.mutate((d) => { d.slots.default.workspaceFolder = '你好' })
  // slotWorkspacePath 用正斜杠拼子目录（根路径保留系统分隔符）
  const cwd = `${root}/你好`
  assert.equal(existsSync(cwd), false, '前提：档文件夹还不存在')
  const r = await map.resolve('pet-ai')
  assert.equal(r.created, true)
  assert.equal(existsSync(cwd), true, '档文件夹已建出来')
  assert.deepEqual(ws.calls, [cwd, cwd], '第一次被 DSH 拒绝 → 建目录 → 重试一次')
})

test('D117：registerWorkspace——目录已存在仍失败 / 重试仍失败 / 无 workspace 服务，都不吞不静默', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pet-suite-d117b-'))
  try {
    const existing = join(root, 'exists')
    mkdirSync(existing)
    const deep = join(root, 'missing', 'deep')
    assert.equal(await registerWorkspace(undefined, existing), undefined, '宿主没有 workspace 服务 = 交给 cwd 直建')
    assert.equal(existsSync(join(root, 'missing')), false, '没有 workspace 服务时不建目录')
    // 目录已存在：失败原样抛出，不多试
    let n = 0
    await assert.rejects(
      registerWorkspace({ create: async () => { n += 1; throw new Error('boom') } }, existing),
      /boom/,
    )
    assert.equal(n, 1)
    // 目录不存在：建目录后重试；重试还失败 = 失败原样抛出（红线 7）
    let m = 0
    await assert.rejects(
      registerWorkspace({ create: async () => { m += 1; throw new Error('EACCES') } }, deep),
      /EACCES/,
    )
    assert.equal(m, 2)
    assert.equal(existsSync(deep), true, '目录确实建了（失败来自 DSH，不是目录）')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('D109：旧规范标题自动迁移；用户手改的标题保留', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  store.mutate((d) => {
    d.sessionMap[sessionMapKey('pet-ai', 'default')] = {
      sessionId: 'old-1', createdAt: T0, cardId: 'card-mingyue', title: LEGACY,
    }
    d.sessionMap[sessionMapKey('pet-files', 'default')] = {
      sessionId: 'old-2', createdAt: T0, cardId: 'card-mingyue', title: '我自己的名字',
    }
  })
  assert.equal((await map.resolve('pet-ai')).title, CANONICAL)
  assert.equal(store.sessionRecord(sessionMapKey('pet-ai', 'default')).title, CANONICAL)
  assert.ok(controller.renames.some((r) => r.sessionId === 'old-1' && r.title === CANONICAL), '旧标题在 DSH 同步改名')
  assert.equal((await map.resolve('pet-files')).title, '我自己的名字')
  assert.ok(!controller.renames.some((r) => r.sessionId === 'old-2'), '用户改名不覆盖')
})

test('D108：SessionMap 选模型走最小上下文门槛（档绑定不足 → 链首）', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-policy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = seededStore(T0, dir)
  const selected = []
  store.mutate((d) => {
    d.slots.default.chatModel = { provider: 'supplier1', model: 'small' }
  })
  const map = new SessionMap(store, {
    sessionController: {
      async create() { return { sessionId: 'sess-policy' } },
      async rename() { return {} },
      async selectModel(req) { selected.push(req) },
    },
    workspacePath: () => '/tmp/whale-workspace',
    agentPreset: () => '',
    modelDefault: () => ({ provider: 'supplier2', model: 'big' }),
    modelPolicy: {
      eligible: async (candidates) => candidates.find((c) => c.provider === 'supplier2'),
    },
    now: () => T0,
  })
  await map.resolve('pet-ai')
  assert.deepEqual(selected, [{ sessionId: 'sess-policy', provider: 'supplier2', model: 'big' }])
})

test('D136：上一版「鲸鱼娘｜功能名」标题自动去掉前缀；用户手改名保留', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  store.mutate((d) => {
    d.sessionMap[sessionMapKey('pet-ai', 'default')] = {
      sessionId: 'prefixed-1', createdAt: T0, cardId: 'card-mingyue', title: PREFIXED,
    }
    d.sessionMap[sessionMapKey('pet-files', 'default')] = {
      sessionId: 'custom-1', createdAt: T0, cardId: 'card-mingyue', title: '我的文件解读',
    }
  })
  assert.equal((await map.resolve('pet-ai')).title, CANONICAL)
  assert.ok(controller.renames.some((r) => r.sessionId === 'prefixed-1' && r.title === CANONICAL), 'DSH 同步去掉前缀')
  assert.equal((await map.resolve('pet-files')).title, '我的文件解读', '手改标题不动')
  assert.ok(!controller.renames.some((r) => r.sessionId === 'custom-1'), '手改标题不触发 rename')
})

test('D111：旧标题中段是档 id（档名≠档 id）也能迁移成短标题', async (t) => {
  const { store, controller, map, cleanup } = setup()
  t.after(cleanup)
  // 真实数据：档名="桌宠"、档 id="default"，旧标题里写的是 default
  store.mutate((d) => {
    d.slots.default.name = '桌宠'
    d.sessionMap[sessionMapKey('pet-ai', 'default')] = {
      sessionId: 'legacy-by-id', createdAt: T0, cardId: 'card-mingyue', title: '鲸鱼娘｜default｜桌宠·对话',
    }
  })
  const r = await map.resolve('pet-ai')
  assert.equal(r.title, CANONICAL, '短标题生效')
  assert.ok(controller.renames.some((x) => x.sessionId === 'legacy-by-id' && x.title === CANONICAL), 'DSH 同步改名')
})


/* ── D127：删档注销 DSH 工作区登记——按目录找登记 ────────────────────────── */

test('D127：sameWorkspacePath 只归一分隔符与尾斜杠；大小写按平台', () => {
  assert.equal(sameWorkspacePath('C:/w/pet', 'C:/w/pet/'), true)
  assert.equal(sameWorkspacePath('C:\\w\\pet', 'C:/w/pet'), true)
  assert.equal(sameWorkspacePath('/tmp/w/pet/', '/tmp/w/pet'), true)
  assert.equal(sameWorkspacePath('', ''), true)
  assert.equal(sameWorkspacePath('C:/w/pet', 'C:/w/other'), false)
  if (process.platform === 'win32') {
    assert.equal(sameWorkspacePath('C:/W/Pet', 'c:/w/pet'), true, 'Windows 路径大小写不敏感')
  }
})

test('D127：findWorkspaceByPath 先走 resolveByPath，抛错（目录已删）退回 list（0.4 环境主目录）比较', async () => {
  const byPath = { id: 'ws-1', sessionIds: ['s-a'] }
  const resolving = {
    resolveByPath: async (path) => (path === 'C:/w/pet' ? byPath : undefined),
    list: () => [{ id: 'ws-stale', defaultEnvironmentId: 'env-1' }],
    environments: { mainDirectory: (id) => (id === 'env-1' ? 'C:/w/pet' : '') },
  }
  assert.deepEqual(await findWorkspaceByPath(resolving, 'C:/w/pet'), byPath, '命中 resolveByPath 就不读 list')
  assert.equal(await findWorkspaceByPath(resolving, 'C:/w/none'), undefined, '两边都没有 = undefined')
  // 目录被手删：realpath 抛 ENOENT → 回退 list（登记仍可能留着，正是要清的那种残留）
  const throwing = {
    resolveByPath: async () => { throw new Error('ENOENT') },
    list: () => [{ id: 'ws-2', defaultEnvironmentId: 'env-2' }],
    environments: { mainDirectory: (id) => (id === 'env-2' ? 'C:\\w\\pet\\' : '') },
  }
  const found = await findWorkspaceByPath(throwing, 'C:/w/pet')
  assert.equal(found?.id, 'ws-2', '退回 list 后按归一化路径命中')
  // 只有 list（老宿主 / 只给了只读面）
  const listing = {
    list: () => [{ id: 'ws-3', defaultEnvironmentId: 'env-3' }],
    environments: { mainDirectory: (id) => (id === 'env-3' ? 'C:/w/pet' : '') },
  }
  assert.equal((await findWorkspaceByPath(listing, 'C:/w/pet'))?.id, 'ws-3')
  assert.equal(await findWorkspaceByPath(undefined, 'C:/w/pet'), undefined, '服务缺席 = undefined')
  assert.equal(await findWorkspaceByPath(listing, ''), undefined, 'cwd 为空 = undefined')
})
