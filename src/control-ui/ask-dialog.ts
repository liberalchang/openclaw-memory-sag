import { button, closeDialogModal, el, openDialogModal } from "./dom.js";
import { t } from "./i18n/index.js";
import type { SagUiController } from "./view-frame.js";

export type AskTarget =
  | {
      sourceKind: "vault";
      id: string;
      title: string;
      path: string;
      revision: number;
      hash: string;
      startLine?: number;
      endLine?: number;
      mode?: "ask" | "correct";
    }
  | {
      sourceKind: "library";
      fileId: string;
      title: string;
      path: string;
      sha256: string;
      startLine?: number;
      endLine?: number;
      mode?: "crystallize" | "ask";
    };

/** Build deterministic read-only provenance lines appended to Ask handoffs. */
export function formatAskReference(target: AskTarget): string {
  const lines: string[] = [];
  if (target.sourceKind === "vault") {
    lines.push(`Record: ${target.title}`);
    lines.push(`ID: ${target.id}`);
    lines.push(`Path: ${target.path}`);
    lines.push(`Revision: ${target.revision}`);
    lines.push(`Hash: ${target.hash}`);
  } else {
    lines.push(`File: ${target.title}`);
    lines.push(`FileID: ${target.fileId}`);
    lines.push(`Path: ${target.path}`);
    lines.push(`Hash: ${target.sha256}`);
  }
  if (target.startLine !== undefined) {
    lines.push(`LineSpan: L${target.startLine}-${target.endLine ?? target.startLine}`);
  }
  return lines.join("\n");
}

function initialPrompt(target: AskTarget): string {
  if (target.sourceKind === "library") {
    return target.mode === "crystallize"
      ? t("sag.ask.defaultCrystallizePrompt")
      : t("sag.ask.defaultAskPrompt", { title: target.title });
  }
  return target.mode === "correct"
    ? t("sag.ask.defaultCorrectPrompt", { title: target.title })
    : t("sag.ask.defaultAskPrompt", { title: target.title });
}

function dialogTitle(target: AskTarget): string {
  if (target.sourceKind === "library" && target.mode === "crystallize") {
    return t("sag.ask.titleCrystallize");
  }
  if (target.sourceKind === "vault" && target.mode === "correct") {
    return t("sag.ask.titleCorrect", { title: target.title });
  }
  return t("sag.ask.titleAsk", { title: target.title });
}

/**
 * Open the Ask Agent handoff modal for a Vault record or Library file.
 * Vault mutations NEVER occur directly in the browser; all requests route through `agent_action`.
 */
export function openAskDialog(ui: SagUiController, target: AskTarget): void {
  const { root, s, feature, viewedAgent, agentDisplayName } = ui;
  root.querySelector(".sag-ask-dialog")?.remove();

  const agentId = viewedAgent();
  const agentName = agentDisplayName(agentId);
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const dialog = el("dialog", undefined, "sag-dialog sag-ask-dialog sag-surface");
  const titleText = dialogTitle(target);
  dialog.setAttribute("aria-label", titleText);

  const heading = el("h3", titleText);
  const desc = el("p", t("sag.ask.description", { agent: agentName }), "sag-muted");

  const promptLabel = el("label", undefined, "sag-field");
  promptLabel.append(el("span", t("sag.ask.promptLabel")));
  const textarea = el("textarea");
  textarea.rows = 5;
  textarea.value = initialPrompt(target);
  textarea.setAttribute("aria-label", t("sag.ask.promptLabel"));
  promptLabel.append(textarea);

  const refBlock = el("div", undefined, "sag-ask-reference");
  const refText = formatAskReference(target);
  refBlock.append(el("strong", t("sag.ask.referenceLabel")), el("pre", refText));

  const feedback = el("p", "", "sag-status-note");
  feedback.setAttribute("role", "status");
  feedback.setAttribute("aria-live", "polite");

  const dismiss = () => {
    closeDialogModal(dialog);
    dialog.remove();
    prevFocus?.focus();
  };

  let sending = false;
  const sendBtn = button(
    t("sag.ask.send"),
    () => {
      void submit();
    },
    "sag-button sag-button-primary",
  );
  sendBtn.dataset.action = "ask-submit";

  const copyBtn = button(
    t("sag.ask.copyPrompt"),
    async () => {
      try {
        await navigator.clipboard?.writeText(`${textarea.value.trim()}\n\n${refText}`);
        feedback.textContent = t("sag.ask.copied");
      } catch {
        // Clipboard unavailable in headless env
      }
    },
    "sag-button sag-quiet",
  );

  const syncState = () => {
    sendBtn.disabled = sending || !textarea.value.trim();
    sendBtn.textContent = sending ? t("sag.ask.sending") : t("sag.ask.send");
  };
  textarea.addEventListener("input", syncState);

  async function submit(): Promise<void> {
    if (sendBtn.disabled) {
      return;
    }
    sending = true;
    syncState();
    feedback.textContent = "";

    const fullPrompt = `${textarea.value.trim()}\n\n${refText}`;
    const refContext: Record<string, unknown> =
      target.sourceKind === "vault"
        ? {
            sourceKind: "vault",
            recordId: target.id,
            title: target.title,
            path: target.path,
            revision: target.revision,
            hash: target.hash,
            ...(target.startLine !== undefined
              ? { startLine: target.startLine, endLine: target.endLine ?? target.startLine }
              : {}),
          }
        : {
            sourceKind: "library",
            fileId: target.fileId,
            title: target.title,
            path: target.path,
            sha256: target.sha256,
            mode: target.mode ?? "crystallize",
            ...(target.startLine !== undefined
              ? { startLine: target.startLine, endLine: target.endLine ?? target.startLine }
              : {}),
          };

    try {
      await feature.invoke("agent_action", {
        agentId,
        action: "ask_handoff",
        prompt: fullPrompt,
        ...(target.sourceKind === "vault" ? { recordId: target.id } : { fileId: target.fileId }),
        context: refContext,
      });

      const host = s.context.host;
      if (typeof host.request === "function") {
        try {
          const created = (await host.request("sessions.create", {
            agentId,
            message: fullPrompt,
          })) as { key?: string } | undefined;
          if (created?.key) {
            void host.sessions?.refresh?.().catch(() => {});
            host.sessions?.open?.({ sessionKey: created.key, agentId });
            dismiss();
            return;
          }
        } catch {
          // Optional host chat session creation; agent_action receipt still succeeded
        }
      }

      feedback.textContent = t("sag.ask.sentConfirm", { agent: agentName });
      sending = false;
      syncState();
    } catch (err) {
      feedback.textContent = ui.errorText(err);
      feedback.className = "sag-error";
      sending = false;
      syncState();
    }
  }

  dialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    dismiss();
  });

  const footer = el("div", undefined, "sag-dialog-actions");
  footer.append(
    button(t("sag.common.cancel"), dismiss, "sag-button sag-quiet"),
    copyBtn,
    sendBtn,
  );

  dialog.append(heading, desc, promptLabel, refBlock, footer, feedback);
  root.append(dialog);
  openDialogModal(dialog);
  textarea.focus();
}
