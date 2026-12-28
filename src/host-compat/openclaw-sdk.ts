import type { FeatureContractDefinition } from "openclaw/plugin-sdk/feature-contract";
import type {
  FeatureHandlers,
  FeaturePluginDefinition,
  FeatureSessionClient,
} from "openclaw/plugin-sdk/feature-plugin";
import type {
  OpenClawPluginToolContext,
  PluginEntryDefinition,
} from "openclaw/plugin-sdk/plugin-entry";
import type { ResourceProfile } from "openclaw/plugin-sdk/resource-profile";

import { createRequire } from "node:module";

// Host SDK bindings must be resolved synchronously: the host loads this plugin
// entry with require(), and a top-level await anywhere in the static graph fails
// with ERR_REQUIRE_ASYNC_MODULE before any fallback can run. Synchronous optional
// loading keeps host SDK delegation when available and falls back to the built-in
// implementations below otherwise. See docs/2026-12-04-memory-sag-require-load-fix.md.
const requireSdk = createRequire(import.meta.url);

function tryRequireSdk<T>(specifier: string): T | undefined {
  try {
    return requireSdk(specifier) as T;
  } catch {
    return undefined;
  }
}

const hostPluginEntry = tryRequireSdk<typeof import("openclaw/plugin-sdk/plugin-entry")>(
  "openclaw/plugin-sdk/plugin-entry",
);
const hostFeaturePlugin = tryRequireSdk<typeof import("openclaw/plugin-sdk/feature-plugin")>(
  "openclaw/plugin-sdk/feature-plugin",
);
const hostFeatureContract = tryRequireSdk<typeof import("openclaw/plugin-sdk/feature-contract")>(
  "openclaw/plugin-sdk/feature-contract",
);
const hostToolPlugin = tryRequireSdk<typeof import("openclaw/plugin-sdk/tool-plugin")>(
  "openclaw/plugin-sdk/tool-plugin",
);
const hostResourceProfile = tryRequireSdk<typeof import("openclaw/plugin-sdk/resource-profile")>(
  "openclaw/plugin-sdk/resource-profile",
);
const hostRouting = tryRequireSdk<typeof import("openclaw/plugin-sdk/routing")>(
  "openclaw/plugin-sdk/routing",
);

export const toolPluginMetadataSymbol: symbol =
  hostToolPlugin?.toolPluginMetadataSymbol ??
  Symbol.for("openclaw.plugin-sdk.tool-plugin.metadata");

/** Wrap plugin entry metadata, delegating to OpenClaw SDK when present. */
export function definePluginEntry<T extends PluginEntryDefinition>(entry: T): T {
  if (typeof hostPluginEntry?.definePluginEntry === "function") {
    return hostPluginEntry.definePluginEntry(entry);
  }
  return entry;
}

/** Wrap plugin JSON config schema helper, delegating to OpenClaw SDK when present. */
export function buildJsonPluginConfigSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  if (typeof hostPluginEntry?.buildJsonPluginConfigSchema === "function") {
    return hostPluginEntry.buildJsonPluginConfigSchema(schema);
  }
  return schema;
}

/** Define a feature contract, delegating to OpenClaw SDK when present. */
export function defineFeatureContract<T extends FeatureContractDefinition>(contract: T): T {
  if (typeof hostFeatureContract?.defineFeatureContract === "function") {
    return hostFeatureContract.defineFeatureContract(contract);
  }
  return contract;
}

/** Define a feature plugin, delegating to OpenClaw SDK when present. */
export function defineFeaturePlugin<
  TContract extends FeatureContractDefinition,
  THandlers extends FeatureHandlers<TContract>,
>(definition: FeaturePluginDefinition<TContract, THandlers>): PluginEntryDefinition {
  if (typeof hostFeaturePlugin?.defineFeaturePlugin === "function") {
    return hostFeaturePlugin.defineFeaturePlugin(definition);
  }
  const entry: PluginEntryDefinition = {
    id: definition.contract.pluginId,
    name: definition.name,
    description: definition.description,
    register(api) {
      const controls = api.session?.controls as
        | {
            registerSessionAction?: (action: unknown) => void;
            emitSessionEvent?: (event: string, payload: unknown) => void;
          }
        | undefined;
      const handlers = definition.setup(api, {
        emit: (event, payload) => {
          controls?.emitSessionEvent?.(event, payload);
        },
      });
      for (const [opName, op] of Object.entries(definition.contract.operations)) {
        const handler = handlers[opName as keyof THandlers];
        if (!handler) {
          continue;
        }
        if (op.tool && typeof api.registerTool === "function") {
          const toolDef = op.tool;
          const makeTool = (ctx: OpenClawPluginToolContext = {}) => ({
            name: toolDef.name,
            description: toolDef.description ?? op.description ?? opName,
            parameters: op.input,
            execute: (toolCallId: string, input: unknown, callCtx?: OpenClawPluginToolContext) =>
              handler(input as never, {
                source: "tool",
                toolCallId,
                tool: (callCtx ?? ctx) as {
                  agentId?: string;
                  sessionKey?: string;
                  sessionId?: string;
                  workspaceDir?: string;
                  sandboxed?: boolean;
                  memoryAudience?: unknown;
                  assertMemoryAudienceCurrent?: () => void;
                },
              }),
          });
          const defaultTool = makeTool({});
          const toolFactory = Object.assign(
            (ctx: OpenClawPluginToolContext) => makeTool(ctx),
            {
              description: defaultTool.description,
              parameters: defaultTool.parameters,
              execute: defaultTool.execute,
            },
          );
          Object.defineProperty(toolFactory, "name", {
            value: toolDef.name,
            configurable: true,
          });
          api.registerTool(toolFactory, {
            name: toolDef.name,
            profiles: toolDef.profiles,
            sideEffecting: toolDef.sideEffecting,
          });
        }
        controls?.registerSessionAction?.({
          name: opName,
          handler: async (req: {
            payload?: unknown;
            client?: FeatureSessionClient;
            sessionKey?: string;
          }) => ({
            ok: true,
            data: await handler((req?.payload ?? {}) as never, {
              source: "session-action",
              action: {
                client: req?.client,
                sessionKey: req?.sessionKey,
              },
            }),
          }),
        });
      }
    },
  };
  Object.defineProperty(entry, toolPluginMetadataSymbol, {
    value: {
      pluginId: definition.contract.pluginId,
      operations: Object.keys(definition.contract.operations),
    },
    enumerable: false,
  });
  return entry;
}

/** Read tool metadata attached to a feature plugin entry. */
export function getToolPluginMetadata(plugin: unknown): Record<string, unknown> | undefined {
  if (typeof hostToolPlugin?.getToolPluginMetadata === "function") {
    return hostToolPlugin.getToolPluginMetadata(plugin);
  }
  if (plugin && typeof plugin === "object") {
    return Reflect.get(plugin, toolPluginMetadataSymbol) as Record<string, unknown> | undefined;
  }
  return undefined;
}

/** Return the active host resource profile (`lean`, `standard`, or `full`). */
export function getResourceProfile(): ResourceProfile {
  if (typeof hostResourceProfile?.getResourceProfile === "function") {
    return hostResourceProfile.getResourceProfile();
  }
  const env = process.env.OPENCLAW_RESOURCE_PROFILE?.trim().toLowerCase();
  if (env === "lean" || env === "full" || env === "standard") {
    return env;
  }
  return "standard";
}

/** Normalize an OpenClaw agent identifier. */
export function normalizeAgentId(agentId: string): string {
  if (typeof hostRouting?.normalizeAgentId === "function") {
    return hostRouting.normalizeAgentId(agentId);
  }
  return agentId.trim().toLowerCase();
}
