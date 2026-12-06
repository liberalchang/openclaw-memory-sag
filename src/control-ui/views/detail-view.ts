import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../../browser-contract.js";
import { openAskDialog } from "../ask-dialog.js";
import { button, chip, el, formatDate, label, withoutTitleHeading } from "../dom.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import { markdownView } from "../markdown.js";
import type { SagUiController } from "../view-frame.js";
import {
  renderLifecycleSection,
  renderOntologySection,
  renderTimelineSection,
} from "./detail-sections.js";

type DetailResult = FeatureOutput<FullOutputContract, "record_detail">;
type AnchorRow = DetailResult["evidenceAnchors"][number];

function anchorBadgeText(anchor: AnchorRow): string {
  const state = anchor.state ?? "unverified";
  if (state === "changed") {
    const pct = Math.round((anchor.similarity ?? 0) * 100);
    return t("sag.record.anchorStates.changed", { similarity: String(pct) });
  }
  return t(`sag.record.anchorStates.${state}`);
}

function renderAnchorCard(
  ui: SagUiController,
  record: NonNullable<DetailResult["record"]>,
  anchor: AnchorRow,
): HTMLElement {
  const state = anchor.state ?? "unverified";
  const card = el("article", undefined, "sag-anchor-card");
  card.dataset.anchorId = anchor.anchorId;
  card.dataset.anchorState = state;

  const top = el("div", undefined, "sag-anchor-header");
  const badge = el("span", anchorBadgeText(anchor), `sag-anchor-badge sag-anchor-state-${state}`);
  const lineStart = anchor.relocatedStartLine ?? anchor.startLine;
  const lineEnd = anchor.relocatedEndLine ?? anchor.endLine;

  top.append(
    badge,
    chip(anchor.sourceKind === "library" ? t("sag.common.library") : t("sag.common.vault")),
    el("code", `${anchor.path} (${t("sag.common.lines", { from: String(lineStart), to: String(lineEnd) })})`),
    el("span", anchor.sha256.slice(0, 12), "sag-muted sag-mono"),
  );
  card.append(top);

  if (anchor.quote) {
    const quoteBox = el("blockquote", undefined, "sag-anchor-quote");
    if (state === "missing" || state === "unverified") {
      quoteBox.append(el("small", t("sag.record.staticQuoteLabel"), "sag-eyebrow"));
    }
    quoteBox.append(el("p", anchor.quote));
    card.append(quoteBox);
  }

  const actions = el("div", undefined, "sag-anchor-actions");
  const sourceBox = el("div", undefined, "sag-anchor-source");
  sourceBox.hidden = true;

  const inspectBtn = button(
    t("sag.record.inspectSource"),
    async () => {
      if (!sourceBox.hidden) {
        sourceBox.hidden = true;
        return;
      }
      inspectBtn.disabled = true;
      sourceBox.hidden = false;
      sourceBox.replaceChildren(el("p", t("sag.common.loading"), "sag-muted"));
      try {
        const ev = await ui.feature.invoke("evidence_read", {
          id: record.id,
          path: anchor.path,
          sha256: anchor.sha256,
          startLine: lineStart,
          endLine: lineEnd,
          maxChars: 3000,
        });
        sourceBox.replaceChildren(
          el(
            "p",
            ev.verification.hashMatches ? t("sag.record.hashVerified") : t("sag.record.hashMismatch"),
            ev.verification.hashMatches ? "sag-status-ok" : "sag-error",
          ),
          ...(ev.verification.warning ? [el("p", ev.verification.warning, "sag-muted")] : []),
          el("pre", ev.text, "sag-code-preview"),
        );
      } catch (err) {
        sourceBox.replaceChildren(el("p", ui.errorText(err), "sag-error"));
      } finally {
        inspectBtn.disabled = false;
      }
    },
    "sag-button sag-quiet",
  );

  const askAnchorBtn = button(
    t("sag.record.askEvidence"),
    () =>
      openAskDialog(ui, {
        sourceKind: "vault",
        id: record.id,
        title: record.title,
        path: record.path,
        revision: record.revision,
        hash: record.hash,
        startLine: lineStart,
        endLine: lineEnd,
        mode: "ask",
      }),
    "sag-button sag-quiet",
  );

  actions.append(inspectBtn, askAnchorBtn);
  card.append(actions, sourceBox);
  return card;
}

/**
 * Render the strictly read-only Vault Record Inspector.
 * Direct browser edits/deletions are disabled; mutations route exclusively via Ask Agent.
 */
export async function renderDetailView(
  ui: SagUiController,
  recordId: string,
  gen: number,
  target: HTMLElement,
): Promise<void> {
  const { s, feature, live, openRecord, load } = ui;
  const res = await feature.invoke("record_detail", {
    id: recordId,
    historical: s.includeHistory,
  });
  if (!live(gen)) {
    return;
  }

  const wrap = el("section", undefined, "sag-detail");
  const backBar = el("div", undefined, "sag-detail-back");
  const backBtn = button(t("sag.record.backToList"), () => {
    s.selectedId = "";
    void load();
  }, "sag-button sag-quiet");
  backBtn.prepend(icon("arrowLeft", 14));
  backBar.append(backBtn);
  wrap.append(backBar);

  if (!res.found || !res.record) {
    const missing = el("div", undefined, "sag-empty");
    missing.append(el("h3", t("sag.record.notFoundTitle")), el("p", t("sag.record.notFoundBody")));
    wrap.append(missing);
    target.replaceChildren(wrap);
    return;
  }

  const r = res.record;
  const readOnlyNotice = el("div", undefined, "sag-notice sag-readonly-notice");
  readOnlyNotice.append(icon("shieldCheck", 15), el("span", t("sag.record.readOnlyNotice")));
  wrap.append(readOnlyNotice);

  const head = el("header", undefined, "sag-detail-header");
  const titleWrap = el("div");
  titleWrap.append(el("h2", r.title, "sag-detail-title"));
  const metaRow = el("div", undefined, "sag-inline-facts");
  metaRow.append(
    chip(label(r.kind)),
    chip(label(r.type)),
    chip(r.lifecycle, r.lifecycle === "active" ? "sag-chip" : "sag-chip sag-chip-warning"),
    chip(t("sag.record.revision", { revision: String(r.revision) })),
    el("code", r.path),
    el("span", r.hash.slice(0, 12), "sag-muted sag-mono"),
  );
  titleWrap.append(metaRow);

  const actionRow = el("div", undefined, "sag-detail-actions");
  const relatedPage = res.connections.find((conn) => conn.kind === "page");
  const askBtn = button(
    t("sag.record.askAgent"),
    () =>
      openAskDialog(ui, {
        sourceKind: "vault",
        id: r.id,
        title: r.title,
        path: r.path,
        revision: r.revision,
        hash: r.hash,
        mode: "ask",
      }),
    "sag-button sag-button-primary",
  );
  askBtn.dataset.action = "ask-record";
  askBtn.prepend(icon("messageSquare", 14));

  const correctBtn = button(
    t("sag.record.requestCorrect"),
    () =>
      openAskDialog(ui, {
        sourceKind: "vault",
        id: r.id,
        title: r.title,
        path: r.path,
        revision: r.revision,
        hash: r.hash,
        mode: "correct",
      }),
    "sag-button",
  );
  correctBtn.dataset.action = "correct-record";

  const reconcileStatus = el("span", "", "sag-muted");
  const reconcileBtn = button(
    t("sag.record.reconcileAnchors"),
    async () => {
      reconcileBtn.disabled = true;
      try {
        const out = await feature.invoke("agent_action", {
          agentId: ui.viewedAgent(),
          action: "reconcile_anchors",
          recordId: r.id,
        });
        const count =
          out.detail && typeof out.detail === "object" && "reconciled" in out.detail
            ? Number((out.detail as { reconciled?: number }).reconciled ?? 0)
            : 0;
        const msg = t("sag.record.reconciledCount", { count: String(count) });
        reconcileStatus.textContent = msg;
        ui.flashNotice(msg, "ok");
        void load(true);
      } catch (err) {
        const errMsg = ui.errorText(err);
        reconcileStatus.textContent = errMsg;
        ui.flashNotice(errMsg, "error");
      } finally {
        reconcileBtn.disabled = false;
      }
    },
    "sag-button sag-quiet",
  );

  actionRow.append(askBtn, correctBtn, reconcileBtn, reconcileStatus);
  if (r.kind === "claim") {
    const claimEgoBtn = button(
      t("sag.record.viewClaimNeighborhood"),
      () =>
        ui.openClaimEgo(r.id, {
          title: r.title,
          ...(relatedPage
            ? { fromPageId: relatedPage.id, fromPageTitle: relatedPage.title }
            : {}),
          returnTarget: "detail",
        }),
      "sag-button sag-quiet",
    );
    claimEgoBtn.dataset.action = "open-claim-ego";
    actionRow.append(claimEgoBtn);
  }
  head.append(titleWrap, actionRow);
  wrap.append(head);

  if (res.evidenceWarnings.length > 0) {
    const warnBox = el("div", undefined, "sag-warning-banner");
    warnBox.append(icon("alertTriangle", 16));
    const warnText = el("div");
    for (const w of res.evidenceWarnings) {
      warnText.append(el("p", `${w.label}: ${w.path} — "${w.quote}"`));
    }
    warnBox.append(warnText);
    wrap.append(warnBox);
  }

  const bodySection = el("section", undefined, "sag-detail-section");
  bodySection.append(
    el("h3", t("sag.record.body"), "sag-eyebrow"),
    markdownView(withoutTitleHeading(r.body, r.title), res.wikilinkTargets, openRecord),
  );
  wrap.append(bodySection);

  const titleById = new Map<string, string>();
  for (const conn of res.connections) {
    titleById.set(conn.id, conn.title);
  }
  for (const [key, target] of Object.entries(res.wikilinkTargets)) {
    const id = target.targetId ?? key;
    if (target.title) {
      titleById.set(id, target.title);
    }
  }
  const resolveTitle = (id: string): string | undefined => titleById.get(id);

  // Mount the timeline immediately; its body loads asynchronously. Ontology is also
  // non-blocking so a slow/hanging definition lookup cannot delay the inspector.
  const timelineSection = renderTimelineSection(ui, r.id, gen);
  wrap.append(timelineSection, renderLifecycleSection(ui, r, resolveTitle));
  void renderOntologySection(ui, r.type).then((ontologySection) => {
    if (ontologySection && live(gen)) {
      wrap.insertBefore(ontologySection, timelineSection);
    }
  });

  const evidenceSection = el("section", undefined, "sag-detail-section");
  evidenceSection.append(el("h3", t("sag.record.evidenceHeading"), "sag-eyebrow"));
  if (res.evidenceAnchors.length === 0) {
    evidenceSection.append(el("p", t("sag.record.noEvidence"), "sag-muted"));
  } else {
    const anchorList = el("div", undefined, "sag-anchor-list");
    for (const anchor of res.evidenceAnchors) {
      anchorList.append(renderAnchorCard(ui, r, anchor));
    }
    evidenceSection.append(anchorList);
  }
  wrap.append(evidenceSection);

  const connSection = el("section", undefined, "sag-detail-section");
  connSection.append(el("h3", t("sag.record.connectionsHeading"), "sag-eyebrow"));
  if (res.connections.length === 0) {
    connSection.append(el("p", t("sag.record.noConnections"), "sag-muted"));
  } else {
    const connList = el("ul", undefined, "sag-card-list");
    for (const conn of res.connections) {
      const li = el("li", undefined, "sag-card");
      const linkBtn = button(
        `${conn.title} (${conn.direction}${conn.label ? ` · ${conn.label}` : ""})`,
        () => openRecord(conn.id),
        "sag-card-button",
      );
      linkBtn.prepend(chip(conn.type));
      const cardActions = el("div", undefined, "sag-actions");
      cardActions.append(linkBtn);
      if (r.kind === "page" && conn.kind === "claim") {
        const egoBtn = button(
          t("sag.record.viewClaimNeighborhood"),
          () =>
            ui.openClaimEgo(conn.id, {
              title: conn.title,
              fromPageId: r.id,
              fromPageTitle: r.title,
              returnTarget: "detail",
            }),
          "sag-button sag-quiet",
        );
        egoBtn.dataset.action = "open-claim-ego";
        egoBtn.dataset.claimId = conn.id;
        cardActions.append(egoBtn);
      }
      li.append(cardActions);
      connList.append(li);
    }
    connSection.append(connList);
  }
  wrap.append(connSection);

  const histSection = el("section", undefined, "sag-detail-section");
  histSection.append(el("h3", t("sag.record.historyHeading"), "sag-eyebrow"));
  if (res.history.length === 0) {
    histSection.append(el("p", t("sag.record.noHistory"), "sag-muted"));
  } else {
    const histList = el("ul", undefined, "sag-history-list");
    for (const h of res.history) {
      histList.append(
        el(
          "li",
          `#${h.sequence} · ${h.provenance} · v${h.revision} · ${formatDate(h.at)} (${h.hash.slice(0, 10)})`,
          "sag-muted",
        ),
      );
    }
    histSection.append(histList);
  }
  wrap.append(histSection);

  target.replaceChildren(wrap);
}
