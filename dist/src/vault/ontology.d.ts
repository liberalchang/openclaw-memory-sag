import { Type, type Static } from "typebox";
import { type OntologyDefinition } from "./model.js";
declare const ManifestSchema: Type.TObject<{
    format: Type.TUnion<[Type.TLiteral<"memory-sag-ontology-v1">, Type.TLiteral<"knowledge-ontology-v1">]>;
    name: Type.TString;
    version: Type.TString;
    description: Type.TString;
    extends: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
    claim_kinds: Type.TOptional<Type.TArray<Type.TString>>;
    borrow_from: Type.TOptional<Type.TArray<Type.TObject<{
        ontology: Type.TString;
        types: Type.TOptional<Type.TArray<Type.TString>>;
        relationships: Type.TOptional<Type.TArray<Type.TString>>;
    }>>>;
    definitions: Type.TArray<Type.TObject<{
        name: Type.TString;
        label: Type.TString;
        description: Type.TString;
        kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"relationship">]>;
        directory: Type.TString;
        fields: Type.TArray<Type.TObject<{
            name: Type.TString;
            label: Type.TString;
            type: Type.TUnion<[Type.TLiteral<"string">, Type.TLiteral<"number">, Type.TLiteral<"boolean">, Type.TLiteral<"string[]">]>;
            required: Type.TOptional<Type.TBoolean>;
            values: Type.TOptional<Type.TArray<Type.TString>>;
        }>>;
        primitive: Type.TOptional<Type.TUnion<[Type.TLiteral<"entity">, Type.TLiteral<"media">, Type.TLiteral<"temporal">, Type.TLiteral<"annotation">, Type.TLiteral<"concept">]>>;
        aliases: Type.TOptional<Type.TArray<Type.TString>>;
        path_prefixes: Type.TOptional<Type.TArray<Type.TString>>;
        behaviors: Type.TOptional<Type.TObject<{
            extractable: Type.TBoolean;
            expert_routing: Type.TBoolean;
        }>>;
        from_types: Type.TOptional<Type.TArray<Type.TString>>;
        to_types: Type.TOptional<Type.TArray<Type.TString>>;
    }>>;
}>;
export type OntologyManifest = Static<typeof ManifestSchema>;
export type OntologyIssue = {
    path: string;
    code: string;
    message: string;
};
export type OntologySource = {
    path: string;
    raw: string;
    valid: boolean;
    manifest: OntologyManifest | null;
};
export type EffectiveDefinition = {
    definition: OntologyDefinition;
    source: string;
    ontology: string;
    version: string;
};
export type Ontology = {
    name: string;
    version: string;
    fingerprint: string;
    definitions: OntologyDefinition[];
    effectiveDefinitions: EffectiveDefinition[];
    chain: string[];
    claimKinds: string[];
};
/** Resolve the bundled `ontologies/memory-sag-default.yaml` path across `src/` and `dist/`. */
export declare function resolveBundledOntologyPath(): string;
/** Parse and validate one YAML ontology manifest, appending issues on failure. */
export declare function parseOntologySource(sourcePath: string, raw: string, issues: OntologyIssue[]): OntologySource;
/** Load and parse the bundled `memory-sag-default.yaml` ontology. */
export declare function loadBundledDefaultOntology(issues: OntologyIssue[]): OntologySource;
/** Resolve inheritance, selective borrowing, endpoint validity, and SHA-256 fingerprint. */
export declare function resolveOntologySources(sources: OntologySource[], issues: OntologyIssue[]): Ontology | null;
/** Collect ontology YAML sources from `<partitionDir>/ontology.yaml` and `<partitionDir>/ontologies/*.yaml`. */
export declare function collectPartitionOntologySources(vaultPartitionDir: string, issues: OntologyIssue[]): OntologySource[];
/**
 * Load and resolve the effective ontology for a Vault partition (`bundled` + optional
 * `<vaultPartitionDir>/ontology.yaml` / `ontologies/*.yaml`), returning its SHA-256 fingerprint.
 */
export declare function loadEffectiveOntology(vaultPartitionDir: string): Promise<{
    ontology: Ontology;
    fingerprint: string;
}>;
/** Expand a page type name symmetrically across declared aliases for query equivalence. */
export declare function expandTypes(ontology: Ontology | null, type: string): Set<string>;
/** Infer a page type from its relative Vault path prefixes when `type` is omitted. */
export declare function inferTypeFromPath(ontology: Ontology | null, relPath: string): string | undefined;
export {};
//# sourceMappingURL=ontology.d.ts.map