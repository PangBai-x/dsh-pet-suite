/**
 * cordis Context 最小结构面：仅为 TS 编译提供类型，不引入运行时依赖。
 * 运行时由宿主提供 ctx（loader 注入），这里的类型与 cordis 公开形状一致。
 */

export interface Disposable {
  (): void
}

export interface Context {
  /** 宽容读取：服务不存在返回 undefined（未 inject 时属性访问会抛，get(name) 不抛）。 */
  get(name: string): unknown
  /** 注册 effect：返回的 disposer 在 fiber 卸载时自动执行（宿主强保证）。 */
  effect(fn: () => unknown, label?: string): Disposable
  on<T>(event: string, handler: (payload: T, next?: () => Promise<unknown>) => unknown, options?: { prepend?: boolean; global?: boolean }): Disposable
  logger?: {
    info(message: string, ...args: unknown[]): void
    warn(message: string, ...args: unknown[]): void
    error(message: string, ...args: unknown[]): void
    debug?(message: string, ...args: unknown[]): void
  }
}
