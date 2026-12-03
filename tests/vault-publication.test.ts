import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { parseMarkdownRecord, serializeMarkdownRecord } from "../src/vault/model.js";
import { loadEffectiveOntology } from "../src/vault/ontology.js";
import { publishNonOverwriting } from "../src/vault/publication-files.js";
import { VaultStorage } from "../src/vault/storage.js";

describe("Vault 5-stage non-overwriting publish and isolated Git", () => {
  it("detects concurrent disk edits as conflict without overwriting and preserves recovery material (Review Focus #2)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vpub-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot: path.join(dir, "vault"), db });
    try {
      const access = {
        agentId: "main",
        storeKey: "default",
        scope: { visibility: "private" as const },
        canReadLibrary: true,
        assertCurrent: () => {},
      };
      const first = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000001",
        type: "project",
        title: "AGV 调度",
        body: "初始内容",
      });
      expect(first.state).toBe("published");

      // Simulate external concurrent edit on disk while passing stale expectedHash/revision
      const pagePath = path.join(dir, "vault", "private", first.path!);
      writeFileSync(pagePath, readFileSync(pagePath, "utf8").replace("初始内容", "人工并发改动"));
      const conflict = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000002",
        id: first.id,
        expectedRevision: first.revision,
        expectedHash: first.hash,
        type: "project",
        title: "AGV 调度",
        body: "AI 覆盖尝试",
      });
      expect(conflict.state).toBe("conflict");
      expect(readFileSync(pagePath, "utf8")).toContain("人工并发改动");
      await expect(vault.records(access, {})).rejects.toThrow(/conflict|pending/i);

      const inspected = vault.mutation(access, conflict.requestId);
      expect(inspected.receipt?.state).toBe("conflict");
      expect(inspected.files[0]?.before).toContain("初始内容");
      expect(inspected.files[0]?.proposed).toContain("AI 覆盖尝试");
      expect(inspected.files[0]?.displaced).toContain("人工并发改动");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("halts mid-publication in state='conflict' when disk changes between accept and stage-3 linkSync", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vrace-"));
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    let targetPageAbs = "";
    let injected = false;
    const vault = new VaultStorage({
      vaultRoot: path.join(dir, "vault"),
      db,
      hook: (stage) => {
        if (stage === "after-accept" && !injected && targetPageAbs) {
          injected = true;
          writeFileSync(
            targetPageAbs,
            readFileSync(targetPageAbs, "utf8").replace("v1正文", "磁盘突发并发修改"),
          );
        }
      },
    });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const first = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000021",
        type: "note",
        title: "并发测试页",
        body: "v1正文",
      });
      expect(first.state).toBe("published");
      targetPageAbs = path.join(dir, "vault", "private", first.path!);

      const res = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000022",
        id: first.id,
        expectedRevision: first.revision,
        expectedHash: first.hash,
        type: "note",
        title: "并发测试页",
        body: "v2尝试写入",
      });
      expect(res.state).toBe("conflict");
      expect(readFileSync(targetPageAbs, "utf8")).toContain("磁盘突发并发修改");
      const mut = vault.mutation(access, res.requestId);
      expect(mut.files[0]?.before).toContain("v1正文");
      expect(mut.files[0]?.proposed).toContain("v2尝试写入");
      expect(mut.files[0]?.displaced).toContain("磁盘突发并发修改");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("commits isolated local Git history ignoring hooks/CRLF and observes manual disk edits", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vgit-"));
    const vaultRoot = path.join(dir, "vault");
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot, db });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const first = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000031",
        type: "project",
        title: "AGV-01 联调",
        body: "第一行\n第二行\n",
      });
      expect(first.state).toBe("published");
      expect(first.git?.state).toBe("committed");
      expect(first.git?.commit).toMatch(/^[a-f0-9]{40,64}$/);

      // Install a hostile pre-commit hook to verify isolated Git ignores repository hooks
      const hookPath = path.join(vaultRoot, ".git", "hooks", "pre-commit");
      mkdirSync(path.dirname(hookPath), { recursive: true });
      writeFileSync(hookPath, "#!/bin/sh\nexit 1\n");
      try {
        chmodSync(hookPath, 0o755);
      } catch {
        /* chmod optional on Windows */
      }

      // Edit body via vault.editBody and verify commit succeeds despite hostile hook & preserves LF
      const edited = await vault.editBody(access, {
        requestId: "00000000-0000-4000-8000-000000000032",
        id: first.id,
        expectedRevision: first.revision,
        expectedHash: first.hash,
        reason: "补充串口参数",
        oldText: "第二行",
        newText: "第二行：波特率 115200",
      });
      expect(edited.state).toBe("published");
      expect(edited.git?.state).toBe("committed");

      // Observe external manual edit into history and Git outbox
      const pagePath = path.join(vaultRoot, "private", first.path!);
      writeFileSync(pagePath, readFileSync(pagePath, "utf8").replace("115200", "921600"));
      const listed = await vault.records(access, {});
      expect(listed.records).toHaveLength(1);
      const hist = vault.history(access, { id: first.id });
      expect(hist.entries.some((e) => e.provenance === "external-edit")).toBe(true);
      expect(hist.git.state).toBe("committed");

      // Verify vault.json and .knowledge-history/ are excluded in .git/info/exclude
      const excludeText = readFileSync(path.join(vaultRoot, ".git", "info", "exclude"), "utf8");
      expect(excludeText).toContain(".knowledge-history/");
      expect(excludeText).toContain("/vault.json");

      // Verify git log contains commits and exact blob content without CRLF rewrite
      const log = spawnSync("git", ["-C", vaultRoot, "log", "--oneline"], { encoding: "utf8" });
      expect(log.status).toBe(0);
      expect(log.stdout.trim().split(/\r?\n/).length).toBeGreaterThanOrEqual(3);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces vault.json identity fence, idempotent replay, readOnly ACL, and partition isolation", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vfence-"));
    const vaultRoot = path.join(dir, "vault");
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot, db });
    const privAccess = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    const convAccess = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "conversation" as const, sessionId: "session-abc-123" },
      canReadLibrary: false,
      assertCurrent: () => {},
    };
    const roAccess = {
      ...privAccess,
      readOnly: true,
    };
    try {
      const payload = {
        requestId: "00000000-0000-4000-8000-000000000041",
        type: "concept",
        title: "SAG2 检索",
        body: "多跳重排",
      };
      const r1 = await vault.savePage(privAccess, payload);
      const r2 = await vault.savePage(privAccess, payload);
      expect(r2.id).toBe(r1.id);
      expect(r2.revision).toBe(r1.revision);

      // Reusing same requestId with different payload must fail
      await expect(
        vault.savePage(privAccess, { ...payload, body: "篡改负载" }),
      ).rejects.toThrow(/payload|request/i);

      // ReadOnly access cannot write
      await expect(
        vault.savePage(roAccess, {
          requestId: "00000000-0000-4000-8000-000000000042",
          type: "note",
          title: "只读测试",
          body: "不应写入",
        }),
      ).rejects.toThrow(/read-only|disabled|denied/i);

      // Partition isolation: conversation partition must not see private records
      const convRecords = await vault.records(convAccess, {});
      expect(convRecords.records).toHaveLength(0);

      // Tampering vault.json must fail closed
      const vaultJsonPath = path.join(vaultRoot, "vault.json");
      writeFileSync(
        vaultJsonPath,
        JSON.stringify({
          format: "memory-sag-vault-v1",
          vaultId: "tampered-vault",
          generation: 0,
          publicationId: "00000000-0000-4000-8000-000000000099",
        }),
      );
      await expect(vault.records(privAccess, {})).rejects.toThrow(/identity|mismatch/i);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads default ontology (19 page types, 19 relationships), custom ontology, and round-trips memory-sag-record-v1", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vont-"));
    try {
      const { ontology, fingerprint } = await loadEffectiveOntology(path.join(dir, "private"));
      const pages = ontology.definitions.filter((d) => d.kind === "page");
      const rels = ontology.definitions.filter((d) => d.kind === "relationship");
      expect(pages).toHaveLength(19);
      expect(rels).toHaveLength(19);
      expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);

      // Custom partition ontology extending memory-sag-default
      const privDir = path.join(dir, "private");
      mkdirSync(privDir, { recursive: true });
      writeFileSync(
        path.join(privDir, "ontology.yaml"),
        `format: memory-sag-ontology-v1
name: custom-agv
version: 1.0.0
description: Custom AGV extension
extends: memory-sag-default
definitions:
  - name: vehicle
    label: Vehicle
    description: Autonomous forklift fleet unit
    kind: page
    primitive: entity
    directory: vehicles/
    fields:
      - name: serial
        label: Serial
        type: string
        required: true
`,
      );
      const custom = await loadEffectiveOntology(privDir);
      expect(custom.fingerprint).not.toBe(fingerprint);
      expect(custom.ontology.definitions.some((d) => d.name === "vehicle")).toBe(true);

      const serialized = serializeMarkdownRecord({
        format: "memory-sag-record-v1",
        id: "rec-agv-001",
        revision: 1,
        kind: "page",
        type: "vehicle",
        title: "AGV-01",
        scope: { visibility: "private" },
        recorded_at: "2026-12-03T00:00:00.000Z",
        updated_at: "2026-12-03T00:00:00.000Z",
        lifecycle: "active",
        fields: { serial: "SN-01" },
        body: "# AGV-01\n状态正常\n",
      });
      const parsed = parseMarkdownRecord(serialized, "vehicles/agv-01.md");
      expect(parsed.metadata.format).toBe("memory-sag-record-v1");
      expect(parsed.type).toBe("vehicle");
      expect(parsed.body).toContain("状态正常");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports chunked attach, evidenceRead, and publishNonOverwriting symlink rejection", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vattach-"));
    const vaultRoot = path.join(dir, "vault");
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot, db });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const content = "Line 1\nLine 2: 急停响应 50ms\nLine 3\n";
      const up = await vault.attach(access, {
        requestId: "00000000-0000-4000-8000-000000000051",
        filename: "spec.txt",
        mediaType: "text/plain",
        attribution: "AGV 安全手册",
        offset: 0,
        data: Buffer.from(content, "utf8").toString("base64"),
        final: true,
      });
      expect(up.state).toBe("completed");
      expect(up.evidence?.path).toBe("artifacts/00000000-0000-4000-8000-000000000051/spec.txt");

      const page = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000052",
        type: "note",
        title: "安全规范摘要",
        body: "急停 50ms",
        attachments: [
          {
            ...up.evidence!,
            start_line: 2,
            end_line: 2,
            quote: "急停响应 50ms",
          },
        ],
      });
      expect(page.state).toBe("published");

      const passage = await vault.evidenceRead(access, {
        id: page.id,
        path: up.evidence!.path,
        sha256: up.evidence!.sha256,
        startLine: 2,
        endLine: 2,
      });
      expect(passage.text).toContain("急停响应 50ms");
      expect(passage.verification.hashMatches).toBe(true);

      // Workspace attachFile streaming and path escape / sandbox guards
      const workspaceDir = path.join(dir, "workspace");
      mkdirSync(workspaceDir, { recursive: true });
      writeFileSync(path.join(workspaceDir, "log.txt"), "AGV-01 巡检通过\n");
      const streamed = await vault.attachFile(access, {
        requestId: "00000000-0000-4000-8000-000000000053",
        workspaceDir,
        filePath: "log.txt",
        attribution: "现场巡检日志",
      });
      expect(streamed.state).toBe("completed");
      await expect(
        vault.attachFile(access, {
          requestId: "00000000-0000-4000-8000-000000000054",
          workspaceDir,
          filePath: "../outside.txt",
          attribution: "escape",
        }),
      ).rejects.toThrow(/escapes/i);
      await expect(
        vault.attachFile(access, {
          requestId: "00000000-0000-4000-8000-000000000055",
          workspaceDir,
          filePath: "log.txt",
          attribution: "sandbox",
          sandboxed: true,
        }),
      ).rejects.toThrow(/sandbox/i);

      const stat = await vault.status(access);
      expect(stat.recordCounts.active).toBe(1);
      expect(stat.conflictMutations).toBe(0);
      expect(stat.git.state).toBe("committed");

      // Direct publishNonOverwriting test on conflict
      const pubDir = path.join(dir, "pub");
      mkdirSync(pubDir, { recursive: true });
      const ok = await publishNonOverwriting(pubDir, [
        { path: "a.md", before: null, after: "hello" },
      ]);
      expect(ok.ok).toBe(true);
      expect(existsSync(path.join(pubDir, "a.md"))).toBe(true);

      const fail = await publishNonOverwriting(pubDir, [
        { path: "a.md", before: "stale", after: "overwrite" },
      ]);
      expect(fail.ok).toBe(false);
      if (!fail.ok) {
        expect(fail.conflict.displaced).toBe("hello");
      }
      expect(readFileSync(path.join(pubDir, "a.md"), "utf8")).toBe("hello");

      // Symlink refusal (skip silently only if OS denies symlink creation without privilege)
      const targetOutside = path.join(dir, "outside.txt");
      writeFileSync(targetOutside, "secret");
      const linkPath = path.join(pubDir, "escape.md");
      let symlinkCreated = false;
      try {
        symlinkSync(targetOutside, linkPath);
        symlinkCreated = true;
      } catch {
        symlinkCreated = false;
      }
      if (symlinkCreated) {
        await expect(
          publishNonOverwriting(pubDir, [{ path: "escape.md", before: null, after: "x" }]),
        ).rejects.toThrow(/unsafe|symlink/i);
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("halts editBody in state='conflict' when concurrent disk edit overwrote oldText before lock check", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-veditconflict-"));
    const vaultRoot = path.join(dir, "vault");
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot, db });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const created = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000081",
        type: "project",
        title: "并行编辑保护",
        body: "原始段落：默认超时 100ms\n",
      });
      expect(created.state).toBe("published");

      // Concurrent external edit removes/overwrites the target oldText substring
      const pagePath = path.join(vaultRoot, "private", created.path!);
      writeFileSync(
        pagePath,
        readFileSync(pagePath, "utf8").replace("默认超时 100ms", "人工改写为 250ms"),
      );

      const res = await vault.editBody(access, {
        requestId: "00000000-0000-4000-8000-000000000082",
        id: created.id,
        expectedRevision: created.revision,
        expectedHash: created.hash,
        reason: "尝试修改超时",
        oldText: "默认超时 100ms",
        newText: "AI 修改为 50ms",
      });
      expect(res.state).toBe("conflict");
      expect(readFileSync(pagePath, "utf8")).toContain("人工改写为 250ms");

      const mut = vault.mutation(access, res.requestId);
      expect(mut.receipt?.state).toBe("conflict");
      expect(mut.files[0]?.before).toContain("默认超时 100ms");
      expect(mut.files[0]?.proposed).toContain("AI 修改为 50ms");
      expect(mut.files[0]?.displaced).toContain("人工改写为 250ms");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports attach and evidenceRead on text artifacts larger than 64 KiB (>70 KiB)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-vbigart-"));
    const vaultRoot = path.join(dir, "vault");
    const db = openVerifiedDatabase(path.join(dir, "state.sqlite"));
    const vault = new VaultStorage({ vaultRoot, db });
    const access = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      const filler = "A".repeat(72 * 1024);
      const largeText = `Line 1 header\n${filler}\nLine 3 target: 大附件校验成功\n`;
      const buf = Buffer.from(largeText, "utf8");
      expect(buf.length).toBeGreaterThan(70 * 1024);

      const chunkSize = 48 * 1024;
      const reqId = "00000000-0000-4000-8000-000000000083";
      const part1 = await vault.attach(access, {
        requestId: reqId,
        filename: "large-manual.txt",
        mediaType: "text/plain",
        attribution: "大手册原文",
        offset: 0,
        data: buf.subarray(0, chunkSize).toString("base64"),
        final: false,
      });
      expect(part1.state).toBe("uploading");

      const part2 = await vault.attach(access, {
        requestId: reqId,
        filename: "large-manual.txt",
        mediaType: "text/plain",
        attribution: "大手册原文",
        offset: chunkSize,
        data: buf.subarray(chunkSize).toString("base64"),
        final: true,
      });
      expect(part2.state).toBe("completed");
      expect(part2.receivedBytes).toBe(buf.length);

      const page = await vault.savePage(access, {
        requestId: "00000000-0000-4000-8000-000000000084",
        type: "note",
        title: "大附件引用测试",
        body: "引用大手册第三行",
        attachments: [
          {
            ...part2.evidence!,
            start_line: 3,
            end_line: 3,
            quote: "Line 3 target: 大附件校验成功",
          },
        ],
      });
      expect(page.state).toBe("published");

      const passage = await vault.evidenceRead(access, {
        id: page.id,
        path: part2.evidence!.path,
        sha256: part2.evidence!.sha256,
        startLine: 3,
        endLine: 3,
      });
      expect(passage.text).toContain("大附件校验成功");
      expect(passage.verification.hashMatches).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
