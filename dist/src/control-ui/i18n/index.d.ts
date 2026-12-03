import { enMessages } from "./en.js";
import { zhCnMessages } from "./zh-CN.js";
/** Select active dictionary for `locale` (`zh*` -> `zh-CN`, otherwise `en`). */
export declare function selectMessages(locale: string): {
    readonly sag: {
        readonly common: {
            readonly title: string;
            readonly subtitle: string;
            readonly yourAgent: string;
            readonly loading: string;
            readonly retry: string;
            readonly cancel: string;
            readonly confirm: string;
            readonly save: string;
            readonly saving: string;
            readonly refresh: string;
            readonly delete: string;
            readonly close: string;
            readonly back: string;
            readonly previous: string;
            readonly next: string;
            readonly all: string;
            readonly vault: string;
            readonly library: string;
            readonly readOnly: string;
            readonly yes: string;
            readonly no: string;
            readonly enabled: string;
            readonly disabled: string;
            readonly unknown: string;
            readonly lines: string;
            readonly today: string;
            readonly yesterday: string;
            readonly settings: string;
            readonly unavailable: string;
            readonly pageOf: string;
        };
        readonly page: {
            readonly views: string;
            readonly settingsHint: string;
            readonly searchPlaceholder: string;
            readonly tabs: {
                readonly recent: string;
                readonly browse: string;
                readonly library: string;
                readonly search: string;
                readonly explore: string;
                readonly scribes: string;
                readonly settings: string;
            };
            readonly agentLabel: string;
            readonly storeLabel: string;
            readonly canReadLibrary: string;
            readonly libraryRestricted: string;
            readonly updatesAvailable: string;
            readonly refreshFailed: string;
            readonly otherStoreTitle: string;
            readonly otherStoreBody: string;
            readonly openCurrentStore: string;
            readonly storeNotInitializedTitle: string;
            readonly storeNotInitializedBody: string;
            readonly openLibrary: string;
            readonly openSettings: string;
            readonly showingPrevious: string;
        };
        readonly recent: {
            readonly heading: string;
            readonly emptyTitle: string;
            readonly emptyBody: string;
            readonly sourceVault: string;
            readonly sourceLibrary: string;
            readonly evidenceWarning: string;
            readonly revision: string;
            readonly openRecord: string;
            readonly openFile: string;
        };
        readonly browse: {
            readonly heading: string;
            readonly kinds: {
                readonly page: string;
                readonly claim: string;
                readonly relationship: string;
            };
            readonly primitivesLabel: string;
            readonly allTypes: string;
            readonly primitives: {
                readonly entity: string;
                readonly concept: string;
                readonly media: string;
                readonly temporal: string;
                readonly annotation: string;
            };
            readonly includeHistory: string;
            readonly originLabel: string;
            readonly origins: {
                readonly all: string;
                readonly source: string;
                readonly user_belief: string;
                readonly agent_inference: string;
            };
            readonly filterPlaceholder: string;
            readonly applyFilter: string;
            readonly emptyTitle: string;
            readonly emptyBody: string;
            readonly emptyFilteredTitle: string;
            readonly emptyFilteredBody: string;
            readonly columns: {
                readonly title: string;
                readonly type: string;
                readonly lifecycle: string;
                readonly updated: string;
            };
        };
        readonly library: {
            readonly heading: string;
            readonly uploadTitle: string;
            readonly uploadHint: string;
            readonly chooseFile: string;
            readonly dropHere: string;
            readonly visibilityLabel: string;
            readonly visibilityAllPrivate: string;
            readonly visibilitySelected: string;
            readonly uploading: string;
            readonly uploadComplete: string;
            readonly uploadTooLarge: string;
            readonly uploadFailed: string;
            readonly mountedHeading: string;
            readonly rescanNow: string;
            readonly rescanning: string;
            readonly rescanDone: string;
            readonly addMount: string;
            readonly mountId: string;
            readonly mountPath: string;
            readonly mountLabel: string;
            readonly mountExcludes: string;
            readonly mountConfirmTitle: string;
            readonly mountConfirmBody: string;
            readonly reachable: string;
            readonly unreachable: string;
            readonly filesHeading: string;
            readonly filterOrigin: string;
            readonly originUpload: string;
            readonly originMounted: string;
            readonly filterStatus: string;
            readonly statuses: {
                readonly ready: string;
                readonly needs_ocr: string;
                readonly error: string;
                readonly pending: string;
            };
            readonly preview: string;
            readonly crystallize: string;
            readonly deleteUpload: string;
            readonly deleteConfirmTitle: string;
            readonly deleteConfirmBody: string;
            readonly deleteDone: string;
            readonly emptyFiles: string;
            readonly previewHeading: string;
            readonly previewStale: string;
            readonly previewLineRange: string;
            readonly prevWindow: string;
            readonly nextWindow: string;
            readonly closePreview: string;
            readonly allStoresTag: string;
        };
        readonly search: {
            readonly heading: string;
            readonly label: string;
            readonly queryPlaceholder: string;
            readonly submit: string;
            readonly modeLabel: string;
            readonly modes: {
                readonly fast: string;
                readonly deep: string;
                readonly match: string;
            };
            readonly scopeLabel: string;
            readonly scopes: {
                readonly all: string;
                readonly vault: string;
                readonly library: string;
            };
            readonly timeFieldLabel: string;
            readonly timeFields: {
                readonly occurred_at: string;
                readonly recorded_at: string;
                readonly updated_at: string;
                readonly due_at: string;
            };
            readonly since: string;
            readonly until: string;
            readonly clearFilters: string;
            readonly matchRegex: string;
            readonly matchIgnoreCase: string;
            readonly matchWholeWord: string;
            readonly degradedNotice: string;
            readonly degradedReason: string;
            readonly emptyPrompt: string;
            readonly noResults: string;
            readonly backendTag: string;
            readonly totalTag: string;
            readonly supersededBy: string;
            readonly protectedHit: string;
            readonly hopBadge: string;
            readonly viaTerms: string;
            readonly traceTitle: string;
            readonly repairedQuery: string;
            readonly hopHeader: string;
            readonly expansionTerms: string;
            readonly frontierIds: string;
            readonly suggestionsHeader: string;
            readonly noSuggestions: string;
        };
        readonly explore: {
            readonly heading: string;
            readonly scopeLabel: string;
            readonly scopes: {
                readonly all: string;
                readonly vault: string;
                readonly library: string;
            };
            readonly stats: string;
            readonly minScore: string;
            readonly refresh: string;
            readonly graphLabel: string;
            readonly legendVault: string;
            readonly legendLibrary: string;
            readonly listView: string;
            readonly graphView: string;
            readonly nodesHeading: string;
            readonly edgesHeading: string;
            readonly columns: {
                readonly title: string;
                readonly type: string;
                readonly degree: string;
                readonly from: string;
                readonly to: string;
                readonly score: string;
                readonly terms: string;
            };
            readonly detailHeading: string;
            readonly noSelection: string;
            readonly degree: string;
            readonly topNeighbors: string;
            readonly noNeighbors: string;
            readonly sharedTerms: string;
            readonly noSharedTerms: string;
            readonly locateInGraph: string;
            readonly viewEvidence: string;
            readonly evidenceHeading: string;
            readonly evidenceFrom: string;
            readonly evidenceTo: string;
            readonly noEvidence: string;
            readonly closeEvidence: string;
            readonly evidenceLoading: string;
            readonly nodeSelected: string;
            readonly selectionCleared: string;
            readonly emptyTitle: string;
            readonly emptyBody: string;
            readonly loadFailed: string;
            readonly evidenceFailed: string;
            readonly termScore: string;
        };
        readonly record: {
            readonly readOnlyNotice: string;
            readonly askAgent: string;
            readonly requestCorrect: string;
            readonly reconcileAnchors: string;
            readonly reconciledCount: string;
            readonly notFoundTitle: string;
            readonly notFoundBody: string;
            readonly revision: string;
            readonly aliases: string;
            readonly tags: string;
            readonly metadata: string;
            readonly body: string;
            readonly evidenceHeading: string;
            readonly noEvidence: string;
            readonly anchorStates: {
                readonly intact: string;
                readonly moved: string;
                readonly changed: string;
                readonly missing: string;
                readonly unverified: string;
            };
            readonly staticQuoteLabel: string;
            readonly inspectSource: string;
            readonly askEvidence: string;
            readonly hashVerified: string;
            readonly hashMismatch: string;
            readonly connectionsHeading: string;
            readonly noConnections: string;
            readonly historyHeading: string;
            readonly noHistory: string;
            readonly issuesHeading: string;
            readonly backToList: string;
        };
        readonly ask: {
            readonly titleAsk: string;
            readonly titleCorrect: string;
            readonly titleCrystallize: string;
            readonly description: string;
            readonly promptLabel: string;
            readonly referenceLabel: string;
            readonly send: string;
            readonly sending: string;
            readonly sentConfirm: string;
            readonly copyPrompt: string;
            readonly copied: string;
            readonly defaultAskPrompt: string;
            readonly defaultCorrectPrompt: string;
            readonly defaultCrystallizePrompt: string;
        };
        readonly settings: {
            readonly heading: string;
            readonly sections: {
                readonly stores: string;
                readonly scoring: string;
                readonly vocab: string;
                readonly status: string;
                readonly maintenance: string;
            };
            readonly stores: {
                readonly registryInfo: string;
                readonly activeStores: string;
                readonly cutoverTitle: string;
                readonly storeKey: string;
                readonly storeLabel: string;
                readonly storeAgents: string;
                readonly retireUnused: string;
                readonly cutoverReason: string;
                readonly cutoverSubmit: string;
                readonly cutoverConfirmTitle: string;
                readonly cutoverConfirmBody: string;
                readonly cutoverDone: string;
                readonly grantsTitle: string;
                readonly grantSessionKey: string;
                readonly grantAccess: string;
                readonly grantRead: string;
                readonly grantReadWrite: string;
                readonly grantNote: string;
                readonly grantAdd: string;
                readonly grantRevoke: string;
                readonly grantSaved: string;
                readonly grantRevoked: string;
                readonly noGrants: string;
            };
            readonly scoring: {
                readonly statusTitle: string;
                readonly provider: string;
                readonly baseUrl: string;
                readonly path: string;
                readonly model: string;
                readonly apiKey: string;
                readonly apiKeyConfigured: string;
                readonly apiKeyNotConfigured: string;
                readonly apiKeyPlaceholder: string;
                readonly clearApiKey: string;
                readonly allowPrivateNetwork: string;
                readonly timeoutMs: string;
                readonly maxConcurrency: string;
                readonly batchTokenBudget: string;
                readonly testConnection: string;
                readonly testing: string;
                readonly testResultOk: string;
                readonly testResultDegraded: string;
                readonly saveSettings: string;
                readonly saved: string;
                readonly libraryTitle: string;
                readonly maxUploadBytes: string;
                readonly chunkChars: string;
                readonly overlapChars: string;
                readonly allowedMountBases: string;
                readonly unrestrictedMounts: string;
                readonly mountedRootsJson: string;
                readonly ocrTitle: string;
            };
            readonly vocab: {
                readonly title: string;
                readonly subtitle: string;
                readonly primitivesTitle: string;
                readonly claimKindsTitle: string;
                readonly browseType: string;
            };
            readonly status: {
                readonly vaultTitle: string;
                readonly libraryTitle: string;
                readonly maintenanceActions: string;
                readonly syncIndex: string;
                readonly reconcileAll: string;
                readonly rescanLibrary: string;
                readonly actionDone: string;
                readonly issuesTitle: string;
                readonly noIssues: string;
            };
            readonly maintenance: {
                readonly statusTitle: string;
                readonly configTitle: string;
                readonly runTitle: string;
                readonly lastRunTitle: string;
                readonly enabledLabel: string;
                readonly scheduleLabel: string;
                readonly timezoneLabel: string;
                readonly scheduleValue: string;
                readonly timezoneValue: string;
                readonly writesDisabled: string;
                readonly configError: string;
                readonly running: string;
                readonly runningLong: string;
                readonly nextRun: string;
                readonly noNextRun: string;
                readonly jobs: string;
                readonly save: string;
                readonly saved: string;
                readonly runNow: string;
                readonly runConfirmTitle: string;
                readonly runConfirmBody: string;
                readonly runStarted: string;
                readonly runDone: string;
                readonly runRefused: string;
                readonly runFailed: string;
                readonly runUnavailableWrites: string;
                readonly runUnavailableRunning: string;
                readonly noLastRun: string;
                readonly noVaults: string;
                readonly noStores: string;
                readonly viewLog: string;
                readonly hideLog: string;
                readonly slot: string;
                readonly started: string;
                readonly finished: string;
                readonly linkedTotal: string;
                readonly triggers: {
                    readonly scheduled: string;
                    readonly manual: string;
                };
                readonly outcomes: {
                    readonly ok: string;
                    readonly failed: string;
                    readonly skipped: string;
                };
                readonly columns: {
                    readonly store: string;
                    readonly outcome: string;
                    readonly partitions: string;
                    readonly scanned: string;
                    readonly linked: string;
                    readonly ambiguous: string;
                    readonly noSubject: string;
                    readonly failed: string;
                    readonly message: string;
                };
            };
        };
        readonly sessionPanel: {
            readonly title: string;
            readonly all: string;
            readonly reads: string;
            readonly writes: string;
            readonly newestFirst: string;
            readonly oldestFirst: string;
            readonly loading: string;
            readonly empty: string;
            readonly disconnected: string;
            readonly noSession: string;
            readonly openFullPage: string;
            readonly previewFailed: string;
            readonly recordGone: string;
            readonly backToActivity: string;
        };
        readonly markdown: {
            readonly ambiguousLink: string;
            readonly missingLink: string;
        };
        readonly scribes: {
            readonly heading: string;
            readonly subheading: string;
            readonly titles: {
                readonly "claim-consolidation": string;
                readonly conversations: string;
                readonly granola: string;
                readonly mail: string;
                readonly memory: string;
                readonly slack: string;
            };
            readonly empty: {
                readonly title: string;
                readonly body: string;
            };
            readonly card: {
                readonly lastResult: string;
                readonly dependsOn: string;
                readonly dependencyBlocked: string;
                readonly dependencyChannel: string;
                readonly blockedBadge: string;
                readonly updateAvailable: string;
                readonly viewRuns: string;
            };
            readonly actions: {
                readonly start: string;
                readonly pause: string;
                readonly resume: string;
                readonly runNow: string;
                readonly repair: string;
                readonly settings: string;
                readonly conversation: string;
                readonly dependencies: string;
            };
            readonly confirm: {
                readonly startTitle: string;
                readonly startBody: string;
                readonly startConfirm: string;
                readonly runTitle: string;
                readonly runBody: string;
                readonly runConfirm: string;
            };
            readonly dialog: {
                readonly startTitle: string;
                readonly settingsTitle: string;
                readonly description: string;
                readonly optionsUnreadable: string;
                readonly modeLabel: string;
                readonly modes: {
                    readonly once: string;
                    readonly ongoing: string;
                };
                readonly scheduleLabel: string;
                readonly scheduleWeekly: string;
                readonly scheduleNightly: string;
                readonly scheduleExpr: string;
                readonly timezoneLabel: string;
                readonly optionsHeading: string;
                readonly scopeLabel: string;
                readonly scopeActive: string;
                readonly scopeAll: string;
                readonly sinceLabel: string;
                readonly since: {
                    readonly "7d": string;
                    readonly "30d": string;
                    readonly "90d": string;
                    readonly all: string;
                    readonly today: string;
                };
                readonly meetingsLabel: string;
                readonly meetingsMine: string;
                readonly meetingsAll: string;
                readonly sentLabel: string;
                readonly userTokenLabel: string;
                readonly dmsLabel: string;
                readonly sources: {
                    readonly "memory-md": string;
                    readonly "daily-notes": string;
                    readonly dreams: string;
                };
                readonly runMessageLabel: string;
                readonly runMessageHint: string;
                readonly resetMessage: string;
                readonly saveStart: string;
                readonly saveSettings: string;
                readonly saved: string;
                readonly started: string;
                readonly runStarted: string;
            };
            readonly status: {
                readonly available: string;
                readonly starting: string;
                readonly on: string;
                readonly paused: string;
                readonly attention: string;
                readonly failing: string;
                readonly done: string;
                readonly missing: string;
            };
            readonly sessionNotCreated: string;
            readonly scheduleRequired: string;
            readonly actionFailed: string;
            readonly firstRunFailed: string;
            readonly refusals: {
                readonly stopped: string;
                readonly disabled: string;
                readonly ownerless: string;
                readonly "invalid-spec": string;
                readonly other: string;
            };
            readonly noSaves: string;
            readonly savesUnknown: string;
            readonly saved: {
                readonly claims: {
                    readonly one: string;
                    readonly other: string;
                };
                readonly records: {
                    readonly one: string;
                    readonly other: string;
                };
            };
            readonly atLeastSaved: {
                readonly claims: {
                    readonly one: string;
                    readonly other: string;
                };
                readonly records: {
                    readonly one: string;
                    readonly other: string;
                };
            };
            readonly reported: string;
            readonly runs: {
                readonly heading: string;
                readonly empty: string;
                readonly noAutomation: string;
                readonly statuses: {
                    readonly ok: string;
                    readonly error: string;
                    readonly skipped: string;
                    readonly unknown: string;
                };
                readonly failedOne: string;
                readonly failed: string;
                readonly skippedOne: string;
                readonly skipped: string;
                readonly succeeded: {
                    readonly one: string;
                    readonly other: string;
                };
                readonly skippedRun: string;
                readonly skippedIncomplete: string;
                readonly noDetails: string;
                readonly showDetails: string;
                readonly finished: string;
            };
        };
    };
};
/** Bind reactive locale resolution to the OpenClaw Control UI host. */
export declare function bindLocale(host: {
    readonly locale?: string;
    ui?: {
        onLocaleChange?: (listener: (locale: string) => void) => () => void;
    };
}): () => void;
/** Subscribe to locale updates driven by `host.ui.onLocaleChange`. */
export declare function onLocaleUpdated(listener: (locale: string) => void): () => void;
/** Read current UI locale string. */
export declare function getLocale(): string;
/** Translate a dotted message key using the active Control UI locale with `en` fallback. */
export declare function t(key: string, params?: Readonly<Record<string, string>>): string;
export { enMessages, zhCnMessages };
//# sourceMappingURL=index.d.ts.map