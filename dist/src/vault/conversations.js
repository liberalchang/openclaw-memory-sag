import { canonicalJson, digest } from "./model.js";
/** Largest conversation excerpt one finished lesson may retain. */
export const FINISH_EXCERPT_MAX_BYTES = 50_000;
/** Most lessons one finish call may publish. */
export const FINISH_LESSONS_MAX = 24;
const SESSION_KEY_PATTERN = /^\S+$/u;
/**
 * Reject a selected source or finish target that belongs to a different agent.
 * Only unprefixed keys and keys scoped to the caller's own agent are allowed.
 */
export function assertSessionKeyForAgent(sessionKey, agentId) {
    if (typeof sessionKey !== "string" || sessionKey.length === 0 || sessionKey.length > 512) {
        throw new Error("Expected a conversation session key between 1 and 512 characters.");
    }
    if (!SESSION_KEY_PATTERN.test(sessionKey)) {
        throw new Error("Conversation session keys must not contain whitespace.");
    }
    if (sessionKey.startsWith("agent:") && !sessionKey.startsWith(`agent:${agentId}:`)) {
        throw new Error("A selected source belongs to another agent.");
    }
}
/** Validate finish input shape and every lesson before any write is attempted. */
export function assertFinishConversationInput(input, agentId) {
    assertSessionKeyForAgent(input.sessionKey, agentId);
    if (!Number.isSafeInteger(input.through) || input.through < 0) {
        throw new Error("Conversation finish requires a non-negative integer through timestamp.");
    }
    if (input.listedAt !== undefined &&
        (!Number.isSafeInteger(input.listedAt) || input.listedAt < 0)) {
        throw new Error("Conversation finish listedAt must be a non-negative integer timestamp.");
    }
    if (!Array.isArray(input.lessons) || input.lessons.length > FINISH_LESSONS_MAX) {
        throw new Error(`Conversation finish accepts at most ${FINISH_LESSONS_MAX} lessons.`);
    }
    assertFinishLessons(input.lessons);
}
/** Validate every lesson's required text and excerpt, including the excerpt byte budget. */
export function assertFinishLessons(lessons) {
    for (const [index, lesson] of lessons.entries()) {
        if (typeof lesson.text !== "string" || lesson.text.trim().length === 0) {
            throw new Error(`Conversation lesson ${index} is missing non-empty text.`);
        }
        if (typeof lesson.excerpt !== "string" || lesson.excerpt.trim().length === 0) {
            throw new Error(`Conversation lesson ${index} is missing a non-empty excerpt.`);
        }
        if (Buffer.byteLength(lesson.excerpt, "utf8") > FINISH_EXCERPT_MAX_BYTES) {
            throw new Error(`Conversation lesson ${index} excerpt exceeds ${FINISH_EXCERPT_MAX_BYTES} bytes.`);
        }
    }
}
/** Hash only the window payload, excluding the listing observation (`listedAt`). */
export function finishConversationPayloadIntent(input) {
    const { listedAt: _listedAt, ...rest } = input;
    return digest(canonicalJson({ operation: "finishConversation", input: rest }));
}
/**
 * Derive the deterministic, stable UUID request id for one conversation window.
 * Replaying the same agent/vault/session/through window reuses the same publication.
 */
export function conversationWindowRequestId(vaultId, agentId, sessionKey, through) {
    const hex = digest(canonicalJson(["finishConversation", vaultId, agentId, sessionKey, through]));
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        `8${hex.slice(13, 16)}`,
        `a${hex.slice(17, 20)}`,
        hex.slice(20, 32),
    ].join("-");
}
/** Whether a checkpoint cursor already covers the listed activity time. */
export function checkpointCovers(checkpoint, updatedAt) {
    return checkpoint.listedAt !== undefined
        ? checkpoint.listedAt === updatedAt
        : checkpoint.through >= updatedAt;
}
/**
 * Compare a page of in-scope sources against saved checkpoints.
 * Returns every source as pending or covered, with previous cursors for pending sources.
 * This never grants history access and never advances a checkpoint.
 */
export function planConversations(input, checkpoints, agentId) {
    const byKey = new Map();
    for (const checkpoint of checkpoints) {
        byKey.set(checkpoint.sessionKey, checkpoint);
    }
    const pending = [];
    const previousCursors = [];
    const covered = [];
    for (const { sessionKey, updatedAt } of input.sources) {
        assertSessionKeyForAgent(sessionKey, agentId);
        const checkpoint = byKey.get(sessionKey);
        if (checkpoint && checkpointCovers(checkpoint, updatedAt)) {
            covered.push({
                sessionKey,
                through: checkpoint.through,
                updatedAt,
                ...(checkpoint.requestId ? { requestId: checkpoint.requestId } : {}),
            });
            continue;
        }
        pending.push(sessionKey);
        if (checkpoint) {
            previousCursors.push({ sessionKey, through: checkpoint.through });
        }
    }
    return {
        pending,
        covered,
        ...(previousCursors.length > 0 ? { previousCursors } : {}),
    };
}
//# sourceMappingURL=conversations.js.map