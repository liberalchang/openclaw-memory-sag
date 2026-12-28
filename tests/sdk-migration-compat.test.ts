import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { toolPluginMetadataSymbol } from "../src/host-compat/openclaw-sdk.js";
import { createMemorySagService, type MemorySagService } from "../src/service.js";

const tempDirs: string[] = [];
const activeServices: MemorySagService[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

afterEach(async () => {
  while (activeServices.length > 0) {
    const svc = activeServices.pop()!;
    await svc.dispose();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("OpenClaw Plugin SDK migration compatibility", () => {
  it("resolves stateDir via api.runtime.state.resolveStateDir() before legacy stateDir", async () => {
    const root = makeTempDir("sag-sdk-state-");
    const modernStateDir = path.join(root, "modern-state");
    const legacyStateDir = path.join(root, "legacy-state");
    mkdirSync(modernStateDir, { recursive: true });
    mkdirSync(legacyStateDir, { recursive: true });

    const api: OpenClawPluginApi = {
      id: "memory-sag",
      pluginConfig: {},
      runtime: {
        state: {
          resolveStateDir: () => modernStateDir,
        },
        stateDir: legacyStateDir,
      },
    };

    const service = createMemorySagService(api);
    activeServices.push(service);

    await service.handlers.save_page(
      {
        requestId: "req-sdk-state-dir-001",
        type: "note",
        title: "SDK State Dir Migration",
        body: "Verifies runtime.state.resolveStateDir() is used.",
      },
      {
        source: "tool",
        toolCallId: "tc-state-1",
        tool: {
          agentId: "main",
          memoryAudience: { kind: "owner-private" },
        },
      },
    );

    expect(existsSync(path.join(modernStateDir, "memory-sag", "stores"))).toBe(true);
    expect(existsSync(path.join(legacyStateDir, "memory-sag", "stores"))).toBe(false);
  });

  it("handles deeply frozen before_prompt_build events without mutating history and supports currentUserMessage", async () => {
    const root = makeTempDir("sag-sdk-hooks-");
    const stateDir = path.join(root, "state");
    mkdirSync(stateDir, { recursive: true });

    const hooks: Array<(event: unknown, ctx?: unknown) => Promise<unknown>> = [];
    const api: OpenClawPluginApi = {
      id: "memory-sag",
      pluginConfig: {
        recallGate: {
          mode: "live",
          mediumThreshold: 0.01,
          highThreshold: 0.01,
          maxCandidates: 5,
        },
        scoring: {
          provider: "host-decisions",
        },
      },
      runtime: {
        state: {
          resolveStateDir: () => stateDir,
        },
        decisions: {
          evaluateV2: async ({ questions }) => ({
            status: "ok",
            result: {
              answers: Object.fromEntries(
                Object.keys(questions).map((k) => [k, { type: "boolean", answer: true, probabilityTrue: 0.95 }]),
              ),
            },
          }),
        },
      },
      on(hookName, handler) {
        if (hookName === "before_prompt_build") {
          hooks.push(handler as (event: unknown, ctx?: unknown) => Promise<unknown>);
        }
      },
    };

    const service = createMemorySagService(api);
    activeServices.push(service);

    await service.handlers.save_page(
      {
        requestId: "req-sdk-frozen-hook-001",
        type: "note",
        title: "Frozen Prompt Hook Note",
        body: "AlphaProtocol calibration sequence uses beacon offset 42.",
      },
      {
        source: "tool",
        toolCallId: "tc-hook-1",
        tool: {
          agentId: "main",
          memoryAudience: { kind: "owner-private" },
        },
      },
    );

    expect(hooks.length).toBe(2);

    const frozenEvent = deepFreeze({
      prompt: "system wrapper prompt",
      currentUserMessage: "AlphaProtocol beacon offset",
      messages: [
        {
          role: "user",
          createdAt: new Date(Date.now() + 60_000).toISOString(),
          content: [{ type: "text", text: "AlphaProtocol beacon offset" }],
        },
      ],
    });
    const frozenCtx = deepFreeze({
      agentId: "main",
      sessionKey: "agent:main:main",
      memoryAudience: { kind: "owner-private" },
      sandboxed: false,
    });

    const results = await Promise.all(hooks.map((fn) => fn(frozenEvent, frozenCtx)));
    expect(results[0]).not.toHaveProperty("prependSystemContext");
    expect(results[0]).toMatchObject({
      prependContext: expect.stringContaining("Frozen Prompt Hook Note"),
    });
    expect(results[1]).toMatchObject({
      prependContext: expect.stringContaining("AlphaProtocol"),
    });
  });

  it("aligns toolPluginMetadataSymbol fallback with OpenClaw host symbol", () => {
    expect(toolPluginMetadataSymbol).toBe(Symbol.for("openclaw.plugin-sdk.tool-plugin.metadata"));
  });

  it("contains no removed or removal-pending SDK subpath imports in src/ or types/", () => {
    const pkgRoot = path.resolve(import.meta.dirname, "..");
    const files = [
      ...walkSourceFiles(path.join(pkgRoot, "src")),
      ...walkSourceFiles(path.join(pkgRoot, "types")),
    ];
    const forbidden = [
      "openclaw/plugin-sdk/memory-host-core",
      "openclaw/plugin-sdk/compat",
      "openclaw/plugin-sdk/infra-runtime",
      "openclaw/plugin-sdk/config-runtime",
      "openclaw/plugin-sdk/channel-lifecycle",
      "openclaw/plugin-sdk/channel-message",
      "openclaw/plugin-sdk/channel-reply-pipeline",
      "openclaw/extension-api",
    ];

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const spec of forbidden) {
        expect(content, `${file} should not reference ${spec}`).not.toContain(spec);
      }
    }
  });
});
