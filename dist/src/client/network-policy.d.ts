/** Maximum HTTP redirects followed per outbound request. */
export declare const MAX_OUTBOUND_REDIRECTS = 3;
/** Injectable DNS lookup for unit tests; defaults to system dns.lookup({ all: true }). */
export type HostLookup = (hostname: string) => Promise<string[]>;
export type ValidatedOutboundTarget = {
    url: URL;
    addresses: string[];
};
/** Check whether an IP literal (IPv4, IPv6, or mapped/transition IPv6) falls into blocked private/loopback ranges. */
export declare function isPrivateOrBlockedIp(rawIp: string): boolean;
/** Check whether a literal hostname is private, loopback, or single-label local. */
export declare function isPrivateOrBlockedHostname(hostname: string): boolean;
/**
 * Validate outbound HTTP(S) target URL and resolve DNS addresses once so the
 * caller can pin the underlying TCP socket to verified IPs.
 */
export declare function validateOutboundUrl(rawUrl: string, allowPrivateNetwork: boolean, lookup?: HostLookup): Promise<ValidatedOutboundTarget>;
//# sourceMappingURL=network-policy.d.ts.map