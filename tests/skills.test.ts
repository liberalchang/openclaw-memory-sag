import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contract } from "../src/contract.js";

const root = path.resolve(import.meta.dirname, "..");
const skillsRoot = path.join(root, "skills");

const EXPECTED_SKILLS = [
  "sag-automation",
  "sag-capture",
  "sag-claim-consolidation",
  "sag-correct",
  "sag-entities",
  "sag-ingest",
  "sag-meeting-ingest",
  "sag-recall",
  "sag-source-ingest",
] as const;

const SOURCE_INGEST_SCRIPTS = [
  "chat-transcript.mjs",
  "discrawl-normalize.mjs",
  "gmail-normalize.mjs",
  "gmail-read.mjs",
  "slack-read-normalize.mjs",
  "source-manifest.mjs",
] as const;

const TOOL_NAME_PATTERN = /\bsag_[a-z][a-z_]*/g;
const SECRET_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "OpenAI-style key", pattern: /\bsk-[A-Za-z0-9]{16,}/ },
  { name: "bearer token", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{10,}/i },
  { name: "api_key assignment", pattern: /\bapi[_-]?key\s*=\s*["']?[A-Za-z0-9._-]{8,}/i },
  { name: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: "GitHub token", pattern: /\bghp_[A-Za-z0-9]{20,}/ },
  { name: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "private key block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(full));
    } else if (/\.(?:md|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function readFrontmatterName(file: string): string | null {
  const text = readFileSync(file, "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return null;
  const name = /^name:\s*(.+?)\s*$/m.exec(match[1] ?? "");
  return name ? name[1]!.replace(/^["']|["']$/g, "") : null;
}

const contractTools = new Set(
  Object.values(contract.operations)
    .map((operation) => operation.tool?.name)
    .filter((name): name is string => typeof name === "string"),
);

describe("memory-sag skills", () => {
  it("declares the full nine-skill set with frontmatter names matching directories", () => {
    expect(contractTools.size).toBe(39);
    for (const skill of EXPECTED_SKILLS) {
      const skillDir = path.join(skillsRoot, skill);
      expect(existsSync(skillDir), `missing skill directory ${skill}`).toBe(true);
      const skillFile = path.join(skillDir, "SKILL.md");
      expect(existsSync(skillFile), `missing ${skill}/SKILL.md`).toBe(true);
      expect(readFrontmatterName(skillFile)).toBe(skill);
    }
  });

  it("references only tools that exist in the contract", () => {
    const unknown: string[] = [];
    for (const file of listFiles(skillsRoot)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(TOOL_NAME_PATTERN)) {
        const tool = match[0];
        if (!contractTools.has(tool)) {
          unknown.push(`${path.relative(root, file)}: ${tool}`);
        }
      }
    }
    expect(unknown).toEqual([]);
  });

  it("carries no legacy knowledge_ tool names, Feishu/Lark content, or secrets", () => {
    for (const file of listFiles(skillsRoot)) {
      const text = readFileSync(file, "utf8");
      const rel = path.relative(root, file);
      expect(text.includes("knowledge_"), `${rel} still references knowledge_*`).toBe(false);
      expect(/飞书|Feishu|Lark/i.test(text), `${rel} still references Feishu/Lark`).toBe(false);
      for (const { name, pattern } of SECRET_PATTERNS) {
        expect(pattern.test(text), `${rel} matches secret pattern: ${name}`).toBe(false);
      }
    }
  });

  it("ships syntax-checkable source-ingest scripts", () => {
    const scriptsDir = path.join(skillsRoot, "sag-source-ingest", "scripts");
    for (const script of SOURCE_INGEST_SCRIPTS) {
      const file = path.join(scriptsDir, script);
      expect(existsSync(file), `missing script ${script}`).toBe(true);
      expect(() =>
        execFileSync(process.execPath, ["--check", file], {
          stdio: "pipe",
          windowsHide: true,
        }),
      ).not.toThrow();
    }
  });
});
