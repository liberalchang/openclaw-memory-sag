import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** Maximum HTTP redirects followed per outbound request. */
export const MAX_OUTBOUND_REDIRECTS = 3;

/** Injectable DNS lookup for unit tests; defaults to system dns.lookup({ all: true }). */
export type HostLookup = (hostname: string) => Promise<string[]>;

export type ValidatedOutboundTarget = {
  url: URL;
  addresses: string[];
};

async function defaultLookupHost(hostname: string): Promise<string[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

const PRIVATE_BLOCK_LIST = (() => {
  const list = new BlockList();
  // IPv4 private, loopback, CGNAT, link-local, unspecified, multicast, reserved
  list.addSubnet("0.0.0.0", 8, "ipv4");
  list.addSubnet("10.0.0.0", 8, "ipv4");
  list.addSubnet("100.64.0.0", 10, "ipv4");
  list.addSubnet("127.0.0.0", 8, "ipv4");
  list.addSubnet("169.254.0.0", 16, "ipv4");
  list.addSubnet("172.16.0.0", 12, "ipv4");
  list.addSubnet("192.168.0.0", 16, "ipv4");
  list.addSubnet("224.0.0.0", 4, "ipv4");
  list.addSubnet("240.0.0.0", 4, "ipv4");
  // IPv6 unspecified, loopback, unique-local, link-local, multicast
  list.addSubnet("::", 128, "ipv6");
  list.addSubnet("::1", 128, "ipv6");
  list.addSubnet("fc00::", 7, "ipv6");
  list.addSubnet("fe80::", 10, "ipv6");
  list.addSubnet("ff00::", 8, "ipv6");
  return list;
})();

function normalizeBareHost(host: string): string {
  const stripped = host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const zoneIdx = stripped.indexOf("%");
  return zoneIdx >= 0 ? stripped.slice(0, zoneIdx) : stripped;
}

/** Extract IPv4 address from IPv4-mapped IPv6 forms (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1). */
function extractMappedIpv4(bareIpv6: string): string | undefined {
  if (!bareIpv6.startsWith("::ffff:")) {
    return undefined;
  }
  const rest = bareIpv6.slice("::ffff:".length);
  if (isIP(rest) === 4) {
    return rest;
  }
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
  if (!hexMatch) {
    return undefined;
  }
  const hi = Number.parseInt(hexMatch[1]!, 16);
  const lo = Number.parseInt(hexMatch[2]!, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/** Check whether an IP literal (IPv4, IPv6, or mapped IPv6) falls into blocked private/loopback ranges. */
export function isPrivateOrBlockedIp(rawIp: string): boolean {
  const bare = normalizeBareHost(rawIp);
  const family = isIP(bare);
  if (family === 4) {
    return PRIVATE_BLOCK_LIST.check(bare, "ipv4");
  }
  if (family === 6) {
    if (PRIVATE_BLOCK_LIST.check(bare, "ipv6")) {
      return true;
    }
    const mappedV4 = extractMappedIpv4(bare);
    if (mappedV4) {
      return PRIVATE_BLOCK_LIST.check(mappedV4, "ipv4");
    }
    return false;
  }
  return true;
}

/** Check whether a literal hostname is private, loopback, or single-label local. */
export function isPrivateOrBlockedHostname(hostname: string): boolean {
  const bare = normalizeBareHost(hostname);
  if (!bare) {
    return true;
  }
  if (bare === "localhost" || bare.endsWith(".localhost") || bare === "localhost.localdomain") {
    return true;
  }
  if (isIP(bare) !== 0) {
    return isPrivateOrBlockedIp(bare);
  }
  if (!bare.includes(".")) {
    return true;
  }
  return false;
}

function parseHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid outbound URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Blocked outbound protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Blocked outbound URL containing embedded credentials.");
  }
  return parsed;
}

/**
 * Validate outbound HTTP(S) target URL and resolve DNS addresses once so the
 * caller can pin the underlying TCP socket to verified IPs.
 */
export async function validateOutboundUrl(
  rawUrl: string,
  allowPrivateNetwork: boolean,
  lookup?: HostLookup,
): Promise<ValidatedOutboundTarget> {
  const url = parseHttpUrl(rawUrl);
  const bareHost = normalizeBareHost(url.hostname);

  if (!allowPrivateNetwork && isPrivateOrBlockedHostname(bareHost)) {
    throw new Error(`Outbound target blocked: private or loopback host "${url.hostname}"`);
  }

  let addresses: string[];
  if (isIP(bareHost) !== 0) {
    addresses = [bareHost];
  } else {
    const resolve = lookup ?? defaultLookupHost;
    const rawAddresses = await resolve(bareHost);
    addresses = [...new Set(rawAddresses.map(normalizeBareHost).filter(Boolean))];
    if (addresses.length === 0) {
      throw new Error(`Outbound host blocked: DNS lookup returned no addresses for "${url.hostname}"`);
    }
  }

  if (!allowPrivateNetwork) {
    for (const addr of addresses) {
      if (isPrivateOrBlockedIp(addr)) {
        throw new Error(
          `Outbound target blocked: host "${url.hostname}" resolved to private/loopback address "${addr}"`,
        );
      }
    }
  }

  return { url, addresses };
}
