/**
 * dsh-memory-reflection — 捕获逻辑（纯函数 + 可注入文件路径，零 LLM，只读）。
 *
 * 硬约束（写在这里，别违反）：
 * 1. 绝不回写会话 —— 不调用 Session 的 append 写入方法（thinking-guard 记录过：
 *    在别的 append 发布时重入会被拒）。本模块只读 session/event 事件，只把自己
 *    的候选单行追加到 JSONL 文件（fs.appendFileSync），从不碰会话写方法。
 * 2. worker 门控：subagent（session.header.origin === 'subagent'）或
 *    Agent Teams 里非 lead 的成员（tryMembership(agent).role !== 'lead'）
 *    一律跳过，子代理 / teammate 的对话不进候选。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { appendSharded, candidateId, MAX_LINE_BYTES } from './pool.js'

export { MAX_LINE_BYTES }

/** 候选落盘文件（可用 DSH_MEMORY_REFLECTION_FILE 覆盖）。 */
export const CANDIDATES_FILE = process.env.DSH_MEMORY_REFLECTION_FILE && process.env.DSH_MEMORY_REFLECTION_FILE.trim()
  ? path.resolve(process.env.DSH_MEMORY_REFLECTION_FILE)
  : path.join(os.homedir(), '.dsh', 'memory-reflection', 'candidates.jsonl')

/** 候选分片目录：分片轮转发生在这里。 */
export const CANDIDATES_DIR = path.dirname(CANDIDATES_FILE)
// 每个字段的字节预算，保证整行即使全中文也不会超 4KB。
const MAX_QUOTE_BYTES = 1600
const MAX_CONTEXT_BYTES = 800

/**
 * 去掉「引用/转述」再匹配：用户贴插件说明、贴别人原话时，里面的字面
 * 「以后都……」不是他的真话。2026-12-11 真实误报：把粘贴的技术说明抓成了偏好。
 * 只去掉三类：代码块/行内代码、带省略号的引号段、超长的引号段。
 * 短引号（如「以后都别这样」）保留——那多半是强调，不是转述。
 */
export function stripQuoted(text) {
  let s = String(text ?? '')
  s = s.replace(/```[\s\S]*?```/g, '（代码略）')
  s = s.replace(/`[^`\n]+`/g, '（代码略）')
  s = s.replace(/[“「『][^”」』\n]*[”」』]/g, (match) => {
    const inner = match.slice(1, -1)
    return inner.includes('…') || inner.includes('...') || inner.length > 12 ? '（引用略）' : match
  })
  s = s.replace(/"[^"\n]*"/g, (match) => {
    const inner = match.slice(1, -1)
    return inner.includes('…') || inner.includes('...') || inner.length > 12 ? '（引用略）' : match
  })
  return s
}

/**
 * 粗筛信号：命中用户原文即成为候选。
 * kind 用于下游归类；rule 记录命中的规则名，审批时看得出是哪条抓的。
 */
const SIGNALS = [
  // 明确偏好：“以后都”“从今以后”“永远”……
  { kind: 'preference', rule: 'preference-explicit', re: /以后都|从今以后|以后[^。！？!?；;\n]{0,12}都|永远|一直都要|一直要/ },
  // 以后要做的事（口语）：以后……记得 / 以后……要 / 下次别 / 从现在起
  { kind: 'preference', rule: 'future-habit', re: /以后[^。！？!?；;\n]{0,16}(记得|要|别|不许|不要)|今后[^。！？!?；;\n]{0,16}(记得|要|别)|从现在起|下次别|下一次别|之后都|往后都/ },
  // 明确边界：“不要……”“别……”“我不喜欢”“记住……”
  { kind: 'boundary', rule: 'boundary', re: /不要|别再|别这样|我不喜欢|我讨厌|不许|记住|请记住|要记住/ },
  // 对助手风格的反馈：“别这么客气”“你这次说得太满”……
  { kind: 'style-feedback', rule: 'style-feedback', re: /别这么客气|太客气|别客气|说得太满|太满|太绝对|别啰嗦|直接点|简洁点|别绕|说重点/ },
]

// 用户纠正（需搭配助手承认才算命中）。
const CORRECTION_RE = /不对|不是这样|你?错了|搞错|说错|记错|纠正|不应该/
// 助手承认并改做法。
const ACK_RE = /好的|好[，,。]|明白|了解|收到|你说得对|对[，,。]|我改|改过来|抱歉|重新|这就|没问题/

/** 按 UTF-8 字节数截断，保证不超预算。 */
export function fitBytes(str, maxBytes) {
  const s = String(str ?? '')
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s
  let out = ''
  let bytes = 0
  for (const ch of s) {
    const b = Buffer.byteLength(ch, 'utf8')
    if (bytes + b > maxBytes) break
    out += ch
    bytes += b
  }
  return out
}

/** 把消息 content blocks（或纯字符串）转成文本；只取 type === 'text' 的块。 */
export function blocksToText(blocks) {
  if (typeof blocks === 'string') return blocks.trim()
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const block of blocks) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

/**
 * 宿主注入的噪声不是用户说的话。
 * 2026-12-11 实测：runtime context 快照跟在用户消息后面进同一轮，被当成「下文」写进候选
 * （after = "Current runtime context. …"），而且它自己也可能命中「记住」这类规则——一律丢掉。
 */
const INJECTED_PATTERNS = [
  /^\s*Current runtime context/i,
  /This snapshot supersedes earlier runtime-context snapshots/i,
  /^\s*Time sampled while preparing/i,
  /^\s*Browser time zone for this request/i,
  /^\s*\[?model changed:/i,
  /^\s*\[SCHEDULE REMINDER/i,
  /^\s*⟪/,
]

export function isInjectedText(text) {
  const s = String(text ?? '').trim()
  if (!s) return true
  return INJECTED_PATTERNS.some((re) => re.test(s))
}

/** 从一个 session event 里抽出消息文本；非消息事件 / 注入噪声返回空串。 */
export function extractMessageText(event) {
  const data = event?.data
  if (!data) return ''
  let text = ''
  // user/message：data 即消息体（含 content）
  if (Array.isArray(data.content) || typeof data.content === 'string') {
    text = blocksToText(data.content)
  } else if (data.message) {
    // assistant/message：data.message.content
    text = blocksToText(data.message.content)
  }
  if (!text) return ''
  return isInjectedText(text) ? '' : text
}

/** 按句末标点 / 换行切句（保留标点）。 */
export function splitSentences(text) {
  const parts = String(text ?? '').split(/([。！？!?；;\n]+)/)
  const sentences = []
  for (let i = 0; i < parts.length; i += 2) {
    const seg = (parts[i] || '') + (parts[i + 1] || '')
    const s = seg.trim()
    if (s) sentences.push(s)
  }
  return sentences
}

function matchSignal(text, re) {
  const sentences = splitSentences(text)
  for (let i = 0; i < sentences.length; i++) {
    if (re.test(sentences[i])) {
      return {
        quote: sentences[i],
        before: i > 0 ? sentences[i - 1] : '',
        after: i < sentences.length - 1 ? sentences[i + 1] : '',
      }
    }
  }
  return null
}

/**
 * 检测一轮里是否有候选信号。
 * @param messages - [{ role: 'user' | 'assistant', text: string }, ...] 按时间序。
 * @returns { kind, quote, before, after } | null
 */
export function detectCandidate(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return null
  // 先剥掉引用/代码段，再匹配：转述不是用户的真话。
  const userText = stripQuoted(messages.filter((m) => m?.role === 'user').map((m) => m.text ?? '').join('\n'))
  const assistantText = messages.filter((m) => m?.role === 'assistant').map((m) => m.text ?? '').join('\n')

  for (const sig of SIGNALS) {
    const hit = matchSignal(userText, sig.re)
    if (hit) return { kind: sig.kind, rule: sig.rule, ...hit }
  }

  const correction = matchSignal(userText, CORRECTION_RE)
  if (correction && ACK_RE.test(assistantText)) {
    return { kind: 'correction', rule: 'correction-ack', ...correction }
  }

  return null
}

/** 组装候选记录（字段齐全：id / at / turn / session / kind / rule / quote / before / after）。 */
export function buildRecord({ at, turn, session, candidate }) {
  const record = {
    at: String(at ?? ''),
    turn: Number.isFinite(turn) ? turn : 0,
    session: String(session ?? ''),
    kind: String(candidate?.kind ?? ''),
    rule: String(candidate?.rule ?? ''),
    quote: fitBytes(String(candidate?.quote ?? ''), MAX_QUOTE_BYTES),
    before: fitBytes(String(candidate?.before ?? ''), MAX_CONTEXT_BYTES),
    after: fitBytes(String(candidate?.after ?? ''), MAX_CONTEXT_BYTES),
  }
  // id 用截断后的字段算，保证和落盘内容一致。
  return { id: candidateId(record), ...record }
}

/** 纯追加一条 JSON（单行）。超 4KB 不写。返回是否写入。 */
export function appendCandidate(filePath, record) {
  const line = JSON.stringify(record)
  if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) return false
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.appendFileSync(filePath, line + '\n', 'utf8')
  return true
}

function sessionId(session) {
  return session?.id ?? session?.header?.id ?? ''
}

/**
 * worker 门控：subagent 或 teammate 一律视为 worker，跳过。
 * 返回 true = 该会话是 worker，不应进候选。
 */
export function isWorkerSession(ctx, session) {
  if (!session) return false
  const id = sessionId(session)
  try {
    const teams = ctx?.get?.('agentTeams') ?? ctx?.agentTeams
    if (teams?.tryMembership) {
      const agents = ctx?.get?.('agents') ?? ctx?.agents
      const agent = agents?.get?.(id)
      const membership = teams.tryMembership(agent)
      if (membership) return membership.role !== 'lead'
    }
    return session?.header?.origin === 'subagent'
  } catch {
    return session?.header?.origin === 'subagent'
  }
}

/**
 * 创建一个捕获器（状态：每个会话一个「当前轮」缓冲）。
 * 按时间序喂 event；turn/start 清缓冲，user/assistant 累积文本，
 * turn/end（completed）检测并落盘。
 *
 * onCandidate：候选落盘后回调（Stage 2 自动再确认挂在这里）。同步异步都行，
 * 异常一律吞掉——自动路径出问题不能影响会话事件提交，候选本身已经落盘。
 */
export function createCapturer({ ctx = {}, dir = CANDIDATES_DIR, onCandidate } = {}) {
  const buffers = new Map()

  function reset(session) {
    const id = sessionId(session)
    if (id) buffers.delete(id)
  }

  function buffer(session, event) {
    const id = sessionId(session)
    if (!id) return
    const text = extractMessageText(event)
    if (!text) return
    const role = event.type === 'user/message' ? 'user' : 'assistant'
    let buf = buffers.get(id)
    if (!buf) {
      buf = { turn: event?.data?.turn, messages: [] }
      buffers.set(id, buf)
    }
    if (buf.turn == null && event?.data?.turn != null) buf.turn = event.data.turn
    buf.messages.push({ role, text })
  }

  function flush(session, event) {
    const id = sessionId(session)
    const buf = buffers.get(id)
    if (!buf) return
    buffers.delete(id)
    if (isWorkerSession(ctx, session)) return // worker 门控：不落盘
    const candidate = detectCandidate(buf.messages)
    if (!candidate) return
    const record = buildRecord({
      at: new Date().toISOString(),
      turn: event?.data?.turn ?? buf.turn ?? 0,
      session: id,
      candidate,
    })
    appendSharded(dir, record)
    try {
      const pending = onCandidate?.(record)
      if (pending && typeof pending.catch === 'function') pending.catch(() => {})
    } catch {
      // 自动路径失败：候选已落盘，留给人工审批。
    }
  }

  function onEvent(session, event) {
    try {
      if (!event) return
      const type = event.type
      if (type === 'turn/start') {
        reset(session)
        return
      }
      if (type === 'user/message' || type === 'assistant/message') {
        buffer(session, event)
        return
      }
      if (type === 'turn/end' && event?.data?.reason?.kind === 'completed') {
        flush(session, event)
      }
    } catch {
      // 观察者异常必须吞掉，不能影响会话事件提交。
    }
  }

  return { onEvent, _buffers: buffers }
}
