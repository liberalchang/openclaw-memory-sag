import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "..");
const scriptPath = path.join(repoRoot, "scripts", "audit-startup-logs.sh");
const bashPath = resolveBashExecutable();
const tempDirs: string[] = [];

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
  throw new Error("Git Bash not found; install Git for Windows to run the audit tests");
}

function toPosix(input: string): string {
  if (process.platform !== "win32") {
    return input;
  }
  return input
    .replace(/\\/g, "/")
    .replace(/^([A-Za-z]):\//, (_match, drive: string) => `/${drive.toLowerCase()}/`);
}

function makeLogDir(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-audit-logs-"));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(dir, name);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, "utf8");
  }
  return dir;
}

function runAudit(args: string[]) {
  return spawnSync(bashPath, [toPosix(scriptPath), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: process.env,
  });
}

function runText(logDir: string, extra: string[] = []) {
  return runAudit(["--log-dir", toPosix(logDir), "--now", "2026-12-12", ...extra]);
}

function coldStarts(count: number, prefix = "2026-12-01T08:00:00Z"): string {
  const lines: string[] = [];
  for (let index = 0; index < count; index += 1) {
    lines.push(`${prefix} Starting OpenClaw Gateway (boot ${index + 1})`);
  }
  return `${lines.join("\n")}\n`;
}

afterAll(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("audit-startup-logs.sh", () => {
  it("is Bash 3.2 compatible with LF line endings", () => {
    const source = readFileSync(scriptPath);
    const text = source.toString("utf8");
    expect(source.includes(Buffer.from("\r"))).toBe(false);
    expect(text).not.toMatch(/declare\s+-A/);
    expect(text).not.toMatch(/\$\{[A-Za-z_][A-Za-z0-9_]*,,\}/);
    expect(text).not.toMatch(/\b(mapfile|readarray)\b/);
    expect(text).not.toMatch(/&>>/);
    expect(text).not.toMatch(/\[\[[^\]]*=~/);
    const syntax = spawnSync(bashPath, ["-n", toPosix(scriptPath)], { encoding: "utf8" });
    expect(syntax.status, syntax.stderr).toBe(0);
  });

  it("passes when cold starts meet the target and no errors exist", () => {
    const dir = makeLogDir({
      "gateway.log": `${coldStarts(6)}\n2026-12-02 08:00:00 gateway starting (hot reload noop)\n`,
      "events.jsonl": coldStarts(4, "2026-12-03 09:00:00"),
    });
    const result = runText(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Cold starts:\s+10\s+\(target >= 10: OK\)/);
    expect(result.stdout).toMatch(/uncaught_exception:\s+0\s+\(target == 0: OK\)/);
    expect(result.stdout).toMatch(/OPENCLAW_RESTART_ABORT: 0\s+\(last: none;/);
    expect(result.stdout).toMatch(/Overall: PASS/);
    expect(result.stdout).toMatch(/2 files scanned/);
  });

  it("reports INSUFFICIENT when too few cold starts were observed", () => {
    const dir = makeLogDir({ "gateway.log": coldStarts(7) });
    const result = runText(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Cold starts:\s+7\s+\(target >= 10: INSUFFICIENT\)/);
    expect(result.stdout).toMatch(/Overall: INSUFFICIENT/);
  });

  it("fails on uncaught exceptions and a recent restart abort", () => {
    const dir = makeLogDir({
      "crash.log": [
        "2026-12-10T08:00:00Z uncaught_exception: first failure",
        "2026-12-11T10:00:00Z uncaught_exception: second failure",
        "2026-12-11 09:00:00 OPENCLAW_RESTART_ABORT restart aborted",
        ...coldStarts(3).trim().split("\n"),
      ].join("\n"),
    });
    const result = runText(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Cold starts:\s+3/);
    expect(result.stdout).toMatch(/uncaught_exception:\s+2\s+\(target == 0: FAIL\)/);
    expect(result.stdout).toMatch(
      /OPENCLAW_RESTART_ABORT: 1\s+\(last: 2026-12-11T09:00:00; days since: 1;/,
    );
    expect(result.stdout).toMatch(/Overall: FAIL/);
  });

  it("reports an unknown abort time without losing the hit file", () => {
    const dir = makeLogDir({
      "crash.log": [
        "2026-12-10T08:00:00Z Starting OpenClaw Gateway",
        "OPENCLAW_RESTART_ABORT no timestamp on this line",
      ].join("\n"),
    });
    const text = runText(dir);
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toMatch(/OPENCLAW_RESTART_ABORT: 1\s+\(last: unknown; days since: n\/a;/);
    expect(text.stdout).toMatch(/Overall: FAIL/);

    const json = runText(dir, ["--format", "json"]);
    const parsed = JSON.parse(json.stdout) as Record<string, unknown>;
    expect(parsed.lastRestartAbort).toBe("unknown");
    expect(String(parsed.lastRestartAbortFile)).toMatch(/crash\.log$/);
    expect(parsed.daysSinceLastAbort).toBeNull();
    expect(parsed.restartAbortsOk).toBe(false);
  });

  it("does not count crash, failure or hot-reload lines as cold starts", () => {
    const dir = makeLogDir({
      "gateway.log": [
        ...coldStarts(9).trim().split("\n"),
        "ERROR gateway failed while starting",
        "gateway restarting after crash",
        "2026-12-11 08:00:00 gateway cold start after crash",
        "gateway starting (hot reload noop)",
        "gateway started",
      ].join("\n"),
    });
    const result = runText(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Cold starts:\s+9\s+\(target >= 10: INSUFFICIENT\)/);
    expect(result.stdout).toMatch(/Overall: INSUFFICIENT/);
  });

  it("counts spaced and hyphenated uncaught exception variants but not prose", () => {
    const dir = makeLogDir({
      "crash.log": [
        "2026-12-10 08:00:00 Uncaught Exception: one",
        "2026-12-10T09:00:00Z uncaught-exception: two",
        "2026-12-10T10:00:00Z uncaught_exception: three",
        "2026-12-10T11:00:00Z no uncaught exceptions observed",
        ...coldStarts(10).trim().split("\n"),
      ].join("\n"),
    });
    const result = runText(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/uncaught_exception:\s+3\s+\(target == 0: FAIL\)/);
    expect(result.stdout).toMatch(/Overall: FAIL/);

    const json = runText(dir, ["--format", "json"]);
    const parsed = JSON.parse(json.stdout) as Record<string, unknown>;
    expect(parsed.uncaughtExceptions).toBe(3);
    expect(parsed.lastUncaughtException).toBe("2026-12-10T10:00:00Z");
  });

  it("accepts an abort older than the clean-day window", () => {
    const dir = makeLogDir({
      "gateway.log": `${coldStarts(10)}2026-12-04 09:00:00 OPENCLAW_RESTART_ABORT historical\n`,
    });
    const result = runText(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/OPENCLAW_RESTART_ABORT: 1\s+\(last: 2026-12-04T09:00:00; days since: 8;/);
    expect(result.stdout).toMatch(/target >= 7d clean: OK/);
    expect(result.stdout).toMatch(/Overall: PASS/);
  });

  it("handles an empty log directory and rejects a missing one", () => {
    const empty = makeLogDir({});
    const emptyResult = runText(empty);
    expect(emptyResult.status, emptyResult.stderr).toBe(0);
    expect(emptyResult.stdout).toMatch(/0 files scanned/);
    expect(emptyResult.stdout).toMatch(/Cold starts:\s+0/);
    expect(emptyResult.stdout).toMatch(/Overall: INSUFFICIENT/);

    const missing = runAudit([
      "--log-dir",
      toPosix(path.join(empty, "missing-dir")),
      "--now",
      "2026-12-12",
    ]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/log directory does not exist/);
  });

  it("emits parseable JSON with the full field set", () => {
    const dir = makeLogDir({ "gateway.log": coldStarts(10) });
    const result = runText(dir, ["--format", "json"]);
    expect(result.status, result.stderr).toBe(0);
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      filesScanned: 1,
      days: 7,
      minStarts: 10,
      coldStarts: 10,
      coldStartsOk: true,
      uncaughtExceptions: 0,
      uncaughtExceptionsOk: true,
      lastUncaughtException: null,
      lastUncaughtFile: null,
      restartAborts: 0,
      lastRestartAbort: null,
      lastRestartAbortFile: null,
      daysSinceLastAbort: null,
      restartAbortsOk: true,
      overall: "PASS",
    });
  });
});
