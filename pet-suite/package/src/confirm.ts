/**
 * 高危二次确认码（§9.3）：6 位数字码、60 秒 TTL、一次性取出。
 * M1.5 第二刀（D64）从 commands.ts 抽出为共享模块——命令与设置页 admin API
 * 共用同一码空间（action key 隔离：`slot.delete:<id>` / `card.delete:<id>` /
 * `memory.clear:<id>`），避免两套时效语义。内存态：宿主重启即失效（TTL 本就 60s）。
 */

const confirmCodes = new Map<string, { code: string; at: number }>()
const CONFIRM_TTL_MS = 60_000

/** 发码：同一 action 重复发 = 换新码（旧码被覆盖，防多码并存）。 */
export function issueConfirmCode(action: string): string {
  const code = String(Math.floor(100000 + Math.random() * 900000))
  confirmCodes.set(action, { code, at: Date.now() })
  return code
}

/** 验码并取出（一次性）；输入码不匹配 / 超时 / 无 pending = undefined。 */
export function takeConfirmCode(action: string, input: string | undefined): string | undefined {
  const entry = confirmCodes.get(action)
  if (!entry) return undefined
  confirmCodes.delete(action)
  if (Date.now() - entry.at > CONFIRM_TTL_MS) return undefined
  if (input !== undefined && input !== entry.code) return undefined
  return entry.code
}

/** 找到以某前缀开头、仍 pending 的 action（命令「确认 <码>」不带 id 时的反查）。 */
export function findPendingAction(prefix: string): string | undefined {
  for (const key of confirmCodes.keys()) {
    if (key.startsWith(prefix)) return key
  }
  return undefined
}
