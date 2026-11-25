/**
 * dsh-pet-suite pet row（桌宠服务端组件，D44）。可选组件，出厂 disabled。
 *
 * 职责边界（用户口径 2026-11-26）：**只做连接 / 配对 / 在线状态**。
 * - 不提供浏览器半（桌宠是独立程序）；
 * - **不闸门任何入口**：桌宠可用性只由「入口是否绑档」决定（D22/D24），
 *   组件开关只影响连接管理与状态面；
 * - 不拥有档/会话：档、绑定、会话全在 core store（记忆以档为主）。
 *
 * 路由经 core 的 `/pet/v1` 单前缀 handler 转发（平台事实 #39：同前缀多注册
 * 只有一个赢家），本行只把 PetSurface 注册进 coreregistry。
 */

import z from '@deepseek-ai/schemastery'
import { getPetCore, getPetSurface, setPetSurface, type PetSurface } from './coreregistry.js'
import { PET_ENTRIES } from './model.js'
import type { HostContext } from './hostservices.js'

export const name = 'dsh-pet-suite-pet'
export const inject: string[] = []

export const Config = z.object({
  /** 桌宠专用连接令牌；空 = 回退 core 的 localToken（D14 每客户端 token 的第一步）。 */
  clientToken: z.string().default('').volatile(),
  /** 在线判定 TTL（秒）：超过即视为离线；0 = 不做过期过滤。 */
  presenceTtlSec: z.number().default(60).volatile(),
})

interface PetConfig {
  clientToken: string
  presenceTtlSec: number
}

/** volatile 字段是 `{ get() }` 引用；普通配置是原值（与 config.ts 同口径）。 */
function readOf<T>(input: unknown): T | undefined {
  if (input !== null && typeof input === 'object' && typeof (input as { get?: unknown }).get === 'function') {
    return (input as { get: () => T }).get()
  }
  return input as T | undefined
}

function readConfig(raw: unknown): PetConfig {
  const source = readOf<Record<string, unknown>>(raw) ?? {}
  const clientToken = readOf<unknown>(source.clientToken)
  const presenceTtlSec = readOf<unknown>(source.presenceTtlSec)
  return {
    clientToken: typeof clientToken === 'string' ? clientToken : '',
    presenceTtlSec: typeof presenceTtlSec === 'number' && Number.isFinite(presenceTtlSec) ? presenceTtlSec : 60,
  }
}

export function apply(ctx: HostContext, rawConfig: unknown): void {
  const core = getPetCore()
  if (!core) {
    ctx.logger?.warn?.('[pet-suite:pet] core row 未装载 —— 本行拒绝挂载（缺 core 硬依赖，D8）')
    throw new Error('dsh-pet-suite-pet: core row 未装载（缺 petCore）')
  }

  let cfg = readConfig(rawConfig)
  ctx.on('loader/volatile-update', () => {
    cfg = readConfig(rawConfig)
  })

  const surface: PetSurface = {
    token: () => cfg.clientToken,
    connection: () => {
      const coreToken = core.config().localToken
      const petToken = cfg.clientToken
      return {
        entries: PET_ENTRIES,
        tokenConfigured: Boolean(petToken || coreToken),
        tokenSource: petToken ? 'pet' : coreToken ? 'core' : 'none',
      }
    },
    status: () => ({
      ttlSec: cfg.presenceTtlSec,
      clients: core.clients(cfg.presenceTtlSec),
    }),
  }
  setPetSurface(surface)
  ctx.effect(() => () => {
    if (getPetSurface() === surface) setPetSurface(undefined)
  }, 'dsh-pet-suite-pet: surface')

  ctx.logger?.info?.('[pet-suite:pet] 桌宠服务端组件就绪（连接/配对/在线状态；不闸门入口）')
}
