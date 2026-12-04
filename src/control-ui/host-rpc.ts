/**
 * The Scribes UI's Gateway boundary: one adapter from the Control UI view context to the plain
 * `ScribeHost` the actions use, and the single exported table of RPC names.
 *
 * No `openclaw/plugin-sdk` runtime import is made here; the host shape is our local
 * `HostViewContextLike`.
 */
import type { ScribeHost, ScribeRequest } from "../scribes/host.js";
import { SCRIBE_RPC } from "../scribes/rpc.js";
import { checkScribeSkill } from "../scribes/skills.js";
import { isRecord } from "../scribes/util.js";
import type { HostViewContextLike } from "./view-frame.js";

export { SCRIBE_RPC };
export type { ScribeHost };

/** The minimal page surface Task 6b needs for run history and action results. */
export type ScribePage = {
  host: HostViewContextLike;
  /** Whether generation `n` is still the latest one shown. */
  live: (n: number) => boolean;
  /** Render a failure message the page keeps in place. */
  failure: (error: unknown) => HTMLElement;
};

/** Extract the new session key from the Gateway's `sessions.create` answer. */
function sessionKeyFrom(answer: unknown): string | undefined {
  if (typeof answer === "string") {
    return answer;
  }
  if (!isRecord(answer)) {
    return undefined;
  }
  if (typeof answer.key === "string") {
    return answer.key;
  }
  return isRecord(answer.session) && typeof answer.session.key === "string"
    ? answer.session.key
    : undefined;
}

/**
 * Build the Scribes actions' host from the Control UI view context. `request` is required; a
 * missing transport fails loudly instead of silently doing nothing.
 */
export function createScribeHost(ctx: HostViewContextLike): ScribeHost {
  const request = ctx.host.request;
  if (typeof request !== "function") {
    throw new Error("Control UI host does not provide request(); Scribes actions need it.");
  }
  const call: ScribeRequest = <T,>(method: string, params?: Record<string, unknown>) =>
    request(method, params) as Promise<T>;
  return {
    request: call,
    sessions: {
      create: async (input) => sessionKeyFrom(await call(SCRIBE_RPC.sessionsCreate, input)),
    },
    checkScribeSkill: (scribeId) => checkScribeSkill({ request: call }, scribeId),
  };
}
