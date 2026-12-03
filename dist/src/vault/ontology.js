import { createHash } from "node:crypto";
import { existsSync, lstatSync, openSync, closeSync, readFileSync, readdirSync, constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { Check, Errors } from "typebox/value";
import { getPluginPackageRoot } from "../host-compat/worker.js";
import { AUXILIARY_MAX_BYTES, CLAIM_KINDS, NameSchema, OntologyDefinitionSchema, TextSchema, canonicalJson, parseYamlStrict, } from "./model.js";
const DEFAULT_ONTOLOGY_FILENAME = "memory-sag-default.yaml";
const ManifestSchema = Type.Object({
    format: Type.Union([
        Type.Literal("memory-sag-ontology-v1"),
        Type.Literal("knowledge-ontology-v1"),
    ]),
    name: NameSchema,
    version: Type.String({ maxLength: 40, pattern: "^\\d+\\.\\d+\\.\\d+$" }),
    description: TextSchema(2000),
    extends: Type.Optional(Type.Union([NameSchema, Type.Null()])),
    claim_kinds: Type.Optional(Type.Array(NameSchema, { maxItems: 32 })),
    borrow_from: Type.Optional(Type.Array(Type.Object({
        ontology: NameSchema,
        types: Type.Optional(Type.Array(NameSchema, { maxItems: 100 })),
        relationships: Type.Optional(Type.Array(NameSchema, { maxItems: 100 })),
    }, { additionalProperties: false }), { maxItems: 20 })),
    definitions: Type.Array(OntologyDefinitionSchema, { maxItems: 100 }),
}, { additionalProperties: false });
/** Resolve the bundled `ontologies/memory-sag-default.yaml` path across `src/` and `dist/`. */
export function resolveBundledOntologyPath() {
    const packageRoot = getPluginPackageRoot();
    const primary = path.join(packageRoot, "ontologies", DEFAULT_ONTOLOGY_FILENAME);
    if (existsSync(primary)) {
        return primary;
    }
    let cursor = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 6; i += 1) {
        const candidate = path.join(cursor, "ontologies", DEFAULT_ONTOLOGY_FILENAME);
        if (existsSync(candidate)) {
            return candidate;
        }
        const parent = path.dirname(cursor);
        if (parent === cursor) {
            break;
        }
        cursor = parent;
    }
    return primary;
}
function readRegularUtf8File(filePath, maxBytes) {
    const st = lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
        throw new Error(`Unsafe non-regular ontology file: ${filePath}`);
    }
    if (st.size > maxBytes) {
        throw new Error(`Ontology file exceeds ${maxBytes} bytes: ${filePath}`);
    }
    const noFollowFlag = constants.O_NOFOLLOW ?? 0;
    const fd = openSync(filePath, constants.O_RDONLY | noFollowFlag);
    try {
        const raw = readFileSync(fd, "utf8");
        if (Buffer.byteLength(raw, "utf8") > maxBytes) {
            throw new Error(`Ontology file exceeds ${maxBytes} bytes: ${filePath}`);
        }
        return raw;
    }
    finally {
        closeSync(fd);
    }
}
/** Parse and validate one YAML ontology manifest, appending issues on failure. */
export function parseOntologySource(sourcePath, raw, issues) {
    try {
        const parsed = parseYamlStrict(raw);
        if (!Check(ManifestSchema, parsed)) {
            const detail = [...Errors(ManifestSchema, parsed)]
                .map((e) => `${e.instancePath || "/"}: ${e.message}`)
                .join("; ");
            throw new Error(detail);
        }
        const seen = new Set();
        for (const def of parsed.definitions) {
            if (seen.has(def.name)) {
                throw new Error(`Duplicate definition: ${def.name}`);
            }
            seen.add(def.name);
            if (new Set(def.fields.map((f) => f.name)).size !== def.fields.length) {
                throw new Error(`Duplicate fields in definition: ${def.name}`);
            }
            for (const field of def.fields) {
                if (field.values && (field.type !== "string" || field.values.length === 0)) {
                    throw new Error(`Field ${def.name}.${field.name}: values requires a non-empty string enumeration`);
                }
                field.required ??= false;
            }
            if (def.kind === "page") {
                if (!def.primitive || def.from_types || def.to_types) {
                    throw new Error(`Page ${def.name} requires a primitive and cannot declare relationship endpoints`);
                }
                def.aliases ??= [];
                def.path_prefixes ??= [def.directory];
                def.behaviors ??= { extractable: false, expert_routing: false };
            }
            else {
                if (def.primitive || def.aliases || def.path_prefixes || def.behaviors) {
                    throw new Error(`Relationship ${def.name} cannot declare page settings`);
                }
                if (def.from_types?.length === 0 || def.to_types?.length === 0) {
                    throw new Error(`Relationship ${def.name}: omit endpoint constraints for unrestricted pages`);
                }
            }
        }
        return { path: sourcePath, raw, valid: true, manifest: parsed };
    }
    catch (err) {
        issues.push({
            path: sourcePath,
            code: "invalid-ontology",
            message: (err instanceof Error ? err.message : String(err)).slice(0, 1000),
        });
        return { path: sourcePath, raw, valid: false, manifest: null };
    }
}
let cachedDefaultOntology;
/** Load and parse the bundled `memory-sag-default.yaml` ontology. */
export function loadBundledDefaultOntology(issues) {
    const sourceLabel = `bundled:${DEFAULT_ONTOLOGY_FILENAME}`;
    if (cachedDefaultOntology?.valid && cachedDefaultOntology.manifest) {
        return {
            path: cachedDefaultOntology.path,
            raw: cachedDefaultOntology.raw,
            valid: true,
            manifest: structuredClone(cachedDefaultOntology.manifest),
        };
    }
    try {
        const filePath = resolveBundledOntologyPath();
        const raw = readRegularUtf8File(filePath, AUXILIARY_MAX_BYTES * 4);
        const parsed = parseOntologySource(sourceLabel, raw, issues);
        if (parsed.valid && parsed.manifest) {
            cachedDefaultOntology = {
                path: parsed.path,
                raw: parsed.raw,
                valid: true,
                manifest: structuredClone(parsed.manifest),
            };
        }
        return parsed;
    }
    catch (err) {
        issues.push({
            path: sourceLabel,
            code: "invalid-ontology",
            message: err instanceof Error ? err.message : "Bundled default ontology is unavailable.",
        });
        return { path: sourceLabel, raw: "", valid: false, manifest: null };
    }
}
function mergeOntologyLayers(layersHighToLow) {
    const root = layersHighToLow.at(-1) ?? [];
    const base = new Map(root.map((d) => [d.definition.name, d]));
    for (const layer of [...layersHighToLow.slice(0, -1)].reverse()) {
        for (const def of layer) {
            if (base.has(def.definition.name)) {
                base.set(def.definition.name, def);
            }
        }
    }
    const additions = new Map();
    for (const layer of layersHighToLow) {
        for (const def of layer) {
            if (!base.has(def.definition.name) && !additions.has(def.definition.name)) {
                additions.set(def.definition.name, def);
            }
        }
    }
    return [...additions.values(), ...base.values()];
}
/** Resolve inheritance, selective borrowing, endpoint validity, and SHA-256 fingerprint. */
export function resolveOntologySources(sources, issues) {
    const root = sources.find((s) => s.path === "ontology.yaml") ??
        sources.find((s) => s.path === `bundled:${DEFAULT_ONTOLOGY_FILENAME}`);
    const byName = new Map();
    for (const source of sources) {
        if (source.manifest) {
            byName.set(source.manifest.name, [...(byName.get(source.manifest.name) ?? []), source]);
        }
    }
    for (const [ontName, matches] of byName) {
        if (matches.length > 1) {
            for (const match of matches) {
                match.valid = false;
                issues.push({
                    path: match.path,
                    code: "duplicate-ontology",
                    message: `Ontology name ${ontName} is ambiguous; none activated.`,
                });
            }
        }
    }
    try {
        if (!root?.valid || !root.manifest) {
            throw new Error("Active ontology is invalid or unavailable; no fallback activated.");
        }
        const getUnique = (ontName) => {
            const matches = byName.get(ontName);
            if (matches?.length !== 1 || !matches[0].valid) {
                throw new Error(`Missing, invalid, or ambiguous ontology: ${ontName}`);
            }
            return matches[0];
        };
        const ownDefinitions = (s) => s.manifest.definitions.map((definition) => ({
            definition,
            source: s.path,
            ontology: s.manifest.name,
            version: s.manifest.version,
        }));
        const chain = [root];
        while (chain.at(-1).manifest.extends) {
            const parent = getUnique(chain.at(-1).manifest.extends);
            if (chain.includes(parent)) {
                throw new Error("Ontology inheritance cycle detected.");
            }
            if (chain.length >= 8) {
                throw new Error("Ontology inheritance exceeds eight levels.");
            }
            chain.push(parent);
        }
        const borrowed = [];
        for (const borrow of root.manifest.borrow_from ?? []) {
            const donor = getUnique(borrow.ontology);
            for (const [kind, names] of [
                ["page", borrow.types ?? []],
                ["relationship", borrow.relationships ?? []],
            ]) {
                for (const borrowedName of names) {
                    const found = ownDefinitions(donor).find((d) => d.definition.kind === kind && d.definition.name === borrowedName);
                    if (!found) {
                        throw new Error(`Borrowed ${kind} "${borrowedName}" is not declared by ${borrow.ontology}`);
                    }
                    borrowed.push(found);
                }
            }
        }
        const layers = [ownDefinitions(root), borrowed, ...chain.slice(1).map(ownDefinitions)];
        const kinds = new Map();
        for (const layer of layers) {
            for (const item of layer) {
                const previous = kinds.get(item.definition.name);
                if (previous && previous !== item.definition.kind) {
                    throw new Error(`Definition "${item.definition.name}" changes record kind.`);
                }
                kinds.set(item.definition.name, item.definition.kind);
            }
        }
        const pages = mergeOntologyLayers(chain.length === 1 ? [ownDefinitions(root), borrowed, ownDefinitions(root)] : layers).filter((d) => d.definition.kind === "page");
        const relationships = new Map();
        for (const layer of layers) {
            for (const item of layer) {
                if (item.definition.kind === "relationship" && !relationships.has(item.definition.name)) {
                    relationships.set(item.definition.name, item);
                }
            }
        }
        const effectiveDefinitions = [...pages, ...relationships.values()];
        if (effectiveDefinitions.length > 500) {
            throw new Error("Resolved ontology exceeds 500 definitions.");
        }
        const pageNames = new Set(pages.map((d) => d.definition.name));
        for (const { definition } of effectiveDefinitions) {
            for (const endpoint of [...(definition.from_types ?? []), ...(definition.to_types ?? [])]) {
                if (!pageNames.has(endpoint)) {
                    throw new Error(`Relationship "${definition.name}": endpoint "${endpoint}" is not a declared page type.`);
                }
            }
        }
        const claimKinds = [...(root.manifest.claim_kinds ?? CLAIM_KINDS)];
        const definitions = effectiveDefinitions.map((d) => d.definition);
        const effective = {
            name: root.manifest.name,
            version: root.manifest.version,
            definitions,
            claimKinds,
        };
        const fingerprint = createHash("sha256").update(canonicalJson(effective)).digest("hex");
        return {
            ...effective,
            fingerprint,
            effectiveDefinitions,
            chain: chain.map((s) => `${s.manifest.name}@${s.manifest.version}`),
        };
    }
    catch (err) {
        issues.push({
            path: root?.path ?? "ontology.yaml",
            code: "ontology-unavailable",
            message: (err instanceof Error ? err.message : String(err)).slice(0, 1000),
        });
        return null;
    }
}
/** Collect ontology YAML sources from `<partitionDir>/ontology.yaml` and `<partitionDir>/ontologies/*.yaml`. */
export function collectPartitionOntologySources(vaultPartitionDir, issues) {
    const sources = [loadBundledDefaultOntology(issues)];
    if (!existsSync(vaultPartitionDir)) {
        return sources;
    }
    const rootStat = lstatSync(vaultPartitionDir);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        issues.push({
            path: ".",
            code: "unsafe-path",
            message: "Partition directory must be a non-symlink directory.",
        });
        return sources;
    }
    const rootOntPath = path.join(vaultPartitionDir, "ontology.yaml");
    if (existsSync(rootOntPath)) {
        try {
            const raw = readRegularUtf8File(rootOntPath, AUXILIARY_MAX_BYTES);
            sources.push(parseOntologySource("ontology.yaml", raw, issues));
        }
        catch (err) {
            sources.push({ path: "ontology.yaml", raw: "", valid: false, manifest: null });
            issues.push({
                path: "ontology.yaml",
                code: "invalid-ontology",
                message: err instanceof Error ? err.message : String(err),
            });
        }
    }
    const ontologiesDir = path.join(vaultPartitionDir, "ontologies");
    if (existsSync(ontologiesDir)) {
        const dirStat = lstatSync(ontologiesDir);
        if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
            issues.push({
                path: "ontologies",
                code: "unsafe-path",
                message: "ontologies/ must be a non-symlink directory.",
            });
        }
        else {
            for (const name of [...readdirSync(ontologiesDir)].sort()) {
                if (!/\.ya?ml$/i.test(name)) {
                    continue;
                }
                const rel = `ontologies/${name}`;
                try {
                    const raw = readRegularUtf8File(path.join(ontologiesDir, name), AUXILIARY_MAX_BYTES);
                    sources.push(parseOntologySource(rel, raw, issues));
                }
                catch (err) {
                    sources.push({ path: rel, raw: "", valid: false, manifest: null });
                    issues.push({
                        path: rel,
                        code: "invalid-ontology",
                        message: err instanceof Error ? err.message : String(err),
                    });
                }
            }
        }
    }
    return sources;
}
/**
 * Load and resolve the effective ontology for a Vault partition (`bundled` + optional
 * `<vaultPartitionDir>/ontology.yaml` / `ontologies/*.yaml`), returning its SHA-256 fingerprint.
 */
export async function loadEffectiveOntology(vaultPartitionDir) {
    const issues = [];
    const sources = collectPartitionOntologySources(vaultPartitionDir, issues);
    const ontology = resolveOntologySources(sources, issues);
    if (!ontology) {
        const details = issues.map((i) => `${i.path}: ${i.message}`).join("; ");
        throw new Error(`Effective ontology unavailable: ${details || "unknown error"}`);
    }
    return { ontology, fingerprint: ontology.fingerprint };
}
/** Expand a page type name symmetrically across declared aliases for query equivalence. */
export function expandTypes(ontology, type) {
    const names = new Set([type]);
    let changed = true;
    while (changed) {
        changed = false;
        for (const def of ontology?.definitions ?? []) {
            if (def.kind !== "page") {
                continue;
            }
            const group = [def.name, ...(def.aliases ?? [])];
            if (group.some((n) => names.has(n))) {
                for (const n of group) {
                    if (!names.has(n)) {
                        names.add(n);
                        changed = true;
                    }
                }
            }
        }
    }
    return names;
}
/** Infer a page type from its relative Vault path prefixes when `type` is omitted. */
export function inferTypeFromPath(ontology, relPath) {
    const normalized = relPath.replace(/\\/g, "/");
    return ontology?.definitions.find((def) => def.kind === "page" && def.path_prefixes?.some((prefix) => normalized.startsWith(prefix)))?.name;
}
//# sourceMappingURL=ontology.js.map