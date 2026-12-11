/**
 * dsh-memory-reflection — 记忆信号采集（2026-12-11 重置后）。
 *
 * 1. 捕获：监听 session/event，在 turn/end（reason.kind === 'completed'）时把
 *    疑似偏好 / 边界 / 风格反馈 / 纠正的候选追加到 candidates*.jsonl。
 * 2. 回看：memory_pending 列出最近的信号（只呈现事实，不做“该不该写”的判断）。
 * 3. 触发：同一模式 30 天内出现 ≥2 次时，在系统提示里放一行事实
 *    （"30 天内你第 N 次提到类似的话：「…」"），出现一次即消费。
 *
 * 写入不在这里：判断和写入都归模型，走 user_impression observe / persona_grow。
 * memory_approve / memory_reject 已下线，对应的审批实现（lib/approve.js、lib/auto.js）已删除。
 *
 * 硬约束（不要违反）：
 * 1. 绝不回写会话 —— 不调用 Session 的 append 写入方法。
 * 2. worker 门控：subagent 或 Agent Teams 非 lead 成员不捕获，也不能查看信号。
 * 3. 候选与已展示记录都只 append，不做 read-modify-write。
 * 4. 本插件不写印象/人设，只读它们来判断“这轮写过没有”。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

import { createCapturer } from './lib/capture.js'
import { readCandidates, selectPending } from './lib/pool.js'
import {
  appendShown,
  buildSignalHint,
  collectSignals,
  readShown,
  snapshotMemory,
  wroteSinceSnapshot,
} from './lib/signals.js'

export const name = 'dsh-memory-reflection'

/** agents 用于 worker 门控；tools 用于信号回看；systemPrompt 用于放触发提示。 */
export const inject = ['agents', 'tools', 'systemPrompt']

function isWorkerAgent(ctx, agent) {
  if (!agent) return false
  try {
    const teams = ctx?.get?.('agentTeams') ?? ctx.agentTeams
    const membership = teams?.tryMembership?.(agent)
    if (membership) return membership.role !== 'lead'
    return agent?.session?.header?.origin === 'subagent'
  } catch {
    return false
  }
}

function signalText(items, { days }) {
  if (items.length === 0) return `最近 ${days} 天没有捕获到信号。`
  const lines = [
    `最近 ${days} 天的信号 ${items.length} 条（只呈现事实，写不写由你判断）：`,
  ]
  for (const item of items) {
    lines.push('')
    const rule = item.rule ? ` · ${item.rule}` : ''
    lines.push(`- ${item.id} [${item.kind}${rule}] ${item.at}`)
    lines.push(`  原文：${item.quote}`)
    if (item.before) lines.push(`  上文：${item.before}`)
    if (item.after) lines.push(`  下文：${item.after}`)
  }
  lines.push('')
  lines.push('要记就当场写：印象用 user_impression {action:"observe"}，成长层用 persona_grow {action:"append"}。')
  lines.push('不记也行——这里只是回看，不欠账。')
  return lines.join('\n')
}

export function apply(ctx, config = {}) {
  const base = config.baseDir ? String(config.baseDir) : join(homedir(), '.dsh')
  const dir = config.candidatesDir ? String(config.candidatesDir) : join(base, 'memory-reflection')
  const impressionPath = config.impressionPath
    ? String(config.impressionPath)
    : join(base, 'user-impression', 'impression.json')
  const personaPath = config.personaPath
    ? String(config.personaPath)
    : join(base, 'persona-card', 'persona.json')
  const shownPath = config.shownPath ? String(config.shownPath) : join(dir, 'signals-shown.jsonl')

  // 轮开始时拍记忆快照：之后比对内容是否变了，变了就不再提示。
  // 不用时间戳/mtime——设置页改别的字段也会动 mtime，会误抑制。
  let turnSnapshot = null
  const capturer = createCapturer({ ctx, dir })

  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('session/event', (session, event) => {
      if (event?.type === 'turn/start') {
        turnSnapshot = snapshotMemory({ impressionPath, personaPath })
        return
      }
      // 捕获器内部：只在 turn/end（completed）检查本轮并落盘，其余事件只做缓冲。
      capturer.onEvent(session, event)
    }), 'memory-reflection: capture')
  }

  // 触发提示：同一模式 30 天内 ≥2 次时，给一行事实；出现一次即消费，7 天内不重复。
  // 这轮已经写过（成长层文本或印象条目变了）就不再提。
  if (ctx.systemPrompt?.section) {
    ctx.effect(() => ctx.systemPrompt.section({
      name: 'memory-reflection-signal',
      order: 66,
      text: (context) => {
        try {
          if (isWorkerAgent(ctx, context?.agent)) return ''
          if (wroteSinceSnapshot({ impressionPath, personaPath }, turnSnapshot)) return ''
          const signals = collectSignals(readCandidates(dir))
          const hint = buildSignalHint(signals, readShown(shownPath))
          if (!hint) return ''
          appendShown(shownPath, hint.record)
          return hint.text
        } catch {
          return ''
        }
      },
    }), 'memory-reflection: signal hint')
  }

  const registerTool = (definition) => ctx.effect(
    () => ctx.tools.register(definition),
    `memory-reflection: tool ${definition.name}`,
  )

  const output = {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean' },
        message: { type: 'string' },
      },
      required: ['ok', 'message'],
    },
    render: (_args, value) => [{ type: 'text', text: value.message }],
  }

  // —— 信号回看 ——
  registerTool({
    name: 'memory_pending',
    description: '回看最近的记忆信号（默认最近 7 天、最多 10 条）。只呈现捕获到的原文与上下文，'
      + '不判断该不该写、不需要审批。看到值得记的就当场写：印象用 user_impression observe，'
      + '成长层用 persona_grow append；不记也不会欠账。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        days: { type: 'number', description: '回看天数，1-30，默认 7。' },
        limit: { type: 'number', description: '最多返回条数，1-50，默认 10。' },
      },
    },
    output,
    timeoutMs: 10000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (isWorkerAgent(ctx, exec?.agent)) {
        return { ok: false, message: '子代理不能查看记忆信号。' }
      }
      try {
        const days = Number.isFinite(Number(args?.days)) ? Number(args.days) : 7
        const limit = Number.isFinite(Number(args?.limit)) ? Number(args.limit) : 10
        const items = selectPending(readCandidates(dir), new Map(), { days, limit })
        return { ok: true, message: signalText(items, { days: Math.max(1, Math.min(30, Math.floor(days))) }) }
      } catch (error) {
        return { ok: false, message: `读取信号失败：${String(error?.message || error)}` }
      }
    },
  })
}
