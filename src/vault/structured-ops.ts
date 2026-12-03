import { createHash } from "node:crypto";
import {
  canonicalJson,
  parseMarkdownRecord,
  updateFrontmatterYaml,
  type LoadedRecord,
  type RecordMetadata,
  type VaultEvidence,
} from "./model.js";

/** camelCase `sag_create_claim` payload mapped onto one `remember` item. */
export type CreateClaimToolInput = {
  requestId: string;
  expectedVaultId?: string;
  expectedOntologyFingerprint: string;
  attribution?: string;
  claim: {
    kind: "fact" | "preference" | "decision" | "commitment" | "event" | "belief";
    text: string;
    entities?: string[];
    origin?: "source" | "user_belief" | "agent_inference";
    subject?: string;
    about?: string;
    inferSubject?: boolean;
    occurredAt?: string;
    dueAt?: string;
    validFrom?: string;
    validUntil?: string;
    expiresAt?: string;
    owner?: string;
    attribution?: string;
    evidence?: VaultEvidence[];
    dependencies?: string[];
  };
};

export type RememberInputLike = {
  requestId: string;
  expectedVaultId?: string;
  expectedOntologyFingerprint?: string;
  attribution?: string;
  items: Array<{
    kind: CreateClaimToolInput["claim"]["kind"];
    text: string;
    entities?: string[];
    subject?: string;
    about?: string;
    infer_subject?: boolean;
    origin?: CreateClaimToolInput["claim"]["origin"];
    occurred_at?: string;
    due_at?: string;
    valid_from?: string;
    valid_until?: string;
    expires_at?: string;
    owner?: string;
    attribution?: string;
    evidence?: VaultEvidence[];
    dependencies?: string[];
  }>;
};

/** Map the agent-facing claim shape to the existing single-item `remember` payload. */
export function toRememberInput(input: CreateClaimToolInput): RememberInputLike {
  const claim = input.claim;
  return {
    requestId: input.requestId,
    ...(input.expectedVaultId ? { expectedVaultId: input.expectedVaultId } : {}),
    expectedOntologyFingerprint: input.expectedOntologyFingerprint,
    ...(input.attribution ? { attribution: input.attribution } : {}),
    items: [
      {
        kind: claim.kind,
        text: claim.text,
        ...(claim.entities ? { entities: claim.entities } : {}),
        ...(claim.subject !== undefined ? { subject: claim.subject } : {}),
        ...(claim.about !== undefined ? { about: claim.about } : {}),
        ...(claim.inferSubject !== undefined ? { infer_subject: claim.inferSubject } : {}),
        ...(claim.origin !== undefined ? { origin: claim.origin } : {}),
        ...(claim.occurredAt !== undefined ? { occurred_at: claim.occurredAt } : {}),
        ...(claim.dueAt !== undefined ? { due_at: claim.dueAt } : {}),
        ...(claim.validFrom !== undefined ? { valid_from: claim.validFrom } : {}),
        ...(claim.validUntil !== undefined ? { valid_until: claim.validUntil } : {}),
        ...(claim.expiresAt !== undefined ? { expires_at: claim.expiresAt } : {}),
        ...(claim.owner !== undefined ? { owner: claim.owner } : {}),
        ...(claim.attribution !== undefined ? { attribution: claim.attribution } : {}),
        ...(claim.evidence !== undefined ? { evidence: claim.evidence } : {}),
        ...(claim.dependencies !== undefined ? { dependencies: claim.dependencies } : {}),
      },
    ],
  };
}

const normalize = (value: string): string =>
  value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

/** Stable merge identity for retained evidence: path, hash, and range (quote excluded). */
export function evidenceKey(evidence: VaultEvidence): string {
  return [
    evidence.path,
    evidence.sha256,
    evidence.startLine ?? evidence.start_line ?? "",
    evidence.endLine ?? evidence.end_line ?? "",
    evidence.startByte ?? evidence.start_byte ?? "",
    evidence.endByte ?? evidence.end_byte ?? "",
  ].join("|");
}

/** Append retained evidence while dropping exact duplicates (path/hash/range). */
export function mergeEvidence(
  existing: readonly VaultEvidence[],
  additions: readonly VaultEvidence[],
): VaultEvidence[] {
  const seen = new Set(existing.map(evidenceKey));
  const merged = [...existing];
  for (const evidence of additions) {
    const key = evidenceKey(evidence);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(evidence);
    }
  }
  return merged;
}

/** Add/remove aliases case-insensitively, preserving the original spelling of survivors. */
export function applyAliasChanges(
  existing: readonly string[],
  changes: { add?: readonly string[]; remove?: readonly string[] },
): string[] {
  const addKeys = new Set((changes.add ?? []).map(normalize).filter(Boolean));
  const removeKeys = new Set((changes.remove ?? []).map(normalize).filter(Boolean));
  for (const key of addKeys) {
    if (removeKeys.has(key)) {
      throw new Error(`Alias "${key}" cannot be added and removed in the same request.`);
    }
  }
  const aliases = existing.filter((alias) => !removeKeys.has(normalize(alias)));
  const present = new Set(aliases.map(normalize));
  for (const alias of changes.add ?? []) {
    const key = normalize(alias);
    if (key && !present.has(key)) {
      present.add(key);
      aliases.push(alias);
    }
  }
  return aliases;
}

/** True when an alias carries a typed identity key such as `email:<address>`. */
export function isIdentityAlias(alias: string): boolean {
  return /^[a-z][a-z0-9_-]*:\S+$/i.test(alias.trim());
}

export type AnnotationChanges = {
  annotations?: Partial<
    Pick<
      RecordMetadata,
      | "record_class"
      | "source_page"
      | "source_event"
      | "identity"
      | "attribution_confidence"
      | "continuity"
    >
  >;
  entities?: string[];
  addEvidence?: VaultEvidence[];
  aliases?: { add?: string[]; remove?: string[] };
};

/**
 * Build a metadata-only revision: revision/updated_at plus the supplied annotation, entity,
 * evidence, and alias changes. Body, title, and lifecycle are never rewritten.
 */
export function buildAnnotationRevision(
  previous: LoadedRecord,
  changes: AnnotationChanges,
  now = new Date().toISOString(),
): { record: LoadedRecord; raw: string } {
  const updates: Record<string, unknown> = {
    revision: previous.revision + 1,
    updated_at: now,
  };
  const removals: string[] = [];

  if (changes.annotations) {
    for (const [key, value] of Object.entries(changes.annotations)) {
      if (value !== undefined) {
        updates[key] = value;
      }
    }
  }
  if (changes.entities !== undefined) {
    if (changes.entities.length > 0) {
      updates.entities = changes.entities;
    } else {
      removals.push("entities");
    }
  }
  if (changes.addEvidence?.length) {
    updates.evidence = mergeEvidence(previous.metadata.evidence ?? [], changes.addEvidence);
  }
  if (changes.aliases) {
    const aliases = applyAliasChanges(previous.metadata.aliases ?? [], changes.aliases);
    if (aliases.length > 0) {
      updates.aliases = aliases;
    } else {
      removals.push("aliases");
    }
  }

  const raw = updateFrontmatterYaml(previous.raw, updates, removals, previous.body);
  return { record: parseMarkdownRecord(raw, previous.path), raw };
}

const canonicalValue = (value: unknown): string =>
  value === undefined ? "undefined" : canonicalJson(value);

/** True when the requested annotation change would alter at least one stored field. */
export function hasEffectiveAnnotationChanges(
  previous: LoadedRecord,
  changes: AnnotationChanges,
): boolean {
  if (changes.annotations) {
    for (const [key, value] of Object.entries(changes.annotations)) {
      if (
        value !== undefined &&
        canonicalValue(previous.metadata[key as keyof RecordMetadata]) !== canonicalValue(value)
      ) {
        return true;
      }
    }
  }
  if (
    changes.entities !== undefined &&
    canonicalValue(previous.metadata.entities ?? []) !== canonicalValue(changes.entities)
  ) {
    return true;
  }
  if (
    changes.addEvidence?.length &&
    mergeEvidence(previous.metadata.evidence ?? [], changes.addEvidence).length >
      (previous.metadata.evidence ?? []).length
  ) {
    return true;
  }
  if (changes.aliases) {
    const aliases = applyAliasChanges(previous.metadata.aliases ?? [], changes.aliases);
    if (canonicalValue(aliases) !== canonicalValue(previous.metadata.aliases ?? [])) {
      return true;
    }
  }
  return false;
}

export type RelinkOutcome = "linked" | "ambiguous" | "no_subject";
export type RelinkTier = "page" | "hint" | "mention";

export type RelinkPlan = {
  record: LoadedRecord;
  outcome: RelinkOutcome;
  tier?: RelinkTier;
  subject?: LoadedRecord;
  reason?: string;
};

function pageNameKey(page: LoadedRecord): string[] {
  return [page.id, page.title, ...(page.metadata.aliases ?? [])]
    .map((name) => normalize(name))
    .filter((name) => name.length > 0);
}

/**
 * Capitalized role and business terms that are not names, so a bare mention of
 * "AI" or "HR" never links a claim to a same-named page.
 */
const ROLE_AND_TERM_TOKENS = new Set([
  "ceo", "cfo", "cto", "coo", "cmo", "cpo", "cro", "vp", "svp", "evp", "gm", "pm",
  "hr", "qa", "ops", "api", "sdk", "ai", "ml", "mvp", "kpi", "okr", "okrs", "arr",
  "mrr", "ipo", "loi", "nda", "saas", "b2b", "b2c", "pr", "ui", "ux", "q1", "q2",
  "q3", "q4", "h1", "h2", "fy", "eod", "eow", "asap", "faq", "tbd", "n/a",
]);

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Names that are safe to look for: at least two characters and not a bare role term. */
function isMentionName(name: string): boolean {
  return name.length >= 2 && (/\s/u.test(name) || !ROLE_AND_TERM_TOKENS.has(name));
}

/** Token-boundary match so "AI" never matches "email" and "Al" never matches "also". */
function mentionsName(text: string, name: string): boolean {
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`,
    "u",
  ).test(text);
}

function matchHint(activePages: readonly LoadedRecord[], hint: string): {
  page?: LoadedRecord;
  ambiguous: boolean;
} {
  const needle = normalize(hint);
  if (!needle) {
    return { ambiguous: false };
  }
  const matches = activePages.filter((page) => pageNameKey(page).includes(needle));
  if (matches.length === 1) {
    return { page: matches[0]!, ambiguous: false };
  }
  return { ambiguous: matches.length > 1 };
}

function matchedEntityMentions(
  entityPages: readonly LoadedRecord[],
  body: string,
): LoadedRecord[] {
  const text = normalize(body);
  const matches = new Map<string, LoadedRecord>();
  for (const page of entityPages) {
    const names = [page.title, ...(page.metadata.aliases ?? [])]
      .map((name) => normalize(name))
      .filter(isMentionName);
    if (names.some((name) => mentionsName(text, name))) {
      matches.set(page.id, page);
    }
  }
  return [...matches.values()];
}

/**
 * Decide one unlinked claim's subject with zero model calls, in priority order:
 * its recorded source page, the one active page its `subject_hint` names, then the
 * one entity page its body names with no competing entity.
 */
export function planRelink(
  record: LoadedRecord,
  activePages: readonly LoadedRecord[],
  entityPages: readonly LoadedRecord[],
): RelinkPlan {
  const sourceId = record.metadata.source_page;
  if (sourceId) {
    const source = activePages.find((page) => page.id === sourceId);
    if (source) {
      return { record, outcome: "linked", tier: "page", subject: source };
    }
  }
  let hintAmbiguous = false;
  const hint = record.metadata.subject_hint;
  if (hint) {
    const matched = matchHint(activePages, hint);
    if (matched.page) {
      return { record, outcome: "linked", tier: "hint", subject: matched.page };
    }
    hintAmbiguous = matched.ambiguous;
  }
  const mentions = matchedEntityMentions(entityPages, record.body);
  if (mentions.length === 1) {
    return { record, outcome: "linked", tier: "mention", subject: mentions[0]! };
  }
  if (mentions.length > 1) {
    return { record, outcome: "ambiguous", reason: "ambiguous_mention" };
  }
  if (hintAmbiguous) {
    return { record, outcome: "ambiguous", reason: "ambiguous_hint" };
  }
  return { record, outcome: "no_subject", reason: "no_page" };
}

/** Stable request ID per claim revision + subject, so an interrupted relink replays its publish. */
export function relinkRequestId(
  record: Pick<LoadedRecord, "id" | "revision">,
  subjectId: string,
): string {
  const bytes = createHash("sha256")
    .update("memory-sag-relink\0")
    .update(record.id)
    .update("\0")
    .update(String(record.revision))
    .update("\0")
    .update(subjectId)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
