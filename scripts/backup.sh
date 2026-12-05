#!/usr/bin/env bash
# Back up the memory-sag state directory: Vaults, Library, registry sentinels and optional host config.
set -euo pipefail
umask 077
export COPYFILE_DISABLE=1

STATE_DIR="${OPENCLAW_STATE_DIR:-$HOME/.openclaw}"
CONFIG_FILE=""
NO_CONFIG=0
OUT_DIR=""
OUTPUT=""
FORCE=0
SNAPSHOT_METHOD="node-vacuum"

usage() {
  cat <<'EOF'
Usage: scripts/backup.sh [options]

  --state-dir <dir>   OpenClaw state directory (default $OPENCLAW_STATE_DIR or $HOME/.openclaw)
  --config <file>     Host config file (default <state-dir>/openclaw.json)
  --no-config         Skip the host config file
  --out-dir <dir>     Backup output directory (default ./backups)
  --output <file>     Explicit .tar.gz path
  --force             Overwrite an existing --output file
  --help, -h          Show this help
EOF
}

die() {
  printf 'backup.sh: %s\n' "$*" >&2
  exit 1
}

warn() {
  printf 'WARN: %s\n' "$*" >&2
}

to_posix() {
  case "$1" in
    "") printf '%s' "" ;;
    *)
      if command -v cygpath >/dev/null 2>&1; then
        cygpath -u "$1" 2>/dev/null || printf '%s' "$1"
      else
        printf '%s' "$1"
      fi
      ;;
  esac
}

to_win() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$1" 2>/dev/null || printf '%s' "$1"
  else
    printf '%s' "$1"
  fi
}

compute_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    die "no SHA-256 tool found (sha256sum, shasum or openssl)"
  fi
}

snapshot_sqlite() {
  src="$1"
  dst="$2"
  rm -f "$dst" "$dst-wal" "$dst-shm" "$dst-journal"
  mkdir -p "$(dirname "$dst")"
  if command -v sqlite3 >/dev/null 2>&1; then
    if sqlite_err="$(sqlite3 "$src" ".timeout 5000" ".backup '$dst'" 2>&1 >/dev/null)"; then
      if [ "$SNAPSHOT_METHOD" != "raw-copy" ]; then
        SNAPSHOT_METHOD="sqlite3"
      fi
      return 0
    fi
    warn "sqlite3 snapshot failed for $src: $sqlite_err"
  fi
  if command -v node >/dev/null 2>&1; then
    if node_err="$(node -e "
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1], { readOnly: true });
      const q = String.fromCharCode(39);
      const target = process.argv[2].split(q).join(q + q);
      db.exec('VACUUM INTO ' + q + target + q);
      db.close();
    " "$(to_win "$src")" "$(to_win "$dst")" 2>&1 >/dev/null)"; then
      if [ "$SNAPSHOT_METHOD" != "raw-copy" ]; then
        SNAPSHOT_METHOD="node-vacuum"
      fi
      return 0
    fi
    warn "node VACUUM INTO failed for $src: $node_err"
  fi
  cp "$src" "$dst"
  for side in "$src-wal" "$src-shm" "$src-journal"; do
    if [ -f "$side" ]; then
      cp "$side" "$dst${side#"$src"}"
    fi
  done
  SNAPSHOT_METHOD="raw-copy"
  if [ -s "$src-wal" ]; then
    warn "non-empty WAL captured at $src-wal; stop the Gateway and rerun for a crash-consistent backup"
  fi
  warn "copied live SQLite files without a snapshot; manifest marks raw-copy"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --state-dir) STATE_DIR="${2:?missing value for --state-dir}"; shift 2 ;;
    --config) CONFIG_FILE="${2:?missing value for --config}"; shift 2 ;;
    --no-config) NO_CONFIG=1; shift ;;
    --out-dir) OUT_DIR="${2:?missing value for --out-dir}"; shift 2 ;;
    --output) OUTPUT="${2:?missing value for --output}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

STATE_DIR="$(to_posix "$STATE_DIR")"
if [ -z "$CONFIG_FILE" ]; then
  CONFIG_FILE="$STATE_DIR/openclaw.json"
fi
CONFIG_FILE="$(to_posix "$CONFIG_FILE")"
if [ -z "$OUT_DIR" ]; then
  OUT_DIR="./backups"
fi
OUT_DIR="$(to_posix "$OUT_DIR")"

SRC_ROOT="$STATE_DIR/memory-sag"
[ -d "$SRC_ROOT" ] || die "missing memory-sag state directory: $SRC_ROOT"
[ -n "$(ls -A "$SRC_ROOT" 2>/dev/null)" ] || die "memory-sag state directory is empty: $SRC_ROOT"

USED_DEFAULT_OUTPUT=0
if [ -z "$OUTPUT" ]; then
  USED_DEFAULT_OUTPUT=1
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  OUTPUT="$OUT_DIR/memory-sag-backup-$stamp.tar.gz"
else
  OUTPUT="$(to_posix "$OUTPUT")"
fi
if [ "$USED_DEFAULT_OUTPUT" -eq 1 ]; then
  mkdir -p "$OUT_DIR"
fi
mkdir -p "$(dirname "$OUTPUT")"
if [ -e "$OUTPUT" ] && [ "$FORCE" -ne 1 ]; then
  die "refusing to overwrite existing output (use --force): $OUTPUT"
fi
if [ -e "$OUTPUT.sha256" ] && [ "$FORCE" -ne 1 ]; then
  die "refusing to overwrite existing checksum (use --force): $OUTPUT.sha256"
fi

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/memory-sag-backup.XXXXXX")"
TMP_ARCHIVE=""
cleanup() {
  rm -rf "$STAGE"
  if [ -n "${TMP_ARCHIVE:-}" ]; then
    rm -f "$TMP_ARCHIVE"
  fi
}
trap cleanup EXIT INT TERM

printf 'Staging %s\n' "$SRC_ROOT"
cp -R "$SRC_ROOT" "$STAGE/memory-sag"

while IFS= read -r staged; do
  rel="${staged#"$STAGE"/}"
  src="$STATE_DIR/$rel"
  if [ -f "$src" ]; then
    snapshot_sqlite "$src" "$staged"
  else
    warn "database listed in staging but missing from source: $src"
  fi
done < <(find "$STAGE/memory-sag" -type f -name '*.sqlite')

HAS_CONFIG=0
if [ "$NO_CONFIG" -eq 0 ] && [ -f "$CONFIG_FILE" ]; then
  mkdir -p "$STAGE/config"
  cp "$CONFIG_FILE" "$STAGE/config/openclaw.json"
  HAS_CONFIG=1
  if command -v node >/dev/null 2>&1; then
    if ! node -e '
      const fs = require("fs");
      const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const plugins = cfg.plugins || {};
      const out = {};
      if (plugins.slots && plugins.slots.memory !== undefined) {
        out.slots = { memory: plugins.slots.memory };
      }
      if (plugins.entries && plugins.entries["memory-sag"] !== undefined) {
        out.entries = { "memory-sag": plugins.entries["memory-sag"] };
      }
      fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 2) + "\n");
    ' "$(to_win "$CONFIG_FILE")" "$(to_win "$STAGE/config/memory-sag-plugin.json")" >/dev/null 2>&1; then
      warn "config is not plain JSON; kept config/openclaw.json without the plugin-only extract"
    fi
  fi
fi

if command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("fs");
    const path = require("path");
    const cp = require("child_process");
    const stage = process.argv[1];
    const method = process.argv[2];
    const hasConfig = process.argv[3] === "1";
    const storesDir = path.join(stage, "memory-sag", "stores");
    const stores = [];
    if (fs.existsSync(storesDir)) {
      for (const name of fs.readdirSync(storesDir).sort()) {
        const vault = path.join(storesDir, name, "vault");
        const hasGit = fs.existsSync(path.join(vault, ".git"));
        let gitHead = null;
        if (hasGit) {
          try {
            gitHead = cp.execFileSync("git", ["-C", vault, "rev-parse", "HEAD"], {
              encoding: "utf8",
              stdio: ["ignore", "pipe", "ignore"],
            }).trim() || null;
          } catch (_) {
            gitHead = null;
          }
        }
        stores.push({ vaultId: name, hasGit, gitHead });
      }
    }
    let fileCount = 0;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) fileCount += 1;
      }
    };
    walk(stage);
    const manifest = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      hostOs: process.platform,
      sqliteSnapshotMethod: method,
      hasConfig,
      stores,
      fileCount,
    };
    fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  ' "$(to_win "$STAGE")" "$SNAPSHOT_METHOD" "$HAS_CONFIG"
else
  stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '{\n  "schemaVersion": 1,\n  "createdAt": "%s",\n  "hostOs": "unknown",\n  "sqliteSnapshotMethod": "%s",\n  "hasConfig": %s,\n  "stores": [],\n  "fileCount": 0\n}\n' \
    "$stamp" "$SNAPSHOT_METHOD" "$HAS_CONFIG" > "$STAGE/manifest.json"
fi

TMP_ARCHIVE="$OUTPUT.tmp.$$"
rm -f "$TMP_ARCHIVE"
tar -czf "$TMP_ARCHIVE" -C "$STAGE" .
mv "$TMP_ARCHIVE" "$OUTPUT"
chmod 600 "$OUTPUT" 2>/dev/null || true

HASH="$(compute_sha256 "$OUTPUT")"
printf '%s  %s\n' "$HASH" "$(basename "$OUTPUT")" > "$OUTPUT.sha256"
chmod 600 "$OUTPUT.sha256" 2>/dev/null || true

STORE_COUNT=0
if [ -d "$STAGE/memory-sag/stores" ]; then
  STORE_COUNT="$(find "$STAGE/memory-sag/stores" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
fi

printf 'Backup: %s\n' "$OUTPUT"
printf 'Size: %s bytes\n' "$(wc -c < "$OUTPUT" | tr -d ' ')"
printf 'Stores: %s\n' "$STORE_COUNT"
printf 'SQLite snapshot: %s\n' "$SNAPSHOT_METHOD"
printf 'SHA256: %s\n' "$HASH"
printf 'Checksum: %s.sha256\n' "$OUTPUT"
