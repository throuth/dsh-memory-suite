/**
 * Offline Host wiring test for the persona card: route registration, schema,
 * save/preview behavior, and the injected prompt section.
 *
 * Run: node tests/apply.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('D:/MyApp/DSH_workspace/.persona-card-apply-test')
process.env.DSH_PERSONA_CARD_DIR = root
fs.rmSync(root, { recursive: true, force: true })

const { apply } = await import('../index.js')

const routes = new Map()
const sections = new Map()
const tools = new Map()
const disposers = []
let pausedFlag = false

const ctx = {
  effect(callback) {
    const disposer = callback()
    if (typeof disposer === 'function') disposers.push(disposer)
    return disposer
  },
  // fingerprint 服务：只用来测 paused 闸门
  get(name) {
    if (name !== 'memoryFingerprint') return undefined
    return { status: async () => ({ paused: pausedFlag }) }
  },
  webServer: {
    register(route) {
      routes.set(route.path, route)
      return () => {}
    },
  },
  systemPrompt: {
    section(definition) {
      sections.set(definition.name, definition)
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
  '/persona-card/api/config',
  '/persona-card/api/growth',
  '/persona-card/api/preview',
])
assert.equal(sections.get('persona-card')?.order, 5)
assert.match(sections.get('persona-card').text(), /伙伴的人设卡/)
const grow = tools.get('persona_grow')
assert.equal(grow.name, 'persona_grow')
assert.deepEqual(grow.parameters.required, ['text'])
const grown = await grow.execute({ text: '我发现自己越来越不愿意用空泛的安慰收尾。', reason: '复盘' })
assert.equal(grown.ok, true)
assert.match(sections.get('persona-card').text(), /成长层/)
assert.equal(fs.existsSync(path.join(root, 'growth-log.md')), true)

const growth = response()
await routes.get('/persona-card/api/growth').handler({ method: 'GET' }, growth)
const growthBody = JSON.parse(growth.body)
assert.equal(growth.status, 200)
assert.equal(growthBody.ok, true)
assert.equal(growthBody.injected, true)
assert.equal(growthBody.entryCount, 1)
assert.equal(growthBody.lastUpdated.length > 0, true)
assert.match(growthBody.entries[0].change, /空泛的安慰/)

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
    url: '/persona-card/api/config',
    on(event, callback) {
      if (event === 'data') callback(Buffer.from(JSON.stringify(body)))
      if (event === 'end') callback()
      return value
    },
  }
  return value
}

const initial = response()
await routes.get('/persona-card/api/config').handler(
  { method: 'GET', url: '/persona-card/api/config' },
  initial,
)
const initialBody = JSON.parse(initial.body)
assert.equal(initial.status, 200)
assert.equal(initialBody.ok, true)
assert.equal(initialBody.persona.name, '伙伴')
assert.equal(initialBody.thinkingLevels.length, 5)
assert.equal(initialBody.replyLengths.length, 3)
assert.ok(initialBody.chars > 0)
assert.equal(initialBody.growth.entryCount, 1)

const saved = response()
await routes.get('/persona-card/api/config').handler(
  request({ name: '阿忆', thinking: 5 }),
  saved,
)
const savedBody = JSON.parse(saved.body)
assert.equal(saved.status, 200)
assert.equal(savedBody.persona.name, '阿忆')
assert.equal(savedBody.persona.thinking, 5)
assert.match(sections.get('persona-card').text(), /阿忆的人设卡/)
assert.match(sections.get('persona-card').text(), /思考灵活度：5\/5/)

const emptyName = response()
await routes.get('/persona-card/api/config').handler(request({ name: '' }), emptyName)
assert.equal(emptyName.status, 400)
assert.equal(JSON.parse(emptyName.body).code, 'EMPTY_NAME')

const badThinking = response()
await routes.get('/persona-card/api/config').handler(request({ thinking: 9 }), badThinking)
assert.equal(badThinking.status, 400)
assert.equal(JSON.parse(badThinking.body).code, 'INVALID_THINKING')

const preview = response()
await routes.get('/persona-card/api/preview').handler(
  request({ name: '助手', thinking: 2 }),
  preview,
)
const previewBody = JSON.parse(preview.body)
assert.equal(preview.status, 200)
assert.match(previewBody.preview, /助手的人设卡/)
assert.equal(previewBody.chars, previewBody.preview.length)
assert.match(sections.get('persona-card').text(), /阿忆的人设卡/)

// 成长层新增：merge / delete（2026-12-08）
const grown2 = await grow.execute({ text: '另一条成长。', reason: '测试' })
assert.equal(grown2.ok, true)
const mergedGrowth = await grow.execute({
  action: 'merge',
  sources: ['我发现自己越来越不愿意用空泛的安慰收尾。', '另一条成长。'],
  text: '合并后的成长。',
  reason: '同一件事',
})
assert.equal(mergedGrowth.ok, true)
assert.equal(mergedGrowth.action, 'merge')
assert.match(sections.get('persona-card').text(), /合并后的成长/)
const deletedGrowth = await grow.execute({ action: 'delete', text: '合并后的成长。', reason: '已内化' })
assert.equal(deletedGrowth.ok, true)
assert.equal(deletedGrowth.action, 'delete')
assert.doesNotMatch(sections.get('persona-card').text(), /合并后的成长/)

// 整段替换（人设净零，2026-12-11）：空成长层是首条例外
const replaced = await grow.execute({ action: 'replace', text: '- 净零测试：先压缩再替换。', reason: '测试净零' })
assert.equal(replaced.ok, true)
assert.equal(replaced.action, 'replace')
assert.equal(replaced.replace.before, 0)
assert.equal(replaced.replace.changed, true)
assert.match(replaced.replace.backup, /^persona\.json\.bak-\d{8}-\d{6}(-\d+)?$/)
assert.equal(fs.existsSync(path.join(root, replaced.replace.backup)), true)
assert.match(sections.get('persona-card').text(), /先压缩再替换/)

// 变长被拒
const longerReplace = await grow.execute({
  action: 'replace',
  text: '- 净零测试：先压缩再替换。\n- 又加一条。',
  reason: '测试',
})
assert.equal(longerReplace.ok, false)
assert.match(longerReplace.error, /人设净零/)

// 变短通过，并记下谁进谁出
const shorterReplace = await grow.execute({ action: 'replace', text: '- 压缩后的条目。', reason: '压缩' })
assert.equal(shorterReplace.ok, true)
assert.deepEqual(shorterReplace.replace.removed, ['净零测试：先压缩再替换。'])
assert.deepEqual(shorterReplace.replace.added, ['压缩后的条目。'])
assert.match(sections.get('persona-card').text(), /压缩后的条目/)

// 内容没变 → 不写、不备份
const sameReplace = await grow.execute({ action: 'replace', text: '- 压缩后的条目。', reason: '重复调用' })
assert.equal(sameReplace.ok, true)
assert.equal(sameReplace.replace.changed, false)
assert.equal(sameReplace.replace.backup, '')

// paused 闸门已移除（2026-12-11 重置）：fingerprint 服务即使报告 paused，替换也照常可用
pausedFlag = true
const replaceWhilePaused = await grow.execute({ action: 'replace', text: '- 暂停已拆。', reason: '验证闸门已拆' })
assert.equal(replaceWhilePaused.ok, true)
assert.match(sections.get('persona-card').text(), /暂停已拆/)
pausedFlag = false

// 三段式 + retire + compact（2026-12-11 重置）
function seedGrowth(text) {
  const file = path.join(root, 'persona.json')
  const persona = JSON.parse(fs.readFileSync(file, 'utf8'))
  persona.growth = text
  fs.writeFileSync(file, `${JSON.stringify(persona, null, 2)}\n`, 'utf8')
}

seedGrowth(Array.from({ length: 6 }, (_, index) => `- 旧条目${index + 1}：` + '内容'.repeat(60)).join('\n'))
assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'persona.json'), 'utf8')).growth.length > 700)

// 不带 retire：拒绝，并告知还差几字
const throttleRejected = await grow.execute({ text: '超额追加。', reason: '测试' })
assert.equal(throttleRejected.ok, false)
assert.match(throttleRejected.error, /超过自由额度 700 字/)
assert.match(throttleRejected.error, /至少腾出 \d+ 字/)

// 带 retire：成功，并回报移出了哪条
const retiredAppend = await grow.execute({
  text: '超额追加。',
  reason: '测试',
  retire: [`旧条目1：${'内容'.repeat(60)}`],
})
assert.equal(retiredAppend.ok, true)
assert.equal(retiredAppend.retired.length, 1)
assert.doesNotMatch(retiredAppend.growth, /旧条目1：/)
assert.match(retiredAppend.growth, /超额追加/)

// compact：合并多条且总长不增
const beforeCompact = retiredAppend.chars
const compactedGrowth = await grow.execute({
  action: 'compact',
  sources: [`旧条目2：${'内容'.repeat(60)}`, `旧条目3：${'内容'.repeat(60)}`],
  text: '合并后的压缩条目。',
  reason: '压缩测试',
})
assert.equal(compactedGrowth.ok, true)
assert.ok(compactedGrowth.combine.after < beforeCompact)
assert.equal(compactedGrowth.combine.removed.length, 2)
assert.match(sections.get('persona-card').text(), /合并后的压缩条目/)

// compact 变长要拒绝
const growCompact = await grow.execute({
  action: 'compact',
  sources: [`旧条目4：${'内容'.repeat(60)}`, `旧条目5：${'内容'.repeat(60)}`],
  text: '这条合并文本故意写得非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常长',
  reason: '测试',
})
assert.equal(growCompact.ok, false)
assert.match(growCompact.error, /总长不增/)

// worker 也不能整段替换
const workerReplace = await grow.execute(
  { action: 'replace', text: '- 子代理。', reason: '测试' },
  { agent: { session: { header: { origin: 'subagent' } } } },
)
assert.equal(workerReplace.ok, false)
assert.match(workerReplace.error, /子代理不携带/)

// 注入上限放宽到 400–2400
const wide = response()
await routes.get('/persona-card/api/config').handler(request({ maxChars: 2400 }), wide)
assert.equal(JSON.parse(wide.body).persona.maxChars, 2400)
const tooWide = response()
await routes.get('/persona-card/api/config').handler(request({ maxChars: 2401 }), tooWide)
assert.equal(tooWide.status, 400)
assert.equal(JSON.parse(tooWide.body).code, 'INVALID_MAX_CHARS')

// Agent Teams：teammate 只读，lead 正常
const teammateAgent = { id: 'agent-teammate' }
const leadAgent = { id: 'agent-lead' }
ctx.agentTeams = {
  tryMembership: (agent) => (agent === teammateAgent ? { role: 'teammate' } : { role: 'lead' }),
}
const deniedGrowth = await grow.execute({ text: 'teammate 不应写入。' }, { agent: teammateAgent })
assert.equal(deniedGrowth.ok, false)
assert.match(deniedGrowth.error, /子代理不携带/)
assert.equal(sections.get('persona-card').text({ agent: teammateAgent }), '')
assert.match(sections.get('persona-card').text({ agent: leadAgent }), /人设卡/)
const leadGrowth = await grow.execute({ text: 'lead 写入的测试条目。', reason: '测试' }, { agent: leadAgent })
assert.equal(leadGrowth.ok, true)
const cleanedGrowth = await grow.execute({ action: 'delete', text: 'lead 写入的测试条目。', reason: '测试' }, { agent: leadAgent })
assert.equal(cleanedGrowth.ok, true)

for (const disposer of disposers.reverse()) disposer()
fs.rmSync(root, { recursive: true, force: true })

console.log(JSON.stringify({
  ok: true,
  routes: [...routes.keys()],
  tools: [...tools.keys()],
  section: 'persona-card',
  savedName: savedBody.persona.name,
  chars: initialBody.chars,
  growth: grown.chars,
}, null, 2))
