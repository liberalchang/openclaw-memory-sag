import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../../browser-contract.js";
import { FEATURE_BUDGET } from "../../feature-budget.js";
import {
  decodeExplorePayload,
  type DecodedExploreGraph,
} from "../../explore/codec.js";
import { resolveAdaptiveMinScore } from "../../explore/graph.js";
import { button, chip, el } from "../dom.js";
import {
  mountForceGraph,
  type ForceGraphController,
  type GraphEdge,
  type GraphNode,
  type GraphPoint,
  type GraphSharedTerm,
} from "../graph-render.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import type { SagUiController } from "../view-frame.js";

type ExploreResult = FeatureOutput<FullOutputContract, "explore">;
type ExploreEvidence = FeatureOutput<FullOutputContract, "explore_evidence">;
type ConnectionsResult = FeatureOutput<FullOutputContract, "connections">;
type EvidenceSnippet = ExploreEvidence["from"][number];
type DegradedReason = "graph_indexing" | "stale_cache" | "budget_capped";

type ExploreViewGraph = DecodedExploreGraph["graph"];

const GRAPH_LIMIT = FEATURE_BUDGET.maxExploreNodes;
const EXPAND_LIMIT = FEATURE_BUDGET.maxExploreExpandNodes;
const MIN_SCORE_DEBOUNCE_MS = 200;

function exploreRequest(s: SagUiController["s"]): Record<string, unknown> {
  if (s.exploreFocusMode === "ego" && s.exploreFocusId) {
    return {
      scope: s.scope,
      id: s.exploreFocusId,
      view: "ego",
      limit: FEATURE_BUDGET.maxExploreEgoNodes,
      format: "compact",
      ...(s.exploreEgoReturnPageId ? { fromPageId: s.exploreEgoReturnPageId } : {}),
    };
  }
  const base =
    s.exploreMinScore === null
      ? { scope: s.scope, format: "compact" as const }
      : { scope: s.scope, minScore: s.exploreMinScore, format: "compact" as const };
  if (!s.exploreFocusId) {
    return { ...base, limit: GRAPH_LIMIT };
  }
  if (s.exploreFocusMode === "neighbors" || s.exploreFocusId.startsWith("cluster:")) {
    return { ...base, id: s.exploreFocusId };
  }
  return { ...base, id: s.exploreFocusId, depth: s.exploreDepth, limit: EXPAND_LIMIT };
}

function normalizeExploreGraph(
  res: ExploreResult,
): { graph: ExploreViewGraph; nodes: GraphNode[]; edges: GraphEdge[] } {
  return decodeExplorePayload(res);
}

/**
 * O-10: map the server's flat `coords` back onto the decoded node order. Any
 * length mismatch or non-finite value returns null so the canvas recomputes.
 */
function cachedLayoutPositions(
  layout: ExploreViewGraph["layout"],
  nodes: readonly GraphNode[],
): { positions: Map<string, GraphPoint>; size: { width: number; height: number } } | null {
  if (!layout || layout.coords.length !== nodes.length * 2) {
    return null;
  }
  const positions = new Map<string, GraphPoint>();
  for (let index = 0; index < nodes.length; index += 1) {
    const x = layout.coords[index * 2];
    const y = layout.coords[index * 2 + 1];
    if (
      x === undefined ||
      y === undefined ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      return null;
    }
    positions.set(nodes[index]!.id, { x, y });
  }
  return { positions, size: { width: layout.width, height: layout.height } };
}

function sourceLabel(kind: "vault" | "library"): string {
  return kind === "vault" ? t("sag.explore.legendVault") : t("sag.explore.legendLibrary");
}

/** Translate the ontology record type, falling back to the raw type string. */
function pageTypeLabel(recordType: string | undefined): string {
  if (!recordType) return t("sag.explore.pageTypes.other");
  const key = `sag.explore.pageTypes.${recordType}`;
  const translated = t(key);
  return translated === key ? recordType : translated;
}

/** Translate an O-5 relation name, falling back to the raw relation string. */
function relationLabel(relation: string): string {
  const key = `sag.explore.relations.${relation}`;
  const translated = t(key);
  return translated === key ? relation : translated;
}

function sourceChipClass(kind: "vault" | "library"): string {
  return `sag-chip sag-source-${kind}`;
}

function tableCell(child: Node | string): HTMLTableCellElement {
  const cell = el("td");
  if (typeof child === "string") {
    cell.textContent = child;
  } else {
    cell.append(child);
  }
  return cell;
}

function tableHeader(labels: readonly string[]): HTMLTableSectionElement {
  const head = el("thead");
  const row = el("tr");
  for (const label of labels) {
    row.append(el("th", label));
  }
  head.append(row);
  return head;
}

function buildEvidenceColumn(titleText: string, snippets: readonly EvidenceSnippet[]): HTMLElement {
  const column = el("div", undefined, "sag-explore-evidence-col");
  column.append(el("h4", titleText, "sag-eyebrow"));
  if (snippets.length === 0) {
    column.append(el("p", t("sag.explore.noEvidence"), "sag-muted"));
    return column;
  }
  for (const snippet of snippets) {
    const card = el("div", undefined, "sag-explore-snippet");
    card.append(
      el(
        "code",
        `${snippet.path} (${t("sag.common.lines", {
          from: String(snippet.startLine),
          to: String(snippet.endLine),
        })})`,
        "sag-mono",
      ),
    );
    card.append(el("pre", snippet.text, "sag-code-preview"));
    column.append(card);
  }
  return column;
}

type SharedClaimItem = NonNullable<ExploreEvidence["sharedClaims"]>[number];

/** O-4 shared-assertion drawer: bounded claim cards with an open-record action. */
function buildSharedClaimsList(
  ui: SagUiController,
  claims: readonly SharedClaimItem[],
  total: number,
  egoFrom?: { pageId?: string; pageTitle?: string },
): HTMLElement {
  const list = el("div", undefined, "sag-explore-claims");
  list.append(
    el(
      "p",
      t("sag.explore.sharedClaimsSummary", {
        shown: String(claims.length),
        total: String(total),
      }),
      "sag-muted",
    ),
  );
  if (claims.length === 0) {
    list.append(el("p", t("sag.explore.noSharedClaims"), "sag-muted"));
    return list;
  }
  for (const claim of claims) {
    const card = el("div", undefined, "sag-explore-claim");
    card.append(el("h4", claim.title, "sag-explore-claim-title"));
    const meta = el("div", undefined, "sag-inline-facts");
    if (claim.claimKind) meta.append(chip(claim.claimKind));
    if (claim.assertionOrigin) meta.append(chip(claim.assertionOrigin));
    if (claim.updatedAt) meta.append(chip(claim.updatedAt, "sag-mono"));
    if (meta.childNodes.length > 0) card.append(meta);
    if (claim.excerpt) {
      card.append(el("p", claim.excerpt, "sag-muted"));
    }
    const open = button(
      t("sag.explore.openClaimRecord"),
      () => ui.openRecord(claim.id),
      "sag-button sag-quiet",
    );
    open.dataset.action = "explore-open-claim-record";
    open.dataset.claimId = claim.id;
    const egoBtn = button(
      t("sag.explore.openClaimEgo"),
      () =>
        ui.openClaimEgo(claim.id, {
          title: claim.title,
          ...(egoFrom?.pageId ? { fromPageId: egoFrom.pageId } : {}),
          ...(egoFrom?.pageTitle ? { fromPageTitle: egoFrom.pageTitle } : {}),
          returnTarget: "explore",
        }),
      "sag-button sag-quiet",
    );
    egoBtn.dataset.action = "explore-open-claim-ego";
    egoBtn.dataset.claimId = claim.id;
    const cardActions = el("div", undefined, "sag-actions");
    cardActions.append(open, egoBtn);
    card.append(cardActions);
    list.append(card);
  }
  return list;
}

/** O-9 on-demand terms chips; picking one re-requests that term's snippets. */
function buildEvidenceTermChips(
  terms: ReadonlyArray<{ term: string; score: number }>,
  onPick: (term: string) => void,
): HTMLElement | null {
  if (terms.length === 0) {
    return null;
  }
  const section = el("div", undefined, "sag-explore-evidence-terms");
  section.append(el("h4", t("sag.explore.sharedTerms"), "sag-eyebrow"));
  const row = el("div", undefined, "sag-inline-facts");
  for (const term of terms.slice(0, 16)) {
    const termBtn = button(term.term, () => onPick(term.term), "sag-chip");
    termBtn.dataset.action = "explore-evidence-term";
    termBtn.dataset.term = term.term;
    row.append(termBtn);
  }
  section.append(row);
  return section;
}

/** Render the Explore association graph, node detail panel, evidence drawer, and list view. */
export async function renderExploreView(
  ui: SagUiController,
  gen: number,
  target: HTMLElement,
): Promise<void> {
  const { s, feature, live, load } = ui;

  if (s.exploreTimer) {
    clearTimeout(s.exploreTimer);
    s.exploreTimer = undefined;
  }
  s.exploreController?.destroy();
  s.exploreController = undefined;

  const viewedAgent = ui.viewedAgent();
  if (s.exploreFocusAgent !== viewedAgent) {
    const agentChanged = s.exploreFocusAgent !== "";
    s.exploreFocusAgent = viewedAgent;
    if (agentChanged) {
      clearFocus();
      s.exploreDepth = 1;
    }
  }

  const res = await feature.invoke("explore", exploreRequest(s));
  if (!live(gen)) {
    return;
  }
  const { graph: graphRes, nodes, edges } = normalizeExploreGraph(res);
  const cachedLayout = cachedLayoutPositions(graphRes.layout, nodes);
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  if (s.exploreSelectedId && !nodeById.has(s.exploreSelectedId)) {
    s.exploreSelectedId = "";
  }
  const isClusterLayer = graphRes.level === "clusters";
  const isEgo = graphRes.level === "ego" || s.exploreFocusMode === "ego";
  if (isEgo) {
    if (!s.exploreEgoReturnPageId && graphRes.returnPageId) {
      s.exploreEgoReturnPageId = graphRes.returnPageId;
    }
    if (!s.exploreEgoReturnPageTitle && s.exploreEgoReturnPageId) {
      const returnNode = nodeById.get(s.exploreEgoReturnPageId);
      if (returnNode) {
        s.exploreEgoReturnPageTitle = returnNode.title;
      }
    }
  }

  const wrap = el("section", undefined, "sag-explore");
  wrap.append(el("h2", t("sag.explore.heading"), "sag-section-title sag-explore-heading"));

  if (isEgo) {
    const returnId = s.exploreEgoReturnPageId || graphRes.returnPageId || "";
    const returnTitle =
      s.exploreEgoReturnPageTitle ||
      (returnId ? nodeById.get(returnId)?.title ?? "" : "");
    const crumbs = el("nav", undefined, "sag-explore-breadcrumb");
    crumbs.setAttribute("aria-label", t("sag.explore.breadcrumbRoot"));
    if (returnId) {
      const backToPage = button(
        returnTitle
          ? t("sag.explore.backToPageWithTitle", { title: returnTitle })
          : t("sag.explore.backToPage"),
        () => {
          const target = s.exploreEgoReturnTarget || "detail";
          clearFocus();
          if (target === "explore") {
            s.exploreSelectedId = returnId;
            reloadNow();
          } else {
            ui.openRecord(returnId);
          }
        },
        "sag-button sag-quiet",
      );
      backToPage.dataset.action = "explore-ego-return-page";
      crumbs.append(backToPage);
    }
    const backGlobal = button(
      t("sag.explore.backToGlobalGraph"),
      () => {
        clearFocus();
        reloadNow();
      },
      "sag-button sag-quiet",
    );
    backGlobal.dataset.action = "explore-back-global";
    crumbs.append(
      backGlobal,
      el(
        "span",
        t("sag.explore.egoTitle", {
          nodes: String(nodes.length),
          limit: String(FEATURE_BUDGET.maxExploreEgoNodes),
        }),
        "sag-explore-breadcrumb-current",
      ),
    );
    wrap.append(crumbs);
  } else if (s.exploreFocusId) {
    const crumbs = el("nav", undefined, "sag-explore-breadcrumb");
    crumbs.setAttribute("aria-label", t("sag.explore.breadcrumbRoot"));
    const back = button(
      t("sag.explore.backToGlobal"),
      () => {
        clearFocus();
        reloadNow();
      },
      "sag-button sag-quiet",
    );
    back.dataset.action = "explore-back-global";
    crumbs.append(
      back,
      el("span", s.exploreFocusTitle || s.exploreFocusId, "sag-explore-breadcrumb-current"),
    );
    if (
      s.exploreFocusMode === "subgraph" &&
      !s.exploreFocusId.startsWith("cluster:")
    ) {
      const depthWrap = el("div", undefined, "sag-segmented sag-explore-depth");
      depthWrap.append(el("span", t("sag.explore.depthLabel"), "sag-eyebrow"));
      for (const depth of [1, 2] as const) {
        const depthBtn = button(
          t(`sag.explore.depth${depth}`),
          () => {
            if (s.exploreDepth === depth) return;
            s.exploreDepth = depth;
            reloadNow();
          },
          "sag-segment",
        );
        depthBtn.dataset.action = `explore-depth-${depth}`;
        depthBtn.setAttribute("aria-pressed", String(s.exploreDepth === depth));
        depthWrap.append(depthBtn);
      }
      crumbs.append(depthWrap);
    }
    wrap.append(crumbs);
  }

  function reloadNow(): void {
    if (s.exploreTimer) {
      clearTimeout(s.exploreTimer);
      s.exploreTimer = undefined;
    }
    void load();
  }

  function clearFocus(): void {
    s.exploreFocusId = "";
    s.exploreFocusTitle = "";
    s.exploreFocusMode = "";
    s.exploreSelectedId = "";
    s.exploreEgoReturnPageId = "";
    s.exploreEgoReturnPageTitle = "";
    s.exploreEgoReturnTarget = "";
  }

  function focusCluster(id: string, title: string): void {
    s.exploreFocusId = id;
    s.exploreFocusTitle = title;
    s.exploreFocusMode = "subgraph";
    s.exploreSelectedId = id;
    reloadNow();
  }

  function expandNode(id: string, title: string): void {
    s.exploreFocusId = id;
    s.exploreFocusTitle = title;
    s.exploreFocusMode = "subgraph";
    s.exploreSelectedId = id;
    reloadNow();
  }

  function focusNodeNeighbors(id: string, title: string): void {
    s.exploreFocusId = id;
    s.exploreFocusTitle = title;
    s.exploreFocusMode = "neighbors";
    s.exploreSelectedId = id;
    reloadNow();
  }

  const scopeGroup = el("div", undefined, "sag-explore-scope");
  scopeGroup.append(el("span", t("sag.explore.scopeLabel"), "sag-eyebrow"));
  const scopeSegmented = el("div", undefined, "sag-segmented");
  for (const scope of ["all", "vault", "library"] as const) {
    const scopeBtn = button(
      t(`sag.explore.scopes.${scope}`),
      () => {
        if (s.scope === scope) return;
        s.scope = scope;
        clearFocus();
        reloadNow();
      },
      "sag-segment",
    );
    scopeBtn.dataset.scope = scope;
    scopeBtn.setAttribute("aria-pressed", String(s.scope === scope));
    scopeSegmented.append(scopeBtn);
  }
  scopeGroup.append(scopeSegmented);

  const reportedMinScore = graphRes.effectiveMinScore;
  if (typeof reportedMinScore === "number") {
    s.exploreEffectiveMinScore = reportedMinScore;
  }
  const effectiveMinScore =
    reportedMinScore ??
    s.exploreEffectiveMinScore ??
    resolveAdaptiveMinScore(graphRes.totalRecords ?? nodes.length);
  const manualMinScore = s.exploreMinScore;
  const sliderScore = manualMinScore ?? effectiveMinScore;
  const scoreWrap = el("div", undefined, "sag-explore-score");
  scoreWrap.append(el("span", t("sag.explore.minScore"), "sag-eyebrow"));
  const slider = el("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = "1";
  slider.step = "0.01";
  slider.value = String(sliderScore);
  slider.dataset.action = "explore-min-score";
  slider.setAttribute("aria-label", t("sag.explore.minScore"));
  const scoreValue = el(
    "span",
    manualMinScore === null
      ? t("sag.explore.autoScore", { score: sliderScore.toFixed(2) })
      : sliderScore.toFixed(2),
    "sag-mono",
  );
  const resetAuto = button(
    t("sag.explore.resetAuto"),
    () => {
      s.exploreMinScore = null;
      reloadNow();
    },
    "sag-button sag-quiet",
  );
  resetAuto.dataset.action = "explore-min-score-reset";
  resetAuto.disabled = manualMinScore === null;
  slider.addEventListener("input", () => {
    const value = Math.max(0, Math.min(1, Number(slider.value) || 0));
    s.exploreMinScore = value;
    scoreValue.textContent = value.toFixed(2);
    resetAuto.disabled = false;
    if (s.exploreTimer) {
      clearTimeout(s.exploreTimer);
    }
    s.exploreTimer = setTimeout(() => {
      s.exploreTimer = undefined;
      void load();
    }, MIN_SCORE_DEBOUNCE_MS);
  });
  scoreWrap.append(slider, scoreValue, resetAuto);

  const refreshBtn = button("", () => reloadNow(), "sag-icon-button");
  refreshBtn.dataset.action = "explore-refresh";
  refreshBtn.setAttribute("aria-label", t("sag.explore.refresh"));
  refreshBtn.title = t("sag.explore.refresh");
  refreshBtn.append(icon("refresh", 16));

  const stats = el("div", undefined, "sag-inline-facts sag-explore-stats");
  stats.dataset.testid = "explore-stats";
  stats.append(
    chip(
      isClusterLayer
        ? t("sag.explore.statsClusters", {
            nodes: String(nodes.length),
            totalRecords: String(graphRes.totalRecords ?? 0),
            edges: String(edges.length),
          })
        : t("sag.explore.stats", {
            nodes: String(nodes.length),
            edges: String(edges.length),
          }),
    ),
    chip(t("sag.explore.legendVault"), sourceChipClass("vault")),
    chip(t("sag.explore.legendLibrary"), sourceChipClass("library")),
  );

  let degradedBanner: HTMLElement | null = null;
  if (graphRes.degraded === true) {
    const reason: DegradedReason = graphRes.degradedReason ?? "stale_cache";
    degradedBanner = el("div", undefined, "sag-explore-degraded");
    degradedBanner.dataset.testid = "explore-degraded";
    degradedBanner.dataset.reason = reason;
    degradedBanner.setAttribute("role", "status");
    degradedBanner.append(
      el("strong", t("sag.explore.degradedTitle")),
      el("p", t(`sag.explore.degradedReasons.${reason}`), "sag-muted"),
    );
    const degradedRefresh = button(
      t("sag.explore.degradedRefresh"),
      () => reloadNow(),
      "sag-button sag-quiet",
    );
    degradedRefresh.dataset.action = "explore-degraded-refresh";
    degradedBanner.append(degradedRefresh);
  }

  const excludedClaimCount = graphRes.excludedClaimCount ?? 0;
  if (nodes.length === 0) {
    const toolbar = el("div", undefined, "sag-explore-toolbar");
    toolbar.append(scopeGroup, scoreWrap, refreshBtn);
    const empty = el("div", undefined, "sag-empty sag-explore-empty");
    empty.append(
      el("h3", t("sag.explore.emptyTitle")),
      el("p", t("sag.explore.emptyBody")),
    );
    if (excludedClaimCount > 0) {
      empty.append(
        el(
          "p",
          t("sag.explore.excludedClaimsEmpty", {
            count: String(excludedClaimCount),
          }),
          "sag-muted",
        ),
      );
    }
    wrap.append(toolbar, stats, ...(degradedBanner ? [degradedBanner] : []), empty);
    target.replaceChildren(wrap);
    return;
  }

  const modeGroup = el("div", undefined, "sag-segmented");
  const graphBtn = button(t("sag.explore.graphView"), () => setListMode(false), "sag-segment");
  graphBtn.dataset.action = "explore-mode-graph";
  const listBtn = button(t("sag.explore.listView"), () => setListMode(true), "sag-segment");
  listBtn.dataset.action = "explore-mode-list";
  modeGroup.append(graphBtn, listBtn);

  const toolbarActions = el("div", undefined, "sag-explore-actions");
  toolbarActions.append(modeGroup, refreshBtn);

  const toolbar = el("div", undefined, "sag-explore-toolbar");
  toolbar.append(scopeGroup, scoreWrap, toolbarActions);
  wrap.append(toolbar, stats, ...(degradedBanner ? [degradedBanner] : []));
  if (graphRes.graphModel === "page" && excludedClaimCount > 0) {
    wrap.append(
      el(
        "p",
        t("sag.explore.excludedClaimsHint", {
          pages: String(graphRes.totalRecords ?? nodes.length),
          claims: String(excludedClaimCount),
        }),
        "sag-muted sag-explore-claims-hint",
      ),
    );
  }

  const layout = el("div", undefined, "sag-explore-layout");
  const stage = el("div", undefined, "sag-explore-stage");
  const graphPane = el("div", undefined, "sag-explore-graph-pane");
  const canvas = el("canvas", undefined, "sag-explore-canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("tabindex", "0");
  canvas.setAttribute(
    "aria-label",
    t("sag.explore.graphLabel", {
      nodes: String(nodes.length),
      edges: String(edges.length),
    }),
  );
  graphPane.append(canvas);

  const listPane = el("div", undefined, "sag-explore-list-pane");
  listPane.hidden = true;

  const detail = el("aside", undefined, "sag-explore-detail");
  detail.setAttribute("aria-label", t("sag.explore.detailHeading"));
  detail.tabIndex = -1;

  const drawer = el("section", undefined, "sag-explore-drawer");
  drawer.hidden = true;
  drawer.setAttribute("role", "region");
  drawer.setAttribute("aria-label", t("sag.explore.evidenceHeading", { term: "" }));
  drawer.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeEvidence();
    }
  });

  stage.append(graphPane, listPane);
  layout.append(stage, detail);
  wrap.append(layout, drawer);

  let controller: ForceGraphController | null = null;
  let evidenceToken = 0;
  let evidenceTrigger: HTMLElement | null = null;

  function neighborsFor(id: string): Array<{
    node: GraphNode;
    score: number;
    terms: GraphSharedTerm[];
  }> {
    const best = new Map<string, { node: GraphNode; score: number; terms: GraphSharedTerm[] }>();
    for (const edge of edges) {
      if (edge.from !== id && edge.to !== id) {
        continue;
      }
      const otherId = edge.from === id ? edge.to : edge.from;
      const other = nodeById.get(otherId);
      if (!other) {
        continue;
      }
      const existing = best.get(otherId);
      if (!existing || edge.score > existing.score) {
        best.set(otherId, { node: other, score: edge.score, terms: edge.terms });
      }
    }
    return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 5);
  }

  function sharedTermsFor(id: string): GraphSharedTerm[] {
    const terms = new Map<string, number>();
    for (const edge of edges) {
      if (edge.from !== id && edge.to !== id) {
        continue;
      }
      for (const term of edge.terms) {
        terms.set(term.term, Math.max(terms.get(term.term) ?? 0, term.score));
      }
    }
    return [...terms.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([term, score]) => ({ term, score }));
  }

  function closeEvidence(): void {
    evidenceToken += 1;
    drawer.hidden = true;
    const restore =
      evidenceTrigger && evidenceTrigger.isConnected ? evidenceTrigger : detail;
    evidenceTrigger = null;
    restore.focus();
  }

  async function openEvidence(fromId: string, toId: string, term?: string): Promise<void> {
    const token = ++evidenceToken;
    const fromNode = nodeById.get(fromId);
    const toNode = nodeById.get(toId);
    if (drawer.hidden && document.activeElement instanceof HTMLElement) {
      evidenceTrigger = document.activeElement;
    }
    drawer.hidden = false;
    drawer.setAttribute("aria-label", t("sag.explore.evidenceHeading", { term: term ?? "" }));
    drawer.replaceChildren();

    const header = el("div", undefined, "sag-explore-drawer-header");
    const heading = el(
      "h3",
      t("sag.explore.evidenceHeading", { term: term ?? "" }),
      "sag-explore-evidence-title",
    );
    const closeBtn = button("×", closeEvidence, "sag-icon-button sag-explore-drawer-close");
    closeBtn.dataset.action = "explore-evidence-close";
    closeBtn.setAttribute("aria-label", t("sag.explore.closeEvidence"));
    header.append(heading, closeBtn);

    const body = el("div", undefined, "sag-explore-evidence-body");
    body.append(el("p", t("sag.explore.evidenceLoading"), "sag-muted"));
    drawer.append(header, body);
    closeBtn.focus();

    try {
      const evidence = await feature.invoke("explore_evidence", {
        fromId,
        toId,
        ...(term ? { term } : {}),
        limit: 5,
      });
      if (s.disposed || token !== evidenceToken) {
        return;
      }
      if (evidence.edgeKind === "shared_claims") {
        const total =
          evidence.totalSharedClaims ?? (evidence.sharedClaims?.length ?? 0);
        heading.textContent = t("sag.explore.sharedClaimsHeading", {
          count: String(total),
        });
        drawer.setAttribute("aria-label", heading.textContent);
        const sections: HTMLElement[] = [
          buildSharedClaimsList(ui, evidence.sharedClaims ?? [], total, {
            pageId: fromId,
            pageTitle: fromNode?.title,
          }),
        ];
        const sharedTermChips = buildEvidenceTermChips(
          evidence.terms ?? [],
          (picked) => void openEvidence(fromId, toId, picked),
        );
        if (sharedTermChips) {
          sections.push(sharedTermChips);
        }
        if (evidence.term && evidence.from.length + evidence.to.length > 0) {
          sections.push(
            el(
              "p",
              t("sag.explore.evidenceHeading", { term: evidence.term }),
              "sag-eyebrow",
            ),
          );
          const columns = el("div", undefined, "sag-explore-evidence-cols");
          columns.append(
            buildEvidenceColumn(
              t("sag.explore.evidenceFrom", { title: fromNode?.title ?? fromId }),
              evidence.from,
            ),
            buildEvidenceColumn(
              t("sag.explore.evidenceTo", { title: toNode?.title ?? toId }),
              evidence.to,
            ),
          );
          sections.push(columns);
        }
        body.replaceChildren(...sections);
        return;
      }
      heading.textContent = t("sag.explore.evidenceHeading", { term: evidence.term });
      drawer.setAttribute(
        "aria-label",
        t("sag.explore.evidenceHeading", { term: evidence.term }),
      );
      const sections: HTMLElement[] = [];
      const termChips = buildEvidenceTermChips(
        evidence.terms ?? [],
        (picked) => void openEvidence(fromId, toId, picked),
      );
      if (termChips) {
        sections.push(termChips);
      }
      const hasSnippets = evidence.from.length + evidence.to.length > 0;
      if (hasSnippets) {
        const columns = el("div", undefined, "sag-explore-evidence-cols");
        columns.append(
          buildEvidenceColumn(
            t("sag.explore.evidenceFrom", { title: fromNode?.title ?? fromId }),
            evidence.from,
          ),
          buildEvidenceColumn(
            t("sag.explore.evidenceTo", { title: toNode?.title ?? toId }),
            evidence.to,
          ),
        );
        sections.push(columns);
      }
      if (sections.length === 0) {
        body.replaceChildren(el("p", t("sag.explore.noEvidence"), "sag-muted"));
        return;
      }
      body.replaceChildren(...sections);
    } catch (err) {
      if (s.disposed || token !== evidenceToken) {
        return;
      }
      const retry = button(
        t("sag.common.retry"),
        () => void openEvidence(fromId, toId, term),
        "sag-button sag-quiet",
      );
      body.replaceChildren(el("p", ui.errorText(err), "sag-error"), retry);
    }
  }

  function selectNode(id: string | null): void {
    s.exploreSelectedId = id ?? "";
    controller?.update({ selectedId: id });
    renderDetail();
    ui.announce(
      id
        ? t("sag.explore.nodeSelected", { title: nodeById.get(id)?.title ?? id })
        : t("sag.explore.selectionCleared"),
    );
  }

  function renderDetail(): void {
    detail.replaceChildren();
    detail.append(el("h2", t("sag.explore.detailHeading"), "sag-eyebrow"));
    const selected = s.exploreSelectedId ? nodeById.get(s.exploreSelectedId) : undefined;
    if (!selected) {
      detail.append(el("p", t("sag.explore.noSelection"), "sag-muted"));
      return;
    }

    detail.append(el("h3", selected.title, "sag-explore-detail-title"));
    const meta = el("div", undefined, "sag-inline-facts");
    meta.append(
      chip(sourceLabel(selected.sourceKind), sourceChipClass(selected.sourceKind)),
      chip(t("sag.explore.degree", { degree: String(selected.degree) })),
    );
    if (selected.nodeKind === "cluster") {
      meta.append(
        chip(t("sag.explore.memberCount", { count: String(selected.memberCount ?? 0) })),
      );
    }
    if (selected.recordKind === "page") {
      meta.append(chip(pageTypeLabel(selected.recordType)));
      meta.append(
        chip(
          t("sag.explore.claimCountChip", {
            count: String(selected.claimCount ?? 0),
          }),
        ),
      );
    }
    if (selected.recordKind === "claim") {
      meta.append(chip(t("sag.explore.claimNodeLabel")));
      if (selected.recordType) {
        meta.append(chip(selected.recordType));
      }
    }
    detail.append(meta);

    if (selected.recordKind === "page" && selected.sourceKind === "vault") {
      const claimAction = el("div", undefined, "sag-actions");
      const claimsBtn = button(
        t("sag.explore.pageClaimsAction", { count: String(selected.claimCount ?? 0) }),
        () => void openPageClaims(selected.id, selected.title),
        "sag-button sag-quiet",
      );
      claimsBtn.dataset.action = "explore-page-claims";
      claimsBtn.dataset.pageId = selected.id;
      claimAction.append(claimsBtn);
      detail.append(claimAction);
    }

    if (selected.nodeKind === "cluster") {
      const clusterAction = el("div", undefined, "sag-actions");
      const expandBtn = button(
        t("sag.explore.expandCluster"),
        () => focusCluster(selected.id, selected.title),
        "sag-button",
      );
      expandBtn.dataset.action = "explore-cluster-expand";
      clusterAction.append(expandBtn);
      detail.append(clusterAction);

      const topTerms = selected.topTerms ?? [];
      detail.append(el("h4", t("sag.explore.sharedTerms"), "sag-eyebrow"));
      if (topTerms.length === 0) {
        detail.append(el("p", t("sag.explore.noSharedTerms"), "sag-muted"));
      } else {
        const termRow = el("div", undefined, "sag-inline-facts");
        for (const term of topTerms.slice(0, 8)) {
          termRow.append(chip(term));
        }
        detail.append(termRow);
      }

      detail.append(el("h4", t("sag.explore.topNeighbors"), "sag-eyebrow"));
      const clusterNeighbors = neighborsFor(selected.id);
      if (clusterNeighbors.length === 0) {
        detail.append(el("p", t("sag.explore.noNeighbors"), "sag-muted"));
        return;
      }
      const clusterList = el("div", undefined, "sag-explore-neighbors");
      for (const neighbor of clusterNeighbors) {
        const neighborBtn = button(
          "",
          () => selectNode(neighbor.node.id),
          "sag-explore-neighbor",
        );
        neighborBtn.dataset.neighborId = neighbor.node.id;
        const line = el("div", undefined, "sag-item-header");
        line.append(
          el("strong", neighbor.node.title),
          chip(neighbor.score.toFixed(2)),
        );
        neighborBtn.append(line);
        clusterList.append(neighborBtn);
      }
      detail.append(clusterList);
      return;
    }

    const neighbors = neighborsFor(selected.id);
    const actionRow = el("div", undefined, "sag-actions");
    const locateBtn = button(
      t("sag.explore.locateInGraph"),
      () => {
        setListMode(false);
        controller?.locate(selected.id);
      },
      "sag-button sag-quiet",
    );
    locateBtn.dataset.action = "explore-locate";
    const expandNeighborhoodBtn = button(
      t("sag.explore.expandNeighborhood"),
      () => expandNode(selected.id, selected.title),
      "sag-button sag-quiet",
    );
    expandNeighborhoodBtn.dataset.action = "explore-expand-node";
    const evidenceBtn = button(
      t("sag.explore.viewEvidence"),
      () => {
        const top = neighbors[0];
        if (top) {
          void openEvidence(selected.id, top.node.id, top.terms[0]?.term);
        }
      },
      "sag-button sag-quiet",
    );
    evidenceBtn.dataset.action = "explore-detail-evidence";
    evidenceBtn.disabled = neighbors.length === 0;
    const focusBtn = button(
      t("sag.explore.focusTopNeighbors"),
      () => focusNodeNeighbors(selected.id, selected.title),
      "sag-button sag-quiet",
    );
    focusBtn.dataset.action = "explore-node-focus";
    if (selected.recordKind === "page") {
      const openPageBtn = button(
        t("sag.explore.openPage"),
        () => ui.openRecord(selected.id),
        "sag-button",
      );
      openPageBtn.dataset.action = "explore-open-record";
      actionRow.append(openPageBtn);
    }
    actionRow.append(locateBtn, expandNeighborhoodBtn, evidenceBtn, focusBtn);
    detail.append(actionRow);

    detail.append(el("h4", t("sag.explore.sharedTerms"), "sag-eyebrow"));
    const shared = sharedTermsFor(selected.id);
    if (shared.length === 0) {
      detail.append(el("p", t("sag.explore.noSharedTerms"), "sag-muted"));
    } else {
      const termRow = el("div", undefined, "sag-inline-facts");
      for (const term of shared) {
        termRow.append(
          chip(
            t("sag.explore.termScore", {
              term: term.term,
              score: term.score.toFixed(2),
            }),
          ),
        );
      }
      detail.append(termRow);
    }

    detail.append(el("h4", t("sag.explore.topNeighbors"), "sag-eyebrow"));
    if (neighbors.length === 0) {
      detail.append(el("p", t("sag.explore.noNeighbors"), "sag-muted"));
      return;
    }
    const neighborList = el("div", undefined, "sag-explore-neighbors");
    for (const neighbor of neighbors) {
      const neighborBtn = button("", () => selectNode(neighbor.node.id), "sag-explore-neighbor");
      neighborBtn.dataset.neighborId = neighbor.node.id;
      const line = el("div", undefined, "sag-item-header");
      line.append(
        el("strong", neighbor.node.title),
        chip(sourceLabel(neighbor.node.sourceKind), sourceChipClass(neighbor.node.sourceKind)),
        chip(neighbor.score.toFixed(2)),
      );
      neighborBtn.append(line);
      if (neighbor.terms.length > 0) {
        const termRow = el("div", undefined, "sag-inline-facts");
        for (const term of neighbor.terms.slice(0, 4)) {
          termRow.append(chip(term.term));
        }
        neighborBtn.append(termRow);
      }
      neighborList.append(neighborBtn);
    }
    detail.append(neighborList);
  }

  /**
   * O-4 follow-up: page nodes have no page-level edges when their claims are not
   * shared with another page, so "degree 0" left no way to reach the page's own
   * assertions. This drawer lists the page's claims (bounded, paged) and routes
   * each one into the existing claim ego graph.
   */
  async function openPageClaims(pageId: string, pageTitle: string): Promise<void> {
    const token = ++evidenceToken;
    if (drawer.hidden && document.activeElement instanceof HTMLElement) {
      evidenceTrigger = document.activeElement;
    }
    drawer.hidden = false;
    const headingText = t("sag.explore.pageClaimsHeading");
    drawer.setAttribute("aria-label", `${headingText} · ${pageTitle}`);
    drawer.replaceChildren();

    const header = el("div", undefined, "sag-explore-drawer-header");
    const heading = el("h3", `${headingText} · ${pageTitle}`, "sag-explore-evidence-title");
    const closeBtn = button("×", closeEvidence, "sag-icon-button sag-explore-drawer-close");
    closeBtn.dataset.action = "explore-evidence-close";
    closeBtn.setAttribute("aria-label", t("sag.explore.closeEvidence"));
    header.append(heading, closeBtn);

    const body = el("div", undefined, "sag-explore-evidence-body");
    body.append(el("p", t("sag.explore.pageClaimsLoading"), "sag-muted"));
    drawer.append(header, body);
    closeBtn.focus();

    const pageSize = 20;
    const loaded: ConnectionsResult["connections"] = [];
    let total = 0;

    const render = (nextOffset: number | null): void => {
      body.replaceChildren(
        buildSharedClaimsList(
          ui,
          loaded.map((claim) => ({
            id: claim.id,
            title: claim.title,
            claimKind: claim.type,
          })),
          total,
          { pageId, pageTitle },
        ),
      );
      if (nextOffset !== null) {
        const remaining = Math.max(0, total - loaded.length);
        const more = button(
          t("sag.explore.loadMoreClaims", { remaining: String(remaining) }),
          () => void load(nextOffset),
          "sag-button sag-quiet",
        );
        more.dataset.action = "explore-page-claims-more";
        body.append(more);
      }
    };

    const load = async (offset: number): Promise<void> => {
      const res = await feature.invoke("connections", {
        id: pageId,
        direction: "claims",
        limit: pageSize,
        ...(offset > 0 ? { offset } : {}),
      });
      if (s.disposed || token !== evidenceToken) {
        return;
      }
      loaded.push(...res.connections);
      total = res.total;
      render(res.nextOffset);
    };

    try {
      await load(0);
    } catch (err) {
      if (s.disposed || token !== evidenceToken) {
        return;
      }
      body.replaceChildren(el("p", ui.errorText(err), "sag-error"));
    }
  }

  function bindKeyboardActivation(btn: HTMLButtonElement, action: () => void): void {
    btn.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        action();
      }
    });
  }

  function buildList(container: HTMLElement): void {
    container.append(el("h3", t("sag.explore.nodesHeading"), "sag-eyebrow"));
    const nodeTable = el("table", undefined, "sag-explore-table");
    nodeTable.append(
      tableHeader([
        t("sag.explore.columns.title"),
        t("sag.explore.columns.type"),
        t("sag.explore.columns.degree"),
      ]),
    );
    const nodeBody = el("tbody");
    for (const node of nodes) {
      const row = el("tr");
      const isCluster = node.nodeKind === "cluster";
      const activate = () => selectNode(node.id);
      const selectBtn = button(node.title, activate, "sag-link-button");
      selectBtn.dataset.nodeId = node.id;
      bindKeyboardActivation(selectBtn, activate);
      const degreeCell = el("td");
      if (isCluster) {
        degreeCell.append(
          chip(t("sag.explore.memberCount", { count: String(node.memberCount ?? 0) })),
        );
      } else {
        degreeCell.textContent = String(node.degree);
      }
      row.append(
        tableCell(selectBtn),
        tableCell(chip(sourceLabel(node.sourceKind), sourceChipClass(node.sourceKind))),
        degreeCell,
      );
      nodeBody.append(row);
    }
    nodeTable.append(nodeBody);
    container.append(nodeTable);

    container.append(el("h3", t("sag.explore.edgesHeading"), "sag-eyebrow"));
    if (edges.length === 0) {
      container.append(el("p", t("sag.explore.noNeighbors"), "sag-muted"));
      return;
    }
    const edgeTable = el("table", undefined, "sag-explore-table");
    edgeTable.append(
      tableHeader([
        t("sag.explore.columns.from"),
        t("sag.explore.columns.to"),
        t("sag.explore.columns.score"),
        t("sag.explore.columns.terms"),
        "",
      ]),
    );
    const edgeBody = el("tbody");
    for (const edge of edges) {
      const row = el("tr");
      const termsCell = el("td");
      for (const term of edge.terms.slice(0, 4)) {
        termsCell.append(chip(term.term));
      }
      if (edge.edgeKind === "shared_claims" && edge.terms.length === 0) {
        termsCell.append(
          chip(
            t("sag.explore.claimCountChip", {
              count: String(edge.weight ?? 1),
            }),
          ),
        );
      }
      if (edge.relation) {
        termsCell.append(chip(relationLabel(edge.relation)));
      }
      const fromNode = nodeById.get(edge.from);
      const toNode = nodeById.get(edge.to);
      const clusterNode =
        fromNode?.nodeKind === "cluster"
          ? fromNode
          : toNode?.nodeKind === "cluster"
            ? toNode
            : undefined;
      let actionBtn: HTMLButtonElement;
      if (clusterNode) {
        const activate = () => focusCluster(clusterNode.id, clusterNode.title);
        actionBtn = button(t("sag.explore.expandCluster"), activate, "sag-button sag-quiet");
        actionBtn.dataset.action = "explore-cluster-expand";
        actionBtn.dataset.clusterId = clusterNode.id;
        bindKeyboardActivation(actionBtn, activate);
      } else {
        const egoEdge =
          edge.edgeKind === "claim_entity" ||
          edge.edgeKind === "claim_relation" ||
          edge.edgeKind === "shared_pages";
        if (egoEdge) {
          const otherId = edge.from === s.exploreFocusId ? edge.to : edge.from;
          const activate = () => selectNode(otherId);
          actionBtn = button(t("sag.explore.selectNode"), activate, "sag-button sag-quiet");
          actionBtn.dataset.action = "explore-select-node";
          actionBtn.dataset.targetId = otherId;
          bindKeyboardActivation(actionBtn, activate);
        } else {
          const sharedEdge = edge.edgeKind === "shared_claims";
          const activate = () =>
            void openEvidence(
              edge.from,
              edge.to,
              sharedEdge ? undefined : edge.terms[0]?.term,
            );
          actionBtn = button(
            sharedEdge
              ? t("sag.explore.viewSharedClaims")
              : t("sag.explore.viewEvidence"),
            activate,
            "sag-button sag-quiet",
          );
          actionBtn.dataset.action = "explore-edge-evidence";
          actionBtn.dataset.edgeFrom = edge.from;
          actionBtn.dataset.edgeTo = edge.to;
          if (!sharedEdge && edge.terms[0]) {
            actionBtn.dataset.edgeTerm = edge.terms[0].term;
          }
          bindKeyboardActivation(actionBtn, activate);
        }
      }
      row.append(
        tableCell(fromNode?.title ?? edge.from),
        tableCell(toNode?.title ?? edge.to),
        tableCell(edge.score.toFixed(2)),
        termsCell,
        tableCell(actionBtn),
      );
      edgeBody.append(row);
    }
    edgeTable.append(edgeBody);
    container.append(edgeTable);
  }

  function setListMode(on: boolean): void {
    s.exploreListMode = on;
    graphPane.hidden = on;
    listPane.hidden = !on;
    graphBtn.setAttribute("aria-pressed", String(!on));
    listBtn.setAttribute("aria-pressed", String(on));
    if (!on) {
      controller?.resize();
      if (s.exploreSelectedId) {
        controller?.locate(s.exploreSelectedId);
      }
    } else if (s.exploreSelectedId) {
      const target = s.exploreSelectedId;
      const nodeBtn = [
        ...listPane.querySelectorAll<HTMLElement>("[data-node-id]"),
      ].find((candidate) => candidate.dataset.nodeId === target);
      nodeBtn?.focus();
    }
  }

  buildList(listPane);
  graphPane.hidden = s.exploreListMode;
  listPane.hidden = !s.exploreListMode;
  graphBtn.setAttribute("aria-pressed", String(!s.exploreListMode));
  listBtn.setAttribute("aria-pressed", String(s.exploreListMode));
  renderDetail();

  target.replaceChildren(wrap);

  controller = mountForceGraph(canvas, {
    nodes,
    edges,
    selectedId: s.exploreSelectedId || null,
    ariaLabel: canvas.getAttribute("aria-label") ?? "",
    kindLabel: (kind) => sourceLabel(kind),
    describeNode: (node) => {
      if (node.recordKind === "page") {
        return t("sag.explore.pageMeta", {
          type: pageTypeLabel(node.recordType),
          claims: String(node.claimCount ?? 0),
        });
      }
      if (node.recordKind === "claim") {
        return t("sag.explore.claimNodeLabel");
      }
      return null;
    },
    focusId: isEgo ? s.exploreFocusId : null,
    ...(cachedLayout
      ? {
          initialPositions: cachedLayout.positions,
          layoutSize: cachedLayout.size,
          ...(graphRes.layout ? { layoutVersion: graphRes.layout.version } : {}),
        }
      : {}),
    onSelectNode: (id) => selectNode(id),
    onSelectEdge: (edge) => {
      const fromNode = nodeById.get(edge.from);
      const toNode = nodeById.get(edge.to);
      if (fromNode?.nodeKind === "cluster" || toNode?.nodeKind === "cluster") {
        const cluster = fromNode?.nodeKind === "cluster" ? fromNode : toNode!;
        selectNode(cluster.id);
        ui.announce(t("sag.explore.clusterEdgeHint"));
        return;
      }
      if (
        edge.edgeKind === "claim_entity" ||
        edge.edgeKind === "claim_relation" ||
        edge.edgeKind === "shared_pages"
      ) {
        const otherId = edge.from === s.exploreFocusId ? edge.to : edge.from;
        selectNode(otherId);
        return;
      }
      void openEvidence(
        edge.from,
        edge.to,
        edge.edgeKind === "shared_claims" ? undefined : edge.terms[0]?.term,
      );
    },
    onActivateNode: (id) => {
      const node = nodeById.get(id);
      if (!node) return;
      if (node.nodeKind === "cluster") {
        focusCluster(node.id, node.title);
      } else {
        expandNode(node.id, node.title);
      }
    },
  });
  s.exploreController = controller;
}
