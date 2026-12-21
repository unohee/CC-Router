import type { PoolSeverity } from "../../../../src/proxy/severity";
import { ago, dur, num, rate, secs, usd } from "./format";
import {
  balanceSeatOf,
  isNum,
  type AccountView,
  type BalanceSeatView,
  type HealthView,
  type OllamaView,
  type OpenGatewayView,
  type OpenRouterView,
  type PerfView,
} from "./health";
import { errMark } from "./lasthour";
import { GLYPH_OF, TONE_OF, type Mark, type Tone } from "./verdict";
import { fillTone, windowView, type WindowView } from "./windows";

export interface Note {
  text: string;
  title?: string;
  tone?: Tone;
}

export type LastHourView =
  | { kind: "none"; text: "no reading" | "no requests" }
  | { kind: "stats"; requests: string; errors: string; mark: Mark | null; title: string };

export type PlacementView =
  | { kind: "none"; text: string }
  | { kind: "seat"; head: string; headTitle: string; sub: string; subTitle: string };

export interface SeatRow {
  kind: "seat";
  key: string;
  id: string;
  provider: string;
  status: Mark;
  fiveHour: WindowView;
  sevenDay: WindowView;
  placement: PlacementView;
  requests: string;
  errors: string;
  lastHour: LastHourView;
  lastUsed: string;
  token: string;
}

export interface CreditMeter {
  pct: number;
  fillPct: number;
  fill: Tone | "normal";
}

export interface FallbackRow {
  kind: "fallback";
  key: "opengateway" | "ollama" | "openrouter";
  id: string;
  provider: string;
  status: Mark;
  creditLabel: string;
  headline: string | null;
  meter: CreditMeter | null;
  meterText: string;
  notes: Note[];
  requests: string;
  errors: string;
  lastHour: LastHourView;
  lastUsed: string;
  auth: string;
}

export type AccountRow = SeatRow | FallbackRow;

export interface AccountsView {
  rows: AccountRow[];
  summary: string;
}

interface Ctx {
  sev: PoolSeverity | null;
  perf: PerfView | null;
  now: number;
  allowOverageCredits: boolean;
}

const STATE_TEXT: Record<string, string> = {
  off: "disabled", expired: "token expired", relogin: "needs re-login", limited: "rate limited", unhealthy: "unhealthy", hot: "hot", ok: "ok",
};

function overageSpent(a: AccountView): boolean {
  const rl = a.rateLimits;
  if (!rl) return false;
  return (isNum(rl.sevenDayUtil) && rl.sevenDayUtil >= 1)
    || (rl.fiveHourReported !== false && isNum(rl.fiveHourUtil) && rl.fiveHourUtil >= 1);
}

export function accountStatus(a: AccountView, ctx: Ctx): Mark {
  if (overageSpent(a) && !ctx.allowOverageCredits) {
    return { tone: "watch", glyph: "▲", text: "plan quota spent — extra usage held" };
  }
  const s = ctx.sev?.accounts.find(x => x.id === a.id);
  if (!s) return { tone: "muted", glyph: "?", text: "no verdict" };
  let text = STATE_TEXT[s.state] ?? s.state;
  if (s.state === "cooling") text = `${s.scope ? `${s.scope} ` : ""}cooling${isNum(s.until) ? ` ${dur(s.until - ctx.now)}` : ""}`;
  else if (s.state === "near") text = (s.util ?? 0) >= 1 ? "at limit" : "near limit";
  return { tone: TONE_OF[s.rung], glyph: GLYPH_OF[s.rung], text };
}

export function lastHourView(perf: PerfView | null, id: string): LastHourView {
  if (!perf) return { kind: "none", text: "no reading" };
  const x = Object.prototype.hasOwnProperty.call(perf.accounts, id) ? perf.accounts[id] : null;
  if (!x || x.requests === 0) return { kind: "none", text: "no requests" };
  return {
    kind: "stats",
    requests: `${num(x.requests)} req · ${x.p50Ms === null ? "p50 –" : `p50 ${secs(x.p50Ms)}`}`,
    errors: `${rate(x.errorRate || 0)} errors${x.rateLimited > 0 ? ` · ${num(x.rateLimited)}× 429` : ""}`,
    mark: errMark(x),
    title: `${num(x.errors)} errors (${num(x.rateLimited)} of them 429) in ${num(x.requests)} requests over the last hour${x.p95Ms === null ? "" : `; finish p95 ${secs(x.p95Ms)}`}`,
  };
}

const TIERS: Record<string, string> = {
  "on-pace": "on pace on both windows",
  "week-ok": "ahead on the 5-hour window only",
  behind: "behind pace on the week (spending it faster than it elapses)",
  "over-cap": "at or past the soft cap",
};

function big(n: number): string {
  return num(Math.round(n));
}

export function placementView(h: HealthView, seat: BalanceSeatView | null): PlacementView {
  if (!seat) return { kind: "none", text: h.balance?.rules === "legacy" ? "legacy rules" : "—" };
  const tier = typeof seat.tier === "string" && TIERS[seat.tier] ? ` · ${seat.tier}` : "";
  const head = (seat.placeable ? `#${seat.rank}` : seat.overCap ? "over cap" : seat.usable ? `waits (#${seat.rank})` : "unavailable") + tier;
  const headTitle = (seat.placeable ? "Where a new session would be placed now; 1 is first."
    : seat.overCap ? "At or past the soft cap: takes a new session only when every seat is."
    : seat.usable ? "Usable, but ahead of pace while other seats are on pace: new sessions go there first."
    : "Cannot take a request now.")
    + (tier ? ` Tier: ${TIERS[seat.tier as string]}.` : "")
    + (isNum(seat.score) ? ` Score ${seat.score.toExponential(2)}: what the rank orders by.` : "");
  const sz = seat.size;
  const size = sz.source === "measured" ? `size ${sz.relative.toFixed(2)}x${isNum(sz.errorBand) ? ` ±${Math.round(sz.errorBand * 100)}%` : ""}`
    : sz.source === "weight" ? `weight ${sz.relative.toFixed(2)}x` : "size unknown";
  const deficit = seat.paceDeficitPerHour === null ? "" : ` · ${seat.paceDeficitPerHour > 0 ? "short " : "spare "}${big(Math.abs(seat.paceDeficitPerHour))}/h`;
  const span = isNum(sz.spanHours) && sz.spanHours > 0 ? ` over ${sz.spanHours >= 48 ? `${Math.round(sz.spanHours / 24)} days` : `${Math.round(sz.spanHours)} hours`}` : "";
  const subTitle = (sz.source === "measured"
    ? `Weekly quota against the median seat, measured from ${sz.samples} pairs of hourly readings${span}${isNum(sz.errorBand) ? `, within ±${Math.round(sz.errorBand * 100)}% (the headers round utilization to 0.01).` : "."}`
    : sz.source === "weight" ? "routing.balance.capacityWeight; the quota history cannot measure this seat yet."
    : "Taken as a typical seat until the quota history can measure it.")
    + (seat.paceDeficitPerHour === null ? "" : " Pace deficit: cost-weighted tokens per hour an even spend to the reset falls short of the pace line. Short: it must spend that much less than the line to last; spare: that much is lost at the reset unless something spends it.");
  return { kind: "seat", head, headTitle, sub: size + deficit, subTitle };
}

function seatRow(h: HealthView, a: AccountView, ctx: Ctx): SeatRow {
  const plan = (a.rateLimits?.plan ?? "").trim();
  const provider = a.provider === "openai_subscription" ? "Codex" : "Claude";
  const seat = balanceSeatOf(h, a.id);
  const wctx = { sev: ctx.sev, seat, now: ctx.now };
  return {
    kind: "seat",
    key: `seat:${a.id}`,
    id: a.id,
    provider: plan ? `${provider} · ${plan}` : provider,
    status: accountStatus(a, ctx),
    fiveHour: windowView(a, "fiveHour", wctx),
    sevenDay: windowView(a, "sevenDay", wctx),
    placement: placementView(h, seat),
    requests: num(a.requestCount),
    errors: num(a.errorCount),
    lastHour: lastHourView(ctx.perf, a.id),
    lastUsed: ago(a.lastUsedMs, ctx.now),
    token: (a.expiresInMs ?? 0) > 0 ? `expires in ${dur(a.expiresInMs as number)}` : "expired",
  };
}

function fallbackState(exhausted: boolean, f: { serving?: boolean; ready?: boolean; inactiveReason?: string | null }): Mark {
  const text = exhausted ? "credits exhausted" : f.serving ? "serving" : f.ready ? "ready" : f.inactiveReason === "no-api-key" ? "needs API key" : "inactive";
  if (exhausted) return { tone: "problem", glyph: "■", text };
  return f.ready ? { tone: "ok", glyph: "✓", text } : { tone: "watch", glyph: "▲", text };
}

function openRouterRow(f: OpenRouterView, ctx: Ctx): FallbackRow {
  const c = f.credits;
  const known = !!c && c.status === "known" && isNum(c.availableUsd);
  // The router closes the lane at its reserve and reports credits-exhausted;
  // the figure is shown either way so the reason is visible.
  const empty = f.inactiveReason === "credits-exhausted";
  const notes: Note[] = [];
  if (f.providers && f.providers.length > 0) notes.push({ text: `providers: ${f.providers.join(" → ")}` });
  if (f.lastProvider) notes.push({ text: `last served by ${f.lastProvider}` });
  if (isNum(f.pinnedSessions) && f.pinnedSessions > 0) {
    notes.push({ text: `${f.pinnedSessions} session${f.pinnedSessions === 1 ? "" : "s"} pinned` });
  }
  notes.push({ text: "Sonnet and Haiku only" });
  if (known) {
    if (isNum(c!.accountRemainingUsd) && isNum(c!.keyRemainingUsd) && c!.keyRemainingUsd < c!.accountRemainingUsd) {
      notes.push({ text: `key limit ${usd(c!.keyRemainingUsd)} (account ${usd(c!.accountRemainingUsd)})` });
    }
    if (c!.checkedAt) notes.push({ text: `checked ${ago(c!.checkedAt, ctx.now)}` });
  } else if (c) {
    notes.push({ text: "balance unavailable" });
    if (c.reason) notes.push({ text: c.reason });
  }
  const pinned = f.lastProvider ? `pinned to ${f.lastProvider}` : "no provider pinned yet";
  return {
    kind: "fallback",
    key: "openrouter",
    id: "OpenRouter",
    provider: f.model || "fallback",
    status: fallbackState(empty, f),
    creditLabel: "Low-cost lane",
    headline: known ? `${usd(c!.availableUsd as number)} remaining` : null,
    meter: null,
    meterText: known ? `${usd(c!.availableUsd as number)} remaining · ${pinned}` : pinned,
    notes,
    requests: num(f.requests),
    errors: num(f.errors),
    lastHour: lastHourView(ctx.perf, "openrouter"),
    lastUsed: ago(f.lastServedAt, ctx.now),
    auth: f.keyPresent ? "API key set" : "API key missing",
  };
}

function openGatewayRow(f: OpenGatewayView, ctx: Ctx): FallbackRow {
  const c = f.credits;
  const known = !!c && c.status === "known" && isNum(c.balanceUsd);
  const empty = known && (c!.balanceUsd as number) <= 0;
  const notes: Note[] = [];
  if (known) {
    if (f.tierMap?.frontier) notes.push({ text: `Fable-class → ${f.tierMap.frontier}` });
    if (c!.checkedAt) notes.push({ text: `checked ${ago(c!.checkedAt, ctx.now)}` });
  } else {
    notes.push({ text: "balance unavailable" });
    if (c?.reason) notes.push({ text: c.reason });
  }
  return {
    kind: "fallback",
    key: "opengateway",
    id: "OpenGateway",
    provider: f.model || "fallback",
    status: fallbackState(empty, f),
    creditLabel: "Prepaid credits",
    headline: known ? `${usd(c!.balanceUsd as number)} remaining` : null,
    meter: null,
    meterText: known ? `${usd(c!.balanceUsd as number)} remaining` : "balance unavailable",
    notes,
    requests: num(f.requests),
    errors: num(f.errors),
    lastHour: lastHourView(ctx.perf, "opengateway"),
    lastUsed: ago(f.lastServedAt, ctx.now),
    auth: f.keyPresent ? "API key set" : "API key missing",
  };
}

function ollamaRow(f: OllamaView, ctx: Ctx): FallbackRow {
  const q = f.quota;
  const b = q?.balance;
  const reset = !!q && isNum(q.resetsAt) && q.resetsAt <= ctx.now;
  const known = !!q && q.status === "known" && !!b && isNum(b.includedUsd) && isNum(b.allowanceUsd) && isNum(b.purchasedUsd) && !reset;
  const inc = known ? (b!.includedUsd as number) : 0;
  const allowance = known ? (b!.allowanceUsd as number) : 0;
  const purchased = known ? (b!.purchasedUsd as number) : 0;
  const exhausted = known && Math.max(0, inc) + Math.max(0, purchased) <= 0;
  const notes: Note[] = [];
  let meter: CreditMeter | null = null;
  let meterText: string;
  let headline: string | null = null;
  if (known) {
    headline = `${usd(inc)} / ${usd(allowance)} remaining`;
    if (allowance > 0) {
      const util = (allowance - inc) / allowance;
      const pct = Math.round(util * 100);
      meter = { pct, fillPct: Math.max(0, Math.min(100, pct)), fill: fillTone(util, ctx.sev) };
      meterText = `${pct}% of monthly credits used`;
      notes.push({ text: `monthly credits · ${pct}% used` });
    } else {
      meterText = "No monthly allowance reported";
    }
    notes.push({ text: `prepaid remaining ${usd(purchased)}` });
    notes.push({ text: q!.resetsAt && q!.resetsAt > 0 ? `renews in ${dur(q!.resetsAt - ctx.now)}` : "renewal time unknown" });
  } else {
    meterText = reset ? "quota reset; refresh pending" : "quota unavailable";
    notes.push({ text: meterText });
    if (q?.reason) notes.push({ text: q.reason });
  }
  const bb = f.budget;
  if (bb && bb.budgetUsd !== null) {
    notes.push({ text: `today ${usd(bb.spentUsd)} / ${usd(bb.budgetUsd)}${bb.allow ? "" : " — daily cap reached, Ollama stopped"}`, ...(bb.allow ? {} : { tone: "problem" as const }) });
  } else if (bb && !bb.allow) {
    notes.push({ text: "daily cap: balance unknown — Ollama stopped", tone: "problem" });
  }
  if (q?.checkedAt) notes.push({ text: `checked ${ago(q.checkedAt, ctx.now)}` });
  if (q?.source) notes.push({ text: "Ollama balance API", title: q.source });
  return {
    kind: "fallback",
    key: "ollama",
    id: "Ollama Cloud",
    provider: f.model || "fallback",
    status: fallbackState(exhausted, f),
    creditLabel: "Monthly credits",
    headline,
    meter,
    meterText,
    notes,
    requests: num(f.requests),
    errors: num(f.errors),
    lastHour: lastHourView(ctx.perf, "ollama"),
    lastUsed: ago(f.lastServedAt, ctx.now),
    auth: f.keyRequired ? (f.keyPresent ? "API key set" : "API key missing") : "local endpoint",
  };
}

export function accountsView(h: HealthView, sev: PoolSeverity | null, perf: PerfView | null, now: number): AccountsView {
  const ctx: Ctx = { sev, perf, now, allowOverageCredits: h.allowOverageCredits !== false };
  const accounts = Array.isArray(h.accounts) ? h.accounts : [];
  const rows: AccountRow[] = accounts.map(a => seatRow(h, a, ctx));
  if (h.opengatewayFallback) rows.push(openGatewayRow(h.opengatewayFallback, ctx));
  if (h.openrouterFallback) rows.push(openRouterRow(h.openrouterFallback, ctx));
  const ollamaOn = !!h.ollamaFallback && h.ollamaFallback.enabled === true;
  if (ollamaOn) rows.push(ollamaRow(h.ollamaFallback as OllamaView, ctx));
  const okCount = rows.filter(r => r.kind === "seat" && r.status.tone === "ok").length;
  return { rows, summary: `${okCount} of ${accounts.length}${ollamaOn ? " subscription accounts ok" : " ok"}` };
}
