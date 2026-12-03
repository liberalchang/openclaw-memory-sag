import * as fs from "node:fs";
import path from "node:path";
import { mergeProblem } from "./lifecycle.js";
import { AUXILIARY_MAX_BYTES, RECORD_MAX_BYTES, digest, parseMarkdownRecord, temporalProblems, } from "./model.js";
import { inferTypeFromPath, loadBundledDefaultOntology, parseOntologySource, resolveOntologySources, } from "./ontology.js";
const MAX_SCAN_DEPTH = 8;
const MAX_SCAN_ENTRIES = 50_000;
const RACY_WINDOW_MS = 2000;
const O_NOFOLLOW_SAFE = fs.constants.O_NOFOLLOW ?? 0;
const EMPTY_ONTOLOGY = {
    name: "unavailable",
    version: "0.0.0",
    fingerprint: "",
    definitions: [],
    effectiveDefinitions: [],
    chain: [],
    claimKinds: [],
};
function computeFileStamp(absPath, observed) {
    try {
        const s = observed ?? fs.lstatSync(absPath, { bigint: true });
        return `${s.mode}:${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    }
    catch (err) {
        return `error:${err.code ?? "unknown"}`;
    }
}
function isStampSettled(stamp, now = Date.now()) {
    if (!/^\d+(?::\d+){5}$/.test(stamp)) {
        return false;
    }
    const parts = stamp.split(":");
    const mtimeNs = BigInt(parts[parts.length - 2]);
    const ctimeNs = BigInt(parts[parts.length - 1]);
    const newestMs = Number((mtimeNs > ctimeNs ? mtimeNs : ctimeNs) / 1000000n);
    return now - newestMs > RACY_WINDOW_MS;
}
function sameVaultScope(candidate, expected) {
    if (candidate.visibility !== expected.visibility) {
        return false;
    }
    if (candidate.visibility === "conversation" && expected.visibility === "conversation") {
        return candidate.sessionId === expected.sessionId;
    }
    return true;
}
function readBoundedUtf8(absPath, maxBytes) {
    const before = fs.lstatSync(absPath);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) {
        throw new Error(`Unsafe file "${absPath}" (symlink, hardlink, or non-regular file).`);
    }
    if (before.size > maxBytes) {
        throw new Error(`File "${absPath}" exceeds ${maxBytes} byte limit.`);
    }
    const fd = fs.openSync(absPath, fs.constants.O_RDONLY | O_NOFOLLOW_SAFE);
    try {
        const opened = fs.fstatSync(fd);
        if (opened.dev !== before.dev ||
            opened.ino !== before.ino ||
            !opened.isFile() ||
            opened.nlink !== 1 ||
            opened.size > maxBytes) {
            throw new Error(`File changed or unsafe during read: "${absPath}"`);
        }
        const buf = Buffer.alloc(opened.size);
        let used = 0;
        while (used < buf.length) {
            const n = fs.readSync(fd, buf, used, buf.length - used, used);
            if (!n) {
                break;
            }
            used += n;
        }
        return new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, used));
    }
    finally {
        fs.closeSync(fd);
    }
}
function validateEvidenceEntry(partitionDir, evidence, overlayArtifacts) {
    const sourceKind = evidence.sourceKind ?? evidence.source_kind;
    if (sourceKind === "library") {
        if (!evidence.path ||
            evidence.path.includes("..") ||
            evidence.path.includes("\0") ||
            !/^[a-f0-9]{64}$/.test(evidence.sha256)) {
            throw new Error("Invalid Library evidence descriptor.");
        }
        return;
    }
    if (!evidence.path.startsWith("artifacts/") || evidence.path.includes("..") || evidence.path.includes("\0")) {
        throw new Error(`Vault evidence must reside under artifacts/: ${evidence.path}`);
    }
    const startLine = evidence.start_line ?? evidence.startLine;
    const endLine = evidence.end_line ?? evidence.endLine;
    if ((startLine !== undefined || endLine !== undefined) &&
        (startLine === undefined || endLine === undefined || startLine < 1 || endLine < startLine)) {
        throw new Error("Invalid evidence line range.");
    }
    const overlayText = overlayArtifacts?.[evidence.path];
    if (overlayText !== undefined) {
        if (digest(overlayText) !== evidence.sha256) {
            throw new Error("Overlay evidence hash mismatch.");
        }
        const lines = overlayText.replace(/\r\n/g, "\n").split("\n");
        if (endLine !== undefined && endLine > lines.length) {
            throw new Error("Evidence line range exceeds text.");
        }
        if (evidence.quote && startLine !== undefined && endLine !== undefined) {
            const slice = lines.slice(startLine - 1, endLine).join("\n");
            if (!slice.includes(evidence.quote)) {
                throw new Error("Evidence quote not found in range.");
            }
        }
        return;
    }
    const absPath = path.resolve(partitionDir, evidence.path);
    const rel = path.relative(path.resolve(partitionDir), absPath);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error("Evidence path escapes partition directory.");
    }
    const st = fs.lstatSync(absPath);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
        throw new Error("Unsafe Vault evidence file.");
    }
    const rawBytes = fs.readFileSync(absPath);
    if (digest(rawBytes) !== evidence.sha256) {
        throw new Error("Evidence SHA-256 mismatch.");
    }
    if (startLine !== undefined && endLine !== undefined) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes).replace(/\r\n/g, "\n");
        const lines = text.split("\n");
        if (endLine > lines.length) {
            throw new Error("Evidence line range exceeds file lines.");
        }
        if (evidence.quote && !lines.slice(startLine - 1, endLine).join("\n").includes(evidence.quote)) {
            throw new Error("Evidence quote mismatch.");
        }
    }
}
function walkPartitionTree(partitionDir) {
    if (!fs.existsSync(partitionDir)) {
        return { stamp: digest("empty"), directories: new Map() };
    }
    const rootStat = fs.lstatSync(partitionDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        return null;
    }
    const entries = [];
    const directories = new Map();
    let visited = 0;
    const walk = (relDir, depth) => {
        if (depth > MAX_SCAN_DEPTH) {
            return false;
        }
        const absDir = relDir ? path.join(partitionDir, relDir) : partitionDir;
        let names;
        try {
            names = [...fs.readdirSync(absDir)].sort();
        }
        catch {
            return false;
        }
        const children = [];
        directories.set(relDir, children);
        for (const name of names) {
            if (++visited > MAX_SCAN_ENTRIES) {
                return false;
            }
            const relPath = relDir ? `${relDir}/${name}` : name;
            const absPath = path.join(absDir, name);
            const st = fs.lstatSync(absPath, { bigint: true });
            const isDirectory = st.isDirectory();
            const stamp = computeFileStamp(absPath, st);
            children.push({
                name,
                isDirectory,
                isFile: st.isFile(),
                isSymbolicLink: st.isSymbolicLink(),
                stamp,
            });
            if (!relDir && (name === "artifacts" || name === ".knowledge-history" || name.toLowerCase() === ".git")) {
                entries.push(`${relPath}|${isDirectory ? "directory" : stamp}`);
                continue;
            }
            entries.push(`${relPath}|${stamp}`);
            if (isDirectory && !st.isSymbolicLink() && !walk(relPath, depth + 1)) {
                return false;
            }
        }
        return true;
    };
    return walk("", 0) ? { stamp: digest(entries.join("\n")), directories } : null;
}
/**
 * Two-level incremental Vault scanner (`treeStamp` + per-file stamp cache) that parses
 * `memory-sag-record-v1` Markdown files, validates ontology & references, and triggers
 * disk observation hooks.
 */
export class VaultScanner {
    caches = new Map();
    /** Convenience one-shot scan without persistent caller cache. */
    static async scan(partitionDir, options) {
        return new VaultScanner().scan(partitionDir, options);
    }
    /** Scan `partitionDir`, reusing cached tree/file parses when disk stamps are unchanged. */
    async scan(partitionDir, options) {
        const resolvedDir = path.resolve(partitionDir);
        const hasOverlay = Boolean(options?.overlayRecords?.length ||
            (options?.overlayArtifacts && Object.keys(options.overlayArtifacts).length > 0));
        const tree = walkPartitionTree(resolvedDir);
        if (!tree) {
            throw new Error(`Vault partition unavailable or scan limit exceeded: ${partitionDir}`);
        }
        const existingCache = this.caches.get(resolvedDir);
        if (!hasOverlay && existingCache && existingCache.treeStamp === tree.stamp) {
            const clonedRecords = existingCache.result.records.map((r) => ({ ...r }));
            if (options?.observe) {
                options.observe(clonedRecords);
            }
            return {
                ...existingCache.result,
                records: clonedRecords,
            };
        }
        const fileCache = existingCache?.files ?? new Map();
        const seen = new Set();
        const issues = [];
        const records = [];
        const sources = [loadBundledDefaultOntology(issues)];
        const addIssue = (relPath, code, message) => {
            issues.push({ path: relPath, code, message: message.slice(0, 1000) });
        };
        const visit = (relDir) => {
            const children = tree.directories.get(relDir) ?? [];
            for (const entry of children) {
                const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
                const absPath = path.join(resolvedDir, relPath);
                if (entry.isSymbolicLink) {
                    addIssue(relPath, "unsafe-path", "Symbolic links are not read.");
                    if (relPath === "ontology.yaml") {
                        sources.push({ path: relPath, raw: "", valid: false, manifest: null });
                    }
                    continue;
                }
                if (relPath === "ontology.yaml" && !entry.isFile) {
                    sources.push({ path: relPath, raw: "", valid: false, manifest: null });
                    addIssue(relPath, "invalid-ontology", "Active ontology must be a regular file.");
                    continue;
                }
                if (entry.isDirectory) {
                    if (relPath !== "artifacts" && relPath !== ".knowledge-history" && entry.name.toLowerCase() !== ".git") {
                        visit(relPath);
                    }
                    continue;
                }
                if (!entry.isFile) {
                    addIssue(relPath, "unsafe-path", "Only regular files are read.");
                    continue;
                }
                if (relPath === "ontology.yaml" || (relPath.startsWith("ontologies/") && /\.ya?ml$/i.test(relPath))) {
                    try {
                        const raw = options?.overlayArtifacts?.[relPath] ?? readBoundedUtf8(absPath, AUXILIARY_MAX_BYTES);
                        sources.push(parseOntologySource(relPath, raw, issues));
                    }
                    catch (err) {
                        sources.push({ path: relPath, raw: "", valid: false, manifest: null });
                        addIssue(relPath, "invalid-ontology", err instanceof Error ? err.message : "Ontology file unreadable.");
                    }
                    continue;
                }
                if (relPath.endsWith(".md") && !["README.md", "RESOLVER.md"].includes(entry.name)) {
                    seen.add(relPath);
                    const known = fileCache.get(relPath);
                    const overlayText = options?.overlayArtifacts?.[relPath];
                    if (overlayText === undefined &&
                        known &&
                        known.stamp === entry.stamp &&
                        isStampSettled(entry.stamp)) {
                        if (known.record) {
                            records.push({ ...known.record });
                        }
                        else if (known.issue) {
                            addIssue(relPath, "invalid-record", known.issue);
                        }
                        continue;
                    }
                    try {
                        const raw = overlayText ?? readBoundedUtf8(absPath, RECORD_MAX_BYTES);
                        const record = parseMarkdownRecord(raw, relPath);
                        if (options?.expectedScope && !sameVaultScope(record.metadata.scope, options.expectedScope)) {
                            const msg = "Record scope does not match containing partition; content withheld.";
                            if (overlayText === undefined) {
                                fileCache.set(relPath, {
                                    stamp: isStampSettled(entry.stamp) ? entry.stamp : null,
                                    issue: msg,
                                });
                            }
                            addIssue(relPath, "invalid-record", msg);
                            continue;
                        }
                        if (overlayText === undefined) {
                            fileCache.set(relPath, {
                                stamp: isStampSettled(entry.stamp) ? entry.stamp : null,
                                record: { ...record },
                            });
                        }
                        records.push(record);
                    }
                    catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        fileCache.delete(relPath);
                        addIssue(relPath, "invalid-record", msg);
                    }
                }
            }
        };
        visit("");
        if (!hasOverlay) {
            for (const cachedPath of fileCache.keys()) {
                if (!seen.has(cachedPath)) {
                    fileCache.delete(cachedPath);
                }
            }
        }
        if (options?.overlayRecords) {
            for (const overlayRec of options.overlayRecords) {
                const idx = records.findIndex((r) => r.path === overlayRec.path);
                if (idx >= 0) {
                    records.splice(idx, 1);
                }
                records.push({ ...overlayRec });
            }
        }
        const resolvedOntology = resolveOntologySources(sources, issues);
        const activeDefs = new Map(resolvedOntology?.definitions.map((d) => [d.name, d]) ?? []);
        for (const r of records) {
            if (r.kind === "page" && !r.metadata.type) {
                r.type = inferTypeFromPath(resolvedOntology, r.path) ?? "";
            }
        }
        const byId = new Map();
        for (const r of records) {
            byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
        }
        for (const r of records) {
            const m = r.metadata;
            const markInvalid = (code, message) => {
                r.valid = false;
                addIssue(r.path, code, message);
            };
            if ((byId.get(r.id)?.length ?? 0) > 1) {
                markInvalid("duplicate-id", "Duplicate stable ID; exact lookup unavailable until resolved.");
            }
            if (!Number.isFinite(Date.parse(m.recorded_at)) || !Number.isFinite(Date.parse(m.updated_at))) {
                markInvalid("invalid-date", "Invalid recorded_at or updated_at timestamp.");
            }
            else if (Date.parse(m.updated_at) < Date.parse(m.recorded_at)) {
                markInvalid("invalid-date", "updated_at precedes recorded_at.");
            }
            const resolveRef = (refId, expectPage = false) => {
                const candidates = byId.get(refId);
                if (!candidates || candidates.length !== 1) {
                    markInvalid("broken-reference", `Reference is missing or ambiguous: ${refId}`);
                    return undefined;
                }
                if (expectPage && candidates[0].kind !== "page") {
                    markInvalid("invalid-reference", `Expected a page endpoint: ${refId}`);
                    return undefined;
                }
                return candidates[0];
            };
            if (m.kind === "claim") {
                if (!m.claim_kind || !m.assertion_origin || !m.attribution || !m.evidence?.length || !r.body.trim()) {
                    markInvalid("invalid-claim", "Claims require claim_kind, assertion_origin, attribution, evidence, and claim text.");
                }
                if (!r.path.startsWith("claims/")) {
                    addIssue(r.path, "filing", "Claims belong in claims/.");
                }
            }
            else {
                const def = activeDefs.get(m.kind === "page" ? r.type : (m.label ?? ""));
                if (!def || def.kind !== m.kind) {
                    markInvalid("ontology-unavailable", `No valid ontology definition for ${m.kind} type "${m.kind === "page" ? r.type : (m.label ?? "")}".`);
                }
                else {
                    if (!r.path.startsWith(def.directory)) {
                        addIssue(r.path, "filing", `Expected directory: ${def.directory}`);
                    }
                    for (const field of def.fields) {
                        const val = m.fields && Object.hasOwn(m.fields, field.name) ? m.fields[field.name] : undefined;
                        if (val === undefined) {
                            if (field.required) {
                                markInvalid("required-field", `Missing required field: ${field.name}`);
                            }
                            continue;
                        }
                        const typeMatches = field.type === "string[]"
                            ? Array.isArray(val) && val.every((x) => typeof x === "string")
                            : typeof val === field.type;
                        if (!typeMatches || (field.values && !field.values.some((allowed) => allowed === val))) {
                            markInvalid("field-type", `Invalid field value for ${field.name}`);
                        }
                    }
                    if (m.kind === "relationship") {
                        const fromRec = m.from ? resolveRef(m.from, true) : undefined;
                        const toRec = m.to ? resolveRef(m.to, true) : undefined;
                        if (!m.from || !m.to || !m.attribution || !m.evidence?.length) {
                            markInvalid("invalid-relationship", "Relationships require from, to, attribution, and evidence.");
                        }
                        if ((fromRec &&
                            (activeDefs.get(fromRec.type)?.kind !== "page" ||
                                (def.from_types && !def.from_types.includes(fromRec.type)))) ||
                            (toRec &&
                                (activeDefs.get(toRec.type)?.kind !== "page" ||
                                    (def.to_types && !def.to_types.includes(toRec.type))))) {
                            markInvalid("endpoint-type", "Relationship endpoint types violate ontology constraints.");
                        }
                    }
                }
            }
            for (const problem of temporalProblems(m)) {
                markInvalid("invalid-temporal", problem);
            }
            const mergeErr = mergeProblem(r, byId);
            if (mergeErr) {
                markInvalid("invalid-merge", mergeErr);
            }
            if (m.owner) {
                resolveRef(m.owner, true);
            }
            for (const ref of m.entities ?? []) {
                resolveRef(ref, true);
            }
            for (const ref of m.dependencies ?? []) {
                resolveRef(ref, false);
            }
            for (const ev of m.evidence ?? []) {
                try {
                    validateEvidenceEntry(resolvedDir, ev, options?.overlayArtifacts);
                }
                catch (err) {
                    markInvalid("invalid-evidence", err instanceof Error ? err.message : `Invalid evidence: ${ev.path}`);
                }
            }
        }
        records.sort((a, b) => a.path.localeCompare(b.path));
        if (!hasOverlay && options?.observe) {
            options.observe(records);
        }
        const ontology = resolvedOntology ?? EMPTY_ONTOLOGY;
        const result = {
            treeStamp: tree.stamp,
            ontology,
            ontologyFingerprint: ontology.fingerprint,
            records,
            issues,
            sources,
            checkedAt: new Date().toISOString(),
        };
        if (!hasOverlay) {
            this.caches.set(resolvedDir, {
                treeStamp: tree.stamp,
                result: { ...result, records: records.map((r) => ({ ...r })) },
                files: fileCache,
            });
        }
        return result;
    }
}
//# sourceMappingURL=scanner.js.map