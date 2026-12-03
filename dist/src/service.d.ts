import type { FeatureEventEmitter, FeatureHandlers } from "openclaw/plugin-sdk/feature-plugin";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { type HostLookup } from "./client/network-policy.js";
import { type MemorySagConfig } from "./config/schema.js";
import type { FullOutputContract } from "./contract.js";
import { LibraryClient } from "./library/client.js";
import { FederatedSearchEngine } from "./retrieval/federated.js";
import { type Scorer } from "./retrieval/scorer.js";
import { Stores } from "./stores/stores.js";
export type CreateMemorySagServiceOptions = {
    /** Optional DNS lookup override (primarily for SSRF unit tests). */
    lookup?: HostLookup;
};
export type MemorySagService = {
    stores: Stores;
    libraryClient: LibraryClient;
    federated: FederatedSearchEngine;
    handlers: FeatureHandlers<FullOutputContract>;
    getScorer: () => Scorer;
    getConfig: () => MemorySagConfig;
    dispose: () => Promise<void>;
};
/**
 * Project lifecycle replacement/merge chain metadata into optional list-summary fields.
 * Malformed metadata is ignored so existing summaries stay byte-identical when absent.
 */
export declare function recordLifecycleFields(metadata: Record<string, unknown>): {
    supersededBy?: string;
    mergedInto?: string;
    mergedFrom?: string[];
};
/**
 * Create the full `memory-sag` plugin service wiring `Stores`, `LibraryClient`,
 * `StorageClient`, dynamic `Scorer`, `FederatedSearchEngine`, all 20 `sag_*` tools,
 * all 15 Control UI operator actions, `MemoryCapability`, `LearnContribution`,
 * both `before_prompt_build` hooks, and `apiVersion: 2` service lifecycle.
 */
export declare function createMemorySagService(api: OpenClawPluginApi, events?: FeatureEventEmitter<FullOutputContract>, options?: CreateMemorySagServiceOptions): MemorySagService;
//# sourceMappingURL=service.d.ts.map