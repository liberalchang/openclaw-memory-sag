/** The Scribes page: six cards, their dependency state, actions and run history. */
import { needsUpdate, repairScribe, setScribePaused } from "../../scribes/actions.js";
import type { ScribeId, ScribeOptions } from "../../scribes/catalog.js";
import {
  queueEntryText,
  resultSummary,
  runsSummary,
  runText,
  visibleQueueEntries,
} from "../../scribes/run-history.js";
import { scribeRunHistory, type ScribeQueueEntry } from "../../scribes/scheduler.js";
import {
  detectSources,
  loadRuns,
  loadScribes,
  neededPluginState,
  type PluginReadiness,
  type ScribeRun,
  type ScribeSnapshot,
} from "../../scribes/state.js";
import { button, chip, el } from "../dom.js";
import { createScribeHost } from "../host-rpc.js";
import { t } from "../i18n/index.js";
import { icon, type IconName } from "../icons.js";
import type { SagUiController } from "../view-frame.js";
import { confirmRunNow, openScribeDialog, scribeTitle } from "./scribe-dialog.js";

type ActionName =
  | "scribe-start"
  | "scribe-pause"
  | "scribe-resume"
  | "scribe-run"
  | "scribe-repair"
  | "scribe-settings"
  | "scribe-conversation"
  | "scribe-deps";

type ActionSpec = { name: ActionName; label: string; disabled?: boolean };

function statusLabel(status: ScribeSnapshot["status"]): string {
  return t(`sag.scribes.status.${status}`);
}

function blockedByDependency(readiness: PluginReadiness | undefined): boolean {
  return readiness !== undefined && readiness !== "ready";
}

/** A localized one-line summary of the sources a saved run message names. */
function settingsSummaryText(options: ScribeOptions[ScribeId]): string | undefined {
  if ("scope" in options) {
    return [
      t("sag.scribes.dialog.scopeLabel"),
      t(
        options.scope === "all"
          ? "sag.scribes.dialog.scopeAll"
          : "sag.scribes.dialog.scopeActive",
      ),
      t(`sag.scribes.dialog.since.${options.since}`),
    ].join(" · ");
  }
  if ("meetings" in options) {
    return [
      t(
        options.meetings === "all"
          ? "sag.scribes.dialog.meetingsAll"
          : "sag.scribes.dialog.meetingsMine",
      ),
      t(`sag.scribes.dialog.since.${options.since}`),
    ].join(" · ");
  }
  if ("sent" in options) {
    return [t(`sag.scribes.dialog.since.${options.since}`), ...(options.sent ? [t("sag.scribes.dialog.sentLabel")] : [])].join(
      " · ",
    );
  }
  if ("userToken" in options) {
    return [
      t(`sag.scribes.dialog.since.${options.since}`),
      ...(options.userToken ? [t("sag.scribes.dialog.userTokenLabel")] : []),
      ...(options.dms ? [t("sag.scribes.dialog.dmsLabel")] : []),
    ].join(" · ");
  }
  return undefined;
}

function actionsFor(
  snapshot: ScribeSnapshot,
  blocked: boolean,
  hasSession: boolean,
  jobExists: boolean,
): ActionSpec[] {
  const actions: ActionSpec[] = [];
  const add = (name: ActionName, label: string, disabled = false) =>
    actions.push({ name, label, disabled: blocked || disabled });
  switch (snapshot.status) {
    case "available":
    case "done":
      add("scribe-start", t("sag.scribes.actions.start"));
      add("scribe-settings", t("sag.scribes.actions.settings"));
      break;
    case "starting":
      if (hasSession) {
        add("scribe-conversation", t("sag.scribes.actions.conversation"), false);
      }
      break;
    case "on":
      add("scribe-pause", t("sag.scribes.actions.pause"));
      add("scribe-run", t("sag.scribes.actions.runNow"), !jobExists);
      add("scribe-settings", t("sag.scribes.actions.settings"));
      add("scribe-conversation", t("sag.scribes.actions.conversation"), !hasSession);
      break;
    case "paused":
      add("scribe-resume", t("sag.scribes.actions.resume"));
      add("scribe-run", t("sag.scribes.actions.runNow"), !jobExists);
      add("scribe-settings", t("sag.scribes.actions.settings"));
      add("scribe-conversation", t("sag.scribes.actions.conversation"), !hasSession);
      break;
    case "attention":
    case "failing":
      add("scribe-repair", t("sag.scribes.actions.repair"), !jobExists);
      add("scribe-settings", t("sag.scribes.actions.settings"));
      add("scribe-conversation", t("sag.scribes.actions.conversation"), !hasSession);
      break;
    case "missing":
      add("scribe-start", t("sag.scribes.actions.start"));
      break;
  }
  if (snapshot.scribe.plugin) {
    // The dependency link stays usable so the operator can fix what blocks the card.
    actions.push({ name: "scribe-deps", label: t("sag.scribes.actions.dependencies") });
  }
  return actions;
}

/** The run-history status bucket a run row shows. */
function runKind(run: ScribeRun): "ok" | "error" | "skipped" | "unknown" {
  if (run.status === "error" || run.completionStatus === "failed") {
    return "error";
  }
  if (run.status === "skipped") {
    return "skipped";
  }
  return run.status === "ok" || run.completionStatus === "succeeded" ? "ok" : "unknown";
}

function formatRunTime(run: ScribeRun): string {
  const at = run.runAtMs ?? run.ts;
  if (!Number.isFinite(at)) {
    return "";
  }
  return new Date(at).toLocaleString();
}

function queueEntryKind(entry: ScribeQueueEntry): "running" | "queued" | "skipped" | "error" {
  if (entry.state === "running" || entry.state === "queued") {
    return entry.state;
  }
  return entry.state === "failed" ? "error" : "skipped";
}

function renderRuns(
  ui: SagUiController,
  snapshot: ScribeSnapshot,
  runs: ScribeRun[],
  runsError: string,
  queueEntries: readonly ScribeQueueEntry[],
): HTMLElement {
  const section = el("section", undefined, "sag-scribe-runs sag-panel");
  section.setAttribute("aria-label", t("sag.scribes.runs.heading"));
  const header = el("div", undefined, "sag-scribe-runs-header");
  header.append(el("h3", t("sag.scribes.runs.heading")));
  if (runs.length) {
    header.append(chip(runsSummary(runs)));
  }
  section.append(header);

  if (runsError) {
    section.append(el("p", runsError, "sag-error sag-scribe-runs-error"));
  }

  const local = visibleQueueEntries(queueEntries);
  const list = el("ol", undefined, "sag-scribe-run-list");
  for (const entry of local) {
    const kind = queueEntryKind(entry);
    const item = el("li", undefined, "sag-scribe-run sag-scribe-run-queue");
    item.dataset.queueState = entry.state;
    const row = el("div", undefined, "sag-scribe-run-header");
    const at = entry.startedAt ?? entry.queuedAt;
    row.append(
      el("time", formatRunTime({ ts: at }), "sag-scribe-run-time"),
      chip(
        t(
          kind === "running" || kind === "queued"
            ? `sag.scribes.queue.${kind}`
            : `sag.scribes.runs.statuses.${kind}`,
        ),
        kind === "error" ? "sag-chip sag-chip-warning" : "sag-chip",
      ),
    );
    item.append(row, el("p", queueEntryText(entry), "sag-scribe-run-text"));
    if (entry.error) {
      item.append(el("p", entry.error, "sag-error sag-scribe-run-error"));
    }
    list.append(item);
  }
  for (const run of runs) {
    const kind = runKind(run);
    const item = el("li", undefined, "sag-scribe-run");
    const row = el("div", undefined, "sag-scribe-run-header");
    row.append(
      el("time", formatRunTime(run), "sag-scribe-run-time"),
      chip(
        t(`sag.scribes.runs.statuses.${kind}`),
        kind === "error" ? "sag-chip sag-chip-warning" : "sag-chip",
      ),
    );
    item.append(row, el("p", runText(run), "sag-scribe-run-text"));
    if (run.error) {
      item.append(el("p", run.error, "sag-error sag-scribe-run-error"));
    } else if (kind === "error") {
      item.append(el("p", t("sag.scribes.runs.noDetails"), "sag-muted"));
    }
    list.append(item);
  }

  if (local.length === 0 && runs.length === 0) {
    section.append(el("p", t("sag.scribes.runs.empty"), "sag-muted"));
  } else {
    section.append(list);
  }
  if (!snapshot.job) {
    section.append(el("p", t("sag.scribes.runs.noAutomation"), "sag-muted"));
  }
  return section;
}

/** Render the Scribes cards and the selected scribe's recent runs. */
export async function renderScribesView(
  ui: SagUiController,
  gen: number,
  target: HTMLElement,
): Promise<void> {
  const { s, live } = ui;
  const host = createScribeHost(s.context);
  const agentId = s.viewing || s.agentId;
  const [snapshots, detection] = await Promise.all([
    loadScribes(host, agentId),
    detectSources(host, agentId),
  ]);
  if (!live(gen)) {
    return;
  }
  s.scribeSnapshots = snapshots;
  s.scribeDetection = detection;

  const selected = snapshots.find((snapshot) => snapshot.scribe.id === s.selectedScribe);
  let runs: ScribeRun[] = [];
  let runsError = "";
  if (selected?.job) {
    try {
      runs = await loadRuns(host, selected.job, agentId, 10);
      if (!live(gen)) {
        return;
      }
    } catch (err) {
      // Run history is secondary: its failure must not hide the loaded cards.
      runsError = ui.errorText(err);
    }
  }
  s.scribeRuns = runs;

  const wrap = el("section", undefined, "sag-scribes");
  const header = el("div", undefined, "sag-scribes-header");
  const titleBox = el("div");
  titleBox.append(
    el("h2", t("sag.scribes.heading"), "sag-section-title sag-scribes-heading"),
    el("p", t("sag.scribes.subheading"), "sag-muted"),
  );
  const refresh = button("", () => void ui.load(), "sag-icon-button");
  refresh.dataset.action = "scribes-refresh";
  refresh.setAttribute("aria-label", t("sag.common.refresh"));
  refresh.title = t("sag.common.refresh");
  refresh.append(icon("refresh", 16));
  header.append(titleBox, refresh);
  wrap.append(header);

  if (snapshots.length === 0) {
    const empty = el("div", undefined, "sag-empty");
    empty.append(
      el("h3", t("sag.scribes.empty.title")),
      el("p", t("sag.scribes.empty.body")),
    );
    wrap.append(empty);
    target.replaceChildren(wrap);
    return;
  }

  function select(id: string): void {
    s.selectedScribe = id;
    void ui.load();
  }

  function refreshAfter(run: () => Promise<unknown>): void {
    void run()
      .then(() => ui.refresh(true))
      .catch((err: unknown) => ui.flashNotice(ui.errorText(err), "error"));
  }

  const grid = el("div", undefined, "sag-scribes-grid");
  for (const snapshot of snapshots) {
    const scribe = snapshot.scribe;
    const readiness = neededPluginState(scribe, detection);
    const blocked = blockedByDependency(readiness);
    const hasSession = Boolean(snapshot.session?.key);
    const selectedCard = s.selectedScribe === scribe.id;

    const card = el("article", undefined, "sag-scribe-card");
    card.dataset.scribe = scribe.id;
    card.dataset.status = snapshot.status;
    card.dataset.selected = String(selectedCard);
    if (selectedCard) {
      card.classList.add("sag-scribe-card-selected");
    }
    card.setAttribute(
      "aria-label",
      `${scribeTitle(scribe.id)} — ${statusLabel(snapshot.status)}`,
    );
    if (blocked) {
      card.classList.add("sag-scribe-card-disabled");
      card.setAttribute("aria-disabled", "true");
    }

    const cardHeader = el("div", undefined, "sag-scribe-card-header");
    const iconWrap = el("span", undefined, "sag-scribe-icon");
    iconWrap.append(icon(scribe.icon as IconName, 20));
    const heading = el("div", undefined, "sag-scribe-card-heading");
    const tone = el("span", undefined, `sag-scribe-tone sag-tone-${scribe.tone}`);
    tone.setAttribute("aria-hidden", "true");
    heading.append(el("h3", scribeTitle(scribe.id), "sag-scribe-card-title"), tone);
    const badge = el(
      "span",
      statusLabel(snapshot.status),
      `sag-scribe-badge sag-scribe-status-${snapshot.status}`,
    );
    badge.dataset.status = snapshot.status;
    const queueEntry = scribeRunHistory(scribe.id, agentId).find(
      (entry) => entry.state === "running" || entry.state === "queued",
    );
    const queueBadge = queueEntry
      ? chip(
          t(
            queueEntry.state === "running"
              ? "sag.scribes.queue.running"
              : "sag.scribes.queue.queued",
          ),
          "sag-chip sag-scribe-queue",
        )
      : undefined;
    if (queueBadge && queueEntry) {
      queueBadge.dataset.queue = queueEntry.state;
    }
    cardHeader.append(iconWrap, heading, badge, ...(queueBadge ? [queueBadge] : []));
    card.append(cardHeader);

    if (blocked && scribe.plugin) {
      card.append(
        el("span", t("sag.scribes.card.blockedBadge"), "sag-chip sag-chip-warning"),
        el(
          "p",
          t(
            scribe.plugin.channel
              ? "sag.scribes.card.dependencyChannel"
              : "sag.scribes.card.dependencyBlocked",
            { plugin: scribe.plugin.name },
          ),
          "sag-scribe-dependency sag-error",
        ),
      );
    } else if (scribe.plugin) {
      card.append(
        el(
          "p",
          t("sag.scribes.card.dependsOn", { plugin: scribe.plugin.name }),
          "sag-scribe-dependency sag-muted",
        ),
      );
    }

    const check = snapshot.runMessage;
    if (check && (check.state === "current" || check.state === "outdated")) {
      const summary = settingsSummaryText(check.options);
      if (summary) {
        card.append(el("p", summary, "sag-scribe-settings-summary sag-muted"));
      }
    }
    if (snapshot.result) {
      const resultLine = el("p", undefined, "sag-scribe-result");
      resultLine.append(
        el("span", `${t("sag.scribes.card.lastResult")}: `, "sag-eyebrow"),
        el("span", resultSummary(snapshot), ""),
      );
      card.append(resultLine);
    }
    if (needsUpdate(snapshot)) {
      card.append(el("p", t("sag.scribes.card.updateAvailable"), "sag-muted sag-scribe-update"));
    }

    const actions = el("div", undefined, "sag-scribe-actions");
    const viewRuns = button(
      t("sag.scribes.card.viewRuns"),
      () => select(scribe.id),
      "sag-button sag-quiet sag-scribe-select",
    );
    viewRuns.dataset.action = "scribe-select";
    viewRuns.dataset.scribe = scribe.id;
    viewRuns.setAttribute("aria-pressed", String(selectedCard));
    viewRuns.addEventListener("click", (ev) => ev.stopPropagation());
    actions.append(viewRuns);
    for (const spec of actionsFor(
      snapshot,
      blocked,
      hasSession,
      Boolean(snapshot.job),
    )) {
      const action = button(spec.label, () => {
        if (spec.name === "scribe-start" || spec.name === "scribe-settings") {
          openScribeDialog(ui, snapshot);
        } else if (spec.name === "scribe-run") {
          confirmRunNow(ui, snapshot);
        } else if (spec.name === "scribe-pause") {
          if (snapshot.job) {
            refreshAfter(() => setScribePaused(host, snapshot.job!, true));
          }
        } else if (spec.name === "scribe-resume") {
          if (snapshot.job) {
            refreshAfter(() => setScribePaused(host, snapshot.job!, false));
          }
        } else if (spec.name === "scribe-repair") {
          if (snapshot.job) {
            refreshAfter(() => repairScribe(host, snapshot, snapshot.job!, agentId));
          }
        } else if (spec.name === "scribe-conversation") {
          if (snapshot.session?.key) {
            s.context.host.sessions?.open?.({
              sessionKey: snapshot.session.key,
              agentId,
            });
          }
        } else if (spec.name === "scribe-deps") {
          const plugin = scribe.plugin;
          if (plugin) {
            s.context.host.navigation?.openPage?.({ id: plugin.catalogPath });
          }
        }
      });
      action.dataset.action = spec.name;
      action.dataset.scribe = scribe.id;
      action.disabled = spec.disabled === true;
      action.addEventListener("click", (ev) => ev.stopPropagation());
      actions.append(action);
    }
    card.append(actions);

    card.addEventListener("click", () => select(scribe.id));
    grid.append(card);
  }
  wrap.append(grid);

  if (selected) {
    wrap.append(
      renderRuns(ui, selected, runs, runsError, scribeRunHistory(selected.scribe.id, agentId)),
    );
  }
  target.replaceChildren(wrap);
}
