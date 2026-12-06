import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../../browser-contract.js";
import { FEATURE_BUDGET } from "../../feature-budget.js";
import { openAskDialog } from "../ask-dialog.js";
import { button, chip, el, fileSize, formatDate, showConfirmDialog } from "../dom.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import type { SagUiController } from "../view-frame.js";

const UPLOAD_CHUNK_RAW_BYTES = 36 * 1024; // 36 KiB raw => 48 KiB Base64 max
const PREVIEW_LINE_WINDOW = 120;
const LIBRARY_LIST_LIMIT = Math.min(100, FEATURE_BUDGET.maxVisualRows);

type LibraryFile = FeatureOutput<FullOutputContract, "library_list">["files"][number];
type MountedRootCfg = FeatureOutput<FullOutputContract, "settings_snapshot">["config"]["library"]["mountedRoots"][number];
type LiveMountInfo = FeatureOutput<FullOutputContract, "library_list">["mountedRoots"][number];

function parseExcludeGlobs(raw: string): string[] {
  return raw
    .split(/[,\r\n]+/)
    .map((g) => g.trim())
    .filter(Boolean);
}

/** Shared read-only mountedRoots manager with risk confirmation dialog. */
export function renderMountedRootsEditor(
  ui: SagUiController,
  configuredRoots: readonly MountedRootCfg[],
  liveMountsById?: ReadonlyMap<string, LiveMountInfo>,
): HTMLElement {
  const { base, load } = ui;
  const mountCard = el("section", undefined, "sag-panel");
  const mountHead = el("div", undefined, "sag-panel-header");
  const rescanStatus = el("span", "", "sag-muted");
  const rescanBtn = button(
    t("sag.library.rescanNow"),
    async () => {
      rescanBtn.disabled = true;
      rescanStatus.textContent = t("sag.library.rescanning");
      try {
        const res = await base.invoke("library_rescan", {});
        const msg = t("sag.library.rescanDone", {
          roots: String(res.scannedRoots),
          indexed: String(res.indexedFiles),
          removed: String(res.removedFiles),
        });
        rescanStatus.textContent = msg;
        ui.flashNotice(msg, "ok");
        void load(true);
      } catch (err) {
        const errMsg = ui.errorText(err);
        rescanStatus.textContent = errMsg;
        ui.flashNotice(errMsg, "error");
      } finally {
        rescanBtn.disabled = false;
      }
    },
    "sag-button",
  );
  rescanBtn.prepend(icon("refresh", 14));
  mountHead.append(el("h3", t("sag.library.mountedHeading")), rescanBtn);
  mountCard.append(mountHead, rescanStatus);

  const saveMountedRoots = (nextRoots: MountedRootCfg[]) => {
    showConfirmDialog(ui.root, {
      title: t("sag.library.mountConfirmTitle"),
      body: t("sag.library.mountConfirmBody"),
      onConfirm: async () => {
        await base.invoke("settings_update", {
          library: { mountedRoots: nextRoots },
          reason: "control-ui-mounted-roots",
        });
        ui.flashNotice(t("sag.settings.scoring.saved"), "ok");
        await load();
      },
    });
  };

  if (configuredRoots.length > 0) {
    const mountList = el("ul", undefined, "sag-mount-list");
    for (const mr of configuredRoots) {
      const liveInfo = liveMountsById?.get(mr.id);
      const item = el("li", undefined, "sag-mount-row");
      const info = el("div");
      info.append(
        el("strong", mr.label ? `${mr.label} (${mr.id})` : mr.id),
        el("code", mr.path),
      );
      const badges = el("div", undefined, "sag-inline-facts");
      badges.append(chip(mr.enabled ? t("sag.common.enabled") : t("sag.common.disabled")));
      if (liveInfo) {
        badges.append(
          chip(
            liveInfo.reachable ? t("sag.library.reachable") : t("sag.library.unreachable"),
            liveInfo.reachable ? "sag-chip" : "sag-chip sag-chip-warning",
          ),
        );
      }
      const rowActions = el("div", undefined, "sag-actions");
      rowActions.append(
        button(
          mr.enabled ? t("sag.common.disabled") : t("sag.common.enabled"),
          () => {
            const next = configuredRoots.map((entry) =>
              entry.id === mr.id ? { ...entry, enabled: !entry.enabled } : entry,
            );
            saveMountedRoots(next);
          },
          "sag-button sag-quiet",
        ),
        button(
          t("sag.common.delete"),
          () => {
            const next = configuredRoots.filter((entry) => entry.id !== mr.id);
            saveMountedRoots(next);
          },
          "sag-button sag-quiet",
        ),
      );
      item.append(info, badges, rowActions);
      mountList.append(item);
    }
    mountCard.append(mountList);
  }

  const addMountForm = el("form", undefined, "sag-mount-form");
  const idInput = el("input");
  idInput.name = "mountId";
  idInput.placeholder = t("sag.library.mountId");
  const pathInput = el("input");
  pathInput.name = "mountPath";
  pathInput.placeholder = t("sag.library.mountPath");
  const labelInput = el("input");
  labelInput.name = "mountLabel";
  labelInput.placeholder = t("sag.library.mountLabel");
  const excludesInput = el("input");
  excludesInput.name = "mountExcludes";
  excludesInput.placeholder = t("sag.library.mountExcludes");
  let excludesEdited = false;
  const markExcludesEdited = () => {
    excludesEdited = true;
  };
  excludesInput.addEventListener("input", markExcludesEdited);
  excludesInput.addEventListener("change", markExcludesEdited);

  const addMountBtn = button(
    t("sag.library.addMount"),
    () => addMountForm.requestSubmit(),
    "sag-button",
  );
  addMountBtn.type = "submit";
  addMountBtn.dataset.action = "add-mount-root";
  addMountForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const idVal = idInput.value.trim();
    const pathVal = pathInput.value.trim();
    if (!idVal || !pathVal) return;

    const existing = configuredRoots.find((r) => r.id === idVal);
    const rawExcludes = excludesInput.value.trim();
    const excludeGlobs = rawExcludes
      ? parseExcludeGlobs(rawExcludes)
      : excludesEdited
        ? []
        : existing
          ? [...existing.excludeGlobs]
          : [];
    const labelVal = labelInput.value.trim() || existing?.label;
    const updated: MountedRootCfg = {
      id: idVal,
      path: pathVal,
      ...(labelVal ? { label: labelVal } : {}),
      ...(existing?.stores !== undefined ? { stores: [...existing.stores] } : {}),
      ...(existing?.agents !== undefined ? { agents: [...existing.agents] } : {}),
      excludeGlobs,
      enabled: existing ? existing.enabled : true,
    };
    const next: MountedRootCfg[] = existing
      ? configuredRoots.map((r) => (r.id === idVal ? updated : r))
      : [...configuredRoots, updated];
    saveMountedRoots(next);
  });
  addMountForm.append(idInput, pathInput, labelInput, excludesInput, addMountBtn);
  mountCard.append(addMountForm);
  return mountCard;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const SLICE = 8192;
  let binary = "";
  for (let i = 0; i < bytes.length; i += SLICE) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + SLICE));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function makeRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ui-up-${crypto.randomUUID()}`;
  }
  return `ui-up-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Upload a browser `File` sequentially in <= 48 KiB Base64 chunks via `library_upload`. */
export async function uploadFileInChunks(
  ui: SagUiController,
  file: File,
  stores: string[] | undefined,
  onProgress: (percent: number) => void,
): Promise<void> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const requestId = makeRequestId();
  const total = buf.byteLength;
  const mediaType = file.type || undefined;

  if (total === 0) {
    onProgress(50);
    await ui.feature.invoke("library_upload", {
      requestId,
      filename: file.name,
      ...(mediaType ? { mediaType } : {}),
      offset: 0,
      data: "",
      final: true,
      ...(stores && stores.length > 0 ? { stores } : {}),
    });
    onProgress(100);
    return;
  }

  for (let offset = 0; offset < total; offset += UPLOAD_CHUNK_RAW_BYTES) {
    const end = Math.min(total, offset + UPLOAD_CHUNK_RAW_BYTES);
    const chunk = buf.subarray(offset, end);
    const isFinal = end >= total;
    await ui.feature.invoke("library_upload", {
      requestId,
      filename: file.name,
      ...(mediaType ? { mediaType } : {}),
      offset,
      data: uint8ToBase64(chunk),
      final: isFinal,
      ...(stores && stores.length > 0 ? { stores } : {}),
    });
    onProgress(Math.round((end / total) * 100));
  }
}

/** Render the shared external Library workspace (upload, mounts, preview, crystallize). */
export async function renderLibraryView(
  ui: SagUiController,
  gen: number,
  target: HTMLElement,
): Promise<void> {
  const { s, base, feature, live, load } = ui;

  const [listOutcome, settingsRes] = await Promise.all([
    feature
      .invoke("library_list", { limit: LIBRARY_LIST_LIMIT, offset: 0 })
      .then((data) => ({ ok: true as const, data }))
      .catch((error: unknown) => ({ ok: false as const, error })),
    feature.invoke("settings_snapshot", {}),
  ]);
  if (!live(gen)) {
    return;
  }
  const listRes = listOutcome.ok
    ? listOutcome.data
    : { files: [], mountedRoots: [], total: 0, offset: 0, nextOffset: null };

  const root = el("section", undefined, "sag-library");
  root.append(el("h2", t("sag.library.heading"), "sag-section-title"));

  const maxUploadBytes = settingsRes.config.library.maxUploadBytes;
  const configuredRoots: MountedRootCfg[] = settingsRes.config.library.mountedRoots;
  const liveMountsById = new Map(listRes.mountedRoots.map((m) => [m.id, m]));
  const activeStores = s.storesSnapshot?.stores.filter((st) => st.status === "active") ?? [];

  // 1) Upload Zone
  const uploadCard = el("section", undefined, "sag-panel");
  uploadCard.append(
    el("h3", t("sag.library.uploadTitle")),
    el("p", t("sag.library.uploadHint", { maxSize: fileSize(maxUploadBytes) }), "sag-muted"),
  );

  const selectedStores = new Set<string>();
  let restrictStores = false;
  const visBox = el("div", undefined, "sag-visibility-box");
  visBox.append(el("span", t("sag.library.visibilityLabel"), "sag-field-label"));

  const allRadio = el("input");
  allRadio.type = "radio";
  allRadio.name = "sag-lib-vis";
  allRadio.checked = true;
  const someRadio = el("input");
  someRadio.type = "radio";
  someRadio.name = "sag-lib-vis";

  const storeChecks = el("div", undefined, "sag-chip-checks");
  storeChecks.hidden = true;
  for (const st of activeStores) {
    const lbl = el("label", undefined, "sag-checkbox");
    const cb = el("input");
    cb.type = "checkbox";
    cb.value = st.storeKey;
    cb.addEventListener("change", () => {
      if (cb.checked) selectedStores.add(st.storeKey);
      else selectedStores.delete(st.storeKey);
    });
    lbl.append(cb, el("span", st.label ? `${st.label} (${st.storeKey})` : st.storeKey));
    storeChecks.append(lbl);
  }

  const syncVisMode = () => {
    restrictStores = someRadio.checked;
    storeChecks.hidden = !restrictStores;
  };
  allRadio.addEventListener("change", syncVisMode);
  someRadio.addEventListener("change", syncVisMode);

  const allLbl = el("label", undefined, "sag-checkbox");
  allLbl.append(allRadio, el("span", t("sag.library.visibilityAllPrivate")));
  const someLbl = el("label", undefined, "sag-checkbox");
  someLbl.append(someRadio, el("span", t("sag.library.visibilitySelected")));
  visBox.append(allLbl);
  if (activeStores.length > 0) {
    visBox.append(someLbl, storeChecks);
  }

  const dropzone = el("div", undefined, "sag-dropzone");
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.hidden = true;
  const pickBtn = button(t("sag.library.chooseFile"), () => fileInput.click(), "sag-button");
  pickBtn.prepend(icon("upload", 15));
  const uploadStatus = el("p", "", "sag-status-note");
  uploadStatus.setAttribute("role", "status");
  const progressBar = el("progress");
  progressBar.max = 100;
  progressBar.value = 0;
  progressBar.hidden = true;

  const handleFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (file.size > maxUploadBytes) {
      uploadStatus.textContent = t("sag.library.uploadTooLarge", {
        maxSize: fileSize(maxUploadBytes),
      });
      uploadStatus.className = "sag-error";
      return;
    }
    progressBar.hidden = false;
    progressBar.value = 0;
    uploadStatus.className = "sag-status-note";
    uploadStatus.textContent = t("sag.library.uploading", { filename: file.name, percent: "0" });
    try {
      const targetStores = restrictStores ? [...selectedStores] : undefined;
      await uploadFileInChunks(ui, file, targetStores, (pct) => {
        progressBar.value = pct;
        uploadStatus.textContent = t("sag.library.uploading", {
          filename: file.name,
          percent: String(pct),
        });
      });
      const doneMsg = t("sag.library.uploadComplete", { filename: file.name });
      uploadStatus.textContent = doneMsg;
      ui.flashNotice(doneMsg, "ok");
      void load(true);
    } catch (err) {
      const errMsg = t("sag.library.uploadFailed", { error: ui.errorText(err) });
      uploadStatus.textContent = errMsg;
      uploadStatus.className = "sag-error";
      ui.flashNotice(errMsg, "error");
    } finally {
      fileInput.value = "";
    }
  };

  fileInput.addEventListener("change", () => void handleFiles(fileInput.files));
  dropzone.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dropzone.classList.add("sag-dropzone-active");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("sag-dropzone-active"));
  dropzone.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dropzone.classList.remove("sag-dropzone-active");
    void handleFiles(ev.dataTransfer?.files ?? null);
  });
  dropzone.append(pickBtn, el("span", t("sag.library.dropHere"), "sag-muted"), fileInput);
  uploadCard.append(visBox, dropzone, progressBar, uploadStatus);
  root.append(uploadCard);

  // 2) Mounted Roots & Rescan
  root.append(renderMountedRootsEditor(ui, configuredRoots, liveMountsById));

  // 3) Segmented Preview Area & File List
  const previewCard = el("section", undefined, "sag-panel sag-library-preview");
  previewCard.hidden = true;
  root.append(previewCard);

  const openPreview = async (file: LibraryFile, startLine = 1) => {
    previewCard.hidden = false;
    previewCard.replaceChildren(el("p", t("sag.common.loading"), "sag-muted"));
    try {
      const win = await feature.invoke("library_read", {
        fileId: file.fileId,
        startLine,
        endLine: startLine + PREVIEW_LINE_WINDOW - 1,
        maxChars: 8000,
      });
      previewCard.replaceChildren();
      const header = el("div", undefined, "sag-panel-header");
      header.append(
        el("h3", `${t("sag.library.previewHeading")}: ${win.filename}`),
        button(
          t("sag.library.crystallize"),
          () =>
            openAskDialog(ui, {
              sourceKind: "library",
              fileId: win.fileId,
              title: win.filename,
              path: win.path,
              sha256: win.sha256,
              startLine: win.startLine,
              endLine: win.endLine,
              mode: "crystallize",
            }),
          "sag-button sag-button-primary",
        ),
      );
      previewCard.append(header);
      if (win.stale) {
        previewCard.append(el("p", t("sag.library.previewStale"), "sag-warning-banner"));
      }
      previewCard.append(
        el(
          "p",
          t("sag.library.previewLineRange", {
            start: String(win.startLine),
            end: String(win.endLine),
            total: String(win.totalLines),
          }),
          "sag-muted",
        ),
        el("pre", win.text, "sag-code-preview"),
      );
      const nav = el("div", undefined, "sag-actions");
      const prevWinBtn = button(
        t("sag.library.prevWindow"),
        () => void openPreview(file, Math.max(1, win.startLine - PREVIEW_LINE_WINDOW)),
        "sag-button sag-quiet",
      );
      prevWinBtn.disabled = win.startLine <= 1;
      const nextWinBtn = button(
        t("sag.library.nextWindow"),
        () => void openPreview(file, win.endLine + 1),
        "sag-button sag-quiet",
      );
      nextWinBtn.disabled = win.endLine >= win.totalLines;
      nav.append(
        prevWinBtn,
        nextWinBtn,
        button(t("sag.library.closePreview"), () => {
          previewCard.hidden = true;
          s.selectedFileId = "";
        }, "sag-button sag-quiet"),
      );
      previewCard.append(nav);
    } catch (err) {
      previewCard.replaceChildren(el("p", ui.errorText(err), "sag-error"));
    }
  };

  // 4) File List + Local Filters
  const filesSection = el("section", undefined, "sag-panel");
  const filterBar = el("div", undefined, "sag-browse-toolbar");
  const originSelect = el("select");
  originSelect.name = "libraryOriginFilter";
  originSelect.setAttribute("aria-label", t("sag.library.filterOrigin"));
  for (const [val, txt] of [
    ["", t("sag.common.all")],
    ["upload", t("sag.library.originUpload")],
    ["mounted", t("sag.library.originMounted")],
  ] as const) {
    const o = el("option", txt);
    o.value = val;
    o.selected = s.libraryOriginFilter === val;
    originSelect.append(o);
  }
  const statusSelect = el("select");
  statusSelect.name = "libraryStatusFilter";
  statusSelect.setAttribute("aria-label", t("sag.library.filterStatus"));
  for (const [val, txt] of [
    ["", t("sag.common.all")],
    ["ready", t("sag.library.statuses.ready")],
    ["needs_ocr", t("sag.library.statuses.needs_ocr")],
    ["error", t("sag.library.statuses.error")],
    ["pending", t("sag.library.statuses.pending")],
  ] as const) {
    const o = el("option", txt);
    o.value = val;
    o.selected = s.libraryStatusFilter === val;
    statusSelect.append(o);
  }
  filterBar.append(
    el("h3", `${t("sag.library.filesHeading")} (${listRes.total})`),
    originSelect,
    statusSelect,
  );
  const fileListEl = el("ul", undefined, "sag-card-list");

  const renderFiles = () => {
    const filtered = listRes.files.filter(
      (f) =>
        (!s.libraryOriginFilter || f.origin === s.libraryOriginFilter) &&
        (!s.libraryStatusFilter || f.parseStatus === s.libraryStatusFilter),
    );
    fileListEl.replaceChildren();
    if (!listOutcome.ok) {
      fileListEl.append(el("li", ui.errorText(listOutcome.error), "sag-error"));
      return;
    }
    if (filtered.length === 0) {
      fileListEl.append(el("li", t("sag.library.emptyFiles"), "sag-muted"));
      return;
    }
    for (const f of filtered) {
      const li = el("li", undefined, "sag-card sag-library-item");
      const info = el("div", undefined, "sag-item-main");
      const top = el("div", undefined, "sag-item-header");
      top.append(
        icon("fileText", 15),
        el("strong", f.filename),
        chip(f.origin === "upload" ? t("sag.library.originUpload") : t("sag.library.originMounted")),
        chip(f.format.toUpperCase(), "sag-chip sag-chip-muted"),
        chip(t(`sag.library.statuses.${f.parseStatus}`), `sag-chip sag-parse-${f.parseStatus}`),
        chip(
          f.stores.length > 0 ? f.stores.join(", ") : t("sag.library.allStoresTag"),
          "sag-chip sag-chip-muted",
        ),
      );
      const meta = el("div", undefined, "sag-item-meta sag-muted");
      meta.textContent = [
        f.relPath,
        fileSize(f.sizeBytes),
        f.pageCount ? `${f.pageCount}p` : "",
        formatDate(f.indexedAt ?? f.uploadedAt),
        f.issue ?? "",
      ]
        .filter(Boolean)
        .join(" · ");
      info.append(top, meta);

      const actions = el("div", undefined, "sag-actions");
      const previewBtn = button(
        t("sag.library.preview"),
        () => {
          s.selectedFileId = f.fileId;
          void openPreview(f, 1);
        },
        "sag-button sag-quiet",
      );
      previewBtn.dataset.action = "preview-file";

      const crystallizeBtn = button(
        t("sag.library.crystallize"),
        () =>
          openAskDialog(ui, {
            sourceKind: "library",
            fileId: f.fileId,
            title: f.filename,
            path: f.relPath,
            sha256: f.sha256,
            mode: "crystallize",
          }),
        "sag-button",
      );
      crystallizeBtn.dataset.action = "crystallize-file";
      crystallizeBtn.prepend(icon("spark", 14));

      actions.append(previewBtn, crystallizeBtn);

      if (f.origin === "upload") {
        const delBtn = button(
          t("sag.library.deleteUpload"),
          () => {
            showConfirmDialog(ui.root, {
              title: t("sag.library.deleteConfirmTitle"),
              body: t("sag.library.deleteConfirmBody", { filename: f.filename }),
              confirmLabel: t("sag.common.delete"),
              destructive: true,
              onConfirm: async () => {
                await base.invoke("library_delete", { fileId: f.fileId });
                if (s.selectedFileId === f.fileId) {
                  s.selectedFileId = "";
                  previewCard.hidden = true;
                }
                ui.flashNotice(t("sag.library.deleteDone", { filename: f.filename }), "ok");
                await load();
              },
            });
          },
          "sag-button sag-quiet",
        );
        actions.append(delBtn);
      }

      li.append(info, actions);
      fileListEl.append(li);
    }
  };

  originSelect.addEventListener("change", () => {
    s.libraryOriginFilter = originSelect.value as typeof s.libraryOriginFilter;
    renderFiles();
  });
  statusSelect.addEventListener("change", () => {
    s.libraryStatusFilter = statusSelect.value as typeof s.libraryStatusFilter;
    renderFiles();
  });

  renderFiles();
  filesSection.append(filterBar, fileListEl);
  root.append(filesSection);

  target.replaceChildren(root);

  if (s.selectedFileId) {
    const initialFile = listRes.files.find((f) => f.fileId === s.selectedFileId);
    if (initialFile) {
      void openPreview(initialFile, 1);
    }
  }
}
