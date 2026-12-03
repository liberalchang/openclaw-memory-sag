import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseLibraryDocument } from "../src/library/parser.js";

function buildTextPdf(text: string): Buffer {
  const escaped = text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function buildScannedImageOnlyPdf(): Buffer {
  const stream = "q 100 0 0 100 50 600 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q";
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

describe("zero-LLM multi-format document parser", () => {
  it("extracts DOCX, XLSX, PPTX, EPUB text and flags corrupt ZIPs as error without throwing", async () => {
    const docx = Buffer.from(zipSync({
      "word/document.xml": strToU8(
        "<w:document><w:body><w:p><w:r><w:t>AGV 导航规范</w:t></w:r></w:p></w:body></w:document>",
      ),
    }));
    const res = await parseLibraryDocument(docx, "spec.docx");
    expect(res.parseStatus).toBe("ready");
    expect(res.normalizedText).toContain("AGV 导航规范");

    const xlsx = Buffer.from(zipSync({
      "xl/workbook.xml": strToU8(
        `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="参数表" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      "xl/sharedStrings.xml": strToU8(
        `<sst><si><t>设备编号</t></si><si><t>急停时间ms</t></si><si><t>AGV-01</t></si></sst>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>50</v></c></row></sheetData></worksheet>`,
      ),
    }));
    const xlsxRes = await parseLibraryDocument(xlsx, "params.xlsx");
    expect(xlsxRes.parseStatus).toBe("ready");
    expect(xlsxRes.normalizedText).toContain("参数表");
    expect(xlsxRes.normalizedText).toContain("AGV-01");
    expect(xlsxRes.normalizedText).toContain("50");

    const pptx = Buffer.from(zipSync({
      "ppt/presentation.xml": strToU8(
        `<p:presentation xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      ),
      "ppt/_rels/presentation.xml.rels": strToU8(
        `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`,
      ),
      "ppt/slides/slide1.xml": strToU8(
        `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>激光雷达标定流程</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      ),
      "ppt/notesSlides/notesSlide1.xml": strToU8(
        `<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>演讲备注：注意外参初值</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
      ),
    }));
    const pptxRes = await parseLibraryDocument(pptx, "deck.pptx");
    expect(pptxRes.parseStatus).toBe("ready");
    expect(pptxRes.normalizedText).toContain("激光雷达标定流程");
    expect(pptxRes.normalizedText).toContain("注意外参初值");

    const epub = Buffer.from(zipSync({
      "META-INF/container.xml": strToU8(
        `<container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      ),
      "OEBPS/content.opf": strToU8(
        `<package><manifest><item id="ch1" href="chap1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>`,
      ),
      "OEBPS/chap1.xhtml": strToU8(
        `<html><body><h1>第一章</h1><p>调度系统架构说明</p></body></html>`,
      ),
    }));
    const epubRes = await parseLibraryDocument(epub, "book.epub");
    expect(epubRes.parseStatus).toBe("ready");
    expect(epubRes.normalizedText).toContain("第一章");
    expect(epubRes.normalizedText).toContain("调度系统架构说明");

    // Large OOXML with >1,500 standard entities, numeric refs (&#8212;, &#10;), and EPUB &nbsp;
    const manyAmps = "&amp; ".repeat(1505);
    const entityDocx = Buffer.from(zipSync({
      "word/document.xml": strToU8(
        `<w:document><w:body><w:p><w:r><w:t>${manyAmps}A&#8212;B&#10;C</w:t></w:r></w:p></w:body></w:document>`,
      ),
    }));
    const entityDocxRes = await parseLibraryDocument(entityDocx, "entities.docx");
    expect(entityDocxRes.parseStatus).toBe("ready");
    expect(entityDocxRes.normalizedText).toContain("& A—B\nC");
    expect(entityDocxRes.normalizedText).not.toContain("&amp;");
    expect(entityDocxRes.normalizedText).not.toContain("&#8212;");

    const entityEpub = Buffer.from(zipSync({
      "OEBPS/chap1.xhtml": strToU8(
        `<html><body><p>Alpha&nbsp;Beta&#8212;Gamma</p></body></html>`,
      ),
    }));
    const entityEpubRes = await parseLibraryDocument(entityEpub, "entities.epub");
    expect(entityEpubRes.parseStatus).toBe("ready");
    expect(entityEpubRes.normalizedText).toContain("Alpha Beta—Gamma");
    expect(entityEpubRes.normalizedText).not.toContain("&nbsp;");

    // DOCTYPE entity expansion bomb must still be blocked cleanly as error without throwing
    const bombDocx = Buffer.from(zipSync({
      "word/document.xml": strToU8(
        `<!DOCTYPE doc [<!ENTITY boom "aaaaaaaaaa">]><w:document><w:body><w:p><w:r><w:t>${"&boom;".repeat(1200)}</w:t></w:r></w:p></w:body></w:document>`,
      ),
    }));
    const bombRes = await parseLibraryDocument(bombDocx, "bomb.docx");
    expect(bombRes.parseStatus).toBe("error");
    expect(bombRes.issue).toMatch(/expansion|limit/i);

    // Review Focus #5: corrupt Office ZIP must not throw
    const bad = await parseLibraryDocument(Buffer.from("not-a-zip"), "broken.xlsx");
    expect(bad.parseStatus).toBe("error");
    expect(bad.issue).toBeTruthy();
  });

  it("extracts text PDFs and marks image-only PDFs without text stream as needs_ocr", async () => {
    const textPdf = buildTextPdf("AGV Navigation Specification and Emergency Stop 50ms");
    const readyPdf = await parseLibraryDocument(textPdf, "spec.pdf");
    expect(readyPdf.parseStatus).toBe("ready");
    expect(readyPdf.pageCount).toBe(1);
    expect(readyPdf.normalizedText).toContain("AGV Navigation Specification");

    // Strict verification: valid image-only PDF with zero text must be classified as needs_ocr
    const scannedImagePdf = buildScannedImageOnlyPdf();
    const scannedRes = await parseLibraryDocument(scannedImagePdf, "scan-image-only.pdf");
    expect(scannedRes.parseStatus).toBe("needs_ocr");
    expect(scannedRes.pageCount).toBe(1);
    expect(scannedRes.normalizedText.trim()).toBe("");

    // Malformed minimal PDF skeleton must never throw
    const minimalPdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\nxref\n0 4\n0000000000 65535 f \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n0\n%%EOF");
    const res = await parseLibraryDocument(minimalPdf, "scanned.pdf");
    expect(["needs_ocr", "error"]).toContain(res.parseStatus);
    if (res.parseStatus === "needs_ocr") expect(res.normalizedText.trim()).toBe("");
  });

  it("detects BOM, header charset, fallback encodings, binary files, and enforces maxParsedTextBytes", async () => {
    // UTF-16LE BOM
    const utf16Content = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("AGV 配置文件\nline2", "utf16le"),
    ]);
    const u16 = await parseLibraryDocument(utf16Content, "config.txt");
    expect(u16.parseStatus).toBe("ready");
    expect(u16.encoding).toBe("utf-16le");
    expect(u16.normalizedText).toContain("AGV 配置文件");

    // Header charset declaration (windows-1252 / iso-8859-1)
    const htmlIso = Buffer.from(`<meta charset="iso-8859-1"><p>Café</p>`, "latin1");
    const htmlRes = await parseLibraryDocument(htmlIso, "page.html");
    expect(htmlRes.parseStatus).toBe("ready");
    expect(htmlRes.normalizedText).toContain("Café");

    // Reject unsupported binary formats cleanly without throwing
    const pngRes = await parseLibraryDocument(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "map.png");
    expect(pngRes.parseStatus).toBe("error");
    expect(pngRes.issue).toBeTruthy();

    // Enforce maxParsedTextBytes
    const oversized = await parseLibraryDocument(Buffer.from("A".repeat(256), "utf8"), "big.txt", {
      maxParsedTextBytes: 128,
    });
    expect(oversized.parseStatus).toBe("error");
    expect(oversized.issue).toMatch(/maxParsedTextBytes|exceeds|limit/i);
  });
});
