import { type ScribeSkill } from "./catalog.js";
import { type ScribeSkillCheckAnswer } from "./skills.js";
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
/**
 * Read the plugin manifest and check that each declared skills directory exists and that every
 * skill a scribe's prompt names ships a `SKILL.md`. A `pluginRoot` override lets tests point the
 * check at a fixture; production uses the installed package root.
 */
export declare function checkScribeSkills(options?: {
    pluginRoot?: string;
}): ScribeSkillStatus;
/**
 * The answer to one Scribes-page check. Only the requested scribe's own skill decides
 * `available`; the full missing list stays in the answer for diagnostics.
 */
export declare function scribeSkillCheckAnswer(params: unknown, options?: {
    pluginRoot?: string;
}): ScribeSkillCheckAnswer;
/**
 * Log a visible activation error when a skill a scribe needs is not shipped. Activation goes on:
 * the other tools still work, and the per-run check stops only the affected scribe runs.
 */
export declare function reportScribeSkillProblems(logger: ScribeSkillLogger | undefined, options?: {
    pluginRoot?: string;
}): ScribeSkillStatus;
//# sourceMappingURL=skills-host.d.ts.map