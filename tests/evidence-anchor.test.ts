import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveFeaturePrincipal } from "../src/access.js";
import {
  reconcileStoreAnchors,
  relocateAnchor,
  type EvidenceAnchorRow,
} from "../src/evidence/anchor.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { ensureStateSchema } from "../src/storage/state-schema.js";
import { VaultStorage } from "../src/vault/storage.js";

describe("5-state LCS evidence anchor relocation", () => {
  it("classifies intact, moved (nearest startByte), changed (>=0.6 LCS & 50% token fallback), missing (<0.6 / deleted), and unverified", () => {
    const base: EvidenceAnchorRow = {
      anchorId: "a1",
      sourceKind: "library",
      sourceId: "f1",
      path: "manual.md",
      sha256: "h0",
      startByte: 0,
      endByte: 80,
      startLine: 2,
      endLine: 4,
      quote: "安全急停触发阈值固定为 50 毫秒\n激光雷达扫描周期为 20Hz\n超速立即切断伺服使能",
    };

    expect(relocateAnchor(base, "dummy", "h0", true).state).toBe("intact");

    const moved = relocateAnchor(base, "# 新增章节\n\n" + base.quote, "h1", true);
    expect(moved.state).toBe("moved");
    // 1-based lines: L1="# 新增章节", L2="", L3..L5=quote
    expect(moved.startLine).toBe(3);
    expect(moved.endLine).toBe(5);
    const movedLines = ("# 新增章节\n\n" + base.quote).split("\n");
    expect(movedLines.slice(moved.startLine! - 1, moved.endLine!).join("\n")).toBe(base.quote);

    const movedFour = relocateAnchor(base, "# 新增章节\n引言说明\n\n" + base.quote, "h1b", true);
    expect(movedFour.state).toBe("moved");
    expect(movedFour.startLine).toBe(4);

    // Trailing spaces and duplicate quote occurrences choose nearest original startByte
    const dupDoc = [
      "头部\n",
      base.quote,
      "\n中间一大段占位内容".repeat(20),
      "\n",
      base.quote.replace(/\n/g, "  \n"),
    ].join("");
    const nearSecond = relocateAnchor(
      { ...base, startByte: Buffer.byteLength(dupDoc, "utf8") - 10 },
      dupDoc,
      "h-dup",
      true,
    );
    expect(nearSecond.state).toBe("moved");
    expect(nearSecond.startLine).toBeGreaterThan(10);

    const changed = relocateAnchor(
      base,
      "前言\n安全急停触发阈值固定为 40 毫秒\n激光雷达扫描周期为 20Hz\n超速立即切断伺服使能并报警\n结语",
      "h2",
      true,
    );
    expect(changed.state).toBe("changed");
    expect(changed.similarity!).toBeGreaterThanOrEqual(0.6);
    expect(changed.startLine).toBe(2);
    expect(changed.endLine).toBe(4);

    // All lines edited (no exact seed line) -> 50% token-overlap fallback still finds changed region
    const allLinesEdited = relocateAnchor(
      base,
      "前言\n安全急停触发阈值调整为 45 毫秒\n激光雷达扫描周期改为 25Hz\n超速立即切断伺服使能并报警\n结语",
      "h2b",
      true,
    );
    expect(allLinesEdited.state).toBe("changed");
    expect(allLinesEdited.similarity!).toBeGreaterThanOrEqual(0.6);

    expect(relocateAnchor(base, "完全无关的新文档内容", "h3", true).state).toBe("missing");
    expect(relocateAnchor(base, null, null, true).state).toBe("missing");
    expect(relocateAnchor(base, null, null, false).state).toBe("unverified");
  });

  it("reconciles evidence_anchors in state.sqlite without mutating Vault Markdown or triggering Git commits", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-anchor-reconcile-"));
    const vaultRoot = path.join(dir, "vault");
    const dbPath = path.join(dir, "state.sqlite");
    mkdirSync(vaultRoot, { recursive: true });
    const db = openVerifiedDatabase(dbPath);
    ensureStateSchema(db);

    try {
      const storage = new VaultStorage({ vaultRoot, db, vaultId: "v1" });
      const access = resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "owner-private" },
        write: true,
      });

      const quote = "安全急停触发阈值固定为 50 毫秒\n激光雷达扫描周期为 20Hz";
      const receipt = await storage.savePage(access, {
        requestId: "req-save-anchor-1",
        type: "concept",
        title: "急停规范",
        body: "引用外部文档中的急停阈值定义。",
        evidence: [
          {
            sourceKind: "library",
            fileId: "lib-file-1",
            path: "uploads/lib-file-1/safety.md",
            sha256: "a".repeat(64),
            startLine: 1,
            endLine: 2,
            startByte: 0,
            endByte: Buffer.byteLength(quote, "utf8"),
            quote,
          },
        ],
      });
      expect(receipt.state).toBe("published");

      const mdAbsPath = path.join(vaultRoot, "private", receipt.path);
      const mdBefore = readFileSync(mdAbsPath, "utf8");
      const gitCountBefore = Number(
        (db.prepare("SELECT count(*) AS n FROM git_jobs").get() as { n: number }).n,
      );

      db.prepare(
        `INSERT INTO evidence_anchors (
          anchor_id, partition, record_id, source_kind, source_id, path, sha256,
          start_byte, end_byte, start_line, end_line, quote, state, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "anc-1",
        "private",
        receipt.id,
        "library",
        "lib-file-1",
        "uploads/lib-file-1/safety.md",
        "a".repeat(64),
        0,
        Buffer.byteLength(quote, "utf8"),
        1,
        2,
        quote,
        "intact",
        new Date().toISOString(),
      );

      const resolver = vi.fn().mockResolvedValue({
        reachable: true,
        exists: true,
        text: "# 目录\n\n" + quote,
        sha256: "b".repeat(64),
      });

      const updated = await reconcileStoreAnchors(db, resolver);
      expect(updated).toHaveLength(1);
      expect(updated[0]!.state).toBe("moved");
      expect(updated[0]!.relocatedStartLine).toBe(3);

      // Vault Markdown and Git jobs must remain untouched
      expect(readFileSync(mdAbsPath, "utf8")).toBe(mdBefore);
      const gitCountAfter = Number(
        (db.prepare("SELECT count(*) AS n FROM git_jobs").get() as { n: number }).n,
      );
      expect(gitCountAfter).toBe(gitCountBefore);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
