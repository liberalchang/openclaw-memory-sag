import DOMPurify from "dompurify";
import { Marked } from "marked";
import { t } from "./i18n/index.js";

export type WikilinkTarget = {
  status: "resolved" | "missing" | "ambiguous";
  targetId?: string;
  title?: string;
};

const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!,
  );

const hasControlOrSpace = (href: string): boolean => {
  for (let i = 0; i < href.length; i += 1) {
    const code = href.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const markdownParser = new Marked({
  gfm: true,
  async: false,
  renderer: {
    // Strip HTML comments; let DOMPurify sanitize and drop disallowed tags/attributes (script, img, on*).
    html: ({ text }) => (/^\s*<!--/.test(text) ? "" : text),
    image: ({ text }) => escapeHtml(text),
  },
  extensions: [
    {
      name: "wikilink",
      level: "inline",
      start: (src) => src.indexOf("[["),
      tokenizer(src) {
        const match = /^\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/.exec(src);
        if (!match) {
          return undefined;
        }
        return {
          type: "wikilink",
          raw: match[0],
          target: match[1]!.trim(),
          label: (match[2] ?? match[1]!).trim(),
        };
      },
      renderer: (token) =>
        `<a href="#wiki=${encodeURIComponent(String(token.target))}">${escapeHtml(String(token.label))}</a>`,
    },
  ],
});

function resolvePurify(): typeof DOMPurify {
  const maybeFn = DOMPurify as unknown as
    | ((w: Window) => typeof DOMPurify)
    | typeof DOMPurify;
  if (typeof (maybeFn as typeof DOMPurify).sanitize === "function") {
    return maybeFn as typeof DOMPurify;
  }
  if (typeof window !== "undefined" && typeof maybeFn === "function") {
    return maybeFn(window);
  }
  return DOMPurify;
}

const ALLOWED_TAGS = [
  "p",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "del",
  "blockquote",
  "pre",
  "code",
  "a",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "input",
];

const ALLOWED_ATTR = ["href", "title", "start", "align", "type", "checked", "disabled"];

function lookupWikilinkTarget(
  rawTarget: string,
  targets?: Readonly<Record<string, WikilinkTarget>>,
): WikilinkTarget | undefined {
  if (!targets) {
    return undefined;
  }
  if (Object.hasOwn(targets, rawTarget)) {
    return targets[rawTarget];
  }
  const normalized = rawTarget.normalize("NFKC").trim().toLowerCase();
  for (const [k, v] of Object.entries(targets)) {
    if (k.normalize("NFKC").trim().toLowerCase() === normalized) {
      return v;
    }
  }
  return undefined;
}

/**
 * Render Markdown safely through `Marked` + `DOMPurify` whitelist sanitization,
 * neutralizing executable URLs/handlers while binding safe external links and `[[id|label]]` wikilinks.
 */
export function renderSafeMarkdown(
  source: string,
  wikilinkTargets: Readonly<Record<string, WikilinkTarget>> | undefined,
  onOpenRecord: (recordId: string) => void,
): DocumentFragment {
  const rawHtml = markdownParser.parse(source ?? "") as string;
  const purifier = resolvePurify();
  const fragment = purifier.sanitize(rawHtml, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  }) as unknown as DocumentFragment;

  for (const input of fragment.querySelectorAll("input")) {
    input.type = "checkbox";
    input.disabled = true;
  }

  for (const link of fragment.querySelectorAll("a")) {
    const href = link.getAttribute("href") ?? "";
    link.removeAttribute("href");

    if (/^(https?:\/\/|mailto:)/i.test(href) && !hasControlOrSpace(href)) {
      link.setAttribute("href", href);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      continue;
    }

    if (href.startsWith("#wiki=")) {
      let decoded = "";
      try {
        decoded = decodeURIComponent(href.slice("#wiki=".length)).trim();
      } catch {
        decoded = "";
      }
      const resolved = decoded ? lookupWikilinkTarget(decoded, wikilinkTargets) : undefined;
      if (resolved?.status === "resolved" && resolved.targetId) {
        const targetId = resolved.targetId;
        link.setAttribute("href", `#record=${encodeURIComponent(targetId)}`);
        link.className = "sag-wikilink";
        if (resolved.title) {
          link.title = resolved.title;
        }
        link.addEventListener("click", (ev) => {
          ev.preventDefault();
          onOpenRecord(targetId);
        });
      } else {
        link.className = "sag-wikilink-missing";
        link.title =
          resolved?.status === "ambiguous"
            ? t("sag.markdown.ambiguousLink")
            : t("sag.markdown.missingLink");
        link.setAttribute("aria-disabled", "true");
      }
    }
  }

  for (const table of fragment.querySelectorAll("table")) {
    const scroll = document.createElement("div");
    scroll.className = "sag-markdown-table";
    table.replaceWith(scroll);
    scroll.append(table);
  }

  return fragment;
}

/** Render sanitized Markdown inside a `.sag-markdown` container element. */
export function markdownView(
  source: string,
  wikilinkTargets: Readonly<Record<string, WikilinkTarget>> | undefined,
  onOpenRecord: (recordId: string) => void,
): HTMLElement {
  const root = document.createElement("div");
  root.className = "sag-markdown";
  root.append(renderSafeMarkdown(source, wikilinkTargets, onOpenRecord));
  return root;
}
