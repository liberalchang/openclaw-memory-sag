import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureDatabaseSchema,
  openVerifiedDatabase,
  runDeferredTx,
  runImmediateTx,
  tableExists,
} from "../src/host-compat/sqlite.js";
import { truncateUtf16Safe } from "../src/host-compat/text.js";
import {
  installWorkerSdkImportHook,
  resolvePluginWorkerSdkUrls,
  spawnTrackedWorker,
} from "../src/host-compat/worker.js";
import {
  defineFeaturePlugin,
  definePluginEntry,
  getResourceProfile,
} from "../src/host-compat/openclaw-sdk.js";

const origProfile = process.env.OPENCLAW_RESOURCE_PROFILE;

afterEach(() => {
  if (origProfile === undefined) {
    delete process.env.OPENCLAW_RESOURCE_PROFILE;
  } else {
    process.env.OPENCLAW_RESOURCE_PROFILE = origProfile;
  }
});

describe("host-compat sqlite, utf16, worker & sdk primitives", () => {
  it("runs additive schema migrations, rejects newer versions, and rejects symlinked DBs", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-hc-"));
    try {
      const dbPath = path.join(dir, "test.sqlite");
      const db = openVerifiedDatabase(dbPath);
      const journalMode = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
      expect(journalMode.journal_mode.toLowerCase()).toBe("wal");
      const busyTimeout = db.prepare("PRAGMA busy_timeout").get() as { timeout: number };
      expect(busyTimeout.timeout).toBe(5000);

      ensureDatabaseSchema(db, {
        store: "state",
        detect: () => 0,
        steps: [
          {
            version: 1,
            apply: (d) => d.exec("CREATE TABLE items (id TEXT PRIMARY KEY) STRICT"),
          },
        ],
      });
      expect(tableExists(db, "items")).toBe(true);

      runImmediateTx(db, () => {
        db.prepare("INSERT INTO items (id) VALUES (?)").run("row-1");
      });
      expect(() =>
        runDeferredTx(db, () => {
          db.prepare("INSERT INTO items (id) VALUES (?)").run("row-2");
          throw new Error("abort-tx");
        }),
      ).toThrow("abort-tx");
      expect(db.prepare("SELECT COUNT(*) AS cnt FROM items").get()).toEqual({ cnt: 1 });

      db.exec("UPDATE sag_schema SET version = 99 WHERE store = 'state'");
      expect(() =>
        ensureDatabaseSchema(db, {
          store: "state",
          detect: () => 0,
          steps: [{ version: 1, apply: () => {} }],
        }),
      ).toThrow(/newer schema/i);
      db.close();

      const roDb = openVerifiedDatabase(dbPath, { readonly: true });
      expect(tableExists(roDb, "items")).toBe(true);
      roDb.close();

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

  it("supports in-memory databases", () => {
    const mem = openVerifiedDatabase(":memory:");
    ensureDatabaseSchema(mem, {
      store: "mem",
      detect: () => 0,
      steps: [{ version: 1, apply: (d) => d.exec("CREATE TABLE t (k TEXT PRIMARY KEY) STRICT") }],
    });
    expect(tableExists(mem, "t")).toBe(true);
    mem.close();
  });

  it("truncates UTF-16 without splitting surrogate pairs", () => {
    const sample = "AB😀CD";
    expect(truncateUtf16Safe(sample, 3)).toBe("AB");
    expect(truncateUtf16Safe(sample, 4)).toBe("AB😀");
    expect(truncateUtf16Safe(sample, 0)).toBe("");
    expect(truncateUtf16Safe(sample, 20)).toBe("AB😀CD");
  });

  it("blocks escaping worker entry paths and safely resolves SDK fallbacks", () => {
    expect(() => spawnTrackedWorker("../../outside.js", {})).toThrow(/escape|outside|invalid/i);
    const urls = resolvePluginWorkerSdkUrls(import.meta.url);
    expect(typeof urls).toBe("object");
    expect(() => installWorkerSdkImportHook({})).not.toThrow();

    process.env.OPENCLAW_RESOURCE_PROFILE = "lean";
    expect(getResourceProfile()).toBe("lean");
    delete process.env.OPENCLAW_RESOURCE_PROFILE;
    expect(getResourceProfile()).toBe("standard");

    const entry = definePluginEntry({
      id: "memory-sag",
      name: "Memory SAG",
      description: "Test",
      register: () => {},
    });
    expect(entry.id).toBe("memory-sag");
    expect(typeof defineFeaturePlugin).toBe("function");
  });
});
