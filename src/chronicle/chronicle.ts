import type { DatabaseSync } from "node:sqlite";
import { Check } from "typebox/value";
import {
  ChronicleDayInputSchema,
  ChronicleLastSeenInputSchema,
  TimelineInputSchema,
} from "../contract.js";
import { runImmediateTx } from "../host-compat/sqlite.js";
import {
  FEATURE_BUDGET,
  SAFE_OUTPUT_BUDGET,
  inspectPluginJsonValue,
  truncateExcerpt,
  truncateTitle,
} from "../feature-budget.js";
import { mergeRedirects, computeEligibleVaultRecords } from "../vault/lifecycle.js";
import { digest, type LoadedRecord } from "../vault/model.js";
import type {
  ChronicleFreshness,
  ChronicleItem,
  ChronicleOutput,
  ChronicleScanData,
  DayQueryInput,
  LastSeenOutput,
  LastSeenQueryInput,
  TimelineQueryInput,
  TemporalReference,
} from "./contract-types.js";
import { chronologicalIds, reconcileChronicle } from "./index.js";
import {
  calendarDay,
  dateInterval,
  recordDate,
  sameTemporalDate,
  shiftDay,
  timeBounds,
  type TimeField,
} from "./temporal-query.js";

const LAST_SEEN_MESSAGE =
  "Latest eligible dated context; a mention is not proof of contact. No match does not establish absence of an interaction.";

type Row = { row: ChronicleItem; source?: LoadedRecord };

/** Render a compact source-addressable temporal result without exposing raw frontmatter. */
function item(
  record: LoadedRecord,
  field: TimeField,
  visible: Set<string>,
): ChronicleItem {
  const date = recordDate(record, field)!;
  return {
    record: reference(record, visible),
    date,
    dateField: field,
    precision: date.length === 10 ? "day" : "instant",
    summary: truncateExcerpt(record.body.trim()),
    entities: (record.metadata.entities ?? [])
      .filter((id) => visible.has(id))
      .slice(0, FEATURE_BUDGET.maxTimelineEntitiesPerRow),
    ...(record.metadata.source_page && visible.has(record.metadata.source_page)
      ? { sourcePage: record.metadata.source_page }
      : {}),
    evidenceCount: record.metadata.evidence?.length ?? 0,
  };
}

/** Lifecycle and replacement identities are filtered through the same authorized result set. */
function reference(record: LoadedRecord, visible: Set<string>): TemporalReference {
  const { id, title, path, kind, type, revision, hash, lifecycle } = record;
  const replacement = record.metadata.superseded_by;
  return {
    id,
    title: truncateTitle(title),
    path,
    kind,
    type,
    revision,
    hash,
    lifecycle,
    ...(replacement && visible.has(replacement) ? { supersededBy: replacement } : {}),
    ...(record.metadata.expires_at ? { expiresAt: record.metadata.expires_at } : {}),
  };
}

/** Validate a day/week query and compare timestamp calendar days in the requested zone. */
function dayPredicate(input: DayQueryInput): (value: string) => boolean {
  dateInterval(input.date);
  if (input.date.length !== 10) {
    throw new Error("date must be YYYY-MM-DD.");
  }
  // Construct even for an empty result, so invalid zones never masquerade as no matches.
  calendarDay(input.date, input.timezone);
  const weekday = new Date(input.date).getUTCDay();
  const first = input.week ? shiftDay(input.date, -(weekday + 6) % 7) : input.date;
  const last = input.week ? shiftDay(first, 6) : first;
  return (value) => {
    const day = calendarDay(value, input.timezone);
    return day >= first && day <= last;
  };
}

/** Query one authoritative scoped snapshot through its rebuildable SQLite date index. */
export function chronicleQuery(
  db: DatabaseSync,
  data: ChronicleScanData,
  binding: string,
  withdrawn: ReadonlySet<string>,
  requested: TimelineQueryInput,
  onDay?: DayQueryInput,
): ChronicleOutput {
  const records = computeEligibleVaultRecords(
    [...data.records],
    new Set(withdrawn),
    requested.eligibility === "include_inactive",
  );
  // An entity filter naming a merged page asks about the page it was merged into.
  const merged = mergeRedirects(data.records).get(requested.entity ?? "");
  const input =
    merged && !withdrawn.has(requested.entity!) ? { ...requested, entity: merged } : requested;
  const byId = new Map(records.map((r) => [r.id, r]));
  const visible = new Set(byId.keys());
  const predicate = onDay ? dayPredicate(onDay) : undefined;
  const field = input.timeField ?? "occurred_at";
  const run = runImmediateTx(db, () => ({
    snapshot: reconcileChronicle(db, records, binding),
    ids: chronologicalIds(db, binding, input),
  }));
  let ids = run.ids;
  // A cursor belongs to both a source snapshot and a particular query.
  const snapshot = digest(
    JSON.stringify([
      run.snapshot,
      field,
      input.entity ?? null,
      input.kind ?? null,
      input.since ?? null,
      input.until ?? null,
      input.order ?? "desc",
      input.eligibility ?? "current",
      input.includeSources ?? false,
      onDay ? [onDay.date, onDay.week ?? false, onDay.timezone ?? "UTC"] : null,
    ]),
  );
  if (input.snapshot && input.snapshot !== snapshot) {
    throw new Error("Memory changed; restart temporal pagination without offset or snapshot.");
  }
  if (input.entity && (!byId.has(input.entity) || byId.get(input.entity)!.kind !== "page")) {
    ids = [];
  }
  const matched = recordRows(input, field, ids, byId, visible, predicate);
  const offset = input.offset ?? 0;
  const limit = Math.max(
    1,
    Math.min(
      FEATURE_BUDGET.maxTimelineLimit,
      input.limit ?? FEATURE_BUDGET.defaultTimelineLimit,
    ),
  );
  const result: ChronicleOutput = {
    items: [],
    total: matched.length,
    offset,
    nextOffset: null,
    snapshot,
    freshness: freshness(data),
    ...(input.includeSources ? { sources: [] } : {}),
    coverage: {
      complete: data.issues.length === 0,
      message:
        "Structured dated records only; undated records and Markdown-only timeline bullets are not inferred. Source dates retain their precision. " +
        (data.issues.length
          ? "Some authorized source material has validation issues; inspect diagnostics."
          : ""),
    },
  };
  // Admit each row together with its source summary and final continuation metadata.
  for (const build of matched.slice(offset, offset + limit)) {
    const { row, source } = build();
    const sources = result.sources ? [...result.sources] : undefined;
    if (sources && source && !sources.some((r) => r.id === source.id)) {
      sources.push(reference(source, visible));
    }
    const count = result.items.length + 1;
    const candidate: ChronicleOutput = {
      ...result,
      items: [...result.items, row],
      ...(sources ? { sources } : {}),
      nextOffset: offset + count < matched.length ? offset + count : null,
    };
    const inspection = inspectPluginJsonValue(candidate, {
      maxNodes: SAFE_OUTPUT_BUDGET.maxJsonNodes,
      maxSerializedBytes: SAFE_OUTPUT_BUDGET.chronicleMaxBytes,
    });
    if (!inspection.ok) {
      if (!result.items.length) {
        throw new Error("Temporal record exceeds response budget; inspect the record directly.");
      }
      break;
    }
    result.items = candidate.items;
    result.nextOffset = candidate.nextOffset;
    if (sources) {
      result.sources = sources;
    }
  }
  return result;
}

function freshness(data: ChronicleScanData): ChronicleFreshness {
  return { state: "fresh", checkedAt: data.checkedAt ?? new Date().toISOString() };
}

/** Dated records in index order; rows are built only for the requested window. */
function recordRows(
  input: TimelineQueryInput,
  field: TimeField,
  ids: string[],
  byId: Map<string, LoadedRecord>,
  visible: Set<string>,
  predicate?: (value: string) => boolean,
): Array<() => Row> {
  // Group only explicit representations of the same source event with an identical date.
  // Dated claims about other events remain separate even when sourced from that meeting.
  const candidates = ids
    .map((id) => byId.get(id))
    .filter(
      (r): r is LoadedRecord => Boolean(r) && (!input.kind || r!.type === input.kind),
    );
  const represented = new Set(
    candidates
      .filter(
        (r) =>
          r.metadata.source_event &&
          r.metadata.source_page &&
          sameTemporalDate(
            recordDate(r, field),
            byId.has(r.metadata.source_page)
              ? recordDate(byId.get(r.metadata.source_page)!, field)
              : undefined,
          ),
      )
      .map((r) => r.metadata.source_page!),
  );
  return candidates
    .filter(
      (r) =>
        (field !== "occurred_at" || !represented.has(r.id)) &&
        (!predicate || predicate(recordDate(r, field)!)),
    )
    .map((record) => () => {
      const row = item(record, field, visible);
      const source = row.sourcePage
        ? byId.get(row.sourcePage)
        : record.kind === "page"
          ? record
          : undefined;
      return { row, ...(source ? { source } : {}) };
    });
}

/** Shape the last-seen projection from a descending one-row chronicle result. */
export function lastSeenOutput(
  input: LastSeenQueryInput,
  cutoff: string,
  result: ChronicleOutput,
): LastSeenOutput {
  return {
    entity: input.entity,
    selection: {
      timeField: "occurred_at",
      onOrBefore: cutoff,
      eligibility: input.eligibility ?? "current",
    },
    last: result.items[0] ?? null,
    snapshot: result.snapshot,
    freshness: result.freshness,
    ...(result.sources ? { sources: result.sources } : {}),
    message: LAST_SEEN_MESSAGE,
  };
}

/** An operator can inspect an unprovisioned store without creating its files or database. */
export function emptyChronicle(
  input: TimelineQueryInput,
  onDay?: DayQueryInput,
): ChronicleOutput {
  if (!Check(TimelineInputSchema, input) || (onDay && !Check(ChronicleDayInputSchema, onDay))) {
    throw new Error("Invalid temporal query input.");
  }
  timeBounds(input);
  if (onDay) {
    dayPredicate(onDay);
  }
  const snapshot = digest(
    JSON.stringify([
      "unprovisioned",
      { ...input, offset: undefined, limit: undefined, snapshot: undefined },
      onDay ?? null,
    ]),
  );
  if (input.snapshot && input.snapshot !== snapshot) {
    throw new Error("Memory changed; restart temporal pagination without offset or snapshot.");
  }
  return {
    items: [],
    total: 0,
    offset: input.offset ?? 0,
    nextOffset: null,
    snapshot,
    freshness: { state: "fresh", checkedAt: new Date().toISOString() },
    ...(input.includeSources ? { sources: [] } : {}),
    coverage: {
      complete: true,
      message: "This store has not been provisioned; no dated records are available.",
    },
  };
}

/** Empty last-seen projection for an unprovisioned store. */
export function emptyLastSeen(input: LastSeenQueryInput): LastSeenOutput {
  if (!Check(ChronicleLastSeenInputSchema, input)) {
    throw new Error("Invalid last-seen input.");
  }
  const cutoff = input.occurredOnOrBefore ?? new Date().toISOString();
  const result = emptyChronicle({
    entity: input.entity,
    until: cutoff,
    eligibility: input.eligibility,
    includeSources: input.includeSources,
  });
  return {
    entity: input.entity,
    selection: {
      timeField: "occurred_at",
      onOrBefore: cutoff,
      eligibility: input.eligibility ?? "current",
    },
    last: null,
    snapshot: result.snapshot,
    freshness: result.freshness,
    ...(result.sources ? { sources: result.sources } : {}),
    message:
      "This store has not been provisioned; no dated context is available. Absence is not proof of no interaction.",
  };
}
