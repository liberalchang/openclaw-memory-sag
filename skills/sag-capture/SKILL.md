---
name: sag-capture
description: Capture durable facts, preferences, decisions, commitments, and entity/concept state into the Memory Vault with optimistic locking, evidence citations, and safe lifecycle updates.
---

# Memory SAG Capture & Lifecycle Guide

Use this skill when persisting important user facts, project decisions, commitments, or entity state changes into the structured Vault.

## 1. Claims vs. Canonical Pages

- **Atomic Claims (`sag_remember`)**:
  - Capture 1–20 discrete statements (`fact`, `preference`, `decision`, `commitment`, `event`, `belief`).
  - Set `origin` accurately: `"source"` (directly observed/quoted), `"user_belief"`, or `"agent_inference"`.
  - Include `occurred_at` for dated events and `owner` + `due_at` for commitments.
  - Link to existing entity Pages via `entities`, `subject`, or `about`.
- **Canonical Pages (`sag_save_page` & `sag_edit_body`)**:
  - Maintain durable entity, project, component, or concept Pages with an up-to-date `State` summary and structured body.
  - Updates require optimistic locking (`expectedRevision` + `expectedHash` from `sag_record`).
  - Respect body budgets (**12,000** chars for high-degree Hub pages, **24,000** chars for normal pages); if rejected (`state: "rejected"`), split oversized sections into linked pages rather than force-stuffing.

## 2. Evidence Anchoring & Conflict Safety

- Always back important claims and pages with `evidence[]` (`sag_attach` for Base64 chunks, `sag_attach_file` for safe workspace files, or `{ sourceKind: "library", fileId, path, sha256, startLine, endLine, quote }` for Library citations).
- Never bypass or overwrite a `state: "conflict"` receipt. Inspect recovery artifacts (`before`, `proposed`, `displaced`) via `sag_mutation` before reconciling.

## 3. Lifecycle Corrections & Withdrawals

- Use **`sag_correct`** to replace an outdated or inaccurate Claim/Relationship while preserving its supersession history chain (`supersedes` / `superseded_by`).
- Use **`sag_withdraw`** only when a record is genuinely invalid or retracted and must be permanently tombstoned (`withdrawn` records cannot be resurrected).
- When `writesEnabled=false` or a session holds a `read`-only grant, do not invoke write tools.
