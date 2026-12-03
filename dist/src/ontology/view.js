import { truncateUtf16Safe } from "../host-compat/text.js";
import { loadBundledDefaultOntology, resolveOntologySources, } from "../vault/ontology.js";
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const DEFAULT_MAX_CHARS = 12_000;
const MAX_MAX_CHARS = 12_000;
const clampLimit = (limit) => Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit ?? DEFAULT_LIMIT)));
const page = (items, offsetInput, limitInput) => {
    const offset = Math.max(0, Math.trunc(offsetInput ?? 0));
    const limit = clampLimit(limitInput);
    const slice = items.slice(offset, offset + limit);
    return {
        slice,
        offset,
        nextOffset: offset + limit < items.length ? offset + limit : null,
    };
};
function definitionView(definition, effective, records, includeRecords) {
    const related = records.filter((record) => definition.kind === "page"
        ? record.kind === "page" && record.type === definition.name
        : record.kind === "relationship" && record.metadata.label === definition.name);
    return {
        name: definition.name,
        label: definition.label,
        kind: definition.kind,
        description: definition.description,
        directory: definition.directory,
        fields: definition.fields.map((field) => ({
            name: field.name,
            label: field.label,
            type: field.type,
            required: field.required ?? false,
            ...(field.values ? { values: field.values } : {}),
        })),
        aliases: definition.aliases ?? [],
        ...(definition.from_types ? { fromTypes: definition.from_types } : {}),
        ...(definition.to_types ? { toTypes: definition.to_types } : {}),
        source: {
            path: effective?.source ?? "",
            ontology: effective?.ontology ?? "",
            version: effective?.version ?? "",
        },
        recordCount: related.length,
        ...(includeRecords ? { records: related.slice(0, 10).map((r) => ({ id: r.id, title: r.title })) } : {}),
        ...(includeRecords && related.length > 10 ? { recordsTruncated: true } : {}),
    };
}
/** Project a resolved ontology snapshot into the paginated agent-facing views. */
export function projectOntologyView(snapshot, input = {}) {
    const view = input.view ?? "catalog";
    const fingerprint = snapshot.ontology.fingerprint;
    const records = snapshot.records ?? [];
    if (view === "catalog") {
        const types = snapshot.ontology.definitions.map((definition) => ({
            name: definition.name,
            kind: definition.kind,
            description: definition.description,
        }));
        const paged = page(types, input.offset, input.limit);
        return {
            view: "catalog",
            fingerprint,
            types: paged.slice,
            offset: paged.offset,
            nextOffset: paged.nextOffset,
        };
    }
    if (view === "definitions") {
        if (!input.name) {
            throw new Error("Ontology definitions view requires a definition name.");
        }
        const definition = snapshot.ontology.definitions.find((item) => item.name === input.name);
        if (!definition) {
            throw new Error(`Ontology definition "${input.name}" was not found.`);
        }
        const effective = snapshot.ontology.effectiveDefinitions.find((item) => item.definition.name === input.name);
        return {
            view: "definitions",
            fingerprint,
            definition: definitionView(definition, effective, records, input.includeRecords === true),
        };
    }
    if (view === "sources") {
        const sources = [...(snapshot.sources ?? [])].map((source) => ({
            path: source.path,
            valid: source.valid,
        }));
        if (input.sourcePath) {
            const source = (snapshot.sources ?? []).find((item) => item.path === input.sourcePath);
            if (!source) {
                throw new Error(`Ontology source "${input.sourcePath}" was not found.`);
            }
            const maxChars = Math.min(MAX_MAX_CHARS, Math.max(1, Math.trunc(input.maxChars ?? DEFAULT_MAX_CHARS)));
            return {
                view: "sources",
                fingerprint,
                sources,
                source: {
                    path: source.path,
                    raw: truncateUtf16Safe(source.raw, maxChars),
                    totalChars: source.raw.length,
                },
                offset: 0,
                nextOffset: null,
            };
        }
        const paged = page(sources, input.offset, input.limit);
        return {
            view: "sources",
            fingerprint,
            sources: paged.slice,
            offset: paged.offset,
            nextOffset: paged.nextOffset,
        };
    }
    const paged = page([...snapshot.issues], input.offset, input.limit);
    return {
        view: "diagnostics",
        fingerprint,
        issues: paged.slice,
        offset: paged.offset,
        nextOffset: paged.nextOffset,
    };
}
/** Bundled-only ontology view for callers whose Store has no Vault partition yet. */
export function bundledOntologyView(input = {}) {
    const issues = [];
    const source = loadBundledDefaultOntology(issues);
    const ontology = resolveOntologySources([source], issues);
    if (!ontology) {
        throw new Error(`Bundled ontology unavailable: ${issues.map((issue) => issue.message).join("; ") || "unknown error"}`);
    }
    return projectOntologyView({ ontology, sources: [source], issues, records: [] }, input);
}
//# sourceMappingURL=view.js.map