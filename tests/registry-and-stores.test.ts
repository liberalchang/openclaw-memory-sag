import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { resolveFeaturePrincipal } from "../src/access.js";
import { parsePluginConfig } from "../src/config/schema.js";
import { RegistryClient } from "../src/registry/client.js";
import { assertAuthorityViaSharedBuffer, AUTHORITY_REVOKED } from "../src/stores/protocol.js";
import { StoreRuntime, WorkerAuthorityBridge } from "../src/stores/runtime.js";
import { Stores } from "../src/stores/stores.js";

describe("Registry worker, SharedArrayBuffer auth, and lazy store allocation", () => {
  it("never creates a store on status inspection, persists grants, and aborts on revoked SAB signal", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "sag-reg-"));
    const reg = new RegistryClient({ stateDir, idleTimeoutMs: 60_000 });
    try {
      const snap0 = await reg.snapshot({ defaultAgent: "main" });
      expect(snap0.stores).toHaveLength(0);

      const ensured = await reg.ensureStore("main", "default");
      expect(ensured.vaultId).toMatch(/^[a-z0-9-]+$/);

      const ensuredAgain = await reg.ensureStore("main", "default");
      expect(ensuredAgain.vaultId).toBe(ensured.vaultId);

      await reg.setGrant({ sessionKey: "tg:group:9", access: "read", grantedBy: "admin" });
      expect(await reg.grantFor("tg:group:9")).toBe("read");

      const grants = await reg.listGrants();
      expect(grants).toHaveLength(1);
      expect(grants[0]?.sessionKey).toBe("tg:group:9");

      await reg.removeGrant("tg:group:9");
      expect(await reg.grantFor("tg:group:9")).toBeUndefined();

      const sab = new SharedArrayBuffer(8);
      const view = new Int32Array(sab);
      expect(() =>
        assertAuthorityViaSharedBuffer(view, () => {
          Atomics.store(view, 1, 2);
          Atomics.store(view, 0, 1);
          Atomics.notify(view, 0);
        }),
      ).toThrow(AUTHORITY_REVOKED);

      expect(() =>
        assertAuthorityViaSharedBuffer(view, () => {
          Atomics.store(view, 1, 1);
          Atomics.store(view, 0, 1);
          Atomics.notify(view, 0);
        }),
      ).not.toThrow();

      // Verify compiled registry worker installs SDK hook before dynamically importing ./host.js
      const compiledWorker = readFileSync(
        path.resolve(process.cwd(), "dist/src/registry/worker.js"),
        "utf8",
      );
      expect(compiledWorker).not.toMatch(/^\s*import\s+[^;]*from\s+["']\.\/host\.js["']/m);
      const hookIdx = compiledWorker.indexOf("installWorkerSdkImportHook");
      const hostImportIdx = compiledWorker.indexOf('import("./host.js")');
      expect(hookIdx).toBeGreaterThan(-1);
      expect(hostImportIdx).toBeGreaterThan(hookIdx);

      // Verify runtime SDK import hook intercepts openclaw/plugin-sdk/routing before ./host.js evaluates
      const hookDir = mkdtempSync(path.join(tmpdir(), "sag-sdk-hook-"));
      const mockRoutingPath = path.join(hookDir, "routing.mjs");
      writeFileSync(
        mockRoutingPath,
        'export function normalizeAgentId(id) { return `${id.trim().toLowerCase()}-sdk`; }\n',
        "utf8",
      );
      const hookedReg = new RegistryClient({
        stateDir: path.join(hookDir, "state"),
        idleTimeoutMs: 60_000,
        sdkUrls: { "openclaw/plugin-sdk/routing": pathToFileURL(mockRoutingPath).href },
      });
      try {
        const hookedStore = await hookedReg.ensureStore("main", "default");
        expect(hookedStore.agents).toEqual(["main-sdk"]);
      } finally {
        await hookedReg.dispose();
        rmSync(hookDir, { recursive: true, force: true });
      }
    } finally {
      await reg.dispose();
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it("protects registry.sqlite via registry.id sentinel and respawns cleanly after idle termination", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "sag-reg-sentinel-"));
    const reg = new RegistryClient({ stateDir, idleTimeoutMs: 60 });
    try {
      const first = await reg.ensureStore("main", "default");
      const idPath = path.join(stateDir, "memory-sag", "registry.id");
      const sentinel = readFileSync(idPath, "utf8").trim();
      expect(sentinel.length).toBeGreaterThan(10);

      // Wait past idleTimeoutMs so worker auto-terminates, then verify transparent respawn
      await new Promise((r) => setTimeout(r, 150));
      const stores = await reg.listStores();
      expect(stores.map((s) => s.vaultId)).toEqual([first.vaultId]);

      // Dispose worker before testing external wipe detection
      await reg.dispose();

      // Tamper with registry.id mismatch -> must fail loudly
      writeFileSync(idPath, "tampered-id\n", "utf8");
      const regMismatch = new RegistryClient({ stateDir, idleTimeoutMs: 60_000 });
      try {
        await expect(regMismatch.inspectStatus()).rejects.toThrow(/sentinel|registry\.id|mismatch/i);
      } finally {
        await regMismatch.dispose();
      }

      // Restore id but delete registry.sqlite -> external wipe sentinel must catch it
      writeFileSync(idPath, `${sentinel}\n`, "utf8");
      unlinkSync(path.join(stateDir, "memory-sag", "registry.sqlite"));
      const regWiped = new RegistryClient({ stateDir, idleTimeoutMs: 60_000 });
      try {
        await expect(regWiped.inspectStatus()).rejects.toThrow(/sentinel|missing|wipe/i);
      } finally {
        await regWiped.dispose();
      }
    } finally {
      await reg.dispose();
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it("serializes StoreRuntime queue with AsyncLocalStorage snapshot and executes Stores cutover/grant revocation", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "sag-stores-"));
    const traceAls = new AsyncLocalStorage<string>();
    const order: string[] = [];

    const runtime = new StoreRuntime({
      storeKey: "default",
      vaultId: "default-1",
      storeDir: path.join(stateDir, "stores", "default-1"),
      stateDbPath: path.join(stateDir, "stores", "default-1", "state.sqlite"),
      vaultDir: path.join(stateDir, "stores", "default-1", "vault"),
    });

    await Promise.all([
      traceAls.run("req-1", () =>
        runtime.enqueue(async () => {
          order.push(`start:${traceAls.getStore()}`);
          await new Promise((r) => setTimeout(r, 30));
          order.push(`end:${traceAls.getStore()}`);
        }),
      ),
      traceAls.run("req-2", () =>
        runtime.enqueue(async () => {
          order.push(`start:${traceAls.getStore()}`);
          order.push(`end:${traceAls.getStore()}`);
        }),
      ),
    ]);
    expect(order).toEqual(["start:req-1", "end:req-1", "start:req-2", "end:req-2"]);
    await runtime.dispose();

    const cfg = parsePluginConfig({
      stores: {
        legacy: { label: "Legacy", agents: ["research"] },
      },
    });
    const libReconfigure = vi.fn();
    const libDispose = vi.fn();
    const storeClientDispose = vi.fn();
    const stores = new Stores({
      stateDir,
      config: cfg,
      idleTimeoutMs: 60_000,
      createStoreClient: () => ({ dispose: storeClientDispose }),
      libraryClient: { reconfigure: libReconfigure, dispose: libDispose },
    });

    const events: string[] = [];
    const unsubscribe = stores.onChanged((ev) => events.push(ev.type));

    try {
      const snap0 = await stores.snapshot();
      expect(snap0.stores).toHaveLength(0);

      expect(stores.resolveStore("research")).toBe("legacy");
      expect(stores.resolveStore("main")).toBe("default");

      await stores.setGrant({ sessionKey: "tg:group:5", access: "read-write", grantedBy: "admin" });
      expect(await stores.grantFor("tg:group:5")).toBe("read-write");

      const convPrincipal = resolveFeaturePrincipal({
        source: "tool",
        agentId: "research",
        audience: { kind: "conversation", sessionId: "s5", sessionKey: "tg:group:5" },
        grantLookup: (key) => stores.getCachedGrant(key),
        write: true,
        operatorRead: true,
      });
      const pinned = await stores.forPrincipal(convPrincipal);
      expect(pinned.access.storeKey).toBe("legacy");
      expect(() => pinned.access.assertCurrent()).not.toThrow();

      // Revoking grant invalidates pinned VaultAccess synchronously
      await stores.removeGrant("tg:group:5");
      expect(() => pinned.access.assertCurrent()).toThrow(AUTHORITY_REVOKED);

      // Re-pin owner-private on legacy store, then cutover research -> work and retire legacy
      const privPrincipal = resolveFeaturePrincipal({
        source: "tool",
        agentId: "research",
        audience: { kind: "owner-private" },
        write: false,
      });
      const pinnedPriv = await stores.forPrincipal(privPrincipal);
      expect(pinnedPriv.access.storeKey).toBe("legacy");

      let drainedDone = false;
      const slowTask = pinnedPriv.store.enqueue(async () => {
        await new Promise((r) => setTimeout(r, 40));
        drainedDone = true;
      });

      const cutoverRes = await stores.cutover({
        stores: {
          work: { label: "Work", agents: ["research"] },
        },
        library: { ...cfg.library, chunkChars: 640 },
        reason: "move-research-to-work",
      });

      expect(drainedDone).toBe(true);
      expect(cutoverRes.retiredStoreKeys).toContain("legacy");
      expect(storeClientDispose).toHaveBeenCalled();
      expect(libReconfigure).toHaveBeenCalled();
      expect(() => pinnedPriv.access.assertCurrent()).toThrow(AUTHORITY_REVOKED);
      expect(stores.resolveStore("research")).toBe("work");
      await slowTask;

      // Hot-reload noopPrefixes (scoring/library only) without touching stores
      await stores.reconfigure({
        scoring: { ...cfg.scoring, provider: "bm25-only" },
        library: { ...cfg.library, chunkChars: 768 },
        reason: "noop-hot-reload",
      });
      expect(stores.currentConfig.scoring.provider).toBe("bm25-only");
      expect(libReconfigure).toHaveBeenCalledTimes(2);

      expect(events).toContain("grant");
      expect(events).toContain("cutover");
      expect(events).toContain("config");
    } finally {
      unsubscribe();
      await stores.dispose();
      expect(libDispose).toHaveBeenCalled();
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it("enforces cross-thread Worker SharedArrayBuffer Atomics.wait authority checks with AsyncLocalStorage snapshot", async () => {
    const bridge = new WorkerAuthorityBridge();
    const tenantAls = new AsyncLocalStorage<string>();
    let allow = true;

    const release = tenantAls.run("tenant-alpha", () =>
      bridge.register("req-worker-1", () => {
        if (tenantAls.getStore() !== "tenant-alpha" || !allow) {
          throw new Error("revoked");
        }
      }),
    );

    const protocolUrl = pathToFileURL(
      path.resolve(process.cwd(), "dist/src/stores/protocol.js"),
    ).href;

    const workerCode = `
      const { parentPort, workerData } = require("node:worker_threads");
      import(workerData.protocolUrl).then(({ assertAuthorityViaSharedBuffer }) => {
        const view = new Int32Array(workerData.sab);
        try {
          assertAuthorityViaSharedBuffer(view, () => {
            parentPort.postMessage({ type: "assert", id: "a1", requestId: "req-worker-1" });
          });
          parentPort.postMessage({ step: 1, ok: true });
          assertAuthorityViaSharedBuffer(view, () => {
            parentPort.postMessage({ type: "assert", id: "a2", requestId: "req-worker-1" });
          });
          parentPort.postMessage({ step: 2, ok: true });
        } catch (err) {
          parentPort.postMessage({ step: 2, ok: false, message: err.message });
        }
      });
    `;

    const worker = new Worker(workerCode, {
      eval: true,
      workerData: { sab: bridge.sab, protocolUrl },
    });

    const results: Array<{ step: number; ok: boolean; message?: string }> = [];
    try {
      await new Promise<void>((resolve, reject) => {
        worker.on("error", reject);
        worker.on("message", (msg: Record<string, unknown>) => {
          if (msg.type === "assert") {
            bridge.handleAssert(msg.requestId as string);
            return;
          }
          results.push(msg as { step: number; ok: boolean; message?: string });
          if (msg.step === 1) {
            allow = false;
          }
          if (msg.step === 2) {
            resolve();
          }
        });
      });

      expect(results).toEqual([
        { step: 1, ok: true },
        { step: 2, ok: false, message: AUTHORITY_REVOKED },
      ]);
    } finally {
      release();
      await worker.terminate();
    }
  });

  it("allows operator session-action on granted conversation sessionKey, deduplicates concurrent cold-start createStoreClient, and serializes concurrent forPrincipal vs cutover", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "sag-stores-race-"));
    const cfg = parsePluginConfig({
      stores: {
        legacy: { label: "Legacy", agents: ["research"] },
      },
    });
    let clientFactoryCalls = 0;
    const disposedClients: string[] = [];
    const stores = new Stores({
      stateDir,
      config: cfg,
      idleTimeoutMs: 60_000,
      createStoreClient: async (record) => {
        clientFactoryCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return {
          vaultId: record.vaultId,
          dispose: () => {
            disposedClients.push(record.vaultId);
          },
        };
      },
    });

    try {
      // 1. Operator session-action with sessionKey of a granted conversation must NOT be revoked
      await stores.setGrant({ sessionKey: "tg:group:77", access: "read", grantedBy: "admin" });
      const opPrincipal = resolveFeaturePrincipal({
        source: "session-action",
        agentId: "main",
        client: { scopes: ["operator.read"] },
        sessionKey: "tg:group:77",
        operatorRead: true,
        write: false,
      });
      const opPinned = await stores.forPrincipal(opPrincipal);
      expect(() => opPinned.access.assertCurrent()).not.toThrow();

      // 2. Two concurrent cold-start forPrincipal calls for "legacy" must call createStoreClient once
      clientFactoryCalls = 0;
      const privA = resolveFeaturePrincipal({
        source: "tool",
        agentId: "research",
        audience: { kind: "owner-private" },
        write: false,
      });
      const privB = resolveFeaturePrincipal({
        source: "tool",
        agentId: "research",
        audience: { kind: "owner-private" },
        write: false,
      });
      const [resA, resB] = await Promise.all([
        stores.forPrincipal(privA),
        stores.forPrincipal(privB),
      ]);
      expect(clientFactoryCalls).toBe(1);
      expect(resA.store).toBe(resB.store);
      expect(resA.store.isFenced).toBe(false);

      // 3. Concurrent forPrincipal vs cutover() never returns a fenced/retired runtime
      const cutoverPromise = stores.cutover({
        stores: {
          work: { label: "Work", agents: ["research"] },
        },
        reason: "race-check",
      });
      const postPrincipal = resolveFeaturePrincipal({
        source: "tool",
        agentId: "research",
        audience: { kind: "owner-private" },
        write: false,
      });
      const [cutRes, resolvedAfter] = await Promise.all([
        cutoverPromise,
        stores.forPrincipal(postPrincipal),
      ]);
      expect(cutRes.retiredStoreKeys).toContain("legacy");
      expect(resolvedAfter.access.storeKey).toBe("work");
      expect(resolvedAfter.store.isFenced).toBe(false);
      expect(resolvedAfter.store.isDisposed).toBe(false);
      expect(() => resolvedAfter.access.assertCurrent()).not.toThrow();
      expect(disposedClients).toContain(resA.store.vaultId);

      // 4. Mid-flight forPrincipal suspended before cutover() begins must restart post-cutover without returning stale/fenced store
      let notifyMidFlight!: () => void;
      const midFlightEntered = new Promise<void>((resolve) => {
        notifyMidFlight = resolve;
      });
      let releaseMidFlight!: () => void;
      const midFlightGate = new Promise<void>((resolve) => {
        releaseMidFlight = resolve;
      });
      const origEnsureStore = stores.registry.ensureStore.bind(stores.registry);
      let intercepted = false;
      vi.spyOn(stores.registry, "ensureStore").mockImplementation(async (agentId, storeKey, opts) => {
        if (!intercepted && agentId === "research" && storeKey === "work") {
          intercepted = true;
          notifyMidFlight();
          await midFlightGate;
        }
        return origEnsureStore(agentId, storeKey, opts);
      });

      const racingPrincipal = resolveFeaturePrincipal({
        source: "tool",
        agentId: "research",
        audience: { kind: "owner-private" },
        write: false,
      });
      const racingPromise = stores.forPrincipal(racingPrincipal);
      await midFlightEntered;

      const cutover2Promise = stores.cutover({
        stores: {
          archive: { label: "Archive", agents: ["research"] },
        },
        reason: "mid-flight-race",
      });
      // Release mid-flight ensureStore after cutover2 has fenced
      await new Promise((r) => setTimeout(r, 30));
      releaseMidFlight();

      const [cutRes2, racingResolved] = await Promise.all([cutover2Promise, racingPromise]);
      expect(cutRes2.retiredStoreKeys).toContain("work");
      expect(racingResolved.access.storeKey).toBe("archive");
      expect(racingResolved.store.isFenced).toBe(false);
      expect(racingResolved.store.isDisposed).toBe(false);
      expect(() => racingResolved.access.assertCurrent()).not.toThrow();
    } finally {
      await stores.dispose();
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
