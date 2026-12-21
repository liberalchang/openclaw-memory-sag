import { t } from "./i18n/index.js";

/** Create an HTML element with optional plain text content and CSS class name. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) {
    node.textContent = text;
  }
  if (className) {
    node.className = className;
  }
  return node;
}

/** Create an accessible `<button type="button">` with click handler. */
export function button(
  text: string,
  onClick: () => void,
  className = "sag-button",
): HTMLButtonElement {
  const node = el("button", text, className);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

/** Create a small pill chip element. */
export function chip(text: string, className = "sag-chip"): HTMLSpanElement {
  return el("span", text, className);
}

/** Replace underscores/hyphens with spaces. */
export function human(text: string): string {
  return text.replaceAll("_", " ").replaceAll("-", " ");
}

/** Format an identifier into a capitalized human label. */
export function label(text: string): string {
  return human(text).replace(/^./, (c) => c.toUpperCase());
}

/** Format byte size into B / KB / MB / GB. */
export function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Safely open a `<dialog>` element across real browsers and `jsdom`. */
export function openDialogModal(dialog: HTMLDialogElement): void {
  try {
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
      return;
    }
  } catch {
    // Fallback below if host/jsdom rejects showModal
  }
  dialog.setAttribute("open", "");
}

/** Safely close a `<dialog>` element across real browsers and `jsdom`. */
export function closeDialogModal(dialog: HTMLDialogElement): void {
  try {
    if (typeof dialog.close === "function" && dialog.open) {
      dialog.close();
      return;
    }
  } catch {
    // Fallback below
  }
  dialog.removeAttribute("open");
}

/** Format an ISO/date string cleanly in the active locale. */
export function formatDate(value: string | undefined): string {
  if (!value) {
    return "";
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return value;
  }
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Format a timestamp into short time string. */
export function formatTime(value: string | undefined): string {
  if (!value) {
    return "";
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return value;
  }
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Return localized Today / Yesterday / date heading for an ISO timestamp. */
export function dayHeading(iso: string): string {
  const day = new Date(iso);
  if (Number.isNaN(day.getTime())) {
    return iso;
  }
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (day.toDateString() === today.toDateString()) {
    return t("sag.common.today");
  }
  if (day.toDateString() === yesterday.toDateString()) {
    return t("sag.common.yesterday");
  }
  return day.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(day.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Strip leading `# Title` when it duplicates the record title header. */
export function withoutTitleHeading(body: string, title: string): string {
  const match = /^\s*#[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/.exec(body);
  return match && match[1]!.trim() === title.trim()
    ? body.slice(match[0].length).replace(/^\s*\n/, "")
    : body;
}

/** Convert inline `[[id|label]]` wikilinks and comments into readable plain text. */
export function plainLinks(text: string): string {
  return text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/g, (_, target: string, shown?: string) =>
      (shown ?? target).trim(),
    )
    .trim();
}

/** Open an accessible modal confirmation dialog and invoke `onConfirm` when approved. */
export function showConfirmDialog(
  hostRoot: HTMLElement,
  opts: {
    title: string;
    body: string;
    confirmLabel?: string;
    destructive?: boolean;
    onConfirm: () => Promise<void> | void;
  },
): void {
  hostRoot.querySelector(".sag-confirm-dialog")?.remove();
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = el("dialog", undefined, "sag-dialog sag-confirm-dialog sag-surface");
  dialog.setAttribute("aria-label", opts.title);

  const dismiss = () => {
    closeDialogModal(dialog);
    dialog.remove();
    prevFocus?.focus();
  };

  let busy = false;
  const confirmBtn = button(
    opts.confirmLabel ?? t("sag.common.confirm"),
    async () => {
      if (busy || confirmBtn.disabled) {
        return;
      }
      busy = true;
      confirmBtn.disabled = true;
      try {
        await opts.onConfirm();
        dismiss();
      } catch (err) {
        status.textContent = err instanceof Error ? err.message : String(err);
        confirmBtn.disabled = false;
        busy = false;
      }
    },
    opts.destructive ? "sag-button sag-button-danger" : "sag-button sag-button-primary",
  );
  confirmBtn.dataset.action = "confirm-accept";

  const status = el("p", "", "sag-error");
  status.setAttribute("role", "status");

  const cancelBtn = button(t("sag.common.cancel"), dismiss, "sag-button sag-quiet");
  cancelBtn.dataset.action = "confirm-cancel";
  const actions = el("div", undefined, "sag-dialog-actions");
  actions.append(cancelBtn, confirmBtn);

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
  dialog.append(el("h3", opts.title), el("p", opts.body, "sag-muted"), status, actions);
  hostRoot.append(dialog);
  openDialogModal(dialog);
  confirmBtn.focus();
}
