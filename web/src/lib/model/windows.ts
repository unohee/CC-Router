import { windowReading, type PoolSeverity, type WindowKey } from "../../../../src/proxy/severity";
import { dur } from "./format";
import type { AccountView, BalanceSeatView } from "./health";
import { isNum } from "./health";
import type { Mark, Tone } from "./verdict";

export type { WindowKey };

export interface NoReading {
  kind: "none";
  label: string;
  note: string;
  why: string;
  capPct: number | null;
}

export interface Reading {
  kind: "reading";
  label: string;
  /** As reported, which can pass 100. */
  pct: number;
  /** Bounded to the track. */
  fillPct: number;
  fill: Tone | "normal";
  mark: Mark | null;
  notes: { text: string; title?: string }[];
  capPct: number | null;
  ariaText: string;
}

export type WindowView = NoReading | Reading;

const WHY: Record<string, string> = {
  "not measured yet": "This account has not served a request since the router started, and usage is read from response headers.",
  "not reported": "The last response from upstream carried no 5-hour header for this account: its plan may have no 5-hour window. This says what was reported, not what the plan is.",
  "no 7d window reported": "Upstream has not named a 7-day window in this account's recent responses, so its plan may have no weekly limit. This says what was reported, not what the plan is.",
  "no reading": "No usage is available for this window: upstream did not report one, or it reset and a new window has not opened yet.",
  "reset since last reading": "The window reset after the last response, so usage is unknown until the next request.",
};

export const WINDOW_LABEL: Record<WindowKey, string> = { fiveHour: "5-hour", sevenDay: "7-day" };

/** The meter colour by the cut-offs the router sent; without them, no colour of its own. */
export function fillTone(util: number, sev: PoolSeverity | null): Tone | "normal" {
  const t = sev?.thresholds;
  if (!t) return "normal";
  return util >= t.problem ? "problem" : util >= t.watch ? "watch" : "normal";
}

export function heatMark(util: number, sev: PoolSeverity | null): Mark | null {
  const t = sev?.thresholds;
  if (!t || util < t.watch) return null;
  if (util >= 1) return { tone: "problem", glyph: "■", text: "at limit" };
  if (util >= t.problem) return { tone: "problem", glyph: "■", text: "near limit" };
  return { tone: "watch", glyph: "▲", text: "hot" };
}

export function windowView(
  a: AccountView,
  key: WindowKey,
  ctx: { sev: PoolSeverity | null; seat: BalanceSeatView | null; now: number },
): WindowView {
  const label = WINDOW_LABEL[key];
  const capRaw = key === "fiveHour" ? a.sessionLimitPercent : a.weeklyLimitPercent;
  const capPct = isNum(capRaw) && capRaw > 0 && capRaw < 100 ? capRaw : null;
  const r = windowReading(a.rateLimits, key, ctx.now);
  if (!r.ok) {
    const note = key === "sevenDay" && r.note === "no reading" && a.weeklyWindow === "not-reported" ? "no 7d window reported" : r.note;
    return { kind: "none", label, note, why: WHY[note] ?? "", capPct };
  }
  const pct = Math.round(r.util * 100);
  const notes: Reading["notes"] = [];
  notes.push({ text: r.reset > 0 ? `resets in ${dur(r.reset * 1000 - ctx.now)}` : "reset time unknown" });
  const s = ctx.sev?.accounts.find(x => x.id === a.id);
  if (s?.age && s.window === (key === "fiveHour" ? "5h" : "7d")) notes.push({ text: `read ${dur(s.age)} ago` });
  const ratio = ctx.seat ? (key === "sevenDay" ? ctx.seat.weekRatio : ctx.seat.fiveHourRatio) : null;
  if (ctx.seat && isNum(ratio)) {
    notes.push({
      text: `pace ${ratio.toFixed(2)}${ratio < 1 ? " (ahead)" : ""}`,
      title: "Share of the quota left over share of the window left, as placement ranks it; 1 is an even spend, below 1 spends faster than the window allows.",
    });
  } else if (!ctx.seat) {
    const wp = key === "sevenDay" ? a.weeklyPace : a.fiveHourPace;
    if (wp && wp.ahead > -1) {
      const off = Math.round(wp.ahead * 100);
      notes.push({
        text: off > 0 ? `ahead of pace +${off}%` : "on pace",
        title: `Even spend over the window, plus slack, allows ${Math.round(wp.target * 100)}% by now.`,
      });
    }
  }
  if (capPct !== null) notes.push({ text: `cap ${capPct}%` });
  return {
    kind: "reading",
    label,
    pct,
    fillPct: Math.max(0, Math.min(100, pct)),
    fill: fillTone(r.util, ctx.sev),
    mark: heatMark(r.util, ctx.sev),
    notes,
    capPct,
    ariaText: `${pct}% used${r.reset > 0 ? `, resets in ${dur(r.reset * 1000 - ctx.now)}` : ""}`,
  };
}
