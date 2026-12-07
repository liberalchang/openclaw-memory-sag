import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { ensureLibrarySchema } from "../src/library/schema.js";
import { LibraryStorage } from "../src/library/storage.js";
import { parseLibraryDocument } from "../src/library/parser.js";

function xlsxWithCellRef(ref: string): Buffer {
  return Buffer.from(
    zipSync({
      "xl/workbook.xml": strToU8(
        `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet><sheetData><row r="1"><c r="${ref}"><v>1</v></c></row></sheetData></worksheet>`,
      ),
    }),
  );
}

describe("xlsx cell reference bounds", () => {
  it("rejects alphabetic prefixes beyond the Excel grid without allocating", async () => {
    const started = Date.now();
    const res = await parseLibraryDocument(xlsxWithCellRef("ZZZZZZZZZZ1"), "evil.xlsx");
    expect(res.parseStatus).toBe("error");
    expect(res.issue ?? "").toMatch(/cell reference/);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("rejects columns past XFD and rows past 1048576", async () => {
    const col = await parseLibraryDocument(xlsxWithCellRef("XFE1"), "wide.xlsx");
    expect(col.parseStatus).toBe("error");
    const row = await parseLibraryDocument(xlsxWithCellRef("A1048577"), "tall.xlsx");
    expect(row.parseStatus).toBe("error");
  });

  it("still accepts a normal A1 reference", async () => {
    const res = await parseLibraryDocument(xlsxWithCellRef("B2"), "ok.xlsx");
    expect(res.parseStatus).toBe("ready");
  });
});

describe("library vocabulary ACL scoping", () => {
  let dir = "";
  let db: ReturnType<typeof openVerifiedDatabase>;
  let storage: LibraryStorage;

  const addFile = (fileId: string, stores: string[], agents: string[]): number => {
    db.prepare(
      `INSERT INTO library_files (
        file_id, origin, root_id, rel_path, abs_path, filename, media_type, format,
        size_bytes, mtime_ms, sha256, stores_json, agents_json, parse_status, updated_ms
      ) VALUES (?, 'upload', '', ?, ?, ?, 'text/markdown', 'text', 1, 1, ?, ?, ?, 'ready', 1)`,
    ).run(fileId, `${fileId}.md`, `/tmp/${fileId}.md`, `${fileId}.md`, fileId, JSON.stringify(stores), JSON.stringify(agents));
    const res = db
      .prepare(
        `INSERT INTO library_chunks (
          chunk_id, source_id, title, start_line, end_line, source_hash, updated_ms,
          ordinal, start_byte, end_byte
        ) VALUES (?, ?, ?, 0, 1, ?, 1, 0, 0, 1)`,
      )
      .run(`${fileId}::0`, fileId, fileId, fileId);
    const rowid = Number(res.lastInsertRowid);
    db.prepare(
      "INSERT INTO chunk_fts_library (rowid, title, aliases, heading, body) VALUES (?, ?, '', '', ?)",
    ).run(rowid, fileId, fileId === "f1" ? "secretword" : "restrictedterm");
    return rowid;
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sag-vocab-"));
    mkdirSync(path.join(dir, "library"), { recursive: true });
    db = openVerifiedDatabase(path.join(dir, "library.sqlite"));
    ensureLibrarySchema(db);
    storage = new LibraryStorage({
      db,
      stateDir: dir,
      libraryRoot: path.join(dir, "library"),
    });
    addFile("f1", [], []);
    addFile("f2", ["other"], []);
    const insTerm = db.prepare(
      "INSERT INTO library_file_terms (file_id, term, folded_term, df) VALUES (?, ?, ?, 1)",
    );
    insTerm.run("f1", "secretword", "secretword");
    insTerm.run("f2", "restrictedterm", "restrictedterm");
    db.prepare(
      "INSERT INTO library_retrieval_vocabulary (term, folded_term, df) VALUES (?, ?, 1)",
    ).run("secretword", "secretword");
    db.prepare(
      "INSERT INTO library_retrieval_vocabulary (term, folded_term, df) VALUES (?, ?, 1)",
    ).run("restrictedterm", "restrictedterm");
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns only terms from files visible to the caller", () => {
    const visible = storage.getVocabulary({
      folded: "restrictedterm",
      storeKey: "main",
      canReadLibrary: true,
    });
    expect(visible).toEqual([]);
    const allowed = storage.getVocabulary({
      folded: "secretword",
      storeKey: "main",
      canReadLibrary: true,
    });
    expect(allowed.map((row) => row.term)).toEqual(["secretword"]);
  });

  it("lets the restricting store see its own terms", () => {
    const own = storage.getVocabulary({
      folded: "restrictedterm",
      storeKey: "other",
      canReadLibrary: true,
    });
    expect(own.map((row) => row.term)).toEqual(["restrictedterm"]);
  });

  it("keeps the unscoped vocabulary for operator-wide reads", () => {
    const all = storage.getVocabulary({ folded: "restrictedterm", canReadLibrary: true });
    expect(all.map((row) => row.term)).toEqual(["restrictedterm"]);
  });
});
