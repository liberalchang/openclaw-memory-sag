/**
 * The Gateway access the Scribes actions need. `src/control-ui/host-rpc.ts` builds one from the
 * Control UI view context (`createScribeHost`); tests and server code can pass a plain mock.
 */
export type ScribeRequest = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;
export type ScribeHost = {
    request: ScribeRequest;
    sessions: {
        create: (input: Record<string, unknown>) => Promise<string | undefined>;
    };
};
//# sourceMappingURL=host.d.ts.map