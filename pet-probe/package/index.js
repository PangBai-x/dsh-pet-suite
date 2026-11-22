/**
 * dsh-pet-probe —— M0 只读探针（鲸鱼娘 × DSH 多通道，DEVELOPMENT.md §8）。
 *
 * 目标（设计稿 §17 第 1、3 条 + D14 跨机验收）：
 *   1. 坐实「插件能在 ctx.webServer 注册自定义路由」——单一 prefix 路由 /pet/v1，
 *      handler 内自分发（dsh-duet 同款写法，0.2.2-rc.5 实证可用）。
 *   2. 坐实「插件能读到会话历史」——ctx.sessionQuery（dsh-base 内含
 *      session-query-sqlite）：listSessions / readSurface / readTitleSnapshots。
 *
 * 端点（§6 摘要的只读子集；client_id 仅回显不校验，一次性 token 留给 M1 core）：
 *   GET /pet/v1/health                     存活 + 能力自述（非敏感，不做认证）
 *   GET /pet/v1/sessions?limit=            真实会话列表（新→旧）
 *   GET /pet/v1/sessions/{id}/messages?before=&limit=   历史分页（倒序游标）
 *   GET /pet/v1/debug/services             M3.1 附件服务面枚举（只读反射）
 *   POST /pet/v1/debug/attach-explore      M3.1 最小上传实验（allowUploadProbe 门控，
 *                                          仅 fileUploads/attachments；结论落档后关闭）
 *
 * 只读纪律：不写 profile 其它行、不写任何存储；除 health 外逐请求
 * ctx.connection.requestRejection(req)（authMode=connection，默认）。
 * 一切失败显式报错（{ok:false,error:{code,message}}），绝不静默（红线 7）。
 */

import { readFileSync } from 'node:fs'
import {
  DEBUG_ROUTE,
  DEFAULT_PAGE_LIMIT,
  PKG_NAME,
  ROUTE,
  matchMessagesPath,
  normalizeConfig,
  paginateMessages,
  parsePath,
} from './shared.js'

/** apply() 时的宿主 ctx（handler 闭包取用）。 */
let hostCtx = null
let pkgVersion = '0.0.0'

const QUERY_TIMEOUT_MS = 15_000

try {
  pkgVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version ?? pkgVersion
} catch {
  /* 版本号读取失败不阻断装载；health 里回退占位 */
}

/** 长调用统一带超时（性能纪律 3：外部调用必须带超时，防线程钉死）。 */
function withTimeout(promise, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${PKG_NAME}: ${label} 超时（${QUERY_TIMEOUT_MS}ms）`)), QUERY_TIMEOUT_MS)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function log(level, message) {
  const logger = hostCtx?.logger
  if (logger && typeof logger[level] === 'function') logger[level](`[${PKG_NAME}] ${message}`)
  else console[level === 'error' ? 'error' : 'log'](`[${PKG_NAME}] ${message}`)
}

function sendJson(res, status, body, extraHeaders) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(res.req?.method === 'HEAD' ? undefined : payload)
}

function sendError(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } })
}

/** sessionQuery 错误 → HTTP 状态码（错误码词汇表见 DSH docs subsystems/session-query）。 */
function statusForQueryError(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (code === 'SESSION_QUERY_SESSION_NOT_FOUND' || code === 'SESSION_QUERY_EVENT_NOT_FOUND') return 404
  if (code === 'SESSION_QUERY_ABORTED') return 504
  if (code.startsWith('SESSION_QUERY_INVALID')) return 400
  return 500
}

function errorCodeOf(error) {
  if (typeof error?.code === 'string' && error.code) return error.code
  return 'PROBE_INTERNAL_ERROR'
}

/** client_id 纪律（§6）：M0 只回显不校验，最终校验归 M1 core。 */
function echoClientId(query) {
  const clientId = query?.get('client_id')
  return clientId ? { 'x-pet-client-id': clientId } : {}
}

/** GET /pet/v1/health —— 存活 + 能力自述。非敏感信息，不做认证（跨机连通性探测用）。 */
function handleHealth(res, cfg) {
  sendJson(res, 200, {
    ok: true,
    plugin: PKG_NAME,
    version: pkgVersion,
    coreReady: false,
    rows: [],
    auth: { mode: cfg.authMode },
    services: {
      webServer: true,
      connection: hostCtx?.connection != null,
      sessionQuery: typeof hostCtx?.sessionQuery?.listSessions === 'function',
    },
    node: process.version,
    endpoints: [`${ROUTE}/health`, `${ROUTE}/sessions`, `${ROUTE}/sessions/{id}/messages`],
    time: Date.now(),
  })
}

/** GET /pet/v1/sessions —— 真实会话列表（新→旧），带标题折叠。 */
async function handleSessions(res, query, cfg) {
  const sq = hostCtx.sessionQuery
  const limit = queryLimit(query, cfg) ?? DEFAULT_PAGE_LIMIT
  const records = await withTimeout(sq.listSessions(), 'listSessions')
  const page = (Array.isArray(records) ? records : []).slice(0, limit)
  const ids = page.map((r) => r?.header?.id).filter((id) => typeof id === 'string' && id)
  let titleMap = new Map()
  if (ids.length > 0 && typeof sq.readTitleSnapshots === 'function') {
    const results = await withTimeout(sq.readTitleSnapshots(ids), 'readTitleSnapshots')
    titleMap = new Map(
      (Array.isArray(results) ? results : [])
        .filter((r) => r?.status === 'fulfilled' && typeof r.value?.title?.title === 'string')
        .map((r) => [r.sessionId, r.value.title]),
    )
  }
  const sessions = page.map((record) => {
    const header = record?.header ?? {}
    const id = header.id
    const title = titleMap.get(id)
    return {
      id,
      title: typeof title?.title === 'string' ? title.title : null,
      titleSource: typeof title?.source === 'string' ? title.source : null,
      titleUpdatedAt: typeof title?.updatedAt === 'number' ? title.updatedAt : null,
      cwd: typeof header.cwd === 'string' ? header.cwd : null,
      createdAt: typeof header.createdAt === 'number' ? header.createdAt : null,
      live: record?.live === true,
      persisted: record?.persisted === true,
      formatStatus: typeof record?.formatStatus === 'string' ? record.formatStatus : null,
    }
  })
  sendJson(res, 200, { ok: true, count: sessions.length, total: Array.isArray(records) ? records.length : 0, sessions }, echoClientId(query))
}

/** GET /pet/v1/sessions/{id}/messages —— 当前 model surface 的消息页（倒序游标）。 */
async function handleMessages(res, sessionId, query, cfg) {
  const sq = hostCtx.sessionQuery
  // M0 诊断臂：?raw=1 走 readSession（完整原始日志），用于核对 readSurface 投影差异。
  if (query.get('raw') === '1' && typeof sq.readSession === 'function') {
    const log = await withTimeout(sq.readSession(sessionId), 'readSession')
    return sendJson(res, 200, {
      ok: true,
      raw: true,
      header: { id: log?.session?.id, cwd: log?.session?.cwd, createdAt: log?.session?.createdAt, inheritedEventCount: log?.inheritedEventCount },
      events: (log?.events ?? []).map((e) => ({
        seq: e.seq, time: e.time, type: e.type, ignorable: e.ignorable === true,
        surfaceOp: e.surfaceOp === undefined ? null : e.surfaceOp,
        preview: JSON.stringify(e.data).slice(0, 200),
      })),
    }, echoClientId(query))
  }
  const snapshot = await withTimeout(sq.readSurface(sessionId), 'readSurface')
  const beforeRaw = query.get('before')
  let before
  if (beforeRaw != null && beforeRaw !== '') {
    before = Number(beforeRaw)
    if (!Number.isSafeInteger(before) || before < 0) {
      return sendError(res, 400, 'invalid-before', `before 必须是非负整数 seq，收到 ${JSON.stringify(beforeRaw)}`)
    }
  }
  const paged = paginateMessages(snapshot?.events, { before, limit: queryLimit(query, cfg) }, cfg)
  const header = snapshot?.session ?? {}
  sendJson(res, 200, {
    ok: true,
    session: {
      id: sessionId,
      title: null,
      cwd: typeof header.cwd === 'string' ? header.cwd : null,
      createdAt: typeof header.createdAt === 'number' ? header.createdAt : null,
    },
    capturedThroughSeq: snapshot?.capturedThroughSeq ?? null,
    ...paged,
  }, echoClientId(query))
}

/** limit 查询参数：缺省 undefined（上层取默认），非法数值按缺省宽松处理，上限 cfg.pageLimit。 */
function queryLimit(query, cfg) {
  const raw = query?.get('limit')
  if (raw == null || raw === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return undefined
  return Math.min(Math.floor(n), cfg.pageLimit)
}

// ── M3.1 附件平台探针（临时） ─────────────────────────────────────────────────
// 目的：坐实 ctx.fileUploads / ctx.attachments 的方法面与最小写入通路
// （设计稿 §18 待验证：「附件 API 表面未确认 → 先做最小上传实验，再定协议」）。
// 结论落 DEVELOPMENT.md 平台事实 + 设计稿 §5 后，POST 通道即行删除或关闭。

/** 待枚举的候选服务名（capability-seams.zh.md 服务表 + session/attachment 读侧）。
 *  sessionController 仅在 allowUploadProbe spike 期间加入：端到端实验需要
 *  prompt 带 {type:'image', attachment} 块；结论落档后收窄回两个附件服务。 */
const ATTACH_SERVICE_NAMES = ['fileUploads', 'attachments', 'sessionController']

/** 宽容读取一个宿主服务（缺失/未就绪 = {present:false}，绝不 throw 阻断枚举）。 */
function tryGetService(ctx, name) {
  try {
    const svc = ctx.get(name)
    return svc == null ? null : svc
  } catch {
    return null
  }
}

/** 服务面描述：方法名 + 形参个数 + 源码片段（压缩包内仍有参数解构可读）。 */
function describeService(ctx, name) {
  const svc = tryGetService(ctx, name)
  if (!svc) return { name, present: false }
  const proto = Object.getPrototypeOf(svc)
  const names = new Set([
    ...Object.getOwnPropertyNames(svc),
    ...(proto ? Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor') : []),
  ])
  const methods = []
  const fields = []
  for (const key of names) {
    const value = svc[key]
    if (typeof value === 'function') {
      methods.push({ name: key, arity: value.length, src: String(value).slice(0, 400) })
    } else if (key !== 'constructor') {
      fields.push(key)
    }
  }
  return { name, present: true, methods, fields }
}

/** GET /pet/v1/debug/services —— 附件相关宿主服务面枚举（纯只读：只 get + 反射）。 */
function handleDebugServices(res) {
  const described = ATTACH_SERVICE_NAMES.map((name) => describeService(hostCtx, name))
  return sendJson(res, 200, {
    ok: true,
    probe: 'M3.1 attachment surface (read-only introspection)',
    services: described,
    time: Date.now(),
  })
}

/** args 里的 {"$base64": "..."} 还原成 Buffer；其余原样（深度遍历一层对象/数组）。 */
function reviveBase64Args(value) {
  if (Array.isArray(value)) return value.map(reviveBase64Args)
  if (value && typeof value === 'object') {
    if (typeof value.$base64 === 'string') return Buffer.from(value.$base64, 'base64')
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = reviveBase64Args(v)
    return out
  }
  return value
}

/** 结果安全 JSON 化：Buffer → {type,length,head}；函数 → [Function name]；深度截断。 */
function safeJsonify(value, depth = 0) {
  if (value == null || typeof value !== 'object') {
    return typeof value === 'bigint' ? String(value) : value
  }
  if (Buffer.isBuffer(value)) {
    return { type: 'Buffer', length: value.length, head: value.subarray(0, 64).toString('base64') }
  }
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`
  if (depth >= 6) return '[depth-limit]'
  if (Array.isArray(value)) return value.map((item) => safeJsonify(item, depth + 1))
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = safeJsonify(v, depth + 1)
  return out
}

/**
 * POST /pet/v1/debug/attach-explore —— 最小写入实验（allowUploadProbe 门控）。
 * body: {service: 'fileUploads'|'attachments', method: string, args: any[]}
 * 仅限上面两个服务名；args 支持 {"$base64"} 还原 Buffer；形参个数比 args 多 1
 * 且第二个形参约定为 signal 的 @Remote 形状时自动补 AbortSignal.timeout(15s)。
 */
async function handleAttachExplore(req, res, cfg) {
  let body
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    return sendError(res, 400, 'bad-request', `invalid JSON body: ${error?.message ?? error}`)
  }
  const service = body?.service
  const method = body?.method
  if (!ATTACH_SERVICE_NAMES.includes(service)) {
    return sendError(res, 400, 'service-not-allowed', `service must be one of ${ATTACH_SERVICE_NAMES.join('/')}`)
  }
  if (typeof method !== 'string' || !method) {
    return sendError(res, 400, 'bad-request', 'method required')
  }
  const svc = tryGetService(hostCtx, service)
  if (!svc) return sendError(res, 503, 'service-absent', `host service ${service} is not present`)
  const fn = svc[method]
  if (typeof fn !== 'function') {
    return sendError(res, 404, 'method-absent', `no method ${method} on ${service}`)
  }
  const args = reviveBase64Args(Array.isArray(body.args) ? body.args : [])
  // @Remote(request, signal) 形状启发：arity 比 args 多 1 时补超时 signal
  if (fn.length === args.length + 1) args.push(AbortSignal.timeout(QUERY_TIMEOUT_MS))
  log('info', `attach-explore: ${service}.${method}(${args.map((a) => typeof a).join(',')})`)
  try {
    const result = await fn.apply(svc, args)
    return sendJson(res, 200, { ok: true, service, method, result: safeJsonify(result) })
  } catch (error) {
    return sendJson(res, 200, {
      ok: false,
      service,
      method,
      error: {
        name: error?.name ?? 'Error',
        code: typeof error?.code === 'string' ? error.code : null,
        message: String(error?.message ?? error),
        stack: String(error?.stack ?? '').split('\n').slice(0, 6),
      },
    })
  }
}

/** 逐请求分发。 */
async function dispatch(req, res, cfg) {
  const pathname = parsePath(req.url)
  if (pathname == null) return sendError(res, 400, 'bad-request', 'malformed URL')
  const normalized = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
  // 双前缀归一：/pet/v1/* → /*；/pet-probe/debug/* → /debug/*（保留 debug 段）
  const sub = normalized.startsWith(`${ROUTE}/`)
    ? normalized.slice(ROUTE.length)
    : normalized.startsWith(`${DEBUG_ROUTE}/`)
      ? normalized.slice(DEBUG_ROUTE.length - '/debug'.length)
      : null
  if (sub == null) return sendError(res, 404, 'not-found', `unknown probe path ${normalized}`)
  const query = new URL(req.url ?? '/', 'http://probe.internal').searchParams

  // M3.1 附件探针的 POST 通道：先于只读闸口单独判定（allowUploadProbe 默认 false）。
  if (req.method === 'POST' && sub === '/debug/attach-explore') {
    if (!cfg.allowUploadProbe) {
      return sendError(res, 403, 'upload-probe-disabled', 'config.allowUploadProbe=false；M3.1 最小上传实验未开启')
    }
    return handleAttachExplore(req, res, cfg)
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendError(res, 405, 'method-not-allowed', `${PKG_NAME} is read-only; ${req.method} rejected`)
  }

  // 认证门（health 除外）：connection 模式复用 Connection 的 Host/Origin 校验 +
  // 浏览器会话认证；open 模式不设门（仅限可信内网实测，启动时已告警）。
  if (sub !== '/health' && cfg.authMode === 'connection') {
    let rejection
    try {
      rejection = hostCtx.connection?.requestRejection?.(req)
    } catch (error) {
      return sendError(res, 500, 'fence-error', `requestRejection failed: ${error?.message ?? error}`)
    }
    if (rejection) {
      const status = typeof rejection === 'number' ? rejection : 403
      return sendError(res, status, 'unauthorized', 'DSH connection required (sign in via the tokenized startup URL)')
    }
  }

  if (sub === '/health') return handleHealth(res, cfg)
  if (sub === '/debug/services') return handleDebugServices(res)
  if (sub === '/sessions') return handleSessions(res, query, cfg)
  const sessionId = matchMessagesPath(sub, '')
  if (sessionId) return handleMessages(res, sessionId, query, cfg)
  return sendError(res, 404, 'not-found', `unknown probe path ${normalized}`)
}

export function apply(ctx, config) {
  hostCtx = ctx
  const cfg = normalizeConfig(config)
  if (cfg.authMode === 'open') {
    log('warn', 'authMode=open：/pet/v1 会话数据不做认证——仅限可信组网内实测，禁止暴露公网（D14 红线）')
  }

  ctx.effect(() => {
    const makeHandler = () => (req, res) => {
      dispatch(req, res, cfg).catch((error) => {
        log('error', `handler failed: ${error?.stack ?? error}`)
        if (!res.headersSent) sendError(res, statusForQueryError(error), errorCodeOf(error), String(error?.message ?? error))
        else res.destroy()
      })
    }
    const dispose = cfg.legacyRoute
      ? ctx.webServer.register({
          kind: 'prefix',
          path: ROUTE,
          handler: makeHandler(),
        })
      : null
    // M3.1 探针前缀：/pet/v1/* 与 pet-suite 的 prefix 双注册会互相遮蔽（webServer
    // 的 prefix 分发只有一个胜者；谁先装载谁赢，M3.1 两个方向都实测过）——debug
    // 端点固定挂独立前缀，与 pet-suite 共存时 legacyRoute=false 关掉旧面。
    const disposeDebug = ctx.webServer.register({
      kind: 'prefix',
      path: DEBUG_ROUTE,
      handler: makeHandler(),
    })
    log('info', `route registered: ${cfg.legacyRoute ? `${ROUTE}/* + ` : ''}${DEBUG_ROUTE}/* (authMode=${cfg.authMode}, version=${pkgVersion})`)
    return () => {
      dispose?.()
      disposeDebug()
    }
  }, `${PKG_NAME}: ${ROUTE} routes`)
}

export const name = PKG_NAME
export const inject = ['webServer', 'connection', 'sessionQuery']
export { DEBUG_ROUTE, ROUTE }
