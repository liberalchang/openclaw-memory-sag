import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openVerifiedDatabase, tableExists } from "../src/host-compat/sqlite.js";
import { ensureStateSchema } from "../src/storage/state-schema.js";
import { checkPageBodyBudget, computeEligibleVaultRecords } from "../src/vault/lifecycle.js";
import { parseMarkdownRecord, serializeMarkdownRecord, type LoadedRecord } from "../src/vault/model.js";
import { VaultScanner } from "../src/vault/scanner.js";
import { VaultStorage } from "../src/vault/storage.js";

describe("Vault lifecycle: withdrawal tombstone, transitive pruning, and correction", () => {
  it("prevents withdrawn records from resurrecting via disk restore and prunes dependent claims", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vlife-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const p = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000010",
        type: "person",
        title: "张三",
        body: "工程师",
      });
      const c = await vault.remember(access, {
        requestId: "00000000-0000-4000-8000-000000000011",
        items: [{ kind: "decision", text: "张三负责导航联调", entities: [p.id!] }],
      });
      const claimId = c.recordIds![0]!;
      const savedPageRaw = await vault.readRawFile(access, p.path!);

      await vault.withdraw(access, {
        requestId: "00000000-0000-4000-8000-000000000012",
        id: p.id!,
        reason: "已离职清理",
      });
      // Restore original file externally on disk — tombstone must still keep it and dependent claim excluded!
      writeFileSync(path.join(dir, "vault", "private", p.path!), savedPageRaw);
      const list = await vault.records(access, {});
      expect(list.records.map((r) => r.id)).not.toContain(p.id);
      expect(list.records.map((r) => r.id)).not.toContain(claimId);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports atomic correct(), supersedes original claim, and excludes superseded claim from current reads", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vcorr-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const p = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000061",
        type: "project",
        title: "AGV-02",
        body: "冷库叉车项目",
      });
      const remembered = await vault.remember(access, {
        requestId: "00000000-0000-4000-8000-000000000062",
        items: [{ kind: "fact", text: "急停阈值为 80 毫秒", entities: [p.id!] }],
      });
      const oldId = remembered.recordIds![0]!;
      const oldRec = await vault.record(access, { id: oldId });
      expect(oldRec.record).not.toBeNull();

      const corrected = await vault.correct(access, {
        requestId: "00000000-0000-4000-8000-000000000063",
        id: oldId,
        expectedRevision: oldRec.record!.revision,
        expectedHash: oldRec.record!.hash,
        reason: "依据新版安全规范更正为 50 毫秒",
        replacement: {
          kind: "claim",
          claim_kind: "fact",
          assertion_origin: "source",
          title: "急停阈值为 50 毫秒",
          body: "急停阈值为 50 毫秒",
          entities: [p.id!],
        },
      });
      expect(corrected.state).toBe("published");
      expect(corrected.targetId).toBe(oldId);
      expect(corrected.replacementId).toBeTruthy();

      const active = await vault.records(access, {});
      expect(active.records.map((r) => r.id)).not.toContain(oldId);
      expect(active.records.map((r) => r.id)).toContain(corrected.replacementId);

      const all = await vault.records(access, { lifecycle: "all" });
      const oldAfter = all.records.find((r) => r.id === oldId);
      expect(oldAfter?.lifecycle).toBe("superseded");

      const conns = await vault.connections(access, { id: p.id });
      expect(conns.connections.map((x) => x.id)).toContain(corrected.replacementId);
      expect(conns.connections.map((x) => x.id)).not.toContain(oldId);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces Hub (12,000 chars) and normal (24,000 chars) page body budgets and ratchet rule", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vbudget-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      // Normal page: 24,000 OK, 24,001 rejected
      const okNormal = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000071",
        type: "note",
        title: "普通页上限",
        body: "# 第一节\n" + "a".repeat(23_990),
      });
      expect(okNormal.state).toBe("published");

      const overNormal = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000072",
        type: "note",
        title: "超限普通页",
        body: "# 很大章节\n" + "b".repeat(24_050),
      });
      expect(overNormal.state).toBe("rejected");
      expect(overNormal.budget?.limit).toBe(24_000);

      // Hub page detection (>= 20 pages, >= 10 distinct links, >= 90th percentile) -> 12,000 limit
      const makePage = (id: string, title: string, body: string): LoadedRecord => {
        const raw = serializeMarkdownRecord({
          format: "memory-sag-record-v1",
          id,
          revision: 1,
          kind: "page",
          type: "note",
          title,
          scope: { visibility: "private" },
          recorded_at: "2026-12-03T00:00:00.000Z",
          updated_at: "2026-12-03T00:00:00.000Z",
          lifecycle: "active",
          body,
        });
        return parseMarkdownRecord(raw, `notes/${id}.md`);
      };
      const others = Array.from({ length: 20 }, (_, i) =>
        makePage(`page-other-${String(i).padStart(2, "0")}`, `Other ${i}`, `Body ${i}`),
      );
      const hubLinks = others
        .slice(0, 12)
        .map((r) => `[[${r.id}|${r.title}]]`)
        .join(" ");
      const hubPage = makePage("page-hub-001", "Hub Page", `${hubLinks}\n# Huge\n${"x".repeat(500)}`);
      const allRecords = [hubPage, ...others];

      expect(checkPageBodyBudget(allRecords, hubPage.id, "short").ok).toBe(true);
      const hubFail = checkPageBodyBudget(
        allRecords,
        hubPage.id,
        `${hubLinks}\n# Huge Section\n${"x".repeat(12_100)}`,
      );
      expect(hubFail.ok).toBe(false);
      if (!hubFail.ok) {
        expect(hubFail.limit).toBe(12_000);
        expect(hubFail.largestSections[0]?.heading).toBe("Huge Section");
      }

      // Ratchet rule: shrinking an already-oversized page always passes
      const oversizedHub = makePage(
        "page-hub-002",
        "Oversized Hub",
        `${hubLinks}\n# Big\n${"y".repeat(15_000)}`,
      );
      expect(
        checkPageBodyBudget(
          [oversizedHub, ...others],
          oversizedHub.id,
          `${hubLinks}\n# Big\n${"y".repeat(13_000)}`,
        ).ok,
      ).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("initializes unified state-schema v1, scans two-level cache, and resolves merge redirects & transitive pruning", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vscan-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    ensureStateSchema(db);
    for (const table of [
      "identities",
      "mutations",
      "history",
      "observations",
      "git_jobs",
      "git_files",
      "attachment_uploads",
      "attachment_chunks",
      "lifecycle_guards",
      "withdrawals",
    ]) {
      expect(tableExists(db, table)).toBe(true);
    }

    const partDir = path.join(dir, "vault", "private");
    mkdirSync(path.join(partDir, "people"), { recursive: true });
    mkdirSync(path.join(partDir, "claims"), { recursive: true });

    const makeRec = (id: string, extra: Record<string, unknown>, body: string, rel: string) => {
      const raw = serializeMarkdownRecord({
        format: "memory-sag-record-v1",
        id,
        revision: 1,
        kind: "page",
        type: "person",
        title: id,
        scope: { visibility: "private" },
        recorded_at: "2026-12-03T00:00:00.000Z",
        updated_at: "2026-12-03T00:00:00.000Z",
        lifecycle: "active",
        ...extra,
        body,
      });
      writeFileSync(path.join(partDir, rel), raw);
    };

    try {
      makeRec("person-survivor", { title: "王五" }, "主档", "people/wangwu.md");
      makeRec(
        "person-merged",
        { title: "王五别名", lifecycle: "merged", merged_into: "person-survivor" },
        "已合并",
        "people/wangwu-old.md",
      );
      makeRec(
        "claim-redirected",
        {
          kind: "claim",
          type: undefined,
          title: "王五负责标定",
          claim_kind: "fact",
          assertion_origin: "source",
          attribution: "会议纪要",
          entities: ["person-merged"],
          evidence: [
            {
              sourceKind: "library",
              fileId: "lib-1",
              path: "docs/cal.md",
              sha256: "a".repeat(64),
              startLine: 1,
              endLine: 2,
              quote: "王五负责标定",
            },
          ],
        },
        "王五负责标定",
        "claims/c1.md",
      );

      const scanner = new VaultScanner();
      const s1 = await scanner.scan(partDir);
      const s2 = await scanner.scan(partDir);
      expect(s1.treeStamp).toBe(s2.treeStamp);
      expect(s1.records).toHaveLength(3);

      const eligible = computeEligibleVaultRecords(s1.records, new Set(), false);
      const redirectedClaim = eligible.find((r) => r.id === "claim-redirected");
      expect(redirectedClaim).toBeTruthy();
      expect(redirectedClaim?.metadata.entities).toEqual(["person-survivor"]);
      expect(redirectedClaim?.redirected).toEqual({ "person-merged": "person-survivor" });

      // Withdrawing survivor transitively prunes claim citing merged page
      const afterWithdraw = computeEligibleVaultRecords(
        s1.records,
        new Set(["person-survivor"]),
        false,
      );
      expect(afterWithdraw).toHaveLength(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("computes inbound backlinks in VaultStorage.connections() for wikilinks and relative markdown links", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vbacklinks-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const target = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000091",
        type: "project",
        title: "目标项目",
        body: "主项目正文",
      });
      const wikiLinker = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000092",
        type: "note",
        title: "Wikilink 引用页",
        body: `参考 [[${target.id}|目标项目]] 的设计。`,
      });
      const mdLinker = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000093",
        type: "person",
        title: "李四",
        body: `负责 [项目文档](../${target.path}) 的维护。`,
      });

      const backlinks = await vault.connections(access, {
        id: target.id,
        direction: "backlinks",
      });
      expect(backlinks.connections.map((c) => c.id).sort()).toEqual(
        [wikiLinker.id, mdLinker.id].sort(),
      );

      const outbound = await vault.connections(access, {
        id: mdLinker.id,
        direction: "links",
      });
      expect(outbound.connections.map((c) => c.id)).toEqual([target.id]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
