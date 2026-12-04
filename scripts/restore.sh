#!/usr/bin/env bash
# Restore a memory-sag backup: verify, scan for unsafe entries, then swap the state directory atomically.
set -euo pipefail
umask 077

ARCHIVE=""
SHA_ARG=""
SKIP_SHA=0
STATE_DIR="${OPENCLAW_STATE_DIR:-$HOME/.openclaw}"
CONFIG_FILE=""
RESTORE_CONFIG=0
FORCE=0
DRY_RUN=0
TS="$(date -u +%Y%m%dT%H%M%SZ)"

usage() {
  cat <<'EOF'
Usage: scripts/restore.sh --archive <file.tar.gz> [options]

  --archive <file>    Backup archive to restore (required)
  --sha256 <hex|file> Expected SHA-256 or a .sha256 file (default: <archive>.sha256)
  --skip-sha256       Continue without a checksum when no sidecar exists
  --state-dir <dir>   Target OpenClaw state directory (default $OPENCLAW_STATE_DIR or $HOME/.openclaw)
  --config <file>     Target host config file (default <state-dir>/openclaw.json)
  --restore-config    Replace the host config file as well
  --force             Replace an existing memory-sag directory or config
  --dry-run           Verify and print the plan without writing anything
  --help, -h          Show this help
EOF
}

die() {
  printf 'restore.sh: %s\n' "$*" >&2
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

link_count() {
  if stat -c '%h' "$1" >/dev/null 2>&1; then
    stat -c '%h' "$1"
  else
    stat -f '%l' "$1"
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --archive) ARCHIVE="${2:?missing value for --archive}"; shift 2 ;;
    --sha256) SHA_ARG="${2:?missing value for --sha256}"; shift 2 ;;
    --skip-sha256) SKIP_SHA=1; shift ;;
    --state-dir) STATE_DIR="${2:?missing value for --state-dir}"; shift 2 ;;
    --config) CONFIG_FILE="${2:?missing value for --config}"; shift 2 ;;
    --restore-config) RESTORE_CONFIG=1; shift ;;
    --force) FORCE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[ -n "$ARCHIVE" ] || die "--archive is required"
ARCHIVE="$(to_posix "$ARCHIVE")"
STATE_DIR="$(to_posix "$STATE_DIR")"
if [ -z "$CONFIG_FILE" ]; then
  CONFIG_FILE="$STATE_DIR/openclaw.json"
fi
CONFIG_FILE="$(to_posix "$CONFIG_FILE")"

[ -f "$ARCHIVE" ] && [ -r "$ARCHIVE" ] || die "archive is not readable: $ARCHIVE"

EXPECTED=""
if [ -n "$SHA_ARG" ]; then
  SHA_ARG="$(to_posix "$SHA_ARG")"
  if [ -f "$SHA_ARG" ]; then
    EXPECTED="$(awk 'NF {print $1; exit}' "$SHA_ARG")"
  else
    EXPECTED="$SHA_ARG"
  fi
elif [ -f "$ARCHIVE.sha256" ]; then
  EXPECTED="$(awk 'NF {print $1; exit}' "$ARCHIVE.sha256")"
fi

if [ -n "$EXPECTED" ]; then
  ACTUAL="$(compute_sha256 "$ARCHIVE")"
  [ "$ACTUAL" = "$EXPECTED" ] || die "SHA-256 mismatch: expected $EXPECTED, got $ACTUAL"
  printf 'SHA256 verified: %s\n' "$ACTUAL"
elif [ "$SKIP_SHA" -eq 0 ]; then
  warn "no checksum found for $ARCHIVE; continuing (use --sha256 for a strict check)"
fi

LISTING="$(tar -tzf "$ARCHIVE")" || die "cannot list archive: $ARCHIVE"
printf '%s\n' "$LISTING" | grep -Eq '^/|^[A-Za-z]:' && die "archive contains absolute paths"
printf '%s\n' "$LISTING" | grep -Eq '(^|/)\.\.(/|$)' && die "archive contains parent-directory paths"
printf '%s\n' "$LISTING" | grep -Eq '(^|/)manifest\.json$' || die "archive is missing manifest.json"
printf '%s\n' "$LISTING" | grep -Eq '(^|/)memory-sag/registry\.id$' || die "archive is missing memory-sag/registry.id"

if tar -tvzf "$ARCHIVE" | awk 'BEGIN {bad = 0} {c = substr($0, 1, 1); if (c == "l" || c == "h") bad = 1} END {exit (bad ? 0 : 1)}'; then
  die "archive contains symbolic or hard links"
fi

TARGET="$STATE_DIR/memory-sag"
TARGET_EXISTS=0
if [ -e "$TARGET" ] || [ -L "$TARGET" ]; then
  TARGET_EXISTS=1
  if [ -n "$(ls -A "$TARGET" 2>/dev/null)" ] && [ "$FORCE" -ne 1 ]; then
    die "target is not empty (use --force): $TARGET"
  fi
fi
if [ -f "$CONFIG_FILE" ] && [ "$RESTORE_CONFIG" -eq 1 ] && [ "$FORCE" -ne 1 ]; then
  die "target config exists (use --force with --restore-config): $CONFIG_FILE"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  printf 'Dry run: archive valid\n'
  printf 'Would restore memory-sag to: %s\n' "$TARGET"
  if [ "$RESTORE_CONFIG" -eq 1 ]; then
    printf 'Would restore config to: %s\n' "$CONFIG_FILE"
  fi
  exit 0
fi

mkdir -p "$STATE_DIR"
STAGE="$STATE_DIR/.memory-sag-restore-stage.$$"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cleanup() {
  rm -rf "$STAGE"
}
trap cleanup EXIT INT TERM

tar -xzf "$ARCHIVE" -C "$STAGE"
[ -d "$STAGE/memory-sag" ] || die "archive did not contain memory-sag/"
[ -f "$STAGE/memory-sag/registry.id" ] || die "restored memory-sag is missing registry.id"

METHOD=""
if [ -f "$STAGE/manifest.json" ] && command -v node >/dev/null 2>&1; then
  METHOD="$(node -e '
    const fs = require("fs");
    try {
      const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.stdout.write(String(m.sqliteSnapshotMethod || ""));
    } catch (_) {}
  ' "$(to_win "$STAGE/manifest.json")" 2>/dev/null || true)"
fi
if [ "$METHOD" != "raw-copy" ]; then
  find "$STAGE/memory-sag" -type f \( -name '*-wal' -o -name '*-shm' -o -name '*-journal' \) -exec rm -f {} +
fi

BACKUP_TARGET=""
if [ "$TARGET_EXISTS" -eq 1 ]; then
  BACKUP_TARGET="$TARGET.pre-restore.$TS"
  mv "$TARGET" "$BACKUP_TARGET"
fi
if ! mv "$STAGE/memory-sag" "$TARGET"; then
  if [ -n "$BACKUP_TARGET" ]; then
    mv "$BACKUP_TARGET" "$TARGET" 2>/dev/null || true
  fi
  die "failed to move restored memory-sag into place"
fi

SRC_CONFIG="$STAGE/config/openclaw.json"
if [ -f "$SRC_CONFIG" ]; then
  if [ -f "$CONFIG_FILE" ]; then
    if [ "$RESTORE_CONFIG" -eq 1 ]; then
      cp "$CONFIG_FILE" "$CONFIG_FILE.pre-restore.$TS"
      chmod 600 "$CONFIG_FILE.pre-restore.$TS" 2>/dev/null || true
      cp "$SRC_CONFIG" "$CONFIG_FILE"
      chmod 600 "$CONFIG_FILE" 2>/dev/null || true
    else
      warn "kept existing config; use --restore-config --force to replace it"
    fi
  else
    mkdir -p "$(dirname "$CONFIG_FILE")"
    cp "$SRC_CONFIG" "$CONFIG_FILE"
    chmod 600 "$CONFIG_FILE" 2>/dev/null || true
  fi
fi

[ -f "$TARGET/registry.id" ] && [ ! -L "$TARGET/registry.id" ] || die "restored registry.id is missing or not a regular file"
[ "$(link_count "$TARGET/registry.id")" = "1" ] || die "restored registry.id is hard-linked"
[ -f "$TARGET/registry.sqlite" ] || die "restored registry.sqlite is missing"

for store in "$TARGET"/stores/*; do
  [ -d "$store" ] || continue
  vault="$store/vault"
  [ -f "$vault/vault.json" ] || die "store $(basename "$store") is missing vault/vault.json"
  [ -f "$vault/.git/HEAD" ] || die "store $(basename "$store") is missing vault/.git/HEAD"
  if command -v git >/dev/null 2>&1; then
    if ! git -C "$vault" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
      warn "store $(basename "$store"): vault/.git is not readable by git"
    else
      printf 'Store %s HEAD: %s\n' "$(basename "$store")" "$(git -C "$vault" log -1 --oneline 2>/dev/null || echo unknown)"
    fi
  fi
done

printf 'Restored memory-sag to: %s\n' "$TARGET"
if [ -n "$BACKUP_TARGET" ]; then
  printf 'Previous directory kept at: %s\n' "$BACKUP_TARGET"
fi
printf 'Next: stop the Gateway, then run "openclaw config validate" and restart it.\n'
