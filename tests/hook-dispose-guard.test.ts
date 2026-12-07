import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isDisposedError, type HookLifecycle } from "../src/memory/hook-lifecycle.js";
import { registerMemoryIndexHook } from "../src/memory/index-hook.js";
import { registerRecallGateHook } from "../src/memory/recall-gate.js";
import { createMemorySagService, type MemorySagService } from "../src/service.js";

type HookHandler = (...args: unknown[]) => unknown;

const PRIVATE_EVENT = {
  messages: [{ role: "user", content: "hi", createdAt: "2026-12-07T00:00:00.000Z" }],
};
const PRIVATE_CTX = {
  agentId: "main",
  sessionKey: "priv:1",
  memoryAudience: { kind: "owner-private" },
};

function captureHookApi(): {
  api: unknown;
  hooks: Array<{ name: string; handler: HookHandler }>;
  hook: () => HookHandler;
  logError: ReturnType<typeof vi.fn>;
} {
  const hooks: Array<{ name: string; handler: HookHandler }> = [];
  const logError = vi.fn();
  const api = {
    on: (name: string, handler: HookHandler) => {
      hooks.push({ name, handler });
    },
    logger: { error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  };
  const hook = () => {
    const found = hooks.find((entry) => entry.name === "before_prompt_build");
    if (!found) {
      throw new Error("before_prompt_build hook was not registered");
    }
    return found.handler;
  };
  return { api, hooks, hook, logError };
}

function aliveIndexStores(snapshotImpl: () => Promise<unknown>) {
  const snapshot = vi.fn(snapshotImpl);
  const stores = {
    defaultAgent: "main",
    currentConfig: { writesEnabled: false, library: { mountedRoots: [] } },
    libraryClient: undefined,
    snapshot,
    resolveStore: vi.fn(() => "default"),
    getCachedGrant: vi.fn(() => undefined),
    grantFor: vi.fn(async () => undefined),
    forPrincipal: vi.fn(),
  } as never;
  return { stores, snapshot };
}

describe("isDisposedError", () => {
  it.each([
    "RegistryClient has been disposed.",
    "Stores manager has been disposed.",
    "Stores manager disposed",
    "StoreRuntime \"default\" has been disposed.",
  ])("recognizes dispose-shutdown errors: %s", (message) => {
    expect(isDisposedError(new Error(message))).toBe(true);
  });

  it("does not match unrelated failures or non-Error values", () => {
    expect(isDisposedError(new Error("boom"))).toBe(false);
    expect(isDisposedError(new Error("dispose scheduled"))).toBe(false);
    expect(isDisposedError(new Error("disposedness"))).toBe(false);
    expect(isDisposedError("RegistryClient has been disposed.")).toBe(false);
    expect(isDisposedError(undefined)).toBe(false);
  });
});

describe("before_prompt_build hooks after dispose", () => {
  it("index hook returns undefined and never touches stores when the lifecycle is disposed", async () => {
    const { api, hook } = captureHookApi();
    const configReads = vi.fn();
    const snapshot = vi.fn();
    const resolveStore = vi.fn();
    const getCachedGrant = vi.fn();
    const stores = {
      get currentConfig() {
        configReads();
        return { writesEnabled: false };
      },
      get defaultAgent() {
        configReads();
        return "main";
      },
      snapshot,
      resolveStore,
      getCachedGrant,
      grantFor: vi.fn(),
      forPrincipal: vi.fn(),
    } as never;

    const life: HookLifecycle = { disposed: true };
    registerMemoryIndexHook(api as never, stores, life);

    await expect(hook()(PRIVATE_EVENT, PRIVATE_CTX)).resolves.toBeUndefined();
    expect(configReads).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    expect(resolveStore).not.toHaveBeenCalled();
    expect(getCachedGrant).not.toHaveBeenCalled();
  });

  it("index hook keeps its previous behavior while the lifecycle is alive", async () => {
    const { api, hook } = captureHookApi();
    const { stores, snapshot } = aliveIndexStores(async () => ({ stores: [] }));

    registerMemoryIndexHook(api as never, stores, { disposed: false });

    await expect(hook()(PRIVATE_EVENT, PRIVATE_CTX)).resolves.toBeUndefined();
    expect(snapshot).toHaveBeenCalledTimes(1);
  });

  it("recall gate returns undefined without reading currentConfig when the lifecycle is disposed", async () => {
    const { api, hook } = captureHookApi();
    let configReads = 0;
    const stores = {
      get currentConfig(): never {
        configReads += 1;
        throw new Error("currentConfig must not be read after dispose");
      },
    } as never;
    const scorer = () => {
      throw new Error("scorer must not be used after dispose");
    };

    registerRecallGateHook(
      api as never,
      stores,
      {} as never,
      scorer as never,
      { disposed: true },
    );

    await expect(hook()({ prompt: "hello" }, PRIVATE_CTX)).resolves.toBeUndefined();
    expect(configReads).toBe(0);
  });

  it("index hook silently stands down when a store throws a disposed error mid-flight", async () => {
    const { api, hook, logError } = captureHookApi();
    const { stores } = aliveIndexStores(async () => {
      throw new Error("RegistryClient has been disposed.");
    });

    registerMemoryIndexHook(api as never, stores, { disposed: false });

    await expect(hook()(PRIVATE_EVENT, PRIVATE_CTX)).resolves.toBeUndefined();
    expect(logError).not.toHaveBeenCalled();
  });

  it("recall gate silently stands down when a store throws a disposed error mid-flight", async () => {
    const { api, hook, logError } = captureHookApi();
    const snapshot = vi.fn(async () => {
      throw new Error("Stores manager has been disposed.");
    });
    const stores = {
      defaultAgent: "main",
      currentConfig: { writesEnabled: false, recallGate: { mode: "live" } },
      snapshot,
      resolveStore: vi.fn(() => "default"),
      getCachedGrant: vi.fn(() => undefined),
      grantFor: vi.fn(async () => undefined),
      forPrincipal: vi.fn(),
    } as never;

    registerRecallGateHook(
      api as never,
      stores,
      {} as never,
      (() => ({ score: vi.fn() })) as never,
      { disposed: false },
    );

    await expect(hook()({ prompt: "急停" }, PRIVATE_CTX)).resolves.toBeUndefined();
    expect(logError).not.toHaveBeenCalled();
  });

  it("index hook still surfaces non-disposed store failures", async () => {
    const { api, hook } = captureHookApi();
    const { stores } = aliveIndexStores(async () => {
      throw new Error("boom");
    });

    registerMemoryIndexHook(api as never, stores, { disposed: false });

    await expect(hook()(PRIVATE_EVENT, PRIVATE_CTX)).rejects.toThrow("boom");
  });
});

describe("service dispose lifecycle", () => {
  it("marks hooks disposed before the first await in dispose()", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-hook-lifecycle-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const hooks: Array<{ name: string; handler: HookHandler }> = [];
    const api = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: false,
        writesEnabled: false,
        scoring: { provider: "bm25-only" },
      },
      runtime: { stateDir },
      lifecycle: { onDispose: () => {} },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      registerTool: () => {},
      registerMemoryCapability: () => {},
      registerLearnContribution: () => {},
      registerService: () => {},
      on: (name: string, handler: HookHandler) => {
        hooks.push({ name, handler });
      },
    };

    let service: MemorySagService | undefined;
    try {
      service = createMemorySagService(api as never);
      const indexHook = hooks.find((entry) => entry.name === "before_prompt_build");
      expect(indexHook).toBeDefined();

      const snapshotSpy = vi.spyOn(service.stores, "snapshot");
      const disposing = service.dispose();

      // dispose() executes synchronously up to its first await, so the hook must
      // already see the disposed flag in this same tick — before Stores teardown.
      await expect(indexHook!.handler(PRIVATE_EVENT, PRIVATE_CTX)).resolves.toBeUndefined();
      expect(snapshotSpy).not.toHaveBeenCalled();

      await disposing;

      // And it stays silent once teardown has fully settled.
      await expect(indexHook!.handler(PRIVATE_EVENT, PRIVATE_CTX)).resolves.toBeUndefined();
      expect(snapshotSpy).not.toHaveBeenCalled();
    } finally {
      await service?.dispose().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
