import ignore from "ignore";
/**
 * Validate a candidate mounted root path against hard denylists, symlink resolution,
 * directory existence, and optional `allowedMountBases` whitelist.
 * Returns the canonical `realpath` of the validated directory.
 */
export declare function validateMountPath(candidatePath: string, opts: {
    stateDir: string;
    allowedMountBases?: string[];
}): Promise<string>;
/**
 * Verify that `targetPath` resolves via `realpath` strictly within `rootRealPath`
 * and never escapes the mounted root via symlinks or `..` segments.
 */
export declare function assertPathInsideRoot(rootRealPath: string, targetPath: string): Promise<string>;
/**
 * Return `true` when `relPath` matches hardcoded secret/noisy paths (`.env*`, `*.pem`,
 * `*.key`, `id_rsa*`, `credentials.json`, `auth.json`, `.git/`, `node_modules/`) or
 * matches `extraIgnore` (`.gitignore` / `.sagignore` / `excludeGlobs`).
 */
export declare function isSecretOrIgnoredPath(relPath: string, extraIgnore?: ReturnType<typeof ignore>): boolean;
//# sourceMappingURL=mount-guard.d.ts.map