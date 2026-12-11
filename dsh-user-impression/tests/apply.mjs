/**
 * Offline Host wiring test for the impression plugin: routes, tool schema,
 * prompt-context registration, and observe/state/delete/settings flows.
 *
 * Run: node tests/apply.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('D:/MyApp/DSH_workspace/.user-impression-apply-test')
process.env.DSH_USER_IMPRESSION_DIR = root
fs.rmSync(root, { recursive: true, force: true })

const { apply } = await import('../index.js')

const routes = new Map()
const tools = new Map()
const contexts = new Map()
const disposers = []

const ctx = {
  effect(callback) {
    const disposer = callback()
    if (typeof disposer === 'function') disposers.push(disposer)
    return disposer
  },
  webServer: {
    register(route) {
      routes.set(route.path, route)
      return () => {}
    },
  },
  systemPrompt: {
    context(definition) {
      contexts.set(definition.name, definition)
      return () => {}
    },
  },
  tools: {
    register(definition) {
      tools.set(definition.name, definition)
      return () => {}
    },
  },
}

apply(ctx)

assert.deepEqual([...routes.keys()].sort(), [
  '/user-impression/api/config',
  '/user-impression/api/delete',
  '/user-impression/api/observe',
  '/user-impression/api/settings',
  '/user-impression/api/state',
  '/user-impression/api/update',
])
assert.equal(contexts.get('user-impression')?.order, 65)
assert.equal(contexts.get('user-impression').text(), '')
assert.deepEqual([...tools.keys()], ['user_impression'])

const tool = tools.get('user_impression')
assert.deepEqual(tool.parameters.required, ['action'])
assert.deepEqual(tool.output.schema.required, ['ok'])

function walkSchema(value, at) {
  if (!value || typeof value !== 'object') return
  if (Object.hasOwn(value, 'required')) {
    assert.ok(Array.isArray(value.required), `${at}.required must be an array`)
  }
  for (const [key, child] of Object.entries(value)) walkSchema(child, `${at}.${key}`)
}
walkSchema(tool.parameters, 'user_impression.parameters')
walkSchema(tool.output.schema, 'user_impression.output.schema')

function response() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers || {}
    },
    end(body) {
      this.body = body || ''
    },
  }
}

function request(body, method = 'POST') {
  const value = {
    method,
    url: '/user-impression/api/config',
    on(event, callback) {
      if (event === 'data') callback(Buffer.from(JSON.stringify(body)))
      if (event === 'end') callback()
      return value
    },
  }
  return value
}

const initial = response()
await routes.get('/user-impression/api/config').handler(
  { method: 'GET', url: '/user-impression/api/config' },
  initial,
)
const initialBody = JSON.parse(initial.body)
assert.equal(initial.status, 200)
assert.equal(initialBody.ok, true)
assert.equal(initialBody.preview, '')
assert.equal(initialBody.categories.length, 7)

const observed = response()
await routes.get('/user-impression/api/observe').handler(
  request({ category: 'style', text: '说话直接，喜欢先定目标。', confidence: 0.8 }),
  observed,
)
const observedBody = JSON.parse(observed.body)
assert.equal(observed.status, 200)
assert.equal(observedBody.ok, true)
assert.ok(observedBody.id)
assert.match(contexts.get('user-impression').text(), /说话直接/)

const state = response()
await routes.get('/user-impression/api/state').handler(
  request({ mood: '有点累但兴致高', focus: '收尾插件', needs: '确认省 token', ttlHours: 72 }),
  state,
)
const stateBody = JSON.parse(state.body)
assert.equal(state.status, 200)
assert.equal(stateBody.stateFresh, true)
assert.match(contexts.get('user-impression').text(), /最近的情绪/)

const read = await tool.execute({ action: 'read' })
assert.equal(read.ok, true)
assert.ok(read.preview.includes('说话直接'))
assert.ok(Array.isArray(read.entries) && read.entries.length === 1, 'read 必须返回逐条审计数据')
const readRow = read.entries[0]
assert.equal(readRow.text, '说话直接，喜欢先定目标。')
assert.equal(typeof readRow.id, 'string')
assert.equal(typeof readRow.confidence, 'number')
assert.equal(typeof readRow.stability, 'number')
assert.equal(typeof readRow.lastConfirmedAt, 'string')
assert.equal(readRow.visible, true)
const readText = tool.output.render({ action: 'read' }, read)[0].text
assert.ok(readText.includes(readRow.id), '渲染结果里必须看得见 id')
assert.match(readText, /confidence/)
assert.match(readText, /上次确认/)

const toolObserve = await tool.execute({
  action: 'observe',
  category: 'values',
  text: '重视诚实和边界。',
  confidence: 0.9,
})
assert.equal(toolObserve.ok, true)
assert.match(contexts.get('user-impression').text(), /重视诚实/)

const deleted = response()
await routes.get('/user-impression/api/delete').handler(
  request({ id: observedBody.id }),
  deleted,
)
assert.equal(deleted.status, 200)
assert.doesNotMatch(contexts.get('user-impression').text(), /说话直接/)

const settings = response()
await routes.get('/user-impression/api/settings').handler(
  request({ addressee: '用户', maxChars: 900 }),
  settings,
)
assert.equal(settings.status, 200)
assert.equal(JSON.parse(settings.body).maxChars, 900)

const invalid = response()
await routes.get('/user-impression/api/observe').handler(
  request({ category: 'style', text: '   ' }),
  invalid,
)
assert.equal(invalid.status, 400)

// Agent Teams：teammate 只读，read 仍允许
const teammateAgent = { id: 'agent-teammate' }
const leadAgent = { id: 'agent-lead' }
ctx.agentTeams = {
  tryMembership: (agent) => (agent === teammateAgent ? { role: 'teammate' } : { role: 'lead' }),
}
const deniedObserve = await tool.execute(
  { action: 'observe', category: 'style', text: 'teammate 不应写入。' },
  { agent: teammateAgent },
)
assert.equal(deniedObserve.ok, false)
assert.match(deniedObserve.error, /子代理不携带/)
assert.equal(contexts.get('user-impression').text({ agent: teammateAgent }), '')
assert.notEqual(contexts.get('user-impression').text({ agent: leadAgent }), '')
const teammateRead = await tool.execute({ action: 'read' }, { agent: teammateAgent })
assert.equal(teammateRead.ok, true)
const leadObserve = await tool.execute(
  { action: 'observe', category: 'style', text: 'lead 可以写入。' },
  { agent: leadAgent },
)
assert.equal(leadObserve.ok, true)

for (const disposer of disposers.reverse()) disposer()
fs.rmSync(root, { recursive: true, force: true })

console.log(JSON.stringify({
  ok: true,
  routes: [...routes.keys()],
  tool: tool.name,
  entriesAfterDelete: JSON.parse(settings.body).impression.entries.length,
}, null, 2))
