import type { MemoryPluginCapability } from "openclaw/plugin-sdk/memory-host-core";
import type { FederatedSearchEngine } from "../retrieval/federated.js";
import type { Stores } from "../stores/stores.js";
/**
 * Create the OpenClaw `memory-host-core` `providerRuntime` backed by `Stores` and
 * `FederatedSearchEngine`. Uses `fast` BM25 search (`automaticRecall: { eligible: false }`),
 * enforces `pinPrincipal` revocation, supports 1-based line `get()` (<= 200 lines) with
 * 5-state anchor citations, and leaks zero content for `purpose: "status"`.
 */
export declare function createMemorySagProviderRuntime(stores: Stores, federated: FederatedSearchEngine): NonNullable<MemoryPluginCapability["providerRuntime"]>;
//# sourceMappingURL=provider.d.ts.map