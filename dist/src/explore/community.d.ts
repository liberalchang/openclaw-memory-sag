export type CommunityNodeInput = {
    id: string;
    title: string;
    terms: ReadonlyArray<{
        term: string;
        weight: number;
    }>;
};
export type CommunityEdgeInput = {
    from: string;
    to: string;
    score: number;
};
export type ExploreCommunity = {
    id: string;
    label: string;
    memberCount: number;
    internalEdges: number;
    degree: number;
    topTerms: Array<{
        term: string;
        weight: number;
    }>;
    representativeId: string;
    memberIds: string[];
};
export type ExploreCommunityEdge = {
    from: string;
    to: string;
    weight: number;
    score: number;
    terms: Array<{
        term: string;
        score: number;
    }>;
};
export type DetectCommunitiesOptions = {
    idPrefix?: string;
    maxCommunities?: number;
    maxTopTerms?: number;
    maxRounds?: number;
};
export type BuildCommunityEdgesOptions = {
    maxEdges?: number;
    maxTerms?: number;
};
/**
 * Deterministic weighted label propagation. Nodes are visited by id ASC and ties
 * choose the lexicographically smallest label, so the same input always yields the
 * same communities. Isolated nodes share one bucket, and the result is capped at
 * `maxCommunities` by folding the tail into an `other` bucket.
 */
export declare function detectExploreCommunities(nodes: ReadonlyArray<CommunityNodeInput>, edges: ReadonlyArray<CommunityEdgeInput>, options?: DetectCommunitiesOptions): ExploreCommunity[];
/**
 * Aggregate stored edges into community-level edges (both endpoints inside one
 * source). `from`/`to` are canonicalized so the pair is stable regardless of input.
 */
export declare function buildCommunityEdges(communities: ReadonlyArray<Pick<ExploreCommunity, "id" | "memberIds">>, edges: ReadonlyArray<CommunityEdgeInput & {
    terms?: ReadonlyArray<{
        term: string;
        score: number;
    }>;
}>, options?: BuildCommunityEdgesOptions): ExploreCommunityEdge[];
/** Lightweight community-level inverted index between Vault and Library communities. */
export declare function buildCrossSourceCommunityEdges(vaultCommunities: ReadonlyArray<Pick<ExploreCommunity, "id" | "topTerms">>, libraryCommunities: ReadonlyArray<Pick<ExploreCommunity, "id" | "topTerms">>, maxEdges?: number): ExploreCommunityEdge[];
//# sourceMappingURL=community.d.ts.map