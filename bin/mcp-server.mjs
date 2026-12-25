#!/usr/bin/env node
// Universal zero-dependency stdio MCP server for aigc-label (dsh-aigc-label).
// Exposes aigc_label_check, aigc_label_write, and aigc_label_audit to any MCP host.

import {
  DEFAULT_EXTENSIONS,
  InputError,
  buildPayload,
  buildReport,
  formatCheckReport,
  formatWriteText,
  relPath,
  resolveInput,
  stampFiles,
  walk,
} from '../lib/core.js'
import { auditPath, formatAuditReport } from '../lib/audit.js'

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const SERVER_INFO = { name: 'aigc-label', version: '1.5.0' }
const MAX_FRAME_BYTES = 8 * 1024 * 1024

const TOOL_LIST = [
  {
    name: 'aigc_label_check',
    description: 'Check Office files (.docx/.xlsx/.pptx) for the GB 45438-2025 implicit AIGC label in docProps/custom.xml.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File or directory path.' },
        report: { type: 'string', description: 'Output format: text (default), json, or md.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'aigc_label_write',
    description: 'Write and read-back-verify the implicit AIGC label using your 27-character registered ContentProducer code.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File or directory path.' },
        producer: { type: 'string', description: '27-character registered ContentProducer code.' },
        produceId: { type: 'string', description: 'Optional ProduceID (defaults to random 32 hex chars).' },
        label: { type: 'string', description: 'Label value: 1, 2, or 3.' },
        dryRun: { type: 'boolean', description: 'Report planned changes without modifying files.' },
      },
      required: ['path', 'producer'],
    },
  },
  {
    name: 'aigc_label_audit',
    description: 'Run an offline read-only audit of Office files for AIGC labels, metadata, comments, revisions, hidden items, links, macros, and signatures.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File or directory path.' },
        report: { type: 'string', description: 'Output format: text (default), json, or md.' },
        failOn: { type: 'string', description: 'Threshold: error, warn, info, or never.' },
        minSeverity: { type: 'string', description: 'Minimum severity: info, warn, or error.' },
        rules: { type: 'string', description: 'Comma-separated rule IDs to enable.' },
        ignore: { type: 'string', description: 'Comma-separated rule IDs to ignore.' },
      },
      required: ['path'],
    },
  },
]

async function execTool(name, args = {}) {
  if (name === 'aigc_label_check') {
    const input = resolveInput(args.path)
    if (input.error) return input.error
    const format = args.report ? String(args.report).toLowerCase() : 'text'
    if (!['text', 'json', 'md'].includes(format)) return 'ERROR: report 只能是 text、json 或 md。'
    const files = input.isFile ? [input.p] : walk(input.p, DEFAULT_EXTENSIONS)
    if (!files.length) return `没找到 ${DEFAULT_EXTENSIONS.join(' / ')} 文件：${input.p}`
    return formatCheckReport(buildReport({ root: input.p, isFile: input.isFile, files }), format)
  }
  if (name === 'aigc_label_write') {
    const input = resolveInput(args.path)
    if (input.error) return input.error
    const producer = String(args.producer ?? '').trim()
    if (producer.length !== 27) return `ERROR: producer 长度需为 27 位（当前 ${producer.length}）。`
    const label = String(args.label ?? '1')
    if (!['1', '2', '3'].includes(label)) return 'ERROR: label 只能是 1、2 或 3。'
    const files = input.isFile ? [input.p] : walk(input.p, DEFAULT_EXTENSIONS)
    if (!files.length) return `没找到 ${DEFAULT_EXTENSIONS.join(' / ')} 文件：${input.p}`
    const payload = buildPayload({ producer, produceId: args.produceId ? String(args.produceId) : undefined, label })
    const fileList = files.map((f) => relPath(input.p, f, input.isFile))
    if (args.dryRun) return formatWriteText({ root: input.p, payload, dryRun: true, fileList })
    const { written, failed } = stampFiles({ root: input.p, isFile: input.isFile, files, payload })
    return formatWriteText({ root: input.p, payload, dryRun: false, fileList, written, failed })
  }
  if (name === 'aigc_label_audit') {
    const format = args.report ? String(args.report).toLowerCase() : 'text'
    if (!['text', 'json', 'md'].includes(format)) return 'ERROR: report 只能是 text、json 或 md。'
    try {
      const report = auditPath(args.path, {
        failOn: args.failOn,
        minSeverity: args.minSeverity,
        rules: args.rules,
        ignore: args.ignore,
      })
      return formatAuditReport(report, format)
    } catch (e) {
      if (e instanceof InputError) return `ERROR: ${e.message}`
      throw e
    }
  }
  return null
}

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return null
  const { id, method, params } = msg
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null
  if (method === 'initialize') {
    const pv = PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0]
    return { jsonrpc: '2.0', id, result: { protocolVersion: pv, capabilities: { tools: {} }, serverInfo: SERVER_INFO } }
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOL_LIST } }
  if (method === 'tools/call') {
    if (!TOOL_LIST.some((t) => t.name === params?.name)) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${String(params?.name ?? '')}` } }
    }
    try {
      const text = await execTool(params.name, params?.arguments ?? {})
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: false } }
    } catch (err) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(err?.message ?? err) }], isError: true } }
    }
  }
  if (id === undefined) return null
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${String(method ?? '')}` } }
}

function writeFrame(obj, mode) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8')
  if (mode === 'content-length') {
    process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`)
    process.stdout.write(payload)
  } else {
    process.stdout.write(payload)
    process.stdout.write('\n')
  }
}

let buf = Buffer.alloc(0)
let mode = null
let queue = Promise.resolve()
const enqueue = (raw, m) => {
  queue = queue.then(async () => {
    let msg
    try { msg = JSON.parse(raw) } catch { writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, m); return }
    const resp = await handle(msg)
    if (resp) writeFrame(resp, m)
  }).catch(() => {})
}
function drain() {
  while (buf.length > 0) {
    if (buf.length > MAX_FRAME_BYTES) { buf = Buffer.alloc(0); return }
    if (/^Content-Length:/i.test(buf.subarray(0, Math.min(32, buf.length)).toString('ascii'))) {
      const sep = buf.indexOf('\r\n\r\n')
      const lf = sep < 0 ? buf.indexOf('\n\n') : -1
      const end = sep >= 0 ? sep : lf
      const dl = sep >= 0 ? 4 : 2
      if (end < 0) return
      const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, end).toString('ascii'))
      if (!m) { buf = buf.subarray(end + dl); continue }
      const len = Number(m[1])
      if (buf.length < end + dl + len) return
      const body = buf.subarray(end + dl, end + dl + len).toString('utf8')
      buf = buf.subarray(end + dl + len)
      mode = 'content-length'
      enqueue(body, mode)
      continue
    }
    const nl = buf.indexOf('\n')
    if (nl < 0) return
    const line = buf.subarray(0, nl).toString('utf8').trim()
    buf = buf.subarray(nl + 1)
    if (!line) continue
    mode = mode ?? 'ndjson'
    enqueue(line, mode)
  }
}
process.stdin.on('data', (c) => { buf = Buffer.concat([buf, c]); drain() })
process.stdin.on('end', () => { const rest = buf.toString('utf8').trim(); if (rest && !/^Content-Length:/i.test(rest)) enqueue(rest, mode ?? 'ndjson') })
