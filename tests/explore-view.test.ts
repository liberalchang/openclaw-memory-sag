/* @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import controlUiPlugin from "../src/control-ui/control-ui.js";
import {
  computeForceLayout,
  mountForceGraph,
  type GraphEdge,
  type GraphNode,
} from "../src/control-ui/graph-render.js";
import { computeCanonicalForceLayout } from "../src/explore/layout.js";
import {
  decodeExplorePayload,
  encodeCompactExplorePayload,
} from "../src/explore/codec.js";
import { enMessages } from "../src/control-ui/i18n/en.js";
import { zhCnMessages } from "../src/control-ui/i18n/zh-CN.js";

type ExplorePayload = {
  scope?: string;
  id?: string;
  view?: string;
  fromPageId?: string;
  limit?: number;
  minScore?: number;
  offset?: number;
};

type EvidencePayload = {
  fromId: string;
  toId: string;
  term?: string;
  limit?: number;
};

const ALL_NODES = [
  { id: "rec-1", sourceKind: "vault" as const, title: "AGV Safety Spec", degree: 1 },
  { id: "lib-1", sourceKind: "library" as const, title: "forklift-manual.pdf", degree: 1 },
  { id: "rec-2", sourceKind: "vault" as const, title: "Isolated Note", degree: 0 },
];

const ALL_EDGES = [
  {
    from: "rec-1",
    to: "lib-1",
    score: 0.82,
    terms: [
      { term: "急停", score: 0.4 },
      { term: "50ms", score: 0.2 },
    ],
  },
];

function buildGraph(payload: ExplorePayload) {
  const scope = payload.scope ?? "all";
  if (payload.view === "ego") {
    const claimId = payload.id ?? "claim-ego";
    return {
      scope,
      level: "ego" as const,
      nodes: [
        {
          id: claimId,
          sourceKind: "vault" as const,
          title: "Claim Ego",
          degree: 1,
          recordKind: "claim" as const,
        },
        {
          id: "page-ego",
          sourceKind: "vault" as const,
          title: "Return Page",
          degree: 1,
          recordKind: "page" as const,
          recordType: "concept",
          claimCount: 1,
        },
      ],
      edges: [
        {
          from: claimId,
          to: "page-ego",
          score: 1,
          terms: [],
          edgeKind: "claim_entity" as const,
          weight: 1,
        },
      ],
      total: 2,
      offset: 0,
      nextOffset: null,
      returnPageId: "page-ego",
    };
  }
  const filtered = ALL_NODES.filter(
    (node) => scope === "all" || node.sourceKind === scope,
  );
  const ids = new Set(filtered.map((node) => node.id));
  const edges = ALL_EDGES.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  if (payload.id) {
    const node = ALL_NODES.find((candidate) => candidate.id === payload.id) ?? null;
    const neighbors = ALL_EDGES.filter(
      (edge) => edge.from === payload.id || edge.to === payload.id,
    ).map((edge) => {
      const otherId = edge.from === payload.id ? edge.to : edge.from;
      const other = ALL_NODES.find((candidate) => candidate.id === otherId)!;
      return {
        id: other.id,
        sourceKind: other.sourceKind,
        title: other.title,
        score: edge.score,
        terms: edge.terms,
      };
    });
    return { scope, node, neighbors };
  }
  return {
    scope,
    nodes: filtered,
    edges,
    total: filtered.length,
    offset: 0,
    nextOffset: null,
  };
}

function createExploreHost(overrides: Record<string, unknown> = {}) {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const openedPages: Array<{ id?: string; params?: Record<string, string | undefined> }> = [];
  const localeListeners = new Set<(locale: string) => void>();
  const exploreCalls: ExplorePayload[] = [];
  const evidenceCalls: EvidencePayload[] = [];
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
      ],
      grants: [],
      activeCutover: null,
      agentBindings: { main: "default" },
      configuredStores: {},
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
        fileCount: 1,
        readyCount: 1,
        needsOcrCount: 0,
        errorCount: 0,
        mountedRootCount: 0,
      },
      scoring: { provider: "auto", backend: "bm25-only", degraded: true },
    },
    recent: {
      initialized: true,
      vaultId: "v1",
      items: [],
      total: 0,
      offset: 0,
      nextOffset: null,
      nextCursor: null,
    },
    explore: (payload: ExplorePayload) => {
      exploreCalls.push(payload);
      return buildGraph(payload);
    },
    explore_evidence: (payload: EvidencePayload) => {
      evidenceCalls.push(payload);
      return {
        term: payload.term ?? "急停",
        from: [
          {
            chunkId: "chunk-a",
            path: "concepts/agv-safety.md",
            startLine: 3,
            endLine: 5,
            text: "Emergency stop must complete within 50ms.",
          },
        ],
        to: [
          {
            chunkId: "chunk-b",
            path: "uploads/lib-manual-1/forklift-manual.pdf",
            startLine: 12,
            endLine: 14,
            text: "Press the e-stop and verify the 50ms cutoff.",
          },
        ],
      };
    },
    ...overrides,
  };

  let registeredPage:
    | { id: string; mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void }
    | undefined;

  const host = {
    get locale() {
      return locale;
    },
    connection: { connected: true, canRead: true, canWrite: true },
    agents: { rows: [{ id: "main", name: "Main" }] },
    sessions: {
      rows: [],
      normalizeKey: (k?: string) => k ?? "",
      open: vi.fn(),
      refresh: vi.fn(async () => {}),
    },
    navigation: {
      openPage: vi.fn((target: unknown) => {
        openedPages.push(target as { id?: string; params?: Record<string, string | undefined> });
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
      return {};
    }),
    onEvent: () => () => {},
    subscribe: () => () => {},
    ui: {
      registerNavigation: () => () => {},
      registerPage: (
        page: { id: string; mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void },
      ) => {
        registeredPage = page;
        return () => {};
      },
      registerSessionPanel: () => () => {},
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
    exploreCalls,
    evidenceCalls,
    getRegisteredPage: () => registeredPage,
    setLocale: (next: string) => {
      locale = next;
      for (const cb of localeListeners) cb(next);
    },
  };
}

function mountExplore(
  mock: ReturnType<typeof createExploreHost>,
  props: Record<string, string | undefined> = { "p.view": "explore" },
) {
  const deactivate = controlUiPlugin.activate(mock.host as never);
  const controller = new AbortController();
  const root = document.createElement("div");
  document.body.append(root);
  const view = mock.getRegisteredPage()!.mount(root, {
    host: mock.host,
    props,
    signal: controller.signal,
    presented: true,
  });
  onTestFinished(() => {
    controller.abort();
    (view as { dispose?: () => void } | undefined)?.dispose?.();
    (deactivate as (() => void) | undefined)?.();
  });
  return { root, view };
}

function pressEnter(node: HTMLElement): void {
  node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;

  constructor(_callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.push(target);
  }

  unobserve(): void {}

  disconnect(): void {
    this.disconnected = true;
  }
}

describe("Explore Control UI page", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    FakeResizeObserver.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("registers an Explore tab, navigates to p.view=explore, and renders node/edge counts", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock, {});

    await vi.waitFor(() => {
      expect(root.querySelector("[data-tab='explore']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-tab='explore']")!.click();

    await vi.waitFor(() => {
      expect(mock.exploreCalls.length).toBeGreaterThan(0);
    });
    expect(root.querySelector("[data-tab='explore']")!.getAttribute("aria-pressed")).toBe("true");
    expect(mock.exploreCalls[0]).toMatchObject({ scope: "all", limit: 200 });

    await vi.waitFor(() => {
      const stats = root.querySelector("[data-testid='explore-stats']");
      expect(stats?.textContent).toContain("3");
      expect(stats?.textContent).toContain("1");
    });
    expect(mock.openedPages.some((page) => page.params?.["p.view"] === "explore")).toBe(true);
  });

  it("re-queries with the selected scope and debounced minimum similarity", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-scope='vault']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-scope='vault']")!.click();

    await vi.waitFor(() => {
      expect(mock.exploreCalls.some((call) => call.scope === "vault")).toBe(true);
    });

    const slider = root.querySelector<HTMLInputElement>("[data-action='explore-min-score']")!;
    slider.value = "0.5";
    slider.dispatchEvent(new Event("input", { bubbles: true }));

    await vi.waitFor(
      () => {
        expect(mock.exploreCalls.some((call) => call.minScore === 0.5)).toBe(true);
      },
      { timeout: 3000 },
    );
  });

  it("selects nodes from the keyboard-accessible list and shows neighbours and shared terms", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();

    const nodeBtn = root.querySelector<HTMLButtonElement>("[data-node-id='rec-1']")!;
    expect(nodeBtn).not.toBeNull();
    nodeBtn.focus();
    expect(document.activeElement).toBe(nodeBtn);
    pressEnter(nodeBtn);

    await vi.waitFor(() => {
      const detail = root.querySelector(".sag-explore-detail");
      expect(detail?.textContent).toContain("AGV Safety Spec");
      expect(detail?.textContent).toContain("forklift-manual.pdf");
    });
    const detail = root.querySelector(".sag-explore-detail")!;
    expect(detail.querySelector("[data-neighbor-id='lib-1']")).not.toBeNull();
    expect(detail.textContent).toContain("急停");
  });

  it("lists a page's own claims and routes them into the claim ego graph", async () => {
    const mock = createExploreHost({
      explore: () => ({
        scope: "all",
        nodes: [
          {
            id: "page-1",
            sourceKind: "vault",
            title: "Memory SAG",
            degree: 0,
            recordKind: "page",
            recordType: "project",
            claimCount: 2,
          },
        ],
        edges: [],
        total: 1,
        offset: 0,
        nextOffset: null,
      }),
      connections: () => ({
        connections: [
          { direction: "claims", id: "claim-1", kind: "claim", type: "decision", title: "Claim One" },
          { direction: "claims", id: "claim-2", kind: "claim", type: "fact", title: "Claim Two" },
        ],
        total: 2,
        offset: 0,
        nextOffset: null,
      }),
    });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root.querySelector<HTMLButtonElement>("[data-node-id='page-1']")!.click();

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-page-claims']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-page-claims']")!.click();

    await vi.waitFor(() => {
      const drawer = root.querySelector(".sag-explore-drawer");
      expect(drawer?.textContent).toContain("Claim One");
      expect(drawer?.textContent).toContain("Claim Two");
    });

    const call = mock.requests.find(
      (entry) =>
        entry.method === "plugins.sessionAction" &&
        entry.params.actionId === "connections",
    );
    expect(call?.params.payload).toMatchObject({
      id: "page-1",
      direction: "claims",
      limit: 20,
    });
    expect(
      root
        .querySelector("[data-action='explore-open-claim-ego']")
        ?.getAttribute("data-claim-id"),
    ).toBe("claim-1");
  });

  it("opens the edge evidence drawer from the list via keyboard with both-side snippets", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();

    const evidenceBtn = root.querySelector<HTMLButtonElement>(
      "[data-action='explore-edge-evidence']",
    )!;
    expect(evidenceBtn).not.toBeNull();
    evidenceBtn.focus();
    pressEnter(evidenceBtn);

    await vi.waitFor(() => {
      const drawer = root.querySelector(".sag-explore-drawer");
      expect(drawer).not.toBeNull();
      expect(drawer?.textContent).toContain("concepts/agv-safety.md");
      expect(drawer?.textContent).toContain("uploads/lib-manual-1/forklift-manual.pdf");
    });
    expect(mock.evidenceCalls[0]).toMatchObject({ fromId: "rec-1", toId: "lib-1" });

    root.querySelector<HTMLButtonElement>("[data-action='explore-evidence-close']")!.click();
    expect(root.querySelector<HTMLElement>(".sag-explore-drawer")?.hidden).toBe(true);
  });

  it("requests compact encoding and loads edge terms on demand", async () => {
    const compactCalls: ExplorePayload[] = [];
    const evidenceCalls: EvidencePayload[] = [];
    const mock = createExploreHost({
      explore: (payload: ExplorePayload) => {
        compactCalls.push(payload);
        return {
          format: "compact",
          scope: payload.scope ?? "all",
          nodes: [
            ["rec-1", "vp", "AGV Safety Spec", 1, "concept:3"],
            ["lib-1", "ll", "forklift-manual.pdf", 1],
          ],
          edges: [[0, 1, 0.82, "s:2"]],
          total: 2,
          offset: 0,
          nextOffset: null,
        };
      },
      explore_evidence: (payload: EvidencePayload) => {
        evidenceCalls.push(payload);
        return {
          term: payload.term ?? "急停",
          from: [
            {
              chunkId: "chunk-a",
              path: "concepts/agv-safety.md",
              startLine: 3,
              endLine: 5,
              text: "Emergency stop must complete within 50ms.",
            },
          ],
          to: [
            {
              chunkId: "chunk-b",
              path: "uploads/lib-manual-1/forklift-manual.pdf",
              startLine: 12,
              endLine: 14,
              text: "Press the e-stop and verify the 50ms cutoff.",
            },
          ],
          terms: [
            { term: "急停", score: 0.4 },
            { term: "50ms", score: 0.2 },
          ],
          edgeKind: "semantic",
        };
      },
    });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    expect(compactCalls[0]).toMatchObject({ scope: "all", limit: 200, format: "compact" });

    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    const evidenceBtn = root.querySelector<HTMLButtonElement>(
      "[data-action='explore-edge-evidence']",
    )!;
    expect(evidenceBtn).not.toBeNull();
    evidenceBtn.click();

    await vi.waitFor(() => {
      expect(evidenceCalls.length).toBe(1);
      const drawer = root.querySelector(".sag-explore-drawer");
      expect(drawer?.textContent).toContain("Emergency stop must complete");
      expect(
        drawer?.querySelector("[data-action='explore-evidence-term'][data-term='急停']"),
      ).not.toBeNull();
    });
    expect(evidenceCalls[0]).toMatchObject({ fromId: "rec-1", toId: "lib-1", limit: 5 });
    expect(evidenceCalls[0]).not.toHaveProperty("term");

    root
      .querySelector<HTMLButtonElement>("[data-action='explore-evidence-term'][data-term='50ms']")!
      .click();
    await vi.waitFor(() => {
      expect(evidenceCalls.length).toBe(2);
      expect(evidenceCalls[1]).toMatchObject({ term: "50ms" });
    });
  });

  it("renders page metadata, the excluded-claim hint, and a shared-claim drawer", async () => {
    const mock = createExploreHost({
      explore: (payload: ExplorePayload) => ({
        scope: payload.scope ?? "all",
        nodes: [
          {
            id: "page-1",
            sourceKind: "vault" as const,
            title: "AGV Project",
            degree: 1,
            recordKind: "page" as const,
            recordType: "project",
            claimCount: 12,
          },
          {
            id: "page-2",
            sourceKind: "vault" as const,
            title: "Safety Concept",
            degree: 1,
            recordKind: "page" as const,
            recordType: "concept",
            claimCount: 4,
          },
        ],
        edges: [
          {
            from: "page-1",
            to: "page-2",
            score: 0.6,
            terms: [],
            weight: 3,
            edgeKind: "shared_claims" as const,
          },
        ],
        total: 2,
        offset: 0,
        nextOffset: null,
        level: "nodes" as const,
        graphModel: "page" as const,
        excludedClaimCount: 5,
      }),
      explore_evidence: () => ({
        term: "",
        from: [],
        to: [],
        edgeKind: "shared_claims" as const,
        sharedClaims: [
          {
            id: "claim-1",
            title: "Claim One",
            claimKind: "fact",
            excerpt: "Evidence excerpt",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        totalSharedClaims: 1,
      }),
    });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    expect(root.querySelector(".sag-explore-claims-hint")?.textContent).toContain("5");
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root.querySelector<HTMLButtonElement>("[data-node-id='page-1']")!.click();
    expect(root.querySelector("[data-action='explore-open-record']")).not.toBeNull();

    root
      .querySelector<HTMLButtonElement>("[data-action='explore-edge-evidence']")!
      .click();
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-claim-title")?.textContent).toContain(
        "Claim One",
      );
      expect(
        root.querySelector("[data-action='explore-open-claim-record']"),
      ).not.toBeNull();
    });
    expect(root.querySelector(".sag-explore-claims")?.textContent).toContain(
      "Evidence excerpt",
    );
  });

  it("renders a localized empty state when no associations exist", async () => {
    const mock = createExploreHost({
      explore: () => ({ scope: "all", nodes: [], edges: [], total: 0, offset: 0, nextOffset: null }),
    });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-empty")?.textContent).toContain("No associations yet");
    });
  });

  it("surfaces a retryable error when the explore request fails", async () => {
    let attempts = 0;
    const mock = createExploreHost({
      explore: () => {
        attempts += 1;
        throw new Error("Explore backend down");
      },
    });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.textContent).toContain("Explore backend down");
    });
    const retry = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === "Retry",
    )!;
    expect(retry).not.toBeNull();
    retry.click();
    await vi.waitFor(() => {
      expect(attempts).toBeGreaterThanOrEqual(2);
    });
  });

  it("keeps the list view usable when Canvas is unavailable and switches graph/list modes", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector<HTMLCanvasElement>("canvas.sag-explore-canvas")).not.toBeNull();
    });
    const canvas = root.querySelector<HTMLCanvasElement>("canvas.sag-explore-canvas")!;
    expect(canvas.getAttribute("aria-label")).toContain("3");

    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    expect(canvas.parentElement?.hidden).toBe(true);
    expect(root.querySelector("[data-node-id='rec-1']")).not.toBeNull();

    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-graph']")!.click();
    expect(canvas.parentElement?.hidden).toBe(false);
  });

  it("computes a safe empty force layout for zero-size canvases", () => {
    const layout = computeForceLayout([], [], 0, 0);
    expect(layout.size).toBe(0);
    const two = computeForceLayout(ALL_NODES, ALL_EDGES, 0, 0);
    expect(two.size).toBe(3);
    for (const point of two.values()) {
      expect(Number.isFinite(point.x)).toBe(true);
      expect(Number.isFinite(point.y)).toBe(true);
    }
  });

  it("ships aligned Explore message keys in en and zh-CN and updates on locale change", async () => {
    expect(enMessages.sag.explore.heading).toBeTruthy();
    expect(enMessages.sag.page.tabs.explore).toBeTruthy();
    expect(zhCnMessages.sag.explore.heading).toBeTruthy();
    expect(zhCnMessages.sag.page.tabs.explore).toBeTruthy();

    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-heading")?.textContent).toBe("Relation explorer");
    });

    mock.setLocale("zh-CN");
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-heading")?.textContent).toBe("关联探索");
    });
    expect(root.querySelector("[data-tab='explore']")?.textContent).toContain("关联探索");
  });

  it("removes canvas listeners and disconnects ResizeObserver on tab switch and unmount", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver as unknown as typeof ResizeObserver);
    const mock = createExploreHost();
    const { root, view } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector<HTMLCanvasElement>("canvas.sag-explore-canvas")).not.toBeNull();
    });
    const canvas = root.querySelector<HTMLCanvasElement>("canvas.sag-explore-canvas")!;
    const observer = FakeResizeObserver.instances.at(-1)!;
    expect(observer).toBeDefined();
    expect(observer.observed.length).toBeGreaterThan(0);
    const removeSpy = vi.spyOn(canvas, "removeEventListener");

    root.querySelector<HTMLButtonElement>("[data-tab='recent']")!.click();

    await vi.waitFor(() => {
      expect(observer.disconnected).toBe(true);
    });
    const removed = removeSpy.mock.calls.map(([type]) => String(type));
    for (const type of ["pointerdown", "pointermove", "pointerup", "wheel"]) {
      expect(removed).toContain(type);
    }

    (view as { dispose?: () => void } | undefined)?.dispose?.();
  });

  it("coalesces rapid minimum-score changes into a single latest-value request", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-min-score']")).not.toBeNull();
    });
    const before = mock.exploreCalls.length;
    const slider = root.querySelector<HTMLInputElement>("[data-action='explore-min-score']")!;
    for (const value of ["0.2", "0.35", "0.5"]) {
      slider.value = value;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    }

    await vi.waitFor(
      () => {
        expect(mock.exploreCalls.length).toBe(before + 1);
      },
      { timeout: 3000 },
    );
    const tail = mock.exploreCalls.slice(before);
    expect(tail).toHaveLength(1);
    expect(tail[0]!.minScore).toBe(0.5);
    expect(tail.some((call) => call.minScore === 0.2 || call.minScore === 0.35)).toBe(false);
  });

  it("shows the auto threshold, omits minScore, and resets after a manual override", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-min-score']")).not.toBeNull();
    });
    expect(mock.exploreCalls[0]).not.toHaveProperty("minScore");
    const slider = root.querySelector<HTMLInputElement>("[data-action='explore-min-score']")!;
    const reset = root.querySelector<HTMLButtonElement>(
      "[data-action='explore-min-score-reset']",
    )!;
    expect(slider.value).toBe("0.05");
    expect(reset.disabled).toBe(true);
    expect(root.textContent).toContain("Auto (0.05)");

    slider.value = "0.4";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => {
      expect(mock.exploreCalls.at(-1)!.minScore).toBe(0.4);
    });
    expect(reset.disabled).toBe(false);

    reset.click();
    await vi.waitFor(() => {
      expect(mock.exploreCalls.at(-1)).not.toHaveProperty("minScore");
    });
    await vi.waitFor(() => {
      expect(
        root.querySelector<HTMLButtonElement>("[data-action='explore-min-score-reset']")!.disabled,
      ).toBe(true);
    });
  });

  it("shows an empty evidence state and retries a failed evidence request", async () => {
    let attempts = 0;
    const mock = createExploreHost({
      explore_evidence: () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Evidence backend down");
        }
        return { term: "急停", from: [], to: [] };
      },
    });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root.querySelector<HTMLButtonElement>("[data-action='explore-edge-evidence']")!.click();

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-drawer")?.textContent).toContain(
        "Evidence backend down",
      );
    });
    const retry = [...root.querySelectorAll<HTMLButtonElement>(".sag-explore-drawer button")].find(
      (candidate) => candidate.textContent === "Retry",
    )!;
    retry.click();

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-drawer")?.textContent).toContain(
        "No matching snippets for this term",
      );
    });
    expect(attempts).toBe(2);
  });

  it("focuses the evidence close button, labels the drawer with the resolved term, and restores focus", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    const trigger = root.querySelector<HTMLButtonElement>("[data-action='explore-edge-evidence']")!;
    trigger.focus();
    pressEnter(trigger);

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-drawer")?.getAttribute("aria-label")).toContain(
        "急停",
      );
    });
    const drawer = root.querySelector<HTMLElement>(".sag-explore-drawer")!;
    const closeBtn = drawer.querySelector<HTMLButtonElement>(
      "[data-action='explore-evidence-close']",
    )!;
    expect(document.activeElement).toBe(closeBtn);

    closeBtn.click();
    expect(document.activeElement).toBe(trigger);
  });

  it("mounts in list mode at zero size and re-measures when switching to the graph", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver as unknown as typeof ResizeObserver);
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    expect(root.querySelector<HTMLElement>(".sag-explore-graph-pane")?.hidden).toBe(true);

    mock.setLocale("zh-CN");
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-heading")?.textContent).toBe("关联探索");
    });
    const pane = root.querySelector<HTMLElement>(".sag-explore-graph-pane")!;
    expect(pane.hidden).toBe(true);
    Object.defineProperty(pane, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(pane, "clientHeight", { value: 500, configurable: true });

    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-graph']")!.click();
    const canvas = root.querySelector<HTMLCanvasElement>("canvas.sag-explore-canvas")!;
    expect(pane.hidden).toBe(false);
    expect(canvas.style.width).toBe("");
    expect(canvas.style.height).toBe("");
    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(500);
  });

  it("mounts safely with a zero-size stage without pinning inline canvas styles", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector<HTMLCanvasElement>("canvas.sag-explore-canvas")).not.toBeNull();
    });
    const canvas = root.querySelector<HTMLCanvasElement>("canvas.sag-explore-canvas")!;
    expect(canvas.style.width).toBe("");
    expect(canvas.style.height).toBe("");
    expect(canvas.width).toBeGreaterThan(0);
    expect(canvas.height).toBeGreaterThan(0);
  });

  it("renders long unbroken titles in both detail and list views with wrapping CSS", async () => {
    const longTitle = "A".repeat(180);
    const mock = createExploreHost({
      explore: () => ({
        scope: "all",
        nodes: [{ id: "rec-long", sourceKind: "vault", title: longTitle, degree: 0 }],
        edges: [],
        total: 1,
        offset: 0,
        nextOffset: null,
      }),
    });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    const nodeBtn = root.querySelector<HTMLButtonElement>("[data-node-id='rec-long']")!;
    expect(nodeBtn.textContent).toBe(longTitle);
    pressEnter(nodeBtn);

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-detail-title")?.textContent).toBe(longTitle);
    });
    const css = readFileSync("src/control-ui/control-ui.css", "utf8");
    expect(css).toContain(".sag-explore-detail-title");
    expect(css).toContain("overflow-wrap: anywhere");
  });
});

describe("Explore LOD community layer and drill-down", () => {
  const CLUSTER_GRAPH = {
    scope: "all",
    nodes: [
      {
        id: "cluster:v:a",
        sourceKind: "vault" as const,
        title: "Topic A",
        degree: 1,
        nodeKind: "cluster" as const,
        memberCount: 42,
        communityId: "cluster:v:a",
        topTerms: ["急停", "AGV"],
      },
      {
        id: "cluster:l:b",
        sourceKind: "library" as const,
        title: "Topic B",
        degree: 1,
        nodeKind: "cluster" as const,
        memberCount: 7,
        communityId: "cluster:l:b",
        topTerms: ["manual"],
      },
    ],
    edges: [
      {
        from: "cluster:v:a",
        to: "cluster:l:b",
        score: 0.5,
        weight: 3,
        terms: [{ term: "急停", score: 0.5 }],
      },
    ],
    total: 2,
    offset: 0,
    nextOffset: null,
    level: "clusters" as const,
    totalRecords: 49,
    graphVersion: 1,
  };

  const CLUSTER_SUBGRAPH = {
    scope: "all",
    nodes: [
      { id: "rec-1", sourceKind: "vault" as const, title: "AGV Safety Spec", degree: 1 },
      { id: "lib-1", sourceKind: "library" as const, title: "forklift-manual.pdf", degree: 1 },
    ],
    edges: [
      {
        from: "rec-1",
        to: "lib-1",
        score: 0.82,
        terms: [{ term: "急停", score: 0.4 }],
      },
    ],
    total: 2,
    offset: 0,
    nextOffset: null,
    level: "subgraph" as const,
    focusId: "cluster:v:a",
  };

  function lodExplore(payload: ExplorePayload & { depth?: number }): unknown {
    if (!payload.id) return CLUSTER_GRAPH;
    if (payload.id.startsWith("cluster:")) return CLUSTER_SUBGRAPH;
    if (payload.depth) return { ...CLUSTER_SUBGRAPH, focusId: payload.id, depth: payload.depth };
    return {
      scope: "all",
      node: { id: "rec-1", sourceKind: "vault", title: "AGV Safety Spec" },
      neighbors: [
        {
          id: "lib-1",
          sourceKind: "library",
          title: "forklift-manual.pdf",
          score: 0.82,
          terms: [{ term: "急停", score: 0.4 }],
        },
      ],
    };
  }

  function makeLodHost(overrides: Record<string, unknown> = {}) {
    const mock = createExploreHost(overrides);
    const calls: Array<ExplorePayload & { depth?: number }> = [];
    mock.host.request = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "plugins.sessionAction") {
        const op = String(params.actionId ?? "");
        if (op === "explore") {
          const payload = params.payload as ExplorePayload & { depth?: number };
          calls.push(payload);
          return { ok: true, result: lodExplore(payload) };
        }
        if (op === "explore_evidence") {
          return { ok: true, result: { term: "急停", from: [], to: [] } };
        }
        if (op === "stores_snapshot" || op === "status" || op === "recent") {
          return { ok: true, result: defaultAnswer(op) };
        }
      }
      return {};
    }) as never;
    return { mock, calls };
  }

  function defaultAnswer(op: string): unknown {
    if (op === "stores_snapshot") {
      return {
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
        ],
        grants: [],
        activeCutover: null,
        agentBindings: { main: "default" },
        configuredStores: {},
      };
    }
    if (op === "status") {
      return {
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
          fileCount: 1,
          readyCount: 1,
          needsOcrCount: 0,
          errorCount: 0,
          mountedRootCount: 0,
        },
        scoring: { provider: "auto", backend: "bm25-only", degraded: true },
      };
    }
    return {
      initialized: true,
      vaultId: "v1",
      items: [],
      total: 0,
      offset: 0,
      nextOffset: null,
      nextCursor: null,
    };
  }

  it("renders clusters, expands a cluster with a no-depth request, and returns to the global layer", async () => {
    expect(enMessages.sag.explore.expandCluster).toBeTruthy();
    expect(zhCnMessages.sag.explore.expandCluster).toBeTruthy();
    const { mock, calls } = makeLodHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-testid='explore-stats']")?.textContent).toContain(
        "Clusters 2 (49 records)",
      );
    });
    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root.querySelector<HTMLButtonElement>("[data-node-id='cluster:v:a']")!.click();

    await vi.waitFor(() => {
      const detail = root.querySelector(".sag-explore-detail");
      expect(detail?.textContent).toContain("Topic A");
      expect(detail?.textContent).toContain("42 records");
    });
    const expand = root.querySelector<HTMLButtonElement>(
      ".sag-explore-detail [data-action='explore-cluster-expand']",
    )!;
    expect(expand).not.toBeNull();
    expand.click();

    await vi.waitFor(() => {
      const last = calls.at(-1)!;
      expect(last.id).toBe("cluster:v:a");
      expect("depth" in last).toBe(false);
    });
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-breadcrumb-current")?.textContent).toBe("Topic A");
    });

    root.querySelector<HTMLButtonElement>("[data-action='explore-back-global']")!.click();
    await vi.waitFor(() => {
      const last = calls.at(-1)!;
      expect(last.id).toBeUndefined();
      expect(last.limit).toBe(200);
    });
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-breadcrumb")).toBeNull();
    });
  });

  it("expands a node neighborhood with depth, switches depth, and issues a no-depth focus request", async () => {
    const { mock, calls } = makeLodHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root.querySelector<HTMLButtonElement>("[data-node-id='cluster:v:a']")!.click();
    await vi.waitFor(() => {
      expect(
        root.querySelector(".sag-explore-detail [data-action='explore-cluster-expand']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>(
      ".sag-explore-detail [data-action='explore-cluster-expand']",
    )!.click();

    await vi.waitFor(() => {
      expect(root.querySelector("[data-node-id='rec-1']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-node-id='rec-1']")!.click();
    await vi.waitFor(() => {
      expect(
        root.querySelector(".sag-explore-detail [data-action='explore-expand-node']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>(
      ".sag-explore-detail [data-action='explore-expand-node']",
    )!.click();

    await vi.waitFor(() => {
      const last = calls.at(-1)!;
      expect(last).toMatchObject({ id: "rec-1", depth: 1, limit: 80 });
    });
    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-depth-2']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-depth-2']")!.click();
    await vi.waitFor(() => {
      expect(calls.at(-1)).toMatchObject({ id: "rec-1", depth: 2, limit: 80 });
    });

    await vi.waitFor(() => {
      expect(root.querySelector("[data-node-id='rec-1']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-node-id='rec-1']")!.click();
    await vi.waitFor(() => {
      expect(
        root.querySelector(".sag-explore-detail [data-action='explore-node-focus']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>(
      ".sag-explore-detail [data-action='explore-node-focus']",
    )!.click();
    await vi.waitFor(() => {
      const last = calls.at(-1)!;
      expect(last.id).toBe("rec-1");
      expect("depth" in last).toBe(false);
    });
    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-depth-2']")).toBeNull();
      expect(root.querySelector("[data-action='explore-depth-1']")).toBeNull();
    });
  });

  it("clears the focus breadcrumb and resets depth when the viewed agent changes", async () => {
    const { mock, calls } = makeLodHost({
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
            storeKey: "worker",
            vaultId: "v2",
            label: "Worker Store",
            status: "active",
            agents: ["worker"],
            createdAt: "2026-12-03T00:00:00.000Z",
            updatedAt: "2026-12-03T00:00:00.000Z",
          },
        ],
        grants: [],
        activeCutover: null,
        agentBindings: { main: "default", worker: "worker" },
        configuredStores: {},
      },
    });
    mock.host.agents.rows.push({ id: "worker", name: "Worker" });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root.querySelector<HTMLButtonElement>("[data-node-id='cluster:v:a']")!.click();
    await vi.waitFor(() => {
      expect(
        root.querySelector(".sag-explore-detail [data-action='explore-cluster-expand']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>(
      ".sag-explore-detail [data-action='explore-cluster-expand']",
    )!.click();
    await vi.waitFor(() => {
      expect(root.querySelector("[data-node-id='rec-1']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-node-id='rec-1']")!.click();
    await vi.waitFor(() => {
      expect(
        root.querySelector(".sag-explore-detail [data-action='explore-expand-node']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>(
      ".sag-explore-detail [data-action='explore-expand-node']",
    )!.click();
    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-depth-2']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-depth-2']")!.click();
    await vi.waitFor(() => {
      expect(calls.at(-1)).toMatchObject({ id: "rec-1", depth: 2 });
    });
    expect(root.querySelector(".sag-explore-breadcrumb-current")?.textContent).toBe(
      "AGV Safety Spec",
    );

    const select = root.querySelector<HTMLSelectElement>(".sag-agent-select select")!;
    select.value = "worker";
    select.dispatchEvent(new Event("change"));

    await vi.waitFor(() => {
      const last = calls.at(-1)!;
      expect(last.id).toBeUndefined();
      expect("depth" in last).toBe(false);
    });
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-breadcrumb")).toBeNull();
    });

    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root.querySelector<HTMLButtonElement>("[data-node-id='cluster:v:a']")!.click();
    await vi.waitFor(() => {
      expect(
        root.querySelector(".sag-explore-detail [data-action='explore-cluster-expand']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>(
      ".sag-explore-detail [data-action='explore-cluster-expand']",
    )!.click();
    await vi.waitFor(() => {
      expect(root.querySelector("[data-node-id='rec-1']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-node-id='rec-1']")!.click();
    await vi.waitFor(() => {
      expect(
        root.querySelector(".sag-explore-detail [data-action='explore-expand-node']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>(
      ".sag-explore-detail [data-action='explore-expand-node']",
    )!.click();
    await vi.waitFor(() => {
      const depthOne = root.querySelector<HTMLButtonElement>("[data-action='explore-depth-1']");
      expect(depthOne?.getAttribute("aria-pressed")).toBe("true");
      expect(calls.at(-1)).toMatchObject({ id: "rec-1", depth: 1 });
    });
  });

  it("guides cluster coarse edges to expansion instead of opening evidence", async () => {
    const { mock, calls } = makeLodHost();
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    const expand = root.querySelector<HTMLButtonElement>(
      "[data-action='explore-cluster-expand'][data-cluster-id]",
    )!;
    expect(expand).not.toBeNull();
    expand.click();

    await vi.waitFor(() => {
      expect(calls.at(-1)).toMatchObject({ id: "cluster:v:a" });
    });
    expect(mock.evidenceCalls.length).toBe(0);
  });

  it("shows a non-blocking degraded banner per reason and refreshes", async () => {
    for (const [reason, phrase] of [
      ["graph_indexing", "Community indexing is still running"],
      ["stale_cache", "Showing the previous community view"],
      ["budget_capped", "exceeded the host budget"],
    ] as const) {
      let requests = 0;
      const mock = createExploreHost({
        explore: () => {
          requests += 1;
          return {
            scope: "all",
            nodes: [],
            edges: [],
            total: 0,
            offset: 0,
            nextOffset: null,
            degraded: true,
            degradedReason: reason,
          };
        },
      });
      const { root } = mountExplore(mock);
      await vi.waitFor(() => {
        const banner = root.querySelector<HTMLElement>("[data-testid='explore-degraded']");
        expect(banner?.dataset.reason).toBe(reason);
        expect(banner?.textContent).toContain(phrase);
      });
      const before = requests;
      root.querySelector<HTMLButtonElement>("[data-action='explore-degraded-refresh']")!.click();
      await vi.waitFor(() => {
        expect(requests).toBeGreaterThan(before);
      });
    }
  });

  it("restores the ego view from the URL and returns to the source page", async () => {
    const mock = createExploreHost();
    const { root } = mountExplore(mock, {
      "p.view": "explore",
      "p.ego": "claim-ego",
      "p.fromPage": "page-ego",
    });

    await vi.waitFor(() => {
      expect(
        root.querySelector("[data-action='explore-ego-return-page']"),
      ).not.toBeNull();
    });
    expect(
      root.querySelector("[data-action='explore-ego-return-page']")?.textContent,
    ).toContain("Return Page");
    expect(root.querySelector("[data-action='explore-depth-1']")).toBeNull();
    expect(root.textContent).toContain("Assertion 1-hop neighbourhood · 2/30 nodes");
    expect(
      mock.exploreCalls.some(
        (call) =>
          call.view === "ego" &&
          call.id === "claim-ego" &&
          call.fromPageId === "page-ego" &&
          call.limit === 30,
      ),
    ).toBe(true);

    root
      .querySelector<HTMLButtonElement>("[data-action='explore-ego-return-page']")!
      .click();
    await vi.waitFor(() => {
      const last = mock.openedPages.at(-1);
      expect(last?.params?.["p.record"]).toBe("page-ego");
      expect(last?.params?.["p.ego"]).toBeUndefined();
      expect(last?.params?.["p.fromPage"]).toBeUndefined();
    });
  });

  it("opens a claim ego from the shared-claims drawer", async () => {
    const egoRequests: ExplorePayload[] = [];
    const mock = createExploreHost({
      explore: (payload: ExplorePayload) => {
        egoRequests.push(payload);
        if (payload.view === "ego") {
          return buildGraph(payload);
        }
        return {
          scope: payload.scope ?? "all",
          level: "nodes" as const,
          nodes: [
            {
              id: "page-1",
              sourceKind: "vault" as const,
              title: "AGV Project",
              degree: 1,
              recordKind: "page" as const,
              recordType: "project",
              claimCount: 1,
            },
            {
              id: "page-2",
              sourceKind: "vault" as const,
              title: "Safety Concept",
              degree: 1,
              recordKind: "page" as const,
              recordType: "concept",
              claimCount: 1,
            },
          ],
          edges: [
            {
              from: "page-1",
              to: "page-2",
              score: 0.6,
              terms: [],
              weight: 1,
              edgeKind: "shared_claims" as const,
            },
          ],
          total: 2,
          offset: 0,
          nextOffset: null,
        };
      },
      explore_evidence: () => ({
        term: "",
        from: [],
        to: [],
        edgeKind: "shared_claims" as const,
        sharedClaims: [{ id: "claim-1", title: "Claim One" }],
        totalSharedClaims: 1,
      }),
    });
    const { root } = mountExplore(mock);

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root
      .querySelector<HTMLButtonElement>("[data-action='explore-edge-evidence']")!
      .click();
    await vi.waitFor(() => {
      expect(
        root.querySelector("[data-action='explore-open-claim-ego']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-open-claim-ego']")!.click();

    await vi.waitFor(() => {
      expect(
        root.querySelector("[data-action='explore-ego-return-page']"),
      ).not.toBeNull();
    });
    expect(
      egoRequests.some(
        (call) =>
          call.view === "ego" &&
          call.id === "claim-1" &&
          call.fromPageId === "page-1",
      ),
    ).toBe(true);

    // returnTarget "explore": back to the global graph with the source page selected.
    root
      .querySelector<HTMLButtonElement>("[data-action='explore-ego-return-page']")!
      .click();
    await vi.waitFor(() => {
      expect(egoRequests.at(-1)?.view).toBeUndefined();
    });
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-explore-detail")?.textContent).toContain(
        "AGV Project",
      );
    });
  });

  it("switches a Library-only scope to all when opening a claim ego", async () => {
    const egoRequests: ExplorePayload[] = [];
    const mock = createExploreHost({
      explore: (payload: ExplorePayload) => {
        if (payload.view === "ego") {
          egoRequests.push(payload);
          return buildGraph(payload);
        }
        return {
          scope: payload.scope ?? "all",
          level: "nodes" as const,
          nodes: [
            {
              id: "page-1",
              sourceKind: "vault" as const,
              title: "AGV Project",
              degree: 1,
              recordKind: "page" as const,
              recordType: "project",
              claimCount: 1,
            },
            {
              id: "page-2",
              sourceKind: "vault" as const,
              title: "Safety Concept",
              degree: 1,
              recordKind: "page" as const,
              recordType: "concept",
              claimCount: 1,
            },
          ],
          edges: [
            {
              from: "page-1",
              to: "page-2",
              score: 0.6,
              terms: [],
              weight: 1,
              edgeKind: "shared_claims" as const,
            },
          ],
          total: 2,
          offset: 0,
          nextOffset: null,
        };
      },
      explore_evidence: () => ({
        term: "",
        from: [],
        to: [],
        edgeKind: "shared_claims" as const,
        sharedClaims: [{ id: "claim-1", title: "Claim One" }],
        totalSharedClaims: 1,
      }),
    });
    const { root } = mountExplore(mock, {
      "p.view": "explore",
      "p.scope": "library",
    });

    await vi.waitFor(() => {
      expect(root.querySelector("[data-action='explore-mode-list']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-mode-list']")!.click();
    root
      .querySelector<HTMLButtonElement>("[data-action='explore-edge-evidence']")!
      .click();
    await vi.waitFor(() => {
      expect(
        root.querySelector("[data-action='explore-open-claim-ego']"),
      ).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-action='explore-open-claim-ego']")!.click();

    await vi.waitFor(() => {
      expect(egoRequests).toHaveLength(1);
    });
    expect(egoRequests[0]).toMatchObject({
      view: "ego",
      id: "claim-1",
      scope: "all",
    });
  });
});

describe("O-10 cached layout consumption", () => {
  const nodes: GraphNode[] = [
    { id: "a", sourceKind: "vault", title: "Alpha", degree: 1 },
    { id: "b", sourceKind: "vault", title: "Beta", degree: 1 },
    { id: "c", sourceKind: "library", title: "Gamma", degree: 0 },
  ];
  const edges: GraphEdge[] = [{ from: "a", to: "b", score: 0.8, terms: [] }];

  function mount(initialPositions?: Map<string, { x: number; y: number }>) {
    const host = document.createElement("div");
    const canvas = document.createElement("canvas");
    host.append(canvas);
    document.body.append(host);
    return mountForceGraph(canvas, {
      nodes,
      edges,
      ariaLabel: "layout test",
      onSelectNode: () => {},
      onSelectEdge: () => {},
      ...(initialPositions
        ? {
            initialPositions,
            layoutSize: { width: 1000, height: 1000 },
            layoutVersion: 1,
          }
        : {}),
    });
  }

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("skips the force layout when every node has cached coordinates", () => {
    const points = computeCanonicalForceLayout(
      nodes.map((node) => ({ id: node.id, degree: node.degree })),
      edges.map((edge) => ({ from: edge.from, to: edge.to, score: edge.score })),
    );
    const initial = new Map(points.map(([id, x, y]) => [id, { x, y }]));
    const controller = mount(initial);
    expect(controller.layoutStats()).toEqual({ source: "cached", computeCalls: 0 });
    controller.resize();
    expect(controller.layoutStats()).toEqual({ source: "cached", computeCalls: 0 });
    for (const node of nodes) {
      expect(controller.nodePosition(node.id)).not.toBeNull();
    }
    controller.destroy();
  });

  it("falls back to the client layout when cached coordinates are incomplete", () => {
    const points = computeCanonicalForceLayout(
      nodes.map((node) => ({ id: node.id, degree: node.degree })),
      edges.map((edge) => ({ from: edge.from, to: edge.to, score: edge.score })),
    );
    const partial = new Map(
      points
        .filter(([id]) => id !== "c")
        .map(([id, x, y]) => [id, { x, y }]),
    );
    const controller = mount(partial);
    expect(controller.layoutStats()).toEqual({ source: "computed", computeCalls: 1 });
    for (const node of nodes) {
      expect(controller.nodePosition(node.id)).not.toBeNull();
    }
    controller.destroy();
  });

  it("falls back when a cached coordinate is not finite", () => {
    const points = computeCanonicalForceLayout(
      nodes.map((node) => ({ id: node.id, degree: node.degree })),
      edges.map((edge) => ({ from: edge.from, to: edge.to, score: edge.score })),
    );
    const corrupt = new Map(points.map(([id, x, y]) => [id, { x, y }]));
    corrupt.set("b", { x: Number.NaN, y: 0 });
    const controller = mount(corrupt);
    expect(controller.layoutStats()).toEqual({ source: "computed", computeCalls: 1 });
    expect(controller.nodePosition("b")).not.toBeNull();
    controller.destroy();
  });
});

describe("O-10 real explore response with layout", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("decodes a compact response carrying layout and draws it without force iterations", async () => {
    const layoutNodes: GraphNode[] = [
      { id: "rec-1", sourceKind: "vault", title: "Alpha page", degree: 2 },
      { id: "rec-2", sourceKind: "vault", title: "Beta page", degree: 2 },
      { id: "lib-1", sourceKind: "library", title: "Manual", degree: 1 },
    ];
    const layoutEdges: GraphEdge[] = [
      { from: "rec-1", to: "rec-2", score: 0.7, terms: [] },
      { from: "rec-1", to: "lib-1", score: 0.5, terms: [] },
    ];
    const coords = computeCanonicalForceLayout(
      layoutNodes.map((node) => ({ id: node.id, degree: node.degree })),
      layoutEdges.map((edge) => ({ from: edge.from, to: edge.to, score: edge.score })),
    ).flatMap(([, x, y]) => [x, y]);
    // Shape returned by the real service for format:"compact".
    const compact = encodeCompactExplorePayload({
      scope: "vault",
      nodes: layoutNodes,
      edges: layoutEdges,
      total: layoutNodes.length,
      offset: 0,
      nextOffset: null,
      level: "nodes",
      layout: {
        version: 4,
        algoVersion: 1,
        width: 1000,
        height: 1000,
        cached: true,
        coords,
      },
    });

    const mock = createExploreHost({ explore: () => compact });
    const { root } = mountExplore(mock);
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLCanvasElement>("canvas.sag-explore-canvas")).not.toBeNull();
    });

    const decoded = decodeExplorePayload(compact);
    expect(decoded.graph.layout).toBeDefined();
    const positions = new Map(
      decoded.nodes.map((node, index) => [
        node.id,
        {
          x: decoded.graph.layout!.coords[index * 2]!,
          y: decoded.graph.layout!.coords[index * 2 + 1]!,
        },
      ]),
    );
    const host = document.createElement("div");
    const canvas = document.createElement("canvas");
    host.append(canvas);
    document.body.append(host);
    const controller = mountForceGraph(canvas, {
      nodes: decoded.nodes,
      edges: decoded.edges,
      initialPositions: positions,
      layoutSize: { width: decoded.graph.layout!.width, height: decoded.graph.layout!.height },
      layoutVersion: decoded.graph.layout!.version,
      ariaLabel: "cache test",
      onSelectNode: () => {},
      onSelectEdge: () => {},
    });
    expect(controller.layoutStats()).toEqual({ source: "cached", computeCalls: 0 });
    controller.destroy();
  });
});
