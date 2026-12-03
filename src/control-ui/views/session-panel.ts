import type { ControlUiPanel } from "openclaw/plugin-sdk/control-ui";
import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import { browserContract, type FullOutputContract } from "../../browser-contract.js";
import { createFeatureClient } from "../../host-compat/browser-sdk.js";
import { coalesceChanges } from "../change-refresh.js";
import { button, chip, el, formatTime } from "../dom.js";
import { t } from "../i18n/index.js";
import { icon } from "../icons.js";
import { markdownView } from "../markdown.js";
import { viewingClient } from "../store-view-client.js";
import type { HostViewContextLike } from "../view-frame.js";

type ActivityRow = FeatureOutput<FullOutputContract, "session_activity">["activities"][number];

function extractTargetFromDetail(
  detail: unknown,
): { kind: "vault" | "library"; id: string } | null {
  if (!detail || typeof detail !== "object") {
    return null;
  }
  const obj = detail as Record<string, unknown>;
  if (typeof obj.fileId === "string" && obj.fileId) {
    return { kind: "library", id: obj.fileId };
  }
  if (typeof obj.recordId === "string" && obj.recordId) {
    return { kind: "vault", id: obj.recordId };
  }
  if (typeof obj.id === "string" && obj.id) {
    return { kind: "vault", id: obj.id };
  }
  return null;
}

/** Register the chat sidebar `session-activity` panel with inline read-only preview and Open Full Page. */
export function registerSessionPanel(
  host: HostViewContextLike["host"],
): () => void {
  const panel: ControlUiPanel = {
    id: "session-activity",
    label: t("sag.common.title"),
    icon: "brain",
    mount(container, initialContext) {
      let ctx = initialContext as HostViewContextLike;
      const root = el("section", undefined, "sag-page sag-session-panel");
      root.setAttribute("aria-label", t("sag.sessionPanel.title"));

      const header = el("header", undefined, "sag-session-header");
      header.append(el("h2", t("sag.sessionPanel.title")));

      let filterKind: "" | "read" | "write" = "";
      let oldestFirst = false;

      const controls = el("div", undefined, "sag-session-controls");
      const filterButtons = new Map<string, HTMLButtonElement>();
      for (const [val, labelKey, glyph] of [
        ["", "sag.sessionPanel.all", "activity"],
        ["read", "sag.sessionPanel.reads", "eye"],
        ["write", "sag.sessionPanel.writes", "pencil"],
      ] as const) {
        const btn = button("", () => {
          filterKind = val;
          for (const [k, node] of filterButtons) {
            node.setAttribute("aria-pressed", String(k === val));
          }
          renderList();
        }, "sag-session-control");
        btn.setAttribute("aria-label", t(labelKey));
        btn.setAttribute("aria-pressed", String(val === filterKind));
        btn.append(icon(glyph, 14));
        filterButtons.set(val, btn);
        controls.append(btn);
      }

      const orderBtn = button("", () => {
        oldestFirst = !oldestFirst;
        orderBtn.setAttribute("aria-pressed", String(oldestFirst));
        orderBtn.replaceChildren(icon(oldestFirst ? "sortAscending" : "sortDescending", 14));
        renderList();
      }, "sag-session-control");
      orderBtn.setAttribute("aria-label", t("sag.sessionPanel.oldestFirst"));
      orderBtn.setAttribute("aria-pressed", "false");
      orderBtn.append(icon("sortDescending", 14));
      controls.append(orderBtn);
      header.append(controls);

      const status = el("p", t("sag.sessionPanel.loading"), "sag-muted");
      status.setAttribute("role", "status");
      const previewBox = el("section", undefined, "sag-session-preview");
      previewBox.hidden = true;
      const list = el("ol", undefined, "sag-session-list");

      root.append(header, status, previewBox, list);
      container.append(root);

      let disposed = false;
      let generation = 0;
      let currentAgent = "";
      let currentVaultId = "";
      let rows: ActivityRow[] = [];

      const base = createFeatureClient<FullOutputContract>(browserContract, host);
      const client = viewingClient(base, () => ({ agent: currentAgent }));

      const resolveTargetSession = () => {
        const rawKey = ctx.props?.sessionKey ?? ctx.sessionKey ?? "";
        const normKey = host.sessions?.normalizeKey?.(rawKey) ?? rawKey;
        const matchRow = host.sessions?.rows?.find(
          (r) => (host.sessions?.normalizeKey?.(r.key) ?? r.key) === normKey,
        );
        const derivedAgent =
          ctx.props?.agentId ??
          ctx.agentId ??
          matchRow?.agentId ??
          (/^agent:([a-z][a-z0-9_-]*):/i.exec(normKey)?.[1] ?? "main");
        return { sessionKey: normKey, agentId: derivedAgent };
      };

      const openFullPage = (target: { kind: "vault" | "library"; id: string }) => {
        const params: Record<string, string> = {
          ...(currentAgent ? { "p.agent": currentAgent } : {}),
          ...(currentVaultId ? { "p.vault": currentVaultId } : {}),
          ...(target.kind === "library"
            ? { "p.view": "library", "p.file": target.id }
            : { "p.record": target.id }),
        };
        if (host.navigation?.openPage) {
          host.navigation.openPage({ id: "overview", params });
        } else {
          ctx.navigate?.({ page: { id: "overview" }, props: params });
        }
      };

      const openPreview = async (row: ActivityRow) => {
        const target = extractTargetFromDetail(row.detail);
        previewBox.hidden = false;
        previewBox.replaceChildren(
          button(t("sag.sessionPanel.backToActivity"), () => {
            previewBox.hidden = true;
            previewBox.replaceChildren();
          }, "sag-button sag-quiet"),
          el("p", t("sag.common.loading"), "sag-muted"),
        );

        if (!target) {
          previewBox.replaceChildren(
            button(t("sag.sessionPanel.backToActivity"), () => {
              previewBox.hidden = true;
            }, "sag-button sag-quiet"),
            el("h3", row.summary),
            el("p", row.action, "sag-muted"),
          );
          return;
        }

        const g = generation;
        try {
          const fullBtn = button(
            t("sag.sessionPanel.openFullPage"),
            () => openFullPage(target),
            "sag-button sag-session-open-full",
          );
          if (target.kind === "library") {
            const fileWin = await client.invoke("library_read", {
              fileId: target.id,
              startLine: 1,
              endLine: 60,
              maxChars: 4000,
            });
            if (disposed || g !== generation) return;
            previewBox.replaceChildren(
              button(t("sag.sessionPanel.backToActivity"), () => {
                previewBox.hidden = true;
              }, "sag-button sag-quiet"),
              fullBtn,
              el("h3", fileWin.filename),
              el("pre", fileWin.text, "sag-code-preview"),
            );
          } else {
            const detail = await client.invoke("record_detail", { id: target.id });
            if (disposed || g !== generation) return;
            previewBox.replaceChildren(
              button(t("sag.sessionPanel.backToActivity"), () => {
                previewBox.hidden = true;
              }, "sag-button sag-quiet"),
              fullBtn,
            );
            if (!detail.found || !detail.record) {
              previewBox.append(el("p", t("sag.sessionPanel.recordGone"), "sag-muted"));
              return;
            }
            previewBox.append(
              el("h3", detail.record.title),
              markdownView(detail.record.body, detail.wikilinkTargets, (nextId) => {
                openFullPage({ kind: "vault", id: nextId });
              }),
            );
          }
        } catch {
          if (!disposed && g === generation) {
            previewBox.replaceChildren(
              button(t("sag.sessionPanel.backToActivity"), () => {
                previewBox.hidden = true;
              }, "sag-button sag-quiet"),
              el("p", t("sag.sessionPanel.previewFailed"), "sag-error"),
            );
          }
        }
      };

      const renderList = () => {
        const filtered = rows.filter((r) => {
          if (!filterKind) return true;
          const isRead = /read|search|lookup|get|list/i.test(r.action);
          return filterKind === "read" ? isRead : !isRead;
        });
        const ordered = oldestFirst ? [...filtered].reverse() : filtered;

        list.replaceChildren();
        for (const r of ordered) {
          const li = el("li", undefined, "sag-session-item");
          const card = button("", () => void openPreview(r), "sag-session-card");
          card.dataset.activityId = String(r.id);

          const meta = el("div", undefined, "sag-session-meta");
          meta.append(chip(r.action), el("span", formatTime(r.createdAt), "sag-muted"));

          const body = el("div", undefined, "sag-session-copy");
          body.append(meta, el("span", r.summary, "sag-session-title"));

          card.append(body, icon("chevronRight", 14));
          li.append(card);
          list.append(li);
        }
      };

      const load = async () => {
        if (disposed || ctx.presented === false) {
          return;
        }
        if (host.connection && host.connection.connected === false) {
          status.textContent = t("sag.sessionPanel.disconnected");
          return;
        }
        const target = resolveTargetSession();
        currentAgent = target.agentId;
        const g = ++generation;
        try {
          const res = await client.invoke("session_activity", {
            agentId: target.agentId,
            ...(target.sessionKey ? { sessionKey: target.sessionKey } : {}),
            limit: 40,
          });
          if (disposed || g !== generation) return;
          currentVaultId = res.vaultId ?? "";
          rows = res.activities;
          status.textContent = rows.length ? "" : t("sag.sessionPanel.empty");
          renderList();
        } catch (err) {
          if (!disposed && g === generation) {
            status.textContent = err instanceof Error ? err.message : String(err);
          }
        }
      };

      const changes = coalesceChanges(
        () => void load(),
        () => ctx.presented !== false,
      );
      const unwatch = client.subscribe("changed", changes.changed);
      const unsubHost = host.subscribe?.(() => void load()) ?? (() => {});
      const fallbackTimer = setInterval(() => {
        if (changes.active() && previewBox.hidden) {
          void load();
        }
      }, 10_000);

      void load();

      return {
        update(nextContext: unknown) {
          ctx = nextContext as HostViewContextLike;
          changes.resume();
          void load();
        },
        dispose() {
          disposed = true;
          ++generation;
          clearInterval(fallbackTimer);
          changes.dispose();
          unwatch();
          unsubHost();
          root.remove();
        },
      };
    },
  };

  const registerFn = host.ui?.registerPanel ?? host.ui?.registerSessionPanel;
  return registerFn ? registerFn(panel) : () => {};
}
