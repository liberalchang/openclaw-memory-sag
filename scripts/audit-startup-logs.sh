#!/usr/bin/env bash
# Read-only audit of OpenClaw startup logs. Never writes to the log directory.
set -euo pipefail

LOG_DIR=""
DAYS=7
MIN_STARTS=10
NOW=""
FORMAT="text"

usage() {
  cat <<'EOF'
Usage: scripts/audit-startup-logs.sh --log-dir <dir> [options]

  --log-dir <dir>      OpenClaw log directory (required; scanned read-only)
  --days <N>           Consecutive abort-free days target (default 7)
  --min-starts <N>     Cold-start target (default 10)
  --now <YYYY-MM-DD>   Override the UTC "today" used for day differences
  --format <text|json> Output format (default text)
  --help, -h           Show this help
EOF
}

die() {
  printf 'audit-startup-logs.sh: %s\n' "$*" >&2
  exit 1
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

is_number() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

while [ $# -gt 0 ]; do
  case "$1" in
    --log-dir) LOG_DIR="${2:?missing value for --log-dir}"; shift 2 ;;
    --days) DAYS="${2:?missing value for --days}"; shift 2 ;;
    --min-starts) MIN_STARTS="${2:?missing value for --min-starts}"; shift 2 ;;
    --now) NOW="${2:?missing value for --now}"; shift 2 ;;
    --format) FORMAT="${2:?missing value for --format}"; shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[ -n "$LOG_DIR" ] || die "--log-dir is required"
is_number "$DAYS" || die "--days must be a non-negative integer"
is_number "$MIN_STARTS" || die "--min-starts must be a non-negative integer"
case "$FORMAT" in
  text|json) ;;
  *) die "--format must be text or json" ;;
esac
if [ -n "$NOW" ] && ! printf '%s\n' "$NOW" | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' >/dev/null; then
  die "--now must be YYYY-MM-DD"
fi
[ -n "$NOW" ] || NOW="$(date -u +%Y-%m-%d)"

LOG_DIR="$(to_posix "$LOG_DIR")"
[ -d "$LOG_DIR" ] || die "log directory does not exist: $LOG_DIR"
[ -r "$LOG_DIR" ] || die "log directory is not readable: $LOG_DIR"

SCAN_FILE="$(mktemp "${TMPDIR:-/tmp}/openclaw-startup-audit.XXXXXX")"
cleanup() {
  rm -f "$SCAN_FILE"
}
trap cleanup EXIT INT TERM

find "$LOG_DIR" -type f \( -name '*.log' -o -name '*.txt' -o -name '*.jsonl' \) \
  | sort \
  | while IFS= read -r file; do
      [ -f "$file" ] || continue
      awk -v file="$file" '
        function timestamp(s, t) {
          if (match(s, /[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]([T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9](\.[0-9]+)?(Z|[+-][0-9][0-9]:[0-9][0-9])?)?/)) {
            t = substr(s, RSTART, RLENGTH)
            gsub(/ /, "T", t)
            return t
          }
          return ""
        }
        {
          low = tolower($0)
          cold = 0
          if (low ~ /starting openclaw gateway/) cold = 1
          if (low ~ /gateway.*cold.?start/ || low ~ /cold.?start.*gateway/) cold = 1
          if (low ~ /memory-sag:live-state/ && low ~ /(^|[^a-z])start/) cold = 1
          if (low ~ /(restarting after crash|restart after crash|after crash|failed while starting|failed to start)/) cold = 0
          if (low ~ /(hot.?reload|noop)/) cold = 0
          if (low ~ /(^|[^a-z])error([^a-z]|$)/) cold = 0
          if (cold) coldCount++
          if (low ~ /uncaught[ _-]?exception/) {
            if (low !~ /(^|[^a-z0-9])(no|zero|0) uncaught/) {
              uncaughtCount++
              ts = timestamp($0)
              if (ts != "" && (lastUncaught == "" || ts > lastUncaught)) {
                lastUncaught = ts
                lastUncaughtFile = file
              }
            }
          }
          if (index($0, "OPENCLAW_RESTART_ABORT") > 0) {
            abortCount++
            ts = timestamp($0)
            if (ts != "" && (lastAbort == "" || ts > lastAbort)) {
              lastAbort = ts
              lastAbortFile = file
            } else if (ts == "" && abortFallbackFile == "") {
              abortFallbackFile = file
            }
          }
        }
        END {
          printf "%d|%d|%d|%s|%s|%s|%s|%s\n", coldCount, uncaughtCount, abortCount, lastUncaught, lastUncaughtFile, lastAbort, lastAbortFile, abortFallbackFile
        }
      ' "$file"
    done > "$SCAN_FILE"

AGGREGATE="$(awk -F '|' '
  BEGIN { cold = 0; uncaught = 0; abort = 0; lastU = ""; lastA = ""; lastUF = ""; lastAF = ""; fallback = ""; files = 0 }
  {
    files++
    cold += $1
    uncaught += $2
    abort += $3
    if ($4 != "" && (lastU == "" || $4 > lastU)) { lastU = $4; lastUF = $5 }
    if ($6 != "" && (lastA == "" || $6 > lastA)) { lastA = $6; lastAF = $7 }
    if ($8 != "" && fallback == "") { fallback = $8 }
  }
  END { printf "%d|%d|%d|%d|%s|%s|%s|%s|%s\n", files, cold, uncaught, abort, lastU, lastA, lastUF, lastAF, fallback }
' "$SCAN_FILE")"

IFS='|' read -r FILES COLD UNC ABORT LAST_UNC LAST_ABORT LAST_UNC_FILE LAST_ABORT_FILE ABORT_FALLBACK_FILE <<EOF
$AGGREGATE
EOF

if [ "$ABORT" -gt 0 ] && [ -z "$LAST_ABORT" ]; then
  LAST_ABORT="unknown"
  LAST_ABORT_FILE="$ABORT_FALLBACK_FILE"
fi

DAYS_SINCE=""
if [ -n "$LAST_ABORT" ] && [ "$LAST_ABORT" != "unknown" ]; then
  ABORT_DATE="${LAST_ABORT%%T*}"
  DAYS_SINCE="$(awk -v from="$ABORT_DATE" -v to="$NOW" '
    function jdn(y, m, d, a, y2, m2) {
      a = int((14 - m) / 12)
      y2 = y + 4800 - a
      m2 = m + 12 * a - 3
      return d + int((153 * m2 + 2) / 5) + 365 * y2 + int(y2 / 4) - int(y2 / 100) + int(y2 / 400) - 32045
    }
    BEGIN {
      split(from, f, "-")
      split(to, t, "-")
      print jdn(t[1] + 0, t[2] + 0, t[3] + 0) - jdn(f[1] + 0, f[2] + 0, f[3] + 0)
    }
  ')"
fi

COLD_OK=0
if [ "$COLD" -ge "$MIN_STARTS" ]; then
  COLD_OK=1
fi
UNC_OK=0
if [ "$UNC" -eq 0 ]; then
  UNC_OK=1
fi
ABORT_OK=0
if [ "$ABORT" -eq 0 ]; then
  ABORT_OK=1
elif [ -n "$DAYS_SINCE" ] && [ "$DAYS_SINCE" -ge "$DAYS" ]; then
  ABORT_OK=1
fi
OVERALL="INSUFFICIENT"
if [ "$UNC_OK" -eq 0 ] || [ "$ABORT_OK" -eq 0 ]; then
  OVERALL="FAIL"
elif [ "$COLD_OK" -eq 1 ]; then
  OVERALL="PASS"
fi

verdict() {
  if [ "$1" -eq 1 ]; then printf 'OK'; else printf '%s' "$2"; fi
}
json_string() {
  if [ -z "$1" ]; then
    printf 'null'
  else
    printf '"%s"' "$(printf '%s' "$1" | awk '{gsub(/\\/,"\\\\"); gsub(/"/,"\\\""); printf "%s",$0}')"
  fi
}
json_number_or_null() {
  if [ -z "$1" ]; then printf 'null'; else printf '%s' "$1"; fi
}

if [ "$FORMAT" = "json" ]; then
  if [ "$COLD_OK" -eq 1 ]; then cold_ok=true; else cold_ok=false; fi
  if [ "$UNC_OK" -eq 1 ]; then unc_ok=true; else unc_ok=false; fi
  if [ "$ABORT_OK" -eq 1 ]; then abort_ok=true; else abort_ok=false; fi
  printf '{\n'
  printf '  "logDir": %s,\n' "$(json_string "$LOG_DIR")"
  printf '  "filesScanned": %s,\n' "$FILES"
  printf '  "days": %s,\n' "$DAYS"
  printf '  "minStarts": %s,\n' "$MIN_STARTS"
  printf '  "coldStarts": %s,\n' "$COLD"
  printf '  "coldStartsOk": %s,\n' "$cold_ok"
  printf '  "uncaughtExceptions": %s,\n' "$UNC"
  printf '  "uncaughtExceptionsOk": %s,\n' "$unc_ok"
  printf '  "lastUncaughtException": %s,\n' "$(json_string "$LAST_UNC")"
  printf '  "lastUncaughtFile": %s,\n' "$(json_string "$LAST_UNC_FILE")"
  printf '  "restartAborts": %s,\n' "$ABORT"
  printf '  "lastRestartAbort": %s,\n' "$(json_string "$LAST_ABORT")"
  printf '  "lastRestartAbortFile": %s,\n' "$(json_string "$LAST_ABORT_FILE")"
  printf '  "daysSinceLastAbort": %s,\n' "$(json_number_or_null "$DAYS_SINCE")"
  printf '  "restartAbortsOk": %s,\n' "$abort_ok"
  printf '  "overall": "%s"\n' "$OVERALL"
  printf '}\n'
  exit 0
fi

printf 'OpenClaw Startup Log Audit\n'
printf 'Log dir: %s (%s files scanned)\n' "$LOG_DIR" "$FILES"
printf 'Cold starts:            %s  (target >= %s: %s)\n' "$COLD" "$MIN_STARTS" "$(verdict "$COLD_OK" "INSUFFICIENT")"
printf 'uncaught_exception:     %s  (target == 0: %s)\n' "$UNC" "$(verdict "$UNC_OK" "FAIL")"
if [ -n "$LAST_ABORT" ]; then
  abort_last="$LAST_ABORT"
else
  abort_last="none"
fi
if [ -n "$DAYS_SINCE" ]; then
  abort_days="$DAYS_SINCE"
else
  abort_days="n/a"
fi
printf 'OPENCLAW_RESTART_ABORT: %s  (last: %s; days since: %s; target >= %sd clean: %s)\n' \
  "$ABORT" "$abort_last" "$abort_days" "$DAYS" "$(verdict "$ABORT_OK" "FAIL")"
printf 'Overall: %s\n' "$OVERALL"
