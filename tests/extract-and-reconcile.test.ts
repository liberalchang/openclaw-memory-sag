import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { AccessDeniedError } from "../src/access.js";
import { contract } from "../src/contract.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import {
  extractBodyLinkTargets,
  pageSections,
  resolveBodyLinkIds,
} from "../src/vault/lifecycle.js";
import { VaultStorage, type VaultStorageAccess } from "../src/vault/storage.js";

const rid = () => randomUUID();
const LIB = (name: string, quote?: string) => ({
  sourceKind: "library" as const,
  fileId: `lib-${name}`,
  path: `docs/${name}.md`,
  sha256: "a".repeat(64),
  startLine: 1,
  endLine: 2,
  ...(quote ? { quote } : {}),
});

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-extract-"));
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
  return vault.savePage(access, { requestId: rid(), ...(input as never) });
}

async function fingerprint(vault: VaultStorage, access: VaultStorageAccess) {
  return (await vault.status(access)).ontologyFingerprint;
}

async function fenceOf(vault: VaultStorage, access: VaultStorageAccess, id: string) {
  const record = (await vault.record(access, { id })).record;
  if (!record) {
    throw new Error(`record ${id} missing`);
  }
  return { id, expectedRevision: record.revision, expectedHash: record.hash, record };
}

async function rememberClaim(
  vault: VaultStorage,
  access: VaultStorageAccess,
  items: Array<Record<string, unknown>>,
) {
  return vault.remember(access, { requestId: rid(), items: items as never });
}

async function extractFixture(vault: VaultStorage, access: VaultStorageAccess) {
  const alice = await savePage(vault, access, {
    type: "person",
    title: "Alice",
    body: "Alice page.",
  });
  const source = await savePage(vault, access, {
    type: "note",
    title: "Project Notes",
    body: "# Notes\nIntro line.\n\n## Details\nDetails about [[CLAIM]] here.\n\n## Later\ntail\n",
    evidence: [LIB("source", "Details about")],
  });
  const claim = await rememberClaim(vault, access, [
    { kind: "fact", text: "Alice is our contact.", entities: [source.id], evidence: [LIB("claim")] },
  ]);
  const claimId = claim.recordIds[0]!;
  const beforeEdit = (await vault.record(access, { id: source.id! })).record!;
  const relative = path.posix.relative(path.posix.dirname(source.path!), alice.path!);
  await vault.editBody(access, {
    requestId: rid(),
    id: source.id!,
    expectedRevision: beforeEdit.revision,
    expectedHash: beforeEdit.hash,
    reason: "reference claim and person",
    oldText: "[[CLAIM]]",
    newText: `[[${claimId}|claim]] and [Alice](${relative})`,
  });
  const current = (await vault.record(access, { id: source.id! })).record!;
  const section = pageSections(current.body).find((candidate) => candidate.heading === "Details")!;
  return { alice, source: current, claimId, section };
}

describe("sag_extract_section", () => {
  it("moves a middle section to a new page, carrying links, evidence, and claim relinks", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const { alice, source, claimId, section } = await extractFixture(vault, access);
      const input = {
        requestId: rid(),
        expectedVaultId: vault.vaultId,
        expectedOntologyFingerprint: await fingerprint(vault, access),
        source: {
          id: source.id,
          expectedRevision: source.revision,
          expectedHash: source.hash,
        },
        sectionStart: section.start,
        destination: { title: "Details Concept", type: "concept" },
        summary: "Details moved to their own page.",
        reason: "split oversized note",
        evidence: [LIB("extra")],
      };
      const out = await vault.extractSection(access, input as never);
      expect(out.ok).toBe(true);
      expect(out.receipt.state).toBe("published");
      expect(out.receipt.operation).toBe("extractSection");
      expect(out.report).toMatchObject({
        sourceId: source.id,
        heading: "Details",
        movedChars: section.end - section.start,
        relinkedClaims: 1,
      });
      expect(out.report.carriedEvidence).toBeGreaterThanOrEqual(2);

      const destination = (await vault.record(access, { id: out.report.destinationId })).record!;
      expect(destination.kind).toBe("page");
      expect(destination.type).toBe("concept");
      expect(destination.body).toContain("## Details");
      expect(destination.body).toContain("Details about");
      // The section moves verbatim except that relative inline links are rewritten for the
      // destination directory; both links still resolve to the same records.
      expect(destination.body).not.toBe(source.body.slice(section.start, section.end));
      const all = (await vault.records(access, { limit: 100 })).records;
      expect(resolveBodyLinkIds(destination, all, new Map())).toEqual(
        expect.arrayContaining([alice.id!, claimId]),
      );
      expect(destination.metadata.evidence?.some((e) => e.path === "docs/source.md")).toBe(true);
      expect(destination.metadata.evidence?.some((e) => e.path === "docs/extra.md")).toBe(true);

      const shrunk = (await vault.record(access, { id: source.id! })).record!;
      expect(shrunk.body).toContain("## Details\n\nDetails moved to their own page.");
      expect(shrunk.body).toContain(`[[${out.report.destinationId}`);
      expect(shrunk.body).not.toContain("Details about");
      expect(shrunk.body).toContain("## Later");
      expect(shrunk.revision).toBe(source.revision + 1);

      const relinked = (await vault.record(access, { id: claimId })).record!;
      expect(relinked.metadata.entities?.[0]).toBe(out.report.destinationId);
      expect(relinked.metadata.entities).toContain(source.id);

      // Replaying the identical request returns the stored receipt and does not duplicate.
      const replay = await vault.extractSection(access, input as never);
      expect(replay.receipt).toEqual(out.receipt);
      expect((await vault.record(access, { id: out.report.destinationId })).record?.revision).toBe(
        destination.revision,
      );
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("appends to a connected page and rejects unconnected, self, bad offsets, stale fences, and ontology drift", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const source = await savePage(vault, access, {
        type: "note",
        title: "Source Note",
        body: "# Head\ntop\n\n## Middle\nmiddle body\n\n## End\nend\n",
      });
      const connected = await savePage(vault, access, {
        type: "concept",
        title: "Connected Concept",
        body: `[[${source.id}|source]]\nhost body`,
      });
      const unconnected = await savePage(vault, access, {
        type: "concept",
        title: "Lonely Concept",
        body: "no links",
      });
      const sourceRecord = (await vault.record(access, { id: source.id! })).record!;
      const middle = pageSections(sourceRecord.body).find((s) => s.heading === "Middle")!;
      const base = {
        requestId: rid(),
        expectedVaultId: vault.vaultId,
        expectedOntologyFingerprint: await fingerprint(vault, access),
        source: {
          id: sourceRecord.id,
          expectedRevision: sourceRecord.revision,
          expectedHash: sourceRecord.hash,
        },
        sectionStart: middle.start,
        summary: "Moved.",
        reason: "connected extraction",
      };

      const out = await vault.extractSection(
        access,
        {
          ...base,
          destination: {
            id: connected.id,
            expectedRevision: connected.revision,
            expectedHash: connected.hash,
          },
        } as never,
      );
      const destination = (await vault.record(access, { id: connected.id! })).record!;
      expect(destination.body.startsWith(`[[${source.id}|source]]\nhost body\n\n`)).toBe(true);
      expect(destination.body).toContain("## Middle\nmiddle body");
      expect(out.report.destinationId).toBe(connected.id);

      const original = (await vault.record(access, { id: source.id! })).record!;
      const emptyMiddle = pageSections(original.body).find((s) => s.heading === "Middle")!;
      const currentFp = await fingerprint(vault, access);
      const rejectBase = {
        requestId: rid(),
        expectedVaultId: vault.vaultId,
        expectedOntologyFingerprint: currentFp,
        source: {
          id: original.id,
          expectedRevision: original.revision,
          expectedHash: original.hash,
        },
        sectionStart: emptyMiddle.start,
        summary: "Moved.",
        reason: "rejections",
      };

      await expect(
        vault.extractSection(
          access,
          {
            ...rejectBase,
            destination: {
              id: unconnected.id,
              expectedRevision: unconnected.revision,
              expectedHash: unconnected.hash,
            },
          } as never,
        ),
      ).rejects.toThrow(/not connected/i);

      await expect(
        vault.extractSection(
          access,
          {
            ...rejectBase,
            requestId: rid(),
            destination: {
              id: original.id,
              expectedRevision: original.revision,
              expectedHash: original.hash,
            },
          } as never,
        ),
      ).rejects.toThrow(/own page/i);

      await expect(
        vault.extractSection(
          access,
          {
            ...rejectBase,
            requestId: rid(),
            sectionStart: emptyMiddle.start + 1,
            destination: { title: "Bad Offset", type: "concept" },
          } as never,
        ),
      ).rejects.toThrow(/No section heading/i);

      await expect(
        vault.extractSection(
          access,
          {
            ...rejectBase,
            requestId: rid(),
            source: {
              ...rejectBase.source,
              expectedRevision: original.revision + 1,
            },
            destination: { title: "Stale", type: "concept" },
          } as never,
        ),
      ).rejects.toThrow(/conflict|unavailable|changed/i);

      await expect(
        vault.extractSection(
          access,
          {
            ...rejectBase,
            requestId: rid(),
            expectedOntologyFingerprint: "b".repeat(64),
            destination: { title: "Ontology Drift", type: "concept" },
          } as never,
        ),
      ).rejects.toThrow(/ontology/i);

      const conversation: VaultStorageAccess = {
        ...access,
        scope: { visibility: "conversation", sessionId: "conv-extract" },
      };
      await expect(
        vault.extractSection(
          conversation,
          {
            ...rejectBase,
            requestId: rid(),
            destination: { title: "Cross Partition", type: "concept" },
          } as never,
        ),
      ).rejects.toThrow(/unavailable|inactive|changed/i);

      await expect(
        vault.extractSection(
          { ...access, readOnly: true },
          {
            ...rejectBase,
            requestId: rid(),
            destination: { title: "Read Only", type: "concept" },
          } as never,
        ),
      ).rejects.toThrow(AccessDeniedError);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an extraction that would push the connected destination over its body budget", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const source = await savePage(vault, access, {
        type: "note",
        title: "Big Source",
        body: `# Head\n${"x".repeat(11_000)}\n\n## Big\n${"y".repeat(11_000)}\n`,
      });
      const destination = await savePage(vault, access, {
        type: "concept",
        title: "Full Concept",
        body: `[[${source.id}|source]]\n${"z".repeat(23_000)}`,
      });
      const record = (await vault.record(access, { id: source.id! })).record!;
      const big = pageSections(record.body).find((s) => s.heading === "Big")!;
      await expect(
        vault.extractSection(
          access,
          {
            requestId: rid(),
            expectedVaultId: vault.vaultId,
            expectedOntologyFingerprint: await fingerprint(vault, access),
            source: {
              id: record.id,
              expectedRevision: record.revision,
              expectedHash: record.hash,
            },
            sectionStart: big.start,
            destination: {
              id: destination.id,
              expectedRevision: destination.revision,
              expectedHash: destination.hash,
            },
            summary: "Big moved.",
            reason: "budget rejection",
          } as never,
        ),
      ).rejects.toThrow(/budget|exceeds/i);
      expect((await vault.record(access, { id: source.id! })).record?.revision).toBe(
        record.revision,
      );
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates the tool schema boundaries", () => {
    const valid = {
      requestId: rid(),
      expectedVaultId: "vault-1",
      expectedOntologyFingerprint: "a".repeat(64),
      source: { id: "page-1", expectedRevision: 1, expectedHash: "a".repeat(64) },
      sectionStart: 0,
      destination: { title: "Dest", type: "concept" },
      summary: "one line",
      reason: "split",
    };
    const schema = contract.operations.extract_section.input;
    expect(Check(schema, valid)).toBe(true);
    expect(Check(schema, { ...valid, sectionStart: -1 })).toBe(false);
    expect(Check(schema, { ...valid, summary: "line one\nline two" })).toBe(false);
    expect(Check(schema, { ...valid, destination: { title: "x", type: "concept", extra: 1 } })).toBe(
      false,
    );
  });
});

describe("sag_reconcile_evidence", () => {
  async function previewInput(
    vault: VaultStorage,
    access: VaultStorageAccess,
    id: string,
    overrides: Record<string, unknown> = {},
  ) {
    const record = (await vault.record(access, { id })).record!;
    return {
      requestId: rid(),
      id,
      expectedRevision: record.revision,
      expectedHash: record.hash,
      expectedVaultId: vault.vaultId,
      expectedOntologyFingerprint: await fingerprint(vault, access),
      reason: "review evidence",
      dryRun: true,
      representation: "expanded" as const,
      ...overrides,
    };
  }

  it("previews bytes and evidence counts without writing", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, {
        type: "note",
        title: "Evidence Page",
        body: "body text",
        evidence: [LIB("old")],
      });
      const input = await previewInput(vault, access, page.id!, { evidence: [LIB("new")] });
      const preview = await vault.reconcileEvidence(access, input as never);
      expect("state" in preview && preview.state).toBe("preview");
      if (!("state" in preview)) {
        throw new Error("expected preview");
      }
      expect(preview.id).toBe(page.id);
      expect(preview.revision).toBe(page.revision);
      expect(preview.hash).toBe(page.hash);
      expect(preview.beforeBytes).toBeGreaterThan(0);
      expect(preview.afterBytes).toBeGreaterThan(preview.beforeBytes);
      expect(preview.beforeEvidence).toBe(1);
      expect(preview.afterEvidence).toBe(1);
      expect(typeof preview.descriptors).toBe("number");
      expect(preview.representation).toBe("expanded");

      const unchanged = (await vault.record(access, { id: page.id! })).record!;
      expect(unchanged.revision).toBe(page.revision);
      expect(unchanged.hash).toBe(page.hash);
      expect(vault.mutation(access, input.requestId).receipt).toBeNull();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replaces the active page evidence set, keeps annotation support evidence, and replays", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, {
        type: "note",
        title: "Annotated Evidence Page",
        body: "body text",
        evidence: [LIB("old")],
      });
      const before = await fenceOf(vault, access, page.id!);
      await vault.annotate(access, {
        requestId: rid(),
        id: page.id!,
        expectedRevision: before.expectedRevision,
        expectedHash: before.expectedHash,
        reason: "supporting evidence",
        annotations: {
          attribution_confidence: {
            level: "high",
            basis: "observed first hand",
            evidence: [LIB("annotation")],
          },
        },
      });
      const current = (await vault.record(access, { id: page.id! })).record!;
      const input = await previewInput(vault, access, page.id!, {
        requestId: rid(),
        expectedRevision: current.revision,
        expectedHash: current.hash,
        dryRun: false,
        representation: "compact" as const,
        evidence: [LIB("new")],
      });
      const out = await vault.reconcileEvidence(access, input as never);
      if ("state" in out) {
        throw new Error("expected a receipt");
      }
      expect(out.ok).toBe(true);
      expect(out.receipt.state).toBe("published");
      expect(out.receipt.operation).toBe("reconcileEvidence");
      expect(out.report).toMatchObject({
        id: page.id,
        representation: "compact",
        beforeEvidence: 1,
        afterEvidence: 2,
      });

      const after = (await vault.record(access, { id: page.id! })).record!;
      expect(after.body).toBe("body text");
      expect(after.title).toBe("Annotated Evidence Page");
      expect(after.metadata.lifecycle).toBe("active");
      expect(after.revision).toBe(current.revision + 1);
      expect(after.metadata.evidence?.map((e) => e.path)).toEqual([
        "docs/new.md",
        "docs/annotation.md",
      ]);
      expect(after.metadata.attribution_confidence?.evidence[0]?.path).toBe("docs/annotation.md");
      expect(after.metadata.evidence_change).toMatchObject({
        reason: "review evidence",
        representation: "compact",
      });
      expect(after.metadata.evidence_change?.request_id).toBe(input.requestId);

      const replay = await vault.reconcileEvidence(access, input as never);
      expect(replay).toEqual(out);
      expect((await vault.record(access, { id: page.id! })).record?.revision).toBe(
        current.revision + 1,
      );
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects claims, withdrawn pages, stale fences, ontology drift, and read-only writers", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const page = await savePage(vault, access, {
        type: "note",
        title: "Guarded Page",
        body: "body",
        evidence: [LIB("old")],
      });
      const claimId = (
        await rememberClaim(vault, access, [
          { kind: "fact", text: "A guarded claim.", evidence: [LIB("claim")] },
        ])
      ).recordIds[0]!;
      const claimInput = await previewInput(vault, access, claimId, {
        evidence: [LIB("new")],
      });
      await expect(vault.reconcileEvidence(access, claimInput as never)).rejects.toThrow(
        /active page/i,
      );

      const stale = await previewInput(vault, access, page.id!, {
        expectedRevision: page.revision + 5,
        evidence: [LIB("new")],
      });
      await expect(vault.reconcileEvidence(access, stale as never)).rejects.toThrow(/conflict/i);

      const drifted = await previewInput(vault, access, page.id!, {
        expectedOntologyFingerprint: "b".repeat(64),
        evidence: [LIB("new")],
      });
      await expect(vault.reconcileEvidence(access, drifted as never)).rejects.toThrow(/ontology/i);

      const withdrawal = await vault.withdraw(access, {
        requestId: rid(),
        id: page.id!,
        expectedRevision: page.revision,
        expectedHash: page.hash,
        reason: "retire",
      });
      const inactiveInput = {
        requestId: rid(),
        id: page.id!,
        expectedRevision: withdrawal.revision,
        expectedHash: withdrawal.hash,
        expectedVaultId: vault.vaultId,
        expectedOntologyFingerprint: await fingerprint(vault, access),
        reason: "inactive target",
        dryRun: true,
        representation: "compact" as const,
        evidence: [LIB("new")],
      };
      await expect(vault.reconcileEvidence(access, inactiveInput as never)).rejects.toThrow(
        /active page/i,
      );

      const currentPage = await savePage(vault, access, {
        type: "note",
        title: "Read Only Target",
        body: "body",
        evidence: [LIB("old")],
      });
      const readOnlyInput = await previewInput(vault, access, currentPage.id!, {
        evidence: [LIB("new")],
      });
      await expect(
        vault.reconcileEvidence({ ...access, readOnly: true }, readOnlyInput as never),
      ).rejects.toThrow(AccessDeniedError);

      const conversation: VaultStorageAccess = {
        ...access,
        scope: { visibility: "conversation", sessionId: "conv-reconcile" },
      };
      await expect(
        vault.reconcileEvidence(conversation, readOnlyInput as never),
      ).rejects.toThrow(/unavailable|ambiguous/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates the tool schema boundaries", () => {
    const valid = {
      requestId: rid(),
      id: "page-1",
      expectedRevision: 1,
      expectedHash: "a".repeat(64),
      expectedVaultId: "vault-1",
      expectedOntologyFingerprint: "a".repeat(64),
      reason: "reconcile",
      dryRun: true,
      representation: "compact",
    };
    const schema = contract.operations.reconcile_evidence.input;
    expect(Check(schema, valid)).toBe(true);
    expect(Check(schema, { ...valid, representation: "fancy" })).toBe(false);
    expect(Check(schema, { ...valid, dryRun: undefined })).toBe(false);
  });
});

describe("extraction and reconciliation document invariants", () => {
  it("keeps the section body verbatim apart from rewritten link destinations", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const { section, source } = await extractFixture(vault, access);
      const out = await vault.extractSection(
        access,
        {
          requestId: rid(),
          expectedVaultId: vault.vaultId,
          expectedOntologyFingerprint: await fingerprint(vault, access),
          source: {
            id: source.id,
            expectedRevision: source.revision,
            expectedHash: source.hash,
          },
          sectionStart: section.start,
          destination: { title: "Verbatim Concept", type: "concept" },
          summary: "Verbatim.",
          reason: "verbatim check",
        } as never,
      );
      const destination = (await vault.record(access, { id: out.report.destinationId })).record!;
      const original = source.body.slice(section.start, section.end);
      // Every non-link byte of the original section survives.
      const stripped = (body: string) =>
        body.replace(/\[[^\]]*\]\([^)]*\)/g, "").replace(/\[\[[^\]]*\]\]/g, "");
      expect(stripped(destination.body)).toBe(stripped(original));
      expect(extractBodyLinkTargets(destination.body).length).toBeGreaterThan(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
