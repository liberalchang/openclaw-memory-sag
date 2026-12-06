#!/usr/bin/env node
/**
 * O-8 offline edge-quality sampler.
 *
 * Reads an existing `state.sqlite` (never writes it), samples nodes with degree
 * >= 1 from `explore_edges_v1`, and prints a Markdown sheet for the human
 * 1/0 review described in docs/plans/scale-optimization-remaining-plan.md §5.2.
 *
 * Usage:
 *   node scripts/eval-explore-edges.ts --db <state.sqlite> --partition private \
 *     --sample 20 --seed 20261206 --out tmp/o8-eval.md
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

type EdgeRow = {
  from_id: string;
  to_id: string;
  score: number;
  terms_json: string;
  edge_kind?: string;
};

type Args = {
  db: string;
  partition: string;
  sample: number;
  seed: number;
  out: string;
};

function todaySeed(): number {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return Number(`${now.getFullYear()}${month}${day}`);
}

function parseArgs(argv: ReadonlyArray<string>): Args {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      values.set(key, next);
      index += 1;
    }
  }
  const db = values.get("db");
  const out = values.get("out");
  if (!db || !out) {
    throw new Error(
      "Usage: node scripts/eval-explore-edges.ts --db <state.sqlite> --partition <name> " +
        "--sample <n> --seed <YYYYMMDD> --out <file.md>",
    );
  }
  const sample = Number(values.get("sample") ?? "20");
  const seed = Number(values.get("seed") ?? String(todaySeed()));
  return {
    db,
    out,
    partition: values.get("partition") ?? "private",
    sample: Number.isFinite(sample) && sample > 0 ? Math.floor(sample) : 20,
    seed: Number.isFinite(seed) ? Math.floor(seed) : todaySeed(),
  };
}

/** Small deterministic PRNG so the same seed yields the same sample. */
function mulberry32(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** Escape pipes so content cannot break out of a Markdown table cell. */
function cell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

function sharedTerms(termsJson: string): string {
  try {
    const parsed = JSON.parse(termsJson) as unknown;
    if (!Array.isArray(parsed)) return "";
    return parsed
      .filter(
        (term): term is { term: string; score: number } =>
          typeof term === "object" &&
          term !== null &&
          typeof (term as { term?: unknown }).term === "string",
      )
      .slice(0, 6)
      .map((term) =>
        typeof term.score === "number" ? `${term.term}(${term.score.toFixed(3)})` : term.term,
      )
      .join("、");
  } catch {
    return "";
  }
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const db = new DatabaseSync(args.db, { readOnly: true });
  try {
    const edgeColumns = tableColumns(db, "explore_edges_v1");
    const edgeKindExpr = edgeColumns.has("edge_kind") ? "edge_kind" : "'semantic' AS edge_kind";
    const edges = db
      .prepare(
        `SELECT from_id, to_id, score, terms_json, ${edgeKindExpr}
         FROM explore_edges_v1 WHERE partition = ? ORDER BY from_id, to_id`,
      )
      .all(args.partition) as EdgeRow[];
    if (edges.length === 0) {
      throw new Error(
        `No explore_edges_v1 rows for partition "${args.partition}". Build the graph first.`,
      );
    }

    const degree = new Map<string, number>();
    for (const edge of edges) {
      degree.set(edge.from_id, (degree.get(edge.from_id) ?? 0) + 1);
      degree.set(edge.to_id, (degree.get(edge.to_id) ?? 0) + 1);
    }
    const eligible = [...degree.keys()].filter((id) => (degree.get(id) ?? 0) >= 1).sort();
    const rand = mulberry32(args.seed);
    const pool = [...eligible];
    const picked: string[] = [];
    while (picked.length < args.sample && pool.length > 0) {
      const index = Math.floor(rand() * pool.length);
      picked.push(pool.splice(index, 1)[0]!);
    }
    const pickedSet = new Set(picked);

    const tables = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name),
    );
    const hasBrowse = tables.has("vault_browse_index_v1");
    const memberTitle = db.prepare(
      `SELECT node_title FROM explore_community_members_v1
       WHERE partition = ? AND node_id = ?`,
    );
    const summaryStmt = db.prepare(
      `SELECT title, summary_json FROM explore_summaries WHERE partition = ? AND source_id = ?`,
    );
    const excerptStmt = hasBrowse
      ? db.prepare(
          `SELECT excerpt FROM vault_browse_index_v1
           WHERE partition = ? AND record_id = ? AND eligible_active = 1`,
        )
      : null;

    const summaryFor = (id: string): string => {
      const excerpt = excerptStmt?.get(args.partition, id) as { excerpt?: string } | undefined;
      if (excerpt?.excerpt) {
        return truncate(excerpt.excerpt, 120);
      }
      const row = summaryStmt.get(args.partition, id) as
        | { title?: string; summary_json?: string }
        | undefined;
      const summary = row?.summary_json ? sharedTerms(row.summary_json) : "";
      return truncate(summary || row?.title || "", 120);
    };
    const titleFor = (id: string): string => {
      const row = memberTitle.get(args.partition, id) as { node_title?: string } | undefined;
      if (row?.node_title) return truncate(row.node_title, 60);
      const summary = summaryStmt.get(args.partition, id) as { title?: string } | undefined;
      return truncate(summary?.title ?? id, 60);
    };

    const seen = new Set<string>();
    const rows: string[] = [];
    let index = 0;
    for (const edge of edges) {
      if (!pickedSet.has(edge.from_id) && !pickedSet.has(edge.to_id)) continue;
      const key = `${edge.from_id}|${edge.to_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      index += 1;
      rows.push(
        `| ${index} | ${cell(titleFor(edge.from_id))} | ${cell(titleFor(edge.to_id))} | ` +
          `${cell(edge.edge_kind ?? "semantic")} | ${edge.score.toFixed(4)} | ` +
          `${cell(sharedTerms(edge.terms_json)) || "—"} | ${cell(summaryFor(edge.from_id)) || "—"} | ` +
          `${cell(summaryFor(edge.to_id)) || "—"} |  |  |`,
      );
    }

    const lines = [
      "# Explore 边质量人工评审表（O-8）",
      "",
      `- 数据库：\`${path.resolve(args.db)}\``,
      `- 分区：\`${args.partition}\``,
      `- 种子：\`${args.seed}\``,
      `- 抽样节点：${picked.length}（度数 ≥ 1 节点共 ${eligible.length} 个，边 ${edges.length} 条）`,
      `- 待评审去重边：${rows.length} 条`,
      "",
      "判定口径：`1` = 两节点属于同一项目/人物/技术主题/决策上下文，或存在明确因果/依赖/引用；" +
        "`0` = 仅由泛用词或偶然重叠词连接，无法获得信息增量。",
      "",
      "| # | 节点 A 标题 | 节点 B 标题 | 边类型 | score | 共享词/共享断言 | A 摘要(120字) | B 摘要(120字) | 判定(1/0) | 备注 |",
      "|---:|---|---|---|---:|---|---|---|---|---|",
      ...rows,
      "",
    ];
    mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    writeFileSync(args.out, `${lines.join("\n")}\n`, "utf8");
    process.stdout.write(
      `Wrote ${rows.length} reviewable edges from ${picked.length} sampled nodes to ${args.out}\n`,
    );
  } finally {
    db.close();
  }
}

main();
