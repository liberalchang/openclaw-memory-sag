import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parsePluginConfig, redactConfigSecrets } from "../src/config/schema.js";
import { isPrivateOrBlockedIp, validateOutboundUrl } from "../src/client/network-policy.js";
import { pinnedFetch } from "../src/client/pinned-fetch.js";

const openServers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(
    openServers.splice(0).map(
      (srv) =>
        new Promise<void>((resolve) => {
          srv.close(() => resolve());
        }),
    ),
  );
});

async function startTestServer(
  handler: Parameters<typeof createServer>[0],
): Promise<{ port: number }> {
  const srv = createServer(handler);
  openServers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as AddressInfo;
  return { port: addr.port };
}

describe("config schema & SSRF network policy", () => {
  it("applies safe Phase 1 defaults and masks API keys on redaction", () => {
    const cfg = parsePluginConfig({
      scoring: { apiKey: "sk-secret-1234", baseUrl: "https://api.example.com" },
      library: { ocr: { enabled: false, provider: "none", apiKey: "ocr-secret-9999" } },
    });
    expect(cfg.library.maxUploadBytes).toBe(52_428_800);
    expect(cfg.library.chunkChars).toBe(512);
    expect(cfg.library.overlapChars).toBe(80);
    expect(cfg.library.maxParsedTextBytes).toBe(16 * 1024 * 1024);
    expect(cfg.library.prepareBudgetBytes).toBe(128 * 1024 * 1024);
    expect(cfg.recallGate.mode).toBe("off");
    expect(cfg.recallGate.includeLibrary).toBe(false);
    expect(cfg.recallGate.timeoutMs).toBe(1500);
    expect(cfg.scoring.provider).toBe("auto");
    expect(cfg.scoring.allowPrivateNetwork).toBe(true);
    expect(cfg.operatorRead).toBe(true);
    expect(cfg.writesEnabled).toBe(true);
    expect(cfg.pageBudgets.hubPercentile).toBe(90);

    const redacted = redactConfigSecrets(cfg);
    expect(JSON.stringify(redacted)).not.toContain("sk-secret-1234");
    expect(JSON.stringify(redacted)).not.toContain("ocr-secret-9999");
    expect(redacted.scoring.hasApiKey).toBe(true);
    expect(redacted.library.ocr.hasApiKey).toBe(true);

    const blankBase = parsePluginConfig({
      scoring: { baseUrl: "   ", path: "", model: "  ", apiKey: "" },
      library: { ocr: { baseUrl: "", model: "  ", apiKey: "" } },
    });
    expect(blankBase.scoring.baseUrl).toBeUndefined();
    expect("baseUrl" in blankBase.scoring).toBe(false);
    expect(blankBase.scoring.path).toBeUndefined();
    expect("path" in blankBase.scoring).toBe(false);
    expect(blankBase.scoring.model).toBeUndefined();
    expect("model" in blankBase.scoring).toBe(false);
    expect(blankBase.scoring.apiKey).toBeUndefined();
    expect("apiKey" in blankBase.scoring).toBe(false);
    expect(blankBase.library.ocr.baseUrl).toBeUndefined();
    expect("baseUrl" in blankBase.library.ocr).toBe(false);
    expect(blankBase.library.ocr.model).toBeUndefined();
    expect("model" in blankBase.library.ocr).toBe(false);
    expect(blankBase.library.ocr.apiKey).toBeUndefined();
    expect("apiKey" in blankBase.library.ocr).toBe(false);
  });

  it("rejects invalid config ranges, unknown keys, and credentialed URLs", () => {
    expect(() =>
      parsePluginConfig({ library: { chunkChars: 500, overlapChars: 500 } }),
    ).toThrow(/overlapChars|chunkChars/i);
    expect(() => parsePluginConfig({ library: { chunkChars: 200 } })).toThrow();
    expect(() =>
      parsePluginConfig({ scoring: { baseUrl: "ftp://rerank.example.com" } }),
    ).toThrow(/http/i);
    expect(() =>
      parsePluginConfig({ scoring: { baseUrl: "https://user:pass@rerank.example.com" } }),
    ).toThrow(/credential|userinfo/i);
    expect(() => parsePluginConfig({ unknownField: 123 })).toThrow();
  });

  it("accepts dreaming settings carried for the memory slot owner", () => {
    const cfg = parsePluginConfig({
      dreaming: {
        enabled: true,
        frequency: "15 4 * * *",
        timezone: "Asia/Shanghai",
        model: "deepseek/deepseek-flash",
        storage: { mode: "both", separateReports: true },
        phases: {
          light: { enabled: true, lookbackDays: 3, limit: 50, dedupeSimilarity: 0.85 },
          deep: { enabled: true, minScore: 0.8, minRecallCount: 2, minUniqueQueries: 2 },
          rem: { enabled: false, lookbackDays: 7 },
        },
      },
    });
    expect(cfg.writesEnabled).toBe(true);
    expect(() =>
      parsePluginConfig({ dreaming: { storage: { mode: "bogus" } } }),
    ).toThrow();
    expect(() => parsePluginConfig({ dreaming: { unknownKey: 1 } })).toThrow();
  });

  it("blocks IPv4 private, IPv6 loopback, and mapped-IPv6 when allowPrivateNetwork is false", async () => {
    for (const addr of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
    ]) {
      await expect(
        validateOutboundUrl("https://rerank.test/v1/rerank", false, async () => [addr]),
      ).rejects.toThrow(/private|loopback|blocked/i);
    }

    await expect(
      validateOutboundUrl("http://localhost:8000/v1/rerank", false),
    ).rejects.toThrow(/private|loopback|blocked/i);
    await expect(
      validateOutboundUrl("http://[::ffff:127.0.0.1]:8000/v1/rerank", false),
    ).rejects.toThrow(/private|loopback|blocked/i);

    expect(isPrivateOrBlockedIp("0:0:0:0:0:ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrBlockedIp("0:0:0:0:0:ffff:7f00:1")).toBe(true);
    for (const transitionUrl of [
      "http://[::127.0.0.1]:8080/",
      "http://[64:ff9b::127.0.0.1]/",
      "http://[2002:7f00:0001::]/",
      "http://[::ffff:0:127.0.0.1]/",
    ]) {
      await expect(validateOutboundUrl(transitionUrl, false)).rejects.toThrow(
        /private|loopback|blocked/i,
      );
    }
    expect(isPrivateOrBlockedIp("::ffff:93.184.216.34")).toBe(false);
    expect(isPrivateOrBlockedIp("0:0:0:0:0:ffff:93.184.216.34")).toBe(false);

    await expect(
      validateOutboundUrl("file:///etc/passwd", true),
    ).rejects.toThrow(/protocol|http/i);

    const publicOk = await validateOutboundUrl(
      "https://rerank.test/v1/rerank",
      false,
      async () => ["93.184.216.34"],
    );
    expect(publicOk.addresses).toEqual(["93.184.216.34"]);

    const ok = await validateOutboundUrl(
      "http://127.0.0.1:8000/v1/rerank",
      true,
      async () => ["127.0.0.1"],
    );
    expect(ok.addresses).toEqual(["127.0.0.1"]);
  });

  it("enforces DNS-pinning, blocks private redirects (including mapped-IPv6), and caps redirects <= 3", async () => {
    const targetSrv = await startTestServer((req, res) => {
      if (req.url === "/ok") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, host: req.headers.host }));
        return;
      }
      if (req.url === "/hop1") {
        res.writeHead(302, { location: "/hop2" });
        res.end();
        return;
      }
      if (req.url === "/hop2") {
        res.writeHead(302, { location: "/hop3" });
        res.end();
        return;
      }
      if (req.url === "/hop3") {
        res.writeHead(302, { location: "/hop4" });
        res.end();
        return;
      }
      if (req.url === "/hop4") {
        res.writeHead(302, { location: "/ok" });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const okRes = await pinnedFetch(`http://127.0.0.1:${targetSrv.port}/ok`, {
      allowPrivateNetwork: true,
      timeoutMs: 3000,
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ ok: true });

    await expect(
      pinnedFetch(`http://127.0.0.1:${targetSrv.port}/hop1`, {
        allowPrivateNetwork: true,
        timeoutMs: 3000,
      }),
    ).rejects.toThrow(/redirect/i);

    const redirectorSrv = await startTestServer((_req, res) => {
      res.writeHead(302, { location: "http://[::ffff:127.0.0.1]:8080/secret" });
      res.end();
    });

    // Hop 0 blocked when DNS resolves to private IP under allowPrivateNetwork=false
    await expect(
      pinnedFetch(`http://public.example:${redirectorSrv.port}/start`, {
        allowPrivateNetwork: false,
        timeoutMs: 3000,
        lookup: async () => ["127.0.0.1"],
      }),
    ).rejects.toThrow(/private|loopback|blocked/i);

    // Simulate a reachable public hop-0 server redirecting to mapped-IPv6 loopback on hop 1:
    // hop 1 must run real validateOutboundUrl and block ::ffff:127.0.0.1
    vi.resetModules();
    vi.doMock("../src/client/network-policy.js", async () => {
      const actual = await vi.importActual<typeof import("../src/client/network-policy.js")>(
        "../src/client/network-policy.js",
      );
      return {
        ...actual,
        validateOutboundUrl: async (
          rawUrl: string,
          allowPrivateNetwork: boolean,
          lookup?: (host: string) => Promise<string[]>,
        ) => {
          const parsed = new URL(rawUrl);
          if (parsed.hostname === "public.example") {
            return { url: parsed, addresses: ["127.0.0.1"] };
          }
          return actual.validateOutboundUrl(rawUrl, allowPrivateNetwork, lookup);
        },
      };
    });
    try {
      const { pinnedFetch: isolatedPinnedFetch } = await import("../src/client/pinned-fetch.js");
      await expect(
        isolatedPinnedFetch(`http://public.example:${redirectorSrv.port}/start`, {
          allowPrivateNetwork: false,
          timeoutMs: 3000,
        }),
      ).rejects.toThrow(/private|loopback|blocked/i);
    } finally {
      vi.doUnmock("../src/client/network-policy.js");
      vi.resetModules();
    }
  });

  it("strips sensitive headers on cross-origin redirect and converts POST 302 to GET", async () => {
    const destSrv = await startTestServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          method: req.method,
          auth: req.headers.authorization ?? null,
          apiKey: req.headers["x-api-key"] ?? null,
        }),
      );
    });
    const srcSrv = await startTestServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${destSrv.port}/target` });
      res.end();
    });

    const res = await pinnedFetch(`http://127.0.0.1:${srcSrv.port}/redirect`, {
      method: "POST",
      headers: {
        authorization: "Bearer secret",
        "x-api-key": "sk-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({ q: "test" }),
      allowPrivateNetwork: true,
      timeoutMs: 3000,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      method: "GET",
      auth: null,
      apiKey: null,
    });
  });
});
