import type { ContinuitySnapshot, ContinuityWindow } from "../../../../src/proxy/continuity-ledger";
import type { FailoverSnapshot } from "../../../../src/proxy/failover";
import type { SeatOutcomes } from "../../../../src/proxy/quota-history";
import type { CapacityEstimate, PoolSupply, WindowSupply } from "../../../../src/proxy/supply-model";
import { ago, dur, num } from "./format";
import { type HealthView, isNum } from "./health";
import { pct, plural } from "./history";

export interface KV {
  label: string;
  value: string;
  note?: string;
  tip?: string;
}

export interface FailoverCard { summary: string; rows: KV[] }
export interface ContinuityCard { summary: string; rows: KV[] }
export interface SupplyRow { id: string; fiveHour: string; sevenDay: string; left: string; runsOut: string }
export interface SupplyCard { summary: string; kpis: KV[]; rows: SupplyRow[] }
export interface OutcomeRow { id: string; resets: string; unused: string; stranded: string; loud: boolean }
export interface OutcomesCard { summary: string; rows: OutcomeRow[] }
export interface OpsPart { text: string; attention: boolean }

export interface DiagnosticsView {
  failover: FailoverCard | null;
  continuity: ContinuityCard | null;
  supply: SupplyCard | null;
  outcomes: OutcomesCard | null;
  line: OpsPart[];
}

type Outcomes = SeatOutcomes & { days: number };
type Win = Pick<ContinuityWindow, "total" | "byCause">;
type Continuity = Pick<ContinuitySnapshot, "lastHour" | "lastDay"> & {
  handoffs: { lastDay: number; droppedLastDay: number; last?: { at?: number; finished?: number; dropped?: number; unsaved?: number } | null };
  workerCrashes?: number | null;
  clients?: { versions?: unknown; unverified?: unknown };
};
type Cap = Pick<CapacityEstimate, "status" | "samples" | "tokensPerPercent"> & Partial<Pick<CapacityEstimate, "minSamples" | "moved" | "minMoved" | "errorBand">>;
type SupWin = Pick<WindowSupply, "remaining" | "exhaustsAt" | "exhaustsBeforeReset"> & { capacity: Cap };
type Supply = Pick<PoolSupply, "demand" | "budget"> & { accounts: { id: string; fiveHour: SupWin; sevenDay: SupWin }[] };

const FO_OUTCOMES: [keyof FailoverSnapshot["byOutcome"], string, string][] = [
  ["recovered", "Recovered on another account", "Another account answered."],
  ["ollama", "Answered by a fallback", "Every account refused; the OpenGateway or Ollama fallback answered."],
  ["exhausted", "Refusal passed on", "Every account refused and Ollama did not answer: the last refusal went to the client."],
  ["refused", "Refused after a retry", "Another account answered with a status that is not retried (a 4xx)."],
  ["clientGone", "Client hung up", "The client left before an answer."],
];
const FO_REASONS: (keyof FailoverSnapshot["byReason"])[] = ["401", "429", "529", "500", "502", "503", "504", "connection", "timeout", "token-refresh"];
const CT_CAUSES: [keyof ContinuityWindow["byCause"], string][] = [
  ["http-401", "401 answered"], ["http-429", "429 answered"], ["http-5xx", "5xx answered"],
  ["stream-stalled", "stream stalled"], ["stream-broken", "stream broke"], ["stream-truncated", "stream cut short"],
];

const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object";
const numOrNull = (x: unknown) => x === null || isNum(x);

export function validFailover(f: unknown): f is FailoverSnapshot {
  if (!obj(f) || typeof f.enabled !== "boolean" || !isNum(f.requests) || !isNum(f.retries)) return false;
  if (!obj(f.byOutcome) || !obj(f.byReason) || !numOrNull(f.lastAt)) return false;
  const byOutcome = f.byOutcome, byReason = f.byReason;
  return FO_OUTCOMES.every(([k]) => isNum(byOutcome[k])) && FO_REASONS.every(r => isNum(byReason[r]));
}

function validWindow(w: unknown): w is Win {
  if (!obj(w) || !isNum(w.total) || !obj(w.byCause)) return false;
  const by = w.byCause;
  return CT_CAUSES.every(([c]) => isNum(by[c]));
}

export function validContinuity(c: unknown): c is Continuity {
  return obj(c) && validWindow(c.lastHour) && validWindow(c.lastDay)
    && obj(c.handoffs) && isNum(c.handoffs.lastDay) && isNum(c.handoffs.droppedLastDay);
}

function validCap(c: unknown): c is Cap {
  return obj(c) && (c.status === "ok" || c.status === "unknown") && isNum(c.samples) && numOrNull(c.tokensPerPercent);
}

function validWin(w: unknown): w is SupWin {
  return obj(w) && validCap(w.capacity) && numOrNull(w.remaining) && numOrNull(w.exhaustsAt) && typeof w.exhaustsBeforeReset === "boolean";
}

export function validSupply(x: unknown): x is Supply {
  if (!obj(x) || !Array.isArray(x.accounts) || x.accounts.length > 200) return false;
  const d = x.demand, b = x.budget;
  if (!obj(d) || !isNum(d.profileHours) || !numOrNull(d.next24h)) return false;
  if (!obj(b) || !numOrNull(b.today) || !isNum(b.known) || !isNum(b.unknown)) return false;
  return x.accounts.every(a => obj(a) && typeof a.id === "string" && validWin(a.fiveHour) && validWin(a.sevenDay));
}

export function validOutcomes(o: unknown): o is Outcomes {
  return obj(o) && isNum(o.days) && isNum(o.resets) && isNum(o.strandedMinutes) && numOrNull(o.unusedAtReset);
}

export function big(n: number | null): string {
  if (!isNum(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return String(Math.round(n));
}

export function minutesText(m: number): string {
  if (m < 1) return "none";
  if (m < 60) return `${Math.round(m)} min`;
  const h = m / 60;
  return `${h < 10 ? h.toFixed(1) : Math.round(h)} h`;
}

function failoverCard(f: FailoverSnapshot, now: number): FailoverCard {
  const summary = !f.enabled ? "off (routing.failover.enabled is false)"
    : f.requests === 0 ? "no request needed it yet"
    : `${plural(f.requests, "request")} · ${f.retries} ${f.retries === 1 ? "retry" : "retries"} · last ${ago(f.lastAt ?? 0, now)}`;
  const reasons = FO_REASONS.filter(r => f.byReason[r] > 0).map(r => `${/^\d+$/.test(r) ? `HTTP ${r}` : r} ×${num(f.byReason[r])}`);
  const rows: KV[] = FO_OUTCOMES.map(([k, label, tip]) => ({ label, value: num(f.byOutcome[k]), tip }));
  rows.push({ label: "Refused by", value: reasons.length ? reasons.join(" · ") : "—", tip: "What made the router move a request on, per step." });
  return { summary, rows };
}

function causes(w: Win): string {
  const parts = CT_CAUSES.filter(([c]) => w.byCause[c] > 0).map(([c, label]) => `${label} ×${num(w.byCause[c])}`);
  return parts.length ? parts.join(" · ") : "none";
}

interface ClientVersion { version: string; verified?: boolean; requestsLastDay: number }

function clientsOf(c: Continuity): { versions: ClientVersion[]; unverified: unknown[] } | null {
  const cl = c.clients;
  if (!cl || !Array.isArray(cl.versions) || !Array.isArray(cl.unverified)) return null;
  const versions = cl.versions.filter((v): v is ClientVersion => obj(v) && typeof v.version === "string" && isNum(v.requestsLastDay));
  return { versions, unverified: cl.unverified };
}

function continuityCard(c: Continuity, now: number): ContinuityCard {
  const summary = c.lastDay.total === 0 && c.handoffs.droppedLastDay === 0
    ? "no client saw a failure in the last day"
    : `${plural(c.lastDay.total, "failure")} seen by clients in the last day`;
  const last = c.handoffs.last;
  const rows: KV[] = [
    { label: "Last hour", value: c.lastHour.total ? `${num(c.lastHour.total)} — ${causes(c.lastHour)}` : "0" },
    { label: "Last day", value: c.lastDay.total ? `${num(c.lastDay.total)} — ${causes(c.lastDay)}` : "0" },
    { label: "Handoffs, last day", value: num(c.handoffs.lastDay),
      note: c.handoffs.droppedLastDay > 0 ? `${num(c.handoffs.droppedLastDay)} stream(s) ended at the drain limit` : "nothing dropped" },
    { label: "Last handoff", value: last && isNum(last.at) ? ago(last.at, now) : "—",
      note: last ? `${num(last.finished)} finished · ${num(last.dropped)} dropped · ${num(last.unsaved)} unsaved` : "no reload yet" },
  ];
  if (isNum(c.workerCrashes)) {
    rows.push({ label: "Worker crashes", value: num(c.workerCrashes), tip: "Replaced by the supervisor; new connections were refused for about a second." });
  }
  const cl = clientsOf(c);
  if (cl) {
    const seen = cl.versions.map(v => `${v.version}${v.verified ? "" : " (unverified)"} ×${num(v.requestsLastDay)}`);
    rows.push({
      label: cl.unverified.length ? "Claude Code: unverified" : "Claude Code versions",
      value: seen.length ? seen.join(" · ") : "none in the last day",
      tip: cl.unverified.length
        ? "These versions sent traffic but have not been through the real-client conformance suite; see README, Verify a new Claude Code version."
        : "Every version that sent traffic in the last day passed the real-client conformance suite.",
    });
  }
  return { summary, rows };
}

export function capText(c: Cap): string {
  if (c.status === "ok") return big(c.tokensPerPercent) + (isNum(c.errorBand) ? ` ±${Math.round(c.errorBand * 100)}%` : "");
  const need = isNum(c.minSamples) ? c.minSamples : null;
  if (need !== null && c.samples < need) return `unknown (${c.samples} of ${need} pairs)`;
  if (isNum(c.moved) && isNum(c.minMoved)) return `unknown (moved ${Math.round(c.moved * 100)}% of ${Math.round(c.minMoved * 100)}%)`;
  return `unknown (${c.samples} pairs)`;
}

function runsOut(a: Supply["accounts"][number], now: number): string {
  const parts = ([["5h", a.fiveHour], ["7d", a.sevenDay]] as const)
    .filter(([, w]) => w.exhaustsAt !== null && w.exhaustsBeforeReset)
    .map(([k, w]) => `${k} in ${dur((w.exhaustsAt as number) - now)}`);
  return parts.length ? parts.join(" · ") : "lasts to reset";
}

function supplyCard(x: Supply, now: number): SupplyCard {
  return {
    summary: `${x.budget.known} of ${x.budget.known + x.budget.unknown} accounts with a known 7-day capacity`,
    kpis: [
      { label: "Today's pool budget", value: x.budget.today === null ? "unknown" : big(x.budget.today),
        tip: "What the pool can spend today and keep each known account on pace: its remaining 7-day supply over the days left to its reset." },
      { label: "Forecast, next 24 hours", value: x.demand.next24h === null ? "no history" : big(x.demand.next24h),
        tip: `Expected pool demand from the last ${Math.round(x.demand.profileHours / 24)} days of hourly history.` },
    ],
    rows: x.accounts.map(a => ({
      id: a.id,
      fiveHour: capText(a.fiveHour.capacity),
      sevenDay: capText(a.sevenDay.capacity),
      left: a.sevenDay.remaining === null ? "—" : big(a.sevenDay.remaining),
      runsOut: runsOut(a, now),
    })),
  };
}

function outcomeSeats(h: HealthView): { id: string; outcomes: Outcomes }[] {
  const b = h.balance;
  if (!b || b.rules !== "balance" || !Array.isArray(b.seats)) return [];
  return b.seats.filter((x): x is { id: string; outcomes: Outcomes } =>
    obj(x) && typeof x.id === "string" && validOutcomes(x.outcomes));
}

function outcomesCard(seats: { id: string; outcomes: Outcomes }[]): OutcomesCard {
  const days = seats[0].outcomes.days;
  let stranded = 0, withResets = 0, unusedSum = 0;
  for (const { outcomes: o } of seats) {
    stranded += o.strandedMinutes;
    if (o.unusedAtReset !== null) { withResets++; unusedSum += o.unusedAtReset; }
  }
  return {
    summary: `${withResets ? `unused at reset ${pct(unusedSum / withResets)} on average` : "no weekly reset seen yet"}`
      + ` · ${stranded >= 1 ? `${minutesText(stranded)} stranded` : "nothing stranded"} in ${plural(days, "day")}`,
    rows: seats.map(({ id, outcomes: o }) => ({
      id,
      resets: num(o.resets),
      unused: o.unusedAtReset === null ? "—" : pct(o.unusedAtReset),
      stranded: minutesText(o.strandedMinutes),
      loud: o.strandedMinutes >= 60,
    })),
  };
}

export function diagnosticsView(h: HealthView, now: number): DiagnosticsView {
  const f = validFailover(h.failover) ? h.failover : null;
  const c = validContinuity(h.continuity) ? h.continuity : null;
  const x = validSupply(h.supply) ? h.supply : null;
  const seats = outcomeSeats(h);
  const line: OpsPart[] = [];
  if (c) {
    line.push(c.lastDay.total > 0
      ? { text: `${plural(c.lastDay.total, "client-visible failure")} in the last day`, attention: true }
      : { text: "no client-visible failure in the last day", attention: false });
    if (c.handoffs.droppedLastDay > 0) line.push({ text: `${plural(c.handoffs.droppedLastDay, "stream")} dropped at a handoff`, attention: true });
    const unverified = clientsOf(c)?.unverified.length ?? 0;
    if (unverified > 0) line.push({ text: plural(unverified, "unverified Claude Code version"), attention: true });
  }
  if (f) line.push({ text: !f.enabled ? "failover off" : f.requests === 0 ? "no failover yet" : plural(f.requests, "failover"), attention: false });
  if (x) {
    const short = x.accounts.filter(a => a.sevenDay.exhaustsAt !== null && a.sevenDay.exhaustsBeforeReset).length;
    line.push({ text: x.budget.today === null ? "pool budget unknown" : `pool budget today ${big(x.budget.today)}`, attention: false });
    if (short > 0) line.push({ text: `${plural(short, "account")} out before the 7-day reset`, attention: false });
  }
  if (seats.length) {
    const stranded = seats.reduce((s, x) => s + x.outcomes.strandedMinutes, 0);
    if (stranded >= 60) line.push({ text: `${minutesText(stranded)} stranded at the cap this week`, attention: true });
  }
  return {
    failover: f ? failoverCard(f, now) : null,
    continuity: c ? continuityCard(c, now) : null,
    supply: x ? supplyCard(x, now) : null,
    outcomes: seats.length ? outcomesCard(seats) : null,
    line,
  };
}
