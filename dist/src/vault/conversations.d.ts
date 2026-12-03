import type { AssertionOrigin, ClaimKind, VaultEvidence } from "./model.js";
/** Largest conversation excerpt one finished lesson may retain. */
export declare const FINISH_EXCERPT_MAX_BYTES = 50000;
/** Most lessons one finish call may publish. */
export declare const FINISH_LESSONS_MAX = 24;
/** A lesson read from a finished conversation window, with its supporting excerpt. */
export type FinishLessonInput = {
    kind: ClaimKind;
    text: string;
    excerpt: string;
    entities?: string[];
    subject?: string;
    about?: string;
    infer_subject?: boolean;
    origin?: AssertionOrigin;
    occurred_at?: string;
    due_at?: string;
    valid_from?: string;
    valid_until?: string;
    expires_at?: string;
    owner?: string;
    attribution?: string;
    evidence?: VaultEvidence[];
    dependencies?: string[];
};
export type FinishConversationInput = {
    sessionKey: string;
    through: number;
    /**
     * Timestamp of the listed activity this window was read from. When present,
     * planning treats the window as covered only if a later listing matches it
     * exactly; omit it for cursor-only (`through >= updatedAt`) planning.
     */
    listedAt?: number;
    lessons: FinishLessonInput[];
};
/** One persisted conversation checkpoint cursor. */
export type ConversationCheckpoint = {
    sessionKey: string;
    through: number;
    listedAt?: number;
    updatedAt: number;
    requestId?: string;
};
export type ConversationPlanInput = {
    sources: Array<{
        sessionKey: string;
        updatedAt: number;
    }>;
};
export type ConversationPlanOutput = {
    pending: string[];
    previousCursors?: Array<{
        sessionKey: string;
        through: number;
    }>;
    covered: Array<{
        sessionKey: string;
        through: number;
        updatedAt: number;
        requestId?: string;
    }>;
};
export type ScribeCheckpoint = {
    sessionKey: string;
    through: number;
    listedAt?: number;
    updatedAt: number;
    requestId?: string;
};
export type ScribeStatusOutput = {
    checkpoints: ScribeCheckpoint[];
};
/**
 * Reject a selected source or finish target that belongs to a different agent.
 * Only unprefixed keys and keys scoped to the caller's own agent are allowed.
 */
export declare function assertSessionKeyForAgent(sessionKey: string, agentId: string): void;
/** Validate finish input shape and every lesson before any write is attempted. */
export declare function assertFinishConversationInput(input: FinishConversationInput, agentId: string): void;
/** Validate every lesson's required text and excerpt, including the excerpt byte budget. */
export declare function assertFinishLessons(lessons: FinishLessonInput[]): void;
/** Hash only the window payload, excluding the listing observation (`listedAt`). */
export declare function finishConversationPayloadIntent(input: FinishConversationInput): string;
/**
 * Derive the deterministic, stable UUID request id for one conversation window.
 * Replaying the same agent/vault/session/through window reuses the same publication.
 */
export declare function conversationWindowRequestId(vaultId: string, agentId: string, sessionKey: string, through: number): string;
/** Whether a checkpoint cursor already covers the listed activity time. */
export declare function checkpointCovers(checkpoint: ConversationCheckpoint, updatedAt: number): boolean;
/**
 * Compare a page of in-scope sources against saved checkpoints.
 * Returns every source as pending or covered, with previous cursors for pending sources.
 * This never grants history access and never advances a checkpoint.
 */
export declare function planConversations(input: ConversationPlanInput, checkpoints: Iterable<ConversationCheckpoint>, agentId: string): ConversationPlanOutput;
//# sourceMappingURL=conversations.d.ts.map