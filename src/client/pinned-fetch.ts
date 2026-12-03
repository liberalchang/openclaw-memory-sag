import type { LookupAddress, LookupOptions } from "node:dns";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import {
  MAX_OUTBOUND_REDIRECTS,
  validateOutboundUrl,
  type HostLookup,
} from "./network-policy.js";

export type PinnedFetchInit = RequestInit & {
  allowPrivateNetwork: boolean;
  timeoutMs: number;
  lookup?: HostLookup;
};

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function stripBrackets(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

/** Build a custom net.connect lookup function pinned to validated IP addresses. */
export function createPinnedLookup(hostname: string, pinnedAddresses: readonly string[]) {
  const expected = stripBrackets(hostname);
  const addresses = pinnedAddresses.map(stripBrackets).filter((a) => isIP(a) !== 0);

  return (host: string, options: LookupOptions, callback: LookupCallback): void => {
    const normalized = stripBrackets(String(host ?? ""));
    if (normalized !== expected) {
      callback(new Error(`Blocked unpinned hostname lookup: ${host}`), "");
      return;
    }
    if (addresses.length === 0) {
      callback(new Error(`No pinned IP addresses available for host: ${host}`), "");
      return;
    }

    const preferV6 = options.family === 6 || options.family === "IPv6";
    const v6 = addresses.filter((a) => isIP(a) === 6);
    const v4 = addresses.filter((a) => isIP(a) === 4);
    const ordered = preferV6 ? [...v6, ...v4] : [...v4, ...v6];
    const filtered =
      options.family === 4 || options.family === "IPv4"
        ? v4
        : options.family === 6 || options.family === "IPv6"
          ? v6
          : ordered;

    if (filtered.length === 0) {
      callback(new Error(`No matching IP family for host: ${host}`), "");
      return;
    }

    if (options.all) {
      const list: LookupAddress[] = filtered.map((addr) => ({
        address: addr,
        family: isIP(addr) as 4 | 6,
      }));
      callback(null, list);
      return;
    }

    const chosen = filtered[0]!;
    callback(null, chosen, isIP(chosen));
  };
}

function wrapBodyWithDispatcherCleanup(
  res: Response,
  dispatcher: Agent,
): Response {
  if (!res.body) {
    void dispatcher.close().catch(() => {});
    return res;
  }
  const reader = res.body.getReader();
  let closed = false;
  const closeOnce = () => {
    if (!closed) {
      closed = true;
      void dispatcher.close().catch(() => {});
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          closeOnce();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        controller.error(err);
        closeOnce();
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        closeOnce();
      }
    },
  });
  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

function prepareRedirectRequest(
  currentUrl: URL,
  nextUrl: URL,
  status: number,
  init: RequestInit,
): RequestInit {
  const nextHeaders = new Headers(init.headers);
  if (nextUrl.origin !== currentUrl.origin) {
    nextHeaders.delete("authorization");
    nextHeaders.delete("cookie");
    nextHeaders.delete("x-api-key");
  }
  const method = (init.method ?? "GET").toUpperCase();
  if (
    status === 303 ||
    ((status === 301 || status === 302) && method !== "GET" && method !== "HEAD")
  ) {
    nextHeaders.delete("content-type");
    nextHeaders.delete("content-length");
    return {
      ...init,
      method: "GET",
      body: undefined,
      headers: nextHeaders,
    };
  }
  return { ...init, headers: nextHeaders };
}

/**
 * Execute an HTTP(S) request using DNS-pinning via `undici` Agent and re-validate
 * every redirect hop (up to 3 redirects) against SSRF network policy.
 */
export async function pinnedFetch(
  input: string | URL,
  init: PinnedFetchInit,
): Promise<Response> {
  const { allowPrivateNetwork, timeoutMs, lookup, ...requestInit } = init;
  const timeoutSignal = AbortSignal.timeout(Math.max(1, timeoutMs));
  const signal = requestInit.signal
    ? AbortSignal.any([requestInit.signal, timeoutSignal])
    : timeoutSignal;

  let currentUrl = typeof input === "string" ? input : input.toString();
  let currentInit: RequestInit = { ...requestInit };

  for (let hop = 0; hop <= MAX_OUTBOUND_REDIRECTS; hop += 1) {
    const validated = await validateOutboundUrl(currentUrl, allowPrivateNetwork, lookup);
    const dispatcher = new Agent({
      connect: {
        lookup: createPinnedLookup(validated.url.hostname, validated.addresses),
      },
    });

    let res: Response;
    try {
      res = (await undiciFetch(validated.url.toString(), {
        ...(currentInit as Record<string, unknown>),
        signal,
        redirect: "manual",
        dispatcher: dispatcher as Dispatcher,
      } as Parameters<typeof undiciFetch>[1])) as unknown as Response;
    } catch (err) {
      await dispatcher.close().catch(() => {});
      throw err;
    }

    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      await dispatcher.close().catch(() => {});
      if (!location) {
        return res;
      }
      if (hop >= MAX_OUTBOUND_REDIRECTS) {
        throw new Error(`Exceeded maximum outbound redirects (${MAX_OUTBOUND_REDIRECTS})`);
      }
      const nextUrl = new URL(location, validated.url);
      currentInit = prepareRedirectRequest(validated.url, nextUrl, res.status, currentInit);
      currentUrl = nextUrl.toString();
      continue;
    }

    return wrapBodyWithDispatcherCleanup(res, dispatcher);
  }

  throw new Error(`Exceeded maximum outbound redirects (${MAX_OUTBOUND_REDIRECTS})`);
}
