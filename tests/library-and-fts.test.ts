import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { resolveFeaturePrincipal } from "../src/access.js";
import { openVerifiedDatabase, tableExists } from "../src/host-compat/sqlite.js";
import { LibraryClient } from "../src/library/client.js";
import { ensureLibrarySchema } from "../src/library/schema.js";
import { LibraryStorage } from "../src/library/storage.js";
import { LiveState } from "../src/storage/live-state.js";
import { StorageClient } from "../src/storage/client.js";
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
  it("supports 48KiB chunked upload, respects stores visibility, ignores .env/.gitignore, and detects stale SHA-256 (Review Focus #2/#4/#5)", async () => {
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
    writeFileSync(path.join(outsideDir, "escape.md"), "不应该逃逸读取");
    try {
      symlinkSync(path.join(outsideDir, "escape.md"), path.join(mountDir, "escape-link.md"));
    } catch {
      /* On Windows without Developer Mode/admin, symlink creation may fail with EPERM. */
    }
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

      const filesForCode = lib.listFiles({ storeKey: "code" });
      const filesForMain = lib.listFiles({ storeKey: "main" });
      expect(filesForCode.map((f) => f.filename)).toEqual(["guide.md"]);
      expect(filesForCode[0]!.firstChunkId).toBeTruthy();
      expect(filesForMain).toHaveLength(0);

      const hitsCode = await lib.searchFts({ query: "双目相机 标定", storeKey: "code" });
      const hitsMain = await lib.searchFts({ query: "双目相机 标定", storeKey: "main" });
      expect(hitsCode.length).toBeGreaterThan(0);
      expect(hitsMain).toHaveLength(0);

      // Modify guide.md on disk without rescanning -> hydration must verify SHA-256 and skip stale hit
      writeFileSync(path.join(mountDir, "guide.md"), "# 全新内容\n原文本已被完全替换");
      const hydrated = await lib.hydrateChunks([
        { chunkId: filesForCode[0]!.firstChunkId!, expectedHash: filesForCode[0]!.sha256 },
      ]);
      expect(hydrated).toHaveLength(0);
      expect(lib.listFiles({ storeKey: "code" })[0]!.dirty).toBe(true);

      // Binary DOCX stores compressed normalized text snapshot and tolerates corrupt Office ZIP
      const docxBuf = Buffer.from(
        zipSync({
          "word/document.xml": strToU8(
            "<w:document><w:body><w:p><w:r><w:t>安全急停阈值 50 毫秒</w:t></w:r></w:p></w:body></w:document>",
          ),
        }),
      );
      const docxRes = await lib.uploadBuffer({ filename: "spec.docx", buffer: docxBuf, stores: [] });
      expect(docxRes.parseStatus).toBe("ready");
      const docxTarget = lib.checkAnchorTarget({
        sourceKind: "library",
        sourceId: docxRes.fileId,
        path: docxRes.path,
        sha256: docxRes.sha256,
      });
      expect(docxTarget.reachable).toBe(true);
      expect(docxTarget.exists).toBe(true);
      expect(docxTarget.text).toContain("安全急停阈值 50 毫秒");

      const corruptRes = await lib.uploadBuffer({
        filename: "broken.xlsx",
        buffer: Buffer.from("not-a-zip"),
        stores: [],
      });
      expect(corruptRes.parseStatus).toBe("error");

      // Multi-chunk (>48 KiB) upload + delete cited file -> anchor target missing
      const largeBuf = Buffer.from("安全规范原文 ".repeat(6000), "utf8");
      expect(largeBuf.length).toBeGreaterThan(48 * 1024);
      const up = await lib.uploadBuffer({ filename: "manual.txt", buffer: largeBuf, stores: [] });
      expect(up.fileId).toBeTruthy();
      await lib.deleteUpload(up.fileId);
      const target = lib.checkAnchorTarget({
        sourceKind: "library",
        sourceId: up.fileId,
        path: up.path,
        sha256: up.sha256,
      });
      expect(target).toEqual({ reachable: true, exists: false, text: null, sha256: null });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("coalesces LiveState 150ms fs.watch and runs LibraryClient worker with ACL, scanned PDF, and workspace import guards", async () => {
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
      });
      expect(uploaded.state).toBe("completed");
      const libHits = await libraryClient.searchFts({ query: "deployed", storeKey: "default" });
      expect(libHits.length).toBeGreaterThan(0);

      // Un-elevated conversation caller cannot access LibraryClient
      await expect(
        libraryClient.listFiles({ storeKey: "default", canReadLibrary: false }),
      ).rejects.toThrow(/denied|library|conversation/i);

      // Scanned PDF (needs_ocr) + corrupt Office ZIP must not crash LibraryWorker
      const minimalPdf = Buffer.from(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\nxref\n0 4\n0000000000 65535 f \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n0\n%%EOF",
      );
      const pdfRes = await libraryClient.uploadBuffer({
        filename: "scanned.pdf",
        buffer: minimalPdf,
        stores: ["default"],
      });
      expect(["needs_ocr", "error"]).toContain(pdfRes.parseStatus);

      const badZipRes = await libraryClient.uploadBuffer({
        filename: "corrupt.docx",
        buffer: Buffer.from("corrupt-zip"),
        stores: ["default"],
      });
      expect(badZipRes.parseStatus).toBe("error");

      // attachWorkspaceFile blocks sandboxed callers and secret .env files
      writeFileSync(path.join(wsDir, ".env"), "API_KEY=secret");
      writeFileSync(path.join(wsDir, "notes.txt"), "工作区安全导入正文");
      await expect(
        libraryClient.attachWorkspaceFile({
          filePath: "notes.txt",
          workspaceDir: wsDir,
          sandboxed: true,
        }),
      ).rejects.toThrow(/sandbox/i);
      await expect(
        libraryClient.attachWorkspaceFile({
          filePath: ".env",
          workspaceDir: wsDir,
        }),
      ).rejects.toThrow(/secret|ignored/i);
      const attachedWs = await libraryClient.attachWorkspaceFile({
        filePath: "notes.txt",
        workspaceDir: wsDir,
        stores: ["default"],
      });
      expect(attachedWs.parseStatus).toBe("ready");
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
      await libraryClient.deleteUpload(uploaded.fileId);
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
});
