import type { FeatureContractDefinition } from "openclaw/plugin-sdk/feature-contract";
import type {
  FeatureHandlers,
  FeaturePluginDefinition,
} from "openclaw/plugin-sdk/feature-plugin";
import type {
  PluginEntryDefinition,
} from "openclaw/plugin-sdk/plugin-entry";
import type { ResourceProfile } from "openclaw/plugin-sdk/resource-profile";

async function tryImportSdk<T>(specifier: string): Promise<T | undefined> {
  try {
    return (await import(specifier)) as T;
  } catch {
    return undefined;
  }
}

const [
  hostPluginEntry,
  hostFeaturePlugin,
  hostFeatureContract,
  hostToolPlugin,
  hostResourceProfile,
  hostRouting,
] = await Promise.all([
  tryImportSdk<typeof import("openclaw/plugin-sdk/plugin-entry")>("openclaw/plugin-sdk/plugin-entry"),
  tryImportSdk<typeof import("openclaw/plugin-sdk/feature-plugin")>("openclaw/plugin-sdk/feature-plugin"),
  tryImportSdk<typeof import("openclaw/plugin-sdk/feature-contract")>(
    "openclaw/plugin-sdk/feature-contract",
  ),
  tryImportSdk<typeof import("openclaw/plugin-sdk/tool-plugin")>("openclaw/plugin-sdk/tool-plugin"),
  tryImportSdk<typeof import("openclaw/plugin-sdk/resource-profile")>(
    "openclaw/plugin-sdk/resource-profile",
  ),
  tryImportSdk<typeof import("openclaw/plugin-sdk/routing")>("openclaw/plugin-sdk/routing"),
]);

export const toolPluginMetadataSymbol: symbol =
  hostToolPlugin?.toolPluginMetadataSymbol ?? Symbol.for("openclaw.toolPluginMetadata");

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
      const handlers = definition.setup(api, {
        emit: () => {},
      });
      for (const [opName, op] of Object.entries(definition.contract.operations)) {
        const handler = handlers[opName as keyof THandlers];
        if (!handler) {
          continue;
        }
        if (op.tool && typeof api.registerTool === "function") {
          api.registerTool({
            name: op.tool.name,
            description: op.tool.description ?? op.description ?? opName,
            parameters: op.input,
            execute: (_toolCallId: string, input: unknown) =>
              handler(input as never, { source: "internal" }),
          });
        }
        api.session?.controls?.registerSessionAction?.({
          name: opName,
          handler: async ({ payload }: { payload: unknown }) => ({
            ok: true,
            data: await handler(payload as never, { source: "internal" }),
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
