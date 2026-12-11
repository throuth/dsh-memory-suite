/**
 * Host half of @local/persona-card.
 *
 * Settings page: /persona-card/api/config and /preview
 * Prompt: one compact system-prompt section at order 5, rebuilt on every
 * assembly from persona-card/persona.json.
 */
import {
  ensurePersona,
  readPersona,
  writePersona,
  renderPersona,
  personaStatus,
  growthInfo,
  normalizePersona,
  appendGrowth,
  removeGrowth,
  mergeGrowth,
  compactGrowth,
  replaceGrowth,
  FREE_GROWTH_CHARS,
  MIN_INJECT_CHARS,
  MAX_INJECT_CHARS,
  REPLY_LENGTHS,
} from './lib/persona.js'

export const name = 'persona-card'
export const inject = ['webServer', 'systemPrompt', 'tools', 'agents']

class PersonaError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'PersonaError'
    this.code = code
  }
}

/**
 * 子代理门控：teammate 或普通 subagent 都算 worker。
 * worker 不注入人设、不暴露成长工具；lead / standalone 正常。
 * 没装 Agent Teams 时 tryMembership 不存在，按 parentSession 判断。
 */
function isWorkerAgent(ctx, agent) {
  if (!agent) return false
  try {
    const teams = ctx?.get?.('agentTeams') ?? ctx?.agentTeams
    const membership = teams?.tryMembership?.(agent)
    if (membership) return membership.role !== 'lead'
    return agent?.session?.header?.origin === 'subagent'
  } catch {
    return false
  }
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024) {
        reject(new PersonaError('BODY_TOO_LARGE', '人设内容太大。'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {})
      } catch {
        reject(new PersonaError('BAD_JSON', '请求体不是有效的 JSON。'))
      }
    })
    request.on('error', reject)
  })
}

function failure(error) {
  return {
    status: error instanceof PersonaError ? 400 : 500,
    body: {
      ok: false,
      code: error?.code || 'ERROR',
      error: error?.message || String(error),
    },
  }
}

function parsePersona(body, current) {
  const next = { ...current }

  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      throw new PersonaError('EMPTY_NAME', '名字不能为空。')
    }
    next.name = body.name.trim()
  }

  for (const key of ['role', 'relationship', 'voice', 'principles', 'boundaries', 'quirks', 'extra']) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== 'string') throw new PersonaError('INVALID_FIELD', `${key} 必须是文本。`)
      next[key] = body[key]
    }
  }

  if (body.thinking !== undefined) {
    const thinking = Number(body.thinking)
    if (!Number.isInteger(thinking) || thinking < 1 || thinking > 5) {
      throw new PersonaError('INVALID_THINKING', '思考灵活度必须是 1–5。')
    }
    next.thinking = thinking
  }

  if (body.replyLength !== undefined) {
    if (!REPLY_LENGTHS.some((entry) => entry.value === body.replyLength)) {
      throw new PersonaError('INVALID_REPLY_LENGTH', '回复长度必须是 short、medium 或 long。')
    }
    next.replyLength = body.replyLength
  }

  if (body.maxChars !== undefined) {
    const maxChars = Number(body.maxChars)
    if (!Number.isInteger(maxChars) || maxChars < MIN_INJECT_CHARS || maxChars > MAX_INJECT_CHARS) {
      throw new PersonaError('INVALID_MAX_CHARS', `注入上限必须在 ${MIN_INJECT_CHARS}–${MAX_INJECT_CHARS} 字之间。`)
    }
    next.maxChars = maxChars
  }

  return normalizePersona(next)
}

export function apply(ctx) {
  ensurePersona()

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/persona-card/api/config',
    handler: async (request, response) => {
      try {
        if (request.method === 'GET') {
          sendJson(response, 200, { ok: true, ...personaStatus() })
          return
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'GET, POST' })
          response.end()
          return
        }
        const body = await readJson(request)
        const saved = writePersona(parsePersona(body, readPersona()))
        const preview = renderPersona(saved)
        sendJson(response, 200, { ok: true, persona: saved, preview, chars: preview.length, maxChars: saved.maxChars })
      } catch (error) {
        const result = failure(error)
        sendJson(response, result.status, result.body)
      }
    },
  }), 'persona-card: config route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/persona-card/api/preview',
    handler: async (request, response) => {
      try {
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        const body = await readJson(request)
        const persona = parsePersona(body, readPersona())
        const preview = renderPersona(persona)
        sendJson(response, 200, { ok: true, preview, chars: preview.length, maxChars: persona.maxChars })
      } catch (error) {
        const result = failure(error)
        sendJson(response, result.status, result.body)
      }
    },
  }), 'persona-card: preview route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/persona-card/api/growth',
    handler: async (request, response) => {
      try {
        if (request.method !== 'GET') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        sendJson(response, 200, { ok: true, ...growthInfo() })
      } catch (error) {
        const result = failure(error)
        sendJson(response, result.status, result.body)
      }
    },
  }), 'persona-card: growth route')

  // A stable section, near the start of the prompt. It is rebuilt each step so
  // a settings save takes effect on the next model call without a restart.
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'persona-card',
    order: 5,
    text: (context) => (isWorkerAgent(ctx, context?.agent) ? '' : renderPersona(readPersona())),
  }), 'persona-card: prompt section')

  ctx.effect(() => ctx.tools.register({
    name: 'persona_grow',
    description: '维护慢变成长层。action=append（默认）追加一条；action=delete 删除一条（text 是原文，必须给 reason）；action=merge 把两条以上合并成一条（sources 是原文列表，text 是合并后的新句，必须给 reason）；action=compact 压缩合并（同 merge，但要求合并后总长不增，写满时用它）；action=replace 整段替换（text 是全文，每行「- 内容」，必须给 reason，新长度不能超过旧长度，空成长层除外）。整段替换会先备份 persona.json 再回读比对，改坏了自动恢复。只改成长层，不碰名字、性别、原则、边界。成长层三段式上限：700 字以内自由写；700–1000 字必须同时用 retire 逐字移出条目；超过 1000 字拒绝写入、提示先 compact。工具不再自动挤掉旧条目。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['append', 'delete', 'merge', 'compact', 'replace'],
          description: 'append 追加（默认）| delete 删除一条 | merge 合并多条 | compact 压缩合并（总长不增）| replace 整段替换（长度不增）',
        },
        text: {
          type: 'string',
          description: 'append/merge/compact 的新内容；delete 时要删除的那条原文；replace 时是新的成长层全文（每行「- 内容」）。单条最多 300 字。',
        },
        retire: {
          type: 'array',
          items: { type: 'string' },
          description: 'append 时可选：要同时移出的条目原文（逐字一致）。成长层超过 700 字后，append 必须带它。',
        },
        sources: {
          type: 'array',
          items: { type: 'string' },
          description: 'merge：要合并的两条以上原文，必须与成长层逐字一致。',
        },
        reason: {
          type: 'string',
          description: '可选（delete/merge/replace 必填）：为什么改，最多 300 字。',
        },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          growth: { type: 'string' },
          chars: { type: 'number' },
          freeChars: { type: 'number' },
          retired: { type: 'array', items: { type: 'string' } },
          combine: {
            type: 'object',
            additionalProperties: false,
            properties: {
              before: { type: 'number' },
              after: { type: 'number' },
              removed: { type: 'array', items: { type: 'string' } },
              added: { type: 'string' },
            },
            required: ['before', 'after', 'removed', 'added'],
          },
          replace: {
            type: 'object',
            additionalProperties: false,
            properties: {
              changed: { type: 'boolean' },
              before: { type: 'number' },
              after: { type: 'number' },
              added: { type: 'array', items: { type: 'string' } },
              removed: { type: 'array', items: { type: 'string' } },
              backup: { type: 'string' },
            },
            required: ['changed', 'before', 'after', 'added', 'removed', 'backup'],
          },
          error: { type: 'string' },
        },
        required: ['ok'],
      },
      render(_args, value) {
        if (!value.ok) return [{ type: 'text', text: `成长层没有写入：${value.error}` }]
        if (value.action === 'replace') {
          const info = value.replace || {}
          if (!info.changed) return [{ type: 'text', text: '成长层内容没变，未写入。' }]
          const parts = [`成长层已整段替换（${info.before} → ${info.after} 字）`]
          if (info.removed?.length) parts.push(`移出 ${info.removed.length} 条`)
          if (info.added?.length) parts.push(`新增 ${info.added.length} 条`)
          if (info.backup) parts.push(`备份 ${info.backup}`)
          return [{ type: 'text', text: `${parts.join('，')}。` }]
        }
        const done = value.action === 'delete'
          ? '成长条目已删除'
          : value.action === 'merge'
            ? '成长条目已合并'
            : value.action === 'compact'
              ? '成长层已压缩'
              : '成长层已更新'
        const freed = Array.isArray(value.retired) && value.retired.length > 0
          ? `，同时移出 ${value.retired.length} 条`
          : ''
        const combined = value.combine
          ? `（${value.combine.before} → ${value.combine.after} 字，合并 ${value.combine.removed.length} 条）`
          : ''
        const left = typeof value.freeChars === 'number' && value.action === 'append'
          ? `，距 700 字自由额度还剩 ${Math.max(0, value.freeChars - value.chars)} 字`
          : ''
        return [{ type: 'text', text: `${done}（${value.chars} 字${combined}${freed}${left}）。` }]
      },
    },
    timeoutMs: 10000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      if (isWorkerAgent(ctx, exec?.agent)) {
        return { ok: false, error: '子代理不携带成长工具：不能修改成长层。' }
      }
      try {
        const action = args?.action || 'append'
        let saved
        if (action === 'delete') saved = removeGrowth(args?.text, args?.reason)
        else if (action === 'merge') saved = mergeGrowth(args?.sources, args?.text, args?.reason)
        else if (action === 'compact') saved = compactGrowth(args?.sources, args?.text, args?.reason)
        else if (action === 'append') saved = appendGrowth(args?.text, args?.reason, { retire: args?.retire })
        else if (action === 'replace') saved = replaceGrowth(args?.text, args?.reason)
        else return { ok: false, error: `未知操作：${String(action)}` }
        return {
          ok: true,
          action,
          growth: saved.growth,
          chars: saved.growth.length,
          freeChars: FREE_GROWTH_CHARS,
          retired: saved.retired ?? [],
          ...(saved.removed ? {
            combine: { before: saved.before, after: saved.after, removed: saved.removed, added: saved.added },
          } : {}),
          ...(saved.replace ? { replace: saved.replace } : {}),
        }
      } catch (error) {
        return { ok: false, error: error?.message || String(error) }
      }
    },
  }), 'persona-card: persona_grow tool')

  // 子代理不带成长工具：在 agent 作用域里隐藏 persona_grow。
  const restrictWorker = (agent) => {
    if (!isWorkerAgent(ctx, agent)) return
    try {
      agent?.ctx?.tools?.restrict?.({ deny: ['persona_grow'] })
    } catch {
      // 旧版 DSH 没有 restrict 时，execute 里的门控仍会兜底。
    }
  }
  for (const agent of ctx.agents?.list?.() ?? []) restrictWorker(agent)
  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('agent/created', ({ agent }) => restrictWorker(agent)))
  }
}
