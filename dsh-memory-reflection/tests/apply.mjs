/**
 * 插件接线自测（2026-12-11 重置后）：工具只剩 memory_pending、trigger 提示、worker 门控。
 * 运行：node tests/apply.mjs
 *
 * 覆盖：
 *  ① 只注册 memory_pending，memory_approve / memory_reject 不再出现
 *  ② turn/end 后候选落盘；pending 输出是"信号回看"，不再有审批引导
 *  ③ worker 不能看信号
 *  ④ 同一模式 30 天内 ≥2 次 → 系统提示出现一行；出现一次即消费，下次调用为空
 *  ⑤ 7 天冷却：冷却期内的模式不再提
 *  ⑥ 本轮已写过（印象 updatedAt 晚于轮开始）→ 不提
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { appendSharded, readCandidates } from '../lib/pool.js'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-apply-'))
const dir = path.join(tmp, 'memory-reflection')
const impressionPath = path.join(tmp, 'impression.json')
const personaPath = path.join(tmp, 'persona.json')
const shownPath = path.join(dir, 'signals-shown.jsonl')

const tools = new Map()
const sections = new Map()
const listeners = []

const ctx = {
  effect: (fn) => fn(),
  on: (name, handler) => {
    listeners.push({ name, handler })
    return () => {}
  },
  get: () => undefined,
  agentTeams: undefined,
  tools: {
    register: (definition) => {
      tools.set(definition.name, definition)
      return () => tools.delete(definition.name)
    },
  },
  systemPrompt: {
    section: (section) => {
      sections.set(section.name, section)
      return () => sections.delete(section.name)
    },
  },
}

const { apply } = await import('../index.js')
apply(ctx, { baseDir: tmp, candidatesDir: dir, impressionPath, personaPath, shownPath })

// ① 工具表
assert.deepEqual([...tools.keys()], ['memory_pending'])
assert.equal(tools.has('memory_approve'), false)
assert.equal(tools.has('memory_reject'), false)

// 事件工厂
const emit = (session, event) => listeners.find((item) => item.name === 'session/event').handler(session, event)
const lead = { id: 'session-lead', header: { id: 'session-lead' } }
const worker = { id: 'session-sub', header: { id: 'session-sub', origin: 'subagent' } }
const userEvent = (text) => ({ type: 'user/message', seq: 2, time: 2, data: { content: [{ type: 'text', text }] } })
const turnEnd = (turn = 1, kind = 'completed') => ({ type: 'turn/end', seq: 3, time: 3, data: { turn, reason: { kind } } })

// ② 捕获 + 回看
emit(lead, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
emit(lead, userEvent('以后在做新功能的时候记得查笔记。'))
emit(lead, turnEnd())
assert.equal(readCandidates(dir).length, 1)
const pending = await tools.get('memory_pending').execute({ days: 7 }, {})
assert.equal(pending.ok, true)
assert.match(pending.message, /信号 1 条（只呈现事实，写不写由你判断）/)
assert.match(pending.message, /user_impression/)
assert.doesNotMatch(pending.message, /memory_approve|memory_reject|待审/)

// ③ worker 门控
const denied = await tools.get('memory_pending').execute({}, { agent: { session: worker } })
assert.equal(denied.ok, false)
assert.match(denied.message, /子代理/)

// ④ 同一模式第 2 次 → 提示出现一次即消费
const hint = sections.get('memory-reflection-signal')
assert.ok(hint, '应注册系统提示 section')
// 第 1 次出现只有 1 条，不提示
assert.equal(hint.text({}), '')
emit(lead, { type: 'turn/start', seq: 1, time: 1, data: { turn: 2 } })
emit(lead, userEvent('以后在做新功能的时候记得查笔记！'))
emit(lead, turnEnd(2))
assert.equal(readCandidates(dir).length, 2)
const first = hint.text({})
assert.match(first, /用户 30 天内第 2 次说类似的话/)
assert.equal(hint.text({}), '', '出现一次后同一轮不再重复')
const shown = fs.readFileSync(shownPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
assert.equal(shown.length, 1)
assert.ok(shown[0].key && shown[0].count === 2 && shown[0].at)

// ⑤ 7 天冷却：把展示时间改成 1 天内 → 不再提示
fs.writeFileSync(shownPath, `${JSON.stringify({ ...shown[0], at: new Date().toISOString() })}\n`, 'utf8')
assert.equal(hint.text({}), '', '冷却期内不重复提示')

// ⑥a 设置页改名字（不动 growth）→ 不误判、不抑制
fs.writeFileSync(shownPath, '', 'utf8')
fs.writeFileSync(personaPath, JSON.stringify({ name: '阿忆', growth: '- 测试成长' }), 'utf8')
fs.writeFileSync(impressionPath, JSON.stringify({ entries: [{ id: 'x', updatedAt: '2026-01-01' }] }), 'utf8')
emit(lead, { type: 'turn/start', seq: 1, time: 1, data: { turn: 3 } })
fs.writeFileSync(personaPath, JSON.stringify({ name: '助手', growth: '- 测试成长' }), 'utf8')
assert.match(hint.text({}), /用户 30 天内第 2 次/, '改名字不该抑制提示')

// ⑥b 本轮印象真的写了 → 抑制
fs.writeFileSync(shownPath, '', 'utf8')
emit(lead, { type: 'turn/start', seq: 1, time: 1, data: { turn: 4 } })
fs.writeFileSync(impressionPath, JSON.stringify({
  entries: [{ id: 'x', updatedAt: '2026-12-11' }, { id: 'y', updatedAt: '2026-12-11' }],
}), 'utf8')
assert.equal(hint.text({}), '', '本轮写过印象就不再提示')

// 条件写入：added 保证 pol 池函数确实被用到（防止误删导入）
assert.ok(appendSharded && readCandidates)
console.log('apply.mjs 自测全部通过')
