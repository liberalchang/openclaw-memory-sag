import { type LoadedRecord, type VaultEvidence } from "./model.js";
import { type LinkSpan } from "./markdown-links.js";
export type DocumentLink = LinkSpan & {
    id?: string;
    key: string;
};
/** Page-link targets shared by carries and verifications: current records plus redirect stubs. */
export declare function linkTargets(records: readonly LoadedRecord[], current: readonly LoadedRecord[]): {
    candidates: LoadedRecord[];
    canonical: (id: string) => string;
};
type Targets = ReturnType<typeof linkTargets>;
/**
 * Section text for another record path, with the section's links as the complete source
 * reads them. Inline relative links are rewritten for the new directory inside their parsed
 * spans only, so code, escapes and every other byte stay as written. The caller verifies the
 * links in the complete destination; anything else that would lead elsewhere rejects there.
 */
export declare function carryLinks(body: string, section: {
    start: number;
    end: number;
}, from: string, to: string, targets: Targets): {
    text: string;
    links: DocumentLink[];
    linked: Set<string>;
};
type Page = {
    title: string;
    body: string;
    path: string;
};
/**
 * Check an extraction in the complete pages, against the vault as it will be read: the
 * appended section's links lead where they did on the source, and no other link on either
 * page changes. A reference definition left behind, or a destination that ends inside an open
 * code block, changes the section's links even though its text arrives intact.
 */
export declare function verifyMovedLinks(moved: ReturnType<typeof carryLinks>, pages: {
    source: Page;
    shrunk: Page;
    target?: Page;
    landed: Page;
}, targets: Targets, at: {
    section: {
        start: number;
        end: number;
    };
    stubEnd: number;
    appended: number;
    destinationId: string;
}): void;
/** Source-page citations the section itself names by quote, retained path or filename. */
export declare function sectionEvidence(page: LoadedRecord, section: string): VaultEvidence[];
export declare const sameCitation: (a: VaultEvidence, b: VaultEvidence) => boolean;
/**
 * A claim revision with the destination page as its first entity. Its established
 * subjects stay: whether the source page is still relevant is the agent's call, made
 * explicitly with sag_annotate, not inferred from the claim's wording.
 */
export declare function relinkClaim(claim: LoadedRecord, destinationId: string, change: {
    reason: string;
    actor: string;
    requestId: string;
    at: string;
}): LoadedRecord;
export {};
//# sourceMappingURL=page-extract.d.ts.map