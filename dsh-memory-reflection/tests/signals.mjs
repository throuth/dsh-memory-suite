/**
 * 单元自测：信号聚合与提示消费（2026-12-11 重置后）。
 * 运行：node tests/signals.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  appendShown,
  buildSignalHint,
  collectSignals,
  readShown,
  signalKey,
  snapshotMemory,
  wroteSinceSnapshot,
} from '../lib/signals.js'

const DAY = 24 * 60 * 60 * 1000
const now = Date.parse('2026-12-11T12:00:00.000Z')
const at = (daysAgo) => new Date(now - daysAgo * DAY).toISOString()

// ① 归一化：空白与句末标点不影响聚合
assert.equal(signalKey(' 以后 先查笔记。 '), '以后先查笔记')
assert.equal(signalKey('以后先查笔记！！'), '以后先查笔记')
// 中间标点不同 => 不同 key（不做模糊相似）
assert.notEqual(signalKey('以后，先查笔记'), signalKey('以后先查笔记'))

// ② 30 天窗口 + 次数阈值
const records = [
  { at: at(3), quote: '以后先查笔记。', kind: 'preference' },
  { at: at(1), quote: '以后先查笔记', kind: 'preference' },
  { at: at(40), quote: '这条过期了，重复也没用', kind: 'preference' },
  { at: at(2), quote: '这条过期了，重复也没用', kind: 'preference' },
  { at: at(2), quote: '只出现一次', kind: 'boundary' },
]
const signals = collectSignals(records, now)
assert.equal(signals.length, 1, '只有 30 天内 ≥2 次的模式')
assert.equal(signals[0].count, 2)
assert.equal(signals[0].kind, 'preference')
assert.match(signals[0].quote, /以后先查笔记/)

// ③ 提示内容 + 消费记录
const hint = buildSignalHint(signals, [], now)
assert.match(hint.text, /老大 30 天内第 2 次说类似的话/)
assert.equal(hint.record.count, 2)
assert.ok(hint.record.key)

// ④ 冷却：7 天内不再提
assert.equal(buildSignalHint(signals, [{ key: hint.record.key, at: at(1) }], now), null)
assert.ok(buildSignalHint(signals, [{ key: hint.record.key, at: at(8) }], now), '超过 7 天可以再提')

// ⑤ 长引文截断到 60 字 + 整行 ≤120 字
const long = collectSignals([
  { at: at(1), quote: `${'很长的句子'.repeat(30)}。` },
  { at: at(2), quote: `${'很长的句子'.repeat(30)}。` },
], now)
const longHint = buildSignalHint(long, [], now)
assert.ok(longHint.text.length <= 120)
assert.match(longHint.text, /…」$/)

// ⑤b 引号与换行清洗：quote 内部的「」和换行必须被清掉（模板自己的「」保留）
const dirty = buildSignalHint([{ key: 'k', count: 2, quote: '前半「插入」\n后半' }], [], now)
assert.ok(!dirty.text.includes('「插入」'), 'quote 内的引号应被清洗成空格')
assert.ok(!/[\r\n]/.test(dirty.text), '不能有换行')

// ⑥ appendShown / readShown 只追加、坏行跳过
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-signals-'))
const file = path.join(tmp, 'signals-shown.jsonl')
appendShown(file, hint.record)
appendShown(file, { ...hint.record, key: 'http://notakey' })
fs.appendFileSync(file, '{坏行\n', 'utf8')
assert.equal(readShown(file).length, 2)
assert.deepEqual(readShown(path.join(tmp, 'missing.jsonl')), [])

// ⑦ 快照比对：成长层文本变了或印象条目变了 = 写过；设置页改无关字段不算
const impressionPath = path.join(tmp, 'impression.json')
const personaPath = path.join(tmp, 'persona.json')
fs.writeFileSync(personaPath, JSON.stringify({ name: '阿忆', growth: '- 旧成长' }), 'utf8')
fs.writeFileSync(impressionPath, JSON.stringify({ entries: [{ id: 'a', updatedAt: '2026-01-01' }] }), 'utf8')
const snap = snapshotMemory({ impressionPath, personaPath })

assert.equal(wroteSinceSnapshot({ impressionPath, personaPath }, snap), false, '没变 → 不算写过')

// 设置页改了名字（growth 不动）→ 不算写过
fs.writeFileSync(personaPath, JSON.stringify({ name: '小忆', growth: '- 旧成长' }), 'utf8')
assert.equal(wroteSinceSnapshot({ impressionPath, personaPath }, snap), false, '改名字不该误判为写过')

// 成长层追加 → 算写过
fs.writeFileSync(personaPath, JSON.stringify({ name: '小忆', growth: '- 旧成长\n- 新成长' }), 'utf8')
assert.equal(wroteSinceSnapshot({ impressionPath, personaPath }, snap), true)

// 恢复成长层，改印象条目 → 算写过
fs.writeFileSync(personaPath, JSON.stringify({ name: '小忆', growth: '- 旧成长' }), 'utf8')
fs.writeFileSync(impressionPath, JSON.stringify({ entries: [{ id: 'a', updatedAt: '2026-12-11' }] }), 'utf8')
assert.equal(wroteSinceSnapshot({ impressionPath, personaPath }, snap), true)

// 空快照 → 不误判
assert.equal(wroteSinceSnapshot({ impressionPath, personaPath }, null), false)

console.log('signals.mjs 自测全部通过')
