import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { AccessDeniedError } from "../src/access.js";
import { contract } from "../src/contract.js";
import { parseMarkdownRecord } from "../src/vault/model.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { createMemorySagService } from "../src/service.js";
import { StorageHost } from "../src/storage/host.js";
import { planMerge } from "../src/vault/lifecycle-ops.js";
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

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-lifecycle-"));
  const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
  const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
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
  return vault.savePage(access, {
    requestId: rid(),
    ...(input as never),
  });
}

async function rememberClaim(
  vault: VaultStorage,
  access: VaultStorageAccess,
  items: Array<Record<string, unknown>>,
) {
  const out = await vault.remember(access, {
    requestId: rid(),
    items: items as never,
  });
  return out.recordIds!;
}

async function fenceOf(
  vault: VaultStorage,
  access: VaultStorageAccess,
  id: string,
  historical = false,
) {
  const res = await vault.record(access, { id, historical });
  if (!res.record) {
    throw new Error(`record ${id} missing`);
  }
  return {
    id,
    expectedRevision: res.record.revision,
    expectedHash: res.record.hash,
  };
}

describe("sag_lifecycle request ids", () => {
  it("requires a UUID request id for lifecycle actions and rejects longer ids at runtime", async () => {
    const input = {
      action: "supersede",
      requestId: "r".repeat(70),
      by: { id: "record-a", expectedRevision: 1, expectedHash: "a".repeat(64) },
      superseded: [{ id: "record-b", expectedRevision: 1, expectedHash: "b".repeat(64) }],
      reason: "uuid guard",
    };
    expect(Check(contract.operations.lifecycle.input, input)).toBe(false);
    expect(
      Check(contract.operations.lifecycle.input, { ...input, requestId: rid() }),
    ).toBe(true);

    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "project", title: "UUID", body: "x" });
      const [a, by] = await rememberClaim(vault, access, [
        { kind: "fact", text: "old", entities: [page.id] },
        { kind: "fact", text: "new", entities: [page.id] },
      ]);
      await expect(
        vault.supersede(access, {
          requestId: "r".repeat(70),
          by: await fenceOf(vault, access, by!),
          superseded: [await fenceOf(vault, access, a!)],
          reason: "runtime uuid guard",
        }),
      ).rejects.toThrow(/UUID/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_lifecycle supersede", () => {
  it("supersedes several active claims, hides them from current reads, and keeps audit metadata", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "project", title: "AGV-02", body: "项目" });
      const [a, b, by] = await rememberClaim(vault, access, [
        { kind: "fact", text: "急停阈值为 80 毫秒", entities: [page.id] },
        { kind: "fact", text: "急停阈值为 75 毫秒", entities: [page.id] },
        { kind: "fact", text: "急停阈值为 50 毫秒", entities: [page.id] },
      ]);
      const byFence = await fenceOf(vault, access, by!);
      const aFence = await fenceOf(vault, access, a!);
      const bFence = await fenceOf(vault, access, b!);
      const requestId = rid();

      const res = await vault.supersede(access, {
        requestId,
        by: byFence,
        superseded: [aFence, bFence],
        reason: "New safety standard",
      });
      expect(res.ok).toBe(true);
      expect(res.action).toBe("supersede");
      expect(res.receipt.state).toBe("published");
      expect(res.report.byId).toBe(by);
      expect(res.report.supersededIds).toEqual([a, b]);
      expect(res.receipt.items?.map((i) => i.id).sort()).toEqual([a, b].sort());

      const active = await vault.records(access, {});
      expect(active.records.map((r) => r.id)).toContain(by);
      expect(active.records.map((r) => r.id)).not.toContain(a);
      expect(active.records.map((r) => r.id)).not.toContain(b);

      const all = await vault.records(access, { lifecycle: "all" });
      for (const id of [a, b]) {
        const rec = all.records.find((r) => r.id === id)!;
        expect(rec.lifecycle).toBe("superseded");
        expect(rec.metadata.superseded_by).toBe(by);
        expect(rec.metadata.lifecycle_change?.request_id).toBe(requestId);
        expect(rec.metadata.lifecycle_change?.reason).toBe("New safety standard");
      }
      // The superseding claim itself is never rewritten.
      const byAfter = await vault.record(access, { id: by! });
      expect(byAfter.record!.revision).toBe(byFence.expectedRevision);
      expect(byAfter.record!.hash).toBe(byFence.expectedHash);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("undoes a supersede performed by this tool but refuses a correct()-written replacement", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "project", title: "AGV-03", body: "项目" });
      const [a, b, by] = await rememberClaim(vault, access, [
        { kind: "fact", text: "版本 A", entities: [page.id] },
        { kind: "fact", text: "版本 B", entities: [page.id] },
        { kind: "fact", text: "版本 C", entities: [page.id] },
      ]);
      const requestId = rid();
      const applied = await vault.supersede(access, {
        requestId,
        by: await fenceOf(vault, access, by!),
        superseded: [await fenceOf(vault, access, a!), await fenceOf(vault, access, b!)],
        reason: "temporary",
      });
      const restoredFences = applied.receipt.items!.map((item) => ({
        id: item.id,
        expectedRevision: item.revision,
        expectedHash: item.hash,
      }));
      const undone = await vault.supersede(access, {
        requestId: rid(),
        by: await fenceOf(vault, access, by!),
        superseded: restoredFences,
        undo: true,
        reason: "restore",
      });
      expect(undone.report.restoredIds?.sort()).toEqual([a, b].sort());
      const active = await vault.records(access, {});
      expect(active.records.map((r) => r.id)).toEqual(expect.arrayContaining([a, b, by]));
      for (const id of [a, b]) {
        const rec = await vault.record(access, { id: id! });
        expect(rec.record!.lifecycle).toBe("active");
        expect(rec.record!.metadata.superseded_by).toBeUndefined();
      }

      // A replacement written by correct() must not be undone through this tool.
      const corr = await vault.correct(access, {
        requestId: rid(),
        id: a!,
        expectedRevision: (await vault.record(access, { id: a! })).record!.revision,
        expectedHash: (await vault.record(access, { id: a! })).record!.hash,
        reason: "correct",
        replacement: {
          kind: "claim",
          claim_kind: "fact",
          assertion_origin: "source",
          title: "版本 A2",
          body: "版本 A2",
          entities: [page.id!],
        },
      });
      const replacementFence = {
        id: corr.replacementId!,
        expectedRevision: corr.revision,
        expectedHash: corr.hash,
      };
      const oldFence = {
        id: a!,
        expectedRevision: (await vault.record(access, { id: a!, historical: true })).record!.revision,
        expectedHash: (await vault.record(access, { id: a!, historical: true })).record!.hash,
      };
      await expect(
        vault.supersede(access, {
          requestId: rid(),
          by: replacementFence,
          superseded: [oldFence],
          undo: true,
          reason: "should fail",
        }),
      ).rejects.toThrow(/knowledge_correct|correct|replaced/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects self, duplicate, non-claim, inactive, unrelated, dependent, and stale fences", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const pA = await savePage(vault, access, { type: "project", title: "P-A", body: "a" });
      const pB = await savePage(vault, access, { type: "project", title: "P-B", body: "b" });
      const [a, b, by] = await rememberClaim(vault, access, [
        { kind: "fact", text: "A claim", entities: [pA.id] },
        { kind: "fact", text: "B claim", entities: [pB.id] },
        { kind: "fact", text: "By claim", entities: [pA.id] },
      ]);
      const [dependent] = await rememberClaim(vault, access, [
        { kind: "fact", text: "Dependent claim", entities: [pA.id], dependencies: [a] },
      ]);
      const aF = await fenceOf(vault, access, a!);
      const bF = await fenceOf(vault, access, b!);
      const byF = await fenceOf(vault, access, by!);
      const pF = await fenceOf(vault, access, pA.id!);

      const call = (patch: Record<string, unknown>) =>
        vault.supersede(access, {
          requestId: rid(),
          by: byF,
          superseded: [aF],
          reason: "test",
          ...(patch as never),
        });

      await expect(call({ superseded: [byF] })).rejects.toThrow(/itself/i);
      await expect(call({ superseded: [aF, aF] })).rejects.toThrow(/once/i);
      await expect(call({ superseded: [pF] })).rejects.toThrow(/not a claim|unavailable/i);
      await expect(call({ superseded: [bF] })).rejects.toThrow(/shares no linked page/i);
      await expect(
        vault.supersede(access, {
          requestId: rid(),
          by: { ...byF, expectedHash: "f".repeat(64) },
          superseded: [aF],
          reason: "test",
        }),
      ).rejects.toThrow(/changed|unavailable/i);
      await expect(
        vault.supersede(access, {
          requestId: rid(),
          by: await fenceOf(vault, access, dependent!),
          superseded: [aF],
          reason: "test",
        }),
      ).rejects.toThrow(/depends on/i);

      // Inactive target: supersede once, then try again.
      await vault.supersede(access, {
        requestId: rid(),
        by: byF,
        superseded: [aF],
        reason: "first",
      });
      await expect(
        vault.supersede(access, {
          requestId: rid(),
          by: byF,
          superseded: [await fenceOf(vault, access, a!, true)],
          reason: "second",
        }),
      ).rejects.toThrow(/not active|superseded/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replays the identical request idempotently", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "project", title: "Replay", body: "x" });
      const [a, by] = await rememberClaim(vault, access, [
        { kind: "fact", text: "old", entities: [page.id] },
        { kind: "fact", text: "new", entities: [page.id] },
      ]);
      const input = {
        requestId: rid(),
        by: await fenceOf(vault, access, by!),
        superseded: [await fenceOf(vault, access, a!)],
        reason: "idempotent",
      };
      const first = await vault.supersede(access, input);
      const second = await vault.supersede(access, input);
      expect(second.receipt).toEqual(first.receipt);
      expect(second.report).toEqual(first.report);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_lifecycle merge", () => {
  it("merges same-type pages, copies aliases/tags/fields/evidence, reports conflicts, and redirects old ids", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const survivor = await savePage(vault, access, {
        type: "project",
        title: "AGV-01",
        body: "main body",
        aliases: ["agv"],
        tags: ["safety"],
        fields: { status: "active" },
        evidence: [LIB("one")],
      });
      const absorbed = await savePage(vault, access, {
        type: "project",
        title: "AGV 一号",
        body: "duplicate body",
        aliases: ["一号"],
        tags: ["legacy"],
        fields: { status: "paused", priority: "high" },
        evidence: [LIB("one"), LIB("two")],
      });
      const claim = await rememberClaim(vault, access, [
        { kind: "fact", text: "AGV-01 负责导航", entities: [absorbed.id] },
      ]);
      const res = await vault.mergePages(access, {
        requestId: rid(),
        survivor: await fenceOf(vault, access, survivor.id!),
        absorbed: await fenceOf(vault, access, absorbed.id!),
        title: "AGV-01 主档",
        evidence: [LIB("three")],
        reason: "duplicate entity",
      });
      expect(res.ok).toBe(true);
      expect(res.action).toBe("merge");
      expect(res.report.survivorId).toBe(survivor.id);
      expect(res.report.absorbedId).toBe(absorbed.id);
      expect(res.report.aliases).toEqual(expect.arrayContaining(["AGV-01", "AGV 一号", "一号"]));
      expect(res.report.fieldConflicts).toEqual(["status"]);
      expect(res.report.redirectedRecords).toBeGreaterThanOrEqual(1);

      const all = await vault.records(access, { lifecycle: "all" });
      const survivorAfter = all.records.find((r) => r.id === survivor.id)!;
      expect(survivorAfter.title).toBe("AGV-01 主档");
      expect(survivorAfter.metadata.aliases).toEqual(expect.arrayContaining(["AGV-01", "AGV 一号", "一号"]));
      expect(survivorAfter.metadata.tags).toEqual(expect.arrayContaining(["safety", "legacy"]));
      expect(survivorAfter.metadata.fields).toMatchObject({ status: "active", priority: "high" });
      expect(survivorAfter.metadata.evidence?.map((e) => e.path)).toEqual(
        expect.arrayContaining(["docs/one.md", "docs/two.md", "docs/three.md"]),
      );
      // Evidence the survivor already holds is not duplicated.
      expect(
        survivorAfter.metadata.evidence?.filter((e) => e.path === "docs/one.md"),
      ).toHaveLength(1);
      expect(survivorAfter.metadata.merged_from?.[0]).toMatchObject({
        id: absorbed.id,
        added: expect.objectContaining({ aliases: expect.arrayContaining(["AGV 一号"]) }),
      });

      const absorbedAfter = all.records.find((r) => r.id === absorbed.id)!;
      expect(absorbedAfter.lifecycle).toBe("merged");
      expect(absorbedAfter.metadata.merged_into).toBe(survivor.id);

      const current = await vault.records(access, {});
      expect(current.records.map((r) => r.id)).toContain(survivor.id);
      expect(current.records.map((r) => r.id)).not.toContain(absorbed.id);
      const byOldId = await vault.record(access, { id: absorbed.id! });
      expect(byOldId.record!.id).toBe(survivor.id);
      const redirectClaim = await vault.record(access, { id: claim[0]! });
      expect(redirectClaim.record!.metadata.entities).toEqual([survivor.id]);
      expect(redirectClaim.record!.redirected).toEqual({ [absorbed.id!]: survivor.id! });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replays a merge with the identical report and rejects a stale ontology fingerprint", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const survivor = await savePage(vault, access, { type: "project", title: "RP1", body: "x" });
      const absorbed = await savePage(vault, access, { type: "project", title: "RP2", body: "y" });
      const input = {
        requestId: rid(),
        survivor: await fenceOf(vault, access, survivor.id!),
        absorbed: await fenceOf(vault, access, absorbed.id!),
        evidence: [LIB("replay")],
        reason: "replay",
      };
      const first = await vault.mergePages(access, input);
      const second = await vault.mergePages(access, input);
      expect(second.receipt).toEqual(first.receipt);
      expect(second.report).toEqual(first.report);

      const p3 = await savePage(vault, access, { type: "project", title: "RP3", body: "z" });
      const p4 = await savePage(vault, access, { type: "project", title: "RP4", body: "w" });
      await expect(
        vault.mergePages(access, {
          requestId: rid(),
          survivor: await fenceOf(vault, access, p3.id!),
          absorbed: await fenceOf(vault, access, p4.id!),
          expectedOntologyFingerprint: "0".repeat(64),
          reason: "stale ontology",
        }),
      ).rejects.toThrow(/Ontology changed/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects self merge, type mismatch, stale fences, and body over budget", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const p1 = await savePage(vault, access, { type: "project", title: "M1", body: "one" });
      const p2 = await savePage(vault, access, { type: "project", title: "M2", body: "two" });
      const p3 = await savePage(vault, access, { type: "concept", title: "C1", body: "three" });
      const f1 = await fenceOf(vault, access, p1.id!);
      const f2 = await fenceOf(vault, access, p2.id!);
      const f3 = await fenceOf(vault, access, p3.id!);
      const merge = (patch: Record<string, unknown>) =>
        vault.mergePages(access, {
          requestId: rid(),
          survivor: f1,
          absorbed: f2,
          reason: "test",
          ...(patch as never),
        });
      await expect(merge({ absorbed: f1, reason: "self" })).rejects.toThrow(/itself/i);
      await expect(merge({ absorbed: f3 })).rejects.toThrow(/same type/i);
      await expect(
        merge({ absorbed: { ...f2, expectedHash: "f".repeat(64) } }),
      ).rejects.toThrow(/changed|unavailable/i);
      await expect(merge({ body: "x".repeat(24_100) })).rejects.toThrow(/budget/i);

      // Direct planner guard: merged_into pointing back at the survivor would form a cycle.
      const recP1 = (await vault.record(access, { id: p1.id! })).record!;
      const recP2 = (await vault.record(access, { id: p2.id! })).record!;
      expect(() =>
        planMerge(
          { ...recP1, metadata: { ...recP1.metadata, merged_into: recP2.id } },
          { ...recP2, metadata: { ...recP2.metadata, merged_into: recP1.id } },
          {},
          { reason: "cycle", requestId: rid(), actor: "main", at: new Date().toISOString() },
        ),
      ).toThrow(/cycle/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves old ids through search and timeline after merge (StorageHost)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lifecycle-host-"));
    const stateDbPath = path.join(dir, "state.sqlite");
    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir: path.join(dir, "store"),
      stateDbPath,
      vaultDir: path.join(dir, "vault"),
    });
    const access: VaultStorageAccess = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const survivor = await host.savePage(access, {
        requestId: rid(),
        type: "person",
        title: "王五",
        body: "主档",
      });
      const absorbed = await host.savePage(access, {
        requestId: rid(),
        type: "person",
        title: "王五（旧档）",
        body: "旧档",
        aliases: ["老王"],
      });
      const claim = await host.remember(access, {
        requestId: rid(),
        items: [
          {
            kind: "fact",
            text: "王五负责标定",
            entities: [absorbed.id],
            occurred_at: "2026-12-01",
          },
        ],
      });

      await host.mergePages(access, {
        requestId: rid(),
        survivor: await fenceOf(host.vault, access, survivor.id!),
        absorbed: await fenceOf(host.vault, access, absorbed.id!),
        reason: "duplicate",
      });

      const hits = await host.searchFts(access, { query: "老王", limit: 20 });
      expect(hits.some((h) => h.sourceId === survivor.id)).toBe(true);

      const chronicle = await host.chronicle(access, { entity: absorbed.id!, order: "asc" });
      expect(chronicle.items.map((i) => i.record.id)).toContain(claim.recordIds![0]);
      expect(chronicle.items[0]!.entities).toEqual([survivor.id]);

      const listed = await host.records(access, {});
      expect(listed.records.map((r) => r.id)).toContain(survivor.id);
      expect(listed.records.map((r) => r.id)).not.toContain(absorbed.id);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_lifecycle unmerge", () => {
  it("restores the merged page and removes only merge-added data, preserving later edits", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const survivor = await savePage(vault, access, {
        type: "project",
        title: "S",
        body: "survivor",
        aliases: ["keep-me"],
        tags: ["keep"],
        fields: { status: "active" },
        evidence: [LIB("keep")],
      });
      const absorbed = await savePage(vault, access, {
        type: "project",
        title: "A",
        body: "absorbed body",
        aliases: ["added-alias"],
        tags: ["added-tag"],
        fields: { priority: "high" },
        evidence: [LIB("added")],
      });
      await vault.mergePages(access, {
        requestId: rid(),
        survivor: await fenceOf(vault, access, survivor.id!),
        absorbed: await fenceOf(vault, access, absorbed.id!),
        reason: "merge",
      });

      // Edit the copied field after the merge: unmerge must preserve the survivor's value.
      const mergedSurvivor = (await vault.records(access, { lifecycle: "all" })).records.find(
        (r) => r.id === survivor.id,
      )!;
      await savePage(vault, access, {
        id: survivor.id,
        expectedRevision: mergedSurvivor.revision,
        expectedHash: mergedSurvivor.hash,
        type: "project",
        title: mergedSurvivor.title,
        body: mergedSurvivor.body,
        fields: { status: "active", priority: "urgent" },
      });

      const currentSurvivor = (await vault.records(access, { lifecycle: "all" })).records.find(
        (r) => r.id === survivor.id,
      )!;
      const mergedPage = (await vault.records(access, { lifecycle: "all" })).records.find(
        (r) => r.id === absorbed.id,
      )!;
      const res = await vault.unmergePages(access, {
        requestId: rid(),
        merged: {
          id: mergedPage.id,
          expectedRevision: mergedPage.revision,
          expectedHash: mergedPage.hash,
        },
        survivor: {
          id: currentSurvivor.id,
          expectedRevision: currentSurvivor.revision,
          expectedHash: currentSurvivor.hash,
        },
        reason: "split",
      });
      expect(res.action).toBe("unmerge");
      expect(res.report.aliases).toContain("added-alias");

      const all = await vault.records(access, { lifecycle: "all" });
      const restored = all.records.find((r) => r.id === absorbed.id)!;
      expect(restored.lifecycle).toBe("active");
      expect(restored.metadata.merged_into).toBeUndefined();
      const survivorAfter = all.records.find((r) => r.id === survivor.id)!;
      expect(survivorAfter.metadata.aliases).not.toContain("added-alias");
      expect(survivorAfter.metadata.aliases).toContain("keep-me");
      expect(survivorAfter.metadata.tags).not.toContain("added-tag");
      expect(survivorAfter.metadata.tags).toContain("keep");
      expect(survivorAfter.metadata.evidence?.map((e) => e.path)).not.toContain("docs/added.md");
      // The copied field was edited after merge, so it stays with the survivor.
      expect(survivorAfter.metadata.fields).toMatchObject({ priority: "urgent" });
      // Titles and bodies are not rolled back.
      expect(survivorAfter.title).toBe("S");
      expect(survivorAfter.body).toBe("survivor");
      expect(restored.body).toBe("absorbed body");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("restores the old id across record, records, search, and timeline after unmerge (StorageHost)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-unmerge-host-"));
    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir: path.join(dir, "store"),
      stateDbPath: path.join(dir, "state.sqlite"),
      vaultDir: path.join(dir, "vault"),
    });
    const access: VaultStorageAccess = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const survivor = await host.savePage(access, {
        requestId: rid(),
        type: "person",
        title: "王五",
        body: "主档",
      });
      const absorbed = await host.savePage(access, {
        requestId: rid(),
        type: "person",
        title: "王五（旧档）",
        body: "旧档",
        aliases: ["老王"],
      });
      const claim = await host.remember(access, {
        requestId: rid(),
        items: [
          {
            kind: "fact",
            text: "王五负责标定",
            entities: [absorbed.id],
            occurred_at: "2026-12-01",
          },
        ],
      });
      await host.mergePages(access, {
        requestId: rid(),
        survivor: await fenceOf(host.vault, access, survivor.id!),
        absorbed: await fenceOf(host.vault, access, absorbed.id!),
        reason: "merge",
      });
      const all = await host.vault.records(access, { lifecycle: "all" });
      const mergedSurvivor = all.records.find((record) => record.id === survivor.id)!;
      const mergedPage = all.records.find((record) => record.id === absorbed.id)!;
      await host.unmergePages(access, {
        requestId: rid(),
        merged: {
          id: mergedPage.id,
          expectedRevision: mergedPage.revision,
          expectedHash: mergedPage.hash,
        },
        survivor: {
          id: mergedSurvivor.id,
          expectedRevision: mergedSurvivor.revision,
          expectedHash: mergedSurvivor.hash,
        },
        reason: "unmerge",
      });

      const restored = await host.record(access, { id: absorbed.id! });
      expect(restored.record!.id).toBe(absorbed.id);
      const listed = await host.records(access, {});
      expect(listed.records.map((record) => record.id)).toContain(absorbed.id);
      const hits = await host.searchFts(access, { query: "老王", limit: 20 });
      expect(hits.some((hit) => hit.sourceId === absorbed.id)).toBe(true);
      const chronicle = await host.chronicle(access, { entity: absorbed.id!, order: "asc" });
      expect(chronicle.items.map((item) => item.record.id)).toContain(claim.recordIds![0]);
      expect(chronicle.items[0]!.entities).toEqual([absorbed.id]);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("removes an untouched copied field and replays the original unmerge report", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const survivor = await savePage(vault, access, {
        type: "project",
        title: "UF-S",
        body: "s",
        fields: { status: "active" },
      });
      const absorbed = await savePage(vault, access, {
        type: "project",
        title: "UF-A",
        body: "a",
        fields: { priority: "high" },
      });
      await vault.mergePages(access, {
        requestId: rid(),
        survivor: await fenceOf(vault, access, survivor.id!),
        absorbed: await fenceOf(vault, access, absorbed.id!),
        reason: "merge",
      });
      const all = await vault.records(access, { lifecycle: "all" });
      const mergedSurvivor = all.records.find((record) => record.id === survivor.id)!;
      const mergedPage = all.records.find((record) => record.id === absorbed.id)!;
      const input = {
        requestId: rid(),
        merged: {
          id: mergedPage.id,
          expectedRevision: mergedPage.revision,
          expectedHash: mergedPage.hash,
        },
        survivor: {
          id: mergedSurvivor.id,
          expectedRevision: mergedSurvivor.revision,
          expectedHash: mergedSurvivor.hash,
        },
        reason: "unmerge untouched field",
      };
      const first = await vault.unmergePages(access, input);
      const second = await vault.unmergePages(access, input);
      expect(second.receipt).toEqual(first.receipt);
      expect(second.report).toEqual(first.report);
      expect(first.report.aliases.length).toBeGreaterThan(0);

      const survivorAfter = (await vault.records(access, { lifecycle: "all" })).records.find(
        (record) => record.id === survivor.id,
      )!;
      expect(survivorAfter.metadata.fields).toEqual({ status: "active" });
      expect(survivorAfter.metadata.fields?.priority).toBeUndefined();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects non-merged targets and a survivor mismatch", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const p1 = await savePage(vault, access, { type: "project", title: "U1", body: "one" });
      const p2 = await savePage(vault, access, { type: "project", title: "U2", body: "two" });
      const p3 = await savePage(vault, access, { type: "project", title: "U3", body: "three" });
      const f1 = await fenceOf(vault, access, p1.id!);
      const f2 = await fenceOf(vault, access, p2.id!);
      await expect(
        vault.unmergePages(access, {
          requestId: rid(),
          merged: f1,
          survivor: f2,
          reason: "not merged",
        }),
      ).rejects.toThrow(/merged|lifecycle/i);

      await vault.mergePages(access, {
        requestId: rid(),
        survivor: f1,
        absorbed: f2,
        reason: "merge for mismatch",
      });
      const all = await vault.records(access, { lifecycle: "all" });
      const merged = all.records.find((record) => record.id === p2.id)!;
      const wrongSurvivor = all.records.find((record) => record.id === p3.id)!;
      await expect(
        vault.unmergePages(access, {
          requestId: rid(),
          merged: {
            id: merged.id,
            expectedRevision: merged.revision,
            expectedHash: merged.hash,
          },
          survivor: {
            id: wrongSurvivor.id,
            expectedRevision: wrongSurvivor.revision,
            expectedHash: wrongSurvivor.hash,
          },
          reason: "survivor mismatch",
        }),
      ).rejects.toThrow(/not merged into|no merge record/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_lifecycle recall", () => {
  it("sets and clears recall metadata on an active record", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "person", title: "召回测试", body: "x" });
      const set = await vault.setRecall(access, {
        requestId: rid(),
        id: page.id!,
        expectedRevision: page.revision!,
        expectedHash: page.hash!,
        set: {
          summary: "每周同步的接口人",
          triggers: ["接口", "同步"],
          importance: "high",
          projects: ["AGV"],
        },
      });
      expect(set.action).toBe("recall");
      expect(set.report).toEqual({ id: page.id, cleared: false });
      const stored = (await vault.record(access, { id: page.id! })).record!;
      expect(stored.metadata.recall).toMatchObject({
        summary: "每周同步的接口人",
        triggers: ["接口", "同步"],
        importance: "high",
        projects: ["AGV"],
        approved_by: "main",
      });
      expect(typeof stored.metadata.recall!.approved_at).toBe("string");

      const cleared = await vault.setRecall(access, {
        requestId: rid(),
        id: page.id!,
        expectedRevision: stored.revision,
        expectedHash: stored.hash,
        clear: true,
      });
      expect(cleared.report.cleared).toBe(true);
      const after = (await vault.record(access, { id: page.id! })).record!;
      expect(after.metadata.recall).toBeUndefined();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects recall on merged and withdrawn targets", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const survivor = await savePage(vault, access, { type: "project", title: "RS", body: "x" });
      const absorbed = await savePage(vault, access, { type: "project", title: "RA", body: "y" });
      await vault.mergePages(access, {
        requestId: rid(),
        survivor: await fenceOf(vault, access, survivor.id!),
        absorbed: await fenceOf(vault, access, absorbed.id!),
        reason: "merge for recall guard",
      });
      const merged = (await vault.records(access, { lifecycle: "all" })).records.find(
        (record) => record.id === absorbed.id,
      )!;
      await expect(
        vault.setRecall(access, {
          requestId: rid(),
          id: merged.id,
          expectedRevision: merged.revision,
          expectedHash: merged.hash,
          set: { summary: "merged" },
        }),
      ).rejects.toThrow(/merged|active/i);

      const claim = await rememberClaim(vault, access, [{ kind: "fact", text: "withdraw me" }]);
      const before = (await vault.record(access, { id: claim[0]! })).record!;
      await vault.withdraw(access, { requestId: rid(), id: claim[0]!, reason: "gone" });
      const raw = await vault.readRawFile(access, before.path);
      const withdrawn = parseMarkdownRecord(raw, before.path);
      await expect(
        vault.setRecall(access, {
          requestId: rid(),
          id: withdrawn.id,
          expectedRevision: withdrawn.revision,
          expectedHash: withdrawn.hash,
          set: { summary: "withdrawn" },
        }),
      ).rejects.toThrow(/withdrawn|active/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects missing summary, set+clear together, inactive targets, and replays idempotently", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "person", title: "Recall", body: "x" });
      const fence = await fenceOf(vault, access, page.id!);
      await expect(
        vault.setRecall(access, {
          requestId: rid(),
          id: page.id!,
          ...fence,
          set: { summary: "" } as never,
        }),
      ).rejects.toThrow(/summary/i);
      await expect(
        vault.setRecall(access, {
          requestId: rid(),
          id: page.id!,
          ...fence,
          set: { summary: "ok" },
          clear: true,
        } as never),
      ).rejects.toThrow(/mutually|both|exactly/i);
      await expect(
        vault.setRecall(access, {
          requestId: rid(),
          id: page.id!,
          ...fence,
        } as never),
      ).rejects.toThrow(/set|clear/i);

      const input = {
        requestId: rid(),
        id: page.id!,
        ...fence,
        set: { summary: "idem" },
      };
      const first = await vault.setRecall(access, input);
      const second = await vault.setRecall(access, input);
      expect(second.receipt).toEqual(first.receipt);

      // Inactive (superseded) records reject recall updates.
      const [oldClaim, replacement] = await rememberClaim(vault, access, [
        { kind: "fact", text: "to supersede", entities: [page.id] },
        { kind: "fact", text: "replacement", entities: [page.id] },
      ]);
      await vault.supersede(access, {
        requestId: rid(),
        by: await fenceOf(vault, access, replacement!),
        superseded: [await fenceOf(vault, access, oldClaim!)],
        reason: "inactive recall guard",
      });
      const inactiveRecord = (await vault.records(access, { lifecycle: "all" })).records.find(
        (record) => record.id === oldClaim,
      )!;
      await expect(
        vault.setRecall(access, {
          requestId: rid(),
          id: inactiveRecord.id,
          expectedRevision: inactiveRecord.revision,
          expectedHash: inactiveRecord.hash,
          set: { summary: "nope" },
        }),
      ).rejects.toThrow(/superseded|active/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_lifecycle verify", () => {
  it("checks revisions, hash prefixes, lifecycle, ownership, dates, and membership; paginates stably", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "person", title: "Verify", body: "x" });
      const [owner, dated, dep] = await rememberClaim(vault, access, [
        { kind: "commitment", text: "owner claim", entities: [page.id], owner: page.id },
        { kind: "event", text: "dated claim", entities: [page.id], occurred_at: "2026-12-01" },
        { kind: "fact", text: "dependent claim", entities: [page.id], dependencies: [page.id] },
      ]);
      const recOwner = (await vault.record(access, { id: owner! })).record!;
      const recDated = (await vault.record(access, { id: dated! })).record!;
      const recDep = (await vault.record(access, { id: dep! })).record!;
      const pageRec = (await vault.record(access, { id: page.id! })).record!;

      const ok = await vault.verifyRecords(access, {
        records: [
          {
            id: owner!,
            expectedRevision: recOwner.revision,
            expectedHash: recOwner.hash.slice(0, 16),
            expectedLifecycle: "active",
            expectedOwner: page.id,
            expectedEntities: [page.id!],
          },
          {
            id: dated!,
            expectedOccurredAt: "2026-12-01",
          },
          {
            id: dep!,
            expectedDependencies: [page.id!],
          },
          { id: page.id! },
        ],
      });
      expect(ok.ok).toBe(true);
      expect(ok.action).toBe("verify");
      expect(ok.checked).toBe(4);
      expect(ok.passed).toBe(4);
      expect(ok.failed).toBe(0);
      expect(ok.exceptions).toEqual([]);
      expect(ok.snapshot).toMatch(/^[a-f0-9]{64}$/);

      const bad = await vault.verifyRecords(access, {
        records: [
          {
            id: owner!,
            expectedRevision: recOwner.revision + 5,
            expectedHash: "0".repeat(16),
            expectedLifecycle: "merged",
            expectedOwner: "someone-else",
            expectedEntities: ["missing-entity"],
          },
        ],
      });
      expect(bad.failed).toBe(1);
      expect(bad.passed).toBe(0);
      expect(bad.exceptions[0]!.id).toBe(owner);
      expect(bad.exceptions[0]!.issues.length).toBeGreaterThanOrEqual(4);
      expect(bad.exceptions[0]!.issues.join(";")).toMatch(/revision/i);
      expect(bad.exceptions[0]!.issues.join(";")).toMatch(/hash/i);
      expect(bad.exceptions[0]!.issues.join(";")).toMatch(/lifecycle/i);
      expect(bad.exceptions[0]!.issues.join(";")).toMatch(/owner/i);
      expect(bad.exceptions[0]!.issues.join(";")).toMatch(/entities/i);

      const sorted = [owner!, dated!, dep!, page.id!].sort();
      const firstPage = await vault.verifyRecords(access, {
        records: [
          { id: sorted[0]! },
          { id: sorted[1]! },
          { id: sorted[2]! },
          { id: sorted[3]! },
        ],
        limit: 2,
      });
      expect(firstPage.checked).toBe(2);
      expect(firstPage.nextOffset).toBe(2);
      const secondPage = await vault.verifyRecords(access, {
        records: [
          { id: sorted[0]! },
          { id: sorted[1]! },
          { id: sorted[2]! },
          { id: sorted[3]! },
        ],
        offset: 2,
        limit: 2,
        snapshot: firstPage.snapshot,
      });
      expect(secondPage.checked).toBe(2);
      expect(secondPage.nextOffset).toBeNull();
      expect(secondPage.snapshot).toBe(firstPage.snapshot);

      void pageRec;
      void recDated;
      void recDep;
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a snapshot taken before the Vault changed", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "project", title: "Snap", body: "x" });
      const first = await vault.verifyRecords(access, { records: [{ id: page.id! }] });
      await vault.editBody(access, {
        requestId: rid(),
        id: page.id!,
        expectedRevision: page.revision!,
        expectedHash: page.hash!,
        reason: "change",
        append: "\nmore",
      });
      await expect(
        vault.verifyRecords(access, {
          records: [{ id: page.id! }],
          snapshot: first.snapshot,
        }),
      ).rejects.toThrow(/snapshot changed/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports missing and ineligible records", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, { type: "project", title: "Ineligible", body: "x" });
      const [dep] = await rememberClaim(vault, access, [
        { kind: "fact", text: "depends", entities: [page.id], dependencies: [page.id] },
      ]);
      await vault.withdraw(access, { requestId: rid(), id: page.id!, reason: "gone" });
      const res = await vault.verifyRecords(access, {
        records: [
          { id: "missing-record" },
          { id: dep!, expectedLifecycle: "active" },
        ],
      });
      expect(res.failed).toBe(2);
      const issues = res.exceptions.flatMap((e) => e.issues).join(";");
      expect(issues).toMatch(/missing|not found/i);
      expect(issues).toMatch(/eligib/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_lifecycle ACL", () => {
  it("denies operator.read writes, allows verify reads, and cannot merge private records from a conversation partition", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lifecycle-acl-"));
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
    try {
      const readOnly = {
        source: "session-action" as const,
        action: { client: { scopes: ["operator.read"] } },
      };
      await expect(
        service.handlers.lifecycle(
          {
            action: "recall",
            requestId: rid(),
            id: "some-record",
            expectedRevision: 1,
            expectedHash: "a".repeat(64),
            set: { summary: "x" },
          } as never,
          readOnly as never,
        ),
      ).rejects.toThrow(AccessDeniedError);

      const verify = await service.handlers.lifecycle(
        {
          action: "verify",
          records: [{ id: "some-record" }],
        } as never,
        readOnly as never,
      );
      expect(verify).toMatchObject({ action: "verify", checked: 0, passed: 0, failed: 0 });
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }

    const { dir: d2, db, vault, access } = setup();
    try {
      const privatePage = await savePage(vault, access, {
        type: "person",
        title: "私密档案",
        body: "x",
      });
      const otherPrivatePage = await savePage(vault, access, {
        type: "person",
        title: "私密档案二",
        body: "y",
      });
      const conversationAccess: VaultStorageAccess = {
        agentId: "main",
        storeKey: "default",
        scope: { visibility: "conversation", sessionId: "conv-99" },
        canReadLibrary: false,
        assertCurrent: () => {},
      };
      await expect(
        vault.mergePages(conversationAccess, {
          requestId: rid(),
          survivor: {
            id: privatePage.id!,
            expectedRevision: privatePage.revision!,
            expectedHash: privatePage.hash!,
          },
          absorbed: {
            id: otherPrivatePage.id!,
            expectedRevision: otherPrivatePage.revision!,
            expectedHash: otherPrivatePage.hash!,
          },
          reason: "cross-partition",
        }),
      ).rejects.toThrow(/unavailable|not found/i);
    } finally {
      db.close();
      rmSync(d2, { recursive: true, force: true });
    }
  });
});
