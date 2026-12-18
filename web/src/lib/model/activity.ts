import type { SeriesInfo, SeriesPoint, SeriesRange, UsageSeries } from "../../../../src/proxy/usage-series";
import { dayLabel, DAYS, hourLabelLong, MONTHS, pad2, zoned } from "./dates";
import { num } from "./format";
import { isNum } from "./health";
import { pct, providerName } from "./history";

export type { SeriesRange, UsageSeries };
export type Metric = "requests" | "output" | "total";

export const RANGES: Record<SeriesRange, string> = { "24h": "last 24 hours", "7d": "last 7 days", "30d": "last 30 days", "90d": "last 90 days" };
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
  // The pace block is optional on the wire so an older router still renders the chart; when it is
  // present it must be well formed, or the insight is dropped rather than guessed at.
  const pace = s.pace as Record<string, unknown> | undefined;
  if (pace !== undefined) {
    const okMean = (v: unknown) => v === null || (isNum(v) && v >= 0);
    const okMeans = (m: unknown) => {
      if (!m || typeof m !== "object") return false;
      const x = m as Record<string, unknown>;
      return okMean(x.requests) && okMean(x.output) && okMean(x.total);
    };
    if (!pace || !okMeans(pace.perDay) || !okMeans(pace.recentPerDay)) return null;
    if (!isNum(pace.recordedDays) || !isNum(pace.currentStepProgress)) return null;
  }
  return d as UsageSeries;
}

export function isCurrentAnswer(ticket: number, latestTicket: number, askedRange: SeriesRange, shownRange: SeriesRange): boolean {
  return ticket === latestTicket && askedRange === shownRange;
}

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
  color: number;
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

export function nextPoint(index: number, key: string, count: number): number | null {
  const next = key === "ArrowLeft" ? (index < 0 ? count - 1 : index - 1)
    : key === "ArrowRight" ? (index < 0 ? count - 1 : index + 1)
    : key === "Home" ? 0 : key === "End" ? count - 1 : null;
  return next === null ? null : Math.max(0, Math.min(count - 1, next));
}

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
  xLabels: { x: number; label: string; anchor: "start" | "middle" | "end"; index: number }[];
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
      const drawn = j < used.length - 1 && h > 3 ? h - 1 : h;
      const seg: Segment = { series: k, swatch: swatches[k], y: base - h, h: Math.max(0.5, drawn), title: `${seriesName(d.series[k])} — ${metricValue(values[k], metric)}` };
      base -= h;
      return seg;
    });
    return { index: i, x, w, nodata: false, partial: i === n - 1, segments };
  });
}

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
    // The first and last labels are anchored inward: a centred label at either edge hangs past the
    // viewBox, and the last one is where the newest data is, so it must stay readable.
    const anchor = i === 0 ? "start" : i === n - 1 ? "end" : "middle";
    labels.push({ x: cx, label, anchor, index: i });
    lastX = cx;
  });
  return labels;
}

export function chartGeometry(d: UsageSeries, metric: Metric, slots: SlotMap, available: number): ChartGeometry {
  const n = d.points.length;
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

export interface LegendRow {
  key: string;
  name: string;
  swatch: Swatch;
  value: string;
}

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

/**
 * How the current spend compares with the range's own rolling average.
 *
 * The comparison is deliberately made against the average of the same range: "faster than usual"
 * only means something relative to what "usual" is over the window being looked at. A 24-hour range
 * is compared with the mean of its 24 hours, a 90-day range with the mean of its days.
 *
 * Nothing is reported when the baseline is missing or zero, or when there is no current step to
 * compare: "no reading" is a state here too, never a 0% that would read as "exactly on average".
 */
export interface PaceInsight {
  /** The current (last) step's figure, and the mean step the range is measured against. */
  now: number;
  mean: number;
  /** now / mean - 1, so +0.4 is 40% faster than the range's average. */
  ratio: number;
  tone: "ok" | "watch" | "problem";
  /** One line, in the page's own words. */
  text: string;
  /** The comparison's own caveat, for a tooltip. */
  title: string;
}

/**
 * How far off its rolling average a step has to be before it is worth a colour: under this the
 * step is called steady, which is the honest reading of noise in a short series.
 */
const PACE_QUIET = 0.15;
const PACE_LOUD = 0.5;

/**
 * How the current step compares with the range's own rolling average.
 *
 * The comparison is made against the average of the same range: "faster than usual" only means
 * something relative to what "usual" is over the window being looked at. The figure compared is the
 * one on screen -- requests against a request mean, tokens against a token mean -- because a request
 * count against a token mean is a ratio with no meaning that would still look like an insight.
 *
 * The newest step is still filling. Its running total is scaled by how far through the step the
 * clock has got before it is compared, or every reading would be a plunge that says nothing. When
 * the step has barely begun the scale is too unstable to report, so nothing is said.
 */
export function paceInsight(d: UsageSeries, metric: Metric): PaceInsight | null {
  const pace = d.pace;
  if (!pace) return null;
  const perDay = pace.perDay[metric];
  if (perDay === null || perDay <= 0) return null;
  const recorded = d.points.filter(p => p.recorded);
  const last = recorded[recorded.length - 1];
  if (!last) return null;

  const progress = pace.currentStepProgress;
  if (!isNum(progress) || progress <= 0.05) return null;

  const unit = d.step === "hour" ? "hour" : "day";
  // The baseline is per day; the step may be an hour, so bring it to the step's own scale.
  const perStep = d.step === "hour" ? perDay / 24 : perDay;
  if (!(perStep > 0)) return null;

  // The running total, brought up to a whole step's worth so it can be compared with one.
  const raw = stack(last, metric);
  const now = raw / progress;
  const ratio = now / perStep - 1;
  const tone = Math.abs(ratio) < PACE_QUIET ? "ok" : Math.abs(ratio) < PACE_LOUD ? "watch" : "problem";
  const pctOff = Math.round(Math.abs(ratio) * 100);
  const soFar = progress < 0.999 ? ` — ${num(raw)} so far, ${Math.round(progress * 100)}% through the ${unit}` : "";
  const text = Math.abs(ratio) < PACE_QUIET
    ? `On pace this ${unit}: ${num(now)} ${METRICS[metric]} is within ${Math.round(PACE_QUIET * 100)}% of the range's ${num(perStep)}/${unit} average${soFar}.`
    : `${pctOff}% ${ratio >= 0 ? "faster" : "slower"} than usual: ${num(now)} ${METRICS[metric]} this ${unit} against a ${num(perStep)}/${unit} average${soFar}.`;

  return {
    now, mean: perStep, ratio, tone, text,
    title: `The average is the mean of this range's recorded ${unit}s (${num(perDay)}/day over ${Math.round(pace.recordedDays * 10) / 10} days), brought to one ${unit}. The newest ${unit} is still running, so its figure is scaled to a whole ${unit} by the ${Math.round(progress * 100)}% of it that has passed.`,
  };
}

/**
 * Spending faster or slower than the last week, on a daily scale.
 *
 * This is the one comparison that does not change with the selected range, because it answers a
 * different question: not "is this step unusual" but "is the trend itself moving".
 */
export interface TrendInsight {
  recent: number;
  overall: number;
  ratio: number;
  text: string;
}

/**
 * Spending faster or slower than the last week, on a daily scale.
 *
 * This is the one comparison that does not change with the selected range, because it answers a
 * different question: not "is this step unusual" but "is the trend itself moving". It follows the
 * metric on screen for the same reason as `paceInsight`.
 */
export function trendInsight(d: UsageSeries, metric: Metric): TrendInsight | null {
  const p = d.pace;
  if (!p) return null;
  const overall = p.perDay[metric];
  const recent = p.recentPerDay[metric];
  if (overall === null || recent === null || overall <= 0) return null;
  const ratio = recent / overall - 1;
  const pctOff = Math.round(Math.abs(ratio) * 100);
  const text = pctOff < 5
    ? `The last 7 days match the range average (${num(recent)}/day).`
    : `The last 7 days run ${pctOff}% ${ratio > 0 ? "above" : "below"} the range average: ${num(recent)}/day against ${num(overall)}/day.`;
  return { recent, overall, ratio, text };
}
