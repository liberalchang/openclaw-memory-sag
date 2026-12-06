import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { resolveFeaturePrincipal } from "../src/access.js";
import { relocateAnchor } from "../src/evidence/anchor.js";
import {
  ensureDatabaseSchema,
  openVerifiedDatabase,
  tableExists,
  tableHasColumn,
} from "../src/host-compat/sqlite.js";
import { LibraryClient } from "../src/library/client.js";
import { LIBRARY_SCHEMA, ensureLibrarySchema } from "../src/library/schema.js";
import { LibraryStorage } from "../src/library/storage.js";
import { StorageClient } from "../src/storage/client.js";
import { StorageHost } from "../src/storage/host.js";
import { LiveState } from "../src/storage/live-state.js";
import { ensureStateSchema, vaultFtsTableNames } from "../src/storage/state-schema.js";
import { AUTHORITY_REVOKED } from "../src/stores/protocol.js";

function createV1StateDb(stateDbPath: string): void {
  const preDb = openVerifiedDatabase(stateDbPath);
  preDb.exec(`
    CREATE TABLE identities (agent_key TEXT PRIMARY KEY, manifest TEXT NOT NULL) STRICT;
    CREATE TABLE mutations (scope TEXT NOT NULL, request TEXT NOT NULL, intent TEXT NOT NULL, state TEXT NOT NULL, plan TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY (scope, request)) STRICT;
    CREATE TABLE history (sequence INTEGER PRIMARY KEY, scope TEXT NOT NULL, id TEXT NOT NULL, provenance TEXT NOT NULL, at TEXT NOT NULL, path TEXT NOT NULL, revision INTEGER NOT NULL, hash TEXT NOT NULL, raw TEXT NOT NULL, agent_id TEXT) STRICT;
    CREATE TABLE observations (scope TEXT NOT NULL, id TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, revision INTEGER NOT NULL, raw TEXT NOT NULL, PRIMARY KEY (scope, id)) STRICT;
    CREATE TABLE git_jobs (sequence INTEGER PRIMARY KEY, scope TEXT NOT NULL, token TEXT NOT NULL UNIQUE, batch TEXT NOT NULL, state TEXT NOT NULL, commit_id TEXT, message TEXT NOT NULL) STRICT;
    CREATE TABLE git_files (scope TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (scope, path)) STRICT;
    CREATE TABLE attachment_uploads (scope TEXT NOT NULL, request TEXT NOT NULL, metadata TEXT NOT NULL, received INTEGER NOT NULL, receipt TEXT, PRIMARY KEY (scope, request)) STRICT;
    CREATE TABLE attachment_chunks (scope TEXT NOT NULL, request TEXT NOT NULL, offset INTEGER NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, final INTEGER NOT NULL, data BLOB, PRIMARY KEY (scope, request, offset)) STRICT;
    CREATE TABLE lifecycle_guards (binding TEXT NOT NULL, id TEXT NOT NULL, lifecycle TEXT NOT NULL, metadata TEXT NOT NULL, PRIMARY KEY (binding, id)) STRICT;
    CREATE TABLE withdrawals (binding TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (binding, id)) STRICT;
    CREATE TABLE sag_schema (store TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT;
    INSERT INTO sag_schema (store, version) VALUES ('state', 1);
  `);
  ensureStateSchema(preDb);
  expect(tableExists(preDb, "chunks")).toBe(true);
  expect(tableExists(preDb, "evidence_anchors")).toBe(true);
  expect(tableExists(preDb, "session_activity")).toBe(true);
  expect(tableExists(preDb, "metadata")).toBe(true);
  preDb.close();
}

describe("Shared Library pool, mount scanning, and Contentless FTS5", () => {
  it("supports 48KiB chunked upload, respects stores visibility, ignores .env/.gitignore/intra-root symlinks, and detects stale SHA-256 (Review Focus #2/#4/#5)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lib-"));
    const stateDir = path.join(dir, "state");
    const mountDir = path.join(dir, "mounted");
    const outsideDir = path.join(dir, "outside");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(mountDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    writeFileSync(path.join(mountDir, ".gitignore"), "ignored.md\n");
    writeFileSync(path.join(mountDir, "ignored.md"), "不应该被索引的忽略文件");
    writeFileSync(path.join(mountDir, ".env"), "SECRET_KEY=topsecret");
    writeFileSync(path.join(mountDir, "secret.key"), "PRIVATE KEY");
    mkdirSync(path.join(mountDir, ".git"), { recursive: true });
    writeFileSync(path.join(mountDir, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
    writeFileSync(path.join(outsideDir, "escape.md"), "不应该逃逸读取");
    // Intra-root symlinks targeting secret/ignored paths and external escape symlink
    symlinkSync(path.join(outsideDir, "escape.md"), path.join(mountDir, "escape-link.md"));
    symlinkSync(path.join(mountDir, ".env"), path.join(mountDir, "innocent-env.txt"));
    symlinkSync(path.join(mountDir, ".git"), path.join(mountDir, "git-alias"));
    writeFileSync(path.join(mountDir, "guide.md"), "# 导航校准\n双目相机内参标定流程说明");

    const db = openVerifiedDatabase(path.join(stateDir, "library.sqlite"));
    ensureLibrarySchema(db);
    const lib = new LibraryStorage({
      libraryRoot: path.join(stateDir, "library"),
      db,
      stateDir,
      maxUploadBytes: 52_428_800,
    });
    try {
      await expect(
        lib.reconfigure({
          mountedRoots: [{ id: "bad", path: stateDir, excludeGlobs: [], enabled: true }],
        }),
      ).rejects.toThrow(/state directory|Forbidden/i);

      await lib.reconfigure({
        mountedRoots: [
          {
            id: "r1",
            path: mountDir,
            label: "Docs",
            stores: ["code"],
            excludeGlobs: [],
            enabled: true,
          },
        ],
      });
      await lib.rescan();

      // Fail-closed ACL: omitting canReadLibrary rejects
      expect(() => lib.listFiles({ storeKey: "code" })).toThrow(/denied|canReadLibrary/i);
      expect(() =>
        lib.checkAnchorTarget({ sourceKind: "library", sourceId: "x", canReadLibrary: undefined }),
      ).toThrow(/denied|canReadLibrary/i);

      const filesForCode = lib.listFiles({ storeKey: "code", canReadLibrary: true });
      const filesForMain = lib.listFiles({ storeKey: "main", canReadLibrary: true });
      expect(filesForCode.map((f) => f.filename)).toEqual(["guide.md"]);
      expect(filesForCode[0]!.firstChunkId).toBeTruthy();
      expect(filesForMain).toHaveLength(0);

      // Intra-root symlinks to .env / .git must NEVER be indexed
      const hitsSecret = await lib.searchFts({
        query: "SECRET_KEY topsecret repositoryformatversion",
        mode: "any",
        storeKey: "code",
        canReadLibrary: true,
      });
      expect(hitsSecret).toHaveLength(0);

      // Guarded checkAnchorTarget denies cross-store reads
      expect(() =>
        lib.checkAnchorTarget({
          sourceKind: "library",
          sourceId: filesForCode[0]!.fileId,
          storeKey: "main",
          canReadLibrary: true,
        }),
      ).toThrow(/not visible|denied/i);

      const hitsCode = await lib.searchFts({
        query: "双目相机 标定",
        storeKey: "code",
        canReadLibrary: true,
      });
      const hitsMain = await lib.searchFts({
        query: "双目相机 标定",
        storeKey: "main",
        canReadLibrary: true,
      });
      expect(hitsCode.length).toBeGreaterThan(0);
      expect(hitsMain).toHaveLength(0);

      // Modify guide.md on disk without rescanning -> hydration must verify SHA-256 and skip stale hit
      writeFileSync(path.join(mountDir, "guide.md"), "# 全新内容\n原文本已被完全替换");
      const hydrated = await lib.hydrateChunks(
        [{ chunkId: filesForCode[0]!.firstChunkId!, expectedHash: filesForCode[0]!.sha256 }],
        { storeKey: "code", canReadLibrary: true },
      );
      expect(hydrated).toHaveLength(0);
      expect(lib.listFiles({ storeKey: "code", canReadLibrary: true })[0]!.dirty).toBe(true);

      // Binary DOCX stores compressed normalized text snapshot and tolerates corrupt Office ZIP
      const docxBuf = Buffer.from(
        zipSync({
          "word/document.xml": strToU8(
            "<w:document><w:body><w:p><w:r><w:t>安全急停阈值 50 毫秒</w:t></w:r></w:p></w:body></w:document>",
          ),
        }),
      );
      const docxRes = await lib.uploadBuffer({
        filename: "spec.docx",
        buffer: docxBuf,
        stores: [],
        canReadLibrary: true,
      });
      expect(docxRes.parseStatus).toBe("ready");
      const docxTarget = lib.checkAnchorTarget({
        sourceKind: "library",
        sourceId: docxRes.fileId,
        path: docxRes.path,
        sha256: docxRes.sha256,
        canReadLibrary: true,
      });
      expect(docxTarget.reachable).toBe(true);
      expect(docxTarget.exists).toBe(true);
      expect(docxTarget.text).toContain("安全急停阈值 50 毫秒");

      const corruptRes = await lib.uploadBuffer({
        filename: "broken.xlsx",
        buffer: Buffer.from("not-a-zip"),
        stores: [],
        canReadLibrary: true,
      });
      expect(corruptRes.parseStatus).toBe("error");

      // Multi-chunk (>48 KiB) upload + delete cited file -> anchor target missing
      const largeBuf = Buffer.from("安全规范原文 ".repeat(6000), "utf8");
      expect(largeBuf.length).toBeGreaterThan(48 * 1024);
      const up = await lib.uploadBuffer({
        filename: "manual.txt",
        buffer: largeBuf,
        stores: [],
        canReadLibrary: true,
      });
      expect(up.fileId).toBeTruthy();
      await lib.deleteUpload(up.fileId, { canReadLibrary: true });
      const target = lib.checkAnchorTarget({
        sourceKind: "library",
        sourceId: up.fileId,
        path: up.path,
        sha256: up.sha256,
        canReadLibrary: true,
      });
      expect(target).toEqual({ reachable: true, exists: false, text: null, sha256: null });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles temporarily unreachable mountedRoots on reconfigure/startup, GB18030 anchor decoding parity, single-pass filtered FTS hydration, and stale over-fetch", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lib-fix-"));
    const stateDir = path.join(dir, "state");
    const onlineMount = path.join(dir, "online-mount");
    const offlineMount = path.join(dir, "offline-mount");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(onlineMount, { recursive: true });

    // Create GB18030-encoded Chinese text file ("安全急停阈值")
    const gbQuote = "安全急停阈值";
    const gbBytes = Buffer.from("b0b2c8abbcb1cda3e3d0d6b5", "hex");
    writeFileSync(path.join(onlineMount, "gb-spec.txt"), gbBytes);
    writeFileSync(path.join(onlineMount, "alpha.md"), "AGV 调度策略 急停 响应第一篇");
    writeFileSync(path.join(onlineMount, "beta.md"), "AGV 调度策略 急停 响应第二篇");

    // 1. Worker starts cleanly even with an offline mountedRoot (ENOENT)
    const libraryClient = new LibraryClient({
      stateDir,
      idleTimeoutMs: 60_000,
      config: {
        mountedRoots: [
          { id: "r-off", path: offlineMount, excludeGlobs: [], enabled: true },
          { id: "r-on", path: onlineMount, stores: ["code"], excludeGlobs: [], enabled: true },
        ],
      },
    });
    try {
      await libraryClient.rescan();
      const files = await libraryClient.listFiles({ storeKey: "code", canReadLibrary: true });
      expect(files.map((f) => f.filename).sort()).toEqual(["alpha.md", "beta.md", "gb-spec.txt"]);

      // Fail-closed LibraryClient checks (omitted & false)
      await expect(libraryClient.listFiles({ storeKey: "code" })).rejects.toThrow(
        /denied|canReadLibrary/i,
      );
      await expect(
        libraryClient.checkAnchorTarget({ sourceKind: "library", sourceId: files[0]!.fileId }),
      ).rejects.toThrow(/denied|canReadLibrary/i);
      await expect(
        libraryClient.checkAnchorTarget({
          sourceKind: "library",
          sourceId: files[0]!.fileId,
          storeKey: "main",
          canReadLibrary: true,
        }),
      ).rejects.toThrow(/not visible|denied/i);

      // GB18030 anchor relocation parity: modify GB18030 file with header line -> moved (not garbled missing)
      const gbFile = files.find((f) => f.filename === "gb-spec.txt")!;
      writeFileSync(
        path.join(onlineMount, "gb-spec.txt"),
        Buffer.concat([Buffer.from("01\n", "ascii"), gbBytes]),
      );
      const gbTarget = await libraryClient.checkAnchorTarget({
        sourceKind: "library",
        sourceId: gbFile.fileId,
        path: gbFile.path,
        sha256: gbFile.sha256,
        storeKey: "code",
        canReadLibrary: true,
      });
      expect(gbTarget.reachable).toBe(true);
      expect(gbTarget.exists).toBe(true);
      const gbReloc = relocateAnchor(
        {
          anchorId: "gb-1",
          sourceKind: "library",
          sourceId: gbFile.fileId,
          path: gbFile.path,
          sha256: gbFile.sha256,
          startByte: 0,
          endByte: gbBytes.length,
          startLine: 1,
          endLine: 1,
          quote: gbQuote,
        },
        gbTarget.text,
        gbTarget.sha256,
        gbTarget.reachable,
      );
      expect(gbReloc.state).toBe("moved");
      expect(gbReloc.startLine).toBe(2);

      // Removing onlineMount directory makes checkAnchorTarget return reachable: false (unverified, NOT missing)
      rmSync(onlineMount, { recursive: true, force: true });
      const alphaFile = files.find((f) => f.filename === "alpha.md")!;
      const unverifiedTarget = await libraryClient.checkAnchorTarget({
        sourceKind: "library",
        sourceId: alphaFile.fileId,
        path: alphaFile.path,
        sha256: alphaFile.sha256,
        storeKey: "code",
        canReadLibrary: true,
      });
      expect(unverifiedTarget.reachable).toBe(false);
    } finally {
      await libraryClient.dispose();
    }

    // 2. Single-pass filtered hydration & unfiltered stale-skip over-fetch in LibraryStorage
    const db = openVerifiedDatabase(path.join(stateDir, "direct-lib.sqlite"));
    ensureLibrarySchema(db);
    const lib = new LibraryStorage({
      libraryRoot: path.join(stateDir, "direct-library"),
      db,
      stateDir,
    });
    const mount2 = path.join(dir, "mount2");
    mkdirSync(mount2, { recursive: true });
    writeFileSync(path.join(mount2, "doc1.md"), "导航定位 急停 关键参数 急停 急停");
    writeFileSync(path.join(mount2, "doc2.md"), "导航定位 急停 备用参数");
    try {
      await lib.reconfigure({
        mountedRoots: [
          { id: "r2", path: mount2, stores: ["code"], excludeGlobs: [], enabled: true },
        ],
      });
      await lib.rescan();

      const spy = vi.spyOn(lib, "hydrateChunks");
      const filteredHits = await lib.searchFts({
        query: "导航定位 急停",
        storeKey: "code",
        canReadLibrary: true,
      });
      expect(filteredHits.length).toBe(2);
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();

      // Make doc1 stale on disk -> unfiltered search (limit=1) must over-fetch and still return doc2
      await lib.reconfigure({
        mountedRoots: [
          { id: "r2", path: mount2, stores: [], excludeGlobs: [], enabled: true },
        ],
      });
      writeFileSync(path.join(mount2, "doc1.md"), "完全改写的无关内容");
      const unfiltered = await lib.searchFts({
        query: "导航定位 急停",
        limit: 1,
        canReadLibrary: true,
      });
      expect(unfiltered).toHaveLength(1);
      expect(unfiltered[0]!.filename).toBe("doc2.md");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("coalesces LiveState 150ms fs.watch and runs LibraryClient worker with ACL, scanned PDF, and streaming workspace import guards", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lib-worker-"));
    const stateDir = path.join(dir, "state");
    const watchDir = path.join(dir, "watched");
    const wsDir = path.join(dir, "workspace");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(watchDir, { recursive: true });
    mkdirSync(wsDir, { recursive: true });

    const flushes: string[][] = [];
    const live = new LiveState({ coalesceMs: 150 });
    live.onFlush((batch) => {
      flushes.push(batch.paths);
    });
    await live.setRoots([{ id: "w", path: watchDir }]);
    writeFileSync(path.join(watchDir, "a.txt"), "1");
    writeFileSync(path.join(watchDir, "b.txt"), "2");
    writeFileSync(path.join(watchDir, "c.txt"), "3");
    await new Promise((r) => setTimeout(r, 400));
    await live.close();
    expect(flushes.length).toBeGreaterThanOrEqual(1);
    expect(flushes.length).toBeLessThanOrEqual(2);

    const libraryClient = new LibraryClient({
      stateDir,
      idleTimeoutMs: 60_000,
    });
    try {
      const uploaded = await libraryClient.uploadChunk({
        requestId: "req-lib-worker-1",
        filename: "agv-guide.md",
        offset: 0,
        data: Buffer.from("# 导航\n部署 deploying 急停策略说明", "utf8").toString("base64"),
        final: true,
        stores: ["default"],
        canReadLibrary: true,
      });
      expect(uploaded.state).toBe("completed");
      const libHits = await libraryClient.searchFts({
        query: "deployed",
        storeKey: "default",
        canReadLibrary: true,
      });
      expect(libHits.length).toBeGreaterThan(0);

      // Un-elevated conversation caller & omitted canReadLibrary cannot access LibraryClient
      await expect(
        libraryClient.listFiles({ storeKey: "default", canReadLibrary: false }),
      ).rejects.toThrow(/denied|canReadLibrary/i);
      await expect(libraryClient.listFiles({ storeKey: "default" })).rejects.toThrow(
        /denied|canReadLibrary/i,
      );
      await expect(libraryClient.listFilesPage({ storeKey: "default" })).rejects.toThrow(
        /denied|canReadLibrary/i,
      );
      const paged = await libraryClient.listFilesPage({
        storeKey: "default",
        canReadLibrary: true,
        orderBy: "recent",
      });
      expect(paged.total).toBeGreaterThan(0);
      expect(paged.files.some((f) => f.filename === "agv-guide.md")).toBe(true);

      // Scanned PDF (needs_ocr) + corrupt Office ZIP must not crash LibraryWorker
      const minimalPdf = Buffer.from(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\nxref\n0 4\n0000000000 65535 f \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n0\n%%EOF",
      );
      const pdfRes = await libraryClient.uploadBuffer({
        filename: "scanned.pdf",
        buffer: minimalPdf,
        stores: ["default"],
        canReadLibrary: true,
      });
      expect(["needs_ocr", "error"]).toContain(pdfRes.parseStatus);

      const badZipRes = await libraryClient.uploadBuffer({
        filename: "corrupt.docx",
        buffer: Buffer.from("corrupt-zip"),
        stores: ["default"],
        canReadLibrary: true,
      });
      expect(badZipRes.parseStatus).toBe("error");

      // attachWorkspaceFile blocks sandboxed callers, secret .env files, and symlinks, while streaming >48 KiB files
      writeFileSync(path.join(wsDir, ".env"), "API_KEY=secret");
      const largeWsPayload = "工作区安全导入正文 ".repeat(6000);
      writeFileSync(path.join(wsDir, "notes.txt"), largeWsPayload);
      symlinkSync(path.join(wsDir, "notes.txt"), path.join(wsDir, "notes-link.txt"));

      await expect(
        libraryClient.attachWorkspaceFile({
          filePath: "notes.txt",
          workspaceDir: wsDir,
          sandboxed: true,
          canReadLibrary: true,
        }),
      ).rejects.toThrow(/sandbox/i);
      await expect(
        libraryClient.attachWorkspaceFile({
          filePath: ".env",
          workspaceDir: wsDir,
          canReadLibrary: true,
        }),
      ).rejects.toThrow(/secret|ignored/i);
      await expect(
        libraryClient.attachWorkspaceFile({
          filePath: "notes-link.txt",
          workspaceDir: wsDir,
          canReadLibrary: true,
        }),
      ).rejects.toThrow(/symlink/i);

      const attachedWs = await libraryClient.attachWorkspaceFile({
        filePath: "notes.txt",
        workspaceDir: wsDir,
        stores: ["default"],
        canReadLibrary: true,
      });
      expect(attachedWs.parseStatus).toBe("ready");
      expect(attachedWs.sizeBytes).toBeGreaterThan(48 * 1024);
    } finally {
      await libraryClient.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates state.sqlite v1->v2, isolates per-partition FTS5, preserves citing records when uploads are deleted, and enforces SAB authority", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-storage-worker-"));
    const stateDir = path.join(dir, "state");
    const storeDir = path.join(stateDir, "memory-sag", "stores", "default-1");
    const stateDbPath = path.join(storeDir, "state.sqlite");
    const vaultDir = path.join(storeDir, "vault");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });

    createV1StateDb(stateDbPath);

    const storageClient = new StorageClient({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath,
      vaultDir,
      idleTimeoutMs: 60_000,
    });
    const libraryClient = new LibraryClient({
      stateDir,
      idleTimeoutMs: 60_000,
    });

    try {
      const privAccess = resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "owner-private" },
        write: true,
      });
      const convAccess = resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "conversation", sessionId: "conv-s1" },
        write: true,
      });

      const uploaded = await libraryClient.uploadBuffer({
        filename: "agv-guide.md",
        buffer: Buffer.from("# 导航\n部署 deploying 急停策略说明", "utf8"),
        stores: ["default"],
        canReadLibrary: true,
      });

      const privReceipt = await storageClient.savePage(privAccess, {
        requestId: "req-priv-1",
        type: "concept",
        title: "私有急停手册",
        body: "急停触发阈值为 50 毫秒，仅私有区可见。",
        evidence: [
          {
            sourceKind: "library",
            fileId: uploaded.fileId,
            path: uploaded.path,
            sha256: uploaded.sha256,
            startLine: 1,
            endLine: 2,
            quote: "部署 deploying 急停策略说明",
          },
        ],
      });
      expect(privReceipt.state).toBe("published");

      await storageClient.savePage(convAccess, {
        requestId: "req-conv-1",
        type: "concept",
        title: "会话隔离记录",
        body: "这段会话秘密不应该泄漏到私有分区统计里。",
      });

      const privFts = await storageClient.searchFts(privAccess, { query: "急停 私有区" });
      expect(privFts.map((h) => h.sourceId)).toEqual([privReceipt.id]);
      expect(await storageClient.searchFts(privAccess, { query: "会话秘密" })).toHaveLength(0);

      const checkDb = openVerifiedDatabase(stateDbPath, { readonly: true });
      expect(tableExists(checkDb, vaultFtsTableNames("private").chunkFts)).toBe(true);
      expect(tableExists(checkDb, vaultFtsTableNames("conversations/conv-s1").chunkFts)).toBe(true);
      checkDb.close();

      // Delete uploaded file -> reconcile marks anchor missing while citing Vault page stays active
      await libraryClient.deleteUpload(uploaded.fileId, { canReadLibrary: true });
      const reconciled = await storageClient.reconcileAnchors(privAccess, libraryClient);
      expect(reconciled.some((a) => a.state === "missing")).toBe(true);
      const stillActive = await storageClient.record(privAccess, { id: privReceipt.id });
      expect(stillActive.record?.lifecycle).toBe("active");
      expect(stillActive.record?.metadata.evidence?.[0]?.quote).toBe("部署 deploying 急停策略说明");

      // Revoked SAB authority check stops worker operation synchronously
      let revoked = true;
      const revocableAccess = {
        ...privAccess,
        assertCurrent: () => {
          if (revoked) {
            throw new Error("revoked");
          }
        },
      };
      await expect(storageClient.status(revocableAccess)).rejects.toThrow(
        new RegExp(`${AUTHORITY_REVOKED}|revoked`, "i"),
      );
      revoked = false;
      expect((await storageClient.status(revocableAccess)).recordCounts.active).toBe(1);
    } finally {
      await storageClient.dispose();
      await libraryClient.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("enforces lifecycle_guards in syncIndex, multi-chunk groupBySourceId pagination, includeHistory filtering/dedup, and symlinked Vault parent check in reconcileAnchors", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-host-fixes-"));
    const storeDir = path.join(dir, "store");
    const stateDbPath = path.join(storeDir, "state.sqlite");
    const vaultDir = path.join(storeDir, "vault");
    const outsideDir = path.join(dir, "outside");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath,
      vaultDir,
    });

    try {
      const access = resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "owner-private" },
        write: true,
      });

      // 1. Multi-chunk groupBySourceId pagination: Page 1 has > 6 matching chunks, Page 2 & 3 also match
      const bigBody = Array.from(
        { length: 14 },
        (_, i) => `## 分段 ${i + 1}\n导航校准参数第 ${i + 1} 段：` + "校准精度校验内容。".repeat(25),
      ).join("\n\n");
      const p1 = await host.savePage(access, {
        requestId: "req-big-p1",
        type: "concept",
        title: "超长导航校准手册",
        body: bigBody,
      });
      const p2 = await host.savePage(access, {
        requestId: "req-p2",
        type: "concept",
        title: "次级导航校准记录",
        body: "导航校准参数第二页。",
      });
      const p3 = await host.savePage(access, {
        requestId: "req-p3",
        type: "concept",
        title: "第三导航校准记录",
        body: "导航校准参数第三页。",
      });
      expect(p1.state).toBe("published");
      expect(p2.state).toBe("published");
      expect(p3.state).toBe("published");

      const pageSlice1 = await host.searchFts(access, {
        query: "导航校准参数",
        groupBySourceId: true,
        limit: 2,
        offset: 0,
      });
      const pageSlice2 = await host.searchFts(access, {
        query: "导航校准参数",
        groupBySourceId: true,
        limit: 2,
        offset: 2,
      });
      expect(pageSlice1).toHaveLength(2);
      expect(pageSlice2).toHaveLength(1);
      expect(new Set([...pageSlice1, ...pageSlice2].map((h) => h.sourceId)).size).toBe(3);

      // 2. syncIndex honors lifecycle_guards even if Markdown on disk still looks active
      host.db
        .prepare(
          `INSERT INTO lifecycle_guards (binding, id, lifecycle, metadata)
           VALUES (?, ?, 'superseded', ?)
           ON CONFLICT(binding, id) DO UPDATE SET lifecycle = 'superseded', metadata = excluded.metadata`,
        )
        .run(
          "default-1:private",
          p3.id,
          JSON.stringify({ superseded_by: p2.id }),
        );
      await host.syncIndex(access);

      const afterGuardActive = await host.searchFts(access, {
        query: "第三页",
        groupBySourceId: true,
        limit: 10,
      });
      expect(afterGuardActive.some((h) => h.sourceId === p3.id)).toBe(false);

      const afterGuardHist = await host.searchFts(access, {
        query: "第三页",
        includeHistory: true,
        kind: "page",
        limit: 10,
      });
      expect(afterGuardHist.some((h) => h.sourceId === p3.id)).toBe(true);

      // Filtered includeHistory excludes mismatched kind ("claim" excludes "page" p3)
      const wrongKindHist = await host.searchFts(access, {
        query: "第三页",
        includeHistory: true,
        kind: "claim",
        limit: 10,
      });
      expect(wrongKindHist).toHaveLength(0);

      // 3. Vault anchor reconciliation blocks symlinked intermediate directory (`artifacts -> outsideDir`)
      writeFileSync(path.join(outsideDir, "secret.txt"), "外部文件不该读取");
      const privArtifactsDir = path.join(vaultDir, "private", "artifacts");
      symlinkSync(outsideDir, privArtifactsDir);

      host.upsertEvidenceAnchors(access, [
        {
          anchorId: "anc-sym-dir",
          recordId: p2.id,
          sourceKind: "vault",
          sourceId: "artifacts/secret.txt",
          path: "artifacts/secret.txt",
          sha256: "b".repeat(64),
          startByte: 0,
          endByte: 20,
          startLine: 1,
          endLine: 1,
          quote: "外部文件不该读取",
        },
      ]);
      const reconciledSym = await host.reconcileAnchors(access);
      expect(reconciledSym[0]!.state).toBe("missing");
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("indexes corrected claims into history_fts, purges withdrawn claims from FTS5, and logs session_activity", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-history-fts-"));
    const stateDir = path.join(dir, "state");
    const storeDir = path.join(stateDir, "memory-sag", "stores", "default-1");
    const stateDbPath = path.join(storeDir, "state.sqlite");
    const vaultDir = path.join(storeDir, "vault");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });

    const storageClient = new StorageClient({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath,
      vaultDir,
      idleTimeoutMs: 60_000,
    });

    try {
      const privAccess = resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "owner-private" },
        write: true,
      });

      const remOut = await storageClient.remember(privAccess, {
        requestId: "req-rem-hist-1",
        items: [
          {
            kind: "fact",
            text: "旧版激光雷达串口波特率固定为 115200",
            origin: "source",
            attribution: "v1 spec",
            evidence: [
              {
                sourceKind: "library",
                fileId: "lib-hist-1",
                path: "uploads/lib-hist-1/spec.txt",
                sha256: "a".repeat(64),
                quote: "旧版激光雷达串口波特率固定为 115200",
              },
            ],
          },
        ],
      });
      const claimId = remOut.recordIds[0]!;
      const claimRec = await storageClient.record(privAccess, { id: claimId });
      const corrOut = await storageClient.correct(privAccess, {
        requestId: "req-corr-hist-1",
        id: claimId,
        expectedRevision: claimRec.record!.revision,
        expectedHash: claimRec.record!.hash,
        reason: "升级固件调速",
        replacement: {
          kind: "claim",
          title: "新版激光雷达网口速率升级为 921600",
          body: "新版激光雷达网口速率升级为 921600",
          claim_kind: "fact",
          assertion_origin: "source",
          attribution: "v2 spec",
          evidence: [
            {
              sourceKind: "library",
              fileId: "lib-hist-1",
              path: "uploads/lib-hist-1/spec.txt",
              sha256: "a".repeat(64),
              quote: "新版激光雷达网口速率升级为 921600",
            },
          ],
        },
      });
      expect(corrOut.state).toBe("published");

      expect(await storageClient.searchFts(privAccess, { query: "115200" })).toHaveLength(0);
      const historyHits = await storageClient.searchFts(privAccess, {
        query: "115200",
        includeHistory: true,
      });
      expect(
        historyHits.some(
          (h) => h.sourceId === claimId && h.supersededBy === corrOut.replacementId,
        ),
      ).toBe(true);

      const newClaim = await storageClient.record(privAccess, { id: corrOut.replacementId! });
      await storageClient.withdraw(privAccess, {
        requestId: "req-wd-1",
        id: corrOut.replacementId!,
        expectedRevision: newClaim.record!.revision,
        expectedHash: newClaim.record!.hash,
        reason: "测试撤回清理 FTS",
      });
      expect(await storageClient.searchFts(privAccess, { query: "921600" })).toHaveLength(0);

      const activity = await storageClient.listActivity(privAccess);
      expect(activity.some((a) => a.action === "correct")).toBe(true);
      expect(activity.some((a) => a.action === "withdraw")).toBe(true);
    } finally {
      await storageClient.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("idempotently migrates a v1 library.sqlite, backfilling first_chunk_id and recent_at", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lib-migrate-"));
    const db = openVerifiedDatabase(path.join(dir, "library.sqlite"));
    try {
      ensureDatabaseSchema(db, LIBRARY_SCHEMA);
      expect(tableHasColumn(db, "library_files", "first_chunk_id")).toBe(false);
      expect(tableHasColumn(db, "library_files", "recent_at")).toBe(false);

      const insert = db.prepare(
        `INSERT INTO library_files (
          file_id, origin, root_id, rel_path, abs_path, filename, media_type, format,
          size_bytes, mtime_ms, sha256, stores_json, agents_json, parse_status,
          page_count, issue, dirty, uploaded_by, uploaded_at, indexed_at, updated_ms
        ) VALUES (?, 'upload', '', ?, ?, ?, 'text/plain', 'text', 10, ?, ?, '[]', '[]', ?, NULL, NULL, 0, NULL, NULL, ?, 0)`,
      );
      const mtimeMs = 1_764_000_000_123;
      insert.run("f-indexed", "indexed.md", "/p/indexed.md", "indexed.md", mtimeMs, "a".repeat(64), "ready", "2026-12-04T00:00:00.000Z");
      insert.run("f-mtime", "mtime.md", "/p/mtime.md", "mtime.md", mtimeMs, "b".repeat(64), "ready", null);
      insert.run("f-nochunk", "nochunk.md", "/p/nochunk.md", "nochunk.md", mtimeMs, "c".repeat(64), "needs_ocr", null);

      const insertChunk = db.prepare(
        `INSERT INTO library_chunks (
          chunk_id, partition, source_kind, source_id, title, aliases, heading,
          start_line, end_line, spans_json, source_hash, updated_ms, ordinal, start_byte, end_byte
        ) VALUES (?, 'library', 'library', ?, ?, '', '', 1, 1, '{}', ?, 0, ?, 0, 1)`,
      );
      // Insert ordinal 1 before ordinal 0 to prove the backfill orders by ordinal.
      insertChunk.run("f-indexed::1", "f-indexed", "indexed.md", "a".repeat(64), 1);
      insertChunk.run("f-indexed::0", "f-indexed", "indexed.md", "a".repeat(64), 0);

      ensureLibrarySchema(db);
      expect(tableHasColumn(db, "library_files", "first_chunk_id")).toBe(true);
      expect(tableHasColumn(db, "library_files", "recent_at")).toBe(true);

      const row = (id: string) =>
        db
          .prepare("SELECT first_chunk_id, recent_at FROM library_files WHERE file_id = ?")
          .get(id) as { first_chunk_id: string | null; recent_at: string | null };

      expect(row("f-indexed").first_chunk_id).toBe("f-indexed::0");
      expect(row("f-indexed").recent_at).toBe("2026-12-04T00:00:00.000Z");
      expect(row("f-mtime").first_chunk_id).toBeNull();
      expect(row("f-mtime").recent_at).toBe(new Date(mtimeMs).toISOString());
      expect(row("f-nochunk").first_chunk_id).toBeNull();

      // Version stays at 1 and a second open is a no-op.
      expect(
        (db.prepare("SELECT version FROM sag_schema WHERE store = 'library'").get() as {
          version: number;
        }).version,
      ).toBe(1);
      ensureLibrarySchema(db);
      expect(row("f-indexed").first_chunk_id).toBe("f-indexed::0");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pages library files with SQL ACL, path/recent ordering, keyset cursors, and fail-closed access", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lib-page-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });
    const db = openVerifiedDatabase(path.join(stateDir, "library.sqlite"));
    ensureLibrarySchema(db);
    const lib = new LibraryStorage({
      libraryRoot: path.join(stateDir, "library"),
      db,
      stateDir,
    });

    try {
      const insert = db.prepare(
        `INSERT INTO library_files (
          file_id, origin, root_id, rel_path, abs_path, filename, media_type, format,
          size_bytes, mtime_ms, sha256, stores_json, agents_json, parse_status,
          page_count, issue, dirty, uploaded_by, uploaded_at, indexed_at,
          first_chunk_id, recent_at, updated_ms
        ) VALUES (?, ?, ?, ?, ?, ?, 'text/plain', 'text', 10, 0, ?, ?, ?, ?, NULL, NULL, 0, NULL, NULL, ?, ?, ?, 0)`,
      );
      const seed = (input: {
        id: string;
        origin: "upload" | "mounted";
        rootId: string;
        stores: string;
        agents: string;
        parseStatus: string;
        recentAt: string;
        firstChunkId: string | null;
      }) => {
        insert.run(
          input.id,
          input.origin,
          input.rootId,
          `${input.id}.md`,
          `/p/${input.id}.md`,
          `${input.id}.md`,
          "a".repeat(64),
          input.stores,
          input.agents,
          input.parseStatus,
          "2026-12-05T00:00:00.000Z",
          input.firstChunkId,
          input.recentAt,
        );
      };
      seed({ id: "file-a", origin: "upload", rootId: "", stores: "[]", agents: "[]", parseStatus: "ready", recentAt: "2026-12-05T00:00:03.000Z", firstChunkId: "file-a::0" });
      seed({ id: "file-b", origin: "upload", rootId: "", stores: '["code"]', agents: "[]", parseStatus: "ready", recentAt: "2026-12-05T00:00:02.000Z", firstChunkId: "file-b::0" });
      seed({ id: "file-c", origin: "mounted", rootId: "r1", stores: "[]", agents: '["main"]', parseStatus: "ready", recentAt: "2026-12-05T00:00:01.000Z", firstChunkId: "file-c::0" });
      seed({ id: "file-d", origin: "mounted", rootId: "r1", stores: '["other"]', agents: "[]", parseStatus: "ready", recentAt: "2026-12-05T00:00:00.000Z", firstChunkId: "file-d::0" });
      seed({ id: "file-e", origin: "upload", rootId: "", stores: "[]", agents: "[]", parseStatus: "needs_ocr", recentAt: "2026-12-05T00:00:00.000Z", firstChunkId: null });
      seed({ id: "file-f", origin: "upload", rootId: "", stores: "not-json", agents: "[]", parseStatus: "ready", recentAt: "2026-12-05T00:00:00.000Z", firstChunkId: "file-f::0" });

      const ids = (result: { files: Array<{ fileId: string }> }) =>
        result.files.map((file) => file.fileId);

      // Fail-closed on both omitted and false ACL.
      expect(() => lib.listFilesPage()).toThrow(/denied|canReadLibrary/i);
      expect(() => lib.listFilesPage({ canReadLibrary: false })).toThrow(/denied|canReadLibrary/i);

      // Path ordering + ACL: invalid JSON is treated as an empty (visible) list; "other" store excluded.
      const all = lib.listFilesPage({ canReadLibrary: true });
      expect(all.total).toBe(6);
      const visibleToCodeMain = lib.listFilesPage({
        storeKey: "code",
        agentId: "main",
        canReadLibrary: true,
        orderBy: "path",
      });
      expect(visibleToCodeMain.total).toBe(5);
      expect(ids(visibleToCodeMain)).toEqual(["file-c", "file-a", "file-b", "file-e", "file-f"]);

      expect(ids(lib.listFilesPage({ storeKey: "other", canReadLibrary: true }))).toEqual([
        "file-c",
        "file-d",
        "file-a",
        "file-e",
        "file-f",
      ]);
      expect(ids(lib.listFilesPage({ agentId: "main", canReadLibrary: true }))).toEqual([
        "file-c",
        "file-d",
        "file-a",
        "file-b",
        "file-e",
        "file-f",
      ]);
      expect(ids(lib.listFilesPage({ agentId: "nobody", canReadLibrary: true }))).toEqual([
        "file-d",
        "file-a",
        "file-b",
        "file-e",
        "file-f",
      ]);
      expect(
        ids(lib.listFilesPage({ storeKey: "code", canReadLibrary: true })),
      ).toEqual(["file-c", "file-a", "file-b", "file-e", "file-f"]);

      // Field filters.
      expect(ids(lib.listFilesPage({ origin: "mounted", canReadLibrary: true }))).toEqual([
        "file-c",
        "file-d",
      ]);
      expect(ids(lib.listFilesPage({ rootId: "r1", canReadLibrary: true }))).toEqual([
        "file-c",
        "file-d",
      ]);
      const needsOcr = lib.listFilesPage({ parseStatus: "needs_ocr", canReadLibrary: true });
      expect(ids(needsOcr)).toEqual(["file-e"]);
      expect(needsOcr.files[0]!.firstChunkId).toBeNull();

      // LIMIT/OFFSET over path order.
      expect(
        ids(lib.listFilesPage({ storeKey: "code", agentId: "main", canReadLibrary: true, limit: 2 })),
      ).toEqual(["file-c", "file-a"]);
      expect(
        ids(
          lib.listFilesPage({
            storeKey: "code",
            agentId: "main",
            canReadLibrary: true,
            limit: 2,
            offset: 2,
          }),
        ),
      ).toEqual(["file-b", "file-e"]);
      const lastPage = lib.listFilesPage({
        storeKey: "code",
        agentId: "main",
        canReadLibrary: true,
        limit: 2,
        offset: 4,
      });
      expect(ids(lastPage)).toEqual(["file-f"]);
      expect(lastPage.total).toBe(5);

      // Recent ordering.
      const recent = lib.listFilesPage({
        storeKey: "code",
        agentId: "main",
        canReadLibrary: true,
        orderBy: "recent",
      });
      expect(ids(recent)).toEqual(["file-a", "file-b", "file-c", "file-e", "file-f"]);

      // Keyset continuation with the double seek lands on exactly the same sequence.
      const page1 = lib.listFilesPage({
        storeKey: "code",
        agentId: "main",
        canReadLibrary: true,
        orderBy: "recent",
        limit: 2,
      });
      expect(ids(page1)).toEqual(["file-a", "file-b"]);
      const page2 = lib.listFilesPage({
        storeKey: "code",
        agentId: "main",
        canReadLibrary: true,
        orderBy: "recent",
        limit: 2,
        beforeAt: "2026-12-05T00:00:02.000Z",
        beforeId: "file-b",
      });
      expect(ids(page2)).toEqual(["file-c", "file-e"]);
      const page3 = lib.listFilesPage({
        storeKey: "code",
        agentId: "main",
        canReadLibrary: true,
        orderBy: "recent",
        limit: 2,
        beforeAt: "2026-12-05T00:00:00.000Z",
        beforeId: "file-e",
      });
      expect(ids(page3)).toEqual(["file-f"]);
      const page4 = lib.listFilesPage({
        storeKey: "code",
        agentId: "main",
        canReadLibrary: true,
        orderBy: "recent",
        limit: 2,
        beforeAt: "2026-12-05T00:00:00.000Z",
        beforeId: "file-f",
      });
      expect(ids(page4)).toEqual([]);
      expect(page4.total).toBe(5);

      // Same-timestamp tie-break: inclusive re-includes file-e, exclusive skips it.
      expect(
        ids(
          lib.listFilesPage({
            storeKey: "code",
            agentId: "main",
            canReadLibrary: true,
            orderBy: "recent",
            limit: 5,
            beforeAt: "2026-12-05T00:00:00.000Z",
            beforeId: "file-e",
            beforeIdInclusive: true,
          }),
        ),
      ).toEqual(["file-e", "file-f"]);
      expect(
        ids(
          lib.listFilesPage({
            storeKey: "code",
            agentId: "main",
            canReadLibrary: true,
            orderBy: "recent",
            limit: 5,
            beforeAt: "2026-12-05T00:00:00.000Z",
            beforeId: "file-e",
          }),
        ),
      ).toEqual(["file-f"]);

      // beforeAt without beforeId.
      expect(
        ids(
          lib.listFilesPage({
            storeKey: "code",
            agentId: "main",
            canReadLibrary: true,
            orderBy: "recent",
            limit: 5,
            beforeAt: "2026-12-05T00:00:01.000Z",
          }),
        ),
      ).toEqual(["file-e", "file-f"]);

      // The keyset seek uses the dedicated recent index.
      const plan = db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT f.* FROM library_files f WHERE f.recent_at < ? ORDER BY f.recent_at DESC, f.file_id ASC LIMIT 10",
        )
        .all("2026-12-05T00:00:00.000Z") as Array<{ detail: string }>;
      expect(plan.some((step) => step.detail.includes("idx_library_files_recent"))).toBe(true);

      // persistPreparedDocument maintains both columns; zero-chunk documents stay null.
      const uploaded = await lib.uploadBuffer({
        filename: "real.md",
        buffer: Buffer.from("安全急停阈值 50 毫秒", "utf8"),
        canReadLibrary: true,
      });
      const uploadedRow = db
        .prepare("SELECT first_chunk_id, recent_at, indexed_at FROM library_files WHERE file_id = ?")
        .get(uploaded.fileId) as {
        first_chunk_id: string | null;
        recent_at: string | null;
        indexed_at: string | null;
      };
      expect(uploadedRow.first_chunk_id).toBe(`${uploaded.fileId}::0`);
      expect(uploadedRow.recent_at).toBe(uploadedRow.indexed_at);
      expect(uploadedRow.recent_at).not.toBeNull();

      const broken = await lib.uploadBuffer({
        filename: "broken.xlsx",
        buffer: Buffer.from("not-a-zip"),
        canReadLibrary: true,
      });
      expect(broken.parseStatus).toBe("error");
      expect(broken.firstChunkId).toBeNull();

      await lib.deleteUpload(uploaded.fileId, { canReadLibrary: true });
      expect(
        lib.listFilesPage({ canReadLibrary: true }).files.some((f) => f.fileId === uploaded.fileId),
      ).toBe(false);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("returns a full 201-file internal page instead of truncating at the display row cap", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-lib-201-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });
    const db = openVerifiedDatabase(path.join(stateDir, "library.sqlite"));
    ensureLibrarySchema(db);
    const lib = new LibraryStorage({
      libraryRoot: path.join(stateDir, "library"),
      db,
      stateDir,
    });
    try {
      const insert = db.prepare(
        `INSERT INTO library_files (
          file_id, origin, root_id, rel_path, abs_path, filename, media_type, format,
          size_bytes, mtime_ms, sha256, stores_json, agents_json, parse_status,
          page_count, issue, dirty, uploaded_by, uploaded_at, indexed_at,
          first_chunk_id, recent_at, updated_ms
        ) VALUES (?, 'upload', '', ?, ?, ?, 'text/plain', 'text', 10, 0, ?, '[]', '[]', 'ready',
          NULL, NULL, 0, NULL, NULL, NULL, NULL, ?, 0)`,
      );
      const recentAt = "2026-12-05T00:00:00.000Z";
      db.exec("BEGIN IMMEDIATE");
      for (let i = 0; i < 201; i += 1) {
        const id = `file-${String(i).padStart(3, "0")}`;
        insert.run(id, `${id}.md`, `/p/${id}.md`, `${id}.md`, "a".repeat(64), recentAt);
      }
      db.exec("COMMIT");

      const page = lib.listFilesPage({ canReadLibrary: true, limit: 201 });
      expect(page.files).toHaveLength(201);
      expect(page.total).toBe(201);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
