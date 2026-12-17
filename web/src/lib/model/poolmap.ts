import type { AccountRow, AccountsView } from "./accounts";
import type { PerfView } from "./health";
import type { Tone } from "./verdict";
import type { WindowView } from "./windows";

/** A quota window as the station draws it: a share of the circle, or the missing-observation mark. */
export type Gauge = { kind: "reading"; pct: number; sweep: number; tone: Tone | "normal" } | { kind: "none"; text: string };

export interface Station {
  id: string;
  x: number;
  y: number;
  sevenDay: Gauge;
  fiveHour: Gauge;
  /** Last-hour requests; null when the router sent no last-hour reading. */
  requests: number | null;
  barbs: number;
  ring: "problem" | "watch" | null;
  tone: Tone;
  state: string;
  flow: Flow;
  label: string;
}

export interface Fallback {
  id: string;
  x: number;
  y: number;
  requests: number | null;
  flow: Flow;
  state: string;
  tone: Tone;
}

export interface Flow {
  d: string;
  width: number;
  hairline: boolean;
  unknown: boolean;
}

export interface PoolMapView {
  width: number;
  height: number;
  router: { x: number; y: number; r: number };
  stations: Station[];
  fallbacks: Fallback[];
  /** Requests one barb stands for; null when no seat has a last-hour reading. */
  barbStep: number | null;
  summary: string;
}

export const STATION_R = 15;
export const ARC_R = 21;
export const RING_R = 26;
const ROW = 70;
const TOP = 44;
const WIDTH = 640;
const ROUTER_X = 64;
const STATION_X = 360;
const MAX_BARBS = 5;
const MAX_FLOW = 6;

function gauge(w: WindowView): Gauge {
  if (w.kind === "none") return { kind: "none", text: w.note };
  const pct = w.pct;
  return { kind: "reading", pct, sweep: Math.max(0, Math.min(1, pct / 100)), tone: w.fill };
}

function requestsOf(perf: PerfView | null, id: string): number | null {
  if (!perf) return null;
  const x = Object.prototype.hasOwnProperty.call(perf.accounts, id) ? perf.accounts[id] : null;
  return x ? x.requests : 0;
}

/** A round step so the busiest seat carries at most MAX_BARBS barbs: 1, 2, 5, 10, 20, 50 … */
export function barbStep(max: number): number {
  if (max <= 0) return 1;
  const raw = max / MAX_BARBS;
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

export function barbCount(requests: number | null, step: number | null): number {
  if (requests === null || step === null || requests <= 0) return 0;
  return Math.min(MAX_BARBS, Math.ceil(requests / step));
}

/** Stroke width of a flow line: a hairline at zero or unknown, growing with the square root of the load. */
export function flowWidth(requests: number | null, max: number): { width: number; hairline: boolean } {
  if (requests === null || requests <= 0 || max <= 0) return { width: 1, hairline: true };
  return { width: 1.5 + (MAX_FLOW - 1.5) * Math.sqrt(requests / max), hairline: false };
}

/** A smooth curve from the router's edge to a node's left edge. */
export function flowPath(x1: number, y1: number, x2: number, y2: number): string {
  const mid = (x1 + x2) / 2;
  return `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
}

/**
 * Pie wedge for a share of the circle, clockwise from twelve o'clock. A full share is a whole
 * circle and an empty one draws nothing, so 0% and 100% never collapse into the same arc.
 */
export function wedgePath(cx: number, cy: number, r: number, share: number): string {
  if (share <= 0) return "";
  if (share >= 1) return `M${cx} ${cy - r} A${r} ${r} 0 1 1 ${cx} ${cy + r} A${r} ${r} 0 1 1 ${cx} ${cy - r} Z`;
  const a = share * 2 * Math.PI;
  const x = cx + r * Math.sin(a);
  const y = cy - r * Math.cos(a);
  return `M${cx} ${cy} L${cx} ${cy - r} A${r} ${r} 0 ${share > 0.5 ? 1 : 0} 1 ${round(x)} ${round(y)} Z`;
}

/** Open arc for a share of the circle, clockwise from twelve o'clock. */
export function arcPath(cx: number, cy: number, r: number, share: number): string {
  if (share <= 0) return "";
  const s = Math.min(share, 0.9999);
  const a = s * 2 * Math.PI;
  const x = cx + r * Math.sin(a);
  const y = cy - r * Math.cos(a);
  return `M${cx} ${cy - r} A${r} ${r} 0 ${s > 0.5 ? 1 : 0} 1 ${round(x)} ${round(y)}`;
}

const round = (n: number) => Math.round(n * 100) / 100;

function gaugeText(name: string, g: Gauge): string {
  return g.kind === "reading" ? `${name} ${g.pct}%` : `${name} no reading`;
}

function ringOf(tone: Tone): Station["ring"] {
  return tone === "problem" ? "problem" : tone === "watch" ? "watch" : null;
}

/**
 * The pool map: the router on the left, one station per seat in the Accounts table's order, and the
 * fallback providers below them. Every figure comes from the same rows the table shows, so the map
 * and its text equivalent cannot disagree.
 */
export function poolMapView(accounts: AccountsView, perf: PerfView | null): PoolMapView {
  const seats = accounts.rows.filter((r): r is Extract<AccountRow, { kind: "seat" }> => r.kind === "seat");
  const fallbacks = accounts.rows.filter((r): r is Extract<AccountRow, { kind: "fallback" }> => r.kind === "fallback");
  const loads = seats.map(s => requestsOf(perf, s.id));
  const fbLoads = fallbacks.map(f => requestsOf(perf, f.key));
  const max = Math.max(0, ...loads.map(x => x ?? 0), ...fbLoads.map(x => x ?? 0));
  const step = perf && max > 0 ? barbStep(max) : null;
  const nodes = seats.length + fallbacks.length;
  const height = Math.max(150, TOP * 2 + Math.max(0, nodes - 1) * ROW + (fallbacks.length ? 12 : 0));
  const routerY = seats.length ? TOP + ((seats.length - 1) * ROW) / 2 : height / 2;
  const router = { x: ROUTER_X, y: round(routerY), r: 20 };

  const stations: Station[] = seats.map((s, i) => {
    const y = TOP + i * ROW;
    const requests = loads[i];
    const fw = flowWidth(requests, max);
    const sevenDay = gauge(s.sevenDay);
    const fiveHour = gauge(s.fiveHour);
    const reqText = requests === null ? "last hour no reading" : `${requests} requests in the last hour`;
    return {
      id: s.id,
      x: STATION_X,
      y,
      sevenDay,
      fiveHour,
      requests,
      barbs: barbCount(requests, step),
      ring: ringOf(s.status.tone),
      tone: s.status.tone,
      state: s.status.text,
      flow: { d: flowPath(router.x + router.r, router.y, STATION_X - RING_R - 4, y), ...fw, unknown: requests === null },
      label: `${s.id}: ${s.status.text}; ${gaugeText("7-day", sevenDay)}; ${gaugeText("5-hour", fiveHour)}; ${reqText}`,
    };
  });

  const fb: Fallback[] = fallbacks.map((f, j) => {
    const y = TOP + (seats.length + j) * ROW + 12;
    const requests = fbLoads[j];
    return {
      id: f.id,
      x: STATION_X,
      y,
      requests,
      state: f.status.text,
      tone: f.status.tone,
      flow: { d: flowPath(router.x + router.r, router.y, STATION_X - 14, y), width: 1, hairline: true, unknown: requests === null },
    };
  });

  const serving = stations.filter(s => s.tone === "ok").length;
  const summary = seats.length
    ? `${serving} of ${seats.length} seats clear${step ? ` · one barb = ${step} req/h` : ""}`
    : "no seats";
  return { width: WIDTH, height, router, stations, fallbacks: fb, barbStep: step, summary };
}
