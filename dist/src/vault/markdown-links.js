import { Marked } from "marked";
const escapeHtml = (text) => text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const wikiHref = (target) => `#wiki=${encodeURIComponent(target)}`;
const markdown = new Marked({
    gfm: true,
    async: false,
    renderer: {
        html: ({ text }) => (/^\s*<!--/.test(text) ? "" : escapeHtml(text)),
        image: ({ text }) => escapeHtml(text),
    },
    extensions: [
        {
            name: "wikilink",
            level: "inline",
            start: (src) => src.indexOf("[["),
            tokenizer(src) {
                const match = /^\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/.exec(src);
                if (match) {
                    return {
                        type: "wikilink",
                        raw: match[0],
                        target: match[1].trim(),
                        label: (match[2] ?? match[1]).trim(),
                    };
                }
                return undefined;
            },
            renderer: (token) => `<a href="${escapeHtml(wikiHref(String(token.target)))}">${escapeHtml(String(token.label))}</a>`,
        },
    ],
});
// JavaScriptCore caps regexp backtracking memory; long single blocks can exceed it.
// Splitting runs of non-blank lines keeps every block bounded without changing links.
const LEX_RUN_MAX_LINES = 10_000;
function boundBlockRuns(body) {
    const parts = [];
    let run = 0;
    let kept = 0;
    for (let start = 0; start < body.length;) {
        const newline = body.indexOf("\n", start);
        const end = newline === -1 ? body.length : newline;
        if (!body.slice(start, end).trim()) {
            run = 0;
        }
        else if (++run > LEX_RUN_MAX_LINES) {
            parts.push(body.slice(kept, start), "\n");
            kept = start;
            run = 1;
        }
        start = end + 1;
    }
    return parts.length ? parts.join("") + body.slice(kept) : body;
}
const BACKLINKS_START = /^\s*<!--\s*(?:sag|knowledge):?backlinks:start\s*-->\s*$/i;
const BACKLINKS_END = /^\s*<!--\s*(?:sag|knowledge):?backlinks:end\s*-->\s*$/i;
/** Links read from one body, in document order with offsets, so callers edit only link bytes. */
export function linkSpans(body) {
    const spans = [];
    let at = 0;
    const locate = (raw) => {
        const line = raw.split("\n", 1)[0];
        const found = body.indexOf(line, at);
        const start = found === -1 ? at : found;
        const verbatim = found !== -1 && body.startsWith(raw, start);
        at = start + (verbatim ? raw.length : line.length);
        return { start, verbatim };
    };
    const visit = (tokens) => {
        for (const token of tokens) {
            if (token.type === "link") {
                const inline = token.raw.startsWith(`[${token.text}](`) && token.raw.endsWith(")");
                spans.push({
                    href: token.href,
                    raw: token.raw,
                    label: token.text,
                    inline,
                    ...locate(token.raw),
                });
            }
            else if (token.type === "wikilink") {
                spans.push({
                    href: wikiHref(String(token.target)),
                    raw: token.raw,
                    label: String(token.label),
                    inline: false,
                    ...locate(token.raw),
                });
            }
            else if (token.type === "list") {
                visit(token.items);
            }
            else if (token.type === "table") {
                for (const cell of [...token.header, ...token.rows.flat()]) {
                    visit(cell.tokens);
                }
            }
            else if ("tokens" in token && token.tokens && token.type !== "image") {
                visit(token.tokens);
            }
            else {
                locate(token.raw);
            }
        }
    };
    let generated = false;
    for (const token of markdown.lexer(boundBlockRuns(body))) {
        if (token.type === "html" && BACKLINKS_START.test(token.raw)) {
            generated = true;
        }
        else if (token.type === "html" && BACKLINKS_END.test(token.raw)) {
            generated = false;
            locate(token.raw);
            continue;
        }
        if (generated) {
            locate(token.raw);
        }
        else {
            visit([token]);
        }
    }
    return spans;
}
const UNSAFE_TARGET_CHARACTER = new RegExp(String.raw `[\\\u0000-\u001f]`);
const normalize = (s) => s.normalize("NFKC").toLowerCase();
function cleanPath(value) {
    const parts = [];
    for (const part of value.split("/")) {
        if (part === "..") {
            if (!parts.length) {
                return undefined;
            }
            parts.pop();
        }
        else if (part && part !== ".") {
            parts.push(part);
        }
    }
    return parts.join("/");
}
// Normalized lookup tables for one candidate list, built once per array instead of
// normalizing every candidate for every link.
const indexes = new WeakMap();
function linkIndex(records) {
    const cached = indexes.get(records);
    if (cached) {
        return cached;
    }
    const index = { byPath: new Map(), byId: new Map(), byName: new Map() };
    const add = (map, key, record) => {
        let set = map.get(key);
        if (!set) {
            map.set(key, (set = new Set()));
        }
        set.add(record);
    };
    for (const record of records) {
        add(index.byPath, normalize(record.path.replace(/\.md$/i, "")), record);
        add(index.byId, record.id, record);
        for (const name of [
            record.title,
            record.path.split("/").at(-1).replace(/\.md$/i, ""),
            ...(record.metadata.aliases ?? []),
        ]) {
            add(index.byName, normalize(name), record);
        }
    }
    indexes.set(records, index);
    return index;
}
function resolveHref(href, parent, index, canonical) {
    const wiki = href.startsWith("#wiki=");
    if (!wiki && (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(href) || !/\.md(?:#.*)?$/i.test(href))) {
        return undefined;
    }
    let target;
    try {
        target = wiki
            ? decodeURIComponent(href.slice(6)).split("#")[0]
            : decodeURIComponent(href.split("#")[0]);
    }
    catch {
        target = "";
    }
    if (!target ||
        UNSAFE_TARGET_CHARACTER.test(target) ||
        /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) {
        return { href, status: "missing" };
    }
    const bare = target.replace(/\.md$/i, "");
    const paths = wiki && !target.startsWith(".")
        ? [cleanPath(target), cleanPath(`${parent}/${target}`)]
        : [cleanPath(`${parent}/${target}`)];
    let matches = new Set();
    for (const candidate of paths) {
        if (candidate) {
            for (const record of index.byPath.get(normalize(candidate.replace(/\.md$/i, ""))) ?? []) {
                matches.add(record);
            }
        }
    }
    if (!matches.size) {
        matches = new Set(index.byId.get(bare.split("/").at(-1)) ?? []);
    }
    if (!matches.size && wiki && !target.includes("/")) {
        matches = new Set(index.byName.get(normalize(bare)) ?? []);
    }
    const ids = new Set([...matches]
        .map((record) => (canonical ? canonical(record.id) : record.id))
        .filter((id) => !canonical || (index.byId.has(id) && canonical(id) === id)));
    const [only] = ids;
    return {
        href,
        status: ids.size === 1 ? "resolved" : ids.size ? "ambiguous" : "missing",
        ...(ids.size === 1 ? { id: only } : {}),
    };
}
/** Where one href leads from a record at path `from`; undefined when it is not a record link. */
export const resolveLinkHref = (href, from, records, canonical) => resolveHref(href, from.split("/").slice(0, -1).join("/"), linkIndex(records), canonical);
//# sourceMappingURL=markdown-links.js.map