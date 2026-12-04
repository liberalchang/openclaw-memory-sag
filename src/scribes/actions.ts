/** Gateway writes behind the Scribes controls: start, run now, pause, turn off, repair and update. */
import { t } from "../control-ui/i18n/index.js";
import {
  checkRunMessage,
  defaultOptions,
  rescheduledRunMessage,
  runPrompt,
  SCRIBE_SESSION_TARGET,
  scribeAutomationName,
  scribeDeclarationKey,
  scribeLabel,
  scribeSetup,
  setupIdempotencyKey,
  type ScribeSetup,
} from "./catalog.js";
import type { ScribeHost } from "./host.js";
import { SCRIBE_RPC } from "./rpc.js";
import { ScribeSkillUnavailableError } from "./skills.js";
import {
  ScribeQueueFullError,
  submitScribeRun,
  type ScribeQueueEntry,
  type ScribeRunAdmission,
  type ScribeRunDispatch,
  type ScribeRunTrigger,
} from "./scheduler.js";
import { readRecordTotal } from "./saved-records.js";
import {
  isTurnCreated,
  jobConversationKey,
  type ScribeJob,
  type ScribeSnapshot,
} from "./state.js";
import { isRecord } from "./util.js";

export { needsUpgrade, replacesTurnCreated } from "./state.js";

/**
 * Reader-safe failure from a classified scribe action, not a raw Gateway exception. `gatewayCode`
 * carries a wrapped transport error's code (for example a version conflict), and `cause` keeps the
 * original error for Task 6b's diagnostics.
 */
export class ScribeActionError extends Error {
  readonly gatewayCode?: string;

  constructor(
    message: string,
    options: { cause?: unknown; gatewayCode?: string } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "ScribeActionError";
    this.gatewayCode = options.gatewayCode;
  }
}

function gatewayCodeOf(error: unknown): string | undefined {
  return isRecord(error) && typeof error.gatewayCode === "string" ? error.gatewayCode : undefined;
}

/**
 * Run one action and convert any raw transport failure into a readable `ScribeActionError`.
 * Actions' own classified failures pass through unchanged, and a gateway code is preserved on the
 * wrapper so callers can still recognize a version conflict.
 */
async function classified<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ScribeActionError) {
      throw error;
    }
    if (error instanceof ScribeSkillUnavailableError) {
      // The run failed before dispatching anything: surface the skill name as written.
      throw new ScribeActionError(error.message, { cause: error });
    }
    if (error instanceof ScribeQueueFullError) {
      throw queueFullError(error);
    }
    throw new ScribeActionError(t("sag.scribes.actionFailed"), {
      cause: error,
      gatewayCode: gatewayCodeOf(error),
    });
  }
}

// The queue's explicit refusal, in the page's words, not the generic action failure.
function queueFullError(error: ScribeQueueFullError): ScribeActionError {
  return new ScribeActionError(
    t("sag.scribes.queue.full", { limit: String(error.queueLimit) }),
    { cause: error },
  );
}

/** How a run was requested, and which scribe/agent it belongs to for the run history. */
export type ScribeRunOptions = {
  trigger?: ScribeRunTrigger;
  scribeId?: string;
  agentId?: string;
};

/**
 * The scribe's conversation, ready for a message or an automation: its existing session (restored
 * from the archive if needed), or a new one titled with the scribe's name, recorded on the
 * snapshot. A scribe keeps one conversation, so its automation and history stay in one place.
 */
async function conversation(host: ScribeHost, snapshot: ScribeSnapshot, agentId: string) {
  const existing = snapshot.session;
  if (existing) {
    if (existing.archived) {
      // Lifecycle patches name the incarnation they restore.
      await host.request(SCRIBE_RPC.sessionsPatch, {
        key: existing.key,
        agentId,
        archived: false,
        ...(existing.sessionId ? { expectedSessionId: existing.sessionId } : {}),
      });
    }
    return existing.key;
  }
  const key = await host.sessions.create({
    agentId,
    displayName: scribeLabel(snapshot.scribe),
    surface: "plugin-dock",
  });
  if (!key) {
    throw new ScribeActionError(t("sag.scribes.sessionNotCreated"));
  }
  // A retry after a failed write reuses this conversation instead of creating another.
  snapshot.session = { key, displayName: scribeLabel(snapshot.scribe) };
  return key;
}

/** What an ongoing scribe's automation is declared with. */
type Declaration = {
  schedule: ScribeJob["schedule"];
  runMessage: string;
  /** Options saved on an earlier automation, passed on when it is replaced. */
  saved?: ReturnType<typeof savedOptions>;
  /** Set it on or off; left out, an automation kept stays as it is and a replaced pause carries over. */
  enabled?: boolean;
};

/**
 * Declare the scribe's one automation for this agent, in its conversation, as this page's
 * administrator: runs use the operator's authority, so they can read channel plugins.
 * - An automation the page wrote earlier for this conversation is kept and updated in place.
 * - Every other one is removed and replaced: one an agent turn created, whose authority can't be
 *   widened in place, and one recorded for another conversation, whose recorded parent an edit
 *   can't move. Its options are carried over and a pause stays.
 * Removal comes before the new automation is added: a same-key automation would take the new
 * declaration with its old authority. If adding then fails, the scribe reads as Available and
 * can be started again; the caller reports the error.
 */
async function declareScribe(
  host: ScribeHost,
  snapshot: ScribeSnapshot,
  agentId: string,
  declaration: Declaration,
): Promise<ScribeJob | undefined> {
  const { scribe } = snapshot;
  const sessionKey = await conversation(host, snapshot, agentId);
  const keep = snapshot.jobs.find(
    (job) => !isTurnCreated(job) && jobConversationKey(job) === sessionKey,
  );
  const replaced = snapshot.jobs.filter((job) => job !== keep);
  for (const job of replaced) {
    await turnOffScribe(host, job);
  }
  const enabled = declaration.enabled ?? keep?.enabled ?? !replaced.some((job) => !job.enabled);
  // Host-level serialization: an automation created by this page runs only while the Gateway is
  // idle, so a scheduled trigger cannot overlap an active turn. An explicit false is the owner's
  // choice and is carried over untouched; anything else gets the safe default.
  const savedIdleOnly = declaration.saved?.job.idleOnly;
  const idleOnly =
    savedIdleOnly === false || keep?.idleOnly === false
      ? false
      : true;
  const definition = {
    name: scribeAutomationName(scribe),
    sessionKey,
    sessionTarget: SCRIBE_SESSION_TARGET,
    enabled,
    schedule: declaration.schedule,
    // Omitting the field on an update/keep leaves an explicit false in place; a new automation
    // and one without a stored choice both get the default.
    ...(idleOnly ? { idleOnly: true } : {}),
  };
  const result = keep
    ? await host.request(SCRIBE_RPC.cronUpdate, {
        id: keep.id,
        patch: { ...definition, payload: { kind: "agentTurn", message: declaration.runMessage } },
        ...(keep.configRevision ? { expectedConfigRevision: keep.configRevision } : {}),
      })
    : await host.request(SCRIBE_RPC.cronAdd, {
        delivery: { mode: "none" },
        failureAlert: { after: 2 },
        ...declaration.saved?.job,
        ...definition,
        agentId,
        declarationKey: scribeDeclarationKey(scribe.id),
        // An explicit cap records the administrator's authority for the runs' tools, channel
        // reads included; a saved cap replaces it.
        payload: {
          toolsAllow: ["*"],
          ...declaration.saved?.payload,
          kind: "agentTurn",
          message: declaration.runMessage,
        },
      });
  // A declarative cron.add answers `{ created, job }`; cron.update answers the job itself.
  const job = isRecord(result) && isRecord(result.job) ? result.job : result;
  // SAFETY: both answer with the written job.
  return isRecord(job) && typeof job.id === "string" ? (job as ScribeJob) : undefined;
}

/**
 * Start a scribe. A once scribe gets the prompt the start dialog shows, as generated or as the
 * operator edited it, in its conversation; `attempt` identifies one start so a retried send is
 * not delivered twice. An ongoing scribe gets its automation, with the run message shown, and its
 * first run is requested unless the automation stays disabled.
 */
export async function startScribe(
  host: ScribeHost,
  snapshot: ScribeSnapshot,
  agentId: string,
  setup: ScribeSetup,
  text: string,
  attempt: string,
  options: ScribeRunOptions = {},
): Promise<ScribeRunAdmission | undefined> {
  return classified(async () => {
    // No skill, no run: fail before creating a session, an automation or an agent turn.
    await host.checkScribeSkill(setup.scribe);
    const trigger = options.trigger ?? "automatic";
    if (setup.mode === "once") {
      const admission = submitScribeRun({
        scribeId: snapshot.scribe.id,
        agentId,
        trigger,
        task: ({ dispatched, entry }) =>
          sendOnceRun(host, snapshot, agentId, text, attempt, dispatched, entry),
      });
      return settleAdmission(admission);
    }
    const expr = "schedule" in setup.options ? setup.options.schedule : undefined;
    if (!expr) {
      throw new ScribeActionError(t("sag.scribes.scheduleRequired"));
    }
    const job = await declareScribe(host, snapshot, agentId, {
      schedule: { kind: "cron", expr, tz: setup.timezone },
      runMessage: text,
    });
    if (!job?.enabled) {
      return undefined;
    }
    try {
      return await requestScribeRun(host, job, snapshot.scribe.id, agentId, trigger);
    } catch (error) {
      if (error instanceof ScribeQueueFullError) {
        throw queueFullError(error);
      }
      throw new ScribeActionError(t("sag.scribes.firstRunFailed"));
    }
  });
}

// A started run's admission settles at dispatch; a queued or skipped one is already settled.
async function settleAdmission(admission: ScribeRunAdmission): Promise<ScribeRunAdmission> {
  if (admission.dispatched) {
    await admission.dispatched;
  }
  return admission;
}

// Send a once scribe's prompt and, when the Gateway reports a run id, wait for that turn to end
// so the queue does not start another scribe alongside it.
async function sendOnceRun(
  host: ScribeHost,
  snapshot: ScribeSnapshot,
  agentId: string,
  text: string,
  attempt: string,
  dispatched: ScribeRunDispatch["dispatched"],
  entry: ScribeQueueEntry,
) {
  const sessionKey = await conversation(host, snapshot, agentId);
  // Read before the turn starts: the Scribes page can fall back to the total difference when
  // the run's own activity rows cannot be counted.
  entry.recordTotalBefore = await readRecordTotal(host, agentId);
  const answer = await host.request(SCRIBE_RPC.chatSend, {
    sessionKey,
    agentId,
    message: text,
    idempotencyKey: setupIdempotencyKey(snapshot.scribe.id, sessionKey, attempt),
  });
  dispatched();
  const runId =
    isRecord(answer) && typeof answer.runId === "string" ? answer.runId : undefined;
  if (runId) {
    await waitForAgentRun(host, runId);
    // After the turn ended: the record-total fallback for the Scribes page.
    entry.recordTotalAfter = await readRecordTotal(host, agentId);
  }
}

/** The run message a repair or update keeps: the job's own, an unedited earlier one upgraded. */
function keptRunMessage(snapshot: ScribeSnapshot, job: ScribeJob) {
  const message = job.payload?.message;
  if (message === undefined) {
    const { scribe } = snapshot;
    return runPrompt(scribeSetup(scribe.id, "ongoing", defaultOptions(scribe.id), job.schedule.tz));
  }
  const check = checkRunMessage(snapshot.scribe.id, message, job.schedule);
  return check.state === "outdated" ? check.current : message;
}

/**
 * Repair a scribe so its automation runs again in its own conversation, turned on.
 * - Archived conversation: restore it and turn the automation back on. Archiving turned the
 *   automation off; one paused before archiving also comes back on, a visible change Disable
 *   undoes.
 * - Otherwise its automation is declared again in its conversation (a new one when the old one
 *   was deleted), keeping its schedule, run message and options.
 */
export async function repairScribe(
  host: ScribeHost,
  snapshot: ScribeSnapshot,
  job: ScribeJob,
  agentId: string,
) {
  return classified(async () => {
    if (snapshot.status === "missing" && snapshot.session?.archived && !isTurnCreated(job)) {
      await conversation(host, snapshot, agentId);
      if (!job.enabled) {
        await setScribePaused(host, job, false);
      }
      return;
    }
    await declareScribe(host, snapshot, agentId, {
      schedule: job.schedule,
      runMessage: keptRunMessage(snapshot, job),
      saved: savedOptions(job),
      enabled: true,
    });
  });
}

// Payload fields the page sets itself, or the scheduler derives; the rest are run options.
// An explicit tool list (not a generated default) is a saved option too: it caps the runs.
const DECLARED_PAYLOAD = new Set(["kind", "message", "toolsAllowIsDefault"]);

/** Options saved on the automation that a replacement would drop unless passed again. */
function savedOptions(job: ScribeJob) {
  const payload: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(job.payload ?? {})) {
    const generatedTools = field === "toolsAllow" && job.payload?.toolsAllowIsDefault === true;
    if (!DECLARED_PAYLOAD.has(field) && !generatedTools && value !== undefined) {
      payload[field] = value;
    }
  }
  const saved: Record<string, unknown> = {};
  for (const field of [
    "activeHours",
    "pacing",
    "idleOnly",
    "trigger",
    "delivery",
    "failureAlert",
  ] as const) {
    if (job[field] !== undefined) {
      saved[field] = job[field];
    }
  }
  return { payload, job: saved };
}

// What a refused run means for the operator, by the scheduler's reason.
const RUN_REFUSALS = new Set(["stopped", "disabled", "ownerless", "invalid-spec"]);

// Host reasons that mean the idle-only gate refused the slot, not a broken automation.
const IDLE_ONLY_REFUSALS = new Set([
  "not-idle",
  "idle-only",
  "idle_only",
  "busy",
  "gateway-busy",
  "active-run",
]);

/** True when a host refusal reason means the gateway was busy under its idle-only gate. */
export function isIdleOnlyRefusal(reason: string): boolean {
  return IDLE_ONLY_REFUSALS.has(reason.trim().toLowerCase());
}

// A run can take up to the scheduler's 60-minute ceiling; stop waiting just after it.
const SCRIBE_RUN_WAIT_LIMIT_MS = 65 * 60_000;
const SCRIBE_RUN_POLL_MS = 3_000;
const AGENT_WAIT_TIMEOUT_MS = 30_000;
const SCRIBE_DECLARATION_PREFIX = "knowledge:scribe:";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// The scribe id a job belongs to, for queue deduplication and history.
function scribeIdFromJob(job: ScribeJob): string {
  return job.declarationKey?.startsWith(SCRIBE_DECLARATION_PREFIX)
    ? job.declarationKey.slice(SCRIBE_DECLARATION_PREFIX.length)
    : job.id;
}

/**
 * Admit a run through the module-level scheduler and return once it is dispatched (or queued,
 * or skipped). The scheduler starts at most one scribe agent turn at a time.
 */
async function requestScribeRun(
  host: ScribeHost,
  job: ScribeJob,
  scribeId: string,
  agentId: string | undefined,
  trigger: ScribeRunTrigger,
): Promise<ScribeRunAdmission> {
  const admission = submitScribeRun({
    scribeId,
    agentId,
    trigger,
    task: ({ dispatched, entry }) => dispatchCronRun(host, job, agentId, dispatched, entry),
  });
  return settleAdmission(admission);
}

/**
 * Request an automation run now, even when it is not due. Rejects unless the scheduler queued or
 * ran it (or one is already running): it can answer `ok` without running. When the Gateway reports
 * a run id, the task keeps the scribe slot until that run finishes.
 */
export function runScribeNow(
  host: ScribeHost,
  job: ScribeJob,
  options: ScribeRunOptions = {},
): Promise<ScribeRunAdmission> {
  const scribeId = options.scribeId ?? scribeIdFromJob(job);
  return classified(async () => {
    // A missing skill fails this run here, not in an agent turn that discovers it too late.
    await host.checkScribeSkill(scribeId);
    return requestScribeRun(
      host,
      job,
      scribeId,
      options.agentId,
      options.trigger ?? "manual",
    );
  });
}

async function dispatchCronRun(
  host: ScribeHost,
  job: ScribeJob,
  agentId: string | undefined,
  dispatched: ScribeRunDispatch["dispatched"],
  entry: ScribeQueueEntry,
): Promise<void> {
  // Before the run starts, for the saved-record total fallback in the Scribes page.
  entry.recordTotalBefore = await readRecordTotal(host, agentId ?? job.agentId);
  const answer = await host.request(SCRIBE_RPC.cronRun, { id: job.id, mode: "force" });
  const reason = isRecord(answer) && typeof answer.reason === "string" ? answer.reason : "";
  if (
    !isRecord(answer) ||
    (answer.enqueued !== true && answer.ran !== true && answer.reason !== "already-running")
  ) {
    if (isIdleOnlyRefusal(reason)) {
      if (entry.trigger === "manual") {
        await dispatchManualIdleFallback(host, job, agentId, entry, reason, dispatched);
        return;
      }
      entry.degraded = { kind: "idle-only-blocked", hostReason: reason };
      throw new ScribeActionError(t("sag.scribes.refusals.notIdle"));
    }
    throw new ScribeActionError(
      t(
        RUN_REFUSALS.has(reason)
          ? `sag.scribes.refusals.${reason}`
          : "sag.scribes.refusals.other",
      ),
    );
  }
  dispatched();
  if (answer.reason === "already-running") {
    // Another run of this automation holds the lane; the before total is not this run's and a
    // difference would count that run's writes. Wait for it, but leave saves uncounted.
    entry.recordTotalBefore = undefined;
    await waitForJobIdle(host, job.id, agentId);
    return;
  }
  if (answer.finished === true) {
    entry.recordTotalAfter = await readRecordTotal(host, agentId ?? job.agentId);
    return;
  }
  const runId = typeof answer.runId === "string" ? answer.runId : undefined;
  if (runId) {
    await waitForCronRun(host, job.id, runId);
    // After the run reached a terminal entry: the record-total fallback for the Scribes page.
    entry.recordTotalAfter = await readRecordTotal(host, agentId ?? job.agentId);
  }
}

// A manual run refused by the host's idle-only gate keeps the slot and runs the same scribe
// directly in its conversation. Automatic runs never take this path.
async function dispatchManualIdleFallback(
  host: ScribeHost,
  job: ScribeJob,
  agentId: string | undefined,
  entry: ScribeQueueEntry,
  hostReason: string,
  dispatched: ScribeRunDispatch["dispatched"],
): Promise<void> {
  const sessionKey = job.sessionKey;
  const message = job.payload?.message;
  if (!sessionKey || typeof message !== "string" || !message.trim()) {
    entry.degraded = { kind: "idle-only-blocked", hostReason };
    throw new ScribeActionError(t("sag.scribes.refusals.notIdle"));
  }
  entry.degraded = { kind: "idle-only-chat-fallback", hostReason };
  const effectiveAgentId = agentId ?? job.agentId;
  let answer: unknown;
  try {
    answer = await host.request(SCRIBE_RPC.chatSend, {
      sessionKey,
      ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
      message,
      idempotencyKey: `manual:${entry.id}`,
    });
  } catch {
    entry.degraded = { kind: "idle-only-blocked", hostReason };
    throw new ScribeActionError(t("sag.scribes.refusals.notIdle"));
  }
  dispatched();
  const runId = isRecord(answer) && typeof answer.runId === "string" ? answer.runId : undefined;
  if (runId) {
    await waitForAgentRun(host, runId);
    entry.recordTotalAfter = await readRecordTotal(host, effectiveAgentId);
  }
}

// Wait for a Gateway-reported manual cron run to reach a terminal entry. Errors mean the host
// cannot report completion; release the slot rather than wedging the queue.
async function waitForCronRun(host: ScribeHost, jobId: string, runId: string): Promise<void> {
  const deadline = Date.now() + SCRIBE_RUN_WAIT_LIMIT_MS;
  while (Date.now() < deadline) {
    try {
      const result = await host.request<{
        entries?: Array<{ status?: string; completionStatus?: string }>;
      }>(SCRIBE_RPC.cronRuns, { scope: "job", id: jobId, runId, limit: 1, view: "summary" });
      const entry = result?.entries?.[0];
      if (entry && (entry.status !== undefined || entry.completionStatus !== undefined)) {
        return;
      }
    } catch {
      return;
    }
    await sleep(SCRIBE_RUN_POLL_MS);
  }
}

// Wait until the job's in-flight marker clears. A job the host does not report is treated as idle.
async function waitForJobIdle(
  host: ScribeHost,
  jobId: string,
  agentId: string | undefined,
): Promise<void> {
  const deadline = Date.now() + SCRIBE_RUN_WAIT_LIMIT_MS;
  while (Date.now() < deadline) {
    try {
      const result = await host.request<{ jobs?: unknown[] }>(SCRIBE_RPC.cronList, {
        ...(agentId ? { agentId } : {}),
        includeDisabled: true,
        limit: 200,
      });
      const job = (result?.jobs ?? []).find(
        (row) => isRecord(row) && row.id === jobId,
      );
      if (!isRecord(job) || !isRecord(job.state) || job.state.runningAtMs === undefined) {
        return;
      }
    } catch {
      return;
    }
    await sleep(SCRIBE_RUN_POLL_MS);
  }
}

// Wait for a once run's chat turn to end. A host without agent.wait releases the slot immediately.
async function waitForAgentRun(host: ScribeHost, runId: string): Promise<void> {
  const deadline = Date.now() + SCRIBE_RUN_WAIT_LIMIT_MS;
  while (Date.now() < deadline) {
    let answer: unknown;
    try {
      answer = await host.request(SCRIBE_RPC.agentWait, {
        runId,
        timeoutMs: AGENT_WAIT_TIMEOUT_MS,
      });
    } catch {
      return;
    }
    const status =
      isRecord(answer) && typeof answer.status === "string" ? answer.status : undefined;
    if (status !== "timeout" && status !== "pending") {
      return;
    }
  }
}

/** Disable or enable the automation; rejected if it changed since it was read. */
export function setScribePaused(host: ScribeHost, job: ScribeJob, paused: boolean) {
  return classified(() =>
    host.request(SCRIBE_RPC.cronUpdate, {
      id: job.id,
      patch: { enabled: !paused },
      ...(job.configRevision ? { expectedConfigRevision: job.configRevision } : {}),
    }),
  );
}

/**
 * Whether the page brings this scribe's automation up to date on its own, in place:
 * - more than one automation of this agent has its declaration key,
 * - it runs in its conversation's own session instead of a fresh child session per run (only the
 *   shape earlier setups generated, its own creating conversation, counts), or
 * - its run message is an unedited one an earlier version generated. An edited one never counts;
 *   the page offers it as an update instead.
 * Missing or running scribes wait: an update must not race a repair or a run in progress. A
 * turn-created automation waits for the administrator's upgrade (`needsUpgrade`).
 */
export function needsUpdate(snapshot: ScribeSnapshot) {
  const { job, runMessage } = snapshot;
  if (!job || !snapshot.session || snapshot.status === "missing" || job.state.runningAtMs) {
    return false;
  }
  // An automation changed to another payload kind is the owner's own; an update would replace
  // its behavior with the scribe's agent turn.
  if (!snapshot.jobs.every((entry) => entry.payload?.kind === "agentTurn")) {
    return false;
  }
  if (snapshot.jobs.some(isTurnCreated)) {
    return false;
  }
  return (
    snapshot.jobs.length > 1 ||
    (Boolean(job.sessionKey) && job.sessionTarget === `session:${job.sessionKey}`) ||
    runMessage?.state === "outdated"
  );
}

/**
 * Bring the scribe's automation up to date: an administrator's automation in its conversation,
 * each run in a fresh session, with `runMessage` (the job's own message by default, an unedited
 * earlier one becoming the current one), or moved to `schedule` with the run message that
 * schedule takes. A disabled automation stays disabled.
 */
export async function updateScribe(
  host: ScribeHost,
  snapshot: ScribeSnapshot,
  job: ScribeJob,
  agentId: string,
  change: { runMessage?: string; schedule?: ScribeJob["schedule"] } = {},
) {
  return classified(async () => {
    const { schedule } = change;
    const saved = job.payload?.message;
    const runMessage =
      change.runMessage ??
      (schedule && saved
        ? rescheduledRunMessage(snapshot.scribe.id, saved, job.schedule, schedule)
        : keptRunMessage(snapshot, job));
    await declareScribe(host, snapshot, agentId, {
      schedule: schedule ?? job.schedule,
      runMessage,
      saved: savedOptions(job),
    });
  });
}

/** Turn the scribe off: remove its automation and keep its conversation. */
export function turnOffScribe(host: ScribeHost, job: ScribeJob) {
  return classified(() =>
    host.request(SCRIBE_RPC.cronRemove, {
      id: job.id,
      ...(job.configRevision ? { expectedConfigRevision: job.configRevision } : {}),
    }),
  );
}
