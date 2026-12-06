import { Type, type Static } from "typebox";
import type {
  FeatureContractDefinition,
  FeatureInput,
  FeatureOutput,
} from "openclaw/plugin-sdk/feature-contract";
import { FEATURE_BUDGET } from "./feature-budget.js";

function defineContract<T extends FeatureContractDefinition>(def: T): T {
  return def;
}

const STORE_KEY_PATTERN = "^[a-z][a-z0-9-]{0,47}$";
const AGENT_ID_PATTERN = "^[a-z][a-z0-9_-]{0,63}$";
const RECORD_ID_PATTERN = "^[a-zA-Z0-9][a-zA-Z0-9_-]{1,95}$";
const SHA256_PATTERN = "^[a-f0-9]{64}$";
const SOURCE_DATE_PATTERN =
  "^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?(?:Z|[+-]\\d{2}:\\d{2}))?$";
const TIMESTAMP_PATTERN = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z$";
const MAX_ONTOLOGY_CHARS = 12_000;

const RecordIdSchema = Type.String({ pattern: RECORD_ID_PATTERN });
const Sha256Schema = Type.String({ pattern: SHA256_PATTERN });
const StoreKeySchema = Type.String({ pattern: STORE_KEY_PATTERN });
const AgentIdSchema = Type.String({ pattern: AGENT_ID_PATTERN });

export const AnchorWarningBadgeSchema = Type.Object({
  anchorId: Type.String(),
  recordId: Type.String(),
  sourceKind: Type.Union([Type.Literal("vault"), Type.Literal("library")]),
  sourceId: Type.String(),
  path: Type.String(),
  state: Type.Union([Type.Literal("missing"), Type.Literal("unverified")]),
  quote: Type.String(),
  label: Type.String(),
});

export const EvidenceAnchorSchema = Type.Object({
  anchorId: Type.String(),
  recordId: Type.Optional(Type.String()),
  partition: Type.Optional(Type.String()),
  sourceKind: Type.Union([Type.Literal("vault"), Type.Literal("library")]),
  sourceId: Type.String(),
  path: Type.String(),
  sha256: Type.String(),
  startByte: Type.Integer(),
  endByte: Type.Integer(),
  startLine: Type.Integer(),
  endLine: Type.Integer(),
  quote: Type.String(),
  state: Type.Optional(
    Type.Union([
      Type.Literal("intact"),
      Type.Literal("moved"),
      Type.Literal("changed"),
      Type.Literal("missing"),
      Type.Literal("unverified"),
    ]),
  ),
  similarity: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
  relocatedStartByte: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
  relocatedEndByte: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
  relocatedStartLine: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
  relocatedEndLine: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
  checkedAt: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});

export const VaultEvidenceInputSchema = Type.Object(
  {
    sourceKind: Type.Optional(Type.Union([Type.Literal("vault"), Type.Literal("library")])),
    source_kind: Type.Optional(Type.Union([Type.Literal("vault"), Type.Literal("library")])),
    fileId: Type.Optional(Type.String({ maxLength: 128 })),
    file_id: Type.Optional(Type.String({ maxLength: 128 })),
    source: Type.Optional(Sha256Schema),
    path: Type.String({ minLength: 1, maxLength: 500 }),
    sha256: Sha256Schema,
    start_line: Type.Optional(Type.Integer({ minimum: 1 })),
    end_line: Type.Optional(Type.Integer({ minimum: 1 })),
    startLine: Type.Optional(Type.Integer({ minimum: 1 })),
    endLine: Type.Optional(Type.Integer({ minimum: 1 })),
    start_byte: Type.Optional(Type.Integer({ minimum: 0 })),
    end_byte: Type.Optional(Type.Integer({ minimum: 0 })),
    startByte: Type.Optional(Type.Integer({ minimum: 0 })),
    endByte: Type.Optional(Type.Integer({ minimum: 0 })),
    filename: Type.Optional(Type.String({ maxLength: 200 })),
    mediaType: Type.Optional(Type.String({ maxLength: 200 })),
    size: Type.Optional(Type.Integer({ minimum: 0 })),
    attribution: Type.Optional(Type.String({ maxLength: 1000 })),
    quote: Type.Optional(Type.String({ maxLength: 4000 })),
  },
  { additionalProperties: false },
);

const ClaimKindSchema = Type.Union([
  Type.Literal("fact"),
  Type.Literal("preference"),
  Type.Literal("decision"),
  Type.Literal("commitment"),
  Type.Literal("event"),
  Type.Literal("belief"),
]);

const AssertionOriginSchema = Type.Union([
  Type.Literal("source"),
  Type.Literal("user_belief"),
  Type.Literal("agent_inference"),
]);

const ScorerBackendSchema = Type.Union([
  Type.Literal("host-decisions"),
  Type.Literal("rerank-http"),
  Type.Literal("jev-http"),
  Type.Literal("bm25-only"),
]);

const SearchHitSchema = Type.Object({
  chunkId: Type.String(),
  sourceKind: Type.Union([Type.Literal("vault"), Type.Literal("library")]),
  sourceId: Type.String(),
  title: Type.String(),
  heading: Type.String(),
  path: Type.String(),
  startLine: Type.Integer(),
  endLine: Type.Integer(),
  startByte: Type.Optional(Type.Integer()),
  endByte: Type.Optional(Type.Integer()),
  sourceHash: Type.Optional(Type.String()),
  sha256: Type.Optional(Type.String()),
  filename: Type.Optional(Type.String()),
  page: Type.Optional(Type.Integer()),
  sheet: Type.Optional(Type.String()),
  text: Type.String(),
  score: Type.Number(),
  bm25: Type.Optional(Type.Number()),
  supersededBy: Type.Optional(Type.String()),
  via: Type.Optional(Type.String()),
  hopFound: Type.Optional(Type.Integer()),
  protected: Type.Optional(Type.Boolean()),
  viaTerms: Type.Optional(Type.Array(Type.String())),
  contextBefore: Type.Optional(Type.Array(Type.String())),
  contextAfter: Type.Optional(Type.Array(Type.String())),
  hasEvidenceWarning: Type.Optional(Type.Boolean()),
  anchorWarnings: Type.Optional(Type.Array(AnchorWarningBadgeSchema)),
});

const VaultReceiptSchema = Type.Object({
  requestId: Type.String(),
  state: Type.Union([
    Type.Literal("accepted"),
    Type.Literal("published"),
    Type.Literal("conflict"),
    Type.Literal("rejected"),
  ]),
  id: Type.String(),
  path: Type.String(),
  revision: Type.Integer(),
  hash: Type.String(),
  at: Type.String(),
  message: Type.String(),
  operation: Type.Optional(
    Type.Union([
      Type.Literal("savePage"),
      Type.Literal("remember"),
      Type.Literal("editBody"),
      Type.Literal("correct"),
      Type.Literal("withdraw"),
      Type.Literal("supersede"),
      Type.Literal("merge"),
      Type.Literal("unmerge"),
      Type.Literal("recall"),
      Type.Literal("createRelationship"),
      Type.Literal("annotate"),
      Type.Literal("extractSection"),
      Type.Literal("reconcileEvidence"),
      Type.Literal("publishBatch"),
    ]),
  ),
  items: Type.Optional(
    Type.Array(
      Type.Object({
        key: Type.String(),
        id: Type.String(),
        path: Type.String(),
        revision: Type.Integer(),
        hash: Type.String(),
      }),
    ),
  ),
  targetId: Type.Optional(Type.String()),
  replacementId: Type.Optional(Type.String()),
  reason: Type.Optional(Type.String()),
  impact: Type.Optional(
    Type.Object({
      items: Type.Array(
        Type.Object({
          id: Type.String(),
          title: Type.String(),
          kind: Type.String(),
          direct: Type.Boolean(),
        }),
      ),
      total: Type.Integer(),
      message: Type.String(),
    }),
  ),
  ontologyFingerprint: Type.Optional(Type.String()),
  indexed: Type.Literal(false),
  git: Type.Optional(
    Type.Object({
      state: Type.Union([
        Type.Literal("pending"),
        Type.Literal("unavailable"),
        Type.Literal("committed"),
      ]),
      commit: Type.Optional(Type.String()),
      message: Type.String(),
    }),
  ),
  gitToken: Type.Optional(Type.String()),
  budget: Type.Optional(
    Type.Object({
      limit: Type.Integer(),
      actual: Type.Integer(),
      largestSections: Type.Array(
        Type.Object({
          heading: Type.String(),
          chars: Type.Integer(),
        }),
      ),
    }),
  ),
});

const BatchReportSchema = Type.Object(
  {
    items: Type.Array(
      Type.Object(
        {
          key: Type.String(),
          kind: Type.Union([
            Type.Literal("page"),
            Type.Literal("claim"),
            Type.Literal("relationship"),
          ]),
          id: Type.String(),
          revision: Type.Integer(),
          hash: Type.String(),
        },
        { additionalProperties: false },
      ),
    ),
    source: Type.Optional(
      Type.Object(
        {
          state: Type.Union([
            Type.Literal("missing"),
            Type.Literal("unchanged"),
            Type.Literal("changed"),
          ]),
          requestId: Type.String(),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

const SourceIdentitySchema = Type.Object(
  {
    provider: Type.String({ minLength: 1, maxLength: 80 }),
    key: Type.String({ minLength: 1, maxLength: 300 }),
    sha256: Sha256Schema,
  },
  { additionalProperties: false },
);

const SupportedBasisSchema = Type.Object({
    basis: Type.String({ minLength: 1, maxLength: 1000 }),
    evidence: Type.Array(VaultEvidenceInputSchema, { minItems: 1, maxItems: 20 }),
  },
  { additionalProperties: false },
);

const RecordAnnotationsInputSchema = Type.Object(
  {
    record_class: Type.Optional(
      Type.Union([Type.Literal("production"), Type.Literal("fixture")]),
    ),
    source_page: Type.Optional(RecordIdSchema),
    source_event: Type.Optional(Type.Boolean()),
    identity: Type.Optional(
      Type.Object(
        {
          status: Type.Union([Type.Literal("partial"), Type.Literal("resolved")]),
          context: Type.String({ maxLength: 1000 }),
          candidates: Type.Optional(
            Type.Array(
              Type.Object(
                { id: RecordIdSchema, ...SupportedBasisSchema.properties },
                { additionalProperties: false },
              ),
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
          level: Type.Union([
            Type.Literal("high"),
            Type.Literal("medium"),
            Type.Literal("low"),
          ]),
          ...SupportedBasisSchema.properties,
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
            ...SupportedBasisSchema.properties,
          },
          { additionalProperties: false },
        ),
        { maxItems: 50 },
      ),
    ),
  },
  { additionalProperties: false },
);

const RememberDecisionSchema = Type.Object({
  key: Type.String(),
  id: Type.String(),
  subject: Type.Union([
    Type.Literal("attached"),
    Type.Literal("inferred"),
    Type.Literal("explicit"),
    Type.Literal("none"),
    Type.Literal("ambiguous"),
    Type.Literal("missing"),
  ]),
  subjectId: Type.Optional(Type.String()),
  duplicateOf: Type.Optional(Type.String()),
});

const LibraryFileSummarySchema = Type.Object({
  fileId: Type.String(),
  origin: Type.Union([Type.Literal("upload"), Type.Literal("mounted")]),
  rootId: Type.String(),
  path: Type.String(),
  relPath: Type.String(),
  absPath: Type.Optional(Type.String()),
  filename: Type.String(),
  mediaType: Type.String(),
  format: Type.String(),
  sizeBytes: Type.Integer(),
  mtimeMs: Type.Number(),
  sha256: Type.String(),
  stores: Type.Array(Type.String()),
  agents: Type.Array(Type.String()),
  parseStatus: Type.Union([
    Type.Literal("ready"),
    Type.Literal("needs_ocr"),
    Type.Literal("error"),
    Type.Literal("pending"),
  ]),
  pageCount: Type.Optional(Type.Integer()),
  issue: Type.Optional(Type.String()),
  dirty: Type.Boolean(),
  firstChunkId: Type.Union([Type.String(), Type.Null()]),
  uploadedBy: Type.Optional(Type.String()),
  uploadedAt: Type.Optional(Type.String()),
  indexedAt: Type.Optional(Type.String()),
});

const ScanIssueSchema = Type.Object({
  path: Type.String(),
  code: Type.String(),
  message: Type.String(),
});

const NamedStoreInputSchema = Type.Object(
  {
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    agents: Type.Array(AgentIdSchema, { maxItems: 100 }),
  },
  { additionalProperties: false },
);

const MountedRootInputSchema = Type.Object(
  {
    id: Type.String({
      minLength: 1,
      maxLength: 64,
      pattern: "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$",
    }),
    path: Type.String({ minLength: 1, maxLength: 1024 }),
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    stores: Type.Optional(Type.Array(StoreKeySchema, { maxItems: 100 })),
    agents: Type.Optional(Type.Array(AgentIdSchema, { maxItems: 100 })),
    excludeGlobs: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 200 })),
    enabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

const RedactedConfigSchema = Type.Object({
  operatorRead: Type.Boolean(),
  writesEnabled: Type.Boolean(),
  stores: Type.Record(Type.String(), NamedStoreInputSchema),
  scoring: Type.Object({
    provider: Type.Union([
      Type.Literal("auto"),
      Type.Literal("host-decisions"),
      Type.Literal("rerank-http"),
      Type.Literal("jev-http"),
      Type.Literal("bm25-only"),
    ]),
    baseUrl: Type.Optional(Type.String()),
    path: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    allowPrivateNetwork: Type.Boolean(),
    timeoutMs: Type.Integer(),
    maxConcurrency: Type.Integer(),
    batchTokenBudget: Type.Integer(),
    hasApiKey: Type.Boolean(),
  }),
  library: Type.Object({
    maxUploadBytes: Type.Integer(),
    chunkChars: Type.Integer(),
    overlapChars: Type.Integer(),
    maxParsedTextBytes: Type.Integer(),
    prepareBudgetBytes: Type.Integer(),
    allowedMountBases: Type.Array(Type.String()),
    mountedRoots: Type.Array(
      Type.Object({
        id: Type.String(),
        path: Type.String(),
        label: Type.Optional(Type.String()),
        stores: Type.Optional(Type.Array(Type.String())),
        agents: Type.Optional(Type.Array(Type.String())),
        excludeGlobs: Type.Array(Type.String()),
        enabled: Type.Boolean(),
      }),
    ),
    ocr: Type.Object({
      enabled: Type.Boolean(),
      provider: Type.Union([Type.Literal("none"), Type.Literal("vlm-http"), Type.Literal("ocr-http")]),
      baseUrl: Type.Optional(Type.String()),
      model: Type.Optional(Type.String()),
      hasApiKey: Type.Boolean(),
    }),
  }),
  recallGate: Type.Object({
    mode: Type.Union([Type.Literal("off"), Type.Literal("shadow"), Type.Literal("live")]),
    includeLibrary: Type.Boolean(),
    candidates: Type.Union([Type.Literal("keyword"), Type.Literal("model")]),
    highThreshold: Type.Number(),
    mediumThreshold: Type.Optional(Type.Number()),
    skipHintBelow: Type.Optional(Type.Number()),
    excerpts: Type.Optional(Type.Integer()),
    excerptChars: Type.Optional(Type.Integer()),
    pageChars: Type.Optional(Type.Integer()),
    timeoutMs: Type.Integer(),
    maxIndexChars: Type.Optional(Type.Integer()),
    maxCandidates: Type.Integer(),
  }),
  pageBudgets: Type.Object({
    hubPercentile: Type.Number(),
  }),
  maintenance: Type.Object({
    enabled: Type.Boolean(),
    schedule: Type.String(),
    timezone: Type.String(),
  }),
});

const TimeFieldSchema = Type.Union([
  Type.Literal("occurred_at"),
  Type.Literal("recorded_at"),
  Type.Literal("updated_at"),
  Type.Literal("due_at"),
]);

const EligibilitySchema = Type.Union(
  [Type.Literal("current"), Type.Literal("include_inactive")],
  {
    description:
      "Default current. include_inactive includes superseded/expired assertions, never withdrawn. Does not reconstruct past vault state.",
  },
);

const TemporalReferenceSchema = Type.Object({
  id: Type.String(),
  title: Type.String(),
  path: Type.String(),
  kind: Type.String(),
  type: Type.String(),
  revision: Type.Integer(),
  hash: Type.String(),
  lifecycle: Type.String(),
  supersededBy: Type.Optional(Type.String()),
  expiresAt: Type.Optional(Type.String()),
});

const ChronicleItemSchema = Type.Object({
  record: TemporalReferenceSchema,
  date: Type.String(),
  dateField: TimeFieldSchema,
  precision: Type.Union([Type.Literal("day"), Type.Literal("instant")]),
  summary: Type.String({ maxLength: 1000 }),
  entities: Type.Array(Type.String({ maxLength: 96 }), { maxItems: 100 }),
  sourcePage: Type.Optional(Type.String({ maxLength: 96 })),
  evidenceCount: Type.Integer(),
});

const ChronicleFreshnessSchema = Type.Object({
  state: Type.Literal("fresh"),
  checkedAt: Type.String(),
});

const ChronicleCoverageSchema = Type.Object({
  complete: Type.Boolean(),
  message: Type.String({ maxLength: 1500 }),
});

const PagingProps = {
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: FEATURE_BUDGET.maxTimelineLimit })),
  snapshot: Type.Optional(Type.String({ maxLength: 64 })),
};

const TemporalFilterProps = {
  entity: Type.Optional(Type.String({ maxLength: 96 })),
  kind: Type.Optional(
    Type.String({
      maxLength: 64,
      description:
        "Exact record.type filter, such as decision, event, or meeting; unlike the search/lookup kind (page, claim, relationship). Omit to include all eligible dated types.",
    }),
  ),
  eligibility: Type.Optional(EligibilitySchema),
  includeSources: Type.Optional(Type.Boolean()),
};

const SinceProps = {
  since: Type.String({
    minLength: 10,
    maxLength: 40,
    description:
      "Inclusive lower date/time. YYYY-MM-DD or ISO timestamp with explicit timezone. Default timeField is occurred_at; no ingestion-time fallback.",
  }),
  until: Type.Optional(
    Type.String({
      minLength: 10,
      maxLength: 40,
      description:
        "Inclusive upper date/time; a date includes its whole UTC day. Date-only records match overlapping query days, without asserting an exact time.",
    }),
  ),
};

const ChronicleOutputSchema = Type.Object({
  items: Type.Array(ChronicleItemSchema, { maxItems: 100 }),
  total: Type.Integer(),
  offset: Type.Integer(),
  nextOffset: Type.Union([Type.Integer(), Type.Null()]),
  snapshot: Type.String(),
  freshness: ChronicleFreshnessSchema,
  sources: Type.Optional(Type.Array(TemporalReferenceSchema, { maxItems: 100 })),
  coverage: ChronicleCoverageSchema,
});

/** Validated input schema shared with `emptyChronicle` so direct calls cannot emit invalid output. */
export const TimelineInputSchema = Type.Object(
  {
    ...PagingProps,
    ...TemporalFilterProps,
    timeField: Type.Optional(TimeFieldSchema),
    since: Type.Optional(SinceProps.since),
    until: SinceProps.until,
    order: Type.Optional(Type.Union([Type.Literal("asc"), Type.Literal("desc")])),
  },
  { additionalProperties: false },
);

export const ChronicleDayInputSchema = Type.Object(
  {
    ...PagingProps,
    ...TemporalFilterProps,
    date: Type.String({ minLength: 10, maxLength: 10 }),
    week: Type.Optional(Type.Boolean()),
    timezone: Type.Optional(Type.String({ maxLength: 100 })),
  },
  { additionalProperties: false },
);

export const ChronicleSinceInputSchema = Type.Object(
  {
    ...PagingProps,
    ...TemporalFilterProps,
    since: SinceProps.since,
    until: SinceProps.until,
  },
  { additionalProperties: false },
);

export const ChronicleLastSeenInputSchema = Type.Object(
  {
    entity: Type.String({ maxLength: 96 }),
    occurredOnOrBefore: Type.Optional(
      Type.String({
        minLength: 10,
        maxLength: 40,
        description:
          "Inclusive cutoff; YYYY-MM-DD or ISO timestamp with explicit timezone. Defaults to now.",
      }),
    ),
    eligibility: Type.Optional(EligibilitySchema),
    includeSources: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

const LastSeenOutputSchema = Type.Object({
  entity: Type.String(),
  selection: Type.Object({
    timeField: Type.Literal("occurred_at"),
    onOrBefore: Type.String(),
    eligibility: EligibilitySchema,
  }),
  last: Type.Union([ChronicleItemSchema, Type.Null()]),
  message: Type.String({ maxLength: 500 }),
  snapshot: Type.String(),
  freshness: ChronicleFreshnessSchema,
  sources: Type.Optional(Type.Array(TemporalReferenceSchema, { maxItems: 100 })),
});

const LifecycleRequestIdSchema = Type.String({
  pattern: "^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$",
  description:
    "Lowercase UUID per distinct lifecycle mutation; reuse only with the identical payload after an uncertain response.",
});

const RecordFenceSchema = Type.Object(
  {
    id: RecordIdSchema,
    expectedRevision: Type.Integer({ minimum: 1 }),
    expectedHash: Type.String({ pattern: "^[a-f0-9]{16,64}$" }),
  },
  { additionalProperties: false },
);

const LifecycleImpactSchema = Type.Object({
  items: Type.Array(
    Type.Object(
      {
        id: Type.String(),
        title: Type.String(),
        kind: Type.String(),
        direct: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
  ),
  total: Type.Integer(),
  message: Type.String(),
});

const MergeReportSchema = Type.Object(
  {
    survivorId: RecordIdSchema,
    absorbedId: RecordIdSchema,
    aliases: Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100 }),
    fieldConflicts: Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100 }),
    redirectedRecords: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

const SupersedeLifecycleInputSchema = Type.Object(  {
    action: Type.Literal("supersede"),
    requestId: LifecycleRequestIdSchema,
    expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
    expectedOntologyFingerprint: Type.Optional(Sha256Schema),
    by: RecordFenceSchema,
    superseded: Type.Array(RecordFenceSchema, { minItems: 1, maxItems: 25 }),
    undo: Type.Optional(Type.Boolean()),
    reason: Type.String({ minLength: 1, maxLength: 2000 }),
  },
  { additionalProperties: false },
);

const ExtractSectionReportSchema = Type.Object(
  {
    sourceId: RecordIdSchema,
    destinationId: RecordIdSchema,
    heading: Type.String({ maxLength: 200 }),
    movedChars: Type.Integer({ minimum: 0 }),
    carriedEvidence: Type.Integer({ minimum: 0 }),
    relinkedClaims: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

const EvidencePreviewSchema = Type.Object(
  {
    state: Type.Literal("preview"),
    id: RecordIdSchema,
    revision: Type.Integer(),
    hash: Type.String(),
    beforeBytes: Type.Integer({ minimum: 0 }),
    afterBytes: Type.Integer({ minimum: 0 }),
    descriptors: Type.Integer({ minimum: 0 }),
    beforeEvidence: Type.Integer({ minimum: 0 }),
    afterEvidence: Type.Integer({ minimum: 0 }),
    representation: Type.Union([Type.Literal("compact"), Type.Literal("expanded")]),
  },
  { additionalProperties: false },
);

const ReconcileEvidenceReportSchema = Type.Object(
  {
    id: RecordIdSchema,
    representation: Type.Union([Type.Literal("compact"), Type.Literal("expanded")]),
    beforeEvidence: Type.Integer({ minimum: 0 }),
    afterEvidence: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

const MergeLifecycleInputSchema = Type.Object(
  {
    action: Type.Literal("merge"),
    requestId: LifecycleRequestIdSchema,
    expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
    expectedOntologyFingerprint: Type.Optional(Sha256Schema),
    survivor: RecordFenceSchema,
    absorbed: RecordFenceSchema,
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    body: Type.Optional(Type.String({ maxLength: 100_000 })),
    evidence: Type.Optional(Type.Array(VaultEvidenceInputSchema, { minItems: 1, maxItems: 20 })),
    reason: Type.String({ minLength: 1, maxLength: 2000 }),
  },
  { additionalProperties: false },
);

const UnmergeLifecycleInputSchema = Type.Object(
  {
    action: Type.Literal("unmerge"),
    requestId: LifecycleRequestIdSchema,
    expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
    merged: RecordFenceSchema,
    survivor: RecordFenceSchema,
    reason: Type.String({ minLength: 1, maxLength: 2000 }),
  },
  { additionalProperties: false },
);

const RecallSetSchema = Type.Object(
  {
    summary: Type.String({ minLength: 1, maxLength: 500 }),
    triggers: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { maxItems: 20 }),
    ),
    importance: Type.Optional(
      Type.Union([Type.Literal("low"), Type.Literal("normal"), Type.Literal("high")]),
    ),
    projects: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 20 }),
    ),
  },
  { additionalProperties: false },
);

const RecallTargetFields = {
  action: Type.Literal("recall"),
  requestId: LifecycleRequestIdSchema,
  expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
  id: RecordIdSchema,
  expectedRevision: Type.Integer({ minimum: 1 }),
  expectedHash: Type.String({ pattern: "^[a-f0-9]{16,64}$" }),
};

const RecallLifecycleInputSchema = Type.Union([
  Type.Object(
    { ...RecallTargetFields, set: RecallSetSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...RecallTargetFields, clear: Type.Literal(true) },
    { additionalProperties: false },
  ),
]);

const VerifyLifecycleInputSchema = Type.Object(
  {
    action: Type.Literal("verify"),
    requestId: Type.Optional(LifecycleRequestIdSchema),
    expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
    records: Type.Array(
      Type.Object(
        {
          id: RecordIdSchema,
          expectedRevision: Type.Optional(Type.Integer({ minimum: 1 })),
          expectedHash: Type.Optional(Type.String({ pattern: "^[a-f0-9]{16,64}$" })),
          expectedLifecycle: Type.Optional(
            Type.Union([
              Type.Literal("active"),
              Type.Literal("superseded"),
              Type.Literal("withdrawn"),
              Type.Literal("merged"),
            ]),
          ),
          expectedOwner: Type.Optional(Type.Union([RecordIdSchema, Type.Null()])),
          expectedOccurredAt: Type.Optional(Type.Union([Type.String({ maxLength: 40 }), Type.Null()])),
          expectedSourcePage: Type.Optional(Type.Union([RecordIdSchema, Type.Null()])),
          expectedFrom: Type.Optional(Type.Union([RecordIdSchema, Type.Null()])),
          expectedTo: Type.Optional(Type.Union([RecordIdSchema, Type.Null()])),
          expectedLabel: Type.Optional(Type.Union([Type.String({ maxLength: 64 }), Type.Null()])),
          expectedEntities: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
          expectedDependencies: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 100 },
    ),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
    snapshot: Type.Optional(Sha256Schema),
  },
  { additionalProperties: false },
);

const SupersedeLifecycleOutputSchema = Type.Object({
  ok: Type.Literal(true),
  action: Type.Literal("supersede"),
  receipt: VaultReceiptSchema,
  report: Type.Object({
    byId: RecordIdSchema,
    supersededIds: Type.Array(RecordIdSchema),
    restoredIds: Type.Optional(Type.Array(RecordIdSchema)),
    impact: LifecycleImpactSchema,
  }),
});

const MergeLifecycleOutputSchema = Type.Object({
  ok: Type.Literal(true),
  action: Type.Union([Type.Literal("merge"), Type.Literal("unmerge")]),
  receipt: VaultReceiptSchema,
  report: MergeReportSchema,
});

const RecallLifecycleOutputSchema = Type.Object({
  ok: Type.Literal(true),
  action: Type.Literal("recall"),
  receipt: VaultReceiptSchema,
  report: Type.Object({ id: RecordIdSchema, cleared: Type.Boolean() }),
});

const VerifyLifecycleOutputSchema = Type.Object({
  ok: Type.Literal(true),
  action: Type.Literal("verify"),
  checked: Type.Integer(),
  passed: Type.Integer(),
  failed: Type.Integer(),
  exceptions: Type.Array(
    Type.Object({ id: RecordIdSchema, issues: Type.Array(Type.String()) }),
    { maxItems: 100 },
  ),
  offset: Type.Integer(),
  nextOffset: Type.Union([Type.Integer(), Type.Null()]),
  snapshot: Sha256Schema,
});

const ExploreScopeSchema = Type.Union([
  Type.Literal("all"),
  Type.Literal("vault"),
  Type.Literal("library"),
]);

const ExploreSourceKindSchema = Type.Union([
  Type.Literal("vault"),
  Type.Literal("library"),
]);

/** O-4 / O-5 record kinds. O-4 populates `page`; the rest are forward-compatible. */
const ExploreRecordKindSchema = Type.Union([
  Type.Literal("page"),
  Type.Literal("claim"),
  Type.Literal("library"),
  Type.Literal("cluster"),
]);

/** O-4 uses `shared_claims` / `semantic`; the remaining literals are O-5-forward-compatible. */
const ExploreEdgeKindSchema = Type.Union([
  Type.Literal("shared_claims"),
  Type.Literal("semantic"),
  Type.Literal("claim_entity"),
  Type.Literal("claim_relation"),
  Type.Literal("shared_pages"),
]);

const ExploreSharedClaimItemSchema = Type.Object(
  {
    id: Type.String(),
    title: Type.String({ maxLength: FEATURE_BUDGET.titleMaxChars }),
    claimKind: Type.Optional(Type.String({ maxLength: 64 })),
    assertionOrigin: Type.Optional(Type.String({ maxLength: 64 })),
    excerpt: Type.Optional(Type.String({ maxLength: FEATURE_BUDGET.excerptMaxChars })),
    updatedAt: Type.Optional(Type.String({ maxLength: 64 })),
  },
  { additionalProperties: false },
);

const ExploreSharedTermSchema = Type.Object(
  {
    term: Type.String(),
    score: Type.Number(),
  },
  { additionalProperties: false },
);

const ExploreGraphNodeSchema = Type.Object(
  {
    id: Type.String(),
    sourceKind: ExploreSourceKindSchema,
    title: Type.String(),
    degree: Type.Integer({ minimum: 0 }),
    nodeKind: Type.Optional(
      Type.Union([Type.Literal("node"), Type.Literal("cluster")]),
    ),
    memberCount: Type.Optional(Type.Integer({ minimum: 1 })),
    communityId: Type.Optional(Type.String()),
    topTerms: Type.Optional(Type.Array(Type.String(), { maxItems: 8 })),
    recordKind: Type.Optional(ExploreRecordKindSchema),
    recordType: Type.Optional(Type.String({ maxLength: 64 })),
    claimCount: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);

const ExploreEdgeSchema = Type.Object(
  {
    from: Type.String(),
    to: Type.String(),
    score: Type.Number(),
    terms: Type.Array(ExploreSharedTermSchema, { maxItems: 16 }),
    weight: Type.Optional(Type.Integer({ minimum: 1 })),
    edgeKind: Type.Optional(ExploreEdgeKindSchema),
    relation: Type.Optional(Type.String({ maxLength: 64 })),
  },
  { additionalProperties: false },
);

/** O-9 compact node tuple: `[id, tag, title, degree, meta?]`. */
const ExploreCompactNodeSchema = Type.Union([
  Type.Tuple([
    Type.String(),
    Type.Union([
      Type.Literal("vp"),
      Type.Literal("vc"),
      Type.Literal("vm"),
      Type.Literal("ll"),
      Type.Literal("lc"),
    ]),
    Type.String(),
    Type.Integer({ minimum: 0 }),
  ]),
  Type.Tuple([
    Type.String(),
    Type.Union([
      Type.Literal("vp"),
      Type.Literal("vc"),
      Type.Literal("vm"),
      Type.Literal("ll"),
      Type.Literal("lc"),
    ]),
    Type.String(),
    Type.Integer({ minimum: 0 }),
    Type.Union([Type.Integer({ minimum: 0 }), Type.String({ maxLength: 128 })]),
  ]),
]);

/** O-9 compact edge tuple: `[fromIdx, toIdx, score]` or `[..., weightTag]`. */
const ExploreCompactEdgeSchema = Type.Union([
  Type.Tuple([
    Type.Integer({ minimum: 0 }),
    Type.Integer({ minimum: 0 }),
    Type.Number(),
  ]),
  Type.Tuple([
    Type.Integer({ minimum: 0 }),
    Type.Integer({ minimum: 0 }),
    Type.Number(),
    Type.String({ maxLength: 96 }),
  ]),
]);

/** O-10 canonical layout payload; `coords` aligns 1:1 with the nodes array. */
const ExploreLayoutSchema = Type.Object(
  {
    version: Type.Integer({ minimum: 0 }),
    algoVersion: Type.Integer({ minimum: 1 }),
    width: Type.Integer({ minimum: 1 }),
    height: Type.Integer({ minimum: 1 }),
    cached: Type.Boolean(),
    coords: Type.Array(Type.Integer({ minimum: 0, maximum: 10_000 }), {
      maxItems: FEATURE_BUDGET.maxExploreNodes * 2,
    }),
  },
  { additionalProperties: false },
);

const ExploreNodeRefSchema = Type.Object(
  {
    id: Type.String(),
    sourceKind: ExploreSourceKindSchema,
    title: Type.String(),
  },
  { additionalProperties: false },
);

const ExploreNeighborSchema = Type.Object(
  {
    id: Type.String(),
    sourceKind: ExploreSourceKindSchema,
    title: Type.String(),
    score: Type.Number(),
    terms: Type.Array(ExploreSharedTermSchema, { maxItems: 16 }),
  },
  { additionalProperties: false },
);

const ExploreEvidenceSnippetSchema = Type.Object(
  {
    chunkId: Type.String(),
    path: Type.String(),
    startLine: Type.Integer(),
    endLine: Type.Integer(),
    text: Type.String(),
  },
  { additionalProperties: false },
);

const ScribeCheckpointSchema = Type.Object(
  {
    sessionKey: Type.String(),
    through: Type.Integer(),
    listedAt: Type.Optional(Type.Integer()),
    updatedAt: Type.Integer(),
    requestId: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

const ScribeLessonInputSchema = Type.Object(
  {
    kind: ClaimKindSchema,
    text: Type.String({ minLength: 1, maxLength: 10_000 }),
    entities: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
    subject: Type.Optional(Type.String({ maxLength: 200 })),
    about: Type.Optional(Type.String({ maxLength: 200 })),
    infer_subject: Type.Optional(Type.Boolean()),
    origin: Type.Optional(AssertionOriginSchema),
    occurred_at: Type.Optional(Type.String({ pattern: SOURCE_DATE_PATTERN })),
    due_at: Type.Optional(Type.String({ maxLength: 40 })),
    valid_from: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
    valid_until: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
    expires_at: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
    owner: Type.Optional(RecordIdSchema),
    attribution: Type.Optional(Type.String({ maxLength: 1000 })),
    evidence: Type.Optional(Type.Array(VaultEvidenceInputSchema, { maxItems: 20 })),
    dependencies: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
    excerpt: Type.String({ minLength: 1, maxLength: 50_000 }),
  },
  { additionalProperties: false },
);

const MaintenanceVaultSchema = Type.Object(
  {
    binding: Type.String({ maxLength: 120 }),
    label: Type.String({ maxLength: 160 }),
    outcome: Type.Union([Type.Literal("ok"), Type.Literal("failed"), Type.Literal("skipped")]),
    partitions: Type.Integer({ minimum: 0 }),
    scanned: Type.Integer({ minimum: 0 }),
    linked: Type.Integer({ minimum: 0 }),
    ambiguous: Type.Integer({ minimum: 0 }),
    noSubject: Type.Integer({ minimum: 0 }),
    failed: Type.Integer({ minimum: 0 }),
    message: Type.Optional(Type.String({ maxLength: 1000 })),
  },
  { additionalProperties: false },
);

const MaintenanceRunSchema = Type.Object(
  {
    trigger: Type.Union([Type.Literal("scheduled"), Type.Literal("manual")]),
    slot: Type.String({ maxLength: 40 }),
    startedAt: Type.String({ maxLength: 40 }),
    finishedAt: Type.String({ maxLength: 40 }),
    linked: Type.Integer({ minimum: 0 }),
    vaults: Type.Array(MaintenanceVaultSchema, { maxItems: 500 }),
  },
  { additionalProperties: false },
);

/**
 * Full TypeBox feature contract for `memory-sag` covering all 25 `sag_*`
 * agent tools, all 15 Control UI operator actions, and the `changed` live-state event.
 * Browser-safe (zero `node:*` imports).
 */
export const contract = defineContract({
  pluginId: "memory-sag",
  events: {
    changed: Type.Object({
      type: Type.String(),
      storeKey: Type.Optional(Type.String()),
      scope: Type.Optional(Type.String()),
      reason: Type.Optional(Type.String()),
      at: Type.Optional(Type.String()),
      payload: Type.Optional(Type.Unknown()),
    }),
  },
  operations: {
    // =========================================================================
    // 20 Phase 1 sag_* Tools
    // =========================================================================

    search: {
      kind: "query",
      description:
        "Search authorized Vault records and shared Library documents using fast BM25, deep SAG2 multi-hop, or exact/regex line matching.",
      tool: {
        name: "sag_search",
        description:
          "Search structured memory Vault and shared external Library (`mode`: fast | deep | match, `scope`: all | vault | library).",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          query: Type.String({ minLength: 1, maxLength: 2000 }),
          scope: Type.Optional(
            Type.Union([Type.Literal("all"), Type.Literal("vault"), Type.Literal("library")]),
          ),
          mode: Type.Optional(
            Type.Union([Type.Literal("fast"), Type.Literal("deep"), Type.Literal("match")]),
          ),
          ftsMode: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("any")])),
          kind: Type.Optional(
            Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
          ),
          type: Type.Optional(Type.String({ maxLength: 100 })),
          tag: Type.Optional(Type.String({ maxLength: 200 })),
          lifecycle: Type.Optional(Type.String({ maxLength: 32 })),
          assertionOrigin: Type.Optional(AssertionOriginSchema),
          occurredAt: Type.Optional(Type.String({ maxLength: 64 })),
          occurredAfter: Type.Optional(Type.String({ maxLength: 64 })),
          occurredBefore: Type.Optional(Type.String({ maxLength: 64 })),
          dueAt: Type.Optional(Type.String({ maxLength: 64 })),
          dueAfter: Type.Optional(Type.String({ maxLength: 64 })),
          dueBefore: Type.Optional(Type.String({ maxLength: 64 })),
          updatedAfter: Type.Optional(Type.String({ maxLength: 64 })),
          updatedBefore: Type.Optional(Type.String({ maxLength: 64 })),
          updatedAfterMs: Type.Optional(Type.Number()),
          updatedBeforeMs: Type.Optional(Type.Number()),
          includeHistory: Type.Optional(Type.Boolean()),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          candidateK: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
          seedK: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
          expansionTermLimit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
          maxHops: Type.Optional(Type.Integer({ minimum: 0, maximum: 2 })),
          topK: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
          diversify: Type.Optional(Type.Boolean()),
          regex: Type.Optional(Type.Boolean()),
          ignoreCase: Type.Optional(Type.Boolean()),
          wholeWord: Type.Optional(Type.Boolean()),
          beforeLines: Type.Optional(Type.Integer({ minimum: 0, maximum: 20 })),
          afterLines: Type.Optional(Type.Integer({ minimum: 0, maximum: 20 })),
          contextLines: Type.Optional(Type.Integer({ minimum: 0, maximum: 20 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        hits: Type.Array(SearchHitSchema),
        mode: Type.Union([Type.Literal("fast"), Type.Literal("deep"), Type.Literal("match")]),
        scope: Type.Union([Type.Literal("all"), Type.Literal("vault"), Type.Literal("library")]),
        backend: ScorerBackendSchema,
        degraded: Type.Boolean(),
        degradedReason: Type.Optional(Type.String()),
        vaultId: Type.Optional(Type.String()),
        total: Type.Integer(),
        offset: Type.Integer(),
        nextOffset: Type.Union([Type.Integer(), Type.Null()]),
        trace: Type.Optional(Type.Unknown()),
      }),
    },

    lookup: {
      kind: "query",
      description:
        "Fast title, alias, and filename prefix/substring lookup across authorized Vault records and Library files.",
      tool: {
        name: "sag_lookup",
        description: "Quickly look up Vault titles/aliases and Library filenames.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          query: Type.String({ minLength: 1, maxLength: 500 }),
          scope: Type.Optional(
            Type.Union([Type.Literal("all"), Type.Literal("vault"), Type.Literal("library")]),
          ),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        items: Type.Array(
          Type.Object({
            id: Type.String(),
            sourceKind: Type.Union([Type.Literal("vault"), Type.Literal("library")]),
            kind: Type.Optional(Type.String()),
            type: Type.Optional(Type.String()),
            title: Type.String(),
            aliases: Type.Optional(Type.Array(Type.String())),
            path: Type.String(),
            parseStatus: Type.Optional(Type.String()),
            sha256: Type.Optional(Type.String()),
          }),
        ),
        total: Type.Integer(),
      }),
    },

    record: {
      kind: "query",
      description: "Read one Vault record by ID along with its evidence warning status.",
      tool: {
        name: "sag_record",
        description: "Read a single Vault Page, Claim, or Relationship by ID.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          id: RecordIdSchema,
          historical: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        found: Type.Boolean(),
        record: Type.Union([
          Type.Object({
            id: Type.String(),
            title: Type.String(),
            kind: Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
            type: Type.String(),
            path: Type.String(),
            lifecycle: Type.String(),
            revision: Type.Integer(),
            hash: Type.String(),
            metadata: Type.Record(Type.String(), Type.Unknown()),
            body: Type.String(),
            raw: Type.Optional(Type.String()),
            evidenceAnchors: Type.Optional(Type.Array(EvidenceAnchorSchema)),
            evidenceWarnings: Type.Optional(Type.Array(AnchorWarningBadgeSchema)),
            hasEvidenceWarning: Type.Optional(Type.Boolean()),
          }),
          Type.Null(),
        ]),
        issues: Type.Array(ScanIssueSchema),
      }),
    },

    records: {
      kind: "query",
      description: "List and filter Vault records in the caller's authorized partition.",
      tool: {
        name: "sag_records",
        description: "Browse and filter structured Vault records by kind, type, tag, or query.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          kind: Type.Optional(
            Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
          ),
          type: Type.Optional(Type.String({ maxLength: 100 })),
          tag: Type.Optional(Type.String({ maxLength: 200 })),
          query: Type.Optional(Type.String({ maxLength: 500 })),
          assertionOrigin: Type.Optional(AssertionOriginSchema),
          lifecycle: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("all")])),
          historical: Type.Optional(Type.Boolean()),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: FEATURE_BUDGET.maxVisualRows })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        records: Type.Array(
          Type.Object({
            id: Type.String(),
            title: Type.String(),
            kind: Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
            type: Type.String(),
            path: Type.String(),
            lifecycle: Type.String(),
            revision: Type.Integer(),
            hash: Type.String(),
            updatedAt: Type.String(),
            recordedAt: Type.String(),
            aliases: Type.Array(Type.String()),
            tags: Type.Array(Type.String()),
            claimKind: Type.Optional(Type.String()),
            assertionOrigin: Type.Optional(Type.String()),
            occurredAt: Type.Optional(Type.String()),
            dueAt: Type.Optional(Type.String()),
            excerpt: Type.Optional(Type.String()),
            hasEvidenceWarning: Type.Optional(Type.Boolean()),
            anchorWarnings: Type.Optional(Type.Array(AnchorWarningBadgeSchema)),
            supersededBy: Type.Optional(Type.String()),
            mergedInto: Type.Optional(Type.String()),
            mergedFrom: Type.Optional(Type.Array(Type.String())),
          }),
        ),
        total: Type.Integer(),
        offset: Type.Integer(),
        nextOffset: Type.Union([Type.Integer(), Type.Null()]),
        facets: Type.Object({
          kinds: Type.Record(Type.String(), Type.Integer()),
          origins: Type.Record(Type.String(), Type.Integer()),
        }),
        issues: Type.Array(ScanIssueSchema),
      }),
    },

    connections: {
      kind: "query",
      description: "Traverse outgoing, incoming, claims, dependents, links, and backlinks of a record.",
      tool: {
        name: "sag_connections",
        description: "Inspect relationships, claims, dependents, links, and backlinks for a record ID.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          id: RecordIdSchema,
          direction: Type.Optional(
            Type.Union([
              Type.Literal("outgoing"),
              Type.Literal("incoming"),
              Type.Literal("dependents"),
              Type.Literal("claims"),
              Type.Literal("links"),
              Type.Literal("backlinks"),
            ]),
          ),
          historical: Type.Optional(Type.Boolean()),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        connections: Type.Array(
          Type.Object({
            direction: Type.String(),
            id: Type.String(),
            kind: Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
            type: Type.String(),
            title: Type.String(),
            label: Type.Optional(Type.String()),
          }),
        ),
        total: Type.Integer(),
        offset: Type.Integer(),
        nextOffset: Type.Union([Type.Integer(), Type.Null()]),
      }),
    },

    status: {
      kind: "query",
      description: "Inspect Vault, Library, Git outbox, and Scorer health without creating a Store.",
      tool: {
        name: "sag_status",
        description: "Inspect memory Vault, shared Library, and Scorer readiness status.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object({}, { additionalProperties: false }),
      output: Type.Object({
        initialized: Type.Boolean(),
        storeKey: Type.String(),
        vaultId: Type.Union([Type.String(), Type.Null()]),
        scope: Type.String(),
        writesEnabled: Type.Boolean(),
        readOnly: Type.Boolean(),
        canReadLibrary: Type.Boolean(),
        pendingMutations: Type.Integer(),
        conflictMutations: Type.Integer(),
        ontologyFingerprint: Type.Union([Type.String(), Type.Null()]),
        git: Type.Object({
          state: Type.String(),
          pending: Type.Integer(),
          message: Type.String(),
        }),
        recordCounts: Type.Object({
          total: Type.Integer(),
          active: Type.Integer(),
        }),
        issues: Type.Array(ScanIssueSchema),
        library: Type.Object({
          available: Type.Boolean(),
          fileCount: Type.Integer(),
          readyCount: Type.Integer(),
          needsOcrCount: Type.Integer(),
          errorCount: Type.Integer(),
          mountedRootCount: Type.Integer(),
        }),
        scoring: Type.Object({
          provider: Type.String(),
          backend: ScorerBackendSchema,
          degraded: Type.Boolean(),
        }),
      }),
    },

    library_list: {
      kind: "query",
      description: "List uploaded and mounted external Library files visible to the current Store/Agent.",
      tool: {
        name: "sag_library_list",
        description: "List external documents in the shared Library pool and their parse status.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          origin: Type.Optional(Type.Union([Type.Literal("upload"), Type.Literal("mounted")])),
          parseStatus: Type.Optional(
            Type.Union([
              Type.Literal("ready"),
              Type.Literal("needs_ocr"),
              Type.Literal("error"),
              Type.Literal("pending"),
            ]),
          ),
          rootId: Type.Optional(Type.String({ maxLength: 64 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: FEATURE_BUDGET.maxVisualRows })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        files: Type.Array(LibraryFileSummarySchema),
        mountedRoots: Type.Array(
          Type.Object({
            id: Type.String(),
            label: Type.Optional(Type.String()),
            enabled: Type.Boolean(),
            reachable: Type.Boolean(),
            error: Type.Optional(Type.String()),
          }),
        ),
        total: Type.Integer(),
        offset: Type.Integer(),
        nextOffset: Type.Union([Type.Integer(), Type.Null()]),
      }),
    },

    library_read: {
      kind: "query",
      description: "Read a line or page window of an authorized Library document.",
      tool: {
        name: "sag_library_read",
        description: "Read a paginated line/page excerpt from a shared Library document.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          fileId: Type.String({ minLength: 1, maxLength: 128 }),
          startLine: Type.Optional(Type.Integer({ minimum: 1 })),
          endLine: Type.Optional(Type.Integer({ minimum: 1 })),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          maxChars: Type.Optional(Type.Integer({ minimum: 100, maximum: 32_000 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        fileId: Type.String(),
        filename: Type.String(),
        path: Type.String(),
        sha256: Type.String(),
        stale: Type.Boolean(),
        startLine: Type.Integer(),
        endLine: Type.Integer(),
        totalLines: Type.Integer(),
        text: Type.String(),
      }),
    },

    library_attach: {
      kind: "action",
      description: "Upload a document in <=48 KiB Base64 chunks into the shared Library pool.",
      tool: {
        name: "sag_library_attach",
        description: "Upload a document in <=48 KiB Base64 chunks into the shared Library.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          filename: Type.String({ minLength: 1, maxLength: 256 }),
          mediaType: Type.Optional(Type.String({ maxLength: 200 })),
          offset: Type.Integer({ minimum: 0 }),
          data: Type.String(),
          final: Type.Boolean(),
          stores: Type.Optional(Type.Array(StoreKeySchema, { maxItems: 100 })),
          agents: Type.Optional(Type.Array(AgentIdSchema, { maxItems: 100 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        requestId: Type.String(),
        state: Type.Union([Type.Literal("uploading"), Type.Literal("completed")]),
        receivedBytes: Type.Integer(),
        file: Type.Optional(LibraryFileSummarySchema),
      }),
    },

    library_attach_file: {
      kind: "action",
      description: "Attach a safe workspace-relative file directly into the shared Library pool.",
      tool: {
        name: "sag_library_attach_file",
        description: "Attach a safe non-secret workspace file into the shared Library.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.Optional(Type.String({ minLength: 8, maxLength: 128 })),
          filePath: Type.String({ minLength: 1, maxLength: 1024 }),
          sha256: Type.Optional(Sha256Schema),
          filename: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
          mediaType: Type.Optional(Type.String({ maxLength: 200 })),
          stores: Type.Optional(Type.Array(StoreKeySchema, { maxItems: 100 })),
          agents: Type.Optional(Type.Array(AgentIdSchema, { maxItems: 100 })),
        },
        { additionalProperties: false },
      ),
      output: LibraryFileSummarySchema,
    },

    remember: {
      kind: "action",
      description: "Atomically remember 1 to 20 structured Claims with evidence citations.",
      tool: {
        name: "sag_remember",
        description: "Atomically capture 1-20 structured Claims into the Vault.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
          expectedOntologyFingerprint: Type.Optional(Sha256Schema),
          excerpt: Type.Optional(Type.String({ maxLength: 50_000 })),
          attribution: Type.Optional(Type.String({ maxLength: 1000 })),
          items: Type.Array(
            Type.Object(
              {
                kind: ClaimKindSchema,
                text: Type.String({ minLength: 1, maxLength: 10_000 }),
                entities: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
                subject: Type.Optional(Type.String({ maxLength: 200 })),
                about: Type.Optional(Type.String({ maxLength: 200 })),
                infer_subject: Type.Optional(Type.Boolean()),
                origin: Type.Optional(AssertionOriginSchema),
                occurred_at: Type.Optional(Type.String({ pattern: SOURCE_DATE_PATTERN })),
                due_at: Type.Optional(Type.String({ maxLength: 40 })),
                valid_from: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
                valid_until: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
                expires_at: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
                owner: Type.Optional(RecordIdSchema),
                attribution: Type.Optional(Type.String({ maxLength: 1000 })),
                evidence: Type.Optional(Type.Array(VaultEvidenceInputSchema, { maxItems: 20 })),
                dependencies: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
              },
              { additionalProperties: false },
            ),
            { minItems: 1, maxItems: 20 },
          ),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        requestId: Type.String(),
        state: Type.Union([
          Type.Literal("accepted"),
          Type.Literal("published"),
          Type.Literal("conflict"),
          Type.Literal("rejected"),
        ]),
        id: Type.String(),
        path: Type.String(),
        revision: Type.Integer(),
        hash: Type.String(),
        at: Type.String(),
        message: Type.String(),
        recordIds: Type.Array(Type.String()),
        rememberItems: Type.Array(
          Type.Object({
            key: Type.String(),
            id: Type.String(),
            subject: Type.Union([
              Type.Literal("attached"),
              Type.Literal("inferred"),
              Type.Literal("explicit"),
              Type.Literal("none"),
              Type.Literal("ambiguous"),
              Type.Literal("missing"),
            ]),
            subjectId: Type.Optional(Type.String()),
            duplicateOf: Type.Optional(Type.String()),
          }),
        ),
        ontologyFingerprint: Type.Optional(Type.String()),
        git: VaultReceiptSchema.properties.git,
        receipt: VaultReceiptSchema,
      }),
    },

    scribe_status: {
      kind: "query",
      description:
        "List this private scope's conversation-scribe checkpoints, including the last learned time and publication request id.",
      tool: {
        name: "sag_scribe_status",
        description: "List conversation learning checkpoints for the current private scope.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object({}, { additionalProperties: false }),
      output: Type.Object(
        {
          checkpoints: Type.Array(ScribeCheckpointSchema),
        },
        { additionalProperties: false },
      ),
    },

    scribe_plan_conversations: {
      kind: "query",
      description:
        "Plan a page of in-scope conversation sources: reports covered windows, pending windows, and previous cursors without advancing any checkpoint or granting history access.",
      tool: {
        name: "sag_scribe_plan_conversations",
        description: "Compare selected conversation sources with saved checkpoints.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          sources: Type.Array(
            Type.Object(
              {
                sessionKey: Type.String({ minLength: 1, maxLength: 512, pattern: "^\\S+$" }),
                updatedAt: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
              },
              { additionalProperties: false },
            ),
            { maxItems: 200 },
          ),
        },
        { additionalProperties: false },
      ),
      output: Type.Object(
        {
          pending: Type.Array(Type.String()),
          previousCursors: Type.Optional(
            Type.Array(
              Type.Object(
                { sessionKey: Type.String(), through: Type.Integer() },
                { additionalProperties: false },
              ),
            ),
          ),
          covered: Type.Array(
            Type.Object(
              {
                sessionKey: Type.String(),
                through: Type.Integer(),
                updatedAt: Type.Integer(),
                requestId: Type.Optional(Type.String()),
              },
              { additionalProperties: false },
            ),
          ),
        },
        { additionalProperties: false },
      ),
    },

    scribe_finish_conversation: {
      kind: "action",
      description:
        "Finish one fully read conversation window. Publishes its excerpt-backed lessons and checkpoint together; an empty lessons array records only the checkpoint.",
      tool: {
        name: "sag_scribe_finish_conversation",
        description: "Atomically publish learned conversation lessons and their checkpoint.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          sessionKey: Type.String({ minLength: 1, maxLength: 512, pattern: "^\\S+$" }),
          through: Type.Integer({ minimum: 0, maximum: 8_640_000_000_000_000 }),
          listedAt: Type.Optional(
            Type.Integer({
              minimum: 0,
              maximum: Number.MAX_SAFE_INTEGER,
              description:
                "Timestamp of the listed activity this window was read from. Omit for cursor-only planning.",
            }),
          ),
          lessons: Type.Array(ScribeLessonInputSchema, { maxItems: 24 }),
        },
        { additionalProperties: false },
      ),
      output: Type.Object(
        {
          ok: Type.Boolean(),
          receipt: VaultReceiptSchema,
          alreadyPublished: Type.Optional(Type.Literal(true)),
          sessionKey: Type.String(),
          through: Type.Integer(),
        },
        { additionalProperties: false },
      ),
    },

    save_page: {
      kind: "action",
      description: "Create or update a canonical Vault Page with optimistic locking and budgets.",
      tool: {
        name: "sag_save_page",
        description: "Create or update a canonical Vault Page (Hub 12k / normal 24k char budget).",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
          expectedOntologyFingerprint: Type.Optional(Sha256Schema),
          id: Type.Optional(RecordIdSchema),
          expectedRevision: Type.Optional(Type.Integer({ minimum: 1 })),
          expectedHash: Type.Optional(Sha256Schema),
          type: Type.Optional(Type.String({ maxLength: 64 })),
          title: Type.String({ minLength: 1, maxLength: 200 }),
          body: Type.String({ maxLength: 500_000 }),
          aliases: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100 })),
          tags: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100 })),
          fields: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
          dependencies: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
          evidence: Type.Optional(Type.Array(VaultEvidenceInputSchema, { maxItems: 100 })),
          attachments: Type.Optional(Type.Array(VaultEvidenceInputSchema, { maxItems: 100 })),
          attribution: Type.Optional(Type.String({ maxLength: 1000 })),
          source: Type.Optional(
            Type.Object(
              {
                text: Type.String(),
                attribution: Type.String({ minLength: 1, maxLength: 1000 }),
              },
              { additionalProperties: false },
            ),
          ),
          record_class: Type.Optional(
            Type.Union([Type.Literal("production"), Type.Literal("fixture")]),
          ),
        },
        { additionalProperties: false },
      ),
      output: VaultReceiptSchema,
    },

    edit_body: {
      kind: "action",
      description: "Perform targeted text replacement, append, or prepend on an active Page body.",
      tool: {
        name: "sag_edit_body",
        description: "Edit an active Vault Page body with optimistic revision/hash locking.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          id: RecordIdSchema,
          expectedRevision: Type.Integer({ minimum: 1 }),
          expectedHash: Sha256Schema,
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
          expectedOntologyFingerprint: Type.Optional(Sha256Schema),
          reason: Type.String({ minLength: 1, maxLength: 2000 }),
          body: Type.Optional(Type.String({ maxLength: 500_000 })),
          oldText: Type.Optional(Type.String()),
          newText: Type.Optional(Type.String()),
          replacements: Type.Optional(
            Type.Array(
              Type.Object(
                { oldText: Type.String({ minLength: 1 }), newText: Type.String() },
                { additionalProperties: false },
              ),
              { maxItems: 50 },
            ),
          ),
          append: Type.Optional(Type.String()),
          prepend: Type.Optional(Type.String()),
        },
        { additionalProperties: false },
      ),
      output: VaultReceiptSchema,
    },

    attach: {
      kind: "action",
      description: "Upload a <=48 KiB Base64 evidence artifact chunk into the Vault partition.",
      tool: {
        name: "sag_attach",
        description: "Upload an immutable evidence artifact into Vault artifacts/ via Base64 chunks.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          filename: Type.String({ minLength: 1, maxLength: 256 }),
          mediaType: Type.Optional(Type.String({ maxLength: 200 })),
          attribution: Type.String({ minLength: 1, maxLength: 1000 }),
          offset: Type.Integer({ minimum: 0 }),
          data: Type.String(),
          final: Type.Boolean(),
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        requestId: Type.String(),
        state: Type.Union([Type.Literal("uploading"), Type.Literal("completed")]),
        receivedBytes: Type.Integer(),
        evidence: Type.Optional(VaultEvidenceInputSchema),
      }),
    },

    attach_file: {
      kind: "action",
      description: "Attach a safe workspace-relative file into Vault partition artifacts/.",
      tool: {
        name: "sag_attach_file",
        description: "Attach a workspace file as an immutable Vault evidence artifact.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          filePath: Type.String({ minLength: 1, maxLength: 1024 }),
          sha256: Type.Optional(Sha256Schema),
          filename: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
          mediaType: Type.Optional(Type.String({ maxLength: 200 })),
          attribution: Type.String({ minLength: 1, maxLength: 1000 }),
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        requestId: Type.String(),
        state: Type.Union([Type.Literal("uploading"), Type.Literal("completed")]),
        receivedBytes: Type.Integer(),
        evidence: Type.Optional(VaultEvidenceInputSchema),
      }),
    },

    evidence_read: {
      kind: "query",
      description: "Read and SHA-256 verify cited Vault or Library evidence attached to a record.",
      tool: {
        name: "sag_evidence_read",
        description: "Read and verify an evidence passage cited by a Vault record.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          id: RecordIdSchema,
          path: Type.String({ minLength: 1, maxLength: 500 }),
          sha256: Sha256Schema,
          startLine: Type.Optional(Type.Integer({ minimum: 1 })),
          endLine: Type.Optional(Type.Integer({ minimum: 1 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          maxChars: Type.Optional(Type.Integer({ minimum: 100, maximum: 32_000 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        record: Type.Object({
          id: Type.String(),
          revision: Type.Integer(),
          hash: Type.String(),
        }),
        source: Type.Object({
          filename: Type.String(),
          sha256: Type.String(),
          sourceKind: Type.Union([Type.Literal("vault"), Type.Literal("library")]),
        }),
        range: Type.Object({
          startLine: Type.Integer(),
          endLine: Type.Integer(),
        }),
        text: Type.String(),
        offset: Type.Integer(),
        verification: Type.Object({
          hashMatches: Type.Boolean(),
          rangeValid: Type.Boolean(),
          anchorState: Type.Optional(Type.String()),
          warning: Type.Optional(Type.String()),
        }),
      }),
    },

    correct: {
      kind: "action",
      description: "Atomically publish a replacement Claim or Relationship and supersede the old one.",
      tool: {
        name: "sag_correct",
        description: "Atomically supersede a Claim or Relationship with a corrected replacement.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          id: RecordIdSchema,
          expectedRevision: Type.Integer({ minimum: 1 }),
          expectedHash: Sha256Schema,
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
          expectedOntologyFingerprint: Type.Optional(Sha256Schema),
          reason: Type.String({ minLength: 1, maxLength: 2000 }),
          replacement: Type.Object(
            {
              kind: Type.Union([Type.Literal("claim"), Type.Literal("relationship")]),
              title: Type.String({ minLength: 1, maxLength: 200 }),
              body: Type.String({ maxLength: 100_000 }),
              claim_kind: Type.Optional(ClaimKindSchema),
              assertion_origin: Type.Optional(AssertionOriginSchema),
              attribution: Type.Optional(Type.String({ maxLength: 1000 })),
              evidence: Type.Optional(Type.Array(VaultEvidenceInputSchema, { maxItems: 50 })),
              entities: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
              dependencies: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
              from: Type.Optional(RecordIdSchema),
              to: Type.Optional(RecordIdSchema),
              label: Type.Optional(Type.String({ maxLength: 64 })),
              fields: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
              occurred_at: Type.Optional(Type.String({ pattern: SOURCE_DATE_PATTERN })),
              due_at: Type.Optional(Type.String({ maxLength: 40 })),
              valid_from: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              valid_until: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              expires_at: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              owner: Type.Optional(RecordIdSchema),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
      output: VaultReceiptSchema,
    },

    withdraw: {
      kind: "action",
      description: "Irreversibly withdraw a Vault record and record a durable tombstone.",
      tool: {
        name: "sag_withdraw",
        description: "Irreversibly withdraw a Vault record with a durable tombstone.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          id: RecordIdSchema,
          expectedRevision: Type.Optional(Type.Integer({ minimum: 1 })),
          expectedHash: Type.Optional(Sha256Schema),
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
          reason: Type.String({ minLength: 1, maxLength: 2000 }),
        },
        { additionalProperties: false },
      ),
      output: VaultReceiptSchema,
    },

    create_claim: {
      kind: "action",
      description:
        "Publish one explicit, evidence-backed Claim (fact, preference, decision, commitment, event, belief).",
      tool: {
        name: "sag_create_claim",
        description: "Publish one evidence-backed Claim with the current ontology fingerprint.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
          expectedOntologyFingerprint: Sha256Schema,
          attribution: Type.Optional(Type.String({ maxLength: 1000 })),
          claim: Type.Object(
            {
              kind: ClaimKindSchema,
              text: Type.String({ minLength: 1, maxLength: 4000 }),
              entities: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
              origin: Type.Optional(AssertionOriginSchema),
              subject: Type.Optional(Type.String({ maxLength: 200 })),
              about: Type.Optional(Type.String({ maxLength: 200 })),
              inferSubject: Type.Optional(Type.Boolean()),
              occurredAt: Type.Optional(Type.String({ pattern: SOURCE_DATE_PATTERN })),
              dueAt: Type.Optional(Type.String({ maxLength: 40 })),
              validFrom: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              validUntil: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              expiresAt: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              owner: Type.Optional(RecordIdSchema),
              attribution: Type.Optional(Type.String({ maxLength: 1000 })),
              evidence: Type.Optional(
                Type.Array(VaultEvidenceInputSchema, { maxItems: 100 }),
              ),
              dependencies: Type.Optional(Type.Array(RecordIdSchema, { maxItems: 100 })),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        receipt: VaultReceiptSchema,
        id: Type.String(),
        recordIds: Type.Array(Type.String()),
        decisions: Type.Array(RememberDecisionSchema),
      }),
    },

    create_relationship: {
      kind: "action",
      description:
        "Publish one directed, evidenced Relationship between two active Pages using a declared ontology label.",
      tool: {
        name: "sag_create_relationship",
        description: "Create one evidenced Relationship between active Pages.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
          expectedOntologyFingerprint: Sha256Schema,
          relationship: Type.Object(
            {
              type: Type.String({ minLength: 1, maxLength: 200 }),
              label: Type.String({ minLength: 1, maxLength: 64 }),
              from: RecordIdSchema,
              to: RecordIdSchema,
              fields: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
              validFrom: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              validUntil: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              expiresAt: Type.Optional(Type.String({ pattern: TIMESTAMP_PATTERN })),
              attribution: Type.String({ minLength: 1, maxLength: 1000 }),
              evidence: Type.Array(VaultEvidenceInputSchema, {
                minItems: 1,
                maxItems: 100,
              }),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        receipt: VaultReceiptSchema,
        id: Type.String(),
      }),
    },

    publish_batch: {
      kind: "action",
      description:
        "Create 1-25 Pages, Claims, and Relationships in one atomic publication with @key references and source coordination.",
      tool: {
        name: "sag_publish_batch",
        description:
          "Atomically create up to 25 pages, claims, and relationships; any item failure writes nothing.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          expectedVaultId: Type.String({ maxLength: 128 }),
          expectedOntologyFingerprint: Sha256Schema,
          source: Type.Optional(SourceIdentitySchema),
          expectedPreviousRequestId: Type.Optional(
            Type.String({ minLength: 8, maxLength: 128 }),
          ),
          items: Type.Array(
            Type.Object(
              {
                key: Type.String({ pattern: "^[a-z][a-z0-9_-]{0,39}$" }),
                kind: Type.Union([
                  Type.Literal("page"),
                  Type.Literal("claim"),
                  Type.Literal("relationship"),
                ]),
                input: Type.Object(
                  {},
                  {
                    additionalProperties: true,
                    description:
                      "The sag_save_page, sag_create_claim or sag_create_relationship input for this kind, without requestId, expectedVaultId, expectedOntologyFingerprint or source. Typed ID fields and body wikilinks also accept @key.",
                  },
                ),
              },
              { additionalProperties: false },
            ),
            { minItems: 1, maxItems: 25 },
          ),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        receipt: VaultReceiptSchema,
        report: BatchReportSchema,
      }),
    },

    source_check: {
      kind: "query",
      description:
        "Check the latest batch receipt for a source identity: missing, unchanged, or changed.",
      tool: {
        name: "sag_source_check",
        description: "Return missing/unchanged/changed for a source identity and its last receipt.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: SourceIdentitySchema,
      output: Type.Object({
        state: Type.Union([
          Type.Literal("missing"),
          Type.Literal("unchanged"),
          Type.Literal("changed"),
        ]),
        receipt: Type.Union([VaultReceiptSchema, Type.Null()]),
        message: Type.String(),
      }),
    },

    annotate: {
      kind: "action",
      description:
        "Revision/hash-fenced metadata annotation: annotations, claim entities, retained evidence, and page aliases without changing body or lifecycle.",
      tool: {
        name: "sag_annotate",
        description: "Annotate metadata, entities, evidence, or aliases under a revision/hash fence.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          id: RecordIdSchema,
          expectedRevision: Type.Integer({ minimum: 1 }),
          expectedHash: Sha256Schema,
          expectedVaultId: Type.Optional(Type.String({ maxLength: 128 })),
          expectedOntologyFingerprint: Type.Optional(Sha256Schema),
          annotations: Type.Optional(RecordAnnotationsInputSchema),
          entities: Type.Optional(
            Type.Array(RecordIdSchema, { maxItems: 100, uniqueItems: true }),
          ),
          addEvidence: Type.Optional(
            Type.Array(VaultEvidenceInputSchema, { minItems: 1, maxItems: 100 }),
          ),
          aliases: Type.Optional(
            Type.Object(
              {
                add: Type.Optional(
                  Type.Array(Type.String({ maxLength: 200 }), {
                    minItems: 1,
                    maxItems: 100,
                  }),
                ),
                remove: Type.Optional(
                  Type.Array(Type.String({ maxLength: 200 }), {
                    minItems: 1,
                    maxItems: 100,
                  }),
                ),
              },
              { additionalProperties: false },
            ),
          ),
          reason: Type.String({ minLength: 1, maxLength: 2000 }),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        receipt: VaultReceiptSchema,
        id: Type.String(),
      }),
    },

    extract_section: {
      kind: "action",
      description:
        "Move one heading section from an active Page to a new or connected Page, carrying links, citations, and claim subjects in one atomic publication.",
      tool: {
        name: "sag_extract_section",
        description:
          "Extract a heading section to a new or connected Page, leaving a summary stub behind.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: LifecycleRequestIdSchema,
          expectedVaultId: Type.String({ maxLength: 128 }),
          expectedOntologyFingerprint: Sha256Schema,
          source: RecordFenceSchema,
          sectionStart: Type.Integer({
            minimum: 0,
            description:
              "UTF-16 offset of the section heading line in the source body, from a fresh full read or a page-budget rejection.",
          }),
          destination: Type.Union([
            RecordFenceSchema,
            Type.Object(
              {
                title: Type.String({ minLength: 1, maxLength: 200 }),
                type: Type.String({ minLength: 1, maxLength: 64 }),
                aliases: Type.Optional(
                  Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100 }),
                ),
              },
              { additionalProperties: false },
            ),
          ]),
          summary: Type.String({
            minLength: 1,
            maxLength: 500,
            pattern: "^(?=.*\\S)[^\\r\\n]+$",
          }),
          reason: Type.String({ minLength: 1, maxLength: 2000 }),
          evidence: Type.Optional(
            Type.Array(VaultEvidenceInputSchema, { minItems: 1, maxItems: 100 }),
          ),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        receipt: VaultReceiptSchema,
        report: ExtractSectionReportSchema,
      }),
    },

    reconcile_evidence: {
      kind: "action",
      description:
        "Preview or publish one explicit evidence-set/representation revision of an active Page without changing its body, title, or lifecycle.",
      tool: {
        name: "sag_reconcile_evidence",
        description:
          "Preview or replace a Page's cited evidence set under revision/hash/ontology fences.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: LifecycleRequestIdSchema,
          id: RecordIdSchema,
          expectedRevision: Type.Integer({ minimum: 1 }),
          expectedHash: Type.String({ pattern: "^[a-f0-9]{16,64}$" }),
          expectedVaultId: Type.String({ maxLength: 128 }),
          expectedOntologyFingerprint: Sha256Schema,
          reason: Type.String({ minLength: 1, maxLength: 2000 }),
          dryRun: Type.Boolean(),
          representation: Type.Union([Type.Literal("compact"), Type.Literal("expanded")]),
          evidence: Type.Optional(
            Type.Array(VaultEvidenceInputSchema, {
              maxItems: 100,
              description:
                "Reviewed replacement current evidence set, only for active pages. Omit for representation-only migration. Annotation support remains attached.",
            }),
          ),
        },
        { additionalProperties: false },
      ),
      output: Type.Union([
        EvidencePreviewSchema,
        Type.Object({
          ok: Type.Boolean(),
          receipt: VaultReceiptSchema,
          report: ReconcileEvidenceReportSchema,
        }),
      ]),
    },

    explore: {
      kind: "query",
      description:
        "Read-only local TF-IDF association graph across authorized Vault records and visible Library files; returns paginated nodes/edges, a bounded large-scale community layer, or one node's Top-5 neighbours.",
      tool: {
        name: "sag_explore",
        description:
          "Explore related memory nodes (`scope`: all | vault | library) as a graph. Large stores return a bounded community layer; pass `id` for Top-5 neighbours, or `id` + `depth` (1-2) to expand a cluster or neighbourhood.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          scope: Type.Optional(ExploreScopeSchema),
          id: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
          minScore: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          view: Type.Optional(
            Type.Union([
              Type.Literal("auto"),
              Type.Literal("clusters"),
              Type.Literal("nodes"),
              Type.Literal("ego"),
            ]),
          ),
          depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 2 })),
          fromPageId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
          format: Type.Optional(
            Type.Union([
              Type.Literal("full"),
              Type.Literal("compact"),
            ]),
          ),
          includeLayout: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      output: Type.Union([
        Type.Object(
          {
            scope: ExploreScopeSchema,
            nodes: Type.Array(ExploreGraphNodeSchema, { maxItems: FEATURE_BUDGET.maxExploreNodes }),
            edges: Type.Array(ExploreEdgeSchema, { maxItems: FEATURE_BUDGET.maxExploreEdges }),
            total: Type.Integer({ minimum: 0 }),
            offset: Type.Integer({ minimum: 0 }),
            nextOffset: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
            level: Type.Optional(
              Type.Union([
                Type.Literal("nodes"),
                Type.Literal("clusters"),
                Type.Literal("subgraph"),
                Type.Literal("ego"),
              ]),
            ),
            focusId: Type.Optional(Type.String()),
            depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 2 })),
            returnPageId: Type.Optional(Type.String({ maxLength: 200 })),
            graphVersion: Type.Optional(Type.Integer({ minimum: 0 })),
            totalRecords: Type.Optional(Type.Integer({ minimum: 0 })),
            effectiveMinScore: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
            graphModel: Type.Optional(
              Type.Union([Type.Literal("page"), Type.Literal("document")]),
            ),
            excludedClaimCount: Type.Optional(Type.Integer({ minimum: 0 })),
            degraded: Type.Optional(Type.Boolean()),
            degradedReason: Type.Optional(
              Type.Union([
                Type.Literal("budget_capped"),
                Type.Literal("graph_indexing"),
                Type.Literal("stale_cache"),
              ]),
            ),
            hint: Type.Optional(Type.String({ maxLength: 300 })),
            layout: Type.Optional(ExploreLayoutSchema),
          },
          { additionalProperties: false },
        ),
        Type.Object(
          {
            format: Type.Literal("compact"),
            scope: ExploreScopeSchema,
            nodes: Type.Array(ExploreCompactNodeSchema, {
              maxItems: FEATURE_BUDGET.maxExploreNodes,
            }),
            edges: Type.Array(ExploreCompactEdgeSchema, {
              maxItems: FEATURE_BUDGET.maxExploreEdges,
            }),
            total: Type.Integer({ minimum: 0 }),
            offset: Type.Integer({ minimum: 0 }),
            nextOffset: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
            level: Type.Optional(
              Type.Union([
                Type.Literal("nodes"),
                Type.Literal("clusters"),
                Type.Literal("subgraph"),
                Type.Literal("ego"),
              ]),
            ),
            focusId: Type.Optional(Type.String()),
            depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 2 })),
            returnPageId: Type.Optional(Type.String({ maxLength: 200 })),
            graphVersion: Type.Optional(Type.Integer({ minimum: 0 })),
            totalRecords: Type.Optional(Type.Integer({ minimum: 0 })),
            effectiveMinScore: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
            graphModel: Type.Optional(
              Type.Union([Type.Literal("page"), Type.Literal("document")]),
            ),
            excludedClaimCount: Type.Optional(Type.Integer({ minimum: 0 })),
            degraded: Type.Optional(Type.Boolean()),
            degradedReason: Type.Optional(
              Type.Union([
                Type.Literal("budget_capped"),
                Type.Literal("graph_indexing"),
                Type.Literal("stale_cache"),
              ]),
            ),
            hint: Type.Optional(Type.String({ maxLength: 300 })),
            layout: Type.Optional(ExploreLayoutSchema),
          },
          { additionalProperties: false },
        ),
        Type.Object(
          {
            scope: ExploreScopeSchema,
            node: Type.Union([ExploreNodeRefSchema, Type.Null()]),
            neighbors: Type.Array(ExploreNeighborSchema, { maxItems: 5 }),
          },
          { additionalProperties: false },
        ),
      ]),
    },

    explore_evidence: {
      kind: "query",
      description:
        "Read-only co-occurrence snippets for both ends of an Explore edge, filtered to the edge's shared explanatory term.",
      tool: {
        name: "sag_explore_evidence",
        description:
          "Return matching source snippets from both ends of an Explore relation for one shared term.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          fromId: Type.String({ minLength: 1, maxLength: 200 }),
          toId: Type.String({ minLength: 1, maxLength: 200 }),
          term: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object(
        {
          term: Type.String(),
          from: Type.Array(ExploreEvidenceSnippetSchema, { maxItems: 10 }),
          to: Type.Array(ExploreEvidenceSnippetSchema, { maxItems: 10 }),
          edgeKind: Type.Optional(ExploreEdgeKindSchema),
          terms: Type.Optional(
            Type.Array(ExploreSharedTermSchema, { maxItems: 16 }),
          ),
          sharedClaims: Type.Optional(
            Type.Array(ExploreSharedClaimItemSchema, {
              maxItems: FEATURE_BUDGET.maxExploreSharedClaims,
            }),
          ),
          totalSharedClaims: Type.Optional(Type.Integer({ minimum: 0 })),
        },
        { additionalProperties: false },
      ),
    },

    ontology: {
      kind: "query",
      description:
        "Read-only effective ontology projection: catalog, one definition, sources, or diagnostics with fingerprint.",
      tool: {
        name: "sag_ontology",
        description: "Inspect the effective ontology catalog, definitions, sources, or diagnostics.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          view: Type.Optional(
            Type.Union([
              Type.Literal("catalog"),
              Type.Literal("definitions"),
              Type.Literal("sources"),
              Type.Literal("diagnostics"),
            ]),
          ),
          name: Type.Optional(Type.String({ maxLength: 64 })),
          includeRecords: Type.Optional(Type.Boolean()),
          sourcePath: Type.Optional(Type.String({ maxLength: 500 })),
          maxChars: Type.Optional(
            Type.Integer({ minimum: 1, maximum: MAX_ONTOLOGY_CHARS }),
          ),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Union([
        Type.Object({
          view: Type.Literal("catalog"),
          fingerprint: Type.String(),
          types: Type.Array(
            Type.Object({
              name: Type.String(),
              kind: Type.Union([Type.Literal("page"), Type.Literal("relationship")]),
              description: Type.Optional(Type.String()),
            }),
            { maxItems: 100 },
          ),
          offset: Type.Integer(),
          nextOffset: Type.Union([Type.Integer(), Type.Null()]),
        }),
        Type.Object({
          view: Type.Literal("definitions"),
          fingerprint: Type.String(),
          definition: Type.Object({
            name: Type.String(),
            label: Type.String(),
            kind: Type.Union([Type.Literal("page"), Type.Literal("relationship")]),
            description: Type.String(),
            directory: Type.String(),
            fields: Type.Array(
              Type.Object({
                name: Type.String(),
                label: Type.String(),
                type: Type.String(),
                required: Type.Boolean(),
                values: Type.Optional(Type.Array(Type.String())),
              }),
            ),
            aliases: Type.Array(Type.String()),
            fromTypes: Type.Optional(Type.Array(Type.String())),
            toTypes: Type.Optional(Type.Array(Type.String())),
            source: Type.Object({
              path: Type.String(),
              ontology: Type.String(),
              version: Type.String(),
            }),
            recordCount: Type.Integer(),
            records: Type.Optional(
              Type.Array(
                Type.Object({ id: Type.String(), title: Type.String() }),
                { maxItems: 10 },
              ),
            ),
            recordsTruncated: Type.Optional(Type.Boolean()),
          }),
        }),
        Type.Object({
          view: Type.Literal("sources"),
          fingerprint: Type.String(),
          sources: Type.Array(
            Type.Object({ path: Type.String(), valid: Type.Boolean() }),
            { maxItems: 100 },
          ),
          source: Type.Optional(
            Type.Object({
              path: Type.String(),
              raw: Type.String(),
              totalChars: Type.Integer(),
            }),
          ),
          offset: Type.Integer(),
          nextOffset: Type.Union([Type.Integer(), Type.Null()]),
        }),
        Type.Object({
          view: Type.Literal("diagnostics"),
          fingerprint: Type.String(),
          issues: Type.Array(
            Type.Object({
              path: Type.String(),
              code: Type.String(),
              message: Type.String(),
            }),
            { maxItems: 100 },
          ),
          offset: Type.Integer(),
          nextOffset: Type.Union([Type.Integer(), Type.Null()]),
        }),
      ]),
    },

    relink: {
      kind: "action",
      description:
        "Scan unlinked Claims and link each to the one entity page it names, or report ambiguity and missing subjects.",
      tool: {
        name: "sag_relink",
        description: "Plan or apply zero-model entity links for unlinked Claims.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          dryRun: Type.Optional(Type.Boolean()),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
          include: Type.Optional(
            Type.Union([Type.Literal("remembered"), Type.Literal("all")]),
          ),
          cursor: Type.Optional(Type.String({ maxLength: 96 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        dryRun: Type.Boolean(),
        scanned: Type.Integer(),
        linked: Type.Integer(),
        ambiguous: Type.Integer(),
        noSubject: Type.Integer(),
        failed: Type.Integer(),
        examples: Type.Array(
          Type.Object({
            id: Type.String(),
            title: Type.String(),
            outcome: Type.Union([
              Type.Literal("linked"),
              Type.Literal("ambiguous"),
              Type.Literal("no_subject"),
            ]),
            tier: Type.Optional(
              Type.Union([
                Type.Literal("page"),
                Type.Literal("hint"),
                Type.Literal("mention"),
              ]),
            ),
            subject: Type.Optional(
              Type.Object({ id: Type.String(), title: Type.String() }),
            ),
            reason: Type.Optional(Type.String()),
          }),
          { maxItems: 40 },
        ),
        nextCursor: Type.Union([Type.String(), Type.Null()]),
        message: Type.String(),
      }),
    },

    history: {
      kind: "query",
      description: "Inspect Vault audit journal, mutation receipts, and local Git status.",
      tool: {
        name: "sag_history",
        description: "Inspect Vault history entries, mutation receipts, and Git status.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
          id: Type.Optional(RecordIdSchema),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        git: Type.Object({
          state: Type.String(),
          pending: Type.Integer(),
          message: Type.String(),
        }),
        entries: Type.Array(
          Type.Object({
            sequence: Type.Integer(),
            id: Type.String(),
            provenance: Type.String(),
            at: Type.String(),
            path: Type.String(),
            revision: Type.Integer(),
            hash: Type.String(),
          }),
        ),
        mutations: Type.Array(VaultReceiptSchema),
        nextOffset: Type.Union([Type.Integer(), Type.Null()]),
      }),
    },

    mutation: {
      kind: "query",
      description: "Inspect one mutation receipt and its recovery material (`before`, `proposed`, `displaced`).",
      tool: {
        name: "sag_mutation",
        description: "Inspect a Vault mutation receipt and conflict recovery files by requestId.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 1, maxLength: 128 }),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        receipt: Type.Union([VaultReceiptSchema, Type.Null()]),
        files: Type.Array(
          Type.Object({
            path: Type.String(),
            before: Type.Union([Type.String(), Type.Null()]),
            proposed: Type.String(),
            displaced: Type.Union([Type.String(), Type.Null()]),
          }),
        ),
      }),
    },

    // =========================================================================
    // 4 Phase 2 Temporal Chronicle Tools
    // =========================================================================

    timeline: {
      kind: "query",
      description:
        "Query structured dated records in occurrence, recording, update, or due order without inferring Markdown-only dates.",
      tool: {
        name: "sag_timeline",
        description:
          "Query the temporal timeline of structured Vault records by occurred_at, recorded_at, updated_at, or due_at.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: TimelineInputSchema,
      output: ChronicleOutputSchema,
    },

    chronicle_day: {
      kind: "query",
      description:
        "Return dated records that fall on one IANA calendar day, or on the Monday-starting week containing it.",
      tool: {
        name: "sag_chronicle_day",
        description:
          "List what happened on a specific date (or week) in the caller's timezone.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: ChronicleDayInputSchema,
      output: ChronicleOutputSchema,
    },

    chronicle_since: {
      kind: "query",
      description:
        "Return dated records occurring on or after an inclusive lower bound, optionally capped by an inclusive upper bound.",
      tool: {
        name: "sag_chronicle_since",
        description: "List dated records since a date or instant, oldest first.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: ChronicleSinceInputSchema,
      output: ChronicleOutputSchema,
    },

    chronicle_last_seen: {
      kind: "query",
      description:
        "Return the latest eligible occurrence of an entity at or before a cutoff; absence never proves no interaction.",
      tool: {
        name: "sag_chronicle_last_seen",
        description:
          "Return the most recent dated context for an entity at or before a cutoff.",
        sideEffecting: false,
        profiles: ["coding"],
      },
      input: ChronicleLastSeenInputSchema,
      output: LastSeenOutputSchema,
    },

    lifecycle: {
      kind: "action",
      description:
        "Supersede, merge, unmerge, recall-tag, or structurally verify Vault records with revision/hash fences.",
      tool: {
        name: "sag_lifecycle",
        description:
          "Lifecycle actions: supersede claims, merge/unmerge pages, set recall metadata, or verify records.",
        sideEffecting: true,
        profiles: ["coding"],
      },
      input: Type.Union([
        SupersedeLifecycleInputSchema,
        MergeLifecycleInputSchema,
        UnmergeLifecycleInputSchema,
        RecallLifecycleInputSchema,
        VerifyLifecycleInputSchema,
      ]),
      output: Type.Union([
        SupersedeLifecycleOutputSchema,
        MergeLifecycleOutputSchema,
        RecallLifecycleOutputSchema,
        VerifyLifecycleOutputSchema,
      ]),
    },

    // =========================================================================
    // 15 Control UI Operator Actions
    // =========================================================================

    recent: {
      kind: "query",
      description: "Control UI query returning recent Vault and Library changes without auto-creating a Store.",
      input: Type.Object(
        {
          agentId: Type.Optional(AgentIdSchema),
          cursor: Type.Optional(Type.String({ maxLength: 512 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: FEATURE_BUDGET.maxVisualRows })),
          includeLibrary: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        initialized: Type.Boolean(),
        vaultId: Type.Union([Type.String(), Type.Null()]),
        items: Type.Array(
          Type.Object({
            id: Type.String(),
            sourceKind: Type.Union([Type.Literal("vault"), Type.Literal("library")]),
            kind: Type.Optional(Type.String()),
            type: Type.Optional(Type.String()),
            title: Type.String(),
            action: Type.Optional(Type.String()),
            summary: Type.Optional(Type.String()),
            at: Type.String(),
            path: Type.String(),
            revision: Type.Optional(Type.Integer()),
            sha256: Type.Optional(Type.String()),
            parseStatus: Type.Optional(Type.String()),
            hasEvidenceWarning: Type.Optional(Type.Boolean()),
          }),
        ),
        total: Type.Integer(),
        offset: Type.Integer(),
        nextOffset: Type.Union([Type.Integer(), Type.Null()]),
        nextCursor: Type.Union([Type.String(), Type.Null()]),
      }),
    },

    records_detail: {
      kind: "query",
      description: "Control UI Browse query returning full record metadata, facets, and primitive groupings.",
      input: Type.Object(
        {
          agentId: Type.Optional(AgentIdSchema),
          kind: Type.Optional(
            Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
          ),
          type: Type.Optional(Type.String({ maxLength: 100 })),
          primitive: Type.Optional(Type.String({ maxLength: 64 })),
          tag: Type.Optional(Type.String({ maxLength: 200 })),
          query: Type.Optional(Type.String({ maxLength: 500 })),
          assertionOrigin: Type.Optional(AssertionOriginSchema),
          lifecycle: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("all")])),
          historical: Type.Optional(Type.Boolean()),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: FEATURE_BUDGET.maxVisualRows })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        initialized: Type.Boolean(),
        vaultId: Type.Union([Type.String(), Type.Null()]),
        records: Type.Array(
          Type.Object({
            id: Type.String(),
            title: Type.String(),
            kind: Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
            type: Type.String(),
            primitive: Type.Optional(Type.String()),
            path: Type.String(),
            lifecycle: Type.String(),
            revision: Type.Integer(),
            hash: Type.String(),
            updatedAt: Type.String(),
            recordedAt: Type.String(),
            aliases: Type.Array(Type.String()),
            tags: Type.Array(Type.String()),
            claimKind: Type.Optional(Type.String()),
            assertionOrigin: Type.Optional(Type.String()),
            occurredAt: Type.Optional(Type.String()),
            dueAt: Type.Optional(Type.String()),
            body: Type.String(),
            hasEvidenceWarning: Type.Optional(Type.Boolean()),
            anchorWarnings: Type.Optional(Type.Array(AnchorWarningBadgeSchema)),
            supersededBy: Type.Optional(Type.String()),
            mergedInto: Type.Optional(Type.String()),
            mergedFrom: Type.Optional(Type.Array(Type.String())),
          }),
        ),
        total: Type.Integer(),
        offset: Type.Integer(),
        nextOffset: Type.Union([Type.Integer(), Type.Null()]),
        facets: Type.Object({
          kinds: Type.Record(Type.String(), Type.Integer()),
          origins: Type.Record(Type.String(), Type.Integer()),
          primitives: Type.Record(Type.String(), Type.Integer()),
        }),
        issues: Type.Array(ScanIssueSchema),
      }),
    },

    record_detail: {
      kind: "query",
      description:
        "Control UI read-only inspector returning full record, connections, 5-state evidence anchors, warnings, wikilink targets, and history.",
      input: Type.Object(
        {
          agentId: Type.Optional(AgentIdSchema),
          id: RecordIdSchema,
          historical: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        initialized: Type.Boolean(),
        vaultId: Type.Union([Type.String(), Type.Null()]),
        found: Type.Boolean(),
        record: Type.Union([
          Type.Object({
            id: Type.String(),
            title: Type.String(),
            kind: Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
            type: Type.String(),
            path: Type.String(),
            lifecycle: Type.String(),
            revision: Type.Integer(),
            hash: Type.String(),
            metadata: Type.Record(Type.String(), Type.Unknown()),
            body: Type.String(),
          }),
          Type.Null(),
        ]),
        connections: Type.Array(
          Type.Object({
            direction: Type.String(),
            id: Type.String(),
            kind: Type.Union([Type.Literal("page"), Type.Literal("claim"), Type.Literal("relationship")]),
            type: Type.String(),
            title: Type.String(),
            label: Type.Optional(Type.String()),
          }),
        ),
        evidenceAnchors: Type.Array(EvidenceAnchorSchema),
        evidenceWarnings: Type.Array(AnchorWarningBadgeSchema),
        wikilinkTargets: Type.Record(
          Type.String(),
          Type.Object({
            status: Type.Union([Type.Literal("resolved"), Type.Literal("missing")]),
            targetId: Type.Optional(Type.String()),
            title: Type.Optional(Type.String()),
          }),
        ),
        history: Type.Array(
          Type.Object({
            sequence: Type.Integer(),
            provenance: Type.String(),
            at: Type.String(),
            revision: Type.Integer(),
            hash: Type.String(),
          }),
        ),
        issues: Type.Array(ScanIssueSchema),
      }),
    },

    session_activity: {
      kind: "query",
      description: "Control UI sidebar query returning private-scope session activity rows.",
      input: Type.Object(
        {
          agentId: Type.Optional(AgentIdSchema),
          sessionKey: Type.Optional(Type.String({ maxLength: 256 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        initialized: Type.Boolean(),
        vaultId: Type.Union([Type.String(), Type.Null()]),
        activities: Type.Array(
          Type.Object({
            id: Type.Integer(),
            partition: Type.String(),
            agentId: Type.String(),
            sessionId: Type.Optional(Type.String()),
            sessionKey: Type.Optional(Type.String()),
            source: Type.String(),
            action: Type.String(),
            summary: Type.String(),
            detail: Type.Optional(Type.Unknown()),
            createdAt: Type.String(),
          }),
        ),
        total: Type.Integer(),
        offset: Type.Integer(),
        nextOffset: Type.Union([Type.Integer(), Type.Null()]),
      }),
    },

    stores_snapshot: {
      kind: "query",
      description: "Inspect Store registry bindings and conversation grants without creating Stores.",
      input: Type.Object({}, { additionalProperties: false }),
      output: Type.Object({
        initialized: Type.Boolean(),
        registryId: Type.Union([Type.String(), Type.Null()]),
        generation: Type.Integer(),
        defaultAgent: Type.String(),
        stores: Type.Array(
          Type.Object({
            storeKey: Type.String(),
            vaultId: Type.String(),
            label: Type.Optional(Type.String()),
            status: Type.Union([Type.Literal("active"), Type.Literal("retiring"), Type.Literal("retired")]),
            agents: Type.Array(Type.String()),
            createdAt: Type.String(),
            updatedAt: Type.String(),
          }),
        ),
        grants: Type.Array(
          Type.Object({
            sessionKey: Type.String(),
            access: Type.Union([Type.Literal("read"), Type.Literal("read-write")]),
            grantedBy: Type.String(),
            note: Type.Optional(Type.String()),
            createdAt: Type.String(),
            updatedAt: Type.String(),
          }),
        ),
        activeCutover: Type.Union([Type.Unknown(), Type.Null()]),
        agentBindings: Type.Record(Type.String(), Type.String()),
        configuredStores: Type.Record(Type.String(), NamedStoreInputSchema),
      }),
    },

    stores_change: {
      kind: "action",
      description: "Execute zero-restart Store cutover (requires operator.admin).",
      input: Type.Object(
        {
          stores: Type.Record(StoreKeySchema, NamedStoreInputSchema),
          reason: Type.Optional(Type.String({ maxLength: 500 })),
          retireUnused: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        cutoverId: Type.String(),
        generation: Type.Integer(),
        retiredStoreKeys: Type.Array(Type.String()),
        stores: Type.Array(
          Type.Object({
            storeKey: Type.String(),
            vaultId: Type.String(),
            label: Type.Optional(Type.String()),
            status: Type.Union([Type.Literal("active"), Type.Literal("retiring"), Type.Literal("retired")]),
            agents: Type.Array(Type.String()),
            createdAt: Type.String(),
            updatedAt: Type.String(),
          }),
        ),
      }),
    },

    stores_grant: {
      kind: "action",
      description: "Create, update, or revoke a conversation elevation grant (requires operator.admin).",
      input: Type.Object(
        {
          action: Type.Union([Type.Literal("set"), Type.Literal("remove")]),
          sessionKey: Type.String({ minLength: 1, maxLength: 256 }),
          access: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("read-write")])),
          note: Type.Optional(Type.String({ maxLength: 500 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        removed: Type.Optional(Type.Boolean()),
        grant: Type.Optional(
          Type.Object({
            sessionKey: Type.String(),
            access: Type.Union([Type.Literal("read"), Type.Literal("read-write")]),
            grantedBy: Type.String(),
            note: Type.Optional(Type.String()),
            createdAt: Type.String(),
            updatedAt: Type.String(),
          }),
        ),
        grants: Type.Array(
          Type.Object({
            sessionKey: Type.String(),
            access: Type.Union([Type.Literal("read"), Type.Literal("read-write")]),
            grantedBy: Type.String(),
            note: Type.Optional(Type.String()),
            createdAt: Type.String(),
            updatedAt: Type.String(),
          }),
        ),
      }),
    },

    library_upload: {
      kind: "action",
      description: "Upload a document chunk (<=48 KiB Base64) from Control UI (requires operator.admin).",
      input: Type.Object(
        {
          requestId: Type.String({ minLength: 8, maxLength: 128 }),
          filename: Type.String({ minLength: 1, maxLength: 256 }),
          mediaType: Type.Optional(Type.String({ maxLength: 200 })),
          offset: Type.Integer({ minimum: 0 }),
          data: Type.String(),
          final: Type.Boolean(),
          stores: Type.Optional(Type.Array(StoreKeySchema, { maxItems: 100 })),
          agents: Type.Optional(Type.Array(AgentIdSchema, { maxItems: 100 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        requestId: Type.String(),
        state: Type.Union([Type.Literal("uploading"), Type.Literal("completed")]),
        receivedBytes: Type.Integer(),
        file: Type.Optional(LibraryFileSummarySchema),
      }),
    },

    library_delete: {
      kind: "action",
      description: "Delete an uploaded Library file without mutating Vault Markdown (requires operator.admin).",
      input: Type.Object(
        {
          fileId: Type.String({ minLength: 1, maxLength: 128 }),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        deleted: Type.Boolean(),
      }),
    },

    library_rescan: {
      kind: "action",
      description: "Rescan mounted Library roots and dirty uploads (requires operator.admin).",
      input: Type.Object(
        {
          rootId: Type.Optional(Type.String({ maxLength: 64 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        scannedRoots: Type.Integer(),
        indexedFiles: Type.Integer(),
        removedFiles: Type.Integer(),
      }),
    },

    settings_snapshot: {
      kind: "query",
      description: "Inspect secret-redacted plugin configuration, active Scorer status, and Library stats.",
      input: Type.Object(
        {
          agentId: Type.Optional(AgentIdSchema),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        config: RedactedConfigSchema,
        scoringStatus: Type.Object({
          provider: Type.String(),
          backend: ScorerBackendSchema,
          degraded: Type.Boolean(),
          degradedReason: Type.Optional(Type.String()),
        }),
        libraryStats: Type.Object({
          fileCount: Type.Integer(),
          readyCount: Type.Integer(),
          needsOcrCount: Type.Integer(),
          errorCount: Type.Integer(),
          mountedRootCount: Type.Integer(),
        }),
      }),
    },

    settings_update: {
      kind: "action",
      description:
        "Hot-update stores, scoring, library, or maintenance settings in-process via noopPrefixes (requires operator.admin; never echoes API keys).",
      input: Type.Object(
        {
          stores: Type.Optional(Type.Record(StoreKeySchema, NamedStoreInputSchema)),
          scoring: Type.Optional(
            Type.Object(
              {
                provider: Type.Optional(
                  Type.Union([
                    Type.Literal("auto"),
                    Type.Literal("host-decisions"),
                    Type.Literal("rerank-http"),
                    Type.Literal("jev-http"),
                    Type.Literal("bm25-only"),
                  ]),
                ),
                baseUrl: Type.Optional(Type.String({ maxLength: 2048 })),
                path: Type.Optional(Type.String({ maxLength: 512 })),
                apiKey: Type.Optional(Type.String({ maxLength: 1024 })),
                clearApiKey: Type.Optional(Type.Boolean()),
                model: Type.Optional(Type.String({ maxLength: 256 })),
                allowPrivateNetwork: Type.Optional(Type.Boolean()),
                timeoutMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 120_000 })),
                maxConcurrency: Type.Optional(Type.Integer({ minimum: 1, maximum: 32 })),
                batchTokenBudget: Type.Optional(Type.Integer({ minimum: 500, maximum: 512_000 })),
              },
              { additionalProperties: false },
            ),
          ),
          library: Type.Optional(
            Type.Object(
              {
                maxUploadBytes: Type.Optional(
                  Type.Integer({ minimum: 1024, maximum: 1_073_741_824 }),
                ),
                chunkChars: Type.Optional(Type.Integer({ minimum: 400, maximum: 12_000 })),
                overlapChars: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000 })),
                maxParsedTextBytes: Type.Optional(
                  Type.Integer({ minimum: 65_536, maximum: 134_217_728 }),
                ),
                prepareBudgetBytes: Type.Optional(
                  Type.Integer({ minimum: 1_048_576, maximum: 1_073_741_824 }),
                ),
                mountedRoots: Type.Optional(Type.Array(MountedRootInputSchema, { maxItems: 64 })),
              },
              { additionalProperties: false },
            ),
          ),
          maintenance: Type.Optional(
            Type.Object(
              {
                enabled: Type.Optional(Type.Boolean()),
                schedule: Type.Optional(Type.String({ minLength: 9, maxLength: 100 })),
                timezone: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
              },
              { additionalProperties: false },
            ),
          ),
          reason: Type.Optional(Type.String({ maxLength: 500 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        config: RedactedConfigSchema,
        scoringStatus: Type.Object({
          provider: Type.String(),
          backend: ScorerBackendSchema,
          degraded: Type.Boolean(),
          degradedReason: Type.Optional(Type.String()),
        }),
      }),
    },

    scorer_test: {
      kind: "action",
      description: "Test configured or candidate Scorer connectivity safely (requires operator.admin).",
      input: Type.Object(
        {
          scoring: Type.Optional(
            Type.Object(
              {
                provider: Type.Optional(
                  Type.Union([
                    Type.Literal("auto"),
                    Type.Literal("host-decisions"),
                    Type.Literal("rerank-http"),
                    Type.Literal("jev-http"),
                    Type.Literal("bm25-only"),
                  ]),
                ),
                baseUrl: Type.Optional(Type.String({ maxLength: 2048 })),
                path: Type.Optional(Type.String({ maxLength: 512 })),
                apiKey: Type.Optional(Type.String({ maxLength: 1024 })),
                clearApiKey: Type.Optional(Type.Boolean()),
                model: Type.Optional(Type.String({ maxLength: 256 })),
                allowPrivateNetwork: Type.Optional(Type.Boolean()),
                timeoutMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 120_000 })),
              },
              { additionalProperties: false },
            ),
          ),
          query: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        backend: ScorerBackendSchema,
        degraded: Type.Boolean(),
        degradedReason: Type.Optional(Type.String()),
        latencyMs: Type.Number(),
      }),
    },

    agent_query: {
      kind: "query",
      description: "Query read-only agent identity, Store assignment, and optional lookup context for Ask UI.",
      input: Type.Object(
        {
          agentId: Type.Optional(AgentIdSchema),
          query: Type.Optional(Type.String({ maxLength: 500 })),
          includeLibrary: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        agentId: Type.String(),
        name: Type.Optional(Type.String()),
        storeKey: Type.String(),
        initialized: Type.Boolean(),
        writesEnabled: Type.Boolean(),
        canReadLibrary: Type.Boolean(),
        recordCount: Type.Integer(),
        libraryFileCount: Type.Integer(),
        suggestions: Type.Optional(
          Type.Array(
            Type.Object({
              id: Type.String(),
              sourceKind: Type.Union([Type.Literal("vault"), Type.Literal("library")]),
              title: Type.String(),
              path: Type.String(),
            }),
          ),
        ),
      }),
    },

    agent_action: {
      kind: "action",
      description:
        "Invoke an operator-initiated agent maintenance or Ask handoff action (requires operator.admin).",
      input: Type.Object(
        {
          agentId: Type.Optional(AgentIdSchema),
          action: Type.Union([
            Type.Literal("sync_index"),
            Type.Literal("reconcile_anchors"),
            Type.Literal("rescan_library"),
            Type.Literal("ask_handoff"),
          ]),
          prompt: Type.Optional(Type.String({ maxLength: 8000 })),
          recordId: Type.Optional(Type.String({ maxLength: 128 })),
          fileId: Type.Optional(Type.String({ maxLength: 128 })),
          context: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        ok: Type.Boolean(),
        action: Type.String(),
        agentId: Type.String(),
        storeKey: Type.String(),
        detail: Type.Optional(Type.Unknown()),
      }),
    },

    maintenance_status: {
      kind: "query",
      description:
        "Control UI query returning nightly maintenance schedule, last pass, and per-job status (requires operator.admin).",
      input: Type.Object({}, { additionalProperties: false }),
      output: Type.Object(
        {
          enabled: Type.Boolean(),
          writesEnabled: Type.Boolean(),
          schedule: Type.String({ maxLength: 100 }),
          timezone: Type.String({ maxLength: 100 }),
          configError: Type.Optional(Type.String({ maxLength: 1000 })),
          running: Type.Boolean(),
          nextRunAt: Type.Union([Type.String({ maxLength: 40 }), Type.Null()]),
          lastRun: Type.Union([MaintenanceRunSchema, Type.Null()]),
          jobs: Type.Array(Type.String({ maxLength: 40 }), { maxItems: 10 }),
        },
        { additionalProperties: false },
      ),
    },

    maintenance_run: {
      kind: "action",
      description:
        "Run one zero-LLM maintenance pass now, refused while another pass runs or when writesEnabled=false (requires operator.admin).",
      input: Type.Object({}, { additionalProperties: false }),
      output: Type.Object(
        {
          ok: Type.Boolean(),
          run: Type.Union([MaintenanceRunSchema, Type.Null()]),
          message: Type.Optional(Type.String({ maxLength: 1000 })),
        },
        { additionalProperties: false },
      ),
    },
  },
});

export type FullOutputContract = typeof contract;
export type ContractOperationName = keyof FullOutputContract["operations"];
export type ContractInput<K extends ContractOperationName> = FeatureInput<FullOutputContract, K>;
export type ContractOutput<K extends ContractOperationName> = FeatureOutput<FullOutputContract, K>;
export type SearchHitOutput = Static<typeof SearchHitSchema>;
export type AnchorWarningBadgeOutput = Static<typeof AnchorWarningBadgeSchema>;
