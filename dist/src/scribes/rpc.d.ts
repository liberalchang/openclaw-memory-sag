/**
 * Every Gateway RPC method name the Scribes modules call, in one place. Actions and state read
 * these constants; `src/control-ui/host-rpc.ts` re-exports them for the UI boundary. Keeping the
 * table here (rather than in `control-ui/`) lets the node build use it without importing DOM code.
 */
export declare const SCRIBE_RPC: {
    readonly sessionsList: "sessions.list";
    readonly sessionsDescribe: "sessions.describe";
    readonly sessionsCreate: "sessions.create";
    readonly sessionsPatch: "sessions.patch";
    readonly chatSend: "chat.send";
    readonly chatHistory: "chat.history";
    readonly agentWait: "agent.wait";
    readonly cronList: "cron.list";
    readonly cronAdd: "cron.add";
    readonly cronUpdate: "cron.update";
    readonly cronRemove: "cron.remove";
    readonly cronRun: "cron.run";
    readonly cronRuns: "cron.runs";
    readonly cronHistory: "cron.history";
    readonly pluginsInspect: "plugins.inspect";
    readonly pluginsSessionAction: "plugins.sessionAction";
    readonly channelsStatus: "channels.status";
    readonly agentsFilesList: "agents.files.list";
};
/**
 * Gateway method this plugin registers for the Scribes page's cheap record total, used as the
 * before/after fallback when a run's saved records cannot be projected from `session_activity`.
 */
export declare const SCRIBE_RECORD_TOTAL_RPC = "memory-sag.scribes.recordTotal";
export type ScribeRpcName = (typeof SCRIBE_RPC)[keyof typeof SCRIBE_RPC];
//# sourceMappingURL=rpc.d.ts.map