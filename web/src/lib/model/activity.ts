import type { SeriesInfo, SeriesPoint, SeriesRange, UsageSeries } from "../../../../src/proxy/usage-series";
import { dayLabel, DAYS, hourLabelLong, MONTHS, pad2, zoned } from "./dates";
import { num } from "./format";
import { isNum } from "./health";
import { pct, providerName } from "./history";

export type { SeriesRange, UsageSeries };
export type Metric = "requests" | "output" | "total";

export const RANGES: Record<SeriesRange, string> = { "24h": "last 24 hours", "7d": "last 7 days", "30d": "last 30 days" };
export const METRICS: Record<Metric, string> = { requests: "requests", output: "output tokens", total: "tokens" };
export const RANGE_KEYS = Object.keys(RANGES) as SeriesRange[];
export const METRIC_KEYS = Object.keys(METRICS) as Metric[];
const MAX_POINTS = 400;

export function validSeries(d: unknown, asked: SeriesRange): UsageSeries | null {
  if (!d || typeof d !== "object") return null;
  const s = d as Record<string, unknown>;
  if (s.range !== asked || (s.step !== "hour" && s.step !== "day") || typeof s.tz !== "string") return null;
  if (!Array.isArray(s.series) || !Array.isArray(s.points) || s.points.length > MAX_POINTS) return null;
  if (!s.series.every(x => !!x && typeof x.model === "string" && typeof x.provider === "string")) return null;
  const width = s.series.length;
  for (const p of s.points as Record<string, unknown>[]) {
    if (!p || !isNum(p.start) || typeof p.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(p.date) || typeof p.recorded !== "boolean") return null;
    for (const list of [p.requests, p.output, p.total]) {
      if (!Array.isArray(list) || list.length !== width || !list.every(v => isNum(v) && v >= 0)) return null;
    }
  }
  const t = s.totals as Record<string, unknown> | undefined;
  if (!t || !isNum(t.requests) || !isNum(t.output) || !isNum(t.total) || (t.cacheHitRatio !== null && !isNum(t.cacheHitRatio))) return null;
  return d as UsageSeries;
}

/** A reply is drawn only if it answers the newest request, for the range still on screen. */
export function isCurrentAnswer(ticket: number, latestTicket: number, askedRange: SeriesRange, shownRange: SeriesRange): boolean {
  return ticket === latestTicket && askedRange === shownRange;
}

// ─── Colours ──────────────────────────────────────────────────────────────────

/**
 * Colour slots follow a model's identity, so a refresh or a range change never
 * repaints a model that is still on screen. Slots 0-7 are the eight series
 * colours; past eight a model reuses a colour with a texture over it.
 */
export class SlotMap {
  #slots = new Map<string, number>();
  slotOf(x: SeriesInfo): number {
    const key = `${x.provider}\u0000${x.model}`;
    let slot = this.#slots.get(key);
    if (slot === undefined) {
      slot = this.#slots.size;
      this.#slots.set(key, slot);
    }
    return slot;
  }
}

export interface Swatch {
  /** 1-8 for --chart-N, or 0 for "Other models". */
  color: number;
  /** Set for a model past the eighth: its pattern id. */
  pattern: string | null;
}

const PAST_EIGHT = [0, 2, 4, 6, 1, 3, 5, 7];

export function swatchOf(x: SeriesInfo, slots: SlotMap): Swatch {
  if (x.other) return { color: 0, pattern: null };
  const slot = slots.slotOf(x);
  if (slot < 8) return { color: slot + 1, pattern: null };
  return { color: PAST_EIGHT[(slot - 8) % 8] + 1, pattern: `model-pattern-${slot}` };
}

export function seriesName(x: SeriesInfo): string {
  return x.other ? "Other models" : providerName(x.model, x.provider);
}

// ─── Numbers and words ────────────────────────────────────────────────────────

export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const s of [1, 2, 2.5, 5, 10]) if (s * mag >= v) return s * mag;
  return 10 * mag;
}

const stack = (p: SeriesPoint, metric: Metric) => p[metric].reduce((n, v) => n + v, 0);

function metricValue(v: number, metric: Metric): string {
  return metric === "requests" ? `${num(v)} ${v === 1 ? "request" : "requests"}` : `${num(v)} ${METRICS[metric]}`;
}

function stepLabel(d: UsageSeries, p: SeriesPoint, long: boolean): string {
  if (d.step === "day") return dayLabel(p.date);
  if (long) return hourLabelLong(p.start, d.tz);
  return `${pad2(zoned(p.start, d.tz).hour)}:00`;
}

export function pointText(d: UsageSeries, i: number, metric: Metric): string {
  const p = d.points[i];
  const label = stepLabel(d, p, true);
  if (!p.recorded) return `${label} — no data: recording had not started`;
  const total = stack(p, metric);
  const partial = i === d.points.length - 1 ? (d.step === "hour" ? " so far this hour" : " so far today") : "";
  if (total === 0) return `${label} — nothing recorded${partial}`;
  const parts = d.series.flatMap((x, k) => (p[metric][k] > 0 ? [`${seriesName(x)} ${num(p[metric][k])}`] : []));
  return `${label} — ${metricValue(total, metric)}${partial}: ${parts.join(" · ")}`;
}

export function hint(d: UsageSeries): string {
  return `Hover, tap or use the arrow keys on the chart to read ${d.step === "hour" ? "an hour" : "a day"}.`;
}

export function totalsLine(d: UsageSeries): { lead: string; rest: string } {
  const t = d.totals;
  const parts = [`${num(t.requests)} requests`, `${num(t.output)} output tokens`, `${num(t.total)} tokens in all`];
  if (t.cacheHitRatio !== null) parts.push(`cache hit ${pct(t.cacheHitRatio)}`);
  const r = RANGES[d.range];
  return { lead: r[0].toUpperCase() + r.slice(1), rest: parts.join(" · ") };
}

/** Arrow keys read one step at a time from the newest; Home and End jump to the ends. */
export function nextPoint(index: number, key: string, count: number): number | null {
  const next = key === "ArrowLeft" ? (index < 0 ? count - 1 : index - 1)
    : key === "ArrowRight" ? (index < 0 ? count - 1 : index + 1)
    : key === "Home" ? 0 : key === "End" ? count - 1 : null;
  return next === null ? null : Math.max(0, Math.min(count - 1, next));
}

// ─── Geometry ─────────────────────────────────────────────────────────────────

export interface Segment {
  series: number;
  swatch: Swatch;
  y: number;
  h: number;
  title: string;
}

export interface Bar {
  index: number;
  x: number;
  w: number;
  nodata: boolean;
  partial: boolean;
  segments: Segment[];
}

export interface ChartGeometry {
  width: number;
  height: number;
  left: number;
  top: number;
  plot: number;
  slot: number;
  ticks: { y: number; label: string; base: boolean }[];
  bars: Bar[];
  xLabels: { x: number; label: string; anchor: "start" | "middle" }[];
  patterns: { id: string; color: number; size: number }[];
  aria: string;
}

const LEFT = 46;
const RIGHT = 4;
const TOP = 10;
const BOTTOM = 24;
const HEIGHT = 208;

function barsOf(d: UsageSeries, metric: Metric, swatches: Swatch[], slot: number, plot: number, max: number): Bar[] {
  const n = d.points.length;
  const gap = slot >= 8 ? 2 : 1;
  return d.points.map((p, i) => {
    const x = LEFT + i * slot + gap / 2;
    const w = Math.max(1, slot - gap);
    if (!p.recorded) return { index: i, x, w, nodata: true, partial: false, segments: [] };
    let base = TOP + plot;
    const values = p[metric];
    const used = values.flatMap((v, k) => (v > 0 ? [k] : []));
    const segments = used.map((k, j) => {
      const h = (values[k] / max) * plot;
      // A sliver of the card between stacked segments, where there is room for one.
      const drawn = j < used.length - 1 && h > 3 ? h - 1 : h;
      const seg: Segment = { series: k, swatch: swatches[k], y: base - h, h: Math.max(0.5, drawn), title: `${seriesName(d.series[k])} — ${metricValue(values[k], metric)}` };
      base -= h;
      return seg;
    });
    return { index: i, x, w, nodata: false, partial: i === n - 1, segments };
  });
}

/** Step labels along the bottom, spaced so they never touch. */
function axisLabels(d: UsageSeries, slot: number): ChartGeometry["xLabels"] {
  const n = d.points.length;
  const labels: ChartGeometry["xLabels"] = [];
  let lastX = -1e9;
  d.points.forEach((p, i) => {
    const z = zoned(p.start, d.tz);
    const want = d.step === "day" ? (n - 1 - i) % 5 === 0 : d.range === "24h" ? z.hour % 3 === 0 : z.hour === 0;
    const cx = LEFT + i * slot + slot / 2;
    if (!want || cx - lastX < 44) return;
    const [, m, day] = p.date.split("-").map(Number);
    const label = d.step === "day" ? `${MONTHS[m - 1]} ${day}` : d.range === "24h" ? stepLabel(d, p, false) : `${DAYS[z.weekday]} ${z.day}`;
    labels.push({ x: cx, label, anchor: i === 0 ? "start" : "middle" });
    lastX = cx;
  });
  return labels;
}

export function chartGeometry(d: UsageSeries, metric: Metric, slots: SlotMap, available: number): ChartGeometry {
  const n = d.points.length;
  // At least 4 px a step: 168 hours become a sideways scroll on a phone, not bars too thin to aim at.
  const width = Math.max(available || 720, LEFT + RIGHT + n * 4, 300);
  const plot = HEIGHT - TOP - BOTTOM;
  const slot = (width - LEFT - RIGHT) / Math.max(1, n);
  const max = niceMax(d.points.reduce((m, p) => (p.recorded ? Math.max(m, stack(p, metric)) : m), 0));
  const swatches = d.series.map(x => swatchOf(x, slots));
  const patterns = d.series.flatMap((x, i) => {
    const s = swatches[i];
    return s.pattern ? [{ id: s.pattern, color: s.color, size: 6 + slots.slotOf(x) }] : [];
  });
  const m = METRICS[metric];
  return {
    width, height: HEIGHT, left: LEFT, top: TOP, plot, slot,
    ticks: [0, 0.5, 1].map(f => ({ y: TOP + plot - f * plot, label: f === 0 ? "0" : num(max * f), base: f === 0 })),
    bars: barsOf(d, metric, swatches, slot, plot, max),
    xLabels: axisLabels(d, slot),
    patterns,
    aria: `${m[0].toUpperCase()}${m.slice(1)} per ${d.step} by model, ${RANGES[d.range]}. Left and right arrow keys read one ${d.step} at a time; the table view lists them all.`,
  };
}

// ─── Legend and table ─────────────────────────────────────────────────────────

export interface LegendRow {
  key: string;
  name: string;
  swatch: Swatch;
  value: string;
}

/**
 * Only models used inside the range being drawn, and nothing whose share would
 * print as 0 %. No numbers in front of the names: the colours are fixed slots,
 * and numbered slots with gaps read as a ranking (audit F-11).
 */
export function legendRows(d: UsageSeries, metric: Metric, slots: SlotMap): LegendRow[] {
  const sums = d.series.map(() => 0);
  let all = 0;
  for (const p of d.points) p[metric].forEach((v, k) => { sums[k] += v; all += v; });
  return d.series.flatMap((x, k) => {
    if (!(sums[k] > 0) || Math.round((sums[k] / all) * 100) === 0) return [];
    return [{ key: `${x.provider}\u0000${x.model}`, name: seriesName(x), swatch: swatchOf(x, slots), value: `${num(sums[k])} · ${pct(sums[k] / all)}` }];
  });
}

export function tableView(d: UsageSeries, metric: Metric) {
  return {
    head: [d.step === "day" ? "Day" : "Hour", ...d.series.map(seriesName), "Total"],
    rows: d.points.slice().reverse().map(p => ({
      key: p.start,
      label: stepLabel(d, p, true),
      cells: p.recorded ? [...p[metric].map(v => num(v)), num(stack(p, metric))] : null,
    })),
  };
}
