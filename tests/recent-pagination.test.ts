import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Check } from "typebox/value";
import { contract } from "../src/contract.js";
import { locationParams, readLocation } from "../src/control-ui/location.js";
import {
  compareRecentKeys,
  decodeRecentCursor,
  encodeRecentCursor,
  mergeSortedRecent,
} from "../src/recent/cursor.js";
import { createMemorySagService, type MemorySagService } from "../src/service.js";
import { StorageClient } from "../src/storage/client.js";
import { expectHostBoundedOutput } from "./helpers/host-json-bound.js";
import { buildSyntheticLibraryRows, seedLibraryDb } from "./helpers/synthetic-scale.js";

type Ctx = Parameters<MemorySagService["handlers"]["status"]>[1];

const BASE_MS = Date.parse("2026-12-05T12:00:00Z");
const PARTITION = "private";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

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

function toolContext(workspaceDir: string): Ctx {
  return {
    source: "tool",
    toolCallId: randomUUID(),
    tool: {
      agentId: "main",
      sessionKey: "priv:main",
      workspaceDir,
      sandboxed: false,
      memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
    },
  } as Ctx;
}

const adminContext: Ctx = {
  source: "session-action",
  action: { client: { scopes: ["operator.admin"] } },
} as Ctx;

async function call(service: MemorySagService, op: string, input: unknown, context: Ctx) {
  const handler = (
    service.handlers as unknown as Record<string, (i: unknown, c: Ctx) => Promise<unknown>>
  )[op];
  if (!handler) {
    throw new Error(`missing handler for ${op}`);
  }
  return handler(input, context) as Promise<any>;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function writeArtifact(vaultPartitionDir: string): string {
  const artifactsDir = path.join(vaultPartitionDir, "artifacts");
  mkdirSync(artifactsDir, { recursive: true });
  const content = "synthetic evidence source\n";
  writeFileSync(path.join(artifactsDir, "source.md"), content, "utf8");
  return createHash("sha256").update(content).digest("hex");
}

function writeClaim(
  vaultPartitionDir: string,
  id: string,
  updatedMs: number,
  artifactSha: string,
  options: { evidenceCount?: number; title?: string } = {},
): void {
  const claimsDir = path.join(vaultPartitionDir, "claims");
  mkdirSync(claimsDir, { recursive: true });
  const title = options.title ?? `Claim ${id}`;
  const lines = [
    "---",
    "format: memory-sag-record-v1",
    `id: ${id}`,
    "revision: 1",
    "kind: claim",
    `title: "${title}"`,
    "scope:",
    "  visibility: private",
    `recorded_at: "${iso(updatedMs)}"`,
    `updated_at: "${iso(updatedMs)}"`,
    "lifecycle: active",
    "type: fact",
    "claim_kind: fact",
    "assertion_origin: agent_inference",
    "attribution: synthetic",
  ];
  const evidenceCount = Math.max(1, options.evidenceCount ?? 0);
  lines.push("evidence:");
  for (let k = 0; k < evidenceCount; k += 1) {
    lines.push("  - path: artifacts/source.md");
    lines.push(`    sha256: ${artifactSha}`);
    lines.push(`    quote: "${"证".repeat(500)}#${k}"`);
  }
  lines.push("---", `body ${id} sharedtopic`, "");
  writeFileSync(path.join(claimsDir, `${id}.md`), lines.join("\n"), "utf8");
}

type Setup = {
  stateDir: string;
  vaultDir: string;
  vaultId: string;
  service: MemorySagService;
  tool: Ctx;
};

async function setupService(
  libraryCount: number,
  libraryRows?: ReturnType<typeof buildSyntheticLibraryRows>,
): Promise<Setup> {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-recent-"));
  const stateDir = path.join(dir, "state");
  const workspaceDir = path.join(dir, "workspace");
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });
  const libraryDir = path.join(stateDir, "memory-sag", "library");
  mkdirSync(libraryDir, { recursive: true });
  seedLibraryDb(
    path.join(libraryDir, "library.sqlite"),
    libraryRows ?? buildSyntheticLibraryRows(libraryCount),
  );

  const service = makeService(stateDir);
  cleanups.push(async () => {
    await service.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const tool = toolContext(workspaceDir);
  await call(
    service,
    "save_page",
    { requestId: randomUUID(), type: "concept", title: "Bootstrap", body: "bootstrap" },
    tool,
  );
  const status = await call(service, "status", {}, adminContext);
  const vaultId = status.vaultId as string;
  const vaultDir = path.join(stateDir, "memory-sag", "stores", vaultId, "vault");
  // Remove the bootstrap page so exact totals reflect only the synthetic claims.
  const initial = await call(service, "records", { limit: 200, offset: 0 }, tool);
  for (const record of initial.records as Array<{ title: string; path: string }>) {
    if (record.title === "Bootstrap") {
      unlinkSync(path.join(vaultDir, PARTITION, record.path));
    }
  }
  return { stateDir, vaultDir, vaultId, service, tool };
}

describe("recent cursor codec and ordering", () => {
  it("orders at DESC, id ASC, sourceKind ASC without localeCompare", () => {
    expect(
      compareRecentKeys(
        { at: "2026-12-05T12:00:02.000Z", id: "a", sourceKind: "vault" },
        { at: "2026-12-05T12:00:01.000Z", id: "z", sourceKind: "vault" },
      ),
    ).toBe(-1);
    expect(
      compareRecentKeys(
        { at: "2026-12-05T12:00:01.000Z", id: "a", sourceKind: "vault" },
        { at: "2026-12-05T12:00:01.000Z", id: "b", sourceKind: "vault" },
      ),
    ).toBe(-1);
    expect(
      compareRecentKeys(
        { at: "2026-12-05T12:00:01.000Z", id: "same", sourceKind: "library" },
        { at: "2026-12-05T12:00:01.000Z", id: "same", sourceKind: "vault" },
      ),
    ).toBe(-1);
  });

  it("round-trips a keyset cursor, accepts legacy offsets, and rejects corruption", () => {
    const payload = {
      v: 1 as const,
      at: "2026-12-05T12:00:00.000Z",
      sourceKind: "library" as const,
      id: "lib-000123",
      offset: 200,
    };
    const encoded = encodeRecentCursor(payload);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeRecentCursor(encoded)).toEqual({ kind: "keyset", cursor: payload });

    expect(decodeRecentCursor(undefined)).toEqual({ kind: "none" });
    expect(decodeRecentCursor("   ")).toEqual({ kind: "none" });
    expect(decodeRecentCursor("50")).toEqual({ kind: "legacy-offset", offset: 50 });

    expect(() => decodeRecentCursor("not a cursor!")).toThrow("Invalid recent cursor.");
    expect(() =>
      decodeRecentCursor(Buffer.from("not json", "utf8").toString("base64url")),
    ).toThrow("Invalid recent cursor.");
    expect(() =>
      decodeRecentCursor(
        Buffer.from(JSON.stringify({ v: 2, at: "x", sourceKind: "vault", id: "a" })).toString(
          "base64url",
        ),
      ),
    ).toThrow("Invalid recent cursor.");
    expect(() =>
      decodeRecentCursor(
        Buffer.from(JSON.stringify({ v: 1, at: "x", sourceKind: "vault", id: "" })).toString(
          "base64url",
        ),
      ),
    ).toThrow("Invalid recent cursor.");
  });

  it("merges two sorted sources with a stable tie-break", () => {
    const vault = [
      { at: "2026-12-05T12:00:02.000Z", id: "rec-b", sourceKind: "vault" as const },
      { at: "2026-12-05T12:00:00.000Z", id: "rec-a", sourceKind: "vault" as const },
    ];
    const library = [
      { at: "2026-12-05T12:00:02.000Z", id: "lib-a", sourceKind: "library" as const },
      { at: "2026-12-05T12:00:01.000Z", id: "lib-b", sourceKind: "library" as const },
    ];
    expect(mergeSortedRecent(vault, library, 10).map((x) => x.id)).toEqual([
      "lib-a",
      "rec-b",
      "lib-b",
      "rec-a",
    ]);
    expect(mergeSortedRecent(vault, library, 2)).toHaveLength(2);
  });
});

describe("recent dual-source keyset pagination (250 vault + 250 library)", () => {
  it(
    "walks the full timeline, matches offset jumps, and batch-fetches page anchors",
    async () => {
      const setup = await setupService(250);
      const { service, vaultDir } = setup;
      const vaultPartitionDir = path.join(vaultDir, PARTITION);
      const artifactSha = writeArtifact(vaultPartitionDir);
      const expected: string[] = [];
      for (let i = 0; i < 250; i += 1) {
        const id = `rec-${String(i).padStart(6, "0")}`;
        writeClaim(vaultPartitionDir, id, BASE_MS - i * 60_000, artifactSha);
        expected.push(`library:lib-${String(i).padStart(6, "0")}`);
        expected.push(`vault:${id}`);
      }

      const anchorCalls: Array<{ recordIds?: readonly string[] } | undefined> = [];
      const spy = vi
        .spyOn(StorageClient.prototype, "listEvidenceAnchors")
        .mockImplementation(async function (this: StorageClient, access, opts) {
          anchorCalls.push(opts);
          return [];
        });

      const seen: string[] = [];
      let cursor: string | undefined;
      let offset = 0;
      let first = true;
      for (let guard = 0; guard < 40; guard += 1) {
        const res = await call(
          service,
          "recent",
          {
            limit: 51,
            offset: first ? 0 : offset,
            ...(cursor ? { cursor } : {}),
          },
          adminContext,
        );
        expect(Check(contract.operations.recent.output, res)).toBe(true);
        expectHostBoundedOutput(`recent-page-${guard}`, res, { strictNoUndefinedKeys: true });
        expect(res.total).toBe(500);
        for (const item of res.items) {
          seen.push(`${item.sourceKind}:${item.id}`);
        }
        if (res.nextCursor === null) {
          expect(res.nextOffset).toBeNull();
          break;
        }
        cursor = res.nextCursor;
        offset = res.nextOffset;
        first = false;
      }

      expect(seen).toEqual(expected);
      expect(new Set(seen).size).toBe(500);
      expect(seen.at(-1)).toBe("vault:rec-000249");

      // Every page anchor lookup is batched to the Vault records on that page only.
      expect(anchorCalls.length).toBeGreaterThan(0);
      for (const opts of anchorCalls) {
        expect(opts).toBeDefined();
        expect(Array.isArray(opts!.recordIds)).toBe(true);
        expect(opts!.recordIds!.length).toBeGreaterThan(0);
        expect(opts!.recordIds!.length).toBeLessThanOrEqual(51);
      }
      spy.mockRestore();

      // Pure-offset path (no cursor) matches the keyset sequence slice-for-slice.
      for (const pageOffset of [0, 1, 7, 250, 499]) {
        const res = await call(service, "recent", { limit: 50, offset: pageOffset }, adminContext);
        const ids = res.items.map((item: any) => `${item.sourceKind}:${item.id}`);
        expect(ids).toEqual(expected.slice(pageOffset, pageOffset + 50));
        expect(res.total).toBe(500);
      }

      // Legacy numeric cursors remain equivalent to the offset form.
      const legacy = await call(service, "recent", { limit: 20, cursor: "250" }, adminContext);
      expect(legacy.items.map((item: any) => `${item.sourceKind}:${item.id}`)).toEqual(
        expected.slice(250, 270),
      );
    },
    120_000,
  );
});

describe("recent budget-shrunk page cursor continuity", () => {
  it(
    "resumes from the last admitted row without skipping budget-trimmed records",
    async () => {
      const total = 200;
      // Poison rows: enormous (but legal) paths make the full page exceed the 220 KiB budget.
      const poisonRows = Array.from({ length: total }, (_, i) => ({
        fileId: `lib-${String(i).padStart(6, "0")}`,
        relPath: `m/${"x".repeat(1400)}/${String(i).padStart(6, "0")}.pdf`,
        filename: `${"f".repeat(190)}.pdf`,
        mediaType: "application/pdf",
        recentAt: iso(BASE_MS - i * 60_000),
      }));
      const setup = await setupService(total, poisonRows);
      const { service } = setup;

      const first = await call(service, "recent", { limit: 200, offset: 0 }, adminContext);
      expect(first.items.length).toBeLessThan(total);
      expect(first.items.length).toBeGreaterThan(0);
      expect(first.nextCursor).not.toBeNull();
      expect(first.nextOffset).toBe(first.items.length);
      const firstCursor = decodeRecentCursor(first.nextCursor!);
      expect(firstCursor.kind).toBe("keyset");
      if (firstCursor.kind === "keyset") {
        const last = first.items.at(-1)!;
        expect(firstCursor.cursor.at).toBe(last.at);
        expect(firstCursor.cursor.id).toBe(last.id);
        expect(firstCursor.cursor.offset).toBe(first.nextOffset);
      }
      expectHostBoundedOutput("recent-shrunk", first, { strictNoUndefinedKeys: true });
      expect(Check(contract.operations.recent.output, first)).toBe(true);

      const seen: string[] = first.items.map((item: any) => item.id);
      let cursor: string = first.nextCursor!;
      let offset: number = first.nextOffset!;
      for (let guard = 0; guard < 40; guard += 1) {
        const res = await call(
          service,
          "recent",
          { limit: 200, offset, cursor },
          adminContext,
        );
        for (const item of res.items) {
          seen.push(item.id);
        }
        if (res.nextCursor === null) {
          break;
        }
        cursor = res.nextCursor;
        offset = res.nextOffset;
      }

      expect(seen.length).toBe(total);
      expect(new Set(seen).size).toBe(total);
      expect(seen.at(-1)).toBe(`lib-${String(total - 1).padStart(6, "0")}`);
    },
    120_000,
  );
});

describe("recent location cursor round-trip", () => {
  it("preserves a 200+ character base64url cursor through the URL", () => {
    const payload = {
      v: 2,
      at: "2026-12-05T12:00:00.000Z",
      sourceKind: "library",
      id: "lib-000123",
      padding: "x".repeat(200),
    };
    const cursor = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    expect(cursor.length).toBeGreaterThan(200);
    const loc = readLocation({ "p.cursor": cursor });
    expect(loc.cursor).toBe(cursor);
    expect(locationParams(loc)["p.cursor"]).toBe(cursor);
  });
});
