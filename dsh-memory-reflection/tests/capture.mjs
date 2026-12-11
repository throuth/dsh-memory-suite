/**
 * 离线自测：不依赖真实 DSH，构造假 session/event 喂给捕获逻辑。
 * 运行：node tests/capture.mjs
 *
 * 覆盖验收点：
 *  ① 命中后 JSONL 追加一条且字段齐全
 *  ② subagent 会话被跳过
 *  ③ 单行 ≤ 4KB
 *  ④ teammate（Agent Teams 非 lead）也跳过
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createCapturer,
  detectCandidate,
  extractMessageText,
  isInjectedText,
  isWorkerSession,
  buildRecord,
  appendCandidate,
  MAX_LINE_BYTES,
} from '../lib/capture.js'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-reflection-'))
const filePath = path.join(tmp, 'candidates.jsonl')

const lines = () => fs.readFileSync(filePath, 'utf8').split('\n').filter((l) => l.trim() !== '')

// --- 假事件工厂 ---
function turnStart(turn) {
  return { type: 'turn/start', seq: 1, time: 1, data: { turn } }
}
function userEvent(text) {
  return { type: 'user/message', seq: 2, time: 2, data: { content: [{ type: 'text', text }] } }
}
function assistantEvent(text, turn = 1) {
  return { type: 'assistant/message', seq: 3, time: 3, data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } } }
}
function turnEnd(turn, kind = 'completed') {
  return { type: 'turn/end', seq: 4, time: 4, data: { turn, reason: { kind } } }
}
const leadSession = (id = 'session-lead') => ({ id, header: { id, origin: undefined } })
const subagentSession = (id = 'session-sub') => ({ id, header: { id, origin: 'subagent' } })

try {
  const capturer = createCapturer({ ctx: {}, dir: tmp })

  // ① 命中 → 追加一条，字段齐全（quote 前后句也取对）
  {
    const s = leadSession()
    capturer.onEvent(s, turnStart(1))
    capturer.onEvent(s, userEvent('先说结论。你这次说得太满了。以后还是稳一点。'))
    capturer.onEvent(s, assistantEvent('明白，我以后稳一点。', 1))
    capturer.onEvent(s, turnEnd(1))

    const rows = lines()
    assert.equal(rows.length, 1, '命中后应追加一条')
    const rec = JSON.parse(rows[0])
    for (const k of ['id', 'at', 'turn', 'session', 'kind', 'rule', 'quote', 'before', 'after']) {
      assert.ok(k in rec, `字段 ${k} 应存在`)
    }
    assert.match(rec.id, /^[0-9a-f]{12}$/, '候选应带 12 位稳定 id')
    assert.equal(rec.turn, 1)
    assert.equal(rec.session, 'session-lead')
    assert.equal(rec.kind, 'style-feedback')
    assert.equal(rec.quote, '你这次说得太满了。')
    assert.equal(rec.before, '先说结论。')
    assert.equal(rec.after, '以后还是稳一点。')
  }

  // ② subagent 会话被跳过
  {
    const s = subagentSession()
    capturer.onEvent(s, turnStart(1))
    capturer.onEvent(s, userEvent('以后都别这么客气。'))
    capturer.onEvent(s, assistantEvent('好的。', 1))
    capturer.onEvent(s, turnEnd(1))
    assert.equal(lines().length, 1, 'subagent 会话不应追加')
  }

  // ③ 单行 ≤ 4KB（超长 quote 也要截断到预算内，仍可写入）
  {
    const huge = '以后都'.repeat(3000) // 9000+ 字节，远超 4KB
    const record = buildRecord({
      at: new Date().toISOString(),
      turn: 2,
      session: 'session-lead',
      candidate: { kind: 'preference', quote: huge, before: huge, after: huge },
    })
    const wrote = appendCandidate(filePath, record)
    assert.equal(wrote, true, '截断后应仍可写入')
    for (const line of lines()) {
      assert.ok(Buffer.byteLength(line, 'utf8') <= MAX_LINE_BYTES, '每行都必须 ≤ 4KB')
    }
  }

  // ④ teammate（Agent Teams 非 lead）也跳过；subagent 兜底
  {
    const teammateAgent = { id: 'session-teammate' }
    const leadAgent = { id: 'session-lead' }
    const teamsCtx = {
      get(name) {
        if (name === 'agentTeams') {
          return { tryMembership: (agent) => (agent?.id === 'session-teammate' ? { role: 'teammate' } : { role: 'lead' }) }
        }
        if (name === 'agents') {
          return { get: (id) => (id === 'session-teammate' ? teammateAgent : leadAgent) }
        }
        return undefined
      },
    }
    assert.equal(isWorkerSession(teamsCtx, { id: 'session-teammate', header: { origin: undefined } }), true)
    assert.equal(isWorkerSession(teamsCtx, { id: 'session-lead', header: { origin: undefined } }), false)
    assert.equal(isWorkerSession({}, { id: 'session-x', header: { origin: 'subagent' } }), true)
  }

  // ⑤ 纯函数：三类信号 + 纠正都能识别，无关内容不命中；文本抽取正确
  {
    assert.equal(detectCandidate([{ role: 'user', text: '以后都用简短的话回复。' }]).kind, 'preference')
    assert.equal(detectCandidate([{ role: 'user', text: '我不喜欢这么绕。' }]).kind, 'boundary')
    assert.equal(detectCandidate([{ role: 'user', text: '你这次说得太满了。' }]).kind, 'style-feedback')
    assert.equal(
      detectCandidate([{ role: 'user', text: '你错了，不是这样。' }, { role: 'assistant', text: '你说得对，我改。' }]).kind,
      'correction',
    )
    assert.equal(detectCandidate([{ role: 'user', text: '今天天气不错。' }]), null, '无关内容不该命中')

    assert.equal(
      extractMessageText({ type: 'user/message', data: { content: [{ type: 'text', text: '你好' }, { type: 'image' }] } }),
      '你好',
    )
    assert.equal(
      extractMessageText({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '想想' }, { type: 'text', text: '结果' }] } } }),
      '结果',
    )
  }

  // ⑥ 回归：转述/引用里的字面「以后都……」不算偏好（2026-12-11 真实误报）
  {
    const pasted = '3. 建议第一轮先发一句带“以后都……”的话，确认候选能出现'
    assert.equal(detectCandidate([{ role: 'user', text: pasted }]), null, '引用里的「以后都」不该命中')

    const asciiQuoted = '文档里写的是 "以后都..." 这种示例。'
    assert.equal(detectCandidate([{ role: 'user', text: asciiQuoted }]), null, 'ASCII 引号里的省略号也不该命中')

    const fenced = '示例：\n```\n以后都别这么客气\n```\n就这样'
    assert.equal(detectCandidate([{ role: 'user', text: fenced }]), null, '代码块里的内容不该命中')

    // 短引号是强调，不是转述 → 仍应命中
    assert.equal(detectCandidate([{ role: 'user', text: '「以后都别叫我全名」。' }]).kind, 'preference')
  }

  // ⑦ 自然表达「以后……记得」应命中，且记录命中规则名
  {
    const hit = detectCandidate([{ role: 'user', text: '以后在做新功能的时候记得查笔记。' }])
    assert.ok(hit, '「以后……记得」应命中')
    assert.equal(hit.kind, 'preference')
    assert.equal(hit.rule, 'future-habit')
    assert.equal(hit.quote, '以后在做新功能的时候记得查笔记。')

    assert.equal(detectCandidate([{ role: 'user', text: '下次别用全角标点。' }]).rule, 'future-habit')
    assert.equal(detectCandidate([{ role: 'user', text: '从现在起每条都写测试。' }]).rule, 'future-habit')
  }

  // ⑧ 宿主注入的噪声不进缓冲（2026-12-11 实测：runtime context 被当成「下文」写进候选）
  {
    assert.equal(isInjectedText('Current runtime context. This snapshot supersedes earlier runtime-context snapshots.'), true)
    assert.equal(isInjectedText('Time sampled while preparing turn 1837, step 1'), true)
    assert.equal(isInjectedText('⟪thinking-guard⟫ 上一步的思考退化成了复读'), true)
    assert.equal(isInjectedText('以后都别这样。'), false)

    assert.equal(
      extractMessageText({ type: 'user/message', data: { content: [{ type: 'text', text: 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.' }] } }),
      '',
      '注入文本不该被当成用户消息',
    )

    // 端到端：偏好句后面紧跟注入噪声 → after 应为空，且仍命中
    const s = leadSession('session-noise')
    capturer.onEvent(s, turnStart(9))
    capturer.onEvent(s, userEvent('以后在做新功能的时候记得查笔记'))
    capturer.onEvent(s, userEvent('Current runtime context. This snapshot supersedes earlier runtime-context snapshots.'))
    capturer.onEvent(s, turnEnd(9))
    const last = JSON.parse(lines().at(-1))
    assert.equal(last.quote, '以后在做新功能的时候记得查笔记')
    assert.equal(last.rule, 'future-habit')
    assert.equal(last.after, '', '注入文本不该成为下文')
  }

  console.log('capture.mjs 自测全部通过')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
