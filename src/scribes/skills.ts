/**
 * The browser-safe half of the scribe skill check: the skill names, the error a refused run
 * carries, and the client that asks the Gateway (where the plugin package lives) whether a
 * scribe's skill is available.
 *
 * The filesystem check itself is host-only (`skills-host.ts`), because the Scribes page runs in
 * the Control UI browser and cannot read the installed package.
 */
import { SCRIBES, type ScribeDefinition, type ScribeSkill } from "./catalog.js";
import type { ScribeHost } from "./host.js";
import { isRecord } from "./util.js";

/** Every skill a scribe names, in catalog order, without duplicates. */
export const SCRIBE_SKILLS: readonly ScribeSkill[] = [
  ...new Set(SCRIBES.map((scribe) => scribe.skill)),
];

/** Gateway method the host registers to run the package skill check for the Scribes page. */
export const SCRIBE_SKILL_RPC = "memory-sag.scribes.skillCheck";

/** What the host answers for one scribe's run: its own skill is present, or it is not. */
export type ScribeSkillCheckAnswer = {
  /** True when this scribe's skill has a SKILL.md in the installed package. */
  available: boolean;
  /** The skill the check asked about; absent for an unknown scribe id. */
  skill?: string;
  /** Every scribe skill missing from the package, for diagnostics. */
  missingSkills: string[];
  /** One line per problem the host found. */
  problems: string[];
};

/** A run refused because the skill its prompt names is not available to the agent. */
export class ScribeSkillUnavailableError extends Error {
  readonly scribeId: string;
  readonly skill: ScribeSkill;

  constructor(scribe: ScribeDefinition) {
    super(
      `Scribe failed — skill "${scribe.skill}" is not available to this agent (plugin skills not loaded).`,
    );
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
export function assertScribeSkillAnswer(scribeId: string, answer: unknown): void {
  const scribe = SCRIBES.find((entry) => entry.id === scribeId);
  if (!scribe) {
    return;
  }
  if (!isRecord(answer) || answer.available !== true) {
    throw new ScribeSkillUnavailableError(scribe);
  }
}

/** Ask the host to check one scribe's skill; a missing skill fails the run before it dispatches. */
export async function checkScribeSkill(
  host: Pick<ScribeHost, "request">,
  scribeId: string,
): Promise<void> {
  const answer = await host.request<unknown>(SCRIBE_SKILL_RPC, { scribeId });
  assertScribeSkillAnswer(scribeId, answer);
}
