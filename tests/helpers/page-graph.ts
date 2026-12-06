import type { DatabaseSync } from "node:sqlite";
import { ensureStateSchema } from "../../src/storage/state-schema.js";
import type { LoadedRecord } from "../../src/vault/model.js";

const HASH = "a".repeat(64);
const BASE_MS = Date.parse("2026-12-01T00:00:00.000Z");

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

export type PageGraphFixture = {
  pages: LoadedRecord[];
  claims: LoadedRecord[];
};

/** Deterministic page/claim records with `entities` pointing at active pages. */
export function buildPageGraphFixture(
  pageCount: number,
  claimCount: number,
): PageGraphFixture {
  const pages: LoadedRecord[] = Array.from({ length: pageCount }, (_, index) => {
    const id = `page-${pad(index, 5)}`;
    return {
      id,
      title: index % 10 === 0 ? `Poison page ${index}` : `Page ${index}`,
      kind: "page",
      type: ["concept", "person", "project"][index % 3]!,
      path: `wiki/${id}.md`,
      lifecycle: "active",
      revision: 1,
      valid: true,
      metadata: {
        entities: [],
        updated_at: new Date(BASE_MS - index * 1000).toISOString(),
      },
      body: `page body ${index}`,
      raw: "",
      hash: HASH,
    } as unknown as LoadedRecord;
  });

  const claims: LoadedRecord[] = Array.from({ length: claimCount }, (_, index) => {
    const id = `claim-${pad(index, 6)}`;
    const left = index % pageCount;
    const right = (index * 7 + 3) % pageCount;
    const entities = left === right ? [left] : [left, right];
    return {
      id,
      title: `Claim ${index}`,
      kind: "claim",
      type: "fact",
      path: `claims/${id}.md`,
      lifecycle: "active",
      revision: 1,
      valid: true,
      metadata: {
        claim_kind: "fact",
        assertion_origin: "agent_inference",
        entities: entities.map((pageIndex) => `page-${pad(pageIndex, 5)}`),
        updated_at: new Date(BASE_MS - index * 1000).toISOString(),
      },
      body: `claim body ${index} sharedtopic`,
      raw: "",
      hash: HASH,
    } as unknown as LoadedRecord;
  });

  return { pages, claims };
}

/** Insert indexed records, summaries, and Browse rows for a page/claim fixture. */
export function seedPageGraph(
  db: DatabaseSync,
  partition: string,
  fixture: PageGraphFixture,
): void {
  ensureStateSchema(db);
  const insRecord = db.prepare(
    `INSERT OR REPLACE INTO vault_indexed_records
      (partition, record_id, path, kind, record_type, lifecycle, source_hash, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
  );
  const insSummary = db.prepare(
    `INSERT OR REPLACE INTO explore_summaries
      (partition, source_id, title, summary_json, source_hash, updated_ms)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insBrowse = db.prepare(
    `INSERT OR REPLACE INTO vault_browse_index_v1
      (partition, record_id, title, kind, record_type, lifecycle, revision, hash, path,
       assertion_origin, claim_kind, updated_at, recorded_at, excerpt)
     VALUES (?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?, ?, ?, ?)`,
  );

  db.exec("BEGIN IMMEDIATE");
  for (const page of fixture.pages) {
    insRecord.run(
      partition,
      page.id,
      page.path,
      "page",
      page.type,
      page.hash,
      String(page.metadata.updated_at),
    );
    insSummary.run(
      partition,
      page.id,
      page.title,
      JSON.stringify([
        { term: `group${Math.floor(Number(page.id.slice(5)) / 20)}`, weight: 1 },
        { term: `tail${page.id}`, weight: 0.2 },
      ]),
      page.hash,
      BASE_MS,
    );
    insBrowse.run(
      partition,
      page.id,
      page.title,
      "page",
      page.type,
      page.hash,
      page.path,
      "",
      "",
      String(page.metadata.updated_at),
      String(page.metadata.updated_at),
      "",
    );
  }
  for (const claim of fixture.claims) {
    insRecord.run(
      partition,
      claim.id,
      claim.path,
      "claim",
      claim.type,
      claim.hash,
      String(claim.metadata.updated_at),
    );
    insSummary.run(
      partition,
      claim.id,
      claim.title,
      JSON.stringify([{ term: `claimterm${claim.id}`, weight: 1 }]),
      claim.hash,
      BASE_MS,
    );
    insBrowse.run(
      partition,
      claim.id,
      claim.title,
      "claim",
      claim.type,
      claim.hash,
      claim.path,
      "agent_inference",
      "fact",
      String(claim.metadata.updated_at),
      String(claim.metadata.updated_at),
      `excerpt for ${claim.id}`,
    );
  }
  db.exec("COMMIT");
}
