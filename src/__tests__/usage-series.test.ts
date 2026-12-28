import { describe, expect, it } from "vitest";
import { HOUR_MS, DAY_MS, type UsageBucket } from "../proxy/usage-history.js";
import { createUsageSeriesProvider, parseSeriesRange, SERIES_RANGES, summarizeSeries } from "../proxy/usage-series.js";

const NOW = Date.parse("2026-10-26T12:30:00Z");
const HOUR = Math.floor(NOW / HOUR_MS) * HOUR_MS;

function bucket(hoursAgo: number, model: string, over: Partial<UsageBucket> = {}): UsageBucket {
  return {
    hour: HOUR - hoursAgo * HOUR_MS, provider: "anthropic", model,
    input: 10, output: 100, cacheRead: 1000, cacheCreation: 0, requests: 2, ...over,
  };
}
const source = (buckets: UsageBucket[], since: number | null = NOW - 40 * DAY_MS) => ({ buckets: () => buckets, since });

describe("summarizeSeries", () => {
  it("draws the last 24 hours as 24 hourly steps ending with the current hour", () => {
    const s = summarizeSeries(source([bucket(0, "opus"), bucket(23, "opus"), bucket(24, "opus")]), { now: NOW, range: "24h", tz: "UTC" });
    expect(s.step).toBe("hour");
    expect(s.points).toHaveLength(24);
    expect(s.points[23].start).toBe(HOUR);
    expect(s.points[0].start).toBe(HOUR - 23 * HOUR_MS);
    // The 24-hour-old bucket is outside.
    expect(s.totals.requests).toBe(4);
    expect(s.points[23].requests).toEqual([2]);
  });

  it("draws 7 days by the hour and 30 days by the viewer's calendar day", () => {
    const src = source([bucket(0, "opus")]);
    expect(summarizeSeries(src, { now: NOW, range: "7d", tz: "UTC" }).points).toHaveLength(168);
    const days = summarizeSeries(src, { now: NOW, range: "30d", tz: "Asia/Seoul" });
    expect(days.step).toBe("day");
    expect(days.points).toHaveLength(30);
    expect(days.points[29].date).toBe("2026-10-26");
  });

  it("puts an hour on the local day its midpoint falls on", () => {
    // 15:00Z is 00:00 the next day in Seoul.
    const late = { ...bucket(0, "opus"), hour: Date.parse("2026-10-25T15:00:00Z") };
    const days = summarizeSeries(source([late]), { now: NOW, range: "30d", tz: "Asia/Seoul" });
    const hit = days.points.find(p => p.requests[0] > 0)!;
    expect(hit.date).toBe("2026-10-26");
  });

  it("names every model by 30-day tokens and keeps that order on every range", () => {
    const models = Array.from({ length: 12 }, (_, i) => `m${i}`);
    // m0 is the biggest over 30 days but was idle today.
    const buckets = models.map((m, i) => bucket(i === 0 ? 48 : 1, m, { cacheRead: (100 - i) * 1000 }));
    const day = summarizeSeries(source(buckets), { now: NOW, range: "24h", tz: "UTC" });
    const month = summarizeSeries(source(buckets), { now: NOW, range: "30d", tz: "UTC" });
    expect(day.series.map(s => s.model)).toEqual(month.series.map(s => s.model));
    expect(day.series).toHaveLength(12);
    expect(day.series[0].model).toBe("m0");
    expect(day.series.map(s => s.model)).toEqual(models);
    expect(day.series.every(s => !s.other)).toBe(true);
    const last = day.points[22];
    expect(last.requests.slice(1)).toEqual(Array(11).fill(2));
  });

  it("marks steps before recording began as unrecorded, not zero", () => {
    const s = summarizeSeries(source([], HOUR - 2 * HOUR_MS), { now: NOW, range: "24h", tz: "UTC" });
    expect(s.points.filter(p => p.recorded)).toHaveLength(3);
    expect(summarizeSeries(source([], null), { now: NOW, range: "24h", tz: "UTC" }).points.every(p => !p.recorded)).toBe(true);
  });

  it("reports the cache ratio for Claude rows only, and null with nothing to divide", () => {
    const s = summarizeSeries(source([
      bucket(0, "opus", { input: 100, cacheRead: 900, cacheCreation: 0 }),
      bucket(0, "gpt", { provider: "openai", input: 5000, cacheRead: 0 }),
    ]), { now: NOW, range: "24h", tz: "UTC" });
    expect(s.totals.cacheHitRatio).toBeCloseTo(0.9);
    expect(summarizeSeries(source([]), { now: NOW, range: "24h", tz: "UTC" }).totals.cacheHitRatio).toBeNull();
  });

  it("takes an unknown range as 24h", () => {
    expect(parseSeriesRange("1y")).toBe("24h");
    expect(parseSeriesRange(["7d"])).toBe("24h");
    expect(parseSeriesRange("30d")).toBe("30d");
    expect(parseSeriesRange("90d")).toBe("90d");
  });

  it("draws 90 days as one step per day, and never past the store's retention", () => {
    const s = summarizeSeries(source([], HOUR), { now: NOW, range: "90d", tz: "UTC" });
    expect(s.step).toBe("day");
    expect(s.points).toHaveLength(90);
    // 92 days of retention in the store, so a 90-day range cannot ask for a pruned bucket.
    expect(SERIES_RANGES["90d"].count).toBeLessThanOrEqual(90);
  });

  it("compares against the last 7 complete days, today left out", () => {
    // NOW is 2026-10-26T12:30Z. The baseline is 19..25 October; a bucket on any of them counts,
    // and one today (the 26th, hours 0-12) belongs to the current rate instead.
    const at = (date: string) => Date.parse(`${date}T03:00:00Z`);
    const buckets = [
      { ...bucket(0, "opus", { input: 1000, output: 0, cacheRead: 0, cacheCreation: 0 }), hour: at("2026-10-25") },
      { ...bucket(0, "opus", { input: 1000, output: 0, cacheRead: 0, cacheCreation: 0 }), hour: at("2026-10-24") },
      { ...bucket(0, "opus", { input: 1000, output: 0, cacheRead: 0, cacheCreation: 0 }), hour: at("2026-10-26") },
    ];
    const s = summarizeSeries(source(buckets, at("2026-10-18")), { now: NOW, range: "90d", tz: "UTC" });
    // Two days of 1000 each over 7 covered days: today's bucket is not part of the mean.
    expect(s.pace.perDay.total).toBeCloseTo(2000 / 7, 5);
    expect(s.pace.days).toBe(7);
  });

  it("answers the same baseline whatever range is drawn, so the verdict does not move with the range", () => {
    const at = (date: string) => Date.parse(`${date}T03:00:00Z`);
    // A bucket's total is input + output + cacheRead, so each is written with the other two zeroed.
    const tok = (input: number) => ({ input, output: 0, cacheRead: 0, cacheCreation: 0 });
    const buckets = [
      { ...bucket(0, "opus", tok(600)), hour: at("2026-10-25") },
      { ...bucket(0, "opus", tok(400)), hour: at("2026-10-22") },
      { ...bucket(0, "opus", tok(100)), hour: at("2026-10-26") },
    ];
    const src = source(buckets, at("2026-10-18"));
    const seen = (["24h", "7d", "30d", "90d"] as const).map(range =>
      summarizeSeries(src, { now: NOW, range, tz: "UTC" }).pace.perDay.total);
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toBeCloseTo(1000 / 7, 5);
  });

  it("divides by the days recording covered, not by seven, when the router is younger", () => {
    const at = (date: string) => Date.parse(`${date}T03:00:00Z`);
    // Recording began on the 23rd: only 23, 24 and 25 are covered baseline days.
    const s = summarizeSeries(source([
      { ...bucket(0, "opus", { input: 300, output: 0, cacheRead: 0, cacheCreation: 0 }), hour: at("2026-10-25") },
    ], at("2026-10-23")), { now: NOW, range: "90d", tz: "UTC" });
    expect(s.pace.days).toBe(3);
    expect(s.pace.perDay.total).toBeCloseTo(100, 5);
  });

  it("measures the current rate over the trailing 24 hours, scaling the hour in progress", () => {
    // NOW is 12:30, so the 12:00 hour is half over: its 100 is worth 200 for a whole hour.
    const buckets = [
      { ...bucket(0, "opus", { input: 100, output: 0, cacheRead: 0 }), hour: HOUR },
      { ...bucket(0, "opus", { input: 50, output: 0, cacheRead: 0 }), hour: HOUR - 2 * HOUR_MS },
      { ...bucket(0, "opus", { input: 999, output: 0, cacheRead: 0 }), hour: HOUR - 30 * HOUR_MS },
    ];
    const s = summarizeSeries(source(buckets, HOUR - 40 * HOUR_MS), { now: NOW, range: "24h", tz: "UTC" });
    // The half hour's 100 is scaled to 200, the two-hour-old bucket counts as its own 50, and the
    // 30-hour-old one is outside the trailing day.
    expect(s.pace.currentPerDay.total).toBeCloseTo(250, 5);
  });

  it("floors the scale of a barely-begun hour, understating rather than inventing a rate", () => {
    const justPast = HOUR + 60_000; // one minute into the hour
    const s = summarizeSeries(source([{ ...bucket(0, "opus", { input: 10, output: 0, cacheRead: 0 }), hour: HOUR }], HOUR - 40 * HOUR_MS),
      { now: justPast, range: "24h", tz: "UTC" });
    // 10 tokens in 1/60 of an hour would scale to 600; the floor holds it to 10 / 0.05 = 200.
    expect(s.pace.currentPerDay.total).toBeCloseTo(200, 5);
  });

  it("reports an empty baseline as zero days rather than a zero average", () => {
    const s = summarizeSeries(source([], null), { now: NOW, range: "90d", tz: "UTC" });
    expect(s.pace.days).toBe(0);
  });

  it("memoises per range and zone, so the open route cannot be made to recompute at will", () => {
    let calls = 0;
    const src = { buckets: () => { calls++; return []; }, since: null };
    let t = NOW;
    const get = createUsageSeriesProvider(src, { now: () => t });
    get("24h", "UTC"); get("24h", "UTC"); get("7d", "UTC");
    expect(calls).toBe(2);
    t += 5000;
    get("24h", "UTC");
    expect(calls).toBe(3);
  });
});
