import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemorySagService, type MemorySagService } from "../src/service.js";
import { GitHistory } from "../src/vault/git-history.js";

type Ctx = Parameters<MemorySagService["handlers"]["status"]>[1];

const repoRoot = path.resolve(import.meta.dirname, "..");
const bashPath = resolveBashExecutable();

function resolveBashExecutable(): string {
  if (process.platform !== "win32") {
    return "bash";
  }
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error("Git Bash not found; install Git for Windows to run backup/restore tests");
}

function toPosix(input: string): string {
  if (process.platform !== "win32") {
    return input;
  }
  return input
    .replace(/\\/g, "/")
    .replace(/^([A-Za-z]):\//, (_match, drive: string) => `/${drive.toLowerCase()}/`);
}

function runScript(relativeScript: string, args: string[]) {
  return spawnSync(bashPath, [toPosix(path.join(repoRoot, relativeScript)), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: process.env,
  });
}

function bashEval(script: string, args: string[] = []): string {
  const result = spawnSync(bashPath, ["-c", script, "bash", ...args], {
    encoding: "utf8",
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`bash failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function gitOutput(args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function toolContext(workspaceDir: string): Ctx {
  return {
    source: "tool",
    toolCallId: "tc-backup",
    tool: {
      agentId: "main",
      sessionKey: "priv:main",
      workspaceDir,
      sandboxed: false,
      memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
    },
  } as Ctx;
}

function adminContext(): Ctx {
  return {
    source: "session-action",
    action: { client: { scopes: ["operator.admin"] } },
  } as Ctx;
}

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

async function drainGitHistory(vaultId: string, stateDir: string): Promise<void> {
  const storeDir = path.join(stateDir, "memory-sag", "stores", vaultId);
  const db = new DatabaseSync(path.join(storeDir, "state.sqlite"));
  try {
    await GitHistory.commitOutbox(path.join(storeDir, "vault"), db, "private");
  } finally {
    db.close();
  }
}

describe("backup and restore scripts", () => {
  const root = mkdtempSync(path.join(tmpdir(), "sag-backup-restore-"));
  const stateDir = path.join(root, "state");
  const workspaceDir = path.join(root, "workspace");
  const configPath = path.join(stateDir, "openclaw.json");
  const outDir = path.join(root, "out");
  let vaultId = "";
  let archive = "";
  let expectedRecordIds: string[] = [];
  let expectedLibraryFileId = "";
  let expectedGitCommits = 0;
  let expectedCheckpoints = "";

  beforeAll(async () => {
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(
      path.join(workspaceDir, "backup-guide.md"),
      "# 备份指南\n急停周期为 50 毫秒。\n",
      "utf8",
    );
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          plugins: {
            slots: { memory: "memory-sag" },
            entries: {
              "memory-sag": {
                enabled: true,
                config: { operatorRead: true, writesEnabled: true },
              },
            },
          },
          otherPlugin: { keep: true },
        },
        null,
        2,
      ),
      "utf8",
    );

    const service = makeService(stateDir);
    const tool = toolContext(workspaceDir);
    const admin = adminContext();
    try {
      await service.handlers.save_page(
        {
          requestId: "req-backup-page-1",
          type: "concept",
          title: "备份页面一",
          body: "急停周期为 50 毫秒。",
        },
        tool,
      );
      await service.handlers.save_page(
        {
          requestId: "req-backup-page-2",
          type: "person",
          title: "备份页面二",
          body: "Alice 负责备份验证。",
        },
        tool,
      );
      await service.handlers.remember(
        {
          requestId: "req-backup-claim-1",
          items: [
            {
              kind: "fact",
              text: "备份包含 Vault 与 Library。",
              occurred_at: "2026-12-01",
            },
          ],
        },
        tool,
      );
      const libraryFile = await service.handlers.library_attach_file(
        { filePath: "backup-guide.md" },
        tool,
      );
      expectedLibraryFileId = libraryFile.fileId;

      const status = await service.handlers.status({}, admin);
      vaultId = status.vaultId!;
      expectedRecordIds = (await service.handlers.records({ limit: 100 }, admin)).records
        .map((record) => record.id)
        .sort();
    } finally {
      await service.dispose();
    }

    await drainGitHistory(vaultId, stateDir);
    const vaultDir = path.join(stateDir, "memory-sag", "stores", vaultId, "vault");
    expectedGitCommits = Number(gitOutput(["-C", vaultDir, "rev-list", "--count", "HEAD"]));
    expectedCheckpoints = gitOutput(["-C", vaultDir, "for-each-ref", "refs/sag/checkpoints"]);
    expect(expectedGitCommits).toBeGreaterThan(0);
    expect(expectedCheckpoints.length).toBeGreaterThan(0);
  }, 60_000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("writes a timestamped archive with a verifiable SHA-256 and manifest", () => {
    const result = runScript("scripts/backup.sh", [
      "--state-dir",
      toPosix(stateDir),
      "--config",
      toPosix(configPath),
      "--out-dir",
      toPosix(outDir),
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/SHA256: [a-f0-9]{64}/);

    const names = readdirSync(outDir);
    const archiveName = names.find((name) => /^memory-sag-backup-\d{8}T\d{6}Z\.tar\.gz$/.test(name));
    expect(archiveName).toBeDefined();
    archive = path.join(outDir, archiveName!);
    const checksumPath = `${archive}.sha256`;
    expect(existsSync(checksumPath)).toBe(true);

    const actualHash = createHash("sha256").update(readFileSync(archive)).digest("hex");
    const sidecarHash = readFileSync(checksumPath, "utf8").trim().split(/\s+/)[0];
    expect(sidecarHash).toBe(actualHash);

    const manifest = JSON.parse(
      bashEval('tar -xOzf "$1" ./manifest.json', [toPosix(archive)]),
    ) as {
      schemaVersion: number;
      sqliteSnapshotMethod: string;
      hasConfig: boolean;
      stores: Array<{ vaultId: string; gitHead: string | null }>;
    };
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.sqliteSnapshotMethod).toMatch(/^(sqlite3|node-vacuum|raw-copy)$/);
    expect(manifest.hasConfig).toBe(true);
    expect(manifest.stores.map((store) => store.vaultId)).toEqual([vaultId]);
    expect(typeof manifest.stores[0]!.gitHead).toBe("string");
    expect(manifest.stores[0]!.gitHead).toMatch(/^[a-f0-9]{40}$/);
  }, 60_000);

  it("round-trips Vault records, Library files, Git history and config", async () => {
    const targetState = path.join(root, "target");
    const targetConfig = path.join(targetState, "openclaw.json");
    const result = runScript("scripts/restore.sh", [
      "--archive",
      toPosix(archive),
      "--state-dir",
      toPosix(targetState),
      "--config",
      toPosix(targetConfig),
    ]);
    expect(result.status, result.stderr).toBe(0);

    const sentinel = path.join(targetState, "memory-sag", "registry.id");
    expect(lstatSync(sentinel).isFile()).toBe(true);
    expect(lstatSync(sentinel).nlink).toBe(1);
    expect(readFileSync(targetConfig)).toEqual(readFileSync(configPath));

    const restoredVault = path.join(targetState, "memory-sag", "stores", vaultId, "vault");
    expect(Number(gitOutput(["-C", restoredVault, "rev-list", "--count", "HEAD"]))).toBe(
      expectedGitCommits,
    );
    expect(gitOutput(["-C", restoredVault, "for-each-ref", "refs/sag/checkpoints"])).toBe(
      expectedCheckpoints,
    );

    const service = makeService(targetState);
    try {
      const records = (await service.handlers.records({ limit: 100 }, adminContext())).records;
      expect(records.map((record) => record.id).sort()).toEqual(expectedRecordIds);
      const library = await service.handlers.library_list({}, adminContext());
      expect(library.files.map((file) => file.fileId)).toContain(expectedLibraryFileId);
    } finally {
      await service.dispose();
    }
  }, 60_000);

  it("refuses an existing target without --force and keeps the previous copy with it", () => {
    const targetState = path.join(root, "target");
    const sentinel = path.join(targetState, "memory-sag", "registry.id");
    const before = readFileSync(sentinel, "utf8");

    const refused = runScript("scripts/restore.sh", [
      "--archive",
      toPosix(archive),
      "--state-dir",
      toPosix(targetState),
    ]);
    expect(refused.status).not.toBe(0);
    expect(readFileSync(sentinel, "utf8")).toBe(before);

    const forced = runScript("scripts/restore.sh", [
      "--archive",
      toPosix(archive),
      "--state-dir",
      toPosix(targetState),
      "--force",
    ]);
    expect(forced.status, forced.stderr).toBe(0);
    expect(
      readdirSync(targetState).some((name) => name.startsWith("memory-sag.pre-restore.")),
    ).toBe(true);
  }, 60_000);

  it("rejects a tampered archive or checksum without touching the target", () => {
    const tampered = path.join(root, "tampered.tar.gz");
    const checksum = `${tampered}.sha256`;
    const bytes = readFileSync(archive);
    bytes[Math.floor(bytes.length / 2)] = bytes[Math.floor(bytes.length / 2)] ^ 0xff;
    writeFileSync(tampered, bytes);
    writeFileSync(
      checksum,
      `${createHash("sha256").update(readFileSync(archive)).digest("hex")}  tampered.tar.gz\n`,
      "utf8",
    );

    const targetState = path.join(root, "tampered-target");
    const result = runScript("scripts/restore.sh", [
      "--archive",
      toPosix(tampered),
      "--state-dir",
      toPosix(targetState),
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/SHA-256 mismatch/);
    expect(existsSync(path.join(targetState, "memory-sag"))).toBe(false);
  }, 60_000);

  it("protects an existing config unless --restore-config --force is given", () => {
    const targetState = path.join(root, "target");
    const targetConfig = path.join(targetState, "openclaw.json");
    const modified = JSON.stringify({ replacedByTest: true }, null, 2);
    writeFileSync(targetConfig, modified, "utf8");

    const kept = runScript("scripts/restore.sh", [
      "--archive",
      toPosix(archive),
      "--state-dir",
      toPosix(targetState),
      "--force",
    ]);
    expect(kept.status, kept.stderr).toBe(0);
    expect(readFileSync(targetConfig, "utf8")).toBe(modified);

    const replaced = runScript("scripts/restore.sh", [
      "--archive",
      toPosix(archive),
      "--state-dir",
      toPosix(targetState),
      "--force",
      "--restore-config",
    ]);
    expect(replaced.status, replaced.stderr).toBe(0);
    expect(readFileSync(targetConfig)).toEqual(readFileSync(configPath));
    expect(
      readdirSync(targetState).some((name) => name.startsWith("openclaw.json.pre-restore.")),
    ).toBe(true);
  }, 60_000);

  it("--dry-run verifies without creating the target directory", () => {
    const dryState = path.join(root, "dry-state");
    const result = runScript("scripts/restore.sh", [
      "--archive",
      toPosix(archive),
      "--state-dir",
      toPosix(dryState),
      "--dry-run",
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(path.join(dryState, "memory-sag"))).toBe(false);
  }, 60_000);
});
