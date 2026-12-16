#!/usr/bin/env node
/**
 * 发布到 npm 官方源，是 `npm publish` 的薄封装（参考 dsh-pet 的发布口径）。
 *
 * 本机全局 registry 常指向只读镜像，直接 `npm publish` 可能发错源或误报未登录；
 * 这里把 registry 显式钉到 registry.npmjs.org，并在 prepack 前先核对登录与版本占用。
 * 工作区有未提交的已跟踪改动时拒绝发布（prepack 打包的是当前工作区）。
 *
 * 用法：
 *   npm run release                 正式发布（触发 prepack：build + test）
 *   npm run release -- --dry-run    预演（照常 prepack，但不真正上传）
 *   npm run release -- --allow-dirty 跳过工作区检查
 */
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REGISTRY = 'https://registry.npmjs.org/'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const npmExec = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const useShell = process.platform === 'win32'

function fail(message) {
  console.error('[release] ' + message)
  process.exit(1)
}

function npmCapture(args) {
  return execFileSync(npmExec, [...args, '--registry', REGISTRY], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: useShell,
  }).trim()
}

const flags = new Set(process.argv.slice(2))
const dryRun = flags.has('--dry-run')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
if (pkg.private === true) fail('package.json 仍标记 private，不能发布')
if (!pkg.name || !pkg.version) fail('package.json 缺少 name 或 version')

let user
try {
  user = npmCapture(['whoami'])
} catch {
  fail(`未登录 ${REGISTRY}。执行 npm login --registry ${REGISTRY} 后重试`)
}
if (!user) fail(`未登录 ${REGISTRY}`)

let taken = ''
try {
  taken = npmCapture(['view', `${pkg.name}@${pkg.version}`, 'version'])
} catch {
  taken = ''
}
if (taken !== '') fail(`${pkg.name}@${pkg.version} 已发布，先递增 package.json 的 version`)

if (!flags.has('--allow-dirty')) {
  const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  if (dirty !== '') fail('工作区有未提交改动，先提交，或加 --allow-dirty 跳过：\n' + dirty)
}

console.log(`[release] user:     ${user}`)
console.log(`[release] package:  ${pkg.name}@${pkg.version}`)
console.log(`[release] registry: ${REGISTRY}`)
if (dryRun) console.log('[release] 模式:     --dry-run（不会真正上传）')

const args = ['publish', '--registry', REGISTRY, '--tag', 'latest']
if (dryRun) args.push('--dry-run')
const child = spawn(npmExec, args, { cwd: root, stdio: 'inherit', shell: useShell })
child.on('exit', (code) => process.exit(code ?? 0))
