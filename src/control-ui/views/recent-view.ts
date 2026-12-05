import { FEATURE_BUDGET } from "../../feature-budget.js";
import { button, chip, dayHeading, el, formatTime } from "../dom.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import type { SagUiController } from "../view-frame.js";

const PAGE_LIMIT = Math.min(30, FEATURE_BUDGET.maxVisualRows);

/** Render day-grouped recent Vault and Library changes with cursor/offset pagination. */
export async function renderRecentView(
  ui: SagUiController,
  gen: number,
  target: HTMLElement,
): Promise<void> {
  const { s, feature, live, openRecord, openLibraryFile, navigate, load } = ui;
  const res = await feature.invoke("recent", {
    offset: s.offset,
    limit: PAGE_LIMIT,
    includeLibrary: true,
    ...(s.cursor ? { cursor: s.cursor } : {}),
  });
  if (!live(gen)) {
    return;
  }

  const wrap = el("section", undefined, "sag-recent");
  wrap.append(el("h2", t("sag.recent.heading"), "sag-section-title"));

  if (!res.initialized && res.items.length === 0) {
    const emptyBox = el("div", undefined, "sag-empty");
    const storeLabel = s.storesSnapshot?.agentBindings?.[ui.viewedAgent()] ?? "default";
    emptyBox.append(
      el("h3", t("sag.page.storeNotInitializedTitle")),
      el("p", t("sag.page.storeNotInitializedBody", { store: storeLabel })),
    );
    const cta = el("div", undefined, "sag-actions");
    cta.append(
      button(t("sag.page.openLibrary"), () => navigate("library"), "sag-button"),
      button(t("sag.page.openSettings"), () => ui.openSettings("stores"), "sag-button sag-quiet"),
    );
    emptyBox.append(cta);
    wrap.append(emptyBox);
    target.replaceChildren(wrap);
    return;
  }

  if (res.items.length === 0) {
    const emptyBox = el("div", undefined, "sag-empty");
    emptyBox.append(
      el("h3", t("sag.recent.emptyTitle")),
      el("p", t("sag.recent.emptyBody")),
    );
    wrap.append(emptyBox);
    target.replaceChildren(wrap);
    return;
  }

  let activeDay = "";
  let dayList: HTMLElement | undefined;

  for (const item of res.items) {
    const day = dayHeading(item.at);
    if (day !== activeDay) {
      activeDay = day;
      wrap.append(el("h3", day, "sag-eyebrow sag-day-heading"));
      dayList = el("ul", undefined, "sag-card-list");
      wrap.append(dayList);
    }

    const li = el("li", undefined, "sag-card sag-recent-item");
    const btn = button(
      "",
      () => {
        if (item.sourceKind === "vault") {
          openRecord(item.id);
        } else {
          openLibraryFile(item.id);
        }
      },
      "sag-card-button",
    );
    btn.dataset.sourceKind = item.sourceKind;
    btn.dataset.itemId = item.id;

    const leading = el("span", undefined, "sag-item-icon");
    leading.append(icon(item.sourceKind === "vault" ? "book" : "fileText", 16));

    const bodyCol = el("div", undefined, "sag-item-main");
    const topLine = el("div", undefined, "sag-item-header");
    topLine.append(
      el("strong", item.title, "sag-item-title"),
      chip(
        item.sourceKind === "vault" ? t("sag.recent.sourceVault") : t("sag.recent.sourceLibrary"),
        `sag-chip sag-source-${item.sourceKind}`,
      ),
    );
    if (item.type) {
      topLine.append(chip(item.type));
    }
    if (item.parseStatus) {
      topLine.append(chip(t(`sag.library.statuses.${item.parseStatus}`), `sag-chip sag-parse-${item.parseStatus}`));
    }
    if (item.hasEvidenceWarning) {
      const warn = chip(t("sag.recent.evidenceWarning"), "sag-chip sag-chip-warning");
      warn.prepend(icon("alertTriangle", 12));
      topLine.append(warn);
    }

    const metaLine = el("div", undefined, "sag-item-meta sag-muted");
    const parts = [item.path];
    if (item.revision !== undefined) {
      parts.push(t("sag.recent.revision", { revision: String(item.revision) }));
    }
    parts.push(formatTime(item.at));
    metaLine.textContent = parts.filter(Boolean).join(" · ");

    bodyCol.append(topLine, metaLine);
    btn.append(leading, bodyCol, icon("chevronRight", 14));
    li.append(btn);
    dayList!.append(li);
  }

  if (res.offset > 0 || res.nextOffset !== null) {
    const pager = el("div", undefined, "sag-pagination");
    const prevBtn = button(
      t("sag.common.previous"),
      () => {
        s.offset = Math.max(0, res.offset - PAGE_LIMIT);
        s.cursor = "";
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
          s.cursor = res.nextCursor ?? "";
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
          to: String(res.offset + res.items.length),
          total: String(res.total),
        }),
        "sag-muted",
      ),
      nextBtn,
    );
    wrap.append(pager);
  }

  target.replaceChildren(wrap);
}
