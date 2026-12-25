# aigc-label

[中文说明](README.md) · **English**

> Formerly `dsh-aigc-label` (npm package name `dsh-aigc-label` is preserved for compatibility; GitHub redirects the old URL automatically).

Universal tool to write, verify, and audit **GB 45438-2025 implicit AIGC metadata labels** stored inside OOXML packages (`docProps/custom.xml` → `AIGC` JSON property) for `.docx`, `.xlsx`, and `.pptx` deliverables — usable as a **stdio MCP server**, standalone CLI, composite GitHub Action, or DeepSeek Harness plugin.

## Tools

- `aigc_label_check`: Scans files or directories and classifies each OOXML file as `complete`, `incomplete`, `missing`, or `broken`.
- `aigc_label_write`: Writes the implicit label and reads it back to verify integrity (fails on mismatch). Does not bundle any producer ID; supply your own registered 27-digit code.
- `aigc_label_audit`: Read-only audit covering labels, authors, comments, tracked changes, hidden items, external links, macros, embedded objects, and signatures.

## Universal MCP Server (Antigravity / Claude Code / Codex / Cursor / OpenCode / DSH)

```json
{
  "mcpServers": {
    "aigc-label": {
      "command": "node",
      "args": ["/path/to/aigc-label/bin/mcp-server.mjs"]
    }
  }
}
```

## DSH Plugin Install

```bash
dsh plugin add github:Lee2277-t/aigc-label
```

## License

[MIT](LICENSE) © 2026 LeeConstantine
