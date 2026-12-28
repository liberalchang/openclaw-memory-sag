import { createRequire } from "node:module";
// Host SDK bindings must be resolved synchronously: the host loads this plugin
// entry with require(), and a top-level await anywhere in the static graph fails
// with ERR_REQUIRE_ASYNC_MODULE before any fallback can run. Synchronous optional
// loading keeps host SDK delegation when available and falls back to the built-in
// implementations below otherwise. See docs/2026-12-04-memory-sag-require-load-fix.md.
const requireSdk = createRequire(import.meta.url);
function tryRequireSdk(specifier) {
    try {
        return requireSdk(specifier);
    }
    catch {
        return undefined;
    }
}
const hostPluginEntry = tryRequireSdk("openclaw/plugin-sdk/plugin-entry");
const hostFeaturePlugin = tryRequireSdk("openclaw/plugin-sdk/feature-plugin");
const hostFeatureContract = tryRequireSdk("openclaw/plugin-sdk/feature-contract");
const hostToolPlugin = tryRequireSdk("openclaw/plugin-sdk/tool-plugin");
const hostResourceProfile = tryRequireSdk("openclaw/plugin-sdk/resource-profile");
const hostRouting = tryRequireSdk("openclaw/plugin-sdk/routing");
export const toolPluginMetadataSymbol = hostToolPlugin?.toolPluginMetadataSymbol ??
    Symbol.for("openclaw.plugin-sdk.tool-plugin.metadata");
/** Wrap plugin entry metadata, delegating to OpenClaw SDK when present. */
export function definePluginEntry(entry) {
    if (typeof hostPluginEntry?.definePluginEntry === "function") {
        return hostPluginEntry.definePluginEntry(entry);
    }
    return entry;
}
/** Wrap plugin JSON config schema helper, delegating to OpenClaw SDK when present. */
export function buildJsonPluginConfigSchema(schema) {
    if (typeof hostPluginEntry?.buildJsonPluginConfigSchema === "function") {
        return hostPluginEntry.buildJsonPluginConfigSchema(schema);
    }
    return schema;
}
/** Define a feature contract, delegating to OpenClaw SDK when present. */
export function defineFeatureContract(contract) {
    if (typeof hostFeatureContract?.defineFeatureContract === "function") {
        return hostFeatureContract.defineFeatureContract(contract);
    }
    return contract;
}
/** Define a feature plugin, delegating to OpenClaw SDK when present. */
export function defineFeaturePlugin(definition) {
    if (typeof hostFeaturePlugin?.defineFeaturePlugin === "function") {
        return hostFeaturePlugin.defineFeaturePlugin(definition);
    }
    const entry = {
        id: definition.contract.pluginId,
        name: definition.name,
        description: definition.description,
        register(api) {
            const controls = api.session?.controls;
            const handlers = definition.setup(api, {
                emit: (event, payload) => {
                    controls?.emitSessionEvent?.(event, payload);
                },
            });
            for (const [opName, op] of Object.entries(definition.contract.operations)) {
                const handler = handlers[opName];
                if (!handler) {
                    continue;
                }
                if (op.tool && typeof api.registerTool === "function") {
                    const toolDef = op.tool;
                    const makeTool = (ctx = {}) => ({
                        name: toolDef.name,
                        description: toolDef.description ?? op.description ?? opName,
                        parameters: op.input,
                        execute: (toolCallId, input, callCtx) => handler(input, {
                            source: "tool",
                            toolCallId,
                            tool: (callCtx ?? ctx),
                        }),
                    });
                    const defaultTool = makeTool({});
                    const toolFactory = Object.assign((ctx) => makeTool(ctx), {
                        description: defaultTool.description,
                        parameters: defaultTool.parameters,
                        execute: defaultTool.execute,
                    });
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
                    handler: async (req) => ({
                        ok: true,
                        data: await handler((req?.payload ?? {}), {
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
export function getToolPluginMetadata(plugin) {
    if (typeof hostToolPlugin?.getToolPluginMetadata === "function") {
        return hostToolPlugin.getToolPluginMetadata(plugin);
    }
    if (plugin && typeof plugin === "object") {
        return Reflect.get(plugin, toolPluginMetadataSymbol);
    }
    return undefined;
}
/** Return the active host resource profile (`lean`, `standard`, or `full`). */
export function getResourceProfile() {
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
export function normalizeAgentId(agentId) {
    if (typeof hostRouting?.normalizeAgentId === "function") {
        return hostRouting.normalizeAgentId(agentId);
    }
    return agentId.trim().toLowerCase();
}
//# sourceMappingURL=openclaw-sdk.js.map