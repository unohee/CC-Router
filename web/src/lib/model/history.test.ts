import { describe, expect, it } from "vitest";
import { dayRun, totals, usageSummary } from "../../../fixtures/usage-cases";
import { fixtureSummary } from "../../../fixtures/usage";
import { detailsView, heatmapView, historyFailure, incidentsView, modelsView, nextDay, usageLine, validIncidents, validUsage, type UsageSummary } from "./history";

const summary = (over: Record<string, unknown> = {}) => validUsage(usageSummary(over)) as UsageSummary;

describe("token history reply", () => {
  it("accepts what the router's own summarizer sends, for every fixture", () => {
    for (const kind of ["ok", "many", "fresh", "empty"] as const) {
      expect(validUsage(fixtureSummary(kind, "Asia/Seoul")), kind).not.toBeNull();
    }
  });

  it("says nothing has been recorded rather than showing zeros, before the first sample", () => {
    const empty = summary({
      since: null,
      windows: Object.fromEntries(["1d", "7d", "14d", "30d"].map(k => [k, { ...totals(0), partial: true }])),
      cells: dayRun("2026-10-04", 3, () => ({ level: null })),
      models: { windowDays: 30, rows: [], others: null },
      details: { windowDays: 30, displayDays: 90, cacheHitRatio: null, avgTokensPerRequest: null, busiest: null, activeDays: 0, recordedDays: 0 },
    });
    expect(usageLine(empty)).toBe("nothing recorded yet");
  });

  it("says when the viewer's time zone was not recognised", () => {
    expect(usageLine(summary({ tzFallback: true, tz: "UTC" }))).toBe("recording since Oct 1 · your time zone was not recognised, showing UTC");
  });

  it("refuses a reply of the wrong shape instead of half-drawing it", () => {
    expect(validUsage({ status: "ok", accounts: [] })).toBeNull();
    expect(validUsage(null)).toBeNull();
    expect(validUsage("ok")).toBeNull();
  });

  it("refuses a heat level outside 0-4, so a value cannot become a class name", () => {
    for (const level of [9, -1, "h1 evil", 150, Number.NaN, 1.5]) {
      expect(validUsage(usageSummary({ cells: dayRun("2026-10-04", 2, () => ({ level })) })), String(level)).toBeNull();
    }
  });

  it("refuses a window with a missing or non-numeric figure", () => {
    const bad = usageSummary();
    (bad.windows["7d"] as Record<string, unknown>).total = "lots";
    expect(validUsage(bad)).toBeNull();
  });

  it("says why it is unavailable, and how old the data on screen is", () => {
    const now = Date.now();
    expect(historyFailure("HTTP 503", 0, now)).toBe("Token history is unavailable (HTTP 503).");
    expect(historyFailure("unexpected response", now - 120_000, now)).toBe("Token history is unavailable (unexpected response). Showing data from 2m ago.");
  });
});

describe("the grid of days", () => {
  it("draws one square per day, placed so the first day sits on its weekday (Sunday-first rows)", () => {
    const v = heatmapView(summary());
    expect(v.squares).toHaveLength(3);
    expect(v.squares.map(s => [s.date, s.col, s.row])).toEqual([["2026-10-04", 1, 3], ["2026-10-05", 1, 4], ["2026-10-06", 1, 5]]);
  });

  it("tells apart 'no data', 'recorded but nothing used' and each heat level", () => {
    const cells = dayRun("2026-10-04", 6, i => ({ level: i === 0 ? null : i - 1, total: i > 1 ? i * 10 : 0 }));
    expect(heatmapView(summary({ cells })).squares.map(s => s.level)).toEqual(["none", "zero", "1", "2", "3", "4"]);
  });

  it("names what each square holds", () => {
    const cells = dayRun("2026-10-04", 3, i => ({
      level: [null, 0, 3][i], total: [0, 0, 5000][i], input: [0, 0, 1000][i], output: [0, 0, 500][i],
      cacheRead: [0, 0, 3000][i], cacheCreation: [0, 0, 500][i], requests: [0, 0, 7][i],
    }));
    const [none, zero, busy] = heatmapView(summary({ cells })).squares.map(s => s.text);
    expect(none).toBe("Sun, Oct 4 — no data: recording had not started");
    expect(zero).toBe("Mon, Oct 5 — nothing recorded");
    expect(busy).toContain("Tue, Oct 6");
    expect(busy).toContain("5K tokens");
    expect(busy).toContain("cache read 3K");
    expect(busy).toContain("7 requests");
  });

  it("names the months over the column where each begins", () => {
    expect(heatmapView(summary({ cells: dayRun("2026-09-20", 35) })).months).toEqual([{ label: "Sep", col: 1 }, { label: "Oct", col: 3 }]);
  });

  it("drops a month name that would sit on top of the one before it, and names it a column later", () => {
    expect(heatmapView(summary({ cells: dayRun("2026-09-27", 35) })).months).toEqual([{ label: "Sep", col: 1 }, { label: "Oct", col: 3 }]);
  });

  it("labels Monday, Wednesday and Friday on the rows they belong to", () => {
    expect(heatmapView(summary()).weekdays).toEqual([{ label: "Mon", row: 2 }, { label: "Wed", row: 4 }, { label: "Fri", row: 6 }]);
  });

  it("reports the busiest and the active days, or no reading when there are none", () => {
    const facts = heatmapView(summary()).facts.map(f => f.value).join(" | ");
    expect(facts).toContain("Tue, Oct 6");
    expect(facts).toContain("2 of 3 recorded");
    const none = heatmapView(summary({
      details: { windowDays: 30, displayDays: 90, cacheHitRatio: null, avgTokensPerRequest: null, busiest: null, activeDays: 0, recordedDays: 0 },
    }));
    expect(none.facts.map(f => f.value)).toEqual(["300 tokens", "no reading", "no reading"]);
    expect(none.summary).toBe("last 90 days, calendar days in Asia/Seoul");
  });

  it("moves through the days by day and by week from the keyboard, clamped at the ends", () => {
    expect(nextDay(10, "ArrowDown", 90)).toBe(11);
    expect(nextDay(10, "ArrowUp", 90)).toBe(9);
    expect(nextDay(10, "ArrowRight", 90)).toBe(17);
    expect(nextDay(3, "ArrowLeft", 90)).toBe(0);
    expect(nextDay(88, "ArrowRight", 90)).toBe(89);
    expect(nextDay(40, "Home", 90)).toBe(0);
    expect(nextDay(40, "End", 90)).toBe(89);
    expect(nextDay(40, "a", 90)).toBeNull();
  });
});

describe("models and details", () => {
  it("lists models by share, marks OpenAI ones, and rolls the rest up", () => {
    const { rows } = modelsView(summary());
    expect(rows[0]).toMatchObject({ name: "claude-sonnet-5-5", value: "30M · 75%" });
    expect(rows[1].name).toBe("gpt-5.6-terra (OpenAI)");
    expect(rows[2]).toMatchObject({ name: "2 other models", value: "4M · 10%" });
  });

  it("scales each model's bar to its share, and never draws a used model as an empty bar", () => {
    const models = { windowDays: 30, others: null, rows: [
      { model: "big", provider: "anthropic", total: 990, share: 0.99, requests: 1 },
      { model: "sliver", provider: "anthropic", total: 1, share: 0.001, requests: 1 },
    ] };
    expect(modelsView(summary({ models })).rows.map(r => r.width)).toEqual([99, 2]);
  });

  it("lists a model with a tiny share as <1%, not 0%", () => {
    const models = { windowDays: 30, others: null, rows: [
      { model: "claude-opus-5-5", provider: "anthropic", total: 9_990, share: 0.999, requests: 9 },
      { model: "claude-mythos-5-2", provider: "anthropic", total: 10, share: 0.001, requests: 1 },
    ] };
    const [, tiny] = modelsView(summary({ models })).rows;
    expect(tiny.value).toBe("10 · <1%");
  });

  it("names Ollama and OpenGateway models by where they ran", () => {
    const models = { windowDays: 30, others: null, rows: [
      { model: "deepseek-v4.1-flash:cloud", provider: "ollama", total: 10, share: 0.5, requests: 1 },
      { model: "deepseek/x", provider: "opengateway", total: 10, share: 0.5, requests: 1 },
    ] };
    expect(modelsView(summary({ models })).rows.map(r => r.name)).toEqual(["deepseek-v4.1-flash:cloud (Ollama)", "deepseek/x (OpenGateway)"]);
  });

  it("says when no model was used", () => {
    expect(modelsView(summary({ models: { windowDays: 30, rows: [], others: null } })).empty).toBe("No usage in the last 30 days.");
  });

  it("shows the cache hit ratio, and 'no reading' — not 0% — when there is nothing to divide", () => {
    expect(detailsView(summary()).facts[0].value).toBe("80%");
    const none = detailsView(summary({
      details: { windowDays: 30, displayDays: 90, cacheHitRatio: null, avgTokensPerRequest: null, busiest: null, activeDays: 0, recordedDays: 0 },
    }));
    expect(none.facts.map(f => f.value).slice(0, 2)).toEqual(["no reading", "no reading"]);
  });

  it("splits the 30-day total into read, write, input and output", () => {
    const mix = detailsView(summary()).mix;
    expect(mix.map(r => r.name)).toEqual(["Cache read", "Cache write", "Input (uncached)", "Output"]);
    expect(mix[0].value).toBe("39M · 98%");
  });
});

describe("incidents", () => {
  it("summarizes the router's incidents over 1, 7 and 30 days, with a bar per hour scaled to the peak", () => {
    const s = fixtureSummary("ok", "Asia/Seoul");
    const v = incidentsView(s.incidents, "Asia/Seoul");
    expect(v).not.toBeNull();
    expect(v!.facts.map(f => f.label)).toEqual(["Rate limited (429)", "Upstream errors", "Throttle waits", "Throttle wait time", "Throttle bypasses"]);
    expect(v!.facts[0].value).toMatch(/^\S+ · \S+ · \S+$/);
    expect(v!.hours).toHaveLength(24);
    for (const h of v!.hours) expect(h.height).toBeLessThanOrEqual(100);
    if (v!.peak > 0) expect(Math.max(...v!.hours.map(h => h.height))).toBe(100);
    expect(v!.label).toContain(`peak ${v!.peak}`);
  });

  it("hides only its own card when the block is missing or malformed", () => {
    expect(incidentsView(undefined, "UTC")).toBeNull();
    expect(validIncidents({ windows: {}, hours: [] })).toBeNull();
    expect(validIncidents({ windows: { "1d": {}, "7d": {}, "14d": {}, "30d": {} }, hours: "x" })).toBeNull();
  });
});
