/**
 * 通用工具：DSH_HOME 解析、JSON 原子读写（单写者约定下足够；升级 storageDomain
 * 待 §17 运行时 import 解析实证后另议）。纯 Node 内置，零 @deepseek-ai/* 运行时依赖
 * （mimo-pkg 教训：工作区插件解析不到宿主包）。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export function dshHome(): string {
  const env = process.env.DSH_HOME?.trim()
  return env && env.length > 0 ? env : join(homedir(), '.dsh')
}

/** pet-suite 数据目录：$DSH_HOME/pet-suite/（记忆/档/审计都在这里，按档分区见 store）。 */
export function dataDir(): string {
  return join(dshHome(), 'pet-suite')
}

/**
 * JSON 原子写：先写临时文件再 rename（Windows rename 覆盖已存在目标可用）。
 * 调用方负责串行化（store 持有内存态 + 单写者）。
 */
export function atomicWriteJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(value), 'utf8')
  try {
    renameSync(tmp, path)
  } catch (error) {
    // Windows 上极少数 fs 竞态下 rename 可能失败：退回直接写，尽量不丢数据
    try {
      writeFileSync(path, JSON.stringify(value), 'utf8')
    } finally {
      try {
        if (existsSync(tmp)) renameSync(tmp, `${path}.orphan-${Date.now()}`)
      } catch {
        /* 尽力而为 */
      }
    }
    throw error
  }
}

export function readJsonIfExists<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined
  return JSON.parse(readFileSync(path, 'utf8')) as T
}
