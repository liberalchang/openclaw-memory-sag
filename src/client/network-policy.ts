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
  // IPv6 unspecified, loopback, IPv4-compatible, discard, NAT64 local-use, ULA, link-local, site-local, multicast
  list.addSubnet("::", 96, "ipv6");
  list.addSubnet("::1", 128, "ipv6");
  list.addSubnet("100::", 64, "ipv6");
  list.addSubnet("64:ff9b:1::", 48, "ipv6");
  list.addSubnet("fc00::", 7, "ipv6");
  list.addSubnet("fe80::", 10, "ipv6");
  list.addSubnet("fec0::", 10, "ipv6");
  list.addSubnet("ff00::", 8, "ipv6");
  return list;
})();

function normalizeBareHost(host: string): string {
  const stripped = host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const zoneIdx = stripped.indexOf("%");
  return zoneIdx >= 0 ? stripped.slice(0, zoneIdx) : stripped;
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function parseIpv6Hextets(part: string): number[] | undefined {
  if (part === "") {
    return [];
  }
  const tokens = part.split(":");
  const groups: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token) {
      return undefined;
    }
    if (token.includes(".")) {
      if (i !== tokens.length - 1 || isIP(token) !== 4) {
        return undefined;
      }
      const octets = token.split(".").map((n) => Number.parseInt(n, 10));
      groups.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/i.test(token)) {
      return undefined;
    }
    groups.push(Number.parseInt(token, 16));
  }
  return groups;
}

/** Expand an IPv6 literal (including non-canonical or trailing-IPv4 forms) into 8 x 16-bit groups. */
function parseIpv6Groups(bareIpv6: string): readonly number[] | undefined {
  const halves = bareIpv6.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  if (halves.length === 1) {
    const groups = parseIpv6Hextets(halves[0]!);
    return groups && groups.length === 8 ? groups : undefined;
  }
  const left = parseIpv6Hextets(halves[0]!);
  const right = parseIpv6Hextets(halves[1]!);
  if (!left || !right) {
    return undefined;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return undefined;
  }
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/** Extract embedded IPv4 from mapped (`::ffff:0:0/96`), translated (`::ffff:0:0:0/96`), NAT64, 6to4, or Teredo IPv6. */
function extractEmbeddedIpv4(groups: readonly number[]): string | undefined {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const prefixZero4 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;
  // IPv4-mapped (::ffff:0:0/96) or IPv4-compatible (::/96)
  if (prefixZero4 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return groupsToIpv4(g6, g7);
  }
  // IPv4-translated SIIT (::ffff:0:0:0/96)
  if (prefixZero4 && g4 === 0xffff && g5 === 0) {
    return groupsToIpv4(g6, g7);
  }
  // NAT64 well-known prefix (64:ff9b::/96)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return groupsToIpv4(g6, g7);
  }
  // 6to4 (2002::/16)
  if (g0 === 0x2002) {
    return groupsToIpv4(g1, g2);
  }
  // Teredo (2001:0::/32) — client IPv4 is bitwise-inverted in g6..g7
  if (g0 === 0x2001 && g1 === 0) {
    return groupsToIpv4(g6 ^ 0xffff, g7 ^ 0xffff);
  }
  return undefined;
}

/** Check whether an IP literal (IPv4, IPv6, or mapped/transition IPv6) falls into blocked private/loopback ranges. */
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
    const groups = parseIpv6Groups(bare);
    if (!groups) {
      return true;
    }
    const embeddedV4 = extractEmbeddedIpv4(groups);
    if (embeddedV4) {
      return PRIVATE_BLOCK_LIST.check(embeddedV4, "ipv4");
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
