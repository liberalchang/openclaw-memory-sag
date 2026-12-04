/**
 * The host-only half of the scribe skill check.
 *
 * The Scribes page runs in the Control UI browser, so it asks the Gateway over
 * `SCRIBE_SKILL_RPC`; this module reads the installed plugin package and answers. The same check
 * runs once at plugin activation, where a missing skill is logged as a visible error.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { getPluginPackageRoot } from "../host-compat/worker.js";
import { SCRIBES, type ScribeSkill } from "./catalog.js";
import { SCRIBE_SKILLS, type ScribeSkillCheckAnswer } from "./skills.js";
import { isRecord } from "./util.js";

/** The outcome of checking the plugin's skills directories against its scribes. */
export type ScribeSkillStatus = {
  /** The plugin package root the check read. */
  pluginRoot: string;
  /** Skills directories `openclaw.plugin.json` declares, as written. */
  declaredDirs: string[];
  /** Declared directories that resolve to an existing directory. */
  availableDirs: string[];
  /** Declared directories that do not exist. */
  missingDirs: string[];
  /** Whether each skill a scribe names has a SKILL.md under an available directory. */
  skills: Record<ScribeSkill, boolean>;
  /** The skills without a SKILL.md, named as their prompts name them. */
  missingSkills: ScribeSkill[];
  /** One line per problem; used verbatim in the activation log. */
  problems: string[];
  /** True only when every declared directory exists and every scribe skill is present. */
  ok: boolean;
};

/** The logger shape the activation check needs; a host logger or a test double. */
export type ScribeSkillLogger = {
  error?: (message: string, ...args: unknown[]) => void;
};

const isDirectory = (candidate: string): boolean => {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Read the plugin manifest and check that each declared skills directory exists and that every
 * skill a scribe's prompt names ships a `SKILL.md`. A `pluginRoot` override lets tests point the
 * check at a fixture; production uses the installed package root.
 */
export function checkScribeSkills(options: { pluginRoot?: string } = {}): ScribeSkillStatus {
  const pluginRoot = path.resolve(options.pluginRoot ?? getPluginPackageRoot());
  const declaredDirs: string[] = [];
  const availableDirs: string[] = [];
  const missingDirs: string[] = [];
  const problems: string[] = [];

  let manifestSkills: unknown;
  try {
    const manifest = JSON.parse(
      readFileSync(path.join(pluginRoot, "openclaw.plugin.json"), "utf8"),
    ) as { skills?: unknown };
    manifestSkills = manifest.skills;
  } catch (error) {
    problems.push(
      `cannot read openclaw.plugin.json in "${pluginRoot}": ${errorText(error)}`,
    );
  }

  if (Array.isArray(manifestSkills)) {
    for (const entry of manifestSkills) {
      if (typeof entry !== "string" || entry.trim() === "") {
        continue;
      }
      declaredDirs.push(entry);
      const resolved = path.resolve(pluginRoot, entry.replace(/^\.\//, ""));
      if (isDirectory(resolved)) {
        availableDirs.push(resolved);
      } else {
        missingDirs.push(entry);
        problems.push(`skills directory "${entry}" does not exist`);
      }
    }
  }
  if (declaredDirs.length === 0 && problems.length === 0) {
    problems.push('openclaw.plugin.json declares no "skills" directories');
  }

  const skills = {} as Record<ScribeSkill, boolean>;
  const missingSkills: ScribeSkill[] = [];
  for (const skill of SCRIBE_SKILLS) {
    const found = availableDirs.some((dir) => existsSync(path.join(dir, skill, "SKILL.md")));
    skills[skill] = found;
    if (!found) {
      missingSkills.push(skill);
      problems.push(`skill "${skill}" has no SKILL.md under the plugin's skills directories`);
    }
  }

  return {
    pluginRoot,
    declaredDirs,
    availableDirs,
    missingDirs,
    skills,
    missingSkills,
    problems,
    ok: problems.length === 0,
  };
}

/**
 * The answer to one Scribes-page check. Only the requested scribe's own skill decides
 * `available`; the full missing list stays in the answer for diagnostics.
 */
export function scribeSkillCheckAnswer(
  params: unknown,
  options: { pluginRoot?: string } = {},
): ScribeSkillCheckAnswer {
  const status = checkScribeSkills(options);
  const scribeId = isRecord(params) && typeof params.scribeId === "string" ? params.scribeId : "";
  const scribe = SCRIBES.find((entry) => entry.id === scribeId);
  return {
    available: scribe ? status.skills[scribe.skill] : true,
    ...(scribe ? { skill: scribe.skill } : {}),
    missingSkills: [...status.missingSkills],
    problems: status.problems,
  };
}

/**
 * Log a visible activation error when a skill a scribe needs is not shipped. Activation goes on:
 * the other tools still work, and the per-run check stops only the affected scribe runs.
 */
export function reportScribeSkillProblems(
  logger: ScribeSkillLogger | undefined,
  options: { pluginRoot?: string } = {},
): ScribeSkillStatus {
  const status = checkScribeSkills(options);
  if (!status.ok) {
    try {
      logger?.error?.(
        `memory-sag: scribe skills unavailable — ${status.problems.join("; ")}. ` +
          "Runs of the affected scribes will fail until the plugin's skills are installed.",
      );
    } catch {
      /* Logging must never fail plugin setup. */
    }
  }
  return status;
}
