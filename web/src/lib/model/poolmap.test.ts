import { describe, expect, it } from "vitest";
import { account, health, perfSnapshot, perfStat } from "../../../fixtures/health";
import { accountsView } from "./accounts";
import { validPerf, validSeverity, type HealthView } from "./health";
import { arcPath, barbCount, barbStep, flowWidth, poolMapView, sheetSize, wedgePath, withFit } from "./poolmap";

const NOW = 1_800_000_000_000;

function mapOf(doc: Record<string, unknown>) {
  const h = doc as unknown as HealthView;
  const sev = validSeverity(h.severity);
  const perf = validPerf(h.performance);
  return { view: poolMapView(accountsView(h, sev, perf, NOW), perf), rows: accountsView(h, sev, perf, NOW).rows };
}

const reading = (five: number, seven: number) => ({
  status: "allowed", fiveHourUtil: five, fiveHourReset: NOW / 1000 + 3600, fiveHourReported: true,
  sevenDayUtil: seven, sevenDayReset: NOW / 1000 + 86_400, claim: "", plan: "", requestsLimit: 0, lastUpdated: NOW - 1000,
});

describe("pool map", () => {
  it("draws one station per seat, in the Accounts table's order", () => {
    const doc = health([
      account({ id: "seat-2", rateLimits: reading(0.1, 0.2) }, NOW),
      account({ id: "seat-1", rateLimits: reading(0.3, 0.4) }, NOW),
    ], {}, NOW);
    const { view, rows } = mapOf(doc);
    expect(view.stations.map(s => s.id)).toEqual(rows.filter(r => r.kind === "seat").map(r => r.id));
  });

  it("prints the same 7-day percentage the table does, and keeps a continuous sweep", () => {
    const { view } = mapOf(health([account({ id: "seat-1", rateLimits: reading(0.18, 0.414) }, NOW)], {}, NOW));
    const s = view.stations[0];
    expect(s.sevenDay).toMatchObject({ kind: "reading", pct: 41 });
    expect(s.sevenDay.kind === "reading" && s.sevenDay.sweep).toBeCloseTo(0.41, 5);
  });

  it("marks a seat with no reading as no reading, never as 0%", () => {
    const { view } = mapOf(health([account({ id: "seat-1" }, NOW)], {}, NOW));
    const s = view.stations[0];
    expect(s.sevenDay.kind).toBe("none");
    expect(s.fiveHour.kind).toBe("none");
    expect(s.label).toContain("7-day no reading");
    expect(s.label).not.toMatch(/\b0%/);
  });

  it("reads last-hour load as no reading when the router sent no performance block", () => {
    const { view } = mapOf(health([account({ id: "seat-1", rateLimits: reading(0.1, 0.1) }, NOW)], { performance: undefined }, NOW));
    expect(view.stations[0].requests).toBeNull();
    expect(view.stations[0].flow).toMatchObject({ hairline: true, unknown: true });
    expect(view.stations[0].barbs).toBe(0);
    expect(view.barbStep).toBeNull();
  });

  it("weights flow lines by last-hour requests: a hairline at zero, the busiest seat widest", () => {
    const perf = perfSnapshot({ accounts: { "seat-1": perfStat({ requests: 80 }), "seat-2": perfStat({ requests: 0 }) } });
    const { view } = mapOf(health([
      account({ id: "seat-1", rateLimits: reading(0.1, 0.1) }, NOW),
      account({ id: "seat-2", rateLimits: reading(0.1, 0.1) }, NOW),
    ], { performance: perf }, NOW));
    expect(view.stations[0].flow.hairline).toBe(false);
    expect(view.stations[1].flow).toMatchObject({ hairline: true, width: 1, unknown: false });
    expect(view.stations[0].flow.width).toBeGreaterThan(view.stations[1].flow.width);
  });

  it("rings a cooling seat in the problem tone", () => {
    const doc = health([account({ id: "seat-1", rateLimits: reading(0.2, 1), modelCooldowns: {} }, NOW)], {}, NOW);
    const { view } = mapOf(doc);
    expect(view.stations[0].ring).toBe("problem");
  });

  it("lists fallback providers apart from the seats", () => {
    const doc = health([account({ id: "seat-1", rateLimits: reading(0.1, 0.1) }, NOW)], {
      ollamaFallback: { enabled: true, model: "m", requests: 1, errors: 0, lastServedAt: 0, keyRequired: false, keyPresent: false },
    }, NOW);
    const { view } = mapOf(doc);
    expect(view.stations).toHaveLength(1);
    expect(view.fallbacks.map(f => f.id)).toEqual(["Ollama Cloud"]);
  });
});

describe("pool map geometry", () => {
  it("picks a round barb step so the busiest seat has at most five barbs", () => {
    expect(barbStep(54)).toBe(20);
    expect(barbStep(5)).toBe(1);
    expect(barbStep(480)).toBe(100);
    expect(barbCount(54, 20)).toBe(3);
    expect(barbCount(0, 20)).toBe(0);
    expect(barbCount(10_000, 20)).toBe(5);
    expect(barbCount(null, 20)).toBe(0);
  });

  it("draws nothing at 0, a whole circle at 100%, and a large arc past half", () => {
    expect(wedgePath(0, 0, 10, 0)).toBe("");
    expect(wedgePath(0, 0, 10, 1)).toContain("A10 10 0 1 1 0 10");
    expect(wedgePath(0, 0, 10, 0.75)).toContain(" 0 1 1 ");
    expect(wedgePath(0, 0, 10, 0.25)).toContain(" 0 0 1 10 0 Z");
    expect(arcPath(0, 0, 10, 0)).toBe("");
    expect(arcPath(0, 0, 10, 1)).toMatch(/^M0 -10 A10 10 0 1 1/);
  });

  it("grows flow width with the square root of the load", () => {
    expect(flowWidth(0, 100)).toEqual({ width: 1, hairline: true });
    expect(flowWidth(100, 100).width).toBeCloseTo(6, 5);
    expect(flowWidth(25, 100).width).toBeCloseTo(1.5 + 4.5 * 0.5, 5);
  });
});

describe("the sheet filling the card it is drawn in", () => {
  const two = () => mapOf(health([
    account({ id: "seat-1", rateLimits: reading(0.1, 0.2) }, NOW),
    account({ id: "seat-2", rateLimits: reading(0.3, 0.4) }, NOW),
  ], {}, NOW)).view;

  it("keeps the natural pitch when no box is known, and when the box is shorter than the sheet", () => {
    const natural = sheetSize(2, false, null);
    expect(sheetSize(2, false, { width: 720, height: 10 })).toEqual(natural);
    expect(sheetSize(2, false, { width: 0, height: 900 })).toEqual(natural);
  });

  it("spreads the stations to fill a taller box, and never past 2.4x the natural pitch", () => {
    const natural = sheetSize(2, false, null);
    const tall = sheetSize(2, false, { width: 600, height: 600 });
    expect(tall.pitch).toBeGreaterThan(natural.pitch);
    expect(tall.height).toBeGreaterThan(natural.height);
    const huge = sheetSize(2, false, { width: 600, height: 100_000 });
    expect(huge.pitch).toBeCloseTo(natural.pitch * 2.4, 5);
  });

  it("re-lays out the same stations, in the same order, with the same figures", () => {
    const before = two();
    const after = withFit(before, { width: 600, height: 800 });
    expect(after.stations.map(s => s.id)).toEqual(before.stations.map(s => s.id));
    expect(after.stations.map(s => s.sevenDay)).toEqual(before.stations.map(s => s.sevenDay));
    expect(after.stations.map(s => s.state)).toEqual(before.stations.map(s => s.state));
    // Only the geometry moved: the stations are further apart and the sheet is taller.
    expect(after.stations[1]!.y - after.stations[0]!.y).toBeGreaterThan(before.stations[1]!.y - before.stations[0]!.y);
    expect(after.height).toBeGreaterThan(before.height);
    expect(after.stations[0]!.flow.d).not.toBe(before.stations[0]!.flow.d);
  });

  it("is a no-op when the box already matches the natural sheet", () => {
    const before = two();
    const wide = withFit(before, { width: before.width, height: 1 });
    expect(wide).toBe(before);
  });
});
