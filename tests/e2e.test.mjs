// 端到端测试：把插件当宿主来用一次。
//
// 已有 behavior.test.mjs 直接测 lib/（引擎层）。这层测的是宿主看到的东西：
//   一次真实的 `import index.js` → `apply(ctx, config)` → 调用注册出来的 tool.execute(args)
// 参数校验、返回值形状、错误通道、config 接线都在这一层，引擎正确但接线断了的话
// 上面那些测试一个都不会红。
//
// 宿主依赖的处理：`@deepseek-ai/dsh-tools` 是可选 peer，宿主提供，checkout 里没有。
// 夹具在子进程里用 module resolve hook 把它指到 tests/fixtures/dsh-tools-stub.mjs，
// 所以 index.js 仍是磁盘上那一份，apply 与每个 execute 都是真跑。Node 不足 22.15 时
// 无法注入，运行期用例会 skip 并说明原因；源码契约用例始终运行。
//
// 跑法：node --test        （只跑本文件：node --test tests/e2e.test.mjs）

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { after, describe, test } from 'node:test'

import { checkPath } from '../lib/core.js'
import { auditPath } from '../lib/audit.js'

const RUNNER = fileURLToPath(new URL('./fixtures/child-runner.mjs', import.meta.url))
const EXAMPLES = fileURLToPath(new URL('../examples', import.meta.url))
const ENTRY_SOURCE = fileURLToPath(new URL('../index.js', import.meta.url))

const TOOL_NAMES = ['aigc_label_check', 'aigc_label_write', 'aigc_label_audit']
const PRODUCER = '123456789012345678901234567' // 27 位
const PRODUCE_ID = 'a'.repeat(32)
const OTHER_PRODUCE_ID = 'b'.repeat(32)

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-aigc-label-e2e-'))
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

let caseSeq = 0
function caseDir(name) {
  const dir = path.join(tmpRoot, `${String(++caseSeq).padStart(2, '0')}-${name}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

// 用仓库里现成的示例包当夹具：它们是真的 Office 产物，CI 另外验证了可重现性。
// 一律复制到临时目录再动，write 用例永远不会碰到仓库里的文件。
function copySample(dir, name, as = name) {
  const target = path.join(dir, as)
  fs.copyFileSync(path.join(EXAMPLES, 'samples', name), target)
  return target
}
function copyAuditSample(dir, name, as = name) {
  const target = path.join(dir, as)
  fs.copyFileSync(path.join(EXAMPLES, 'audit-samples', name), target)
  return target
}

function runChild({ config = {}, calls = [] } = {}) {
  const res = spawnSync(process.execPath, [RUNNER, JSON.stringify({ config, calls })], { encoding: 'utf8' })
  assert.equal(res.signal, null, `子进程被信号终止：${res.signal}`)
  assert.equal(res.status, 0, `子进程退出码 ${res.status}\nstderr:\n${res.stderr}`)
  try {
    return JSON.parse(res.stdout)
  } catch {
    assert.fail(`子进程的 stdout 不是 JSON：\n${res.stdout}\nstderr:\n${res.stderr}`)
  }
}

// 先探一次宿主依赖能不能注入，决定运行期用例是跑还是 skip。
const probe = runChild()
const hostUnavailable =
  probe.stage === 'import' && probe.hostStub === false
    ? `宿主夹具注入不可用（Node ${process.version}）：${probe.error?.message}`
    : probe.stage === 'import' &&
        probe.error?.code === 'ERR_MODULE_NOT_FOUND' &&
        /@deepseek-ai\//u.test(probe.error.message)
      ? `入口的宿主 peer 无法解析：${probe.error.message}`
      : null

function skipWithoutRuntime(t) {
  if (!hostUnavailable) return false
  t.skip(hostUnavailable)
  return true
}

function callResult(run, index = 0) {
  const call = run.calls[index]
  assert.ok(call, `子进程没有返回第 ${index} 次调用`)
  assert.equal(call.threw, null, `${call.tool} 抛出了未捕获异常：${call.threw?.message}`)
  assert.equal(call.type, 'string', `${call.tool} 必须返回字符串，实际是 ${call.type}`)
  return call.value
}

function expectError(value, label) {
  assert.equal(typeof value, 'string', `${label} 必须返回字符串`)
  assert.match(value, /^ERROR:/u, `${label} 必须走 ERROR 通道，实际：${value.slice(0, 120)}`)
}

// 引擎层与工具层必须给出同一份报告（时间戳除外），证明工具只是转发而不是各算一遍。
function stripGeneratedAt(report) {
  const copy = JSON.parse(JSON.stringify(report))
  delete copy.generatedAt
  return copy
}

describe('入口：注册、声明与渲染信封', () => {
  // 这一条不依赖宿主：即使 peer 注入不了，也守住源码契约。
  test('源码声明 name / inject / apply 并注册三个工具', () => {
    const source = fs.readFileSync(ENTRY_SOURCE, 'utf8')
    assert.match(source, /^export const name = 'aigc-label'$/mu)
    assert.match(source, /^export const inject = \['tools'\]$/mu)
    assert.match(source, /^export function apply\(ctx, config\)/mu)
    for (const tool of TOOL_NAMES) {
      assert.ok(source.includes(`name: '${tool}'`), `index.js 没有注册 ${tool}`)
    }
  })

  test('apply(ctx) 注册三个工具，声明 tools 注入与文本渲染信封', async (t) => {
    if (skipWithoutRuntime(t)) return
    assert.equal(probe.stage, 'run', `插件入口导入失败：${probe.error?.name}: ${probe.error?.message}`)
    assert.equal(probe.hostStub, true)
    assert.equal(probe.applyError, null, `apply 抛出：${probe.applyError?.message}`)
    assert.equal(probe.name, 'aigc-label')
    assert.deepEqual(probe.inject, ['tools'])
    assert.equal(probe.configType, 'function', 'Config 必须是 schemastery schema')
    for (const name of ['apply', 'Config', 'buildPayload', 'inject', 'name']) {
      assert.ok(probe.exports.includes(name), `入口缺少导出 ${name}`)
    }

    assert.deepEqual(probe.tools.map((tool) => tool.name), TOOL_NAMES)
    for (const tool of probe.tools) {
      assert.equal(tool.hasExecute, true, `${tool.name} 没有 execute`)
      assert.equal(tool.hasDescription, true, `${tool.name} 没有描述`)
      assert.deepEqual(tool.outputSchema, { type: 'string' }, `${tool.name} 的输出 schema 必须是字符串`)
      assert.deepEqual(tool.required, ['path'], `${tool.name} 只应把 path 标为必填`)
      assert.deepEqual(tool.render, [{ type: 'text', text: 'e2e-render-probe' }], `${tool.name} 的 render 信封不对`)
    }

    const parameters = Object.fromEntries(probe.tools.map((tool) => [tool.name, tool.parameters]))
    assert.deepEqual(parameters.aigc_label_check, ['path', 'report'])
    assert.deepEqual(parameters.aigc_label_write, ['path', 'producer', 'produceId', 'label', 'dryRun'])
    assert.deepEqual(parameters.aigc_label_audit, ['path', 'report', 'failOn', 'minSeverity', 'rules', 'ignore'])
    assert.equal(probe.events.filter(([kind]) => kind === 'register').length, 3)
  })
})

describe('aigc_label_check', () => {
  test('JSON 报告与共享引擎逐字段一致', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('check-json')
    copySample(dir, 'labeled-deck.pptx')
    copySample(dir, 'no-label.docx')

    const run = runChild({ calls: [{ tool: 'aigc_label_check', args: { path: dir, report: 'json' } }] })
    const report = JSON.parse(callResult(run))

    assert.deepEqual(stripGeneratedAt(report), stripGeneratedAt(checkPath(dir)))
    assert.deepEqual(report.counts, { total: 2, complete: 1, incomplete: 0, missing: 1, broken: 0 })
    assert.equal(report.tool, 'aigc_label_check')
    assert.equal(report.mode, 'directory')
    assert.equal(report.ok, false)
    assert.deepEqual(report.files.map((file) => file.status), ['complete', 'missing'])
  })

  test('text 与 md 可用，report 值大小写不敏感', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('check-formats')
    copySample(dir, 'labeled-deck.pptx')

    const run = runChild({
      calls: [
        { tool: 'aigc_label_check', args: { path: dir } },
        { tool: 'aigc_label_check', args: { path: dir, report: 'md' } },
        { tool: 'aigc_label_check', args: { path: dir, report: 'JSON' } },
      ],
    })

    const text = callResult(run, 0)
    assert.ok(text.length > 0)
    assert.equal(text.trimStart().startsWith('{'), false, 'text 格式不应输出 JSON')
    assert.equal(text.trimStart().startsWith('#'), false, 'text 格式不应输出 Markdown')

    const markdown = callResult(run, 1)
    assert.match(markdown, /^# [^\n]+/u, 'md 格式必须以一级标题开头')
    assert.throws(() => JSON.parse(markdown), 'md 不应是 JSON')

    const json = JSON.parse(callResult(run, 2))
    assert.equal(json.tool, 'aigc_label_check')
    assert.equal(json.counts.total, 1)
  })

  test('非法 report 与缺失 / 不存在 / 类型不对的 path 返回 ERROR 而不抛', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('check-bad-input')
    copySample(dir, 'labeled-deck.pptx')

    const run = runChild({
      calls: [
        { tool: 'aigc_label_check', args: { path: dir, report: 'yaml' } },
        { tool: 'aigc_label_check', args: {} },
        { tool: 'aigc_label_check', args: { path: '' } },
        { tool: 'aigc_label_check', args: { path: null } },
        { tool: 'aigc_label_check', args: { path: path.join(dir, 'missing.docx') } },
        { tool: 'aigc_label_check', args: { path: 0 } },
        { tool: 'aigc_label_check', args: { path: {} } },
      ],
    })

    const labels = ['非法 report', '缺 path', '空 path', 'null path', '不存在的 path', 'path=0', 'path={}']
    labels.forEach((label, index) => {
      expectError(callResult(run, index), label)
    })
  })
})

describe('aigc_label_write', () => {
  test('缺编码 / 编码长度不对 / label 非法都拒绝写入，文件保持原样', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('write-refuse')
    const file = copySample(dir, 'no-label.docx')
    const before = fs.readFileSync(file)

    const run = runChild({
      calls: [
        { tool: 'aigc_label_write', args: { path: file } },
        { tool: 'aigc_label_write', args: { path: file, producer: '123' } },
        { tool: 'aigc_label_write', args: { path: file, producer: PRODUCER, label: '9' } },
        { tool: 'aigc_label_write', args: { path: path.join(dir, 'missing.docx'), producer: PRODUCER } },
      ],
    })

    expectError(callResult(run, 0), '没有 producer')
    expectError(callResult(run, 1), 'producer 长度不对')
    expectError(callResult(run, 2), 'label 非法')
    expectError(callResult(run, 3), '路径不存在')
    assert.deepEqual(fs.readFileSync(file), before, '被拒绝的写入不能改动文件')
  })

  test('dryRun 只报告不写盘', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('write-dry-run')
    const file = copySample(dir, 'no-label.docx')
    const before = fs.readFileSync(file)

    const run = runChild({
      calls: [
        { tool: 'aigc_label_write', args: { path: file, producer: PRODUCER, produceId: PRODUCE_ID, dryRun: true } },
        { tool: 'aigc_label_check', args: { path: file, report: 'json' } },
      ],
    })

    const text = callResult(run, 0)
    assert.equal(text.length > 0, true)
    assert.equal(text.startsWith('ERROR'), false, `dry run 不该报错：${text.slice(0, 120)}`)
    assert.deepEqual(fs.readFileSync(file), before, 'dry run 不能改动文件')

    const report = JSON.parse(callResult(run, 1))
    assert.equal(report.files[0].status, 'missing', 'dry run 之后文件仍应判为无标识')
    assert.equal(report.counts.complete, 0)
  })

  test('写入后 check 读回完整标识与调用方给的字段', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('write-readback')
    const file = copySample(dir, 'no-label.docx')

    const run = runChild({
      calls: [
        { tool: 'aigc_label_write', args: { path: file, producer: PRODUCER, produceId: PRODUCE_ID, label: '2' } },
        { tool: 'aigc_label_check', args: { path: file, report: 'json' } },
      ],
    })

    const written = callResult(run, 0)
    assert.equal(written.length > 0, true)
    assert.equal(written.startsWith('ERROR'), false, `写入失败：${written.slice(0, 160)}`)

    const report = JSON.parse(callResult(run, 1))
    assert.equal(report.ok, true)
    assert.deepEqual(report.counts, { total: 1, complete: 1, incomplete: 0, missing: 0, broken: 0 })
    const [row] = report.files
    assert.equal(row.status, 'complete')
    assert.deepEqual(row.missing, [])
    assert.equal(row.parsed.ContentProducer, PRODUCER)
    assert.equal(row.parsed.ContentPropagator, PRODUCER)
    assert.equal(row.parsed.ProduceID, PRODUCE_ID)
    assert.equal(row.parsed.Label, '2')
    assert.equal(row.evidence.propertyPresent, true)
  })

  test('重复写入覆盖而不是叠加：读回的是最后一次的值', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('write-twice')
    const file = copySample(dir, 'no-label.docx')

    const run = runChild({
      calls: [
        { tool: 'aigc_label_write', args: { path: file, producer: PRODUCER, produceId: PRODUCE_ID } },
        { tool: 'aigc_label_write', args: { path: file, producer: PRODUCER, produceId: OTHER_PRODUCE_ID } },
        { tool: 'aigc_label_check', args: { path: file, report: 'json' } },
      ],
    })

    callResult(run, 0)
    callResult(run, 1)
    const report = JSON.parse(callResult(run, 2))
    assert.deepEqual(report.counts, { total: 1, complete: 1, incomplete: 0, missing: 0, broken: 0 })
    assert.equal(report.files[0].parsed.ProduceID, OTHER_PRODUCE_ID, '第二次写入必须覆盖第一次')
  })

  test('目录里混着读不了的文件：好的写进去，坏的报失败且原样保留', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('write-partial')
    copySample(dir, 'no-label.docx', 'good.docx')
    const brokenFile = path.join(dir, 'bad.docx')
    const brokenBytes = Buffer.from('plain text pretending to be docx')
    fs.writeFileSync(brokenFile, brokenBytes)

    const run = runChild({
      calls: [
        { tool: 'aigc_label_write', args: { path: dir, producer: PRODUCER, produceId: PRODUCE_ID } },
        { tool: 'aigc_label_check', args: { path: dir, report: 'json' } },
      ],
    })

    const text = callResult(run, 0)
    assert.equal(text.startsWith('ERROR'), false, `部分失败不该整体报错：${text.slice(0, 160)}`)
    assert.deepEqual(fs.readFileSync(brokenFile), brokenBytes, '坏文件不能被改动')

    const report = JSON.parse(callResult(run, 1))
    assert.deepEqual(report.counts, { total: 2, complete: 1, incomplete: 0, missing: 0, broken: 1 })
    const good = report.files.find((file) => file.path === 'good.docx')
    assert.equal(good?.status, 'complete')
  })
})

describe('aigc_label_audit', () => {
  test('JSON 报告与共享引擎一致；warn 默认不判失败，收紧 failOn 才失败', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('audit-json')
    const file = copyAuditSample(dir, 'hidden-sheet.xlsx')

    const run = runChild({
      calls: [
        { tool: 'aigc_label_audit', args: { path: file, report: 'json' } },
        { tool: 'aigc_label_audit', args: { path: file, report: 'json', failOn: 'warn' } },
      ],
    })

    const report = JSON.parse(callResult(run, 0))
    assert.deepEqual(stripGeneratedAt(report), stripGeneratedAt(auditPath(file)))
    assert.equal(report.schemaVersion, 'audit-2')
    assert.equal(report.tool, 'aigc_label_audit')
    assert.equal(report.failOn, 'error')
    assert.equal(report.ok, true, '只有 warn 的文件在 error 门槛下应判通过')
    assert.equal(report.counts.warn > 0, true, '这份样本本身应当带 warn，否则这条用例失去意义')

    const strict = JSON.parse(callResult(run, 1))
    assert.equal(strict.failOn, 'warn')
    assert.equal(strict.ok, false)
    assert.deepEqual(stripGeneratedAt(strict), stripGeneratedAt(auditPath(file, { failOn: 'warn' })))
  })

  test('rules / minSeverity / ignore 参数转发到引擎', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('audit-args')
    const file = copyAuditSample(dir, 'leaky.docx')

    const run = runChild({
      calls: [
        { tool: 'aigc_label_audit', args: { path: file, report: 'json', rules: 'AIGC-001' } },
        { tool: 'aigc_label_audit', args: { path: file, report: 'json', minSeverity: 'error' } },
        { tool: 'aigc_label_audit', args: { path: file, report: 'json', ignore: 'AIGC-001,META-001' } },
      ],
    })

    const onlyLabel = JSON.parse(callResult(run, 0))
    assert.deepEqual(onlyLabel.byRule, { 'AIGC-001': 1 })
    assert.deepEqual(stripGeneratedAt(onlyLabel), stripGeneratedAt(auditPath(file, { rules: 'AIGC-001' })))

    const errorsOnly = JSON.parse(callResult(run, 1))
    assert.deepEqual(errorsOnly.files[0].findings.map((hit) => hit.id), ['AIGC-001'], 'minSeverity 应裁掉明细')
    assert.equal(errorsOnly.bySeverity.warn > 0, true, 'minSeverity 不应改变计数')
    assert.deepEqual(stripGeneratedAt(errorsOnly), stripGeneratedAt(auditPath(file, { minSeverity: 'error' })))

    const ignored = JSON.parse(callResult(run, 2))
    assert.equal(ignored.byRule['AIGC-001'], undefined)
    assert.equal(ignored.byRule['META-001'], undefined)
    assert.deepEqual(stripGeneratedAt(ignored), stripGeneratedAt(auditPath(file, { ignore: 'AIGC-001,META-001' })))
  })

  test('非法 report / failOn / minSeverity / rules 与不存在的路径返回 ERROR 而不抛', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('audit-bad-input')
    const file = copyAuditSample(dir, 'leaky.docx')

    const run = runChild({
      calls: [
        { tool: 'aigc_label_audit', args: { path: file, report: 'yaml' } },
        { tool: 'aigc_label_audit', args: { path: file, failOn: 'highest' } },
        { tool: 'aigc_label_audit', args: { path: file, minSeverity: 'never' } },
        { tool: 'aigc_label_audit', args: { path: file, rules: 'NO-001' } },
        { tool: 'aigc_label_audit', args: { path: path.join(dir, 'missing.docx') } },
        { tool: 'aigc_label_audit', args: {} },
      ],
    })

    ;['非法 report', '非法 failOn', '非法 minSeverity', '未知规则', '路径不存在', '缺 path'].forEach(
      (label, index) => {
        expectError(callResult(run, index), label)
      },
    )
  })
})

describe('config 接线', () => {
  test('extensions 限制扫描范围', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('config-extensions')
    copySample(dir, 'labeled-deck.pptx')
    copySample(dir, 'no-label.docx')

    const run = runChild({
      config: { extensions: ['.pptx'] },
      calls: [{ tool: 'aigc_label_check', args: { path: dir, report: 'json' } }],
    })

    const report = JSON.parse(callResult(run))
    assert.equal(report.counts.total, 1, 'config.extensions 只留下 .pptx')
    assert.deepEqual(report.files.map((file) => file.path), ['labeled-deck.pptx'])
  })

  test('contentProducer 与 label 作为默认值，调用方不传也能写', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('config-writer')
    const file = copySample(dir, 'no-label.docx')

    const run = runChild({
      config: { contentProducer: PRODUCER, label: '3' },
      calls: [
        { tool: 'aigc_label_write', args: { path: file } },
        { tool: 'aigc_label_check', args: { path: file, report: 'json' } },
      ],
    })

    const text = callResult(run, 0)
    assert.equal(text.startsWith('ERROR'), false, `config 里的 contentProducer 没生效：${text.slice(0, 160)}`)
    const report = JSON.parse(callResult(run, 1))
    assert.equal(report.files[0].status, 'complete')
    assert.equal(report.files[0].parsed.ContentProducer, PRODUCER)
    assert.equal(report.files[0].parsed.Label, '3')
  })

  test('auditFailOn 与 auditIgnore 作为默认门槛 / 忽略清单', async (t) => {
    if (skipWithoutRuntime(t)) return
    const dir = caseDir('config-audit')
    const file = copyAuditSample(dir, 'leaky.docx')

    const run = runChild({
      config: { auditFailOn: 'never', auditIgnore: ['AIGC-001'] },
      calls: [{ tool: 'aigc_label_audit', args: { path: file, report: 'json' } }],
    })

    const report = JSON.parse(callResult(run))
    assert.equal(report.failOn, 'never', 'config.auditFailOn 没转发到门槛')
    assert.equal(report.ok, true)
    assert.equal(report.byRule['AIGC-001'], undefined, 'config.auditIgnore 没转发到忽略清单')
    assert.equal(report.byRule['META-001'] > 0, true, '其它规则仍应生效')
  })
})
