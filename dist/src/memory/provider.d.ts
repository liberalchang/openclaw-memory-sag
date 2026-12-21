import type { MemoryPluginCapability } from "openclaw/plugin-sdk/memory-host-core";
import type { FederatedSearchEngine } from "../retrieval/federated.js";
import type { Stores } from "../stores/stores.js";
export type ProviderRuntimeBundle = {
    runtimeEpoch: number;
    stores: Stores;
    federated: FederatedSearchEngine;
};
export type ProviderRuntimeAdapter = {
    runOperation: <T>(entrypoint: string, fn: (runtime: ProviderRuntimeBundle) => Promise<T>) => Promise<T>;
};
export declare function createMemorySagProviderRuntime(stores: Stores, federated: FederatedSearchEngine, adapter?: ProviderRuntimeAdapter): NonNullable<MemoryPluginCapability["providerRuntime"]>;
//# sourceMappingURL=provider.d.ts.map