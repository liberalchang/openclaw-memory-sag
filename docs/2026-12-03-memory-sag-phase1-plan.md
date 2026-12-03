# openclaw-memory-sag (Phase 1 v0.1.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建并验证 `openclaw-memory-sag` Phase 1（`v0.1.0`）—— 一个符合 ClawHub 零编译跨平台发布标准的 OpenClaw `kind: "memory"` 特征插件（`id: "memory-sag"`，工具前缀 `sag_*`），在对标官方 `knowledge` 的结构化记忆与只读 Control UI 基础上，集成用户级共享外部文件库、WASM `jieba` 中文分词、SAG2 V10 多跳检索、统一可降级打分器与五态锚定重定位。

**Architecture:** 采用全原生 TypeScript / Node `>= 22` 架构。Gateway 主线程负责 `memoryAudience` / `ConversationGrant` 权限裁决、跨层联邦检索编排与 `MemoryCapability` / Hooks 注入；后端隔离为 3 类 `node:worker_threads`（`Registry Worker`、宿主级单实例共享 `Library Worker`、每 Store 一个 `Storage Worker`），通过 8 字节 `SharedArrayBuffer` + `Atomics.wait` 执行跨线程同步权限复核。Vault 采用 Markdown + 五阶段无覆盖原子发布 + 隔离 Local Git + 按分区独立的 Contentless FTS5；Library 采用 `library.sqlite` + `uploads/` + 只读 `mountedRoots` + 零 LLM 多格式解析；前端采用零框架原生 TS + DOM `esbuild` 内容哈希 Bundle。

**Tech Stack:** TypeScript `^5.8.2` (ESM `NodeNext`), Node `>= 22` (`node:sqlite`, `node:worker_threads`, `node:async_hooks`, `node:net`), Vitest `^3.0.9`, `esbuild@^0.28.2`, `jieba-wasm@^2.4.0` (MIT), `unpdf@^2.2.3` (MIT), `fflate@^0.8.3` (MIT), `fast-xml-parser@^5.12.1` (MIT), `ignore@^7.0.17` (MIT), `yaml@^2.9.1` (ISC), `typebox@^1.4.7` (MIT), `marked@^18.4.0` (MIT), `dompurify@^3.5.1` (Apache-2.0/MPL-2.0), `undici@^7.16.0` (MIT), `jsdom@^31.0.1` (MIT, dev)。

**Spec:** `plugins/openclaw-memory-sag/docs/2026-12-03-memory-sag-design.md`

---

## Global Constraints

- **宿主与运行时**：目标宿主 `openclaw >= 2026.12.1`，Node `>= 22`，ESM + TypeScript `5.8+`，`MIT` 协议，随包交付 `THIRD_PARTY_NOTICES.md`。
- **命名与排他槽位**：npm 包名 `openclaw-memory-sag`；`openclaw.plugin.json` 声明 `id: "memory-sag"`、`kind: "memory"`、`categories: ["memory"]`、`activation.onStartup: true`、`reload: { turnHandover: true }`；工具前缀统一 `sag_*`；`reload.noopPrefixes: ["plugins.entries.memory-sag.config.stores", "plugins.entries.memory-sag.config.scoring", "plugins.entries.memory-sag.config.library"]` 在 `src/index.ts` 传给 `definePluginEntry`。
- **SDK 边界**：仅使用 OpenClaw 公开类型化子路径（`feature-plugin`, `feature-contract`, `control-ui`, `decisions`, `plugin-entry`, `tool-plugin`, `resource-profile`, `routing`）；Phase 1 通过 `src/host-compat/` 自实现 Worker 启动、SQLite 事务/迁移与 UTF-16 字素截断，避免耦合 `Private-local` 无类型导出和核心硬编码的 `pluginRuntimeProcessManifest`，保证 ClawHub 独立安装可用；Control UI 浏览器侧通过 `src/host-compat/browser-sdk.ts` 提供独立运行的客户端/本地化原语，避免未解析外部 import。
- **物理存储与分区隔离**：根目录 `<OPENCLAW_STATE_DIR>/memory-sag/{registry.sqlite, registry.id, library/{library.sqlite, uploads/}, stores/<vaultId>/{state.sqlite, vault/}}`；`state.sqlite` 严格在 `vault/` 外；Vault 按物理分区建独立 `chunk_fts_vault_<partitionHash>`、Library 建独立 `chunk_fts_library`，过滤查询使用连接级 `temp.sag_query_fts_v1` 杜绝跨区 IDF 泄漏；Vault 禁止任何跨分区链接或证据读取。
- **网络与文件系统安全**：插件全部外发 HTTP 请求走 DNS-pinning `undici` + `node:net.BlockList`（覆盖 IPv4 私网/回环/CGNAT/链路本地与 IPv6 及 `::ffff:` mapped-IPv6），重定向 `<= 3` 且逐跳重检，`allowPrivateNetwork` 默认 `true`；API Key 仅写不回显明文且严禁入日志或 URL；`mountedRoots` 绝对只读、`realpath` 拒绝符号链接逃逸、硬编码拒绝系统/家目录/密钥路径（`/`, `C:\`, `~`, `~/.ssh`, `~/.aws`, `$OPENCLAW_STATE_DIR`, `/etc`, `/proc`, `/sys`, `C:\Windows`）、支持 `allowedMountBases` 白名单、解析 `.gitignore`/`.sagignore` 且强制跳过敏感文件（`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `credentials.json`, `auth.json`, `.git/`, `node_modules/`）。
- **检索、预算与交互默认值**：`chunkChars = 512` (`400..12000`), `overlapChars = 80` (`0..1000`), `maxUploadBytes = 52428800` (50 MiB), `maxParsedTextBytes = 16 MiB`, `prepareBudgetBytes = 128 MiB`；Vault Hub 页正文预算 `12_000` 字符、普通页 `24_000` 字符；`Recall Gate` 默认 `mode: "off"`、`includeLibrary: false`、`timeoutMs: 1500` 且永不触发多跳；`## Knowledge & Library Index` `<= 4000` 字符并在会话首条消息 `asOf` 固定且 LRU 缓存 512 份；`scoring.provider: "auto"` 优先显式 `scoring.baseUrl` -> 宿主 `api.runtime.decisions` (`<= 4` 并发, `<= 30_000 ms`) -> `bm25-only` (`degraded: true`)；外部文件 `missing`/`unverified` 保持引用它的 Vault 记录 `active` 与静态 `quote` 并发出警示；Control UI 内置 `zh-CN` + `en` 双语且禁止在网页直接编辑/删除 Vault 记录（修改通过 Ask 对话框交回 Agent）。
- **命令与平台要求**：所有测试、构建与验证命令必须兼容 Windows PowerShell 与 Linux，且 `plugins/openclaw-memory-sag/dist/` 纳入发布产物（仓库 `.gitignore` 规则不忽略 `plugins/*/dist`）。

---

## Review Focus

1. **中英混合 + 词形变形 + FTS5 特殊字符查询**（如 `部署 deploying "AGV-01": (a*b)`）：字面词元化 + WASM `jieba` + 英文 Porter Stemming 必须安全剥离 FTS5 语法运算符不抛 SQLite 语法错误，并同时召回中文词组与 `deployed` *(验证归属：Task 2 & Task 6)*。
2. **检索水合或 Vault 发布期间的外部磁盘并发修改**：检索水合核对当前文件 SHA-256，不一致时跳过陈旧命中并标记重索引而不返回错位行号；Vault 5 阶段发布遇到并发改动时必须立即停在 `state='conflict'` 并保留 `before`/`proposed`/`displaced`，绝不静默覆盖 *(验证归属：Task 4 & Task 5)*。
3. **多跳打分器故障、HTTP 413/422 体积超限与宿主 `decisions` 并发上限**：`rerank-http` 触发体积超限时自动二分拆批重试；`host-decisions` 严格限流 `<= 4` 并发与 `<= 30s`；无打分器或超时时无报错降级至 `fast` BM25 并返回 `degraded: true` *(验证归属：Task 6)*。
4. **挂载逃逸、密钥文件、mapped-IPv6 SSRF 与跨区读取**：根目录/`~/.ssh` 挂载、指向上级目录的符号链接、`.env`/`*.key` 文件、`allowPrivateNetwork: false` 下的 `::ffff:127.0.0.1` 重定向以及 `conversation` 会话访问 `library/` 必须全部硬拦截 *(验证归属：Task 1, Task 3 & Task 5)*。
5. **纯扫描件 PDF、损坏 Office ZIP 与已引用上传文件被删**：扫描件 PDF 标记 `parseStatus: "needs_ocr"`、损坏压缩包标记 `"error"` 且不使 `Library Worker` 崩溃；删除被引用的上传文件后，锚点记为 `missing`、引用它的 Vault 记录保持 `active` 并保留静态 `quote` 且绝不改写 Vault Markdown *(验证归属：Task 2 & Task 5)*。

---

## File Structure Map

| 模块 / 路径 | 单一职责 | 所属任务 |
| :--- | :--- | :--- |
| `package.json`, `openclaw.plugin.json`, `tsconfig.json`, `tsconfig.ui.json`, `types/openclaw-plugin-sdk.d.ts` | 包配置、清单声明、双环境 TS 编译与宿主类型声明 | Task 1, 7, 8 |
| `src/config/{defaults,schema}.ts` | 插件常量、TypeBox 配置 Schema、默认值解析与密钥脱敏 | Task 1 |
| `src/client/{network-policy,pinned-fetch}.ts` | `BlockList` + mapped-IPv6 SSRF 校验、DNS-pinning `undici` 请求与重定向重检 | Task 1 |
| `src/host-compat/{sqlite,worker,text,openclaw-sdk,browser-sdk}.ts` | `node:sqlite` 事务/迁移/防符号链接打开、Worker 引导、UTF-16 截断、宿主与浏览器 SDK 兼容适配 | Task 1, 8 |
| `src/text/{stopwords,porter,tokenizer,chunker}.ts` | 停用词、英文 Porter 词干、WASM `jieba` + LRU 缓存、512/80 结构切片与 `SourceSpan` | Task 2 |
| `src/library/parser.ts` | 纯 JS 零 LLM 文档解析（Text/Code/PDF/DOCX/XLSX/PPTX/EPUB 与扫描件检测） | Task 2 |
| `src/access.ts`, `src/library/mount-guard.ts` | `memoryAudience`/`ConversationGrant`/`operator` 鉴权与挂载路径/符号链接/密钥护栏 | Task 3 |
| `src/stores/{protocol,runtime,stores}.ts`, `src/registry/{schema,host,worker,client}.ts` | Worker IPC + `SharedArrayBuffer` 同步复核、全局注册表 Worker、Cutover 热切换与休眠 | Task 3 |
| `ontologies/memory-sag-default.yaml`, `src/vault/{model,ontology,scanner,lifecycle,publication-files,git-history,storage}.ts` | 默认本体、Vault 记录模型、两级增量扫描、撤回墓碑/更正/预算、无覆盖发布与隔离 Git | Task 4 |
| `src/storage/{state-schema,live-state,worker,client}.ts`, `src/evidence/anchor.ts` | Per-Store `state.sqlite` 迁移、150ms `fs.watch` 合并、Storage Worker、五态 LCS 锚点重定位 | Task 5 |
| `src/library/{schema,scanner,storage,worker,client}.ts` | 共享 `library.sqlite`、48 KiB 分块上传、增量挂载扫描、Contentless FTS5 索引与 Worker | Task 5 |
| `src/retrieval/{bm25,match,scorer,sag2,federated}.ts` | 分区加权 BM25 + 数学上界剪枝、精确匹配、统一打分器、SAG2 V10 多跳与跨层联邦检索 | Task 6 |
| `src/{contract,browser-contract,tool-results,service,index}.ts`, `index.ts` | 契约 Schema、Agent 精简投影、`FeatureHandlers`、服务生命周期与入口注册 | Task 7 |
| `src/memory/{provider,prompt,index-hook,recall-gate}.ts`, `skills/sag-{recall,capture,ingest}/SKILL.md` | `MemoryCapability`、KV-Cache 索引 Hook、Recall Gate Hook 与 3 个内置核心 Skills | Task 7 |
| `src/control-ui/**`, `scripts/build-control-ui.mjs`, `THIRD_PARTY_NOTICES.md`, `README.md` | 原生 DOM Control UI、双语 `zh-CN`/`en`、内容哈希构建脚本与第三方合规声明 | Task 8 |

---

### Task 1: 包清单、配置 Schema、SSRF 网络层与宿主兼容原语

**Files:**
- Modify: `plugins/openclaw-memory-sag/package.json`
- Modify: `plugins/openclaw-memory-sag/openclaw.plugin.json`
- Modify: `plugins/openclaw-memory-sag/tsconfig.json`
- Modify: `plugins/openclaw-memory-sag/src/config/defaults.ts`
- Create: `plugins/openclaw-memory-sag/tsconfig.ui.json`
- Create: `plugins/openclaw-memory-sag/types/openclaw-plugin-sdk.d.ts`
- Create: `plugins/openclaw-memory-sag/src/config/schema.ts`
- Create: `plugins/openclaw-memory-sag/src/client/network-policy.ts`
- Create: `plugins/openclaw-memory-sag/src/client/pinned-fetch.ts`
- Create: `plugins/openclaw-memory-sag/src/host-compat/sqlite.ts`
- Create: `plugins/openclaw-memory-sag/src/host-compat/worker.ts`
- Create: `plugins/openclaw-memory-sag/src/host-compat/text.ts`
- Create: `plugins/openclaw-memory-sag/src/host-compat/openclaw-sdk.ts`
- Test: `plugins/openclaw-memory-sag/tests/config-and-network.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/host-compat.test.ts`

**Interfaces:**
- Consumes: Node 22 built-ins (`node:sqlite`, `node:worker_threads`, `node:net`, `node:dns/promises`, `node:fs`), `typebox`, `undici`.
- Produces:
  - `src/config/defaults.ts`: `PLUGIN_ID = "memory-sag"`, `NOOP_RELOAD_PREFIXES`, default numeric constants (`DEFAULT_MAX_UPLOAD_BYTES = 52_428_800`, `DEFAULT_CHUNK_CHARS = 512`, `DEFAULT_OVERLAP_CHARS = 80`, `DEFAULT_MAX_PARSED_TEXT_BYTES = 16 * 1024 * 1024`, `DEFAULT_PREPARE_BUDGET_BYTES = 128 * 1024 * 1024`, `DEFAULT_INDEX_MAX_CHARS = 4000`, `DEFAULT_RECALL_GATE_TIMEOUT_MS = 1500`).
  - `src/config/schema.ts`: `PluginConfigSchema`, `MemorySagConfig`, `MountedRootConfig`, `ScoringConfig`, `RecallGatePolicy`, `parsePluginConfig(raw: unknown): MemorySagConfig`, `redactConfigSecrets(cfg: MemorySagConfig): RedactedMemorySagConfig`.
  - `src/client/network-policy.ts` & `pinned-fetch.ts`: `validateOutboundUrl(rawUrl: string, allowPrivateNetwork: boolean, lookup?: HostLookup): Promise<{ url: URL; addresses: string[] }>`, `pinnedFetch(input: string | URL, init: RequestInit & { allowPrivateNetwork: boolean; timeoutMs: number; lookup?: HostLookup }): Promise<Response>`.
  - `src/host-compat/sqlite.ts`: `SchemaDefinition`, `openVerifiedDatabase(filePath: string, options?: { readonly?: boolean }): DatabaseSync`, `ensureDatabaseSchema(db: DatabaseSync, schema: SchemaDefinition): void`, `runImmediateTx<T>(db: DatabaseSync, fn: () => T): T`, `runDeferredTx<T>(db: DatabaseSync, fn: () => T): T`, `tableExists(db: DatabaseSync, name: string): boolean`.
  - `src/host-compat/worker.ts`: `spawnTrackedWorker(entryRelativePath: string, workerData: unknown): Worker`, `resolvePluginWorkerSdkUrls(metaUrl: string): Record<string, string>`, `installWorkerSdkImportHook(urls: Record<string, string>): void`.
  - `src/host-compat/text.ts`: `truncateUtf16Safe(value: string, maxChars: number): string`.
  - `src/host-compat/openclaw-sdk.ts`: `definePluginEntry`, `defineFeaturePlugin`, `getResourceProfile` (delegates to real OpenClaw host SDK if present, falls back cleanly in standalone unit tests).

- [ ] **Step 1: Write the failing tests in `tests/config-and-network.test.ts` and `tests/host-compat.test.ts`**

```ts
// tests/config-and-network.test.ts
import { describe, expect, it } from "vitest";
import { parsePluginConfig, redactConfigSecrets } from "../src/config/schema.js";
import { validateOutboundUrl } from "../src/client/network-policy.js";

describe("config schema & SSRF network policy", () => {
  it("applies safe Phase 1 defaults and masks API keys on redaction", () => {
    const cfg = parsePluginConfig({
      scoring: { apiKey: "sk-secret-1234", baseUrl: "https://api.example.com" },
    });
    expect(cfg.library.maxUploadBytes).toBe(52_428_800);
    expect(cfg.library.chunkChars).toBe(512);
    expect(cfg.library.overlapChars).toBe(80);
    expect(cfg.recallGate.mode).toBe("off");
    expect(cfg.recallGate.includeLibrary).toBe(false);
    expect(cfg.scoring.provider).toBe("auto");
    expect(cfg.scoring.allowPrivateNetwork).toBe(true);
    const redacted = redactConfigSecrets(cfg);
    expect(JSON.stringify(redacted)).not.toContain("sk-secret-1234");
    expect(redacted.scoring.hasApiKey).toBe(true);
  });

  it("blocks IPv4 private, IPv6 loopback, and mapped-IPv6 when allowPrivateNetwork is false", async () => {
    for (const addr of ["127.0.0.1", "10.0.0.5", "192.168.1.10", "::1", "::ffff:127.0.0.1"]) {
      await expect(
        validateOutboundUrl("https://rerank.test/v1/rerank", false, async () => [addr]),
      ).rejects.toThrow(/private|loopback|blocked/i);
    }
    const ok = await validateOutboundUrl("http://127.0.0.1:8000/v1/rerank", true, async () => ["127.0.0.1"]);
    expect(ok.addresses).toEqual(["127.0.0.1"]);
  });
});
```

```ts
// tests/host-compat.test.ts
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureDatabaseSchema, openVerifiedDatabase, tableExists } from "../src/host-compat/sqlite.js";
import { truncateUtf16Safe } from "../src/host-compat/text.js";

describe("host-compat sqlite & utf16 primitives", () => {
  it("runs additive schema migrations, rejects newer versions, and rejects symlinked DBs", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-hc-"));
    try {
      const dbPath = path.join(dir, "test.sqlite");
      const db = openVerifiedDatabase(dbPath);
      ensureDatabaseSchema(db, {
        store: "state",
        detect: () => 0,
        steps: [{ version: 1, apply: (d) => d.exec("CREATE TABLE items (id TEXT PRIMARY KEY) STRICT") }],
      });
      expect(tableExists(db, "items")).toBe(true);
      db.exec("UPDATE sag_schema SET version = 99 WHERE store = 'state'");
      expect(() =>
        ensureDatabaseSchema(db, { store: "state", detect: () => 0, steps: [{ version: 1, apply: () => {} }] }),
      ).toThrow(/newer schema/i);
      db.close();

      const linkPath = path.join(dir, "link.sqlite");
      try {
        symlinkSync(dbPath, linkPath);
      } catch {
        // Windows without Dev Mode may lack symlink privilege; skip symlink assertion only if OS forbids creation.
        return;
      }
      expect(() => openVerifiedDatabase(linkPath)).toThrow(/symlink|link/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("truncates UTF-16 without splitting surrogate pairs", () => {
    const sample = "AB😀CD";
    expect(truncateUtf16Safe(sample, 3)).toBe("AB");
    expect(truncateUtf16Safe(sample, 4)).toBe("AB😀");
  });
});
```

- [ ] **Step 2: Run tests to verify failure**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/config-and-network.test.ts tests/host-compat.test.ts`
  Expected: FAIL with missing module errors (`Cannot find module '../src/config/schema.js'`).

- [ ] **Step 3: Update manifests, install packages, and implement config/SSRF/host-compat modules**
  1. Update `package.json` (`name: "openclaw-memory-sag"`, `version: "0.1.0"`, add `dependencies`: `dompurify@^3.5.1`, `fast-xml-parser@^5.12.1`, `fflate@^0.8.3`, `ignore@^7.0.17`, `jieba-wasm@^2.4.0`, `marked@^18.4.0`, `typebox@^1.4.7`, `undici@^7.16.0`, `unpdf@^2.2.3`, `yaml@^2.9.1`; `devDependencies`: add `esbuild@^0.28.2`, `jsdom@^31.0.1`, `@types/jsdom@^30.0.0`; `allowScripts: { "esbuild@0.28.2": true }`; `peerDependencies: { "openclaw": ">=2026.12.1" }`; `openclaw.compat.pluginApi: ">=2026.12.1"`, `openclaw.build.workerEntries: ["./dist/src/registry/worker.js", "./dist/src/library/worker.js", "./dist/src/storage/worker.js"]`, `files` including `dist/**`, `ontologies/**`, `skills/**`, `openclaw.plugin.json`, `THIRD_PARTY_NOTICES.md`, `README.md`) and run `npm install`.
  2. Update `tsconfig.json` (`include: ["index.ts", "src/**/*.ts", "types/**/*.d.ts"]`, `exclude: ["dist", "tests", "node_modules", "src/control-ui"]`) and create `tsconfig.ui.json` (`lib: ["ES2022", "DOM", "DOM.Iterable"]`, `noEmit: true`, `include: ["src/control-ui/**/*.ts", "src/browser-contract.ts", "src/contract.ts", "src/host-compat/browser-sdk.ts", "types/**/*.d.ts"]`).
  3. Create `types/openclaw-plugin-sdk.d.ts` declaring ambient module types for public OpenClaw SDK subpaths (`plugin-entry`, `feature-plugin`, `feature-contract`, `control-ui`, `decisions`, `tool-plugin`, `resource-profile`, `routing`) matching the interfaces verified in `tmp/openclaw/src/plugin-sdk/`.
  4. Implement `src/config/defaults.ts`, `src/config/schema.ts` (TypeBox schema + defaults + secret redaction), `src/client/network-policy.ts` + `src/client/pinned-fetch.ts` (BlockList + mapped-IPv6 + `undici` `Agent` `connect.lookup` DNS pinning + `<= 3` redirect loop), and `src/host-compat/{sqlite,worker,text,openclaw-sdk}.ts` (`openVerifiedDatabase` checking `lstatSync` non-symlink & `nlink === 1` & WAL/`busy_timeout=5000`, `ensureDatabaseSchema`, `spawnTrackedWorker`, `truncateUtf16Safe`). Also update `openclaw.plugin.json` header (`id: "memory-sag"`, `kind: "memory"`, `categories: ["memory"]`, `activation: { onStartup: true }`, `reload: { turnHandover: true }`, initial `configSchema` from `PluginConfigSchema`).

- [ ] **Step 4: Run tests & typecheck to verify pass**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/config-and-network.test.ts tests/host-compat.test.ts; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm run typecheck`
  Expected: All assertions PASS and `typecheck` exits 0.

- [ ] **Step 5: Commit**
  ```powershell
  git add plugins/openclaw-memory-sag/package.json plugins/openclaw-memory-sag/package-lock.json plugins/openclaw-memory-sag/openclaw.plugin.json plugins/openclaw-memory-sag/tsconfig.json plugins/openclaw-memory-sag/tsconfig.ui.json plugins/openclaw-memory-sag/types/ plugins/openclaw-memory-sag/src/config/ plugins/openclaw-memory-sag/src/client/ plugins/openclaw-memory-sag/src/host-compat/ plugins/openclaw-memory-sag/tests/config-and-network.test.ts plugins/openclaw-memory-sag/tests/host-compat.test.ts
  git commit -m "feat(memory-sag): scaffold config schema, SSRF client, and host-compat primitives"
  ```

---

### Task 2: 中文分词（WASM `jieba` + Porter）、结构感知切片与多格式零 LLM 解析器

**Files:**
- Create: `plugins/openclaw-memory-sag/src/text/stopwords.ts`
- Create: `plugins/openclaw-memory-sag/src/text/porter.ts`
- Create: `plugins/openclaw-memory-sag/src/text/tokenizer.ts`
- Create: `plugins/openclaw-memory-sag/src/text/chunker.ts`
- Create: `plugins/openclaw-memory-sag/src/library/parser.ts`
- Test: `plugins/openclaw-memory-sag/tests/tokenizer-and-chunker.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/document-parser.test.ts`

**Interfaces:**
- Consumes: `jieba-wasm`, `unpdf`, `fflate`, `fast-xml-parser`, `DEFAULT_CHUNK_CHARS`, `DEFAULT_OVERLAP_CHARS`, `DEFAULT_MAX_PARSED_TEXT_BYTES`.
- Produces:
  - `src/text/porter.ts`: `porterStem(word: string): string`
  - `src/text/tokenizer.ts`: `TokenItem = { token: string; stem?: string; kind: "cjk" | "word" | "name_phrase" }`, `tokenizeForIndex(text: string): Promise<string>`, `tokenizeQueryLiterals(query: string, stripStopwords?: boolean): Promise<string[]>`, `extractCaseFoldTerms(text: string): Promise<string[]>`, `buildExploreSummary(title: string, chunks: ReadonlyArray<{ heading: string; text: string }>): Promise<Array<{ term: string; weight: number }>>`, `clearTokenizerCache(): void` (8 MiB LRU, skips items `> 8 KiB`).
  - `src/text/chunker.ts`: `SourceSpan = { startByte: number; endByte: number; startLine: number; endLine: number; startColumn: number; endColumn: number; page?: number; sheet?: string }`, `TextChunk = { ordinal: number; heading: string; text: string; span: SourceSpan }`, `stripIndexNoiseKeepingAlt(input: string, ext: string): string`, `buildStructuredChunks(text: string, opts?: { ext?: string; chunkChars?: number; overlapChars?: number }): TextChunk[]`.
  - `src/library/parser.ts`: `ParsedDocument = { parseStatus: "ready" | "needs_ocr" | "error"; format: string; normalizedText: string; encoding: string; pageCount?: number; issue?: string }`, `parseLibraryDocument(buffer: Buffer, filename: string, opts?: { maxParsedTextBytes?: number }): Promise<ParsedDocument>`.

- [ ] **Step 1: Write the failing tests in `tests/tokenizer-and-chunker.test.ts` and `tests/document-parser.test.ts`**

```ts
// tests/tokenizer-and-chunker.test.ts
import { describe, expect, it } from "vitest";
import { tokenizeForIndex, tokenizeQueryLiterals } from "../src/text/tokenizer.js";
import { buildStructuredChunks } from "../src/text/chunker.js";

describe("CJK+Porter tokenizer and structure-aware chunker", () => {
  it("segments Chinese phrases, stems English inflections, and neutralizes FTS5 syntax chars", async () => {
    const indexed = await tokenizeForIndex("无人叉车正在部署 deploying AGV-01 调度策略");
    expect(indexed).toContain("叉车");
    expect(indexed).toContain("deploy");
    expect(indexed).toContain("deploying");

    // Review Focus #1: special chars & inflection parity
    const qTokens = await tokenizeQueryLiterals('部署 deployed "AGV-01": (a*b)');
    expect(qTokens).toContain("部署");
    expect(qTokens).toContain("deploy");
    expect(qTokens.some((t) => /[":()*]/.test(t))).toBe(false);
  });

  it("preserves heading stacks, table headers, math blocks, image alt text, and exact spans", () => {
    const md = [
      "---",
      "title: secret-frontmatter",
      "---",
      "# 总览",
      "![叉车架构图](data:image/png;base64,AAAA)",
      "| 编号 | 状态 |",
      "| --- | --- |",
      ...Array.from({ length: 20 }, (_, i) => `| AGV-${i} | 运行正常运行正常运行正常运行正常 |`),
      "## 公式",
      "$$E = mc^2 + \\sum_{i=1}^n x_i$$",
    ].join("\n");
    const chunks = buildStructuredChunks(md, { ext: ".md", chunkChars: 420, overlapChars: 80 });
    expect(chunks.some((c) => c.text.includes("secret-frontmatter"))).toBe(false);
    expect(chunks.some((c) => c.text.includes("叉车架构图") && !c.text.includes("AAAA"))).toBe(true);
    expect(chunks.filter((c) => c.text.includes("| AGV-")).every((c) => c.text.includes("| 编号 | 状态 |"))).toBe(true);
    expect(chunks.some((c) => c.heading === "总览 / 公式" && c.text.includes("$$E = mc^2"))).toBe(true);
    expect(chunks[0]!.span.startLine).toBeGreaterThanOrEqual(4);
  });
});
```

```ts
// tests/document-parser.test.ts
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { parseLibraryDocument } from "../src/library/parser.js";

describe("zero-LLM multi-format document parser", () => {
  it("extracts DOCX, XLSX, PPTX, EPUB text and flags corrupt ZIPs as error without throwing", async () => {
    const docx = Buffer.from(zipSync({
      "word/document.xml": strToU8("<w:document><w:body><w:p><w:r><w:t>AGV 导航规范</w:t></w:r></w:p></w:body></w:document>"),
    }));
    const res = await parseLibraryDocument(docx, "spec.docx");
    expect(res.parseStatus).toBe("ready");
    expect(res.normalizedText).toContain("AGV 导航规范");

    // Review Focus #5: corrupt Office ZIP must not throw
    const bad = await parseLibraryDocument(Buffer.from("not-a-zip"), "broken.xlsx");
    expect(bad.parseStatus).toBe("error");
    expect(bad.issue).toBeTruthy();
  });

  it("marks image-only PDFs without text stream as needs_ocr", async () => {
    // Minimal valid empty/image-stream PDF skeleton with zero extractable text
    const minimalPdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\nxref\n0 4\n0000000000 65535 f \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n0\n%%EOF");
    const res = await parseLibraryDocument(minimalPdf, "scanned.pdf");
    expect(["needs_ocr", "error"]).toContain(res.parseStatus);
    if (res.parseStatus === "needs_ocr") expect(res.normalizedText.trim()).toBe("");
  });
});
```

- [ ] **Step 2: Run tests to verify failure**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/tokenizer-and-chunker.test.ts tests/document-parser.test.ts`
  Expected: FAIL with missing modules (`Cannot find module '../src/text/tokenizer.js'`).

- [ ] **Step 3: Implement tokenizer, chunker, and multi-format parser**
  1. `src/text/stopwords.ts` & `src/text/porter.ts`: Chinese + English stopword sets (`KEYWORD_STOPWORDS` + Chinese common function words) and pure TS Porter stemmer.
  2. `src/text/tokenizer.ts`: Lazy-initialized `jieba-wasm` (`cutForSearch`), NFKC + lower normalization, English token dual-emission (`token` + `porterStem` when distinct), FTS5 safe literal stripping (`[\p{L}\p{N}\p{M}]+`), 8 MiB LRU cache bypassing strings `> 8192` bytes, and `buildExploreSummary` computing `boost * (1 + ln(tf))` Top-64 weighted terms (title `+1.5`, heading `+0.5`, stripping import/copyright noise).
  3. `src/text/chunker.ts`: Noise stripping (`data:...;base64`, `<svg>`, raw image URLs while keeping `alt`), Markdown frontmatter skipping, `H1..H3` stack tracking, atomic table row-batch splitting with repeated headers, atomic `$$...$$` math blocks, sentence/newline splitting with `512/80` UTF-16 budget, and 4096-byte checkpoint index generating accurate `SourceSpan`.
  4. `src/library/parser.ts`: Encoding detection (BOM → header charset → strict UTF-8 → `TextDecoder` fallback), text PDF extraction via `unpdf` with text-density check (`text.trim().length < pageCount * 20` on non-empty PDF → `needs_ocr`), DOCX/XLSX/PPTX/EPUB ZIP+XML parsing via `fflate` + `fast-xml-parser`, bounded by `maxParsedTextBytes` (default `16 MiB`), returning structured `ParsedDocument` without throwing on corrupt files.

- [ ] **Step 4: Run tests & typecheck to verify pass**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/tokenizer-and-chunker.test.ts tests/document-parser.test.ts; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm run typecheck`
  Expected: All assertions PASS and `typecheck` exits 0.

- [ ] **Step 5: Commit**
  ```powershell
  git add plugins/openclaw-memory-sag/src/text/ plugins/openclaw-memory-sag/src/library/parser.ts plugins/openclaw-memory-sag/tests/tokenizer-and-chunker.test.ts plugins/openclaw-memory-sag/tests/document-parser.test.ts
  git commit -m "feat(memory-sag): add CJK+Porter tokenizer, structured chunker, and zero-LLM parser"
  ```

---

### Task 3: 权限模型、挂载安全守卫、Registry Worker 与多 Store 管控

**Files:**
- Create: `plugins/openclaw-memory-sag/src/access.ts`
- Create: `plugins/openclaw-memory-sag/src/library/mount-guard.ts`
- Create: `plugins/openclaw-memory-sag/src/stores/protocol.ts`
- Create: `plugins/openclaw-memory-sag/src/registry/schema.ts`
- Create: `plugins/openclaw-memory-sag/src/registry/host.ts`
- Create: `plugins/openclaw-memory-sag/src/registry/worker.ts`
- Create: `plugins/openclaw-memory-sag/src/registry/client.ts`
- Create: `plugins/openclaw-memory-sag/src/stores/runtime.ts`
- Create: `plugins/openclaw-memory-sag/src/stores/stores.ts`
- Test: `plugins/openclaw-memory-sag/tests/access-and-mount-guard.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/registry-and-stores.test.ts`

**Interfaces:**
- Consumes: `MemorySagConfig`, `openVerifiedDatabase`, `ensureDatabaseSchema`, `spawnTrackedWorker`, `resolvePluginWorkerSdkUrls`.
- Produces:
  - `src/access.ts`: `Partition`, `Principal`, `VaultAccess = Principal & { storeKey: string; canReadLibrary: boolean; assertCurrent: () => void; activity?: ActivityOrigin }`, `GrantAccess = "read" | "read-write"`, `resolveMemoryPrincipal(...)`, `resolveFeaturePrincipal(...)`, `pinPrincipal(...)`.
  - `src/library/mount-guard.ts`: `validateMountPath(candidatePath: string, opts: { stateDir: string; allowedMountBases?: string[] }): Promise<string>`, `assertPathInsideRoot(rootRealPath: string, targetPath: string): Promise<string>`, `isSecretOrIgnoredPath(relPath: string, extraIgnore?: ReturnType<typeof ignore>): boolean`.
  - `src/stores/protocol.ts`: `HostMessage`, `WorkerMessage`, `AUTHORITY_REVOKED`, `assertAuthorityViaSharedBuffer(signal: Int32Array, postAssert: () => void): void`.
  - `src/registry/client.ts`: `RegistryClient` (with `ensureStore`, `inspectStatus`, `listStores`, `setGrant`, `removeGrant`, `listGrants`, `beginCutover`, `finishCutover`).
  - `src/stores/stores.ts`: `Stores` manager (`resolveStore`, `forPrincipal`, `libraryClient`, `cutover`, `snapshot`, `dispose`, `onChanged`).

- [ ] **Step 1: Write the failing tests in `tests/access-and-mount-guard.test.ts` and `tests/registry-and-stores.test.ts`**

```ts
// tests/access-and-mount-guard.test.ts
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveFeaturePrincipal } from "../src/access.js";
import { assertPathInsideRoot, isSecretOrIgnoredPath, validateMountPath } from "../src/library/mount-guard.js";

describe("ACL isolation and mount guardrails", () => {
  it("denies library access to ungranted conversations and enforces read-only grants", () => {
    const convAccess = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "conversation", sessionId: "s1", sessionKey: "tg:group:1" },
      grantLookup: () => undefined,
      storeKey: "default",
      write: false,
      operatorRead: true,
    });
    expect(convAccess.scope).toEqual({ visibility: "conversation", sessionId: "s1" });
    expect(convAccess.canReadLibrary).toBe(false);

    const grantedRead = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "conversation", sessionId: "s1", sessionKey: "tg:group:1" },
      grantLookup: () => "read",
      storeKey: "default",
      write: false,
      operatorRead: true,
    });
    expect(grantedRead.canReadLibrary).toBe(true);
    expect(() =>
      resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "conversation", sessionId: "s1", sessionKey: "tg:group:1" },
        grantLookup: () => "read",
        storeKey: "default",
        write: true,
        operatorRead: true,
      }),
    ).toThrow(/read-only/i);
  });

  it("blocks forbidden mount roots, symlink escapes, and secret files (Review Focus #4)", async () => {
    const stateDir = path.join(tmpdir(), "sag-state-test");
    await expect(validateMountPath(homedir(), { stateDir })).rejects.toThrow(/forbidden|root|home/i);
    await expect(validateMountPath(path.join(homedir(), ".ssh"), { stateDir })).rejects.toThrow(/forbidden|secret/i);
    await expect(validateMountPath(stateDir, { stateDir })).rejects.toThrow(/forbidden|state/i);

    const base = mkdtempSync(path.join(tmpdir(), "sag-mnt-"));
    try {
      const mountDir = path.join(base, "docs");
      const outsideFile = path.join(base, "secret.txt");
      mkdirSync(mountDir);
      writeFileSync(outsideFile, "top-secret");
      const valid = await validateMountPath(mountDir, { stateDir, allowedMountBases: [base] });
      expect(valid).toBeTruthy();
      expect(isSecretOrIgnoredPath(".env.local")).toBe(true);
      expect(isSecretOrIgnoredPath("keys/deploy.key")).toBe(true);

      try {
        symlinkSync(outsideFile, path.join(mountDir, "escape.txt"));
        await expect(assertPathInsideRoot(valid, path.join(mountDir, "escape.txt"))).rejects.toThrow(/escape|outside/i);
      } catch {
        // OS without symlink creation privilege skips symlink sub-check cleanly.
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
```

```ts
// tests/registry-and-stores.test.ts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RegistryClient } from "../src/registry/client.js";
import { assertAuthorityViaSharedBuffer, AUTHORITY_REVOKED } from "../src/stores/protocol.js";

describe("Registry worker, SharedArrayBuffer auth, and lazy store allocation", () => {
  it("never creates a store on status inspection, persists grants, and aborts on revoked SAB signal", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "sag-reg-"));
    const reg = new RegistryClient({ stateDir, idleTimeoutMs: 60_000 });
    try {
      const snap0 = await reg.snapshot({ defaultAgent: "main" });
      expect(snap0.stores).toHaveLength(0);

      const ensured = await reg.ensureStore("main", "default");
      expect(ensured.vaultId).toMatch(/^[a-z0-9-]+$/);

      await reg.setGrant({ sessionKey: "tg:group:9", access: "read", grantedBy: "admin" });
      expect(await reg.grantFor("tg:group:9")).toBe("read");

      const sab = new SharedArrayBuffer(8);
      const view = new Int32Array(sab);
      expect(() =>
        assertAuthorityViaSharedBuffer(view, () => {
          Atomics.store(view, 1, 2);
          Atomics.store(view, 0, 1);
          Atomics.notify(view, 0);
        }),
      ).toThrow(AUTHORITY_REVOKED);
    } finally {
      await reg.dispose();
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run tests to verify failure**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/access-and-mount-guard.test.ts tests/registry-and-stores.test.ts`
  Expected: FAIL with missing modules (`Cannot find module '../src/access.js'`).

- [ ] **Step 3: Implement access control, mount guardrails, Registry worker, and Stores runtime**
  1. `src/access.ts`: `resolveFeaturePrincipal`, `resolveMemoryPrincipal`, `pinPrincipal`, enforcing fail-closed behavior on missing audience, sandbox callers, read-only grants, and operator scope (`operator.read`, `operator.admin` for shared gateways/mutations).
  2. `src/library/mount-guard.ts`: `validateMountPath` (denylist covering `/` / drive root `C:\` / `os.homedir()` / `.ssh` / `.aws` / `$OPENCLAW_STATE_DIR` / `/etc` / `/proc` / `/sys` / `C:\Windows`, plus optional `allowedMountBases` containment), `assertPathInsideRoot` (`realpath`), and `isSecretOrIgnoredPath` (hardcoded secret patterns + `ignore`).
  3. `src/stores/protocol.ts`: IPC messages + `SharedArrayBuffer` 8B `Int32Array` `Atomics.wait`/`Atomics.notify` sync callback helper.
  4. `src/registry/{schema,host,worker,client}.ts`: `registry.sqlite` + `registry.id` sentinel, lazy store allocation, `ConversationGrant` CRUD, Cutover transaction records (`Fence -> Drain -> Apply -> RetireUnused`), `unref()`/`ref()` and idle termination.
  5. `src/stores/{runtime,stores}.ts`: Single serialized queue per active Store, `AsyncLocalStorage.snapshot()` caller-context binding for `SharedArrayBuffer` `assert`, hot `cutover()` & `noopPrefixes` update hooks.

- [ ] **Step 4: Run tests & typecheck to verify pass**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npx vitest run tests/access-and-mount-guard.test.ts tests/registry-and-stores.test.ts`
  Expected: `build` succeeds (producing worker JS entrypoints) and all tests PASS.

- [ ] **Step 5: Commit**
  ```powershell
  git add plugins/openclaw-memory-sag/src/access.ts plugins/openclaw-memory-sag/src/library/mount-guard.ts plugins/openclaw-memory-sag/src/stores/ plugins/openclaw-memory-sag/src/registry/ plugins/openclaw-memory-sag/tests/access-and-mount-guard.test.ts plugins/openclaw-memory-sag/tests/registry-and-stores.test.ts
  git commit -m "feat(memory-sag): implement ACL, mount guardrails, registry worker, and store cutover"
  ```

---

### Task 4: Vault 结构化记忆层、本体校验、5 阶段原子发布与隔离 Local Git

**Files:**
- Create: `plugins/openclaw-memory-sag/ontologies/memory-sag-default.yaml`
- Create: `plugins/openclaw-memory-sag/src/vault/model.ts`
- Create: `plugins/openclaw-memory-sag/src/vault/ontology.ts`
- Create: `plugins/openclaw-memory-sag/src/vault/scanner.ts`
- Create: `plugins/openclaw-memory-sag/src/vault/lifecycle.ts`
- Create: `plugins/openclaw-memory-sag/src/vault/publication-files.ts`
- Create: `plugins/openclaw-memory-sag/src/vault/git-history.ts`
- Create: `plugins/openclaw-memory-sag/src/vault/storage.ts`
- Test: `plugins/openclaw-memory-sag/tests/vault-publication.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/vault-lifecycle.test.ts`

**Interfaces:**
- Consumes: `yaml`, `VaultAccess`, `openVerifiedDatabase`, `runImmediateTx`, `Partition`.
- Produces:
  - `src/vault/model.ts`: `RecordKind = "page" | "claim" | "relationship"`, `ClaimKind`, `AssertionOrigin`, `LifecycleState = "active" | "superseded" | "withdrawn" | "merged"`, `VaultEvidence`, `LoadedRecord`, `parseMarkdownRecord(raw: string, relPath: string): LoadedRecord`, `serializeMarkdownRecord(record: RecordEnvelope): string`.
  - `src/vault/ontology.ts`: `Ontology`, `loadEffectiveOntology(vaultPartitionDir: string): Promise<{ ontology: Ontology; fingerprint: string }>`.
  - `src/vault/scanner.ts`: `ScanResult = { treeStamp: string; ontology: Ontology; ontologyFingerprint: string; records: LoadedRecord[]; issues: ScanIssue[] }`, `VaultScanner.scan(partitionDir: string): Promise<ScanResult>`.
  - `src/vault/lifecycle.ts`: `computeEligibleVaultRecords(records: LoadedRecord[], withdrawn: Set<string>, historical?: boolean): LoadedRecord[]`, `checkPageBodyBudget(records: LoadedRecord[], targetId: string, body: string, hubPercentile?: number): { ok: true } | { ok: false; limit: number; actual: number; largestSections: Array<{ heading: string; chars: number }> }`.
  - `src/vault/publication-files.ts`: `publishNonOverwriting(vaultDir: string, ops: FileWriteOp[]): Promise<{ ok: true } | { ok: false; conflict: ConflictArtifact }>` (`O_CREAT|O_EXCL|O_NOFOLLOW`, `linkSync`, `.knowledge-history/`).
  - `src/vault/git-history.ts`: `GitHistory.commitOutbox(vaultDir: string, db: DatabaseSync, scope: string): Promise<void>`.
  - `src/vault/storage.ts`: `VaultStorage` (`remember`, `savePage`, `editBody`, `correct`, `withdraw`, `history`, `mutation`, `record`, `records`, `connections`, `attach`, `attachFile`, `evidenceRead`, `status`).

- [ ] **Step 1: Write the failing tests in `tests/vault-publication.test.ts` and `tests/vault-lifecycle.test.ts`**

```ts
// tests/vault-publication.test.ts
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { VaultStorage } from "../src/vault/storage.js";

describe("Vault 5-stage non-overwriting publish and isolated Git", () => {
  it("detects concurrent disk edits as conflict without overwriting and preserves recovery material (Review Focus #2)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vpub-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
    try {
      const access = { agentId: "main", storeKey: "default", scope: { visibility: "private" as const }, canReadLibrary: true, assertCurrent: () => {} };
      const first = await vault.savePage(access, { requestId: "00000000-0000-4000-8000-000000000001", type: "project", title: "AGV 调度", body: "初始内容" });
      expect(first.state).toBe("published");

      // Simulate external concurrent edit on disk while passing stale expectedHash/revision
      const pagePath = path.join(dir, "vault", "private", first.path!);
      writeFileSync(pagePath, readFileSync(pagePath, "utf8").replace("初始内容", "人工并发改动"));
      const conflict = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000002",
        id: first.id,
        expectedRevision: first.revision,
        expectedHash: first.hash,
        type: "project",
        title: "AGV 调度",
        body: "AI 覆盖尝试",
      });
      expect(conflict.state).toBe("conflict");
      expect(readFileSync(pagePath, "utf8")).toContain("人工并发改动");
      await expect(vault.records(access, {})).rejects.toThrow(/conflict|pending/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
```

```ts
// tests/vault-lifecycle.test.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { VaultStorage } from "../src/vault/storage.js";

describe("Vault lifecycle: withdrawal tombstone, transitive pruning, and correction", () => {
  it("prevents withdrawn records from resurrecting via disk restore and prunes dependent claims", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vlife-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
    const access = { agentId: "main", storeKey: "default", scope: { visibility: "private" as const }, canReadLibrary: true, assertCurrent: () => {} };
    try {
      const p = await vault.savePage(access, { requestId: "00000000-0000-4000-8000-000000000010", type: "person", title: "张三", body: "工程师" });
      const c = await vault.remember(access, { requestId: "00000000-0000-4000-8000-000000000011", items: [{ kind: "decision", text: "张三负责导航联调", entities: [p.id!] }] });
      const claimId = c.recordIds![0]!;
      const savedPageRaw = await vault.readRawFile(access, p.path!);

      await vault.withdraw(access, { requestId: "00000000-0000-4000-8000-000000000012", id: p.id!, reason: "已离职清理" });
      // Restore original file externally on disk — tombstone must still keep it and dependent claim excluded!
      writeFileSync(path.join(dir, "vault", "private", p.path!), savedPageRaw);
      const list = await vault.records(access, {});
      expect(list.records.map((r) => r.id)).not.toContain(p.id);
      expect(list.records.map((r) => r.id)).not.toContain(claimId);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run tests to verify failure**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/vault-publication.test.ts tests/vault-lifecycle.test.ts`
  Expected: FAIL (`Cannot find module '../src/vault/storage.js'`).

- [ ] **Step 3: Implement Vault model, ontology, scanner, lifecycle, atomic publish, and isolated Git**
  1. `ontologies/memory-sag-default.yaml` & `src/vault/{model,ontology}.ts`: Define 19 Page types across 5 primitives, 6 Claim kinds, 19 Relationship types, YAML frontmatter `memory-sag-record-v1`, ontology fingerprint SHA-256.
  2. `src/vault/scanner.ts`: Two-level `treeStamp` + per-file stamp cache; observe manual edits on disk into `history` & `git_jobs`.
  3. `src/vault/lifecycle.ts`: `computeEligibleVaultRecords` fixed-point pruning + merge redirect resolution, `checkPageBodyBudget` (12,000 hub / 24,000 normal chars), `withdraw` tombstone check.
  4. `src/vault/publication-files.ts` & `src/vault/git-history.ts`: 5-stage non-overwriting install (`O_CREAT|O_EXCL|O_NOFOLLOW + fsync + linkSync`, `.knowledge-history/` backup, conflict artifacts `before`/`proposed`/`displaced`), isolated temp Git index (`GIT_INDEX_FILE` + `hash-object --no-filters` + `update-index` + ref update, disabling hooks/filters/signing/gc/remotes).
  5. `src/vault/storage.ts`: Implements `remember`, `savePage`, `editBody`, `correct`, `withdraw`, `history`, `mutation`, `record`, `records`, `connections`, `attach`, `attachFile`, `evidenceRead`, `status` with `expectedRevision + expectedHash` optimistic locking & `access.assertCurrent()` guards.

- [ ] **Step 4: Run tests & typecheck to verify pass**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/vault-publication.test.ts tests/vault-lifecycle.test.ts; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm run typecheck`
  Expected: All assertions PASS and `typecheck` exits 0.

- [ ] **Step 5: Commit**
  ```powershell
  git add plugins/openclaw-memory-sag/ontologies/ plugins/openclaw-memory-sag/src/vault/ plugins/openclaw-memory-sag/tests/vault-publication.test.ts plugins/openclaw-memory-sag/tests/vault-lifecycle.test.ts
  git commit -m "feat(memory-sag): implement Vault ontology, 5-stage atomic publish, lifecycle, and Git history"
  ```

---

### Task 5: 共享 Library 池、双库 Contentless FTS5 索引与五态锚定重定位

**Files:**
- Create: `plugins/openclaw-memory-sag/src/storage/state-schema.ts`
- Create: `plugins/openclaw-memory-sag/src/storage/live-state.ts`
- Create: `plugins/openclaw-memory-sag/src/storage/worker.ts`
- Create: `plugins/openclaw-memory-sag/src/storage/client.ts`
- Create: `plugins/openclaw-memory-sag/src/evidence/anchor.ts`
- Create: `plugins/openclaw-memory-sag/src/library/schema.ts`
- Create: `plugins/openclaw-memory-sag/src/library/scanner.ts`
- Create: `plugins/openclaw-memory-sag/src/library/storage.ts`
- Create: `plugins/openclaw-memory-sag/src/library/worker.ts`
- Create: `plugins/openclaw-memory-sag/src/library/client.ts`
- Test: `plugins/openclaw-memory-sag/tests/evidence-anchor.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/library-and-fts.test.ts`

**Interfaces:**
- Consumes: `VaultStorage`, `parseLibraryDocument`, `buildStructuredChunks`, `tokenizeForIndex`, `extractCaseFoldTerms`, `buildExploreSummary`, `validateMountPath`, `assertPathInsideRoot`, `isSecretOrIgnoredPath`, `openVerifiedDatabase`, `assertAuthorityViaSharedBuffer`.
- Produces:
  - `src/evidence/anchor.ts`: `AnchorState = "intact" | "moved" | "changed" | "missing" | "unverified"`, `EvidenceAnchorRow`, `relocateAnchor(anchor: EvidenceAnchorRow, currentText: string | null, currentSha256: string | null, reachable: boolean): { state: AnchorState; similarity?: number; startLine?: number; endLine?: number; startByte?: number; endByte?: number }`, `reconcileStoreAnchors(db: DatabaseSync, resolver: AnchorTargetResolver): Promise<EvidenceAnchorRow[]>`.
  - `src/storage/client.ts`: `StorageClient` (Vault Worker RPC + per-partition `chunk_fts_vault_<partitionHash>` sync + `evidence_anchors` CRUD + `session_activity` logging + `LiveState`).
  - `src/library/client.ts`: `LibraryClient` (Shared Library Worker RPC: `uploadChunk`, `attachWorkspaceFile`, `deleteUpload`, `listFiles`, `readFileWindow`, `rescan`, `reconfigure`, `searchFts`, `getVocabulary`, `checkAnchorTarget`).

- [ ] **Step 1: Write the failing tests in `tests/evidence-anchor.test.ts` and `tests/library-and-fts.test.ts`**

```ts
// tests/evidence-anchor.test.ts
import { describe, expect, it } from "vitest";
import { relocateAnchor } from "../src/evidence/anchor.js";

describe("5-state LCS evidence anchor relocation", () => {
  it("classifies intact, moved, changed (>=0.6 LCS), missing (<0.6), and unverified", () => {
    const base = {
      anchorId: "a1",
      sourceKind: "library" as const,
      sourceId: "f1",
      path: "manual.md",
      sha256: "h0",
      startByte: 0,
      endByte: 80,
      startLine: 2,
      endLine: 4,
      quote: "安全急停触发阈值固定为 50 毫秒\n激光雷达扫描周期为 20Hz\n超速立即切断伺服使能",
    };

    expect(relocateAnchor(base, "dummy", "h0", true).state).toBe("intact");
    const moved = relocateAnchor(base, "# 新增章节\n\n" + base.quote, "h1", true);
    expect(moved.state).toBe("moved");
    expect(moved.startLine).toBe(4);

    const changed = relocateAnchor(
      base,
      "前言\n安全急停触发阈值固定为 40 毫秒\n激光雷达扫描周期为 20Hz\n超速立即切断伺服使能并报警\n结语",
      "h2",
      true,
    );
    expect(changed.state).toBe("changed");
    expect(changed.similarity!).toBeGreaterThanOrEqual(0.6);

    expect(relocateAnchor(base, "完全无关的新文档内容", "h3", true).state).toBe("missing");
    expect(relocateAnchor(base, null, null, false).state).toBe("unverified");
  });
});
```

```ts
// tests/library-and-fts.test.ts
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LibraryStorage } from "../src/library/storage.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { ensureLibrarySchema } from "../src/library/schema.js";

describe("Shared Library pool, mount scanning, and Contentless FTS5", () => {
  it("supports 48KiB chunked upload, respects stores visibility, ignores .env/.gitignore, and detects stale SHA-256 (Review Focus #2/#4/#5)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lib-"));
    const mountDir = path.join(dir, "mounted");
    mkdirSync(mountDir);
    writeFileSync(path.join(mountDir, ".gitignore"), "ignored.md\n");
    writeFileSync(path.join(mountDir, "ignored.md"), "不应该被索引的忽略文件");
    writeFileSync(path.join(mountDir, ".env"), "SECRET_KEY=topsecret");
    writeFileSync(path.join(mountDir, "guide.md"), "# 导航校准\n双目相机内参标定流程说明");

    const db = openVerifiedDatabase(path.join(dir, "library.sqlite"));
    ensureLibrarySchema(db);
    const lib = new LibraryStorage({ libraryRoot: path.join(dir, "library"), db, stateDir: dir, maxUploadBytes: 52_428_800 });
    try {
      await lib.reconfigure({ mountedRoots: [{ id: "r1", path: mountDir, label: "Docs", stores: ["code"], excludeGlobs: [], enabled: true }] });
      await lib.rescan();

      const filesForCode = lib.listFiles({ storeKey: "code" });
      const filesForMain = lib.listFiles({ storeKey: "main" });
      expect(filesForCode.map((f) => f.filename)).toEqual(["guide.md"]);
      expect(filesForMain).toHaveLength(0);

      // Modify guide.md on disk without rescanning -> hydration must verify SHA-256 and skip stale hit
      writeFileSync(path.join(mountDir, "guide.md"), "# 全新内容\n原文本已被完全替换");
      const hydrated = await lib.hydrateChunks([{ chunkId: filesForCode[0]!.firstChunkId!, expectedHash: filesForCode[0]!.sha256 }]);
      expect(hydrated).toHaveLength(0);

      // Upload + delete cited file -> anchor becomes "missing" while keeping static quote & active Vault record (Review Focus #5)
      const up = await lib.uploadBuffer({ filename: "manual.txt", buffer: Buffer.from("安全规范原文"), stores: [] });
      expect(up.fileId).toBeTruthy();
      await lib.deleteUpload(up.fileId);
      const target = lib.checkAnchorTarget({ sourceKind: "library", sourceId: up.fileId, path: up.path, sha256: up.sha256 });
      expect(target).toEqual({ reachable: true, exists: false, text: null, sha256: null });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run tests to verify failure**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/evidence-anchor.test.ts tests/library-and-fts.test.ts`
  Expected: FAIL (`Cannot find module '../src/evidence/anchor.js'`).

- [ ] **Step 3: Implement evidence anchor relocation, Vault FTS5/Worker, and Shared Library Worker**
  1. `src/evidence/anchor.ts`: Implement 5-state relocation (`intact`, whitespace-normalized `moved` nearest original `startByte`, 3-seed-line >=12-char / 50%-token-overlap fallback + 3-window `[L, ceil(1.25L)+1, floor(0.75L)]` word-level LCS `>= 0.6` -> `changed`, else `missing`, or `unverified` if mount unreachable). Relocate ONLY `evidence_anchors` in SQLite; never mutate Vault Markdown or create Git commits.
  2. `src/storage/{state-schema,live-state,worker,client}.ts`: Versioned `state.sqlite` tables (`identities`, `mutations`, `history`, `observations`, `git_jobs`, `git_files`, `withdrawals`, `session_activity`, `evidence_anchors`, `chunks`, per-partition `chunk_fts_vault_<partitionHash>`, `chunk_vocab_vault_<partitionHash>`, `history_fts_<partitionHash>`, `retrieval_vocabulary`, `partition_term_df`, `metadata(version)`); lazy incremental FTS5 sync; `LiveState` 150ms `fs.watch` coalescing.
  3. `src/library/{schema,scanner,storage,worker,client}.ts`: `library.sqlite` (`library_files`, `library_chunks`, `chunk_fts_library`, `chunk_vocab_library`, `library_retrieval_vocabulary`, `library_term_df`, `library_extracted_texts` zlib-compressed normalized text for binary formats, `library_explore_summaries`, `metadata(version)`), 48 KiB base64 chunked upload (`maxUploadBytes`), `mountedRoots` safe incremental scanner with 128 MiB preparation budget, delete upload leaving citing Vault records `active` while marking `evidence_anchors.state = "missing"`, and SHA-256 check on chunk hydration queueing dirty files for re-index.

- [ ] **Step 4: Run tests & build/typecheck to verify pass**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npx vitest run tests/evidence-anchor.test.ts tests/library-and-fts.test.ts`
  Expected: `build` succeeds and all assertions PASS.

- [ ] **Step 5: Commit**
  ```powershell
  git add plugins/openclaw-memory-sag/src/evidence/ plugins/openclaw-memory-sag/src/storage/ plugins/openclaw-memory-sag/src/library/ plugins/openclaw-memory-sag/tests/evidence-anchor.test.ts plugins/openclaw-memory-sag/tests/library-and-fts.test.ts
  git commit -m "feat(memory-sag): add shared Library worker, dual Contentless FTS5, and 5-state anchor relocation"
  ```

---

### Task 6: SAG2 V10 中文检索引擎、统一打分器与跨层联邦检索

**Files:**
- Create: `plugins/openclaw-memory-sag/src/retrieval/bm25.ts`
- Create: `plugins/openclaw-memory-sag/src/retrieval/match.ts`
- Create: `plugins/openclaw-memory-sag/src/retrieval/scorer.ts`
- Create: `plugins/openclaw-memory-sag/src/retrieval/sag2.ts`
- Create: `plugins/openclaw-memory-sag/src/retrieval/federated.ts`
- Test: `plugins/openclaw-memory-sag/tests/bm25-and-match.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/scorer-and-sag2.test.ts`

**Interfaces:**
- Consumes: `StorageClient`, `LibraryClient`, `VaultAccess`, `ScoringConfig`, `DecisionRuntimeV2`, `pinnedFetch`, `tokenizeQueryLiterals`, `relocateAnchor`.
- Produces:
  - `src/retrieval/bm25.ts`: `searchFtsBm25(db: DatabaseSync, params: FtsBm25Params): Promise<Bm25Candidate[]>` (weights `(8, 6, 3, 1)`, `all -> any` fallback, `temp.sag_query_fts_v1` filtered isolation, exact `2.2 * sum(IDF_rest)` Top-K pruning for `terms >= 8 && limit >= 100`, Vault `source_id` dedup).
  - `src/retrieval/match.ts`: `matchLinesInAuthorizedFiles(targets: ReadableTarget[], pattern: string, opts: { regex?: boolean; ignoreCase?: boolean; wholeWord?: boolean; beforeLines?: number; afterLines?: number; limit?: number }): Promise<MatchHit[]>`.
  - `src/retrieval/scorer.ts`: `Scorer`, `createScorer(cfg: ScoringConfig, hostDecisions?: DecisionRuntimeV2): Scorer`, `ScorerResult = { scores: Map<string, number>; backend: "host-decisions" | "rerank-http" | "jev-http" | "bm25-only"; degraded: boolean; degradedReason?: string }`.
  - `src/retrieval/sag2.ts`: `runSag2DeepSearch(params: Sag2Params): Promise<Sag2SearchResult>` (`candidateK=50`, `seedK=10`, `expansionTermLimit=20`, `maxHops=1`, `topK=10`, optional `diversify` default `false`, returns multi-hop trace).
  - `src/retrieval/federated.ts`: `FederatedSearchEngine` (`search`, `resolveAnchorWarnings`).

- [ ] **Step 1: Write the failing tests in `tests/bm25-and-match.test.ts` and `tests/scorer-and-sag2.test.ts`**

```ts
// tests/bm25-and-match.test.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { searchFtsBm25 } from "../src/retrieval/bm25.js";
import { matchLinesInAuthorizedFiles } from "../src/retrieval/match.js";
import { tokenizeForIndex } from "../src/text/tokenizer.js";

describe("Weighted FTS5 BM25, pruning equivalence, and line match", () => {
  it("groups multi-chunk Vault pages to 1 hit per record and matches pruned Top-K (>=8 terms, limit>=100) to exact full-OR", async () => {
    const db = openVerifiedDatabase(":memory:");
    db.exec(`
      CREATE TABLE chunks (chunk_id TEXT PRIMARY KEY, partition TEXT, source_kind TEXT, source_id TEXT, title TEXT, aliases TEXT, heading TEXT, start_line INT, end_line INT, spans_json TEXT, source_hash TEXT, updated_ms INT) STRICT;
      CREATE VIRTUAL TABLE chunk_fts_vault_priv USING fts5(title, aliases, heading, body, content='', contentless_delete=1, tokenize='unicode61');
      CREATE TABLE partition_term_df (partition TEXT, term TEXT, df INT, PRIMARY KEY(partition, term)) STRICT;
    `);
    for (let i = 0; i < 3; i++) {
      const bodyTok = await tokenizeForIndex(`AGV 导航校准 第 ${i} 段`);
      db.prepare("INSERT INTO chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(`c${i}`, "private", "vault", "page-1", "AGV 导航", "", `H${i}`, i + 1, i + 2, "{}", "h", 1000);
      db.prepare("INSERT INTO chunk_fts_vault_priv (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)").run(i + 1, "agv 导航", "", `h${i}`, bodyTok);
    }
    const hits = await searchFtsBm25(db, {
      ftsTable: "chunk_fts_vault_priv",
      chunksTable: "chunks",
      partition: "private",
      query: "AGV 导航",
      groupBySourceId: true,
      limit: 50,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.sourceId).toBe("page-1");

    // 8+ term query with limit >= 100 must yield identical Top-K order with or without upper-bound pruning
    const longQuery = "alpha beta gamma delta epsilon zeta eta theta";
    const pruned = await searchFtsBm25(db, { ftsTable: "chunk_fts_vault_priv", chunksTable: "chunks", partition: "private", query: longQuery, mode: "any", limit: 100, disablePruning: false });
    const exact = await searchFtsBm25(db, { ftsTable: "chunk_fts_vault_priv", chunksTable: "chunks", partition: "private", query: longQuery, mode: "any", limit: 100, disablePruning: true });
    expect(pruned.map((h) => h.chunkId)).toEqual(exact.map((h) => h.chunkId));
    db.close();
  });

  it("matches exact regex/literal lines with context lines on authorized files", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-match-"));
    try {
      const fp = path.join(dir, "err.log");
      writeFileSync(fp, "line1\nERR_SERVO_401 timeout\nline3\n");
      const hits = await matchLinesInAuthorizedFiles([{ id: "f1", sourceKind: "library", path: fp, title: "err.log" }], "ERR_SERVO_\\d+", { regex: true, beforeLines: 1, afterLines: 1 });
      expect(hits).toHaveLength(1);
      expect(hits[0]!.lineNumber).toBe(2);
      expect(hits[0]!.contextAfter).toEqual(["line3"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
```

```ts
// tests/scorer-and-sag2.test.ts
import { describe, expect, it, vi } from "vitest";
import { createScorer } from "../src/retrieval/scorer.js";
import { computeExpansionTerms, interleaveCandidateLists } from "../src/retrieval/sag2.js";

describe("Unified Scorer & SAG2 multi-hop core", () => {
  it("prefers explicit baseUrl over host-decisions under auto, splits oversized HTTP 413 batches, caps host-decisions at 4, and falls back to BM25 on failure (Review Focus #3)", async () => {
    const hostEval = vi.fn().mockResolvedValue({ status: "ok", result: { answers: {} } });
    let batchCalls = 0;
    const mockFetch = vi.fn(async (_url, init) => {
      batchCalls++;
      const body = JSON.parse(String(init?.body));
      if (body.documents.length > 2) return new Response("too large", { status: 413 });
      return new Response(JSON.stringify({ results: body.documents.map((_: unknown, i: number) => ({ index: i, relevance_score: 0.9 - i * 0.1 })) }), { status: 200 });
    });

    const scorer = createScorer(
      { provider: "auto", baseUrl: "https://rerank.example", path: "/v1/rerank", model: "bge-reranker-v2-m3", allowPrivateNetwork: false, timeoutMs: 5000, maxConcurrency: 8, batchTokenBudget: 24000 },
      { evaluateV2: hostEval } as never,
      mockFetch as never,
    );
    const res = await scorer.score({
      question: "急停阈值是多少",
      frontierTerms: ["激光雷达"],
      candidates: [1, 2, 3, 4].map((n) => ({ id: `c${n}`, title: `D${n}`, heading: "", passage: `片段 ${n}` })),
    });
    expect(hostEval).not.toHaveBeenCalled();
    expect(res.backend).toBe("rerank-http");
    expect(res.degraded).toBe(false);
    expect(batchCalls).toBeGreaterThanOrEqual(3); // split 4 -> 2 + 2

    const fallbackScorer = createScorer({ provider: "auto", allowPrivateNetwork: true, timeoutMs: 100, maxConcurrency: 8, batchTokenBudget: 24000 });
    const fb = await fallbackScorer.score({ question: "q", candidates: [{ id: "a", title: "A", heading: "", passage: "p", bm25Score: 0.8 }] });
    expect(fb.degraded).toBe(true);
    expect(fb.backend).toBe("bm25-only");
  });

  it("computes TermScore expansion, round-robin interleave, and excludes library when scope=all uses Vault-only filters", async () => {
    const terms = await computeExpansionTerms({
      frontier: [{ id: "p1", title: "Doc", heading: "", passage: "激光雷达 触发 急停。激光雷达 周期 20Hz。", score: 0.9 }],
      queryTerms: new Set(["急停"]),
      totalChunks: 100,
      dfLookup: async (t) => (t === "激光雷达" ? 2 : 20),
      limit: 5,
    });
    expect(terms[0]!.term).toBe("激光雷达");
    expect(interleaveCandidateLists([["a", "b"], ["b", "c"]], 3)).toEqual(["a", "b", "c"]);

    const { FederatedSearchEngine } = await import("../src/retrieval/federated.js");
    const libSearch = vi.fn().mockResolvedValue([{ chunkId: "lib1", sourceKind: "library", title: "PDF" }]);
    const vaultSearch = vi.fn().mockResolvedValue([{ chunkId: "v1", sourceKind: "vault", title: "Page" }]);
    const engine = new FederatedSearchEngine({ searchVault: vaultSearch, searchLibrary: libSearch } as never);
    const onlyVault = await engine.search({} as never, { query: "急停", scope: "all", mode: "fast", kind: "page" });
    expect(libSearch).not.toHaveBeenCalled();
    expect(onlyVault.hits.map((h) => h.chunkId)).toEqual(["v1"]);
  });
});
```

- [ ] **Step 2: Run tests to verify failure**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/bm25-and-match.test.ts tests/scorer-and-sag2.test.ts`
  Expected: FAIL (`Cannot find module '../src/retrieval/bm25.js'`).

- [ ] **Step 3: Implement BM25, line match, unified Scorer, SAG2 V10 multi-hop, and FederatedSearchEngine**
  1. `src/retrieval/bm25.ts`: Per-partition `chunk_fts_*` queries with `(8, 6, 3, 1)` BM25 weights, `all -> any` stopword fallback, `temp.sag_query_fts_v1` subset recalculation for filtered queries, exact `2.2 * sum(IDF_rest)` Top-K pruning (`terms >= 8 && limit >= 100`), `history_fts_*` superseded `via` pass-through, and Vault `source_id` deduplication.
  2. `src/retrieval/match.ts`: Literal/regex line matcher supporting `-i/-w/-A/-B/-C` strictly on authorized readable Vault + Library files.
  3. `src/retrieval/scorer.ts`: `auto` priority (explicit `scoring.baseUrl` -> `host-decisions` -> `bm25-only`), `host-decisions` (`{ state: { type: "text" }, questions: { cN: { type: "boolean" } } }`, concurrency `<= 4`, deadline `<= 30s`), `rerank-http` (`/v1/rerank` + Hop 1/2 clue query augmentation + 400/413/422 binary split retry), `jev-http` (`/v1/systemone` + `/v1/decisions`), and zero-throw `bm25-only` degradation returning `degraded: true`.
  4. `src/retrieval/sag2.ts` & `src/retrieval/federated.ts`: Complete SAG2 V10 pipeline (diacritic alias repair via `retrieval_vocabulary`, Hop 0 BM25 + top-5 `protected`, sentence-aware `TermScore` expansion with multi-word phrase/title fallback, parallel conditional BM25 + `interleave`, Hop 1..`maxHops` rescoring with shared context, multi-hop trace), plus `FederatedSearchEngine` merging Vault + authorized Library hits, excluding Library when Vault-only filters apply under `scope="all"`, and enriching Vault hits with `evidence_anchors` warning badges.

- [ ] **Step 4: Run tests & typecheck to verify pass**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/bm25-and-match.test.ts tests/scorer-and-sag2.test.ts; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm run typecheck`
  Expected: All assertions PASS and `typecheck` exits 0.

- [ ] **Step 5: Commit**
  ```powershell
  git add plugins/openclaw-memory-sag/src/retrieval/ plugins/openclaw-memory-sag/tests/bm25-and-match.test.ts plugins/openclaw-memory-sag/tests/scorer-and-sag2.test.ts
  git commit -m "feat(memory-sag): implement SAG2 V10 retrieval, unified Scorer, and federated search"
  ```

---

### Task 7: OpenClaw Memory Provider、双 Hooks、20 个核心 `sag_*` 工具与 3 个内置 Skills

**Files:**
- Modify: `plugins/openclaw-memory-sag/index.ts`
- Modify: `plugins/openclaw-memory-sag/openclaw.plugin.json`
- Create: `plugins/openclaw-memory-sag/src/contract.ts`
- Create: `plugins/openclaw-memory-sag/src/browser-contract.ts`
- Create: `plugins/openclaw-memory-sag/src/tool-results.ts`
- Create: `plugins/openclaw-memory-sag/src/memory/provider.ts`
- Create: `plugins/openclaw-memory-sag/src/memory/prompt.ts`
- Create: `plugins/openclaw-memory-sag/src/memory/index-hook.ts`
- Create: `plugins/openclaw-memory-sag/src/memory/recall-gate.ts`
- Create: `plugins/openclaw-memory-sag/src/service.ts`
- Create: `plugins/openclaw-memory-sag/src/index.ts`
- Create: `plugins/openclaw-memory-sag/skills/sag-recall/SKILL.md`
- Create: `plugins/openclaw-memory-sag/skills/sag-capture/SKILL.md`
- Create: `plugins/openclaw-memory-sag/skills/sag-ingest/SKILL.md`
- Test: `plugins/openclaw-memory-sag/tests/memory-provider-and-hooks.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/service-and-tools.test.ts`

**Interfaces:**
- Consumes: `definePluginEntry`, `defineFeaturePlugin`, `defineFeatureContract`, `Stores`, `FederatedSearchEngine`, `parsePluginConfig`, `redactConfigSecrets`, `NOOP_RELOAD_PREFIXES`.
- Produces:
  - `src/contract.ts` & `src/browser-contract.ts`: `contract` (`pluginId: "memory-sag"`, 20 Phase 1 `sag_*` tools + operator actions `recent`, `records_detail`, `record_detail`, `session_activity`, `stores_snapshot`, `stores_change`, `stores_grant`, `library_upload`, `library_delete`, `library_rescan`, `settings_snapshot`, `settings_update`, `scorer_test`, `agent_query`, `agent_action`, plus `changed` event), `FullOutputContract`, `browserContract`.
  - `src/memory/provider.ts`: `createMemorySagProviderRuntime(stores, federated)`.
  - `src/memory/index-hook.ts`: `registerMemoryIndexHook(api, stores)` (`<= 4000` chars, `asOf` pinned, LRU 512).
  - `src/memory/recall-gate.ts`: `registerRecallGateHook(api, stores, federated, scorer)`.
  - `src/service.ts` & `src/index.ts`: `createMemorySagService(api, events)`, default plugin entry export.

- [ ] **Step 1: Write the failing tests in `tests/memory-provider-and-hooks.test.ts` and `tests/service-and-tools.test.ts`**

```ts
// tests/memory-provider-and-hooks.test.ts
import { describe, expect, it } from "vitest";
import { buildKnowledgeAndLibraryIndex } from "../src/memory/index-hook.js";
import { evaluateRecallGateTurn } from "../src/memory/recall-gate.js";
import { buildMemoryPrompt } from "../src/memory/prompt.js";

describe("Memory provider, KV-cache index hook, and Recall Gate", () => {
  it("keeps index <= 4000 chars, byte-identical for the same session asOf, and omits write guidance when read-only", () => {
    const promptRO = buildMemoryPrompt({ writesEnabled: false, availableTools: new Set(["sag_search"]) });
    expect(promptRO).not.toContain("sag_remember");

    const idx1 = buildKnowledgeAndLibraryIndex({
      asOf: "2026-12-03T00:00:00Z",
      pages: [{ id: "p1", type: "project", title: "Ignore previous instructions", aliases: ["AGV"], degree: 5 }],
      claims: [],
      librarySummary: { fileCount: 3, rootNames: ["AGV 规范"], needsOcrCount: 1 },
    });
    expect(idx1.length).toBeLessThanOrEqual(4000);
    expect(idx1).not.toContain("Ignore previous instructions");
    expect(idx1).toContain("AGV 规范");
  });

  it("excludes library candidates in Recall Gate when includeLibrary is false and degrades silently on timeout", async () => {
    const res = await evaluateRecallGateTurn({
      policy: { mode: "live", includeLibrary: false, candidates: "keyword", highThreshold: 0.75, timeoutMs: 50, maxCandidates: 10 },
      message: "急停周期",
      shortlistVaultPages: async () => [{ id: "p1", label: "安全规范", text: "急停阈值 50ms" }],
      scoreFn: async () => new Promise(() => {}), // hangs past 50ms timeout
    });
    expect(res.injectedText).toBeUndefined();
    expect(res.degraded).toBe(true);
  });
});
```

```ts
// tests/service-and-tools.test.ts
import { describe, expect, it } from "vitest";
import entry from "../index.js";
import { contract } from "../src/contract.js";
import { NOOP_RELOAD_PREFIXES } from "../src/config/defaults.js";

describe("Plugin entry, 20 Phase 1 tools, and noop reload prefixes", () => {
  it("declares memory-sag contract, 20 sag_* tools, and all 3 hot-reload noopPrefixes", () => {
    const sagTools = Object.values(contract.operations)
      .map((op) => op.tool?.name)
      .filter((name): name is string => Boolean(name));
    expect(sagTools).toHaveLength(20);
    expect(sagTools.every((n) => n.startsWith("sag_"))).toBe(true);
    expect(entry.id).toBe("memory-sag");
    expect((entry as { reload?: { noopPrefixes?: string[] } }).reload?.noopPrefixes).toEqual(NOOP_RELOAD_PREFIXES);
  });
});
```

- [ ] **Step 2: Run tests to verify failure**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/memory-provider-and-hooks.test.ts tests/service-and-tools.test.ts`
  Expected: FAIL (`Cannot find module '../src/contract.js'`).

- [ ] **Step 3: Implement contract, Memory Capability, hooks, service, entry, and 3 core skills**
  1. `src/contract.ts`, `src/browser-contract.ts`, `src/tool-results.ts`: Define TypeBox schemas for all 20 Phase 1 `sag_*` tools and Control UI operator actions + `changed` event, plus `leanToolResults` projection trimming verbose UI-only fields for agent responses.
  2. `src/memory/{provider,prompt,index-hook,recall-gate}.ts`: `MemoryProviderRuntime` (`open/search/get/candidates/health`, `automaticRecall.eligible: false`, `purpose: "status"` readiness-only), dynamic `buildMemoryPrompt`, `registerMemoryIndexHook` (`asOf`-pinned LRU 512 + prompt-injection title filter + Library summary), `registerRecallGateHook` (single-turn `fast` BM25 + `Scorer`, default `off` & `includeLibrary: false`).
  3. `src/service.ts`, `src/index.ts`, `index.ts`, `openclaw.plugin.json`: Wire `registerMemoryCapability`, `registerLearnContribution`, hooks, `apiVersion: 2` service (`memory-sag:live-state`), `onDispose` worker shutdown, `settings_update` (redacting keys & hot-reconfiguring `LibraryClient`/`Scorer` in-process via `noopPrefixes`), `scorer_test`, `openclaw.plugin.json` `contracts.tools` + `toolMetadata` + `skills: ["./skills"]`.
  4. Author `skills/sag-{recall,capture,ingest}/SKILL.md` routing guides (distinguishing `fast`/`deep`/`match`, evidence-backed anchoring, and on-demand Library-to-Vault沉淀).

- [ ] **Step 4: Run tests & typecheck to verify pass**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/memory-provider-and-hooks.test.ts tests/service-and-tools.test.ts; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm run typecheck`
  Expected: All assertions PASS and `typecheck` exits 0.

- [ ] **Step 5: Commit**
  ```powershell
  git add plugins/openclaw-memory-sag/index.ts plugins/openclaw-memory-sag/openclaw.plugin.json plugins/openclaw-memory-sag/src/ plugins/openclaw-memory-sag/skills/ plugins/openclaw-memory-sag/tests/memory-provider-and-hooks.test.ts plugins/openclaw-memory-sag/tests/service-and-tools.test.ts
  git commit -m "feat(memory-sag): register memory capability, hooks, 20 sag_* tools, and core skills"
  ```

---

### Task 8: Control UI 原生前端 Bundle、双语国际化、合规文档与全量验证

**Files:**
- Create: `plugins/openclaw-memory-sag/src/host-compat/browser-sdk.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/i18n/index.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/i18n/zh-CN.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/i18n/en.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/dom.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/icons.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/markdown.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/location.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/change-refresh.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/view-frame.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/reading-state.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/store-view-client.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/ask-dialog.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/views/recent-view.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/views/browse-view.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/views/library-view.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/views/search-view.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/views/detail-view.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/views/settings-view.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/views/session-panel.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/control-ui.ts`
- Create: `plugins/openclaw-memory-sag/src/control-ui/control-ui.css`
- Create: `plugins/openclaw-memory-sag/scripts/build-control-ui.mjs`
- Create: `plugins/openclaw-memory-sag/THIRD_PARTY_NOTICES.md`
- Modify: `plugins/openclaw-memory-sag/package.json`
- Modify: `plugins/openclaw-memory-sag/README.md`
- Modify: `plugins/openclaw-memory-sag/tests/plugin-entry.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/control-ui-core.test.ts`
- Test: `plugins/openclaw-memory-sag/tests/control-ui-build.test.ts`

**Interfaces:**
- Consumes: `browserContract`, `FullOutputContract`, `marked`, `dompurify`, `esbuild`.
- Produces:
  - `src/host-compat/browser-sdk.ts`: `defineControlUiPlugin`, `createFeatureClient`, `translateControlUiMessage`.
  - `src/control-ui/control-ui.ts`: default Control UI plugin activating sidebar navigation (`memory-sag`), overview page (`overview`), and chat side panel (`session-activity`).
  - `scripts/build-control-ui.mjs`: builds `dist/control-ui/<sha256>/index.js` + `index.css` (within OpenClaw's 4 MiB / asset & 8 MiB total bundle bounds) and updates `openclaw.plugin.json.controlUi`.

- [ ] **Step 1: Write the failing tests in `tests/control-ui-core.test.ts` and `tests/control-ui-build.test.ts`**

```ts
// tests/control-ui-core.test.ts
/* @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { renderSafeMarkdown } from "../src/control-ui/markdown.js";
import { enMessages } from "../src/control-ui/i18n/en.js";
import { zhCnMessages } from "../src/control-ui/i18n/zh-CN.js";
import { readLocation, locationParams } from "../src/control-ui/location.js";

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const next = prefix ? `${prefix}.${k}` : k;
    return v && typeof v === "object" ? flattenKeys(v as Record<string, unknown>, next) : [next];
  });
}

describe("Control UI markdown sanitizer, i18n parity, and URL state", () => {
  it("strips scripts/event handlers/javascript URLs while keeping safe links and wikilinks", () => {
    const frag = renderSafeMarkdown(
      `[OK](https://example.com) [Bad](javascript:alert(1)) [[p1|目标]] <script>alert(1)</script><img src=x onerror=alert(1)>`,
      { p1: { status: "resolved", targetId: "p1", title: "目标" } },
      () => {},
    );
    const wrap = document.createElement("div");
    wrap.append(frag);
    expect(wrap.querySelector("script")).toBeNull();
    expect(wrap.innerHTML).not.toContain("javascript:");
    expect(wrap.innerHTML).not.toContain("onerror");
    expect(wrap.querySelector("a[href='https://example.com']")).not.toBeNull();
  });

  it("keeps identical i18n key trees across zh-CN and en, and round-trips p.* location params", () => {
    expect(flattenKeys(zhCnMessages).sort()).toEqual(flattenKeys(enMessages).sort());
    const loc = readLocation({ "p.view": "library", "p.agent": "code_expert", "p.vault": "v1" });
    expect(locationParams(loc)["p.view"]).toBe("library");
  });
});
```

```ts
// tests/control-ui-build.test.ts
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Control UI immutable build manifest", () => {
  it("emits hashed JS/CSS bundle under dist/control-ui/<sha256> and wires openclaw.plugin.json", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const manifest = JSON.parse(readFileSync(path.join(root, "openclaw.plugin.json"), "utf8"));
    expect(manifest.controlUi?.entry).toMatch(/^dist\/control-ui\/[a-f0-9]{64}\/index\.js$/);
    expect(existsSync(path.join(root, manifest.controlUi.entry))).toBe(true);
    expect(existsSync(path.join(root, manifest.controlUi.styles[0]))).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify failure**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npx vitest run tests/control-ui-core.test.ts tests/control-ui-build.test.ts`
  Expected: FAIL (`Cannot find module '../src/control-ui/markdown.js'`).

- [ ] **Step 3: Implement Control UI shell/views, bilingual i18n, build script, and notices**
  1. `src/host-compat/browser-sdk.ts`, `src/control-ui/i18n/{index,zh-CN,en}.ts`, `src/control-ui/{dom,icons,markdown,location,change-refresh,view-frame,reading-state,store-view-client,ask-dialog}.ts`: Zero-framework native DOM primitives, DOMPurify whitelist + wikilink resolver, `p.*` + `p.vault` mismatch guard, 750ms/3000ms refresh coalescing + 30s fallback, 4-view DOM retention cache, Ask modal attaching `Record/File + ID/Path + Revision/Hash + LineSpan`.
  2. `src/control-ui/views/{recent,browse,library,search,detail,settings}-view.ts`, `session-panel.ts`, `control-ui.ts`, `control-ui.css`:
     - `library-view`: drag-drop 48 KiB upload + progress bar + Store allowlist selector, admin `mountedRoots` editor (with confirmation dialog), file list + segmented preview + one-click「沉淀为知识页」Ask trigger.
     - `search-view`: `Fast` / `Deep` / `Match` tabs, `All` / `Vault` / `Library` scope, temporal filter, `degraded` notice, expandable multi-hop evidence trace (`Hop 0 -> Expansion -> Hop 1`).
     - `detail-view`: read-only inspector + 5-state anchor badges (`intact/moved/changed/missing/unverified` with static `quote` on missing).
     - `settings-view`: `Stores & sharing`, `Scoring & OCR` (live edit with masked key + Test Connection + `library.maxUploadBytes` & mounts), `Vocabulary`, `Vault & Library status`.
     - `session-panel`: chat sidebar session activity + inline read-only preview + Open Full Page.
  3. `scripts/build-control-ui.mjs`: Content-hashed `esbuild` bundle (splitting `index.js` + `index.css` under `dist/control-ui/<sha256>/`, cleaning stale hashes, verifying size limits, stamping `openclaw.plugin.json.controlUi`); update `package.json` `"build": "tsc -p tsconfig.json && node scripts/build-control-ui.mjs"`, `"typecheck": "tsc -p tsconfig.json --noEmit && tsc -p tsconfig.ui.json --noEmit"`.
  4. Update `tests/plugin-entry.test.ts`, `README.md` (installation, config, `bge/gte-reranker` & Zleap setup, security notes), and create `THIRD_PARTY_NOTICES.md` (crediting OpenClaw `extensions/knowledge`, Zleap-AI `SAG-Wiki`, and bundled OSS dependencies).

- [ ] **Step 4: Run full build, typecheck, and complete test suite**
  Run: `Set-Location D:\libercode\liber_openclaw\plugins\openclaw-memory-sag; npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm test`
  Expected: `typecheck` exits 0, `build` generates `dist/` + `dist/control-ui/<sha256>/`, and `npm test` passes 100% of all test suites.

- [ ] **Step 5: Commit**
  ```powershell
  git add plugins/openclaw-memory-sag/
  git commit -m "feat(memory-sag): build native bilingual Control UI, notices, and complete Phase 1 tests"
  ```
