import { describe, expect, it } from "vitest";
import { projectLeanToolResult, stripUndefined } from "../src/tool-results.js";

function undefinedPaths(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => undefinedPaths(item, `${path}[${index}]`));
  }
  if (value && typeof value === "object") {
    const found: string[] = [];
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) {
        found.push(`${path}.${key}`);
      } else {
        found.push(...undefinedPaths(item, `${path}.${key}`));
      }
    }
    return found;
  }
  return [];
}

describe("undefined-stripping projection boundary", () => {
  it("removes nested undefined values but keeps falsy values", () => {
    const result = stripUndefined({
      keep: 0,
      empty: "",
      off: false,
      nil: null,
      drop: undefined,
      nested: { drop: undefined, keep: "x" },
      list: [{ drop: undefined, id: "a" }],
    });
    expect(undefinedPaths(result)).toEqual([]);
    expect(result).toEqual({
      keep: 0,
      empty: "",
      off: false,
      nil: null,
      nested: { keep: "x" },
      list: [{ id: "a" }],
    });
  });

  it("produces a host-valid remember payload when optional receipt fields are unset", () => {
    const full = {
      requestId: "req-1",
      state: "published",
      id: "record-1",
      path: "claims/record-1.md",
      revision: 1,
      hash: "h".repeat(64),
      at: "2026-12-07T00:00:00.000Z",
      message: "Remembered 1 claim.",
      recordIds: ["record-1"],
      rememberItems: [
        { key: "k1", id: "record-1", subject: "none", subjectId: undefined },
      ],
      ontologyFingerprint: undefined,
      git: { state: "committed", pending: 0, message: "Clean" },
      receipt: {
        requestId: "req-1",
        state: "published",
        id: "record-1",
        path: "claims/record-1.md",
        revision: 1,
        hash: "h".repeat(64),
        at: "2026-12-07T00:00:00.000Z",
        message: "Remembered 1 claim.",
        operation: "remember",
        items: ["record-1"],
        ontologyFingerprint: undefined,
        targetId: undefined,
        replacementId: undefined,
        reason: undefined,
        impact: undefined,
        indexed: undefined,
        budget: undefined,
      },
    } as never;
    const projected = projectLeanToolResult("remember", full);
    expect(undefinedPaths(projected)).toEqual([]);
    expect(JSON.stringify(projected)).toContain("Remembered 1 claim.");
  });
});
