/** The scribes this plugin can start, their options, and the readable prompts that start, run and repair them. */
export type ScribeId =
  | "claim-consolidation"
  | "conversations"
  | "granola"
  | "mail"
  | "memory"
  | "slack";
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
  "claim-consolidation": { schedule: ReviewSchedule };
  conversations: { scope: ConversationScope; since: ConversationSince; schedule?: string };
  granola: { meetings: GranolaMeetings; since: GranolaSince; schedule?: string };
  /** `sent` also lists threads with mail the owner sent, not only mail they received. */
  mail: { since: MailSince; sent: boolean; schedule?: string };
  memory: { sources: MemorySource[]; schedule?: string };
  /**
   * `userToken` also reads the channels the owner's Slack user token can access; `dms` also reads
   * direct messages and group DMs.
   */
  slack: { since: SlackSince; userToken: boolean; dms: boolean; schedule?: string };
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
  channel?: { id: string; accountPath: string };
  /**
   * For a plugin that only guides a command-line tool: what the page can't read and each run
   * checks first instead (the tool's sign-in and linked accounts).
   */
  checkedByRun?: string;
};

/** A skill this plugin ships for its scribes; each has a "Scribe runs" section. */
export type ScribeSkill =
  | "sag-claim-consolidation"
  | "sag-ingest"
  | "sag-meeting-ingest"
  | "sag-source-ingest";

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
export const CONVERSATIONS_SCHEDULE = "0 4 * * *";
/** Schedule an ongoing Memory scribe uses: daily at 4:15 AM, after that day's conversations run. */
export const MEMORY_SCHEDULE = "15 4 * * *";
/** Schedule an ongoing Granola scribe uses: weekdays at 10 AM, 2 PM and 6 PM. */
export const GRANOLA_SCHEDULE = "0 10,14,18 * * 1-5";
/** Schedule an ongoing Slack scribe uses: weekdays at 9:30 AM, 1:30 PM and 5:30 PM. */
export const SLACK_SCHEDULE = "30 9,13,17 * * 1-5";
/** Schedule an ongoing Mail scribe uses: weekdays at 8 AM, 12 PM and 4 PM. */
export const MAIL_SCHEDULE = "0 8,12,16 * * 1-5";
/** Default review schedule: Sundays at 3:45 AM in the operator's timezone. */
export const REVIEW_WEEKLY_SCHEDULE = "45 3 * * 0";
/** Nightly review schedule: 3:45 AM, after the default 3:30 AM maintenance relink. */
export const REVIEW_NIGHTLY_SCHEDULE = "45 3 * * *";

export const SCRIBES: readonly ScribeDefinition[] = [
  {
    id: "claim-consolidation",
    title: "Knowledge Consolidation",
    skill: "sag-claim-consolidation",
    icon: "link",
    tone: "blue",
    modes: ["ongoing"],
  },
  {
    id: "conversations",
    title: "Learn from conversations",
    skill: "sag-ingest",
    icon: "messageSquare",
    tone: "teal",
    modes: ["ongoing", "once"],
  },
  {
    id: "granola",
    title: "Learn from Granola",
    skill: "sag-meeting-ingest",
    icon: "calendarClock",
    tone: "green",
    plugin: { id: "granola", name: "Granola", catalogPath: "openclaw/granola" },
    modes: ["ongoing", "once"],
  },
  {
    id: "mail",
    title: "Learn from Mail",
    skill: "sag-source-ingest",
    icon: "mail",
    tone: "amber",
    plugin: {
      id: "composio",
      name: "Composio",
      catalogPath: "composio/composio",
      checkedByRun: "the Composio CLI's sign-in and its Gmail link",
    },
    modes: ["ongoing", "once"],
  },
  {
    id: "memory",
    title: "Learn from Memory",
    skill: "sag-ingest",
    icon: "brain",
    tone: "amber",
    modes: ["once", "ongoing"],
  },
  {
    id: "slack",
    title: "Learn from Slack",
    skill: "sag-source-ingest",
    icon: "hash",
    tone: "blue",
    plugin: {
      id: "slack",
      name: "Slack",
      catalogPath: "openclaw/slack",
      channel: { id: "slack", accountPath: "settings/channels" },
    },
    modes: ["ongoing", "once"],
  },
];

/** Catalog entry for `id`, or undefined for an unknown id. */
export const scribeById = (id: string) => SCRIBES.find((scribe) => scribe.id === id);
/** Display name of a scribe's conversation; the page finds the session by it. */
export const scribeLabel = (scribe: ScribeDefinition) => `Scribe · ${scribe.title}`;
/** Name of the automation an ongoing scribe runs on. */
export const scribeAutomationName = (scribe: ScribeDefinition) =>
  `Knowledge scribe · ${scribe.title}`;
/** declarationKey of the one automation an ongoing scribe has per agent. */
export const scribeDeclarationKey = (id: ScribeId) => `knowledge:scribe:${id}`;
/**
 * Session target of a scribe's automation: each run is a fresh child session of the scribe's
 * conversation, with its memory access and workspace, so it reads the current skills instead of
 * earlier runs' history.
 */
export const SCRIBE_SESSION_TARGET = "current";
/**
 * chat.send idempotency key for one once-run attempt in one session. A scribe reuses its
 * conversation across starts, so each attempt (one dialog) gets its own key; retries within
 * the attempt stay deduplicated.
 */
export const setupIdempotencyKey = (id: ScribeId, sessionKey: string, attempt: string) =>
  `knowledge:scribe:${id}:${sessionKey}:${attempt}`;

/**
 * Default dialog choices: conservative (weekly review; active conversations, last 30 days; the
 * owner's Granola meetings, last 7 days; Gmail from the last 7 days with the owner's sent mail;
 * Slack channels the bot is in, last 7 days, without the user token or direct messages).
 */
export function defaultOptions<Id extends ScribeId>(id: Id): ScribeOptions[Id] {
  const defaults: ScribeOptions = {
    "claim-consolidation": { schedule: REVIEW_WEEKLY_SCHEDULE },
    conversations: { scope: "active", since: "30d", schedule: CONVERSATIONS_SCHEDULE },
    granola: { meetings: "mine", since: "7d", schedule: GRANOLA_SCHEDULE },
    mail: { since: "7d", sent: true, schedule: MAIL_SCHEDULE },
    memory: {
      sources: ["memory-md", "daily-notes"],
      schedule: MEMORY_SCHEDULE,
    },
    slack: { since: "7d", userToken: false, dms: false, schedule: SLACK_SCHEDULE },
  };
  return defaults[id];
}

/** One start's choices. A once scribe carries no schedule. */
export function scribeSetup<Id extends ScribeId>(
  id: Id,
  mode: ScribeMode,
  options: ScribeOptions[Id],
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): ScribeSetup<Id> {
  // A once run has no schedule; an undefined key never reaches the prompt.
  const opts =
    mode === "once" && "schedule" in options ? { ...options, schedule: undefined } : options;
  return { scribe: id, mode, options: opts, timezone };
}

// The schedules the dialog offers, in words.
const SCHEDULE_WORDS: Record<string, string> = {
  [REVIEW_WEEKLY_SCHEDULE]: "weekly, Sundays at 3:45 AM",
  [REVIEW_NIGHTLY_SCHEDULE]: "nightly at 3:45 AM",
  [CONVERSATIONS_SCHEDULE]: "daily at 4:00 AM",
  [MEMORY_SCHEDULE]: "daily at 4:15 AM",
  [GRANOLA_SCHEDULE]: "weekdays at 10:00 AM, 2:00 PM and 6:00 PM",
  [SLACK_SCHEDULE]: "weekdays at 9:30 AM, 1:30 PM and 5:30 PM",
  [MAIL_SCHEDULE]: "weekdays at 8:00 AM, 12:00 PM and 4:00 PM",
};
const SINCE_WORDS: Record<ConversationSince, string> = {
  "30d": "from the last 30 days",
  "90d": "from the last 90 days",
  all: "from any time",
  today: "from today on (new conversations only)",
};
const GRANOLA_SINCE_WORDS: Record<GranolaSince, string> = {
  "7d": "from the last 7 days",
  "30d": "from the last 30 days",
  today: "from today on (new meetings only)",
};
const GRANOLA_MEETING_WORDS: Record<GranolaMeetings, string> = {
  mine: "the owner's (recorded by them or with them invited)",
  all: "every meeting the Granola account can read, including notes others shared",
};
const SLACK_SINCE_WORDS: Record<SlackSince, string> = {
  "7d": "from the last 7 days",
  "30d": "from the last 30 days",
  today: "from today on (new messages only)",
};
const MAIL_SINCE_WORDS: Record<MailSince, string> = {
  "7d": "from the last 7 days",
  "30d": "from the last 30 days",
  today: "from today on (new mail only)",
};
const MAIL_SENT_WORDS = {
  off: "list only threads with mail the owner received; the owner's replies in them are still read.",
  on: "also list threads with mail the owner sent, so their own requests and promises are read.",
} as const;
const SLACK_USER_TOKEN_WORDS = {
  off: "not used; read only channels the Slack bot is a member of.",
  on: "also read every channel the owner's Slack user token can access, when one is configured.",
} as const;
const SLACK_DM_WORDS = {
  off: "skipped.",
  on: "included.",
} as const;
const MEMORY_WORDS: Record<MemorySource, string> = {
  "memory-md": "MEMORY.md",
  "daily-notes": "daily notes (memory/YYYY-MM-DD.md)",
  dreams: "the Dreaming diary (DREAMS.md)",
};

/** Schedules Change schedule offers an ongoing scribe by name; any other is a custom one. */
export const SCHEDULE_CHOICES: Partial<Record<ScribeId, readonly string[]>> = {
  "claim-consolidation": [REVIEW_WEEKLY_SCHEDULE, REVIEW_NIGHTLY_SCHEDULE],
  conversations: [CONVERSATIONS_SCHEDULE],
  memory: [MEMORY_SCHEDULE],
  granola: [GRANOLA_SCHEDULE],
  mail: [MAIL_SCHEDULE],
};
/** An offered cron schedule in words ("weekly, Sundays at 3:45 AM"); undefined for any other. */
export const scheduleWords = (expr: string): string | undefined => SCHEDULE_WORDS[expr];

// "a, b and c".
const listWords = (items: string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "none");

/**
 * Timelines and pages one Knowledge Consolidation run takes on. A weekly run does more, within
 * the scheduler's 60-minute ceiling for an agent turn without its own timeout.
 */
const CONSOLIDATION_AMOUNTS: Record<ReviewSchedule, { timelines: number; pages: number }> = {
  [REVIEW_WEEKLY_SCHEDULE]: { timelines: 15, pages: 6 },
  [REVIEW_NIGHTLY_SCHEDULE]: { timelines: 10, pages: 5 },
};
/** Meetings one scheduled Learn from Granola run ingests, within the same 60-minute ceiling. */
const GRANOLA_MEETINGS_PER_RUN = 4;
/** Channels with new messages one scheduled Learn from Slack run ingests, within the same ceiling. */
const SLACK_CHANNELS_PER_RUN = 6;
/**
 * Gmail threads one scheduled Learn from Mail run ingests, and the most it triages to find them,
 * within the same ceiling.
 */
const MAIL_THREADS_PER_RUN = 10;
const MAIL_TRIAGE_PER_RUN = 80;
/** How a settings line naming a scheduled run's amount begins. */
const EACH_RUN = "Each run:";

// The settings a scribe's work reads: conversations, Granola meetings, Gmail threads, Memory
// files, Slack channels and how much a scheduled run takes on. Schedules are separate.
// `amounts: false` leaves them out, as for a consolidation automation on a custom schedule.
function workSettings(setup: ScribeSetup, wording = CURRENT_WORDING, amounts = true) {
  const { options } = setup;
  const scheduled = amounts && wording.amounts && setup.mode === "ongoing";
  if ("scope" in options) {
    const which = options.scope === "all" ? "active and archived" : "active only";
    return [`Conversations: ${which}, ${SINCE_WORDS[options.since] ?? options.since}.`];
  }
  if ("meetings" in options) {
    const since = GRANOLA_SINCE_WORDS[options.since] ?? options.since;
    return [
      `Granola meetings: ${GRANOLA_MEETING_WORDS[options.meetings]}, ${since}.`,
      ...(scheduled ? [`${EACH_RUN} ingest ${GRANOLA_MEETINGS_PER_RUN} meetings.`] : []),
    ];
  }
  if ("sources" in options) {
    return [
      `Memory files: ${listWords(options.sources.map((source) => MEMORY_WORDS[source]))}.`,
      ...(setup.mode === "ongoing"
        ? [
            "Each scheduled run re-reads these files and syncs only items that are not already stored; repeat runs are idempotent.",
          ]
        : []),
    ];
  }
  if ("sent" in options) {
    return [
      `Gmail threads: the Gmail account linked in Composio, ${MAIL_SINCE_WORDS[options.since] ?? options.since}, leaving out promotions, social and forums mail.`,
      `Sent mail: ${MAIL_SENT_WORDS[options.sent ? "on" : "off"]}`,
      ...(scheduled
        ? [
            `${EACH_RUN} ingest ${MAIL_THREADS_PER_RUN} threads, triaging at most ${MAIL_TRIAGE_PER_RUN}.`,
          ]
        : []),
    ];
  }
  if ("userToken" in options) {
    return [
      `Slack channels: every channel the Slack bot is a member of, ${SLACK_SINCE_WORDS[options.since] ?? options.since}.`,
      `Slack user token: ${SLACK_USER_TOKEN_WORDS[options.userToken ? "on" : "off"]}`,
      `Direct messages and group DMs: ${SLACK_DM_WORDS[options.dms ? "on" : "off"]}`,
      ...(scheduled
        ? [`${EACH_RUN} ingest ${SLACK_CHANNELS_PER_RUN} channels with new messages.`]
        : []),
    ];
  }
  // A once run carries no schedule, and a custom schedule has no amounts.
  const amount = scheduled ? CONSOLIDATION_AMOUNTS[options.schedule] : undefined;
  return amount
    ? [`${EACH_RUN} retire ${amount.timelines} written Timelines and review ${amount.pages} pages.`]
    : [];
}

// What the scribe does, and the skill that does the work.
const PURPOSE: Record<ScribeId, string> = {
  "claim-consolidation":
    "This scribe keeps Knowledge consolidated: it files each claim that names no page on the right page (creating pages for subjects that deserve one), retires duplicates and replaced claims, retires written Timelines, and reviews a few pages each run, folding outcomes into page State.",
  conversations:
    "This scribe reads the owner's conversations and saves the decisions, preferences, commitments and lessons in them to Knowledge.",
  granola:
    "This scribe reads the owner's Granola meetings through the Granola plugin and turns each one into a meeting page, updated people and project pages, and the decisions and commitments in it.",
  mail: "This scribe reads the owner's Gmail, read-only, through the Composio CLI, decides which threads are worth remembering (with the agent's decision model when one is set), and saves their decisions, commitments in both directions and news to Knowledge, keeping the people and projects in them up to date.",
  memory:
    "This scribe keeps this plugin's memory store in sync with the Memory files: each run reads them again and saves the durable facts, preferences, commitments and lessons that are not already stored, so the store is updated incrementally and repeat runs are idempotent. The Memory files themselves are left unchanged.",
  slack:
    "This scribe reads Slack channels through the Slack plugin's message actions and saves the decisions, commitments and project news discussed there to Knowledge, keeping the people and projects in them up to date.",
};

// The work step: the "Scribe runs" section of a skill this plugin ships, applied to the settings.
// Every scribe uses one of these skills; when memory-sag owns the memory slot, the host's
// knowledge-* skills are not loaded.
const WORK: Record<ScribeId, string> = {
  "claim-consolidation":
    'Follow every step of the "Scribe runs" section of the sag-claim-consolidation skill: link and retire unlinked claims, retire written Timelines, and review pages. Do each step even when no claim is left to link.',
  conversations:
    'Follow "Learn from conversations" in the "Scribe runs" section of the sag-ingest skill, for the conversations in the settings. Read only the conversations in the Settings scope and time range, and never change a conversation. If you read 0 conversations or find 0 durable items, report exactly that with 0 counts; never invent content.',
  granola:
    'Follow "Learn from Granola" in the "Scribe runs" section of the sag-meeting-ingest skill, for the Granola meetings in the settings.',
  mail: 'Follow "Learn from Mail" in the "Scribe runs" section of the sag-source-ingest skill, for the Gmail threads in the settings. Read Gmail only through the skill\'s gmail-read.mjs script; never send, draft, label, archive or delete mail.',
  memory:
    'Follow "Learn from Memory" in the "Scribe runs" section of the sag-ingest skill, for the Memory files in the settings. Every run must be idempotent: before saving each durable item, call sag_search to check whether it is already stored, and skip it when it is (sag_records reads a hit in full). Save new items with sag_remember, citing the file path and line; publish related pages, claims and relationships together with sag_publish_batch. Report how many items were saved and how many were skipped as already saved. Read only the files the settings name. Never change Memory files. If you read 0 files or find 0 durable items, report exactly that with 0 counts; never invent content.',
  slack:
    'Follow "Learn from Slack" in the "Scribe runs" section of the sag-source-ingest skill, for the Slack channels in the settings. Never post, react or change anything in Slack.',
};

// The work steps 0.2.4 and earlier run messages were generated from. Historical wordings fall
// back to these, so an unedited earlier message still reads as generated; the current wording
// carries WORK explicitly. Never change this map.
const LEGACY_WORK: Record<ScribeId, string> = {
  "claim-consolidation":
    'Follow every step of the "Scribe runs" section of the knowledge-claim-consolidation skill: link and retire unlinked claims, retire written Timelines, and review pages. Do each step even when no claim is left to link.',
  conversations:
    'Follow "Learn from conversations" in the "Scribe runs" section of the knowledge-ingest skill, for the conversations in the settings.',
  granola:
    'Follow "Learn from Granola" in the "Scribe runs" section of the knowledge-meeting-ingest skill, for the Granola meetings in the settings.',
  mail: 'Follow "Learn from Mail" in the "Scribe runs" section of the knowledge-source-ingest skill, for the Gmail threads in the settings. Read Gmail only through the skill\'s gmail-read.mjs script; never send, draft, label, archive or delete mail.',
  memory:
    'Follow "Learn from Memory" in the "Scribe runs" section of the knowledge-ingest skill, for the Memory files in the settings. Use knowledge_memory_import_progress to check their current hashes before reading them and save progress after each file. Never change Memory files.',
  slack:
    'Follow "Learn from Slack" in the "Scribe runs" section of the knowledge-source-ingest skill, for the Slack channels in the settings. Never post, react or change anything in Slack.',
};

// What the closing sentence counts after the work.
const COUNTS: Record<ScribeId, string> = {
  "claim-consolidation":
    "claims examined, linked, superseded, withdrawn and left; Timelines retired and left; pages reviewed, changed and left unchanged",
  conversations: "conversations learned and skipped, claims and pages written",
  granola:
    "meetings ingested, already in Knowledge, left pending and without a transcript, pages and claims written",
  mail: "threads listed, left out by the prefilter, triaged, skipped, ingested and left for a later run, pages and claims written",
  memory: "files read, items saved, already known and skipped",
  slack:
    "channels read, channels left for a later run, messages read, discussions ingested, pages and claims written",
};

const UNATTENDED = "Don't ask questions: nobody is watching this turn.";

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

/** The skill names 0.2.4 prompts named, kept so messages generated then are still recognized. */
const LEGACY_SCRIBE_SKILLS: Record<ScribeId, string> = {
  "claim-consolidation": "knowledge-claim-consolidation",
  conversations: "knowledge-ingest",
  granola: "knowledge-meeting-ingest",
  mail: "knowledge-source-ingest",
  memory: "knowledge-ingest",
  slack: "knowledge-source-ingest",
};

const ACCESS_UNPROVISIONED =
  "Call knowledge_status. Go on when the scope is private and writes are enabled, or the store is unprovisioned (a vault that was never written reports writes off until its first write). Otherwise stop: this conversation lacks the owner's private Knowledge access.";
const ACCESS_NEVER_WRITTEN =
  'Call knowledge_status. Go on when the scope is private and writes are enabled; a never-written store reports "unprovisioned" and is created by your first Knowledge call. Otherwise stop: this conversation lacks the owner\'s private Knowledge access.';

/**
 * The scribes 0.2.4 treated as self-contained (no missing-skill guard). Kept only so messages
 * generated then are still recognized; every scribe now uses this plugin's own skills.
 */
const SELF_CONTAINED_SCRIBES: ReadonlySet<ScribeId> = new Set(["conversations", "memory"]);

const ACCESS_SAG =
  "Call sag_status. Go on when the scope is private and writes are enabled. Otherwise stop: this conversation lacks the owner's private memory access.";

// The self-contained work steps 0.2.4 generated for conversations and Memory; kept to recognize
// messages generated then. Current runs follow the sag-ingest skill's "Scribe runs" section.
const SELF_CONTAINED_WORK: Partial<Record<ScribeId, string>> = {
  conversations:
    "Read only the conversations in the Settings scope and time range: use the transcripts tool to list them, then read those transcripts. Never read outside that range and never change a conversation. For each durable decision, preference, commitment or lesson, call sag_search first to check whether it is already saved, and use sag_records when you need the existing record in full; skip anything already saved. Save new items with sag_remember, citing the conversation and message time. When several pages, claims or relationships belong together, publish them together with sag_publish_batch. If you read 0 conversations or find 0 durable items, report exactly that with 0 counts; never invent content.",
  memory:
    "Read only the files named in Settings: MEMORY.md and memory/YYYY-MM-DD.md (add DREAMS.md only when the Dreaming diary source is selected). Never read or change any other file, and never modify these source files. For each durable fact, preference, decision, commitment or lesson, call sag_search first to check whether it is already saved, and use sag_records when you need the existing record in full; skip anything already saved. Save new items with sag_remember, citing the file path and line. When several pages, claims or relationships belong together, publish them together with sag_publish_batch. If you read 0 files or find 0 durable items, report exactly that with 0 counts; never invent content.",
};

// The guard 0.2.4 appended to prompts whose skills live outside this plugin. Kept only so the
// messages generated then are still recognized; a missing skill now fails the run before its
// agent turn starts (src/scribes/skills.ts).
const legacyExternalSkillGuard = (skill: string) =>
  `Before you start, check that the ${skill} skill and the tools it needs are available. If the skill or those tools are missing, do not call tools that do not exist and do not retry in a loop: end this run at once with \`Scribe status: failed — missing plugin: Knowledge (${skill} unavailable)\` and report what is missing.`;
// Consolidation framed as claim filing only, before runs followed every step of its skill.
const CLAIMS_ONLY = {
  work: {
    "claim-consolidation":
      'Follow the "Scribe runs" section of the knowledge-claim-consolidation skill: consolidate every claim that names no page until none is left to decide.',
  },
  counts: { "claim-consolidation": "claims examined, linked, superseded, withdrawn and left" },
};
// A Granola run that only left meetings pending, with nothing outside the run in the way, did no
// work it can call done; it says so instead of reporting `on`.
const GRANOLA_ATTENTION = {
  rules: {
    granola:
      "If meetings are left pending and none was ingested, and nothing outside this run held them back (still recording, no transcript yet, or verification that still fails after a fix attempt), end with `Scribe status: needs attention — <why>` instead.",
  },
};

/**
 * Every wording a released run message was generated from, oldest first; the last is current.
 * Add the replaced wording here whenever a change alters generated run messages, so the Scribes
 * page can recognize an unedited earlier message and upgrade it.
 */
export const RUN_WORDINGS: readonly RunWording[] = [
  { access: ACCESS_UNPROVISIONED, ...CLAIMS_ONLY },
  { access: ACCESS_NEVER_WRITTEN, ...CLAIMS_ONLY },
  { access: ACCESS_NEVER_WRITTEN },
  { access: ACCESS_NEVER_WRITTEN, ...GRANOLA_ATTENTION },
  { access: ACCESS_NEVER_WRITTEN, ...GRANOLA_ATTENTION, amounts: true },
  {
    access: ACCESS_NEVER_WRITTEN,
    amounts: true,
    ...GRANOLA_ATTENTION,
    work: {
      conversations:
        'Read references/learning.md from the knowledge-ingest skill with skills_read. The skill is a document, not a tool to execute. List the sources in the settings with sessions_list. Submit those eligible rows to knowledge_plan_conversations (even an empty list) before reading. Process each returned pending key with sessions_history. "No session found" skips only that key: immediately read the next pending key. For readable messages call knowledge_finish_conversation with their source key, last processed timestamp, and excerpt-backed lessons. Its published receipt saves the lessons and checkpoint together. Do not finish while any readable window lacks its checkpoint.',
    },
  },
  // 0.2.4: self-contained conversations and Memory prompts, a fail-fast guard for scribes that
  // still needed the host's skills.
  {
    access: ACCESS_NEVER_WRITTEN,
    accessFor: { conversations: ACCESS_SAG, memory: ACCESS_SAG },
    amounts: true,
    ...GRANOLA_ATTENTION,
    guard: true,
    work: SELF_CONTAINED_WORK,
    counts: { conversations: "conversations read and skipped, claims and pages written" },
  },
  // 0.2.5: every scribe follows a skill this plugin ships. The prompt no longer asks the agent to
  // discover a missing skill; the run fails before its turn starts when one is not available.
  {
    access: ACCESS_SAG,
    amounts: true,
    ...GRANOLA_ATTENTION,
    work: WORK,
  },
];

// The work step a wording generated. The current wording carries WORK; earlier wordings fall back
// to the steps 0.2.4 generated, so their messages remain recognizable.
const workStep = (id: ScribeId, wording: RunWording) => wording.work?.[id] ?? LEGACY_WORK[id];

// The access step, work step, closing counts and extra rules a wording generates for one scribe.
const wordingParts = (id: ScribeId, wording: RunWording) => [
  wording.accessFor?.[id] ?? wording.access,
  workStep(id, wording),
  wording.counts?.[id] ?? COUNTS[id],
  wording.rules?.[id] ?? "",
];
const CURRENT_WORDING = RUN_WORDINGS.at(-1)!;

// Step 1 of every prompt; `fix` says how the owner restores access.
const accessStep = (id: ScribeId, fix: string, wording = CURRENT_WORDING) =>
  `${wording.accessFor?.[id] ?? wording.access} ${fix}`;

// The missing-skill guard 0.2.4 added to a non-self-contained scribe's prompt; only historical
// wordings carry it.
const guardStep = (id: ScribeId, wording: RunWording) =>
  wording.guard && !SELF_CONTAINED_SCRIBES.has(id)
    ? legacyExternalSkillGuard(LEGACY_SCRIBE_SKILLS[id])
    : "";

// The last step of every prompt: the closing status line.
const endStep = (state: "on" | "done", what: string) =>
  `End your reply with one line: \`Scribe status: ${state} — <${what}>\`.`;
// The rule after every prompt's steps.
const FAILED =
  "If a step fails, stop and end with `Scribe status: failed — <why>` instead. The status line is shown outside the vault: give counts, never vault content.";

// Numbered steps; continuation lines of a step stay indented under it.
const numbered = (steps: string[]) =>
  steps.map((step, i) => `${i + 1}. ${step.replaceAll("\n", "\n   ")}`);

/**
 * The message an ongoing scribe's automation sends each run: the work settings, the work step
 * and the closing line. Editing it on the automation changes what later runs do.
 */
export function runPrompt(setup: ScribeSetup, wording = CURRENT_WORDING, amounts = true) {
  const scribe = scribeById(setup.scribe)!;
  const settings = workSettings(setup, wording, amounts);
  const guard = guardStep(scribe.id, wording);
  return [
    `Scheduled run of the Knowledge scribe "${scribe.title}". ${UNATTENDED}`,
    ...(guard ? ["", guard] : []),
    ...(settings.length ? ["", "Settings:", ...settings.map((line) => `- ${line}`)] : []),
    "",
    "Steps:",
    ...numbered([
      accessStep(scribe.id, "A repair from the Scribes page fixes it.", wording),
      `${workStep(scribe.id, wording)} This run can't change automations: if its setup looks broken, say a repair is needed.`,
      endStep(
        "on",
        `one sentence with counts: ${wording.counts?.[scribe.id] ?? COUNTS[scribe.id]}`,
      ),
    ]),
    "",
    FAILED,
    ...(wording.rules?.[scribe.id] ? ["", wording.rules[scribe.id]!] : []),
  ].join("\n");
}

/**
 * The message the page sends to run a scribe once: what it does, its settings as bullets, and
 * numbered steps that do the work in this turn. Never includes vault content. An ongoing scribe
 * sends no setup message: the page declares its automation with the run message itself.
 */
export function setupPrompt(setup: ScribeSetup) {
  const scribe = scribeById(setup.scribe)!;
  const guard = guardStep(scribe.id, CURRENT_WORDING);
  return [
    `Run the Knowledge scribe "${scribe.title}" once, in this conversation. ${UNATTENDED}`,
    ...(guard ? ["", guard] : []),
    "",
    `${PURPOSE[scribe.id]} The ${scribe.skill} skill does the work.`,
    "",
    "Settings:",
    ...[
      scribe.id === "memory"
        ? "Runs once. Gateway restart recovery continues eligible turns. Nothing is scheduled."
        : "Runs once, now, in this turn. Nothing is scheduled.",
      ...workSettings(setup),
    ].map((line) => `- ${line}`),
    "",
    "Steps:",
    ...numbered([
      accessStep(scribe.id, "Starting the scribe again from the Scribes page fixes it."),
      workStep(scribe.id, CURRENT_WORDING),
      endStep("done", `one sentence with counts: ${COUNTS[scribe.id]}`),
    ]),
    "",
    FAILED,
    ...(CURRENT_WORDING.rules?.[scribe.id] ? ["", CURRENT_WORDING.rules[scribe.id]!] : []),
  ].join("\n");
}

// The keys of a settings table, typed: each table is a `Record` over exactly its choices.
const choicesOf = <K extends string>(table: Record<K, unknown>) =>
  // SAFETY: `table` is a Record<K, …> literal, so its own keys are exactly K.
  Object.keys(table) as K[];

/** The scribes whose settings an administrator can change once started: which sources they read. */
export const EDITABLE_SETTINGS: ReadonlySet<ScribeId> = new Set([
  "conversations",
  "granola",
  "mail",
  "slack",
]);

/** The editable settings in the page's words, or undefined for a scribe without any. */
export function settingsSummary(options: ScribeOptions[ScribeId]) {
  if ("scope" in options) {
    return options.scope === "all" ? "Active and archived conversations" : "Active conversations";
  }
  if ("meetings" in options) {
    return options.meetings === "all" ? "Every meeting you can read" : "Your meetings";
  }
  if ("sent" in options) {
    return options.sent ? "Mail you received and sent" : "Mail you received";
  }
  if ("userToken" in options) {
    return [
      options.userToken ? "Bot and user token channels" : "Bot channels",
      options.dms ? "direct messages included" : "no direct messages",
    ].join(", ");
  }
  return undefined;
}

function settingsChoices(id: ScribeId): ScribeOptions[ScribeId][] {
  if (id === "conversations") {
    return (["active", "all"] as const).flatMap((scope) =>
      choicesOf(SINCE_WORDS).map((since) => ({ scope, since })),
    );
  }
  if (id === "granola") {
    return choicesOf(GRANOLA_MEETING_WORDS).flatMap((meetings) =>
      choicesOf(GRANOLA_SINCE_WORDS).map((since) => ({ meetings, since })),
    );
  }
  if (id === "mail") {
    return choicesOf(MAIL_SINCE_WORDS).flatMap((since) =>
      [true, false].map((sent) => ({ since, sent })),
    );
  }
  if (id === "slack") {
    return choicesOf(SLACK_SINCE_WORDS).flatMap((since) =>
      [false, true].flatMap((userToken) => [false, true].map((dms) => ({ since, userToken, dms }))),
    );
  }
  if (id === "claim-consolidation") {
    return choicesOf(CONSOLIDATION_AMOUNTS).map((schedule) => ({ schedule }));
  }
  return [defaultOptions(id)];
}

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
export type RunMessageCheck =
  | { state: "current"; options: ScribeOptions[ScribeId] }
  | { state: "outdated"; current: string; options: ScribeOptions[ScribeId] }
  | { state: "custom" }
  | { state: "differs"; current: string };

/** The part of an automation's schedule a run message check reads. */
export type RunSchedule = { kind: string; expr?: string };

/** Compare a scribe automation's run message with every message each version generated. */
export function checkRunMessage(
  id: ScribeId,
  message: string,
  schedule?: RunSchedule,
): RunMessageCheck {
  // The automation's own schedule comes first, so an earlier message that names no amounts is
  // brought up to the amounts of the schedule it runs on.
  const all = settingsChoices(id);
  const expr = schedule?.kind === "cron" ? schedule.expr : undefined;
  const scheduled =
    expr === undefined
      ? undefined
      : all.find((options) => "schedule" in options && options.schedule === expr);
  const choices = scheduled ? [scheduled, ...all.filter((options) => options !== scheduled)] : all;
  // A consolidation automation on a schedule the dialog doesn't offer gets no amounts, so the
  // skill's defaults stay in force instead of another schedule's.
  // Interval and one-time schedules count as such too; a schedule that isn't read stays unknown.
  const custom =
    schedule !== undefined &&
    (schedule.kind !== "cron" || (schedule.expr !== undefined && !scheduled));
  const amounts = !(id === "claim-consolidation" && custom);
  const generate = (options: ScribeOptions[ScribeId], wording?: RunWording) =>
    runPrompt({ scribe: id, mode: "ongoing", options, timezone: "UTC" }, wording, amounts);
  // Messages generated before the missing-skill guard existed lack that paragraph. Compare both
  // the message as written and the same message with the current guard removed, so an old
  // automation is still recognized as generated (and offered the current message).
  const guard = guardStep(id, CURRENT_WORDING);
  const candidates = guard
    ? [message, message.replace(`\n\n${guard}`, "")]
    : [message];
  for (const options of choices) {
    if (candidates.includes(generate(options))) {
      return { state: "current", options };
    }
    if (
      candidates.some((candidate) =>
        RUN_WORDINGS.slice(0, -1).some((wording) => candidate === generate(options, wording)),
      )
    ) {
      return { state: "outdated", current: generate(options), options };
    }
  }
  // A replaced part counts only where the message lacks its current text (which may contain it).
  const current = wordingParts(id, CURRENT_WORDING);
  const replaced = RUN_WORDINGS.slice(0, -1).some((wording) =>
    wordingParts(id, wording).some(
      (text, part) =>
        text !== "" &&
        text !== current[part] &&
        message.includes(text) &&
        !message.includes(current[part]!),
    ),
  );
  // A differing message keeps its settings when it still names a generated settings line.
  // Matched by its source settings alone, so a message from before run amounts keeps them.
  const named = choices.find((options) =>
    workSettings(scribeSetup(id, "ongoing", options), { access: CURRENT_WORDING.access }).every(
      (line) => message.includes(`- ${line}`),
    ),
  );
  const target = named ?? scheduled ?? defaultOptions(id);
  // An edited message that keeps the current work step but names no run amount, where the current
  // wording adds one, is offered the amount; one that names its own amount keeps it.
  const missingAmount =
    message.includes(current[1]!) &&
    !message.includes(`- ${EACH_RUN}`) &&
    workSettings(scribeSetup(id, "ongoing", target), CURRENT_WORDING, amounts).some((line) =>
      line.startsWith(EACH_RUN),
    );
  if (!replaced && !missingAmount) {
    return { state: "custom" };
  }
  return { state: "differs", current: generate(target) };
}

/**
 * The run message an automation moving from `from` to `to` should carry. Only a consolidation
 * message names run amounts by schedule: one Knowledge generated, now or earlier, becomes the
 * current one for the new schedule (without amounts on a custom schedule). Any other is kept.
 */
export function rescheduledRunMessage(
  id: ScribeId,
  message: string,
  from: RunSchedule,
  to: RunSchedule,
) {
  const state = checkRunMessage(id, message, from).state;
  if (id !== "claim-consolidation" || (state !== "current" && state !== "outdated")) {
    return message;
  }
  const options = settingsChoices(id).find(
    (choice) => to.kind === "cron" && "schedule" in choice && choice.schedule === to.expr,
  );
  return runPrompt(
    { scribe: id, mode: "ongoing", options: options ?? defaultOptions(id), timezone: "UTC" },
    CURRENT_WORDING,
    options !== undefined,
  );
}
