import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Check, Errors } from "typebox/value";
import { contract } from "../src/contract.js";
import { createMemorySagService, type MemorySagService } from "../src/service.js";

type Ctx = Parameters<MemorySagService["handlers"]["status"]>[1];
type Violation = { op: string; path: string; message: string };

const rid = () => randomUUID();
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const byteLength = (text: string) => Buffer.byteLength(text, "utf8");

const observedToolOps = new Set<string>();

const operationSchema = (op: string) =>
  (contract.operations as Record<string, { output: unknown; tool?: { name: string } }>)[op]!;

function getContractToolOpNames(): string[] {
  return Object.entries(contract.operations)
    .filter(([, op]) => Boolean((op as { tool?: unknown }).tool))
    .map(([name]) => name);
}

function checkOutput(
  op: string,
  value: unknown,
  violations: Violation[],
  observeToolPath = true,
): void {
  if (observeToolPath) {
    observedToolOps.add(op);
  }
  const { output } = operationSchema(op);
  if (Check(output, value)) {
    return;
  }
  for (const error of Errors(output, value).slice(0, 5)) {
    violations.push({ op, path: error.path, message: error.message });
  }
}

function expectClean(violations: Violation[]): void {
  expect(
    violations,
    violations.map((violation) => `${violation.op} ${violation.path}: ${violation.message}`).join("\n"),
  ).toEqual([]);
}

function expectViolation(op: string, value: unknown, pathFragment: string): void {
  const { output } = operationSchema(op);
  expect(Check(output, value)).toBe(false);
  const details = Errors(output, value).map(
    (error) => `${error.path ?? ""} ${error.message}`.trim(),
  );
  expect(
    details.some((candidate) => candidate.includes(pathFragment)),
    details.join(", "),
  ).toBe(true);
}

async function call(
  service: MemorySagService,
  op: string,
  input: unknown,
  context: Ctx,
): Promise<any> {
  const handler = (
    service.handlers as unknown as Record<string, (i: unknown, c: Ctx) => Promise<unknown>>
  )[op];
  if (!handler) {
    throw new Error(`missing handler for ${op}`);
  }
  return handler(input, context);
}

function toolContext(workspaceDir: string): Ctx {
  return {
    source: "tool",
    toolCallId: rid(),
    tool: {
      agentId: "main",
      sessionKey: "priv:main",
      workspaceDir,
      sandboxed: false,
      memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
    },
  } as Ctx;
}

function sessionActionContext(): Ctx {
  return {
    source: "session-action",
    action: { client: { scopes: ["operator.admin"] } },
  } as Ctx;
}

function makeService(stateDir: string): MemorySagService {
  return createMemorySagService({
    id: "memory-sag",
    pluginConfig: {
      operatorRead: true,
      writesEnabled: true,
      scoring: { provider: "bm25-only" },
    },
    runtime: { stateDir },
    lifecycle: { onDispose: () => {} },
    session: { controls: { registerSessionAction: () => {} } },
    registerTool: () => {},
    registerMemoryCapability: () => {},
    registerLearnContribution: () => {},
    registerService: () => {},
    on: () => {},
  } as never);
}

async function fence(service: MemorySagService, id: string, context: Ctx) {
  const result = await call(service, "record", { id }, context);
  const record = result.record;
  if (!record) {
    throw new Error(`record ${id} missing`);
  }
  return { id, expectedRevision: record.revision, expectedHash: record.hash };
}

function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

describe("storeless reads satisfy their output contracts", () => {
  it("serves status, ontology, relink, chronicle, explore and scribe reads before any Store exists", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-contract-storeless-"));
    const service = makeService(path.join(dir, "state"));
    const context = toolContext(dir);
    const violations: Violation[] = [];
    try {
      const status = await call(service, "status", {}, context);
      checkOutput("status", status, violations);
      expect(status.initialized).toBe(false);

      const catalog = await call(service, "ontology", { view: "catalog" }, context);
      checkOutput("ontology", catalog, violations);
      checkOutput(
        "ontology",
        await call(
          service,
          "ontology",
          { view: "definitions", name: catalog.types[0]?.name },
          context,
        ),
        violations,
      );
      for (const view of ["sources", "diagnostics"] as const) {
        checkOutput("ontology", await call(service, "ontology", { view }, context), violations);
      }

      checkOutput("relink", await call(service, "relink", { dryRun: true }, context), violations);

      checkOutput("timeline", await call(service, "timeline", {}, context), violations);
      checkOutput(
        "chronicle_day",
        await call(service, "chronicle_day", { date: "2026-12-05" }, context),
        violations,
      );
      checkOutput(
        "chronicle_since",
        await call(service, "chronicle_since", { since: "2026-12-01" }, context),
        violations,
      );
      checkOutput(
        "chronicle_last_seen",
        await call(service, "chronicle_last_seen", { entity: "nobody" }, context),
        violations,
      );

      checkOutput("explore", await call(service, "explore", {}, context), violations);
      checkOutput("scribe_status", await call(service, "scribe_status", {}, context), violations);
      checkOutput(
        "scribe_plan_conversations",
        await call(
          service,
          "scribe_plan_conversations",
          { sources: [{ sessionKey: "agent:main:sess", updatedAt: 1 }] },
          context,
        ),
        violations,
      );
    } finally {
      await service.dispose();
      cleanup(dir);
    }
    expectClean(violations);
  });
});

describe("populated tools satisfy their output contracts", () => {
  let dir = "";
  let service: MemorySagService;
  let priv: Ctx;
  let admin: Ctx;
  let page1: any;
  let page2: any;
  let vaultId = "";
  let ontologyFingerprint = "";
  let chunkEvidence: any;
  let libraryFile: any;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "sag-contract-populated-"));
    const stateDir = path.join(dir, "state");
    const workspaceDir = path.join(dir, "workspace");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(
      path.join(workspaceDir, "note.md"),
      "# Note\n急停周期为 50 毫秒。sharedtopic\n",
      "utf8",
    );
    writeFileSync(path.join(workspaceDir, "attach.txt"), "lineA\nlineB\n", "utf8");
    service = makeService(stateDir);
    priv = toolContext(workspaceDir);
    admin = sessionActionContext();
  });

  afterAll(async () => {
    await service.dispose();
    cleanup(dir);
  });

  it("group 1 · library attach, attach_file, list, read", async () => {
    const violations: Violation[] = [];
    const first = "第一行\n";
    const chunkRequest = rid();
    const uploading = await call(
      service,
      "library_attach",
      {
        requestId: chunkRequest,
        filename: "chunked.md",
        offset: 0,
        data: b64(first),
        final: false,
      },
      priv,
    );
    checkOutput("library_attach", uploading, violations);
    expect(uploading.state).toBe("uploading");

    const completed = await call(
      service,
      "library_attach",
      {
        requestId: chunkRequest,
        filename: "chunked.md",
        offset: byteLength(first),
        data: b64("第二行\n"),
        final: true,
      },
      priv,
    );
    checkOutput("library_attach", completed, violations);
    expect(completed.state).toBe("completed");

    const attached = await call(service, "library_attach_file", { filePath: "note.md" }, priv);
    checkOutput("library_attach_file", attached, violations);
    libraryFile = attached;
    expect(attached.absPath).toBeUndefined();

    const list = await call(service, "library_list", {}, priv);
    checkOutput("library_list", list, violations);
    expect(list.files.length).toBeGreaterThan(0);
    expect(list.files[0].absPath).toBeUndefined();
    checkOutput(
      "library_read",
      await call(
        service,
        "library_read",
        { fileId: completed.file.fileId, startLine: 1, endLine: 2 },
        priv,
      ),
      violations,
    );
    expectClean(violations);
  });

  it("group 2 · vault writes, reads, attachments and evidence", async () => {
    const violations: Violation[] = [];
    page1 = await call(
      service,
      "save_page",
      {
        requestId: rid(),
        type: "concept",
        title: "急停规范",
        body: "急停周期为 50 毫秒。sharedtopic",
      },
      priv,
    );
    checkOutput("save_page", page1, violations);
    expect(page1.gitToken).toBeUndefined();

    page2 = await call(
      service,
      "save_page",
      {
        requestId: rid(),
        type: "person",
        title: "Alice",
        body: "Alice 负责急停验证。sharedtopic",
      },
      priv,
    );
    checkOutput("save_page", page2, violations);

    const chunk = await call(
      service,
      "attach",
      {
        requestId: rid(),
        filename: "note.txt",
        attribution: "qa",
        offset: 0,
        data: b64("lineA\nlineB\n"),
        final: true,
      },
      priv,
    );
    checkOutput("attach", chunk, violations);
    chunkEvidence = chunk.evidence;
    expect(chunkEvidence).toBeDefined();

    checkOutput(
      "attach_file",
      await call(
        service,
        "attach_file",
        { requestId: rid(), filePath: "attach.txt", attribution: "qa-file" },
        priv,
      ),
      violations,
    );

    const beforeEdit = await call(service, "record", { id: page1.id }, priv);
    checkOutput("record", beforeEdit, violations);
    expect(beforeEdit.found).toBe(true);

    const edited = await call(
      service,
      "edit_body",
      {
        requestId: rid(),
        id: page1.id,
        expectedRevision: beforeEdit.record.revision,
        expectedHash: beforeEdit.record.hash,
        reason: "补充说明",
        append: "\n补充：20Hz。",
      },
      priv,
    );
    checkOutput("edit_body", edited, violations);

    const remembered = await call(
      service,
      "remember",
      {
        requestId: rid(),
        items: [
          {
            kind: "commitment",
            text: "巡检急停继电器",
            entities: [page1.id],
            occurred_at: "2026-12-01",
            due_at: "2026-12-31",
          },
        ],
      },
      priv,
    );
    checkOutput("remember", remembered, violations);
    expect(remembered.recordIds).toHaveLength(1);

    checkOutput(
      "record",
      await call(service, "record", { id: "missing-record-id" }, priv),
      violations,
    );
    const records = await call(service, "records", { kind: "page" }, priv);
    checkOutput("records", records, violations);

    const evidencePage = await call(
      service,
      "save_page",
      {
        requestId: rid(),
        type: "note",
        title: "附件页",
        body: "引用了附件。",
        evidence: [chunkEvidence],
      },
      priv,
    );
    checkOutput("save_page", evidencePage, violations);
    checkOutput(
      "evidence_read",
      await call(
        service,
        "evidence_read",
        { id: evidencePage.id, path: chunkEvidence.path, sha256: chunkEvidence.sha256 },
        priv,
      ),
      violations,
    );

    const libraryEvidence = {
      sourceKind: "library" as const,
      fileId: libraryFile.fileId,
      path: libraryFile.path,
      sha256: libraryFile.sha256,
      startLine: 1,
      endLine: 2,
    };
    const libraryEvidencePage = await call(
      service,
      "save_page",
      {
        requestId: rid(),
        type: "note",
        title: "库证据页",
        body: "引用了共享库附件。",
        evidence: [libraryEvidence],
      },
      priv,
    );
    checkOutput("save_page", libraryEvidencePage, violations);
    const libraryEvidenceRead = await call(
      service,
      "evidence_read",
      {
        id: libraryEvidencePage.id,
        path: libraryEvidence.path,
        sha256: libraryEvidence.sha256,
      },
      priv,
    );
    checkOutput("evidence_read", libraryEvidenceRead, violations);
    expect(libraryEvidenceRead.text.trim().length).toBeGreaterThan(0);

    const withoutRecordedAt = structuredClone(records);
    delete withoutRecordedAt.records[0].recordedAt;
    expectViolation("records", withoutRecordedAt, "recordedAt");

    const withoutIndexed = structuredClone(page1);
    delete withoutIndexed.indexed;
    expectViolation("save_page", withoutIndexed, "indexed");

    expectClean(violations);
  });

  it("group 3 · structured publication, source coordination and relink", async () => {
    const violations: Violation[] = [];
    const status = await call(service, "status", {}, priv);
    checkOutput("status", status, violations);
    vaultId = status.vaultId;
    ontologyFingerprint = status.ontologyFingerprint;

    const claim = await call(
      service,
      "create_claim",
      {
        requestId: rid(),
        expectedVaultId: vaultId,
        expectedOntologyFingerprint: ontologyFingerprint,
        claim: {
          kind: "fact",
          text: "Alice 负责急停验证",
          entities: [page2.id],
          evidence: [chunkEvidence],
        },
      },
      priv,
    );
    checkOutput("create_claim", claim, violations);

    checkOutput(
      "create_relationship",
      await call(
        service,
        "create_relationship",
        {
          requestId: rid(),
          expectedVaultId: vaultId,
          expectedOntologyFingerprint: ontologyFingerprint,
          relationship: {
            type: "Alice 负责 急停规范",
            label: "relates_to",
            from: page2.id,
            to: page1.id,
            attribution: "contract-test",
            evidence: [chunkEvidence],
          },
        },
        priv,
      ),
      violations,
    );

    const pageFence = await fence(service, page1.id, priv);
    checkOutput(
      "annotate",
      await call(
        service,
        "annotate",
        {
          requestId: rid(),
          id: page1.id,
          expectedVaultId: vaultId,
          expectedOntologyFingerprint: ontologyFingerprint,
          expectedRevision: pageFence.expectedRevision,
          expectedHash: pageFence.expectedHash,
          reason: "标注生产记录",
          annotations: { record_class: "production" },
        },
        priv,
      ),
      violations,
    );

    const source = { provider: "drive", key: "doc-1", sha256: "b".repeat(64) };
    const missing = await call(service, "source_check", source, priv);
    checkOutput("source_check", missing, violations);
    expect(missing.state).toBe("missing");

    checkOutput(
      "publish_batch",
      await call(
        service,
        "publish_batch",
        {
          requestId: rid(),
          expectedVaultId: vaultId,
          expectedOntologyFingerprint: ontologyFingerprint,
          source,
          items: [
            {
              key: "batchpage",
              kind: "page",
              input: {
                type: "note",
                title: "Batch 页",
                body: "batch sharedtopic",
                evidence: [
                  {
                    sourceKind: "library",
                    path: "docs/source.md",
                    sha256: source.sha256,
                    startLine: 1,
                    endLine: 2,
                  },
                ],
              },
            },
          ],
        },
        priv,
      ),
      violations,
    );

    const unchanged = await call(service, "source_check", source, priv);
    checkOutput("source_check", unchanged, violations);
    expect(unchanged.state).toBe("unchanged");

    const changed = await call(
      service,
      "source_check",
      { ...source, sha256: "c".repeat(64) },
      priv,
    );
    checkOutput("source_check", changed, violations);
    expect(changed.state).toBe("changed");

    const relinkCandidate = await call(
      service,
      "remember",
      {
        requestId: rid(),
        items: [{ kind: "event", text: "Relink 候选记录", infer_subject: false }],
      },
      priv,
    );
    checkOutput("remember", relinkCandidate, violations);

    const relinkPreview = await call(service, "relink", { dryRun: true }, priv);
    checkOutput("relink", relinkPreview, violations);
    expect(relinkPreview.scanned).toBeGreaterThan(0);
    checkOutput("relink", await call(service, "relink", { dryRun: false }, priv), violations);
    expectClean(violations);
  });

  it("group 4 · extract_section and reconcile_evidence", async () => {
    const violations: Violation[] = [];
    const body = "# Notes\nintro\n\n## Middle\nmiddle sharedtopic\n\n## End\nend\n";
    const sourcePage = await call(
      service,
      "save_page",
      { requestId: rid(), type: "note", title: "Project Notes", body },
      priv,
    );
    checkOutput("save_page", sourcePage, violations);
    const sourceFence = await fence(service, sourcePage.id, priv);

    checkOutput(
      "extract_section",
      await call(
        service,
        "extract_section",
        {
          requestId: rid(),
          expectedVaultId: vaultId,
          expectedOntologyFingerprint: ontologyFingerprint,
          source: {
            id: sourcePage.id,
            expectedRevision: sourceFence.expectedRevision,
            expectedHash: sourceFence.expectedHash,
          },
          sectionStart: body.indexOf("## Middle"),
          destination: { title: "Middle 页", type: "note" },
          summary: "Middle 移到独立页面。",
          reason: "split notes",
        },
        priv,
      ),
      violations,
    );

    const evidencePage = (
      await call(service, "records", { query: "附件页" }, priv)
    ).records.find((record: any) => record.title === "附件页");
    const evidenceFence = await fence(service, evidencePage.id, priv);
    const reconcileBase = {
      id: evidencePage.id,
      expectedRevision: evidenceFence.expectedRevision,
      expectedHash: evidenceFence.expectedHash,
      expectedVaultId: vaultId,
      expectedOntologyFingerprint: ontologyFingerprint,
      reason: "evidence representation",
    };
    checkOutput(
      "reconcile_evidence",
      await call(
        service,
        "reconcile_evidence",
        { ...reconcileBase, requestId: rid(), dryRun: true, representation: "compact" },
        priv,
      ),
      violations,
    );
    checkOutput(
      "reconcile_evidence",
      await call(
        service,
        "reconcile_evidence",
        { ...reconcileBase, requestId: rid(), dryRun: false, representation: "expanded" },
        priv,
      ),
      violations,
    );
    expectClean(violations);
  });

  it("group 5 · search, lookup, connections, explore and ontology", async () => {
    const violations: Violation[] = [];
    checkOutput("search", await call(service, "search", { query: "急停" }, priv), violations);
    checkOutput(
      "search",
      await call(service, "search", { query: "急停", mode: "deep" }, priv),
      violations,
    );
    checkOutput(
      "search",
      await call(service, "search", { query: "急停", mode: "match" }, priv),
      violations,
    );

    checkOutput("lookup", await call(service, "lookup", { query: "急停" }, priv), violations);
    checkOutput(
      "connections",
      await call(service, "connections", { id: page1.id }, priv),
      violations,
    );

    const graph = await call(service, "explore", { scope: "vault" }, priv);
    checkOutput("explore", graph, violations);
    const neighbors = await call(service, "explore", { id: page1.id }, priv);
    checkOutput("explore", neighbors, violations);
    const clusters = await call(service, "explore", { scope: "vault", view: "clusters" }, priv);
    checkOutput("explore", clusters, violations);
    const expanded = await call(
      service,
      "explore",
      { scope: "vault", id: page1.id, depth: 2, limit: 80 },
      priv,
    );
    checkOutput("explore", expanded, violations);

    const compact = await call(
      service,
      "explore",
      { scope: "vault", format: "compact" },
      priv,
    );
    checkOutput("explore", compact, violations);
    expect(compact.format).toBe("compact");
    expect(Array.isArray(compact.nodes)).toBe(true);
    expect(compact.nodes.length === 0 || Array.isArray(compact.nodes[0])).toBe(true);

    const withExtra = structuredClone(neighbors);
    withExtra.extra = true;
    expectViolation("explore", withExtra, "additional properties");

    const evidence = await call(
      service,
      "explore_evidence",
      { fromId: page1.id, toId: page2.id, limit: 5 },
      priv,
    );
    checkOutput("explore_evidence", evidence, violations);
    expect(Array.isArray(evidence.terms)).toBe(true);
    expect((evidence.terms ?? []).length).toBeLessThanOrEqual(16);

    const catalog = await call(service, "ontology", { view: "catalog" }, priv);
    checkOutput("ontology", catalog, violations);
    checkOutput(
      "ontology",
      await call(service, "ontology", { view: "definitions", name: catalog.types[0]?.name }, priv),
      violations,
    );
    for (const view of ["sources", "diagnostics"] as const) {
      checkOutput("ontology", await call(service, "ontology", { view }, priv), violations);
    }
    expectClean(violations);
  });

  it("group 6 · lifecycle actions, history and mutation receipts", async () => {
    const violations: Violation[] = [];
    const claimRead = await call(
      service,
      "records",
      { kind: "claim", query: "Alice 负责急停验证" },
      priv,
    );
    const claim = claimRead.records[0];
    const claimFence = await fence(service, claim.id, priv);

    const corrected = await call(
      service,
      "correct",
      {
        requestId: rid(),
        id: claim.id,
        expectedVaultId: vaultId,
        expectedOntologyFingerprint: ontologyFingerprint,
        expectedRevision: claimFence.expectedRevision,
        expectedHash: claimFence.expectedHash,
        reason: "更正表述",
        replacement: {
          kind: "claim",
          title: "Alice 负责急停验证（更正）",
          body: "Alice 负责急停验证（更正）",
          claim_kind: "fact",
          entities: [page2.id],
        },
      },
      priv,
    );
    checkOutput("correct", corrected, violations);

    checkOutput(
      "withdraw",
      await call(
        service,
        "withdraw",
        { requestId: rid(), id: corrected.replacementId, reason: "废弃更正" },
        priv,
      ),
      violations,
    );

    const versionsRequestId = rid();
    const versions = await call(
      service,
      "remember",
      {
        requestId: versionsRequestId,
        items: [
          { kind: "fact", text: "版本 A", entities: [page1.id] },
          { kind: "fact", text: "版本 B", entities: [page1.id] },
          { kind: "fact", text: "版本 C", entities: [page1.id] },
        ],
      },
      priv,
    );
    checkOutput("remember", versions, violations);
    const [a, b, by] = versions.recordIds;
    const aFence = await fence(service, a, priv);
    const bFence = await fence(service, b, priv);
    const byFence = await fence(service, by, priv);

    checkOutput(
      "lifecycle",
      await call(
        service,
        "lifecycle",
        {
          action: "supersede",
          requestId: rid(),
          by: byFence,
          superseded: [aFence, bFence],
          reason: "new version",
        },
        priv,
      ),
      violations,
    );

    const mergeA = await call(
      service,
      "save_page",
      { requestId: rid(), type: "note", title: "Merge A", body: "merge alpha" },
      priv,
    );
    const mergeB = await call(
      service,
      "save_page",
      { requestId: rid(), type: "note", title: "Merge B", body: "merge beta" },
      priv,
    );
    checkOutput("save_page", mergeA, violations);
    checkOutput("save_page", mergeB, violations);
    const mergeAFence = await fence(service, mergeA.id, priv);
    const mergeBFence = await fence(service, mergeB.id, priv);

    checkOutput(
      "lifecycle",
      await call(
        service,
        "lifecycle",
        {
          action: "merge",
          requestId: rid(),
          survivor: mergeAFence,
          absorbed: mergeBFence,
          reason: "merge pages",
        },
        priv,
      ),
      violations,
    );
    const mergedHistorical = await call(
      service,
      "record",
      { id: mergeB.id, historical: true },
      priv,
    );
    const mergedFence = {
      id: mergeB.id,
      expectedRevision: mergedHistorical.record.revision,
      expectedHash: mergedHistorical.record.hash,
    };
    checkOutput(
      "lifecycle",
      await call(
        service,
        "lifecycle",
        {
          action: "unmerge",
          requestId: rid(),
          merged: mergedFence,
          survivor: await fence(service, mergeA.id, priv),
          reason: "undo merge",
        },
        priv,
      ),
      violations,
    );

    const pageFence = await fence(service, page1.id, priv);
    checkOutput(
      "lifecycle",
      await call(
        service,
        "lifecycle",
        {
          action: "recall",
          requestId: rid(),
          id: page1.id,
          expectedRevision: pageFence.expectedRevision,
          expectedHash: pageFence.expectedHash,
          set: { summary: "recalled for contract test" },
        },
        priv,
      ),
      violations,
    );

    checkOutput(
      "lifecycle",
      await call(
        service,
        "lifecycle",
        { action: "verify", records: [{ id: page1.id }], limit: 10 },
        priv,
      ),
      violations,
    );

    checkOutput("history", await call(service, "history", { limit: 10 }, priv), violations);
    const mutationResult = await call(
      service,
      "mutation",
      { requestId: versionsRequestId },
      priv,
    );
    checkOutput("mutation", mutationResult, violations);
    expect(mutationResult.receipt).not.toBeNull();
    expect(mutationResult.receipt.requestId).toBe(versionsRequestId);
    expect(mutationResult.files.length).toBeGreaterThan(0);
    expect(mutationResult.files[0].path.length).toBeGreaterThan(0);
    expectClean(violations);
  });

  it("group 7 · timeline and chronicle reads", async () => {
    const violations: Violation[] = [];
    const timeline = await call(service, "timeline", {}, priv);
    checkOutput("timeline", timeline, violations);
    expect(timeline.items.length).toBeGreaterThan(0);

    const day = await call(service, "chronicle_day", { date: "2026-12-01" }, priv);
    checkOutput("chronicle_day", day, violations);
    expect(day.items.length).toBeGreaterThan(0);

    const week = await call(
      service,
      "chronicle_day",
      { date: "2026-12-01", week: true },
      priv,
    );
    checkOutput("chronicle_day", week, violations);
    expect(week.items.length).toBeGreaterThan(0);

    const since = await call(service, "chronicle_since", { since: "2026-01-01" }, priv);
    checkOutput("chronicle_since", since, violations);
    expect(since.items.length).toBeGreaterThan(0);

    const lastSeen = await call(
      service,
      "chronicle_last_seen",
      { entity: page1.id },
      priv,
    );
    checkOutput("chronicle_last_seen", lastSeen, violations);
    expect(lastSeen.last).not.toBeNull();

    const missingLastSeen = await call(
      service,
      "chronicle_last_seen",
      { entity: "missing-entity" },
      priv,
    );
    checkOutput("chronicle_last_seen", missingLastSeen, violations);
    expect(missingLastSeen.last).toBeNull();
    expectClean(violations);
  });

  it("group 8 · conversation scribes", async () => {
    const violations: Violation[] = [];
    checkOutput("scribe_status", await call(service, "scribe_status", {}, priv), violations);
    checkOutput(
      "scribe_plan_conversations",
      await call(
        service,
        "scribe_plan_conversations",
        { sources: [{ sessionKey: "agent:main:sess", updatedAt: 1 }] },
        priv,
      ),
      violations,
    );

    const input = {
      sessionKey: "agent:main:sess",
      through: 1_000,
      lessons: [{ kind: "fact", text: "Contract lesson", excerpt: "Contract excerpt" }],
    };
    const finished = await call(service, "scribe_finish_conversation", input, priv);
    checkOutput("scribe_finish_conversation", finished, violations);
    expect(finished.receipt.requestId.length).toBeGreaterThan(0);
    expect(finished.requestId).toBeUndefined();

    const replay = await call(service, "scribe_finish_conversation", input, priv);
    checkOutput("scribe_finish_conversation", replay, violations);
    expect(replay.alreadyPublished).toBe(true);
    expectClean(violations);
  });

  it("session-action (full) reads also satisfy their output contracts", async () => {
    const violations: Violation[] = [];
    const reads: Array<[string, unknown]> = [
      ["status", {}],
      ["search", { query: "急停" }],
      ["lookup", { query: "急停" }],
      ["record", { id: page1.id }],
      ["records", { limit: 20 }],
      ["connections", { id: page1.id }],
      ["library_list", {}],
      ["source_check", { provider: "drive", key: "doc-1", sha256: "b".repeat(64) }],
      ["explore", { scope: "vault" }],
      ["explore_evidence", { fromId: page1.id, toId: page2.id }],
      ["ontology", { view: "catalog" }],
      ["relink", { dryRun: true }],
      ["history", { limit: 10 }],
      ["timeline", {}],
      ["chronicle_day", { date: "2026-12-01" }],
      ["chronicle_since", { since: "2026-01-01" }],
      ["chronicle_last_seen", { entity: page1.id }],
      ["scribe_status", {}],
      ["scribe_plan_conversations", { sources: [{ sessionKey: "agent:main:sess", updatedAt: 1 }] }],
    ];
    for (const [op, input] of reads) {
      checkOutput(op, await call(service, op, input, admin), violations, false);
    }
    expectClean(violations);
  });
});

describe("contract coverage guard", () => {
  it("covers every sag_* tool in contract.operations", () => {
    const expected = getContractToolOpNames().sort();
    expect(expected).toHaveLength(39);
    expect(observedToolOps.size).toBe(39);
    expect([...observedToolOps].sort()).toEqual(expected);
  });
});
