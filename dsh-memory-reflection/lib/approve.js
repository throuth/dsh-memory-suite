/**
 * 审批落地（Stage 1 再确认 + Stage 2 新增）。
 *
 * ⚠️ 未接线（2026-12-11 重置）：memory_approve / memory_reject 工具已下线，
 * 本文件保留作历史实现与 stage1 测试；新代码不要再调用它。
 * 写入判断已回到模型：印象走 user_impression observe，成长层走 persona_grow。
 *
 * - paused=true 时拒绝 approve（再确认/新增都算记忆写入），reject / 查看不受影响；
 * - reconfirm 只更新已有印象条目的 lastConfirmedAt，text / category / confidence 不动；
 *   语义是「续期」：stability 也不动，加固只走 observe（见 user-impression README）；
 * - reinforce 才会加固：走 observe 的稳定化曲线拉长 stability，文本不动；只由人触发；
 * - new 只允许「取候选原文逐字新增」，每天最多 1 条，写入走 user-impression 服务；
 * - 审批结果追加到 decisions.jsonl，不回写候选行。
 */
import fs from 'node:fs'
import path from 'node:path'

import { appendDecision, dayKey, readCandidates, readDecisions } from './pool.js'

/** 每天最多新增几条印象；再确认（reconfirm）不占这个额度。 */
export const DAILY_NEW_LIMIT = 1

/** 读暂停状态；state.json 不存在按未暂停处理。 */
export function readPaused(statePath) {
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    return { paused: state?.paused === true, state }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { paused: false, state: null }
    throw error
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** 先写临时文件再 rename，避免半截 JSON。 */
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  fs.renameSync(temporary, file)
}

function findCandidate(dir, id) {
  const wanted = String(id ?? '').trim()
  if (!wanted) throw new Error('缺少候选 id')
  const record = readCandidates(dir).find((item) => item.id === wanted)
  if (!record) throw new Error(`找不到候选：${wanted}（可能已超过 30 天或被清理）`)
  return record
}

function assertNotDecided(dir, id) {
  const decision = readDecisions(dir).get(id)
  if (decision) {
    throw new Error(`候选 ${id} 已处理过（${decision.action} @ ${decision.at}）`)
  }
}

/**
 * 把候选批准为「再确认已有印象条目」。
 *
 * @param {{ dir: string, impressionPath: string, statePath: string,
 *           id: string, impressionId: string, by?: string, now?: number }} options
 */
export function reconfirmCandidate(options) {
  const { dir, impressionPath, statePath, id, impressionId } = options
  const by = String(options.by || 'chat').trim() || 'chat'
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const at = new Date(now).toISOString()

  assertNotDecided(dir, id)

  const paused = readPaused(statePath)
  if (paused.paused) {
    throw new Error('记忆写入已暂停（paused=true）：最近 7 天指纹变化超过 3 天。请等记忆稳定或人工解除后再确认。')
  }

  const candidate = findCandidate(dir, id)
  if (!String(impressionId ?? '').trim()) {
    throw new Error('再确认已有印象需要提供 impressionId；要新增印象请用 mode=new 并给出 category。')
  }

  const impression = readJson(impressionPath)
  const entries = Array.isArray(impression?.entries) ? impression.entries : []
  const entry = entries.find((item) => item && String(item.id) === String(impressionId).trim())
  if (!entry) throw new Error(`找不到印象条目：${impressionId}`)

  entry.lastConfirmedAt = at
  impression.updatedAt = at
  writeJsonAtomic(impressionPath, impression)

  const decision = appendDecision(dir, {
    id: candidate.id,
    action: 'approve',
    mode: 'reconfirm',
    impressionId: String(entry.id),
    at,
    by,
  })
  return {
    decision,
    candidate,
    entry: { id: String(entry.id), text: String(entry.text ?? ''), lastConfirmedAt: entry.lastConfirmedAt },
  }
}

/** 读印象条目；文件不存在按空数组。自动再确认也用它做逐字匹配。 */
export function readImpressionEntries(impressionPath) {
  let impression
  try {
    impression = readJson(impressionPath)
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  return Array.isArray(impression?.entries) ? impression.entries : []
}

/**
 * 今天已经新增了几条印象（本地日、按 createdAt 计）。
 * 合并不新建条目，所以自然不占额度：只数 createdAt 落在今天的条目。
 */
export function createdToday(impressionPath, now = Date.now()) {
  const today = dayKey(now)
  const used = readImpressionEntries(impressionPath).filter((entry) => {
    const at = Date.parse(String(entry?.createdAt ?? ''))
    return Number.isFinite(at) && dayKey(at) === today
  }).length
  return { used, remaining: Math.max(0, DAILY_NEW_LIMIT - used) }
}

/**
 * 把候选批准为「新增一条印象」：文本逐字取候选 quote，不自动改写。
 * 写入交给 user-impression 的 userImpression 服务，这边不自己解析 impression.json。
 *
 * @param {{ dir: string, impressionPath: string, statePath: string,
 *           service: { categories?: string[], observe: Function },
 *           id: string, category: string, by?: string, now?: number }} options
 */
export async function approveNewCandidate(options) {
  const { dir, impressionPath, statePath, service, id, category } = options
  const by = String(options.by || 'chat').trim() || 'chat'
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const at = new Date(now).toISOString()

  assertNotDecided(dir, id)

  const paused = readPaused(statePath)
  if (paused.paused) {
    throw new Error('记忆写入已暂停（paused=true）：最近 7 天指纹变化超过 3 天。请等记忆稳定或人工解除后再新增。')
  }

  const candidate = findCandidate(dir, id)

  if (typeof service?.observe !== 'function') {
    throw new Error('user-impression 没提供写入服务，无法新增印象；请确认该插件已安装并重启 DSH。')
  }
  const categories = Array.isArray(service.categories) ? service.categories.map(String) : []
  const wanted = String(category ?? '').trim()
  if (!wanted) {
    throw new Error(`新增印象必须指定 category${categories.length ? `（可选：${categories.join('/')}）` : ''}。`)
  }
  if (categories.length > 0 && !categories.includes(wanted)) {
    throw new Error(`未知的印象分类：${wanted}（可选：${categories.join('/')}）。`)
  }

  const quote = String(candidate.quote ?? '').trim()
  if (!quote) throw new Error('这条候选没有原文，不能新增印象。')

  const { used } = createdToday(impressionPath, now)
  if (used >= DAILY_NEW_LIMIT) {
    throw new Error(
      `今天已经新增过 ${used} 条印象（每天最多 ${DAILY_NEW_LIMIT} 条）。`
      + '这条要么改用 mode=reconfirm 再确认已有印象，要么明天再新增。',
    )
  }

  const result = await service.observe({ category: wanted, text: quote })
  if (!result?.entry) throw new Error('印象服务没有返回条目，写入可能失败。')

  // 同分类冲突提示：只读展示，不自动合并/删除——合并会保留旧文本、等于悄悄删新内容。
  const siblings = result.created
    ? readImpressionEntries(impressionPath)
      .filter((entry) => entry.category === wanted && String(entry.id) !== String(result.entry.id))
      .slice(0, 3)
      .map((entry) => ({ id: String(entry.id), text: String(entry.text ?? '') }))
    : []

  const decision = appendDecision(dir, {
    id: candidate.id,
    action: 'approve',
    mode: 'new',
    category: wanted,
    impressionId: String(result.entry.id),
    created: result.created === true,
    merged: result.merged === true,
    at,
    by,
  })
  return {
    decision,
    candidate,
    quoted: quote,
    siblings,
    entry: {
      id: String(result.entry.id),
      category: String(result.entry.category ?? wanted),
      text: String(result.entry.text ?? ''),
    },
    created: result.created === true,
    merged: result.merged === true,
  }
}

/** 印象强度兜底：老数据没有 stability 字段时，与 user-impression 的初始值保持一致。 */
const STABILITY_FALLBACK = 365

function stabilityIn(entry) {
  const value = Number(entry?.stability)
  return Number.isFinite(value) && value > 0 ? value : STABILITY_FALLBACK
}

/**
 * 把候选批准为「加固已有印象条目」：走 user-impression 的 reinforce（内部是 observe
 * 的稳定化曲线），拉长 stability、抬高 confidence，文本不动。
 *
 * 为什么加固必须人工：逐字重复不等于「这次又验证了一遍」——可能是复述、粘贴、复读。
 * 机器分不清「又验证一次」和「又说了一遍」，所以自动再确认永远只续期，
 * 加固只由人带着证据（某条候选）触发。
 *
 * @param {{ dir: string, impressionPath: string, statePath: string,
 *           service: { reinforce?: Function },
 *           id: string, impressionId: string, by?: string, now?: number }} options
 */
export async function reinforceCandidate(options) {
  const { dir, impressionPath, statePath, service, id, impressionId } = options
  const by = String(options.by || 'chat').trim() || 'chat'
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const at = new Date(now).toISOString()

  assertNotDecided(dir, id)

  const paused = readPaused(statePath)
  if (paused.paused) {
    throw new Error('记忆写入已暂停（paused=true）：最近 7 天指纹变化超过 3 天。请等记忆稳定或人工解除后再加固。')
  }

  const candidate = findCandidate(dir, id)

  if (typeof service?.reinforce !== 'function') {
    throw new Error('user-impression 没提供加固接口，无法加固印象；请确认该插件已更新到支持 reinforce 的版本并重启 DSH。')
  }
  const wanted = String(impressionId ?? '').trim()
  if (!wanted) {
    throw new Error('加固已有印象需要提供 impressionId；只续期请用 mode=reconfirm。')
  }
  const entry = readImpressionEntries(impressionPath).find((item) => String(item?.id) === wanted)
  if (!entry) throw new Error(`找不到印象条目：${wanted}`)

  const before = stabilityIn(entry)
  const quote = String(candidate.quote ?? '').trim()
  const result = await service.reinforce({ id: wanted, text: quote })
  if (!result?.entry) throw new Error('加固没有返回条目，写入可能失败。')

  const stored = readImpressionEntries(impressionPath).find((item) => String(item?.id) === wanted) || result.entry
  const after = stabilityIn(stored)

  const decision = appendDecision(dir, {
    id: candidate.id,
    action: 'approve',
    mode: 'reinforce',
    impressionId: wanted,
    stabilityBefore: before,
    stabilityAfter: after,
    at,
    by,
  })
  return {
    decision,
    candidate,
    quoted: quote,
    entry: {
      id: wanted,
      category: String(stored.category ?? entry.category ?? ''),
      text: String(stored.text ?? entry.text ?? ''),
      stabilityBefore: before,
      stabilityAfter: after,
    },
  }
}

/**
 * 拒绝候选：只写 decisions.jsonl，不碰记忆文件；paused 时仍可用。
 *
 * @param {{ dir: string, id: string, reason?: string, by?: string, now?: number }} options
 */
export function rejectCandidate(options) {
  const { dir, id } = options
  const by = String(options.by || 'chat').trim() || 'chat'
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const at = new Date(now).toISOString()

  assertNotDecided(dir, id)
  const candidate = findCandidate(dir, id)
  const decision = appendDecision(dir, {
    id: candidate.id,
    action: 'reject',
    reason: String(options.reason ?? '').trim(),
    at,
    by,
  })
  return { decision, candidate }
}
