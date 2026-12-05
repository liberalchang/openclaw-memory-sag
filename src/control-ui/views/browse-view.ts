import { button, chip, el, formatDate, label, plainLinks } from "../dom.js";
import { FEATURE_BUDGET } from "../../feature-budget.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import type { SagRecordKind } from "../location.js";
import type { SagUiController } from "../view-frame.js";

const PAGE_LIMIT = FEATURE_BUDGET.defaultRecordsLimit;
const PRIMITIVE_ORDER = ["entity", "concept", "media", "temporal", "annotation"] as const;

/** Render the structured Vault Browse workspace with primitive facets, kind tabs, and pagination. */
export async function renderBrowseView(
  ui: SagUiController,
  gen: number,
  target: HTMLElement,
): Promise<void> {
  const { s, feature, live, openRecord, load } = ui;
  const res = await feature.invoke("records_detail", {
    kind: s.kind,
    offset: s.offset,
    limit: PAGE_LIMIT,
    ...(s.type ? { type: s.type } : {}),
    ...(s.primitive ? { primitive: s.primitive } : {}),
    ...(s.browseFilter.trim() ? { query: s.browseFilter.trim() } : {}),
    ...(s.includeHistory ? { lifecycle: "all" } : { lifecycle: "active" }),
    ...(s.kind === "claim" && s.originFilter
      ? { assertionOrigin: s.originFilter as "source" | "user_belief" | "agent_inference" }
      : {}),
  });
  if (!live(gen)) {
    return;
  }

  const root = el("section", undefined, "sag-browse");

  const toolbar = el("div", undefined, "sag-browse-toolbar");
  const kindGroup = el("div", undefined, "sag-segmented");
  for (const kind of ["page", "claim", "relationship"] as const satisfies readonly SagRecordKind[]) {
    const count = res.facets.kinds[kind];
    const kindBtn = button(
      count !== undefined
        ? `${t(`sag.browse.kinds.${kind}`)} (${count})`
        : t(`sag.browse.kinds.${kind}`),
      () => {
        s.kind = kind;
        s.type = "";
        s.primitive = "";
        s.offset = 0;
        void load();
      },
      "sag-segment",
    );
    kindBtn.dataset.kind = kind;
    kindBtn.setAttribute("aria-pressed", String(s.kind === kind));
    kindGroup.append(kindBtn);
  }

  const filterForm = el("form", undefined, "sag-inline-form");
  const filterInput = el("input");
  filterInput.type = "search";
  filterInput.maxLength = 200;
  filterInput.placeholder = t("sag.browse.filterPlaceholder");
  filterInput.value = s.browseFilter;
  const filterBtn = button(t("sag.browse.applyFilter"), () => filterForm.requestSubmit(), "sag-button");
  filterBtn.type = "submit";
  filterForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    s.browseFilter = filterInput.value.trim();
    s.offset = 0;
    void load();
  });
  filterForm.append(filterInput, filterBtn);

  const historyWrap = el("label", undefined, "sag-checkbox");
  const historyBox = el("input");
  historyBox.type = "checkbox";
  historyBox.checked = s.includeHistory;
  historyBox.addEventListener("change", () => {
    s.includeHistory = historyBox.checked;
    s.offset = 0;
    void load();
  });
  historyWrap.append(historyBox, el("span", t("sag.browse.includeHistory")));

  toolbar.append(kindGroup, filterForm, historyWrap);

  if (s.kind === "claim") {
    const originSel = el("select");
    originSel.setAttribute("aria-label", t("sag.browse.originLabel"));
    for (const [val, text] of [
      ["", t("sag.browse.origins.all")],
      ["source", t("sag.browse.origins.source")],
      ["user_belief", t("sag.browse.origins.user_belief")],
      ["agent_inference", t("sag.browse.origins.agent_inference")],
    ] as const) {
      const opt = el("option", text);
      opt.value = val;
      opt.selected = s.originFilter === val;
      originSel.append(opt);
    }
    originSel.addEventListener("change", () => {
      s.originFilter = originSel.value;
      s.offset = 0;
      void load();
    });
    toolbar.append(originSel);
  }

  const layout = el("div", undefined, "sag-browse-layout");
  const facets = el("aside", undefined, "sag-facets");
  facets.setAttribute("aria-label", t("sag.browse.primitivesLabel"));
  facets.append(el("h3", t("sag.browse.primitivesLabel"), "sag-eyebrow"));

  const allFacetBtn = button(
    t("sag.browse.allTypes"),
    () => {
      s.primitive = "";
      s.type = "";
      s.offset = 0;
      void load();
    },
    "sag-facet",
  );
  allFacetBtn.setAttribute("aria-pressed", String(!s.primitive && !s.type));
  facets.append(allFacetBtn);

  for (const prim of PRIMITIVE_ORDER) {
    const count = res.facets.primitives[prim] ?? 0;
    if (count === 0 && s.primitive !== prim) {
      continue;
    }
    const fBtn = button(
      `${t(`sag.browse.primitives.${prim}`)} (${count})`,
      () => {
        s.primitive = prim;
        s.type = "";
        s.offset = 0;
        void load();
      },
      "sag-facet",
    );
    fBtn.dataset.primitive = prim;
    fBtn.setAttribute("aria-pressed", String(s.primitive === prim));
    facets.append(fBtn);
  }

  const mainArea = el("div", undefined, "sag-browse-main");
  const isFiltered = Boolean(s.type || s.primitive || s.browseFilter || s.originFilter || s.includeHistory);

  if (res.records.length === 0) {
    const emptyBox = el("div", undefined, "sag-empty");
    emptyBox.append(
      el("h3", isFiltered ? t("sag.browse.emptyFilteredTitle") : t("sag.browse.emptyTitle")),
      el("p", isFiltered ? t("sag.browse.emptyFilteredBody") : t("sag.browse.emptyBody")),
    );
    mainArea.append(emptyBox);
  } else {
    const list = el("ul", undefined, "sag-card-list");
    const titleById = new Map(res.records.map((rec) => [rec.id, rec.title]));
    for (const rec of res.records) {
      const li = el("li", undefined, "sag-card sag-browse-row");
      const rowBtn = button("", () => openRecord(rec.id), "sag-card-button");
      rowBtn.dataset.recordId = rec.id;

      const rowBody = el("div", undefined, "sag-item-main");
      const titleLine = el("div", undefined, "sag-item-header");
      titleLine.append(
        el("strong", rec.title, "sag-item-title"),
        chip(label(rec.type)),
      );
      if (rec.primitive) {
        titleLine.append(chip(rec.primitive, "sag-chip sag-chip-muted"));
      }
      const lifecycleLabel = t(`sag.browse.lifecycle.${rec.lifecycle}`);
      const mergedTarget =
        rec.mergedInto && titleById.has(rec.mergedInto)
          ? titleById.get(rec.mergedInto)
          : undefined;
      const badge = el(
        "span",
        rec.lifecycle === "merged" && mergedTarget
          ? `${lifecycleLabel} → ${mergedTarget}`
          : lifecycleLabel,
        `sag-lifecycle-badge sag-lifecycle-${rec.lifecycle}`,
      );
      badge.dataset.lifecycle = rec.lifecycle;
      if (rec.lifecycle === "merged" && mergedTarget) {
        badge.title = `→ ${mergedTarget}`;
      }
      titleLine.append(badge);
      if (rec.hasEvidenceWarning) {
        const warnChip = chip(t("sag.recent.evidenceWarning"), "sag-chip sag-chip-warning");
        warnChip.prepend(icon("alertTriangle", 12));
        titleLine.append(warnChip);
      }

      const excerptText = plainLinks(rec.body).slice(0, 180);
      if (excerptText) {
        rowBody.append(titleLine, el("p", excerptText, "sag-item-excerpt sag-muted"));
      } else {
        rowBody.append(titleLine);
      }

      const meta = el("div", undefined, "sag-item-meta sag-muted");
      meta.textContent = [
        rec.path,
        `v${rec.revision}`,
        formatDate(rec.updatedAt),
        ...(rec.tags.slice(0, 3).map((tag) => `#${tag}`)),
      ]
        .filter(Boolean)
        .join(" · ");
      rowBody.append(meta);

      rowBtn.append(rowBody, icon("chevronRight", 14));
      li.append(rowBtn);

      const via: Array<{ label: string; id: string }> = [];
      if (rec.supersededBy) {
        via.push({ label: t("sag.browse.supersededBy"), id: rec.supersededBy });
      }
      if (rec.mergedInto) {
        via.push({ label: t("sag.browse.mergedInto"), id: rec.mergedInto });
      }
      if (via.length > 0) {
        const viaWrap = el("div", undefined, "sag-via-chain");
        for (const item of via) {
          viaWrap.append(el("span", `${item.label} `, "sag-muted"));
          const resolvedTitle = titleById.get(item.id);
          if (resolvedTitle !== undefined) {
            const target = button(
              resolvedTitle,
              () => openRecord(item.id),
              "sag-link-button sag-via-target",
            );
            target.title = item.id;
            viaWrap.append(target);
          } else {
            // Not part of the current page: keep the raw ID non-interactive.
            viaWrap.append(el("span", item.id, "sag-mono sag-via-target-missing"));
          }
        }
        li.append(viaWrap);
      }

      list.append(li);
    }
    mainArea.append(list);

    if (res.offset > 0 || res.nextOffset !== null) {
      const pager = el("div", undefined, "sag-pagination");
      const prevBtn = button(
        t("sag.common.previous"),
        () => {
          s.offset = Math.max(0, res.offset - PAGE_LIMIT);
          void load();
        },
        "sag-button sag-quiet",
      );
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
      nextBtn.disabled = res.nextOffset === null;
      pager.append(
        prevBtn,
        el(
          "span",
          t("sag.common.pageOf", {
            from: String(res.offset + 1),
            to: String(res.offset + res.records.length),
            total: String(res.total),
          }),
          "sag-muted",
        ),
        nextBtn,
      );
      mainArea.append(pager);
    }
  }

  layout.append(facets, mainArea);
  root.append(el("h2", t("sag.browse.heading"), "sag-section-title"), toolbar, layout);
  target.replaceChildren(root);
}
