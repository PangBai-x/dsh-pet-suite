/**
 * dsh-pet-suite commands.ts 纯函数单测：/pet 中文子命令路由。
 * 平台事实：dsh-commands 只收小写 ASCII 命令名，中文 UX 落在 /pet 子命令（设计稿 §9.3 修订）。
 * 运行：node --test pet-suite/test/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { routePetInput, entryOfSessionFromStore } from '../package/dist/commands.js'

test('routePetInput: 中文子命令 → kind + 余参', () => {
  assert.deepEqual(routePetInput('角色 溟月'), { kind: 'role', rest: '溟月' })
  assert.deepEqual(routePetInput('档位'), { kind: 'slot', rest: '' })
  assert.deepEqual(routePetInput('  记忆 清空  '), { kind: 'memory', rest: '清空' })
  assert.deepEqual(routePetInput('状态'), { kind: 'status', rest: '' })
})

test('routePetInput: ASCII 同义词与大小写折叠', () => {
  assert.deepEqual(routePetInput('role 溟月'), { kind: 'role', rest: '溟月' })
  assert.deepEqual(routePetInput('SLOT 工作模式'), { kind: 'slot', rest: '工作模式' })
  assert.deepEqual(routePetInput('Status'), { kind: 'status', rest: '' })
})

test('routePetInput: 档名带空格/中英文混合整体保留', () => {
  assert.deepEqual(routePetInput('档位 临时 工作模式 v2'), { kind: 'slot', rest: '临时 工作模式 v2' })
})

test('routePetInput: 空 / 未知首词 → undefined', () => {
  assert.equal(routePetInput(''), undefined)
  assert.equal(routePetInput('   '), undefined)
  assert.equal(routePetInput('帮我写首诗'), undefined)
})

test('entryOfSessionFromStore: sessionMap 反查入口', () => {
  const store = {
    get: () => ({
      sessionMap: {
        'pet-ai|slot-default': { sessionId: 's-1', createdAt: 't', cardId: 'c-1' },
        'qq-group:123|slot-work': { sessionId: 's-2', createdAt: 't', cardId: 'c-2' },
      },
    }),
  }
  assert.equal(entryOfSessionFromStore('s-1', store), 'pet-ai')
  assert.equal(entryOfSessionFromStore('s-2', store), 'qq-group:123')
  assert.equal(entryOfSessionFromStore('s-x', store), undefined)
})
