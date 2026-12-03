import type { LoadedRecord } from "../vault/model.js";
import { type Ontology, type OntologyIssue, type OntologySource } from "../vault/ontology.js";
export type OntologyViewInput = {
    view?: "catalog" | "definitions" | "sources" | "diagnostics";
    name?: string;
    includeRecords?: boolean;
    sourcePath?: string;
    maxChars?: number;
    offset?: number;
    limit?: number;
};
export type OntologyTypeSummary = {
    name: string;
    kind: "page" | "relationship";
    description?: string;
};
export type OntologyFieldView = {
    name: string;
    label: string;
    type: string;
    required: boolean;
    values?: string[];
};
export type OntologyDefinitionView = {
    name: string;
    label: string;
    kind: "page" | "relationship";
    description: string;
    directory: string;
    fields: OntologyFieldView[];
    aliases: string[];
    fromTypes?: string[];
    toTypes?: string[];
    source: {
        path: string;
        ontology: string;
        version: string;
    };
    recordCount: number;
    records?: Array<{
        id: string;
        title: string;
    }>;
    recordsTruncated?: boolean;
};
export type OntologyCatalogView = {
    view: "catalog";
    fingerprint: string;
    types: OntologyTypeSummary[];
    offset: number;
    nextOffset: number | null;
};
export type OntologyDefinitionsView = {
    view: "definitions";
    fingerprint: string;
    definition: OntologyDefinitionView;
};
export type OntologySourcesView = {
    view: "sources";
    fingerprint: string;
    sources: Array<{
        path: string;
        valid: boolean;
    }>;
    source?: {
        path: string;
        raw: string;
        totalChars: number;
    };
    offset: number;
    nextOffset: number | null;
};
export type OntologyDiagnosticsView = {
    view: "diagnostics";
    fingerprint: string;
    issues: OntologyIssue[];
    offset: number;
    nextOffset: number | null;
};
export type OntologyViewOutput = OntologyCatalogView | OntologyDefinitionsView | OntologySourcesView | OntologyDiagnosticsView;
export type OntologyViewSnapshot = {
    ontology: Ontology;
    sources?: readonly OntologySource[];
    issues: readonly OntologyIssue[];
    records?: readonly LoadedRecord[];
};
/** Project a resolved ontology snapshot into the paginated agent-facing views. */
export declare function projectOntologyView(snapshot: OntologyViewSnapshot, input?: OntologyViewInput): OntologyViewOutput;
/** Bundled-only ontology view for callers whose Store has no Vault partition yet. */
export declare function bundledOntologyView(input?: OntologyViewInput): OntologyViewOutput;
//# sourceMappingURL=view.d.ts.map