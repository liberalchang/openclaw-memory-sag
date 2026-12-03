import type { FeatureContractDefinition } from "openclaw/plugin-sdk/feature-contract";
import type { FeatureHandlers, FeaturePluginDefinition } from "openclaw/plugin-sdk/feature-plugin";
import type { PluginEntryDefinition } from "openclaw/plugin-sdk/plugin-entry";
import type { ResourceProfile } from "openclaw/plugin-sdk/resource-profile";
export declare const toolPluginMetadataSymbol: symbol;
/** Wrap plugin entry metadata, delegating to OpenClaw SDK when present. */
export declare function definePluginEntry<T extends PluginEntryDefinition>(entry: T): T;
/** Wrap plugin JSON config schema helper, delegating to OpenClaw SDK when present. */
export declare function buildJsonPluginConfigSchema(schema: Record<string, unknown>): Record<string, unknown>;
/** Define a feature contract, delegating to OpenClaw SDK when present. */
export declare function defineFeatureContract<T extends FeatureContractDefinition>(contract: T): T;
/** Define a feature plugin, delegating to OpenClaw SDK when present. */
export declare function defineFeaturePlugin<TContract extends FeatureContractDefinition, THandlers extends FeatureHandlers<TContract>>(definition: FeaturePluginDefinition<TContract, THandlers>): PluginEntryDefinition;
/** Read tool metadata attached to a feature plugin entry. */
export declare function getToolPluginMetadata(plugin: unknown): Record<string, unknown> | undefined;
/** Return the active host resource profile (`lean`, `standard`, or `full`). */
export declare function getResourceProfile(): ResourceProfile;
/** Normalize an OpenClaw agent identifier. */
export declare function normalizeAgentId(agentId: string): string;
//# sourceMappingURL=openclaw-sdk.d.ts.map