declare module "openclaw/plugin-sdk/plugin-entry" {
  import type { DecisionRuntimeV2 } from "openclaw/plugin-sdk/decisions";

  export type PluginReloadConfig = {
    turnHandover?: boolean;
    noopPrefixes?: readonly string[];
  };

  export type PluginServiceSchedulerV1 = {
    scheduleCron?: (spec: {
      id: string;
      schedule: string;
      timezone?: string;
      run: () => Promise<void> | void;
    }) => void;
    cancel?: (id: string) => void;
    [key: string]: unknown;
  };

  export type OpenClawPluginServiceV2 = {
    apiVersion: 2;
    id: string;
    start: (ctx?: { scheduler?: PluginServiceSchedulerV1 }) => Promise<void> | void;
    stop?: () => Promise<void> | void;
  };

  export type OpenClawPluginToolContext = {
    agentId?: string;
    sessionKey?: string;
    sessionId?: string;
    workspaceDir?: string;
    sandboxed?: boolean;
    [key: string]: unknown;
  };

  export type OpenClawPluginToolFactory = (ctx: OpenClawPluginToolContext) => unknown;

  export type OpenClawPluginLogger = {
    debug?: (message: string, ...args: unknown[]) => void;
    info?: (message: string, ...args: unknown[]) => void;
    warn?: (message: string, ...args: unknown[]) => void;
    error?: (message: string, ...args: unknown[]) => void;
  };

  export type LearnMedium = "skills" | "memory";

  export type LearnGuidance = {
    lines: readonly string[];
    appendix?: readonly string[];
  };

  export type LearnSubcommand = Record<string, unknown>;

  export type LearnContribution = {
    medium: LearnMedium;
    toolNames: readonly string[];
    requiredToolNames?: readonly string[];
    buildGuidance: (params: {
      availableTools: Set<string>;
      media: ReadonlySet<LearnMedium>;
    }) => LearnGuidance;
    subcommands?: readonly LearnSubcommand[];
    unavailableText?: string;
  };

  export type OpenClawPluginApi = {
    id?: string;
    pluginConfig?: Record<string, unknown>;
    runtimeSource?: string;
    logger?: OpenClawPluginLogger;
    runtime?: {
      state?: {
        resolveStateDir?: () => string;
        [key: string]: unknown;
      };
      stateDir?: string;
      decisions?: DecisionRuntimeV2;
      agent?: {
        resolveAgentIdentity?: (config: unknown, agentId: string) => { name?: string } | undefined;
      };
      config?: {
        current?: () => unknown;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
    lifecycle?: {
      onDispose?: (fn: () => Promise<void> | void) => void;
    };
    session?: {
      controls?: {
        registerSessionAction?: (action: unknown) => void;
      };
    };
    registerService?: (service: OpenClawPluginServiceV2) => void;
    registerGatewayMethod?: (
      method: string,
      handler: (opts: { params?: unknown }) => unknown,
      opts?: { scope?: string; profileAccess?: "independent" | "required" },
    ) => void;
    registerTool?: (tool: unknown, opts?: unknown) => void;
    registerCommand?: (command: unknown) => void;
    registerMemoryCapability?: (capability: unknown) => void;
    registerLearnContribution?: (contribution: LearnContribution) => void;
    on?: (hookName: string, handler: (...args: unknown[]) => unknown) => void;
    [key: string]: unknown;
  };

  export type PluginEntryDefinition = {
    id: string;
    name: string;
    description: string;
    reload?: PluginReloadConfig;
    configSchema?: Record<string, unknown>;
    register: (api: OpenClawPluginApi) => void;
    [key: string]: unknown;
  };

  export function definePluginEntry<T extends PluginEntryDefinition>(entry: T): T;
  export function buildJsonPluginConfigSchema(
    schema: Record<string, unknown>,
  ): Record<string, unknown>;
}

declare module "openclaw/plugin-sdk/feature-contract" {
  import type { Static, TSchema } from "typebox";

  export type FeatureOperationKind = "query" | "action";

  export type FeatureOperation<
    TInput extends TSchema = TSchema,
    TOutput extends TSchema = TSchema,
  > = {
    kind: FeatureOperationKind;
    description?: string;
    input: TInput;
    output: TOutput;
    tool?: {
      name: string;
      description?: string;
      sideEffecting?: boolean;
      profiles?: readonly string[];
    };
  };

  export type FeatureContractDefinition = {
    pluginId: string;
    operations: Record<string, FeatureOperation>;
    events?: Record<string, TSchema>;
  };

  export type FeatureInput<
    TContract extends FeatureContractDefinition,
    K extends keyof TContract["operations"],
  > = Static<TContract["operations"][K]["input"]>;

  export type FeatureOutput<
    TContract extends FeatureContractDefinition,
    K extends keyof TContract["operations"],
  > = Static<TContract["operations"][K]["output"]>;

  export type FeatureClientContract<TContract extends FeatureContractDefinition> = {
    pluginId: TContract["pluginId"];
    operations: {
      [K in keyof TContract["operations"]]: {
        kind: TContract["operations"][K]["kind"];
      };
    };
  };

  export type FeatureRequestOptions = {
    signal?: AbortSignal;
    timeoutMs?: number;
  };

  export type FeatureClient<TContract extends FeatureContractDefinition> = {
    invoke: <K extends keyof TContract["operations"]>(
      operation: K,
      input: FeatureInput<TContract, K>,
      options?: FeatureRequestOptions,
    ) => Promise<FeatureOutput<TContract, K>>;
    subscribe?: (
      event: string,
      listener: (payload: unknown) => void,
    ) => () => void;
  };

  export function defineFeatureContract<T extends FeatureContractDefinition>(contract: T): T;
  export function createFeatureClient<TContract extends FeatureContractDefinition>(
    contract: FeatureClientContract<TContract>,
    host: unknown,
  ): FeatureClient<TContract>;
}

declare module "openclaw/plugin-sdk/feature-plugin" {
  import type {
    FeatureContractDefinition,
    FeatureInput,
    FeatureOutput,
  } from "openclaw/plugin-sdk/feature-contract";
  import type { OpenClawPluginApi, PluginEntryDefinition } from "openclaw/plugin-sdk/plugin-entry";

  export type FeatureSessionClient = {
    connId?: string;
    scopes: string[];
    isSharedGateway?: () => boolean;
    allowsAgent?: (agentId: string) => boolean;
  };

  export type FeatureInvocationContext =
    | {
        source: "tool";
        toolCallId?: string;
        tool: {
          agentId?: string;
          sessionKey?: string;
          sessionId?: string;
          workspaceDir?: string;
          sandboxed?: boolean;
          memoryAudience?: unknown;
          assertMemoryAudienceCurrent?: () => void;
        };
      }
    | {
        source: "session-action";
        action: {
          client?: FeatureSessionClient;
          sessionKey?: string;
        };
      }
    | {
        source: "cli" | "service" | "internal";
        [key: string]: unknown;
      };

  export type FeatureHandlers<TContract extends FeatureContractDefinition> = {
    [K in keyof TContract["operations"]]: (
      input: FeatureInput<TContract, K>,
      context: FeatureInvocationContext,
    ) => Promise<FeatureOutput<TContract, K>> | FeatureOutput<TContract, K>;
  };

  export type FeatureEventEmitter<TContract extends FeatureContractDefinition> = {
    emit: (
      event: TContract["events"] extends Record<string, unknown>
        ? keyof TContract["events"] & string
        : string,
      payload: unknown,
    ) => void;
  };

  export type FeaturePluginDefinition<
    TContract extends FeatureContractDefinition = FeatureContractDefinition,
    THandlers extends FeatureHandlers<TContract> = FeatureHandlers<TContract>,
  > = {
    contract: TContract;
    name: string;
    description: string;
    setup: (api: OpenClawPluginApi, events?: FeatureEventEmitter<TContract>) => THandlers;
  };

  export function defineFeaturePlugin<
    TContract extends FeatureContractDefinition,
    THandlers extends FeatureHandlers<TContract>,
  >(definition: FeaturePluginDefinition<TContract, THandlers>): PluginEntryDefinition;
}

declare module "openclaw/plugin-sdk/control-ui" {
  export type ControlUiAgent = {
    id: string;
    name?: string;
    isDefault?: boolean;
  };

  export type ControlUiViewContext = {
    host: unknown;
    props?: Record<string, string | undefined>;
    locale?: string;
    sessionKey?: string;
    agentId?: string;
    navigate?: (target: { page?: { id: string }; props?: Record<string, string | undefined> }) => void;
  };

  export type ControlUiNavigation = {
    id: string;
    label: string;
    page: { id: string };
    icon?: string;
  };

  export type ControlUiViewHandle =
    | (() => void)
    | {
        update?: (nextContext: ControlUiViewContext) => void;
        focus?: () => void;
        dispose?: () => void;
      }
    | void;

  export type ControlUiPage = {
    id: string;
    label: string;
    mount: (container: HTMLElement, initialContext: ControlUiViewContext) => ControlUiViewHandle;
  };

  export type ControlUiPanel = {
    id: string;
    label: string;
    icon?: string;
    mount: (container: HTMLElement, initialContext: ControlUiViewContext) => ControlUiViewHandle;
  };

  export type ControlUiHost = {
    locale?: string;
    ui: {
      registerNavigation: (nav: ControlUiNavigation) => () => void;
      registerPage: (page: ControlUiPage) => () => void;
      registerPanel?: (panel: ControlUiPanel) => () => void;
      registerSessionPanel?: (panel: ControlUiPanel) => () => void;
      onLocaleChange?: (listener: (locale: string) => void) => () => void;
    };
  };

  export type ControlUiPluginDefinition = {
    id: string;
    activate: (host: ControlUiHost) => (() => void) | void;
  };

  export function defineControlUiPlugin(
    plugin: ControlUiPluginDefinition,
  ): ControlUiPluginDefinition;
}

declare module "openclaw/plugin-sdk/decisions" {
  export type DecisionStateV2 = {
    type: "text";
    text: string;
  };

  export type DecisionQuestionV2 =
    | {
        type: "boolean";
        instructions: string;
        criteria: string | Record<string, unknown>;
      }
    | {
        type: "choice";
        instructions: string;
        criteria: Record<string, string | null>;
      };

  export type DecisionAnswerV2 =
    | {
        type: "boolean";
        answer: boolean;
        probabilityTrue?: number;
      }
    | {
        type: "choice";
        choice: string;
        probabilities?: Record<string, number>;
      };

  export type DecisionOutcomeV2 =
    | {
        status: "ok";
        result: {
          answers: Record<string, DecisionAnswerV2>;
        };
      }
    | {
        status: "error" | "timeout" | "overloaded";
        reason: string;
      };

  export type DecisionRuntimeV2 = {
    evaluateV2: (input: {
      state: DecisionStateV2;
      questions: Record<string, DecisionQuestionV2>;
      timeoutMs?: number;
    }) => Promise<DecisionOutcomeV2>;
  };
}

declare module "openclaw/plugin-sdk/tool-plugin" {
  export const toolPluginMetadataSymbol: unique symbol;
  export function getToolPluginMetadata(plugin: unknown): Record<string, unknown> | undefined;
}

declare module "openclaw/plugin-sdk/resource-profile" {
  export type ResourceProfile = "lean" | "standard" | "full";
  export function getResourceProfile(): ResourceProfile;
}

declare module "openclaw/plugin-sdk/routing" {
  export function normalizeAgentId(agentId: string): string;
}

declare module "openclaw/plugin-sdk/core" {
  export type MemoryPluginCapability = {
    providerRuntime?: {
      open: (input: {
        agentId: string;
        context: {
          authority:
            | {
                kind: "session";
                audience?: {
                  kind: "owner-private" | "conversation";
                  sessionId?: string;
                  sessionKey?: string;
                };
              }
            | { kind: string; [key: string]: unknown };
          [key: string]: unknown;
        };
        purpose: "search" | "status" | string;
      }) => Promise<{
        provider?: {
          search: (req: Record<string, unknown>) => Promise<{
            hits: Array<{
              citations?: Array<Record<string, unknown>>;
              [key: string]: unknown;
            }>;
            automaticRecall?: { eligible: boolean };
            [key: string]: unknown;
          }>;
          get: (req: {
            reference: { providerId: string; id: string; revision?: string };
            startLine?: number;
            maxLines?: number;
          }) => Promise<Record<string, unknown>>;
          candidates?: (req: Record<string, unknown>) => Promise<unknown>;
          health?: () => Promise<Record<string, unknown>>;
        };
        [key: string]: unknown;
      }>;
    };
    recallToolNames?: readonly string[];
    promptBuilder?: (params: {
      availableTools: Set<string>;
      agentSessionKey?: string;
      [key: string]: unknown;
    }) => string;
    providerFlushPlanResolver?: () => unknown;
  };
}
