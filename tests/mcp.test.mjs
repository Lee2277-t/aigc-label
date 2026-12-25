import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const mcpScript = path.join(repoRoot, 'bin', 'mcp-server.mjs')
const samplesDir = path.join(repoRoot, 'examples', 'samples')

function sendNdjson(messages) {
  const input = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
  const res = spawnSync(process.execPath, [mcpScript], { input, encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  return res.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body])
}

function parseFramed(buf) {
  const out = []
  let off = 0
  while (off < buf.length) {
    const sep = buf.indexOf('\r\n\r\n', off)
    if (sep < 0) break
    const header = buf.subarray(off, sep).toString('ascii')
    const len = Number(/Content-Length:\s*(\d+)/i.exec(header)[1])
    out.push(JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString('utf8')))
    off = sep + 4 + len
  }
  return out
}

describe('universal stdio MCP server (bin/mcp-server.mjs)', () => {
  test('NDJSON: initialize, tools/list, aigc_label_check, aigc_label_audit, unknown tool', () => {
    const replies = sendNdjson([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'aigc_label_check', arguments: { path: samplesDir, report: 'json' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'aigc_label_audit', arguments: { path: samplesDir, report: 'json' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } },
    ])
    assert.equal(replies.length, 5)
    assert.equal(replies[0].result.serverInfo.name, 'aigc-label')
    assert.deepEqual(
      replies[1].result.tools.map((t) => t.name).sort(),
      ['aigc_label_audit', 'aigc_label_check', 'aigc_label_write'],
    )
    const checkJson = JSON.parse(replies[2].result.content[0].text)
    assert.equal(checkJson.counts.total, 2)
    assert.equal(checkJson.counts.complete, 1)
    assert.equal(checkJson.counts.missing, 1)
    const auditJson = JSON.parse(replies[3].result.content[0].text)
    assert.equal(auditJson.schemaVersion, 'audit-2')
    assert.equal(auditJson.counts.files, 2)
    assert.equal(replies[4].error.code, -32602)
  })

  test('Content-Length framing works identically', () => {
    const input = Buffer.concat([
      frame({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
      frame({ jsonrpc: '2.0', id: 11, method: 'ping' }),
    ])
    const res = spawnSync(process.execPath, [mcpScript], { input })
    assert.equal(res.status, 0)
    const replies = parseFramed(res.stdout)
    assert.equal(replies.length, 2)
    assert.equal(replies[0].id, 10)
    assert.equal(replies[0].result.protocolVersion, '2024-11-05')
    assert.equal(replies[1].id, 11)
  })
})
