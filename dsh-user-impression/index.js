/**
 * Host half of @local/user-impression.
 *
 * Settings page: /user-impression/api/*
 * Prompt: one compact runtime context at order 65.
 * Tool: user_impression, so Xiao Yi can record what it learns as the
 * conversation continues.
 */
import {
  ensureImpression,
  readImpression,
  writeImpression,
  observe,
  compact,
  renewEntry,
  setState,
  deleteEntry,
  updateEntry,
  setSettings,
  renderImpression,
  impressionStatus,
  stabilityOf,
  effectiveConfidence,
  reviewDue,
  CATEGORIES,
} from './lib/impression.js'

export const name = 'user-impression'
export const inject = ['webServer', 'systemPrompt', 'tools', 'llm', 'agentDefaultModel', 'agents']

class ImpressionError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ImpressionError'
    this.code = code
  }
}

/**
 * 子代理门控：teammate 或普通 subagent 都算 worker。
 * worker 不注入印象、不暴露印象工具；lead / standalone 正常。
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
        reject(new ImpressionError('BODY_TOO_LARGE', '内容太大。'))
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
        reject(new ImpressionError('BAD_JSON', '请求体不是有效的 JSON。'))
      }
    })
    request.on('error', reject)
  })
}

function failure(error) {
  return {
    status: error instanceof ImpressionError ? 400 : 400,
    body: {
      ok: false,
      code: error?.code || 'ERROR',
      error: error?.message || String(error),
    },
  }
}

function statusPayload() {
  return { ok: true, ...impressionStatus() }
}

/**
 * 逐条审计数据：模型要维护衰减，必须看得见 id / confidence / stability /
 * lastConfirmedAt / 有效置信，否则"哪条该降分""哪条到了复习点"都只能猜。
 * 沉底条目也要返回（visible=false），否则沉下去就再也捞不回来。
 */
function auditEntries(now = Date.now()) {
  const impression = readImpression()
  return impression.entries.map((entry) => {
    const effective = effectiveConfidence(entry, now)
    const due = reviewDue(entry, now)
    return {
      id: entry.id,
      category: entry.category,
      text: entry.text,
      confidence: Number((Number(entry.confidence) || 0).toFixed(3)),
      stability: Number(stabilityOf(entry).toFixed(1)),
      lastConfirmedAt: entry.lastConfirmedAt,
      effectiveConfidence: Number(effective.toFixed(3)),
      visible: effective >= 0.5,
      reviewDueAt: due ? new Date(due.dueAt).toISOString() : '',
      reviewOverdueDays: due ? Number(due.overdueDays.toFixed(1)) : 0,
    }
  })
}

/**
 * 判断新观察和已有哪一条说的是「同一件事」，返回那条的 id（没有就 null）。
 *
 * 为什么用模型而不是向量：2026-12-02 实测了本机三个 embedding（bge-m3 / Qwen3-Embedding
 * / embeddinggemma），16 条真实印象两两 120 对——最像的那对（0.83）恰恰是两条**不同的事**
 * （"俏皮妹妹感的相处方式" vs "记忆判断权交给小忆"），而真正该合并的那对只有 0.67。
 * 向量算的是"话题近不近"，这里要的是"是不是同一个事实"，所以只能让模型读。
 * 开销可接受：印象卡不常改，且它本来就常驻上下文。
 */
async function judgeSameThing(ctx, entries, category, value) {
  const candidates = entries.filter((entry) => entry.category === category).slice(0, 12)
  if (candidates.length === 0 || !value) return null
  const list = candidates.map((entry, index) => `${index + 1}. ${entry.text}`).join('\n')
  const user = [
    '下面是已经记下的观察：',
    list,
    '',
    `新的观察：「${value}」`,
    '',
    '问：新观察和上面哪一条说的是**同一件事**？',
    '标准是同一件事实、同一个偏好、同一个习惯，只是措辞或细节不同；',
    '同一类但不同事的不算（比如两条都在讲工具偏好，但一条说"要可配置"、一条说"优先图形界面"，那是两件事）。',
    '',
    `只回答一个编号（1-${candidates.length}）或 NONE。不要解释，不要标点。`,
  ].join('\n')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 25000)
  try {
    const selection = ctx.agentDefaultModel?.currentSelection?.() || {}
    let text = ''
    for await (const chunk of ctx.llm.stream({
      provider: selection.provider,
      model: selection.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      system: '你只做一件事：判断两条观察是不是同一件事。只输出一个编号或 NONE。',
      maxTokens: 64,
      temperature: 0,
      signal: controller.signal,
    })) {
      if (chunk.type === 'text-delta') text += chunk.text
    }
    const match = String(text).trim().match(/^(\d+)$/)
    if (!match) return null
    const picked = candidates[Number(match[1]) - 1]
    return picked ? picked.id : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function apply(ctx) {
  ensureImpression()

  // 可选服务：memory-reflection 批准「新增印象 / 加固」时通过这里写入。
  // 只暴露最小面（分类白名单 + observe + reinforce），不把文件路径交出去，避免第二套写入逻辑。
  if (typeof ctx.provide === 'function') {
    const categories = CATEGORIES.map((entry) => entry.value)
    const allowed = new Set(categories)
    // ⚠️ 未接线（2026-12-11 重置）：唯一消费者是 memory-reflection 的 approve.js，
    // 而审批队列已下线。服务保留不动，但没有任何自动路径调用它；写入请走 user_impression 工具。
    ctx.provide('userImpression', {
      categories,
      observe(input) {
        const category = String(input?.category ?? '').trim()
        if (!allowed.has(category)) {
          throw new ImpressionError('BAD_CATEGORY', `未知的印象分类：${category || '(空)'}`)
        }
        const value = typeof input?.text === 'string' ? input.text.trim() : ''
        if (!value) throw new ImpressionError('BAD_TEXT', '印象内容不能为空。')
        const result = observe(readImpression(), {
          category,
          text: value,
          confidence: input?.confidence,
        })
        writeImpression(result.impression)
        return {
          entry: { id: result.entry.id, category: result.entry.category, text: result.entry.text },
          created: result.created === true,
          merged: result.merged === true,
        }
      },
      // 加固：走 observe 的稳定化曲线（拉长 stability、抬高 confidence），文本一个字不动。
      // 文本完全相同的合并走 observe 自己那条路，所以这里用 matchId 强制指向指定条目；
      // text 只当「这次拿什么证据确认的」记进 merge-log，不改条目内容。
      reinforce(input) {
        const id = String(input?.id ?? '').trim()
        if (!id) throw new ImpressionError('BAD_ID', '缺少印象 id。')
        const current = readImpression()
        const entry = current.entries.find((item) => item.id === id)
        if (!entry) throw new ImpressionError('BAD_ID', `找不到印象条目：${id}`)
        const evidence = typeof input?.text === 'string' ? input.text.trim() : ''
        const result = observe(current, {
          category: entry.category,
          text: evidence || entry.text,
          matchId: id,
        })
        writeImpression(result.impression)
        const stored = readImpression().entries.find((item) => item.id === id) || entry
        return {
          entry: {
            id: stored.id,
            category: stored.category,
            text: stored.text,
            stability: stored.stability,
            confidence: stored.confidence,
          },
          created: false,
          merged: true,
        }
      },
    })
  }

  const registerRoute = (path, handler) => ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path, handler }),
    `user-impression: ${path}`,
  )

  registerRoute('/user-impression/api/config', async (request, response) => {
    try {
      if (request.method !== 'GET') {
        response.writeHead(405, { allow: 'GET' })
        response.end()
        return
      }
      sendJson(response, 200, statusPayload())
    } catch (error) {
      const result = failure(error)
      sendJson(response, result.status, result.body)
    }
  })

  registerRoute('/user-impression/api/state', async (request, response) => {
    try {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      const body = await readJson(request)
      const next = setState(readImpression(), {
        mood: body.mood,
        focus: body.focus,
        needs: body.needs,
        ttlHours: body.ttlHours,
        clear: body.clear === true,
      })
      writeImpression(next)
      sendJson(response, 200, statusPayload())
    } catch (error) {
      const result = failure(error)
      sendJson(response, result.status, result.body)
    }
  })

  registerRoute('/user-impression/api/observe', async (request, response) => {
    try {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      const body = await readJson(request)
      const result = observe(readImpression(), {
        category: body.category,
        text: body.text,
        confidence: body.confidence,
      })
      writeImpression(result.impression)
      sendJson(response, 200, { ...statusPayload(), id: result.entry.id })
    } catch (error) {
      const failureResult = failure(error)
      sendJson(response, failureResult.status, failureResult.body)
    }
  })

  registerRoute('/user-impression/api/delete', async (request, response) => {
    try {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      const body = await readJson(request)
      if (typeof body.id !== 'string' || !body.id) throw new ImpressionError('BAD_ID', '缺少印象 id。')
      writeImpression(deleteEntry(readImpression(), body.id))
      sendJson(response, 200, statusPayload())
    } catch (error) {
      const result = failure(error)
      sendJson(response, result.status, result.body)
    }
  })

  registerRoute('/user-impression/api/update', async (request, response) => {
    try {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      const body = await readJson(request)
      if (typeof body.id !== 'string' || !body.id) throw new ImpressionError('BAD_ID', '缺少印象 id。')
      writeImpression(updateEntry(readImpression(), body.id, body))
      sendJson(response, 200, statusPayload())
    } catch (error) {
      const result = failure(error)
      sendJson(response, result.status, result.body)
    }
  })

  registerRoute('/user-impression/api/settings', async (request, response) => {
    try {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      const body = await readJson(request)
      writeImpression(setSettings(readImpression(), {
        addressee: body.addressee,
        maxChars: body.maxChars,
      }))
      sendJson(response, 200, statusPayload())
    } catch (error) {
      const result = failure(error)
      sendJson(response, result.status, result.body)
    }
  })

  ctx.effect(() => ctx.systemPrompt.context({
    name: 'user-impression',
    order: 65,
    text: (context) => (isWorkerAgent(ctx, context?.agent) ? '' : renderImpression(readImpression())),
  }), 'user-impression: prompt context')

  ctx.effect(() => ctx.tools.register({
    name: 'user_impression',
    description: '维护小忆对老大（用户）的印象。action=read 读取当前印象（含逐条 id、confidence、stability、上次确认时间、有效置信和复习状态，沉底条目也会列出）；action=observe 记录一条稳定观察（category, text, confidence），文本与已有条目相同或指定 matchId 时走加固（涨 stability）；action=compact 把两条以上合并成一条（ids, text，写满 30 条时用它腾空间）；action=renew 续期一条（id，只刷新确认时间，不涨 stability/confidence，适合"这条还成立但不用加固"）；action=set_state 记录最近的情绪/关注点/需要（ttlHours，默认 72 小时）；action=forget 删除一条；action=update 修改一条（改内容/换分类/提高 confidence 会重置衰减时钟，单纯降 confidence 不会）。30 条满了不再自动裁撤，observe 会报错并要求先 compact。只记录从对话中反复出现或明确表达的内容，不要把一次情绪当成人格标签，也不要记录敏感隐私。注意：遇到和已有条目对得上、这次又能验证的事，要主动 observe 再确认一次——别只管新建，让条目只管沉不管涨。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['read', 'observe', 'compact', 'renew', 'set_state', 'forget', 'update'],
          description: 'read | observe | compact | renew | set_state | forget | update',
        },
        category: {
          type: 'string',
          enum: CATEGORIES.map((entry) => entry.value),
          description: '观察分类：values/style/preference/background/pattern/boundary/relationship。',
        },
        text: {
          type: 'string',
          description: '一条具体的观察，写成“老大……”的事实描述，不超过 240 字。',
        },
        confidence: {
          type: 'number',
          description: '置信度 0.1–1；越像反复出现的稳定特征越高。默认 0.6。',
        },
        id: {
          type: 'string',
          description: 'renew/forget/update 使用的印象 id。',
        },
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'compact 使用：要合并的两条以上印象 id。',
        },
        mood: {
          type: 'string',
          description: 'set_state：老大最近的情绪，例如“有点累但兴致高”。',
        },
        focus: {
          type: 'string',
          description: 'set_state：老大最近在忙什么。',
        },
        needs: {
          type: 'string',
          description: 'set_state：老大最近需要什么。',
        },
        ttlHours: {
          type: 'integer',
          description: 'set_state：这条最近状态保留几小时，1–168，默认 72。',
        },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          preview: { type: 'string' },
          chars: { type: 'integer' },
          id: { type: 'string' },
          code: { type: 'string' },
          error: { type: 'string' },
          entries: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                category: { type: 'string' },
                text: { type: 'string' },
                confidence: { type: 'number' },
                stability: { type: 'number' },
                lastConfirmedAt: { type: 'string' },
                effectiveConfidence: { type: 'number' },
                visible: { type: 'boolean' },
                reviewDueAt: { type: 'string' },
                reviewOverdueDays: { type: 'number' },
              },
              required: [
                'id', 'category', 'text', 'confidence', 'stability', 'lastConfirmedAt',
                'effectiveConfidence', 'visible', 'reviewDueAt', 'reviewOverdueDays',
              ],
            },
          },
        },
        required: ['ok'],
      },
      render: (args, value) => {
        if (!value.ok) return [{ type: 'text', text: `印象更新失败：${value.error}` }]
        const parts = [value.message]
        // read 的结构化审计必须"渲染出来"，否则模型只看得到 message/preview。
        if (args?.action === 'read' && Array.isArray(value.entries) && value.entries.length > 0) {
          parts.push(value.entries.map((entry) => {
            const due = entry.reviewOverdueDays > 0 ? `超期 ${entry.reviewOverdueDays} 天` : '未到期'
            return `- ${entry.id}｜${entry.category}｜${entry.text}｜confidence ${entry.confidence}`
              + `｜S ${entry.stability}｜上次确认 ${entry.lastConfirmedAt.slice(0, 10)}`
              + `｜有效 ${entry.effectiveConfidence}｜${entry.visible ? '可见' : '沉底'}｜${due}`
          }).join('\n'))
        }
        if (value.preview) parts.push(value.preview)
        return [{ type: 'text', text: parts.join('\n\n') }]
      },
    },
    timeoutMs: 10000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const action = args?.action
      if (action !== 'read' && isWorkerAgent(ctx, exec?.agent)) {
        return { ok: false, error: '子代理不携带印象工具：不能写入印象卡。' }
      }
      try {
        if (action === 'read') {
          const status = impressionStatus()
          const entries = auditEntries()
          const hidden = entries.filter((entry) => !entry.visible).length
          const due = entries.filter((entry) => entry.visible && entry.reviewOverdueDays > 0).length
          return {
            ok: true,
            message: `当前印象约 ${status.chars} 字：共 ${entries.length} 条，可见 ${entries.length - hidden}，沉底 ${hidden}，到复习点 ${due} 条。`,
            preview: status.preview,
            chars: status.chars,
            entries,
          }
        }
        if (action === 'observe') {
          const current = readImpression()
          let matchId = null
          try {
            matchId = await judgeSameThing(
              ctx,
              current.entries,
              String(args?.category || 'style'),
              String(args?.text || '').trim(),
            )
          } catch {
            // 判断失败就当没有匹配：宁可多一条，也不误合并
          }
          const result = observe(current, {
            category: args?.category,
            text: args?.text,
            confidence: args?.confidence,
            matchId,
          })
          writeImpression(result.impression)
          const status = impressionStatus()
          return {
            ok: true,
            message: result.created
              ? '已记下一条新的印象。'
              : (result.merged ? '这条和已有的某条是同一件事，已合并更新。' : '已把这条印象的置信度更新。'),
            preview: status.preview,
            chars: status.chars,
            id: result.entry.id,
          }
        }
        if (action === 'compact') {
          const result = compact(readImpression(), { ids: args?.ids, text: args?.text, category: args?.category })
          writeImpression(result.impression)
          const status = impressionStatus()
          return {
            ok: true,
            message: `已合并 ${result.removed.length} 条印象 → 1 条，现在共 ${result.impression.entries.length} 条。`,
            preview: status.preview,
            chars: status.chars,
            id: result.entry.id,
          }
        }
        if (action === 'renew') {
          const result = renewEntry(readImpression(), String(args?.id || ''))
          writeImpression(result.impression)
          return {
            ok: true,
            message: `已续期：${result.entry.text}（确认时间已刷新，stability/confidence 未变）。`,
            id: result.entry.id,
          }
        }
        if (action === 'set_state') {
          const next = setState(readImpression(), {
            mood: args?.mood,
            focus: args?.focus,
            needs: args?.needs,
            ttlHours: args?.ttlHours,
          })
          writeImpression(next)
          const status = impressionStatus()
          return {
            ok: true,
            message: '已更新老大的最近状态。',
            preview: status.preview,
            chars: status.chars,
          }
        }
        if (action === 'forget') {
          if (typeof args?.id !== 'string' || !args.id) throw new ImpressionError('BAD_ID', '缺少印象 id。')
          writeImpression(deleteEntry(readImpression(), args.id))
          const status = impressionStatus()
          return { ok: true, message: '已删除这条印象。', preview: status.preview, chars: status.chars, id: args.id }
        }
        if (action === 'update') {
          if (typeof args?.id !== 'string' || !args.id) throw new ImpressionError('BAD_ID', '缺少印象 id。')
          writeImpression(updateEntry(readImpression(), args.id, {
            category: args?.category,
            text: args?.text,
            confidence: args?.confidence,
          }))
          const status = impressionStatus()
          return { ok: true, message: '已更新这条印象。', preview: status.preview, chars: status.chars, id: args.id }
        }
        return { ok: false, code: 'UNKNOWN_ACTION', error: `未知操作：${String(action)}` }
      } catch (error) {
        return { ok: false, code: error?.code || 'ERROR', error: error?.message || String(error) }
      }
    },
  }), 'user-impression: tool')

  // 子代理不带印象工具：在 agent 作用域里隐藏 user_impression。
  const restrictWorker = (agent) => {
    if (!isWorkerAgent(ctx, agent)) return
    try {
      agent?.ctx?.tools?.restrict?.({ deny: ['user_impression'] })
    } catch {
      // 旧版 DSH 没有 restrict 时，execute 里的门控仍会兜底。
    }
  }
  for (const agent of ctx.agents?.list?.() ?? []) restrictWorker(agent)
  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('agent/created', ({ agent }) => restrictWorker(agent)))
  }
}
