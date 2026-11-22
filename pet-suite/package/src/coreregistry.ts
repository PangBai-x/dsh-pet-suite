/**
 * 跨行服务注册表（同进程模块单例）：core row apply 时注册 petCore，
 * 子行（tts/qq/live）启动时读取 —— 缺失 = 缺 core（显式报错，D8）。
 * 升级为 cordis Service + inject 语义待 §17 宿主包运行时解析实证后另行迁移。
 */
import type { PetCoreService } from './core.js'

let current: PetCoreService | undefined

export function setPetCore(service: PetCoreService | undefined): void {
  current = service
}

export function getPetCore(): PetCoreService | undefined {
  return current
}
