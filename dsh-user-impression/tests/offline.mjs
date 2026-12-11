/**
 * Offline tests for impression storage, confidence gating, state expiry, and
 * compact rendering.
 *
 * Run: node tests/offline.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('D:/MyApp/DSH_workspace/.user-impression-test')
process.env.DSH_USER_IMPRESSION_DIR = root
fs.rmSync(root, { recursive: true, force: true })

const module = await import('../lib/impression.js')

module.ensureImpression()
let impression = module.readImpression()
assert.equal(impression.addressee, '你')
assert.equal(module.renderImpression(impression), '')
assert.equal(module.CATEGORIES.length, 7)

const first = module.observe(impression, { category: 'style', text: '说话直接，喜欢先定目标。', confidence: 0.8 })
assert.equal(first.created, true)
impression = first.impression

const merged = module.observe(impression, { category: 'style', text: '说话直接，喜欢先定目标。', confidence: 0.95 })
assert.equal(merged.created, false)
// 2026-12-02 起再确认会按稳定化曲线加一点（刚确认过 R≈1 时约 +0.02），不再是"取最大值"。
assert.ok(Math.abs(merged.entry.confidence - 0.97) < 0.01, `confidence=${merged.entry.confidence}`)
impression = merged.impression

impression = module.observe(impression, { category: 'values', text: '重视诚实和边界。', confidence: 0.9 }).impression
impression = module.observe(impression, { category: 'preference', text: '低置信度观察。', confidence: 0.3 }).impression

const preview = module.renderImpression(impression)
assert.match(preview, /说话直接/)
assert.match(preview, /重视诚实/)
assert.doesNotMatch(preview, /低置信度观察/)

impression = module.setState(impression, {
  mood: '有点累但兴致高',
  focus: '收尾插件',
  needs: '确认省 token',
  ttlHours: 1,
})
assert.equal(module.stateFresh(impression.current), true)
assert.match(module.renderImpression(impression), /最近的情绪：有点累但兴致高/)

const expired = module.normalizeImpression({
  ...impression,
  current: { ...impression.current, expiresAt: '2020-01-01T00:00:00.000Z' },
})
assert.equal(module.stateFresh(expired.current), false)
assert.doesNotMatch(module.renderImpression(expired), /最近的情绪/)

const limited = module.normalizeImpression({
  ...impression,
  maxChars: 400,
  entries: impression.entries.concat(Array.from({ length: 12 }, (_, index) => ({
    id: `long-${index}`,
    category: 'background',
    text: '这是一个用于测试上限的较长观察。'.repeat(3),
    confidence: 0.8,
    createdAt: '2026-10-29T16:55:00.000Z',
    updatedAt: '2026-10-29T16:55:00.000Z',
  }))),
})
assert.ok(module.renderImpression(limited).length <= 400)

impression = module.updateEntry(impression, merged.entry.id, { text: '说话直接，目标清楚。', confidence: 0.7 })
assert.match(module.renderImpression(impression), /目标清楚/)
impression = module.deleteEntry(impression, merged.entry.id)
assert.doesNotMatch(module.renderImpression(impression), /目标清楚/)

impression = module.setSettings(impression, { addressee: '用户', maxChars: 900 })
assert.equal(impression.maxChars, 900)
assert.throws(() => module.setState(impression, {}), /至少需要填一项/)

fs.rmSync(root, { recursive: true, force: true })

// 2026-12-11：30 条满了不再静默裁撤；compact 是唯一出路
impression = module.normalizeImpression({ entries: [] })
for (let index = 0; index < module.MAX_ENTRIES; index += 1) {
  const added = module.observe(impression, { category: 'pattern', text: `第 ${index + 1} 条观察。`, confidence: 0.6 })
  assert.equal(added.created, true)
  impression = added.impression
}
assert.equal(impression.entries.length, module.MAX_ENTRIES)
assert.throws(
  () => module.observe(impression, { category: 'pattern', text: '第 31 条，应该写不进去。', confidence: 0.6 }),
  /上限 30 条|先用 action=compact/,
)

// compact：合并多条 → 一条，条数下降，stability/confidence 取最大值不虚增
const compactIds = impression.entries.slice(0, 3).map((entry) => entry.id)
const compacted = module.compact(impression, {
  ids: compactIds,
  text: '合并后的第一条。',
  category: 'pattern',
})
assert.equal(compacted.removed.length, 3)
assert.equal(compacted.impression.entries.length, module.MAX_ENTRIES - 2)
assert.equal(compacted.entry.text, '合并后的第一条。')
assert.ok(compacted.impression.entries.some((entry) => entry.id === compacted.entry.id))
assert.equal(compacted.impression.entries.some((entry) => compactIds.includes(entry.id)), false)
// 合并后能再写一条（腾出的空间生效）
const afterCompact = module.observe(compacted.impression, { category: 'pattern', text: '合并之后的新观察。', confidence: 0.6 })
assert.equal(afterCompact.created, true)
// 合并不存在的 id 要报错
assert.throws(() => module.compact(compacted.impression, { ids: ['nope-1', 'nope-2'], text: 'x' }), /找不到要合并/)

// renew：只刷新 lastConfirmedAt，不动 stability/confidence（2026-12-11）
{
  const before = compacted.impression.entries[0]
  const oldConfirmed = before.lastConfirmedAt
  const oldStability = before.stability
  const oldConfidence = before.confidence
  const renewed = module.renewEntry(compacted.impression, before.id)
  assert.ok(renewed.entry.lastConfirmedAt > oldConfirmed, '确认时间应刷新')
  assert.equal(renewed.entry.stability, oldStability, 'stability 不能变')
  assert.equal(renewed.entry.confidence, oldConfidence, 'confidence 不能变')
  assert.equal(renewed.entry.text, before.text, '文本不能变')
  assert.throws(() => module.renewEntry(compacted.impression, '不存在的id'), /找不到这条印象/)
}

console.log(JSON.stringify({
  ok: true,
  categories: module.CATEGORIES.length,
  previewChars: preview.length,
  limitedChars: module.renderImpression(limited).length,
}, null, 2))
