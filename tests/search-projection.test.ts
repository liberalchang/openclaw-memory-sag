import { describe, expect, it } from "vitest";
import type { ContractOutput } from "../src/contract.js";
import { inspectPluginJsonValue } from "../src/feature-budget.js";
import { projectLeanToolResult } from "../src/tool-results.js";
import { collectUndefinedKeyPaths } from "./helpers/host-json-bound.js";

type SearchHit = ContractOutput<"search">["hits"][number];

function hit(extra: Partial<SearchHit> = {}): SearchHit {
  return {
    chunkId: "chunk-1",
    sourceKind: "vault",
    sourceId: "rec-1",
    title: "示例",
    heading: "## 标题",
    path: "memory/2026-12-06.md",
    startLine: 1,
    endLine: 3,
    text: "关联探索图谱的最小片段。",
    score: 0.42,
    ...extra,
  } as SearchHit;
}

function result(overrides: Partial<ContractOutput<"search">> = {}): ContractOutput<"search"> {
  return {
    hits: [hit()],
    mode: "fast",
    scope: "all",
    backend: "bm25-only",
    degraded: false,
    total: 1,
    offset: 0,
    nextOffset: null,
    ...overrides,
  } as ContractOutput<"search">;
}

describe("search lean projection stays bounded JSON", () => {
  it("omits optional hit fields instead of emitting undefined", () => {
    const projected = projectLeanToolResult("search", result());
    expect(collectUndefinedKeyPaths(projected)).toEqual([]);
    expect(inspectPluginJsonValue(projected).ok).toBe(true);
    expect(Object.keys(projected.hits[0])).not.toContain("sha256");
    expect(Object.keys(projected.hits[0])).not.toContain("page");
  });

  it("omits degradedReason when the result is not degraded", () => {
    const projected = projectLeanToolResult("search", result({ degraded: false }));
    expect(Object.keys(projected)).not.toContain("degradedReason");
    expect(inspectPluginJsonValue(projected).ok).toBe(true);
  });

  it("keeps optional fields when the source provides them", () => {
    const projected = projectLeanToolResult(
      "search",
      result({
        degraded: true,
        degradedReason: "rerank-timeout",
        hits: [hit({ sha256: "a".repeat(64), filename: "doc.pdf", page: 3, sheet: "S1" })],
      } as Partial<ContractOutput<"search">>),
    );
    expect(projected.degradedReason).toBe("rerank-timeout");
    expect(projected.hits[0]).toMatchObject({ filename: "doc.pdf", page: 3, sheet: "S1" });
    expect(collectUndefinedKeyPaths(projected)).toEqual([]);
    expect(inspectPluginJsonValue(projected).ok).toBe(true);
  });
});
