# dsh-aigc-label

[中文说明](README.md) · **English**

DeepSeek Harness (DSH) plugin to write, verify, and audit **GB 45438-2025 implicit AIGC metadata labels** stored inside OOXML packages (`docProps/custom.xml` → `AIGC` JSON property) for `.docx`, `.xlsx`, and `.pptx` deliverables.

## Tools

- `aigc_label_check`: Scans files or directories and classifies each OOXML file as `complete`, `incomplete`, `missing`, or `broken`.
- `aigc_label_write`: Writes the implicit label and reads it back to verify integrity (fails on mismatch). Does not bundle any producer ID; supply your own registered 27-digit code.
- `aigc_label_audit`: Read-only audit covering labels, authors, comments, tracked changes, hidden items, external links, macros, embedded objects, and signatures.

## Install

```bash
dsh plugin add github:Lee2277-t/dsh-aigc-label
```

## License

[MIT](LICENSE) © 2026 LeeConstantine
