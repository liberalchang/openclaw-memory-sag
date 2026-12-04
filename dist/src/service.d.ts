import type { FeatureEventEmitter, FeatureHandlers } from "openclaw/plugin-sdk/feature-plugin";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { type HostLookup } from "./client/network-policy.js";
import { type MemorySagConfig } from "./config/schema.js";
import type { FullOutputContract } from "./contract.js";
import { LibraryClient } from "./library/client.js";
import { FederatedSearchEngine } from "./retrieval/federated.js";
import { type Scorer } from "./retrieval/scorer.js";
import { Stores } from "./stores/stores.js";
/** Observable startup-event delivery counters (regression tests and diagnostics). */
export type ChangeEventDeliveryStats = {
    /** True once the plugin Gateway service `start()` has completed. */
    ready: boolean;
    /** Events currently held in the pre-ready queue. */
    queued: number;
    /** Events successfully handed to the host feature event emitter. */
    emitted: number;
    /** Events discarded (queue overflow, emitter failure, or teardown). */
    dropped: number;
};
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
    getChangeEventStats: () => ChangeEventDeliveryStats;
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
/** A Vault record as the records summaries read it; migrated records may miss fields. */
export type RecordOutputSource = {
    id?: unknown;
    title?: unknown;
    kind?: unknown;
    type?: unknown;
    path?: unknown;
    lifecycle?: unknown;
    revision?: unknown;
    hash?: unknown;
    metadata?: unknown;
    body?: unknown;
};
/**
 * Project every field the `records` and `records_detail` contracts require the same way. Older
 * or migrated records can miss metadata timestamps or carry malformed values, and a missing
 * required field would fail the host's output-schema check; each field falls back to a value of
 * its contract type. Timestamps prefer `recorded_at`, then `created_at`, then `updated_at`, and
 * are always strings.
 */
export declare function recordOutputFields(record: RecordOutputSource): {
    supersededBy?: string;
    mergedInto?: string;
    mergedFrom?: string[];
    dueAt?: string | undefined;
    occurredAt?: string | undefined;
    assertionOrigin?: string | undefined;
    claimKind?: string | undefined;
    id: string;
    title: string;
    kind: "page" | "claim" | "relationship";
    type: string;
    path: string;
    lifecycle: string;
    revision: number;
    hash: string;
    updatedAt: string;
    recordedAt: string;
    aliases: string[];
    tags: string[];
};
/**
 * Create the full `memory-sag` plugin service wiring `Stores`, `LibraryClient`,
 * `StorageClient`, dynamic `Scorer`, `FederatedSearchEngine`, all 20 `sag_*` tools,
 * all 15 Control UI operator actions, `MemoryCapability`, `LearnContribution`,
 * both `before_prompt_build` hooks, and `apiVersion: 2` service lifecycle.
 */
export declare function createMemorySagService(api: OpenClawPluginApi, events?: FeatureEventEmitter<FullOutputContract>, options?: CreateMemorySagServiceOptions): MemorySagService;
//# sourceMappingURL=service.d.ts.map