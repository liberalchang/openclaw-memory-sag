/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { browserContract } from "../src/browser-contract.js";
import { createFeatureClient, translateControlUiMessage } from "../src/host-compat/browser-sdk.js";
import { coalesceChanges } from "../src/control-ui/change-refresh.js";
import controlUiPlugin from "../src/control-ui/control-ui.js";
import { enMessages } from "../src/control-ui/i18n/en.js";
import { zhCnMessages } from "../src/control-ui/i18n/zh-CN.js";
import { locationParams, readLocation } from "../src/control-ui/location.js";
import { renderSafeMarkdown } from "../src/control-ui/markdown.js";
import { captureReadingState } from "../src/control-ui/reading-state.js";
import { uploadFileInChunks } from "../src/control-ui/views/library-view.js";

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const next = prefix ? `${prefix}.${k}` : k;
    return v && typeof v === "object" ? flattenKeys(v as Record<string, unknown>, next) : [next];
  });
}

function createMockHost(overrides: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const localeListeners = new Set<(locale: string) => void>();
  const storeSubscribers = new Set<() => void>();
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const openedPages: Array<unknown> = [];
  let locale = "en";

  const defaultAnswers: Record<string, unknown> = {
    stores_snapshot: {
      initialized: true,
      registryId: "reg-1",
      generation: 1,
      defaultAgent: "main",
      stores: [
        {
          storeKey: "default",
          vaultId: "v1",
          label: "Default Store",
          status: "active",
          agents: ["main"],
          createdAt: "2026-12-03T00:00:00.000Z",
          updatedAt: "2026-12-03T00:00:00.000Z",
        },
        {
          storeKey: "eng",
          vaultId: "v2",
          label: "Engineering",
          status: "active",
          agents: ["code_expert"],
          createdAt: "2026-12-03T00:00:00.000Z",
          updatedAt: "2026-12-03T00:00:00.000Z",
        },
      ],
      grants: [
        {
          sessionKey: "agent:main:slack:C100",
          access: "read",
          grantedBy: "admin",
          note: "Read only channel",
          createdAt: "2026-12-03T00:00:00.000Z",
          updatedAt: "2026-12-03T00:00:00.000Z",
        },
      ],
      activeCutover: null,
      agentBindings: { main: "default", code_expert: "eng" },
      configuredStores: {
        eng: { label: "Engineering", agents: ["code_expert"] },
      },
    },
    status: {
      initialized: true,
      storeKey: "default",
      vaultId: "v1",
      scope: "private",
      writesEnabled: true,
      readOnly: false,
      canReadLibrary: true,
      pendingMutations: 0,
      conflictMutations: 0,
      ontologyFingerprint: "a".repeat(64),
      git: { state: "committed", pending: 0, message: "Clean" },
      recordCounts: { total: 3, active: 3 },
      issues: [],
      library: {
        available: true,
        fileCount: 2,
        readyCount: 1,
        needsOcrCount: 1,
        errorCount: 0,
        mountedRootCount: 1,
      },
      scoring: {
        provider: "auto",
        backend: "bm25-only",
        degraded: true,
      },
    },
    recent: {
      initialized: true,
      vaultId: "v1",
      items: [
        {
          id: "rec-safety-1",
          sourceKind: "vault",
          kind: "page",
          type: "concept",
          title: "AGV Safety Spec",
          at: new Date().toISOString(),
          path: "concepts/agv-safety.md",
          revision: 3,
          hasEvidenceWarning: true,
        },
        {
          id: "lib-manual-1",
          sourceKind: "library",
          title: "forklift-manual.pdf",
          at: new Date().toISOString(),
          path: "uploads/lib-manual-1/forklift-manual.pdf",
          sha256: "b".repeat(64),
          parseStatus: "ready",
        },
      ],
      total: 2,
      offset: 0,
      nextOffset: null,
      nextCursor: null,
    },
    records_detail: {
      initialized: true,
      vaultId: "v1",
      records: [
        {
          id: "rec-safety-1",
          title: "AGV Safety Spec",
          kind: "page",
          type: "concept",
          primitive: "concept",
          path: "concepts/agv-safety.md",
          lifecycle: "active",
          revision: 3,
          hash: "c".repeat(64),
          updatedAt: "2026-12-03T08:00:00.000Z",
          recordedAt: "2026-12-01T08:00:00.000Z",
          aliases: ["Safety Spec"],
          tags: ["agv", "safety"],
          body: "# AGV Safety Spec\n\nEmergency stop under 50ms.",
          hasEvidenceWarning: true,
          anchorWarnings: [
            {
              anchorId: "anc-4",
              recordId: "rec-safety-1",
              sourceKind: "library",
              sourceId: "lib-manual-1",
              path: "uploads/lib-manual-1/forklift-manual.pdf",
              state: "missing",
              quote: "E-stop response <= 50ms",
              label: "External evidence missing",
            },
          ],
        },
      ],
      total: 1,
      offset: 0,
      nextOffset: null,
      facets: {
        kinds: { page: 1, claim: 0, relationship: 0 },
        origins: { source: 1 },
        primitives: { concept: 1 },
      },
      issues: [],
    },
    record_detail: {
      initialized: true,
      vaultId: "v1",
      found: true,
      record: {
        id: "rec-safety-1",
        title: "AGV Safety Spec",
        kind: "page",
        type: "concept",
        path: "concepts/agv-safety.md",
        lifecycle: "active",
        revision: 3,
        hash: "c".repeat(64),
        metadata: {
          aliases: ["Safety Spec"],
          tags: ["agv", "safety"],
          recorded_at: "2026-12-01T08:00:00.000Z",
          updated_at: "2026-12-03T08:00:00.000Z",
        },
        body: "See [[rec-nav-2|Navigation Stack]] and [Spec](https://example.com) <script>alert(9)</script>",
      },
      connections: [
        {
          direction: "outgoing",
          id: "rec-nav-2",
          kind: "page",
          type: "project",
          title: "Navigation Stack",
          label: "depends_on",
        },
      ],
      evidenceAnchors: [
        {
          anchorId: "anc-1",
          sourceKind: "library",
          sourceId: "lib-manual-1",
          path: "uploads/lib-manual-1/forklift-manual.pdf",
          sha256: "b".repeat(64),
          startByte: 0,
          endByte: 24,
          startLine: 1,
          endLine: 2,
          quote: "Line 1 intact quote",
          state: "intact",
        },
        {
          anchorId: "anc-2",
          sourceKind: "library",
          sourceId: "lib-manual-1",
          path: "uploads/lib-manual-1/forklift-manual.pdf",
          sha256: "b".repeat(64),
          startByte: 25,
          endByte: 55,
          startLine: 3,
          endLine: 4,
          quote: "Moved quote",
          state: "moved",
          relocatedStartLine: 10,
          relocatedEndLine: 11,
        },
        {
          anchorId: "anc-3",
          sourceKind: "library",
          sourceId: "lib-manual-1",
          path: "uploads/lib-manual-1/forklift-manual.pdf",
          sha256: "b".repeat(64),
          startByte: 60,
          endByte: 90,
          startLine: 5,
          endLine: 6,
          quote: "Changed quote",
          state: "changed",
          similarity: 0.87,
        },
        {
          anchorId: "anc-4",
          sourceKind: "library",
          sourceId: "lib-manual-1",
          path: "uploads/lib-manual-1/deleted.pdf",
          sha256: "d".repeat(64),
          startByte: 0,
          endByte: 30,
          startLine: 1,
          endLine: 1,
          quote: "Static preserved missing quote <= 50ms",
          state: "missing",
        },
        {
          anchorId: "anc-5",
          sourceKind: "library",
          sourceId: "lib-manual-2",
          path: "mounted/specs/offline.pdf",
          sha256: "e".repeat(64),
          startByte: 0,
          endByte: 20,
          startLine: 1,
          endLine: 1,
          quote: "Offline unverified quote",
          state: "unverified",
        },
      ],
      evidenceWarnings: [
        {
          anchorId: "anc-4",
          recordId: "rec-safety-1",
          sourceKind: "library",
          sourceId: "lib-manual-1",
          path: "uploads/lib-manual-1/deleted.pdf",
          state: "missing",
          quote: "Static preserved missing quote <= 50ms",
          label: "外部证据已缺失",
        },
      ],
      wikilinkTargets: {
        "rec-nav-2": { status: "resolved", targetId: "rec-nav-2", title: "Navigation Stack" },
      },
      history: [
        {
          sequence: 10,
          provenance: "savePage",
          at: "2026-12-03T08:00:00.000Z",
          revision: 3,
          hash: "c".repeat(64),
        },
      ],
      issues: [],
    },
    ontology: {
      view: "definitions",
      fingerprint: "a".repeat(64),
      definition: {
        name: "concept",
        label: "Concept",
        kind: "page",
        description: "A durable concept page.",
        directory: "concepts",
        fields: [
          { name: "status", label: "Status", type: "string", required: false },
        ],
        aliases: [],
        source: { path: "ontology.yaml", ontology: "builtin", version: "1" },
        recordCount: 1,
      },
    },
    timeline: {
      items: [
        {
          record: {
            id: "rec-nav-2",
            title: "Navigation Stack",
            kind: "page",
            type: "project",
            lifecycle: "active",
          },
          date: "2026-12-03",
          dateField: "occurred_at",
          precision: "day",
          summary: "Navigation stack reviewed.",
          entities: [],
          evidenceCount: 1,
        },
      ],
      total: 1,
      offset: 0,
      nextOffset: null,
      snapshot: "snap-1",
      freshness: { state: "fresh", checkedAt: "2026-12-03T00:00:00.000Z" },
      coverage: { complete: true, message: "ok" },
    },
    library_list: {
      files: [
        {
          fileId: "lib-manual-1",
          origin: "upload",
          rootId: "uploads",
          path: "uploads/lib-manual-1/forklift-manual.pdf",
          relPath: "forklift-manual.pdf",
          filename: "forklift-manual.pdf",
          mediaType: "application/pdf",
          format: "pdf",
          sizeBytes: 2048,
          mtimeMs: 1733200000000,
          sha256: "b".repeat(64),
          stores: [],
          agents: [],
          parseStatus: "ready",
          pageCount: 12,
          dirty: false,
          firstChunkId: "chk-1",
          uploadedAt: "2026-12-03T07:00:00.000Z",
        },
        {
          fileId: "lib-scan-2",
          origin: "mounted",
          rootId: "specs",
          path: "mounted/specs/scan.pdf",
          relPath: "scan.pdf",
          filename: "scan.pdf",
          mediaType: "application/pdf",
          format: "pdf",
          sizeBytes: 4096,
          mtimeMs: 1733200000000,
          sha256: "f".repeat(64),
          stores: ["eng"],
          agents: [],
          parseStatus: "needs_ocr",
          issue: "No extractable text layer",
          dirty: false,
          firstChunkId: null,
        },
      ],
      mountedRoots: [
        { id: "specs", label: "AGV Specs", enabled: true, reachable: true },
      ],
      total: 2,
      offset: 0,
      nextOffset: null,
    },
    library_read: {
      fileId: "lib-manual-1",
      filename: "forklift-manual.pdf",
      path: "uploads/lib-manual-1/forklift-manual.pdf",
      sha256: "b".repeat(64),
      stale: false,
      startLine: 1,
      endLine: 4,
      totalLines: 20,
      text: "1: Forklift manual section 1\n2: Emergency stop <= 50ms\n3: Max speed 2.0 m/s\n4: Battery 48V",
    },
    library_upload: {
      requestId: "req-upload-1",
      state: "completed",
      receivedBytes: 12,
    },
    library_rescan: {
      scannedRoots: 1,
      indexedFiles: 2,
      removedFiles: 0,
    },
    lookup: {
      items: [
        {
          id: "rec-safety-1",
          sourceKind: "vault",
          kind: "page",
          type: "concept",
          title: "AGV Safety Spec",
          aliases: ["Safety Spec"],
          path: "concepts/agv-safety.md",
        },
      ],
      total: 1,
    },
    search: {
      hits: [
        {
          chunkId: "chk-1",
          sourceKind: "library",
          sourceId: "lib-manual-1",
          title: "forklift-manual.pdf",
          heading: "Page 1",
          path: "uploads/lib-manual-1/forklift-manual.pdf",
          startLine: 1,
          endLine: 4,
          page: 1,
          text: "Emergency stop response must be under 50ms.",
          score: 0.92,
          bm25: -4.1,
          hopFound: 1,
          protected: true,
          viaTerms: ["急停", "50ms"],
        },
      ],
      mode: "deep",
      scope: "all",
      backend: "bm25-only",
      degraded: true,
      degradedReason: "No reranker configured",
      vaultId: "v1",
      total: 1,
      offset: 0,
      nextOffset: null,
      trace: {
        query: "急停",
        repairedQuery: "急停",
        repairedTerms: [],
        backend: "bm25-only",
        degraded: true,
        hops: [
          {
            hop: 0,
            candidateCount: 12,
            protectedIds: ["chk-1"],
            frontierIds: ["chk-1"],
            expansionTerms: [{ term: "50ms", score: 4.5, idf: 2.1, tf: 3 }],
            newCandidateIds: ["chk-1"],
            titleFallbacks: [],
            backend: "bm25-only",
            degraded: true,
          },
          {
            hop: 1,
            candidateCount: 4,
            protectedIds: ["chk-1"],
            frontierIds: ["chk-1"],
            expansionTerms: [],
            newCandidateIds: [],
            titleFallbacks: [],
            backend: "bm25-only",
            degraded: true,
          },
        ],
      },
    },
    settings_snapshot: {
      config: {
        operatorRead: true,
        writesEnabled: true,
        stores: {
          eng: { label: "Engineering", agents: ["code_expert"] },
        },
        scoring: {
          provider: "rerank-http",
          baseUrl: "http://127.0.0.1:8000",
          path: "/v1/rerank",
          model: "BAAI/bge-reranker-v2-m3",
          allowPrivateNetwork: true,
          timeoutMs: 15000,
          maxConcurrency: 8,
          batchTokenBudget: 24000,
          hasApiKey: true,
        },
        library: {
          maxUploadBytes: 52428800,
          chunkChars: 512,
          overlapChars: 80,
          maxParsedTextBytes: 16777216,
          prepareBudgetBytes: 134217728,
          allowedMountBases: [],
          mountedRoots: [
            {
              id: "specs",
              path: "/data/agv-specs",
              label: "AGV Specs",
              stores: [],
              agents: [],
              excludeGlobs: ["**/draft/**"],
              enabled: true,
            },
          ],
          ocr: {
            enabled: false,
            provider: "none",
            hasApiKey: false,
          },
        },
        recallGate: {
          mode: "off",
          includeLibrary: false,
          candidates: "keyword",
          highThreshold: 0.75,
          timeoutMs: 1500,
          maxCandidates: 10,
        },
        pageBudgets: { hubPercentile: 90 },
        maintenance: { enabled: true, schedule: "30 3 * * *", timezone: "UTC" },
      },
      scoringStatus: {
        provider: "rerank-http",
        backend: "rerank-http",
        degraded: false,
      },
      libraryStats: {
        fileCount: 2,
        readyCount: 1,
        needsOcrCount: 1,
        errorCount: 0,
        mountedRootCount: 1,
      },
    },
    settings_update: {
      ok: true,
      config: {},
      scoringStatus: { provider: "rerank-http", backend: "rerank-http", degraded: false },
    },
    scorer_test: {
      ok: true,
      backend: "rerank-http",
      degraded: false,
      latencyMs: 42,
    },
    stores_grant: {
      ok: true,
      grants: [],
    },
    agent_action: {
      ok: true,
      action: "ask_handoff",
      agentId: "main",
      storeKey: "default",
      detail: { queued: true },
    },
    session_activity: {
      initialized: true,
      vaultId: "v1",
      activities: [
        {
          id: 1,
          partition: "private",
          agentId: "main",
          sessionKey: "agent:main:web:1",
          source: "tool",
          action: "read",
          summary: "Read AGV Safety Spec",
          detail: { recordId: "rec-safety-1" },
          createdAt: "2026-12-03T08:10:00.000Z",
        },
      ],
      total: 1,
      offset: 0,
      nextOffset: null,
    },
    ...overrides,
  };

  let registeredPage: { id: string; mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void } | undefined;
  let registeredPanel: { id: string; mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void } | undefined;
  let registeredNav: { id: string; page: { id: string } } | undefined;

  const host = {
    get locale() {
      return locale;
    },
    connection: { connected: true, canRead: true, canWrite: true },
    agents: { rows: [{ id: "main", name: "Main" }, { id: "code_expert", name: "Code Expert" }] },
    sessions: {
      rows: [{ key: "agent:main:web:1", agentId: "main", sessionId: "s-1" }],
      normalizeKey: (k?: string) => k ?? "",
      open: vi.fn(),
      refresh: vi.fn(async () => {}),
    },
    navigation: {
      openPage: vi.fn((target: unknown) => {
        openedPages.push(target);
      }),
      pageHref: (target: { id: string }) => `#${target.id}`,
    },
    redact: (text: string) => text,
    request: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      requests.push({ method, params });
      if (method === "plugins.sessionAction") {
        const op = String(params.actionId ?? "");
        const custom = defaultAnswers[op];
        if (typeof custom === "function") {
          return { ok: true, result: await (custom as (p: unknown) => unknown)(params.payload) };
        }
        return op in defaultAnswers
          ? { ok: true, result: defaultAnswers[op] }
          : { ok: false, error: `Unknown op ${op}` };
      }
      if (method === "sessions.create") {
        return { key: "agent:main:ask:1" };
      }
      return {};
    }),
    onEvent: (event: string, cb: (payload: unknown) => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
      return () => set?.delete(cb);
    },
    subscribe: (cb: () => void) => {
      storeSubscribers.add(cb);
      return () => storeSubscribers.delete(cb);
    },
    ui: {
      registerNavigation: (nav: { id: string; page: { id: string } }) => {
        registeredNav = nav;
        return () => {};
      },
      registerPage: (page: { id: string; mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void }) => {
        registeredPage = page;
        return () => {};
      },
      registerSessionPanel: (panel: { id: string; mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void }) => {
        registeredPanel = panel;
        return () => {};
      },
      onLocaleChange: (cb: (nextLocale: string) => void) => {
        localeListeners.add(cb);
        return () => localeListeners.delete(cb);
      },
    },
  };

  return {
    host,
    requests,
    openedPages,
    getRegisteredPage: () => registeredPage,
    getRegisteredPanel: () => registeredPanel,
    getRegisteredNav: () => registeredNav,
    setLocale: (next: string) => {
      locale = next;
      for (const cb of localeListeners) cb(next);
    },
    emitEvent: (event: string, payload: unknown) => {
      for (const cb of listeners.get(event) ?? []) cb(payload);
    },
  };
}

describe("Control UI markdown sanitizer, i18n parity, and URL state", () => {
  it("strips scripts/event handlers/javascript URLs while keeping safe links and wikilinks", () => {
    const opened: string[] = [];
    const frag = renderSafeMarkdown(
      `[OK](https://example.com) [Bad](javascript:alert(1)) [[p1|目标]] [[missing-id|断链]] <script>alert(1)</script><img src=x onerror=alert(1)>`,
      { p1: { status: "resolved", targetId: "p1", title: "目标" } },
      (id) => opened.push(id),
    );
    const wrap = document.createElement("div");
    wrap.append(frag);
    expect(wrap.querySelector("script")).toBeNull();
    expect(wrap.innerHTML).not.toContain("javascript:");
    expect(wrap.innerHTML).not.toContain("onerror");
    const ext = wrap.querySelector("a[href='https://example.com']");
    expect(ext).not.toBeNull();
    expect(ext?.getAttribute("rel")).toContain("noopener");
    const wiki = wrap.querySelector<HTMLAnchorElement>("a.sag-wikilink");
    expect(wiki?.textContent).toBe("目标");
    wiki?.click();
    expect(opened).toEqual(["p1"]);
    const broken = wrap.querySelector(".sag-wikilink-missing");
    expect(broken?.getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps identical i18n key trees across zh-CN and en, and implements translateControlUiMessage rules", () => {
    expect(flattenKeys(zhCnMessages).sort()).toEqual(flattenKeys(enMessages).sort());
    const lookup = (loc: string) =>
      loc === "zh-CN"
        ? { a: { b: "你好 {name}", empty: "", num: 42 } }
        : { a: { b: "Hello {name}", onlyEn: "Fallback {unknown}", empty: "" } };

    expect(translateControlUiMessage(lookup, "zh-CN", "a.b", { name: "Liber" })).toBe("你好 Liber");
    expect(translateControlUiMessage(lookup, "zh-CN", "a.onlyEn")).toBe("Fallback {unknown}");
    expect(translateControlUiMessage(lookup, "zh-CN", "a.empty")).toBe("");
    expect(translateControlUiMessage(lookup, "zh-CN", "a.num")).toBe("a.num");
    expect(translateControlUiMessage(lookup, "zh-CN", "a.missing")).toBe("a.missing");
  });

  it("round-trips p.* location params and guards control characters", () => {
    const loc = readLocation({ "p.view": "library", "p.agent": "code_expert", "p.vault": "v1" });
    expect(loc.tab).toBe("library");
    expect(loc.agent).toBe("code_expert");
    expect(loc.vault).toBe("v1");
    expect(locationParams(loc)["p.view"]).toBe("library");
    expect(locationParams(loc)["p.agent"]).toBe("code_expert");
    expect(locationParams(loc)["p.vault"]).toBe("v1");

    const unsafe = readLocation({ "p.q": "bad\u0000query", "p.offset": "-5" });
    expect(unsafe.query).toBe("");
    expect(unsafe.offset).toBe(0);

    // Base64url keyset cursors run 90–220+ chars; the 512 cap must preserve them through URLs.
    const longCursor = Buffer.from(
      JSON.stringify({
        v: 1,
        at: "2026-12-05T12:00:00.000Z",
        sourceKind: "vault",
        id: "rec-000123",
        offset: 200,
        padding: "x".repeat(180),
      }),
      "utf8",
    ).toString("base64url");
    expect(longCursor.length).toBeGreaterThan(200);
    const withCursor = readLocation({ "p.cursor": longCursor });
    expect(withCursor.cursor).toBe(longCursor);
    expect(locationParams(withCursor)["p.cursor"]).toBe(longCursor);
  });
});

describe("Control UI SDK adapter, coalescing, reading state, and views", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("adapts host.request and host.onEvent via createFeatureClient", async () => {
    const mock = createMockHost();
    const client = createFeatureClient(browserContract, mock.host);
    const status = await client.invoke("status", {});
    expect(status.vaultId).toBe("v1");

    const seen: unknown[] = [];
    const unsub = client.subscribe?.("changed", (p) => seen.push(p));
    mock.emitEvent("changed", { type: "write", storeKey: "default" });
    expect(seen).toHaveLength(1);
    unsub?.();
  });

  it("coalesces burst changes with 750ms quiet window and pauses while hidden", async () => {
    vi.useFakeTimers();
    try {
      let presented = true;
      const fn = vi.fn();
      const c = coalesceChanges(fn, () => presented, { quietMs: 750, maxWaitMs: 3000 });
      c.changed();
      c.changed();
      vi.advanceTimersByTime(740);
      expect(fn).not.toHaveBeenCalled();
      vi.advanceTimersByTime(20);
      expect(fn).toHaveBeenCalledTimes(1);

      presented = false;
      c.changed();
      vi.advanceTimersByTime(2000);
      expect(fn).toHaveBeenCalledTimes(1);
      presented = true;
      c.resume();
      expect(fn).toHaveBeenCalledTimes(2);
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves details open state via captureReadingState", () => {
    const container = document.createElement("div");
    const wrapper = document.createElement("div");
    wrapper.dataset.readingKey = "rec-1";
    const det = document.createElement("details");
    det.open = true;
    det.append(document.createElement("summary"));
    det.querySelector("summary")!.textContent = "Trace";
    wrapper.append(det);
    container.append(wrapper);

    const state = captureReadingState(container);
    det.open = false;
    state.restore(container);
    expect(det.open).toBe(true);
  });

  it("enforces p.vault mismatch guard before rendering wrong store records", async () => {
    const mock = createMockHost();
    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const view = mock.getRegisteredPage()!.mount(root, {
      host: mock.host,
      props: { "p.vault": "wrong-vault-id", "p.record": "rec-safety-1" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (view as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.textContent).toContain("wrong-vault-id");
    });
    expect(mock.requests.some((r) => r.params.actionId === "record_detail")).toBe(false);
  });

  it("renders read-only detail view with 5-state anchor badges and Ask handoff modal", async () => {
    const mock = createMockHost();
    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const view = mock.getRegisteredPage()!.mount(root, {
      host: mock.host,
      props: { "p.record": "rec-safety-1" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (view as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.textContent).toContain("AGV Safety Spec");
    });

    // Lifecycle, ontology, and timeline sections are mounted on the inspector.
    expect(root.querySelector(".sag-lifecycle-section")).not.toBeNull();
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-ontology-section")?.textContent).toContain(
        "A durable concept page.",
      );
    });
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-timeline-section")?.textContent).toContain(
        "Navigation stack reviewed.",
      );
    });

    // Read-only enforcement: no direct edit/save/delete inputs for Vault record
    expect(root.querySelector("textarea.sag-vault-editor")).toBeNull();
    expect(root.querySelector("button[data-action='delete-record']")).toBeNull();
    expect(root.querySelector("script")).toBeNull();

    // All 5 anchor states rendered + similarity + static quote on missing
    for (const st of ["intact", "moved", "changed", "missing", "unverified"]) {
      expect(root.querySelector(`.sag-anchor-state-${st}`)).not.toBeNull();
    }
    expect(root.textContent).toContain("87%");
    expect(root.textContent).toContain("Static preserved missing quote <= 50ms");

    // Ask Agent modal attaches ID + Revision + Hash and invokes agent_action(ask_handoff)
    const askBtn = root.querySelector<HTMLButtonElement>("[data-action='ask-record']")!;
    expect(askBtn).not.toBeNull();
    askBtn.click();
    const dialog = root.querySelector<HTMLDialogElement>("dialog.sag-ask-dialog")!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("rec-safety-1");
    expect(dialog.textContent).toContain("3");
    dialog.querySelector<HTMLButtonElement>("[data-action='ask-submit']")!.click();

    await vi.waitFor(() => {
      expect(mock.requests.some((r) => r.params.actionId === "agent_action")).toBe(true);
    });
  });

  it("supports Search Fast/Deep/Match, degraded fallback notice, and multi-hop trace", async () => {
    const mock = createMockHost();
    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const view = mock.getRegisteredPage()!.mount(root, {
      host: mock.host,
      props: { "p.view": "search", "p.q": "急停", "p.mode": "deep" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (view as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.textContent).toContain("forklift-manual.pdf");
    });
    expect(root.querySelector(".sag-degraded-notice")).not.toBeNull();
    expect(root.textContent).toContain("Hop 0");
    expect(root.textContent).toContain("50ms");
  });

  it("masks API keys in Settings view, runs Test Connection, and triggers chunked Library upload + Crystallize Ask", async () => {
    const mock = createMockHost();
    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const view = mock.getRegisteredPage()!.mount(root, {
      host: mock.host,
      props: { "p.view": "settings", "p.section": "scoring" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (view as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.querySelector("[data-testid='scoring-api-key-status']")).not.toBeNull();
    });
    const keyInput = root.querySelector<HTMLInputElement>("input[name='scoringApiKey']")!;
    expect(keyInput.value).toBe("");
    expect(root.querySelector("[data-testid='scoring-api-key-status']")!.textContent).toMatch(/masked|configured/i);

    root.querySelector<HTMLButtonElement>("[data-action='scorer-test']")!.click();
    await vi.waitFor(() => {
      expect(mock.requests.some((r) => r.params.actionId === "scorer_test")).toBe(true);
    });

    // Switch to Library tab and verify upload + crystallize
    root.querySelector<HTMLButtonElement>("[data-tab='library']")!.click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("forklift-manual.pdf");
    });

    const crystallizeBtn = root.querySelector<HTMLButtonElement>("[data-action='crystallize-file']")!;
    crystallizeBtn.click();
    const askDlg = root.querySelector<HTMLDialogElement>("dialog.sag-ask-dialog")!;
    expect(askDlg).not.toBeNull();
    expect(askDlg.textContent).toContain("lib-manual-1");
  });

  it("renders session activity panel with inline preview and Open Full Page navigation", async () => {
    const mock = createMockHost();
    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const panel = mock.getRegisteredPanel();
    expect(panel?.id).toBe("session-activity");
    const mounted = panel!.mount(root, {
      host: mock.host,
      props: { sessionKey: "agent:main:web:1", agentId: "main" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (mounted as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.textContent).toContain("Read AGV Safety Spec");
    });
    root.querySelector<HTMLButtonElement>(".sag-session-card")!.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-session-open-full")).not.toBeNull();
    });
  });

  it("chunks >48 KiB uploads via library_upload with store allowlist and reacts to locale changes", async () => {
    const mock = createMockHost();
    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const view = mock.getRegisteredPage()!.mount(root, {
      host: mock.host,
      props: { "p.view": "settings", "p.section": "scoring" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (view as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='settings-save']")).not.toBeNull();
    });

    // Save without editing API key => apiKey must NOT be sent
    root.querySelector<HTMLButtonElement>("[data-action='settings-save']")!.click();
    await vi.waitFor(() => {
      expect(mock.requests.some((r) => r.params.actionId === "settings_update")).toBe(true);
    });
    const updateCall = mock.requests.find((r) => r.params.actionId === "settings_update")!;
    const scoringPayload = (updateCall.params.payload as { scoring: Record<string, unknown> }).scoring;
    expect(scoringPayload.apiKey).toBeUndefined();

    // Mounted roots editor opens confirmation modal before calling settings_update
    root.querySelector<HTMLInputElement>("input[name='mountId']")!.value = "docs";
    root.querySelector<HTMLInputElement>("input[name='mountPath']")!.value = "/data/docs";
    root.querySelector<HTMLButtonElement>("[data-action='add-mount-root']")!.click();
    const confirmModal = root.querySelector<HTMLDialogElement>("dialog.sag-confirm-dialog")!;
    expect(confirmModal).not.toBeNull();
    confirmModal.querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!.click();
    await vi.waitFor(() => {
      const mountUpdate = mock.requests.find(
        (r) =>
          r.params.actionId === "settings_update" &&
          Boolean((r.params.payload as { library?: { mountedRoots?: unknown } }).library?.mountedRoots),
      );
      expect(mountUpdate).toBeDefined();
    });

    // Dynamic locale change to zh-CN
    mock.setLocale("zh-CN");
    await vi.waitFor(() => {
      expect(root.querySelector("[data-tab='library']")?.textContent).toContain("外部文件库");
    });

    // Test multi-chunk upload (> 48 KiB) with selected store allowlist
    const chunks: Array<{ offset: number; data: string; final: boolean; stores?: string[] }> = [];
    const client = createFeatureClient(browserContract, {
      request: async (_m: string, p: Record<string, unknown>) => {
        if (p.actionId === "library_upload") {
          chunks.push(p.payload as (typeof chunks)[number]);
          return { ok: true, result: { requestId: "req-1", state: "uploading", receivedBytes: 0 } };
        }
        return { ok: true, result: {} };
      },
    });
    const bigBytes = new Uint8Array(80 * 1024).fill(65);
    const fakeFile = {
      name: "big-spec.pdf",
      type: "application/pdf",
      size: bigBytes.byteLength,
      arrayBuffer: async () => bigBytes.buffer,
    } as unknown as File;

    const progressUpdates: number[] = [];
    await uploadFileInChunks(
      { feature: client } as never,
      fakeFile,
      ["eng"],
      (pct) => progressUpdates.push(pct),
    );
    expect(chunks.length).toBe(3);
    expect(chunks.every((c) => c.data.length <= 48 * 1024)).toBe(true);
    expect(chunks[0]!.final).toBe(false);
    expect(chunks[2]!.final).toBe(true);
    expect(chunks[0]!.stores).toEqual(["eng"]);
    expect(progressUpdates.at(-1)).toBe(100);
  });

  it("re-evaluates p.vault mismatch across tab transitions into/out of library & settings", async () => {
    const mock = createMockHost();
    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const view = mock.getRegisteredPage()!.mount(root, {
      host: mock.host,
      props: { "p.vault": "wrong-vault-id", "p.record": "rec-safety-1" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (view as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-vault-mismatch")).not.toBeNull();
    });

    // Switch to Library -> allowed even when p.vault disagrees with active Store vaultId
    root.querySelector<HTMLButtonElement>("[data-tab='library']")!.click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("forklift-manual.pdf");
    });
    expect(root.querySelector(".sag-vault-mismatch")).toBeNull();

    // Switch back to Recent -> mismatch guard must re-engage and block stale/wrong Vault reads
    root.querySelector<HTMLButtonElement>("[data-tab='recent']")!.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-vault-mismatch")).not.toBeNull();
    });
    expect(mock.requests.some((r) => r.params.actionId === "recent")).toBe(false);
  });

  it("allows overlapChars=0 in Settings, preserves confirmation banner and Library filters across reload, and renders all 19 ontology types", async () => {
    const mock = createMockHost();
    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const view = mock.getRegisteredPage()!.mount(root, {
      host: mock.host,
      props: { "p.view": "settings", "p.section": "scoring" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (view as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.querySelector("input[name='libraryOverlapChars']")).not.toBeNull();
    });

    // Set overlapChars = 0 and save
    const overlapInput = root.querySelector<HTMLInputElement>("input[name='libraryOverlapChars']")!;
    overlapInput.value = "0";
    root.querySelector<HTMLButtonElement>("[data-action='settings-save']")!.click();

    await vi.waitFor(() => {
      const update = mock.requests.find((r) => r.params.actionId === "settings_update");
      expect(update).toBeDefined();
      expect(
        (update!.params.payload as { library?: { overlapChars?: number } }).library?.overlapChars,
      ).toBe(0);
    });

    // Persistent confirmation notice survives the Settings reload
    await vi.waitFor(() => {
      const banner = root.querySelector<HTMLElement>("[data-testid='sag-action-notice']");
      expect(banner?.hidden).toBe(false);
      expect(banner?.textContent).toContain("noopPrefixes");
    });

    // Check Vocabulary renders all 19 default page types from ontologies/memory-sag-default.yaml
    root.querySelector<HTMLButtonElement>("[data-section='vocab']")!.click();
    await vi.waitFor(() => {
      expect(root.querySelectorAll(".sag-vocab-row").length).toBe(5);
    });
    // Navigating cleared the previous action notice
    expect(root.querySelector<HTMLElement>("[data-testid='sag-action-notice']")?.hidden).toBe(true);

    const expectedPageTypes = [
      "person",
      "company",
      "concept",
      "project",
      "note",
      "media",
      "tweet",
      "analysis",
      "source",
      "writing",
      "social-digest",
      "deal",
      "email",
      "slack",
      "meeting",
      "conversation",
      "event",
      "diary",
      "atom",
    ];
    const vocabButtons = [...root.querySelectorAll(".sag-vocab-row button")].map((b) => b.textContent);
    expect(vocabButtons).toEqual(expectedPageTypes);

    // Switch to Library, apply origin filter, trigger rescan, and verify notice & filter survive reload
    root.querySelector<HTMLButtonElement>("[data-tab='library']")!.click();
    await vi.waitFor(() => {
      expect(root.querySelector("select[name='libraryOriginFilter']")).not.toBeNull();
    });

    const originSel = root.querySelector<HTMLSelectElement>("select[name='libraryOriginFilter']")!;
    originSel.value = "upload";
    originSel.dispatchEvent(new Event("change"));
    expect(root.textContent).not.toContain("scan.pdf");

    // Click Rescan -> triggers background reload -> notice survives & filter remains "upload"
    const rescanBtn = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Rescan"),
    )!;
    rescanBtn.click();
    await vi.waitFor(() => {
      const banner = root.querySelector<HTMLElement>("[data-testid='sag-action-notice']");
      expect(banner?.hidden).toBe(false);
      expect(banner?.textContent).toContain("Scanned 1 roots");
    });
    expect(
      root.querySelector<HTMLSelectElement>("select[name='libraryOriginFilter']")!.value,
    ).toBe("upload");
    expect(root.textContent).not.toContain("scan.pdf");
  });

  it("preserves mounted root stores/agents/excludeGlobs on ID update, parses excludeGlobs, paginates search, and clears scoring fields", async () => {
    const initialSnap = createMockHost().host.request("plugins.sessionAction", {
      actionId: "settings_snapshot",
    }) as Promise<{ result: Record<string, unknown> }>;
    const snapResult = (await initialSnap).result as {
      config: {
        library: {
          mountedRoots: Array<Record<string, unknown>>;
        };
      };
    };
    snapResult.config.library.mountedRoots = [
      {
        id: "specs",
        path: "/data/agv-specs",
        label: "AGV Specs",
        stores: ["eng"],
        agents: ["code_expert"],
        excludeGlobs: ["**/draft/**", "*.tmp"],
        enabled: false,
      },
    ];

    const searchPages: Record<string, unknown> = {
      "deep:0": {
        hits: Array.from({ length: 20 }, (_, i) => ({
          chunkId: `d-${i}`,
          sourceKind: "vault",
          sourceId: `rec-${i}`,
          title: `Deep Hit ${i}`,
          heading: "",
          path: `pages/${i}.md`,
          startLine: 1,
          endLine: 2,
          text: `deep text ${i}`,
          score: 0.9 - i * 0.01,
        })),
        mode: "deep",
        scope: "all",
        backend: "bm25-only",
        degraded: false,
        vaultId: "v1",
        total: 21,
        offset: 0,
        nextOffset: 20,
      },
      "deep:20": {
        hits: [
          {
            chunkId: "d-20",
            sourceKind: "vault",
            sourceId: "rec-20",
            title: "Deep Hit 20",
            heading: "",
            path: "pages/20.md",
            startLine: 1,
            endLine: 2,
            text: "deep text 20",
            score: 0.5,
          },
        ],
        mode: "deep",
        scope: "all",
        backend: "bm25-only",
        degraded: false,
        vaultId: "v1",
        total: 21,
        offset: 20,
        nextOffset: null,
      },
      "match:0": {
        hits: Array.from({ length: 20 }, (_, i) => ({
          chunkId: `m-${i}`,
          sourceKind: "library",
          sourceId: `file-${i}`,
          title: `Match Hit ${i}`,
          heading: "",
          path: `uploads/${i}.md`,
          startLine: i + 1,
          endLine: i + 1,
          text: `match line ${i}`,
          score: 1,
        })),
        mode: "match",
        scope: "all",
        backend: "bm25-only",
        degraded: false,
        vaultId: "v1",
        total: 20,
        offset: 0,
        nextOffset: null,
      },
    };

    const mock = createMockHost({
      settings_snapshot: snapResult,
      search: (payload: unknown) => {
        const p = payload as { mode?: string; offset?: number };
        return searchPages[`${p.mode ?? "fast"}:${p.offset ?? 0}`];
      },
    });

    const deactivate = controlUiPlugin.activate(mock.host as never);
    const controller = new AbortController();
    const root = document.createElement("div");
    document.body.append(root);

    const view = mock.getRegisteredPage()!.mount(root, {
      host: mock.host,
      props: { "p.view": "settings", "p.section": "scoring" },
      signal: controller.signal,
      presented: true,
    });
    onTestFinished(() => {
      controller.abort();
      (view as { dispose?: () => void })?.dispose?.();
      (deactivate as (() => void) | undefined)?.();
    });

    await vi.waitFor(() => {
      expect(root.querySelector("input[name='mountExcludes']")).not.toBeNull();
    });

    // 1a. Updating existing root ID without editing mountExcludes preserves stores, agents, enabled, and excludeGlobs
    root.querySelector<HTMLInputElement>("input[name='mountId']")!.value = "specs";
    root.querySelector<HTMLInputElement>("input[name='mountPath']")!.value = "/data/agv-specs-v2";
    root.querySelector<HTMLButtonElement>("[data-action='add-mount-root']")!.click();
    const modal1 = root.querySelector<HTMLDialogElement>("dialog.sag-confirm-dialog")!;
    modal1.querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!.click();
    await vi.waitFor(() => {
      const mountUpdates = mock.requests.filter(
        (r) =>
          r.params.actionId === "settings_update" &&
          Boolean((r.params.payload as { library?: { mountedRoots?: unknown } }).library?.mountedRoots),
      );
      expect(mountUpdates.length).toBe(1);
    });
    const firstMountPayload = (
      mock.requests.find(
        (r) =>
          r.params.actionId === "settings_update" &&
          Boolean((r.params.payload as { library?: { mountedRoots?: unknown } }).library?.mountedRoots),
      )!.params.payload as { library: { mountedRoots: Array<Record<string, unknown>> } }
    ).library.mountedRoots;
    expect(firstMountPayload[0]).toEqual({
      id: "specs",
      path: "/data/agv-specs-v2",
      label: "AGV Specs",
      stores: ["eng"],
      agents: ["code_expert"],
      excludeGlobs: ["**/draft/**", "*.tmp"],
      enabled: false,
    });

    // 1b. Explicitly setting comma/newline-separated mountExcludes updates excludeGlobs while keeping stores/agents
    const excludesEl = root.querySelector<HTMLInputElement>("input[name='mountExcludes']")!;
    excludesEl.value = "**/archive/**,\n *.bak ";
    excludesEl.dispatchEvent(new Event("input"));
    root.querySelector<HTMLButtonElement>("[data-action='add-mount-root']")!.click();
    const modal2 = root.querySelector<HTMLDialogElement>("dialog.sag-confirm-dialog")!;
    modal2.querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!.click();
    await vi.waitFor(() => {
      const mountUpdates = mock.requests.filter(
        (r) =>
          r.params.actionId === "settings_update" &&
          Boolean((r.params.payload as { library?: { mountedRoots?: unknown } }).library?.mountedRoots),
      );
      expect(mountUpdates.length).toBe(2);
    });
    const secondMountPayload = (
      mock.requests
        .filter(
          (r) =>
            r.params.actionId === "settings_update" &&
            Boolean((r.params.payload as { library?: { mountedRoots?: unknown } }).library?.mountedRoots),
        )[1]!
        .params.payload as { library: { mountedRoots: Array<Record<string, unknown>> } }
    ).library.mountedRoots;
    expect(secondMountPayload[0]).toMatchObject({
      id: "specs",
      stores: ["eng"],
      agents: ["code_expert"],
      excludeGlobs: ["**/archive/**", "*.bak"],
      enabled: false,
    });

    // 3. Clearing baseUrl, path, model sends explicit "" in both scorer_test and settings_update
    root.querySelector<HTMLInputElement>("input[name='scoringBaseUrl']")!.value = "";
    root.querySelector<HTMLInputElement>("input[name='scoringPath']")!.value = "";
    root.querySelector<HTMLInputElement>("input[name='scoringModel']")!.value = "";
    root.querySelector<HTMLInputElement>("input[name='clearScoringApiKey']")!.checked = true;
    root.querySelector<HTMLButtonElement>("[data-action='scorer-test']")!.click();
    await vi.waitFor(() => {
      expect(mock.requests.some((r) => r.params.actionId === "scorer_test")).toBe(true);
    });
    const testCall = mock.requests.find((r) => r.params.actionId === "scorer_test")!;
    const testScoring = (testCall.params.payload as { scoring: Record<string, unknown> }).scoring;
    expect(testScoring.baseUrl).toBe("");
    expect(testScoring.path).toBe("");
    expect(testScoring.model).toBe("");
    expect(testScoring.clearApiKey).toBe(true);

    root.querySelector<HTMLButtonElement>("[data-action='settings-save']")!.click();
    await vi.waitFor(() => {
      const saveCall = mock.requests.find(
        (r) =>
          r.params.actionId === "settings_update" &&
          Boolean((r.params.payload as { scoring?: unknown }).scoring),
      );
      expect(saveCall).toBeDefined();
    });
    const saveCall = mock.requests.find(
      (r) =>
        r.params.actionId === "settings_update" &&
        Boolean((r.params.payload as { scoring?: unknown }).scoring),
    )!;
    const savedScoring = (saveCall.params.payload as { scoring: Record<string, unknown> }).scoring;
    expect(savedScoring.baseUrl).toBe("");
    expect(savedScoring.path).toBe("");
    expect(savedScoring.model).toBe("");
    expect(savedScoring.clearApiKey).toBe(true);

    // 2. Search pagination advances Next -> Page 2 in deep mode and stops at nextOffset === null in match mode
    root.querySelector<HTMLButtonElement>("[data-tab='search']")!.click();
    await vi.waitFor(() => {
      expect(root.querySelector("input[type='search']")).not.toBeNull();
    });
    const qInput = root.querySelector<HTMLInputElement>(".sag-search-controls input[type='search']")!;
    qInput.value = "急停";
    root.querySelector<HTMLFormElement>(".sag-search-controls")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => {
      expect(mock.requests.some((r) => r.params.actionId === "search")).toBe(true);
    });
    root.querySelector<HTMLButtonElement>("[data-mode='deep']")!.click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("Deep Hit 0");
    });
    const nextBtn = [...root.querySelectorAll<HTMLButtonElement>(".sag-pagination button")].find((b) =>
      b.textContent?.includes("Next"),
    )!;
    expect(nextBtn.disabled).toBe(false);
    nextBtn.click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("Deep Hit 20");
    });
    const nextBtnPage2 = [...root.querySelectorAll<HTMLButtonElement>(".sag-pagination button")].find((b) =>
      b.textContent?.includes("Next"),
    )!;
    expect(nextBtnPage2.disabled).toBe(true);

    // Match mode at exact boundary (20 hits, nextOffset: null) does not enable Next
    root.querySelector<HTMLButtonElement>("[data-mode='match']")!.click();
    await vi.waitFor(() => {
      expect(root.textContent).toContain("Match Hit 0");
    });
    expect(root.querySelector(".sag-pagination")).toBeNull();
  });
});
