import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { AccessDeniedError } from "../src/access.js";
import { contract } from "../src/contract.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { createMemorySagService } from "../src/service.js";
import { digest } from "../src/vault/model.js";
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
const sourceEvidence = (sha256: string) => [
  {
    sourceKind: "library" as const,
    path: "docs/source.md",
    sha256,
    startLine: 1,
    endLine: 2,
  },
];

function setup(onStage?: (stage: string, db: ReturnType<typeof openVerifiedDatabase>) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-batch-"));
  const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
  const vault = new VaultStorage({
    vaultRoot: path.join(dir, "vault"),
    db,
    ...(onStage ? { hook: (stage: string) => onStage(stage, db) } : {}),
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

function batchInput(
  vault: VaultStorage,
  fingerprint: string,
  items: Array<{ key: string; kind: string; input: Record<string, unknown> }>,
  extra: Record<string, unknown> = {},
) {
  return {
    requestId: rid(),
    expectedVaultId: vault.vaultId,
    expectedOntologyFingerprint: fingerprint,
    items,
    ...extra,
  };
}

async function fingerprint(vault: VaultStorage, access: VaultStorageAccess) {
  return (await vault.status(access)).ontologyFingerprint;
}

function counts(vault: VaultStorage) {
  const mutations = vault.db.prepare("SELECT COUNT(*) AS n FROM mutations").get() as { n: number };
  const receipts = vault.db
    .prepare("SELECT COUNT(*) AS n FROM source_receipts_v1")
    .get() as { n: number };
  return { mutations: Number(mutations.n), sourceReceipts: Number(receipts.n) };
}

const SOURCE_A = {
  provider: "drive",
  key: "doc-1",
  sha256: "b".repeat(64),
};

describe("sag_publish_batch atomic creation", () => {
  it("creates pages, a claim, and a relationship in one receipt with @key resolution", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const items = [
        { key: "alice", kind: "page", input: { type: "person", title: "Alice", body: "Alice page." } },
        {
          key: "agv",
          kind: "page",
          input: { type: "project", title: "AGV", body: "Team: [[@alice|Alice]]" },
        },
        {
          key: "leads-claim",
          kind: "claim",
          input: {
            claim: {
              kind: "fact",
              text: "Alice leads AGV.",
              entities: ["@alice"],
              dependencies: ["@agv"],
              evidence: [LIB("fact")],
            },
          },
        },
        {
          key: "leads-edge",
          kind: "relationship",
          input: {
            relationship: {
              type: "Alice leads AGV",
              label: "leads",
              from: "@alice",
              to: "@agv",
              attribution: "test",
              evidence: [LIB("relation")],
            },
          },
        },
      ];
      const input = batchInput(vault, fp, items);
      const out = await vault.publishBatch(access, input as never);

      expect(out.ok).toBe(true);
      expect(out.receipt.state).toBe("published");
      expect(out.receipt.operation).toBe("publishBatch");
      expect(out.report.items.map((i) => i.key)).toEqual([
        "alice",
        "agv",
        "leads-claim",
        "leads-edge",
      ]);
      const ids = new Map(out.report.items.map((i) => [i.key, i.id]));
      expect(new Set(ids.values()).size).toBe(4);

      const aliceId = ids.get("alice")!;
      const agvId = ids.get("agv")!;
      const alice = await vault.record(access, { id: aliceId });
      const agv = await vault.record(access, { id: agvId });
      expect(agv.record?.body).toContain(`[[${aliceId}|Alice]]`);

      const claim = await vault.record(access, { id: ids.get("leads-claim")! });
      expect(claim.record?.metadata.entities).toEqual([aliceId]);
      expect(claim.record?.metadata.dependencies).toEqual([agvId]);

      const edge = await vault.record(access, { id: ids.get("leads-edge")! });
      expect(edge.record?.metadata.from).toBe(aliceId);
      expect(edge.record?.metadata.to).toBe(agvId);

      expect((await vault.records(access, {})).total).toBe(4);
      expect(counts(vault)).toEqual({ mutations: 1, sourceReceipts: 0 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects duplicate keys, invalid keys, unknown @key, and page edits with zero writes", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const page = (key: string, extra: Record<string, unknown> = {}) => ({
        key,
        kind: "page",
        input: { type: "person", title: key, body: "x", ...extra },
      });

      await expect(
        vault.publishBatch(
          access,
          batchInput(vault, fp, [page("dup"), page("dup")]) as never,
        ),
      ).rejects.toThrow(/duplicate batch key/i);

      await expect(
        vault.publishBatch(access, batchInput(vault, fp, [page("Bad Key")]) as never),
      ).rejects.toThrow(/key/i);

      await expect(
        vault.publishBatch(
          access,
          batchInput(vault, fp, [
            {
              key: "claim1",
              kind: "claim",
              input: {
                claim: { kind: "fact", text: "x", entities: ["@missing"], evidence: [LIB("x")] },
              },
            },
          ]) as never,
        ),
      ).rejects.toThrow(/unknown.*@missing/i);

      await expect(
        vault.publishBatch(
          access,
          batchInput(vault, fp, [
            page("edit", { id: rid(), expectedRevision: 1, expectedHash: "d".repeat(64) }),
          ]) as never,
        ),
      ).rejects.toThrow(/page edits are not supported/i);

      expect((await vault.records(access, {})).total).toBe(0);
      expect(counts(vault)).toEqual({ mutations: 0, sourceReceipts: 0 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects oversized batches, stale ontology fingerprints, and read-only access", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const huge = {
        key: "huge",
        kind: "page",
        input: { type: "person", title: "Huge", body: "x".repeat(1_100_000) },
      };
      await expect(
        vault.publishBatch(access, batchInput(vault, fp, [huge]) as never),
      ).rejects.toThrow(/1 MiB/i);

      await expect(
        vault.publishBatch(
          access,
          batchInput(vault, "f".repeat(64), [
            { key: "small", kind: "page", input: { type: "person", title: "A", body: "b" } },
          ]) as never,
        ),
      ).rejects.toThrow(/ontology changed/i);

      await expect(
        vault.publishBatch({ ...access, readOnly: true }, batchInput(vault, fp, []) as never),
      ).rejects.toThrow(AccessDeniedError);

      expect((await vault.records(access, {})).total).toBe(0);
      expect(counts(vault)).toEqual({ mutations: 0, sourceReceipts: 0 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes nothing when a later item fails validation", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const items = [
        { key: "ok", kind: "page", input: { type: "person", title: "Ok", body: "fine" } },
        {
          key: "bad",
          kind: "relationship",
          input: {
            relationship: {
              type: "bad edge",
              label: "leads",
              from: "@ok",
              to: "@ok",
              attribution: "test",
              evidence: [LIB("x")],
            },
          },
        },
      ];
      await expect(
        vault.publishBatch(access, batchInput(vault, fp, items) as never),
      ).rejects.toThrow(/different pages/i);
      expect((await vault.records(access, {})).total).toBe(0);
      expect(counts(vault)).toEqual({ mutations: 0, sourceReceipts: 0 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replays an identical payload and rejects a different payload on the same requestId", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const requestId = rid();
      const input = {
        ...batchInput(vault, fp, [
          { key: "p", kind: "page", input: { type: "person", title: "Replay", body: "b" } },
        ]),
        requestId,
      };
      const first = await vault.publishBatch(access, input as never);
      const replay = await vault.publishBatch(access, input as never);
      expect(replay.receipt.requestId).toBe(first.receipt.requestId);
      expect(replay.receipt.hash).toBe(first.receipt.hash);
      expect(replay.report.items).toEqual(first.report.items);
      expect(counts(vault).mutations).toBe(1);

      const different = {
        ...input,
        items: [{ key: "p", kind: "page", input: { type: "person", title: "Other", body: "c" } }],
      };
      await expect(vault.publishBatch(access, different as never)).rejects.toThrow(
        /different payload/i,
      );
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sag_publish_batch source coordination and sag_source_check", () => {
  it("publishes a missing source, reports unchanged, and coordinates changes", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const missing = await vault.sourceCheck(access, SOURCE_A);
      expect(missing.state).toBe("missing");
      expect(missing.receipt).toBeNull();

      const firstInput = batchInput(
        vault,
        fp,
        [
          {
            key: "p1",
            kind: "page",
            input: {
              type: "person",
              title: "One",
              body: "b",
              evidence: sourceEvidence(SOURCE_A.sha256),
            },
          },
        ],
        { source: SOURCE_A },
      );
      const first = await vault.publishBatch(access, firstInput as never);
      expect(first.report.source?.state).toBe("missing");
      expect(counts(vault)).toEqual({ mutations: 1, sourceReceipts: 1 });

      const unchanged = await vault.sourceCheck(access, SOURCE_A);
      expect(unchanged.state).toBe("unchanged");
      expect(unchanged.receipt?.requestId).toBe(first.receipt.requestId);

      // Same source bytes and payload return the existing receipt without a second publication.
      const repeatInput = batchInput(
        vault,
        fp,
        [
          {
            key: "p1",
            kind: "page",
            input: {
              type: "person",
              title: "One",
              body: "b",
              evidence: sourceEvidence(SOURCE_A.sha256),
            },
          },
        ],
        { source: SOURCE_A },
      );
      const repeat = await vault.publishBatch(access, repeatInput as never);
      expect(repeat.receipt.requestId).toBe(first.receipt.requestId);
      expect(repeat.report.source?.state).toBe("unchanged");
      expect(counts(vault)).toEqual({ mutations: 1, sourceReceipts: 1 });

      const changedSource = { ...SOURCE_A, sha256: "c".repeat(64) };
      const changedItems = [
        {
          key: "p1",
          kind: "page",
          input: {
            type: "person",
            title: "Three",
            body: "d",
            evidence: sourceEvidence(changedSource.sha256),
          },
        },
      ];
      await expect(
        vault.publishBatch(
          access,
          batchInput(vault, fp, changedItems, { source: changedSource }) as never,
        ),
      ).rejects.toThrow(/expectedPreviousRequestId/i);
      expect(counts(vault)).toEqual({ mutations: 1, sourceReceipts: 1 });

      const coordinated = await vault.publishBatch(
        access,
        batchInput(vault, fp, changedItems, {
          source: changedSource,
          expectedPreviousRequestId: first.receipt.requestId,
        }) as never,
      );
      expect(coordinated.report.source?.state).toBe("changed");
      expect(counts(vault)).toEqual({ mutations: 2, sourceReceipts: 1 });

      const changed = await vault.sourceCheck(access, SOURCE_A);
      expect(changed.state).toBe("changed");
      expect(changed.receipt?.requestId).toBe(coordinated.receipt.requestId);

      await expect(
        vault.publishBatch(
          access,
          batchInput(vault, fp, changedItems, { expectedPreviousRequestId: rid() }) as never,
        ),
      ).rejects.toThrow(/requires source identity/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("batch parity and validation follow-ups", () => {
  it("reuses an active claim exactly like remember, including planned duplicates", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const remembered = await vault.remember(access, {
        requestId: rid(),
        items: [{ kind: "fact", text: "Repeat claim.", evidence: [LIB("repeat")] }],
      });
      const firstId = remembered.recordIds[0]!;

      const duplicate = await vault.publishBatch(
        access,
        batchInput(vault, fp, [
          {
            key: "dup",
            kind: "claim",
            input: { claim: { kind: "fact", text: "Repeat claim.", evidence: [LIB("repeat")] } },
          },
        ]) as never,
      );
      expect(duplicate.report.items[0]!.id).toBe(firstId);
      expect((await vault.records(access, { kind: "claim" })).total).toBe(1);

      const planned = await vault.publishBatch(
        access,
        batchInput(vault, fp, [
          {
            key: "one",
            kind: "claim",
            input: { claim: { kind: "fact", text: "Planned twice.", evidence: [LIB("plan")] } },
          },
          {
            key: "two",
            kind: "claim",
            input: { claim: { kind: "fact", text: "Planned twice.", evidence: [LIB("plan")] } },
          },
        ]) as never,
      );
      expect(planned.report.items[0]!.id).toBe(planned.report.items[1]!.id);
      expect((await vault.records(access, { kind: "claim" })).total).toBe(2);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects source identities whose sha256 is not retained on any planned record", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const source = { provider: "drive", key: "unretained", sha256: "e".repeat(64) };
      await expect(
        vault.publishBatch(
          access,
          batchInput(
            vault,
            fp,
            [
              {
                key: "p",
                kind: "page",
                input: {
                  type: "person",
                  title: "No retain",
                  body: "b",
                  evidence: sourceEvidence("a".repeat(64)),
                },
              },
            ],
            { source },
          ) as never,
        ),
      ).rejects.toThrow(/retained evidence/i);
      expect((await vault.records(access, {})).total).toBe(0);
      expect(counts(vault)).toEqual({ mutations: 0, sourceReceipts: 0 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an unchanged source whose payload differs from the prior receipt", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const input = batchInput(
        vault,
        fp,
        [
          {
            key: "p",
            kind: "page",
            input: {
              type: "person",
              title: "Same source",
              body: "b",
              evidence: sourceEvidence(SOURCE_A.sha256),
            },
          },
        ],
        { source: SOURCE_A },
      );
      await vault.publishBatch(access, input as never);

      const different = batchInput(
        vault,
        fp,
        [
          {
            key: "p",
            kind: "page",
            input: {
              type: "person",
              title: "Different payload",
              body: "c",
              evidence: sourceEvidence(SOURCE_A.sha256),
            },
          },
        ],
        { source: SOURCE_A },
      );
      await expect(vault.publishBatch(access, different as never)).rejects.toThrow(
        /payload differs/i,
      );
      expect(counts(vault).mutations).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rechecks the source fence inside the accept transaction via the hook", async () => {
    let armed = false;
    const { dir, db, vault, access } = setup((stage) => {
      if (armed && stage === "before-accept") {
        db.prepare("DELETE FROM source_receipts_v1").run();
        armed = false;
      }
    });
    try {
      const fp = await fingerprint(vault, access);
      const first = await vault.publishBatch(
        access,
        batchInput(
          vault,
          fp,
          [
            {
              key: "p",
              kind: "page",
              input: {
                type: "person",
                title: "First",
                body: "b",
                evidence: sourceEvidence(SOURCE_A.sha256),
              },
            },
          ],
          { source: SOURCE_A },
        ) as never,
      );
      expect(first.ok).toBe(true);

      const changed = { ...SOURCE_A, sha256: "c".repeat(64) };
      armed = true;
      await expect(
        vault.publishBatch(
          access,
          batchInput(
            vault,
            fp,
            [
              {
                key: "p",
                kind: "page",
                input: {
                  type: "person",
                  title: "Second",
                  body: "c",
                  evidence: sourceEvidence(changed.sha256),
                },
              },
            ],
            {
              source: changed,
              expectedPreviousRequestId: first.receipt.requestId,
            },
          ) as never,
        ),
      ).rejects.toThrow(/Source changed during validation/i);
      expect((await vault.records(access, {})).total).toBe(1);
      expect(counts(vault).mutations).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retains a correct shared excerpt artifact for claims without evidence", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const requestId = rid();
      const input = {
        ...batchInput(vault, fp, [
          {
            key: "bare",
            kind: "claim",
            input: { claim: { kind: "fact", text: "Bare claim needs excerpt." } },
          },
        ]),
        requestId,
      };
      const out = await vault.publishBatch(access, input as never);
      const claim = await vault.record(access, { id: out.report.items[0]!.id });
      const evidence = claim.record?.metadata.evidence?.[0];
      expect(evidence?.path).toBe(`artifacts/${requestId}/excerpt.txt`);
      expect(evidence?.sha256).toBe(digest("Bare claim needs excerpt."));
      const artifactPath = path.join(
        vault.vaultRoot,
        "private",
        "artifacts",
        requestId,
        "excerpt.txt",
      );
      expect(readFileSync(artifactPath, "utf8")).toBe("Bare claim needs excerpt.");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects over-limit claim text, invalid claim kinds, and more than 25 items", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      await expect(
        vault.publishBatch(
          access,
          batchInput(vault, fp, [
            {
              key: "long",
              kind: "claim",
              input: {
                claim: { kind: "fact", text: "x".repeat(4_001), evidence: [LIB("long")] },
              },
            },
          ]) as never,
        ),
      ).rejects.toThrow(/Invalid resolved payload/i);

      await expect(
        vault.publishBatch(
          access,
          batchInput(vault, fp, [
            {
              key: "bad",
              kind: "claim",
              input: { claim: { kind: "rumor", text: "x", evidence: [LIB("bad")] } },
            },
          ]) as never,
        ),
      ).rejects.toThrow(/Invalid resolved payload/i);

      const many = Array.from({ length: 26 }, (_, index) => ({
        key: `k${index}`,
        kind: "page",
        input: { type: "person", title: `P${index}`, body: "b" },
      }));
      await expect(vault.publishBatch(access, batchInput(vault, fp, many) as never)).rejects.toThrow(
        /1 to 25/i,
      );
      expect(counts(vault).mutations).toBe(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("isolates source receipts per partition", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      await vault.publishBatch(
        access,
        batchInput(
          vault,
          fp,
          [
            {
              key: "p",
              kind: "page",
              input: {
                type: "person",
                title: "Private source",
                body: "b",
                evidence: sourceEvidence(SOURCE_A.sha256),
              },
            },
          ],
          { source: SOURCE_A },
        ) as never,
      );
      const conversation: VaultStorageAccess = {
        ...access,
        scope: { visibility: "conversation", sessionId: "conv-1" },
      };
      const isolated = await vault.sourceCheck(conversation, SOURCE_A);
      expect(isolated.state).toBe("missing");
      expect(isolated.receipt).toBeNull();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes no artifact when a later item fails planning", async () => {
    const { dir, db, vault, access } = setup();
    try {
      const fp = await fingerprint(vault, access);
      const requestId = rid();
      const input = {
        ...batchInput(vault, fp, [
          {
            key: "excerpt",
            kind: "page",
            input: {
              type: "person",
              title: "Artifact page",
              body: "b",
              source: { text: "artifact text", attribution: "test" },
            },
          },
          {
            key: "loop",
            kind: "relationship",
            input: {
              relationship: {
                type: "loop",
                label: "leads",
                from: "@excerpt",
                to: "@excerpt",
                attribution: "test",
                evidence: [LIB("loop")],
              },
            },
          },
        ]),
        requestId,
      };
      await expect(vault.publishBatch(access, input as never)).rejects.toThrow(
        /different pages/i,
      );
      expect(
        existsSync(path.join(vault.vaultRoot, "private", "artifacts", requestId)),
      ).toBe(false);
      expect(counts(vault)).toEqual({ mutations: 0, sourceReceipts: 0 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("batch tool surface and access control", () => {
  it("declares 36 tools with valid camelCase schemas", () => {
    const sagTools = Object.values(contract.operations)
      .map((op) => op.tool?.name)
      .filter((name): name is string => Boolean(name));
    expect(sagTools).toHaveLength(36);
    expect(contract.operations.publish_batch).toBeDefined();
    expect(contract.operations.source_check).toBeDefined();

    const source = { provider: "drive", key: "doc-1", sha256: "a".repeat(64) };
    expect(Check(contract.operations.source_check.input, source)).toBe(true);
    expect(Check(contract.operations.source_check.input, { ...source, sha256: "xyz" })).toBe(false);

    const batch = {
      requestId: rid(),
      expectedVaultId: "default",
      expectedOntologyFingerprint: "a".repeat(64),
      items: [
        { key: "p", kind: "page", input: { type: "person", title: "A", body: "b" } },
      ],
    };
    expect(Check(contract.operations.publish_batch.input, batch)).toBe(true);
    expect(Check(contract.operations.publish_batch.input, { ...batch, items: [] })).toBe(false);
    expect(
      Check(contract.operations.publish_batch.input, {
        ...batch,
        items: [{ key: "Bad", kind: "page", input: {} }],
      }),
    ).toBe(false);
    expect(
      Check(contract.operations.publish_batch.input, { ...batch, unexpected: true }),
    ).toBe(false);
  });

  it("rejects storeless calls without creating a store", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-batch-svc-"));
    const service = createMemorySagService({
      id: "memory-sag",
      pluginConfig: { operatorRead: true, writesEnabled: true },
      runtime: { stateDir: path.join(dir, "state") },
      lifecycle: { onDispose: () => {} },
      registerTool: () => {},
      registerMemoryCapability: () => {},
      registerLearnContribution: () => {},
      registerService: () => {},
      on: () => {},
    } as never);
    const ctx = {
      source: "tool" as const,
      toolCallId: "tc",
      tool: {
        agentId: "main",
        sessionKey: "priv:main",
        workspaceDir: dir,
        sandboxed: false,
        memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
      },
    };
    try {
      const before = await service.handlers.stores_snapshot({} as never, ctx as never);
      expect(before.stores).toHaveLength(0);

      await expect(
        service.handlers.source_check(
          { provider: "drive", key: "doc", sha256: "a".repeat(64) },
          ctx as never,
        ),
      ).rejects.toThrow(/not initialized/i);
      await expect(
        service.handlers.publish_batch(
          {
            requestId: rid(),
            expectedVaultId: "default",
            expectedOntologyFingerprint: "a".repeat(64),
            items: [{ key: "p", kind: "page", input: {} }],
          } as never,
          ctx as never,
        ),
      ).rejects.toThrow(/not initialized/i);

      const after = await service.handlers.stores_snapshot({} as never, ctx as never);
      expect(after.stores).toHaveLength(0);
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a conversation partition from batch-writing to private records", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-batch-acl-"));
    const service = createMemorySagService({
      id: "memory-sag",
      pluginConfig: { operatorRead: true, writesEnabled: true },
      runtime: { stateDir: path.join(dir, "state") },
      lifecycle: { onDispose: () => {} },
      registerTool: () => {},
      registerMemoryCapability: () => {},
      registerLearnContribution: () => {},
      registerService: () => {},
      on: () => {},
    } as never);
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
    try {
      const page = await service.handlers.save_page(
        { requestId: rid(), type: "person", title: "Private", body: "x" },
        privCtx as never,
      );
      const status = await service.handlers.status({} as never, privCtx as never);
      expect(status.initialized).toBe(true);
      const vaultId = status.vaultId!;
      const fp = status.ontologyFingerprint!;

      await expect(
        service.handlers.publish_batch(
          {
            requestId: rid(),
            expectedVaultId: vaultId,
            expectedOntologyFingerprint: fp,
            items: [
              {
                key: "claim1",
                kind: "claim",
                input: {
                  claim: {
                    kind: "fact",
                    text: "Private claim.",
                    entities: [page.id],
                    evidence: [LIB("private")],
                  },
                },
              },
            ],
          } as never,
          convCtx as never,
        ),
      ).rejects.toThrow(/unavailable|inactive|missing|denied|active page|broken-reference/i);
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
