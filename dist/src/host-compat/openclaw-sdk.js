async function tryImportSdk(specifier) {
    try {
        return (await import(specifier));
    }
    catch {
        return undefined;
    }
}
const [hostPluginEntry, hostFeaturePlugin, hostFeatureContract, hostToolPlugin, hostResourceProfile, hostRouting,] = await Promise.all([
    tryImportSdk("openclaw/plugin-sdk/plugin-entry"),
    tryImportSdk("openclaw/plugin-sdk/feature-plugin"),
    tryImportSdk("openclaw/plugin-sdk/feature-contract"),
    tryImportSdk("openclaw/plugin-sdk/tool-plugin"),
    tryImportSdk("openclaw/plugin-sdk/resource-profile"),
    tryImportSdk("openclaw/plugin-sdk/routing"),
]);
export const toolPluginMetadataSymbol = hostToolPlugin?.toolPluginMetadataSymbol ?? Symbol.for("openclaw.toolPluginMetadata");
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
            const handlers = definition.setup(api, {
                emit: () => { },
            });
            for (const [opName, op] of Object.entries(definition.contract.operations)) {
                const handler = handlers[opName];
                if (!handler) {
                    continue;
                }
                if (op.tool && typeof api.registerTool === "function") {
                    api.registerTool({
                        name: op.tool.name,
                        description: op.tool.description ?? op.description ?? opName,
                        parameters: op.input,
                        execute: (_toolCallId, input) => handler(input, { source: "internal" }),
                    });
                }
                api.session?.controls?.registerSessionAction?.({
                    name: opName,
                    handler: async ({ payload }) => ({
                        ok: true,
                        data: await handler(payload, { source: "internal" }),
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