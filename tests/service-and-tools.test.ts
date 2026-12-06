import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import entry from "../index.js";
import { AccessDeniedError } from "../src/access.js";
import { NOOP_RELOAD_PREFIXES } from "../src/config/defaults.js";
import { contract } from "../src/contract.js";
import { browserContract } from "../src/browser-contract.js";
import { projectLeanToolResult } from "../src/tool-results.js";
import { buildMemoryPrompt, RECALL_TOOL_NAMES } from "../src/memory/prompt.js";
import { createMemorySagService } from "../src/service.js";
import { AUTHORITY_REVOKED } from "../src/stores/protocol.js";

describe("Plugin entry, 20 Phase 1 tools, and noop reload prefixes", () => {
  it("declares memory-sag contract, 20 sag_* tools, manifest parity, browserContract purity, and all 3 hot-reload noopPrefixes", () => {
    const sagTools = Object.values(contract.operations)
      .map((op) => op.tool?.name)
      .filter((name): name is string => Boolean(name));
    expect(sagTools).toHaveLength(39);
    expect(sagTools.every((n) => n.startsWith("sag_"))).toBe(true);
    expect(entry.id).toBe("memory-sag");
    expect((entry as { reload?: { noopPrefixes?: readonly string[] } }).reload?.noopPrefixes).toEqual(
      NOOP_RELOAD_PREFIXES,
    );

    // Required 15 Control UI operator actions
    const expectedOperatorOps = [
      "recent",
      "records_detail",
      "record_detail",
      "session_activity",
      "stores_snapshot",
      "stores_change",
      "stores_grant",
      "library_upload",
      "library_delete",
      "library_rescan",
      "settings_snapshot",
      "settings_update",
      "scorer_test",
      "agent_query",
      "agent_action",
    ];
    for (const opName of expectedOperatorOps) {
      expect(contract.operations[opName]).toBeDefined();
      expect(browserContract.operations[opName]).toBeDefined();
    }
    expect(Object.keys(browserContract.operations).sort()).toEqual(
      Object.keys(contract.operations).sort(),
    );
    expect(contract.events?.changed).toBeDefined();

    // Browser contract & contract must remain strictly free of node:* imports
    const rootDir = path.resolve(import.meta.dirname, "..");
    const browserSrc = readFileSync(path.join(rootDir, "src/browser-contract.ts"), "utf8");
    const contractSrc = readFileSync(path.join(rootDir, "src/contract.ts"), "utf8");
    expect(browserSrc).not.toMatch(/from\s+["']node:/);
    expect(contractSrc).not.toMatch(/from\s+["']node:/);

    // Manifest contracts.tools, toolMetadata, and skills must stay in sync
    const manifest = JSON.parse(readFileSync(path.join(rootDir, "openclaw.plugin.json"), "utf8")) as {
      id: string;
      kind: string;
      skills?: string[];
      contracts?: { tools?: string[] };
      toolMetadata?: Record<string, { profiles?: string[]; sideEffecting?: boolean }>;
    };
    expect(manifest.id).toBe("memory-sag");
    expect(manifest.kind).toBe("memory");
    expect(manifest.skills).toEqual(["./skills"]);
    expect([...(manifest.contracts?.tools ?? [])].sort()).toEqual([...sagTools].sort());
    for (const op of Object.values(contract.operations)) {
      if (!op.tool) continue;
      const meta = manifest.toolMetadata?.[op.tool.name];
      expect(meta?.profiles).toEqual(["coding"]);
      expect(meta?.sideEffecting).toBe(Boolean(op.tool.sideEffecting));
    }

    // 3 built-in skills exist
    for (const skill of ["sag-recall", "sag-capture", "sag-ingest"]) {
      const skillPath = path.join(rootDir, "skills", skill, "SKILL.md");
      expect(existsSync(skillPath)).toBe(true);
      expect(readFileSync(skillPath, "utf8").length).toBeGreaterThan(100);
    }

    // leanToolResults trims verbose UI-only trace/bytes while keeping warnings and degraded markers
    const leanSearch = projectLeanToolResult("search", {
      hits: [
        {
          chunkId: "c1",
          sourceKind: "vault",
          sourceId: "p1",
          title: "安全规范",
          heading: "急停",
          path: "pages/safety.md",
          startLine: 1,
          endLine: 4,
          startByte: 0,
          endByte: 120,
          sourceHash: "h1",
          text: "急停阈值 50ms",
          score: 0.91,
          bm25: -4.2,
          hasEvidenceWarning: true,
          anchorWarnings: [
            {
              anchorId: "a1",
              recordId: "p1",
              sourceKind: "library",
              sourceId: "f1",
              path: "uploads/f1/manual.pdf",
              state: "missing",
              quote: "急停 50ms",
              label: "外部证据已缺失",
            },
          ],
        },
      ],
      mode: "deep",
      scope: "all",
      backend: "bm25-only",
      degraded: true,
      degradedReason: "No scorer configured",
      total: 1,
      offset: 0,
      nextOffset: null,
      trace: { query: "急停", repairedQuery: "急停", repairedTerms: [], hops: [{ hop: 0 }], backend: "bm25-only", degraded: true },
    }) as Record<string, unknown>;
    expect(leanSearch.trace).toBeUndefined();
    expect(leanSearch.degraded).toBe(true);
    expect((leanSearch.hits as Array<Record<string, unknown>>)[0]?.hasEvidenceWarning).toBe(true);
    expect((leanSearch.hits as Array<Record<string, unknown>>)[0]?.startByte).toBeUndefined();
  });

  it("wires service, 20 tools, ACLs, secret redaction, live settings_update, scorer_test, and zero-create inspection", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-svc-e2e-"));
    const stateDir = path.join(dir, "state");
    const workspaceDir = path.join(dir, "workspace");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(path.join(workspaceDir, "agv-guide.md"), "# AGV 规范\n急停周期为 50 毫秒。\n", "utf8");
    writeFileSync(path.join(workspaceDir, ".env"), "TOP_SECRET=12345\n", "utf8");

    const emittedEvents: Array<{ event: string; payload: unknown }> = [];
    const warnings: string[] = [];
    const registeredTools = new Map<string, unknown>();
    const registeredActions = new Map<string, (...args: unknown[]) => unknown>();
    const registeredHooks: Array<{ name: string; handler: (...args: unknown[]) => unknown }> = [];
    const registeredServices: Array<{ id: string; apiVersion: number; start: (c?: unknown) => unknown; stop?: () => unknown }> = [];
    let memoryCap: unknown;
    let learnContrib: unknown;
    let disposeCb: (() => Promise<void> | void) | undefined;

    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: {
          provider: "auto",
          apiKey: "sk-initial-secret-xyz",
          allowPrivateNetwork: false,
        },
      },
      runtime: {
        stateDir,
      },
      lifecycle: {
        onDispose: (fn: () => Promise<void> | void) => {
          disposeCb = fn;
        },
      },
      session: {
        controls: {
          registerSessionAction: (a: { name: string; handler: (...args: unknown[]) => unknown }) => {
            registeredActions.set(a.name, a.handler);
          },
        },
      },
      registerTool: (t: { name?: string }) => {
        if (t.name) registeredTools.set(t.name, t);
      },
      registerMemoryCapability: (cap: unknown) => {
        memoryCap = cap;
      },
      registerLearnContribution: (contrib: unknown) => {
        learnContrib = contrib;
      },
      registerService: (svc: (typeof registeredServices)[number]) => {
        registeredServices.push(svc);
      },
      on: (name: string, handler: (...args: unknown[]) => unknown) => {
        registeredHooks.push({ name, handler });
      },
      logger: {
        info: () => {},
        warn: (message: unknown) => {
          warnings.push(String(message));
        },
      },
    };

    const service = createMemorySagService(mockApi as never, {
      emit: (event, payload) => {
        emittedEvents.push({ event, payload });
      },
    });

    try {
      expect(memoryCap).toBeDefined();
      expect(learnContrib).toBeDefined();
      const contrib = learnContrib as {
        medium?: unknown;
        toolNames?: unknown;
        buildGuidance?: (params: {
          availableTools: Set<string>;
          media: ReadonlySet<"skills" | "memory">;
        }) => { lines: readonly string[] };
        id?: unknown;
        providerId?: unknown;
        title?: unknown;
        tools?: unknown;
        prompt?: unknown;
      };
      expect(contrib.medium).toBe("memory");
      expect(contrib.toolNames).toEqual([...RECALL_TOOL_NAMES]);
      expect(typeof contrib.buildGuidance).toBe("function");
      expect(contrib.id).toBeUndefined();
      expect(contrib.providerId).toBeUndefined();
      expect(contrib.title).toBeUndefined();
      expect(contrib.tools).toBeUndefined();
      expect(contrib.prompt).toBeUndefined();
      const guidance = contrib.buildGuidance!({
        availableTools: new Set(RECALL_TOOL_NAMES),
        media: new Set(["memory"]),
      });
      expect(guidance.lines).toEqual(
        buildMemoryPrompt({
          availableTools: new Set(RECALL_TOOL_NAMES),
          writesEnabled: true,
        })
          .split(/\r?\n/)
          .filter((line) => line.length > 0),
      );
      expect(registeredServices.some((s) => s.id === "memory-sag:live-state" && s.apiVersion === 2)).toBe(true);
      expect(registeredHooks.filter((h) => h.name === "before_prompt_build")).toHaveLength(2);

      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      const readOnlyOpCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.read"] } },
      };
      const privToolCtx = {
        source: "tool" as const,
        toolCallId: "tc-1",
        tool: {
          agentId: "main",
          sessionKey: "priv:main",
          workspaceDir,
          sandboxed: false,
          memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
        },
      };
      const convToolCtx = {
        source: "tool" as const,
        toolCallId: "tc-2",
        tool: {
          agentId: "main",
          sessionKey: "tg:group:99",
          workspaceDir,
          sandboxed: false,
          memoryAudience: { kind: "conversation", sessionId: "conv-99", sessionKey: "tg:group:99" },
        },
      };

      // 1. stores_snapshot & sag_status & settings_snapshot never auto-create a Store and never leak API key plaintext
      const snap0 = await service.handlers.stores_snapshot({}, readOnlyOpCtx);
      expect(snap0.stores).toHaveLength(0);

      const status0 = await service.handlers.status({}, privToolCtx);
      expect(status0.initialized).toBe(false);
      expect((await service.handlers.stores_snapshot({}, readOnlyOpCtx)).stores).toHaveLength(0);

      const settings0 = await service.handlers.settings_snapshot({}, readOnlyOpCtx);
      expect(JSON.stringify(settings0)).not.toContain("sk-initial-secret-xyz");
      expect(settings0.config.scoring.hasApiKey).toBe(true);

      // 2. operator.read cannot mutate settings or upload Library files
      await expect(
        service.handlers.settings_update({ scoring: { provider: "bm25-only" } }, readOnlyOpCtx),
      ).rejects.toThrow(AccessDeniedError);

      // 3. Attach workspace file into Library & read + search, while blocking .env and ungranted conversation
      await expect(
        service.handlers.library_attach_file({ filePath: ".env" }, privToolCtx),
      ).rejects.toThrow();

      const libAttached = await service.handlers.library_attach_file(
        { filePath: "agv-guide.md" },
        privToolCtx,
      );
      expect(libAttached.filename).toBe("agv-guide.md");
      expect(libAttached.parseStatus).toBe("ready");

      await expect(service.handlers.library_list({}, convToolCtx)).rejects.toThrow(AccessDeniedError);

      // 4. Save Vault page citing the Library file, delete upload -> record remains active with evidenceWarning
      const savedPage = await service.handlers.save_page(
        {
          requestId: "req-e2e-page-1",
          type: "concept",
          title: "急停规范总览",
          body: "详见 [[agv-guide]]，急停周期为 50ms。",
          evidence: [
            {
              sourceKind: "library",
              fileId: libAttached.fileId,
              path: libAttached.path,
              sha256: libAttached.sha256,
              startLine: 1,
              endLine: 2,
              quote: "急停周期为 50 毫秒。",
            },
          ],
        },
        privToolCtx,
      );
      expect(savedPage.state).toBe("published");

      const searchPriv = await service.handlers.search(
        { query: "急停", scope: "all", mode: "fast" },
        privToolCtx,
      );
      expect(searchPriv.hits.some((h) => h.sourceKind === "library")).toBe(true);
      expect(searchPriv.hits.some((h) => h.sourceKind === "vault")).toBe(true);

      // Delete uploaded file -> reconcile anchors -> Vault record stays active with evidenceWarning
      await service.handlers.library_delete({ fileId: libAttached.fileId }, adminCtx);
      await service.handlers.agent_action({ agentId: "main", action: "reconcile_anchors" }, adminCtx);

      const maintenanceStatus = await service.handlers.maintenance_status({}, adminCtx);
      expect(maintenanceStatus.enabled).toBe(true);
      expect(maintenanceStatus.writesEnabled).toBe(true);
      expect(maintenanceStatus.running).toBe(false);
      expect(maintenanceStatus.lastRun).toBeNull();
      expect(maintenanceStatus.jobs).toEqual([
        "library-rescan",
        "sync-index",
        "relink",
        "anchor-reconcile",
        "chronicle-reconcile",
        "explore-reconcile",
      ]);
      const maintenanceRun = await service.handlers.maintenance_run({}, adminCtx);
      expect(maintenanceRun.ok).toBe(true);
      expect(maintenanceRun.run?.trigger).toBe("manual");
      const defaultVault = maintenanceRun.run?.vaults.find((v) => v.binding === "default");
      expect(defaultVault?.outcome).toBe("ok");
      expect(warnings.filter((line) => line.includes("library explore reconcile failed"))).toEqual(
        [],
      );
      const libraryDb = new DatabaseSync(
        path.join(stateDir, "memory-sag", "library", "library.sqlite"),
      );
      try {
        const meta = libraryDb
          .prepare(
            "SELECT graph_version, dirty FROM library_explore_graph_meta_v1 WHERE id = 1",
          )
          .get() as { graph_version: number; dirty: number } | undefined;
        expect(meta?.graph_version).toBeGreaterThanOrEqual(1);
        expect(meta?.dirty).toBe(0);
      } finally {
        libraryDb.close();
      }

      const recDetail = await service.handlers.record_detail(
        { agentId: "main", id: savedPage.id },
        readOnlyOpCtx,
      );
      expect(recDetail.record?.lifecycle).toBe("active");
      expect(recDetail.evidenceWarnings.length).toBeGreaterThanOrEqual(1);
      expect(recDetail.evidenceWarnings[0]?.state).toBe("missing");

      // 4b. Test remaining core tools: remember, edit_body, lookup, records, connections, attach, attach_file, evidence_read, library_attach, library_read, correct, withdraw, history, mutation
      const remOut = await service.handlers.remember(
        {
          requestId: "req-e2e-rem-1",
          items: [
            {
              kind: "commitment",
              text: "巡检急停继电器",
              entities: [savedPage.id],
              occurred_at: "2026-12-03",
              due_at: "2026-12-10",
            },
          ],
        },
        privToolCtx,
      );
      expect(remOut.state).toBe("published");
      expect(remOut.recordIds).toHaveLength(1);

      const recBeforeEdit = await service.handlers.record({ id: savedPage.id }, privToolCtx);
      expect(recBeforeEdit.found).toBe(true);
      const editedPage = await service.handlers.edit_body(
        {
          requestId: "req-e2e-edit-1",
          id: savedPage.id,
          expectedRevision: recBeforeEdit.record!.revision,
          expectedHash: recBeforeEdit.record!.hash,
          reason: "补充说明",
          append: "\n补充参数：20Hz。",
        },
        privToolCtx,
      );
      expect(editedPage.state).toBe("published");

      const lookupRes = await service.handlers.lookup({ query: "急停" }, privToolCtx);
      expect(lookupRes.items.length).toBeGreaterThanOrEqual(1);

      const recordsList = await service.handlers.records({ kind: "page" }, privToolCtx);
      expect(recordsList.records.some((r) => r.id === savedPage.id)).toBe(true);

      const conns = await service.handlers.connections({ id: savedPage.id }, privToolCtx);
      expect(conns.connections.some((c) => c.id === remOut.recordIds[0])).toBe(true);

      const chunkAttach = await service.handlers.attach(
        {
          requestId: "req-e2e-att-1",
          filename: "note.txt",
          attribution: "qa",
          offset: 0,
          data: Buffer.from("lineA\nlineB", "utf8").toString("base64"),
          final: true,
        },
        privToolCtx,
      );
      expect(chunkAttach.state).toBe("completed");

      const fileAttach = await service.handlers.attach_file(
        {
          requestId: "req-e2e-att-file-1",
          filePath: "agv-guide.md",
          attribution: "qa-file",
        },
        privToolCtx,
      );
      expect(fileAttach.state).toBe("completed");

      const pageWithArtifact = await service.handlers.save_page(
        {
          requestId: "req-e2e-page-2",
          type: "concept",
          title: "带附件知识页",
          body: "关联 [[急停规范总览]]",
          evidence: [chunkAttach.evidence!],
        },
        privToolCtx,
      );
      const evRead = await service.handlers.evidence_read(
        {
          id: pageWithArtifact.id,
          path: chunkAttach.evidence!.path,
          sha256: chunkAttach.evidence!.sha256,
        },
        privToolCtx,
      );
      expect(evRead.text).toContain("lineA");

      const libChunk = await service.handlers.library_attach(
        {
          requestId: "req-e2e-lib-chunk-1",
          filename: "chunked-spec.md",
          offset: 0,
          data: Buffer.from("第一行\n第二行", "utf8").toString("base64"),
          final: true,
        },
        privToolCtx,
      );
      expect(libChunk.state).toBe("completed");
      const libRead = await service.handlers.library_read(
        { fileId: libChunk.file!.fileId, startLine: 1, endLine: 2 },
        privToolCtx,
      );
      expect(libRead.text).toContain("第二行");

      const claimRec = await service.handlers.record({ id: remOut.recordIds[0]! }, privToolCtx);
      const corrected = await service.handlers.correct(
        {
          requestId: "req-e2e-corr-1",
          id: remOut.recordIds[0]!,
          expectedRevision: claimRec.record!.revision,
          expectedHash: claimRec.record!.hash,
          reason: "更正表述",
          replacement: {
            kind: "claim",
            title: "新版巡检急停继电器",
            body: "新版巡检急停继电器",
            claim_kind: "commitment",
            entities: [savedPage.id],
          },
        },
        privToolCtx,
      );
      expect(corrected.state).toBe("published");

      const withdrawn = await service.handlers.withdraw(
        {
          requestId: "req-e2e-wd-1",
          id: corrected.replacementId!,
          reason: "废弃任务",
        },
        privToolCtx,
      );
      expect(withdrawn.state).toBe("published");

      const hist = await service.handlers.history({ limit: 10 }, privToolCtx);
      expect(hist.entries.length).toBeGreaterThanOrEqual(1);
      const mut = await service.handlers.mutation({ requestId: "req-e2e-page-1" }, privToolCtx);
      expect(mut.receipt?.requestId).toBe("req-e2e-page-1");

      // 4c. Control UI operator actions: recent, records_detail, session_activity, stores_grant, stores_change, library_upload, library_rescan, agent_query
      const recentRes = await service.handlers.recent({ agentId: "main" }, readOnlyOpCtx);
      expect(recentRes.items.length).toBeGreaterThanOrEqual(1);

      const recsDetail = await service.handlers.records_detail({ agentId: "main" }, readOnlyOpCtx);
      expect(recsDetail.facets.primitives).toBeDefined();

      const activityRes = await service.handlers.session_activity({ agentId: "main" }, readOnlyOpCtx);
      expect(activityRes.activities.length).toBeGreaterThanOrEqual(1);

      // Grant conversation read-only -> library_list succeeds, sag_remember denied
      await service.handlers.stores_grant(
        { action: "set", sessionKey: "tg:group:99", access: "read" },
        adminCtx,
      );
      const libListAfterGrant = await service.handlers.library_list({}, convToolCtx);
      expect(libListAfterGrant.files.length).toBeGreaterThanOrEqual(1);
      await expect(
        service.handlers.remember(
          { requestId: "req-conv-ro-1", items: [{ kind: "fact", text: "forbidden write" }] },
          convToolCtx,
        ),
      ).rejects.toThrow(AccessDeniedError);

      const uiUpload = await service.handlers.library_upload(
        {
          requestId: "req-ui-up-1",
          filename: "ui-doc.txt",
          offset: 0,
          data: Buffer.from("UI 上传内容", "utf8").toString("base64"),
          final: true,
        },
        adminCtx,
      );
      expect(uiUpload.state).toBe("completed");
      const rescanRes = await service.handlers.library_rescan({}, adminCtx);
      expect(rescanRes.scannedRoots).toBe(0);

      const agentQ = await service.handlers.agent_query({ agentId: "main", query: "急停" }, readOnlyOpCtx);
      expect(agentQ.initialized).toBe(true);
      expect(agentQ.suggestions?.length).toBeGreaterThanOrEqual(1);

      const cutoverRes = await service.handlers.stores_change(
        { stores: { team: { label: "Team", agents: ["main"] } }, reason: "e2e-cutover" },
        adminCtx,
      );
      expect(cutoverRes.generation).toBeGreaterThanOrEqual(1);

      // 5. settings_update preserves/redacts secrets, emits sanitized changed event, and scorer_test works without key leaks
      const updatedSettings = await service.handlers.settings_update(
        { scoring: { provider: "bm25-only" } },
        adminCtx,
      );
      expect(updatedSettings.config.scoring.provider).toBe("bm25-only");
      expect(updatedSettings.config.scoring.hasApiKey).toBe(true);
      expect(JSON.stringify(updatedSettings)).not.toContain("sk-initial-secret-xyz");
      expect(JSON.stringify(emittedEvents)).not.toContain("sk-initial-secret-xyz");

      const scorerRes = await service.handlers.scorer_test({}, adminCtx);
      expect(scorerRes.backend).toBe("bm25-only");
      expect(scorerRes.degraded).toBe(true);

      // settings_update rejects forbidden mount "/" and private IP baseUrl when allowPrivateNetwork=false
      await expect(
        service.handlers.settings_update(
          { library: { mountedRoots: [{ id: "bad", label: "Root", path: "/" }] } },
          adminCtx,
        ),
      ).rejects.toThrow();
      await expect(
        service.handlers.settings_update(
          {
            scoring: {
              provider: "auto",
              baseUrl: "http://127.0.0.1:8080/rerank",
              allowPrivateNetwork: false,
            },
          },
          adminCtx,
        ),
      ).rejects.toThrow();
    } finally {
      await disposeCb?.();
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25_000);

  it("maintenance_status/run report writesEnabled=false and refuse a manual pass", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-maint-disabled-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: false,
        scoring: { provider: "bm25-only" },
        maintenance: { enabled: true, schedule: "0 3 * * *", timezone: "UTC" },
      },
      runtime: { stateDir },
    };

    const service = createMemorySagService(mockApi as never);
    try {
      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      const status = await service.handlers.maintenance_status({}, adminCtx);
      expect(status.enabled).toBe(true);
      expect(status.writesEnabled).toBe(false);
      expect(status.nextRunAt).toBeNull();

      const run = await service.handlers.maintenance_run({}, adminCtx);
      expect(run.ok).toBe(false);
      expect(run.run).toBeNull();
      expect(run.message).toContain("writesEnabled=false");
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maintenance_run succeeds with empty vaults when no Store is registered", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-maint-empty-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
        maintenance: { enabled: true, schedule: "0 3 * * *", timezone: "UTC" },
      },
      runtime: { stateDir },
    };

    const service = createMemorySagService(mockApi as never);
    try {
      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      const run = await service.handlers.maintenance_run({}, adminCtx);
      expect(run.ok).toBe(true);
      expect(run.run?.vaults).toEqual([]);
      expect(run.run?.linked).toBe(0);

      const status = await service.handlers.maintenance_status({}, adminCtx);
      expect(status.lastRun?.trigger).toBe("manual");
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("service.start registers maintenance with the configured schedule and dispose cancels it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-maint-lifecycle-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const scheduled: Array<{
      id: string;
      schedule: string;
      timezone?: string;
      run: () => Promise<void> | void;
    }> = [];
    const cancelled: string[] = [];
    const registeredServices: Array<{
      id: string;
      start: (ctx?: unknown) => Promise<void> | void;
      stop?: () => Promise<void> | void;
    }> = [];
    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
        maintenance: { enabled: true, schedule: "15 4 * * *", timezone: "UTC" },
      },
      runtime: { stateDir },
      registerService: (svc: (typeof registeredServices)[number]) => {
        registeredServices.push(svc);
      },
    };

    const service = createMemorySagService(mockApi as never);
    try {
      const svc = registeredServices.find((s) => s.id === "memory-sag:live-state")!;
      await svc.start({
        scheduler: {
          scheduleCron: (spec: (typeof scheduled)[number]) => {
            scheduled.push(spec);
          },
          cancel: (id: string) => {
            cancelled.push(id);
          },
        },
      });

      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]).toMatchObject({
        id: "memory-sag:maintenance",
        schedule: "15 4 * * *",
        timezone: "UTC",
      });
      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      expect((await service.handlers.maintenance_status({}, adminCtx)).nextRunAt).not.toBeNull();

      await service.dispose();
      expect(cancelled).toContain("memory-sag:maintenance");
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("settings_update applies and validates maintenance config, re-arms the schedule, and keeps the prior config on refusal", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-maint-reconfigure-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const scheduled: Array<{
      id: string;
      schedule: string;
      timezone?: string;
      run: () => Promise<void> | void;
    }> = [];
    const cancelled: string[] = [];
    const registeredServices: Array<{
      id: string;
      start: (ctx?: unknown) => Promise<void> | void;
      stop?: () => Promise<void> | void;
    }> = [];
    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
        maintenance: { enabled: true, schedule: "15 4 * * *", timezone: "UTC" },
      },
      runtime: { stateDir },
      registerService: (svc: (typeof registeredServices)[number]) => {
        registeredServices.push(svc);
      },
    };

    const service = createMemorySagService(mockApi as never);
    try {
      const svc = registeredServices.find((s) => s.id === "memory-sag:live-state")!;
      await svc.start({
        scheduler: {
          scheduleCron: (spec: (typeof scheduled)[number]) => {
            scheduled.push(spec);
          },
          cancel: (id: string) => {
            cancelled.push(id);
          },
        },
      });
      expect(scheduled).toHaveLength(1);

      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      const updated = await service.handlers.settings_update(
        { maintenance: { enabled: true, schedule: "5 5 * * *", timezone: "Asia/Shanghai" } },
        adminCtx,
      );
      expect(updated.config.maintenance).toEqual({
        enabled: true,
        schedule: "5 5 * * *",
        timezone: "Asia/Shanghai",
      });
      expect(cancelled).toContain("memory-sag:maintenance");
      expect(scheduled).toHaveLength(2);
      expect(scheduled[1]).toMatchObject({
        id: "memory-sag:maintenance",
        schedule: "5 5 * * *",
        timezone: "Asia/Shanghai",
      });
      expect((await service.handlers.maintenance_status({}, adminCtx)).schedule).toBe(
        "5 5 * * *",
      );

      await expect(
        service.handlers.settings_update(
          { maintenance: { schedule: "not a cron" } },
          adminCtx,
        ),
      ).rejects.toThrow(/five fields/);
      expect((await service.handlers.maintenance_status({}, adminCtx)).schedule).toBe(
        "5 5 * * *",
      );

      await expect(
        service.handlers.settings_update(
          { maintenance: { timezone: "Not/AZone" } },
          adminCtx,
        ),
      ).rejects.toThrow(/Unknown time zone/);
      expect((await service.handlers.maintenance_status({}, adminCtx)).timezone).toBe(
        "Asia/Shanghai",
      );

      const disabled = await service.handlers.settings_update(
        { maintenance: { enabled: false } },
        adminCtx,
      );
      expect(disabled.config.maintenance.enabled).toBe(false);
      const disabledStatus = await service.handlers.maintenance_status({}, adminCtx);
      expect(disabledStatus.enabled).toBe(false);
      expect(disabledStatus.nextRunAt).toBeNull();
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rolls back maintenance settings when the host rejects the new schedule", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-maint-rearm-fail-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const scheduled: Array<{
      id: string;
      schedule: string;
      timezone?: string;
      run: () => Promise<void> | void;
    }> = [];
    const registeredServices: Array<{
      id: string;
      start: (ctx?: unknown) => Promise<void> | void;
      stop?: () => Promise<void> | void;
    }> = [];
    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
        maintenance: { enabled: true, schedule: "15 4 * * *", timezone: "UTC" },
      },
      runtime: { stateDir },
      registerService: (svc: (typeof registeredServices)[number]) => {
        registeredServices.push(svc);
      },
    };

    const service = createMemorySagService(mockApi as never);
    try {
      const svc = registeredServices.find((s) => s.id === "memory-sag:live-state")!;
      await svc.start({
        scheduler: {
          scheduleCron: (spec: (typeof scheduled)[number]) => {
            if (spec.schedule === "5 5 * * *") {
              throw new Error("host rejected schedule");
            }
            scheduled.push(spec);
          },
          cancel: () => {},
        },
      });

      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      await expect(
        service.handlers.settings_update(
          { maintenance: { schedule: "5 5 * * *", timezone: "Asia/Shanghai" } },
          adminCtx,
        ),
      ).rejects.toThrow(/re-armed|host rejected schedule/);

      const status = await service.handlers.maintenance_status({}, adminCtx);
      expect(status.schedule).toBe("15 4 * * *");
      expect(status.timezone).toBe("UTC");
      expect(status.configError).toBeUndefined();
      expect(status.nextRunAt).not.toBeNull();
      expect(scheduled.at(-1)).toMatchObject({
        id: "memory-sag:maintenance",
        schedule: "15 4 * * *",
        timezone: "UTC",
      });
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an unsatisfiable cron immediately and empty time zones keep the prior value", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-maint-validate-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
        maintenance: { enabled: true, schedule: "15 4 * * *", timezone: "UTC" },
      },
      runtime: { stateDir },
    };

    const service = createMemorySagService(mockApi as never);
    try {
      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      const started = Date.now();
      await expect(
        service.handlers.settings_update(
          { maintenance: { schedule: "0 0 31 2 *" } },
          adminCtx,
        ),
      ).rejects.toThrow(/never fires/);
      expect(Date.now() - started).toBeLessThan(1000);

      await expect(
        service.handlers.settings_update(
          { maintenance: { timezone: "   " } },
          adminCtx,
        ),
      ).rejects.toThrow(/non-empty IANA time zone/);

      const status = await service.handlers.maintenance_status({}, adminCtx);
      expect(status.schedule).toBe("15 4 * * *");
      expect(status.timezone).toBe("UTC");
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not let an invalid startup cron block an unrelated settings update", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-maint-bad-startup-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: { provider: "auto" },
        maintenance: { enabled: true, schedule: "not a cron", timezone: "UTC" },
      },
      runtime: { stateDir },
    };

    const service = createMemorySagService(mockApi as never);
    try {
      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      const updated = await service.handlers.settings_update(
        { scoring: { provider: "bm25-only" } },
        adminCtx,
      );
      expect(updated.config.scoring.provider).toBe("bm25-only");
      const status = await service.handlers.maintenance_status({}, adminCtx);
      expect(status.configError).toContain("five fields");
      expect(status.schedule).toBe("not a cron");
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces evidence_read Library ACLs/AUTHORITY_REVOKED/offset parity and fail-closed requireAdmin across all caller sources", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-fix1-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
      },
      runtime: { stateDir },
    };

    const service = createMemorySagService(mockApi as never);

    try {
      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      const privToolCtx = {
        source: "tool" as const,
        toolCallId: "tc-fix-1",
        tool: {
          agentId: "main",
          sessionKey: "priv:main",
          sandboxed: false,
          memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
        },
      };

      // 1. Fail-closed requireAdmin across tool, internal, cli, and read-only session callers
      const unprivInternalCtx = { source: "internal", agentId: "main" } as never;
      const unprivCliCtx = { source: "cli", agentId: "main" } as never;
      const readOnlyInternalCtx = {
        source: "internal",
        agentId: "main",
        client: { scopes: ["operator.read"] },
      } as never;
      const readOnlyOpCtx = {
        source: "session-action",
        action: { client: { scopes: ["operator.read"] } },
      } as never;

      const adminCalls: Array<[string, (ctx: never) => Promise<unknown>]> = [
        ["stores_change", (ctx) => service.handlers.stores_change({ stores: { default: { label: "D", agents: ["main"] } } }, ctx)],
        ["stores_grant", (ctx) => service.handlers.stores_grant({ action: "set", sessionKey: "tg:g:1", access: "read" }, ctx)],
        [
          "library_upload",
          (ctx) =>
            service.handlers.library_upload(
              {
                requestId: "req-unauth-up",
                filename: "x.txt",
                offset: 0,
                data: Buffer.from("x", "utf8").toString("base64"),
                final: true,
              },
              ctx,
            ),
        ],
        ["library_delete", (ctx) => service.handlers.library_delete({ fileId: "lib-nonexistent" }, ctx)],
        ["library_rescan", (ctx) => service.handlers.library_rescan({}, ctx)],
        ["settings_update", (ctx) => service.handlers.settings_update({ writesEnabled: true }, ctx)],
        ["scorer_test", (ctx) => service.handlers.scorer_test({}, ctx)],
        ["agent_action", (ctx) => service.handlers.agent_action({ agentId: "main", action: "sync_index" }, ctx)],
        ["maintenance_status", (ctx) => service.handlers.maintenance_status({}, ctx)],
        ["maintenance_run", (ctx) => service.handlers.maintenance_run({}, ctx)],
      ];

      for (const [_opName, fn] of adminCalls) {
        await expect(fn(privToolCtx as never)).rejects.toThrow(AccessDeniedError);
        await expect(fn(unprivInternalCtx)).rejects.toThrow(AccessDeniedError);
        await expect(fn(unprivCliCtx)).rejects.toThrow(AccessDeniedError);
        await expect(fn(readOnlyInternalCtx)).rejects.toThrow(AccessDeniedError);
        await expect(fn(readOnlyOpCtx)).rejects.toThrow(AccessDeniedError);
      }

      // Explicit elevated internal/cli caller with operator.admin succeeds
      const elevatedProbe = await service.handlers.scorer_test(
        {},
        { source: "internal", agentId: "main", client: { scopes: ["operator.admin"] } } as never,
      );
      expect(elevatedProbe.backend).toBe("bm25-only");

      // 2. evidence_read Library pagination parity (offset + maxChars) and missing quote fallback parity
      const liveUpload = await service.handlers.library_upload(
        {
          requestId: "req-ev-live-1",
          filename: "ev-live.txt",
          offset: 0,
          data: Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ", "utf8").toString("base64"),
          final: true,
        },
        adminCtx,
      );
      const restrictedUpload = await service.handlers.library_upload(
        {
          requestId: "req-ev-restricted-1",
          filename: "ev-team-only.txt",
          offset: 0,
          data: Buffer.from("CONFIDENTIAL_TEAM_LIVE_DATA", "utf8").toString("base64"),
          stores: ["other-team-store"],
          final: true,
        },
        adminCtx,
      );

      const pageLive = await service.handlers.save_page(
        {
          requestId: "req-ev-page-live",
          type: "concept",
          title: "Library Evidence Pagination Test",
          body: "See attached evidence.",
          evidence: [
            {
              sourceKind: "library",
              fileId: liveUpload.file!.fileId,
              path: liveUpload.file!.path,
              sha256: liveUpload.file!.sha256,
              startLine: 1,
              endLine: 1,
              quote: "STATIC_QUOTE_0123456789_FALLBACK",
            },
          ],
        },
        privToolCtx,
      );

      const paginatedLive = await service.handlers.evidence_read(
        {
          id: pageLive.id,
          path: liveUpload.file!.path,
          sha256: liveUpload.file!.sha256,
          startLine: 1,
          endLine: 1,
          offset: 10,
          maxChars: 12,
        },
        privToolCtx,
      );
      expect(paginatedLive.offset).toBe(10);
      expect(paginatedLive.text).toBe("ABCDEFGHIJKL");

      // Delete live file -> verify static quote fallback also applies offset & maxChars
      await service.handlers.library_delete({ fileId: liveUpload.file!.fileId }, adminCtx);
      const paginatedMissing = await service.handlers.evidence_read(
        {
          id: pageLive.id,
          path: liveUpload.file!.path,
          sha256: liveUpload.file!.sha256,
          startLine: 1,
          endLine: 1,
          offset: 7,
          maxChars: 10,
        },
        privToolCtx,
      );
      expect(paginatedMissing.verification.anchorState).toBe("missing");
      expect(paginatedMissing.offset).toBe(7);
      expect(paginatedMissing.text).toBe("QUOTE_0123");

      // 3. AccessDeniedError (store-restricted Library file) must propagate instead of leaking ev.quote
      const pageRestricted = await service.handlers.save_page(
        {
          requestId: "req-ev-page-restricted",
          type: "concept",
          title: "Restricted Library Citation",
          body: "Ref restricted file.",
          evidence: [
            {
              sourceKind: "library",
              fileId: restrictedUpload.file!.fileId,
              path: restrictedUpload.file!.path,
              sha256: restrictedUpload.file!.sha256,
              startLine: 1,
              endLine: 1,
              quote: "MUST_NOT_LEAK_STATIC_QUOTE",
            },
          ],
        },
        privToolCtx,
      );
      await expect(
        service.handlers.evidence_read(
          {
            id: pageRestricted.id,
            path: restrictedUpload.file!.path,
            sha256: restrictedUpload.file!.sha256,
          },
          privToolCtx,
        ),
      ).rejects.toThrow(AccessDeniedError);

      // 4. AUTHORITY_REVOKED during readFileWindow must propagate instead of leaking ev.quote
      const secondUpload = await service.handlers.library_upload(
        {
          requestId: "req-ev-cutover-1",
          filename: "ev-cutover.txt",
          offset: 0,
          data: Buffer.from("LIVE_BEFORE_CUTOVER", "utf8").toString("base64"),
          final: true,
        },
        adminCtx,
      );
      const pageCutover = await service.handlers.save_page(
        {
          requestId: "req-ev-page-cutover",
          type: "concept",
          title: "Cutover Revocation Citation",
          body: "Ref cutover file.",
          evidence: [
            {
              sourceKind: "library",
              fileId: secondUpload.file!.fileId,
              path: secondUpload.file!.path,
              sha256: secondUpload.file!.sha256,
              startLine: 1,
              endLine: 1,
              quote: "MUST_NOT_LEAK_AFTER_REVOKE",
            },
          ],
        },
        privToolCtx,
      );
      vi.spyOn(service.libraryClient, "readFileWindow").mockImplementationOnce(async (_in, assertCurrent) => {
        await service.stores.cutover({
          stores: { "team-next": { label: "Team Next", agents: ["main"] } },
          reason: "mid-evidence-read-cutover",
        });
        assertCurrent?.();
        throw new Error("Expected assertCurrent to reject with AUTHORITY_REVOKED");
      });
      await expect(
        service.handlers.evidence_read(
          {
            id: pageCutover.id,
            path: secondUpload.file!.path,
            sha256: secondUpload.file!.sha256,
          },
          privToolCtx,
        ),
      ).rejects.toThrow(AUTHORITY_REVOKED);
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25_000);

  it("paginates search (fast/deep/match) across offset>0 without boundary overrun, clears scoring fields/API key, and enforces DNS SSRF in settings_update", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-fix-regressions-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const mockApi = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: {
          provider: "rerank-http",
          baseUrl: "http://127.0.0.1:19999",
          path: "/custom/rerank",
          model: "custom-reranker-v1",
          apiKey: "sk-initial-key",
          allowPrivateNetwork: true,
        },
      },
      runtime: { stateDir },
    };

    const lookup = vi.fn(async (hostname: string) => {
      if (hostname === "rebind.evil.test") return ["127.0.0.1"];
      if (hostname === "public.ok.test") return ["93.184.216.34"];
      return [];
    });

    const service = createMemorySagService(mockApi as never, undefined, { lookup });

    try {
      const adminCtx = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.admin"] } },
      };
      const privToolCtx = {
        source: "tool" as const,
        toolCallId: "tc-reg-1",
        tool: {
          agentId: "main",
          sessionKey: "priv:main",
          sandboxed: false,
          memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
        },
      };

      // Seed 4 Vault pages for pagination testing across fast, deep, and match
      for (let i = 1; i <= 4; i++) {
        await service.handlers.save_page(
          {
            requestId: `req-pg-${i}`,
            type: "concept",
            title: `Pagination Target ${i}`,
            body: `SharedTokenPagination item ${i} content.`,
          },
          privToolCtx,
        );
      }

      for (const mode of ["fast", "deep", "match"] as const) {
        const p1 = await service.handlers.search(
          { query: "SharedTokenPagination", mode, scope: "vault", limit: 2, offset: 0 },
          adminCtx,
        );
        expect(p1.hits).toHaveLength(2);
        expect(p1.nextOffset).toBe(2);

        const p2 = await service.handlers.search(
          { query: "SharedTokenPagination", mode, scope: "vault", limit: 2, offset: 2 },
          adminCtx,
        );
        expect(p2.hits).toHaveLength(2);
        expect(p2.nextOffset).toBeNull();
        const ids1 = p1.hits.map((h) => h.sourceId);
        const ids2 = p2.hits.map((h) => h.sourceId);
        expect(new Set([...ids1, ...ids2]).size, `mode=${mode}: page1=${ids1.join(",")} page2=${ids2.join(",")}`).toBe(4);
      }

      // scorer_test with baseUrl: "" must NOT reuse stale saved baseUrl (which would try http://127.0.0.1:19999)
      const probeBlank = await service.handlers.scorer_test(
        {
          scoring: {
            provider: "rerank-http",
            baseUrl: "",
            path: "",
            model: "",
            clearApiKey: true,
          },
        },
        adminCtx,
      );
      expect(probeBlank.backend).toBe("bm25-only");
      expect(probeBlank.degraded).toBe(true);
      expect(probeBlank.degradedReason).toMatch(/Missing scoring\.baseUrl/i);

      // settings_update with "" clears saved path, model, baseUrl and clearApiKey clears apiKey
      const cleared = await service.handlers.settings_update(
        {
          scoring: {
            provider: "auto",
            baseUrl: "",
            path: "",
            model: "",
            clearApiKey: true,
            allowPrivateNetwork: false,
          },
        },
        adminCtx,
      );
      expect(cleared.config.scoring.baseUrl).toBeUndefined();
      expect(cleared.config.scoring.path).toBeUndefined();
      expect(cleared.config.scoring.model).toBeUndefined();
      expect(cleared.config.scoring.hasApiKey).toBe(false);

      // settings_update rejects domain resolving via DNS to 127.0.0.1 when allowPrivateNetwork=false
      await expect(
        service.handlers.settings_update(
          {
            scoring: {
              provider: "rerank-http",
              baseUrl: "https://rebind.evil.test/v1/rerank",
              allowPrivateNetwork: false,
            },
          },
          adminCtx,
        ),
      ).rejects.toThrow(/private|loopback|blocked/i);
      expect(lookup).toHaveBeenCalledWith("rebind.evil.test");

      // settings_update accepts domain resolving to a public IP
      const publicSaved = await service.handlers.settings_update(
        {
          scoring: {
            provider: "rerank-http",
            baseUrl: "https://public.ok.test/v1/rerank",
            allowPrivateNetwork: false,
          },
        },
        adminCtx,
      );
      expect(publicSaved.config.scoring.baseUrl).toBe("https://public.ok.test/v1/rerank");
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25_000);

  it("registers LearnContribution with deterministic captured writesEnabled and tolerates missing registerLearnContribution", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-learn-contrib-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    let capturedRO:
      | {
          medium: string;
          toolNames: readonly string[];
          buildGuidance: (params: {
            availableTools: Set<string>;
            media: ReadonlySet<"skills" | "memory">;
          }) => { lines: readonly string[] };
        }
      | undefined;

    const serviceRO = createMemorySagService({
      id: "memory-sag",
      pluginConfig: { writesEnabled: false },
      runtime: { stateDir: path.join(stateDir, "ro") },
      registerLearnContribution: (contrib: unknown) => {
        capturedRO = contrib as typeof capturedRO;
      },
    } as never);

    const serviceRW = createMemorySagService({
      id: "memory-sag",
      pluginConfig: { writesEnabled: true },
      runtime: { stateDir: path.join(stateDir, "rw") },
      registerLearnContribution: undefined,
    } as never);

    let capturedForMutation: typeof capturedRO;
    const serviceMut = createMemorySagService({
      id: "memory-sag",
      pluginConfig: { writesEnabled: true },
      runtime: { stateDir: path.join(stateDir, "mut") },
      registerLearnContribution: (contrib: unknown) => {
        capturedForMutation = contrib as typeof capturedRO;
      },
    } as never);

    try {
      expect(capturedRO).toBeDefined();
      expect(capturedRO!.medium).toBe("memory");
      expect(capturedRO!.toolNames).toEqual([...RECALL_TOOL_NAMES]);

      const toolsWithWrites = new Set([...RECALL_TOOL_NAMES, "sag_remember", "sag_save_page"]);
      const media = new Set<"skills" | "memory">(["memory"]);

      const roGuidance = capturedRO!.buildGuidance({ availableTools: toolsWithWrites, media });
      expect(roGuidance.lines.join("\n")).toContain("sag_search");
      expect(roGuidance.lines.join("\n")).not.toContain("sag_remember");
      expect(roGuidance.lines.join("\n")).not.toContain("sag_save_page");

      const emptyGuidance = capturedRO!.buildGuidance({ availableTools: new Set(), media });
      expect(emptyGuidance.lines).toEqual([]);

      const unrelatedGuidance = capturedRO!.buildGuidance({
        availableTools: new Set(["unrelated_tool"]),
        media,
      });
      expect(unrelatedGuidance.lines).toEqual([]);

      // Deterministic even if the live config object is mutated after registration
      const beforeUpdate = capturedForMutation!.buildGuidance({
        availableTools: toolsWithWrites,
        media,
      });
      expect(beforeUpdate.lines.join("\n")).toContain("sag_remember");

      (serviceMut.getConfig() as { writesEnabled: boolean }).writesEnabled = false;
      expect(serviceMut.getConfig().writesEnabled).toBe(false);

      const afterUpdate = capturedForMutation!.buildGuidance({
        availableTools: toolsWithWrites,
        media,
      });
      expect(afterUpdate).toEqual(beforeUpdate);
    } finally {
      await serviceRO.dispose();
      await serviceRW.dispose();
      await serviceMut.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
