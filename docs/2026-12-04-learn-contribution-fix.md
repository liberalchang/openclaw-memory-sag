# LearnContribution Registration Fix (OpenClaw 2026.12.1)

- Date: 2026-12-04
- Plugin: `openclaw-memory-sag` (version unchanged: `0.2.1`)
- Target Host: OpenClaw `2026.12.1`

## Root Cause

`src/service.ts` called `api.registerLearnContribution?.(...)` with an outdated object shape (`{ id, providerId, title, tools, prompt }`). OpenClaw host `2026.12.1` requires `LearnContribution`:

- `medium: "skills" | "memory"`
- `toolNames: readonly string[]`
- `buildGuidance: (params: { availableTools: Set<string>; media: ReadonlySet<LearnMedium> }) => LearnGuidance`

Activation therefore logged:

```text
[plugins] learn contribution missing toolNames or buildGuidance (plugin=memory-sag, ...)
```

## What Changed

1. **`src/service.ts`**
   - Replaced the legacy `api.registerLearnContribution?.({ id, providerId, title, tools, prompt })` payload with the 2026.12.1 `LearnContribution` shape:
     - `medium: "memory"`
     - `toolNames: [...RECALL_TOOL_NAMES]`
     - `buildGuidance({ availableTools })` invoking `buildMemoryPrompt({ availableTools, writesEnabled: learnWritesEnabled })`, splitting on newlines, dropping empty lines, and returning `{ lines: [] }` when no recognized tool guidance lines are produced.
   - Captured `const learnWritesEnabled = currentConfig.writesEnabled` once before registration so `buildGuidance` is deterministic and does not read live config at call time.
   - Kept the optional `api.registerLearnContribution?.(...)` call so hosts without `registerLearnContribution` do not throw.
   - Removed the now-unused `PLUGIN_ID` import in `src/service.ts`.
2. **`types/openclaw-plugin-sdk.d.ts`**
   - Added host `2026.12.1` types `LearnMedium`, `LearnGuidance`, `LearnSubcommand`, and `LearnContribution` to `openclaw/plugin-sdk/plugin-entry` and typed `OpenClawPluginApi.registerLearnContribution?: (contribution: LearnContribution) => void`.
3. **`tests/service-and-tools.test.ts`**
   - Strengthened the existing service wiring test to assert the `LearnContribution` shape (`medium`, `toolNames`, `buildGuidance`, absence of legacy fields, and line-for-line parity with `buildMemoryPrompt`).
   - Added a test verifying `writesEnabled: false` omission, empty/unrelated `availableTools` returning `{ lines: [] }`, deterministic behavior when live config is mutated after registration, and safe handling when `api.registerLearnContribution` is `undefined`.
4. **Compiled outputs (`dist/`)**
   - Rebuilt via `npm run build` (`dist/src/service.js`, `dist/src/service.js.map`, `dist/src/service.d.ts.map`, `dist/src/storage/host.d.ts.map`).

## Commands Run & Results

| Command | Result |
| --- | --- |
| `npm ci` | Passed (103 packages installed; `node_modules` was absent in clean checkout). |
| `npm run typecheck && npm test` (baseline, before edits) | `typecheck`: passed. `vitest run`: 32/35 test files passed, 405/409 tests passed; 4 pre-existing failures in 3 files (`tests/access-and-mount-guard.test.ts`, `tests/library-and-fts.test.ts`, `tests/memory-provider-and-hooks.test.ts`) due to shell `TMPDIR` residing inside `~/.openclaw` (`Forbidden OpenClaw state directory mount path` from `src/library/mount-guard.ts`). |
| `npm run typecheck && npm run build && npm test` (after edits) | `typecheck`: passed. `build`: passed (`tsc` + Control UI bundle built). `vitest run`: 32/35 test files passed, 406/410 tests passed (new LearnContribution test + updated assertions passed); same 4 pre-existing `TMPDIR`-under-`~/.openclaw` failures unchanged. |
| `TMPDIR=/tmp npx vitest run tests/access-and-mount-guard.test.ts tests/library-and-fts.test.ts tests/memory-provider-and-hooks.test.ts` | Passed (3/3 files, 14/14 tests), confirming the 4 failures above are environment-only (`TMPDIR`). |
| Inspect `dist/src/host-compat/openclaw-sdk.js` | Verified zero top-level `await` statements (only `await` in code is inside an `async` handler function). |
| `node -e 'require("./dist/index.js")'` | Passed (exit code 0; exports default plugin entry `memory-sag`). |

## Not Verified

- Live end-to-end activation inside a real OpenClaw `2026.12.1` host process (no `openclaw` host binary/package is installed in this workspace) to observe the warning log disappearing at runtime.
