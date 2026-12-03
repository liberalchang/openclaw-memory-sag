import { lstat, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import ignore from "ignore";
const POSIX_SYSTEM_ROOTS = ["/etc", "/proc", "/sys", "/dev", "/boot", "/root", "/sbin", "/usr", "/private/etc"];
const POSIX_SYSTEM_PREFIX_RE = /^\/(?:etc|proc|sys|dev|boot|root|sbin|usr|private\/etc)(?:\/|$)/i;
const WINDOWS_DRIVE_ROOT_RE = /^[a-z]:\\?$/i;
const SECRET_FILE_BASENAME_PATTERNS = [
    /^\.env(?:\..+)?$/i,
    /\.pem$/i,
    /\.key$/i,
    /^id_rsa/i,
];
const SECRET_EXACT_BASENAMES = new Set(["credentials.json", "auth.json"]);
const FORBIDDEN_DIR_SEGMENTS = new Set([".git", "node_modules"]);
function normalizeForCompare(targetPath) {
    const resolved = path.resolve(targetPath);
    const parsedRoot = path.parse(resolved).root;
    const stripped = resolved.length > parsedRoot.length && /[\\/]$/.test(resolved)
        ? resolved.slice(0, -1)
        : resolved;
    return process.platform === "win32" ? stripped.toLowerCase() : stripped;
}
function isSameOrChildPath(parentPath, candidatePath) {
    const parent = normalizeForCompare(parentPath);
    const candidate = normalizeForCompare(candidatePath);
    if (parent === candidate) {
        return true;
    }
    const rel = path.relative(parent, candidate);
    return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}
function isFilesystemRoot(resolvedPath) {
    const normalized = normalizeForCompare(resolvedPath);
    if (normalized === "/") {
        return true;
    }
    if (WINDOWS_DRIVE_ROOT_RE.test(normalized)) {
        return true;
    }
    const root = normalizeForCompare(path.parse(resolvedPath).root);
    return normalized === root;
}
function expandUserHomePrefix(rawPath) {
    const trimmed = rawPath.trim();
    if (trimmed === "~") {
        return homedir();
    }
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
        return path.join(homedir(), trimmed.slice(2));
    }
    return trimmed;
}
async function tryRealpath(targetPath) {
    try {
        return await realpath(targetPath);
    }
    catch {
        return path.resolve(targetPath);
    }
}
function getWindowsSystemDirs() {
    const candidates = [
        process.env.SystemRoot,
        process.env.WINDIR,
        process.env.ProgramFiles,
        process.env["ProgramFiles(x86)"],
        "C:\\Windows",
    ];
    return candidates.filter((entry) => Boolean(entry && entry.trim()));
}
async function assertPathNotForbidden(candidateResolved, stateDirs) {
    if (isFilesystemRoot(candidateResolved)) {
        throw new Error(`Forbidden root mount path: "${candidateResolved}".`);
    }
    const homeRaw = homedir();
    const homeReal = await tryRealpath(homeRaw);
    const candidateNorm = normalizeForCompare(candidateResolved);
    if (candidateNorm === normalizeForCompare(homeRaw) ||
        candidateNorm === normalizeForCompare(homeReal)) {
        throw new Error(`Forbidden home directory mount path: "${candidateResolved}".`);
    }
    const secretRoots = [
        path.join(homeRaw, ".ssh"),
        path.join(homeReal, ".ssh"),
        path.join(homeRaw, ".aws"),
        path.join(homeReal, ".aws"),
        path.join(homeRaw, ".gnupg"),
        path.join(homeReal, ".gnupg"),
        path.join(homeRaw, ".kube"),
        path.join(homeReal, ".kube"),
    ];
    for (const secretRoot of secretRoots) {
        if (isSameOrChildPath(secretRoot, candidateResolved)) {
            throw new Error(`Forbidden secret directory mount path: "${candidateResolved}".`);
        }
    }
    for (const stateDir of stateDirs) {
        const stateReal = await tryRealpath(stateDir);
        if (isSameOrChildPath(stateDir, candidateResolved) ||
            isSameOrChildPath(stateReal, candidateResolved) ||
            isSameOrChildPath(candidateResolved, stateDir) ||
            isSameOrChildPath(candidateResolved, stateReal)) {
            throw new Error(`Forbidden OpenClaw state directory mount path: "${candidateResolved}".`);
        }
    }
    if (process.platform === "win32") {
        for (const winDir of getWindowsSystemDirs()) {
            if (isSameOrChildPath(winDir, candidateResolved)) {
                throw new Error(`Forbidden Windows system mount path: "${candidateResolved}".`);
            }
        }
    }
    else {
        for (const sysDir of POSIX_SYSTEM_ROOTS) {
            if (isSameOrChildPath(sysDir, candidateResolved)) {
                throw new Error(`Forbidden system directory mount path: "${candidateResolved}".`);
            }
        }
    }
}
/**
 * Validate a candidate mounted root path against hard denylists, symlink resolution,
 * directory existence, and optional `allowedMountBases` whitelist.
 * Returns the canonical `realpath` of the validated directory.
 */
export async function validateMountPath(candidatePath, opts) {
    if (typeof candidatePath !== "string" || candidatePath.includes("\0") || !candidatePath.trim()) {
        throw new Error("Invalid mount path: must be a non-empty path without null bytes.");
    }
    const expanded = expandUserHomePrefix(candidatePath);
    if (POSIX_SYSTEM_PREFIX_RE.test(expanded.replace(/\\/g, "/"))) {
        throw new Error(`Forbidden system directory mount path: "${candidatePath}".`);
    }
    const stateDirs = [opts.stateDir];
    const envStateDir = process.env.OPENCLAW_STATE_DIR?.trim();
    if (envStateDir) {
        stateDirs.push(envStateDir);
    }
    const lexical = path.resolve(expanded);
    await assertPathNotForbidden(lexical, stateDirs);
    const realCandidate = await realpath(lexical);
    const st = await stat(realCandidate);
    if (!st.isDirectory()) {
        throw new Error(`Mount path must be an existing directory: "${candidatePath}".`);
    }
    await assertPathNotForbidden(realCandidate, stateDirs);
    if (opts.allowedMountBases && opts.allowedMountBases.length > 0) {
        const resolvedBases = await Promise.all(opts.allowedMountBases.map((base) => tryRealpath(base)));
        const allowed = resolvedBases.some((base) => isSameOrChildPath(base, realCandidate));
        if (!allowed) {
            throw new Error(`Mount path "${candidatePath}" is not inside any configured allowedMountBases whitelist.`);
        }
    }
    return realCandidate;
}
/**
 * Verify that `targetPath` resolves via `realpath` strictly within `rootRealPath`
 * and never escapes the mounted root via symlinks or `..` segments.
 */
export async function assertPathInsideRoot(rootRealPath, targetPath) {
    if (typeof targetPath !== "string" || targetPath.includes("\0") || !targetPath.trim()) {
        throw new Error("Invalid target path inside mount root.");
    }
    const resolvedRoot = await realpath(rootRealPath);
    let resolvedTarget;
    try {
        resolvedTarget = await realpath(targetPath);
    }
    catch (err) {
        if (err.code === "ENOENT") {
            try {
                const linkStat = await lstat(targetPath);
                if (linkStat.isSymbolicLink()) {
                    const linkTarget = await readlink(targetPath);
                    const resolvedLink = path.resolve(path.dirname(targetPath), linkTarget);
                    if (!isSameOrChildPath(resolvedRoot, resolvedLink)) {
                        throw new Error(`Symlink escape detected: "${targetPath}" points outside root "${rootRealPath}".`);
                    }
                }
            }
            catch (innerErr) {
                if (innerErr.message.includes("escape")) {
                    throw innerErr;
                }
            }
        }
        throw err;
    }
    if (!isSameOrChildPath(resolvedRoot, resolvedTarget)) {
        throw new Error(`Path escape detected: "${targetPath}" resolves outside root "${rootRealPath}".`);
    }
    return resolvedTarget;
}
/**
 * Return `true` when `relPath` matches hardcoded secret/noisy paths (`.env*`, `*.pem`,
 * `*.key`, `id_rsa*`, `credentials.json`, `auth.json`, `.git/`, `node_modules/`) or
 * matches `extraIgnore` (`.gitignore` / `.sagignore` / `excludeGlobs`).
 */
export function isSecretOrIgnoredPath(relPath, extraIgnore) {
    const normalized = relPath
        .replace(/\\/g, "/")
        .replace(/^\.\//, "")
        .replace(/^\/+/, "");
    if (!normalized || normalized === ".") {
        return false;
    }
    const segments = normalized.split("/").filter(Boolean);
    if (segments.includes("..")) {
        return true;
    }
    for (const segment of segments) {
        if (FORBIDDEN_DIR_SEGMENTS.has(segment.toLowerCase())) {
            return true;
        }
    }
    const baseName = segments.at(-1) ?? "";
    const lowerBase = baseName.toLowerCase();
    if (SECRET_EXACT_BASENAMES.has(lowerBase)) {
        return true;
    }
    for (const pattern of SECRET_FILE_BASENAME_PATTERNS) {
        if (pattern.test(baseName)) {
            return true;
        }
    }
    if (extraIgnore && ignore.isPathValid(normalized)) {
        return extraIgnore.ignores(normalized);
    }
    return false;
}
//# sourceMappingURL=mount-guard.js.map