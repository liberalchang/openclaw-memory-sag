import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../../browser-contract.js";
import { button, chip, el, fileSize, showConfirmDialog } from "../dom.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import type { SagSettingsSection } from "../location.js";
import type { SagUiController } from "../view-frame.js";
import { renderMaintenanceSection } from "./maintenance-section.js";
import { renderMountedRootsEditor } from "./library-view.js";

type SettingsSnapshot = FeatureOutput<FullOutputContract, "settings_snapshot">;
type StoresSnapshot = FeatureOutput<FullOutputContract, "stores_snapshot">;

const PRIMITIVE_TYPES: ReadonlyArray<{
  primitive: "entity" | "concept" | "media" | "temporal" | "annotation";
  types: string[];
}> = [
  { primitive: "entity", types: ["person", "company"] },
  { primitive: "concept", types: ["concept", "project", "note"] },
  { primitive: "media", types: ["media", "tweet", "analysis", "source", "writing"] },
  {
    primitive: "temporal",
    types: ["social-digest", "deal", "email", "slack", "meeting", "conversation", "event", "diary"],
  },
  { primitive: "annotation", types: ["atom"] },
];

const CLAIM_KINDS = ["fact", "preference", "decision", "commitment", "event", "belief"] as const;

function parseFiniteIntInput(input: HTMLInputElement, fallback: number): number {
  const raw = input.value.trim();
  if (raw === "") {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function buildField(labelText: string, control: HTMLElement): HTMLLabelElement {
  const wrap = el("label", undefined, "sag-field");
  wrap.append(el("span", labelText), control);
  return wrap;
}

function renderStoresSection(
  ui: SagUiController,
  snap: StoresSnapshot,
): HTMLElement {
  const { base, load } = ui;
  const box = el("div", undefined, "sag-settings-pane");
  box.append(
    el("h3", t("sag.settings.sections.stores")),
    el(
      "p",
      t("sag.settings.stores.registryInfo", {
        registryId: snap.registryId ?? "-",
        generation: String(snap.generation),
      }),
      "sag-muted",
    ),
  );

  // Active stores
  const listWrap = el("section", undefined, "sag-panel");
  listWrap.append(el("h4", t("sag.settings.stores.activeStores")));
  const list = el("ul", undefined, "sag-card-list");
  for (const st of snap.stores) {
    const li = el("li", undefined, "sag-card");
    const row = el("div", undefined, "sag-item-header");
    row.append(
      el("strong", st.label ? `${st.label} (${st.storeKey})` : st.storeKey),
      chip(st.status),
      chip(`Vault: ${st.vaultId}`, "sag-chip sag-chip-muted"),
      el("span", `Agents: ${st.agents.join(", ") || "-"}`, "sag-muted"),
    );
    li.append(row);
    list.append(li);
  }
  listWrap.append(list);
  box.append(listWrap);

  // Cutover form
  const cutoverCard = el("section", undefined, "sag-panel");
  cutoverCard.append(el("h4", t("sag.settings.stores.cutoverTitle")));
  const form = el("form", undefined, "sag-form-grid");
  const keyInput = el("input");
  keyInput.placeholder = "team-eng";
  const labelInput = el("input");
  labelInput.placeholder = "Engineering";
  const agentsInput = el("input");
  agentsInput.placeholder = "main, code_expert";
  const reasonInput = el("input");
  reasonInput.placeholder = "control-ui-cutover";
  const retireCheck = el("input");
  retireCheck.type = "checkbox";
  const cutoverStatus = el("p", "", "sag-status-note");

  const submitCutover = button(
    t("sag.settings.stores.cutoverSubmit"),
    () => form.requestSubmit(),
    "sag-button",
  );
  submitCutover.type = "submit";

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const storeKey = keyInput.value.trim();
    const agents = agentsInput.value
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (!storeKey) return;

    const nextStores = {
      ...snap.configuredStores,
      [storeKey]: {
        ...(labelInput.value.trim() ? { label: labelInput.value.trim() } : {}),
        agents,
      },
    };
    showConfirmDialog(ui.root, {
      title: t("sag.settings.stores.cutoverConfirmTitle"),
      body: t("sag.settings.stores.cutoverConfirmBody"),
      onConfirm: async () => {
        const res = await base.invoke("stores_change", {
          stores: nextStores,
          retireUnused: retireCheck.checked,
          reason: reasonInput.value.trim() || "control-ui-stores-change",
        });
        const msg = t("sag.settings.stores.cutoverDone", {
          id: res.cutoverId,
          generation: String(res.generation),
        });
        cutoverStatus.textContent = msg;
        ui.flashNotice(msg, "ok");
        await load();
      },
    });
  });

  const retireLbl = el("label", undefined, "sag-checkbox");
  retireLbl.append(retireCheck, el("span", t("sag.settings.stores.retireUnused")));
  form.append(
    buildField(t("sag.settings.stores.storeKey"), keyInput),
    buildField(t("sag.settings.stores.storeLabel"), labelInput),
    buildField(t("sag.settings.stores.storeAgents"), agentsInput),
    buildField(t("sag.settings.stores.cutoverReason"), reasonInput),
    retireLbl,
    submitCutover,
  );
  cutoverCard.append(form, cutoverStatus);
  box.append(cutoverCard);

  // Conversation grants
  const grantsCard = el("section", undefined, "sag-panel");
  grantsCard.append(el("h4", t("sag.settings.stores.grantsTitle")));
  if (snap.grants.length === 0) {
    grantsCard.append(el("p", t("sag.settings.stores.noGrants"), "sag-muted"));
  } else {
    const grantList = el("ul", undefined, "sag-card-list");
    for (const g of snap.grants) {
      const li = el("li", undefined, "sag-card sag-grant-row");
      const info = el("div", undefined, "sag-item-header");
      info.append(
        el("code", g.sessionKey),
        chip(g.access),
        ...(g.note ? [el("span", g.note, "sag-muted")] : []),
      );
      const revokeBtn = button(
        t("sag.settings.stores.grantRevoke"),
        async () => {
          revokeBtn.disabled = true;
          try {
            await base.invoke("stores_grant", { action: "remove", sessionKey: g.sessionKey });
            ui.flashNotice(t("sag.settings.stores.grantRevoked", { sessionKey: g.sessionKey }), "ok");
            await load();
          } catch (err) {
            ui.flashNotice(ui.errorText(err), "error");
            revokeBtn.disabled = false;
          }
        },
        "sag-button sag-quiet",
      );
      li.append(info, revokeBtn);
      grantList.append(li);
    }
    grantsCard.append(grantList);
  }

  const grantForm = el("form", undefined, "sag-inline-form");
  const sessionInput = el("input");
  sessionInput.placeholder = "agent:main:slack:C100";
  const accessSel = el("select");
  for (const [val, txt] of [
    ["read", t("sag.settings.stores.grantRead")],
    ["read-write", t("sag.settings.stores.grantReadWrite")],
  ] as const) {
    const opt = el("option", txt);
    opt.value = val;
    accessSel.append(opt);
  }
  const noteInput = el("input");
  noteInput.placeholder = t("sag.settings.stores.grantNote");
  const grantBtn = button(
    t("sag.settings.stores.grantAdd"),
    () => grantForm.requestSubmit(),
    "sag-button",
  );
  grantBtn.type = "submit";
  grantForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const sk = sessionInput.value.trim();
    if (!sk) return;
    try {
      await base.invoke("stores_grant", {
        action: "set",
        sessionKey: sk,
        access: accessSel.value as "read" | "read-write",
        ...(noteInput.value.trim() ? { note: noteInput.value.trim() } : {}),
      });
      ui.flashNotice(t("sag.settings.stores.grantSaved", { sessionKey: sk }), "ok");
      await load();
    } catch (err) {
      ui.flashNotice(ui.errorText(err), "error");
    }
  });
  grantForm.append(sessionInput, accessSel, noteInput, grantBtn);
  grantsCard.append(grantForm);
  box.append(grantsCard);

  return box;
}

function renderScoringSection(
  ui: SagUiController,
  snap: SettingsSnapshot,
): HTMLElement {
  const { base, load } = ui;
  const cfg = snap.config;
  const box = el("div", undefined, "sag-settings-pane");
  box.append(el("h3", t("sag.settings.sections.scoring")));

  const statusCard = el("section", undefined, "sag-panel");
  statusCard.append(
    el("h4", t("sag.settings.scoring.statusTitle")),
    el(
      "div",
      undefined,
      "sag-inline-facts",
    ),
  );
  const statusFacts = statusCard.querySelector(".sag-inline-facts")!;
  statusFacts.append(
    chip(`Provider: ${snap.scoringStatus.provider}`),
    chip(`Backend: ${snap.scoringStatus.backend}`),
    chip(
      snap.scoringStatus.degraded ? "Degraded (BM25)" : "Healthy",
      snap.scoringStatus.degraded ? "sag-chip sag-chip-warning" : "sag-chip",
    ),
  );
  if (snap.scoringStatus.degradedReason) {
    statusCard.append(el("p", snap.scoringStatus.degradedReason, "sag-muted"));
  }
  box.append(statusCard);

  // Scoring + Library editable form
  const formCard = el("section", undefined, "sag-panel");
  const form = el("form", undefined, "sag-form-grid");

  const providerSel = el("select");
  providerSel.name = "scoringProvider";
  for (const p of ["auto", "host-decisions", "rerank-http", "jev-http", "bm25-only"] as const) {
    const opt = el("option", p);
    opt.value = p;
    opt.selected = cfg.scoring.provider === p;
    providerSel.append(opt);
  }

  const baseUrlInput = el("input");
  baseUrlInput.name = "scoringBaseUrl";
  baseUrlInput.value = cfg.scoring.baseUrl ?? "";
  baseUrlInput.placeholder = "http://127.0.0.1:8000";

  const pathInput = el("input");
  pathInput.name = "scoringPath";
  pathInput.value = cfg.scoring.path ?? "";
  pathInput.placeholder = "/v1/rerank";

  const modelInput = el("input");
  modelInput.name = "scoringModel";
  modelInput.value = cfg.scoring.model ?? "";
  modelInput.placeholder = "BAAI/bge-reranker-v2-m3";

  // Secret safety: NEVER display saved plaintext API keys in input value or attributes!
  const apiKeyConfigured = Boolean(
    cfg.scoring.hasApiKey ||
      (cfg.scoring as { apiKeyConfigured?: boolean }).apiKeyConfigured,
  );
  const apiKeyStatus = chip(
    apiKeyConfigured
      ? t("sag.settings.scoring.apiKeyConfigured")
      : t("sag.settings.scoring.apiKeyNotConfigured"),
    apiKeyConfigured ? "sag-chip sag-chip-accent" : "sag-chip sag-chip-muted",
  );
  apiKeyStatus.dataset.testid = "scoring-api-key-status";

  const apiKeyInput = el("input");
  apiKeyInput.type = "password";
  apiKeyInput.name = "scoringApiKey";
  apiKeyInput.autocomplete = "new-password";
  apiKeyInput.value = "";
  apiKeyInput.placeholder = t("sag.settings.scoring.apiKeyPlaceholder");

  const clearKeyCheck = el("input");
  clearKeyCheck.type = "checkbox";
  clearKeyCheck.name = "clearScoringApiKey";
  const clearKeyLbl = el("label", undefined, "sag-checkbox");
  clearKeyLbl.append(clearKeyCheck, el("span", t("sag.settings.scoring.clearApiKey")));

  const privateNetCheck = el("input");
  privateNetCheck.type = "checkbox";
  privateNetCheck.checked = cfg.scoring.allowPrivateNetwork;
  const privateNetLbl = el("label", undefined, "sag-checkbox");
  privateNetLbl.append(privateNetCheck, el("span", t("sag.settings.scoring.allowPrivateNetwork")));

  const timeoutInput = el("input");
  timeoutInput.type = "number";
  timeoutInput.min = "100";
  timeoutInput.max = "120000";
  timeoutInput.value = String(cfg.scoring.timeoutMs);

  const concurrencyInput = el("input");
  concurrencyInput.type = "number";
  concurrencyInput.min = "1";
  concurrencyInput.max = "32";
  concurrencyInput.value = String(cfg.scoring.maxConcurrency);

  const budgetInput = el("input");
  budgetInput.type = "number";
  budgetInput.min = "500";
  budgetInput.max = "512000";
  budgetInput.value = String(cfg.scoring.batchTokenBudget);

  // Library settings
  const maxUploadInput = el("input");
  maxUploadInput.name = "libraryMaxUploadBytes";
  maxUploadInput.type = "number";
  maxUploadInput.min = "1024";
  maxUploadInput.max = "1073741824";
  maxUploadInput.value = String(cfg.library.maxUploadBytes);

  const chunkCharsInput = el("input");
  chunkCharsInput.name = "libraryChunkChars";
  chunkCharsInput.type = "number";
  chunkCharsInput.min = "400";
  chunkCharsInput.max = "12000";
  chunkCharsInput.value = String(cfg.library.chunkChars);

  const overlapCharsInput = el("input");
  overlapCharsInput.name = "libraryOverlapChars";
  overlapCharsInput.type = "number";
  overlapCharsInput.min = "0";
  overlapCharsInput.max = "1000";
  overlapCharsInput.value = String(cfg.library.overlapChars);

  const testResultEl = el("p", "", "sag-status-note");
  testResultEl.setAttribute("role", "status");

  const collectScoringDraft = () => {
    const newKey = apiKeyInput.value.trim();
    return {
      provider: providerSel.value as SettingsSnapshot["config"]["scoring"]["provider"],
      baseUrl: baseUrlInput.value.trim(),
      path: pathInput.value.trim(),
      model: modelInput.value.trim(),
      ...(newKey ? { apiKey: newKey } : {}),
      ...(clearKeyCheck.checked ? { clearApiKey: true } : {}),
      allowPrivateNetwork: privateNetCheck.checked,
      timeoutMs: parseFiniteIntInput(timeoutInput, cfg.scoring.timeoutMs),
      maxConcurrency: parseFiniteIntInput(concurrencyInput, cfg.scoring.maxConcurrency),
      batchTokenBudget: parseFiniteIntInput(budgetInput, cfg.scoring.batchTokenBudget),
    };
  };

  const testBtn = button(
    t("sag.settings.scoring.testConnection"),
    async () => {
      testBtn.disabled = true;
      testResultEl.className = "sag-status-note";
      testResultEl.textContent = t("sag.settings.scoring.testing");
      try {
        const draft = collectScoringDraft();
        const res = await base.invoke("scorer_test", {
          scoring: {
            provider: draft.provider,
            baseUrl: draft.baseUrl,
            path: draft.path,
            model: draft.model,
            ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
            ...(draft.clearApiKey ? { clearApiKey: true } : {}),
            allowPrivateNetwork: draft.allowPrivateNetwork,
            timeoutMs: draft.timeoutMs,
          },
        });
        testResultEl.textContent = res.ok
          ? t("sag.settings.scoring.testResultOk", {
              backend: res.backend,
              ms: String(Math.round(res.latencyMs)),
            })
          : t("sag.settings.scoring.testResultDegraded", {
              backend: res.backend,
              ms: String(Math.round(res.latencyMs)),
              reason: res.degradedReason ?? "-",
            });
      } catch (err) {
        testResultEl.className = "sag-error";
        testResultEl.textContent = ui.errorText(err);
      } finally {
        testBtn.disabled = false;
      }
    },
    "sag-button",
  );
  testBtn.dataset.action = "scorer-test";

  const saveBtn = button(
    t("sag.settings.scoring.saveSettings"),
    () => form.requestSubmit(),
    "sag-button sag-button-primary",
  );
  saveBtn.type = "submit";
  saveBtn.dataset.action = "settings-save";

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    saveBtn.disabled = true;
    testResultEl.className = "sag-status-note";
    try {
      const scoring = collectScoringDraft();
      await base.invoke("settings_update", {
        scoring,
        library: {
          maxUploadBytes: parseFiniteIntInput(maxUploadInput, cfg.library.maxUploadBytes),
          chunkChars: parseFiniteIntInput(chunkCharsInput, cfg.library.chunkChars),
          overlapChars: parseFiniteIntInput(overlapCharsInput, cfg.library.overlapChars),
        },
        reason: "control-ui-settings-update",
      });
      apiKeyInput.value = "";
      clearKeyCheck.checked = false;
      const savedMsg = t("sag.settings.scoring.saved");
      testResultEl.textContent = savedMsg;
      ui.flashNotice(savedMsg, "ok");
      await load();
    } catch (err) {
      const errMsg = ui.errorText(err);
      testResultEl.className = "sag-error";
      testResultEl.textContent = errMsg;
      ui.flashNotice(errMsg, "error");
    } finally {
      saveBtn.disabled = false;
    }
  });

  const apiKeyField = buildField(t("sag.settings.scoring.apiKey"), apiKeyInput);
  apiKeyField.append(apiKeyStatus);

  form.append(
    buildField(t("sag.settings.scoring.provider"), providerSel),
    buildField(t("sag.settings.scoring.baseUrl"), baseUrlInput),
    buildField(t("sag.settings.scoring.path"), pathInput),
    buildField(t("sag.settings.scoring.model"), modelInput),
    apiKeyField,
    clearKeyLbl,
    privateNetLbl,
    buildField(t("sag.settings.scoring.timeoutMs"), timeoutInput),
    buildField(t("sag.settings.scoring.maxConcurrency"), concurrencyInput),
    buildField(t("sag.settings.scoring.batchTokenBudget"), budgetInput),
    el("h4", t("sag.settings.scoring.libraryTitle")),
    buildField(t("sag.settings.scoring.maxUploadBytes"), maxUploadInput),
    buildField(t("sag.settings.scoring.chunkChars"), chunkCharsInput),
    buildField(t("sag.settings.scoring.overlapChars"), overlapCharsInput),
  );

  const actions = el("div", undefined, "sag-actions");
  actions.append(testBtn, saveBtn);
  formCard.append(form, actions, testResultEl);
  box.append(formCard);

  // Mount bases & OCR summary
  const infoCard = el("section", undefined, "sag-panel");
  infoCard.append(
    el("h4", t("sag.settings.scoring.allowedMountBases")),
    el(
      "p",
      cfg.library.allowedMountBases.length > 0
        ? cfg.library.allowedMountBases.join(", ")
        : t("sag.settings.scoring.unrestrictedMounts"),
      "sag-muted",
    ),
    el("h4", t("sag.settings.scoring.ocrTitle")),
    el(
      "p",
      `enabled=${String(cfg.library.ocr.enabled)} · provider=${cfg.library.ocr.provider} · key=${cfg.library.ocr.hasApiKey ? t("sag.settings.scoring.apiKeyConfigured") : t("sag.settings.scoring.apiKeyNotConfigured")}`,
      "sag-muted",
    ),
  );
  box.append(infoCard, renderMountedRootsEditor(ui, cfg.library.mountedRoots));

  return box;
}

function renderVocabSection(ui: SagUiController): HTMLElement {
  const { s, navigate, load } = ui;
  const box = el("div", undefined, "sag-settings-pane");
  box.append(
    el("h3", t("sag.settings.vocab.title")),
    el("p", t("sag.settings.vocab.subtitle"), "sag-muted"),
  );

  const primCard = el("section", undefined, "sag-panel");
  primCard.append(el("h4", t("sag.settings.vocab.primitivesTitle")));
  const list = el("ul", undefined, "sag-card-list");
  for (const row of PRIMITIVE_TYPES) {
    const li = el("li", undefined, "sag-card sag-vocab-row");
    li.append(el("strong", t(`sag.browse.primitives.${row.primitive}`)));
    const chips = el("div", undefined, "sag-inline-facts");
    for (const typeName of row.types) {
      chips.append(
        button(
          typeName,
          () => {
            s.kind = typeName === "claim" ? "claim" : "page";
            s.type = typeName === "claim" ? "" : typeName;
            s.primitive = row.primitive;
            s.offset = 0;
            navigate("browse");
            void load();
          },
          "sag-chip sag-chip-button",
        ),
      );
    }
    li.append(chips);
    list.append(li);
  }
  primCard.append(list);

  const claimCard = el("section", undefined, "sag-panel");
  claimCard.append(el("h4", t("sag.settings.vocab.claimKindsTitle")));
  const claimRow = el("div", undefined, "sag-inline-facts");
  for (const ck of CLAIM_KINDS) {
    claimRow.append(chip(ck));
  }
  claimCard.append(claimRow);

  box.append(primCard, claimCard);
  return box;
}

function renderStatusSection(
  ui: SagUiController,
  snap: SettingsSnapshot,
  statusRes: FeatureOutput<FullOutputContract, "status">,
): HTMLElement {
  const { feature, viewedAgent, load } = ui;
  const box = el("div", undefined, "sag-settings-pane");
  box.append(el("h3", t("sag.settings.sections.status")));

  const vaultCard = el("section", undefined, "sag-panel");
  vaultCard.append(
    el("h4", t("sag.settings.status.vaultTitle")),
    el(
      "p",
      `Store: ${statusRes.storeKey} · Vault: ${statusRes.vaultId ?? "-"} · Scope: ${statusRes.scope} · Active: ${statusRes.recordCounts.active}/${statusRes.recordCounts.total} · Writes: ${String(statusRes.writesEnabled)}`,
    ),
    el(
      "p",
      `Git: ${statusRes.git.state} (pending=${statusRes.git.pending}) — ${statusRes.git.message}`,
      "sag-muted",
    ),
    el(
      "p",
      `Pending mutations: ${statusRes.pendingMutations} · Conflicts: ${statusRes.conflictMutations} · Ontology: ${statusRes.ontologyFingerprint?.slice(0, 12) ?? "-"}`,
      "sag-muted",
    ),
  );

  const libCard = el("section", undefined, "sag-panel");
  libCard.append(
    el("h4", t("sag.settings.status.libraryTitle")),
    el(
      "p",
      `Files: ${snap.libraryStats.fileCount} (ready=${snap.libraryStats.readyCount}, needs_ocr=${snap.libraryStats.needsOcrCount}, error=${snap.libraryStats.errorCount}) · Mounts: ${snap.libraryStats.mountedRootCount} · Max upload: ${fileSize(snap.config.library.maxUploadBytes)}`,
    ),
  );

  const maintCard = el("section", undefined, "sag-panel");
  const actionStatus = el("p", "", "sag-status-note");
  const actionsRow = el("div", undefined, "sag-actions");
  for (const [labelKey, actionName] of [
    ["sag.settings.status.syncIndex", "sync_index"],
    ["sag.settings.status.reconcileAll", "reconcile_anchors"],
    ["sag.settings.status.rescanLibrary", "rescan_library"],
  ] as const) {
    actionsRow.append(
      button(
        t(labelKey),
        async () => {
          actionStatus.textContent = t("sag.common.loading");
          try {
            await feature.invoke("agent_action", {
              agentId: viewedAgent(),
              action: actionName,
            });
            const msg = t("sag.settings.status.actionDone", { action: actionName });
            actionStatus.textContent = msg;
            ui.flashNotice(msg, "ok");
            void load(true);
          } catch (err) {
            const errMsg = ui.errorText(err);
            actionStatus.textContent = errMsg;
            ui.flashNotice(errMsg, "error");
          }
        },
        "sag-button",
      ),
    );
  }
  maintCard.append(el("h4", t("sag.settings.status.maintenanceActions")), actionsRow, actionStatus);

  const issuesCard = el("section", undefined, "sag-panel");
  issuesCard.append(el("h4", t("sag.settings.status.issuesTitle")));
  if (statusRes.issues.length === 0) {
    issuesCard.append(el("p", t("sag.settings.status.noIssues"), "sag-muted"));
  } else {
    const issueList = el("ul", undefined, "sag-card-list");
    for (const iss of statusRes.issues) {
      issueList.append(el("li", `${iss.code}: ${iss.path} — ${iss.message}`, "sag-card"));
    }
    issuesCard.append(issueList);
  }

  box.append(vaultCard, libCard, maintCard, issuesCard);
  return box;
}

/** Render the 5-section Settings workspace (`stores`, `scoring`, `vocab`, `status`, `maintenance`). */
export async function renderSettingsView(
  ui: SagUiController,
  gen: number,
  target: HTMLElement,
): Promise<void> {
  const { s, base, feature, live, openSettings } = ui;

  const [settingsSnap, storesSnap, statusRes, maintenanceRes] = await Promise.all([
    feature.invoke("settings_snapshot", {}),
    base.invoke("stores_snapshot", {}),
    s.settingsSection === "status" ? feature.invoke("status", {}) : Promise.resolve(undefined),
    s.settingsSection === "maintenance"
      ? feature.invoke("maintenance_status", {})
      : Promise.resolve(undefined),
  ]);
  if (!live(gen)) {
    return;
  }
  s.storesSnapshot = storesSnap;

  const shell = el("section", undefined, "sag-settings");
  const nav = el("nav", undefined, "sag-settings-nav");
  nav.setAttribute("aria-label", t("sag.settings.heading"));
  nav.append(el("h2", t("sag.settings.heading")));

  const sections: ReadonlyArray<
    [SagSettingsSection, "users" | "settings" | "book" | "activity" | "calendarClock"]
  > = [
    ["stores", "users"],
    ["scoring", "settings"],
    ["vocab", "book"],
    ["status", "activity"],
    ["maintenance", "calendarClock"],
  ];

  for (const [sec, glyph] of sections) {
    const btn = button("", () => openSettings(sec), "sag-settings-link");
    btn.dataset.section = sec;
    btn.append(icon(glyph, 15), el("span", t(`sag.settings.sections.${sec}`)));
    if (sec === s.settingsSection) {
      btn.setAttribute("aria-current", "page");
    }
    nav.append(btn);
  }

  let bodyNode: HTMLElement;
  if (s.settingsSection === "stores") {
    bodyNode = renderStoresSection(ui, storesSnap);
  } else if (s.settingsSection === "scoring") {
    bodyNode = renderScoringSection(ui, settingsSnap);
  } else if (s.settingsSection === "vocab") {
    bodyNode = renderVocabSection(ui);
  } else if (s.settingsSection === "maintenance") {
    bodyNode = renderMaintenanceSection(ui, maintenanceRes!);
  } else {
    bodyNode = renderStatusSection(ui, settingsSnap, statusRes!);
  }

  shell.append(nav, bodyNode);
  target.replaceChildren(shell);
}
