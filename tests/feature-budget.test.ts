import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contract } from "../src/contract.js";
import {
  FEATURE_BUDGET,
  HOST_JSON_LIMITS,
  SAFE_OUTPUT_BUDGET,
  admitRowsWithinBudget,
  inspectPluginJsonValue,
  isPluginJsonValue,
  truncateExcerpt,
  truncateTitle,
} from "../src/feature-budget.js";

type LimitSchema = { properties?: { limit?: { maximum?: number } } };

function limitMaximum(op: keyof typeof contract.operations): number | undefined {
  const input = contract.operations[op].input as unknown as LimitSchema;
  return input.properties?.limit?.maximum;
}

function fits(value: unknown, maxNodes: number, maxBytes: number): boolean {
  return inspectPluginJsonValue(value, {
    maxNodes,
    maxSerializedBytes: maxBytes,
  }).ok;
}

describe("FEATURE_BUDGET constants and contract limits", () => {
  it("pins the shared constants to the planned budget", () => {
    expect(FEATURE_BUDGET.maxVisualRows).toBe(200);
    expect(FEATURE_BUDGET.maxExploreNodes).toBe(200);
    expect(FEATURE_BUDGET.maxExploreEdges).toBe(300);
    expect(FEATURE_BUDGET.titleMaxChars).toBe(120);
    expect(FEATURE_BUDGET.excerptMaxChars).toBe(240);
    expect(FEATURE_BUDGET.maxTimelineLimit).toBe(100);
    expect(HOST_JSON_LIMITS.maxNodes).toBe(4096);
    expect(HOST_JSON_LIMITS.maxSerializedBytes).toBe(262_144);
    expect(SAFE_OUTPUT_BUDGET.maxJsonNodes).toBe(3800);
    expect(SAFE_OUTPUT_BUDGET.maxSerializedBytes).toBe(220 * 1024);
    expect(SAFE_OUTPUT_BUDGET.chronicleMaxBytes).toBe(24 * 1024);
  });

  it("keeps the four list operations at the visual-row maximum", () => {
    for (const op of ["records", "records_detail", "recent", "library_list"] as const) {
      expect(limitMaximum(op)).toBe(FEATURE_BUDGET.maxVisualRows);
    }
  });

  it("keeps timeline at its own limit below the visual-row maximum", () => {
    const maximum = limitMaximum("timeline");
    expect(maximum).toBe(FEATURE_BUDGET.maxTimelineLimit);
    expect(maximum).toBeLessThanOrEqual(FEATURE_BUDGET.maxVisualRows);
  });
});

describe("truncateTitle and truncateExcerpt", () => {
  it("truncates ASCII and Chinese text to the shared title budget", () => {
    expect(truncateTitle("a".repeat(200))).toBe("a".repeat(120));
    expect(truncateTitle("中".repeat(130))).toBe("中".repeat(120));
    expect(truncateTitle("short")).toBe("short");
  });

  it("never splits a UTF-16 surrogate pair at the title boundary", () => {
    const mixed = "a".repeat(119) + "😀";
    const truncated = truncateTitle(mixed);
    expect(truncated).toBe("a".repeat(119));
    const lastCode = truncated.charCodeAt(truncated.length - 1);
    expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);

    const emoji = "😀".repeat(61); // 122 code units
    const emojiTruncated = truncateTitle(emoji);
    expect(emojiTruncated).toBe("😀".repeat(60));
    expect(emojiTruncated.length).toBe(120);
  });

  it("trims and truncates excerpts to the shared preview budget", () => {
    expect(truncateExcerpt("  " + "x".repeat(300) + "  ")).toBe("x".repeat(240));
    expect(truncateExcerpt("  short body  ")).toBe("short body");
    expect(truncateExcerpt("中".repeat(300)).length).toBe(240);
  });
});

describe("admitRowsWithinBudget", () => {
  const rowBuilder = (admitted: Array<{ id: string }>) => ({
    items: admitted,
    total: admitted.length,
  });

  it("admits the whole page when it already fits", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const result = admitRowsWithinBudget(rows, rowBuilder, {
      maxNodes: 1000,
      maxBytes: 100_000,
    });
    expect(result.cappedByBudget).toBe(false);
    expect(result.admitted).toHaveLength(3);
    expect(result.payload.items).toHaveLength(3);
  });

  it("binary-searches the largest prefix that fits the node budget", () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({
      id: `row-${index}`,
      tags: Array.from({ length: 10 }, () => "tag"),
    }));
    const maxNodes = 100;
    const result = admitRowsWithinBudget(
      rows,
      (admitted) => ({ items: admitted, total: rows.length }),
      { maxNodes, maxBytes: 1_000_000 },
    );

    expect(result.cappedByBudget).toBe(true);
    // 2 container nodes + 13 nodes per row (object, id, tags array, 10 tags).
    expect(result.admitted).toHaveLength(7);
    expect(result.admitted).toEqual(rows.slice(0, 7));
    expect(fits(result.payload, maxNodes, 1_000_000)).toBe(true);
    expect(
      fits({ items: rows.slice(0, 8), total: rows.length }, maxNodes, 1_000_000),
    ).toBe(false);
  });

  it("binary-searches the largest prefix that fits the byte budget", () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({
      id: `row-${index}`,
      text: "x".repeat(100),
    }));
    const maxBytes = 500;
    const maxNodes = 100_000;
    const result = admitRowsWithinBudget(
      rows,
      (admitted) => ({ items: admitted, total: rows.length }),
      { maxNodes, maxBytes },
    );

    expect(result.cappedByBudget).toBe(true);
    expect(result.admitted.length).toBeGreaterThan(0);
    expect(result.admitted.length).toBeLessThan(rows.length);
    expect(result.admitted).toEqual(rows.slice(0, result.admitted.length));

    const inspection = inspectPluginJsonValue(result.payload, {
      maxNodes,
      maxSerializedBytes: maxBytes,
    });
    expect(inspection.ok).toBe(true);
    expect(inspection.serializedBytes).toBeLessThanOrEqual(maxBytes);
    expect(
      fits({ items: rows.slice(0, result.admitted.length + 1), total: rows.length }, maxNodes, maxBytes),
    ).toBe(false);
  });

  it("rejects a single row that cannot fit and admits an empty page unchanged", () => {
    expect(() =>
      admitRowsWithinBudget(
        [{ id: "too-big", text: "x".repeat(200) }],
        (admitted) => ({ items: admitted }),
        { maxNodes: 1000, maxBytes: 50 },
      ),
    ).toThrow();

    const empty = admitRowsWithinBudget([], rowBuilder, { maxNodes: 10, maxBytes: 10 });
    expect(empty).toEqual({
      admitted: [],
      payload: { items: [], total: 0 },
      cappedByBudget: false,
    });
  });
});

describe("inspectPluginJsonValue host-limit parity", () => {
  it("counts nodes and rejects over-budget values", () => {
    const inspection = inspectPluginJsonValue({ a: 1, b: [true, null] });
    expect(inspection.ok).toBe(true);
    expect(inspection.nodes).toBe(5);

    expect(isPluginJsonValue({ a: 1 }, { maxNodes: 1 })).toBe(false);
    expect(inspectPluginJsonValue({ a: 1 }, { maxNodes: 1 }).reason).toContain("maxNodes");

    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(inspectPluginJsonValue(cyclic).reason).toContain("cycle");
    expect(isPluginJsonValue({ n: Number.NaN })).toBe(false);
  });
});

describe("FEATURE_BUDGET source references", () => {
  const rootDir = path.resolve(import.meta.dirname, "..");
  const read = (relative: string) => readFileSync(path.join(rootDir, relative), "utf8");

  it("is referenced by every server surface", () => {
    for (const file of [
      "src/contract.ts",
      "src/service.ts",
      "src/chronicle/chronicle.ts",
    ]) {
      expect(read(file)).toContain("FEATURE_BUDGET");
    }
  });

  it("is referenced by the explore and Control UI view modules", () => {
    const hasReference = (directory: string): boolean =>
      readdirSync(path.join(rootDir, directory))
        .filter((entry) => entry.endsWith(".ts"))
        .some((entry) => read(`${directory}/${entry}`).includes("FEATURE_BUDGET"));

    expect(hasReference("src/explore")).toBe(true);
    expect(hasReference("src/control-ui/views")).toBe(true);
  });
});
