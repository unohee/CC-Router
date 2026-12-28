import { describe, expect, it } from "vitest";
import { fixtureSeries } from "../../../fixtures/usage";
import { usageSeries } from "../../../fixtures/usage-cases";
import { chartGeometry, isCurrentAnswer, legendRows, nextPoint, niceMax, paceInsight, pointText, SlotMap, tableView, totalsLine, validSeries, type UsageSeries } from "./activity";

const series = (over: Record<string, unknown> = {}) => validSeries(usageSeries(over), (over.range as "24h") ?? "24h") as UsageSeries;

describe("series reply", () => {
  it("accepts what the router's own builder sends, for every range and fixture", () => {
    for (const kind of ["ok", "many", "fresh", "empty"] as const) {
      for (const range of ["24h", "7d", "30d"] as const) {
        expect(validSeries(fixtureSeries(kind, range, "Asia/Seoul"), range), `${kind} ${range}`).not.toBeNull();
      }
    }
  });

  it("refuses a reply of the wrong shape, or for another range than the one asked", () => {
    expect(validSeries(usageSeries({ points: [{ start: 1, date: "x", recorded: true, requests: [1], output: [1], total: [1] }] }), "24h")).toBeNull();
    expect(validSeries(usageSeries(), "7d")).toBeNull();
    expect(validSeries(usageSeries({ points: [{ start: 1, date: "2026-10-26", recorded: true, requests: [1, 1, -1], output: [1, 1, 1], total: [1, 1, 1] }] }), "24h")).toBeNull();
  });

  it("drops an answer for a range the viewer has already left, and an answer overtaken by a newer request", () => {
    expect(isCurrentAnswer(1, 1, "24h", "24h")).toBe(true);
    expect(isCurrentAnswer(1, 2, "24h", "7d")).toBe(false);
    expect(isCurrentAnswer(1, 2, "24h", "24h")).toBe(false);
    expect(isCurrentAnswer(2, 2, "24h", "7d")).toBe(false);
  });
});

describe("the activity chart", () => {
  it("draws a stacked bar per hour by model, and a no-data mark for hours before recording", () => {
    const g = chartGeometry(series(), "requests", new SlotMap(), 720);
    expect(g.bars).toHaveLength(24);
    expect(g.bars.filter(b => b.nodata)).toHaveLength(3);
    const drawn = g.bars.filter(b => !b.nodata);
    for (const b of drawn) expect(b.segments.map(s => s.swatch.color)).toEqual([1, 2, 3]);
    // The current hour is unfinished and drawn as such.
    expect(g.bars.filter(b => b.partial).map(b => b.index)).toEqual([23]);
    for (const b of drawn) {
      const top = Math.min(...b.segments.map(s => s.y));
      expect(top).toBeGreaterThanOrEqual(g.top - 0.001);
    }
  });

  it("renders more than eight models individually, past the eighth with a texture over a reused colour", () => {
    const models = Array.from({ length: 12 }, (_, i) => ({ model: `model-${i}`, provider: "openai" }));
    const base = usageSeries();
    const d = series({
      series: models,
      points: base.points.map(p => ({ ...p, requests: models.map(() => 1), output: models.map(() => 2), total: models.map(() => 3) })),
    });
    const slots = new SlotMap();
    const g = chartGeometry(d, "requests", slots, 720);
    expect(g.patterns.map(p => p.id)).toEqual(["model-pattern-8", "model-pattern-9", "model-pattern-10", "model-pattern-11"]);
    const legend = legendRows(d, "requests", slots);
    expect(legend).toHaveLength(12);
    models.forEach((m, i) => expect(legend[i].name).toBe(`${m.model} (OpenAI)`));
    expect(legend[11].swatch.pattern).toBe("model-pattern-11");
    expect(tableView(d, "requests").head).toHaveLength(14);
  });

  it("keeps a model's colour across ranges and refreshes, whatever order the series come in", () => {
    const slots = new SlotMap();
    const a = series();
    chartGeometry(a, "requests", slots, 720);
    const reordered = series({ series: [...a.series].reverse(), points: a.points.map(p => ({ ...p, requests: [...p.requests].reverse(), output: [...p.output].reverse(), total: [...p.total].reverse() })) });
    const legend = legendRows(reordered, "requests", slots);
    expect(legend.find(r => r.name === "claude-opus-5-5")?.swatch.color).toBe(1);
  });

  it("labels its scale on a round number, names every used model with its total and share, and totals the range", () => {
    const d = series();
    const g = chartGeometry(d, "requests", new SlotMap(), 720);
    expect(g.ticks.map(t => t.label)[0]).toBe("0");
    expect(niceMax(37)).toBe(50);
    expect(niceMax(0)).toBe(1);
    const legend = legendRows(d, "requests", new SlotMap());
    expect(legend.map(r => r.name)).toEqual(["claude-opus-5-5", "gpt-6.1-sol (OpenAI)", "gpt-6-luna (OpenAI)"]);
    expect(totalsLine(d)).toEqual({ lead: "Last 24 hours", rest: "500 requests · 24K output tokens · 12M tokens in all · cache hit 96%" });
  });

  it("lists in the legend only the models used inside the range being drawn", () => {
    const base = usageSeries();
    const d = series({ points: base.points.map(p => ({ ...p, requests: [p.requests[0], p.requests[1], 0], output: [p.output[0], p.output[1], 0], total: [p.total[0], p.total[1], 0] })) });
    const legend = legendRows(d, "requests", new SlotMap());
    expect(legend.map(r => r.name)).toEqual(["claude-opus-5-5", "gpt-6.1-sol (OpenAI)"]);
  });

  it("drops from the legend a model whose share of the measure would print as 0%", () => {
    const d = series();
    expect(legendRows(d, "requests", new SlotMap()).map(r => r.name)).toContain("gpt-6-luna (OpenAI)");
    const byTokens = legendRows(d, "total", new SlotMap());
    expect(byTokens.map(r => r.name)).not.toContain("gpt-6-luna (OpenAI)");
    expect(byTokens.map(r => r.value).join(" ")).not.toMatch(/ 0%/);
  });

  it("numbers no legend entry, so fixed colour slots cannot read as a ranking with gaps (audit F-11)", () => {
    for (const r of legendRows(series(), "requests", new SlotMap())) expect(r.name).not.toMatch(/^\d+\./);
  });

  it("reads one hour at a time, and says when the newest one is still going or recording had not started", () => {
    const d = series();
    expect(pointText(d, 23, "requests")).toMatch(/ — 36 requests so far this hour: claude-opus-5-5 33 · gpt-6.1-sol \(OpenAI\) 2 · gpt-6-luna \(OpenAI\) 1$/);
    expect(pointText(d, 0, "requests")).toMatch(/ — no data: recording had not started$/);
    expect(pointText(d, 3, "requests")).toMatch(/ — 16 requests: claude-opus-5-5 13/);
    expect(pointText(d, 3, "output")).toMatch(/ — 1\.2K output tokens: claude-opus-5-5 1K · gpt-6\.1-sol \(OpenAI\) 200$/);
  });

  it("moves through the steps from the keyboard, starting at the newest", () => {
    expect(nextPoint(-1, "ArrowLeft", 24)).toBe(23);
    expect(nextPoint(-1, "ArrowRight", 24)).toBe(23);
    expect(nextPoint(5, "ArrowLeft", 24)).toBe(4);
    expect(nextPoint(23, "ArrowRight", 24)).toBe(23);
    expect(nextPoint(9, "Home", 24)).toBe(0);
    expect(nextPoint(9, "End", 24)).toBe(23);
    expect(nextPoint(9, "Enter", 24)).toBeNull();
  });

  it("offers every bar as a table row, newest first, with 'no data' before recording", () => {
    const t = tableView(series(), "requests");
    expect(t.head).toEqual(["Hour", "claude-opus-5-5", "gpt-6.1-sol (OpenAI)", "gpt-6-luna (OpenAI)", "Total"]);
    expect(t.rows).toHaveLength(24);
    expect(t.rows[0].cells).toEqual(["33", "2", "1", "36"]);
    expect(t.rows[23].cells).toBeNull();
  });

  it("fits the box it is given, at every range, so no range needs a sideways scroll to reach today", () => {
    for (const range of ["24h", "7d", "30d", "90d"] as const) {
      const d = fixtureSeries("ok", range, "Asia/Seoul");
      // A phone-width box. The 7-day range used to force 722 px here and opened scrolled to its
      // start, showing the oldest two days and hiding the newest.
      expect(chartGeometry(d, "requests", new SlotMap(), 326).width, range).toBe(326);
    }
    // Below the floor the plot stops shrinking, so the axis labels can still be placed.
    expect(chartGeometry(fixtureSeries("ok", "7d", "Asia/Seoul"), "requests", new SlotMap(), 120).width).toBe(260);
  });

  it("labels days by their calendar date", () => {
    const week = fixtureSeries("ok", "7d", "Asia/Seoul");
    const g = chartGeometry(week, "requests", new SlotMap(), 360);
    expect(g.width).toBe(360);
    const month = fixtureSeries("ok", "30d", "Asia/Seoul");
    const labels = chartGeometry(month, "requests", new SlotMap(), 720).xLabels.map(l => l.label);
    for (const l of labels) expect(l).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
    expect(tableView(month, "requests").head[0]).toBe("Day");
  });
});

describe("the current rate against the last 7 days", () => {
  const withPace = (perDay: number | null, current: number | null = perDay, days = 7, over: Record<string, unknown> = {}) =>
    series({
      pace: {
        perDay: { requests: perDay ?? 0, output: perDay ?? 0, total: perDay ?? 0 },
        currentPerDay: { requests: current ?? 0, output: current ?? 0, total: current ?? 0 },
        days,
      },
      ...over,
    });

  it("says nothing without a baseline, rather than calling a missing reading steady", () => {
    expect(paceInsight(series({ pace: undefined }), "total")).toBeNull();
    expect(paceInsight(withPace(1000, 1000, 0), "total")).toBeNull();
    expect(paceInsight(withPace(0, 1000), "total")).toBeNull();
  });

  it("compares the figure on screen with its own baseline, never a request count with a token mean", () => {
    const mixed = series({
      pace: {
        perDay: { requests: 100, output: 100_000, total: 1_000_000 },
        currentPerDay: { requests: 100, output: 100_000, total: 3_000_000 },
        days: 7,
      },
    });
    expect(paceInsight(mixed, "requests")!.ratio).toBeCloseTo(0, 5);
    expect(paceInsight(mixed, "total")!.ratio).toBeCloseTo(2, 5);
  });

  it("names whether the current rate is faster or slower, and by how much", () => {
    const faster = paceInsight(withPace(1000, 1500), "total")!;
    expect(faster.text).toBe("50% faster than the last 7 days: 1.5K tokens/day against 1K/day.");
    expect(faster.tone).toBe("problem");
    const slower = paceInsight(withPace(1000, 400), "total")!;
    expect(slower.text).toContain("60% slower than the last 7 days");
    expect(slower.tone).toBe("problem");
  });

  it("calls a rate within 15% steady and one between 15% and 50% watchful", () => {
    expect(paceInsight(withPace(1000, 1100), "total")!.tone).toBe("ok");
    expect(paceInsight(withPace(1000, 1100), "total")!.text).toContain("On pace");
    expect(paceInsight(withPace(1000, 1300), "total")!.tone).toBe("watch");
  });

  it("does not move when the range does, because both figures come from the router", () => {
    // Same pace block on a 24-hour and a 90-day reply: the insight is identical.
    const pace = { perDay: { requests: 10, output: 10, total: 10 }, currentPerDay: { requests: 20, output: 20, total: 20 }, days: 7 };
    const day = series({ range: "24h", pace });
    const ninety = series({ range: "90d", step: "day", pace });
    expect(paceInsight(day, "total")).toEqual(paceInsight(ninety, "total"));
  });
});

describe("x-axis labels", () => {
  const approx = (t: string) => t.length * 6.2;

  it("anchors the oldest and newest label inward, so neither hangs past the viewBox", () => {
    for (const range of ["24h", "7d", "30d", "90d"] as const) {
      const d = fixtureSeries("ok", range, "Asia/Seoul");
      const labels = chartGeometry(d, "requests", new SlotMap(), 720).xLabels;
      for (const l of labels) {
        const want = l.index === 0 ? "start" : l.index === d.points.length - 1 ? "end" : "middle";
        expect(l.anchor, `${range} i=${l.index}`).toBe(want);
      }
    }
  });

  it("never lets two labels overlap, at a wide or a narrow width", () => {
    // 360 px is the case that catches a centred-width assumption: a day slot is about 3.4 px, so
    // labels five steps apart are only 17 px apart while each is about 37 px wide.
    for (const range of ["24h", "7d", "30d", "90d"] as const) {
      for (const width of [720, 360]) {
        const d = fixtureSeries("ok", range, "Asia/Seoul");
        const labels = chartGeometry(d, "requests", new SlotMap(), width).xLabels;
        const spans = labels.map(l => {
          const w = approx(l.label);
          return l.anchor === "end" ? [l.x - w, l.x] : l.anchor === "start" ? [l.x, l.x + w] : [l.x - w / 2, l.x + w / 2];
        });
        for (let i = 1; i < spans.length; i++) {
          expect(spans[i][0], `${range} @${width}: "${labels[i - 1].label}" overlaps "${labels[i].label}"`)
            .toBeGreaterThanOrEqual(spans[i - 1][1]);
        }
      }
    }
  });
});
