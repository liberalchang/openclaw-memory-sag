import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Marked, type Token } from "marked";
import { DEFAULT_HUB_PERCENTILE } from "../config/defaults.js";
import {
  activeNow,
  digest,
  updateFrontmatterYaml,
  type LifecycleState,
  type LoadedRecord,
  type RecordMetadata,
} from "./model.js";

/** Maximum body length for Hub pages (90th-percentile link degree, >= 20 pages, >= 10 links). */
export const HUB_PAGE_BUDGET_CHARS = 12_000;

/** Maximum body length for normal Vault pages. */
export const PAGE_BUDGET_CHARS = 24_000;

const HUB_MIN_PAGES = 20;
const HUB_MIN_DEGREE = 10;
const MAX_MERGE_HOPS = 8;
const MAX_REPORTED_SECTIONS = 6;
const BACKLINKS_START = /^\s*<!--\s*(?:sag|knowledge):backlinks:start\s*-->\s*$/i;
const BACKLINKS_END = /^\s*<!--\s*(?:sag|knowledge):backlinks:end\s*-->\s*$/i;

const linkMarkdown = new Marked({
  gfm: true,
  async: false,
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
            target: match[1]!.trim(),
            label: (match[2] ?? match[1]!).trim(),
          };
        }
        return undefined;
      },
      renderer: (token) => `[${String(token.label)}](#wiki=${encodeURIComponent(String(token.target))})`,
    },
  ],
});

const normalizeLinkKey = (value: string): string =>
  value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

/** Extract raw link targets (`#wiki=<target>` or markdown `href`) while ignoring code blocks and backlinks blocks. */
export function extractBodyLinkTargets(body: string): string[] {
  const tokens = linkMarkdown.lexer(body).filter(
    (() => {
      let inBacklinks = false;
      return (token: Token) => {
        if (token.type === "html" && BACKLINKS_START.test(token.raw)) {
          inBacklinks = true;
          return false;
        }
        if (token.type === "html" && BACKLINKS_END.test(token.raw)) {
          inBacklinks = false;
          return false;
        }
        return !inBacklinks;
      };
    })(),
  );
  const hrefs = new Set<string>();
  void linkMarkdown.walkTokens(tokens, (token) => {
    if (token.type === "image") {
      token.tokens = [];
      return;
    }
    if (token.type === "wikilink") {
      hrefs.add(`#wiki=${encodeURIComponent(String((token as unknown as { target: string }).target))}`);
    } else if (token.type === "link" && typeof (token as { href?: unknown }).href === "string") {
      hrefs.add((token as { href: string }).href);
    }
  });
  return [...hrefs];
}

/** Return all page and dependency IDs authored on `metadata`. */
export function referenceIds(metadata: RecordMetadata): string[] {
  return [
    ...(metadata.dependencies ?? []),
    ...(metadata.entities ?? []),
    ...[metadata.from, metadata.to, metadata.owner].filter((id): id is string => Boolean(id)),
  ];
}

/** Validate merge chain metadata for one record, returning an error message if broken. */
export function mergeProblem(
  record: LoadedRecord,
  byId: Map<string, LoadedRecord[]>,
): string | undefined {
  const m = record.metadata;
  if (m.lifecycle !== "merged") {
    return m.merged_into ? "merged_into is only valid on a merged page." : undefined;
  }
  if (record.kind !== "page") {
    return "Only pages can be merged.";
  }
  if (!m.merged_into) {
    return "A merged page requires merged_into.";
  }
  let current = record;
  for (let hop = 0; hop < MAX_MERGE_HOPS; hop += 1) {
    const candidates = byId.get(current.metadata.merged_into!);
    if (!candidates || candidates.length !== 1) {
      return `Merge target is missing or ambiguous: ${current.metadata.merged_into}`;
    }
    const target = candidates[0]!;
    if (target.id === record.id) {
      return "Merge chain forms a cycle.";
    }
    if (target.kind !== "page" || target.type !== record.type) {
      return `Merge target must be a page of the same type: ${target.id}`;
    }
    if (target.metadata.lifecycle !== "merged") {
      return undefined;
    }
    current = target;
  }
  return `Merge chain exceeds ${MAX_MERGE_HOPS} hops.`;
}

/** Map each valid merged page ID to the final non-merged survivor page ID. */
export function mergeRedirects(records: readonly LoadedRecord[]): Map<string, string> {
  const byId = new Map<string, LoadedRecord | null>();
  for (const r of records) {
    byId.set(r.id, byId.has(r.id) ? null : r);
  }
  const redirects = new Map<string, string>();
  for (const r of records) {
    if (!r.valid || r.lifecycle !== "merged" || byId.get(r.id) !== r) {
      continue;
    }
    let target = byId.get(r.metadata.merged_into!);
    for (let hops = 1; target && target.lifecycle === "merged" && hops < MAX_MERGE_HOPS; hops += 1) {
      target = byId.get(target.metadata.merged_into!);
    }
    if (target && target.lifecycle !== "merged") {
      redirects.set(r.id, target.id);
    }
  }
  return redirects;
}

/** Project a record so references to merged pages point to their surviving page IDs. */
export function effectiveRecord(
  record: LoadedRecord,
  redirects: Map<string, string>,
): LoadedRecord {
  if (!redirects.size) {
    return record;
  }
  const redirected: Record<string, string> = {};
  const metadata: RecordMetadata = { ...record.metadata };
  const resolve = (id: string): string => {
    const target = redirects.get(id);
    if (target) {
      redirected[id] = target;
    }
    return target ?? id;
  };
  for (const key of ["owner", "from", "to", "source_page"] as const) {
    if (metadata[key]) {
      metadata[key] = resolve(metadata[key]!);
    }
  }
  for (const key of ["entities", "dependencies"] as const) {
    if (metadata[key]) {
      metadata[key] = [...new Set(metadata[key]!.map(resolve))];
    }
  }
  if (!Object.keys(redirected).length) {
    return record;
  }
  return { ...record, metadata, redirected };
}

/**
 * Apply fixed-point transitive dependency pruning, fixture/duplicate/withdrawn exclusion,
 * temporal validity filtering, and merge redirect resolution.
 */
export function computeEligibleVaultRecords(
  records: LoadedRecord[],
  withdrawn: Set<string>,
  historical = false,
): LoadedRecord[] {
  const counts = new Map<string, number>();
  for (const r of records) {
    counts.set(r.id, (counts.get(r.id) ?? 0) + 1);
  }

  const allowed = new Map<string, LoadedRecord>();
  for (const r of records) {
    if (
      r.metadata.record_class === "fixture" ||
      !r.valid ||
      counts.get(r.id) !== 1 ||
      r.lifecycle === "withdrawn" ||
      withdrawn.has(r.id)
    ) {
      continue;
    }
    if (!historical && !activeNow(r.metadata)) {
      continue;
    }
    allowed.set(r.id, r);
  }

  const redirects = mergeRedirects(records);
  const targetId = (id: string): string => (withdrawn.has(id) ? id : (redirects.get(id) ?? id));

  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, record] of allowed) {
      if (referenceIds(record.metadata).some((ref) => !allowed.has(targetId(ref)))) {
        allowed.delete(id);
        changed = true;
      }
    }
  }

  const liveRedirects = new Map([...redirects].filter(([from]) => !withdrawn.has(from)));
  return [...allowed.values()].map((record) => effectiveRecord(record, liveRedirects));
}

export type Section = {
  heading: string;
  level: number;
  start: number;
  end: number;
};

/** Parse ATX Markdown headings outside fenced code blocks into contiguous section offsets. */
export function pageSections(body: string): Section[] {
  const headings: Array<Omit<Section, "end">> = [];
  let fence: string | undefined;
  for (let start = 0; start < body.length; ) {
    const newline = body.indexOf("\n", start);
    const end = newline === -1 ? body.length : newline;
    const line = body.slice(start, end).replace(/\r$/, "");
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        !line.trim().slice(marker.length).trim()
      ) {
        fence = undefined;
      }
    } else if (marker) {
      fence = marker;
    } else {
      const heading = /^ {0,3}(#{1,6})(?=[ \t]|$)[ \t]*(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
      if (heading) {
        headings.push({ heading: heading[2]!, level: heading[1]!.length, start });
      }
    }
    start = end + 1;
  }
  return headings.map((h, idx) => ({
    heading: h.heading,
    level: h.level,
    start: h.start,
    end: headings.slice(idx + 1).find((next) => next.level <= h.level)?.start ?? body.length,
  }));
}

/** Resolve all target record IDs referenced by wikilinks or relative Markdown links in `source.body`. */
export function resolveBodyLinkIds(
  source: Pick<LoadedRecord, "id" | "path" | "body">,
  candidates: readonly LoadedRecord[],
  redirects: Map<string, string>,
): string[] {
  const byId = new Set(candidates.map((r) => r.id));
  const byPath = new Map(
    candidates.map((r) => [path.posix.normalize(r.path.replace(/\\/g, "/")).toLowerCase(), r.id]),
  );
  const byTitleOrAlias = new Map<string, string[]>();
  for (const candidate of candidates) {
    for (const label of [candidate.title, ...(candidate.metadata.aliases ?? [])]) {
      const key = normalizeLinkKey(label);
      if (!key) {
        continue;
      }
      const list = byTitleOrAlias.get(key) ?? [];
      if (!list.includes(candidate.id)) {
        list.push(candidate.id);
      }
      byTitleOrAlias.set(key, list);
    }
  }

  const resolved = new Set<string>();
  for (const href of extractBodyLinkTargets(source.body)) {
    if (href.startsWith("#wiki=")) {
      const rawTarget = decodeURIComponent(href.slice("#wiki=".length)).trim();
      const canonicalDirect = redirects.get(rawTarget) ?? rawTarget;
      if (byId.has(canonicalDirect)) {
        resolved.add(canonicalDirect);
        continue;
      }
      const key = normalizeLinkKey(rawTarget);
      const matches = byTitleOrAlias.get(key);
      if (matches?.length === 1) {
        const canonical = redirects.get(matches[0]!) ?? matches[0]!;
        if (byId.has(canonical)) {
          resolved.add(canonical);
        }
      }
      continue;
    }

    const cleanHref = href.split("#")[0]?.split("?")[0]?.trim() ?? "";
    if (!cleanHref || /^[a-z]+:/i.test(cleanHref)) {
      continue;
    }
    const normSource = source.path.replace(/\\/g, "/");
    const sourceDir = normSource.includes("/")
      ? normSource.slice(0, normSource.lastIndexOf("/") + 1)
      : "";
    const rawJoined = (cleanHref.startsWith("/") ? cleanHref.slice(1) : sourceDir + cleanHref).replace(
      /\\/g,
      "/",
    );
    const normalized = path.posix.normalize(rawJoined).replace(/^\/+/, "").toLowerCase();
    if (!normalized || normalized === "." || normalized.startsWith("../")) {
      continue;
    }
    const matchedId = byPath.get(normalized);
    if (matchedId) {
      const canonical = redirects.get(matchedId) ?? matchedId;
      if (byId.has(canonical)) {
        resolved.add(canonical);
      }
    }
  }
  return [...resolved];
}

/** Build an undirected authored-link degree graph across active pages. */
export function buildPageLinkGraph(records: readonly LoadedRecord[]): {
  pages: Map<string, LoadedRecord>;
  neighbours: Map<string, Set<string>>;
} {
  const redirects = mergeRedirects(records);
  const activePages = records.filter((r) => r.kind === "page" && r.lifecycle === "active" && r.valid);
  const pages = new Map(activePages.map((p) => [p.id, p]));
  const neighbours = new Map<string, Set<string>>(activePages.map((p) => [p.id, new Set<string>()]));

  for (const page of activePages) {
    for (const linkedId of resolveBodyLinkIds(page, activePages, redirects)) {
      if (linkedId !== page.id && pages.has(linkedId)) {
        neighbours.get(page.id)!.add(linkedId);
        neighbours.get(linkedId)!.add(page.id);
      }
    }
  }

  return { pages, neighbours };
}

/**
 * Enforce Hub (12,000 chars) and normal (24,000 chars) page body budgets with a ratchet rule
 * allowing already-oversized pages to shrink without rejection.
 */
export function checkPageBodyBudget(
  records: LoadedRecord[],
  targetId: string,
  body: string,
  hubPercentile = DEFAULT_HUB_PERCENTILE,
):
  | { ok: true }
  | {
      ok: false;
      limit: number;
      actual: number;
      largestSections: Array<{ heading: string; chars: number }>;
    } {
  const actual = body.length;
  const existing = records.find((r) => r.id === targetId && r.kind === "page");
  if (existing && actual <= existing.body.length) {
    return { ok: true };
  }
  if (actual <= HUB_PAGE_BUDGET_CHARS) {
    return { ok: true };
  }

  const graphRecords = existing
    ? records.map((r) => (r.id === targetId ? { ...r, body } : r))
    : records;
  const graph = buildPageLinkGraph(graphRecords);
  const degree = graph.neighbours.get(targetId)?.size ?? 0;
  const totalPages = graph.pages.size;
  let below = 0;
  for (const linked of graph.neighbours.values()) {
    if (linked.size < degree) {
      below += 1;
    }
  }
  const percentile = totalPages > 0 ? (100 * below) / totalPages : 0;
  const isHub =
    totalPages >= HUB_MIN_PAGES && degree >= HUB_MIN_DEGREE && percentile >= hubPercentile;
  const limit = isHub ? HUB_PAGE_BUDGET_CHARS : PAGE_BUDGET_CHARS;

  if (actual <= limit) {
    return { ok: true };
  }

  const sections = pageSections(body);
  const largestSections =
    sections.length > 0
      ? [...sections]
          .sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)
          .slice(0, MAX_REPORTED_SECTIONS)
          .map((s) => ({ heading: s.heading || "(untitled)", chars: s.end - s.start }))
      : [{ heading: "(document)", chars: actual }];

  return { ok: false, limit, actual, largestSections };
}

/** Update lifecycle metadata fields in a Markdown record while preserving YAML comments/order. */
export function buildLifecycleRevision(
  previous: LoadedRecord,
  lifecycle: Extract<LifecycleState, "superseded" | "withdrawn" | "active">,
  input: { reason: string; requestId: string },
  actor: string,
  replacementId?: string,
): LoadedRecord {
  const now = new Date().toISOString();
  const lifecycleChange = {
    reason: input.reason,
    at: now,
    actor,
    request_id: input.requestId,
  };
  const nextRevision = previous.revision + 1;
  const metadata: RecordMetadata = {
    ...previous.metadata,
    revision: nextRevision,
    updated_at: now,
    lifecycle,
    lifecycle_change: lifecycleChange,
    ...(replacementId ? { superseded_by: replacementId } : {}),
  };
  if (lifecycle === "active") {
    delete metadata.superseded_by;
  }

  const raw = updateFrontmatterYaml(
    previous.raw,
    {
      revision: nextRevision,
      updated_at: now,
      lifecycle,
      lifecycle_change: lifecycleChange,
      ...(metadata.superseded_by ? { superseded_by: metadata.superseded_by } : {}),
    },
    lifecycle === "active" ? ["superseded_by"] : [],
    previous.body,
  );

  return {
    ...previous,
    revision: nextRevision,
    lifecycle,
    metadata,
    raw,
    hash: digest(raw),
  };
}

/** Compute transitive dependent records affected by withdrawing/superseding `targetId`. */
export function computeLifecycleImpact(records: LoadedRecord[], targetId: string): {
  items: Array<{ id: string; title: string; kind: string; direct: boolean }>;
  total: number;
  message: string;
} {
  const affected = new Set([targetId]);
  const redirects = mergeRedirects(records);
  const refsOf = (r: LoadedRecord): string[] =>
    referenceIds(r.metadata).map((id) => redirects.get(id) ?? id);

  let changed = true;
  while (changed) {
    changed = false;
    for (const r of records) {
      if (
        r.valid &&
        r.lifecycle === "active" &&
        !affected.has(r.id) &&
        refsOf(r).some((ref) => affected.has(ref))
      ) {
        affected.add(r.id);
        changed = true;
      }
    }
  }

  const items = records
    .filter((r) => r.id !== targetId && affected.has(r.id))
    .map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      direct: refsOf(r).includes(targetId),
    }));

  return {
    items,
    total: items.length,
    message:
      "Known scoped dependencies are excluded from current retrieval; prose copies without explicit dependencies are not exhaustively detected.",
  };
}

/** Persist irreversible withdrawal tombstones and supersession guards in `state.sqlite`. */
export function observeWithdrawalsAndGuards(
  db: DatabaseSync,
  records: LoadedRecord[],
  binding: string,
): void {
  const upsertGuard = db.prepare(
    `INSERT INTO lifecycle_guards (binding, id, lifecycle, metadata)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(binding, id) DO UPDATE SET
       lifecycle = excluded.lifecycle,
       metadata = excluded.metadata
     WHERE lifecycle_guards.lifecycle = 'superseded' AND excluded.lifecycle = 'withdrawn'`,
  );
  const insertWithdrawal = db.prepare(
    "INSERT INTO withdrawals (binding, id) VALUES (?, ?) ON CONFLICT(binding, id) DO NOTHING",
  );

  for (const r of records) {
    if (r.lifecycle === "withdrawn" || r.lifecycle === "superseded") {
      upsertGuard.run(
        binding,
        r.id,
        r.lifecycle,
        JSON.stringify({
          lifecycle_change: r.metadata.lifecycle_change,
          superseded_by: r.metadata.superseded_by,
        }),
      );
    }
    if (r.lifecycle === "withdrawn") {
      insertWithdrawal.run(binding, r.id);
    }
  }
}

/** A successful journalled restore may lift supersession guards; withdrawal tombstones stay. */
export function releaseSupersessionGuards(
  db: DatabaseSync,
  ids: readonly string[],
  binding: string,
): void {
  const release = db.prepare(
    "DELETE FROM lifecycle_guards WHERE binding = ? AND id = ? AND lifecycle = 'superseded'",
  );
  for (const id of ids) {
    release.run(binding, id);
  }
}

/** Read all durable withdrawal tombstone IDs for `binding`. */
export function readWithdrawnIds(db: DatabaseSync, binding: string): Set<string> {
  const rows = db
    .prepare("SELECT id FROM withdrawals WHERE binding = ?")
    .all(binding) as Array<{ id: string }>;
  return new Set(rows.map((row) => String(row.id)));
}

/** Apply durable lifecycle guards and withdrawal tombstones onto scanned records in memory. */
export function applyLifecycleGuards(
  db: DatabaseSync,
  records: LoadedRecord[],
  binding: string,
): void {
  const guards = new Map(
    (
      db
        .prepare("SELECT id, lifecycle, metadata FROM lifecycle_guards WHERE binding = ?")
        .all(binding) as Array<{ id: string; lifecycle: string; metadata: string }>
    ).map((row) => [String(row.id), row]),
  );
  const withdrawn = readWithdrawnIds(db, binding);

  for (const record of records) {
    const guard = guards.get(record.id);
    if (guard) {
      const parsedMeta = JSON.parse(guard.metadata) as Record<string, unknown>;
      record.lifecycle = guard.lifecycle as LifecycleState;
      record.metadata = {
        ...record.metadata,
        ...parsedMeta,
        lifecycle: record.lifecycle,
      };
    }
    if (withdrawn.has(record.id)) {
      record.lifecycle = "withdrawn";
      record.metadata = { ...record.metadata, lifecycle: "withdrawn" };
    }
  }
}
