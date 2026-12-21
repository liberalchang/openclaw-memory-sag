/** The Scribes settings, start and Run now dialogs. */
import {
  defaultOptions,
  REVIEW_NIGHTLY_SCHEDULE,
  REVIEW_WEEKLY_SCHEDULE,
  runPrompt,
  scribeSetup,
  setupPrompt,
  type ScribeMode,
  type ScribeOptions,
} from "../../scribes/catalog.js";
import {
  repairScribe,
  runScribeNow,
  startScribe,
  updateScribe,
} from "../../scribes/actions.js";
import { createScribeHost } from "../host-rpc.js";
import { queueSkipReasonText } from "../../scribes/run-history.js";
import type { ScribeRunAdmission } from "../../scribes/scheduler.js";
import type { ScribeSnapshot } from "../../scribes/state.js";
import {
  button,
  closeDialogModal,
  el,
  openDialogModal,
  showConfirmDialog,
} from "../dom.js";
import { t } from "../i18n/index.js";
import type { SagUiController } from "../view-frame.js";

type Field = HTMLInputElement | HTMLSelectElement;

/** The localized catalog title of a scribe. */
export function scribeTitle(id: string): string {
  return t(`sag.scribes.titles.${id}`);
}

function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function addField(
  parent: HTMLElement,
  labelText: string,
  control: HTMLSelectElement | HTMLInputElement,
): void {
  const label = el("label", undefined, "sag-field");
  label.append(el("span", labelText), control);
  parent.append(label);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The notice shown after a run was started, queued or skipped. */
function admissionNotice(
  admission: ScribeRunAdmission | undefined,
  startedKey: string,
): { text: string; tone: "ok" | "error" } {
  if (admission?.skipped) {
    return {
      text: t("sag.scribes.queue.skippedNotice", {
        reason: queueSkipReasonText(admission.skipped),
      }),
      tone: "error",
    };
  }
  if (admission?.entry.state === "queued") {
    return {
      text: t("sag.scribes.queue.queuedNotice", {
        scribe: admission.entry.queuedBehind ?? "",
      }),
      tone: "ok",
    };
  }
  return { text: t(startedKey), tone: "ok" };
}

/** Whether the current Control UI operator has permission to mutate or trigger scribes. */
export function canMutateScribes(ui: SagUiController): boolean {
  const { s } = ui;
  if (s.context.host.connection?.canWrite === false) {
    return false;
  }
  if (s.statusSnapshot?.writesEnabled === false || s.statusSnapshot?.readOnly === true) {
    return false;
  }
  return true;
}

/** Open the Scribes settings dialog for starting a scribe or changing its saved settings. */
export function openScribeDialog(ui: SagUiController, snapshot: ScribeSnapshot): void {
  if (!canMutateScribes(ui)) {
    return;
  }
  const { s, root } = ui;
  const agentId = s.viewing || s.agentId;
  const host = createScribeHost(s.context);
  const scribe = snapshot.scribe;
  const id = scribe.id;
  const title = scribeTitle(id);
  const timezoneDefault = defaultTimezone();
  const originalTimezone = snapshot.job?.schedule.tz ?? timezoneDefault;
  const editingJob = snapshot.job && snapshot.status !== "missing" ? snapshot.job : undefined;
  const modeDefault: ScribeMode = editingJob
    ? "ongoing"
    : scribe.modes.includes("ongoing")
      ? "ongoing"
      : scribe.modes[0]!;
  const attempt = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  root.querySelector(".sag-scribe-dialog")?.remove();
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const dialog = el("dialog", undefined, "sag-dialog sag-scribe-dialog sag-surface");
  dialog.dataset.scribe = id;
  const dialogTitle = editingJob
    ? t("sag.scribes.dialog.settingsTitle", { scribe: title })
    : t("sag.scribes.dialog.startTitle", { scribe: title });
  dialog.setAttribute("aria-label", dialogTitle);

  const dismiss = () => {
    closeDialogModal(dialog);
    dialog.remove();
    prevFocus?.focus();
  };

  const body = el("div", undefined, "sag-scribe-dialog-body");
  body.append(
    el("h3", dialogTitle),
    el("p", t("sag.scribes.dialog.description"), "sag-muted"),
  );

  // Current options: the generated message's settings when readable, else the defaults.
  const options: Record<string, unknown> = {
    ...(defaultOptions(id) as unknown as Record<string, unknown>),
  };
  const check = snapshot.runMessage;
  if (check && (check.state === "current" || check.state === "outdated")) {
    Object.assign(options, check.options as unknown as Record<string, unknown>);
  }
  // The automation's own schedule is the truth; a custom message leaves no readable options.
  const jobExpr =
    snapshot.job?.schedule.kind === "cron" ? snapshot.job.schedule.expr : undefined;
  if (jobExpr !== undefined && "schedule" in options) {
    options.schedule = jobExpr;
  }
  const optionsReadable =
    !check || check.state === "current" || check.state === "outdated";
  let originalScheduleValue: string | undefined;

  const controls = new Map<string, Field>();

  const modeSelect = el("select");
  modeSelect.dataset.field = "mode";
  for (const mode of scribe.modes) {
    const option = el("option", t(`sag.scribes.dialog.modes.${mode}`));
    option.value = mode;
    option.selected = mode === modeDefault;
    modeSelect.append(option);
  }
  modeSelect.disabled = Boolean(editingJob) || scribe.modes.length === 1;
  addField(body, t("sag.scribes.dialog.modeLabel"), modeSelect);

  const timezone = el("input");
  timezone.type = "text";
  timezone.dataset.field = "timezone";
  timezone.value = originalTimezone;
  addField(body, t("sag.scribes.dialog.timezoneLabel"), timezone);

  const optionsHeading = el("h4", t("sag.scribes.dialog.optionsHeading"), "sag-eyebrow");
  body.append(optionsHeading);
  if (!optionsReadable) {
    body.append(
      el("p", t("sag.scribes.dialog.optionsUnreadable"), "sag-muted sag-scribe-options-locked"),
    );
  }

  const value = (field: string) => String(controls.get(field)?.value ?? "");
  const isChecked = (field: string) =>
    Boolean((controls.get(field) as HTMLInputElement | undefined)?.checked);

  function addSelect(field: string, labelText: string, choices: Array<[string, string]>, current: string) {
    const select = el("select");
    select.dataset.field = field;
    for (const [choiceValue, choiceLabel] of choices) {
      const option = el("option", choiceLabel);
      option.value = choiceValue;
      option.selected = choiceValue === current;
      select.append(option);
    }
    controls.set(field, select);
    addField(body, labelText, select);
    select.addEventListener("change", syncMessage);
  }

  function addCheckbox(field: string, labelText: string, checked: boolean) {
    const label = el("label", undefined, "sag-checkbox");
    const input = el("input");
    input.type = "checkbox";
    input.dataset.field = field;
    input.checked = checked;
    controls.set(field, input);
    input.addEventListener("change", syncMessage);
    label.append(input, el("span", labelText));
    body.append(label);
  }

  const sinceChoices = (values: readonly string[]): Array<[string, string]> =>
    values.map((entry) => [entry, t(`sag.scribes.dialog.since.${entry}`)]);

  if (id === "conversations") {
    addSelect(
      "scope",
      t("sag.scribes.dialog.scopeLabel"),
      [
        ["active", t("sag.scribes.dialog.scopeActive")],
        ["all", t("sag.scribes.dialog.scopeAll")],
      ],
      text(options.scope) || "active",
    );
    addSelect(
      "since",
      t("sag.scribes.dialog.sinceLabel"),
      sinceChoices(["30d", "90d", "all", "today"]),
      text(options.since) || "30d",
    );
  } else if (id === "granola") {
    addSelect(
      "meetings",
      t("sag.scribes.dialog.meetingsLabel"),
      [
        ["mine", t("sag.scribes.dialog.meetingsMine")],
        ["all", t("sag.scribes.dialog.meetingsAll")],
      ],
      text(options.meetings) || "mine",
    );
    addSelect(
      "since",
      t("sag.scribes.dialog.sinceLabel"),
      sinceChoices(["7d", "30d", "today"]),
      text(options.since) || "7d",
    );
  } else if (id === "mail") {
    addSelect(
      "since",
      t("sag.scribes.dialog.sinceLabel"),
      sinceChoices(["7d", "30d", "today"]),
      text(options.since) || "7d",
    );
    addCheckbox("sent", t("sag.scribes.dialog.sentLabel"), options.sent !== false);
  } else if (id === "slack") {
    addSelect(
      "since",
      t("sag.scribes.dialog.sinceLabel"),
      sinceChoices(["7d", "30d", "today"]),
      text(options.since) || "7d",
    );
    addCheckbox("userToken", t("sag.scribes.dialog.userTokenLabel"), options.userToken === true);
    addCheckbox("dms", t("sag.scribes.dialog.dmsLabel"), options.dms === true);
  } else if (id === "memory") {
    const sources = Array.isArray(options.sources) ? options.sources.map(String) : [];
    for (const source of ["memory-md", "daily-notes", "dreams"] as const) {
      addCheckbox(
        `source-${source}`,
        t(`sag.scribes.dialog.sources.${source}`),
        sources.includes(source),
      );
    }
  } else if (id === "claim-consolidation") {
    const current = jobExpr ?? (text(options.schedule) || REVIEW_WEEKLY_SCHEDULE);
    const custom =
      current !== REVIEW_WEEKLY_SCHEDULE && current !== REVIEW_NIGHTLY_SCHEDULE;
    addSelect(
      "schedule",
      t("sag.scribes.dialog.scheduleLabel"),
      [
        [REVIEW_WEEKLY_SCHEDULE, t("sag.scribes.dialog.scheduleWeekly")],
        [REVIEW_NIGHTLY_SCHEDULE, t("sag.scribes.dialog.scheduleNightly")],
        ...(custom
          ? [
              [
                "custom",
                t("sag.scribes.dialog.scheduleExpr", { expr: current }),
              ] as [string, string],
            ]
          : []),
      ],
      custom ? "custom" : current,
    );
    originalScheduleValue = value("schedule");
  }

  // A fixed schedule for an ongoing scribe that offers no schedule choice.
  const fixedExpr = jobExpr ?? (typeof options.schedule === "string" ? options.schedule : "");
  const fixedSchedule =
    id !== "claim-consolidation" && fixedExpr
      ? el("p", t("sag.scribes.dialog.scheduleExpr", { expr: fixedExpr }), "sag-muted sag-mono")
      : undefined;
  if (fixedSchedule) {
    body.append(fixedSchedule);
  }
  const updateFixedSchedule = () => {
    if (fixedSchedule) {
      fixedSchedule.hidden = modeSelect.value !== "ongoing";
    }
  };

  if (!optionsReadable) {
    for (const control of controls.values()) {
      control.disabled = true;
    }
  }

  const messageLabel = el("label", undefined, "sag-field");
  messageLabel.append(el("span", t("sag.scribes.dialog.runMessageLabel")));
  const messageInput = el("textarea");
  messageInput.dataset.field = "runMessage";
  messageInput.rows = 8;
  messageLabel.append(messageInput);

  // A hand-edited message is kept until the operator asks for a generated one.
  let messageDirty =
    snapshot.job?.payload?.message !== undefined &&
    (check?.state === "custom" || check?.state === "differs");
  messageInput.value = messageDirty ? snapshot.job!.payload!.message! : "";

  function collectOptions(): void {
    if (id === "conversations") {
      options.scope = value("scope");
      options.since = value("since");
    } else if (id === "granola") {
      options.meetings = value("meetings");
      options.since = value("since");
    } else if (id === "mail") {
      options.since = value("since");
      options.sent = isChecked("sent");
    } else if (id === "slack") {
      options.since = value("since");
      options.userToken = isChecked("userToken");
      options.dms = isChecked("dms");
    } else if (id === "memory") {
      options.sources = (["memory-md", "daily-notes", "dreams"] as const).filter((source) =>
        isChecked(`source-${source}`),
      );
    } else if (id === "claim-consolidation" && value("schedule") !== "custom") {
      options.schedule = value("schedule");
    }
  }

  function generateMessage(): string {
    const mode = modeSelect.value as ScribeMode;
    const setup = scribeSetup(
      id,
      mode,
      options as unknown as ScribeOptions[typeof id],
      timezone.value.trim() || timezoneDefault,
    );
    return mode === "once" ? setupPrompt(setup) : runPrompt(setup);
  }

  function syncMessage(): void {
    collectOptions();
    if (!messageDirty) {
      messageInput.value = generateMessage();
    }
  }

  messageInput.addEventListener("input", () => {
    messageDirty = true;
  });
  modeSelect.addEventListener("change", () => {
    updateFixedSchedule();
    syncMessage();
  });
  timezone.addEventListener("input", syncMessage);
  updateFixedSchedule();

  const resetMessage = button(
    t("sag.scribes.dialog.resetMessage"),
    () => {
      messageDirty = false;
      syncMessage();
    },
    "sag-button sag-quiet",
  );
  resetMessage.dataset.action = "scribe-reset-message";

  const feedback = el("p", "", "sag-error");
  feedback.setAttribute("role", "status");
  feedback.setAttribute("aria-live", "polite");

  const cancel = button(t("sag.common.cancel"), dismiss, "sag-button sag-quiet");
  const save = button(
    editingJob ? t("sag.scribes.dialog.saveSettings") : t("sag.scribes.dialog.saveStart"),
    () => {
      void submit();
    },
    "sag-button sag-button-primary",
  );
  save.dataset.action = "scribe-save";

  async function submit(): Promise<void> {
    if (save.disabled) {
      return;
    }
    collectOptions();
    const mode = modeSelect.value as ScribeMode;
    const timezoneValue = timezone.value.trim() || timezoneDefault;
    const runMessage =
      messageInput.value.trim() ||
      (optionsReadable ? generateMessage() : (snapshot.job?.payload?.message ?? ""));
    const selectedSchedule = value("schedule");
    const timezoneChanged = Boolean(editingJob) && timezoneValue !== originalTimezone;
    // An explicit schedule-select change moves an existing automation's schedule; a
    // timezone-only change keeps the automation's own expression.
    const selectedExpr =
      optionsReadable &&
      id === "claim-consolidation" &&
      originalScheduleValue !== undefined &&
      selectedSchedule !== originalScheduleValue &&
      selectedSchedule !== "custom"
        ? selectedSchedule
        : undefined;
    const jobExpr = editingJob?.schedule.kind === "cron" ? editingJob.schedule.expr : undefined;
    const nextExpr = selectedExpr ?? (timezoneChanged ? jobExpr : undefined);
    save.disabled = true;
    feedback.textContent = "";
    try {
      if (editingJob) {
        const schedule = nextExpr
          ? { kind: "cron", expr: nextExpr, tz: timezoneValue }
          : undefined;
        await updateScribe(host, snapshot, editingJob, agentId, {
          runMessage,
          ...(schedule ? { schedule } : {}),
        });
        dismiss();
        ui.flashNotice(t("sag.scribes.dialog.saved"));
        void ui.refresh(true);
        return;
      }

      const setup = scribeSetup(
        id,
        mode,
        options as unknown as ScribeOptions[typeof id],
        timezoneValue,
      );
      showConfirmDialog(root, {
        title: t("sag.scribes.confirm.startTitle", { scribe: title }),
        body: t("sag.scribes.confirm.startBody"),
        confirmLabel: t("sag.scribes.confirm.startConfirm"),
        onConfirm: async () => {
          const admission = await startScribe(host, snapshot, agentId, setup, runMessage, attempt);
          dismiss();
          const notice = admissionNotice(admission, "sag.scribes.dialog.started");
          ui.flashNotice(notice.text, notice.tone);
          void ui.refresh(true);
        },
      });
    } catch (err) {
      feedback.textContent = ui.errorText(err);
    } finally {
      save.disabled = false;
    }
  }

  // Keep focus inside the dialog and close it with Escape.
  dialog.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      dismiss();
      return;
    }
    if (ev.key !== "Tab") {
      return;
    }
    const focusable = [
      ...dialog.querySelectorAll<HTMLElement>(
        "button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href]",
      ),
    ];
    if (!focusable.length) {
      return;
    }
    const first = focusable[0]!;
    const last = focusable.at(-1)!;
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  });
  dialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    dismiss();
  });

  const actions = el("div", undefined, "sag-dialog-actions");
  actions.append(resetMessage, cancel, save);
  dialog.append(
    body,
    el("p", t("sag.scribes.dialog.runMessageHint"), "sag-muted"),
    messageLabel,
    feedback,
    actions,
  );
  root.append(dialog);
  openDialogModal(dialog);
  syncMessage();
  (modeSelect.disabled ? timezone : modeSelect).focus();
}

/** Confirm and request an immediate run (or single retry) of a scribe's automation. */
export function confirmRunNow(
  ui: SagUiController,
  snapshot: ScribeSnapshot,
  opts: { retry?: boolean; onAccepted?: () => void } = {},
): void {
  const { s, root } = ui;
  const job = snapshot.job;
  if (!job || !canMutateScribes(ui)) {
    return;
  }
  const agentId = s.viewing || s.agentId;
  const host = createScribeHost(s.context);
  const title = scribeTitle(snapshot.scribe.id);
  const retry = opts.retry === true;
  showConfirmDialog(root, {
    title: t(retry ? "sag.scribes.confirm.retryTitle" : "sag.scribes.confirm.runTitle", {
      scribe: title,
    }),
    body: t(retry ? "sag.scribes.confirm.retryBody" : "sag.scribes.confirm.runBody"),
    confirmLabel: t(
      retry ? "sag.scribes.confirm.retryConfirm" : "sag.scribes.confirm.runConfirm",
    ),
    onConfirm: async () => {
      const admission = await runScribeNow(host, job, {
        scribeId: snapshot.scribe.id,
        agentId,
      });
      opts.onAccepted?.();
      const notice = admissionNotice(
        admission,
        retry ? "sag.scribes.dialog.retryRequested" : "sag.scribes.dialog.runStarted",
      );
      ui.flashNotice(notice.text, notice.tone);
      void ui.refresh(true);
    },
  });
}

/** Confirm and repair a scribe's schedule/session binding without starting an immediate run. */
export function confirmRepair(
  ui: SagUiController,
  snapshot: ScribeSnapshot,
  opts: { autoDisabled?: boolean; onAccepted?: () => void } = {},
): void {
  const { s, root } = ui;
  const job = snapshot.job;
  if (!job || !canMutateScribes(ui)) {
    return;
  }
  const agentId = s.viewing || s.agentId;
  const host = createScribeHost(s.context);
  const title = scribeTitle(snapshot.scribe.id);
  const autoDisabled = opts.autoDisabled === true;
  showConfirmDialog(root, {
    title: t(
      autoDisabled
        ? "sag.scribes.confirm.repairEnableTitle"
        : "sag.scribes.confirm.repairTitle",
      { scribe: title },
    ),
    body: t("sag.scribes.confirm.repairBody"),
    confirmLabel: t(
      autoDisabled
        ? "sag.scribes.confirm.repairEnableConfirm"
        : "sag.scribes.confirm.repairConfirm",
    ),
    onConfirm: async () => {
      try {
        await repairScribe(host, snapshot, job, agentId);
      } catch (err) {
        ui.flashNotice(ui.errorText(err), "error");
        throw err;
      }
      opts.onAccepted?.();
      ui.flashNotice(t("sag.scribes.dialog.repaired"), "ok");
      void ui.refresh(true);
    },
  });
}
