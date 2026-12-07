import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseLibraryDocument } from "../src/library/parser.js";

function xlsxWithSheet(sheetRowsXml: string, sheetName = "S"): Buffer {
  return Buffer.from(
    zipSync({
      "xl/workbook.xml": strToU8(
        `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet><sheetData>${sheetRowsXml}</sheetData></worksheet>`,
      ),
    }),
  );
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** Every table line of a pipe table carries exactly `columns` cells (`columns + 1` pipes). */
function expectTableWidth(lines: readonly string[], columns: number): void {
  for (const line of lines) {
    expect(line.startsWith("| ")).toBe(true);
    expect(line.endsWith(" |")).toBe(true);
    expect(countOccurrences(line, "|")).toBe(columns + 1);
  }
}

describe("sparse XLSX row rendering (MCP05)", () => {
  it("bounds a sheet whose only cell is XFD1 and reports the truncated column count", async () => {
    const started = Date.now();
    const res = await parseLibraryDocument(
      xlsxWithSheet(`<row r="1"><c r="XFD1"><v>1</v></c></row>`),
      "xfd.xlsx",
    );
    expect(res.parseStatus).toBe("ready");
    expect(Date.now() - started).toBeLessThan(2000);
    // The 16,384-column extent is capped at the 256-column render limit; the
    // lone value sits outside that window, so the table itself stays empty.
    expect(countOccurrences(res.normalizedText, "---")).toBeLessThanOrEqual(256);
    expect(res.normalizedText).toContain("…truncated 16128 columns");
    expect(res.normalizedText).toContain("…1 row(s) contain data beyond column 256");
    expect(res.normalizedText.indexOf("…truncated")).toBeLessThan(
      res.normalizedText.indexOf("row(s) contain data beyond"),
    );
    expect(res.normalizedText.length).toBeLessThan(20_000);
  });

  it("pads sparse gaps only up to each row's real width, not the Excel grid", async () => {
    const res = await parseLibraryDocument(
      xlsxWithSheet(
        `<row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c><c r="CV1"><v>far</v></c></row>` +
          `<row r="2"><c r="A2"><v>7</v></c></row>`,
      ),
      "sparse.xlsx",
    );
    expect(res.parseStatus).toBe("ready");
    const lines = res.normalizedText.split("\n");
    expect(lines[0]).toBe("## Sheet: S");
    const tableLines = lines.slice(1);
    expect(tableLines).toHaveLength(3);
    // CV is column 100: the hole between A and CV is padded for alignment,
    // and no wider grid is materialized.
    expectTableWidth(tableLines, 100);
    expect(tableLines[0]!.startsWith("| name |  | ")).toBe(true);
    expect(tableLines[0]!.endsWith(" | far |")).toBe(true);
    expect(tableLines[2]!.startsWith("| 7 |")).toBe(true);
    expect(res.normalizedText).not.toContain("truncated");
  });

  it("truncates sparse rows wider than the render column cap", async () => {
    const res = await parseLibraryDocument(
      xlsxWithSheet(`<row r="1"><c r="A1"><v>1</v></c><c r="KN1"><v>2</v></c></row>`),
      "wide.xlsx",
    );
    expect(res.parseStatus).toBe("ready");
    const lines = res.normalizedText.split("\n");
    expect(lines[0]).toBe("## Sheet: S");
    const tableLines = lines.slice(1, 3);
    expect(tableLines).toHaveLength(2);
    expectTableWidth(tableLines, 256);
    expect(countOccurrences(tableLines[1]!, "---")).toBe(256);
    // KN is column 300, so 44 columns are dropped from the rendered width.
    expect(lines[3]).toBe("…truncated 44 columns");
    // This row also has content inside the window, so it is not counted as a
    // fully-beyond-window row.
    expect(res.normalizedText).not.toContain("row(s) contain data beyond");
  });

  it("reports a row whose only content sits beyond the render column cap", async () => {
    const res = await parseLibraryDocument(
      xlsxWithSheet(
        `<row r="1"><c r="A1"><v>keep</v></c></row>` +
          `<row r="2"><c r="KN2"><v>hidden</v></c></row>`,
      ),
      "beyond.xlsx",
    );
    expect(res.parseStatus).toBe("ready");
    // The in-window row still renders; the beyond-window row contributes no
    // cells, only the notice.
    expect(res.normalizedText).toBe(
      "## Sheet: S\n| keep |\n| --- |\n…truncated 44 columns\n" +
        "…1 row(s) contain data beyond column 256",
    );
    expect(countOccurrences(res.normalizedText, "row(s) contain data beyond")).toBe(1);
    expect(res.normalizedText).not.toContain("hidden");
  });

  it("counts every row whose content is entirely beyond the render column cap", async () => {
    const res = await parseLibraryDocument(
      xlsxWithSheet(
        `<row r="1"><c r="A1"><v>1</v></c></row>` +
          `<row r="2"><c r="KN2"><v>x</v></c></row>` +
          `<row r="3"><c r="KN3"><v>y</v></c></row>`,
      ),
      "beyond-many.xlsx",
    );
    expect(res.parseStatus).toBe("ready");
    expect(res.normalizedText).toContain("…2 row(s) contain data beyond column 256");
  });

  it("keeps ordinary tables byte-identical to the previous renderer", async () => {
    const res = await parseLibraryDocument(
      xlsxWithSheet(
        `<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1"><v>3</v></c></row>` +
          `<row r="2"><c r="A2"><v>4</v></c><c r="B2"><v>5</v></c><c r="C2"><v>6</v></c></row>` +
          `<row r="3"><c r="A3"><v>7</v></c><c r="B3"><v>8</v></c><c r="C3"><v>9</v></c></row>`,
      ),
      "grid.xlsx",
    );
    expect(res.parseStatus).toBe("ready");
    expect(res.normalizedText).toBe(
      "## Sheet: S\n| 1 | 2 | 3 |\n| --- | --- | --- |\n| 4 | 5 | 6 |\n| 7 | 8 | 9 |",
    );
    expect(res.normalizedText).not.toContain("row(s) contain data beyond");
  });

  it("rejects a render whose padded cell count exceeds the budget", async () => {
    // 2,000 rows ending at column 256 would pad to 512,256 rendered cells,
    // well past the 200,000-cell render budget, while source cells stay small.
    const rowsXml = Array.from(
      { length: 2000 },
      (_, i) => `<row r="${i + 1}"><c r="IV${i + 1}"><v>${i}</v></c></row>`,
    ).join("");
    const res = await parseLibraryDocument(xlsxWithSheet(rowsXml), "budget.xlsx");
    expect(res.parseStatus).toBe("error");
    expect(res.issue ?? "").toMatch(/maximum render cell count/);
  });

  it("rejects a render whose character count exceeds the budget", async () => {
    const longText = "a".repeat(9_000_000);
    const res = await parseLibraryDocument(
      xlsxWithSheet(`<row r="1"><c r="A1" t="inlineStr"><is><t>${longText}</t></is></c></row>`),
      "chars.xlsx",
    );
    expect(res.parseStatus).toBe("error");
    expect(res.issue ?? "").toMatch(/maximum render character count/);
  });
});
