/* @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import controlUiPlugin from "../src/control-ui/control-ui.js";
import { computeForceLayout } from "../src/control-ui/graph-render.js";
import { enMessages } from "../src/control-ui/i18n/en.js";
import { zhCnMessages } from "../src/control-ui/i18n/zh-CN.js";

type ExplorePayload = {
  scope?: string;
  id?: string;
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
    expect(mock.exploreCalls[0]).toMatchObject({ scope: "all", limit: 100 });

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
