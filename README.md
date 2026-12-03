# openclaw-memory-sag

Evidence-backed structured memory (`Vault`) and user-level shared external document knowledge base (`Library`) plugin for OpenClaw (`>= 2026.12.1`, Node `>= 22`). Zero native C/C++/Rust build dependencies — runs cleanly on Windows and Linux via `node:sqlite`, `node:worker_threads`, and WASM `jieba-wasm`.

## Key Features

- **Dual-Layer Storage**:
  - **Structured Vault (`vault/`)**: Partitioned (`private` / `conversation`) Markdown Pages, Claims, and Relationships with 5-stage atomic publication, Local Git outbox, and reversible/tombstone lifecycle (`correct` / `withdraw`).
  - **Shared External Library (`library/`)**: User-level pool supporting `<= 48 KiB` chunked uploads and read-only `mountedRoots` for PDF, DOCX, PPTX, XLSX, EPUB, Markdown, HTML, TXT, JSON, YAML, and CSV, with Store/Agent ACL filtering.
- **SAG2 Multi-Hop Hybrid Retrieval (`Fast` / `Deep` / `Match`)**:
  - Pure WASM `jieba` Chinese segmentation + English Porter stemming + isolated per-partition FTS5 (`temp.sag_query_fts_v1`).
  - Unified Scorer supporting OpenAI/TEI/vLLM/Infinity `/v1/rerank` (`BAAI/bge-reranker-v2-m3`, `Alibaba-NLP/gte-reranker-modernbert-base`), Zleap `jev-http` (`/v1/systemone`), host `api.runtime.decisions`, and automatic `bm25-only` graceful degradation.
- **5-State Evidence Anchors**:
  - Tracks cited Vault & Library spans across `intact`, `moved`, `changed`, `missing`, and `unverified`, preserving static quotes and warning badges when external files move or disappear.
- **Native Bilingual Control UI (`zh-CN` / `en`)**:
  - Read-only Vault inspector (all mutations route safely via Ask Agent), Library drag-drop upload + segmented preview + one-click **Crystallize to Knowledge Page**, Search trace explorer, live Settings editor (API keys masked write-only), and Session Activity sidebar panel.

## Installation

```bash
openclaw plugins install openclaw-memory-sag
```

Or from a local checkout:

```powershell
npm install
npm run typecheck
npm run build
npm test
openclaw plugins install .
```

## Configuration (`openclaw.plugin.json` / `plugins.entries.memory-sag.config`)

```json5
{
  operatorRead: true,
  writesEnabled: true,
  stores: {
    // eng: { label: "Engineering", agents: ["main", "code_expert"] }
  },
  scoring: {
    provider: "auto", // "auto" | "host-decisions" | "rerank-http" | "jev-http" | "bm25-only"
    baseUrl: "http://127.0.0.1:8000",
    path: "/v1/rerank",
    apiKey: "${RERANK_API_KEY}",
    model: "BAAI/bge-reranker-v2-m3",
    allowPrivateNetwork: true,
    timeoutMs: 15000,
    maxConcurrency: 8,
    batchTokenBudget: 24000
  },
  library: {
    maxUploadBytes: 52428800,
    chunkChars: 512,
    overlapChars: 80,
    allowedMountBases: [],
    mountedRoots: [
      // { id: "specs", path: "D:/docs/agv-specs", label: "AGV Specs", stores: [], excludeGlobs: ["**/draft/**"], enabled: true }
    ]
  },
  recallGate: {
    mode: "off", // "off" | "shadow" | "live"
    includeLibrary: false,
    timeoutMs: 1500
  }
}
```

### Reranker & Zleap Jev Setup

1. **Local / Self-Hosted Reranker (`bge-reranker-v2-m3` / `gte-reranker` via TEI, Infinity, or vLLM)**:
   - Set `scoring.provider: "rerank-http"` (or `"auto"`), `scoring.baseUrl: "http://127.0.0.1:8000"`, `scoring.path: "/v1/rerank"`, `scoring.model: "BAAI/bge-reranker-v2-m3"`.
   - Use **Settings → Scoring & OCR → Test Connection** in the Control UI to verify connectivity without restarting the Gateway.
2. **Zleap `/v1/systemone` (`jev-http`)**:
   - Set `scoring.provider: "jev-http"`, `scoring.baseUrl: "https://..."`, `scoring.path: "/v1/systemone"`, and write-only `scoring.apiKey`.
3. **Host Decisions Fallback**:
   - Leave `scoring.baseUrl` empty with `scoring.provider: "auto"` to automatically use OpenClaw `api.runtime.decisions` (concurrency capped at `<= 4`), or fall back to local Chinese BM25 (`degraded: true`) when offline.

## Security Notes

- **SSRF & Secret Safety**: All outbound HTTP requests use DNS-pinning `undici` + `node:net.BlockList` (blocking IPv4/IPv6 private, loopback, CGNAT, link-local, and `::ffff:` mapped-IPv6 addresses when `allowPrivateNetwork: false`, with `<= 3` verified redirects). API keys are write-only and never echoed to Control UI DOM, logs, or URLs.
- **Mount & Workspace Guards**: `mountedRoots` are strictly read-only, verified via `realpath` against symlink escapes, hard-blocked on filesystem roots, home directories, system paths (`/etc`, `/proc`, `/sys`, `C:\Windows`), `$OPENCLAW_STATE_DIR`, `.git/`, `node_modules/`, and secret files (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `credentials.json`, `auth.json`).
- **Control UI Sanitization & Read-Only Vault**: Markdown renders through `Marked` + `DOMPurify` with strict tag/attribute/URL whitelists. Vault records cannot be edited or deleted directly from the browser; all changes go through audited Agent tools via the Ask modal.

## Development & Verification

```powershell
npm run typecheck
npm run build
npm test
```

See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for license and attribution details.
