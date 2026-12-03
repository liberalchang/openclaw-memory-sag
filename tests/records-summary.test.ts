import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { contract } from "../src/contract.js";
import { recordLifecycleFields } from "../src/service.js";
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
      supersededBy: "rec-new",
      mergedInto: "rec-survivor",
      mergedFrom: ["rec-source"],
    });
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
});
