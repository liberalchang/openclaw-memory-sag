import type { LookupAddress, LookupOptions } from "node:dns";
import { type HostLookup } from "./network-policy.js";
export type PinnedFetchInit = RequestInit & {
    allowPrivateNetwork: boolean;
    timeoutMs: number;
    lookup?: HostLookup;
};
type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
/** Build a custom net.connect lookup function pinned to validated IP addresses. */
export declare function createPinnedLookup(hostname: string, pinnedAddresses: readonly string[]): (host: string, options: LookupOptions, callback: LookupCallback) => void;
/**
 * Execute an HTTP(S) request using DNS-pinning via `undici` Agent and re-validate
 * every redirect hop (up to 3 redirects) against SSRF network policy.
 */
export declare function pinnedFetch(input: string | URL, init: PinnedFetchInit): Promise<Response>;
export {};
//# sourceMappingURL=pinned-fetch.d.ts.map