import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { runImmediateTx } from "../host-compat/sqlite.js";
import { digest } from "./model.js";
import { PublicationFiles, syncDirectorySafe } from "./publication-files.js";
const UNSAFE_PATH_CHARACTER = new RegExp(String.raw `[\\\u0000-\u001f]`);
export class GitUnavailable extends Error {
}
/**
 * Isolated Local Git history writer using a temporary `GIT_INDEX_FILE`, `hash-object --no-filters`,
 * and atomic `update-ref --stdin` transactions while disabling hooks, CRLF filters, GPG signing,
 * GC, and remotes.
 */
export class GitHistory {
    root;
    executable;
    gitDir;
    repoVerified = false;
    constructor(root, executable = "git") {
        this.root = root;
        this.executable = executable;
        this.gitDir = path.join(root, ".git");
    }
    /** Drain all pending `git_jobs` rows for `scope` in order and mark committed in `state.sqlite`. */
    static async commitOutbox(vaultDir, db, scope, executable = "git") {
        await new GitHistory(vaultDir, executable).commitOutbox(db, scope);
    }
    /** Drain pending `git_jobs` rows for `scope` without holding a SQLite write lock during Git I/O. */
    async commitOutbox(db, scope, hook) {
        const pending = db
            .prepare("SELECT sequence, token, batch, state FROM git_jobs WHERE scope = ? AND state != 'committed' ORDER BY sequence")
            .all(scope);
        if (pending.length === 0) {
            return;
        }
        const updateJob = db.prepare("UPDATE git_jobs SET state = ?, commit_id = ?, message = ? WHERE sequence = ? AND state != 'committed'");
        const updateMutationReceipt = db.prepare("UPDATE mutations SET receipt = ? WHERE scope = ? AND request = ?");
        const mutations = db
            .prepare("SELECT request, receipt FROM mutations WHERE scope = ? AND state = 'published'")
            .all(scope);
        const tokenToRequest = new Map();
        for (const row of mutations) {
            const receiptObj = JSON.parse(row.receipt);
            if (receiptObj.gitToken) {
                tokenToRequest.set(receiptObj.gitToken, row.request);
            }
        }
        for (const job of pending) {
            let result;
            try {
                const batch = JSON.parse(job.batch);
                const commit = this.checkpoint(batch, hook);
                result = {
                    state: "committed",
                    commit,
                    message: "Local Git history recorded.",
                };
            }
            catch (err) {
                result = {
                    state: err instanceof GitUnavailable ? "unavailable" : "pending",
                    message: (err instanceof Error ? err.message : String(err)).slice(0, 500),
                };
            }
            runImmediateTx(db, () => {
                const changed = updateJob.run(result.state, result.commit ?? null, result.message, job.sequence).changes;
                if (!changed) {
                    return;
                }
                const requestId = tokenToRequest.get(job.token);
                if (requestId) {
                    const current = db
                        .prepare("SELECT receipt FROM mutations WHERE scope = ? AND request = ?")
                        .get(scope, requestId);
                    if (current) {
                        const parsed = JSON.parse(current.receipt);
                        parsed.git = {
                            state: result.state,
                            ...(result.commit ? { commit: result.commit } : {}),
                            message: result.message,
                        };
                        updateMutationReceipt.run(JSON.stringify(parsed), scope, requestId);
                    }
                }
            });
            if (result.state !== "committed") {
                break;
            }
        }
    }
    runGitCommand(args, input, extraEnv = {}, optional = false, timeout = 10_000) {
        const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
        const res = spawnSync(this.executable, [
            "--no-pager",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.autocrlf=false",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "tag.gpgsign=false",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.splitIndex=false",
            "-c",
            "core.sparseCheckout=false",
            "-c",
            "core.quotePath=false",
            "-c",
            "gc.auto=0",
            "-c",
            "maintenance.auto=false",
            ...args,
        ], {
            cwd: this.root,
            input,
            encoding: "utf8",
            timeout,
            maxBuffer: 64 * 1024 * 1024,
            env: {
                ...cleanEnv,
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: "/dev/null",
                GIT_TERMINAL_PROMPT: "0",
                ...extraEnv,
            },
        });
        if (res.error?.code === "ENOENT") {
            throw new GitUnavailable("Git executable not found; local history is waiting for Git.");
        }
        if (res.error || (res.status !== 0 && !optional)) {
            const detail = res.stderr?.trim() || res.error?.message || `exit=${String(res.status)}`;
            throw new Error(`Local Git checkpoint failed: ${detail}`);
        }
        return res.status === 0 ? res.stdout.trimEnd() : "";
    }
    git(args, input, extraEnv, optional = false, timeout) {
        return this.runGitCommand([`--git-dir=${this.gitDir}`, `--work-tree=${this.root}`, ...args], input, extraEnv, optional, timeout);
    }
    ensureRepository() {
        void new PublicationFiles(this.root);
        let st;
        try {
            st = fs.lstatSync(this.gitDir);
        }
        catch (err) {
            if (err.code !== "ENOENT") {
                throw err;
            }
        }
        if (!st) {
            this.git(["init", "--quiet", "--template=", "--initial-branch=main"]);
            st = fs.lstatSync(this.gitDir);
        }
        if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(this.gitDir) !== this.gitDir) {
            throw new Error("Local Git requires a non-symlink .git directory inside the Vault root.");
        }
        if (!this.repoVerified) {
            if (this.git(["rev-parse", "--is-bare-repository"]) !== "false") {
                throw new Error("Local Git requires a non-bare Vault repository.");
            }
        }
        for (const guardFile of [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
        ]) {
            if (fs.existsSync(path.join(this.gitDir, guardFile))) {
                throw new Error("Local Git history is paused during an active merge or rebase.");
            }
        }
        if (!this.repoVerified) {
            const infoDir = path.join(this.gitDir, "info");
            if (fs.existsSync(infoDir)) {
                const infoStat = fs.lstatSync(infoDir);
                if (!infoStat.isDirectory() || infoStat.isSymbolicLink()) {
                    throw new Error("Unsafe .git/info directory.");
                }
            }
            else {
                fs.mkdirSync(infoDir, { recursive: true });
            }
            const excludePath = path.join(infoDir, "exclude");
            if (fs.existsSync(excludePath)) {
                const exStat = fs.lstatSync(excludePath);
                if (!exStat.isFile() || exStat.isSymbolicLink()) {
                    throw new Error("Unsafe .git/info/exclude file.");
                }
            }
            const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
            const existingLines = new Set(existing.split(/\r?\n/));
            const missing = [".knowledge-history/", "/vault.json"].filter((rule) => !existingLines.has(rule));
            if (missing.length > 0) {
                fs.appendFileSync(excludePath, `\n# Memory SAG operational state (excluded from portable Git history)\n${missing.join("\n")}\n`);
            }
            this.repoVerified = true;
        }
    }
    readTreeOrIndexEntries(args, env) {
        const map = new Map();
        const raw = this.git(args, undefined, env, true);
        for (const entry of raw.split("\0").filter(Boolean)) {
            const tab = entry.indexOf("\t");
            if (tab < 0) {
                continue;
            }
            const meta = entry.slice(0, tab).split(" ");
            const filePath = entry.slice(tab + 1);
            const mode = meta[0];
            const oid = meta[1] === "blob" || meta[1] === "tree" || meta[1] === "commit" ? meta[2] : meta[1];
            if (mode && oid) {
                map.set(filePath, `${mode} ${oid}`);
            }
        }
        return map;
    }
    stageBatch(changes, indexFile, scratchDir) {
        const budget = (n) => 10_000 + 20 * n;
        const oids = new Map();
        const contentAdditions = changes.filter((c) => !c.fileHash && c.raw !== null);
        if (contentAdditions.length > 0) {
            const scratchFiles = contentAdditions.map((change, idx) => {
                const scratchPath = path.join(scratchDir, `blob-${idx}`);
                fs.writeFileSync(scratchPath, change.raw, { mode: 0o600 });
                return scratchPath;
            });
            try {
                // Forward slashes ensure git hash-object --stdin-paths handles Windows paths without backslash escaping.
                const stdinPaths = scratchFiles.map((f) => f.replace(/\\/g, "/")).join("\n") + "\n";
                const hashes = this.git(["hash-object", "-w", "--no-filters", "--stdin-paths"], stdinPaths, undefined, false, budget(scratchFiles.length))
                    .split(/\r?\n/)
                    .filter(Boolean);
                if (hashes.length !== contentAdditions.length) {
                    throw new Error("Blob hash count mismatch from git hash-object.");
                }
                contentAdditions.forEach((change, idx) => {
                    oids.set(change, hashes[idx]);
                });
            }
            finally {
                for (const f of scratchFiles) {
                    fs.rmSync(f, { force: true });
                }
            }
        }
        const removals = changes.filter((c) => !c.fileHash && c.raw === null).map((c) => c.path);
        if (removals.length > 0) {
            this.git(["update-index", "--force-remove", "-z", "--stdin"], removals.join("\0") + "\0", { GIT_INDEX_FILE: indexFile }, false, budget(removals.length));
        }
        const additions = changes
            .filter((c) => oids.has(c))
            .map((c) => `100644 ${oids.get(c)}\t${c.path}`);
        if (additions.length > 0) {
            this.git(["update-index", "--add", "--index-info"], additions.join("\n") + "\n", { GIT_INDEX_FILE: indexFile }, false, budget(additions.length));
        }
        return new Map(changes.map((c) => [c.path, oids.has(c) ? `100644 ${oids.get(c)}` : undefined]));
    }
    synchronizeWorkingIndex(changes, parent, commit, committed, tempIndex) {
        const indexPath = path.join(this.gitDir, "index");
        if (fs.existsSync(indexPath)) {
            const st = fs.lstatSync(indexPath);
            if (!st.isFile() || st.isSymbolicLink()) {
                throw new Error("Unsafe .git/index file.");
            }
            fs.copyFileSync(indexPath, tempIndex);
        }
        else {
            this.git(["read-tree", "--empty"], undefined, { GIT_INDEX_FILE: tempIndex });
        }
        const staged = this.readTreeOrIndexEntries(["ls-files", "--stage", "-z"], {
            GIT_INDEX_FILE: tempIndex,
        });
        const before = parent
            ? this.readTreeOrIndexEntries(["ls-tree", "-r", "-z", parent])
            : new Map();
        const zeroOid = "0".repeat(commit.length);
        const entries = changes
            .filter((c) => staged.get(c.path) === before.get(c.path))
            .map((c) => `${committed.get(c.path) ?? `0 ${zeroOid}`}\t${c.path}`);
        if (entries.length > 0) {
            this.git(["update-index", "--index-info"], entries.join("\n") + "\n", { GIT_INDEX_FILE: tempIndex }, false, 10_000 + 20 * entries.length);
        }
        this.replaceWorkingIndex(tempIndex);
    }
    isWorkingIndexClean(parent) {
        if (!parent) {
            return false;
        }
        const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
        const res = spawnSync(this.executable, [
            "--no-pager",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.autocrlf=false",
            `--git-dir=${this.gitDir}`,
            `--work-tree=${this.root}`,
            "diff-index",
            "--cached",
            "--quiet",
            parent,
        ], {
            cwd: this.root,
            encoding: "utf8",
            timeout: 10_000,
            env: {
                ...cleanEnv,
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: "/dev/null",
                GIT_TERMINAL_PROMPT: "0",
            },
        });
        return res.status === 0;
    }
    replaceWorkingIndex(sourceIndexPath) {
        const indexPath = path.join(this.gitDir, "index");
        const lockPath = `${indexPath}.lock`;
        const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
        let ownsLock = true;
        try {
            fs.writeFileSync(fd, fs.readFileSync(sourceIndexPath));
            fs.fsyncSync(fd);
            fs.closeSync(fd);
            fs.renameSync(lockPath, indexPath);
            syncDirectorySafe(this.gitDir);
            ownsLock = false;
        }
        finally {
            if (ownsLock) {
                try {
                    fs.closeSync(fd);
                }
                catch {
                    /* ignore */
                }
                fs.rmSync(lockPath, { force: true });
            }
        }
    }
    /** Create an isolated Git commit + checkpoint ref for `batch` using a temporary index. */
    checkpoint(batch, hook = () => { }) {
        for (const c of batch.changes) {
            if (!/^(private|conversations\/[^/]+)\//.test(c.path) ||
                c.path
                    .split("/")
                    .some((part) => !part ||
                    [".", "..", ".git", ".knowledge-history"].includes(part.toLowerCase()) ||
                    UNSAFE_PATH_CHARACTER.test(part))) {
                throw new Error(`Unsafe Git content path: "${c.path}"`);
            }
        }
        if (!/^[a-f0-9]{64}$/.test(batch.token)) {
            throw new Error("Invalid Git checkpoint token.");
        }
        this.ensureRepository();
        const indexPath = path.join(this.gitDir, "index");
        const hasIndex = fs.existsSync(indexPath);
        if (hasIndex && this.git(["ls-files", "--unmerged"], undefined, undefined, true)) {
            throw new Error("Local Git history paused due to unresolved working index conflicts.");
        }
        const headText = fs.readFileSync(path.join(this.gitDir, "HEAD"), "utf8").trim();
        const branch = headText.startsWith("ref: ") ? headText.slice(5).trim() : "";
        const refsRaw = this.git(["show-ref"], undefined, undefined, true);
        const refMap = new Map();
        for (const line of refsRaw.split(/\r?\n/).filter(Boolean)) {
            const space = line.indexOf(" ");
            if (space > 0) {
                refMap.set(line.slice(space + 1), line.slice(0, space));
            }
        }
        const checkpointRef = `refs/sag/checkpoints/${batch.token}`;
        let commit = refMap.get(checkpointRef) ?? "";
        const scratchDir = fs.mkdtempSync(path.join(this.gitDir, "sag-index-"));
        try {
            let parent = "";
            let committed;
            const commitIndex = path.join(scratchDir, "commit-index");
            if (commit) {
                parent = this.git(["rev-parse", "--verify", "--quiet", `${commit}^`], undefined, undefined, true);
                committed = this.readTreeOrIndexEntries(["ls-tree", "-r", "-z", commit]);
            }
            else {
                if (!branch.startsWith("refs/heads/")) {
                    throw new Error("Local Git history requires HEAD on an attached branch.");
                }
                parent = refMap.get(branch) ?? "";
                if (parent) {
                    this.git(["read-tree", parent], undefined, { GIT_INDEX_FILE: commitIndex });
                }
                committed = this.stageBatch(batch.changes, commitIndex, scratchDir);
                const treeOid = this.git(["write-tree"], undefined, { GIT_INDEX_FILE: commitIndex });
                commit = this.git(["commit-tree", treeOid, ...(parent ? ["-p", parent] : [])], `Memory SAG: ${batch.actor} (${batch.changes.length} files)\n\nSAG-Checkpoint: ${batch.token}\n`, {
                    GIT_AUTHOR_NAME: "OpenClaw Memory SAG",
                    GIT_AUTHOR_EMAIL: "memory-sag@localhost",
                    GIT_COMMITTER_NAME: "OpenClaw Memory SAG",
                    GIT_COMMITTER_EMAIL: "memory-sag@localhost",
                    GIT_AUTHOR_DATE: batch.at,
                    GIT_COMMITTER_DATE: batch.at,
                });
                hook("before-git-ref");
                const zeroOid = "0".repeat(commit.length);
                this.git(["update-ref", "--stdin"], `start\nupdate ${branch} ${commit} ${parent || zeroOid}\ncreate ${checkpointRef} ${commit}\nprepare\ncommit\n`);
                hook("after-git-ref");
            }
            if (!commit) {
                return commit;
            }
            if ((!hasIndex || this.isWorkingIndexClean(parent)) && fs.existsSync(commitIndex)) {
                this.replaceWorkingIndex(commitIndex);
            }
            else {
                this.synchronizeWorkingIndex(batch.changes, parent, commit, committed, path.join(scratchDir, "working-index"));
            }
            return commit;
        }
        finally {
            fs.rmSync(scratchDir, { recursive: true, force: true });
        }
    }
}
/** Generate a deterministic checkpoint token for a scoped request. */
export function buildGitCheckpointToken(vaultId, scope, requestId) {
    return digest(`${vaultId}:${scope}:${requestId}`);
}
//# sourceMappingURL=git-history.js.map