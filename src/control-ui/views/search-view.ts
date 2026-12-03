import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../../browser-contract.js";
import { button, chip, el } from "../dom.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import type { SagSearchMode, SagSearchScope, SagTimeField } from "../location.js";
import type { SagUiController } from "../view-frame.js";

const SEARCH_LIMIT = 20;

type Sag2Trace = {
  query?: string;
  repairedQuery?: string;
  repairedTerms?: Array<{ from: string; to: string }>;
  backend?: string;
  degraded?: boolean;
  hops?: Array<{
    hop: number;
    candidateCount: number;
    protectedIds?: string[];
    frontierIds?: string[];
    expansionTerms?: Array<{ term: string; score: number; idf: number; tf: number }>;
    newCandidateIds?: string[];
  }>;
};

function renderTracePanel(traceRaw: unknown): HTMLElement | null {
  if (!traceRaw || typeof traceRaw !== "object") {
    return null;
  }
  const trace = traceRaw as Sag2Trace;
  const hops = trace.hops ?? [];
  if (hops.length === 0) {
    return null;
  }
  const details = el("details", undefined, "sag-search-trace");
  details.open = true;
  details.dataset.readingKey = `trace:${trace.query ?? ""}`;
  details.append(
    el("summary", t("sag.search.traceTitle", { hops: String(hops.length) })),
  );

  if (trace.repairedTerms && trace.repairedTerms.length > 0) {
    const repairText = trace.repairedTerms.map((r) => `${r.from} -> ${r.to}`).join(", ");
    details.append(
      el("p", t("sag.search.repairedQuery", { from: trace.query ?? "", to: repairText }), "sag-muted"),
    );
  }

  for (const h of hops) {
    const hopBox = el("div", undefined, "sag-trace-hop");
    hopBox.append(
      el(
        "h4",
        t("sag.search.hopHeader", {
          hop: String(h.hop),
          candidates: String(h.candidateCount),
          backend: h.hop >= 0 ? String(trace.backend ?? "bm25-only") : "bm25-only",
        }),
      ),
    );
    if (h.expansionTerms && h.expansionTerms.length > 0) {
      const termsRow = el("div", undefined, "sag-inline-facts");
      termsRow.append(el("span", `${t("sag.search.expansionTerms")}:`, "sag-muted"));
      for (const term of h.expansionTerms.slice(0, 12)) {
        termsRow.append(chip(`${term.term} (${term.score.toFixed(2)})`));
      }
      hopBox.append(termsRow);
    }
    if (h.frontierIds && h.frontierIds.length > 0) {
      hopBox.append(
        el("p", `${t("sag.search.frontierIds")}: ${h.frontierIds.join(", ")}`, "sag-muted sag-mono"),
      );
    }
    details.append(hopBox);
  }
  return details;
}

function buildSearchControls(ui: SagUiController): HTMLElement {
  const { s, load } = ui;
  const form = el("form", undefined, "sag-search-controls sag-panel");

  const queryRow = el("div", undefined, "sag-search-row");
  const qInput = el("input");
  qInput.type = "search";
  qInput.maxLength = 2000;
  qInput.value = s.query;
  qInput.placeholder = t("sag.search.queryPlaceholder");
  qInput.setAttribute("aria-label", t("sag.search.label"));
  const submitBtn = button(t("sag.search.submit"), () => form.requestSubmit(), "sag-button sag-button-primary");
  submitBtn.type = "submit";
  queryRow.append(qInput, submitBtn);

  const pillsRow = el("div", undefined, "sag-search-filters");
  const modeGroup = el("div", undefined, "sag-segmented");
  for (const m of ["fast", "deep", "match"] as const satisfies readonly SagSearchMode[]) {
    const btn = button(
      t(`sag.search.modes.${m}`),
      () => {
        s.mode = m;
        s.offset = 0;
        void load();
      },
      "sag-segment",
    );
    btn.dataset.mode = m;
    btn.setAttribute("aria-pressed", String(s.mode === m));
    modeGroup.append(btn);
  }

  const scopeGroup = el("div", undefined, "sag-segmented");
  for (const sc of ["all", "vault", "library"] as const satisfies readonly SagSearchScope[]) {
    const btn = button(
      t(`sag.search.scopes.${sc}`),
      () => {
        s.scope = sc;
        s.offset = 0;
        void load();
      },
      "sag-segment",
    );
    btn.dataset.scope = sc;
    btn.setAttribute("aria-pressed", String(s.scope === sc));
    scopeGroup.append(btn);
  }
  pillsRow.append(modeGroup, scopeGroup);

  const timeRow = el("div", undefined, "sag-temporal-filters");
  const tfSel = el("select");
  tfSel.setAttribute("aria-label", t("sag.search.timeFieldLabel"));
  for (const tf of ["occurred_at", "recorded_at", "updated_at", "due_at"] as const satisfies readonly SagTimeField[]) {
    const opt = el("option", t(`sag.search.timeFields.${tf}`));
    opt.value = tf;
    opt.selected = s.timeField === tf;
    tfSel.append(opt);
  }
  const sinceInput = el("input");
  sinceInput.type = "text";
  sinceInput.placeholder = "YYYY-MM-DD";
  sinceInput.value = s.since;
  sinceInput.setAttribute("aria-label", t("sag.search.since"));
  const untilInput = el("input");
  untilInput.type = "text";
  untilInput.placeholder = "YYYY-MM-DD";
  untilInput.value = s.until;
  untilInput.setAttribute("aria-label", t("sag.search.until"));

  const resetBtn = button(
    t("sag.search.clearFilters"),
    () => {
      s.since = "";
      s.until = "";
      s.timeField = "occurred_at";
      s.offset = 0;
      void load();
    },
    "sag-button sag-quiet",
  );
  timeRow.append(tfSel, sinceInput, untilInput, resetBtn);

  form.append(queryRow, pillsRow, timeRow);

  if (s.mode === "match") {
    const matchRow = el("div", undefined, "sag-inline-facts");
    for (const [labelKey, checked, onChange] of [
      ["sag.search.matchRegex", s.matchRegex, (v: boolean) => { s.matchRegex = v; }],
      ["sag.search.matchIgnoreCase", s.matchIgnoreCase, (v: boolean) => { s.matchIgnoreCase = v; }],
      ["sag.search.matchWholeWord", s.matchWholeWord, (v: boolean) => { s.matchWholeWord = v; }],
    ] as const) {
      const lbl = el("label", undefined, "sag-checkbox");
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = checked;
      cb.addEventListener("change", () => {
        onChange(cb.checked);
        void load();
      });
      lbl.append(cb, el("span", t(labelKey)));
      matchRow.append(lbl);
    }
    form.append(matchRow);
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    s.query = qInput.value.trim();
    s.timeField = tfSel.value as SagTimeField;
    s.since = sinceInput.value.trim();
    s.until = untilInput.value.trim();
    s.offset = 0;
    void load();
  });

  return form;
}

function buildTemporalFilters(ui: SagUiController): Record<string, string> {
  const { since, until, timeField } = ui.s;
  const out: Record<string, string> = {};
  if (timeField === "occurred_at") {
    if (since) out.occurredAfter = since;
    if (until) out.occurredBefore = until;
  } else if (timeField === "due_at") {
    if (since) out.dueAfter = since;
    if (until) out.dueBefore = until;
  } else {
    // recorded_at / updated_at map onto updatedAfter/updatedBefore in federated search
    if (since) out.updatedAfter = since;
    if (until) out.updatedBefore = until;
  }
  return out;
}

function renderSearchPager(
  ui: SagUiController,
  res: FeatureOutput<FullOutputContract, "search">,
): HTMLElement {
  const { s, load } = ui;
  const pager = el("div", undefined, "sag-pagination");
  const prevBtn = button(
    t("sag.common.previous"),
    () => {
      s.offset = Math.max(0, res.offset - SEARCH_LIMIT);
      void load();
    },
    "sag-button sag-quiet",
  );
  prevBtn.dataset.action = "search-prev";
  prevBtn.disabled = res.offset === 0;
  const nextBtn = button(
    t("sag.common.next"),
    () => {
      if (res.nextOffset !== null) {
        s.offset = res.nextOffset;
        void load();
      }
    },
    "sag-button sag-quiet",
  );
  nextBtn.dataset.action = "search-next";
  nextBtn.disabled = res.nextOffset === null;
  pager.append(prevBtn, nextBtn);
  return pager;
}

/** Render Fast / Deep (SAG2) / Match federated search with degraded notices and Hop traces. */
export async function renderSearchView(
  ui: SagUiController,
  gen: number,
  target: HTMLElement,
): Promise<void> {
  const { s, feature, live, openRecord, openLibraryFile } = ui;
  const wrap = el("section", undefined, "sag-search-view");
  wrap.append(el("h2", t("sag.search.heading"), "sag-section-title"), buildSearchControls(ui));

  if (!s.query.trim()) {
    wrap.append(el("p", t("sag.search.emptyPrompt"), "sag-muted"));
    target.replaceChildren(wrap);
    return;
  }

  const res: FeatureOutput<FullOutputContract, "search"> = await feature.invoke("search", {
    query: s.query.trim(),
    mode: s.mode,
    scope: s.scope,
    offset: s.offset,
    limit: SEARCH_LIMIT,
    ...buildTemporalFilters(ui),
    ...(s.mode === "match"
      ? {
          regex: s.matchRegex,
          ignoreCase: s.matchIgnoreCase,
          wholeWord: s.matchWholeWord,
        }
      : {}),
  });
  if (!live(gen)) {
    return;
  }

  // p.vault mismatch guard on search response
  if (s.expectedVault && res.vaultId && res.vaultId !== s.expectedVault) {
    const mismatch = el("div", undefined, "sag-empty sag-vault-mismatch");
    mismatch.append(
      el("h3", t("sag.page.otherStoreTitle")),
      el("p", t("sag.page.otherStoreBody", { expected: s.expectedVault, actual: res.vaultId })),
      button(t("sag.page.openCurrentStore"), () => {
        s.expectedVault = "";
        s.scopeMismatch = false;
        void ui.refresh(true);
      }),
    );
    wrap.append(mismatch);
    target.replaceChildren(wrap);
    return;
  }

  if (res.degraded) {
    const notice = el("div", undefined, "sag-degraded-notice");
    notice.append(
      icon("alertTriangle", 15),
      el(
        "span",
        `${t("sag.search.degradedNotice", { backend: res.backend })}${res.degradedReason ? ` (${res.degradedReason})` : ""}`,
      ),
    );
    wrap.append(notice);
  }

  const summaryBar = el("div", undefined, "sag-inline-facts");
  summaryBar.append(
    chip(t("sag.search.backendTag", { backend: res.backend })),
    chip(t("sag.search.totalTag", { count: String(res.hits.length) })),
  );
  wrap.append(summaryBar);

  const traceNode = renderTracePanel(res.trace);
  if (traceNode) {
    wrap.append(traceNode);
  }

  if (res.hits.length === 0) {
    wrap.append(el("p", t("sag.search.noResults", { query: s.query.trim() }), "sag-empty"));
    if (res.offset > 0) {
      wrap.append(renderSearchPager(ui, res));
    }
    target.replaceChildren(wrap);
    return;
  }

  const list = el("ul", undefined, "sag-card-list");
  for (const hit of res.hits) {
    const li = el("li", undefined, "sag-card sag-search-hit");
    const header = el("div", undefined, "sag-item-header");
    const openBtn = button(
      hit.title,
      () => {
        if (hit.sourceKind === "vault") {
          openRecord(hit.sourceId);
        } else {
          openLibraryFile(hit.sourceId);
        }
      },
      "sag-link-button",
    );
    header.append(
      openBtn,
      chip(hit.sourceKind === "vault" ? t("sag.recent.sourceVault") : t("sag.recent.sourceLibrary")),
      chip(`${hit.score.toFixed(3)}`),
    );
    if (hit.hopFound !== undefined) {
      header.append(chip(t("sag.search.hopBadge", { hop: String(hit.hopFound) })));
    }
    if (hit.protected) {
      header.append(chip(t("sag.search.protectedHit"), "sag-chip sag-chip-accent"));
    }
    if (hit.supersededBy) {
      header.append(chip(t("sag.search.supersededBy", { id: hit.supersededBy }), "sag-chip sag-chip-warning"));
    }
    if (hit.hasEvidenceWarning) {
      header.append(chip(t("sag.recent.evidenceWarning"), "sag-chip sag-chip-warning"));
    }

    const locMeta = el("div", undefined, "sag-item-meta sag-muted");
    const locParts = [
      hit.path,
      t("sag.common.lines", { from: String(hit.startLine), to: String(hit.endLine) }),
      hit.heading,
      hit.page ? `p.${hit.page}` : "",
      hit.sheet ? `sheet:${hit.sheet}` : "",
      hit.viaTerms?.length ? t("sag.search.viaTerms", { terms: hit.viaTerms.join(", ") }) : "",
    ].filter(Boolean);
    locMeta.textContent = locParts.join(" · ");

    const snippetText = [
      ...(hit.contextBefore ?? []),
      hit.text,
      ...(hit.contextAfter ?? []),
    ].join("\n");
    const snippet = el("pre", snippetText, "sag-hit-snippet");

    li.append(header, locMeta, snippet);
    list.append(li);
  }
  wrap.append(list);

  if (res.offset > 0 || res.nextOffset !== null) {
    wrap.append(renderSearchPager(ui, res));
  }

  target.replaceChildren(wrap);
}
