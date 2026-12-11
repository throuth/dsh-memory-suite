/**
 * 候选池读取端（Stage 1）。
 *
 * 写侧仍然只 append（capture.js），这里只读：
 *  - 候选按 1MB 分片，旧分片永不重写；
 *  - 30 天 TTL、最近 200 条、每天最多取最新 10 条；
 *  - 审批结果写到独立的 decisions.jsonl，也不回写候选行。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const MAX_LINE_BYTES = 4096
export const MAX_CANDIDATES = 200
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const DAILY_LIMIT = 10
export const SHARD_MAX_BYTES = 1024 * 1024

const DAY_MS = 24 * 60 * 60 * 1000
const SHARD_RE = /^candidates(?:-(\d+))?\.jsonl$/

function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

/** 本地日历日 key（YYYY-MM-DD）。 */
export function dayKey(ts) {
  const d = new Date(ts)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/**
 * 候选稳定 id：kind + quote + before + after 的短哈希。
 * 同一句话重复出现会得到同一个 id，读侧据此去重。
 */
export function candidateId(record) {
  const parts = [record?.kind, record?.quote, record?.before, record?.after]
    .map((value) => String(value ?? ''))
  return sha256(parts.join('\n')).slice(0, 12)
}

/** 老记录没有 id 时按内容补一个；不写回文件。 */
export function ensureId(record) {
  if (!record || typeof record !== 'object') return record
  if (typeof record.id === 'string' && record.id.trim()) return record
  return { ...record, id: candidateId(record) }
}

/** 列出候选分片，按编号升序（candidates.jsonl 视为 0 号）。 */
export function listShardFiles(dir) {
  let names
  try {
    names = fs.readdirSync(dir)
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  return names
    .map((name) => {
      const match = SHARD_RE.exec(name)
      if (!match) return null
      return { name, seq: match[1] ? Number(match[1]) : 0 }
    })
    .filter(Boolean)
    .sort((left, right) => left.seq - right.seq)
    .map((item) => path.join(dir, item.name))
}

/**
 * 追加一条候选：当前分片满 1MB 就开下一个分片。
 * 纯 append，不重写任何已有文件。
 */
export function appendSharded(dir, record, options = {}) {
  const maxShardBytes = Number.isFinite(options.maxShardBytes) && options.maxShardBytes >= 0
    ? options.maxShardBytes
    : SHARD_MAX_BYTES
  const line = JSON.stringify(record)
  if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) return false

  fs.mkdirSync(dir, { recursive: true })
  const shards = listShardFiles(dir)
  let target
  if (shards.length === 0) {
    target = path.join(dir, 'candidates.jsonl')
  } else {
    target = shards[shards.length - 1]
    if (fs.statSync(target).size >= maxShardBytes) {
      const last = path.basename(target)
      const match = /-(\d+)\.jsonl$/.exec(last)
      const next = match ? Number(match[1]) + 1 : 1
      target = path.join(dir, `candidates-${String(next).padStart(4, '0')}.jsonl`)
    }
  }
  fs.appendFileSync(target, `${line}\n`, 'utf8')
  return true
}

/** 读取所有分片里能解析的候选；坏行跳过。 */
export function readCandidates(dir) {
  const records = []
  for (const file of listShardFiles(dir)) {
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object') records.push(ensureId(parsed))
      } catch {
        // 单行损坏不影响其它候选
      }
    }
  }
  return records
}

export function decisionsPath(dir) {
  return path.join(dir, 'decisions.jsonl')
}

/** 读取审批结果；同一个 id 以最后一行为准。 */
export function readDecisions(dir) {
  const map = new Map()
  let text
  try {
    text = fs.readFileSync(decisionsPath(dir), 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return map
    throw error
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      const id = parsed?.id ?? parsed?.candidateId
      if (typeof id === 'string' && id) map.set(id, parsed)
    } catch {
      // 跳过坏行
    }
  }
  return map
}

/** 追加一条审批结果（只 append）。 */
export function appendDecision(dir, decision) {
  fs.mkdirSync(dir, { recursive: true })
  fs.appendFileSync(decisionsPath(dir), `${JSON.stringify(decision)}\n`, 'utf8')
  return decision
}

/** 取一个时间戳；坏值返回 null。 */
function atOf(record) {
  const at = Date.parse(record?.at)
  return Number.isFinite(at) ? at : null
}

/**
 * 选出待审候选。
 * 规则：30 天内 → 去重（同 id 取最新）→ 只保留最新 200 条 → 每天最多 10 条 → 最多 limit 条。
 *
 * @param {Array<object>} records
 * @param {Map<string, object>} decisions
 * @param {{ now?: number, days?: number, limit?: number }} options
 */
export function selectPending(records, decisions = new Map(), options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const days = Number.isFinite(options.days) ? Math.max(1, Math.min(30, Math.floor(options.days))) : 7
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(50, Math.floor(options.limit))) : DAILY_LIMIT
  const minAt = now - MAX_AGE_MS
  // 回看窗口按本地日历日算：days=1 表示“今天 0 点之后”。
  const cutoffDate = new Date(now - (days - 1) * DAY_MS)
  cutoffDate.setHours(0, 0, 0, 0)
  const cutoff = cutoffDate.getTime()

  const latest = new Map()
  for (const record of records) {
    const at = atOf(record)
    if (at == null || at < minAt || at > now + 60_000) continue
    if (decisions.has(record.id)) continue
    const previous = latest.get(record.id)
    if (!previous || atOf(previous) < at) latest.set(record.id, record)
  }

  const sorted = [...latest.values()]
    .sort((left, right) => atOf(right) - atOf(left))
    .slice(0, MAX_CANDIDATES)

  const perDay = new Map()
  const picked = []
  for (const record of sorted) {
    const at = atOf(record)
    if (at < cutoff) continue
    const day = dayKey(at)
    const used = perDay.get(day) ?? 0
    if (used >= DAILY_LIMIT) continue
    perDay.set(day, used + 1)
    picked.push(record)
    if (picked.length >= limit) break
  }
  return picked
}
