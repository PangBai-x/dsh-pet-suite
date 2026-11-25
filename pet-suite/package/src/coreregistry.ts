/**
 * 跨行服务注册表（同进程模块单例）：core row apply 时注册 petCore，
 * 子行（pet/tts/qq/live）启动时读取 —— 缺失 = 缺 core（显式报错，D8）。
 * 升级为 cordis Service + inject 语义待 §17 宿主包运行时解析实证后另行迁移。
 *
 * 另设 petSurface：桌宠服务端组件（pet row）注册连接/状态面，core 的 /pet/v1
 * 单前缀 handler 转发（平台事实 #39：同前缀多注册只有一个赢家，故不能各自注册）。
 */
import type { PetCoreService } from './core.js'

let current: PetCoreService | undefined

export function setPetCore(service: PetCoreService | undefined): void {
  current = service
}

export function getPetCore(): PetCoreService | undefined {
  return current
}

/** 桌宠服务端组件面（D44：连接/配对/在线状态；无浏览器半，不闸门入口）。 */
export interface PetSurface {
  /** 桌宠组件自己的连接令牌（空 = 回退 core localToken）。 */
  token(): string
  connection(): {
    /** 桌宠侧四条对话入口（D24：AI 对话/文件识别/截图/看屏）。 */
    entries: readonly string[]
    tokenConfigured: boolean
    tokenSource: 'pet' | 'core' | 'none'
  }
  status(): {
    ttlSec: number
    clients: Array<{ id: string; lastSeen: number; version?: string }>
  }
}

let surface: PetSurface | undefined

export function setPetSurface(next: PetSurface | undefined): void {
  surface = next
}

export function getPetSurface(): PetSurface | undefined {
  return surface
}
