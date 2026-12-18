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

  it("reports the range's own rolling means as the pace baseline, per day whatever the step", () => {
    // Four days, one bucket each. A bucket's total is input + output + cacheRead + cacheCreation,
    // so 1000 + 100 + 1000 + 0 = 2100: the daily mean is 2100 whether the step is a day or an hour,
    // and the recent mean over the last 7 days sees the same four days.
    const day = Math.floor(NOW / HOUR_MS) * HOUR_MS;
    const buckets = [0, 1, 2, 3].map(i => ({ ...bucket(0, "opus", { input: 1000 }), hour: day - (3 - i) * 24 * HOUR_MS }));
    const daily = summarizeSeries(source(buckets, day - 3 * 24 * HOUR_MS), { now: NOW, range: "90d", tz: "UTC" });
    expect(daily.pace.perDay.total).toBeCloseTo(2100, 5);
    expect(daily.pace.recentPerDay.total).toBeCloseTo(2100, 5);
    expect(daily.pace.recordedDays).toBeCloseTo(4, 5);
  });

  it("says nothing rather than zero when no step was recorded", () => {
    const s = summarizeSeries(source([], null), { now: NOW, range: "90d", tz: "UTC" });
    const none = { requests: null, output: null, total: null };
    expect(s.pace.perDay).toEqual(none);
    expect(s.pace.recentPerDay).toEqual(none);
    expect(s.pace.recordedDays).toBe(0);
    expect(s.pace.currentStepProgress).toBe(0);
  });

  it("scales each figure separately, so a request count is never compared with a token mean", () => {
    const s = summarizeSeries(source([bucket(0, "opus")]), { now: NOW, range: "24h", tz: "UTC" });
    const { requests, output, total } = s.pace.perDay;
    // One bucket in a 24-hour range: its 2 requests are averaged over the 24 recorded hours, so the
    // per-day mean is the bucket's own 2, spread over a day -- 2/24 a day. The token figures keep
    // their own scales, which is the point: a request count is never put against a token mean.
    expect(requests).toBeCloseTo(2, 5);
    expect(total).toBeCloseTo(1110, 5);
    expect(output).toBeCloseTo(100, 5);
    expect(output).toBeLessThan(total!);
  });

  it("reports how far through the newest step the range has got, from the viewer's own clock", () => {
    // 12:30Z is 21:30 in Seoul: 21.5 of 24 hours through the local day.
    const s = summarizeSeries(source([{ ...bucket(0, "opus"), hour: HOUR }], HOUR), { now: NOW, range: "30d", tz: "Asia/Seoul" });
    expect(s.pace.currentStepProgress).toBeCloseTo((21 * 3600 + 30 * 60) / 86_400, 4);
    // An hourly step is aligned to the hour, so 30 minutes past it is half.
    const hourly = summarizeSeries(source([bucket(0, "opus")], HOUR), { now: HOUR + HOUR_MS / 2, range: "7d", tz: "UTC" });
    expect(hourly.pace.currentStepProgress).toBeCloseTo(0.5, 4);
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
