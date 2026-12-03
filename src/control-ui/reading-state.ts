function readingKey(node: Element): string {
  const owner = node.closest<HTMLElement>("[data-reading-key]");
  const own = owner?.dataset.readingKey ?? "view";
  if (node === owner) {
    return own;
  }
  const label =
    node instanceof HTMLDetailsElement
      ? node.querySelector(":scope > summary")?.textContent
      : (node.getAttribute("aria-label") ?? node.textContent);
  return `${own}/${node.tagName}/${label ?? ""}`;
}

/**
 * Capture and restore open `<details>` disclosures, focused control & text selection,
 * and container/window scroll offsets across background DOM refreshes.
 */
export function captureReadingState(content: HTMLElement) {
  const details = new Map(
    [...content.querySelectorAll("details")].map((node) => [readingKey(node), node.open]),
  );
  const activeEl =
    document.activeElement instanceof HTMLElement && content.contains(document.activeElement)
      ? document.activeElement
      : undefined;
  const focusKey = activeEl ? readingKey(activeEl) : undefined;
  const selection =
    activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement
      ? ([activeEl.selectionStart, activeEl.selectionEnd] as const)
      : undefined;

  const scroll: Array<{ node: Element; top: number; left: number }> = [];
  for (let node: Element | null = content; node; node = node.parentElement) {
    scroll.push({ node, top: node.scrollTop, left: node.scrollLeft });
  }
  const windowX = typeof window !== "undefined" ? window.scrollX : 0;
  const windowY = typeof window !== "undefined" ? window.scrollY : 0;

  return {
    expanded: (node: HTMLDetailsElement) => details.get(readingKey(node)) ?? node.open,
    restore: (target: HTMLElement) => {
      for (const node of target.querySelectorAll("details")) {
        const open = details.get(readingKey(node));
        if (open !== undefined) {
          node.open = open;
        }
      }
      if (focusKey) {
        const next = [
          ...target.querySelectorAll<HTMLElement>("button, input, textarea, summary, a, [tabindex]"),
        ].find((node) => readingKey(node) === focusKey);
        next?.focus({ preventScroll: true });
        if (
          selection &&
          (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement) &&
          selection[0] !== null
        ) {
          next.setSelectionRange(selection[0], selection[1]);
        }
      }
      for (const item of scroll) {
        item.node.scrollTop = item.top;
        item.node.scrollLeft = item.left;
      }
      if (
        typeof window !== "undefined" &&
        typeof window.scrollTo === "function" &&
        (window.scrollX !== windowX || window.scrollY !== windowY)
      ) {
        window.scrollTo(windowX, windowY);
      }
    },
  };
}
