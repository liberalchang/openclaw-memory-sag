import { AccessDeniedError, resolveMemoryPrincipal, resolveStatusPrincipal } from "../access.js";
import { PLUGIN_ID } from "../config/defaults.js";
const DEFAULT_GET_LINES = 100;
const MAX_GET_LINES = 200;
function sliceLineWindow(text, startLineInput, maxLinesInput) {
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    const totalLines = lines.length;
    const startLine = Math.max(1, Math.floor(startLineInput ?? 1));
    const maxLines = Math.min(MAX_GET_LINES, Math.max(1, Math.floor(maxLinesInput ?? DEFAULT_GET_LINES)));
    const endLine = Math.min(totalLines, startLine + maxLines - 1);
    const sliced = startLine <= totalLines ? lines.slice(startLine - 1, endLine).join("\n") : "";
    return { startLine, endLine: Math.max(startLine - 1, endLine), totalLines, text: sliced };
}
function buildAnchorCitations(anchors) {
    return anchors.map((a) => ({
        anchorId: a.anchorId,
        sourceKind: a.sourceKind,
        sourceId: a.sourceId,
        path: a.path,
        sha256: a.sha256,
        startLine: a.relocatedStartLine ?? a.startLine,
        endLine: a.relocatedEndLine ?? a.endLine,
        quote: a.quote,
        state: a.state ?? "unverified",
        ...(a.similarity !== null && a.similarity !== undefined ? { similarity: a.similarity } : {}),
    }));
}
/**
 * Create the OpenClaw `memory-host-core` `providerRuntime` backed by `Stores` and
 * `FederatedSearchEngine`. Uses `fast` BM25 search (`automaticRecall: { eligible: false }`),
 * enforces `pinPrincipal` revocation, supports 1-based line `get()` (<= 200 lines) with
 * 5-state anchor citations, and leaks zero content for `purpose: "status"`.
 */
/**
 * Host-validated capability declaration (2026.12.1 contract). Mirrors what the
 * handles below actually implement: memory-sourced hits, offset pagination,
 * trigger/project candidates, no project filter, no write-through store.
 */
const PROVIDER_CAPABILITIES = {
    sources: ["memory"],
    pagination: true,
    candidates: ["trigger", "project"],
    projectFilter: false,
    store: false,
};
export function createMemorySagProviderRuntime(stores, federated) {
    return {
        async open(input) {
            const ctx = (input.context ?? {});
            const aud = ctx.authority?.audience;
            if (aud?.kind === "conversation" && aud.sessionKey) {
                await stores.grantFor(aud.sessionKey);
            }
            const storeKey = stores.resolveStore(input.agentId);
            const initialPrincipal = input.purpose === "status" && ctx.authority?.kind !== "session"
                ? resolveStatusPrincipal({
                    agentId: input.agentId,
                    storeKey,
                    sandboxed: Boolean(ctx.sandboxed),
                })
                : resolveMemoryPrincipal({
                    agentId: input.agentId,
                    authority: ctx.authority,
                    purpose: input.purpose,
                    grantLookup: (key) => stores.getCachedGrant(key),
                    storeKey,
                    write: false,
                    writesEnabled: stores.currentConfig.writesEnabled,
                    sandboxed: Boolean(ctx.sandboxed),
                });
            if (input.purpose === "status") {
                const snap = await stores.snapshot();
                const initialized = snap.stores.some((s) => s.storeKey === initialPrincipal.storeKey && s.status === "active");
                return {
                    provider: {
                        capabilities: PROVIDER_CAPABILITIES,
                        async close() { },
                        async search() {
                            return {
                                hits: [],
                                automaticRecall: { eligible: false },
                                purpose: "status",
                            };
                        },
                        async get() {
                            throw new AccessDeniedError("Content read is disabled for purpose=status.");
                        },
                        async candidates() {
                            return { candidates: [], purpose: "status" };
                        },
                        async health() {
                            return {
                                status: "ready",
                                ok: true,
                                providerId: PLUGIN_ID,
                                storeKey: initialPrincipal.storeKey,
                                initialized,
                                canReadLibrary: initialPrincipal.canReadLibrary,
                                purpose: "status",
                            };
                        },
                    },
                };
            }
            const { store, access } = await stores.forPrincipal(initialPrincipal);
            const getStorageClient = () => {
                if (!store.client) {
                    throw new Error(`StorageClient unavailable for store "${access.storeKey}".`);
                }
                return store.client;
            };
            return {
                provider: {
                    capabilities: PROVIDER_CAPABILITIES,
                    async close() { },
                    async search(req) {
                        access.assertCurrent();
                        const query = typeof req.query === "string" ? req.query : "";
                        if (!query.trim()) {
                            return { hits: [], automaticRecall: { eligible: false } };
                        }
                        const requestedScope = req.scope === "vault" || req.scope === "library" || req.scope === "all"
                            ? req.scope
                            : access.canReadLibrary
                                ? "all"
                                : "vault";
                        const limit = typeof req.limit === "number" && Number.isFinite(req.limit)
                            ? Math.max(1, Math.min(100, Math.floor(req.limit)))
                            : 20;
                        const result = await federated.search(access, {
                            query,
                            scope: requestedScope,
                            mode: "fast",
                            limit,
                            offset: typeof req.offset === "number" && Number.isFinite(req.offset)
                                ? Math.max(0, Math.floor(req.offset))
                                : 0,
                        });
                        return {
                            hits: result.hits.map((h) => ({
                                id: h.sourceId,
                                chunkId: h.chunkId,
                                providerId: PLUGIN_ID,
                                sourceKind: h.sourceKind,
                                sourceId: h.sourceId,
                                title: h.title,
                                heading: h.heading,
                                path: h.path,
                                startLine: h.startLine,
                                endLine: h.endLine,
                                score: h.score,
                                snippet: h.text,
                                hasEvidenceWarning: Boolean(h.hasEvidenceWarning),
                                ...(h.anchorWarnings ? { anchorWarnings: h.anchorWarnings } : {}),
                                citations: [
                                    {
                                        sourceKind: h.sourceKind,
                                        id: h.sourceId,
                                        path: h.path,
                                        startLine: h.startLine,
                                        endLine: h.endLine,
                                        ...(h.sha256 ? { sha256: h.sha256 } : {}),
                                    },
                                ],
                            })),
                            automaticRecall: { eligible: false },
                            backend: result.backend,
                            degraded: result.degraded,
                        };
                    },
                    async get(req) {
                        access.assertCurrent();
                        const refId = req.reference.id;
                        const maxLines = Math.min(MAX_GET_LINES, Math.max(1, Math.floor(req.maxLines ?? DEFAULT_GET_LINES)));
                        const startLine = Math.max(1, Math.floor(req.startLine ?? 1));
                        const libClient = stores.libraryClient;
                        if (refId.startsWith("lib:") || refId.startsWith("lib-") || refId.startsWith("mnt-")) {
                            if (!access.canReadLibrary || !libClient || typeof libClient.readFileWindow !== "function") {
                                throw new AccessDeniedError("Library read denied or LibraryClient unavailable.");
                            }
                            const fileId = refId.startsWith("lib:") ? refId.slice(4) : refId;
                            if (!fileId) {
                                throw new Error(`Library file not found: "${refId}"`);
                            }
                            const win = await libClient.readFileWindow({
                                fileId,
                                startLine,
                                endLine: startLine + maxLines - 1,
                                storeKey: access.storeKey,
                                agentId: access.agentId,
                                canReadLibrary: true,
                            }, access.assertCurrent);
                            return {
                                id: win.fileId,
                                providerId: PLUGIN_ID,
                                sourceKind: "library",
                                title: win.filename,
                                path: win.path,
                                sha256: win.sha256,
                                stale: win.stale,
                                startLine: win.startLine,
                                endLine: win.endLine,
                                totalLines: win.totalLines,
                                text: win.text,
                            };
                        }
                        const client = getStorageClient();
                        const { found, anchors } = await store.enqueue(async () => {
                            const res = await client.record(access, { id: refId });
                            if (!res.record) {
                                return { found: null, anchors: [] };
                            }
                            const anc = await client.listEvidenceAnchors(access, { recordId: res.record.id });
                            return { found: res.record, anchors: anc };
                        }, { assertCurrent: access.assertCurrent });
                        if (!found) {
                            throw new Error(`Memory record "${refId}" not found.`);
                        }
                        const windowed = sliceLineWindow(found.body, startLine, maxLines);
                        const warnings = anchors.filter((a) => a.state === "missing" || a.state === "unverified");
                        return {
                            id: found.id,
                            providerId: PLUGIN_ID,
                            sourceKind: "vault",
                            kind: found.kind,
                            type: found.type,
                            title: found.title,
                            path: found.path,
                            revision: found.revision,
                            hash: found.hash,
                            startLine: windowed.startLine,
                            endLine: windowed.endLine,
                            totalLines: windowed.totalLines,
                            text: windowed.text,
                            citations: buildAnchorCitations(anchors),
                            hasEvidenceWarning: warnings.length > 0,
                            ...(warnings.length > 0
                                ? {
                                    evidenceWarnings: warnings.map((w) => ({
                                        anchorId: w.anchorId,
                                        state: w.state,
                                        path: w.path,
                                        quote: w.quote,
                                    })),
                                }
                                : {}),
                        };
                    },
                    async candidates(req) {
                        access.assertCurrent();
                        const query = typeof req.query === "string" ? req.query : undefined;
                        const limit = typeof req.limit === "number" && Number.isFinite(req.limit)
                            ? Math.max(1, Math.min(50, Math.floor(req.limit)))
                            : 15;
                        const client = getStorageClient();
                        const vaultRes = await store.enqueue(() => client.records(access, { query, lifecycle: "active", limit }), { assertCurrent: access.assertCurrent });
                        const items = vaultRes.records.map((r) => ({
                            id: r.id,
                            sourceKind: "vault",
                            kind: r.kind,
                            type: r.type,
                            title: r.title,
                            path: r.path,
                        }));
                        const libClient = stores.libraryClient;
                        if (access.canReadLibrary &&
                            req.includeLibrary === true &&
                            libClient &&
                            typeof libClient.listFiles === "function") {
                            const files = await libClient.listFiles({ storeKey: access.storeKey, agentId: access.agentId, canReadLibrary: true }, access.assertCurrent);
                            const q = query?.toLowerCase().trim() ?? "";
                            for (const f of files) {
                                if (q && !f.filename.toLowerCase().includes(q) && !f.relPath.toLowerCase().includes(q)) {
                                    continue;
                                }
                                items.push({
                                    id: f.fileId,
                                    sourceKind: "library",
                                    title: f.filename,
                                    path: f.relPath,
                                    parseStatus: f.parseStatus,
                                });
                                if (items.length >= limit * 2)
                                    break;
                            }
                        }
                        return { candidates: items.slice(0, limit) };
                    },
                    async health() {
                        access.assertCurrent();
                        const client = getStorageClient();
                        const st = await store.enqueue(() => client.status(access), {
                            assertCurrent: access.assertCurrent,
                        });
                        const healthy = st.conflictMutations === 0;
                        return {
                            status: healthy ? "ready" : "degraded",
                            ...(healthy ? {} : { message: `${st.conflictMutations} conflicting memory mutation(s) pending` }),
                            ok: healthy,
                            providerId: PLUGIN_ID,
                            storeKey: access.storeKey,
                            vaultId: st.vaultId,
                            scope: st.scope,
                            canReadLibrary: access.canReadLibrary,
                            recordCounts: st.recordCounts,
                            pendingMutations: st.pendingMutations,
                            conflictMutations: st.conflictMutations,
                        };
                    },
                },
            };
        },
    };
}
//# sourceMappingURL=provider.js.map