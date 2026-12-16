#!/usr/bin/env bash
# Checks that the deployed router really serves the checked-out commit.
#
#   scripts/smoke-remote.sh [expected-sha]     (default: git rev-parse HEAD)
#
# Reads the base URL and minimum account count from $CC_ROUTER_DEPLOY_ENV
# (default ~/.cc-router/deploy.env; see scripts/deploy-remote.sh), and the proxy
# secret from ~/.cc-router/config.json (client.remoteSecret, else proxySecret).
# Every probe is quota-free: health, the dashboard page, count_tokens, and the
# continuity ledger (the last handoff must have dropped nothing).
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
env_file=${CC_ROUTER_DEPLOY_ENV:-$HOME/.cc-router/deploy.env}
# shellcheck disable=SC1090
. "$env_file"
: "${DEPLOY_HEALTH_URL:?set in $env_file}"
min_accounts=${DEPLOY_EXPECT_ACCOUNTS:-1}
want=${1:-$(git -C "$repo" rev-parse HEAD)}
base=${DEPLOY_HEALTH_URL%/}

fail() { printf '[smoke] FAILED: %s\n' "$*" >&2; exit 1; }

h=$(curl -sf --max-time 10 "$base/cc-router/health") || fail "health did not answer 200"
read -r sha accounts healthy status < <(printf '%s' "$h" | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    const h = JSON.parse(s);
    const accts = Array.isArray(h.accounts) ? h.accounts : [];
    console.log([h.build && h.build.sha || "none", accts.length, accts.filter(a => a.healthy).length, h.status || "none"].join(" "));
  });')
test "$sha" = "$want" || fail "health reports build $sha, expected $want"
test "$accounts" -ge "$min_accounts" || fail "health lists $accounts accounts, expected at least $min_accounts"
test "$healthy" -ge 1 || fail "no healthy account"

code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$base/cc-router/dashboard")
test "$code" = 200 || fail "dashboard answered $code"

# The rebuilt dashboard: its page, the bundle it references, and a CSP without 'unsafe-inline'.
next_headers=$(mktemp)
next_page=$(curl -sf --max-time 10 -D "$next_headers" "$base/cc-router/next") || { rm -f "$next_headers"; fail "/cc-router/next did not answer 200"; }
next_csp=$(grep -i '^content-security-policy:' "$next_headers" | tr -d '\r')
rm -f "$next_headers"
printf '%s' "$next_page" | grep -q 'name="cc-router-dashboard"' || fail "/cc-router/next lacks the dashboard marker"
test -n "$next_csp" || fail "/cc-router/next has no CSP"
case "$next_csp" in *unsafe-inline*) fail "/cc-router/next CSP allows 'unsafe-inline'" ;; esac
next_asset=$(printf '%s' "$next_page" | sed -n 's#.*src="\(/cc-router/ui/assets/[^"]*\.js\)".*#\1#p' | head -1)
test -n "$next_asset" || fail "/cc-router/next references no script asset"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$base$next_asset")
test "$code" = 200 || fail "$next_asset answered $code"

secret=$(node -e '
  const c = JSON.parse(require("fs").readFileSync(require("os").homedir() + "/.cc-router/config.json", "utf8"));
  console.log((c.client && c.client.remoteSecret) || c.proxySecret || "");')
test -n "$secret" || fail "no proxy secret in ~/.cc-router/config.json"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 -X POST "$base/v1/messages/count_tokens" \
  -H "authorization: Bearer $secret" -H "content-type: application/json" -H "anthropic-version: 2023-06-01" \
  --data '{"model":"claude-haiku-4-5","messages":[{"role":"user","content":"ping"}]}')
test "$code" = 200 || fail "count_tokens through the router answered $code"

# Continuity: the ledger is reported, and the last handoff that finished
# dropped no request. Right after a reload the old worker may still be
# draining long streams (up to the drain limit): that is waited for 90 s, and
# if it is still draining, nothing has been dropped yet, so the previous
# finished handoff in the ledger is what gets checked.
continuity_line=""
for _ in $(seq 1 90); do
  continuity_line=$(curl -sf --max-time 10 "$base/cc-router/health" | node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      const h = JSON.parse(s);
      const c = h.continuity;
      if (!c || !c.lastDay || !c.handoffs) { console.log("missing"); return; }
      const sup = h.supervisor, pid = h.worker && h.worker.pid;
      const cur = sup && sup.lastHandoff;
      const prev = c.handoffs.last;
      let handoff = "none";
      if (sup && sup.generation > 1) {
        if (cur && cur.toPid === pid) handoff = `dropped=${cur.dropped}`;
        else handoff = prev ? `draining:dropped=${prev.dropped}` : "draining";
      } else if (prev) {
        handoff = `dropped=${prev.dropped}`;
      }
      console.log([handoff, c.lastDay.total, c.lastHour.total, c.handoffs.lastDay].join(" "));
    });') || continuity_line="unreachable"
  case "$continuity_line" in draining*|unreachable) sleep 1 ;; *) break ;; esac
done
read -r handoff day_failures hour_failures day_handoffs <<<"$continuity_line"

# Claude Code versions that sent traffic but were never through the real-client
# conformance suite. A warning, not a failure: the person upgrades Claude Code
# on their own schedule, and that must not block a deploy.
unverified=$(curl -sf --max-time 10 "$base/cc-router/health" | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    try { const u = JSON.parse(s).continuity.clients.unverified; console.log(Array.isArray(u) ? u.join(" ") : ""); }
    catch { console.log(""); }
  });' || true)
# The balance block: what placement sees per seat. A router without it is a
# build from before the balance rules, or one whose health is broken.
balance_line=$(curl -sf --max-time 10 "$base/cc-router/health" | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    try {
      const b = JSON.parse(s).balance;
      if (!b || !Array.isArray(b.seats) || !b.placements) { console.log("missing"); return; }
      const first = b.seats.filter(x => x.placeable).sort((x, y) => x.rank - y.rank)[0];
      const sized = b.seats.filter(x => x.size && x.size.source === "measured").length;
      console.log([b.rules, b.seats.length, sized, first ? first.id : "-", b.placements.lastDay.placed, b.placements.lastDay["soft-cap"] + b.placements.lastDay["weekly-pace"] + b.placements.lastDay.unservable].join(" "));
    } catch { console.log("missing"); }
  });' || balance_line="missing")
read -r bal_rules bal_seats bal_sized bal_first bal_placed bal_moves <<<"$balance_line"
test "$bal_rules" != missing || fail "health has no balance block"
# Outcomes per seat over the last week (balance.seats[].outcomes): weekly
# resets seen, the share of the quota unused at them, minutes stranded at the
# cap while another seat had week left. A router without the field is a build
# from before outcomes were kept.
outcomes_line=$(curl -sf --max-time 10 "$base/cc-router/health" | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    try {
      const b = JSON.parse(s).balance;
      const seats = (b && Array.isArray(b.seats) ? b.seats : []).filter(x => x.outcomes && typeof x.outcomes.strandedMinutes === "number");
      if (!seats.length) { console.log("missing"); return; }
      const days = seats[0].outcomes.days;
      const per = seats.map(x => `${x.id}: ${x.outcomes.resets} reset(s), ${x.outcomes.unusedAtReset === null ? "-" : Math.round(x.outcomes.unusedAtReset * 100) + "% unused"}, ${Math.round(x.outcomes.strandedMinutes)} min stranded`);
      console.log(`${days}d ${per.join("; ")}`);
    } catch { console.log("missing"); }
  });' || outcomes_line="missing")
test "$outcomes_line" != missing || fail "health balance has no outcomes per seat"
test "$handoff" != missing || fail "health has no continuity ledger"
test "$handoff" != unreachable || fail "health stopped answering"
dropped=${handoff##*dropped=}
case "$handoff" in *dropped=*) test "$dropped" = 0 || fail "the last finished handoff dropped $dropped in-flight request(s)" ;; esac

printf '[smoke] OK: build %s, %s accounts (%s healthy, status %s), dashboard 200, count_tokens 200\n' \
  "${sha:0:12}" "$accounts" "$healthy" "$status"
printf '[smoke] continuity: last handoff %s; client-visible failures %s in the last hour, %s in the last day; %s handoff(s) today\n' \
  "$handoff" "$hour_failures" "$day_failures" "$day_handoffs"
printf '[smoke] balance: %s rules, %s seats (%s measured), next session goes to %s; today %s placed, %s moved\n' \
  "$bal_rules" "$bal_seats" "$bal_sized" "$bal_first" "$bal_placed" "$bal_moves"
printf '[smoke] outcomes (last %s): %s\n' "${outcomes_line%% *}" "${outcomes_line#* }"
if test -n "$unverified"; then
  printf '[smoke] warning: unverified Claude Code version(s) sent traffic in the last day: %s\n' "$unverified"
  printf '[smoke]          run CC_ROUTER_REAL_CLIENT=1 npx vitest run src/__tests__/client-conformance.real.test.ts with that version installed\n'
fi
