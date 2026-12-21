/**
 * Full OpenClaw `memory-sag` plugin entry declaring `kind: "memory"`,
 * `reload.noopPrefixes`, all 20 `sag_*` tools, 15 Control UI operator actions,
 * `MemoryCapability`, `LearnContribution`, dual `before_prompt_build` hooks,
 * and `apiVersion: 2` service lifecycle.
 */
declare const memorySagPlugin: {
    id: string;
    name: string;
    description: string;
    configSchema: Record<string, unknown>;
    reload: {
        turnHandover: true;
        noopPrefixes: readonly ["plugins.entries.memory-sag.config.stores", "plugins.entries.memory-sag.config.scoring", "plugins.entries.memory-sag.config.library", "plugins.entries.memory-sag.config.maintenance"];
    };
    register(api: import("openclaw/plugin-sdk/plugin-entry").OpenClawPluginApi): void;
};
export { contract } from "./contract.js";
export { browserContract, type FullOutputContract } from "./browser-contract.js";
export { createMemorySagService, type CreateMemorySagServiceOptions, type MemorySagService, } from "./service.js";
export { isMemorySagLifecycleError, MemorySagLifecycleError, type LifecycleSnapshot, type MemorySagLifecycleErrorCode, } from "./lifecycle.js";
export default memorySagPlugin;
//# sourceMappingURL=index.d.ts.map