import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contract } from "../src/contract.js";
import {
  defaultOptions,
  RUN_WORDINGS,
  runPrompt,
  SCRIBES,
  scribeSetup,
  setupPrompt,
  type ScribeId,
} from "../src/scribes/catalog.js";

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

/** The skill each scribe's prompt must name. */
const EXPECTED_SCRIBE_SKILLS: Record<ScribeId, string> = {
  "claim-consolidation": "sag-claim-consolidation",
  conversations: "sag-ingest",
  granola: "sag-meeting-ingest",
  mail: "sag-source-ingest",
  memory: "sag-ingest",
  slack: "sag-source-ingest",
};

/** The "Scribe runs" heading (or subsection) each scribe's work step names. */
const EXPECTED_SCRIBE_SECTIONS: Record<ScribeId, string> = {
  "claim-consolidation": "## Scribe runs",
  conversations: "### Learn from conversations",
  granola: "### Learn from Granola",
  mail: "### Learn from Mail",
  memory: "### Learn from Memory",
  slack: "### Learn from Slack",
};

const SOURCE_INGEST_SCRIPTS = [
  "chat-transcript.mjs",
  "discrawl-normalize.mjs",
  "gmail-normalize.mjs",
  "gmail-read.mjs",
  "slack-read-normalize.mjs",
  "source-manifest.mjs",
] as const;

const TOOL_NAME_PATTERN = /\bsag_[a-z][a-z_]*/g;
const SKILL_LINK_PATTERN =
  /(?<![.\w])(?:\.\.\/)*(?:references|scripts)\/[A-Za-z0-9._/-]+\.(?:md|mjs)\b/g;
const IMPORT_PATTERN = /(?:\bfrom\s+|\bimport\s+)["']([^"']+)["']/g;
const PERSONAL_PATH_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "Windows user profile", pattern: /[A-Za-z]:[\\/]Users[\\/]/i },
  { name: "POSIX user home", pattern: /(?:^|[^\w])\/(?:Users|home)\/[A-Za-z0-9._-]+\// },
  { name: "local repository path", pattern: /[A-Za-z]:[\\/](?:libercode|liber_openclaw)[\\/]/i },
  { name: "file URL", pattern: /file:\/\/\//i },
];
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

function readFrontmatter(file: string): { name: string | null; description: string | null } {
  const text = readFileSync(file, "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return { name: null, description: null };
  const block = match[1] ?? "";
  const name = /^name:\s*(.+?)\s*$/m.exec(block);
  const description = /^description:\s*(.+?)\s*$/m.exec(block);
  const unquote = (value: string) => value.replace(/^["']|["']$/g, "");
  return {
    name: name ? unquote(name[1]!) : null,
    description: description ? unquote(description[1]!) : null,
  };
}

const contractTools = new Set(
  Object.values(contract.operations)
    .map((operation) => operation.tool?.name)
    .filter((name): name is string => typeof name === "string"),
);

describe("memory-sag skills", () => {
  it("declares exactly the full nine-skill set with matching frontmatter", () => {
    expect(contractTools.size).toBe(39);
    const skillDirs = readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(skillDirs).toEqual([...EXPECTED_SKILLS]);
    for (const skill of EXPECTED_SKILLS) {
      const skillFile = path.join(skillsRoot, skill, "SKILL.md");
      expect(existsSync(skillFile), `missing ${skill}/SKILL.md`).toBe(true);
      const frontmatter = readFrontmatter(skillFile);
      expect(frontmatter.name).toBe(skill);
      expect(frontmatter.description?.trim().length ?? 0).toBeGreaterThan(0);
    }
  });

  it("sends every scribe to a shipped skill with a Scribe runs section", () => {
    for (const scribe of SCRIBES) {
      const setup = setupPrompt(
        scribeSetup(scribe.id, "once", defaultOptions(scribe.id), "UTC"),
      );
      const prompts = [setup];
      if (scribe.modes.includes("ongoing")) {
        prompts.push(
          runPrompt(scribeSetup(scribe.id, "ongoing", defaultOptions(scribe.id), "UTC")),
        );
      }
      for (const prompt of prompts) {
        // A prompt may only name skills this plugin ships, and never the host's knowledge skills.
        expect(prompt).toContain(EXPECTED_SCRIBE_SKILLS[scribe.id]);
        expect(prompt).not.toMatch(/knowledge[_-]/i);
        expect(prompt).not.toContain("skills_read");
        expect(prompt).not.toContain("missing plugin");
      }
      const skillFile = path.join(skillsRoot, EXPECTED_SCRIBE_SKILLS[scribe.id], "SKILL.md");
      expect(existsSync(skillFile), `missing ${EXPECTED_SCRIBE_SKILLS[scribe.id]}/SKILL.md`).toBe(true);
      const skillText = readFileSync(skillFile, "utf8");
      expect(skillText).toMatch(/^## Scribe runs$/m);
      expect(skillText).toContain(EXPECTED_SCRIBE_SECTIONS[scribe.id]);
    }
  });

  it("keeps the current run wording free of host-plugins skill names", () => {
    const current = RUN_WORDINGS.at(-1)!;
    for (const scribe of SCRIBES) {
      const message = runPrompt(
        scribeSetup(scribe.id, "ongoing", defaultOptions(scribe.id), "UTC"),
        current,
      );
      expect(message).not.toMatch(/knowledge[_-]/i);
      expect(message).not.toContain("missing plugin");
      expect(message).toContain(EXPECTED_SCRIBE_SKILLS[scribe.id]);
    }
    // The 0.2.4 wording stays frozen so its messages are still recognizable.
    const legacy = RUN_WORDINGS.at(-2)!;
    expect(
      runPrompt(scribeSetup("granola", "ongoing", defaultOptions("granola"), "UTC"), legacy),
    ).toContain("knowledge-meeting-ingest");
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

  it("carries no legacy knowledge brand, Feishu/Lark content, personal paths, or secrets", () => {
    for (const file of listFiles(skillsRoot)) {
      const text = readFileSync(file, "utf8");
      const rel = path.relative(root, file);
      expect(/\bknowledge\b/i.test(text), `${rel} still references the knowledge brand`).toBe(false);
      expect(/飞书|Feishu|Lark/i.test(text), `${rel} still references Feishu/Lark`).toBe(false);
      for (const { name, pattern } of PERSONAL_PATH_PATTERNS) {
        expect(pattern.test(text), `${rel} matches personal path pattern: ${name}`).toBe(false);
      }
      for (const { name, pattern } of SECRET_PATTERNS) {
        expect(pattern.test(text), `${rel} matches secret pattern: ${name}`).toBe(false);
      }
    }
  });

  it("resolves every references/ and scripts/ link to an existing file", () => {
    const missing: string[] = [];
    for (const file of listFiles(skillsRoot)) {
      const text = readFileSync(file, "utf8");
      const skillRoot = path.join(skillsRoot, path.relative(skillsRoot, file).split(path.sep)[0]!);
      for (const match of text.matchAll(SKILL_LINK_PATTERN)) {
        const target = path.resolve(skillRoot, match[0]);
        if (!existsSync(target)) {
          missing.push(`${path.relative(root, file)}: ${match[0]}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("ships syntax-checkable source-ingest scripts that import only Node builtins", () => {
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
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(IMPORT_PATTERN)) {
        expect(match[1]!.startsWith("node:"), `${script} imports ${match[1]}`).toBe(true);
      }
    }
  });
});
