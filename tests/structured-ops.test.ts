import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { AccessDeniedError } from "../src/access.js";
import { contract } from "../src/contract.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { createMemorySagService } from "../src/service.js";
import { bundledOntologyView } from "../src/ontology/view.js";
import { relinkRequestId, toRememberInput } from "../src/vault/structured-ops.js";
import { VaultStorage, type VaultStorageAccess } from "../src/vault/storage.js";

const rid = () => randomUUID();
const LIB = (name: string) => ({
  sourceKind: "library" as const,
  fileId: `lib-${name}`,
  path: `docs/${name}.md`,
  sha256: "a".repeat(64),
  startLine: 1,
  endLine: 2,
});

function setup(hook?: (stage: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-structured-"));
  const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
  const vault = new VaultStorage({
    vaultRoot: path.join(dir, "vault"),
    db,
    ...(hook ? { hook } : {}),
  });
  const access: VaultStorageAccess = {
    agentId: "main",
    storeKey: "default",
    scope: { visibility: "private" as const },
    canReadLibrary: true,
    assertCurrent: () => {},
  };
  return { dir, db, vault, access };
}

async function savePage(
  vault: VaultStorage,
  access: VaultStorageAccess,
  input: Record<string, unknown>,
) {
  return vault.savePage(access, { requestId: rid(), ...(input as never) });
}

async function fingerprint(vault: VaultStorage, access: VaultStorageAccess) {
  return (await vault.status(access)).ontologyFingerprint;
}

async function rememberClaim(
  vault: VaultStorage,
  access: VaultStorageAccess,
  items: Array<Record<string, unknown>>,
) {
  return vault.remember(access, { requestId: rid(), items: items as never });
}

async function fenceOf(vault: VaultStorage, access: VaultStorageAccess, id: string) {
  const res = await vault.record(access, { id });
  if (!res.record) {
    throw new Error(`record ${id} missing`);
  }
  return { revision: res.record.revision, hash: res.record.hash, record: res.record };
}

function serviceHarness() {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-structured-svc-"));
  const stateDir = path.join(dir, "state");
  const mockApi = {
    id: "memory-sag",
    pluginConfig: { operatorRead: true, writesEnabled: true },
    runtime: { stateDir },
    lifecycle: { onDispose: () => {} },
    registerTool: () => {},
    registerMemoryCapability: () => {},
    registerLearnContribution: () => {},
    registerService: () => {},
    on: () => {},
  };
  const service = createMemorySagService(mockApi as never);
  const privCtx = {
    source: "tool" as const,
    toolCallId: "tc-priv",
    tool: {
      agentId: "main",
      sessionKey: "priv:main",
      workspaceDir: dir,
      sandboxed: false,
      memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
    },
  };
  const convCtx = {
    source: "tool" as const,
    toolCallId: "tc-conv",
    tool: {
      agentId: "main",
      sessionKey: "tg:group:99",
      workspaceDir: dir,
      sandboxed: false,
      memoryAudience: {
        kind: "conversation",
        sessionId: "conv-99",
        sessionKey: "tg:group:99",
      },
    },
  };
  return { dir, service, privCtx, convCtx };
}

describe("sag_create_claim", () => {
  it("maps camelCase input, publishes one claim, and replays the same receipt", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const requestId = rid();
      const input = toRememberInput({
        requestId,
        expectedOntologyFingerprint: fp,
        attribution: "Meeting",
        claim: {
          kind: "decision",
          text: "Alex chose option B.",
          origin: "source",
          about: "Alex",
          occurredAt: "2026-09-23",
          evidence: [LIB("decision")],
          dependencies: [],
        },
      });
      const first = await vault.remember(access, input);
      expect(first.state).toBe("published");
      expect(first.recordIds).toHaveLength(1);
      const id = first.recordIds[0]!;
      const read = await vault.record(access, { id });
      expect(read.record?.kind).toBe("claim");
      expect(read.record?.body).toBe("Alex chose option B.");
      expect(read.record?.metadata.claim_kind).toBe("decision");
      expect(read.record?.metadata.occurred_at).toBe("2026-09-23");
      expect(read.record?.metadata.subject_hint).toBe("Alex");
      expect(read.record?.metadata.evidence?.[0]?.path).toBe("docs/decision.md");

      const replay = await vault.remember(access, input);
      expect(replay.receipt.requestId).toBe(requestId);
      expect(replay.recordIds).toEqual(first.recordIds);
      expect((await vault.records(access, { kind: "claim" })).total).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects invalid kind, empty text, and a stale ontology fingerprint", async () => {
    const base = {
      requestId: rid(),
      expectedOntologyFingerprint: "a".repeat(64),
      claim: { kind: "fact", text: "ok" },
    };
    expect(Check(contract.operations.create_claim.input, base)).toBe(true);
    expect(
      Check(contract.operations.create_claim.input, {
        ...base,
        claim: { kind: "rumor", text: "x" },
      }),
    ).toBe(false);
    expect(
      Check(contract.operations.create_claim.input, { ...base, claim: { kind: "fact", text: "" } }),
    ).toBe(false);

    const { dir, db, vault, access } = setup();
    try {
      await expect(
        vault.remember(
          access,
          toRememberInput({ ...base, expectedOntologyFingerprint: "b".repeat(64) }),
        ),
      ).rejects.toThrow(/ontology/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_create_relationship", () => {
  it("creates a directed evidenced relationship and replays it", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const alice = await savePage(vault, access, { type: "person", title: "Alice", body: "p" });
      const project = await savePage(vault, access, { type: "project", title: "AGV", body: "p" });
      const requestId = rid();
      const out = await vault.createRelationship(access, {
        requestId,
        expectedOntologyFingerprint: fp,
        relationship: {
          type: "Alice leads AGV",
          label: "leads",
          from: alice.id!,
          to: project.id!,
          attribution: "Org chart",
          evidence: [LIB("edge")],
        },
      });
      expect(out.ok).toBe(true);
      expect(out.receipt.state).toBe("published");
      const read = await vault.record(access, { id: out.id });
      expect(read.record?.kind).toBe("relationship");
      expect(read.record?.metadata.from).toBe(alice.id);
      expect(read.record?.metadata.to).toBe(project.id);
      expect(read.record?.metadata.label).toBe("leads");
      expect(read.record?.metadata.evidence).toHaveLength(1);

      const replay = await vault.createRelationship(access, {
        requestId,
        expectedOntologyFingerprint: fp,
        relationship: {
          type: "Alice leads AGV",
          label: "leads",
          from: alice.id!,
          to: project.id!,
          attribution: "Org chart",
          evidence: [LIB("edge")],
        },
      });
      expect(replay.id).toBe(out.id);
      expect((await vault.records(access, { kind: "relationship" })).total).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a stale ontology fingerprint before acceptance", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const alice = await savePage(vault, access, { type: "person", title: "Alice", body: "p" });
      const project = await savePage(vault, access, { type: "project", title: "AGV", body: "p" });
      await expect(
        vault.createRelationship(access, {
          requestId: rid(),
          expectedOntologyFingerprint: "b".repeat(64),
          relationship: {
            type: "Alice leads AGV",
            label: "leads",
            from: alice.id!,
            to: project.id!,
            attribution: "Org chart",
            evidence: [LIB("edge-stale")],
          },
        }),
      ).rejects.toThrow(/ontology/i);
      expect((await vault.records(access, { kind: "relationship" })).total).toBe(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects self-loops, inactive endpoints, cross-partition endpoints, and undeclared labels", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const alice = await savePage(vault, access, { type: "person", title: "Alice", body: "p" });
      const bob = await savePage(vault, access, { type: "person", title: "Bob", body: "p" });
      const project = await savePage(vault, access, { type: "project", title: "AGV", body: "p" });
      const edge = (overrides: Record<string, unknown> = {}) => ({
        requestId: rid(),
        expectedOntologyFingerprint: fp,
        relationship: {
          type: "edge",
          label: "leads",
          from: alice.id!,
          to: project.id!,
          attribution: "x",
          evidence: [LIB("edge")],
          ...overrides,
        },
      });
      await expect(
        vault.createRelationship(access, edge({ from: alice.id, to: alice.id })),
      ).rejects.toThrow(/self|same/i);
      await expect(
        vault.createRelationship(access, edge({ from: bob.id, to: project.id, label: "nope" })),
      ).rejects.toThrow(/ontology|declared/i);
      await expect(
        vault.createRelationship(access, edge({ from: project.id, to: alice.id, label: "leads" })),
      ).rejects.toThrow(/endpoint/i);

      await vault.withdraw(access, {
        requestId: rid(),
        id: bob.id!,
        expectedRevision: bob.revision,
        expectedHash: bob.hash,
        reason: "inactive endpoint",
      });
      await expect(
        vault.createRelationship(access, edge({ from: bob.id, to: project.id })),
      ).rejects.toThrow(/active page/i);

      const conversationAccess: VaultStorageAccess = {
        ...access,
        scope: { visibility: "conversation", sessionId: "conv-1" },
      };
      await expect(
        vault.createRelationship(conversationAccess, edge()),
      ).rejects.toThrow(/active page|unavailable/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects empty evidence/attribution at the schema boundary and read-only writers", async () => {
    const fp = "a".repeat(64);
    const base = {
      requestId: rid(),
      expectedOntologyFingerprint: fp,
      relationship: {
        type: "edge",
        label: "leads",
        from: "page-a",
        to: "page-b",
        attribution: "x",
        evidence: [LIB("edge")],
      },
    };
    expect(Check(contract.operations.create_relationship.input, base)).toBe(true);
    expect(
      Check(contract.operations.create_relationship.input, {
        ...base,
        relationship: { ...base.relationship, evidence: [] },
      }),
    ).toBe(false);
    expect(
      Check(contract.operations.create_relationship.input, {
        ...base,
        relationship: { ...base.relationship, attribution: "" },
      }),
    ).toBe(false);

    const { dir, db, vault, access } = setup();
    try {
      await expect(
        vault.createRelationship(
          { ...access, readOnly: true },
          {
            requestId: rid(),
            expectedOntologyFingerprint: fp,
            relationship: {
              type: "edge",
              label: "leads",
              from: "page-a",
              to: "page-b",
              attribution: "x",
              evidence: [LIB("edge")],
            },
          },
        ),
      ).rejects.toThrow(AccessDeniedError);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_annotate", () => {
  it("updates annotations, replaces entities, appends deduped evidence, and edits aliases case-insensitively", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const alice = await savePage(vault, access, {
        type: "person",
        title: "Alice",
        body: "Alice bio",
        aliases: ["Al", "ALLY"],
      });
      const project = await savePage(vault, access, { type: "project", title: "AGV", body: "p" });
      const claimIds = (
        await rememberClaim(vault, access, [
          { kind: "fact", text: "Alice built AGV", entities: [alice.id] },
        ])
      ).recordIds;
      const claimId = claimIds[0]!;
      const claimFence = await fenceOf(vault, access, claimId);
      const annotated = await vault.annotate(access, {
        requestId: rid(),
        id: claimId,
        expectedRevision: claimFence.revision,
        expectedHash: claimFence.hash,
        reason: "attach context",
        annotations: { source_page: project.id! },
        entities: [project.id!],
        addEvidence: [LIB("claim-extra"), LIB("claim-extra")],
      });
      expect(annotated.receipt.state).toBe("published");
      const claim = (await vault.record(access, { id: claimId })).record!;
      expect(claim.body).toBe("Alice built AGV");
      expect(claim.metadata.source_page).toBe(project.id);
      expect(claim.metadata.entities).toEqual([project.id]);
      expect(claim.metadata.evidence?.filter((e) => e.path === "docs/claim-extra.md")).toHaveLength(1);
      expect(claim.revision).toBe(claimFence.revision + 1);

      const pageFence = await fenceOf(vault, access, alice.id!);
      const aliased = await vault.annotate(access, {
        requestId: rid(),
        id: alice.id!,
        expectedRevision: pageFence.revision,
        expectedHash: pageFence.hash,
        reason: "alias maintenance",
        aliases: { add: ["al", "Email:Alice@Example.com"], remove: ["ally"] },
      });
      expect(aliased.receipt.state).toBe("published");
      const page = (await vault.record(access, { id: alice.id! })).record!;
      expect(page.title).toBe("Alice");
      expect(page.body).toBe("Alice bio");
      expect(page.metadata.lifecycle).toBe("active");
      expect(page.metadata.aliases).toEqual(["Al", "Email:Alice@Example.com"]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an identity alias already owned by another active page and points to merge", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const first = await savePage(vault, access, {
        type: "person",
        title: "Alice",
        body: "a",
        aliases: ["email:alice@example.com"],
      });
      const second = await savePage(vault, access, {
        type: "person",
        title: "Alice Clone",
        body: "b",
      });
      const fence = await fenceOf(vault, access, second.id!);
      await expect(
        vault.annotate(access, {
          requestId: rid(),
          id: second.id!,
          expectedRevision: fence.revision,
          expectedHash: fence.hash,
          reason: "identity",
          aliases: { add: ["EMAIL:Alice@Example.com"] },
        }),
      ).rejects.toThrow(/merge/i);
      expect((await vault.record(access, { id: first.id! })).record?.metadata.aliases).toEqual([
        "email:alice@example.com",
      ]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("conflicts on a stale fence, preserves body/title/lifecycle, and replays idempotently", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "person", title: "Alice", body: "body" });
      const fence = await fenceOf(vault, access, page.id!);
      const requestId = rid();
      const input = {
        requestId,
        id: page.id!,
        expectedRevision: fence.revision,
        expectedHash: fence.hash,
        reason: "annotation",
        annotations: { record_class: "production" as const },
      };
      const first = await vault.annotate(access, input);
      expect(first.receipt.state).toBe("published");
      const replay = await vault.annotate(access, input);
      expect(replay.receipt).toEqual(first.receipt);

      const stale = await vault.annotate(access, {
        ...input,
        requestId: rid(),
        annotations: { record_class: "fixture" },
      });
      expect(stale.receipt.state).toBe("conflict");
      // Reads are intentionally blocked while a conflict is pending; inspect retained recovery
      // material to confirm the on-disk body/title/lifecycle were not overwritten.
      const recovery = vault.mutation(access, stale.receipt.requestId);
      expect(recovery.receipt?.state).toBe("conflict");
      expect(recovery.files[0]?.proposed).toContain("fixture");
      expect(recovery.files[0]?.before).toContain("title: Alice");
      expect(recovery.files[0]?.before).not.toContain("fixture");
      expect(first.receipt.state).toBe("published");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects dangling or wrong-kind annotation references and overlapping alias edits", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const alice = await savePage(vault, access, {
        type: "person",
        title: "Alice",
        body: "a",
        aliases: ["Al"],
      });
      const claimId = (
        await rememberClaim(vault, access, [{ kind: "fact", text: "Alice note" }])
      ).recordIds[0]!;
      const claimFence = await fenceOf(vault, access, claimId);
      const pageFence = await fenceOf(vault, access, alice.id!);

      await expect(
        vault.annotate(access, {
          requestId: rid(),
          id: claimId,
          expectedRevision: claimFence.revision,
          expectedHash: claimFence.hash,
          reason: "wrong kind",
          annotations: {
            continuity: [
              {
                id: alice.id!,
                relation: "updates",
                basis: "page is not a claim",
                evidence: [LIB("continuity")],
              },
            ],
          },
        }),
      ).rejects.toThrow(/Invalid continuity annotation reference/i);

      await expect(
        vault.annotate(access, {
          requestId: rid(),
          id: alice.id!,
          expectedRevision: pageFence.revision,
          expectedHash: pageFence.hash,
          reason: "self candidate",
          annotations: {
            identity: {
              status: "partial",
              context: "self",
              candidates: [
                { id: alice.id!, basis: "self", evidence: [LIB("identity")] },
              ],
            },
          },
        }),
      ).rejects.toThrow(/Invalid (page|identity candidate) annotation reference/i);

      await expect(
        vault.annotate(access, {
          requestId: rid(),
          id: alice.id!,
          expectedRevision: pageFence.revision,
          expectedHash: pageFence.hash,
          reason: "resolved candidate",
          annotations: {
            identity: {
              status: "resolved",
              context: "resolved",
              candidates: [
                { id: alice.id!, basis: "self", evidence: [LIB("identity")] },
              ],
            },
          },
        }),
      ).rejects.toThrow(/Resolved identity/i);

      await expect(
        vault.annotate(access, {
          requestId: rid(),
          id: alice.id!,
          expectedRevision: pageFence.revision,
          expectedHash: pageFence.hash,
          reason: "kind mismatch",
          entities: [],
        }),
      ).rejects.toThrow(/entities may only annotate a claim/i);

      await expect(
        vault.annotate(access, {
          requestId: rid(),
          id: claimId,
          expectedRevision: claimFence.revision,
          expectedHash: claimFence.hash,
          reason: "kind mismatch",
          aliases: { add: ["alias"] },
        }),
      ).rejects.toThrow(/aliases may only annotate a page/i);

      await expect(
        vault.annotate(access, {
          requestId: rid(),
          id: alice.id!,
          expectedRevision: pageFence.revision,
          expectedHash: pageFence.hash,
          reason: "overlap",
          aliases: { add: ["AL"], remove: ["al"] },
        }),
      ).rejects.toThrow(/added and removed/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not bump the revision for a no-op annotation", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, {
        type: "person",
        title: "Alice",
        body: "b",
        aliases: ["Al"],
      });
      const fence = await fenceOf(vault, access, page.id!);
      const out = await vault.annotate(access, {
        requestId: rid(),
        id: page.id!,
        expectedRevision: fence.revision,
        expectedHash: fence.hash,
        reason: "noop",
        aliases: { add: ["al"] },
      });
      expect(out.ok).toBe(true);
      expect(out.receipt.state).toBe("published");
      expect(out.receipt.revision).toBe(fence.revision);
      const after = (await vault.record(access, { id: page.id! })).record!;
      expect(after.revision).toBe(fence.revision);
      expect(after.hash).toBe(fence.hash);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires write access", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "person", title: "Alice", body: "b" });
      const fence = await fenceOf(vault, access, page.id!);
      await expect(
        vault.annotate(
          { ...access, readOnly: true },
          {
            requestId: rid(),
            id: page.id!,
            expectedRevision: fence.revision,
            expectedHash: fence.hash,
            reason: "x",
            annotations: { record_class: "fixture" },
          },
        ),
      ).rejects.toThrow(AccessDeniedError);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_ontology", () => {
  it("projects the effective catalog, definitions, sources, diagnostics, and bundled fallback", async () => {
    const { dir, db, vault, access } = setup();
    try {
      await savePage(vault, access, { type: "person", title: "Alice", body: "b" });
      const fp = await fingerprint(vault, access);
      const catalog = await vault.ontologyView(access, { view: "catalog" });
      expect(catalog.view).toBe("catalog");
      if (catalog.view !== "catalog") throw new Error("expected catalog");
      expect(catalog.fingerprint).toBe(fp);
      expect(catalog.types.some((t) => t.name === "person" && t.kind === "page")).toBe(true);
      expect(catalog.nextOffset).toBeNull();

      const definition = await vault.ontologyView(access, { view: "definitions", name: "person" });
      if (definition.view !== "definitions") throw new Error("expected definitions");
      expect(definition.definition.name).toBe("person");
      expect(definition.definition.fields.length).toBeGreaterThan(0);

      const sources = await vault.ontologyView(access, { view: "sources" });
      if (sources.view !== "sources") throw new Error("expected sources");
      expect(sources.sources[0]?.path).toContain("memory-sag-default.yaml");
      const raw = await vault.ontologyView(access, {
        view: "sources",
        sourcePath: sources.sources[0]!.path,
        maxChars: 40,
      });
      if (raw.view !== "sources") throw new Error("expected sources");
      expect(raw.source?.raw.length).toBeLessThanOrEqual(40);
      expect(raw.source?.totalChars).toBeGreaterThan(40);

      const diagnostics = await vault.ontologyView(access, { view: "diagnostics", limit: 1 });
      if (diagnostics.view !== "diagnostics") throw new Error("expected diagnostics");
      expect(diagnostics.offset).toBe(0);
      expect(diagnostics.nextOffset === null || typeof diagnostics.nextOffset === "number").toBe(
        true,
      );

      const bundled = bundledOntologyView({ view: "catalog" });
      if (bundled.view !== "catalog") throw new Error("expected catalog");
      expect(bundled.fingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(bundled.types.length).toBeGreaterThan(0);
      expect(bundled.types.every((t) => t.kind === "page" || t.kind === "relationship")).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is readable through a read-only access token", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const view = await vault.ontologyView({ ...access, readOnly: true }, { view: "catalog" });
      expect(view.view).toBe("catalog");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_relink", () => {
  async function seedRelink(vault: VaultStorage, access: VaultStorageAccess) {
    const alice = await savePage(vault, access, { type: "person", title: "Alice", body: "p" });
    const agv = await savePage(vault, access, { type: "company", title: "AGV", body: "p" });
    const meeting = await savePage(vault, access, {
      type: "meeting",
      title: "Kickoff",
      body: "p",
    });
    const firstDup = await savePage(vault, access, {
      type: "person",
      title: "Zed",
      body: "p",
    });
    const secondDup = await savePage(vault, access, {
      type: "company",
      title: "Zed",
      body: "p",
    });

    const pageClaim = (
      await rememberClaim(vault, access, [
        { kind: "fact", text: "Kickoff happened", infer_subject: false },
      ])
    ).recordIds[0]!;
    const pageFence = await fenceOf(vault, access, pageClaim);
    await vault.annotate(access, {
      requestId: rid(),
      id: pageClaim,
      expectedRevision: pageFence.revision,
      expectedHash: pageFence.hash,
      reason: "seed source page",
      annotations: { source_page: meeting.id! },
    });

    const hintClaim = (
      await rememberClaim(vault, access, [
        { kind: "preference", text: "tea over coffee", about: "Alice", infer_subject: false },
      ])
    ).recordIds[0]!;
    const mentionClaim = (
      await rememberClaim(vault, access, [
        { kind: "fact", text: "AGV is on track", infer_subject: false },
      ])
    ).recordIds[0]!;
    const ambiguousClaim = (
      await rememberClaim(vault, access, [
        { kind: "fact", text: "Zed sent a note", infer_subject: false },
      ])
    ).recordIds[0]!;
    const noSubjectClaim = (
      await rememberClaim(vault, access, [
        { kind: "fact", text: "nothing matches here", infer_subject: false },
      ])
    ).recordIds[0]!;
    return {
      alice,
      agv,
      meeting,
      firstDup,
      secondDup,
      pageClaim,
      hintClaim,
      mentionClaim,
      ambiguousClaim,
      noSubjectClaim,
    };
  }

  it("dry-run classifies page, hint, mention, ambiguous, and no_subject tiers", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const seeded = await seedRelink(vault, access);
      const out = await vault.relink(access, { dryRun: true, limit: 100 });
      expect(out.dryRun).toBe(true);
      expect(out.scanned).toBe(5);
      expect(out.linked).toBe(3);
      expect(out.ambiguous).toBe(1);
      expect(out.noSubject).toBe(1);
      expect(out.failed).toBe(0);
      const tiers = new Map(out.examples.map((e) => [e.id, e]));
      expect(tiers.get(seeded.pageClaim)?.tier).toBe("page");
      expect(tiers.get(seeded.hintClaim)?.tier).toBe("hint");
      expect(tiers.get(seeded.mentionClaim)?.tier).toBe("mention");
      expect(tiers.get(seeded.ambiguousClaim)?.outcome).toBe("ambiguous");
      expect(tiers.get(seeded.noSubjectClaim)?.outcome).toBe("no_subject");
      expect(out.nextCursor).toBeNull();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dry-run works read-only; publishing links claims and rejects include=all outside dry-run", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const seeded = await seedRelink(vault, access);
      const readOnly = { ...access, readOnly: true };
      const dry = await vault.relink(readOnly, { dryRun: true, limit: 100 });
      expect(dry.linked).toBe(3);

      const published = await vault.relink(access, { dryRun: false, limit: 100 });
      expect(published.dryRun).toBe(false);
      expect(published.linked).toBe(3);
      expect(published.failed).toBe(0);
      const pageClaim = (await vault.record(access, { id: seeded.pageClaim })).record!;
      expect(pageClaim.metadata.entities).toEqual([seeded.meeting.id]);
      const hintClaim = (await vault.record(access, { id: seeded.hintClaim })).record!;
      expect(hintClaim.metadata.entities).toEqual([seeded.alice.id]);
      const mentionClaim = (await vault.record(access, { id: seeded.mentionClaim })).record!;
      expect(mentionClaim.metadata.entities).toEqual([seeded.agv.id]);
      // Unlinked outcomes stay untouched.
      expect(
        (await vault.record(access, { id: seeded.ambiguousClaim })).record?.metadata.entities,
      ).toBeUndefined();

      await expect(
        vault.relink(access, { dryRun: false, include: "all" } as never),
      ).rejects.toThrow(/dryRun/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses token boundaries and skips role terms so short names never link substrings", async () => {
    const { dir, db, vault, access } = setup();
    try {
      await savePage(vault, access, { type: "person", title: "AI", body: "p" });
      await savePage(vault, access, { type: "person", title: "HR", body: "p" });
      await savePage(vault, access, {
        type: "person",
        title: "Alice",
        body: "p",
        aliases: ["Al"],
      });
      await rememberClaim(vault, access, [
        { kind: "fact", text: "email thread also", infer_subject: false },
      ]);
      await rememberClaim(vault, access, [
        { kind: "fact", text: "AI strategy", infer_subject: false },
      ]);
      const out = await vault.relink(access, { dryRun: true, limit: 100 });
      expect(out.scanned).toBe(2);
      expect(out.linked).toBe(0);
      expect(out.noSubject).toBe(2);
      expect(out.examples.every((e) => e.outcome !== "linked")).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts a failed publication, omits it from linked examples, and links it on retry", async () => {
    let armed = false;
    let failures = 0;
    const { dir, db, vault, access } = setup((stage) => {
      if (armed && stage === "before-accept" && failures > 0) {
        failures -= 1;
        throw new Error("injected crash");
      }
    });
    try {
      const seeded = await seedRelink(vault, access);
      armed = true;
      failures = 1;

      const first = await vault.relink(access, { dryRun: false, limit: 100 });
      expect(first.failed).toBe(1);
      expect(first.linked).toBe(2);
      expect(first.examples.filter((example) => example.outcome === "linked")).toHaveLength(2);

      const retry = await vault.relink(access, { dryRun: false, limit: 100 });
      expect(retry.failed).toBe(0);
      expect(retry.linked).toBe(1);
      const subjects = await Promise.all(
        [seeded.pageClaim, seeded.hintClaim, seeded.mentionClaim].map(async (id) => {
          const record = (await vault.record(access, { id })).record!;
          return record.metadata.entities?.[0];
        }),
      );
      expect(subjects).toEqual([seeded.meeting.id, seeded.alice.id, seeded.agv.id]);

      // Stable deterministic request IDs make a per-record retry replay, not duplicate.
      const requestId = relinkRequestId({ id: "claim-x", revision: 1 }, "subject-x");
      expect(relinkRequestId({ id: "claim-x", revision: 1 }, "subject-x")).toBe(requestId);
      expect(relinkRequestId({ id: "claim-x", revision: 2 }, "subject-x")).not.toBe(requestId);

      const after = await vault.relink(access, { dryRun: false, limit: 100 });
      expect(after.linked).toBe(0);
      expect(after.failed).toBe(0);
      expect(after.scanned).toBe(2);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("paginates with a stable id cursor", async () => {
    const { dir, db, vault, access } = setup();
    try {
      await seedRelink(vault, access);
      const first = await vault.relink(access, { dryRun: true, limit: 2 });
      expect(first.scanned).toBe(2);
      expect(first.nextCursor).toBeTruthy();
      const second = await vault.relink(access, {
        dryRun: true,
        limit: 2,
        cursor: first.nextCursor!,
      });
      expect(second.scanned).toBe(2);
      const ids = new Set([...first.examples, ...second.examples].map((e) => e.id));
      expect(ids.size).toBe(4);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("structured ops service ACL and storeless reads", () => {
  it("serves bundled ontology and an empty relink without provisioning, then enforces write ACLs", async () => {
    const { dir, service, privCtx, convCtx } = serviceHarness();
    try {
      const catalog = await service.handlers.ontology({ view: "catalog" }, privCtx as never);
      expect(catalog.view).toBe("catalog");
      if (catalog.view !== "catalog") throw new Error("expected catalog");
      expect(catalog.fingerprint).toMatch(/^[a-f0-9]{64}$/);

      const empty = await service.handlers.relink({ dryRun: true }, privCtx as never);
      expect(empty).toMatchObject({ dryRun: true, scanned: 0, linked: 0, failed: 0 });

      const readOnly = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.read"] } },
      };
      const snapshot = await service.handlers.stores_snapshot({}, readOnly as never);
      expect(snapshot.stores).toHaveLength(0);

      await expect(
        service.handlers.create_claim(
          {
            requestId: rid(),
            expectedOntologyFingerprint: catalog.fingerprint,
            claim: { kind: "fact", text: "denied" },
          },
          readOnly as never,
        ),
      ).rejects.toThrow(AccessDeniedError);
      await expect(
        service.handlers.annotate(
          {
            requestId: rid(),
            id: "record-x",
            expectedRevision: 1,
            expectedHash: "a".repeat(64),
            reason: "denied",
            annotations: { record_class: "production" },
          },
          readOnly as never,
        ),
      ).rejects.toThrow(AccessDeniedError);

      const page = await service.handlers.save_page(
        { requestId: rid(), type: "person", title: "Private", body: "x" },
        privCtx as never,
      );
      const read = await service.handlers.record({ id: page.id }, privCtx as never);
      if (!read.record) throw new Error("expected saved page");
      await expect(
        service.handlers.annotate(
          {
            requestId: rid(),
            id: page.id,
            expectedRevision: read.record.revision,
            expectedHash: read.record.hash,
            reason: "ungranted conversation",
            annotations: { record_class: "production" },
          },
          convCtx as never,
        ),
      ).rejects.toThrow(/unavailable|inactive|invalid|denied/i);
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
