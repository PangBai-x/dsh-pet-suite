/**
 * dsh-pet-suite live row（子路径行）：M 里程碑未到，此行为占位 —— 装载即显式
 * 说明未实现（红线 7：不静默）。设计稿 §3：live row 职责见对应里程碑
 * （tts=M4 / qq=M5 / live=M6），实现时替换本文件。
 */
import { getPetCore } from './coreregistry.js'
import type { HostContext } from './hostservices.js'

export const name = 'dsh-pet-suite-live'
export const inject: string[] = []

export function apply(ctx: HostContext): void {
  const core = getPetCore()
  if (!core) {
    ctx.logger?.warn?.('[pet-suite:live] core row 未装载 —— 本行拒绝挂载（缺 core 硬依赖，D8）')
    throw new Error('dsh-pet-suite-live: core row 未装载（缺 petCore）')
  }
  ctx.logger?.warn?.('[pet-suite:live] 组件尚未实现（M4/M5/M6 占位行）——已启用但保持惰性，不提供任何能力')
  return
}
