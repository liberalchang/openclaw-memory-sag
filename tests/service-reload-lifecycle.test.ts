import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import memorySagPlugin, {
  createMemorySagService,
  isMemorySagLifecycleError,
  MemorySagLifecycleError,
  type MemorySagService,
} from "../src/index.js";
import { SCRIBE_RECORD_TOTAL_RPC } from "../src/scribes/rpc.js";
import { SCRIBE_SKILL_RPC } from "../src/scribes/skills.js";

type RegisteredService = {
  id: string;
  apiVersion?: number;
  start: (ctx?: unknown) => Promise<void> | void;
  stop?: (ctx?: unknown) => Promise<void> | void;
};

type ToolInstance = {
  name: string;
  execute: (toolCallId: string, input: unknown, callCtx?: Record<string, unknown>) => Promise<unknown>;
};

type ToolFactory = ((ctx: Record<string, unknown>) => ToolInstance) & {
  name?: string;
};

type SessionActionEntry = {
  name: string;
  handler: (req: {
    payload?: unknown;
    client?: Record<string, unknown>;
    sessionKey?: string;
  }) => Promise<{ ok: boolean; data: unknown }>;
};

type HookEntry = {
  name: string;
  handler: (event: unknown, ctx?: unknown) => Promise<unknown>;
};

type ProviderHandle = {
  close: () => Promise<void>;
  search: (req: Record<string, unknown>) => Promise<{ hits: Array<{ title?: string; id?: string }> }>;
  health: () => Promise<Record<string, unknown>>;
};

type ProviderRuntime = {
  open: (input: Record<string, unknown>) => Promise<{ provider: ProviderHandle }>;
};

type MockScheduler = {
  jobs: Map<string, { schedule: string; timezone?: string; run: () => Promise<void> }>;
  scheduleCalls: number;
  cancelCalls: number;
  scheduler: {
    scheduleCron: (spec: { id: string; schedule: string; timezone?: string; run: () => Promise<void> }) => void;
    cancel: (id: string) => void;
  };
};

function createMockScheduler(): MockScheduler {
  const jobs = new Map<string, { schedule: string; timezone?: string; run: () => Promise<void> }>();
  const state: MockScheduler = {
    jobs,
    scheduleCalls: 0,
    cancelCalls: 0,
    scheduler: {
      scheduleCron(spec) {
        state.scheduleCalls += 1;
        jobs.set(spec.id, { schedule: spec.schedule, timezone: spec.timezone, run: spec.run });
      },
      cancel(id) {
        state.cancelCalls += 1;
        jobs.delete(id);
      },
    },
  };
  return state;
}

function createPluginHarness(opts: {
  stateDir?: string;
  pluginConfig?: Record<string, unknown>;
  hostGeneration?: string;
} = {}) {
  const ownsDir = !opts.stateDir;
  const dir = opts.stateDir ? path.dirname(opts.stateDir) : mkdtempSync(path.join(tmpdir(), "sag-reload-lifecycle-"));
  const stateDir = opts.stateDir ?? path.join(dir, "state");
  mkdirSync(stateDir, { recursive: true });

  const services: RegisteredService[] = [];
  const tools = new Map<string, ToolFactory>();
  const sessionActions = new Map<string, SessionActionEntry["handler"]>();
  const gatewayMethods = new Map<string, (req: { params?: unknown }) => Promise<unknown> | unknown>();
  const hooks: HookEntry[] = [];
  const emittedEvents: Array<{ event: string; payload: unknown }> = [];
  const disposers: Array<() => Promise<void> | void> = [];
  let memoryCapability: { providerRuntime?: ProviderRuntime; promptBuilder?: (p: unknown) => string } | undefined;

  const logs = {
    info: [] as string[],
    warn: [] as string[],
    error: [] as string[],
    debug: [] as string[],
  };
  const logger = {
    info: vi.fn((msg: unknown) => logs.info.push(String(msg))),
    warn: vi.fn((msg: unknown) => logs.warn.push(String(msg))),
    error: vi.fn((msg: unknown) => logs.error.push(String(msg))),
    debug: vi.fn((msg: unknown) => logs.debug.push(String(msg))),
  };

  const api = {
    id: "memory-sag",
    ...(opts.hostGeneration ? { generation: opts.hostGeneration } : {}),
    pluginConfig: {
      operatorRead: false,
      writesEnabled: false,
      scoring: { provider: "bm25-only" },
      ...opts.pluginConfig,
    },
    runtime: { stateDir },
    logger,
    lifecycle: {
      ...(opts.hostGeneration ? { generation: opts.hostGeneration } : {}),
      onDispose: (fn: () => Promise<void> | void) => {
        disposers.push(fn);
      },
    },
    session: {
      controls: {
        registerSessionAction: (action: SessionActionEntry) => {
          sessionActions.set(action.name, action.handler);
        },
        emitSessionEvent: (event: string, payload: unknown) => {
          emittedEvents.push({ event, payload });
        },
      },
    },
    registerService: (service: RegisteredService) => {
      services.push(service);
    },
    registerTool: (tool: ToolFactory, meta?: { name?: string }) => {
      const name = meta?.name ?? tool.name;
      if (name) {
        tools.set(name, tool);
      }
    },
    registerMemoryCapability: (cap: { providerRuntime?: ProviderRuntime; promptBuilder?: (p: unknown) => string }) => {
      memoryCapability = cap;
    },
    registerLearnContribution: () => {},
    registerGatewayMethod: (method: string, handler: (req: { params?: unknown }) => Promise<unknown> | unknown) => {
      gatewayMethods.set(method, handler);
    },
    on: (name: string, handler: HookEntry["handler"]) => {
      hooks.push({ name, handler });
    },
  };

  memorySagPlugin.register(api as never);

  const liveService = services.find((svc) => svc.id === "memory-sag:live-state");
  if (!liveService) {
    throw new Error("memory-sag:live-state service was not registered");
  }

  return {
    dir,
    stateDir,
    api,
    logger,
    logs,
    liveService,
    tools,
    sessionActions,
    gatewayMethods,
    hooks,
    emittedEvents,
    getMemoryCapability: () => memoryCapability,
    async disposeAll() {
      for (const fn of disposers) {
        await fn();
      }
    },
    cleanup() {
      if (ownsDir) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

const OWNER_TOOL_CTX = {
  agentId: "main",
  sessionKey: "agent:main:main",
  memoryAudience: { kind: "owner-private" },
};

const EXTERNAL_UNGRANTED_CTX = {
  agentId: "main",
  sessionKey: "telegram:group:untrusted-42",
  memoryAudience: {
    kind: "conversation",
    sessionId: "untrusted-42",
    sessionKey: "telegram:group:untrusted-42",
  },
};

const ADMIN_CLIENT = {
  role: "operator",
  scopes: ["operator.read", "operator.write", "operator.admin"],
};

describe("service stop/start reload on same registration (P0–P2)", () => {
  it("survives 10 consecutive stop -> start reloads with both original and factory-rebuilt sag_status tools", async () => {
    const harness = createPluginHarness({ hostGeneration: "gen-reload-10" });
    try {
      await harness.liveService.start({});

      const statusFactory = harness.tools.get("sag_status");
      expect(statusFactory).toBeDefined();

      const originalTool = statusFactory!(OWNER_TOOL_CTX);
      const initial = (await originalTool.execute("call-0", {}, OWNER_TOOL_CTX)) as {
        initialized: boolean;
      };
      expect(initial.initialized).toBe(false);

      for (let round = 1; round <= 10; round += 1) {
        await harness.liveService.stop?.({});
        await harness.liveService.start({});

        const fromOriginal = (await originalTool.execute(`orig-${round}`, {}, OWNER_TOOL_CTX)) as {
          initialized: boolean;
        };
        expect(fromOriginal.initialized).toBe(false);

        const rebuiltTool = statusFactory!(OWNER_TOOL_CTX);
        const fromRebuilt = (await rebuiltTool.execute(`rebuilt-${round}`, {}, OWNER_TOOL_CTX)) as {
          initialized: boolean;
        };
        expect(fromRebuilt.initialized).toBe(false);
      }

      // No underlying "RegistryClient has been disposed." errors logged or surfaced.
      const allLogs = [...harness.logs.info, ...harness.logs.warn, ...harness.logs.error];
      expect(allLogs.some((line) => line.includes("RegistryClient has been disposed"))).toBe(false);
      expect(allLogs.some((line) => line.includes("hostGeneration=gen-reload-10"))).toBe(true);
    } finally {
      await harness.disposeAll().catch(() => {});
      harness.cleanup();
    }
  });

  it("preserves initialized vault, search hits, Control UI status, MemoryProvider health/search, and prompt hooks across reload", async () => {
    const harness = createPluginHarness({
      hostGeneration: "gen-seeded-1",
      pluginConfig: {
        writesEnabled: true,
        operatorRead: true,
        recallGate: { mode: "live" },
      },
    });

    try {
      await harness.liveService.start({});

      const savePageTool = harness.tools.get("sag_save_page")!(OWNER_TOOL_CTX);
      const statusFactory = harness.tools.get("sag_status")!;
      const searchFactory = harness.tools.get("sag_search")!;
      const originalStatus = statusFactory(OWNER_TOOL_CTX);
      const originalSearch = searchFactory(OWNER_TOOL_CTX);

      const saved = (await savePageTool.execute(
        "seed-1",
        {
          requestId: "req-seed-page-1",
          type: "note",
          title: "AGV Safety Stop Calibration",
          body: "Emergency stop threshold for warehouse forklift F1-2.2C is calibrated at 120ms.",
          tags: ["agv", "safety"],
        },
        OWNER_TOOL_CTX,
      )) as { id: string };
      expect(saved.id).toBeTruthy();

      const beforeStatus = (await originalStatus.execute("st-before", {}, OWNER_TOOL_CTX)) as {
        initialized: boolean;
        vaultId?: string;
        recordCounts: { active: number };
      };
      expect(beforeStatus.initialized).toBe(true);
      expect(beforeStatus.vaultId).toBeTruthy();
      expect(beforeStatus.recordCounts.active).toBeGreaterThanOrEqual(1);

      // Open a MemoryProvider handle BEFORE reload to verify an already-held handle
      // re-pins cleanly on the rebuilt runtime without losing or widening permissions.
      const providerRuntime = harness.getMemoryCapability()?.providerRuntime;
      expect(providerRuntime).toBeDefined();
      const { provider: heldProvider } = await providerRuntime!.open({
        agentId: "main",
        purpose: "search",
        context: {
          authority: {
            kind: "session",
            audience: { kind: "owner-private", sessionKey: "agent:main:main" },
          },
        },
      });
      const { provider: statusProvider } = await providerRuntime!.open({
        agentId: "main",
        purpose: "status",
        context: { authority: { kind: "system" } },
      });

      // Perform same-registration reload.
      await harness.liveService.stop?.({});
      await harness.liveService.start({});

      // 1. Original and factory-rebuilt sag_status return the same initialized vault.
      const afterStatus = (await originalStatus.execute("st-after", {}, OWNER_TOOL_CTX)) as {
        initialized: boolean;
        vaultId?: string;
        recordCounts: { active: number };
      };
      expect(afterStatus.initialized).toBe(true);
      expect(afterStatus.vaultId).toBe(beforeStatus.vaultId);
      expect(afterStatus.recordCounts.active).toBe(beforeStatus.recordCounts.active);

      const rebuiltStatus = (await statusFactory(OWNER_TOOL_CTX).execute("st-rebuilt", {}, OWNER_TOOL_CTX)) as {
        initialized: boolean;
        vaultId?: string;
      };
      expect(rebuiltStatus.initialized).toBe(true);
      expect(rebuiltStatus.vaultId).toBe(beforeStatus.vaultId);

      // 2. sag_search hits the seeded record via both original and rebuilt tools.
      const origSearchRes = (await originalSearch.execute(
        "srch-orig",
        { query: "warehouse forklift 120ms", scope: "vault" },
        OWNER_TOOL_CTX,
      )) as { hits: Array<{ title?: string }> };
      expect(origSearchRes.hits.some((h) => h.title?.includes("AGV Safety Stop Calibration"))).toBe(true);

      const rebuiltSearchRes = (await searchFactory(OWNER_TOOL_CTX).execute(
        "srch-rebuilt",
        { query: "warehouse forklift 120ms", scope: "vault" },
        OWNER_TOOL_CTX,
      )) as { hits: Array<{ title?: string }> };
      expect(rebuiltSearchRes.hits.some((h) => h.title?.includes("AGV Safety Stop Calibration"))).toBe(true);

      // 3. Control UI session action (status) & Gateway RPC work.
      const statusAction = harness.sessionActions.get("status");
      expect(statusAction).toBeDefined();
      const actionRes = await statusAction!({
        payload: {},
        client: ADMIN_CLIENT,
        sessionKey: "agent:main:main",
      });
      expect(actionRes.ok).toBe(true);
      expect((actionRes.data as { initialized: boolean; vaultId?: string }).initialized).toBe(true);
      expect((actionRes.data as { vaultId?: string }).vaultId).toBe(beforeStatus.vaultId);

      const totalRpc = harness.gatewayMethods.get(SCRIBE_RECORD_TOTAL_RPC);
      expect(totalRpc).toBeDefined();
      const totalRes = (await totalRpc!({ params: { agentId: "main" } })) as { active: number };
      expect(totalRes.active).toBe(beforeStatus.recordCounts.active);

      // 4. Held MemoryProvider and newly opened provider both work and respect ACLs.
      const heldHealth = await heldProvider.health();
      expect(heldHealth.ok).toBe(true);
      expect(heldHealth.status).toBe("ready");
      expect(heldHealth.vaultId).toBe(beforeStatus.vaultId);

      const heldSearch = await heldProvider.search({ query: "warehouse forklift 120ms" });
      expect(heldSearch.hits.some((h) => h.title?.includes("AGV Safety Stop Calibration"))).toBe(true);

      const stHealth = await statusProvider.health();
      expect(stHealth.ok).toBe(true);
      expect(stHealth.initialized).toBe(true);

      // Cross-session isolation: an ungranted conversation session cannot read owner-private records after reload.
      const ungrantedSearch = (await searchFactory(EXTERNAL_UNGRANTED_CTX).execute(
        "srch-ungranted",
        { query: "warehouse forklift 120ms", scope: "vault" },
        EXTERNAL_UNGRANTED_CTX,
      )) as { hits: Array<{ title?: string }> };
      expect(ungrantedSearch.hits).toHaveLength(0);

      // 5. Dual before_prompt_build hooks (index hook + recall gate) resume and work after reload.
      const promptHooks = harness.hooks.filter((h) => h.name === "before_prompt_build");
      expect(promptHooks).toHaveLength(2);
      const hookEvent = {
        messages: [
          {
            role: "user",
            content: "What is the AGV Safety Stop Calibration threshold for warehouse forklift?",
            // The index cutoff is this timestamp. Records are written during the test,
            // so a fixed morning time drops them once the clock passes it.
            createdAt: new Date(Date.now() + 60_000).toISOString(),
          },
        ],
      };
      const indexHookRes = (await promptHooks[0]!.handler(hookEvent, OWNER_TOOL_CTX)) as
        | { prependContext?: string; prependSystemContext?: string }
        | undefined;
      expect(indexHookRes?.prependSystemContext).toBeUndefined();
      expect(indexHookRes?.prependContext).toContain("AGV Safety Stop Calibration");

      // Ungranted conversation session gets no private index from index hook.
      const ungrantedIndexRes = await promptHooks[0]!.handler(hookEvent, EXTERNAL_UNGRANTED_CTX);
      expect(ungrantedIndexRes).toBeUndefined();

      // Recall gate hook runs against rebuilt runtime without throwing.
      const recallGateRes = (await promptHooks[1]!.handler(hookEvent, OWNER_TOOL_CTX)) as
        | { prependContext?: string }
        | undefined;
      expect(recallGateRes === undefined || typeof recallGateRes.prependContext === "string").toBe(
        true,
      );

      // Non-lifecycle errors (e.g. AccessDeniedError) are never swallowed or misclassified.
      const deniedStatus = harness.sessionActions.get("status")!;
      await expect(
        deniedStatus({ payload: {}, client: { role: "operator", scopes: [] }, sessionKey: "agent:main:main" }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof Error &&
          !isMemorySagLifecycleError(err) &&
          err.message.includes("operator.read"),
      );
    } finally {
      await harness.disposeAll().catch(() => {});
      harness.cleanup();
    }
  });

  it("handles mid-reload calls cleanly with explicit SERVICE_UNAVAILABLE, no hang, and no duplicate writes", async () => {
    const harness = createPluginHarness({
      pluginConfig: { writesEnabled: true },
    });
    try {
      await harness.liveService.start({});
      const statusTool = harness.tools.get("sag_status")!(OWNER_TOOL_CTX);
      const rememberTool = harness.tools.get("sag_remember")!(OWNER_TOOL_CTX);
      const promptHooks = harness.hooks.filter((h) => h.name === "before_prompt_build");

      await rememberTool.execute(
        "seed-before-stop",
        {
          requestId: "req-before-stop-1",
          items: [{ kind: "fact", text: "Initial persisted entry before stop." }],
        },
        OWNER_TOOL_CTX,
      );

      // Fire an in-flight read and immediately request stop() concurrently:
      // the already-admitted read completes cleanly (no hang / no raw disposed error)
      // before stop() tears down Stores.
      const inFlightRead = statusTool.execute("in-flight-read", {}, OWNER_TOOL_CTX);
      const stopping = harness.liveService.stop?.({});
      const [readOutcome] = await Promise.allSettled([inFlightRead, stopping]);
      expect(readOutcome.status).toBe("fulfilled");

      // Read and write calls while stopped fail fast with explicit SERVICE_UNAVAILABLE (not raw disposed error).
      await expect(statusTool.execute("while-stopped-read", {}, OWNER_TOOL_CTX)).rejects.toSatisfy(
        (err: unknown) =>
          isMemorySagLifecycleError(err) &&
          err.code === "SERVICE_UNAVAILABLE" &&
          err.actionHint === "retry-after-start" &&
          !err.message.includes("RegistryClient has been disposed"),
      );

      await expect(
        rememberTool.execute(
          "while-stopped-write",
          {
            requestId: "req-while-stopped-write",
            items: [{ kind: "fact", text: "Must not write or auto-replay while stopped." }],
          },
          OWNER_TOOL_CTX,
        ),
      ).rejects.toSatisfy(
        (err: unknown) => isMemorySagLifecycleError(err) && err.code === "SERVICE_UNAVAILABLE",
      );

      // Hooks stand down quietly while stopped.
      await expect(
        promptHooks[0]!.handler(
          { messages: [{ role: "user", content: "hello", createdAt: "2026-12-21T10:00:00.000Z" }] },
          OWNER_TOOL_CTX,
        ),
      ).resolves.toBeUndefined();

      // Restart: rejected write must NOT have been auto-replayed or duplicated.
      await harness.liveService.start({});
      const after = (await statusTool.execute("after-restart", {}, OWNER_TOOL_CTX)) as {
        initialized: boolean;
        recordCounts: { active: number; total: number };
      };
      expect(after.initialized).toBe(true);
      expect(after.recordCounts.active).toBe(1);
      expect(after.recordCounts.total).toBe(1);
    } finally {
      await harness.disposeAll().catch(() => {});
      harness.cleanup();
    }
  });

  it("permanently retires on onDispose/dispose, rejects old tools/provider/RPC/restart, silences old hooks, and keeps a new registration healthy", async () => {
    const rootDir = mkdtempSync(path.join(tmpdir(), "sag-retire-replace-"));
    const stateDir = path.join(rootDir, "state");
    mkdirSync(stateDir, { recursive: true });

    const oldHarness = createPluginHarness({
      stateDir,
      hostGeneration: "gen-old-1",
      pluginConfig: { writesEnabled: true, operatorRead: true },
    });
    let newHarness: ReturnType<typeof createPluginHarness> | undefined;

    try {
      await oldHarness.liveService.start({});

      const oldStatusTool = oldHarness.tools.get("sag_status")!(OWNER_TOOL_CTX);
      const oldRememberTool = oldHarness.tools.get("sag_remember")!(OWNER_TOOL_CTX);
      const oldActionStatus = oldHarness.sessionActions.get("status")!;
      const oldSkillRpc = oldHarness.gatewayMethods.get(SCRIBE_SKILL_RPC)!;
      const oldHooks = oldHarness.hooks.filter((h) => h.name === "before_prompt_build");
      const oldProviderRuntime = oldHarness.getMemoryCapability()!.providerRuntime!;

      await oldRememberTool.execute(
        "seed-secret",
        {
          requestId: "req-seed-secret-1",
          items: [
            {
              kind: "fact",
              text: "SUPER_SECRET_MEMORY_CONTENT_XYZ_999",
            },
          ],
        },
        OWNER_TOOL_CTX,
      );

      const { provider: oldHeldProvider } = await oldProviderRuntime.open({
        agentId: "main",
        purpose: "search",
        context: {
          authority: {
            kind: "session",
            audience: { kind: "owner-private", sessionKey: "agent:main:main" },
          },
        },
      });

      // Permanently retire the old instance via api.lifecycle.onDispose.
      await oldHarness.disposeAll();
      // Repeated disposal must be idempotent and never throw.
      await expect(oldHarness.disposeAll()).resolves.toBeUndefined();
      await expect(oldHarness.liveService.stop?.({})).resolves.toBeUndefined();

      // Old instance MUST NOT restart after permanent disposal.
      await expect(oldHarness.liveService.start({})).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof MemorySagLifecycleError &&
          err.code === "INSTANCE_DISPOSED" &&
          err.actionHint === "re-resolve-tool",
      );

      // Register a fresh plugin generation against the same stateDir.
      newHarness = createPluginHarness({
        stateDir,
        hostGeneration: "gen-new-2",
        pluginConfig: { writesEnabled: true, operatorRead: true },
      });
      await newHarness.liveService.start({});

      // Old instance must STILL reject all entrypoints (never forward to the new instance!).
      await expect(oldStatusTool.execute("stale-tool", {}, OWNER_TOOL_CTX)).rejects.toSatisfy(
        (err: unknown) =>
          isMemorySagLifecycleError(err) &&
          err.code === "INSTANCE_DISPOSED" &&
          err.actionHint === "re-resolve-tool",
      );
      await expect(
        oldActionStatus({ payload: {}, client: ADMIN_CLIENT, sessionKey: "agent:main:main" }),
      ).rejects.toSatisfy(
        (err: unknown) => isMemorySagLifecycleError(err) && err.code === "INSTANCE_DISPOSED",
      );
      expect(() => oldSkillRpc({ params: { scribeId: "conversations" } })).toThrow(MemorySagLifecycleError);
      await expect(
        oldProviderRuntime.open({
          agentId: "main",
          purpose: "status",
          context: { authority: { kind: "system" } },
        }),
      ).rejects.toSatisfy(
        (err: unknown) => isMemorySagLifecycleError(err) && err.code === "INSTANCE_DISPOSED",
      );
      await expect(
        oldHeldProvider.search({ query: "SECRET_QUERY_NEVER_LOG_777" }),
      ).rejects.toSatisfy(
        (err: unknown) => isMemorySagLifecycleError(err) && err.code === "INSTANCE_DISPOSED",
      );
      await expect(oldHeldProvider.health()).rejects.toSatisfy(
        (err: unknown) => isMemorySagLifecycleError(err) && err.code === "INSTANCE_DISPOSED",
      );

      // Old hooks stand down quietly without error.
      for (const h of oldHooks) {
        await expect(
          h.handler(
            {
              messages: [
                {
                  role: "user",
                  content: "SECRET_PROMPT_NEVER_LOG_888",
                  createdAt: "2026-12-21T10:00:00.000Z",
                },
              ],
            },
            OWNER_TOOL_CTX,
          ),
        ).resolves.toBeUndefined();
      }
      expect(oldHarness.logger.error).not.toHaveBeenCalled();

      // Diagnostic logs must record instanceId, serviceId, transitionAt, entrypoint, hostGeneration,
      // and MUST NEVER leak memory content, search queries, prompts, or credentials.
      const allOldLogs = [
        ...oldHarness.logs.info,
        ...oldHarness.logs.warn,
        ...oldHarness.logs.error,
      ].join("\n");
      expect(allOldLogs).toContain("event=register");
      expect(allOldLogs).toContain("event=start");
      expect(allOldLogs).toContain("event=dispose");
      expect(allOldLogs).toContain("event=reject");
      expect(allOldLogs).toContain("serviceId=memory-sag:live-state");
      expect(allOldLogs).toContain("hostGeneration=gen-old-1");
      expect(allOldLogs).toContain("transitionAt=");
      expect(allOldLogs).not.toContain("SUPER_SECRET_MEMORY_CONTENT_XYZ_999");
      expect(allOldLogs).not.toContain("SECRET_QUERY_NEVER_LOG_777");
      expect(allOldLogs).not.toContain("SECRET_PROMPT_NEVER_LOG_888");

      // New registration works normally and reads the persisted record.
      const newStatus = (await newHarness.tools
        .get("sag_status")!(OWNER_TOOL_CTX)
        .execute("new-st", {}, OWNER_TOOL_CTX)) as {
        initialized: boolean;
        recordCounts: { active: number };
      };
      expect(newStatus.initialized).toBe(true);
      expect(newStatus.recordCounts.active).toBe(1);
    } finally {
      await oldHarness.disposeAll().catch(() => {});
      await newHarness?.disposeAll().catch(() => {});
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("keeps maintenance schedule single, emits one change event per change across reloads, and releases resources on stop and dispose", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-resources-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const services: RegisteredService[] = [];
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const sched = createMockScheduler();
    let onDisposeFn: (() => Promise<void> | void) | undefined;

    const api = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: false,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
        maintenance: {
          enabled: true,
          schedule: "0 3 * * *",
          timezone: "UTC",
        },
      },
      runtime: { stateDir },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      lifecycle: {
        onDispose: (fn: () => Promise<void> | void) => {
          onDisposeFn = fn;
        },
      },
      registerService: (svc: RegisteredService) => services.push(svc),
      registerMemoryCapability: () => {},
      registerLearnContribution: () => {},
      registerGatewayMethod: () => {},
      on: () => {},
    };

    const service: MemorySagService = createMemorySagService(api as never, {
      emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
    } as never);
    const liveService = services.find((s) => s.id === "memory-sag:live-state")!;

    try {
      // Duplicate start() calls must keep exactly 1 maintenance job and 1 change subscription.
      await liveService.start({ scheduler: sched.scheduler });
      await liveService.start({ scheduler: sched.scheduler });
      expect(sched.jobs.size).toBe(1);

      const epochAfterInitialStart = service.getLifecycleState().runtimeEpoch;
      expect(epochAfterInitialStart).toBe(1);

      // Reload 5 times (stop releases Stores/workers/subscription/schedule; start rebuilds).
      for (let i = 0; i < 5; i += 1) {
        const storesBeforeStop = service.stores;
        await liveService.stop?.({});
        expect(sched.jobs.size).toBe(0);
        expect(service.getLifecycleState().phase).toBe("stopped");
        // Verify previous Stores was actually disposed on stop (no leaked workers/clients).
        await expect(storesBeforeStop.snapshot()).rejects.toThrow(/disposed/i);

        await liveService.start({ scheduler: sched.scheduler });
        expect(sched.jobs.size).toBe(1);
        expect(service.getLifecycleState().phase).toBe("running");
      }

      expect(service.getLifecycleState().runtimeEpoch).toBe(6);

      // Pause-period events must not accumulate or replay; a live change must emit ONCE.
      const emittedBefore = emitted.length;
      await service.stores.reconfigure({ reason: "post-reload-single-notify" });
      expect(emitted.length - emittedBefore).toBe(1);

      // Final permanent disposal cleans up schedule, subscription, and Stores/workers.
      const finalStores = service.stores;
      await onDisposeFn?.();
      expect(sched.jobs.size).toBe(0);
      expect(service.getLifecycleState().phase).toBe("disposed");
      expect(service.getLifecycleState().disposed).toBe(true);
      await expect(finalStores.snapshot()).rejects.toThrow(/disposed/i);

      // Subsequent dispose() is idempotent and emits nothing.
      const emittedAtDispose = emitted.length;
      await expect(service.dispose()).resolves.toBeUndefined();
      expect(emitted.length).toBe(emittedAtDispose);
    } finally {
      await service.dispose().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("regression #1: same-tick stop() + onDispose() and repeated stop+dispose settle without deadlock and dispose once", async () => {
    const runRace = async (callFactory: (live: RegisteredService, onDispose: () => Promise<void> | void, svc: MemorySagService) => Promise<unknown>[]) => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-stop-dispose-race-"));
      const stateDir = path.join(dir, "state");
      mkdirSync(stateDir, { recursive: true });

      const services: RegisteredService[] = [];
      let onDisposeFn: (() => Promise<void> | void) | undefined;
      const api = {
        id: "memory-sag",
        pluginConfig: {
          operatorRead: false,
          writesEnabled: false,
          scoring: { provider: "bm25-only" },
        },
        runtime: { stateDir },
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
        lifecycle: {
          onDispose: (fn: () => Promise<void> | void) => {
            onDisposeFn = fn;
          },
        },
        registerService: (svc: RegisteredService) => services.push(svc),
        registerMemoryCapability: () => {},
        registerLearnContribution: () => {},
        registerGatewayMethod: () => {},
        on: () => {},
      };

      const service = createMemorySagService(api as never);
      const live = services.find((s) => s.id === "memory-sag:live-state")!;
      try {
        await live.start({});
        const disposeSpy = vi.spyOn(service.stores, "dispose");

        const promises = callFactory(live, onDisposeFn!, service);
        const settled = await Promise.race([
          Promise.all(promises).then(() => "settled" as const),
          new Promise<"timeout">((resolve) => {
            const t = setTimeout(() => resolve("timeout"), 1500);
            t.unref?.();
          }),
        ]);

        expect(settled).toBe("settled");
        expect(disposeSpy).toHaveBeenCalledTimes(1);
        expect(service.getLifecycleState().phase).toBe("disposed");
        expect(service.getLifecycleState().disposed).toBe(true);
        expect(service.getLifecycleState().inFlightOperations).toBe(0);
        await expect(live.start({})).rejects.toSatisfy(
          (err: unknown) => isMemorySagLifecycleError(err) && err.code === "INSTANCE_DISPOSED",
        );
      } finally {
        await service.dispose().catch(() => {});
        rmSync(dir, { recursive: true, force: true });
      }
    };

    // Single same-tick stop() + onDispose()
    await runRace((live, onDispose) => [
      Promise.resolve(live.stop?.({})),
      Promise.resolve(onDispose()),
    ]);

    // Repeated concurrent stop() + onDispose() + service.dispose() in same tick
    await runRace((live, onDispose, svc) => [
      Promise.resolve(live.stop?.({})),
      Promise.resolve(live.stop?.({})),
      Promise.resolve(onDispose()),
      svc.dispose(),
      Promise.resolve(live.stop?.({})),
    ]);
  });

  it("regression #2: slow in-flight operation pinned to old bundle never touches new generation runtime after stop -> start", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-pinned-bundle-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const services: RegisteredService[] = [];
    const api = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: true,
        writesEnabled: false,
        scoring: { provider: "bm25-only" },
      },
      runtime: { stateDir },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      lifecycle: { onDispose: () => {} },
      registerService: (svc: RegisteredService) => services.push(svc),
      registerMemoryCapability: () => {},
      registerLearnContribution: () => {},
      registerGatewayMethod: () => {},
      on: () => {},
    };

    const service = createMemorySagService(api as never);
    const live = services.find((s) => s.id === "memory-sag:live-state")!;

    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let markEntered!: () => void;
    const enteredGate = new Promise<void>((resolve) => {
      markEntered = resolve;
    });

    try {
      await live.start({});
      const oldStores = service.stores;
      vi.spyOn(oldStores, "snapshot").mockImplementation(async () => {
        markEntered();
        await gate;
        return {
          initialized: true,
          registryId: "reg-gated",
          generation: 1,
          defaultAgent: "main",
          stores: [
            {
              storeKey: "default",
              vaultId: "default-gated",
              storeDir: path.join(stateDir, "stores", "default"),
              stateDbPath: path.join(stateDir, "stores", "default", "state.sqlite"),
              vaultDir: path.join(stateDir, "stores", "default", "vault"),
              status: "active",
              agents: ["main"],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
          grants: [],
          activeCutover: null,
          agentBindings: { main: "default" },
        };
      });

      const oldStatusPromise = service.handlers.status(
        {},
        { source: "service", agentId: "main" } as never,
      );
      await enteredGate;

      // Stop (times out drain after 3s and tears down old bundle) and start a fresh bundle.
      await live.stop?.({});
      await live.start({});

      const newStores = service.stores;
      expect(newStores).not.toBe(oldStores);
      const newForPrincipalSpy = vi.spyOn(newStores, "forPrincipal");
      const newSnapshotSpy = vi.spyOn(newStores, "snapshot");

      // Release the old gated snapshot; old handler must NOT call the new bundle.
      releaseGate();
      await expect(oldStatusPromise).rejects.toSatisfy(
        (err: unknown) => isMemorySagLifecycleError(err) && err.code === "SERVICE_UNAVAILABLE",
      );

      expect(newForPrincipalSpy).toHaveBeenCalledTimes(0);
      expect(newSnapshotSpy).toHaveBeenCalledTimes(0);

      // Fresh call on the new generation works normally.
      const freshStatus = await service.handlers.status(
        {},
        { source: "service", agentId: "main" } as never,
      );
      expect(freshStatus.initialized).toBe(false);
    } finally {
      releaseGate();
      await service.dispose().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("regression #3: repeated start() with a new scheduler cancels the maintenance job on the old scheduler", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-sched-rebind-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });

    const services: RegisteredService[] = [];
    const schedA = createMockScheduler();
    const schedB = createMockScheduler();

    const api = {
      id: "memory-sag",
      pluginConfig: {
        operatorRead: false,
        writesEnabled: true,
        scoring: { provider: "bm25-only" },
        maintenance: {
          enabled: true,
          schedule: "0 3 * * *",
          timezone: "UTC",
        },
      },
      runtime: { stateDir },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      lifecycle: { onDispose: () => {} },
      registerService: (svc: RegisteredService) => services.push(svc),
      registerMemoryCapability: () => {},
      registerLearnContribution: () => {},
      registerGatewayMethod: () => {},
      on: () => {},
    };

    const service = createMemorySagService(api as never);
    const live = services.find((s) => s.id === "memory-sag:live-state")!;

    try {
      await live.start({ scheduler: schedA.scheduler });
      expect(schedA.jobs.size).toBe(1);
      expect(schedB.jobs.size).toBe(0);

      // Rebinding to a different scheduler B must cancel the job on scheduler A.
      await live.start({ scheduler: schedB.scheduler });
      expect(schedA.jobs.size).toBe(0);
      expect(schedB.jobs.size).toBe(1);

      // Stopping must leave both schedulers with 0 jobs.
      await live.stop?.({});
      expect(schedA.jobs.size).toBe(0);
      expect(schedB.jobs.size).toBe(0);
    } finally {
      await service.dispose().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
