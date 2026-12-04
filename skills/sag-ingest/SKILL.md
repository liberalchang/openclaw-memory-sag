---
name: sag-ingest
description: Attach external documents and safe workspace files into the zero-LLM shared Library pool and distill key conclusions on demand into evidence-backed Vault Pages and Claims.
---

# Memory SAG External Document Ingest Guide

Use this skill when bringing external manuals, specs, logs, or workspace documents into `memory-sag` and distilling durable insights into the Vault.

## 1. Zero-LLM Shared Library Ingestion

- External documents in the shared Library (`library/`) are parsed and indexed immediately **without LLM calls**, supporting Markdown, plain text/code, PDF, DOCX, XLSX, PPTX, and EPUB.
- **From Workspace**: Call `sag_library_attach_file` with a workspace-relative `filePath` (secret/ignored files such as `.env`, `*.pem`, `*.key`, `credentials.json`, `auth.json`, `.git/`, `node_modules/` and symlink escapes are strictly rejected).
- **From Inline Bytes**: Stream <= 48 KiB Base64 chunks via `sag_library_attach` (`offset`, `final`).
- Optionally scope visibility via `stores[]` or `agents[]`; omit both to share across all authorized `owner-private` Stores.

## 2. Inspecting Parse Status & Reading Windows

1. Check ingestion and parse status with `sag_library_list`:
   - `ready`: fully parsed and searchable via `sag_search`.
   - `needs_ocr`: image-only/scanned PDF lacking extractable text; notify the user rather than guessing unseen contents.
   - `error`: corrupt archive or budget-exceeded file; inspect `issue`.
2. Read exact line ranges or PDF page numbers using `sag_library_read` (`startLine`, `endLine`, `page`, `maxChars`).

## 3. On-Demand Distillation into the Vault

When the user asks to retain conclusions from a Library document (or a durable specification/decision emerges during work):
1. Extract the verified insight cleanly into `sag_remember` or `sag_save_page`.
2. Attach an explicit Library `EvidenceAnchor`:
   ```json
   {
     "sourceKind": "library",
     "fileId": "<fileId>",
     "path": "<relPath>",
     "sha256": "<sha256>",
     "startLine": 12,
     "endLine": 18,
     "startByte": 320,
     "endByte": 540,
     "quote": "verbatim excerpt from sag_library_read"
   }
   ```
3. Never call `sag_library_list`, `sag_library_read`, `sag_library_attach`, or `sag_library_attach_file` inside un-granted `conversation` sessions; request an owner grant or stick to `scope: "vault"`.

## Scribe runs

The **Learn from conversations** and **Learn from Memory** scribes run this skill
unattended. Their prompts check access and list their settings; this section is
only the work. Do not ask questions.

### Manual vs scheduled runs

Scheduled runs follow the automation's `idleOnly` gate. A manual "Run now"
(`trigger: manual`) may bypass that gate: when the host refuses the scheduled
slot because the Gateway is busy, the plugin runs the same scribe directly in
its own conversation instead. Both paths still run one scribe at a time and
apply the same read-only, deduplication and `Scribe status:` rules. Never ask
the host to disable `idleOnly` on the automation.

### Learn from conversations

Task: learn from the conversations in the settings. Follow
[Learn from conversations](references/learning.md#learn-from-conversations).

### Learn from Memory

Task: learn from the Memory files in the settings. Follow
[Learn from Memory](references/learning.md#learn-from-memory).
