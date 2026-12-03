import { describe, expect, it } from "vitest";
import { porterStem } from "../src/text/porter.js";
import {
  buildExploreSummary,
  clearTokenizerCache,
  extractCaseFoldTerms,
  tokenizeForIndex,
  tokenizeQueryLiterals,
} from "../src/text/tokenizer.js";
import {
  buildStructuredChunks,
  stripIndexNoiseKeepingAlt,
} from "../src/text/chunker.js";

describe("CJK+Porter tokenizer and structure-aware chunker", () => {
  it("segments Chinese phrases, stems English inflections, and neutralizes FTS5 syntax chars", async () => {
    const indexed = await tokenizeForIndex("无人叉车正在部署 deploying AGV-01 调度策略");
    expect(indexed).toContain("叉车");
    expect(indexed).toContain("deploy");
    expect(indexed).toContain("deploying");

    // Review Focus #1: special chars & inflection parity
    const qTokens = await tokenizeQueryLiterals('部署 deployed "AGV-01": (a*b)');
    expect(qTokens).toContain("部署");
    expect(qTokens).toContain("deploy");
    expect(qTokens.some((t) => /[":()*]/.test(t))).toBe(false);
  });

  it("stems English inflections consistently while keeping vowel+y roots intact", () => {
    expect(porterStem("deploy")).toBe("deploy");
    expect(porterStem("deployed")).toBe("deploy");
    expect(porterStem("deploying")).toBe("deploy");
    expect(porterStem("studies")).toBe("studi");
    expect(porterStem("studying")).toBe("studi");
    expect(porterStem("running")).toBe("run");
    expect(porterStem("connected")).toBe("connect");
    expect(porterStem("agv")).toBe("agv");
  });

  it("supports stopword toggle, diacritic preservation, case-fold extraction, cache bypass >8KiB, and Explore summary", async () => {
    clearTokenizerCache();

    const withStops = await tokenizeQueryLiterals("the deploying of Café", false);
    expect(withStops).toContain("the");
    expect(withStops).toContain("deploy");
    expect(withStops).toContain("café");

    const withoutStops = await tokenizeQueryLiterals("the deploying of Café", true);
    expect(withoutStops).not.toContain("the");
    expect(withoutStops).not.toContain("of");
    expect(withoutStops).toContain("deploy");
    expect(withoutStops).toContain("café");

    const terms = await extractCaseFoldTerms("Deploying Café 部署 deploying");
    expect(terms).toContain("deploying");
    expect(terms).toContain("deploy");
    expect(terms).toContain("café");
    expect(terms).toContain("部署");
    expect(new Set(terms).size).toBe(terms.length);

    // Bypass cache for > 8192-byte strings and keep working after clearTokenizerCache
    const huge = "激光雷达导航系统 ".repeat(600);
    expect(Buffer.byteLength(huge, "utf8")).toBeGreaterThan(8192);
    const hugeTokens = await tokenizeForIndex(huge);
    expect(hugeTokens).toContain("激光雷达");
    clearTokenizerCache();

    const summary = await buildExploreSummary("激光雷达 导航", [
      {
        heading: "安全阈值",
        text: [
          "import { foo } from './bar.js';",
          "Copyright (c) 2026 Example Corp. All rights reserved.",
          "激光雷达 检测 障碍物，安全阈值 50ms，激光雷达 周期 20Hz。",
        ].join("\n"),
      },
    ]);
    expect(summary.length).toBeGreaterThan(0);
    expect(summary.length).toBeLessThanOrEqual(64);
    const termMap = new Map(summary.map((item) => [item.term, item.weight]));
    expect(termMap.has("激光雷达")).toBe(true);
    expect(termMap.has("安全阈值") || termMap.has("阈值")).toBe(true);
    expect(termMap.has("import")).toBe(false);
    expect(termMap.has("copyright")).toBe(false);
    // Title term (base 1 + 1.5 = 2.5) gets higher boost than body-only term
    expect(termMap.get("激光雷达")!).toBeGreaterThan(termMap.get("障碍物")!);
  });

  it("preserves heading stacks, table headers, math blocks, image alt text, and exact spans", () => {
    const md = [
      "---",
      "title: secret-frontmatter",
      "---",
      "# 总览",
      "![叉车架构图](data:image/png;base64,AAAA)",
      "| 编号 | 状态 |",
      "| --- | --- |",
      ...Array.from({ length: 20 }, (_, i) => `| AGV-${i} | 运行正常运行正常运行正常运行正常 |`),
      "## 公式",
      "$$E = mc^2 + \\sum_{i=1}^n x_i$$",
    ].join("\n");
    const chunks = buildStructuredChunks(md, { ext: ".md", chunkChars: 420, overlapChars: 80 });
    expect(chunks.some((c) => c.text.includes("secret-frontmatter"))).toBe(false);
    expect(chunks.some((c) => c.text.includes("叉车架构图") && !c.text.includes("AAAA"))).toBe(true);
    expect(chunks.filter((c) => c.text.includes("| AGV-")).every((c) => c.text.includes("| 编号 | 状态 |"))).toBe(true);
    expect(chunks.some((c) => c.heading === "总览 / 公式" && c.text.includes("$$E = mc^2"))).toBe(true);
    expect(chunks[0]!.span.startLine).toBeGreaterThanOrEqual(4);
    expect(chunks[0]!.span.startByte).toBeGreaterThan(0);
  });

  it("strips SVG, data URIs, and image URLs while retaining alt text and tracking spans across 4KiB checkpoints", () => {
    const cleaned = stripIndexNoiseKeepingAlt(
      `<svg viewBox="0 0 10 10"><path d="M0 0"/></svg><img src="data:image/png;base64,BBBB" alt="传感器布局"> https://cdn.example.com/pic.png`,
      ".html",
    );
    expect(cleaned).toContain("传感器布局");
    expect(cleaned).not.toContain("BBBB");
    expect(cleaned).not.toContain("<svg");
    expect(cleaned).not.toContain("cdn.example.com/pic.png");

    // Verify spans stay accurate past multiple 4096-byte checkpoints and preserve PDF page/XLSX sheet metadata
    const longParagraphs = Array.from(
      { length: 70 },
      (_, i) => `第 ${i + 1} 段：无人叉车 AGV 导航控制器执行周期校准与障碍物检测任务。`,
    ).join("\n");
    const longBuf = Buffer.from(longParagraphs, "utf8");
    expect(longBuf.byteLength).toBeGreaterThan(5000);
    const longChunks = buildStructuredChunks(longParagraphs, { ext: ".txt", chunkChars: 512, overlapChars: 80 });
    expect(longChunks.length).toBeGreaterThan(4);
    for (let i = 0; i < longChunks.length; i++) {
      const c = longChunks[i]!;
      expect(c.ordinal).toBe(i);
      expect(longBuf.subarray(c.span.startByte, c.span.endByte).toString("utf8")).toBe(c.text);
      if (i > 0) {
        expect(c.span.startByte).toBeGreaterThan(longChunks[i - 1]!.span.startByte);
      }
    }

    const pdfChunks = buildStructuredChunks("[Page 1]\n第一页正文\n\n[Page 2]\n第二页正文", { ext: ".pdf" });
    expect(pdfChunks.some((c) => c.span.page === 1 && c.text.includes("第一页正文"))).toBe(true);
    expect(pdfChunks.some((c) => c.span.page === 2 && c.text.includes("第二页正文"))).toBe(true);

    // Non-Markdown files starting with `---` must preserve their leading lines
    const multiDocYaml = ["---", "service: nav-core", "---", "---", "service: fleet-ctrl"].join("\n");
    const yamlChunks = buildStructuredChunks(multiDocYaml, { ext: ".yaml" });
    expect(yamlChunks.some((c) => c.text.includes("nav-core"))).toBe(true);
    expect(yamlChunks[0]!.span.startLine).toBe(1);

    const dashedTxt = ["---", "header-line-preserved", "---", "body"].join("\n");
    const txtChunks = buildStructuredChunks(dashedTxt, { ext: ".txt" });
    expect(txtChunks.some((c) => c.text.includes("header-line-preserved"))).toBe(true);
    expect(txtChunks[0]!.span.startLine).toBe(1);
  });
});
