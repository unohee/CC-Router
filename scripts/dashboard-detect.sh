#!/usr/bin/env bash
# Created: 2026-12-16
# Purpose: Run the impeccable design detector over the rebuilt dashboard in every fixture state,
#          at desktop (1280x800) and phone (390x844) size; any finding fails.
# Dependencies: a built dist/web (npm run build), tsx, the impeccable skill binary
# Test Status: run by milestone checks
#
#   scripts/dashboard-detect.sh [path]      (default path: /cc-router/next)
#
# The binary is $IMPECCABLE, else ~/.claude/skills/impeccable/scripts/impeccable.
# Each state is also read at path#ops, which opens the folded Diagnostics section.
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
bin=${IMPECCABLE:-$HOME/.claude/skills/impeccable/scripts/impeccable}
path=${1:-/cc-router/next}
states=(healthy watch problem unreachable no-reading)
viewports=(1280x800 390x844)

fail() { printf '[detect] FAILED: %s\n' "$*" >&2; exit 1; }
test -x "$bin" || { printf '[detect] impeccable binary not found at %s (set IMPECCABLE)\n' "$bin" >&2; exit 3; }
test -f dist/web/index.html || fail "dist/web is not built (npm run build)"

work=$(mktemp -d "${TMPDIR:-/tmp}/cc-router-detect.XXXXXX")
server_pid=""
cleanup() {
  if test -n "$server_pid"; then kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

findings=0
for state in "${states[@]}"; do
  log="$work/server-$state.log"
  npx tsx web/e2e/fixture-server.ts --port 0 --state "$state" >"$log" 2>&1 &
  server_pid=$!
  url=""
  for _ in $(seq 1 100); do
    url=$(sed -n 's/^fixture router on \(http:[^ ]*\).*/\1/p' "$log")
    test -n "$url" && break
    kill -0 "$server_pid" 2>/dev/null || { cat "$log" >&2; fail "fixture server for $state exited"; }
    sleep 0.2
  done
  test -n "$url" || fail "fixture server for $state did not start"
  for view in page ops; do
  target=$path
  test "$view" = ops && target="$path#ops"
  for vp in "${viewports[@]}"; do
    label="$state $view $vp"
    out="$work/$state-$view-$vp.json"
    set +e
    "$bin" detect --json --no-advisory --viewport "$vp" "$url$target" >"$out" 2>"$work/err"
    code=$?
    set -e
    n=$(node -e 'try { const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(Array.isArray(r) ? r.length : -1) } catch { console.log(-1) }' "$out")
    case "$code" in
      0) test "$n" -eq 0 || fail "detector exited 0 with $n finding(s) for $label" ;;
      2) test "$n" -gt 0 || { cat "$work/err" >&2; fail "detector reported findings but listed none for $label"; } ;;
      *) cat "$work/err" >&2; fail "detector failed for $label (exit $code)" ;;
    esac
    if test "$code" -eq 2; then
      findings=$((findings + n))
      printf '[detect] %s: %s finding(s)\n' "$label" "$n"
      node -e 'for (const f of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))) console.log(`  [${f.antipattern}] ${f.selector ?? ""} ${f.snippet ?? ""}`)' "$out"
    else
      printf '[detect] %s: clean\n' "$label"
    fi
  done
  done
  kill "$server_pid" 2>/dev/null || true
  wait "$server_pid" 2>/dev/null || true
  server_pid=""
done

test "$findings" -eq 0 || fail "$findings detector finding(s)"
printf '[detect] clean: %d states x 2 views x %d viewports\n' "${#states[@]}" "${#viewports[@]}"
