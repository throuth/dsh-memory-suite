/**
 * Offline tests for persona normalization and compact rendering.
 *
 * Run: node tests/offline.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('D:/MyApp/DSH_workspace/.persona-card-test')
process.env.DSH_PERSONA_CARD_DIR = root
fs.rmSync(root, { recursive: true, force: true })

const personaModule = await import('../lib/persona.js')

personaModule.ensurePersona()
const defaults = personaModule.readPersona()
assert.equal(defaults.name, '伙伴')
assert.equal(defaults.thinking, 3)

const defaultPreview = personaModule.renderPersona(defaults)
assert.match(defaultPreview, /伙伴的人设卡/)
assert.match(defaultPreview, /思考灵活度：3\/5/)
assert.match(defaultPreview, /回复长度：适中/)
assert.match(defaultPreview, /不违反系统安全规则/)
assert.ok(defaultPreview.length <= defaults.maxChars)

const multiline = personaModule.normalizePersona({
  ...defaults,
  role: '第一行\n第二行',
  thinking: 9,
  replyLength: 'nope',
})
assert.equal(multiline.thinking, 3)
assert.equal(multiline.replyLength, 'medium')
assert.match(personaModule.renderPersona(multiline), /第一行 第二行/)

// 成长层是多行「- 条目」：渲染时去掉前缀、用；连接成一句，
// 不能像普通字段那样压成空格（否则预览和记录看着像两份东西）。
{
  const withGrowth = personaModule.renderPersona(
    personaModule.normalizePersona({ ...defaults, growth: '- 第一条规则\n- 第二条规则' }),
  )
  assert.match(withGrowth, /成长层（慢变，不是规则）：第一条规则；第二条规则/)
  assert.ok(!withGrowth.includes('规则 - 第二条'), '不要把「- 」留在句中')
}

// 注入上限范围 400–2400（2026-12-08 从 2000 放宽，给 1000 字成长层留空间）
assert.equal(personaModule.normalizePersona({ ...defaults, maxChars: 2400 }).maxChars, 2400)
assert.equal(personaModule.normalizePersona({ ...defaults, maxChars: 2401 }).maxChars, 2200)
assert.equal(personaModule.normalizePersona({ ...defaults, maxChars: 399 }).maxChars, 2200)

const short = personaModule.normalizePersona({
  ...defaults,
  extra: '这是一段很长很长的补充。'.repeat(40),
  maxChars: 400,
})
const shortPreview = personaModule.renderPersona(short)
assert.ok(shortPreview.length <= 400)
assert.match(shortPreview, /精简/)

const saved = personaModule.writePersona({ ...defaults, name: '阿忆', thinking: 5 })
assert.equal(saved.name, '阿忆')
assert.equal(personaModule.readPersona().name, '阿忆')
assert.match(personaModule.renderPersona(saved), /阿忆的人设卡/)
assert.match(personaModule.renderPersona(saved), /思考灵活度：5\/5/)

const grown = personaModule.appendGrowth('我发现自己越来越不愿意用空泛的安慰收尾。', '测试复盘')
assert.match(grown.growth, /空泛的安慰/)
assert.match(personaModule.renderPersona(grown), /成长层/)
assert.match(fs.readFileSync(personaModule.growthLogPath(), 'utf8'), /测试复盘/)

const status = personaModule.personaStatus()
assert.equal(status.chars, status.preview.length)
assert.equal(status.maxChars, saved.maxChars)
assert.equal(status.defaults.name, '伙伴')
assert.equal(status.thinkingLevels.length, 5)
assert.equal(status.replyLengths.length, 3)

// 成长层：删除 / 合并 / 上限（2026-12-08）
personaModule.appendGrowth('第二条成长。', '测试')
const merged = personaModule.mergeGrowth(
  ['我发现自己越来越不愿意用空泛的安慰收尾。', '第二条成长。'],
  '合并后的成长：安慰要具体，不空泛。',
  '两条讲同一件事',
)
assert.match(merged.growth, /合并后的成长/)
assert.doesNotMatch(merged.growth, /第二条成长/)
assert.doesNotMatch(merged.growth, /空泛的安慰收尾/)
assert.match(fs.readFileSync(personaModule.growthLogPath(), 'utf8'), /合并「/)
const afterDelete = personaModule.removeGrowth('合并后的成长：安慰要具体，不空泛。', '已内化')
assert.doesNotMatch(afterDelete.growth, /合并后的成长/)
assert.match(fs.readFileSync(personaModule.growthLogPath(), 'utf8'), /删除「/)
assert.throws(() => personaModule.removeGrowth('不存在的条目', '测试'), /找不到/)
assert.throws(() => personaModule.mergeGrowth(['只有一条'], '合并', '测试'), /至少需要两条/)

// 三段式预算（2026-12-11）：700 自由 / 700–1000 必须 retire / 1000 硬拒，且不再静默移出
const oldLines = Array.from({ length: 6 }, (_, index) => `旧成长第${index + 1}条：` + '内容'.repeat(60))
personaModule.writePersona({ ...personaModule.readPersona(), growth: oldLines.join('\n') })
const baseLen = personaModule.readPersona().growth.length
assert.ok(baseLen > 700, `准备数据应已过 700 字，实际 ${baseLen}`)

// 700–1000 区间：不带 retire 必须报错，并算出还差几字
assert.throws(
  () => personaModule.appendGrowth('新成长：不带 retire 的追加。', '测试'),
  /超过自由额度 700 字/,
)
// 带 retire 可以写，且被移出的条目真的没了
const withRetire = personaModule.appendGrowth('新成长：带 retire 的追加。', '测试', { retire: ['旧成长第1条：' + '内容'.repeat(60)] })
assert.match(withRetire.growth, /带 retire 的追加/)
assert.doesNotMatch(withRetire.growth, /旧成长第1条/)
assert.equal(withRetire.retired.length, 1)
assert.match(fs.readFileSync(personaModule.growthLogPath(), 'utf8'), /同时移出/)
// retire 给错原文要报错
assert.throws(() => personaModule.appendGrowth('第三条。', '测试', { retire: ['不存在的条目'] }), /找不到要移出/)
// 超过 1000 硬上限：直接拒绝，且不自动挤掉任何人
personaModule.writePersona({ ...personaModule.readPersona(), growth: '- ' + '内容'.repeat(499) })
const nearFull = personaModule.readPersona().growth
assert.equal(nearFull.length, 1000)
assert.throws(() => personaModule.appendGrowth('再加一条。', '测试'), /硬上限 1000 字/)
assert.equal(personaModule.readPersona().growth, nearFull, '拒绝写入时不能改动成长层')
// 带 retire 腾出空间后可以写，且写的是替换后的内容
const rescued = personaModule.appendGrowth('再加一条。', '测试', { retire: [nearFull.slice(2)] })
assert.equal(rescued.growth, '- 再加一条。')
assert.equal(rescued.retired.length, 1)

// compact：合并多条且要求总长不增
personaModule.writePersona({ ...personaModule.readPersona(), growth: '- 甲条：内容内容内容\n- 乙条：内容内容内容\n- 丙条：内容内容内容' })
const compacted = personaModule.compactGrowth(
  ['甲条：内容内容内容', '乙条：内容内容内容', '丙条：内容内容内容'],
  '三条并一条',
  '压缩测试',
)
assert.equal(compacted.growth, '- 三条并一条')
assert.ok(compacted.after <= compacted.before, 'compact 后总长不能增加')
assert.deepEqual(compacted.removed, ['甲条：内容内容内容', '乙条：内容内容内容', '丙条：内容内容内容'])
assert.match(fs.readFileSync(personaModule.growthLogPath(), 'utf8'), /压缩测试/)
// compact 变长要拒绝
personaModule.writePersona({ ...personaModule.readPersona(), growth: '- 甲条：短\n- 乙条：短' })
assert.throws(
  () => personaModule.compactGrowth(['甲条：短', '乙条：短'], '合并后反而变得很长很长很长', '测试'),
  /总长不增/,
)

// 整段替换（人设净零，2026-12-11）
personaModule.writePersona({ ...personaModule.readPersona(), growth: '- 旧条目一\n- 旧条目二\n- 旧条目三' })
const replaced = personaModule.replaceGrowth('- 旧条目一\n- 新条目二', '净零替换')
assert.equal(replaced.growth, '- 旧条目一\n- 新条目二')
assert.deepEqual(replaced.replace.added, ['新条目二'])
assert.deepEqual(replaced.replace.removed, ['旧条目二', '旧条目三'])
assert.equal(replaced.replace.before > replaced.replace.after, true)
assert.match(replaced.replace.backup, /^persona\.json\.bak-\d{8}-\d{6}(-\d+)?$/)
assert.equal(fs.existsSync(path.join(root, replaced.replace.backup)), true, '应留下带时间戳的备份')
assert.match(
  fs.readFileSync(path.join(root, replaced.replace.backup), 'utf8'),
  /旧条目三/,
  '备份必须是替换前的原文',
)
assert.match(fs.readFileSync(personaModule.growthLogPath(), 'utf8'), /整段替换（\d+ → \d+ 字）/)

// 变长被拒；等长允许
assert.throws(
  () => personaModule.replaceGrowth('- 旧条目一\n- 新条目二\n- 又多一条', '想加'),
  /人设净零/,
)
personaModule.writePersona({ ...personaModule.readPersona(), growth: '- AAAA' })
const equalLength = personaModule.replaceGrowth('- BBBB', '等长替换')
assert.equal(equalLength.growth, '- BBBB')
assert.equal(equalLength.replace.before, equalLength.replace.after)

// 内容没变：不写、不备份
const unchanged = personaModule.replaceGrowth('- BBBB', '重复调用')
assert.equal(unchanged.replace.changed, false)
assert.equal(unchanged.replace.backup, '')

// 校验：缺原因 / 空 / 行格式 / 超上限（不静默截断）
assert.throws(() => personaModule.replaceGrowth('- BBBB', ''), /必须说明依据/)
assert.throws(() => personaModule.replaceGrowth('   ', '测试'), /不能为空/)
assert.throws(() => personaModule.replaceGrowth('没有短横线', '测试'), /「- 」/)
assert.throws(() => personaModule.replaceGrowth(`- ${'内容'.repeat(600)}`, '测试'), /超过上限/)

// 空成长层例外：0 → 非 0 允许
personaModule.writePersona({ ...personaModule.readPersona(), growth: '' })
const fromEmpty = personaModule.replaceGrowth('- 第一条：从空层开始。', '空层首条')
assert.equal(fromEmpty.replace.before, 0)
assert.equal(fromEmpty.replace.changed, true)

// 同一秒内连续两次替换不能覆盖同一份备份（接自动流程后会碰到）
personaModule.writePersona({ ...personaModule.readPersona(), growth: '- 撞名测试一' })
const collideA = personaModule.replaceGrowth('- 撞名测试二', '撞名测试')
const collideB = personaModule.replaceGrowth('- 撞名测试三', '撞名测试')
assert.notEqual(collideA.replace.backup, collideB.replace.backup, '两次备份必须是两个文件')
assert.equal(fs.existsSync(path.join(root, collideA.replace.backup)), true)
assert.equal(fs.existsSync(path.join(root, collideB.replace.backup)), true)
assert.match(fs.readFileSync(path.join(root, collideA.replace.backup), 'utf8'), /撞名测试一/, '第一份备份是替换前原文')
assert.match(fs.readFileSync(path.join(root, collideB.replace.backup), 'utf8'), /撞名测试二/, '第二份备份是第二次替换前的原文')

// 旧备份自动清理：只留最近 KEEP_BACKUPS 份，手工命名的备份不动
const keep = personaModule.KEEP_BACKUPS
for (let index = 1; index <= keep + 2; index += 1) {
  const stamp = `202601${String(index).padStart(2, '0')}-000000`
  fs.writeFileSync(path.join(root, `persona.json.bak-${stamp}`), 'old', 'utf8')
}
fs.writeFileSync(path.join(root, 'persona.json.bak-20261211'), 'manual', 'utf8')
personaModule.writePersona({ ...personaModule.readPersona(), growth: '- 清理测试一' })
personaModule.replaceGrowth('- 清理测试二', '清理测试')
const runtimeBackups = fs.readdirSync(root)
  .filter((name) => /^persona\.json\.bak-\d{8}-\d{6}(-\d+)?$/.test(name))
assert.equal(runtimeBackups.length, keep, `运行时备份应只留 ${keep} 份`)
assert.equal(fs.existsSync(path.join(root, 'persona.json.bak-20261211')), true, '手工备份不能被清理')
assert.equal(runtimeBackups.includes('persona.json.bak-20260101-000000'), false, '最老的运行时备份应被删掉')

fs.rmSync(root, { recursive: true, force: true })

console.log(JSON.stringify({
  ok: true,
  defaultChars: defaultPreview.length,
  limitedChars: shortPreview.length,
  thinkingLevels: status.thinkingLevels.length,
}, null, 2))
