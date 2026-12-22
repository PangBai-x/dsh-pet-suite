// 诊断：在 pet-probe profile 的 node_modules 里试建 dir symlink / junction。
const fs = require('fs')
const path = require('path')
const os = require('os')

const nm = path.join(os.homedir(), '.dsh', 'profiles', 'pet-probe', 'node_modules')
const link = path.join(nm, 'dsh-pet-probe')
const target = 'F:\\code\\鲸鱼娘\\pet-probe\\package'

console.log('target exists:', fs.existsSync(path.join(target, 'index.js')))
fs.mkdirSync(nm, { recursive: true })

for (const kind of ['dir', 'junction']) {
  fs.rmSync(link, { force: true, recursive: true })
  try {
    fs.symlinkSync(target, link, kind)
    const ok = fs.existsSync(path.join(link, 'index.js'))
    console.log(`${kind}: created, resolvable=${ok}, readlink=${fs.readlinkSync(link)}`)
    if (ok) { fs.rmSync(link, { force: true, recursive: true }); break }
  } catch (e) {
    console.log(`${kind}: FAIL ${e.message}`)
  }
}
