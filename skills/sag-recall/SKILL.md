---
name: sag-recall
description: Search and verify evidence across structured Memory Vault records and the shared external Library using fast BM25, deep SAG2 multi-hop, and exact/regex line match.
---

# Memory SAG Recall & Verification Guide

Use this skill whenever recalling prior decisions, entity states, specifications, or external reference documents.

## 1. Choosing the Retrieval Mode (`sag_search`)

| Mode | When to Use | Behavior |
| :--- | :--- | :--- |
| **`fast`** *(default)* | Quick keyword/phrase lookup, single-topic recall, low-latency checks | WASM `jieba` Chinese segmentation + English Porter stemming + Contentless FTS5 weighted BM25 `(title=8, aliases=6, heading=3, body=1)`. |
| **`deep`** | Cross-document synthesis, multi-hop troubleshooting, indirect entity/specification chaining | SAG2 V10 multi-hop retrieval (`candidateK=50`, `seedK=10`, sentence-aware `TermScore` expansion, `Scorer` rescoring). If no scorer is configured or upstream times out, automatically degrades to BM25 (`degraded: true`, `degradedReason`). |
| **`match`** | Exact symbols, error codes (e.g. `ERR_SERVO_401`), config keys, regex patterns | Line-by-line literal/regex scan (`regex`, `ignoreCase`, `wholeWord`, `beforeLines`, `afterLines`, `contextLines`) strictly inside authorized files. |

## 2. Scope & Filter Semantics

- `scope: "all"` *(default)* searches both Vault records (`vault/`) and shared Library documents (`library/`).
- **Vault-only filters** (`kind`, `type`, `tag`, `lifecycle`, `assertionOrigin`, `occurredAt`, `occurredAfter`, `occurredBefore`, `dueAt`, `dueAfter`, `dueBefore`): automatically exclude `library` results even when `scope: "all"`.
- Use `scope: "vault"` for curated long-term memory only, or `scope: "library"` to search uploaded/mounted external files only.
- In non-elevated `conversation` sessions, Library access is strictly denied (`canReadLibrary: false`); query only `scope: "vault"` in those sessions.

## 3. Navigation & Evidence Verification

1. Use `sag_lookup` for fast prefix/substring matching on Vault titles/aliases and Library filenames.
2. Inspect full records via `sag_record`, browse facets with `sag_records`, and traverse graph edges/claims/backlinks via `sag_connections`.
3. Read cited evidence spans with `sag_evidence_read` (for Vault artifacts or Library citations) or `sag_library_read` (1-based `startLine`/`endLine`/`page`).
4. **Warning-Preserved Policy**: When a hit or record carries `hasEvidenceWarning: true` (`missing` or `unverified` in `anchorWarnings`), the Vault record remains **active** and valid. Present the retained static `quote` and clearly alert the user that the underlying external file was moved, heavily modified, removed, or unreachable.
