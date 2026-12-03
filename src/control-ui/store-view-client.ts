import type { FeatureInput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../browser-contract.js";
import type {
  BrowserFeatureClient,
  BrowserFeatureRequestOptions,
} from "../host-compat/browser-sdk.js";

type Client = BrowserFeatureClient<FullOutputContract>;
type Operation = keyof FullOutputContract["operations"];

const AGENT_ID_OPERATIONS = new Set<Operation>([
  "recent",
  "records_detail",
  "record_detail",
  "session_activity",
  "settings_snapshot",
  "agent_query",
  "agent_action",
]);

/**
 * Wrap a `BrowserFeatureClient` so operations read/act from the currently viewed
 * agent's Store without mutating schemas that enforce `additionalProperties: false`.
 */
export function viewingClient(
  base: Client,
  getViewing: () => { agent?: string; defaultAgent?: string },
): Client {
  const invoke = async <K extends Operation>(
    operation: K,
    input: FeatureInput<FullOutputContract, K>,
    options?: BrowserFeatureRequestOptions,
  ) => {
    const { agent, defaultAgent } = getViewing();
    const isOperatorGlobal =
      String(operation).startsWith("stores_") ||
      operation === "settings_update" ||
      operation === "scorer_test" ||
      operation === "library_upload" ||
      operation === "library_delete" ||
      operation === "library_rescan";

    if (!agent || isOperatorGlobal) {
      return base.invoke(operation, input, options);
    }

    const nextInput =
      AGENT_ID_OPERATIONS.has(operation) &&
      input &&
      typeof input === "object" &&
      !("agentId" in input && (input as { agentId?: string }).agentId)
        ? ({ ...(input as Record<string, unknown>), agentId: agent } as FeatureInput<
            FullOutputContract,
            K
          >)
        : input;

    const nextOptions: BrowserFeatureRequestOptions | undefined =
      agent !== defaultAgent && !options?.sessionKey
        ? { ...options, sessionKey: `agent:${agent}:control-ui` }
        : options;

    return base.invoke(operation, nextInput, nextOptions);
  };

  return {
    invoke,
    subscribe: base.subscribe,
    on: base.on,
  };
}
