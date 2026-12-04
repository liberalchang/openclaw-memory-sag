/** The scribes this plugin can start, their options, and the readable prompts that start, run and repair them. */
export type ScribeId = "claim-consolidation" | "conversations" | "granola" | "mail" | "memory" | "slack";
export type ScribeMode = "once" | "ongoing";
export type ConversationScope = "active" | "all";
export type ConversationSince = "30d" | "90d" | "all" | "today";
export type MemorySource = "memory-md" | "daily-notes" | "dreams";
/** Granola meetings to learn from: the owner's own, or every meeting the account can read. */
export type GranolaMeetings = "mine" | "all";
export type GranolaSince = "7d" | "30d" | "today";
export type SlackSince = "7d" | "30d" | "today";
export type MailSince = "7d" | "30d" | "today";
export type ReviewSchedule = typeof REVIEW_WEEKLY_SCHEDULE | typeof REVIEW_NIGHTLY_SCHEDULE;
/** The icon glyph name; the Scribes view (Task 6b) maps it to `icons.ts`. */
export type ScribeIcon = string;
/** Dialog choices for each scribe; the prompts spell them out as settings. */
export type ScribeOptions = {
    "claim-consolidation": {
        schedule: ReviewSchedule;
    };
    conversations: {
        scope: ConversationScope;
        since: ConversationSince;
        schedule?: string;
    };
    granola: {
        meetings: GranolaMeetings;
        since: GranolaSince;
        schedule?: string;
    };
    /** `sent` also lists threads with mail the owner sent, not only mail they received. */
    mail: {
        since: MailSince;
        sent: boolean;
        schedule?: string;
    };
    memory: {
        sources: MemorySource[];
        schedule?: string;
    };
    /**
     * `userToken` also reads the channels the owner's Slack user token can access; `dms` also reads
     * direct messages and group DMs.
     */
    slack: {
        since: SlackSince;
        userToken: boolean;
        dms: boolean;
        schedule?: string;
    };
};
/** One start's choices: the scribe, once or ongoing, its options and the operator's time zone. */
export type ScribeSetup<Id extends ScribeId = ScribeId> = {
    scribe: Id;
    mode: ScribeMode;
    options: ScribeOptions[Id];
    timezone: string;
};
/**
 * A plugin a scribe needs: its id, display name and its Plugins page path. A channel plugin also
 * names its channel, whose account must be configured and running, and the Control UI path where
 * that account is connected.
 */
export type ScribePlugin = {
    id: string;
    name: string;
    catalogPath: string;
    channel?: {
        id: string;
        accountPath: string;
    };
    /**
     * For a plugin that only guides a command-line tool: what the page can't read and each run
     * checks first instead (the tool's sign-in and linked accounts).
     */
    checkedByRun?: string;
};
/** A skill this plugin ships for its scribes; each has a "Scribe runs" section. */
export type ScribeSkill = "sag-claim-consolidation" | "sag-ingest" | "sag-meeting-ingest" | "sag-source-ingest";
/** Static description of one scribe, shared by the list, detail and start dialog. */
export type ScribeDefinition = {
    id: ScribeId;
    title: string;
    skill: ScribeSkill;
    icon: ScribeIcon;
    tone: "blue" | "teal" | "green" | "amber";
    /** Plugin whose tools the scribe reads its source through; the page checks it is connected. */
    plugin?: ScribePlugin;
    modes: readonly ScribeMode[];
};
/** Schedule an ongoing conversations scribe uses: daily at 4:00 AM in the operator's timezone. */
export declare const CONVERSATIONS_SCHEDULE = "0 4 * * *";
/** Schedule an ongoing Memory scribe uses: daily at 4:15 AM, after that day's conversations run. */
export declare const MEMORY_SCHEDULE = "15 4 * * *";
/** Schedule an ongoing Granola scribe uses: weekdays at 10 AM, 2 PM and 6 PM. */
export declare const GRANOLA_SCHEDULE = "0 10,14,18 * * 1-5";
/** Schedule an ongoing Slack scribe uses: weekdays at 9:30 AM, 1:30 PM and 5:30 PM. */
export declare const SLACK_SCHEDULE = "30 9,13,17 * * 1-5";
/** Schedule an ongoing Mail scribe uses: weekdays at 8 AM, 12 PM and 4 PM. */
export declare const MAIL_SCHEDULE = "0 8,12,16 * * 1-5";
/** Default review schedule: Sundays at 3:45 AM in the operator's timezone. */
export declare const REVIEW_WEEKLY_SCHEDULE = "45 3 * * 0";
/** Nightly review schedule: 3:45 AM, after the default 3:30 AM maintenance relink. */
export declare const REVIEW_NIGHTLY_SCHEDULE = "45 3 * * *";
export declare const SCRIBES: readonly ScribeDefinition[];
/** Catalog entry for `id`, or undefined for an unknown id. */
export declare const scribeById: (id: string) => ScribeDefinition | undefined;
/** Display name of a scribe's conversation; the page finds the session by it. */
export declare const scribeLabel: (scribe: ScribeDefinition) => string;
/** Name of the automation an ongoing scribe runs on. */
export declare const scribeAutomationName: (scribe: ScribeDefinition) => string;
/** declarationKey of the one automation an ongoing scribe has per agent. */
export declare const scribeDeclarationKey: (id: ScribeId) => string;
/**
 * Session target of a scribe's automation: each run is a fresh child session of the scribe's
 * conversation, with its memory access and workspace, so it reads the current skills instead of
 * earlier runs' history.
 */
export declare const SCRIBE_SESSION_TARGET = "current";
/**
 * chat.send idempotency key for one once-run attempt in one session. A scribe reuses its
 * conversation across starts, so each attempt (one dialog) gets its own key; retries within
 * the attempt stay deduplicated.
 */
export declare const setupIdempotencyKey: (id: ScribeId, sessionKey: string, attempt: string) => string;
/**
 * Default dialog choices: conservative (weekly review; active conversations, last 30 days; the
 * owner's Granola meetings, last 7 days; Gmail from the last 7 days with the owner's sent mail;
 * Slack channels the bot is in, last 7 days, without the user token or direct messages).
 */
export declare function defaultOptions<Id extends ScribeId>(id: Id): ScribeOptions[Id];
/** One start's choices. A once scribe carries no schedule. */
export declare function scribeSetup<Id extends ScribeId>(id: Id, mode: ScribeMode, options: ScribeOptions[Id], timezone?: string): ScribeSetup<Id>;
/** Schedules Change schedule offers an ongoing scribe by name; any other is a custom one. */
export declare const SCHEDULE_CHOICES: Partial<Record<ScribeId, readonly string[]>>;
/** An offered cron schedule in words ("weekly, Sundays at 3:45 AM"); undefined for any other. */
export declare const scheduleWords: (expr: string) => string | undefined;
/**
 * Wording a run message is generated from; earlier releases generated some of it differently.
 * `work` and `counts` replace a scribe's current work step and closing counts; `rules` are a
 * scribe's extra closing rules after the failure rule; `amounts` adds how much a scheduled
 * consolidation, Granola, Mail or Slack run takes on to its settings.
 */
export type RunWording = {
    access: string;
    /** Access wording for a scribe that differs from the shared one. */
    accessFor?: Partial<Record<ScribeId, string>>;
    /** Work steps that differ from the historical baseline; the current wording carries all. */
    work?: Partial<Record<ScribeId, string>>;
    counts?: Partial<Record<ScribeId, string>>;
    rules?: Partial<Record<ScribeId, string>>;
    /** Prefix the missing-external-skill guard released in 0.2.4, for recognizing its messages. */
    guard?: true;
    amounts?: true;
};
/**
 * Every wording a released run message was generated from, oldest first; the last is current.
 * Add the replaced wording here whenever a change alters generated run messages, so the Scribes
 * page can recognize an unedited earlier message and upgrade it.
 */
export declare const RUN_WORDINGS: readonly RunWording[];
/**
 * The message an ongoing scribe's automation sends each run: the work settings, the work step
 * and the closing line. Editing it on the automation changes what later runs do.
 */
export declare function runPrompt(setup: ScribeSetup, wording?: RunWording, amounts?: boolean): string;
/**
 * The message the page sends to run a scribe once: what it does, its settings as bullets, and
 * numbered steps that do the work in this turn. Never includes vault content. An ongoing scribe
 * sends no setup message: the page declares its automation with the run message itself.
 */
export declare function setupPrompt(setup: ScribeSetup): string;
/** The scribes whose settings an administrator can change once started: which sources they read. */
export declare const EDITABLE_SETTINGS: ReadonlySet<ScribeId>;
/** The editable settings in the page's words, or undefined for a scribe without any. */
export declare function settingsSummary(options: ScribeOptions[ScribeId]): string | undefined;
/**
 * How an ongoing scribe's run message compares with the one Knowledge generates now.
 * - current: it is the current generated message, generated from `options`.
 * - custom: it differs from every generated message, and nothing in it is wording Knowledge has
 *   since replaced.
 * - outdated: an earlier version generated it unchanged from `options`; `current` replaces it.
 * - differs: it differs from every generated message and still carries wording Knowledge has since
 *   replaced, or keeps the current work step without a run amount the current wording adds, so new run instructions are available (the plugin can't tell who changed it). An update
 *   is available); `current` is what resetting it applies, for the settings the message names
 *   (the defaults when it names none Knowledge generates).
 */
export type RunMessageCheck = {
    state: "current";
    options: ScribeOptions[ScribeId];
} | {
    state: "outdated";
    current: string;
    options: ScribeOptions[ScribeId];
} | {
    state: "custom";
} | {
    state: "differs";
    current: string;
};
/** The part of an automation's schedule a run message check reads. */
export type RunSchedule = {
    kind: string;
    expr?: string;
};
/** Compare a scribe automation's run message with every message each version generated. */
export declare function checkRunMessage(id: ScribeId, message: string, schedule?: RunSchedule): RunMessageCheck;
/**
 * The run message an automation moving from `from` to `to` should carry. Only a consolidation
 * message names run amounts by schedule: one Knowledge generated, now or earlier, becomes the
 * current one for the new schedule (without amounts on a custom schedule). Any other is kept.
 */
export declare function rescheduledRunMessage(id: ScribeId, message: string, from: RunSchedule, to: RunSchedule): string;
//# sourceMappingURL=catalog.d.ts.map