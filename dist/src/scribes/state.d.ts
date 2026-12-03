/** Gateway reads that find each scribe's conversation and automation, and the state derived from them. */
import { type RunMessageCheck, type ScribeDefinition } from "./catalog.js";
import type { ScribeRequest } from "./host.js";
export type ScribeStatus = "available" | "starting" | "on" | "attention" | "paused" | "failing" | "done" | "missing";
/** The session row fields the Scribes view reads. */
export type ScribeSession = {
    key: string;
    sessionId?: string;
    displayName?: string;
    agentId?: string;
    archived?: boolean;
    createdAt?: number;
    model?: string;
    status?: string;
};
/** The cron job fields the Scribes view reads and patches. */
export type ScribeJob = {
    id: string;
    declarationKey?: string;
    agentId?: string;
    enabled: boolean;
    configRevision?: string;
    sessionTarget?: string;
    /** The conversation that created the automation; a `current` job runs as its child. */
    sessionKey?: string;
    schedule: {
        kind: string;
        expr?: string;
        tz?: string;
        everyMs?: number;
        at?: string;
    };
    failureAlert?: false | {
        after?: number;
    };
    /**
     * Whose authority its runs use: `trusted` for an automation an administrator wrote, `account`
     * for one an agent turn created, which can't read channels on a schedule.
     */
    scheduledToolPolicy?: {
        mode?: string;
    };
    /** The run message is the prompt each scheduled run receives; other fields are run options. */
    payload?: {
        kind: string;
        message?: string;
    } & Record<string, unknown>;
    activeHours?: unknown;
    pacing?: unknown;
    idleOnly?: boolean;
    trigger?: unknown;
    delivery?: unknown;
    createdAtMs?: number;
    state: {
        nextRunAtMs?: number;
        runningAtMs?: number;
        lastRunAtMs?: number;
        lastRunStatus?: "ok" | "error" | "skipped";
        lastError?: string;
        lastDurationMs?: number;
        consecutiveErrors?: number;
        autoDisabled?: {
            reason: string;
        };
    };
};
/** One cron run history entry, as cron.runs returns it. */
export type ScribeRun = {
    ts: number;
    runAtMs?: number;
    status?: "ok" | "error" | "skipped";
    completionStatus?: "succeeded" | "failed" | "unknown";
    summary?: string;
    error?: string;
    durationMs?: number;
    model?: string;
    usage?: {
        total_tokens?: number;
    };
    /** The run's id; `cron.history` reads its transcript by it, after its session is cleaned up. */
    runId?: string;
    /** The session the run executed in; a `current` job runs each time in a new one. */
    sessionKey?: string;
    sessionId?: string;
};
/** The `Scribe status: <state> — <sentence>` line every scribe turn ends with. */
export type ScribeResult = {
    state: "on" | "done" | "failed" | "needs-attention";
    summary: string;
};
/** Everything the list and detail show for one scribe. */
export type ScribeSnapshot = {
    scribe: ScribeDefinition;
    status: ScribeStatus;
    session?: ScribeSession;
    /** The automation shown: the one in the scribe's conversation, or another when none is. */
    job?: ScribeJob;
    /** Every automation of this agent with the scribe's declaration key, `job` included. */
    jobs: ScribeJob[];
    /** The last run's status line: a scheduled or Run now run, or a once run's answer. */
    result?: ScribeResult;
    savedRecords?: {
        count: number;
        kind: "claims" | "records";
        morePossible: boolean;
    };
    /**
     * Set when a completed run's saves could not be counted: this plugin's `session_activity`
     * output does not expose the per-run write projection the official page used. Task 6b may hide
     * the saves line when this is set instead of showing "Couldn't check what was saved".
     */
    savedRecordsUnavailable?: true;
    /** How the automation's run message compares with the one Knowledge generates now. */
    runMessage?: RunMessageCheck;
};
/**
 * An automation an agent turn created: its runs use that turn's account authority, which can't
 * read channels such as Slack on a schedule, and an administrator's edit can't widen it.
 */
export declare const isTurnCreated: (job: ScribeJob) => boolean;
/** Whether declaring the scribe again replaces an automation an agent turn created. */
export declare const replacesTurnCreated: (snapshot: ScribeSnapshot) => boolean;
/**
 * Whether the scribe still runs on an automation an agent turn created, which the administrator
 * upgrades by choice: the replacement can't carry over the model account recorded on it (the page
 * can't read it), so its runs use the upgrading administrator's, and a rejected replacement leaves
 * no automation. The page never replaces one on its own.
 */
export declare const needsUpgrade: (snapshot: ScribeSnapshot) => boolean;
/**
 * Whether a plugin a scribe needs can be used: not installed, turned off, installed but not
 * signed in to its service (for a channel plugin: no configured, running default account), or
 * ready.
 */
export type PluginReadiness = "missing" | "disabled" | "needs-sign-in" | "ready";
/** Readiness of the plugin `scribe` needs; undefined when it needs none or it was not read. */
export declare const neededPluginState: (scribe: ScribeDefinition, detection: ScribeDetection) => PluginReadiness | undefined;
/** Cheap facts for the Available rows. Absent fields could not be read. */
export type ScribeDetection = {
    activeConversations?: number;
    archivedConversations?: number;
    /** MEMORY.md in the agent workspace: null when it does not exist. */
    memoryFile?: {
        size?: number;
    } | null;
    /** Readiness of the plugins scribes need, by plugin id. */
    plugins?: Record<string, PluginReadiness>;
    /**
     * Which tokens a channel plugin's default account has usable, by plugin id. A field the
     * account did not report is absent, and so is a plugin that could not be read.
     */
    tokens?: Record<string, AccountTokens>;
};
/** Whether a channel account has a usable bot token and user token. */
export type AccountTokens = {
    bot?: boolean;
    user?: boolean;
};
/** The Gateway access scribe reads need: the page host's authenticated request. */
export type ScribeReader = {
    request: ScribeRequest;
};
/**
 * The last `Scribe status:` line in one reply or run summary. Bold, code and quote marks are
 * ignored; underscores only at the line's ends, so names like `America/Los_Angeles` survive.
 */
export declare function statusFromText(text: string): ScribeResult | undefined;
/**
 * The conversation a scribe automation belongs to: the session a `session:<key>` job runs in, or
 * the conversation a `current` job runs as a child of.
 */
export declare function jobConversationKey(job: ScribeJob): string | undefined;
/** Load every scribe's conversation, automation and last status line for one agent. */
export declare function loadScribes(host: ScribeReader, agentId: string): Promise<ScribeSnapshot[]>;
/** Recent runs of a scribe's automation, newest first. */
export declare function loadRuns(host: ScribeReader, job: ScribeJob, agentId: string, limit?: number): Promise<ScribeRun[]>;
/** Facts the Available rows can show honestly. Failed reads leave their fields out. */
export declare function detectSources(host: ScribeReader, agentId: string): Promise<ScribeDetection>;
//# sourceMappingURL=state.d.ts.map