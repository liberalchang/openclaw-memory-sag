import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { AccessDeniedError } from "../src/access.js";
import {
  assertFinishLessons,
  conversationWindowRequestId,
  planConversations,
  type ConversationCheckpoint,
} from "../src/vault/conversations.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { createMemorySagService } from "../src/service.js";
import { VaultStorage, type VaultStorageAccess } from "../src/vault/storage.js";

const SESSION = "agent:main:conversation-1";

function privateAccess(agentId = "main"): VaultStorageAccess {
  return {
    agentId,
    storeKey: "default",
    scope: { visibility: "private" as const },
    canReadLibrary: true,
    assertCurrent: () => {},
  };
}

function conversationAccess(): VaultStorageAccess {
  return {
    agentId: "main",
    storeKey: "default",
    scope: { visibility: "conversation" as const, sessionId: "session-abc-123" },
    canReadLibrary: false,
    assertCurrent: () => {},
  };
}

type Setup = {
  dir: string;
  db: DatabaseSync;
  vault: VaultStorage;
  cleanup: () => void;
};

function setup(): Setup {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-conv-"));
  const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
  const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
  return {
    dir,
    db,
    vault,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

function setupInTest(): Setup {
  const s = setup();
  cleanups.push(s.cleanup);
  return s;
}

function lesson(text: string, excerpt = `excerpt: ${text}`) {
  return { kind: "fact" as const, text, excerpt };
}

function rowCount(db: DatabaseSync, table: string): number {
  return Number(
    (
      db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number } | undefined
    )?.n ?? 0,
  );
}

function checkpointRow(db: DatabaseSync, sessionKey: string) {
  return db
    .prepare(
      "SELECT binding, session_key, through, listed_at, request_id, receipt_json, updated_at FROM conversation_checkpoints_v1 WHERE session_key = ?",
    )
    .get(sessionKey) as
    | {
        binding: string;
        session_key: string;
        through: number;
        listed_at: number | null;
        request_id: string;
        receipt_json: string;
        updated_at: number;
      }
    | undefined;
}

describe("conversation scribe pure logic", () => {
  it("derives a deterministic UUID request id from the window", () => {
    const first = conversationWindowRequestId("vault-1", "main", SESSION, 1_700_000_000_000);
    const second = conversationWindowRequestId("vault-1", "main", SESSION, 1_700_000_000_000);
    expect(first).toBe(second);
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    expect(conversationWindowRequestId("vault-1", "main", SESSION, 1)).not.toBe(first);
    expect(conversationWindowRequestId("vault-1", "other", SESSION, 1_700_000_000_000)).not.toBe(
      first,
    );
    expect(conversationWindowRequestId("vault-2", "main", SESSION, 1_700_000_000_000)).not.toBe(
      first,
    );
    expect(conversationWindowRequestId("vault-1", "main", "agent:main:other", 1_700_000_000_000)).not.toBe(
      first,
    );
  });

  it("rejects lessons without text, without excerpt, or over the excerpt byte budget", () => {
    expect(() => assertFinishLessons([])).not.toThrow();
    expect(() => assertFinishLessons([lesson("ok")])).not.toThrow();
    expect(() =>
      assertFinishLessons([{ kind: "fact", text: "   ", excerpt: "x" }]),
    ).toThrow(/text/i);
    expect(() =>
      assertFinishLessons([{ kind: "fact", text: "ok", excerpt: "  " }]),
    ).toThrow(/excerpt/i);
    expect(() =>
      assertFinishLessons([{ kind: "fact", text: "ok", excerpt: "a".repeat(50_001) }]),
    ).toThrow(/excerpt/i);
  });

  it("plans pending, covered, and previous cursors from checkpoints", () => {
    const checkpoints: ConversationCheckpoint[] = [
      { sessionKey: "c-listed", through: 500, listedAt: 1_000, updatedAt: 10, requestId: "r-1" },
      { sessionKey: "c-legacy-covered", through: 2_000, updatedAt: 11, requestId: "r-2" },
      { sessionKey: "c-legacy-pending", through: 300, updatedAt: 12, requestId: "r-3" },
    ];
    const plan = planConversations(
      {
        sources: [
          { sessionKey: "c-listed", updatedAt: 1_000 },
          { sessionKey: "c-listed", updatedAt: 2_000 },
          { sessionKey: "c-legacy-covered", updatedAt: 2_000 },
          { sessionKey: "c-legacy-pending", updatedAt: 2_000 },
          { sessionKey: "c-missing", updatedAt: 2_000 },
        ],
      },
      checkpoints,
      "main",
    );
    expect(plan.pending).toEqual(["c-listed", "c-legacy-pending", "c-missing"]);
    expect(plan.previousCursors).toEqual([
      { sessionKey: "c-listed", through: 500 },
      { sessionKey: "c-legacy-pending", through: 300 },
    ]);
    expect(plan.covered).toEqual([
      { sessionKey: "c-listed", through: 500, updatedAt: 1_000, requestId: "r-1" },
      { sessionKey: "c-legacy-covered", through: 2_000, updatedAt: 2_000, requestId: "r-2" },
    ]);
  });

  it("plans every source pending when there is no checkpoint, and returns empty for empty sources", () => {
    expect(planConversations({ sources: [] }, [], "main")).toEqual({
      pending: [],
      covered: [],
    });
    expect(
      planConversations(
        { sources: [{ sessionKey: "a", updatedAt: 5 }, { sessionKey: "b", updatedAt: 6 }] },
        [],
        "main",
      ),
    ).toEqual({ pending: ["a", "b"], covered: [] });
  });

  it("rejects selected sources belonging to another agent", () => {
    expect(() =>
      planConversations(
        { sources: [{ sessionKey: "agent:other:session", updatedAt: 1 }] },
        [],
        "main",
      ),
    ).toThrow(/another agent/i);
    expect(() =>
      planConversations(
        { sources: [{ sessionKey: "agent:main:session", updatedAt: 1 }] },
        [],
        "main",
      ),
    ).not.toThrow();
  });
});

describe("conversation scribe storage", () => {
  it("returns an empty status before any finish and a sorted status afterwards", async () => {
    const { db, vault } = setupInTest();
    const access = privateAccess();
    expect(await vault.scribeStatus(access)).toEqual({ checkpoints: [] });

    const first = await vault.finishConversation(access, {
      sessionKey: "sess-a",
      through: 1_000,
      lessons: [],
    });
    expect(first.ok).toBe(true);
    expect(first.receipt.state).toBe("published");
    expect(first.alreadyPublished).toBeUndefined();

    const second = await vault.finishConversation(access, {
      sessionKey: "sess-b",
      through: 2_000,
      lessons: [],
    });
    expect(second.ok).toBe(true);

    // Force deterministic ordering ties for the sort assertion.
    db.prepare("UPDATE conversation_checkpoints_v1 SET updated_at = 100 WHERE session_key = 'sess-a'").run();
    db.prepare("UPDATE conversation_checkpoints_v1 SET updated_at = 200 WHERE session_key = 'sess-b'").run();
    const status = await vault.scribeStatus(access);
    expect(status.checkpoints.map((c) => c.sessionKey)).toEqual(["sess-b", "sess-a"]);
    expect(status.checkpoints[0]).toMatchObject({
      sessionKey: "sess-b",
      through: 2_000,
      updatedAt: 200,
    });
    expect(status.checkpoints[0]!.requestId).toBe(
      conversationWindowRequestId(vault.vaultId, "main", "sess-b", 2_000),
    );
    // Finish without a listed activity timestamp stores a legacy cursor.
    expect(checkpointRow(db, "sess-b")?.listed_at).toBeNull();
  });

  it("plans against a finished checkpoint, covering newer lists by cursor and advancing none", async () => {
    const { vault } = setupInTest();
    const access = privateAccess();
    // Empty-lessons finish writes only the checkpoint.
    await vault.finishConversation(access, { sessionKey: "sess-c", through: 5_000, lessons: [] });

    const covered = await vault.planConversations(access, {
      sources: [{ sessionKey: "sess-c", updatedAt: 4_000 }],
    });
    expect(covered.pending).toEqual([]);
    expect(covered.covered).toEqual([
      {
        sessionKey: "sess-c",
        through: 5_000,
        updatedAt: 4_000,
        requestId: conversationWindowRequestId(vault.vaultId, "main", "sess-c", 5_000),
      },
    ]);

    const pending = await vault.planConversations(access, {
      sources: [{ sessionKey: "sess-c", updatedAt: 6_000 }],
    });
    expect(pending.pending).toEqual(["sess-c"]);
    expect(pending.previousCursors).toEqual([{ sessionKey: "sess-c", through: 5_000 }]);
    expect(pending.covered).toEqual([]);
  });

  it("publishes lessons and the checkpoint together, and suppresses duplicate lessons", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();

    const first = await vault.finishConversation(access, {
      sessionKey: "sess-1",
      through: 1_000,
      lessons: [lesson("The robot uses a 50ms emergency stop", "Spec: emergency stop is 50ms.")],
    });
    expect(first.ok).toBe(true);
    expect(first.receipt.state).toBe("published");
    expect(checkpointRow(db, "sess-1")?.through).toBe(1_000);

    const records = await vault.records(access, {});
    expect(records.records).toHaveLength(1);
    expect(records.records[0]!.metadata.evidence?.[0]?.path).toMatch(
      /^artifacts\/[0-9a-f-]{36}\/lesson-0\.txt$/u,
    );

    // A later window repeating the same claim publishes no new record but advances the checkpoint.
    const second = await vault.finishConversation(access, {
      sessionKey: "sess-1",
      through: 2_000,
      lessons: [lesson("The robot uses a 50ms emergency stop", "Spec: emergency stop is 50ms.")],
    });
    expect(second.ok).toBe(true);
    expect(second.receipt.state).toBe("published");
    expect((await vault.records(access, {})).records).toHaveLength(1);
    expect(checkpointRow(db, "sess-1")?.through).toBe(2_000);
    expect(checkpointRow(db, "sess-1")?.request_id).toBe(
      conversationWindowRequestId(vault.vaultId, "main", "sess-1", 2_000),
    );
  });

  it("replays a finished empty window with alreadyPublished and zero writes", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    const input = { sessionKey: "sess-replay", through: 3_000, lessons: [] };
    const first = await vault.finishConversation(access, input);
    const mutationsBefore = rowCount(db, "mutations");
    const checkpointBefore = checkpointRow(db, "sess-replay");

    const second = await vault.finishConversation(access, input);
    expect(second.alreadyPublished).toBe(true);
    expect(second.receipt.requestId).toBe(first.receipt.requestId);
    expect(rowCount(db, "mutations")).toBe(mutationsBefore);
    expect(checkpointRow(db, "sess-replay")).toEqual(checkpointBefore);
  });

  it("replays a finished lessons window with alreadyPublished and no new records", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    const input = {
      sessionKey: "sess-replay-lessons",
      through: 4_000,
      lessons: [lesson("Battery chemistry is LFP", "Manual: LFP battery.")],
    };
    const first = await vault.finishConversation(access, input);
    const recordsAfterFirst = (await vault.records(access, {})).records.length;
    const mutationsBefore = rowCount(db, "mutations");

    const second = await vault.finishConversation(access, input);
    expect(second.alreadyPublished).toBe(true);
    expect(second.receipt.requestId).toBe(first.receipt.requestId);
    expect((await vault.records(access, {})).records).toHaveLength(recordsAfterFirst);
    expect(rowCount(db, "mutations")).toBe(mutationsBefore);
  });

  it("rejects the same window with a different payload", async () => {
    const { vault } = setupInTest();
    const access = privateAccess();
    await vault.finishConversation(access, {
      sessionKey: "sess-payload",
      through: 5_000,
      lessons: [lesson("First claim", "First excerpt")],
    });
    await expect(
      vault.finishConversation(access, {
        sessionKey: "sess-payload",
        through: 5_000,
        lessons: [lesson("Different claim", "Different excerpt")],
      }),
    ).rejects.toThrow(/different payload/i);

    // Empty and non-empty windows share the same deterministic request id.
    await vault.finishConversation(access, { sessionKey: "sess-empty", through: 6_000, lessons: [] });
    await expect(
      vault.finishConversation(access, {
        sessionKey: "sess-empty",
        through: 6_000,
        lessons: [lesson("Late claim", "Late excerpt")],
      }),
    ).rejects.toThrow(/different payload/i);
  });

  it("writes nothing when any lesson is invalid", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    await expect(
      vault.finishConversation(access, {
        sessionKey: "sess-atomic",
        through: 1_000,
        lessons: [lesson("valid", "valid excerpt"), { kind: "fact", text: "ok", excerpt: "   " }],
      }),
    ).rejects.toThrow(/excerpt/i);
    expect(rowCount(db, "mutations")).toBe(0);
    expect(rowCount(db, "conversation_checkpoints_v1")).toBe(0);
    expect((await vault.records(access, {})).records).toHaveLength(0);
  });

  it("writes nothing when a lesson references an inactive page during planning", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    await expect(
      vault.finishConversation(access, {
        sessionKey: "sess-bad-entity",
        through: 1_000,
        lessons: [
          {
            kind: "fact",
            text: "References a missing page",
            excerpt: "excerpt",
            entities: ["missing-page"],
          },
        ],
      }),
    ).rejects.toThrow(/not an active page/i);
    expect(rowCount(db, "mutations")).toBe(0);
    expect(rowCount(db, "conversation_checkpoints_v1")).toBe(0);
    expect((await vault.records(access, {})).records).toHaveLength(0);
  });

  it("replays an older published window after a newer window advanced the checkpoint", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    const older = {
      sessionKey: "sess-stale",
      through: 1_000,
      lessons: [lesson("Older claim", "Older excerpt")],
    };
    const first = await vault.finishConversation(access, older);
    await vault.finishConversation(access, {
      sessionKey: "sess-stale",
      through: 2_000,
      lessons: [lesson("Newer claim", "Newer excerpt")],
    });
    const mutationsBefore = rowCount(db, "mutations");

    const stale = await vault.finishConversation(access, older);
    expect(stale.alreadyPublished).toBe(true);
    expect(stale.receipt.requestId).toBe(first.receipt.requestId);
    expect(rowCount(db, "mutations")).toBe(mutationsBefore);
    expect(checkpointRow(db, "sess-stale")?.through).toBe(2_000);

    await expect(
      vault.finishConversation(access, {
        sessionKey: "sess-stale",
        through: 1_000,
        lessons: [lesson("Tampered older claim", "Tampered excerpt")],
      }),
    ).rejects.toThrow(/different payload/i);
  });

  it("records an optional listedAt and plans exact listing coverage", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    await vault.finishConversation(access, {
      sessionKey: "sess-listed",
      through: 5_000,
      listedAt: 9_000,
      lessons: [],
    });
    expect(checkpointRow(db, "sess-listed")?.listed_at).toBe(9_000);

    const covered = await vault.planConversations(access, {
      sources: [{ sessionKey: "sess-listed", updatedAt: 9_000 }],
    });
    expect(covered.covered).toEqual([
      {
        sessionKey: "sess-listed",
        through: 5_000,
        updatedAt: 9_000,
        requestId: conversationWindowRequestId(vault.vaultId, "main", "sess-listed", 5_000),
      },
    ]);

    const pending = await vault.planConversations(access, {
      sources: [{ sessionKey: "sess-listed", updatedAt: 9_500 }],
    });
    expect(pending.pending).toEqual(["sess-listed"]);
    expect(pending.previousCursors).toEqual([{ sessionKey: "sess-listed", through: 5_000 }]);
  });

  it("refreshes listedAt for a published window with zero new records or mutations", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    const base = {
      sessionKey: "sess-list-refresh",
      through: 1_000,
      lessons: [lesson("Refreshable claim", "Refreshable excerpt")],
    };
    const first = await vault.finishConversation(access, { ...base, listedAt: 5_000 });
    expect(first.alreadyPublished).toBeUndefined();

    const pending = await vault.planConversations(access, {
      sources: [{ sessionKey: "sess-list-refresh", updatedAt: 6_000 }],
    });
    expect(pending.pending).toEqual(["sess-list-refresh"]);

    const recordsBefore = (await vault.records(access, {})).records.length;
    const mutationsBefore = rowCount(db, "mutations");

    const refreshed = await vault.finishConversation(access, { ...base, listedAt: 6_000 });
    expect(refreshed.alreadyPublished).toBe(true);
    expect(refreshed.receipt.requestId).toBe(first.receipt.requestId);
    expect(rowCount(db, "mutations")).toBe(mutationsBefore);
    expect((await vault.records(access, {})).records).toHaveLength(recordsBefore);
    expect(checkpointRow(db, "sess-list-refresh")?.through).toBe(1_000);
    expect(checkpointRow(db, "sess-list-refresh")?.listed_at).toBe(6_000);

    const covered = await vault.planConversations(access, {
      sources: [{ sessionKey: "sess-list-refresh", updatedAt: 6_000 }],
    });
    expect(covered.pending).toEqual([]);
    expect(covered.covered).toHaveLength(1);

    // The stored payload intent survives repeated listing refreshes.
    const again = await vault.finishConversation(access, { ...base, listedAt: 7_000 });
    expect(again.alreadyPublished).toBe(true);
    expect(checkpointRow(db, "sess-list-refresh")?.listed_at).toBe(7_000);
    expect(rowCount(db, "mutations")).toBe(mutationsBefore);
  });

  it("still rejects a non-listedAt change on a published window", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    await vault.finishConversation(access, {
      sessionKey: "sess-list-reject",
      through: 1_000,
      listedAt: 5_000,
      lessons: [lesson("Original claim", "Original excerpt")],
    });
    const mutationsBefore = rowCount(db, "mutations");
    await expect(
      vault.finishConversation(access, {
        sessionKey: "sess-list-reject",
        through: 1_000,
        listedAt: 6_000,
        lessons: [lesson("Changed claim", "Changed excerpt")],
      }),
    ).rejects.toThrow(/different payload/i);
    expect(rowCount(db, "mutations")).toBe(mutationsBefore);
    expect(checkpointRow(db, "sess-list-reject")?.listed_at).toBe(5_000);
  });

  it("keeps checkpoints monotonic across refreshed and newer windows", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    const older = {
      sessionKey: "sess-monotonic",
      through: 1_000,
      listedAt: 5_000,
      lessons: [lesson("Monotonic older", "Older excerpt")],
    };
    await vault.finishConversation(access, older);
    await vault.finishConversation(access, { ...older, listedAt: 6_000 });
    await vault.finishConversation(access, {
      sessionKey: "sess-monotonic",
      through: 2_000,
      listedAt: 9_000,
      lessons: [lesson("Monotonic newer", "Newer excerpt")],
    });
    expect(checkpointRow(db, "sess-monotonic")?.through).toBe(2_000);
    expect(checkpointRow(db, "sess-monotonic")?.listed_at).toBe(9_000);

    // A stale replay of the refreshed older window leaves the newer cursor intact.
    const stale = await vault.finishConversation(access, { ...older, listedAt: 6_000 });
    expect(stale.alreadyPublished).toBe(true);
    expect(checkpointRow(db, "sess-monotonic")?.through).toBe(2_000);
    expect(checkpointRow(db, "sess-monotonic")?.listed_at).toBe(9_000);
  });

  it("isolates checkpoints by vault binding in one database", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-conv-bind-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    cleanups.push(() => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const access = privateAccess();
    const vaultA = new VaultStorage({
      vaultRoot: path.join(dir, "vault-a"),
      db,
      vaultId: "vault-a",
    });
    const vaultB = new VaultStorage({
      vaultRoot: path.join(dir, "vault-b"),
      db,
      vaultId: "vault-b",
    });

    await vaultA.finishConversation(access, { sessionKey: "shared", through: 1_000, lessons: [] });
    await vaultB.finishConversation(access, { sessionKey: "shared", through: 1_000, lessons: [] });

    const statusA = await vaultA.scribeStatus(access);
    const statusB = await vaultB.scribeStatus(access);
    expect(statusA.checkpoints).toHaveLength(1);
    expect(statusB.checkpoints).toHaveLength(1);
    expect(statusA.checkpoints[0]!.requestId).not.toBe(statusB.checkpoints[0]!.requestId);

    const bindings = (
      db
        .prepare("SELECT binding FROM conversation_checkpoints_v1 ORDER BY binding")
        .all() as Array<{ binding: string }>
    ).map((row) => row.binding);
    expect(bindings).toEqual(["vault-a:private", "vault-b:private"]);

    expect(
      await vaultA.planConversations(access, {
        sources: [{ sessionKey: "other-only", updatedAt: 1 }],
      }),
    ).toEqual({ pending: ["other-only"], covered: [] });
  });

  it("rejects other-agent session keys and non-private scopes", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    await expect(
      vault.finishConversation(access, {
        sessionKey: "agent:other:secret",
        through: 1,
        lessons: [],
      }),
    ).rejects.toThrow(/another agent/i);
    await expect(
      vault.planConversations(access, {
        sources: [{ sessionKey: "agent:other:secret", updatedAt: 1 }],
      }),
    ).rejects.toThrow(/another agent/i);
    await expect(
      vault.finishConversation(conversationAccess(), { sessionKey: SESSION, through: 1, lessons: [] }),
    ).rejects.toThrow(/private/i);
    await expect(
      vault.planConversations(conversationAccess(), {
        sources: [{ sessionKey: SESSION, updatedAt: 1 }],
      }),
    ).rejects.toThrow(/private/i);
    await expect(vault.scribeStatus(conversationAccess())).rejects.toThrow(/private/i);
    expect(rowCount(db, "conversation_checkpoints_v1")).toBe(0);
  });

  it("converges concurrent identical empty windows to one publication", async () => {
    const { vault, db } = setupInTest();
    const access = privateAccess();
    const input = { sessionKey: "sess-race", through: 9_000, lessons: [] };
    const results = await Promise.all([
      vault.finishConversation(access, input),
      vault.finishConversation(access, input),
    ]);
    expect(results.filter((r) => r.alreadyPublished === true)).toHaveLength(1);
    expect(rowCount(db, "mutations")).toBe(1);
    expect(rowCount(db, "conversation_checkpoints_v1")).toBe(1);
    expect(results[0]!.receipt.requestId).toBe(results[1]!.receipt.requestId);
  });
});

describe("conversation scribe service boundary", () => {
  function makeService(stateDir: string, pluginConfig: Record<string, unknown> = {}) {
    return createMemorySagService({
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
        ...pluginConfig,
      },
      runtime: { stateDir },
    } as never);
  }

  function privateToolContext() {
    return {
      source: "tool" as const,
      toolCallId: "tc-conv-private",
      tool: {
        agentId: "main",
        sessionKey: "priv:main",
        sandboxed: false,
        memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
      },
    };
  }

  function conversationToolContext() {
    return {
      source: "tool" as const,
      toolCallId: "tc-conv-conversation",
      tool: {
        agentId: "main",
        sessionKey: "tg:group:conv",
        sandboxed: false,
        memoryAudience: { kind: "conversation", sessionId: "conv-1", sessionKey: "tg:group:conv" },
      },
    };
  }

  it("keeps storeless status and plan read-only and rejects conversation scope", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-conv-svc-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const service = makeService(dir);

    expect(await service.handlers.scribe_status({}, privateToolContext())).toEqual({
      checkpoints: [],
    });
    expect(
      await service.handlers.scribe_plan_conversations(
        { sources: [{ sessionKey: "agent:main:sess", updatedAt: 1 }] },
        privateToolContext(),
      ),
    ).toEqual({ pending: ["agent:main:sess"], covered: [] });
    // Storeless finish requires an existing Vault and never provisions one.
    await expect(
      service.handlers.scribe_finish_conversation(
        { sessionKey: "agent:main:sess", through: 1, lessons: [] },
        privateToolContext(),
      ),
    ).rejects.toThrow(/not initialized/i);
    // Neither read created a Store.
    const snap = await service.handlers.stores_snapshot({}, privateToolContext() as never);
    expect(snap.stores).toHaveLength(0);

    await expect(
      service.handlers.scribe_status({}, conversationToolContext()),
    ).rejects.toThrow(AccessDeniedError);
    await expect(
      service.handlers.scribe_plan_conversations(
        { sources: [{ sessionKey: "agent:main:sess", updatedAt: 1 }] },
        conversationToolContext(),
      ),
    ).rejects.toThrow(AccessDeniedError);
    await expect(
      service.handlers.scribe_finish_conversation(
        { sessionKey: "agent:main:sess", through: 1, lessons: [] },
        conversationToolContext(),
      ),
    ).rejects.toThrow(AccessDeniedError);
  });

  it("rejects writes-disabled finish at the service layer and provisions no store", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-conv-noswrite-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const service = makeService(dir, { writesEnabled: false });
    try {
      await expect(
        service.handlers.scribe_finish_conversation(
          { sessionKey: "agent:main:sess", through: 1, lessons: [] },
          privateToolContext(),
        ),
      ).rejects.toThrow(AccessDeniedError);
      const snap = await service.handlers.stores_snapshot({}, privateToolContext() as never);
      expect(snap.stores).toHaveLength(0);
    } finally {
      await service.dispose();
    }
  });

  it("serializes concurrent non-empty windows and keeps the newest checkpoint", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-conv-svc-race-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const service = makeService(dir);
    const ctx = privateToolContext();
    try {
      await service.handlers.save_page(
        { requestId: "req-conv-race-seed", type: "note", title: "Race seed", body: "seed" },
        ctx,
      );
      const [older, newer] = await Promise.all([
        service.handlers.scribe_finish_conversation(
          {
            sessionKey: "agent:main:race",
            through: 1_000,
            lessons: [lesson("Race older", "Older excerpt")],
          },
          ctx,
        ),
        service.handlers.scribe_finish_conversation(
          {
            sessionKey: "agent:main:race",
            through: 2_000,
            lessons: [lesson("Race newer", "Newer excerpt")],
          },
          ctx,
        ),
      ]);
      expect(older.ok).toBe(true);
      expect(newer.ok).toBe(true);
      const status = await service.handlers.scribe_status({}, ctx);
      const checkpoint = status.checkpoints.find((c) => c.sessionKey === "agent:main:race");
      expect(checkpoint?.through).toBe(2_000);
      const records = await service.handlers.records({ limit: 100 }, ctx);
      expect(records.total).toBe(3);
    } finally {
      await service.dispose();
    }
  });

  it("finishes a window through the service after a Store exists", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-conv-svc2-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const service = makeService(dir);
    const ctx = privateToolContext();
    try {
      await service.handlers.save_page(
        { requestId: "req-conv-seed-page-1", type: "note", title: "Seed", body: "seed" },
        ctx,
      );
      const finished = await service.handlers.scribe_finish_conversation(
        {
          sessionKey: "agent:main:sess",
          through: 1_000,
          lessons: [lesson("Service lesson", "Service excerpt")],
        },
        ctx,
      );
      expect(finished.ok).toBe(true);
      expect(finished.receipt.state).toBe("published");

      const status = await service.handlers.scribe_status({}, ctx);
      expect(status.checkpoints.map((c) => c.sessionKey)).toEqual(["agent:main:sess"]);

      const replay = await service.handlers.scribe_finish_conversation(
        {
          sessionKey: "agent:main:sess",
          through: 1_000,
          lessons: [lesson("Service lesson", "Service excerpt")],
        },
        ctx,
      );
      expect(replay.alreadyPublished).toBe(true);
    } finally {
      await service.dispose();
    }
  });
});
