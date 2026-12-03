import { createHash, timingSafeEqual } from "node:crypto";
import { Type, type Static, type TSchema } from "typebox";
import { Check, Errors } from "typebox/value";
import { parse, parseDocument, stringify } from "yaml";

/** Canonical YAML frontmatter format identifier for Memory SAG Vault records. */
export const RECORD_FORMAT = "memory-sag-record-v1" as const;

/** Maximum UTF-8 byte size for a single Markdown Vault record. */
export const RECORD_MAX_BYTES = 5_000_000;

/** Maximum UTF-8 byte size for auxiliary YAML/JSON files inside a Vault partition. */
export const AUXILIARY_MAX_BYTES = 65_536;

export const CLAIM_KINDS = [
  "fact",
  "preference",
  "decision",
  "commitment",
  "event",
  "belief",
] as const;

export const ASSERTION_ORIGINS = ["source", "user_belief", "agent_inference"] as const;

export const LIFECYCLE_STATES = ["active", "superseded", "withdrawn", "merged"] as const;

export type RecordKind = "page" | "claim" | "relationship";
export type ClaimKind = (typeof CLAIM_KINDS)[number];
export type AssertionOrigin = (typeof ASSERTION_ORIGINS)[number];
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

export const NameSchema = Type.String({ pattern: "^[a-z][a-z0-9_-]{0,63}$" });
export const RecordIdSchema = Type.String({ pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]{1,95}$" });
export const TextSchema = (max = 200) => Type.String({ maxLength: max });
export const StringsSchema = Type.Array(TextSchema(), { maxItems: 100 });
export const TimestampSchema = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z$",
});
export const SourceDateSchema = Type.String({
  pattern:
    "^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?(?:Z|[+-]\\d{2}:\\d{2}))?$",
});

export const VaultScopeSchema = Type.Union([
  Type.Object({ visibility: Type.Literal("private") }, { additionalProperties: false }),
  Type.Object(
    {
      visibility: Type.Literal("conversation"),
      sessionId: Type.String({ pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$" }),
    },
    { additionalProperties: false },
  ),
]);
export type VaultScope = Static<typeof VaultScopeSchema>;

/** Evidence citation attached to a Vault record (local Vault artifact or shared Library file). */
export const VaultEvidenceSchema = Type.Object(
  {
    sourceKind: Type.Optional(Type.Union([Type.Literal("vault"), Type.Literal("library")])),
    source_kind: Type.Optional(Type.Union([Type.Literal("vault"), Type.Literal("library")])),
    fileId: Type.Optional(TextSchema(128)),
    file_id: Type.Optional(TextSchema(128)),
    source: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
    path: TextSchema(500),
    sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    start_line: Type.Optional(Type.Integer({ minimum: 1 })),
    end_line: Type.Optional(Type.Integer({ minimum: 1 })),
    startLine: Type.Optional(Type.Integer({ minimum: 1 })),
    endLine: Type.Optional(Type.Integer({ minimum: 1 })),
    start_byte: Type.Optional(Type.Integer({ minimum: 0 })),
    end_byte: Type.Optional(Type.Integer({ minimum: 0 })),
    startByte: Type.Optional(Type.Integer({ minimum: 0 })),
    endByte: Type.Optional(Type.Integer({ minimum: 0 })),
    filename: Type.Optional(TextSchema(200)),
    mediaType: Type.Optional(TextSchema(200)),
    size: Type.Optional(Type.Integer({ minimum: 0 })),
    attribution: Type.Optional(TextSchema(1000)),
    quote: Type.Optional(TextSchema(4000)),
  },
  { additionalProperties: false },
);
export type VaultEvidence = Static<typeof VaultEvidenceSchema>;

const SupportedBasis = {
  basis: Type.String({ minLength: 1, maxLength: 1000 }),
  evidence: Type.Array(VaultEvidenceSchema, { minItems: 1, maxItems: 20 }),
};

export const RecordAnnotationsSchema = Type.Object(
  {
    record_class: Type.Optional(Type.Union([Type.Literal("production"), Type.Literal("fixture")])),
    source_page: Type.Optional(RecordIdSchema),
    source_event: Type.Optional(Type.Boolean()),
    identity: Type.Optional(
      Type.Object(
        {
          status: Type.Union([Type.Literal("partial"), Type.Literal("resolved")]),
          context: TextSchema(1000),
          candidates: Type.Optional(
            Type.Array(
              Type.Object({ id: RecordIdSchema, ...SupportedBasis }, { additionalProperties: false }),
              { maxItems: 10 },
            ),
          ),
        },
        { additionalProperties: false },
      ),
    ),
    attribution_confidence: Type.Optional(
      Type.Object(
        {
          level: Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")]),
          ...SupportedBasis,
        },
        { additionalProperties: false },
      ),
    ),
    continuity: Type.Optional(
      Type.Array(
        Type.Object(
          {
            id: RecordIdSchema,
            relation: Type.Union([
              Type.Literal("reaffirms"),
              Type.Literal("updates"),
              Type.Literal("contradicts"),
            ]),
            ...SupportedBasis,
          },
          { additionalProperties: false },
        ),
        { maxItems: 50 },
      ),
    ),
  },
  { additionalProperties: false },
);

/** Explicit, strict provenance for an evidence-set or representation revision. */
export const EvidenceChangeSchema = Type.Object(
  {
    reason: Type.String({ minLength: 1, maxLength: 2000 }),
    request_id: Type.String({ pattern: "^[a-zA-Z0-9_-]{8,64}$" }),
    at: TimestampSchema,
    representation: Type.Union([Type.Literal("compact"), Type.Literal("expanded")]),
  },
  { additionalProperties: false },
);
export type EvidenceChange = Static<typeof EvidenceChangeSchema>;

export const MergedFromSchema = Type.Object(
  {
    id: RecordIdSchema,
    request_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
    at: TimestampSchema,
    added: Type.Object(
      {
        aliases: StringsSchema,
        tags: StringsSchema,
        fields: StringsSchema,
        evidence: Type.Array(
          Type.Object(
            {
              path: TextSchema(500),
              sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
              start_line: Type.Optional(Type.Integer({ minimum: 1 })),
              end_line: Type.Optional(Type.Integer({ minimum: 1 })),
            },
            { additionalProperties: false },
          ),
          { maxItems: 1000 },
        ),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type MergedFrom = Static<typeof MergedFromSchema>;

/** Recall metadata refreshed by an explicit, revision-fenced lifecycle action. */
export const VaultRecallSchema = Type.Object(
  {
    summary: Type.String({ minLength: 1, maxLength: 500 }),
    triggers: Type.Optional(Type.Array(TextSchema(100), { maxItems: 20 })),
    importance: Type.Optional(
      Type.Union([Type.Literal("low"), Type.Literal("normal"), Type.Literal("high")]),
    ),
    projects: Type.Optional(Type.Array(TextSchema(200), { maxItems: 20 })),
    approved_at: TimestampSchema,
    approved_by: TextSchema(100),
  },
  { additionalProperties: false },
);
export type VaultRecall = Static<typeof VaultRecallSchema>;

export const RecordMetadataSchema = Type.Object(
  {
    ...RecordAnnotationsSchema.properties,
    format: Type.Literal(RECORD_FORMAT),
    id: RecordIdSchema,
    revision: Type.Integer({ minimum: 1 }),
    kind: Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
    title: Type.String({ minLength: 1, maxLength: 200 }),
    scope: VaultScopeSchema,
    recorded_at: TimestampSchema,
    updated_at: TimestampSchema,
    lifecycle: Type.Union([
      Type.Literal("active"),
      Type.Literal("superseded"),
      Type.Literal("withdrawn"),
      Type.Literal("merged"),
    ]),
    supersedes: Type.Optional(RecordIdSchema),
    superseded_by: Type.Optional(RecordIdSchema),
    merged_into: Type.Optional(RecordIdSchema),
    merged_from: Type.Optional(Type.Array(MergedFromSchema, { maxItems: 100 })),
    lifecycle_change: Type.Optional(
      Type.Object(
        {
          reason: Type.String({ minLength: 1, maxLength: 2000 }),
          at: TimestampSchema,
          actor: TextSchema(100),
          request_id: Type.String({ pattern: "^[a-zA-Z0-9_-]{8,64}$" }),
        },
        { additionalProperties: false },
      ),
    ),
    aliases: Type.Optional(StringsSchema),
    tags: Type.Optional(StringsSchema),
    type: Type.Optional(NameSchema),
    fields: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    claim_kind: Type.Optional(
      Type.Union([
        Type.Literal("fact"),
        Type.Literal("preference"),
        Type.Literal("decision"),
        Type.Literal("commitment"),
        Type.Literal("event"),
        Type.Literal("belief"),
      ]),
    ),
    assertion_origin: Type.Optional(
      Type.Union([
        Type.Literal("source"),
        Type.Literal("user_belief"),
        Type.Literal("agent_inference"),
      ]),
    ),
    occurred_at: Type.Optional(SourceDateSchema),
    valid_from: Type.Optional(TimestampSchema),
    valid_until: Type.Optional(TimestampSchema),
    expires_at: Type.Optional(TimestampSchema),
    owner: Type.Optional(RecordIdSchema),
    due_at: Type.Optional(Type.String({ maxLength: 40 })),
    attribution: Type.Optional(TextSchema(1000)),
    entities: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
    subject_hint: Type.Optional(TextSchema(200)),
    recall: Type.Optional(VaultRecallSchema),
    from: Type.Optional(RecordIdSchema),
    to: Type.Optional(RecordIdSchema),
    label: Type.Optional(NameSchema),
    evidence: Type.Optional(Type.Array(VaultEvidenceSchema)),
    evidence_change: Type.Optional(EvidenceChangeSchema),
    dependencies: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
  },
  { additionalProperties: true },
);

export type RecordMetadata = Static<typeof RecordMetadataSchema>;
export type RecordEnvelope = RecordMetadata & { body?: string };

export const OntologyFieldSchema = Type.Object(
  {
    name: NameSchema,
    label: TextSchema(),
    type: Type.Union([
      Type.Literal("string"),
      Type.Literal("number"),
      Type.Literal("boolean"),
      Type.Literal("string[]"),
    ]),
    required: Type.Optional(Type.Boolean()),
    values: Type.Optional(StringsSchema),
  },
  { additionalProperties: false },
);
export type OntologyField = Static<typeof OntologyFieldSchema>;

export const OntologyDefinitionSchema = Type.Object(
  {
    name: NameSchema,
    label: TextSchema(),
    description: TextSchema(2000),
    kind: Type.Union([Type.Literal("page"), Type.Literal("relationship")]),
    directory: Type.String({ maxLength: 100, pattern: "^(?:[a-z][a-z0-9_-]*/)+$" }),
    fields: Type.Array(OntologyFieldSchema, { maxItems: 50 }),
    primitive: Type.Optional(
      Type.Union([
        Type.Literal("entity"),
        Type.Literal("media"),
        Type.Literal("temporal"),
        Type.Literal("annotation"),
        Type.Literal("concept"),
      ]),
    ),
    aliases: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 100 }),
    ),
    path_prefixes: Type.Optional(
      Type.Array(Type.String({ maxLength: 100, pattern: "^(?:[a-z][a-z0-9_-]*/)+$" }), {
        maxItems: 100,
      }),
    ),
    behaviors: Type.Optional(
      Type.Object(
        { extractable: Type.Boolean(), expert_routing: Type.Boolean() },
        { additionalProperties: false },
      ),
    ),
    from_types: Type.Optional(StringsSchema),
    to_types: Type.Optional(StringsSchema),
  },
  { additionalProperties: false },
);
export type OntologyDefinition = Static<typeof OntologyDefinitionSchema>;

/** Validated Vault Markdown record loaded from disk or constructed for publication. */
export type LoadedRecord = {
  id: string;
  title: string;
  kind: RecordKind;
  type: string;
  path: string;
  lifecycle: LifecycleState;
  revision: number;
  valid: boolean;
  metadata: RecordMetadata;
  body: string;
  raw: string;
  hash: string;
  writtenByAgentId?: string;
  redirected?: Record<string, string>;
};

const FRONTMATTER_RE = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Compute SHA-256 hex digest of UTF-8 string or byte buffer. */
export function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Deterministic canonical JSON serialization with sorted object keys. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Constant-time equality check on SHA-256 hex digests. */
export function hashMatches(actual: string, expected: string): boolean {
  const a = Buffer.from(actual.trim().toLowerCase(), "utf8");
  const b = Buffer.from(expected.trim().toLowerCase(), "utf8");
  return a.length === 64 && a.length === b.length && timingSafeEqual(a, b);
}

/** Parse YAML strictly while disabling YAML anchors/aliases and duplicate keys. */
export function parseYamlStrict(raw: string): unknown {
  return parse(raw, { maxAliasCount: 0, uniqueKeys: true });
}

/** Format TypeBox validation errors as `path: message`. */
export function formatSchemaErrors(schema: TSchema, value: unknown): string {
  return [...Errors(schema, value)]
    .map((err) => `${err.instancePath || "/"}: ${err.message}`)
    .join("; ");
}

/** Validate a source date string (`YYYY-MM-DD` or ISO-8601 instant with explicit offset). */
export function validSourceDate(value: string): boolean {
  const match =
    /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2}))?$/.exec(
      value,
    );
  if (!match || !Number.isFinite(Date.parse(value))) {
    return false;
  }
  if (new Date(match[1]!).toISOString().slice(0, 10) !== match[1]) {
    return false;
  }
  if (!match[2]) {
    return true;
  }
  if (Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) {
    return false;
  }
  return (
    match[5] === "Z" || (Number(match[5]!.slice(1, 3)) <= 23 && Number(match[5]!.slice(4)) <= 59)
  );
}

/** Validate temporal consistency constraints for a record envelope. */
export function temporalProblems(m: RecordMetadata): string[] {
  const issues: string[] = [];
  for (const key of ["occurred_at", "due_at", "valid_from", "valid_until", "expires_at"] as const) {
    if (m[key] !== undefined && !validSourceDate(m[key]!)) {
      issues.push(`Invalid ${key}`);
    }
  }
  if (m.valid_from && m.valid_until && Date.parse(m.valid_from) >= Date.parse(m.valid_until)) {
    issues.push("valid_until must follow valid_from");
  }
  if (
    m.kind !== "claim" &&
    (m.occurred_at !== undefined || m.owner !== undefined || m.due_at !== undefined)
  ) {
    issues.push("Occurrence and commitment fields require a claim");
  }
  if (m.claim_kind !== "commitment" && (m.owner !== undefined || m.due_at !== undefined)) {
    issues.push("Owner and due date require a commitment");
  }
  if (
    m.kind === "page" &&
    (m.valid_from !== undefined || m.valid_until !== undefined || m.expires_at !== undefined)
  ) {
    issues.push("Assertion validity requires a claim or relationship");
  }
  return issues;
}

/** Return true when a record is active and within its `[valid_from, valid_until)` / `expires_at` window. */
export function activeNow(m: RecordMetadata, now = Date.now()): boolean {
  return (
    m.lifecycle === "active" &&
    (!m.valid_from || Date.parse(m.valid_from) <= now) &&
    (!m.valid_until || Date.parse(m.valid_until) > now) &&
    (!m.expires_at || Date.parse(m.expires_at) > now)
  );
}

/** Parse and validate a Markdown Vault record with `memory-sag-record-v1` YAML frontmatter. */
export function parseMarkdownRecord(raw: string, relPath: string): LoadedRecord {
  if (Buffer.byteLength(raw, "utf8") > RECORD_MAX_BYTES) {
    throw new Error(`Record "${relPath}" exceeds maximum ${RECORD_MAX_BYTES} byte limit.`);
  }
  const match = FRONTMATTER_RE.exec(raw);
  if (!match) {
    throw new Error(`Record "${relPath}" is missing a closed YAML frontmatter block.`);
  }
  const metadata = parseYamlStrict(match[1]!);
  if (!Check(RecordMetadataSchema, metadata)) {
    throw new Error(
      `Invalid record frontmatter in "${relPath}": ${formatSchemaErrors(RecordMetadataSchema, metadata)}`,
    );
  }
  return {
    id: metadata.id,
    title: metadata.title,
    kind: metadata.kind,
    type: metadata.type ?? metadata.label ?? metadata.claim_kind ?? "",
    path: relPath.replace(/\\/g, "/"),
    revision: metadata.revision,
    lifecycle: metadata.lifecycle,
    valid: true,
    metadata,
    body: raw.slice(match[0].length),
    raw,
    hash: digest(raw),
  };
}

/** Serialize a `RecordEnvelope` into canonical `memory-sag-record-v1` Markdown + YAML frontmatter. */
export function serializeMarkdownRecord(record: RecordEnvelope): string {
  const { body = "", ...rawMeta } = record;
  const cleaned = Object.fromEntries(
    Object.entries(rawMeta).filter(([, value]) => value !== undefined),
  );
  if (!Check(RecordMetadataSchema, cleaned)) {
    throw new Error(
      `Invalid record envelope: ${formatSchemaErrors(RecordMetadataSchema, cleaned)}`,
    );
  }
  const yamlStr = stringify(cleaned, { aliasDuplicateObjects: false });
  parseYamlStrict(yamlStr);
  const raw = `---\n${yamlStr}---\n${body}`;
  if (Buffer.byteLength(raw, "utf8") > RECORD_MAX_BYTES) {
    throw new Error(`Serialized record exceeds maximum ${RECORD_MAX_BYTES} byte limit.`);
  }
  return raw;
}

/** Preserve existing YAML frontmatter ordering and comments while applying targeted updates. */
export function updateFrontmatterYaml(
  previousRaw: string,
  updates: Record<string, unknown>,
  removals: string[] = [],
  nextBody?: string,
): string {
  const match = FRONTMATTER_RE.exec(previousRaw);
  if (!match) {
    throw new Error("Cannot update frontmatter: missing YAML block.");
  }
  const doc = parseDocument(match[1]!);
  for (const key of removals) {
    doc.delete(key);
  }
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) {
      doc.delete(key);
    } else {
      doc.set(key, doc.createNode(value, { aliasDuplicateObjects: false }));
    }
  }
  const yamlStr = doc.toString();
  parseYamlStrict(yamlStr);
  const body = nextBody !== undefined ? nextBody : previousRaw.slice(match[0].length);
  const raw = `---\n${yamlStr}---\n${body}`;
  if (Buffer.byteLength(raw, "utf8") > RECORD_MAX_BYTES) {
    throw new Error(`Updated record exceeds maximum ${RECORD_MAX_BYTES} byte limit.`);
  }
  return raw;
}
