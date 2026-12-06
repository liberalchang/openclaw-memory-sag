import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../browser-contract.js";
import type { BrowserFeatureClient } from "../host-compat/browser-sdk.js";
import type {
  ScribeDetection,
  ScribeRun,
  ScribeSnapshot,
} from "../scribes/state.js";
import { button, el } from "./dom.js";
import { t } from "./i18n/index.js";
import type {
  SagLocation,
  SagRecordKind,
  SagSearchMode,
  SagSearchScope,
  SagSettingsSection,
  SagTab,
  SagTimeField,
} from "./location.js";

const RETAINED_VIEWS = 4;

export type StoresSnapshot = FeatureOutput<FullOutputContract, "stores_snapshot">;
export type StatusSnapshot = FeatureOutput<FullOutputContract, "status">;

export type HostViewContextLike = {
  host: {
    locale?: string;
    connection?: { connected?: boolean; canRead?: boolean; canWrite?: boolean };
    agents?: { rows?: Array<{ id: string; name?: string; identity?: { name?: string } }> };
    sessions?: {
      rows?: Array<{ key: string; agentId?: string; sessionId?: string; displayName?: string; label?: string }>;
      normalizeKey?: (key?: string) => string;
      open?: (opts: { sessionKey: string; agentId?: string }) => void;
      refresh?: () => Promise<void>;
    };
    navigation?: {
      openPage?: (
        target: { id: string; params?: Record<string, string | undefined> },
        opts?: { replace?: boolean },
      ) => void;
      pageHref?: (target: { id: string; params?: Record<string, string | undefined> }) => string;
    };
    request?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
    subscribe?: (cb: () => void) => () => void;
    redact?: (text: string) => string;
    ui?: {
      registerNavigation?: (nav: unknown) => () => void;
      registerPage?: (page: unknown) => () => void;
      registerPanel?: (panel: unknown) => () => void;
      registerSessionPanel?: (panel: unknown) => () => void;
      onLocaleChange?: (listener: (locale: string) => void) => () => void;
    };
  };
  props?: Record<string, string | undefined>;
  locale?: string;
  sessionKey?: string;
  agentId?: string;
  signal?: AbortSignal;
  presented?: boolean;
  navigate?: (target: { page?: { id: string }; props?: Record<string, string | undefined> }) => void;
};

export type SagViewState = {
  context: HostViewContextLike;
  agentId: string;
  viewing: string;
  expectedVault: string;
  scopeChecked: boolean;
  scopeMismatch: boolean;
  actualVaultId: string;
  tab: SagTab;
  selectedId: string;
  selectedFileId: string;
  settingsSection: SagSettingsSection;
  kind: SagRecordKind;
  type: string;
  primitive: string;
  query: string;
  mode: SagSearchMode;
  scope: SagSearchScope;
  browseFilter: string;
  includeHistory: boolean;
  originFilter: string;
  offset: number;
  browseBack: number[];
  since: string;
  until: string;
  timeField: SagTimeField;
  cursor: string;
  generation: number;
  displayGeneration: number;
  loadingGeneration: number;
  suggestGeneration: number;
  suggestTimer?: ReturnType<typeof setTimeout>;
  disposed: boolean;
  viewReady: boolean;
  mountedScreen: string;
  displayView: string;
  displayScreen: string;
  routeKey: string;
  storesSnapshot?: StoresSnapshot;
  statusSnapshot?: StatusSnapshot;
  retainedViews: Map<string, Node[]>;
  pendingChangesCount: number;
  matchRegex: boolean;
  matchIgnoreCase: boolean;
  matchWholeWord: boolean;
  libraryOriginFilter: "" | "upload" | "mounted";
  libraryStatusFilter: "" | "ready" | "needs_ocr" | "error" | "pending";
  /** `null` means "auto": the server applies the scale-adaptive minScore. */
  exploreMinScore: number | null;
  /** Last server-reported adaptive threshold, reused when a subgraph omits it. */
  exploreEffectiveMinScore: number | null;
  exploreListMode: boolean;
  exploreSelectedId: string;
  /** Focused cluster/node for the LOD drill-down; empty means the global layer. */
  exploreFocusId: string;
  exploreFocusTitle: string;
  exploreFocusMode: "" | "subgraph" | "neighbors" | "ego";
  /** O-5 return path captured when entering a claim ego graph. */
  exploreEgoReturnPageId: string;
  exploreEgoReturnPageTitle: string;
  exploreEgoReturnTarget: "detail" | "explore" | "";
  /** Agent whose store the current focus breadcrumb belongs to. */
  exploreFocusAgent: string;
  exploreDepth: 1 | 2;
  exploreTimer?: ReturnType<typeof setTimeout>;
  exploreController?: { destroy: () => void };
  /** The Scribes card whose run history is shown, empty when none is selected. */
  selectedScribe: string;
  scribeSnapshots: ScribeSnapshot[];
  scribeDetection?: ScribeDetection;
  scribeRuns: ScribeRun[];
};

export type SagUiController = {
  s: SagViewState;
  base: BrowserFeatureClient<FullOutputContract>;
  feature: BrowserFeatureClient<FullOutputContract>;
  root: HTMLElement;
  content: HTMLElement;
  statusEl: HTMLElement;
  updatesBtn: HTMLButtonElement;
  flashNotice: (text: string, tone?: "ok" | "error") => void;
  clearNotice: () => void;
  live: (gen: number) => boolean;
  errorText: (err: unknown) => string;
  agentDisplayName: (agentId: string) => string;
  viewedAgent: () => string;
  currentLocation: () => SagLocation;
  viewKey: () => string;
  writeLocation: (replace?: boolean) => void;
  navigate: (tab: SagTab) => void;
  openRecord: (id: string) => void;
  openClaimEgo: (
    claimId: string,
    opts?: {
      title?: string;
      fromPageId?: string;
      fromPageTitle?: string;
      returnTarget?: "detail" | "explore";
    },
  ) => void;
  openLibraryFile: (fileId: string) => void;
  openSettings: (section: SagSettingsSection) => void;
  load: (background?: boolean) => Promise<boolean>;
  refresh: (replaceLocation?: boolean) => Promise<void>;
  announce: (text: string) => void;
};

/** Create initial mutable view state hydrated from `initialLocation`. */
export function createViewState(
  context: HostViewContextLike,
  loc: SagLocation,
): SagViewState {
  const agentId = loc.agent || context.agentId || "main";
  return {
    context,
    agentId,
    viewing: loc.agent,
    expectedVault: loc.vault,
    scopeChecked: false,
    scopeMismatch: false,
    actualVaultId: "",
    tab: loc.tab,
    selectedId: loc.record,
    selectedFileId: loc.file,
    settingsSection: loc.section,
    kind: loc.kind,
    type: loc.type,
    primitive: loc.primitive,
    query: loc.query,
    mode: loc.mode,
    scope: loc.scope,
    browseFilter: loc.filter,
    includeHistory: loc.history,
    originFilter: loc.origin,
    offset: loc.offset,
    browseBack: [...loc.back],
    since: loc.since,
    until: loc.until,
    timeField: loc.timeField,
    cursor: loc.cursor,
    generation: 1,
    displayGeneration: 0,
    loadingGeneration: 0,
    suggestGeneration: 0,
    disposed: false,
    viewReady: false,
    mountedScreen: "",
    displayView: "",
    displayScreen: "",
    routeKey: "",
    retainedViews: new Map(),
    pendingChangesCount: 0,
    matchRegex: false,
    matchIgnoreCase: true,
    matchWholeWord: false,
    libraryOriginFilter: "",
    libraryStatusFilter: "",
    exploreMinScore: null,
    exploreEffectiveMinScore: null,
    exploreListMode: false,
    exploreSelectedId: "",
    exploreFocusId: loc.ego,
    exploreFocusTitle: "",
    exploreFocusMode: loc.ego ? "ego" : "",
    exploreFocusAgent: "",
    exploreEgoReturnPageId: loc.fromPage,
    exploreEgoReturnPageTitle: "",
    exploreEgoReturnTarget: "",
    exploreDepth: 1,
    selectedScribe: "",
    scribeSnapshots: [],
    scribeRuns: [],
  };
}

function retainCurrentView(ui: SagUiController): void {
  const { s, content } = ui;
  if (!s.viewReady || !s.displayView || !content.children.length) {
    return;
  }
  s.retainedViews.delete(s.displayView);
  s.retainedViews.set(s.displayView, [...content.childNodes]);
  while (s.retainedViews.size > RETAINED_VIEWS) {
    const oldest = s.retainedViews.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    s.retainedViews.delete(oldest);
  }
}

/**
 * Prepare content area for async load, preserving up to 4 retained view DOM subtrees
 * and marking active rows `inert` / `aria-busy` until the latest response commits.
 */
export function prepareLoading(ui: SagUiController): void {
  const { s, content, announce } = ui;
  const screen = JSON.stringify([s.tab, s.selectedId]);
  const currentKey = ui.viewKey();

  if (s.mountedScreen !== screen || !content.children.length) {
    retainCurrentView(ui);
    s.viewReady = false;
    s.mountedScreen = screen;
    const retained = s.retainedViews.get(currentKey);
    s.retainedViews.delete(currentKey);
    if (retained) {
      content.replaceChildren(...retained);
    } else {
      const placeholder = el("div", undefined, "sag-loading-placeholder");
      placeholder.append(el("p", t("sag.common.loading"), "sag-muted"));
      content.replaceChildren(placeholder);
    }
  }

  let dataWrap = content.querySelector<HTMLElement>(":scope > .sag-view-data");
  if (!dataWrap) {
    dataWrap = el("div", undefined, "sag-view-data");
    dataWrap.append(...content.childNodes);
    const note = el("div", "", "sag-pane-status");
    note.setAttribute("role", "status");
    note.setAttribute("aria-live", "polite");
    content.append(note, dataWrap);
  }
  dataWrap.inert = true;
  dataWrap.setAttribute("aria-busy", "true");
  const statusNode = content.querySelector<HTMLElement>(".sag-pane-status");
  if (statusNode) {
    const hasPrevious = !dataWrap.querySelector(".sag-loading-placeholder");
    statusNode.textContent = hasPrevious
      ? `${t("sag.common.loading")} ${t("sag.page.showingPrevious")}`
      : t("sag.common.loading");
  }
  content.setAttribute("aria-busy", "true");
  announce(t("sag.common.loading"));
}

/** Commit staged DOM nodes into the active content boundary and clear busy markers. */
export function commitContent(ui: SagUiController, target: HTMLElement): void {
  const { content } = ui;
  const dataWrap = content.querySelector<HTMLElement>(":scope > .sag-view-data");
  if (dataWrap) {
    dataWrap.replaceChildren(...target.childNodes);
    dataWrap.inert = false;
    dataWrap.removeAttribute("aria-busy");
    content.querySelector(".sag-pane-status")?.replaceChildren();
  } else {
    content.replaceChildren(...target.childNodes);
  }
  content.removeAttribute("aria-busy");
}

/** Display a terminal error message with Retry control without losing safe layout structure. */
export function showLoadingFailure(
  ui: SagUiController,
  error: unknown,
  onRetry: () => void,
): void {
  const { content, errorText } = ui;
  content.removeAttribute("aria-busy");
  for (const node of content.querySelectorAll<HTMLElement>("[aria-busy]")) {
    node.removeAttribute("aria-busy");
  }
  const dataWrap = content.querySelector<HTMLElement>(":scope > .sag-view-data");
  if (dataWrap) {
    dataWrap.inert = false;
  }
  const statusNode = content.querySelector<HTMLElement>(".sag-pane-status");
  const target = statusNode ?? content;
  target.replaceChildren(
    el("p", errorText(error), "sag-error"),
    button(t("sag.common.retry"), onRetry, "sag-button sag-quiet"),
  );
}
