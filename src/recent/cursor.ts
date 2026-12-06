/**
 * Pure (zero-I/O) cursor + merge helpers for the cross-source `recent` timeline.
 * Ordering mirrors SQLite `BINARY` collation exactly: `at DESC`, `id ASC`,
 * `sourceKind ASC` — never `localeCompare`, whose result depends on the system locale.
 */

export type RecentSourceKind = "vault" | "library";

export type RecentSortKey = {
  at: string;
  id: string;
  sourceKind: RecentSourceKind;
};

export type RecentCursorPayload = {
  v: 1;
  at: string;
  sourceKind: RecentSourceKind;
  id: string;
  /** Display-only offset continuation; never used for SQL filtering. */
  offset?: number;
};

export type ParsedRecentCursor =
  | { kind: "none" }
  | { kind: "legacy-offset"; offset: number }
  | { kind: "keyset"; cursor: RecentCursorPayload };

const LEGACY_OFFSET_RE = /^\d{1,12}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/** Total order over recent rows: `at` DESC, then `id` ASC, then `sourceKind` ASC. */
export function compareRecentKeys(a: RecentSortKey, b: RecentSortKey): number {
  if (a.at > b.at) return -1;
  if (a.at < b.at) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  if (a.sourceKind < b.sourceKind) return -1;
  if (a.sourceKind > b.sourceKind) return 1;
  return 0;
}

export function encodeRecentCursor(payload: RecentCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** Decode a cursor string, accepting the legacy numeric offset form; throws on corruption. */
export function decodeRecentCursor(raw: string | undefined): ParsedRecentCursor {
  if (raw === undefined) {
    return { kind: "none" };
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { kind: "none" };
  }
  if (LEGACY_OFFSET_RE.test(trimmed)) {
    return { kind: "legacy-offset", offset: Number(trimmed) };
  }
  if (!BASE64URL_RE.test(trimmed)) {
    throw new Error("Invalid recent cursor.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8"));
  } catch {
    throw new Error("Invalid recent cursor.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid recent cursor.");
  }
  const candidate = parsed as Record<string, unknown>;
  const valid =
    candidate.v === 1 &&
    typeof candidate.at === "string" &&
    (candidate.sourceKind === "vault" || candidate.sourceKind === "library") &&
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    (candidate.offset === undefined ||
      (typeof candidate.offset === "number" &&
        Number.isInteger(candidate.offset) &&
        candidate.offset >= 0));
  if (!valid) {
    throw new Error("Invalid recent cursor.");
  }
  return {
    kind: "keyset",
    cursor: {
      v: 1,
      at: candidate.at as string,
      sourceKind: candidate.sourceKind as RecentSourceKind,
      id: candidate.id as string,
      ...(candidate.offset !== undefined ? { offset: candidate.offset as number } : {}),
    },
  };
}

/** Linear two-pointer merge of two already-sorted recent lists; returns the first `take`. */
export function mergeSortedRecent<T extends RecentSortKey>(
  left: readonly T[],
  right: readonly T[],
  take: number,
): T[] {
  const out: T[] = [];
  let i = 0;
  let j = 0;
  while (out.length < take && (i < left.length || j < right.length)) {
    if (i >= left.length) {
      out.push(right[j++]!);
      continue;
    }
    if (j >= right.length) {
      out.push(left[i++]!);
      continue;
    }
    out.push(compareRecentKeys(left[i]!, right[j]!) <= 0 ? left[i++]! : right[j++]!);
  }
  return out;
}
