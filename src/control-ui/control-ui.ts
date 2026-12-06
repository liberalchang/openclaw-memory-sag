import type { ControlUiHost, ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";
import { browserContract, type FullOutputContract } from "../browser-contract.js";
import { createFeatureClient, defineControlUiPlugin } from "../host-compat/browser-sdk.js";
import { coalesceChanges } from "./change-refresh.js";
import { button, chip, el } from "./dom.js";
import { bindLocale, onLocaleUpdated, t } from "./i18n/index.js";
import { icon } from "./icons.js";
import {
  locationKey,
  locationParams,
  readLocation,
  type SagSettingsSection,
  type SagTab,
} from "./location.js";
import { captureReadingState } from "./reading-state.js";
import { viewingClient } from "./store-view-client.js";
import {
  commitContent,
  createViewState,
  prepareLoading,
  showLoadingFailure,
  type HostViewContextLike,
  type SagUiController,
} from "./view-frame.js";
import { renderBrowseView } from "./views/browse-view.js";
import { renderDetailView } from "./views/detail-view.js";
import { renderExploreView } from "./views/explore-view.js";
import { renderLibraryView } from "./views/library-view.js";
import { renderRecentView } from "./views/recent-view.js";
import { renderScribesView } from "./views/scribes-view.js";
import { renderSearchView } from "./views/search-view.js";
import { registerSessionPanel } from "./views/session-panel.js";
import { renderSettingsView } from "./views/settings-view.js";

import "./control-ui.css";

function renderStoreBar(ui: SagUiController, slot: HTMLElement): void {
  const { s, agentDisplayName, viewedAgent } = ui;
  slot.replaceChildren();
  const snap = s.storesSnapshot;
  const activeAgent = viewedAgent();

  const bar = el("div", undefined, "sag-store-bar");
  const selectLabel = el("label", undefined, "sag-agent-select");
  selectLabel.append(el("span", t("sag.page.agentLabel")));
  const select = el("select");
  select.setAttribute("aria-label", t("sag.page.agentLabel"));

  const agentIds = new Set<string>([activeAgent]);
  if (snap?.defaultAgent) agentIds.add(snap.defaultAgent);
  for (const id of Object.keys(snap?.agentBindings ?? {})) agentIds.add(id);
  for (const row of s.context.host.agents?.rows ?? []) agentIds.add(row.id);

  for (const id of agentIds) {
    const opt = el("option", agentDisplayName(id));
    opt.value = id;
    opt.selected = id === activeAgent;
    select.append(opt);
  }

  select.addEventListener("change", () => {
    const nextAgent = select.value;
    if (nextAgent === activeAgent) return;
    s.viewing = nextAgent;
    s.agentId = nextAgent;
    s.expectedVault = "";
    s.scopeChecked = false;
    s.scopeMismatch = false;
    s.selectedId = "";
    s.selectedFileId = "";
    s.offset = 0;
    s.cursor = "";
    s.retainedViews.clear();
    ui.clearNotice();
    void ui.refresh(false);
  });

  selectLabel.append(select);
  bar.append(selectLabel);

  const storeKey = snap?.agentBindings?.[activeAgent] ?? s.statusSnapshot?.storeKey ?? "default";
  const storeMeta = snap?.stores.find((st) => st.storeKey === storeKey);
  const storeBadge = button(
    `${t("sag.page.storeLabel")}: ${storeMeta?.label ? `${storeMeta.label} (${storeKey})` : storeKey}`,
    () => ui.openSettings("stores"),
    "sag-store-pill",
  );
  bar.append(storeBadge);

  if (s.statusSnapshot) {
    bar.append(
      chip(
        s.statusSnapshot.canReadLibrary
          ? t("sag.page.canReadLibrary")
          : t("sag.page.libraryRestricted"),
        s.statusSnapshot.canReadLibrary ? "sag-chip" : "sag-chip sag-chip-warning",
      ),
    );
  }
  slot.append(bar);
}

function buildQuickSearchBar(ui: SagUiController): HTMLElement {
  const { s, feature, openRecord, openLibraryFile, navigate, load } = ui;
  const form = el("form", undefined, "sag-quick-search");
  const input = el("input");
  input.type = "search";
  input.maxLength = 200;
  input.value = s.query;
  input.placeholder = t("sag.page.searchPlaceholder");
  input.setAttribute("aria-label", t("sag.page.searchPlaceholder"));

  const suggestions = el("div", undefined, "sag-suggestions");
  suggestions.hidden = true;

  const submitBtn = button("", () => form.requestSubmit(), "sag-quick-search-btn");
  submitBtn.type = "submit";
  submitBtn.setAttribute("aria-label", t("sag.search.submit"));
  submitBtn.append(icon("search", 15));

  form.append(input, submitBtn, suggestions);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    s.query = input.value.trim();
    s.offset = 0;
    suggestions.hidden = true;
    suggestions.replaceChildren();
    navigate("search");
    void load();
  });

  input.addEventListener("input", () => {
    s.query = input.value;
    const token = ++s.suggestGeneration;
    if (s.suggestTimer) {
      clearTimeout(s.suggestTimer);
    }
    const q = s.query.trim();
    if (!q) {
      suggestions.hidden = true;
      suggestions.replaceChildren();
      return;
    }
    s.suggestTimer = setTimeout(() => {
      void feature
        .invoke("lookup", { query: q, scope: "all", limit: 10 })
        .then((res) => {
          if (s.disposed || token !== s.suggestGeneration || !form.isConnected) {
            return;
          }
          suggestions.replaceChildren();
          suggestions.hidden = false;
          suggestions.append(el("small", t("sag.search.suggestionsHeader"), "sag-eyebrow"));
          if (res.items.length === 0) {
            suggestions.append(el("p", t("sag.search.noSuggestions"), "sag-muted"));
            return;
          }
          for (const item of res.items) {
            const row = button(
              `${item.title} · ${item.path}`,
              () => {
                suggestions.hidden = true;
                if (item.sourceKind === "vault") {
                  openRecord(item.id);
                } else {
                  openLibraryFile(item.id);
                }
              },
              "sag-suggestion-item",
            );
            row.prepend(icon(item.sourceKind === "vault" ? "book" : "fileText", 14));
            suggestions.append(row);
          }
        })
        .catch(() => {});
    }, 200);
  });

  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ++s.suggestGeneration;
      suggestions.hidden = true;
      suggestions.replaceChildren();
    }
  });

  return form;
}

/** Default OpenClaw Control UI plugin entry for `openclaw-memory-sag`. */
export default defineControlUiPlugin({
  id: browserContract.pluginId,
  activate(host: ControlUiHost) {
    const extHost = host as HostViewContextLike["host"];
    const unbindLocale = bindLocale(host);
    const removePanel = registerSessionPanel(extHost);

    const removeNav = host.ui.registerNavigation({
      id: browserContract.pluginId,
      label: t("sag.common.title"),
      page: { id: "overview" },
      icon: "brain",
    });

    const removePage = host.ui.registerPage({
      id: "overview",
      label: t("sag.common.title"),
      mount(container: HTMLElement, initialContext: ControlUiViewContext) {
        const hostCtx = initialContext as unknown as HostViewContextLike;
        const s = createViewState(hostCtx, readLocation(initialContext.props));
        const base = createFeatureClient<FullOutputContract>(browserContract, hostCtx.host);
        const feature = viewingClient(base, () => ({
          agent: s.viewing || s.agentId,
          defaultAgent: s.storesSnapshot?.defaultAgent,
        }));

        const root = el("section", undefined, "sag-page");
        const header = el("header", undefined, "sag-header");
        const titleBox = el("div", undefined, "sag-title-box");
        const headingEl = el("h1", t("sag.common.title"), "sag-page-title");
        const subtitleEl = el("p", t("sag.common.subtitle"), "sag-subtitle sag-muted");
        const storeBarSlot = el("div", undefined, "sag-store-slot");
        titleBox.append(headingEl, subtitleEl, storeBarSlot);

        const navTabs = el("nav", undefined, "sag-tabs");
        navTabs.setAttribute("aria-label", t("sag.page.views"));

        const tabButtons = new Map<SagTab, HTMLButtonElement>();
        const tabCounts = new Map<SagTab, HTMLSpanElement>();
        for (const tabId of [
          "recent",
          "browse",
          "library",
          "search",
          "explore",
          "scribes",
          "settings",
        ] as const) {
          const btn = button(t(`sag.page.tabs.${tabId}`), () => ui.navigate(tabId), "sag-tab");
          btn.dataset.tab = tabId;
          if (tabId === "browse" || tabId === "library") {
            const countSpan = el("span", "", "sag-tab-count");
            countSpan.hidden = true;
            btn.append(countSpan);
            tabCounts.set(tabId, countSpan);
          }
          tabButtons.set(tabId, btn);
          navTabs.append(btn);
        }

        const headerActions = el("div", undefined, "sag-header-actions");
        const statusEl = el("span", "", "sag-status");
        statusEl.hidden = true;
        statusEl.setAttribute("role", "status");
        const settingsGear = button("", () => ui.openSettings("stores"), "sag-icon-button");
        settingsGear.setAttribute("aria-label", t("sag.common.settings"));
        settingsGear.title = t("sag.page.settingsHint");
        settingsGear.append(icon("settings", 16));
        headerActions.append(statusEl, settingsGear);

        header.append(titleBox, navTabs, headerActions);

        const toolbar = el("div", undefined, "sag-toolbar");
        const updatesBtn = button(
          "",
          () => {
            s.pendingChangesCount = 0;
            updatesBtn.hidden = true;
            void ui.refresh(true);
          },
          "sag-updates-banner",
        );
        updatesBtn.hidden = true;
        const actionNotice = el("div", "", "sag-action-banner");
        actionNotice.hidden = true;
        actionNotice.dataset.testid = "sag-action-notice";
        actionNotice.setAttribute("role", "status");
        actionNotice.setAttribute("aria-live", "polite");
        const announcer = el("p", "", "sag-visually-hidden");
        announcer.setAttribute("role", "status");
        announcer.setAttribute("aria-live", "polite");
        const content = el("div", undefined, "sag-content");

        root.append(header, toolbar, updatesBtn, actionNotice, announcer, content);
        container.append(root);

        const computeVaultMismatch = () =>
          Boolean(
            s.expectedVault &&
              s.tab !== "settings" &&
              s.tab !== "library" &&
              s.tab !== "scribes" &&
              (!s.actualVaultId || s.actualVaultId !== s.expectedVault),
          );

        const ui: SagUiController = {
          s,
          base,
          feature,
          root,
          content,
          statusEl,
          updatesBtn,
          flashNotice: (text, tone = "ok") => {
            actionNotice.textContent = text;
            actionNotice.className =
              tone === "error"
                ? "sag-action-banner sag-action-banner-error"
                : "sag-action-banner sag-action-banner-ok";
            actionNotice.hidden = !text;
          },
          clearNotice: () => {
            actionNotice.textContent = "";
            actionNotice.hidden = true;
          },
          live: (gen) =>
            !s.disposed &&
            !s.context.signal?.aborted &&
            (gen === s.generation || gen === s.displayGeneration) &&
            s.context.host.connection?.connected !== false,
          errorText: (err) => {
            const raw = err instanceof Error ? err.message : String(err);
            return s.context.host.redact ? s.context.host.redact(raw) : raw;
          },
          agentDisplayName: (agentId) => {
            const row = s.context.host.agents?.rows?.find((r) => r.id === agentId);
            return row?.name || row?.identity?.name || agentId;
          },
          viewedAgent: () => s.viewing || s.storesSnapshot?.defaultAgent || s.agentId || "main",
          currentLocation: () => ({
            agent: s.viewing,
            vault: s.expectedVault,
            tab: s.tab,
            record: s.selectedId,
            file: s.selectedFileId,
            section: s.settingsSection,
            kind: s.kind,
            type: s.type,
            primitive: s.primitive,
            query: s.query,
            mode: s.mode,
            scope: s.scope,
            filter: s.browseFilter,
            history: s.includeHistory,
            origin: s.originFilter,
            offset: s.offset,
            back: s.browseBack,
            since: s.since,
            until: s.until,
            timeField: s.timeField,
            cursor: s.cursor,
            ego:
              s.tab === "explore" && s.exploreFocusMode === "ego"
                ? s.exploreFocusId
                : "",
            fromPage:
              s.tab === "explore" && s.exploreFocusMode === "ego"
                ? s.exploreEgoReturnPageId
                : "",
          }),
          viewKey: () =>
            JSON.stringify([
              s.viewing,
              s.expectedVault,
              s.scopeMismatch,
              s.tab,
              s.settingsSection,
              s.selectedScribe,
              s.selectedId,
              s.selectedFileId,
              s.kind,
              s.type,
              s.primitive,
              s.offset,
              s.includeHistory,
              s.browseFilter,
              s.originFilter,
              s.query,
              s.mode,
              s.scope,
              s.since,
              s.until,
              s.timeField,
              s.exploreFocusId,
              s.exploreFocusMode,
              s.exploreEgoReturnPageId,
            ]),
          writeLocation: (replace = false) => {
            if (!s.scopeChecked) return;
            const loc = ui.currentLocation();
            const key = locationKey(loc);
            if (s.routeKey === key) return;
            s.routeKey = key;
            const params = locationParams(loc);
            if (s.context.host.navigation?.openPage) {
              s.context.host.navigation.openPage({ id: "overview", params }, { replace });
            } else {
              s.context.navigate?.({ page: { id: "overview" }, props: params });
            }
          },
          navigate: (tab) => {
            ui.clearNotice();
            if (s.exploreTimer) {
              clearTimeout(s.exploreTimer);
              s.exploreTimer = undefined;
            }
            s.tab = tab;
            s.selectedId = "";
            s.selectedScribe = "";
            s.exploreSelectedId = "";
            if (tab !== "library") {
              s.selectedFileId = "";
            }
            s.offset = 0;
            s.cursor = "";
            syncShellChrome();
            void ui.load();
          },
          openRecord: (id) => {
            ui.clearNotice();
            s.selectedId = id;
            if (s.tab === "settings" || s.tab === "library") {
              s.tab = "browse";
            }
            syncShellChrome();
            void ui.load();
          },
          openClaimEgo: (claimId, opts = {}) => {
            ui.clearNotice();
            if (s.exploreTimer) {
              clearTimeout(s.exploreTimer);
              s.exploreTimer = undefined;
            }
            // The ego graph is Vault-only; a Library-only scope would always be empty.
            if (s.scope === "library") {
              s.scope = "all";
            }
            if (s.statusSnapshot && (!s.statusSnapshot.initialized || !s.statusSnapshot.vaultId)) {
              ui.flashNotice(t("sag.explore.egoRequiresVault"), "error");
            }
            s.tab = "explore";
            s.selectedId = "";
            s.exploreFocusId = claimId;
            s.exploreFocusTitle = opts.title ?? claimId;
            s.exploreFocusMode = "ego";
            s.exploreSelectedId = claimId;
            s.exploreEgoReturnPageId = opts.fromPageId ?? "";
            s.exploreEgoReturnPageTitle = opts.fromPageTitle ?? "";
            s.exploreEgoReturnTarget = opts.returnTarget ?? "detail";
            s.exploreDepth = 1;
            s.offset = 0;
            syncShellChrome();
            void ui.load();
          },
          openLibraryFile: (fileId) => {
            ui.clearNotice();
            s.tab = "library";
            s.selectedId = "";
            s.selectedFileId = fileId;
            syncShellChrome();
            void ui.load();
          },
          openSettings: (section: SagSettingsSection) => {
            ui.clearNotice();
            s.tab = "settings";
            s.selectedId = "";
            s.settingsSection = section;
            syncShellChrome();
            void ui.load();
          },
          load: async (background = false) => {
            if (s.disposed) return false;
            if (!s.scopeChecked) {
              prepareLoading(ui);
              await ui.refresh(false);
              return true;
            }
            s.scopeMismatch = computeVaultMismatch();
            if (s.tab !== "explore") {
              if (s.exploreTimer) {
                clearTimeout(s.exploreTimer);
                s.exploreTimer = undefined;
              }
              s.exploreController?.destroy();
              s.exploreController = undefined;
            }
            ui.writeLocation();
            const gen = ++s.generation;
            const nextView = ui.viewKey();
            const nextScreen = JSON.stringify([s.tab, s.selectedId]);
            if (s.context.host.connection?.connected === false) {
              return false;
            }

            const staging = el("div");
            s.loadingGeneration = gen;
            if (!background) {
              prepareLoading(ui);
            }

            try {
              if (s.scopeMismatch) {
                const mismatch = el("div", undefined, "sag-empty sag-vault-mismatch");
                mismatch.append(
                  el("h2", t("sag.page.otherStoreTitle")),
                  el(
                    "p",
                    t("sag.page.otherStoreBody", {
                      expected: s.expectedVault,
                      actual: s.actualVaultId || "-",
                    }),
                  ),
                  button(t("sag.page.openCurrentStore"), () => {
                    s.expectedVault = "";
                    s.scopeChecked = false;
                    s.scopeMismatch = false;
                    s.selectedId = "";
                    s.tab = "recent";
                    s.offset = 0;
                    void ui.refresh(false);
                  }),
                );
                staging.replaceChildren(mismatch);
              } else if (s.tab === "settings") {
                await renderSettingsView(ui, gen, staging);
              } else if (s.tab === "scribes") {
                await renderScribesView(ui, gen, staging);
              } else if (s.selectedId) {
                await renderDetailView(ui, s.selectedId, gen, staging);
              } else if (s.tab === "browse") {
                await renderBrowseView(ui, gen, staging);
              } else if (s.tab === "library") {
                await renderLibraryView(ui, gen, staging);
              } else if (s.tab === "search") {
                await renderSearchView(ui, gen, staging);
              } else if (s.tab === "explore") {
                await renderExploreView(ui, gen, staging);
              } else {
                await renderRecentView(ui, gen, staging);
              }

              if (!ui.live(gen) || gen !== s.generation) {
                return false;
              }
              if (background) {
                const reading = captureReadingState(content);
                commitContent(ui, staging);
                reading.restore(content);
              } else {
                const reading = captureReadingState(content);
                commitContent(ui, staging);
                if (s.displayScreen === nextScreen) {
                  reading.restore(content);
                }
              }
              s.displayGeneration = gen;
              s.displayView = nextView;
              s.displayScreen = nextScreen;
              s.viewReady = true;
              return true;
            } catch (err) {
              if (ui.live(gen) && gen === s.generation) {
                if (background) {
                  statusEl.textContent = t("sag.page.refreshFailed");
                  statusEl.hidden = false;
                } else {
                  showLoadingFailure(ui, err, () => void ui.load());
                }
              }
              return false;
            } finally {
              if (s.loadingGeneration === gen) {
                s.loadingGeneration = 0;
                content.removeAttribute("aria-busy");
              }
            }
          },
          refresh: async (replaceLocation = true) => {
            if (s.disposed) return;
            const gen = ++s.generation;
            try {
              const [storesSnap, st] = await Promise.all([
                base.invoke("stores_snapshot", {}),
                feature.invoke("status", {}),
              ]);
              if (s.disposed || gen !== s.generation) return;
              s.storesSnapshot = storesSnap;
              s.statusSnapshot = st;
              s.actualVaultId = st.vaultId ?? "";
              s.scopeChecked = true;
              s.scopeMismatch = computeVaultMismatch();

              const browseBadge = tabCounts.get("browse");
              if (browseBadge) {
                browseBadge.textContent = String(st.recordCounts.active);
                browseBadge.hidden = st.recordCounts.active === 0;
              }
              const libBadge = tabCounts.get("library");
              if (libBadge) {
                libBadge.textContent = String(st.library.fileCount);
                libBadge.hidden = st.library.fileCount === 0;
              }

              renderStoreBar(ui, storeBarSlot);
              syncShellChrome();
              ui.writeLocation(replaceLocation);
              await ui.load(s.viewReady);
            } catch (err) {
              if (!s.disposed && gen === s.generation) {
                showLoadingFailure(ui, err, () => void ui.refresh(replaceLocation));
              }
            }
          },
          announce: (text) => {
            announcer.textContent = text;
          },
        };

        function syncShellChrome(): void {
          for (const [id, btn] of tabButtons) {
            const pressed = !s.selectedId && s.tab === id;
            btn.setAttribute("aria-pressed", String(pressed));
          }
          toolbar.replaceChildren();
          if (
            !s.selectedId &&
            s.tab !== "settings" &&
            s.tab !== "search" &&
            s.tab !== "scribes"
          ) {
            toolbar.append(buildQuickSearchBar(ui));
          }
        }

        function restoreLocation(props?: Record<string, string | undefined>): void {
          const next = readLocation(props);
          const key = locationKey(next);
          if (key === s.routeKey) return;
          const sameScope =
            s.scopeChecked && next.agent === s.viewing && next.vault === s.expectedVault;
          s.routeKey = key;
          s.viewing = next.agent;
          if (next.agent) s.agentId = next.agent;
          s.expectedVault = next.vault;
          s.tab = next.tab;
          s.selectedId = next.record;
          s.selectedScribe = "";
          s.selectedFileId = next.file;
          s.settingsSection = next.section;
          s.kind = next.kind;
          s.type = next.type;
          s.primitive = next.primitive;
          s.query = next.query;
          s.mode = next.mode;
          s.scope = next.scope;
          s.browseFilter = next.filter;
          s.includeHistory = next.history;
          s.originFilter = next.origin;
          s.offset = next.offset;
          s.browseBack = [...next.back];
          s.since = next.since;
          s.until = next.until;
          s.timeField = next.timeField;
          s.cursor = next.cursor;
          if (next.ego) {
            if (next.ego !== s.exploreFocusId || s.exploreFocusMode !== "ego") {
              s.exploreFocusTitle = "";
              s.exploreEgoReturnPageTitle = "";
            }
            s.exploreFocusId = next.ego;
            s.exploreFocusMode = "ego";
            s.exploreEgoReturnPageId = next.fromPage;
            s.exploreEgoReturnTarget = "";
            s.exploreSelectedId = next.ego;
          } else if (s.exploreFocusMode === "ego") {
            s.exploreFocusId = "";
            s.exploreFocusTitle = "";
            s.exploreFocusMode = "";
            s.exploreEgoReturnPageId = "";
            s.exploreEgoReturnPageTitle = "";
            s.exploreEgoReturnTarget = "";
            s.exploreSelectedId = "";
          }
          syncShellChrome();
          if (sameScope) {
            void ui.load();
          } else {
            s.scopeChecked = false;
            void ui.refresh(false);
          }
        }

        const changes = coalesceChanges(
          () => {
            if (s.offset > 0 && (s.tab === "recent" || s.tab === "browse")) {
              s.pendingChangesCount += 1;
              updatesBtn.textContent = t("sag.page.updatesAvailable", {
                count: String(s.pendingChangesCount),
              });
              updatesBtn.hidden = false;
              return;
            }
            void ui.refresh(true);
          },
          () => s.context.presented !== false,
        );

        const unwatchChanged = feature.subscribe("changed", changes.changed);
        const unsubHost = hostCtx.host.subscribe?.(() => {
          renderStoreBar(ui, storeBarSlot);
        }) ?? (() => {});
        const unsubLocale = onLocaleUpdated(() => {
          headingEl.textContent = t("sag.common.title");
          subtitleEl.textContent = t("sag.common.subtitle");
          for (const [id, btn] of tabButtons) {
            const countSpan = tabCounts.get(id);
            btn.textContent = t(`sag.page.tabs.${id}`);
            if (countSpan) btn.append(countSpan);
          }
          syncShellChrome();
          void ui.load(true);
        });

        const resyncTimer = setInterval(() => {
          if (s.context.host.connection?.connected !== false && changes.active()) {
            void ui.refresh(true);
          }
        }, 30_000);

        const onKeyDown = (ev: KeyboardEvent) => {
          if (
            ev.key !== "/" ||
            ev.ctrlKey ||
            ev.metaKey ||
            ev.altKey ||
            ev.target instanceof HTMLInputElement ||
            ev.target instanceof HTMLTextAreaElement ||
            (ev.target instanceof HTMLElement && ev.target.isContentEditable)
          ) {
            return;
          }
          const searchInput = root.querySelector<HTMLInputElement>("input[type='search']");
          if (searchInput) {
            ev.preventDefault();
            searchInput.focus();
          }
        };
        document.addEventListener("keydown", onKeyDown);

        syncShellChrome();
        prepareLoading(ui);
        void ui.refresh(false);

        return {
          update(nextContext: ControlUiViewContext) {
            s.context = nextContext as unknown as HostViewContextLike;
            restoreLocation(nextContext.props);
            changes.resume();
          },
          dispose() {
            s.disposed = true;
            ++s.generation;
            ++s.suggestGeneration;
            if (s.suggestTimer) clearTimeout(s.suggestTimer);
            if (s.exploreTimer) clearTimeout(s.exploreTimer);
            s.exploreController?.destroy();
            s.exploreController = undefined;
            clearInterval(resyncTimer);
            document.removeEventListener("keydown", onKeyDown);
            changes.dispose();
            unwatchChanged();
            unsubHost();
            unsubLocale();
            root.remove();
          },
        };
      },
    });

    return () => {
      removePanel();
      removePage();
      removeNav();
      unbindLocale();
    };
  },
});
