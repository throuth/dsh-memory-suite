/**
 * Impression storage and compact rendering.
 *
 * The impression is Xiao Yi's working model of the person it talks to:
 * stable observations, explicit boundaries, relationship notes, and a short
 * current state that expires. Only a compact card is injected, never the whole
 * store, and low-confidence entries stay out of the prompt.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_ROOT = process.env.DSH_USER_IMPRESSION_DIR && process.env.DSH_USER_IMPRESSION_DIR.trim()
  ? path.resolve(process.env.DSH_USER_IMPRESSION_DIR)
  : path.join(os.homedir(), '.dsh', 'user-impression')

export const CATEGORIES = Object.freeze([
  { value: 'values', label: '价值观', group: 'stable' },
  { value: 'style', label: '沟通风格', group: 'stable' },
  { value: 'preference', label: '偏好', group: 'stable' },
  { value: 'background', label: '背景', group: 'stable' },
  { value: 'pattern', label: '情绪/行为模式', group: 'stable' },
  { value: 'boundary', label: '边界', group: 'boundary' },
  { value: 'relationship', label: '相处', group: 'relationship' },
])

const CATEGORY_VALUES = new Set(CATEGORIES.map((entry) => entry.value))

export const DEFAULT_IMPRESSION = Object.freeze({
  version: 1,
  addressee: '你',
  maxChars: 800,
  updatedAt: '',
  current: null,
  entries: [],
})

export function rootDir() {
  return DEFAULT_ROOT
}

export function impressionPath() {
  return path.join(DEFAULT_ROOT, 'impression.json')
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(temporary, value, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.renameSync(temporary, file)
  } catch {
    try {
      fs.unlinkSync(file)
    } catch {
      // Target did not exist.
    }
    fs.renameSync(temporary, file)
  }
}

export function ensureImpression() {
  fs.mkdirSync(DEFAULT_ROOT, { recursive: true })
  if (!fs.existsSync(impressionPath())) {
    atomicWrite(impressionPath(), `${JSON.stringify(DEFAULT_IMPRESSION, null, 2)}\n`)
  }
}

function nowIso() {
  return new Date().toISOString()
}

/** 合并日志：合错了能查到、能拆。写不进去也不能挡主流程。 */
function appendMergeLog(record) {
  try {
    fs.mkdirSync(DEFAULT_ROOT, { recursive: true })
    fs.appendFileSync(path.join(DEFAULT_ROOT, MERGE_LOG_NAME), `${JSON.stringify(record)}\n`, 'utf8')
  } catch {
    // 日志失败不影响观察本身
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function text(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function integerIn(value, fallback, min, max) {
  const number = Number.parseInt(String(value ?? ''), 10)
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback
}

// ── 用进废退（2026-12-01 定，12-02 按遗忘/稳定化曲线改）────────────────────
// 每条观察现在有两个参数：
//   · confidence —— 这条判断本身多可信（0-1）；
//   · stability  —— 它的半衰期（天），决定多久淡到一半。
// 渲染时 R = 0.5^(days / stability)，有效值 = confidence × R。
//
// 再确认（2026-12-02 18:31 笔记）：稳定化曲线 SInc = SIncMax·e^(−Gain·R)，
// 意思是"快忘的时候复习收益最大"——R≈1 时只涨一点，R≈0 时能涨好几倍。
// 所以不用固定 +0.05，而是按当前 R 加权：既加置信度，也拉长 stability。
// 2026-12-03：初始半衰期从 130 提到 365。用 16 条真实数据算过：130 天会让
// 印象卡在两三个月内沉掉一大半，跟「先扩容、一年后再精选」对不上；改成一年
// 之后，再确认仍然能把真正活着的观察继续养长。
const STABILITY_INIT = 365
const STABILITY_MIN = 30
const STABILITY_MAX = 3650
const SINC_MAX = 4
const SINC_GAIN = 3
// 2026-12-02 实测（bge-m3，16 条真实印象两两 120 对）：
//   min 0.373 / mean 0.530 / max 0.777，>=0.62 的有 13 对，
//   但逐条看过，真正该合并的只有 1 对——"俏皮妹妹感"和"记忆判断权"能到 0.777，
//   "希望被称作老大"和"人设卡只锁核心"能到 0.663，全是无关内容。
//   ⇒ 向量余弦在这个区间分不开"同一件事"和"同一类事"；0.62 会大量误合并，
//     而合并会保留旧文本、丢掉新内容，等于悄悄删记忆。
//   在找到可用判据之前关掉模糊合并，只保留文字完全相同的去重。
const FUZZY_MERGE_ENABLED = false
const SIMILARITY_THRESHOLD = 0.62
const MERGE_LOG_NAME = 'merge-log.jsonl'

/** 字符二元组 Jaccard 相似度，用来判断"同分类下是不是在讲同一件事"。 */
function similarity(left, right) {
  const grams = (value) => {
    const set = new Set()
    const flat = String(value ?? '').replace(/\s+/g, '')
    for (let i = 0; i < flat.length - 1; i += 1) set.add(flat.slice(i, i + 2))
    if (flat.length === 1) set.add(flat)
    return set
  }
  const a = grams(left)
  const b = grams(right)
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const gram of a) if (b.has(gram)) shared += 1
  return shared / (a.size + b.size - shared)
}

/** 该条的记忆强度（半衰期，天）；旧数据没这个字段就按初始值兜底。 */
export function stabilityOf(entry) {
  const value = Number(entry?.stability)
  return Number.isFinite(value) && value > 0 ? value : STABILITY_INIT
}

/** 时间衰减系数：1 = 刚确认过，0.5 = 过了一个半衰期。 */
export function freshness(entry, now = Date.now()) {
  const stamp = Date.parse(entry?.lastConfirmedAt || entry?.updatedAt || entry?.createdAt || '')
  if (!Number.isFinite(stamp)) return 1
  const days = Math.max(0, (now - stamp) / 86400000)
  return Math.pow(0.5, days / stabilityOf(entry))
}

/** 渲染与排序用的有效置信度（原始 confidence × 时间衰减）。 */
export function effectiveConfidence(entry, now = Date.now()) {
  return clamp(Number(entry?.confidence) || 0, 0, 1) * freshness(entry, now)
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const category = CATEGORY_VALUES.has(raw.category) ? raw.category : 'style'
  const value = text(raw.text, 240)
  if (!value) return null
  const confidence = Number.isFinite(Number(raw.confidence))
    ? clamp(Number(raw.confidence), 0.1, 1)
    : 0.6
  const createdAt = typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : nowIso()
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `imp-${crypto.randomUUID()}`,
    category,
    text: value,
    confidence,
    createdAt,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : createdAt,
    // 旧数据没有这个字段：用 updatedAt 兜底，避免读进来时被当成"从没确认过"而集体沉底。
    lastConfirmedAt: typeof raw.lastConfirmedAt === 'string' && raw.lastConfirmedAt
      ? raw.lastConfirmedAt
      : (typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : createdAt),
    // 记忆强度（半衰期，天）；旧数据没有就按初始值兜底，不因升级而集体清零。
    stability: clamp(Number(raw.stability) || STABILITY_INIT, STABILITY_MIN, STABILITY_MAX),
  }
}

function normalizeCurrent(raw) {
  if (!raw || typeof raw !== 'object') return null
  const mood = text(raw.mood, 120)
  const focus = text(raw.focus, 120)
  const needs = text(raw.needs, 120)
  if (!mood && !focus && !needs) return null
  const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : nowIso()
  const fallbackExpiry = new Date(Date.now() + 72 * 3600 * 1000).toISOString()
  return {
    mood,
    focus,
    needs,
    updatedAt,
    expiresAt: typeof raw.expiresAt === 'string' && raw.expiresAt ? raw.expiresAt : fallbackExpiry,
  }
}

export function normalizeImpression(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const entries = Array.isArray(source.entries)
    ? source.entries.map(normalizeEntry).filter(Boolean).slice(0, 60)
    : []
  return {
    version: 1,
    addressee: text(source.addressee, 40) || DEFAULT_IMPRESSION.addressee,
    maxChars: integerIn(source.maxChars, DEFAULT_IMPRESSION.maxChars, 400, 1600),
    updatedAt: typeof source.updatedAt === 'string' && source.updatedAt ? source.updatedAt : nowIso(),
    current: normalizeCurrent(source.current),
    entries,
  }
}

export function readImpression() {
  ensureImpression()
  try {
    return normalizeImpression(JSON.parse(fs.readFileSync(impressionPath(), 'utf8')))
  } catch {
    return normalizeImpression({})
  }
}

export function writeImpression(next) {
  ensureImpression()
  const impression = normalizeImpression(next)
  impression.updatedAt = nowIso()
  atomicWrite(impressionPath(), `${JSON.stringify(impression, null, 2)}\n`)
  return impression
}

/**
 * 印象条数上限。到顶后不再自动裁撤（2026-12-11 改）——原来的 prune 会静默删掉
 * 有效置信最低的条目，等于机器替人删记忆；现在改为写入时拒绝并提示先 compact。
 */
export const MAX_ENTRIES = 30

/**
 * Add one observation.
 *
 * 合并规则：先找同分类+文字完全相同的；没有就找同分类且讲同一件事的（相似度过阈值）。
 * 命中都不新建，而是"再确认一次"。
 *
 * 再确认怎么加权（2026-12-02 按稳定化曲线改）：
 *   R = 当前还剩多少（0-1），SInc = 1 + (SINC_MAX-1)·e^(−SINC_GAIN·R)
 *   · 快忘了（R→0）时 stability 能涨到 4 倍，置信度也加得多；
 *   · 刚确认过（R→1）时几乎不涨，免得"天天确认"堆出虚高。
 * 发生合并时写一行 merge-log.jsonl，合错了能查、能拆。
 */
export function observe(impression, input) {
  const category = CATEGORY_VALUES.has(input.category) ? input.category : 'style'
  const value = text(input.text, 240)
  if (!value) throw new Error('印象内容不能为空。')
  const confidence = Number.isFinite(Number(input.confidence))
    ? clamp(Number(input.confidence), 0.1, 1)
    : 0.6

  const next = normalizeImpression(impression)
  const stamp = nowIso()

  let existing = next.entries.find((entry) => entry.category === category && entry.text === value)
  let merged = false
  let similarityScore = 1
  // 模型判定的「同一件事」：由上层（index.js）读完候选后给出具体 id。
  // 用模型而不是向量，是因为 2026-12-02 实测三种 embedding 都分不开「同一件事」和「同一类事」。
  if (!existing && typeof input.matchId === 'string' && input.matchId) {
    existing = next.entries.find((entry) => entry.id === input.matchId)
    merged = Boolean(existing)
  }
  if (!existing && FUZZY_MERGE_ENABLED) {
    for (const candidate of next.entries) {
      if (candidate.category !== category) continue
      const score = similarity(candidate.text, value)
      if (score >= SIMILARITY_THRESHOLD && score > similarityScore - 1) {
        existing = candidate
        similarityScore = score
        break
      }
    }
    merged = Boolean(existing)
  }
  if (existing) {
    const recall = clamp(freshness(existing), 0, 1)
    const sInc = 1 + (SINC_MAX - 1) * Math.exp(-SINC_GAIN * recall)
    const before = { confidence: existing.confidence, stability: stabilityOf(existing) }
    existing.stability = clamp(stabilityOf(existing) * sInc, STABILITY_MIN, STABILITY_MAX)
    existing.confidence = clamp(Math.max(existing.confidence, confidence) + 0.02 + 0.08 * (1 - recall), 0.1, 1)
    existing.lastConfirmedAt = stamp
    existing.updatedAt = stamp
    next.updatedAt = stamp
    if (merged) {
      appendMergeLog({
        at: stamp,
        kind: 'merge',
        category,
        oldText: existing.text,
        newText: value,
        similarity: Number(similarityScore.toFixed(3)),
        recall: Number(recall.toFixed(3)),
        before,
        after: { confidence: existing.confidence, stability: existing.stability },
      })
    }
    return { impression: next, entry: existing, created: false, merged }
  }

  const entry = {
    id: `imp-${crypto.randomUUID()}`,
    category,
    text: value,
    confidence,
    createdAt: stamp,
    updatedAt: stamp,
    lastConfirmedAt: stamp,
    stability: STABILITY_INIT,
  }
  if (next.entries.length >= MAX_ENTRIES) {
    throw new Error(
      `印象已有 ${next.entries.length} 条（上限 ${MAX_ENTRIES}），写不进新的：`
      + '先用 action=compact 合并几条（合并后总长/条数都会减少），或删掉不再成立的条目。',
    )
  }
  next.entries.push(entry)
  next.updatedAt = stamp
  return { impression: next, entry, created: true, merged: false }
}

/**
 * 把两条以上印象合并成一条（写满时的出路）。
 *
 * · ids 里的每条都必须存在；
 * · 合并后的文本由调用方给，逐字写入；
 * · confidence / stability 取来源里的最大值，不额外抬高（合并不等于又被证实一次）；
 * · createdAt 取来源里最早的，保留"这条记住了多久"。
 */
export function compact(impression, input) {
  const ids = Array.isArray(input?.ids) ? [...new Set(input.ids.map((id) => String(id || '')).filter(Boolean))] : []
  if (ids.length < 2) throw new Error('合并至少需要两条印象 id。')
  const value = text(input.text, 240)
  if (!value) throw new Error('合并后的印象内容不能为空。')
  const next = normalizeImpression(impression)
  const sources = ids.map((id) => {
    const entry = next.entries.find((item) => item.id === id)
    if (!entry) throw new Error(`找不到要合并的印象：${id}`)
    return entry
  })
  const category = CATEGORY_VALUES.has(input.category) ? input.category : sources[0].category
  const stamp = nowIso()
  const entry = {
    id: `imp-${crypto.randomUUID()}`,
    category,
    text: value,
    confidence: Math.max(...sources.map((item) => Number(item.confidence) || 0)),
    stability: Math.max(...sources.map((item) => stabilityOf(item))),
    createdAt: sources.map((item) => item.createdAt).filter(Boolean).sort()[0] || stamp,
    updatedAt: stamp,
    lastConfirmedAt: stamp,
  }
  next.entries = next.entries.filter((item) => !ids.includes(item.id))
  next.entries.push(entry)
  next.updatedAt = stamp
  appendMergeLog({
    at: stamp,
    kind: 'compact',
    category,
    oldText: sources.map((item) => item.text).join(' ｜ '),
    newText: value,
    similarity: 1,
    recall: 0,
    before: {
      confidence: Math.max(...sources.map((item) => Number(item.confidence) || 0)),
      stability: Math.max(...sources.map((item) => stabilityOf(item))),
    },
    after: { confidence: entry.confidence, stability: entry.stability },
  })
  return { impression: next, entry, removed: sources.map((item) => ({ id: item.id, text: item.text })), created: false, merged: true }
}

/** Set or clear the short-lived current state. */
export function setState(impression, input) {
  const next = normalizeImpression(impression)
  if (input.clear === true) {
    next.current = null
    next.updatedAt = nowIso()
    return next
  }
  const mood = text(input.mood, 120)
  const focus = text(input.focus, 120)
  const needs = text(input.needs, 120)
  if (!mood && !focus && !needs) throw new Error('最近状态至少需要填一项。')
  const ttlHours = integerIn(input.ttlHours, 72, 1, 168)
  const updatedAt = nowIso()
  next.current = {
    mood,
    focus,
    needs,
    updatedAt,
    expiresAt: new Date(Date.now() + ttlHours * 3600 * 1000).toISOString(),
  }
  next.updatedAt = updatedAt
  return next
}

export function deleteEntry(impression, id) {
  const next = normalizeImpression(impression)
  next.entries = next.entries.filter((entry) => entry.id !== id)
  next.updatedAt = nowIso()
  return next
}

/**
 * 续期：只刷新 lastConfirmedAt，把衰减时钟拉回现在。
 * 不动 stability、不动 confidence——语义是"这条还成立"，不是"这条更牢了"。
 * 加固请走 observe（命中已有条目会按稳定化曲线拉长 stability）。
 */
export function renewEntry(impression, id) {
  const next = normalizeImpression(impression)
  const entry = next.entries.find((candidate) => candidate.id === id)
  if (!entry) throw new Error('找不到这条印象。')
  entry.lastConfirmedAt = nowIso()
  next.updatedAt = nowIso()
  return { impression: next, entry }
}

export function updateEntry(impression, id, patch) {
  const next = normalizeImpression(impression)
  const entry = next.entries.find((candidate) => candidate.id === id)
  if (!entry) throw new Error('找不到这条印象。')
  const before = { text: entry.text, category: entry.category, confidence: entry.confidence }
  if (patch.category !== undefined) {
    if (!CATEGORY_VALUES.has(patch.category)) throw new Error('未知的印象分类。')
    entry.category = patch.category
  }
  if (patch.text !== undefined) {
    const value = text(patch.text, 240)
    if (!value) throw new Error('印象内容不能为空。')
    entry.text = value
  }
  if (patch.confidence !== undefined) {
    const confidence = Number(patch.confidence)
    if (!Number.isFinite(confidence)) throw new Error('置信度必须是数字。')
    entry.confidence = clamp(confidence, 0.1, 1)
  }
  // 2026-12-08：只有"改内容 / 换分类 / 提高置信度"才算一次人工确认，重置衰减时钟。
  //
  // 为什么不能无条件重置：每月「人设与印象自查」任务会用 update 把整月没被确认的
  // 条目 confidence 降 0.1（12-01 定下的自然遗忘机制）。如果降分也重置
  // lastConfirmedAt，这些条目就永远不会自然沉底，也永远触发不了"再确认点"提醒。
  //
  // 反过来，以前只刷 updatedAt、不刷 lastConfirmedAt，导致"设置页刚改过，
  // 衰减却还按旧日期算"；现在改内容/提置信度会重置，单纯降分不会。
  const stamp = nowIso()
  entry.updatedAt = stamp
  if (entry.text !== before.text || entry.category !== before.category || entry.confidence > before.confidence) {
    entry.lastConfirmedAt = stamp
  }
  next.updatedAt = stamp
  return next
}

export function setSettings(impression, patch) {
  const next = normalizeImpression(impression)
  if (patch.addressee !== undefined) {
    const addressee = text(patch.addressee, 40)
    if (!addressee) throw new Error('称呼不能为空。')
    next.addressee = addressee
  }
  if (patch.maxChars !== undefined) {
    const maxChars = Number(patch.maxChars)
    if (!Number.isInteger(maxChars) || maxChars < 400 || maxChars > 1600) {
      throw new Error('注入上限必须在 400–1600 字之间。')
    }
    next.maxChars = maxChars
  }
  next.updatedAt = nowIso()
  return next
}

export function stateFresh(current, now = Date.now()) {
  if (!current?.expiresAt) return false
  const expiry = Date.parse(current.expiresAt)
  return Number.isFinite(expiry) && expiry > now
}

function truncate(value, maxChars) {
  if (value.length <= maxChars) return value
  const cut = value.slice(0, Math.max(0, maxChars - 18))
  const boundary = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('。'), cut.lastIndexOf('；'))
  const head = boundary > maxChars * 0.5 ? cut.slice(0, boundary + 1) : cut
  return `${head.trim()}\n（印象已按上限精简）`
}

function joinEntries(entries) {
  return entries
    .map((entry) => entry.text.replace(/[。；;]+$/, '').trim())
    .filter(Boolean)
    .join('；')
}

/**
 * 这条条目下一个"再确认点"。
 *
 * 遗忘 R = 0.5^(t/S)，按 SuperMemo「最佳复习点是 R≈90%」，
 * 从 0.5^(t/S) = 0.9 解出 t = S · ln0.9 / ln0.5（约 0.152·S）。
 * 365 天档 ≈ 55 天，30 天下限 ≈ 4.6 天。
 */
export function reviewDue(entry, now = Date.now()) {
  const confirmed = Date.parse(entry?.lastConfirmedAt || entry?.updatedAt || entry?.createdAt || '')
  if (!Number.isFinite(confirmed)) return null
  const intervalDays = stabilityOf(entry) * Math.log(0.9) / Math.log(0.5)
  if (!Number.isFinite(intervalDays) || intervalDays <= 0) return null
  const dueAt = confirmed + intervalDays * 86400000
  return { dueAt, overdueDays: (now - dueAt) / 86400000, intervalDays }
}

/** Render the exact compact context block; empty when nothing is worth injecting. */
export function renderImpression(impression) {
  const normalized = normalizeImpression(impression)
  const groups = { stable: [], boundary: [], relationship: [] }
  for (const entry of normalized.entries) {
    // 用有效置信度：久没被确认的会自己沉到线下，不必手工删。
    if (effectiveConfidence(entry) < 0.5) continue
    const group = CATEGORIES.find((candidate) => candidate.value === entry.category)?.group || 'stable'
    groups[group].push(entry)
  }

  const lines = []
  if (stateFresh(normalized.current)) {
    const current = normalized.current
    if (current.mood) lines.push(`- 最近的情绪：${current.mood}`)
    if (current.focus) lines.push(`- 最近在忙：${current.focus}`)
    if (current.needs) lines.push(`- 最近需要：${current.needs}`)
  }

  // 再确认提醒：只在真的有过期条目时才多一行，平时不占位置。
  // 光靠半衰期留不住东西——算过，一年不确认 16 条会全部跌破 0.5。
  // 2026-12-08：点名最超期的几条，否则模型只知道"有 N 条"，没法定向再确认。
  const due = normalized.entries
    .filter((entry) => effectiveConfidence(entry) >= 0.5)
    .map((entry) => ({ entry, due: reviewDue(entry) }))
    .filter((item) => item.due && item.due.overdueDays > 0)
    .sort((left, right) => right.due.overdueDays - left.due.overdueDays)
  if (due.length > 0) {
    const worst = due[0].due.overdueDays
    const names = due.slice(0, 3).map((item) => `「${item.entry.text.slice(0, 18)}」`).join('')
    const more = due.length > 3 ? `等 ${due.length} 条` : ''
    lines.push(`- 有 ${due.length} 条到了再确认点${more}（最久超期 ${Math.round(worst)} 天）：${names}。遇到对得上又验证得了的事，主动 observe 一次，别让它们只沉不涨。`)
  }

  for (const [group, label] of [['stable', '我看到的'], ['boundary', '明确的边界'], ['relationship', '我们的相处']]) {
    if (groups[group].length === 0) continue
    groups[group].sort((left, right) => effectiveConfidence(right) - effectiveConfidence(left) || right.updatedAt.localeCompare(left.updatedAt))
    const joined = joinEntries(groups[group])
    if (joined) lines.push(`- ${label}：${joined}。`)
  }

  if (lines.length === 0) return ''

  const body = [
    `## 我对${normalized.addressee}的印象（逐渐形成，不是定论）`,
    ...lines,
    `这些是从对话里慢慢形成的观察，不是标签。相关时自然使用；不确定就用提问确认，不要拿去评判或替${normalized.addressee}下定义。有新认识时可以记一条，但不要每轮都记。`,
  ].join('\n')

  return truncate(body, normalized.maxChars)
}

/** Full state for the settings page and tool. */
export function impressionStatus() {
  const impression = readImpression()
  const preview = renderImpression(impression)
  return {
    impression,
    preview,
    chars: preview.length,
    maxChars: impression.maxChars,
    addressee: impression.addressee,
    stateFresh: stateFresh(impression.current),
    categories: CATEGORIES,
    defaults: { ...DEFAULT_IMPRESSION },
  }
}
