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
import { SCRIBES } from "./catalog.js";
import { SCRIBE_SKILLS } from "./skills.js";
import { isRecord } from "./util.js";
const isDirectory = (candidate) => {
    try {
        return statSync(candidate).isDirectory();
    }
    catch {
        return false;
    }
};
const errorText = (error) => error instanceof Error ? error.message : String(error);
/**
 * Read the plugin manifest and check that each declared skills directory exists and that every
 * skill a scribe's prompt names ships a `SKILL.md`. A `pluginRoot` override lets tests point the
 * check at a fixture; production uses the installed package root.
 */
export function checkScribeSkills(options = {}) {
    const pluginRoot = path.resolve(options.pluginRoot ?? getPluginPackageRoot());
    const declaredDirs = [];
    const availableDirs = [];
    const missingDirs = [];
    const problems = [];
    let manifestSkills;
    try {
        const manifest = JSON.parse(readFileSync(path.join(pluginRoot, "openclaw.plugin.json"), "utf8"));
        manifestSkills = manifest.skills;
    }
    catch (error) {
        problems.push(`cannot read openclaw.plugin.json in "${pluginRoot}": ${errorText(error)}`);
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
            }
            else {
                missingDirs.push(entry);
                problems.push(`skills directory "${entry}" does not exist`);
            }
        }
    }
    if (declaredDirs.length === 0 && problems.length === 0) {
        problems.push('openclaw.plugin.json declares no "skills" directories');
    }
    const skills = {};
    const missingSkills = [];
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
export function scribeSkillCheckAnswer(params, options = {}) {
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
export function reportScribeSkillProblems(logger, options = {}) {
    const status = checkScribeSkills(options);
    if (!status.ok) {
        try {
            logger?.error?.(`memory-sag: scribe skills unavailable — ${status.problems.join("; ")}. ` +
                "Runs of the affected scribes will fail until the plugin's skills are installed.");
        }
        catch {
            /* Logging must never fail plugin setup. */
        }
    }
    return status;
}
//# sourceMappingURL=skills-host.js.map