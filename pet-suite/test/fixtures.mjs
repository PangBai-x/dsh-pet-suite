/**
 * 测试夹具（D112）：D112 起出厂数据全空，但大量存量行为用例仍以「旧出厂档
 * default + 冥月卡 + 五入口绑定」作为起点。这里在临时目录里显式写出**旧形状**
 * pet-data.json，再由 PetStore 正常读取——只服务测试，不进入运行时代码。
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { factoryCapabilities } from '../package/dist/model.js'
import { PetStore } from '../package/dist/store.js'

export function legacyFactoryData(now) {
  const card = {
    id: 'card-mingyue',
    name: '冥月',
    personaPrompt: '你是冥月，一只鲸鱼娘桌宠人格：温柔、机敏、偶尔调皮。',
    version: 1,
    createdAt: now,
    updatedAt: now,
  }
  const slot = {
    id: 'default',
    name: 'default',
    mainCardId: card.id,
    capabilities: factoryCapabilities(),
    createdAt: now,
    factory: true,
  }
  const bindings = {}
  for (const entry of ['pet-ai', 'pet-files', 'pet-shot', 'pet-screen', 'qq-private']) {
    bindings[entry] = { slotId: slot.id, cardId: card.id }
  }
  return {
    version: 1,
    slots: { default: slot },
    cards: { 'card-mingyue': card },
    bindings,
    sessionMap: {},
    frequency: {},
    knobs: {},
    distill: {},
    proactive: {},
    audit: [],
  }
}

/** 在临时目录落旧形状数据后打开 PetStore（测试专用）。 */
export function seededStore(now, dir) {
  writeFileSync(join(dir, 'pet-data.json'), JSON.stringify(legacyFactoryData(now)), 'utf8')
  return new PetStore(now, dir)
}
