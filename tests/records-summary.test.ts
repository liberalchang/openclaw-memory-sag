import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { contract } from "../src/contract.js";
import { recordLifecycleFields, recordOutputFields, buildRecordsDetailOutput } from "../src/service.js";
import { projectLeanToolResult } from "../src/tool-results.js";

const baseRecord = {
  id: "rec-a",
  title: "Alpha",
  kind: "page",
  type: "concept",
  path: "concepts/alpha.md",
  lifecycle: "active",
  revision: 1,
  hash: "a".repeat(64),
  updatedAt: "2026-12-03T08:00:00.000Z",
  recordedAt: "2026-12-01T08:00:00.000Z",
  aliases: [] as string[],
  tags: [] as string[],
};

describe("records summary lifecycle chain fields", () => {
  it("projects superseded_by, merged_into, and merged_from IDs from metadata", () => {
    expect(
      recordLifecycleFields({
        superseded_by: "rec-new",
        merged_into: "rec-survivor",
        merged_from: [{ id: "rec-source-1" }, { id: "rec-source-2" }],
      }),
    ).toEqual({
      supersededBy: "rec-new",
      mergedInto: "rec-survivor",
      mergedFrom: ["rec-source-1", "rec-source-2"],
    });
  });

  it("omits absent or malformed chain fields without touching other fields", () => {
    expect(recordLifecycleFields({ tags: ["x"] })).toEqual({});
    expect(recordLifecycleFields({ superseded_by: 42, merged_from: "bad" })).toEqual({});
    expect(
      recordLifecycleFields({ merged_from: [{ id: "ok" }, { title: "nope" }, null] }),
    ).toEqual({ mergedFrom: ["ok"] });
  });

  it("keeps the records contract valid with and without the new optional fields", () => {
    const output = {
      records: [
        baseRecord,
        {
          ...baseRecord,
          id: "rec-b",
          lifecycle: "superseded",
          supersededBy: "rec-a",
          mergedInto: "rec-a",
          mergedFrom: ["rec-c", "rec-d"],
        },
      ],
      total: 2,
      offset: 0,
      nextOffset: null,
      facets: { kinds: { page: 2 }, origins: {} },
      issues: [],
    };
    expect(Check(contract.operations.records.output, output)).toBe(true);
  });

  it("retains the new fields through lean tool-result projection", () => {
    const lean = projectLeanToolResult("records", {
      records: [
        {
          ...baseRecord,
          lifecycle: "superseded",
          supersededBy: "rec-new",
          mergedInto: "rec-survivor",
          mergedFrom: ["rec-source"],
        },
      ],
      total: 1,
      offset: 0,
      nextOffset: null,
      facets: { kinds: { page: 1 }, origins: {} },
      issues: [],
    } as never) as { records: Array<Record<string, unknown>> };

    expect(lean.records[0]).toMatchObject({
      id: "rec-a",
      recordedAt: baseRecord.recordedAt,
      supersededBy: "rec-new",
      mergedInto: "rec-survivor",
      mergedFrom: ["rec-source"],
    });
    // The lean projection is what a tool call returns, so it must satisfy the same contract.
    expect(
      Check(contract.operations.records.output, {
        records: lean.records,
        total: 1,
        offset: 0,
        nextOffset: null,
        facets: { kinds: { page: 1 }, origins: {} },
        issues: [],
      }),
    ).toBe(true);
  });

  it("keeps the records_detail contract valid with the new optional fields", () => {
    const output = {
      initialized: true,
      vaultId: "v1",
      records: [
        {
          ...baseRecord,
          primitive: "concept",
          body: "Alpha body",
          supersededBy: "rec-new",
          mergedInto: "rec-survivor",
          mergedFrom: ["rec-source"],
        },
      ],
      total: 1,
      offset: 0,
      nextOffset: null,
      facets: { kinds: { page: 1 }, origins: {}, primitives: { concept: 1 } },
      issues: [],
    };
    expect(Check(contract.operations.records_detail.output, output)).toBe(true);
  });

  it("keeps records whose metadata only has created_at valid in both record outputs", () => {
    const createdOnly = {
      id: "rec-created-only",
      title: "Created only",
      kind: "page" as const,
      type: "concept",
      path: "concepts/created-only.md",
      lifecycle: "active",
      revision: 1,
      hash: "b".repeat(64),
      metadata: { created_at: "2026-12-02T08:00:00.000Z" },
    };
    const noTimes = {
      id: "rec-no-times",
      title: "No times",
      kind: "claim" as const,
      type: "fact",
      path: "claims/no-times.md",
      lifecycle: "active",
      revision: 2,
      hash: "c".repeat(64),
      metadata: {},
    };
    const projects = [createdOnly, noTimes].map((record) => ({
      ...recordOutputFields(record),
      excerpt: "body excerpt",
    }));
    expect(projects[0]).toMatchObject({
      updatedAt: "2026-12-02T08:00:00.000Z",
      recordedAt: "2026-12-02T08:00:00.000Z",
    });
    expect(projects[1]).toMatchObject({ updatedAt: "", recordedAt: "" });

    const records = {
      records: projects,
      total: 2,
      offset: 0,
      nextOffset: null,
      facets: { kinds: { page: 1, claim: 1 }, origins: {} },
      issues: [],
    };
    expect(Check(contract.operations.records.output, records)).toBe(true);

    const detail = {
      initialized: true,
      vaultId: "v1",
      records: [createdOnly, noTimes].map((record) => ({
        ...recordOutputFields(record),
        primitive: "concept",
        body: "body",
      })),
      total: 2,
      offset: 0,
      nextOffset: null,
      facets: { kinds: { page: 1, claim: 1 }, origins: {}, primitives: { concept: 2 } },
      issues: [],
    };
    expect(Check(contract.operations.records_detail.output, detail)).toBe(true);
  });

  it("substitutes every required output field when a migrated record is malformed", () => {
    const malformed = {
      id: undefined,
      title: undefined,
      kind: "unknown",
      type: 42,
      path: undefined,
      lifecycle: undefined,
      revision: 1.5,
      hash: undefined,
      metadata: {
        aliases: ["ok", 7],
        tags: "not-a-list",
        claim_kind: 7,
        assertion_origin: false,
        occurred_at: 12,
        due_at: {},
        superseded_by: 5,
        merged_from: [{ id: "rec-ok" }, { id: 9 }],
      },
      body: undefined,
    };
    const projected = recordOutputFields(malformed);
    expect(projected).toMatchObject({
      id: "",
      title: "",
      kind: "page",
      type: "",
      path: "",
      lifecycle: "",
      revision: 0,
      hash: "",
      updatedAt: "",
      recordedAt: "",
      aliases: ["ok"],
      tags: [],
      mergedFrom: ["rec-ok"],
    });
    expect(projected).not.toHaveProperty("claimKind");
    expect(projected).not.toHaveProperty("assertionOrigin");
    expect(projected).not.toHaveProperty("occurredAt");
    expect(projected).not.toHaveProperty("dueAt");

    const records = {
      records: [{ ...projected, excerpt: "" }],
      total: 1,
      offset: 0,
      nextOffset: null,
      facets: { kinds: {}, origins: {} },
      issues: [],
    };
    expect(Check(contract.operations.records.output, records)).toBe(true);
    const detail = {
      initialized: true,
      vaultId: null,
      records: [{ ...projected, body: "" }],
      total: 1,
      offset: 0,
      nextOffset: null,
      facets: { kinds: {}, origins: {}, primitives: {} },
      issues: [],
    };
    expect(Check(contract.operations.records_detail.output, detail)).toBe(true);
  });

  it("keeps a pre-sliced detail page at a non-zero offset without re-slicing it", () => {
    const entries = Array.from({ length: 50 }, (_, index) => ({
      record: {
        id: `rec-${index}`,
        title: `Record ${index}`,
        kind: "page" as const,
        type: "concept",
        path: `concepts/${index}.md`,
        lifecycle: "active",
        revision: 1,
        hash: "d".repeat(64),
        metadata: {
          recorded_at: "2026-12-01T08:00:00.000Z",
          updated_at: "2026-12-03T08:00:00.000Z",
        },
        body: `body ${index}`,
      },
      primitive: "concept",
    }));
    const output = buildRecordsDetailOutput(entries, [], {
      vaultId: "v1",
      offset: 1150,
      limit: 50,
      total: 1200,
      preSliced: true,
      facets: { kinds: { page: 1200 }, origins: {}, primitives: { concept: 1200 } },
      issues: [],
    });
    // `preSliced` means `entries` is already the page; slicing again at offset 1150 would empty it.
    expect(output.records).toHaveLength(50);
    expect(output.records[0]!.id).toBe("rec-0");
    expect(output.offset).toBe(1150);
    expect(output.total).toBe(1200);
    expect(output.nextOffset).toBeNull();
    expect(Check(contract.operations.records_detail.output, output)).toBe(true);
  });
});
