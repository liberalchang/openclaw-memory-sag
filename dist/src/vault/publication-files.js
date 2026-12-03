import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../config/defaults.js";
import { AUXILIARY_MAX_BYTES, RECORD_MAX_BYTES, digest } from "./model.js";
const UNSAFE_PATH_CHARACTER = new RegExp(String.raw `[\\\u0000-\u001f]`);
const MAX_SNAPSHOT_ENTRIES = 50_000;
const SOURCE_DESCRIPTOR_MAX_BYTES = 262_144;
export const ARTIFACT_MAX_BYTES = DEFAULT_MAX_UPLOAD_BYTES;
const O_NOFOLLOW_SAFE = fs.constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK_SAFE = fs.constants.O_NONBLOCK ?? 0;
/** Classify relative Vault paths into role-specific size budgets. */
export function publicationRole(relative) {
    if (/\/?artifacts\/sources\/[^/]+\.json$/.test(relative)) {
        return "source-descriptor";
    }
    if (relative.includes("/artifacts/") || relative.startsWith("artifacts/")) {
        return "artifact";
    }
    if (relative.endsWith(".md") && !relative.includes(".knowledge-history/")) {
        return "record";
    }
    return "auxiliary";
}
function byteLimitForRole(role) {
    if (role === "record") {
        return RECORD_MAX_BYTES;
    }
    if (role === "source-descriptor") {
        return SOURCE_DESCRIPTOR_MAX_BYTES;
    }
    if (role === "artifact") {
        return ARTIFACT_MAX_BYTES;
    }
    return AUXILIARY_MAX_BYTES;
}
/** Flush directory metadata durably on POSIX; verify directory on Windows where dir `fsync` is unsupported. */
export function syncDirectorySafe(directory) {
    const st = fs.lstatSync(directory);
    if (!st.isDirectory() || st.isSymbolicLink()) {
        throw new Error(`Unsafe directory for sync: ${directory}`);
    }
    if (process.platform === "win32") {
        return;
    }
    const fd = fs.openSync(directory, fs.constants.O_RDONLY);
    try {
        fs.fsyncSync(fd);
    }
    catch (err) {
        const code = err.code;
        if (code !== "EINVAL" && code !== "EISDIR" && code !== "EBADF") {
            throw err;
        }
    }
    finally {
        fs.closeSync(fd);
    }
}
/**
 * Guarded filesystem boundary for non-overwriting 5-stage Vault publication.
 * Rejects symlinks, hardlinks (`nlink !== 1` on canonical paths), and path traversal.
 */
export class PublicationFiles {
    root;
    stamp;
    constructor(root) {
        const rootStat = fs.lstatSync(root);
        if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
            throw new Error(`Unsafe vault root: ${root}`);
        }
        this.root = fs.realpathSync(root);
        this.stamp = this.identity();
    }
    /** Return `dev:ino` identity stamp of the Vault root directory. */
    identity() {
        const st = fs.lstatSync(this.root);
        return `${st.dev}:${st.ino}`;
    }
    /** Validate a relative forward-slash path inside `root` and optionally create parent dirs. */
    guard(relative, mkdir = false) {
        if (this.identity() !== this.stamp || fs.realpathSync(this.root) !== this.root) {
            throw new Error("Vault root changed concurrently.");
        }
        const parts = relative.split("/");
        if (!parts.length ||
            parts.some((p) => !p || p === "." || p === ".." || UNSAFE_PATH_CHARACTER.test(p))) {
            throw new Error(`Unsafe publication path: "${relative}"`);
        }
        let current = this.root;
        for (const part of parts.slice(0, -1)) {
            const parent = current;
            current = path.join(current, part);
            if (mkdir) {
                try {
                    fs.mkdirSync(current, { mode: 0o700 });
                    syncDirectorySafe(parent);
                }
                catch (err) {
                    if (err.code !== "EEXIST") {
                        throw err;
                    }
                }
            }
            const st = fs.lstatSync(current);
            if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(current) !== current) {
                throw new Error(`Unsafe publication directory: "${current}"`);
            }
        }
        return path.join(this.root, ...parts);
    }
    /** Read a UTF-8 file safely under link/size/identity checks; returns `null` when missing. */
    read(relative, allowRetainedLink = false, role = publicationRole(relative)) {
        const maxBytes = byteLimitForRole(role);
        let filename;
        try {
            filename = this.guard(relative);
        }
        catch (err) {
            if (err.code === "ENOENT") {
                return null;
            }
            throw err;
        }
        let before;
        try {
            before = fs.lstatSync(filename);
        }
        catch (err) {
            if (err.code === "ENOENT") {
                return null;
            }
            throw err;
        }
        if (!before.isFile() ||
            before.isSymbolicLink() ||
            (!allowRetainedLink && before.nlink !== 1) ||
            before.size > maxBytes) {
            throw new Error(`Unsafe publication file: "${relative}"`);
        }
        const fd = fs.openSync(filename, fs.constants.O_RDONLY | O_NOFOLLOW_SAFE | O_NONBLOCK_SAFE);
        try {
            const opened = fs.fstatSync(fd);
            if (opened.dev !== before.dev ||
                opened.ino !== before.ino ||
                opened.size > maxBytes ||
                !opened.isFile() ||
                (!allowRetainedLink && opened.nlink !== 1)) {
                throw new Error(`Publication file changed during open: "${relative}"`);
            }
            const bytes = Buffer.alloc(opened.size + 1);
            let used = 0;
            while (used < bytes.length) {
                const n = fs.readSync(fd, bytes, used, bytes.length - used, used);
                if (!n) {
                    break;
                }
                used += n;
            }
            const after = fs.lstatSync(filename);
            if (used > maxBytes ||
                after.ino !== opened.ino ||
                after.dev !== opened.dev ||
                after.mtimeMs !== opened.mtimeMs ||
                after.size !== used) {
                throw new Error(`Publication file changed during read: "${relative}"`);
            }
            return new TextDecoder("utf-8", { fatal: true, ignoreBOM: role === "artifact" }).decode(bytes.subarray(0, used));
        }
        finally {
            fs.closeSync(fd);
        }
    }
    /** Write a staging file exclusively (`O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW`) and `fsync`. */
    exclusive(relative, raw, role = publicationRole(relative)) {
        if (Buffer.byteLength(raw, "utf8") > byteLimitForRole(role)) {
            throw new Error(`Publication file exceeds byte limit: "${relative}"`);
        }
        const filename = this.guard(relative, true);
        const fd = fs.openSync(filename, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | O_NOFOLLOW_SAFE, 0o600);
        try {
            fs.writeFileSync(fd, raw, "utf8");
            fs.fsyncSync(fd);
        }
        finally {
            fs.closeSync(fd);
        }
    }
    /** Recover from an interrupted crash between `linkSync` and unlinking the staging link. */
    repairStageLink(op) {
        if (!op.stagePath) {
            return;
        }
        let staged;
        let current;
        try {
            staged = fs.lstatSync(this.guard(op.stagePath));
            current = fs.lstatSync(this.guard(op.path));
        }
        catch (err) {
            if (err.code === "ENOENT") {
                return;
            }
            throw err;
        }
        if (staged.dev === current.dev && staged.ino === current.ino) {
            if (staged.nlink !== 2 ||
                this.read(op.stagePath, true, publicationRole(op.path)) !== op.after) {
                throw new Error("conflict");
            }
            fs.unlinkSync(this.guard(op.stagePath));
            syncDirectorySafe(path.dirname(this.guard(op.stagePath)));
            syncDirectorySafe(path.dirname(this.guard(op.path)));
        }
    }
    resolveOpPaths(op, txId, index) {
        const scopePrefix = op.path.includes("/") ? op.path.split("/")[0] : "";
        const historyDir = scopePrefix === "private"
            ? "private/.knowledge-history"
            : scopePrefix === "conversations" && op.path.split("/").length >= 3
                ? `${op.path.split("/").slice(0, 2).join("/")}/.knowledge-history`
                : ".knowledge-history";
        return {
            path: op.path,
            before: op.before,
            after: op.after,
            role: op.role ?? publicationRole(op.path),
            backupPath: op.backupPath ?? `${historyDir}/${txId}/${index}.before`,
            stagePath: op.stagePath ?? `${historyDir}/${txId}/${index}.stage`,
        };
    }
    buildConflict(resolvedOps, failingIndex, reason, displacedOverride) {
        const files = resolvedOps.map((op, idx) => {
            let displaced = null;
            if (idx === failingIndex && displacedOverride !== undefined) {
                displaced = displacedOverride;
            }
            else {
                try {
                    displaced =
                        this.read(op.path, false, op.role) ??
                            this.read(op.backupPath, true, op.role);
                }
                catch {
                    displaced = null;
                }
            }
            return {
                path: op.path,
                before: op.before,
                proposed: op.after,
                displaced,
            };
        });
        const primary = files[failingIndex];
        return {
            path: primary.path,
            reason,
            before: primary.before,
            proposed: primary.proposed,
            displaced: primary.displaced,
            files,
        };
    }
    /**
     * Execute non-overwriting 5-stage install for a batch of file writes.
     * Pre-checks targets before any displacement and uses `linkSync` + `.knowledge-history/`.
     */
    publishBatch(ops, options) {
        const txId = options?.requestId ?? randomUUID();
        const resolvedOps = ops.map((op, index) => this.resolveOpPaths(op, txId, index));
        for (let i = 0; i < resolvedOps.length; i += 1) {
            const op = resolvedOps[i];
            this.repairStageLink(op);
            const current = this.read(op.path, false, op.role);
            const retained = this.read(op.backupPath, true, op.role);
            if (current === op.after && (op.before === null || retained === op.before)) {
                continue;
            }
            if (retained !== null && retained !== op.before) {
                return {
                    ok: false,
                    conflict: this.buildConflict(resolvedOps, i, "Retained backup differs from expected before content.", retained),
                };
            }
            if (retained === null && current !== op.before) {
                return {
                    ok: false,
                    conflict: this.buildConflict(resolvedOps, i, "Concurrent disk edit detected prior to publication.", current),
                };
            }
        }
        for (let i = 0; i < resolvedOps.length; i += 1) {
            const op = resolvedOps[i];
            this.repairStageLink(op);
            let current = this.read(op.path, false, op.role);
            let retained = this.read(op.backupPath, true, op.role);
            if (current === op.after && (op.before === null || retained === op.before)) {
                continue;
            }
            if (retained !== null && retained !== op.before) {
                return {
                    ok: false,
                    conflict: this.buildConflict(resolvedOps, i, "Retained backup mismatch.", retained),
                };
            }
            if (retained === null && op.before !== null) {
                if (current !== op.before) {
                    return {
                        ok: false,
                        conflict: this.buildConflict(resolvedOps, i, "Target changed on disk before displacement.", current),
                    };
                }
                options?.checkpoint?.(`before-displace:${op.path}`);
                const targetAbs = this.guard(op.path);
                const backupAbs = this.guard(op.backupPath, true);
                fs.renameSync(targetAbs, backupAbs);
                syncDirectorySafe(path.dirname(targetAbs));
                syncDirectorySafe(path.dirname(backupAbs));
                options?.checkpoint?.(`after-displace:${op.path}`);
                retained = this.read(op.backupPath, false, op.role);
                if (retained !== op.before) {
                    try {
                        fs.linkSync(backupAbs, targetAbs);
                        syncDirectorySafe(path.dirname(targetAbs));
                    }
                    catch (err) {
                        if (err.code !== "EEXIST") {
                            throw err;
                        }
                    }
                    return {
                        ok: false,
                        conflict: this.buildConflict(resolvedOps, i, "Displaced file contents did not match expected before.", retained),
                    };
                }
                current = this.read(op.path, false, op.role);
            }
            if (current !== null) {
                return {
                    ok: false,
                    conflict: this.buildConflict(resolvedOps, i, "Destination file unexpectedly exists.", current),
                };
            }
            let staged = this.read(op.stagePath, true, op.role);
            if (staged === null) {
                this.exclusive(op.stagePath, op.after, op.role);
                staged = op.after;
            }
            if (staged !== op.after) {
                return {
                    ok: false,
                    conflict: this.buildConflict(resolvedOps, i, "Staging file mismatch."),
                };
            }
            options?.checkpoint?.(`before-install:${op.path}`);
            const stageAbs = this.guard(op.stagePath);
            const destAbs = this.guard(op.path, true);
            try {
                fs.linkSync(stageAbs, destAbs);
            }
            catch (err) {
                if (err.code === "EEXIST") {
                    const observed = this.read(op.path, false, op.role);
                    return {
                        ok: false,
                        conflict: this.buildConflict(resolvedOps, i, "Concurrent file created before linkSync.", observed),
                    };
                }
                throw err;
            }
            options?.checkpoint?.(`after-link:${op.path}`);
            fs.unlinkSync(stageAbs);
            syncDirectorySafe(path.dirname(stageAbs));
            syncDirectorySafe(path.dirname(destAbs));
            options?.checkpoint?.(`after-install:${op.path}`);
            const verifiedDest = this.read(op.path, false, op.role);
            const verifiedBackup = op.before !== null ? this.read(op.backupPath, false, op.role) : null;
            if (verifiedDest !== op.after || (op.before !== null && verifiedBackup !== op.before)) {
                return {
                    ok: false,
                    conflict: this.buildConflict(resolvedOps, i, "Post-install verification detected concurrent edit.", verifiedDest),
                };
            }
        }
        return { ok: true };
    }
    /** Capture file change stamps inside `scope` (`private` or `conversations/<id>`) without reading contents. */
    snapshot(scope, tolerateUnsafe = false) {
        const entries = [];
        let count = 0;
        const walk = (relative, depth = 0) => {
            if (depth > 8) {
                throw new Error("Vault directory depth exceeds 8.");
            }
            let directory;
            let names;
            try {
                directory = path.dirname(this.guard(`${relative}/.probe`));
                names = fs.readdirSync(directory);
            }
            catch (err) {
                if (err.code === "ENOENT") {
                    return;
                }
                throw err;
            }
            for (const name of [...names].sort()) {
                if (name === ".knowledge-history" || name.toLowerCase() === ".git" || name === "artifacts") {
                    continue;
                }
                if (++count > MAX_SNAPSHOT_ENTRIES) {
                    throw new Error(`Vault exceeds ${MAX_SNAPSHOT_ENTRIES} entries.`);
                }
                if (UNSAFE_PATH_CHARACTER.test(name)) {
                    throw new Error(`Unsafe publication entry name: "${name}"`);
                }
                const target = `${relative}/${name}`;
                const st = fs.lstatSync(path.join(directory, name), { bigint: true });
                if (st.isSymbolicLink() || (st.isFile() && st.nlink !== 1n)) {
                    if (tolerateUnsafe) {
                        continue;
                    }
                    throw new Error(`Unsafe publication directory entry: "${target}"`);
                }
                if (st.isDirectory()) {
                    entries.push([target, "directory"]);
                    walk(target, depth + 1);
                }
                else if (st.isFile() && /\.(md|ya?ml)$/i.test(name)) {
                    entries.push([
                        target,
                        `${st.mode}:${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`,
                    ]);
                }
            }
        };
        walk(scope);
        return JSON.stringify(entries);
    }
    /** Compute SHA-256 hex digest of a file inside `root`, or `null` if missing. */
    hash(relative) {
        const raw = this.read(relative);
        return raw === null ? null : digest(raw);
    }
}
/**
 * Publish one or more Vault file changes atomically without overwriting concurrent disk edits.
 * Uses exclusive staging (`O_CREAT | O_EXCL | O_NOFOLLOW` + `fsync`), `.knowledge-history/` backup,
 * and `linkSync` installation.
 */
export async function publishNonOverwriting(vaultDir, ops, options) {
    const files = new PublicationFiles(vaultDir);
    return files.publishBatch(ops, options);
}
//# sourceMappingURL=publication-files.js.map