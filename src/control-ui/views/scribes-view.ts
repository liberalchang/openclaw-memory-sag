/** The Scribes page: six cards, their dependency state, actions and run history. */
import { needsUpdate, setScribePaused } from "../../scribes/actions.js";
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
  statusFromText,
  type PluginReadiness,
  type ScribeRun,
  type ScribeSnapshot,
} from "../../scribes/state.js";
import { button, chip, el } from "../dom.js";
import { createScribeHost } from "../host-rpc.js";
import { t } from "../i18n/index.js";
import { icon, type IconName } from "../icons.js";
import type { SagUiController } from "../view-frame.js";
import {
  canMutateScribes,
  confirmRepair,
  confirmRunNow,
  openScribeDialog,
  scribeTitle,
} from "./scribe-dialog.js";

type ActionName =
  | "scribe-start"
  | "scribe-pause"
  | "scribe-resume"
  | "scribe-run"
  | "scribe-repair"
  | "scribe-settings"
  | "scribe-conversation"
  | "scribe-deps";

type ActionSpec = {
  name: ActionName;
  label: string;
  disabled?: boolean;
  retry?: boolean;
  autoDisabled?: boolean;
};

type ScheduleState =
  | "enabled"
  | "paused"
  | "auto-disabled"
  | "session-missing"
  | "starting"
  | "none";

type LastResultState =
  | "none"
  | "ok"
  | "failed"
  | "attention"
  | "schedule-error"
  | "interrupted";

type ExecutionState = "idle" | "queued" | "running" | "starting";

type CardStates = {
  scheduleState: ScheduleState;
  scheduleLabel: string;
  lastResultState: LastResultState;
  resultLabel?: string;
  executionState: ExecutionState;
  hasLiveSession: boolean;
};

function blockedByDependency(readiness: PluginReadiness | undefined): boolean {
  return readiness !== undefined && readiness !== "ready";
}

/**
 * Derive schedule state, last-result state, and live execution state separately from the existing
 * snapshot and queue state (never by matching error text or external health).
 */
function deriveCardStates(
  snapshot: ScribeSnapshot,
  queueEntry: ScribeQueueEntry | undefined,
): CardStates {
  const job = snapshot.job;
  const hasJob = Boolean(job);
  const hasSession = Boolean(snapshot.session?.key);
  const isArchived = Boolean(snapshot.session?.archived);
  const hasLiveSession = hasSession && !isArchived;
  const isAutoDisabled = Boolean(job?.state.autoDisabled);
  const hasScheduleError = Boolean(
    job && ((job.state.consecutiveErrors ?? 0) > 0 || job.state.lastRunStatus === "error"),
  );

  let scheduleState: ScheduleState;
  let scheduleLabel: string;
  if (hasJob && !hasLiveSession) {
    scheduleState = "session-missing";
    scheduleLabel = isArchived
      ? t("sag.scribes.schedule.sessionArchived")
      : t("sag.scribes.schedule.sessionMissing");
  } else if (hasJob && isAutoDisabled) {
    scheduleState = "auto-disabled";
    scheduleLabel = t("sag.scribes.schedule.autoDisabled");
  } else if (hasJob && !job!.enabled) {
    scheduleState = "paused";
    scheduleLabel = t("sag.scribes.schedule.paused");
  } else if (hasJob) {
    scheduleState = "enabled";
    scheduleLabel = t("sag.scribes.schedule.enabled");
  } else if (snapshot.status === "starting") {
    scheduleState = "starting";
    scheduleLabel = t("sag.scribes.schedule.starting");
  } else {
    scheduleState = "none";
    scheduleLabel =
      snapshot.status === "done"
        ? t("sag.scribes.schedule.done")
        : snapshot.status === "available"
          ? t("sag.scribes.schedule.available")
          : t("sag.scribes.schedule.notScheduled");
  }

  let lastResultState: LastResultState = "none";
  const inspectFailure =
    snapshot.status === "failing" ||
    snapshot.status === "attention" ||
    scheduleState === "paused" ||
    scheduleState === "auto-disabled" ||
    scheduleState === "session-missing";
  if (inspectFailure) {
    if (snapshot.result?.state === "failed") {
      lastResultState = "failed";
    } else if (snapshot.result?.state === "needs-attention") {
      lastResultState = "attention";
    } else if (hasScheduleError) {
      lastResultState = "schedule-error";
    } else if (!hasJob && snapshot.status === "failing") {
      lastResultState = "interrupted";
    } else if (snapshot.result?.state === "on" || snapshot.result?.state === "done") {
      lastResultState = "ok";
    }
  } else if (snapshot.result?.state === "on" || snapshot.result?.state === "done") {
    lastResultState = "ok";
  }

  const resultLabel =
    lastResultState === "failed"
      ? t("sag.scribes.resultState.failed")
      : lastResultState === "attention"
        ? t("sag.scribes.resultState.attention")
        : lastResultState === "schedule-error"
          ? t("sag.scribes.resultState.scheduleError")
          : lastResultState === "interrupted"
            ? t("sag.scribes.resultState.interrupted")
            : undefined;

  let executionState: ExecutionState = "idle";
  if (queueEntry?.state === "running") {
    executionState = "running";
  } else if (queueEntry?.state === "queued") {
    executionState = "queued";
  } else if (Boolean(job?.state.runningAtMs)) {
    executionState = "running";
  } else if (!hasJob && snapshot.status === "starting") {
    executionState = "starting";
  }

  return {
    scheduleState,
    scheduleLabel,
    lastResultState,
    resultLabel,
    executionState,
    hasLiveSession,
  };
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
  states: CardStates,
  guards: { blocked: boolean; noPermission: boolean; isExecuting: boolean },
): { primary: ActionSpec[]; secondary?: ActionSpec } {
  const primary: ActionSpec[] = [];
  let secondary: ActionSpec | undefined;
  const writeLocked = guards.blocked || guards.noPermission;
  const runLocked = writeLocked || guards.isExecuting;

  switch (states.scheduleState) {
    case "session-missing":
      primary.push({
        name: "scribe-repair",
        label: t("sag.scribes.actions.repairSchedule"),
        disabled: runLocked,
      });
      break;
    case "auto-disabled":
      primary.push(
        {
          name: "scribe-repair",
          label: t("sag.scribes.actions.repairEnable"),
          disabled: runLocked,
          autoDisabled: true,
        },
        {
          name: "scribe-settings",
          label: t("sag.scribes.actions.settings"),
          disabled: writeLocked,
        },
        {
          name: "scribe-conversation",
          label: t("sag.scribes.actions.conversation"),
          disabled: !states.hasLiveSession,
        },
      );
      break;
    case "paused":
      primary.push(
        {
          name: "scribe-resume",
          label: t("sag.scribes.actions.resume"),
          disabled: writeLocked,
        },
        {
          name: "scribe-run",
          label: t("sag.scribes.actions.runNow"),
          disabled: runLocked,
        },
        {
          name: "scribe-settings",
          label: t("sag.scribes.actions.settings"),
          disabled: writeLocked,
        },
        {
          name: "scribe-conversation",
          label: t("sag.scribes.actions.conversation"),
          disabled: !states.hasLiveSession,
        },
      );
      break;
    case "enabled": {
      const needsRetry = snapshot.status === "failing" || snapshot.status === "attention";
      primary.push(
        {
          name: "scribe-pause",
          label: t("sag.scribes.actions.pause"),
          disabled: writeLocked,
        },
        {
          name: "scribe-run",
          label: needsRetry
            ? t("sag.scribes.actions.retryOnce")
            : t("sag.scribes.actions.runNow"),
          disabled: runLocked,
          retry: needsRetry,
        },
        {
          name: "scribe-settings",
          label: t("sag.scribes.actions.settings"),
          disabled: writeLocked,
        },
        {
          name: "scribe-conversation",
          label: t("sag.scribes.actions.conversation"),
          disabled: !states.hasLiveSession,
        },
      );
      if (needsRetry) {
        secondary = {
          name: "scribe-repair",
          label: t("sag.scribes.actions.repairSchedule"),
          disabled: runLocked,
        };
      }
      break;
    }
    case "starting":
      if (states.hasLiveSession) {
        primary.push({
          name: "scribe-conversation",
          label: t("sag.scribes.actions.conversation"),
          disabled: false,
        });
      }
      break;
    case "none":
      if (snapshot.status === "failing" || snapshot.status === "attention") {
        primary.push(
          {
            name: "scribe-start",
            label: t("sag.scribes.actions.restart"),
            disabled: runLocked,
          },
          {
            name: "scribe-settings",
            label: t("sag.scribes.actions.settings"),
            disabled: writeLocked,
          },
        );
        if (states.hasLiveSession) {
          primary.push({
            name: "scribe-conversation",
            label: t("sag.scribes.actions.conversation"),
            disabled: false,
          });
        }
      } else {
        primary.push(
          {
            name: "scribe-start",
            label: t("sag.scribes.actions.start"),
            disabled: runLocked,
          },
          {
            name: "scribe-settings",
            label: t("sag.scribes.actions.settings"),
            disabled: writeLocked,
          },
        );
      }
      break;
  }

  if (snapshot.scribe.plugin) {
    // The dependency link stays usable so the operator can fix what blocks the card.
    primary.push({
      name: "scribe-deps",
      label: t("sag.scribes.actions.dependencies"),
      disabled: false,
    });
  }
  return { primary, secondary };
}

/**
 * The run-history status bucket a run row shows.
 * Distinguishes host scheduler completion (`ok`) from a scribe-reported business failure or
 * needs-attention outcome.
 */
function runKind(
  run: ScribeRun,
): "ok" | "businessFailed" | "attention" | "error" | "skipped" | "unknown" {
  if (run.status === "error" || run.completionStatus === "failed") {
    return "error";
  }
  const reported = run.summary ? statusFromText(run.summary) : undefined;
  if (reported?.state === "failed") {
    return "businessFailed";
  }
  if (reported?.state === "needs-attention") {
    return "attention";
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

function queueEntryKind(entry: ScribeQueueEntry): "running" | "queued" | "skipped" | "refused" {
  if (entry.state === "running" || entry.state === "queued") {
    return entry.state;
  }
  return entry.state === "failed" ? "refused" : "skipped";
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
          kind === "running" || kind === "queued" || kind === "refused"
            ? `sag.scribes.queue.${kind}`
            : `sag.scribes.runs.statuses.${kind}`,
        ),
        kind === "refused" ? "sag-chip sag-chip-warning" : "sag-chip",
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
    item.dataset.runKind = kind;
    const row = el("div", undefined, "sag-scribe-run-header");
    row.append(
      el("time", formatRunTime(run), "sag-scribe-run-time"),
      chip(
        t(`sag.scribes.runs.statuses.${kind}`),
        kind === "error" || kind === "businessFailed" || kind === "attention"
          ? "sag-chip sag-chip-warning"
          : "sag-chip",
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

  const noPermission = !canMutateScribes(ui);
  if (noPermission) {
    const readOnlyBanner = el("p", t("sag.scribes.card.readOnlyNotice"), "sag-notice sag-readonly-notice");
    readOnlyBanner.dataset.testid = "sag-scribes-readonly";
    wrap.append(readOnlyBanner);
  }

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

  const inFlightCards = new Set<string>();

  function runCardMutation(
    scribeId: string,
    btn: HTMLButtonElement,
    run: () => Promise<unknown>,
  ): void {
    if (inFlightCards.has(scribeId) || btn.disabled) {
      return;
    }
    inFlightCards.add(scribeId);
    btn.disabled = true;
    void run()
      .then(() => ui.refresh(true))
      .catch((err: unknown) => {
        ui.flashNotice(ui.errorText(err), "error");
        btn.disabled = false;
      })
      .finally(() => {
        inFlightCards.delete(scribeId);
      });
  }

  const grid = el("div", undefined, "sag-scribes-grid");
  for (const snapshot of snapshots) {
    const scribe = snapshot.scribe;
    const readiness = neededPluginState(scribe, detection);
    const blocked = blockedByDependency(readiness);
    const queueEntry = scribeRunHistory(scribe.id, agentId).find(
      (entry) => entry.state === "running" || entry.state === "queued",
    );
    const states = deriveCardStates(snapshot, queueEntry);
    const isExecuting =
      states.executionState === "running" ||
      states.executionState === "queued" ||
      states.executionState === "starting";
    const selectedCard = s.selectedScribe === scribe.id;

    const card = el("article", undefined, "sag-scribe-card");
    card.dataset.scribe = scribe.id;
    card.dataset.status = snapshot.status;
    card.dataset.scheduleState = states.scheduleState;
    card.dataset.resultState = states.lastResultState;
    card.dataset.executionState = states.executionState;
    card.dataset.selected = String(selectedCard);
    if (selectedCard) {
      card.classList.add("sag-scribe-card-selected");
    }
    const labelParts = [scribeTitle(scribe.id), states.scheduleLabel];
    if (states.resultLabel) {
      labelParts.push(states.resultLabel);
    }
    if (states.executionState === "running" || states.executionState === "queued") {
      labelParts.push(t(`sag.scribes.queue.${states.executionState}`));
    }
    card.setAttribute("aria-label", labelParts.join(" — "));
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

    const badges = el("div", undefined, "sag-scribe-badges");
    const scheduleBadge = el(
      "span",
      states.scheduleLabel,
      `sag-scribe-badge sag-scribe-status-${snapshot.status} sag-scribe-schedule-${states.scheduleState}`,
    );
    scheduleBadge.dataset.status = snapshot.status;
    scheduleBadge.dataset.scheduleState = states.scheduleState;
    badges.append(scheduleBadge);

    if (states.resultLabel) {
      const resultBadge = el(
        "span",
        states.resultLabel,
        `sag-scribe-badge sag-scribe-result-badge sag-scribe-result-${states.lastResultState}`,
      );
      resultBadge.dataset.resultState = states.lastResultState;
      badges.append(resultBadge);
    }

    if (states.executionState === "running" || states.executionState === "queued") {
      const queueBadge = chip(
        t(`sag.scribes.queue.${states.executionState}`),
        "sag-chip sag-scribe-queue",
      );
      queueBadge.dataset.queue = states.executionState;
      badges.append(queueBadge);
    }
    cardHeader.append(iconWrap, heading, badges);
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

    if (states.scheduleState === "auto-disabled") {
      const reason = snapshot.job?.state.autoDisabled?.reason;
      card.append(
        el(
          "p",
          reason
            ? t("sag.scribes.card.autoDisabledWithReason", { reason })
            : t("sag.scribes.card.autoDisabledNotice"),
          "sag-scribe-auto-disabled sag-error",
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
    } else if (states.lastResultState === "schedule-error" && snapshot.job?.state.lastError) {
      card.append(
        el(
          "p",
          t("sag.scribes.card.scheduleError", { error: snapshot.job.state.lastError }),
          "sag-scribe-result sag-error",
        ),
      );
    }
    if (needsUpdate(snapshot)) {
      card.append(el("p", t("sag.scribes.card.updateAvailable"), "sag-muted sag-scribe-update"));
    }

    const makeActionButton = (spec: ActionSpec, className = "sag-button"): HTMLButtonElement => {
      const action = button(
        spec.label,
        () => {
          if (action.disabled) {
            return;
          }
          if (spec.name === "scribe-start" || spec.name === "scribe-settings") {
            openScribeDialog(ui, snapshot);
          } else if (spec.name === "scribe-run") {
            confirmRunNow(ui, snapshot, {
              retry: spec.retry,
              onAccepted: () => {
                action.disabled = true;
              },
            });
          } else if (spec.name === "scribe-pause") {
            if (snapshot.job) {
              runCardMutation(scribe.id, action, () => setScribePaused(host, snapshot.job!, true));
            }
          } else if (spec.name === "scribe-resume") {
            if (snapshot.job) {
              runCardMutation(scribe.id, action, () => setScribePaused(host, snapshot.job!, false));
            }
          } else if (spec.name === "scribe-repair") {
            if (snapshot.job) {
              confirmRepair(ui, snapshot, {
                autoDisabled: spec.autoDisabled,
                onAccepted: () => {
                  action.disabled = true;
                },
              });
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
        },
        className,
      );
      action.dataset.action = spec.name;
      action.dataset.scribe = scribe.id;
      if (spec.retry) {
        action.dataset.retry = "true";
      }
      action.disabled = spec.disabled === true;
      action.addEventListener("click", (ev) => ev.stopPropagation());
      return action;
    };

    const { primary, secondary } = actionsFor(snapshot, states, {
      blocked,
      noPermission,
      isExecuting,
    });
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
    for (const spec of primary) {
      actions.append(makeActionButton(spec));
    }
    card.append(actions);

    if (secondary) {
      const secondaryRow = el("div", undefined, "sag-scribe-secondary-actions");
      secondaryRow.append(
        el("span", t("sag.scribes.card.secondaryRepairLabel"), "sag-scribe-secondary-hint"),
        makeActionButton(secondary, "sag-button sag-quiet"),
        el("span", t("sag.scribes.card.secondaryRepairHint"), "sag-scribe-secondary-hint"),
      );
      secondaryRow.addEventListener("click", (ev) => ev.stopPropagation());
      card.append(secondaryRow);
    }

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
