/**
 * 印象卡衰减曲线验收测试。
 *
 * 三种模式：
 *   node tests/decay.mjs            单元断言（固定时间戳，不碰真实数据）
 *   node tests/decay.mjs --data     审计真实 impression.json（只读）
 *   node tests/decay.mjs --mutate   变异验证：故意改坏 lib 副本，断言必须失败
 *
 * 为什么单独一个文件：offline/apply 只覆盖存取与渲染，没有时间维度；
 * 这条曲线的三个常数（0.5 底数、0.5 阈值、0.9 复习点）一旦被改动，
 * 只有这里会挂。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LIB = path.resolve(HERE, '..', 'lib', 'impression.js')
const DAY = 86400000
// 固定"今天"，纯函数断言不随运行日期漂移。
const NOW = Date.parse('2026-12-08T00:00:00.000Z')
const STABILITY_INIT = 365
const ARGS = new Set(process.argv.slice(2))
const MODE = ARGS.has('--data') ? 'data' : ARGS.has('--mutate') ? 'mutate' : 'unit'

const iso = (ms) => new Date(ms).toISOString()
const near = (actual, expected, tolerance, label) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: 得到 ${actual}，期望 ${expected} ± ${tolerance}`)
}

/** 造一条完整的条目；默认 conf 0.9 / S 365 / 刚确认。 */
const makeEntry = (over = {}) => ({
  id: 'e-test',
  category: 'style',
  text: 'x',
  confidence: 0.9,
  createdAt: iso(NOW),
  updatedAt: iso(NOW),
  lastConfirmedAt: iso(NOW),
  stability: STABILITY_INIT,
  ...over,
})

const makeImpression = (entries, over = {}) => ({
  version: 1,
  addressee: '你',
  maxChars: 800,
  updatedAt: iso(NOW),
  current: null,
  entries,
  ...over,
})

/** 跑完整套断言，返回逐项结果（变异模式下靠它判断"有没有挂"）。 */
function runSuite(lib) {
  const results = []
  const test = (name, fn) => {
    try {
      fn()
      results.push({ name, ok: true })
    } catch (error) {
      results.push({ name, ok: false, error: error.message })
    }
  }

  test('半衰期：S=365 天时 R=0.5、有效置信=0.5×conf', () => {
    const entry = makeEntry({ lastConfirmedAt: iso(NOW - 365 * DAY) })
    near(lib.freshness(entry, NOW), 0.5, 1e-9, 'freshness')
    near(lib.effectiveConfidence(entry, NOW), 0.45, 1e-9, 'effectiveConfidence')
  })

  test('时间衰减：55 天仍可见、311 天跌破 0.5', () => {
    const visible = makeEntry({ lastConfirmedAt: iso(NOW - 55 * DAY) })
    const hidden = makeEntry({ lastConfirmedAt: iso(NOW - 311 * DAY) })
    assert.ok(lib.effectiveConfidence(visible, NOW) > 0.5)
    assert.ok(lib.effectiveConfidence(hidden, NOW) < 0.5)
  })

  test('复习点：54 天未到期、56 天已超期，间隔≈0.152×S', () => {
    const notDue = lib.reviewDue(makeEntry({ lastConfirmedAt: iso(NOW - 54 * DAY) }), NOW)
    const due = lib.reviewDue(makeEntry({ lastConfirmedAt: iso(NOW - 56 * DAY) }), NOW)
    assert.ok(notDue.overdueDays < 0)
    assert.ok(due.overdueDays > 0)
    near(due.intervalDays, 55.49, 0.1, 'reviewDue.intervalDays')
  })

  test('再确认：R≈0.93 时 stability ×≈1.184、confidence +≈0.026', () => {
    const now = Date.now()
    const entry = makeEntry({ confidence: 0.8, lastConfirmedAt: iso(now - 38 * DAY) })
    const result = lib.observe(makeImpression([entry]), { category: 'style', text: 'x', confidence: 0.8 })
    near(result.entry.stability, 432, 8, 'stability')
    assert.ok(result.entry.confidence > 0.82 && result.entry.confidence < 0.835, `confidence=${result.entry.confidence}`)
    assert.equal(result.created, false)
  })

  test('再确认：快忘了（R≈0.1）时 stability ×≈3.22', () => {
    const now = Date.now()
    const entry = makeEntry({ confidence: 0.8, lastConfirmedAt: iso(now - 1210 * DAY) })
    const result = lib.observe(makeImpression([entry]), { category: 'style', text: 'x', confidence: 0.8 })
    near(result.entry.stability, 1176, 15, 'stability')
    assert.ok(result.entry.confidence > 0.88, `confidence=${result.entry.confidence}`)
  })

  test('再确认：stability 上限 3650 天', () => {
    const now = Date.now()
    const entry = makeEntry({ confidence: 0.8, stability: 3600, lastConfirmedAt: iso(now - 1210 * DAY) })
    const result = lib.observe(makeImpression([entry]), { category: 'style', text: 'x', confidence: 0.8 })
    assert.equal(result.entry.stability, 3650)
  })

  test('渲染阈值：364 天可见、366 天隐藏', () => {
    const now = Date.now()
    const inside = makeEntry({ id: 'in', text: '边界内', confidence: 1, lastConfirmedAt: iso(now - 364 * DAY) })
    const outside = makeEntry({ id: 'out', text: '边界外', confidence: 1, lastConfirmedAt: iso(now - 366 * DAY) })
    assert.match(lib.renderImpression(makeImpression([inside])), /边界内/)
    assert.doesNotMatch(lib.renderImpression(makeImpression([outside])), /边界外/)
  })

  test('沉底条目不参与"再确认点"统计', () => {
    const now = Date.now()
    const visibleOverdue = makeEntry({ id: 'v', text: '可见且到期', confidence: 0.9, lastConfirmedAt: iso(now - 60 * DAY) })
    const hiddenOverdue = makeEntry({ id: 'h', text: '已沉底', confidence: 0.5, lastConfirmedAt: iso(now - 200 * DAY) })
    const preview = lib.renderImpression(makeImpression([visibleOverdue, hiddenOverdue]))
    assert.match(preview, /有 1 条到了再确认点/)
    assert.match(preview, /到了再确认点.*可见且到期/, '提醒必须点名具体条目')
    assert.doesNotMatch(preview, /有 2 条/)
    assert.doesNotMatch(preview, /已沉底/)
  })

  test('全部沉底时渲染为空', () => {
    const now = Date.now()
    const entry = makeEntry({ confidence: 0.5, lastConfirmedAt: iso(now - 200 * DAY) })
    assert.equal(lib.renderImpression(makeImpression([entry])), '')
  })

  test('旧数据归一：缺 stability→365，过小→30，过大→3650', () => {
    const normalized = lib.normalizeImpression({
      entries: [
        { category: 'style', text: '无 S', confidence: 0.5 },
        { category: 'style', text: 'S 太小', confidence: 0.5, stability: 10 },
        { category: 'style', text: 'S 太大', confidence: 0.5, stability: 99999 },
      ],
    })
    assert.equal(normalized.entries[0].stability, 365)
    assert.equal(normalized.entries[1].stability, 30)
    assert.equal(normalized.entries[2].stability, 3650)
  })

  test('手动 update 重置衰减时钟（lastConfirmedAt）', () => {
    const old = makeEntry({ id: 'e-update', text: '旧文本', lastConfirmedAt: iso(Date.now() - 300 * DAY) })
    const before = Date.now()
    const updated = lib.updateEntry(makeImpression([old]), 'e-update', { text: '新文本' })
    const after = Date.now()
    const stamp = Date.parse(updated.entries[0].lastConfirmedAt)
    assert.ok(stamp >= before - 1000 && stamp <= after + 1000, `lastConfirmedAt=${updated.entries[0].lastConfirmedAt}`)
    assert.ok(lib.freshness(updated.entries[0], after) > 0.999)
  })

  test('只降低 confidence 不重置衰减时钟（每月自查的降分路径）', () => {
    const oldStamp = iso(Date.now() - 300 * DAY)
    const old = makeEntry({ id: 'e-down', confidence: 0.9, lastConfirmedAt: oldStamp })
    const updated = lib.updateEntry(makeImpression([old]), 'e-down', { confidence: 0.8 })
    assert.equal(updated.entries[0].lastConfirmedAt, oldStamp)
    assert.equal(updated.entries[0].confidence, 0.8)
  })

  return results
}

function report(results, prefix = '') {
  let failed = 0
  for (const result of results) {
    if (result.ok) {
      console.log(`  ✓ ${prefix}${result.name}`)
    } else {
      failed += 1
      console.log(`  ✗ ${prefix}${result.name}\n      ${result.error}`)
    }
  }
  return failed
}

/** 把 lib 复制到临时目录并做文本变异；返回 { file, dir }。 */
function mutatedCopy(source, from, to, tag) {
  const text = fs.readFileSync(source, 'utf8')
  assert.ok(text.includes(from), `变异锚点不存在：${from}`)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-impression-mut-${tag}-`))
  const file = path.join(dir, 'impression.js')
  fs.writeFileSync(file, text.replace(from, to), 'utf8')
  return { file, dir }
}

async function unitMode() {
  const lib = await import(pathToFileURL(LIB).href)
  console.log('\n=== 印象卡衰减：单元断言（固定时间戳 2026-12-08） ===')
  const failed = report(runSuite(lib))
  console.log(`\n结果：${failed === 0 ? '全部通过' : `${failed} 项失败`}`)
  process.exitCode = failed === 0 ? 0 : 1
}

async function mutateMode() {
  const mutations = [
    {
      tag: 'base',
      name: '把时间底数 0.5 改成 0.6',
      from: 'Math.pow(0.5, days / stabilityOf(entry))',
      to: 'Math.pow(0.6, days / stabilityOf(entry))',
    },
    {
      tag: 'threshold',
      name: '把渲染阈值 0.5 改成 0.4',
      from: 'if (effectiveConfidence(entry) < 0.5) continue',
      to: 'if (effectiveConfidence(entry) < 0.4) continue',
    },
  ]
  const original = await import(pathToFileURL(LIB).href)
  console.log('\n=== 变异验证：先确认原始代码全绿 ===')
  const baseline = report(runSuite(original))
  assert.equal(baseline, 0, `原始代码就有 ${baseline} 项失败，先修好再谈变异`)

  let missed = 0
  for (const mutation of mutations) {
    let copy
    try {
      copy = mutatedCopy(LIB, mutation.from, mutation.to, mutation.tag)
      const lib = await import(pathToFileURL(copy.file).href)
      const results = runSuite(lib)
      const failed = results.filter((result) => !result.ok)
      if (failed.length === 0) {
        missed += 1
        console.log(`  ✗ 变异未被捕获：${mutation.name}`)
      } else {
        console.log(`  ✓ 变异被捕获：${mutation.name}（${failed.map((r) => r.name).slice(0, 2).join('；')}）`)
      }
    } finally {
      if (copy) fs.rmSync(copy.dir, { recursive: true, force: true })
    }
  }
  console.log(`\n结果：${missed === 0 ? '两个变异都被捕获' : `${missed} 个变异漏网`}`)
  process.exitCode = missed === 0 ? 0 : 1
}

async function dataMode() {
  const lib = await import(pathToFileURL(LIB).href)
  const impression = lib.readImpression()
  const now = Date.now()
  console.log('\n=== 印象卡真实数据审计（只读） ===')
  console.log('id | 分类 | conf | S(天) | 距确认 | R | 有效置信 | 注入 | 复习到期')
  let hidden = 0
  const legacy = []
  for (const entry of impression.entries) {
    const stability = lib.stabilityOf(entry)
    const freshness = lib.freshness(entry, now)
    const effective = lib.effectiveConfidence(entry, now)
    const visible = effective >= 0.5
    if (!visible) hidden += 1
    if (stability < STABILITY_INIT) legacy.push(entry.id)
    const confirmed = Date.parse(entry.lastConfirmedAt || entry.updatedAt || entry.createdAt)
    const intervalDays = stability * Math.log(0.9) / Math.log(0.5)
    const overdue = (now - (confirmed + intervalDays * DAY)) / DAY
    console.log([
      entry.id.slice(0, 26).padEnd(26),
      entry.category.padEnd(10),
      entry.confidence.toFixed(2),
      stability.toFixed(0).padStart(4),
      ((now - confirmed) / DAY).toFixed(1).padStart(6),
      freshness.toFixed(3),
      effective.toFixed(3),
      visible ? '是' : '否',
      overdue > 0 ? `超期 ${overdue.toFixed(1)} 天` : '未到期',
    ].join(' | '))
  }
  console.log(`\n条目=${impression.entries.length}，沉底=${hidden}，预览字数=${lib.renderImpression(impression).length}/${impression.maxChars}`)
  if (legacy.length > 0) {
    console.log(`\n✗ 低于 365 天基线的条目：${legacy.join('、')}（验收项 1 未完成）`)
  } else {
    console.log('\n✓ 所有条目 stability 均 ≥ 365 天基线')
  }
  if (ARGS.has('--strict-hidden') && hidden > 0) {
    console.log(`\n✗ --strict-hidden：有 ${hidden} 条已沉底`)
  }
  process.exitCode = legacy.length === 0 && (!ARGS.has('--strict-hidden') || hidden === 0) ? 0 : 1
}

if (MODE === 'data') await dataMode()
else if (MODE === 'mutate') await mutateMode()
else await unitMode()
