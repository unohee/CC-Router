import { describe, expect, it } from "vitest";
import { SCENARIOS } from "./fallback/scenarios.js";
import { simulate, type PolicyName, type SimResult } from "./fallback/sim.js";
import { SIMULATION_MS } from "./balance/sim.js";

// The fallback simulator (fallback/sim.ts) runs the router's spill planner and
// fallback decision over a week of synthetic traffic in every scenario of
// fallback/scenarios.ts. These are the properties the planner must keep; the
// full matrix is in docs/fallback/simulation.md.

const SEEDS = [0, 1, 2];
const memo = new Map<string, SimResult[]>();
function runs(name: string, policy: PolicyName): SimResult[] {
  const key = `${name}/${policy}`;
  if (!memo.has(key)) {
    const sc = SCENARIOS.find(s => s.name === name)!;
    memo.set(key, SEEDS.map(k => simulate({ ...sc, seed: sc.seed * 100 + k }, policy)));
  }
  return memo.get(key)!;
}
const mean = (rs: SimResult[], f: (r: SimResult) => number) => rs.reduce((a, r) => a + f(r), 0) / rs.length;

describe("the spill planner in simulation", () => {
  it.each(["healthy", "quiet-after-reset", "five-hour"])("changes nothing when the seats suffice: %s", name => {
    const [planned, reactive] = [runs(name, "planner"), runs(name, "reactive")];
    expect(mean(planned, r => r.spilled)).toBe(0);
    expect(mean(planned, r => r.claudeShare.opus)).toBeCloseTo(mean(reactive, r => r.claudeShare.opus), 6);
  }, SIMULATION_MS);

  it.each(["deficit-week", "one-seat-left", "all-spent", "burst-day", "ollama-outage", "large-context", "seat-loss"])(
    "keeps frontier on Claude longer and the pool dark for less: %s", name => {
      const [planned, reactive] = [runs(name, "planner"), runs(name, "reactive")];
      expect(mean(planned, r => r.claudeShare.frontier)).toBeGreaterThan(mean(reactive, r => r.claudeShare.frontier) + 0.08);
      expect(mean(planned, r => r.frontierOffHours)).toBeLessThan(mean(reactive, r => r.frontierOffHours) * 0.6);
      expect(mean(planned, r => r.blackoutHours)).toBeLessThan(mean(reactive, r => r.blackoutHours) * 0.6);
      // Never at the price of more waiting than a few hours.
      expect(mean(planned, r => r.unservedHours)).toBeLessThan(mean(reactive, r => r.unservedHours) + 3);
    }, SIMULATION_MS);

  it("spills nothing for a forecast that only runs high", () => {
    const planned = runs("forecast-high", "planner");
    expect(mean(planned, r => r.spilled)).toBe(0);
    expect(mean(planned, r => r.usd.ollama)).toBe(0);
  }, SIMULATION_MS);

  it("strands no quota at a reset", () => {
    for (const sc of SCENARIOS) expect(mean(runs(sc.name, "planner"), r => r.stranded)).toBeLessThanOrEqual(mean(runs(sc.name, "reactive"), r => r.stranded) + 1);
  }, SIMULATION_MS);

  it("leaves OpenGateway's small balance to real outages", () => {
    const planned = runs("ollama-outage", "planner");
    const reactive = runs("ollama-outage", "reactive");
    expect(mean(planned, r => r.usd.opengateway)).toBeLessThanOrEqual(mean(reactive, r => r.usd.opengateway) + 1.5);
  }, SIMULATION_MS);

  it("stops spilling when the fallback has no money to take it", () => {
    expect(mean(runs("credit-low", "planner"), r => r.spilled)).toBeLessThan(30e6);
  }, SIMULATION_MS);
});
