/**
 * store.ts 单测：出厂初始化 / 持久化往返 / mutate 事务回滚 / 审计截断 / 坏数据显式报错。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PetStore } from '../package/dist/store.js'

const T0 = Date.parse('2026-11-22T10:00:00+08:00')

function tmpStore() {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-test-'))
  return { dir, store: new PetStore(T0, dir) }
}

test('首启：无数据文件 → 空白出厂数据并落盘（D112 无预设）', () => {
  const { dir, store } = tmpStore()
  try {
    assert.ok(existsSync(join(dir, 'pet-data.json')))
    assert.deepEqual(store.get().slots, {})
    assert.deepEqual(store.get().cards, {})
    assert.deepEqual(store.get().bindings, {})
    assert.equal(store.get().audit.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('往返：mutate 落盘后重开读到同状态', () => {
  const { dir, store } = tmpStore()
  try {
    store.mutate((d) => {
      d.slots.work = {
        id: 'work',
        name: '工作模式',
        mainCardId: 'card-mingyue',
        capabilities: {
          stt: { enabled: true, cooldownSec: 0, dailyLimit: 0 },
          imagegen: { enabled: false, cooldownSec: 0, dailyLimit: 0 },
          videogen: { enabled: false, cooldownSec: 0, dailyLimit: 0 },
          tts: { enabled: true, cooldownSec: 0, dailyLimit: 0 },
        },
        createdAt: T0,
      }
      d.bindings['pet-ai'] = { slotId: 'work', cardId: 'card-mingyue' }
      return undefined
    })
    const reopened = new PetStore(T0, dir)
    assert.equal(reopened.get().bindings['pet-ai']?.slotId, 'work')
    assert.equal(reopened.get().slots.work?.capabilities.imagegen.enabled, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mutate 事务：回调抛错 → 内存回滚且不落盘', () => {
  const { dir, store } = tmpStore()
  try {
    const before = JSON.stringify(store.get())
    const beforeFile = readFileSync(join(dir, 'pet-data.json'), 'utf8')
    assert.throws(
      () =>
        store.mutate((d) => {
          d.bindings['pet-ai'] = { slotId: 'broken', cardId: 'x' }
          throw new Error('boom')
        }),
      /boom/,
    )
    assert.equal(JSON.stringify(store.get()), before)
    assert.equal(readFileSync(join(dir, 'pet-data.json'), 'utf8'), beforeFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('坏版本显式报错（不静默猜格式，红线 7）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-suite-test-'))
  try {
    writeFileSync(join(dir, 'pet-data.json'), JSON.stringify({ version: 99 }), 'utf8')
    assert.throws(() => new PetStore(T0, dir), /版本不支持/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('审计截断：最多保留 500 条', () => {
  const { dir, store } = tmpStore()
  try {
    for (let i = 0; i < 505; i++) {
      store.audit({ at: T0 + i, actor: 'test', entry: 'pet-ai', action: `a${i}`, result: 'ok' })
    }
    assert.equal(store.get().audit.length, 500)
    assert.equal(store.get().audit[0]?.action, 'a5')
    assert.equal(store.get().audit.at(-1)?.action, 'a504')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
