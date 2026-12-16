import type { DayCell, IncidentSummary, UsageSummary } from "../../../../src/proxy/usage-summary";
import { dayLabel, hourLabelLong, MONTHS, monthOf } from "./dates";
import { dur, num } from "./format";
import { isNum } from "./health";

export type { UsageSummary };

const WINDOW_KEYS = ["1d", "7d", "14d", "30d"] as const;
const INCIDENT_FIELDS = ["errors", "rateLimited", "throttleWaits", "throttleWaitMs", "throttleBypass"] as const;

function validTotals(t: unknown): boolean {
  if (!t || typeof t !== "object") return false;
  const x = t as Record<string, unknown>;
  return isNum(x.total) && isNum(x.input) && isNum(x.output) && isNum(x.cacheRead) && isNum(x.cacheCreation) && isNum(x.requests);
}

/** The reply is checked before any of it is drawn: a wrong shape (an error page, an older router) is "unexpected response", never half a page. */
export function validUsage(d: unknown): UsageSummary | null {
  if (!d || typeof d !== "object") return null;
  const u = d as Record<string, unknown>;
  if (typeof u.tz !== "string" || (u.since !== null && !isNum(u.since))) return null;
  const w = u.windows as Record<string, unknown> | undefined;
  if (!w || !WINDOW_KEYS.every(k => validTotals(w[k]))) return null;
  if (!Array.isArray(u.cells)) return null;
  for (const c of u.cells as Record<string, unknown>[]) {
    if (!c || typeof c !== "object") return null;
    if (c.pad === true) continue;
    if (typeof c.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(c.date) || !validTotals(c)) return null;
    if (c.level !== null && !(isNum(c.level) && Number.isInteger(c.level) && c.level >= 0 && c.level <= 4)) return null;
  }
  const m = u.models as Record<string, unknown> | undefined;
  if (!m || !Array.isArray(m.rows) || !isNum(m.windowDays)) return null;
  for (const r of m.rows as Record<string, unknown>[]) {
    if (!r || typeof r.model !== "string" || typeof r.provider !== "string" || !isNum(r.total) || !isNum(r.share)) return null;
  }
  const o = m.others as Record<string, unknown> | null | undefined;
  if (o !== null && !(o && isNum(o.count) && isNum(o.total) && isNum(o.share))) return null;
  const x = u.details as Record<string, unknown> | undefined;
  if (!x || typeof x !== "object" || !isNum(x.displayDays) || !isNum(x.activeDays) || !isNum(x.recordedDays)) return null;
  return d as UsageSummary;
}

/** Incidents came later than the token history: a missing or bad block hides only its own card. */
export function validIncidents(v: unknown): IncidentSummary | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  const counts = (t: unknown) => !!t && typeof t === "object" && INCIDENT_FIELDS.every(f => isNum((t as Record<string, unknown>)[f]));
  const w = s.windows as Record<string, unknown> | undefined;
  if (!w || !WINDOW_KEYS.every(k => counts(w[k]))) return null;
  if (!Array.isArray(s.hours) || s.hours.length > 200) return null;
  if (!s.hours.every(h => counts(h) && isNum((h as Record<string, unknown>).start))) return null;
  return v as IncidentSummary;
}

/** A share that would round to 0 % is "<1%", never "0%". */
export function pct(x: number): string {
  return x > 0 && x < 0.005 ? "<1%" : `${Math.round(x * 100)}%`;
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function providerName(model: string, provider: string): string {
  return provider === "openai" ? `${model} (OpenAI)` : provider === "ollama" ? `${model} (Ollama)` : provider === "opengateway" ? `${model} (OpenGateway)` : model;
}

function breakdown(t: { input: number; output: number; cacheRead: number; cacheCreation: number }): string {
  return `input ${num(t.input)} · output ${num(t.output)} · cache read ${num(t.cacheRead)} · cache write ${num(t.cacheCreation)}`;
}

export function usageLine(d: UsageSummary): string {
  if (d.since === null) return "nothing recorded yet";
  let since: string;
  try {
    since = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: d.tz }).format(d.since);
  } catch {
    since = new Date(d.since).toDateString();
  }
  return `recording since ${since}${d.tzFallback ? " · your time zone was not recognised, showing UTC" : ""}`;
}

export function historyFailure(reason: string, okAt: number, now: number): string {
  return `Token history is unavailable (${reason}).${okAt ? ` Showing data from ${dur(now - okAt)} ago.` : ""}`;
}

// ─── The grid of days ─────────────────────────────────────────────────────────

export type HeatLevel = "none" | "zero" | "1" | "2" | "3" | "4";

export interface DaySquare {
  kind: "day";
  date: string;
  level: HeatLevel;
  text: string;
  /** Column (week) and row (weekday, Sunday first), both from 1. */
  col: number;
  row: number;
}

export interface HeatmapView {
  squares: DaySquare[];
  weeks: number;
  months: { label: string; col: number }[];
  weekdays: { label: string; row: number }[];
  facts: { label: string; value: string; title?: string }[];
  summary: string;
}

export function dayText(c: DayCell): string {
  const label = dayLabel(c.date);
  if (c.level === null) return `${label} — no data: recording had not started`;
  if (c.total === 0) return `${label} — nothing recorded`;
  return `${label} — ${num(c.total)} tokens (${breakdown(c)}), ${plural(c.requests, "request")}`;
}

export function heatmapView(d: UsageSummary): HeatmapView {
  const squares: DaySquare[] = [];
  let shown = 0;
  d.cells.forEach((c, i) => {
    if ("pad" in c) return;
    shown += c.total;
    const level: HeatLevel = c.level === null ? "none" : c.level === 0 ? "zero" : (String(c.level) as HeatLevel);
    squares.push({ kind: "day", date: c.date, level, text: dayText(c), col: Math.floor(i / 7) + 1, row: (i % 7) + 1 });
  });
  const weeks = Math.ceil(d.cells.length / 7);
  // A month is named over the column where it first appears, unless that would sit on top of the previous name.
  const months: HeatmapView["months"] = [];
  let lastCol = -3;
  let lastMonth = -1;
  for (let col = 0; col < weeks; col++) {
    const first = d.cells.slice(col * 7, col * 7 + 7).find((c): c is DayCell => !("pad" in c));
    if (!first) continue;
    const mo = monthOf(first.date);
    if (mo !== lastMonth && col - lastCol >= 2) {
      months.push({ label: MONTHS[mo], col: col + 1 });
      lastCol = col;
      lastMonth = mo;
    }
  }
  const x = d.details;
  return {
    squares,
    weeks,
    months,
    weekdays: [{ label: "Mon", row: 2 }, { label: "Wed", row: 4 }, { label: "Fri", row: 6 }],
    facts: [
      { label: "Total shown", value: `${num(shown)} tokens` },
      x.busiest
        ? { label: "Busiest day", value: `${dayLabel(x.busiest.date)} · ${num(x.busiest.total)}` }
        : { label: "Busiest day", value: "no reading", title: "No tokens have been recorded on any displayed day." },
      { label: "Active days", value: x.recordedDays > 0 ? `${x.activeDays} of ${x.recordedDays} recorded` : "no reading", title: "Days with any usage, out of the days recording was running." },
    ],
    summary: `last ${x.displayDays} days, calendar days in ${d.tz}`,
  };
}

/** Arrow keys move a day or a week through the grid; Home and End jump to the ends. */
export function nextDay(index: number, key: string, count: number): number | null {
  const step = key === "ArrowLeft" ? -7 : key === "ArrowRight" ? 7 : key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (step === null) return null;
  return Math.max(0, Math.min(count - 1, index + step));
}

// ─── Models and details ───────────────────────────────────────────────────────

export interface ShareRow {
  name: string;
  /** Bar width: the share, but at least 2 % for anything used, so a used model is never an empty bar. */
  width: number;
  valueNow: number;
  value: string;
  title?: string;
}

function shareRow(name: string, share: number, value: string, title?: string): ShareRow {
  const w = Math.min(100, Math.round(share * 100));
  return { name, width: share > 0 && w < 2 ? 2 : w, valueNow: w, value, ...(title ? { title } : {}) };
}

export function modelsView(d: UsageSummary): { rows: ShareRow[]; empty: string | null; windowDays: number } {
  const m = d.models;
  const rows = m.rows.map(r => shareRow(providerName(r.model, r.provider), r.share, `${num(r.total)} · ${pct(r.share)}`, `${r.model} · ${plural(r.requests ?? 0, "request")}`));
  if (m.others) rows.push(shareRow(plural(m.others.count, "other model"), m.others.share, `${num(m.others.total)} · ${pct(m.others.share)}`));
  return { rows, empty: m.rows.length === 0 ? `No usage in the last ${m.windowDays} days.` : null, windowDays: m.windowDays };
}

export function detailsView(d: UsageSummary) {
  const x = d.details;
  const t = d.windows["30d"];
  return {
    windowDays: x.windowDays,
    facts: [
      { label: "Cache hit ratio", value: x.cacheHitRatio === null ? "no reading" : pct(x.cacheHitRatio),
        title: "Cache read ÷ (cache read + cache write + uncached input), Claude accounts only. No reading means there is nothing recorded to divide." },
      { label: "Avg tokens / request", value: x.avgTokensPerRequest === null ? "no reading" : num(x.avgTokensPerRequest),
        title: `All tokens divided by metered requests, over the last ${x.windowDays} days.` },
      { label: "Requests", value: num(t.requests), title: "Responses the router could read usage from." },
    ],
    mix: t.total <= 0 ? [] : ([["Cache read", t.cacheRead], ["Cache write", t.cacheCreation], ["Input (uncached)", t.input], ["Output", t.output]] as const)
      .map(([name, v]) => shareRow(name, v / t.total, `${num(v)} · ${pct(v / t.total)}`)),
    mixEmpty: t.total <= 0 ? `No usage in the last ${x.windowDays} days.` : null,
  };
}

// ─── Incidents ────────────────────────────────────────────────────────────────

export interface IncidentsView {
  facts: { label: string; value: string; title: string }[];
  hours: { height: number; hit: boolean; title: string }[];
  peak: number;
  label: string;
}

export function incidentsView(v: unknown, tz: string): IncidentsView | null {
  const inc = validIncidents(v);
  if (!inc) return null;
  const w = inc.windows;
  const three = (f: (typeof INCIDENT_FIELDS)[number], fmt: (n: number) => string = num) => ["1d", "7d", "30d"].map(k => fmt(w[k as "1d"][f])).join(" · ");
  const peak = inc.hours.reduce((m, h) => Math.max(m, h.rateLimited + h.errors), 0);
  return {
    facts: [
      { label: "Rate limited (429)", value: three("rateLimited"), title: "Upstream 429 answers, all accounts." },
      { label: "Upstream errors", value: three("errors"), title: "Upstream 5xx (overloaded included) and connections that failed before an answer." },
      { label: "Throttle waits", value: three("throttleWaits"), title: "Requests the admission throttle held back before sending." },
      { label: "Throttle wait time", value: three("throttleWaitMs", ms => (ms > 0 ? dur(ms) : "0")), title: "Total time those requests were held." },
      { label: "Throttle bypasses", value: three("throttleBypass"), title: "Short requests that skipped the throttle's wait." },
    ],
    hours: inc.hours.map(h => {
      const n = h.rateLimited + h.errors;
      return {
        height: peak > 0 && n > 0 ? Math.max(8, Math.round((n / peak) * 100)) : 2,
        hit: n > 0,
        title: `${hourLabelLong(h.start, tz)}: ${h.rateLimited} × 429, ${h.errors} errors, ${h.throttleWaits} throttle waits`,
      };
    }),
    peak,
    label: `429s and errors per hour over the last ${inc.hours.length} hours, peak ${peak}`,
  };
}
