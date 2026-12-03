import { type LoadedRecord, type VaultScope } from "./model.js";
import { type Ontology, type OntologySource } from "./ontology.js";
export type ScanIssue = {
    path: string;
    code: string;
    message: string;
};
export type ScanResult = {
    treeStamp: string;
    ontology: Ontology;
    ontologyFingerprint: string;
    records: LoadedRecord[];
    issues: ScanIssue[];
    sources?: OntologySource[];
    checkedAt?: string;
};
export type ScanOptions = {
    expectedScope?: VaultScope;
    overlayRecords?: LoadedRecord[];
    overlayArtifacts?: Record<string, string>;
    observe?: (records: LoadedRecord[]) => void;
};
/**
 * Two-level incremental Vault scanner (`treeStamp` + per-file stamp cache) that parses
 * `memory-sag-record-v1` Markdown files, validates ontology & references, and triggers
 * disk observation hooks.
 */
export declare class VaultScanner {
    private caches;
    /** Convenience one-shot scan without persistent caller cache. */
    static scan(partitionDir: string, options?: ScanOptions): Promise<ScanResult>;
    /** Scan `partitionDir`, reusing cached tree/file parses when disk stamps are unchanged. */
    scan(partitionDir: string, options?: ScanOptions): Promise<ScanResult>;
}
//# sourceMappingURL=scanner.d.ts.map