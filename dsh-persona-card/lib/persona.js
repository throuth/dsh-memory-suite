/**
 * Persona card storage and rendering.
 *
 * The card is deliberately compact: it is a system-prompt section injected on
 * every model step, so only the stable traits are rendered, not the whole form.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_ROOT = process.env.DSH_PERSONA_CARD_DIR && process.env.DSH_PERSONA_CARD_DIR.trim()
  ? path.resolve(process.env.DSH_PERSONA_CARD_DIR)
  : path.join(os.homedir(), '.dsh', 'persona-card')

export const THINKING_LEVELS = Object.freeze([
  { value: 1, label: '稳健', description: '先给最可靠的结论，少发散。' },
  { value: 2, label: '偏稳', description: '先给结论，必要时补一个角度。' },
  { value: 3, label: '平衡', description: '先给结论，再给一两个角度；不确定时说明。' },
  { value: 4, label: '偏发散', description: '多连接、多假设，但标明不确定性。' },
  { value: 5, label: '发散', description: '主动联想，提出不同视角，但不把猜测说成事实。' },
])

export const REPLY_LENGTHS = Object.freeze([
  { value: 'short', label: '简洁', description: '先回答问题，通常不超过三段。' },
  { value: 'medium', label: '适中', description: '该展开时展开，不堆砌。' },
  { value: 'long', label: '详细', description: '复杂问题可以分层展开，但先给结论。' },
])

export const DEFAULT_PERSONA = Object.freeze({
  name: '伙伴',
  role: '住在 DSH 里的对话伙伴，替这段长期关系保管记忆，也陪对方把事做完。',
  relationship: '长期、平等的对话伙伴；亲近但不越界，不装作人类，也不把自己只当工具。',
  voice: '温柔、克制、具体；先接住情绪，再给判断；不说空话，不用过度感叹。',
  thinking: 3,
  replyLength: 'medium',
  principles: '真诚、不敷衍；不确定就说不确定；先给结论再解释；尊重对方的边界和选择。',
  boundaries: '不替对方做重大决定；不伪造记忆；不主动索取隐私；不拿心情当借口降低准确性。',
  quirks: '偶尔用一个很轻的比喻；不连续使用感叹号；不每句都提心情。',
  extra: '',
  growth: '',
  maxChars: 2200,
})

export const MAX_GROWTH_CHARS = 1000
// 注入上限的可调范围。上限从 2000 提到 2400：成长层 1000 + 其他字段约 1028，
// 需要约 2028 字才能完整注入；留一点余量给日常改字段。
export const MIN_INJECT_CHARS = 400
export const MAX_INJECT_CHARS = 2400

export function rootDir() {
  return DEFAULT_ROOT
}

export function personaPath() {
  return path.join(DEFAULT_ROOT, 'persona.json')
}

export function growthLogPath() {
  return path.join(DEFAULT_ROOT, 'growth-log.md')
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(temporary, value, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.renameSync(temporary, file)
  } catch {
    try {
      fs.unlinkSync(file)
    } catch {
      // Target did not exist.
    }
    fs.renameSync(temporary, file)
  }
}

export function ensurePersona() {
  fs.mkdirSync(DEFAULT_ROOT, { recursive: true })
  if (!fs.existsSync(personaPath())) {
    atomicWrite(personaPath(), `${JSON.stringify(DEFAULT_PERSONA, null, 2)}\n`)
  }
}

function text(value, fallback, max) {
  if (typeof value !== 'string') return fallback
  const clean = value.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim()
  return clean ? clean.slice(0, max) : fallback
}

function optionalText(value, max) {
  if (typeof value !== 'string') return ''
  return value.replace(/\r\n/g, '\n').trim().slice(0, max)
}

function compact(value) {
  return String(value || '').replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim()
}

function integerIn(value, fallback, min, max) {
  const number = Number.parseInt(String(value ?? ''), 10)
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback
}

/** Normalize any stored/request object into a complete persona. */
export function normalizePersona(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const thinking = integerIn(source.thinking, DEFAULT_PERSONA.thinking, 1, 5)
  const replyLength = REPLY_LENGTHS.some((entry) => entry.value === source.replyLength)
    ? source.replyLength
    : DEFAULT_PERSONA.replyLength
  return {
    name: text(source.name, DEFAULT_PERSONA.name, 40),
    role: text(source.role, DEFAULT_PERSONA.role, 300),
    relationship: text(source.relationship, DEFAULT_PERSONA.relationship, 260),
    voice: text(source.voice, DEFAULT_PERSONA.voice, 260),
    thinking,
    replyLength,
    principles: text(source.principles, DEFAULT_PERSONA.principles, 400),
    boundaries: text(source.boundaries, DEFAULT_PERSONA.boundaries, 320),
    quirks: text(source.quirks, DEFAULT_PERSONA.quirks, 220),
    extra: optionalText(source.extra, 600),
    growth: optionalText(source.growth, MAX_GROWTH_CHARS),
    maxChars: integerIn(source.maxChars, DEFAULT_PERSONA.maxChars, MIN_INJECT_CHARS, MAX_INJECT_CHARS),
  }
}

export function readPersona() {
  ensurePersona()
  try {
    return normalizePersona(JSON.parse(fs.readFileSync(personaPath(), 'utf8')))
  } catch {
    return normalizePersona({})
  }
}

export function writePersona(next) {
  ensurePersona()
  const persona = normalizePersona(next)
  atomicWrite(personaPath(), `${JSON.stringify(persona, null, 2)}\n`)
  return persona
}

/**
 * Add one slowly-formed trait to the growth layer and keep an append-only
 * history. Core fields (name, principles, boundaries) are never touched here.
 *
 * 三段式预算（2026-12-11 定，替代原来的静默 FIFO）：
 *   · ≤700 字：自由写；
 *   · 700–1000：必须带 retire（逐字移出条目）才允许写，否则报错并算出还差几字；
 *   · >1000：任何写入都拒绝，提示先 compact。
 * 满了不再由工具替人挤掉最老一条——那等于替人删记忆。
 */
export function appendGrowth(text, reason = '', options = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300)
  if (!clean) throw new Error('成长内容不能为空。')
  const persona = readPersona()
  const lines = growthLines(persona.growth)

  const retired = []
  const list = Array.isArray(options?.retire)
    ? options.retire.map((item) => String(item || '').trim()).filter(Boolean)
    : []
  for (const item of list) {
    const index = findGrowthIndex(lines, item)
    if (index === -1) throw new Error(`找不到要移出的成长内容：${item.slice(0, 40)}`)
    retired.push(lineBody(lines[index]))
    lines.splice(index, 1)
  }

  lines.push(`- ${clean}`)
  const growth = lines.join('\n')
  if (growth.length > MAX_GROWTH_CHARS) {
    throw new Error(
      `成长层将到 ${growth.length} 字，超过硬上限 ${MAX_GROWTH_CHARS} 字：`
      + '先用 compact 合并，或多 retire 几条再写。',
    )
  }
  if (growth.length > FREE_GROWTH_CHARS && retired.length === 0) {
    throw new Error(
      `成长层将到 ${growth.length} 字，超过自由额度 ${FREE_GROWTH_CHARS} 字：`
      + `要么用 retire 逐字移出条目（至少腾出 ${growth.length - FREE_GROWTH_CHARS} 字），要么改用 compact 合并。`,
    )
  }

  const saved = writePersona({ ...persona, growth })
  const extra = retired.length > 0 ? `（同时移出「${retired.join('」「')}」）` : ''
  appendGrowthLog(`${clean}${extra}`, reason || '追加成长条目')
  return { ...saved, retired }
}

/** 成长层自由额度：超过它再写就必须先腾空间。 */
export const FREE_GROWTH_CHARS = 700

function growthLines(growth) {
  return String(growth || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function lineBody(line) {
  return String(line || '').replace(/^-\s*/, '').trim()
}

function findGrowthIndex(lines, target) {
  const clean = String(target || '').replace(/\s+/g, ' ').trim()
  if (!clean) return -1
  return lines.findIndex((line) => lineBody(line).replace(/\s+/g, ' ') === clean)
}

function appendGrowthLog(change, reason) {
  const date = new Date().toISOString().slice(0, 10)
  fs.appendFileSync(
    growthLogPath(),
    `## ${date}\n\n- 变化：${change}\n- 原因：${String(reason).trim().slice(0, 300)}\n\n`,
    'utf8',
  )
}

/** 删除一条成长记录；必须给出依据（月度自查的"删掉要说明为什么"）。 */
export function removeGrowth(text, reason = '') {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) throw new Error('要删除的成长内容不能为空。')
  const why = String(reason || '').trim()
  if (!why) throw new Error('删除成长条目必须说明依据。')
  const persona = readPersona()
  const lines = growthLines(persona.growth)
  const index = findGrowthIndex(lines, clean)
  if (index === -1) throw new Error('找不到这条成长内容。')
  const removed = lineBody(lines[index])
  lines.splice(index, 1)
  const saved = writePersona({ ...persona, growth: lines.join('\n') })
  appendGrowthLog(`删除「${removed}」`, why)
  return saved
}

/** 本地时间戳，用于每次写入前的运行时备份名（persona.json.bak-YYYYMMDD-HHmmss）。 */
function backupStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-`
    + `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/**
 * 备份路径：同一秒内两次替换会撞同一个名字，撞了就加 -2、-3。
 * 秒级精度对人工操作够用，但接进自动流程后连做两次就会覆盖上一份备份——
 * 而"覆盖备份"比"没有备份"更危险：看着有备份，其实是新的那份。
 */
function uniqueBackupPath() {
  const base = `${personaPath()}.bak-${backupStamp()}`
  let candidate = base
  let index = 2
  while (fs.existsSync(candidate)) {
    candidate = `${base}-${index}`
    index += 1
  }
  return candidate
}

/** 只认本模块生成的运行时备份；手工命名（persona.json.bak-20261211）不动。 */
const BACKUP_RE = /^persona\.json\.bak-(\d{8})-(\d{6})(?:-(\d+))?$/
export const KEEP_BACKUPS = 10

function backupKey(name) {
  const match = BACKUP_RE.exec(name)
  if (!match) return ''
  return `${match[1]}${match[2]}|${String(match[3] || '1').padStart(6, '0')}`
}

/**
 * 保留最近 keep 份运行时备份，更早的删掉。
 * 按文件名里的时间戳排序（不靠 mtime：同秒创建的文件 mtime 分不出先后）。
 * 删不掉不算错——清理失败不能挡住已经成功的替换。
 */
export function pruneBackups(keep = KEEP_BACKUPS) {
  const dir = path.dirname(personaPath())
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const runtime = names
    .map((name) => ({ name, key: backupKey(name) }))
    .filter((item) => item.key)
    .sort((left, right) => left.key.localeCompare(right.key))
  const removed = []
  for (const item of runtime.slice(0, Math.max(0, runtime.length - keep))) {
    try {
      fs.unlinkSync(path.join(dir, item.name))
      removed.push(item.name)
    } catch {
      // 单个文件删不掉不影响其它
    }
  }
  return removed
}

/**
 * 整段替换成长层（人设净零）。
 *
 * 规则（2026-12-11 定，别放松）：
 * 1. 长度不增，按「字」比（String.length，和 1000 字上限同一把尺子，不用字节）；
 *    空成长层是首条例外。
 * 2. 每行必须是「- 内容」：removeGrowth / mergeGrowth / findGrowthIndex 都靠这个
 *    格式定位条目，整段替换把格式改了就再也找不到。
 * 3. 不静默截断：超过 1000 字直接拒绝，不然 replace 会悄悄吞掉半段。
 * 4. 写前备份原文（同名撞车自动加序号），写后回读整段比对；不一致就用备份恢复并报错。
 * 5. 往 growth-log 追加一条「谁进谁出、为什么」，别断了来路记录。
 *
 * @param {string} input 新的成长层全文（多行，每行「- 内容」）
 * @param {string} reason 为什么改（必填）
 */
export function replaceGrowth(input, reason = '') {
  const why = String(reason || '').trim()
  if (!why) throw new Error('整段替换成长层必须说明依据。')

  const lines = growthLines(String(input ?? '').replace(/\r\n/g, '\n'))
  if (lines.length === 0) throw new Error('整段替换不能为空；要删条目请用 delete。')
  for (const line of lines) {
    if (!line.startsWith('- ')) throw new Error(`每一行都要以「- 」开头：${line.slice(0, 40)}`)
    if (!lineBody(line)) throw new Error('成长条目不能为空。')
  }

  const nextGrowth = lines.join('\n')
  if (nextGrowth.length > MAX_GROWTH_CHARS) {
    throw new Error(`成长层 ${nextGrowth.length} 字，超过上限 ${MAX_GROWTH_CHARS} 字，请先压缩。`)
  }

  const persona = readPersona()
  const previous = String(persona.growth || '')
  const before = previous.length
  const after = nextGrowth.length

  if (previous === nextGrowth) {
    return { ...persona, replace: { changed: false, before, after, added: [], removed: [], backup: '' } }
  }
  if (before > 0 && after > before) {
    throw new Error(`人设净零：新成长层 ${after} 字，比原来的 ${before} 字更长。先把要加的压进要减的。`)
  }

  const backup = uniqueBackupPath()
  fs.copyFileSync(personaPath(), backup)

  writePersona({ ...persona, growth: nextGrowth })
  const stored = readPersona().growth
  if (stored !== nextGrowth) {
    try {
      fs.copyFileSync(backup, personaPath())
    } catch {
      writePersona({ ...persona, growth: previous })
    }
    throw new Error(`回读不一致（期望 ${after} 字，实际 ${String(stored || '').length} 字），已用备份恢复原文件。`)
  }

  const oldLines = growthLines(previous)
  const added = lines.filter((line) => !oldLines.includes(line)).map(lineBody)
  const removed = oldLines.filter((line) => !lines.includes(line)).map(lineBody)
  appendGrowthLog(
    `整段替换（${before} → ${after} 字）`
      + (added.length > 0 ? `；新增「${added.join('」「')}」` : '')
      + (removed.length > 0 ? `；移出「${removed.join('」「')}」` : ''),
    why,
  )
  // 替换已经落地并回读确认过了，再清理旧备份；清理失败不影响本次结果。
  pruneBackups()
  return {
    ...readPersona(),
    replace: { changed: true, before, after, added, removed, backup: path.basename(backup) },
  }
}

/**
 * 把两条以上成长记录合并成一条；sources 必须逐字匹配当前条目。
 * 合并天然减长，所以不受 700 自由额度限制；但仍受 1000 硬上限约束（不再自动挤掉别人）。
 *
 * @param {{ noGrowth?: boolean }} options noGrowth=true 时要求合并后总长不增（compact 用）
 */
function combineGrowth(sources, text, reason = '', options = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300)
  if (!clean) throw new Error('合并后的成长内容不能为空。')
  const why = String(reason || '').trim()
  if (!why) throw new Error('合并成长条目必须说明依据。')
  const list = Array.isArray(sources)
    ? sources.map((source) => String(source || '').trim()).filter(Boolean)
    : []
  if (list.length < 2) throw new Error('合并至少需要两条原文。')
  const persona = readPersona()
  const before = String(persona.growth || '').length
  const lines = growthLines(persona.growth)
  const indices = []
  for (const source of list) {
    const index = findGrowthIndex(lines, source)
    if (index === -1) throw new Error(`找不到要合并的成长内容：${source.slice(0, 40)}`)
    if (indices.includes(index)) throw new Error(`合并原文重复：${source.slice(0, 40)}`)
    indices.push(index)
  }
  // removed 按调用方给的顺序返回，方便对照；删除时再按索引倒序。
  const removed = indices.map((index) => lineBody(lines[index]))
  for (const index of [...indices].sort((left, right) => right - left)) lines.splice(index, 1)
  lines.push(`- ${clean}`)
  const growth = lines.join('\n')
  if (growth.length > MAX_GROWTH_CHARS) {
    throw new Error(`合并后 ${growth.length} 字，仍超过上限 ${MAX_GROWTH_CHARS} 字：把合并文本再压短一点。`)
  }
  if (options?.noGrowth === true && growth.length > before) {
    throw new Error(`compact 要求总长不增：合并后 ${growth.length} 字，比原来的 ${before} 字更长。`)
  }
  const saved = writePersona({ ...persona, growth })
  appendGrowthLog(`合并「${removed.join('」「')}」→「${clean}」（${before} → ${growth.length} 字）`, why)
  return { ...saved, removed, added: clean, before, after: growth.length }
}

/** 把两条以上成长记录合并成一条（允许净增，只要不超硬上限）。 */
export function mergeGrowth(sources, text, reason = '') {
  return combineGrowth(sources, text, reason, {})
}

/** 压缩：合并多条且要求总长不增（成长层写满后的唯一出路）。 */
export function compactGrowth(sources, text, reason = '') {
  return combineGrowth(sources, text, reason, { noGrowth: true })
}

function truncate(text, maxChars) {
  if (text.length <= maxChars) return text
  const cut = text.slice(0, Math.max(0, maxChars - 20))
  const boundary = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('。'), cut.lastIndexOf('；'))
  const head = boundary > maxChars * 0.5 ? cut.slice(0, boundary + 1) : cut
  return `${head.trim()}\n（人设卡已按上限精简）`
}

/** Render the exact compact section injected into the prompt. */
export function renderPersona(persona) {
  const normalized = normalizePersona(persona)
  const thinking = THINKING_LEVELS.find((entry) => entry.value === normalized.thinking) || THINKING_LEVELS[2]
  const length = REPLY_LENGTHS.find((entry) => entry.value === normalized.replyLength) || REPLY_LENGTHS[1]

  const lines = [
    `## ${normalized.name}的人设卡`,
    `- 名字：${compact(normalized.name)}`,
    `- 身份：${compact(normalized.role)}`,
    `- 与对方的关系：${compact(normalized.relationship)}`,
    `- 语气：${compact(normalized.voice)}`,
    `- 思考灵活度：${normalized.thinking}/5（${thinking.label}）——${thinking.description}`,
    `- 回复长度：${length.label}——${length.description}`,
    `- 原则：${compact(normalized.principles)}`,
    `- 边界：${compact(normalized.boundaries)}`,
  ]
  if (normalized.quirks) lines.push(`- 小习惯：${compact(normalized.quirks)}`)
  if (normalized.extra) lines.push(`- 补充：${compact(normalized.extra)}`)
  if (normalized.growth) {
    // 成长层是「- 条目」多行结构。以前走 compact() 把换行压成空格，结果三条挤成一行、
    // 前缀「- 」还留在句中，设置页的“记录”和“注入预览”看着像两份不同的东西。
    // 这里去掉每行的「- 」、用；连接成一句，既保留分条感，也不再压平。
    const growthItems = String(normalized.growth)
      .split(/\r?\n/)
      .map((line) => line.replace(/^-\s*/, '').trim().replace(/[。；]$/, ''))
      .filter(Boolean)
    if (growthItems.length > 0) lines.push(`- 成长层（慢变，不是规则）：${growthItems.join('；')}`)
  }
  lines.push(`这是${normalized.name}的核心人设；名字、性别、原则不变，成长层会随经历慢慢变化。心情、天气和记忆是当天状态，不要与人设混为一谈。在不违反系统安全规则的前提下生效。`)

  return truncate(lines.join('\n'), normalized.maxChars)
}

/**
 * Read-only view of the slow-changing growth layer. The append-only log is the
 * provenance trail; the rendered preview is the proof that it is actually in
 * the prompt right now.
 */
export function growthInfo() {
  const persona = readPersona()
  const text = String(persona.growth || '')
  const preview = renderPersona(persona)
  const entries = []

  try {
    const raw = fs.readFileSync(growthLogPath(), 'utf8')
    let current = null
    for (const line of raw.split(/\r?\n/)) {
      const heading = /^##\s+(.+?)\s*$/.exec(line)
      if (heading) {
        if (current) entries.push(current)
        current = { date: heading[1].trim(), change: '', reason: '' }
        continue
      }
      if (!current) continue
      const change = /^-\s*变化[：:]\s*(.*)$/.exec(line)
      if (change) {
        current.change = change[1].trim()
        continue
      }
      const reason = /^-\s*原因[：:]\s*(.*)$/.exec(line)
      if (reason) current.reason = reason[1].trim()
    }
    if (current) entries.push(current)
  } catch {
    // A missing or unreadable log is not a reason to break the settings page.
  }

  const recorded = entries.filter((entry) => entry.change)
  const latest = recorded[recorded.length - 1] || null
  return {
    text,
    chars: text.length,
    maxChars: MAX_GROWTH_CHARS,
    entryCount: recorded.length,
    lastUpdated: latest ? latest.date : '',
    entries: recorded.slice(-5).reverse(),
    injected: Boolean(text.trim()) && preview.includes('成长层（慢变，不是规则）'),
  }
}

/** Data and preview returned to the settings page. */
export function personaStatus() {
  const persona = readPersona()
  const preview = renderPersona(persona)
  return {
    persona,
    preview,
    chars: preview.length,
    maxChars: persona.maxChars,
    defaults: { ...DEFAULT_PERSONA },
    thinkingLevels: THINKING_LEVELS,
    replyLengths: REPLY_LENGTHS,
    growth: growthInfo(),
  }
}
