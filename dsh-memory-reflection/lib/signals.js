/**
 * 信号聚合（2026-12-11 重置后新增）。
 *
 * 职责只有三件，全部是机械的：
 * 1. 按 kind + 归一化后的精确串把候选聚成模式，统计最近 30 天的次数；
 * 2. 次数 ≥2 的模式生成一行事实提示（"用户 30 天内第 N 次说类似的话：「…」"）；
 * 3. 记录已展示的提示（signals-shown.jsonl，只 append），同一模式 7 天内不再重复。
 *
 * 不做的事：不判断"该不该写"，不做模糊相似（阈值本身就是判据），不写印象/人设。
 */
import fs from 'node:fs'
import path from 'node:path'

export const SIGNAL_WINDOW_DAYS = 30
export const SIGNAL_MIN_COUNT = 2
export const SHOWN_COOLDOWN_DAYS = 7
export const MAX_HINT_CHARS = 120

const DAY_MS = 24 * 60 * 60 * 1000
const TRAILING = /[。！？!?；;，,、.…~～\s]+$/u

/** 聚合键：去空白、去句末标点后完全相同才算同一模式（不做模糊相似）。 */
export function signalKey(quote) {
  return String(quote || '')
    .replace(/\s+/g, '')
    .replace(TRAILING, '')
}

/** 统计最近 30 天出现 ≥2 次的模式，按次数降序。 */
export function collectSignals(records, now = Date.now()) {
  const since = now - SIGNAL_WINDOW_DAYS * DAY_MS
  const map = new Map()
  for (const record of records || []) {
    const at = Date.parse(record?.at)
    if (!Number.isFinite(at) || at < since) continue
    const key = signalKey(record?.quote)
    if (!key) continue
    const entry = map.get(key) || { key, kind: record?.kind || '', count: 0, lastAt: 0, quote: '' }
    entry.count += 1
    if (at >= entry.lastAt) {
      entry.lastAt = at
      entry.quote = String(record?.quote || '')
      entry.kind = record?.kind || entry.kind
    }
    map.set(key, entry)
  }
  return [...map.values()]
    .filter((item) => item.count >= SIGNAL_MIN_COUNT)
    .sort((left, right) => right.count - left.count || right.lastAt - left.lastAt)
}

/** 读已展示记录；坏行跳过，文件不存在返回空数组。 */
export function readShown(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object') rows.push(parsed)
    } catch {
      // 跳过坏行
    }
  }
  return rows
}

/**
 * 挑一条可以展示的信号。冷却期内的 key 跳过（7 天内不重复）。
 * @returns {null | { text: string, record: { at: string, key: string, count: number } }}
 */
export function buildSignalHint(signals, shown, now = Date.now()) {
  const cooldown = now - SHOWN_COOLDOWN_DAYS * DAY_MS
  const recent = new Set()
  for (const row of shown || []) {
    const at = Date.parse(row?.at)
    if (Number.isFinite(at) && at >= cooldown && typeof row?.key === 'string') recent.add(row.key)
  }
  const pick = (signals || []).find((item) => !recent.has(item.key))
  if (!pick) return null
  const cleaned = pick.quote.replace(/[\r\n「」]/g, ' ')
  const quote = cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned
  // 捕获只取用户消息，所以这里的描述对象是用户，不是「你」——写在系统提示里时
  // 「你」指的是模型自己，会把用户的话错记到自己头上。
  const text = `用户 30 天内第 ${pick.count} 次说类似的话：「${quote}」`.slice(0, MAX_HINT_CHARS)
  return { text, record: { at: new Date(now).toISOString(), key: pick.key, count: pick.count } }
}

/** 追加一条展示记录；失败不影响对话（提示是尽力而为）。 */
export function appendShown(file, record) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
  } catch {
    // 记不上就算了
  }
}

/**
 * 轮开始时拍一份记忆内容快照。
 *
 * 不用 mtime：设置页改名字/原则也会更新人设文件 mtime，会白压一轮提示。
 * 改比对内容——成长层文本和印象条目的 id:updatedAt 清单，只有真的写了记忆才会变。
 */
export function snapshotMemory({ impressionPath, personaPath }) {
  let growth = null
  let entries = null
  try {
    growth = JSON.parse(fs.readFileSync(personaPath, 'utf8'))?.growth ?? ''
  } catch { /* 文件不存在就当没拍上 */ }
  try {
    const data = JSON.parse(fs.readFileSync(impressionPath, 'utf8'))
    entries = (Array.isArray(data?.entries) ? data.entries : [])
      .map((entry) => `${entry.id}:${entry.updatedAt}`)
      .join('|')
  } catch { /* 同上 */ }
  return { growth, entries }
}

/** 比对当前内容与轮开始时的快照：成长层文本变了或印象条目变了 = 这轮写过。 */
export function wroteSinceSnapshot(paths, snapshot) {
  if (!snapshot) return false
  const current = snapshotMemory(paths)
  if (snapshot.growth !== null && current.growth !== null && current.growth !== snapshot.growth) return true
  if (snapshot.entries !== null && current.entries !== null && current.entries !== snapshot.entries) return true
  return false
}
