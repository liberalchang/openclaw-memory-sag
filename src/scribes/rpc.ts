/**
 * Every Gateway RPC method name the Scribes modules call, in one place. Actions and state read
 * these constants; `src/control-ui/host-rpc.ts` re-exports them for the UI boundary. Keeping the
 * table here (rather than in `control-ui/`) lets the node build use it without importing DOM code.
 */
export const SCRIBE_RPC = {
  sessionsList: "sessions.list",
  sessionsDescribe: "sessions.describe",
  sessionsCreate: "sessions.create",
  sessionsPatch: "sessions.patch",
  chatSend: "chat.send",
  chatHistory: "chat.history",
  agentWait: "agent.wait",
  cronList: "cron.list",
  cronAdd: "cron.add",
  cronUpdate: "cron.update",
  cronRemove: "cron.remove",
  cronRun: "cron.run",
  cronRuns: "cron.runs",
  cronHistory: "cron.history",
  pluginsInspect: "plugins.inspect",
  pluginsSessionAction: "plugins.sessionAction",
  channelsStatus: "channels.status",
  agentsFilesList: "agents.files.list",
} as const;

/**
 * Gateway method this plugin registers for the Scribes page's cheap record total, used as the
 * before/after fallback when a run's saved records cannot be projected from `session_activity`.
 */
export const SCRIBE_RECORD_TOTAL_RPC = "memory-sag.scribes.recordTotal";

export type ScribeRpcName = (typeof SCRIBE_RPC)[keyof typeof SCRIBE_RPC];
