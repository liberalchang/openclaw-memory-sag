import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configureRegexMatch,
  matchLinesInAuthorizedFiles,
  RegexMatchDisabledError,
  RegexMatchPatternError,
  RegexMatchTimeoutError,
  type ReadableTarget,
  type RegexLineTester,
} from "../src/retrieval/match.js";

let dir = "";
let file = "";
const target = (): ReadableTarget => ({
  id: "doc-1",
  sourceKind: "vault",
  path: file,
  relPath: "doc.md",
  title: "Doc",
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "sag-regex-"));
  file = path.join(dir, "doc.md");
  await writeFile(file, ["alpha beta", "gamma alpha", "literal a+b here"].join("\n"), "utf8");
});

afterEach(async () => {
  configureRegexMatch({ enabled: false });
  await rm(dir, { recursive: true, force: true });
});

describe("regex match policy", () => {
  it("keeps literal match working without any regex configuration", async () => {
    const hits = await matchLinesInAuthorizedFiles([target()], "a+b", { regex: false });
    expect(hits.map((hit) => hit.lineNumber)).toEqual([3]);
  });

  it("rejects regex mode while the policy leaves it disabled", async () => {
    await expect(
      matchLinesInAuthorizedFiles([target()], "alp.*", { regex: true }),
    ).rejects.toBeInstanceOf(RegexMatchDisabledError);
  });

  it("runs enabled regex through the injected tester and reports hits", async () => {
    const calls: Array<{ source: string; flags: string; lines: readonly string[] }> = [];
    const tester: RegexLineTester = async (source, flags, lines) => {
      calls.push({ source, flags, lines });
      return [1];
    };
    configureRegexMatch({ enabled: true, tester });
    const hits = await matchLinesInAuthorizedFiles([target()], "gamma\\s+alpha", {
      regex: true,
    });
    expect(hits.map((hit) => hit.lineNumber)).toEqual([2]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.lines.length).toBe(3);
  });

  it("rejects oversized regex patterns", async () => {
    configureRegexMatch({ enabled: true, maxPatternLength: 4 });
    await expect(
      matchLinesInAuthorizedFiles([target()], "a{1000000}", { regex: true }),
    ).rejects.toBeInstanceOf(RegexMatchPatternError);
  });

  it("propagates a timeout instead of returning partial silence", async () => {
    const tester: RegexLineTester = async () => {
      throw new RegexMatchTimeoutError(500);
    };
    configureRegexMatch({ enabled: true, tester });
    await expect(
      matchLinesInAuthorizedFiles([target()], "(a+)+$", { regex: true }),
    ).rejects.toBeInstanceOf(RegexMatchTimeoutError);
  });

  it("clamps long lines before handing them to the tester", async () => {
    await writeFile(file, "x".repeat(100), "utf8");
    let received = -1;
    const tester: RegexLineTester = async (_source, _flags, lines) => {
      received = lines[0]!.length;
      return [];
    };
    configureRegexMatch({ enabled: true, maxLineLength: 32, tester });
    await matchLinesInAuthorizedFiles([target()], "x+", { regex: true });
    expect(received).toBe(32);
  });
});
