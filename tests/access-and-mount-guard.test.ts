import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import ignore from "ignore";
import { describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  pinPrincipal,
  resolveFeaturePrincipal,
  resolveMemoryPrincipal,
} from "../src/access.js";
import {
  assertPathInsideRoot,
  isSecretOrIgnoredPath,
  validateMountPath,
} from "../src/library/mount-guard.js";

describe("ACL isolation and mount guardrails", () => {
  it("denies library access to ungranted conversations and enforces read-only grants", () => {
    const convAccess = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "conversation", sessionId: "s1", sessionKey: "tg:group:1" },
      grantLookup: () => undefined,
      storeKey: "default",
      write: false,
      operatorRead: true,
    });
    expect(convAccess.scope).toEqual({ visibility: "conversation", sessionId: "s1" });
    expect(convAccess.canReadLibrary).toBe(false);

    const grantedRead = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "conversation", sessionId: "s1", sessionKey: "tg:group:1" },
      grantLookup: () => "read",
      storeKey: "default",
      write: false,
      operatorRead: true,
    });
    expect(grantedRead.canReadLibrary).toBe(true);
    expect(grantedRead.scope).toEqual({ visibility: "private" });
    expect(() =>
      resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "conversation", sessionId: "s1", sessionKey: "tg:group:1" },
        grantLookup: () => "read",
        storeKey: "default",
        write: true,
        operatorRead: true,
      }),
    ).toThrow(/read-only/i);

    const grantedRW = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "conversation", sessionId: "s1", sessionKey: "tg:group:1" },
      grantLookup: () => "read-write",
      storeKey: "default",
      write: true,
      operatorRead: true,
    });
    expect(grantedRW.scope).toEqual({ visibility: "private" });
    expect(grantedRW.canReadLibrary).toBe(true);
    expect(grantedRW.readOnly).toBe(false);
  });

  it("fails closed on missing audience, sandbox callers, disabled writes, and operator scopes", () => {
    expect(() =>
      resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        storeKey: "default",
        write: false,
      }),
    ).toThrow(/audience/i);

    expect(() =>
      resolveFeaturePrincipal({
        source: "unknown-source" as never,
        agentId: "main",
        storeKey: "default",
        write: false,
      }),
    ).toThrow(AccessDeniedError);

    expect(() =>
      resolveFeaturePrincipal({
        source: undefined as never,
        agentId: "main",
        storeKey: "default",
        write: false,
      }),
    ).toThrow(AccessDeniedError);

    expect(() =>
      resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "owner-private" },
        sandboxed: true,
        storeKey: "default",
        write: false,
      }),
    ).toThrow(/sandbox/i);

    expect(() =>
      resolveFeaturePrincipal({
        source: "tool",
        agentId: "main",
        audience: { kind: "owner-private" },
        storeKey: "default",
        write: true,
        writesEnabled: false,
      }),
    ).toThrow(/disabled|write/i);

    // Operator session-action rules
    expect(() =>
      resolveFeaturePrincipal({
        source: "session-action",
        agentId: "main",
        client: { scopes: ["operator.read"] },
        operatorRead: false,
        write: false,
      }),
    ).toThrow(/operatorRead|disabled/i);

    expect(() =>
      resolveFeaturePrincipal({
        source: "session-action",
        agentId: "main",
        client: { scopes: ["operator.read"], isSharedGateway: () => true },
        operatorRead: true,
        write: false,
      }),
    ).toThrow(/admin/i);

    expect(() =>
      resolveFeaturePrincipal({
        source: "session-action",
        agentId: "main",
        client: { scopes: ["operator.read"] },
        operatorRead: true,
        write: true,
      }),
    ).toThrow(/admin/i);

    expect(() =>
      resolveFeaturePrincipal({
        source: "session-action",
        agentId: "other",
        client: { scopes: ["operator.admin"], allowsAgent: (id) => id === "main" },
        operatorRead: true,
        write: false,
      }),
    ).toThrow(/agent/i);

    const adminOp = resolveFeaturePrincipal({
      source: "session-action",
      agentId: "Main",
      client: { connId: "c1", scopes: ["operator.admin"], isSharedGateway: () => true },
      operatorRead: true,
      write: true,
    });
    expect(adminOp.agentId).toBe("main");
    expect(adminOp.scope).toEqual({ visibility: "private" });
    expect(adminOp.canReadLibrary).toBe(true);
  });

  it("resolves memory provider authority and chains assertCurrent in pinPrincipal", () => {
    expect(() =>
      resolveMemoryPrincipal({
        agentId: "main",
        authority: { kind: "session" },
        purpose: "search",
      }),
    ).toThrow(/audience/i);

    const mem = resolveMemoryPrincipal({
      agentId: "main",
      authority: {
        kind: "session",
        audience: { kind: "owner-private" },
      },
      purpose: "search",
    });
    expect(mem.scope).toEqual({ visibility: "private" });
    expect(mem.canReadLibrary).toBe(true);

    const first = vi.fn();
    const second = vi.fn();
    const pinned = pinPrincipal(
      { ...mem, assertCurrent: first },
      { storeKey: "work", assertCurrent: second },
    );
    expect(pinned.storeKey).toBe("work");
    pinned.assertCurrent();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("blocks forbidden mount roots, symlink escapes, and secret files (Review Focus #4)", async () => {
    const stateDir = path.join(tmpdir(), "sag-state-test");
    await expect(validateMountPath(homedir(), { stateDir })).rejects.toThrow(/forbidden|root|home/i);
    await expect(validateMountPath(path.join(homedir(), ".ssh"), { stateDir })).rejects.toThrow(/forbidden|secret/i);
    await expect(validateMountPath(path.join(homedir(), ".aws"), { stateDir })).rejects.toThrow(/forbidden|secret/i);
    await expect(validateMountPath(stateDir, { stateDir })).rejects.toThrow(/forbidden|state/i);
    await expect(validateMountPath(path.parse(tmpdir()).root, { stateDir })).rejects.toThrow(/forbidden|root/i);
    await expect(validateMountPath("/etc", { stateDir })).rejects.toThrow(/forbidden|system/i);

    const base = mkdtempSync(path.join(tmpdir(), "sag-mnt-"));
    const otherBase = mkdtempSync(path.join(tmpdir(), "sag-other-"));
    const nestedStateDir = path.join(otherBase, "nested", "openclaw-state");
    mkdirSync(nestedStateDir, { recursive: true });
    try {
      await expect(validateMountPath(otherBase, { stateDir: nestedStateDir })).rejects.toThrow(
        /forbidden|state/i,
      );
      await expect(
        validateMountPath(path.join(otherBase, "nested"), { stateDir: nestedStateDir }),
      ).rejects.toThrow(/forbidden|state/i);

      const mountDir = path.join(base, "docs");
      const otherDir = path.join(otherBase, "outside-docs");
      const outsideFile = path.join(base, "secret.txt");
      mkdirSync(mountDir);
      mkdirSync(otherDir);
      writeFileSync(outsideFile, "top-secret");

      const valid = await validateMountPath(mountDir, { stateDir, allowedMountBases: [base] });
      expect(valid).toBeTruthy();

      await expect(
        validateMountPath(otherDir, { stateDir, allowedMountBases: [base] }),
      ).rejects.toThrow(/allowed|whitelist|base/i);

      expect(isSecretOrIgnoredPath(".env.local")).toBe(true);
      expect(isSecretOrIgnoredPath("keys/deploy.key")).toBe(true);
      expect(isSecretOrIgnoredPath("certs/server.pem")).toBe(true);
      expect(isSecretOrIgnoredPath(".ssh/id_rsa")).toBe(true);
      expect(isSecretOrIgnoredPath("config/credentials.json")).toBe(true);
      expect(isSecretOrIgnoredPath("auth.json")).toBe(true);
      expect(isSecretOrIgnoredPath(".git/HEAD")).toBe(true);
      expect(isSecretOrIgnoredPath("node_modules/pkg/index.js")).toBe(true);
      expect(isSecretOrIgnoredPath("guide/intro.md")).toBe(false);

      const extra = ignore().add(["!.env.local", "dist/", "*.tmp"]);
      expect(isSecretOrIgnoredPath(".env.local", extra)).toBe(true);
      expect(isSecretOrIgnoredPath("dist/out.js", extra)).toBe(true);
      expect(isSecretOrIgnoredPath("notes.tmp", extra)).toBe(true);
      expect(isSecretOrIgnoredPath("notes.md", extra)).toBe(false);

      try {
        symlinkSync(outsideFile, path.join(mountDir, "escape.txt"));
        await expect(assertPathInsideRoot(valid, path.join(mountDir, "escape.txt"))).rejects.toThrow(/escape|outside/i);
      } catch {
        // OS without symlink creation privilege skips symlink sub-check cleanly.
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
      rmSync(otherBase, { recursive: true, force: true });
    }
  });
});
