import { randomUUID } from "node:crypto";
import { Check } from "typebox/value";
import { contract } from "../contract.js";
import { truncateUtf16Safe } from "../host-compat/text.js";
import { checkPageBodyBudget } from "./lifecycle.js";
import {
  RECORD_FORMAT,
  canonicalJson,
  digest,
  parseMarkdownRecord,
  serializeMarkdownRecord,
  type LoadedRecord,
  type RecordEnvelope,
  type VaultEvidence,
} from "./model.js";

/** Source identity shared by `sag_publish_batch` and `sag_source_check`. */
export type SourceIdentity = {
  provider: string;
  key: string;
  sha256: string;
};

export type SourceCheckInput = SourceIdentity;

export type SourceCheckOutput = {
  state: "missing" | "unchanged" | "changed";
  receipt: import("./storage.js").VaultReceipt | null;
  message: string;
};

export type BatchItemKind = "page" | "claim" | "relationship";

export type PublishBatchItem = {
  key: string;
  kind: BatchItemKind;
  input: Record<string, unknown>;
};

export type PublishBatchInput = {
  requestId: string;
  expectedVaultId: string;
  expectedOntologyFingerprint: string;
  source?: SourceIdentity;
  expectedPreviousRequestId?: string;
  items: PublishBatchItem[];
};

export type PublishBatchReportItem = {
  key: string;
  kind: BatchItemKind;
  id: string;
  revision: number;
  hash: string;
};

export type PublishBatchReport = {
  items: PublishBatchReportItem[];
  source?: { state: "missing" | "unchanged" | "changed"; requestId: string };
};

export type PublishBatchOutput = {
  ok: boolean;
  receipt: import("./storage.js").VaultReceipt;
  report: PublishBatchReport;
};

const ITEM_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MAX_BATCH_BYTES = 1024 * 1024;
const MAX_BATCH_ITEMS = 25;
const WIKILINK_REF = /\[\[@([a-z][a-z0-9_-]{0,39})(\|[^\]\n]+)?\]\]/g;

const PAGE_INPUT_FIELDS = new Set([
  "type",
  "title",
  "body",
  "aliases",
  "tags",
  "fields",
  "dependencies",
  "evidence",
  "attachments",
  "attribution",
  "source",
  "record_class",
]);
const CLAIM_FIELDS = new Set([
  "kind",
  "text",
  "entities",
  "origin",
  "subject",
  "about",
  "inferSubject",
  "occurredAt",
  "dueAt",
  "validFrom",
  "validUntil",
  "expiresAt",
  "owner",
  "attribution",
  "evidence",
  "dependencies",
]);
const RELATIONSHIP_FIELDS = new Set([
  "type",
  "label",
  "from",
  "to",
  "fields",
  "validFrom",
  "validUntil",
  "expiresAt",
  "attribution",
  "evidence",
]);
const FENCE_FIELDS = ["requestId", "expectedVaultId", "expectedOntologyFingerprint"] as const;

const normalizeQueryText = (value: string): string =>
  value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

type BatchOntologyDefinition = {
  kind: "page" | "relationship";
  name: string;
  directory: string;
  from_types?: string[];
  to_types?: string[];
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertOnlyFields(
  value: Record<string, unknown>,
  allowed: Set<string>,
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new Error(`Unknown field "${key}" in ${label}.`);
    }
  }
}

/** Strict shape validation for a batch before any storage work happens. */
export function validateBatchInput(input: PublishBatchInput): void {
  if (!input || typeof input !== "object") {
    throw new Error("Batch input must be an object.");
  }
  if (Buffer.byteLength(canonicalJson(input), "utf8") > MAX_BATCH_BYTES) {
    throw new Error(
      "Batch exceeds 1 MiB. Use at most 25 records; retain originals with sag_attach.",
    );
  }
  if (!SHA256_PATTERN.test(input.expectedOntologyFingerprint ?? "")) {
    throw new Error("expectedOntologyFingerprint must be 64 lowercase hex characters.");
  }
  if (input.source) {
    if (!input.source.provider.trim() || input.source.provider.length > 80) {
      throw new Error("Source provider must be 1-80 characters.");
    }
    if (!input.source.key.trim() || input.source.key.length > 300) {
      throw new Error("Source key must be 1-300 characters.");
    }
    if (!SHA256_PATTERN.test(input.source.sha256)) {
      throw new Error("Source sha256 must be 64 lowercase hex characters.");
    }
  }
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > MAX_BATCH_ITEMS) {
    throw new Error(`Batch requires 1 to ${MAX_BATCH_ITEMS} items.`);
  }

  const keys = new Set<string>();
  for (const item of input.items) {
    if (!isObject(item)) {
      throw new Error("Each batch item must be an object.");
    }
    if (typeof item.key !== "string" || !ITEM_KEY_PATTERN.test(item.key)) {
      throw new Error(`Invalid batch key "${String(item.key)}"; use ^[a-z][a-z0-9_-]{0,39}$.`);
    }
    if (keys.has(item.key)) {
      throw new Error(`Duplicate batch key "${item.key}".`);
    }
    keys.add(item.key);

    if (item.kind !== "page" && item.kind !== "claim" && item.kind !== "relationship") {
      throw new Error(`Invalid batch item kind "${String(item.kind)}" for key "${item.key}".`);
    }
    if (!isObject(item.input)) {
      throw new Error(`Batch item "${item.key}" input must be an object.`);
    }
    for (const fence of FENCE_FIELDS) {
      if (item.input[fence] !== undefined) {
        throw new Error(
          `Batch item "${item.key}" must not repeat the batch-level fence "${fence}".`,
        );
      }
    }

    if (item.kind === "page") {
      if (item.input.id !== undefined) {
        throw new Error(
          `Page edits are not supported in sag_publish_batch yet; submit page creates without id and use sag_save_page for edits (item "${item.key}").`,
        );
      }
      assertOnlyFields(item.input, PAGE_INPUT_FIELDS, `page item "${item.key}"`);
      if (typeof item.input.title !== "string" || !item.input.title.trim()) {
        throw new Error(`Page item "${item.key}" requires a non-empty title.`);
      }
      if (typeof item.input.type !== "string" || !item.input.type.trim()) {
        throw new Error(`Page item "${item.key}" requires a page type.`);
      }
      if (typeof item.input.body !== "string") {
        throw new Error(`Page item "${item.key}" requires a string body.`);
      }
    } else if (item.kind === "claim") {
      assertOnlyFields(item.input, new Set(["attribution", "claim"]), `claim item "${item.key}"`);
      const claim = item.input.claim;
      if (!isObject(claim)) {
        throw new Error(`Claim item "${item.key}" requires a claim object.`);
      }
      assertOnlyFields(claim, CLAIM_FIELDS, `claim item "${item.key}"`);
      if (typeof claim.text !== "string" || !claim.text.trim()) {
        throw new Error(`Claim item "${item.key}" requires non-empty claim text.`);
      }
      if (typeof claim.kind !== "string" || !claim.kind) {
        throw new Error(`Claim item "${item.key}" requires a claim kind.`);
      }
    } else {
      assertOnlyFields(
        item.input,
        new Set(["relationship"]),
        `relationship item "${item.key}"`,
      );
      const rel = item.input.relationship;
      if (!isObject(rel)) {
        throw new Error(`Relationship item "${item.key}" requires a relationship object.`);
      }
      assertOnlyFields(rel, RELATIONSHIP_FIELDS, `relationship item "${item.key}"`);
      if (
        typeof rel.label !== "string" ||
        typeof rel.from !== "string" ||
        typeof rel.to !== "string"
      ) {
        throw new Error(`Relationship item "${item.key}" requires label, from, and to.`);
      }
      if (!Array.isArray(rel.evidence) || rel.evidence.length === 0) {
        throw new Error(`Relationship item "${item.key}" requires non-empty evidence.`);
      }
      if (typeof rel.attribution !== "string" || !rel.attribution.trim()) {
        throw new Error(`Relationship item "${item.key}" requires a non-empty attribution.`);
      }
    }
  }
}

/**
 * Pre-allocate one stable UUID per pure creation item. Page edits are rejected before
 * this point, so no item can reuse an existing record or another item's identity.
 */
export function assignBatchIds(
  items: readonly PublishBatchItem[],
  newId: () => string = randomUUID,
): Map<string, string> {
  const ids = new Map<string, string>();
  for (const item of items) {
    if (item.kind === "page" && item.input.id !== undefined) {
      throw new Error(
        `Page edits are not supported in sag_publish_batch yet; submit page creates without id (item "${item.key}").`,
      );
    }
    ids.set(item.key, newId());
  }
  if (new Set(ids.values()).size !== ids.size) {
    throw new Error("A batch cannot edit the same record twice.");
  }
  return ids;
}

function resolveRef(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value !== "string" || !value.startsWith("@")) {
    return value;
  }
  const id = ids.get(value.slice(1));
  if (!id) {
    throw new Error(`Unknown local batch reference "${value}".`);
  }
  return id;
}

function resolveRefArray(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  return Array.isArray(value) ? value.map((entry) => resolveRef(entry, ids)) : value;
}

function resolveWikilinks(text: string, ids: ReadonlyMap<string, string>): string {
  return text.replace(WIKILINK_REF, (_match, key: string, label?: string) => {
    const id = ids.get(key);
    if (!id) {
      throw new Error(`Unknown local batch reference "@${key}".`);
    }
    return `[[${id}${label ?? ""}]]`;
  });
}

/**
 * Clone an item payload, resolving typed ID fields and authored body wikilinks.
 * Prose, subject hints, fields, and retained evidence are never rewritten.
 */
export function resolveBatchRefs<T extends Record<string, unknown>>(
  kind: BatchItemKind,
  input: T,
  ids: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const value = structuredClone(input) as Record<string, unknown>;
  if (kind === "page") {
    if (value.dependencies !== undefined) {
      value.dependencies = resolveRefArray(value.dependencies, ids);
    }
    if (typeof value.body === "string") {
      value.body = resolveWikilinks(value.body, ids);
    }
    return value;
  }
  if (kind === "claim") {
    const claim = structuredClone(value.claim) as Record<string, unknown>;
    for (const field of ["entities", "dependencies"]) {
      if (claim[field] !== undefined) {
        claim[field] = resolveRefArray(claim[field], ids);
      }
    }
    if (claim.owner !== undefined) {
      claim.owner = resolveRef(claim.owner, ids);
    }
    if (typeof claim.text === "string") {
      claim.text = resolveWikilinks(claim.text, ids);
    }
    value.claim = claim;
    return value;
  }
  const rel = structuredClone(value.relationship) as Record<string, unknown>;
  rel.from = resolveRef(rel.from, ids);
  rel.to = resolveRef(rel.to, ids);
  value.relationship = rel;
  return value;
}

export type BatchPlanContext = {
  scope: RecordEnvelope["scope"];
  now: string;
  agentId: string;
  requestId: string;
  expectedVaultId: string;
  expectedOntologyFingerprint: string;
  ontology: { definitions: readonly BatchOntologyDefinition[] };
  existing: readonly LoadedRecord[];
  hubPercentile: number;
  defaultAttribution: string;
  resolvePath: (directory: string, title: string, id: string) => string;
};

export type BatchPlanItem = {
  key: string;
  kind: BatchItemKind;
  record: LoadedRecord;
  created: boolean;
};

export type BatchPlan = {
  /** Distinct records that need a file write, in input order. */
  records: LoadedRecord[];
  /** One entry per input item, including replayed duplicates of existing records. */
  items: BatchPlanItem[];
  artifacts: Record<string, string>;
};

function pageDefinition(context: BatchPlanContext, type: string): BatchOntologyDefinition {
  const def = context.ontology.definitions.find((d) => d.kind === "page" && d.name === type);
  if (!def) {
    throw new Error(`Unknown page type "${type}" in effective ontology.`);
  }
  return def;
}

function summarizeClaimTitle(text: string): string {
  const clean = text.trim().replace(/\s+/gu, " ");
  if (clean.length <= 200) {
    return clean;
  }
  const cut = truncateUtf16Safe(clean, 199);
  const space = cut.lastIndexOf(" ");
  return `${(space > 100 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function activePageIds(pages: readonly LoadedRecord[]): Map<string, LoadedRecord> {
  return new Map(pages.filter((p) => p.kind === "page" && p.lifecycle === "active").map((p) => [p.id, p]));
}

function claimSubject(
  claim: Record<string, unknown>,
  pages: readonly LoadedRecord[],
): string[] {
  const entities = Array.isArray(claim.entities) ? (claim.entities as string[]) : [];
  if (entities.length > 0) {
    for (const id of entities) {
      if (!pages.some((p) => p.id === id && p.kind === "page")) {
        throw new Error(`Referenced entity "${id}" is not an active page in scope.`);
      }
    }
    return entities;
  }
  const subject = typeof claim.subject === "string" ? claim.subject.trim() : "";
  if (subject) {
    const needle = normalizeQueryText(subject);
    const matches = pages.filter(
      (p) =>
        p.id === subject ||
        normalizeQueryText(p.title) === needle ||
        (p.metadata.aliases ?? []).some((alias) => normalizeQueryText(alias) === needle),
    );
    return matches.length === 1 ? [matches[0]!.id] : [];
  }
  if (claim.inferSubject === false) {
    return [];
  }
  const haystack = normalizeQueryText(
    typeof claim.about === "string" ? claim.about : typeof claim.text === "string" ? claim.text : "",
  );
  const matches = pages.filter((p) => {
    const names = [p.title, ...(p.metadata.aliases ?? [])]
      .map(normalizeQueryText)
      .filter((name) => name.length >= 2);
    return names.some((name) => haystack.includes(name));
  });
  return matches.length === 1 ? [matches[0]!.id] : [];
}

function claimSignature(kind: unknown, text: string, entities: readonly string[]): string {
  return [String(kind), normalizeQueryText(text), canonicalJson([...entities].sort())].join("\u0000");
}

type ClaimEntry = {
  entryIndex: number;
  itemIndex: number;
  item: PublishBatchItem;
  claim: Record<string, unknown>;
  text: string;
  entities: string[];
  signature: string;
  duplicateOf?: LoadedRecord;
  duplicateIndex?: number;
  record?: LoadedRecord;
};

/** Re-check every resolved item against the same TypeBox schema its single-record tool uses. */
function assertResolvedPayloads(
  items: readonly PublishBatchItem[],
  context: BatchPlanContext,
): void {
  for (const item of items) {
    const schema =
      item.kind === "page"
        ? contract.operations.save_page.input
        : item.kind === "claim"
          ? contract.operations.create_claim.input
          : contract.operations.create_relationship.input;
    const payload = {
      ...item.input,
      requestId: context.requestId,
      expectedVaultId: context.expectedVaultId,
      expectedOntologyFingerprint: context.expectedOntologyFingerprint,
    };
    if (!Check(schema, payload)) {
      throw new Error(`Invalid resolved payload for batch item "${item.key}".`);
    }
  }
}

/**
 * Build every batch record in memory against the scanned eligible set. Pages are built
 * first so any later claim or relationship may reference a page created in the same batch.
 * Claims dedupe exactly like `remember`: same kind, normalized text, and sorted entities
 * reuse an active claim (existing or planned) instead of inserting a duplicate.
 * No file or journal write happens here; callers publish the whole plan in one settlement.
 */
export function planBatchRecords(
  items: readonly PublishBatchItem[],
  ids: ReadonlyMap<string, string>,
  context: BatchPlanContext,
): BatchPlan {
  assertResolvedPayloads(items, context);

  const artifacts: Record<string, string> = {};
  const pages: LoadedRecord[] = [];
  const plannedWeb: LoadedRecord[] = [...context.existing];
  const pageById = new Map<string, LoadedRecord>();

  for (const item of items) {
    if (item.kind !== "page") {
      continue;
    }
    const input = item.input;
    const id = ids.get(item.key)!;
    const type = String(input.type);
    const def = pageDefinition(context, type);
    const body = String(input.body);
    const budget = checkPageBodyBudget(plannedWeb, id, body, context.hubPercentile);
    if (!budget.ok) {
      throw new Error(
        `Page item "${item.key}" body (${budget.actual} chars) exceeds budget (${budget.limit} chars). Extract large sections before expanding.`,
      );
    }
    const evidence: VaultEvidence[] = [
      ...((input.evidence as VaultEvidence[] | undefined) ?? []),
      ...((input.attachments as VaultEvidence[] | undefined) ?? []),
    ];
    if (isObject(input.source) && typeof input.source.text === "string") {
      const attribution = String(input.attribution ?? input.source.attribution ?? "");
      if (!attribution.trim()) {
        throw new Error(`Page item "${item.key}" source requires an attribution.`);
      }
      const artifactRel = `artifacts/${context.requestId}/sources/${item.key}.txt`;
      artifacts[artifactRel] = input.source.text;
      evidence.push({
        sourceKind: "vault",
        path: artifactRel,
        sha256: digest(input.source.text),
        attribution,
        start_line: 1,
        end_line: input.source.text.replace(/\r\n/g, "\n").split("\n").length,
      });
    }
    const attribution = input.attribution ?? (isObject(input.source) ? input.source.attribution : undefined);
    const envelope: RecordEnvelope = {
      format: RECORD_FORMAT,
      id,
      revision: 1,
      kind: "page",
      type,
      title: String(input.title),
      scope: context.scope as RecordEnvelope["scope"],
      recorded_at: context.now,
      updated_at: context.now,
      lifecycle: "active",
      fields: (input.fields as Record<string, unknown> | undefined) ?? {},
      ...(input.aliases !== undefined ? { aliases: input.aliases as string[] } : {}),
      ...(input.tags !== undefined ? { tags: input.tags as string[] } : {}),
      ...(input.dependencies !== undefined ? { dependencies: input.dependencies as string[] } : {}),
      ...(attribution !== undefined ? { attribution: String(attribution) } : {}),
      ...(evidence.length > 0 ? { evidence } : {}),
      ...(input.record_class !== undefined
        ? { record_class: input.record_class as "production" | "fixture" }
        : {}),
      body,
    };
    const relPath = context.resolvePath(def.directory, String(input.title), id);
    const record = parseMarkdownRecord(serializeMarkdownRecord(envelope), relPath);
    pages.push(record);
    plannedWeb.push(record);
    pageById.set(item.key, record);
  }

  const activePages = [...activePageIds(plannedWeb).values()];

  // Match `remember`'s exact duplicate rule against eligible active claims.
  const existingClaims = new Map<string, LoadedRecord>();
  for (const record of context.existing) {
    if (record.kind === "claim" && record.lifecycle === "active") {
      existingClaims.set(
        claimSignature(record.metadata.claim_kind, record.body, record.metadata.entities ?? []),
        record,
      );
    }
  }

  const claimEntries: ClaimEntry[] = [];
  const claimByItemIndex = new Map<number, ClaimEntry>();
  const plannedClaimSignatures = new Map<string, number>();
  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex]!;
    if (item.kind !== "claim") {
      continue;
    }
    const claim = item.input.claim as Record<string, unknown>;
    const text = String(claim.text);
    const entities = claimSubject(claim, activePages);
    const signature = claimSignature(claim.kind, text, entities);
    const entry: ClaimEntry = {
      entryIndex: claimEntries.length,
      itemIndex,
      item,
      claim,
      text,
      entities,
      signature,
    };
    const existing = existingClaims.get(signature);
    if (existing) {
      entry.duplicateOf = existing;
    } else {
      const prior = plannedClaimSignatures.get(signature);
      if (prior !== undefined) {
        entry.duplicateIndex = prior;
      } else {
        plannedClaimSignatures.set(signature, entry.entryIndex);
      }
    }
    claimEntries.push(entry);
    claimByItemIndex.set(itemIndex, entry);
  }

  // A shared excerpt backs newly created claims that omit evidence, matching `remember`.
  const defaultEvidenceByEntry = new Map<number, VaultEvidence>();
  const createdClaimTexts: string[] = [];
  for (const entry of claimEntries) {
    if (entry.duplicateOf || entry.duplicateIndex !== undefined) {
      continue;
    }
    const explicit = entry.claim.evidence;
    if (!Array.isArray(explicit) || explicit.length === 0) {
      createdClaimTexts.push(entry.text);
    }
  }
  if (createdClaimTexts.length > 0) {
    const excerptText = createdClaimTexts.join("\n");
    const excerptRel = `artifacts/${context.requestId}/excerpt.txt`;
    artifacts[excerptRel] = excerptText;
    const defaultEvidence: VaultEvidence = {
      sourceKind: "vault",
      path: excerptRel,
      sha256: digest(excerptText),
      filename: "excerpt.txt",
      mediaType: "text/plain",
      size: Buffer.byteLength(excerptText, "utf8"),
      attribution: context.defaultAttribution,
      start_line: 1,
      end_line: excerptText.replace(/\r\n/g, "\n").split("\n").length,
    };
    for (const entry of claimEntries) {
      if (entry.duplicateOf || entry.duplicateIndex !== undefined) {
        continue;
      }
      const explicit = entry.claim.evidence;
      if (!Array.isArray(explicit) || explicit.length === 0) {
        defaultEvidenceByEntry.set(entry.entryIndex, defaultEvidence);
      }
    }
  }

  const plannedById = new Map<string, LoadedRecord>(pages.map((page) => [page.id, page]));
  const records: LoadedRecord[] = [];
  const planItems: BatchPlanItem[] = [];

  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex]!;
    const id = ids.get(item.key)!;
    if (item.kind === "page") {
      const record = pageById.get(item.key)!;
      records.push(record);
      planItems.push({ key: item.key, kind: "page", record, created: true });
      continue;
    }
    if (item.kind === "claim") {
      const entry = claimByItemIndex.get(itemIndex)!;
      if (entry.duplicateOf) {
        planItems.push({ key: item.key, kind: "claim", record: entry.duplicateOf, created: false });
        continue;
      }
      if (entry.duplicateIndex !== undefined) {
        const prior = claimEntries[entry.duplicateIndex]!;
        planItems.push({ key: item.key, kind: "claim", record: prior.record!, created: false });
        continue;
      }
      const evidence =
        (entry.claim.evidence as VaultEvidence[] | undefined)?.length
          ? (entry.claim.evidence as VaultEvidence[])
          : [defaultEvidenceByEntry.get(entry.entryIndex)!];
      const title = summarizeClaimTitle(entry.text);
      const relPath = context.resolvePath("claims/", title, id);
      const envelope: RecordEnvelope = {
        format: RECORD_FORMAT,
        id,
        revision: 1,
        kind: "claim",
        title,
        scope: context.scope as RecordEnvelope["scope"],
        recorded_at: context.now,
        updated_at: context.now,
        lifecycle: "active",
        claim_kind: entry.claim.kind as RecordEnvelope["claim_kind"],
        assertion_origin: (entry.claim.origin as RecordEnvelope["assertion_origin"]) ?? "source",
        attribution:
          String(entry.claim.attribution ?? item.input.attribution ?? "").trim() ||
          context.defaultAttribution,
        evidence,
        ...(entry.entities.length > 0 ? { entities: entry.entities } : {}),
        ...(typeof entry.claim.about === "string" && entry.claim.about.trim()
          ? { subject_hint: entry.claim.about.trim() }
          : {}),
        ...(entry.claim.occurredAt ? { occurred_at: String(entry.claim.occurredAt) } : {}),
        ...(entry.claim.dueAt ? { due_at: String(entry.claim.dueAt) } : {}),
        ...(entry.claim.validFrom ? { valid_from: String(entry.claim.validFrom) } : {}),
        ...(entry.claim.validUntil ? { valid_until: String(entry.claim.validUntil) } : {}),
        ...(entry.claim.expiresAt ? { expires_at: String(entry.claim.expiresAt) } : {}),
        ...(entry.claim.owner ? { owner: String(entry.claim.owner) } : {}),
        ...(Array.isArray(entry.claim.dependencies)
          ? { dependencies: entry.claim.dependencies as string[] }
          : {}),
        body: entry.text,
      };
      const record = parseMarkdownRecord(serializeMarkdownRecord(envelope), relPath);
      entry.record = record;
      records.push(record);
      plannedById.set(record.id, record);
      planItems.push({ key: item.key, kind: "claim", record, created: true });
      continue;
    }

    const rel = item.input.relationship as Record<string, unknown>;
    const fromId = String(rel.from);
    const toId = String(rel.to);
    const from = activePages.find((page) => page.id === fromId && page.kind === "page");
    const to = activePages.find((page) => page.id === toId && page.kind === "page");
    if (!from) {
      throw new Error(
        `Relationship item "${item.key}" from endpoint "${fromId}" is not an active page.`,
      );
    }
    if (!to) {
      throw new Error(
        `Relationship item "${item.key}" to endpoint "${toId}" is not an active page.`,
      );
    }
    if (from.id === to.id) {
      throw new Error(`Relationship item "${item.key}" endpoints must be different pages.`);
    }
    const label = String(rel.label);
    const definition = context.ontology.definitions.find(
      (d) => d.kind === "relationship" && d.name === label,
    );
    if (!definition) {
      throw new Error(
        `Relationship item "${item.key}" label "${label}" is not declared by the effective ontology.`,
      );
    }
    if (definition.from_types && !definition.from_types.includes(from.type)) {
      throw new Error(
        `Relationship item "${item.key}" from-endpoint type "${from.type}" is not accepted by "${label}".`,
      );
    }
    if (definition.to_types && !definition.to_types.includes(to.type)) {
      throw new Error(
        `Relationship item "${item.key}" to-endpoint type "${to.type}" is not accepted by "${label}".`,
      );
    }
    const title = String(rel.type ?? "").trim() || `${from.title} ${label} ${to.title}`;
    const relPath = context.resolvePath(definition.directory, title, id);
    const envelope: RecordEnvelope = {
      format: RECORD_FORMAT,
      id,
      revision: 1,
      kind: "relationship",
      title,
      scope: context.scope as RecordEnvelope["scope"],
      recorded_at: context.now,
      updated_at: context.now,
      lifecycle: "active",
      from: from.id,
      to: to.id,
      label,
      attribution: String(rel.attribution).trim(),
      evidence: rel.evidence as VaultEvidence[],
      ...(isObject(rel.fields) ? { fields: rel.fields } : {}),
      ...(rel.validFrom ? { valid_from: String(rel.validFrom) } : {}),
      ...(rel.validUntil ? { valid_until: String(rel.validUntil) } : {}),
      ...(rel.expiresAt ? { expires_at: String(rel.expiresAt) } : {}),
      body: "",
    };
    const record = parseMarkdownRecord(serializeMarkdownRecord(envelope), relPath);
    records.push(record);
    plannedById.set(record.id, record);
    planItems.push({ key: item.key, kind: "relationship", record, created: true });
  }

  const knownIds = new Set([...context.existing.map((r) => r.id), ...plannedById.keys()]);
  for (const record of records) {
    const refs = [
      ...(record.metadata.dependencies ?? []),
      ...(record.metadata.entities ?? []),
      ...(record.metadata.owner ? [record.metadata.owner] : []),
    ];
    for (const ref of refs) {
      if (!knownIds.has(ref)) {
        throw new Error(`Batch reference "${ref}" is unavailable or inactive in this scope.`);
      }
    }
  }

  const paths = new Set(records.map((record) => record.path));
  if (paths.size !== records.length) {
    throw new Error("Batch record path collision.");
  }

  return { records, items: planItems, artifacts };
}
