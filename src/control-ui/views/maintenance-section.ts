import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../../browser-contract.js";
import { button, chip, el, showConfirmDialog } from "../dom.js";
import { t } from "../i18n/index.js";
import type { SagUiController } from "../view-frame.js";

type MaintenanceStatus = FeatureOutput<FullOutputContract, "maintenance_status">;
type MaintenanceRun = NonNullable<MaintenanceStatus["lastRun"]>;
type MaintenanceVault = MaintenanceRun["vaults"][number];

function field(labelText: string, control: HTMLElement): HTMLLabelElement {
  const wrap = el("label", undefined, "sag-field");
  wrap.append(el("span", labelText), control);
  return wrap;
}

function formatStamp(value: string | null | undefined): string {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function outcomeChip(outcome: MaintenanceVault["outcome"]): HTMLSpanElement {
  return chip(
    t(`sag.settings.maintenance.outcomes.${outcome}`),
    outcome === "failed"
      ? "sag-chip sag-chip-warning"
      : outcome === "ok"
        ? "sag-chip sag-chip-accent"
        : "sag-chip sag-chip-muted",
  );
}

function cell(row: HTMLTableRowElement, ...nodes: Node[]): void {
  const td = el("td");
  td.append(...nodes);
  row.append(td);
}

function renderRunLog(run: MaintenanceRun): HTMLElement {
  const wrap = el("div", undefined, "sag-maintenance-log");
  wrap.hidden = true;

  const facts = el("div", undefined, "sag-inline-facts");
  facts.append(
    chip(t(`sag.settings.maintenance.triggers.${run.trigger}`), "sag-chip sag-chip-accent"),
    chip(`${t("sag.settings.maintenance.slot")}: ${formatStamp(run.slot)}`),
    chip(`${t("sag.settings.maintenance.started")}: ${formatStamp(run.startedAt)}`),
    chip(`${t("sag.settings.maintenance.finished")}: ${formatStamp(run.finishedAt)}`),
    chip(`${t("sag.settings.maintenance.linkedTotal")}: ${run.linked}`),
  );
  wrap.append(facts);

  if (run.vaults.length === 0) {
    wrap.append(el("p", t("sag.settings.maintenance.noVaults"), "sag-muted"));
    return wrap;
  }

  const tableWrap = el("div", undefined, "sag-maintenance-table-wrap");
  const table = el("table", undefined, "sag-maintenance-table");
  const head = el("thead");
  const headRow = el("tr");
  for (const key of [
    "store",
    "outcome",
    "partitions",
    "scanned",
    "linked",
    "ambiguous",
    "noSubject",
    "failed",
    "message",
  ] as const) {
    const th = el("th", t(`sag.settings.maintenance.columns.${key}`));
    th.scope = "col";
    headRow.append(th);
  }
  head.append(headRow);

  const body = el("tbody");
  for (const vault of run.vaults) {
    const row = el("tr");
    cell(row, el("span", vault.label || vault.binding), el("small", vault.binding, "sag-muted"));
    cell(row, outcomeChip(vault.outcome));
    cell(row, el("span", String(vault.partitions)));
    cell(row, el("span", String(vault.scanned)));
    cell(row, el("span", String(vault.linked)));
    cell(row, el("span", String(vault.ambiguous)));
    cell(row, el("span", String(vault.noSubject)));
    cell(row, el("span", String(vault.failed)));
    cell(row, el("span", vault.message ?? "-", vault.message ? "sag-maintenance-message" : undefined));
    body.append(row);
  }
  table.append(head, body);
  tableWrap.append(table);
  wrap.append(tableWrap);
  return wrap;
}

/**
 * Settings → Maintenance: live status, editable schedule, manual run, and the
 * last pass's per-Store outcomes. Server responses are authoritative.
 */
export function renderMaintenanceSection(
  ui: SagUiController,
  status: MaintenanceStatus,
): HTMLElement {
  const box = el("div", undefined, "sag-settings-pane sag-maintenance");
  box.append(el("h3", t("sag.settings.sections.maintenance")));

  const statusCard = el("section", undefined, "sag-panel sag-maintenance-status");
  statusCard.append(el("h4", t("sag.settings.maintenance.statusTitle")));

  const facts = el("div", undefined, "sag-inline-facts");
  facts.append(
    chip(
      status.enabled ? t("sag.common.enabled") : t("sag.common.disabled"),
      status.enabled ? "sag-chip sag-chip-accent" : "sag-chip sag-chip-muted",
    ),
    chip(`${t("sag.settings.maintenance.scheduleValue")}: ${status.schedule}`),
    chip(`${t("sag.settings.maintenance.timezoneValue")}: ${status.timezone}`),
  );
  if (!status.writesEnabled) {
    facts.append(
      chip(
        t("sag.settings.maintenance.writesDisabled"),
        "sag-chip sag-chip-warning",
      ),
    );
  }
  if (status.running) {
    facts.append(
      chip(t("sag.settings.maintenance.running"), "sag-chip sag-chip-accent"),
    );
  }
  statusCard.append(facts);

  if (status.configError) {
    statusCard.append(
      el(
        "p",
        t("sag.settings.maintenance.configError", { error: status.configError }),
        "sag-error",
      ),
    );
  }

  statusCard.append(
    el(
      "p",
      status.nextRunAt
        ? t("sag.settings.maintenance.nextRun", { at: formatStamp(status.nextRunAt) })
        : t("sag.settings.maintenance.noNextRun"),
      "sag-muted",
    ),
  );

  const live = el(
    "p",
    status.running ? t("sag.settings.maintenance.runningLong") : "",
    "sag-status-note",
  );
  live.hidden = !status.running;
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  statusCard.append(live);

  if (status.jobs.length > 0) {
    statusCard.append(
      el(
        "p",
        t("sag.settings.maintenance.jobs", { jobs: status.jobs.join(", ") }),
        "sag-muted",
      ),
    );
  }
  if (ui.s.storesSnapshot?.stores.length === 0) {
    statusCard.append(el("p", t("sag.settings.maintenance.noStores"), "sag-muted"));
  }
  box.append(statusCard);

  // Editable schedule.
  const configCard = el("section", undefined, "sag-panel");
  configCard.append(el("h4", t("sag.settings.maintenance.configTitle")));
  const form = el("form", undefined, "sag-form-grid");

  const enabledInput = el("input");
  enabledInput.type = "checkbox";
  enabledInput.name = "maintenanceEnabled";
  enabledInput.checked = status.enabled;
  const enabledLabel = el("label", undefined, "sag-checkbox");
  enabledLabel.append(enabledInput, el("span", t("sag.settings.maintenance.enabledLabel")));

  const scheduleInput = el("input");
  scheduleInput.name = "maintenanceSchedule";
  scheduleInput.value = status.schedule;
  scheduleInput.autocomplete = "off";
  scheduleInput.spellcheck = false;

  const timezoneInput = el("input");
  timezoneInput.name = "maintenanceTimezone";
  timezoneInput.value = status.timezone;
  timezoneInput.autocomplete = "off";
  timezoneInput.spellcheck = false;

  const formStatus = el("p", "", "sag-status-note");
  formStatus.setAttribute("role", "status");

  const saveBtn = button(
    t("sag.settings.maintenance.save"),
    () => form.requestSubmit(),
    "sag-button sag-button-primary",
  );
  saveBtn.type = "submit";
  saveBtn.dataset.action = "maintenance-save";

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    saveBtn.disabled = true;
    formStatus.className = "sag-status-note";
    try {
      await ui.base.invoke("settings_update", {
        maintenance: {
          enabled: enabledInput.checked,
          schedule: scheduleInput.value.trim(),
          timezone: timezoneInput.value.trim(),
        },
        reason: "control-ui-maintenance-update",
      });
      const msg = t("sag.settings.maintenance.saved");
      formStatus.textContent = msg;
      ui.flashNotice(msg, "ok");
      await ui.load();
    } catch (err) {
      const msg = ui.errorText(err);
      formStatus.className = "sag-error";
      formStatus.textContent = msg;
      ui.flashNotice(msg, "error");
    } finally {
      saveBtn.disabled = false;
    }
  });

  form.append(
    enabledLabel,
    field(t("sag.settings.maintenance.scheduleLabel"), scheduleInput),
    field(t("sag.settings.maintenance.timezoneLabel"), timezoneInput),
  );
  const actions = el("div", undefined, "sag-actions");
  actions.append(saveBtn);
  configCard.append(form, actions, formStatus);
  box.append(configCard);

  // Manual run.
  const runCard = el("section", undefined, "sag-panel");
  runCard.append(el("h4", t("sag.settings.maintenance.runTitle")));
  const runStatus = el("p", "", "sag-status-note");
  runStatus.setAttribute("role", "status");
  runStatus.setAttribute("aria-live", "polite");

  const blockedReason = !status.writesEnabled
    ? t("sag.settings.maintenance.runUnavailableWrites")
    : status.running
      ? t("sag.settings.maintenance.runUnavailableRunning")
      : "";
  const runBtn = button(
    t("sag.settings.maintenance.runNow"),
    () => {
      showConfirmDialog(ui.root, {
        title: t("sag.settings.maintenance.runConfirmTitle"),
        body: t("sag.settings.maintenance.runConfirmBody"),
        confirmLabel: t("sag.settings.maintenance.runNow"),
        onConfirm: async () => {
          runBtn.disabled = true;
          runStatus.className = "sag-status-note";
          runStatus.textContent = t("sag.settings.maintenance.runStarted");
          try {
            const res = await ui.feature.invoke("maintenance_run", {});
            if (!res.ok) {
              const msg = t("sag.settings.maintenance.runRefused", {
                message: res.message ?? t("sag.settings.maintenance.runFailed"),
              });
              runStatus.className = "sag-error";
              runStatus.textContent = msg;
              ui.flashNotice(msg, "error");
              runBtn.disabled = false;
              return;
            }
            const stores = res.run?.vaults.filter((vault) => vault.outcome === "ok").length ?? 0;
            const msg = t("sag.settings.maintenance.runDone", {
              linked: String(res.run?.linked ?? 0),
              stores: String(stores),
            });
            ui.flashNotice(msg, "ok");
            await ui.load();
          } catch (err) {
            const msg = ui.errorText(err);
            runStatus.className = "sag-error";
            runStatus.textContent = msg;
            ui.flashNotice(msg, "error");
            runBtn.disabled = false;
          }
        },
      });
    },
    "sag-button sag-button-primary",
  );
  runBtn.dataset.action = "maintenance-run-now";
  runBtn.disabled = !status.writesEnabled || status.running;
  const runActions = el("div", undefined, "sag-actions");
  runActions.append(runBtn);
  runCard.append(runActions);
  if (blockedReason) {
    runCard.append(el("p", blockedReason, "sag-muted"));
  }
  runCard.append(runStatus);
  box.append(runCard);

  // Last pass.
  const logCard = el("section", undefined, "sag-panel sag-maintenance-last");
  logCard.append(el("h4", t("sag.settings.maintenance.lastRunTitle")));
  if (!status.lastRun) {
    logCard.append(el("p", t("sag.settings.maintenance.noLastRun"), "sag-muted"));
    box.append(logCard);
    return box;
  }

  const log = renderRunLog(status.lastRun);
  const toggle = button(
    t("sag.settings.maintenance.viewLog"),
    () => {
      const open = log.hidden;
      log.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.textContent = open
        ? t("sag.settings.maintenance.hideLog")
        : t("sag.settings.maintenance.viewLog");
    },
    "sag-button sag-quiet",
  );
  toggle.dataset.action = "maintenance-toggle-log";
  toggle.setAttribute("aria-expanded", "false");
  logCard.append(toggle, log);
  box.append(logCard);

  return box;
}
