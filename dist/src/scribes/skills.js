/**
 * The browser-safe half of the scribe skill check: the skill names, the error a refused run
 * carries, and the client that asks the Gateway (where the plugin package lives) whether a
 * scribe's skill is available.
 *
 * The filesystem check itself is host-only (`skills-host.ts`), because the Scribes page runs in
 * the Control UI browser and cannot read the installed package.
 */
import { SCRIBES } from "./catalog.js";
import { isRecord } from "./util.js";
/** Every skill a scribe names, in catalog order, without duplicates. */
export const SCRIBE_SKILLS = [
    ...new Set(SCRIBES.map((scribe) => scribe.skill)),
];
/** Gateway method the host registers to run the package skill check for the Scribes page. */
export const SCRIBE_SKILL_RPC = "memory-sag.scribes.skillCheck";
/** A run refused because the skill its prompt names is not available to the agent. */
export class ScribeSkillUnavailableError extends Error {
    scribeId;
    skill;
    constructor(scribe) {
        super(`Scribe failed — skill "${scribe.skill}" is not available to this agent (plugin skills not loaded).`);
        this.name = "ScribeSkillUnavailableError";
        this.scribeId = scribe.id;
        this.skill = scribe.skill;
    }
}
/**
 * Refuse one scribe run when the host's answer says its own skill is missing. Another scribe's
 * missing skill is the activation check's concern, not this run's. Unknown scribe ids pass through
 * so a foreign automation keeps its existing dispatch behavior.
 */
export function assertScribeSkillAnswer(scribeId, answer) {
    const scribe = SCRIBES.find((entry) => entry.id === scribeId);
    if (!scribe) {
        return;
    }
    if (!isRecord(answer) || answer.available !== true) {
        throw new ScribeSkillUnavailableError(scribe);
    }
}
/** Ask the host to check one scribe's skill; a missing skill fails the run before it dispatches. */
export async function checkScribeSkill(host, scribeId) {
    const answer = await host.request(SCRIBE_SKILL_RPC, { scribeId });
    assertScribeSkillAnswer(scribeId, answer);
}
//# sourceMappingURL=skills.js.map