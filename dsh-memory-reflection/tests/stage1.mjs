/**
 * Stage 1 自测：候选 id / 分片 / 读取端过滤 / 审批 / paused。
 * 运行：node tests/stage1.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildRecord } from '../lib/capture.js'
import {
  appendDecision,
  appendSharded,
  candidateId,
  listShardFiles,
  readCandidates,
  readDecisions,
  selectPending,
} from '../lib/pool.js'
import { readPaused, reconfirmCandidate, rejectCandidate } from '../lib/approve.js'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-stage1-'))
const dir = path.join(tmp, 'memory-reflection')
const impressionPath = path.join(tmp, 'impression.json')
const statePath = path.join(dir, 'state.json')

function record(quote, options = {}) {
  return buildRecord({
    at: options.at ?? new Date().toISOString(),
    turn: 1,
    session: 's-1',
    candidate: {
      kind: options.kind ?? 'preference',
      quote,
      before: options.before ?? '前一句',
      after: options.after ?? '后一句',
    },
  })
}

function passes(name) {
  console.log(`ok - ${name}`)
}

try {
  // 1. id 稳定：同内容同 id，不同内容不同 id
  {
    const first = record('以后都用简短的话回复。')
    const second = record('以后都用简短的话回复。')
    const other = record('以后都先给结论。')
    assert.equal(first.id, second.id)
    assert.notEqual(first.id, other.id)
    assert.equal(first.id, candidateId(first))
    assert.match(first.id, /^[0-9a-f]{12}$/)
    passes('同内容候选 id 稳定，不同内容 id 不同')
  }

  // 2. 1MB 分片：满片后开新分片，旧分片不被重写
  {
    const shardDir = path.join(tmp, 'shards')
    appendSharded(shardDir, record('第一条'), { maxShardBytes: 10 })
    const base = path.join(shardDir, 'candidates.jsonl')
    const baseSize = fs.statSync(base).size
    appendSharded(shardDir, record('第二条'), { maxShardBytes: 10 })
    appendSharded(shardDir, record('第三条'), { maxShardBytes: 10 })
    const files = listShardFiles(shardDir).map((file) => path.basename(file))
    assert.deepEqual(files, ['candidates.jsonl', 'candidates-0001.jsonl', 'candidates-0002.jsonl'])
    assert.equal(fs.statSync(base).size, baseSize, '旧分片不得被重写')
    assert.equal(readCandidates(shardDir).length, 3)
    passes('候选按大小分片，旧分片只读不改')
  }

  // 3. 读取端：30 天 TTL / 同 id 去重 / 每天 10 条 / 已处理排除
  {
    const now = Date.parse('2026-12-11T12:00:00.000Z')
    const rows = []
    for (let i = 0; i < 12; i++) {
      rows.push(record(`今天第 ${i} 条`, { at: new Date(now - i * 60_000).toISOString() }))
    }
    rows.push(record('31 天前', { at: new Date(now - 31 * 86_400_000).toISOString() }))
    rows.push(record('今天的重复', { at: new Date(now - 10_000).toISOString() }))
    rows.push(record('今天的重复', { at: new Date(now - 5_000).toISOString() }))
    const decidedId = rows[0].id
    const decisions = new Map([[decidedId, { id: decidedId, action: 'reject', at: new Date(now).toISOString() }]])

    const picked = selectPending(rows, decisions, { now, days: 1, limit: 10 })
    assert.equal(picked.length, 10, '每天最多取 10 条')
    assert.ok(!picked.some((item) => item.id === decidedId), '已处理候选不再出现')
    assert.ok(!picked.some((item) => item.quote === '31 天前'), '超过 30 天的候选被过滤')
    const duplicates = picked.filter((item) => item.quote === '今天的重复')
    assert.equal(duplicates.length, 1, '同 id 只保留一条')
    assert.equal(duplicates[0].at, new Date(now - 5_000).toISOString(), '同 id 保留最新一条')
    passes('读取端执行 30 天 TTL、去重、每天 10 条、排除已处理')
  }

  // 4. 老记录没有 id 时读侧按内容补 id
  {
    const legacyDir = path.join(tmp, 'legacy')
    fs.mkdirSync(legacyDir, { recursive: true })
    const row = record('老记录没有 id')
    const { id, ...withoutId } = row
    fs.writeFileSync(path.join(legacyDir, 'candidates.jsonl'), `${JSON.stringify(withoutId)}\n`, 'utf8')
    const [loaded] = readCandidates(legacyDir)
    assert.equal(loaded.id, id)
    passes('老候选缺 id 时读侧按内容补齐')
  }

  // 5. 准备印象文件与一条候选，用于审批
  const impression = {
    version: 1,
    entries: [
      { id: 'imp-1', category: 'style', text: '说话直接，先给结论。', confidence: 0.8, lastConfirmedAt: '2026-10-01T00:00:00.000Z' },
      { id: 'imp-2', category: 'preference', text: '不喜欢不必要的 token 消耗。', confidence: 0.7, lastConfirmedAt: '2026-10-01T00:00:00.000Z' },
    ],
  }
  fs.writeFileSync(impressionPath, `${JSON.stringify(impression, null, 2)}\n`, 'utf8')

  const candidates = [record('以后都先给结论。')]
  for (const item of candidates) appendSharded(dir, item)
  const beforeDecisions = fs.existsSync(path.join(dir, 'decisions.jsonl'))
    ? fs.readFileSync(path.join(dir, 'decisions.jsonl'), 'utf8')
    : ''
  const candidateFile = path.join(dir, 'candidates.jsonl')
  const candidateBytes = fs.statSync(candidateFile).size

  // 6. 再确认：只改 lastConfirmedAt，文本与置信度不动
  {
    const target = candidates[0]
    const result = reconfirmCandidate({
      dir,
      impressionPath,
      statePath,
      id: target.id,
      impressionId: 'imp-1',
      now: Date.parse('2026-12-11T13:00:00.000Z'),
    })
    assert.equal(result.entry.lastConfirmedAt, '2026-12-11T13:00:00.000Z')
    const after = JSON.parse(fs.readFileSync(impressionPath, 'utf8'))
    const entry = after.entries.find((item) => item.id === 'imp-1')
    assert.equal(entry.text, impression.entries[0].text, '文本不得改动')
    assert.equal(entry.confidence, 0.8, '置信度不得改动')
    assert.equal(entry.lastConfirmedAt, '2026-12-11T13:00:00.000Z')
    assert.equal(fs.statSync(candidateFile).size, candidateBytes, '候选文件不得被重写')
    const decisions = readDecisions(dir)
    assert.equal(decisions.get(target.id).action, 'approve')
    assert.equal(decisions.get(target.id).mode, 'reconfirm')
    assert.ok(fs.readFileSync(path.join(dir, 'decisions.jsonl'), 'utf8').startsWith(beforeDecisions))
    passes('approve 只再确认：lastConfirmedAt 变，文本/置信度/候选文件不变')
  }

  // 7. 同一候选不能重复审批
  {
    await assert.rejects(
      async () => reconfirmCandidate({ dir, impressionPath, statePath, id: candidates[0].id, impressionId: 'imp-1' }),
      /已处理过/,
    )
    passes('已处理的候选拒绝再次审批')
  }

  // 8. paused=true：approve 被拒，reject 仍可用
  {
    fs.writeFileSync(statePath, `${JSON.stringify({ paused: true, changedThisWeek: 4 })}\n`, 'utf8')
    assert.equal(readPaused(statePath).paused, true)
    const blocked = record('paused 期间的候选')
    appendSharded(dir, blocked)
    assert.throws(
      () => reconfirmCandidate({ dir, impressionPath, statePath, id: blocked.id, impressionId: 'imp-2' }),
      /暂停/,
    )
    const rejected = rejectCandidate({ dir, id: blocked.id, reason: 'paused 期间先清理队列' })
    assert.equal(rejected.decision.action, 'reject')
    assert.equal(readDecisions(dir).get(blocked.id).action, 'reject')
    passes('paused 时 approve 被拒、reject 可用')
  }

  // 9. 错误的 impressionId 不落 decisions
  {
    fs.writeFileSync(statePath, `${JSON.stringify({ paused: false })}\n`, 'utf8')
    const orphan = record('找不到印象的候选')
    appendSharded(dir, orphan)
    const before = fs.readFileSync(path.join(dir, 'decisions.jsonl'), 'utf8')
    assert.throws(
      () => reconfirmCandidate({ dir, impressionPath, statePath, id: orphan.id, impressionId: 'imp-nope' }),
      /找不到印象条目/,
    )
    assert.equal(fs.readFileSync(path.join(dir, 'decisions.jsonl'), 'utf8'), before, '失败审批不得写 decisions')
    passes('impressionId 不存在时拒绝且不写审批记录')
  }

  // 10. decisions 只 append，同 id 以最后一条为准
  {
    const tail = path.join(tmp, 'decision-append')
    appendDecision(tail, { id: 'x', action: 'reject', at: '1' })
    appendDecision(tail, { id: 'x', action: 'approve', at: '2' })
    assert.equal(readDecisions(tail).get('x').action, 'approve')
    passes('decisions.jsonl 只 append，同 id 取最后一条')
  }

  console.log('stage1.mjs 自测全部通过')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
