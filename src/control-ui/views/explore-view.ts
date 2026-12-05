import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../../browser-contract.js";
import { FEATURE_BUDGET } from "../../feature-budget.js";
import { button, chip, el } from "../dom.js";
import {
  mountForceGraph,
  type ForceGraphController,
  type GraphEdge,
  type GraphNode,
  type GraphSharedTerm,
} from "../graph-render.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import type { SagUiController } from "../view-frame.js";

type ExploreResult = FeatureOutput<FullOutputContract, "explore">;
type ExploreGraph = Extract<ExploreResult, { nodes: unknown[] }>;
type ExploreEvidence = FeatureOutput<FullOutputContract, "explore_evidence">;
type EvidenceSnippet = ExploreEvidence["from"][number];

const GRAPH_LIMIT = Math.min(100, FEATURE_BUDGET.maxExploreNodes);
const MIN_SCORE_DEBOUNCE_MS = 200;

function sourceLabel(kind: "vault" | "library"): string {
  return kind === "vault" ? t("sag.explore.legendVault") : t("sag.explore.legendLibrary");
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

  const res = await feature.invoke("explore", {
    scope: s.scope,
    minScore: s.exploreMinScore,
    limit: GRAPH_LIMIT,
  });
  if (!live(gen)) {
    return;
  }
  if (!("nodes" in res)) {
    return;
  }
  const graphRes: ExploreGraph = res;

  const nodes = graphRes.nodes as GraphNode[];
  const edges = graphRes.edges as GraphEdge[];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  if (s.exploreSelectedId && !nodeById.has(s.exploreSelectedId)) {
    s.exploreSelectedId = "";
  }

  const wrap = el("section", undefined, "sag-explore");
  wrap.append(el("h2", t("sag.explore.heading"), "sag-section-title sag-explore-heading"));

  function reloadNow(): void {
    if (s.exploreTimer) {
      clearTimeout(s.exploreTimer);
      s.exploreTimer = undefined;
    }
    void load();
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
        s.exploreSelectedId = "";
        reloadNow();
      },
      "sag-segment",
    );
    scopeBtn.dataset.scope = scope;
    scopeBtn.setAttribute("aria-pressed", String(s.scope === scope));
    scopeSegmented.append(scopeBtn);
  }
  scopeGroup.append(scopeSegmented);

  const scoreWrap = el("label", undefined, "sag-explore-score");
  scoreWrap.append(el("span", t("sag.explore.minScore"), "sag-eyebrow"));
  const slider = el("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = "1";
  slider.step = "0.01";
  slider.value = String(s.exploreMinScore);
  slider.dataset.action = "explore-min-score";
  slider.setAttribute("aria-label", t("sag.explore.minScore"));
  const scoreValue = el("span", s.exploreMinScore.toFixed(2), "sag-mono");
  slider.addEventListener("input", () => {
    const value = Math.max(0, Math.min(1, Number(slider.value) || 0));
    s.exploreMinScore = value;
    scoreValue.textContent = value.toFixed(2);
    if (s.exploreTimer) {
      clearTimeout(s.exploreTimer);
    }
    s.exploreTimer = setTimeout(() => {
      s.exploreTimer = undefined;
      void load();
    }, MIN_SCORE_DEBOUNCE_MS);
  });
  scoreWrap.append(slider, scoreValue);

  const refreshBtn = button("", () => reloadNow(), "sag-icon-button");
  refreshBtn.dataset.action = "explore-refresh";
  refreshBtn.setAttribute("aria-label", t("sag.explore.refresh"));
  refreshBtn.title = t("sag.explore.refresh");
  refreshBtn.append(icon("refresh", 16));

  const stats = el("div", undefined, "sag-inline-facts sag-explore-stats");
  stats.dataset.testid = "explore-stats";
  stats.append(
    chip(
      t("sag.explore.stats", {
        nodes: String(nodes.length),
        edges: String(edges.length),
      }),
    ),
    chip(t("sag.explore.legendVault"), sourceChipClass("vault")),
    chip(t("sag.explore.legendLibrary"), sourceChipClass("library")),
  );

  if (nodes.length === 0) {
    const toolbar = el("div", undefined, "sag-explore-toolbar");
    toolbar.append(scopeGroup, scoreWrap, refreshBtn);
    const empty = el("div", undefined, "sag-empty sag-explore-empty");
    empty.append(
      el("h3", t("sag.explore.emptyTitle")),
      el("p", t("sag.explore.emptyBody")),
    );
    wrap.append(toolbar, stats, empty);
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
  wrap.append(toolbar, stats);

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
      heading.textContent = t("sag.explore.evidenceHeading", { term: evidence.term });
      drawer.setAttribute(
        "aria-label",
        t("sag.explore.evidenceHeading", { term: evidence.term }),
      );
      const hasSnippets = evidence.from.length + evidence.to.length > 0;
      if (!hasSnippets) {
        body.replaceChildren(el("p", t("sag.explore.noEvidence"), "sag-muted"));
        return;
      }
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
      body.replaceChildren(columns);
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
    detail.append(meta);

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
    actionRow.append(locateBtn, evidenceBtn);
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
      const selectBtn = button(node.title, () => selectNode(node.id), "sag-link-button");
      selectBtn.dataset.nodeId = node.id;
      bindKeyboardActivation(selectBtn, () => selectNode(node.id));
      row.append(
        tableCell(selectBtn),
        tableCell(chip(sourceLabel(node.sourceKind), sourceChipClass(node.sourceKind))),
        tableCell(String(node.degree)),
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
      const evidenceBtn = button(
        t("sag.explore.viewEvidence"),
        () => void openEvidence(edge.from, edge.to, edge.terms[0]?.term),
        "sag-button sag-quiet",
      );
      evidenceBtn.dataset.action = "explore-edge-evidence";
      evidenceBtn.dataset.edgeFrom = edge.from;
      evidenceBtn.dataset.edgeTo = edge.to;
      if (edge.terms[0]) {
        evidenceBtn.dataset.edgeTerm = edge.terms[0].term;
      }
      bindKeyboardActivation(evidenceBtn, () =>
        void openEvidence(edge.from, edge.to, edge.terms[0]?.term),
      );
      row.append(
        tableCell(nodeById.get(edge.from)?.title ?? edge.from),
        tableCell(nodeById.get(edge.to)?.title ?? edge.to),
        tableCell(edge.score.toFixed(2)),
        termsCell,
        tableCell(evidenceBtn),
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
    onSelectNode: (id) => selectNode(id),
    onSelectEdge: (edge) => void openEvidence(edge.from, edge.to, edge.terms[0]?.term),
  });
  s.exploreController = controller;
}
