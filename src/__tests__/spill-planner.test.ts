import { describe, expect, it } from "vitest";
import {
  SpillPlanner, cappedSeat, claudeShare, resolveSpillPlannerConfig, spillClassOf, WEEK_MS, type PlannerSeat,
} from "../proxy/spill-planner.js";
import { decideOllamaFallback, type ResolvedOllamaFallbackConfig } from "../providers/ollama/fallback-policy.js";

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 17, 12);
/** Flat demand: `perHour` cost-weighted tokens every hour. */
const flat = (perHour: number) => (from: number, to: number) => Math.max(0, to - from) / H * perHour;

describe("claudeShare", () => {
  it("is 1 when the seats cover the forecast", () => {
    const seats: PlannerSeat[] = [{ id: "seat-1", remaining: 500, resetAt: NOW + 24 * H, weekly: 1000 }];
    expect(claudeShare({ now: NOW, seats, forecast: flat(5) }).share).toBe(1);
  });

  it("binds just before the next refill: one seat left, two more back in 10 h", () => {
    // 100 left; demand 20/h; two seats refill 200 each in 10 h; the last one resets in 6 days.
    const seats: PlannerSeat[] = [
      { id: "seat-1", remaining: 100, resetAt: NOW + 144 * H, weekly: 1000 },
      { id: "seat-2", remaining: 0, resetAt: NOW + 10 * H, weekly: 2000 },
      { id: "seat-3", remaining: 0, resetAt: NOW + 10 * H, weekly: 2000 },
    ];
    const plan = claudeShare({ now: NOW, seats, forecast: flat(20) });
    expect(plan.bindingAt).toBe(NOW + 10 * H);
    expect(plan.share).toBeCloseTo(100 / 200);
  });

  it("a refill counts only after it lands, and a rolled window reads full", () => {
    const seats: PlannerSeat[] = [{ id: "seat-1", remaining: 0, resetAt: NOW - H, weekly: 1000 }];
    const plan = claudeShare({ now: NOW, seats, forecast: flat(1) });
    expect(plan.share).toBe(1);
  });

  it("refuses to plan on an unknown quota", () => {
    const seats: PlannerSeat[] = [{ id: "seat-1", remaining: null, resetAt: NOW + H, weekly: 10 }];
    const plan = claudeShare({ now: NOW, seats, forecast: flat(100) });
    expect(plan.share).toBe(1);
    expect(plan.reason).toMatch(/unknown/);
  });

  it("looks past the week only as far as the horizon", () => {
    const seats: PlannerSeat[] = [{ id: "seat-1", remaining: 10, resetAt: NOW + 2 * WEEK_MS, weekly: 1000 }];
    expect(claudeShare({ now: NOW, seats, forecast: flat(1), horizonMs: 5 * H }).share).toBe(1);
    expect(claudeShare({ now: NOW, seats, forecast: flat(1), horizonMs: 20 * H }).share).toBeCloseTo(0.5);
  });
});

describe("cappedSeat", () => {
  it("counts only what the operator's weekly cap lets the router spend", () => {
    // 1000 a week, 47% used, capped at 70%: 230 left to spend, 700 a week after the reset.
    const s = cappedSeat(530, 1000, 70);
    expect(s.weekly).toBeCloseTo(700);
    expect(s.remaining).toBeCloseTo(230);
  });
  it("leaves nothing on a seat already past its cap, and an uncapped seat alone", () => {
    expect(cappedSeat(200, 1000, 70).remaining).toBe(0);
    expect(cappedSeat(530, 1000, 100)).toEqual({ remaining: 530, weekly: 1000 });
  });
  it("keeps what is unknown unknown", () => {
    expect(cappedSeat(null, 1000, 70)).toEqual({ remaining: null, weekly: 700 });
    // Without the seat's size the capped-off part cannot be told either.
    expect(cappedSeat(530, null, 70)).toEqual({ remaining: null, weekly: null });
    expect(cappedSeat(530, null, 100)).toEqual({ remaining: 530, weekly: null });
  });
});

describe("spillClassOf", () => {
  it("keeps frontier and opus whatever else is said, and demotes marked or short sonnet", () => {
    expect(spillClassOf("claude-fable-5-2", undefined, "low")).toBe("frontier");
    expect(spillClassOf("claude-opus-5-5", undefined, "low")).toBe("opus");
    expect(spillClassOf("claude-sonnet-5-5", undefined, "low")).toBe("haiku");
    expect(spillClassOf("claude-sonnet-5-5")).toBe("sonnet");
    expect(spillClassOf("something-else")).toBe("opus");
  });
});

describe("config", () => {
  it("is off by default and protects frontier", () => {
    const c = resolveSpillPlannerConfig(undefined);
    expect(c.enabled).toBe(false);
    expect(c.protect).toEqual(["frontier"]);
  });
  it("drops bad fields", () => {
    const c = resolveSpillPlannerConfig({ enabled: true, enforce: true, protect: ["opus", "bogus"], band: 7, startBelow: 0.9, stopAbove: 0.5 });
    expect(c).toMatchObject({ enabled: true, enforce: true, protect: ["opus"], band: 0.1, startBelow: 0.9, stopAbove: 0.9 });
  });
});

function planner(opts: { remaining: number; perHour: number; enforce?: boolean; ready?: boolean }) {
  let now = NOW;
  const p = new SpillPlanner(resolveSpillPlannerConfig({ enabled: true, enforce: opts.enforce ?? true }), {
    now: () => now,
    seats: () => [
      { id: "seat-1", remaining: opts.remaining, resetAt: NOW + 144 * H, weekly: 10 * opts.remaining },
      { id: "seat-2", remaining: 0, resetAt: NOW + 10 * H, weekly: 10 * opts.remaining },
    ],
    forecast: flat(opts.perHour),
    fallbackReady: () => opts.ready ?? true,
  });
  return { p, advance: (ms: number) => { now += ms; } };
}

describe("SpillPlanner", () => {
  it("does nothing while the seats cover the forecast", () => {
    const { p } = planner({ remaining: 1000, perHour: 10 });
    p.update();
    expect(p.snapshot().spilling).toBe(false);
    expect(p.shouldSpill("claude-haiku-5-5", "s1")).toBe(false);
  });

  it("moves the most expendable busy session out first and never a protected one", () => {
    // Target: half of a 100/h forecast.
    const { p, advance } = planner({ remaining: 500, perHour: 100 });
    p.update();
    expect(p.snapshot().spilling).toBe(true);
    // Sessions join while there is room.
    for (const [id, model] of [["f", "claude-fable-5-2"], ["o", "claude-opus-5-5"], ["s", "claude-sonnet-5-5"]] as const) {
      expect(p.shouldSpill(model, id)).toBe(false);
    }
    // Each spends 40/h: 120/h on Claude against a target of 50.
    for (let i = 0; i < 12; i++) {
      advance(5 * 60_000);
      p.observe("f", "claude-fable-5-2", 40 / 12, "claude");
      p.observe("o", "claude-opus-5-5", 40 / 12, "claude");
      p.observe("s", "claude-sonnet-5-5", 40 / 12, "claude");
    }
    p.update();
    expect(p.shouldSpill("claude-sonnet-5-5", "s")).toBe(true);
    expect(p.shouldSpill("claude-opus-5-5", "o")).toBe(true);
    expect(p.shouldSpill("claude-fable-5-2", "f")).toBe(false);
    expect(p.snapshot().moves.toFallback).toBe(2);
  });

  it("a new opus session outranks a sonnet one already on Claude", () => {
    const { p, advance } = planner({ remaining: 500, perHour: 100 });
    p.update();
    expect(p.shouldSpill("claude-sonnet-5-5", "s")).toBe(false);
    for (let i = 0; i < 12; i++) { advance(5 * 60_000); p.observe("s", "claude-sonnet-5-5", 80 / 12, "claude"); }
    p.update();
    // Over target already: sonnet would go out on the next update, but a new opus session takes its place now.
    expect(p.shouldSpill("claude-opus-5-5", "o")).toBe(false);
    expect(p.shouldSpill("claude-sonnet-5-5", "s")).toBe(true);
  });

  it("holds a session on Claude when the fallback could not take it", () => {
    const { p, advance } = planner({ remaining: 500, perHour: 100 });
    p.update();
    p.shouldSpill("claude-sonnet-5-5", "s");
    for (let i = 0; i < 12; i++) { advance(5 * 60_000); p.observe("s", "claude-sonnet-5-5", 200 / 12, "claude"); }
    p.update();
    expect(p.shouldSpill("claude-sonnet-5-5", "s")).toBe(true);
    // Too large for the fallback: served by Claude anyway.
    p.observe("s", "claude-sonnet-5-5", 10, "claude");
    p.update();
    expect(p.shouldSpill("claude-sonnet-5-5", "s")).toBe(false);
  });

  it("a Claude answer already in flight when the session moved does not pull it back", () => {
    const { p, advance } = planner({ remaining: 500, perHour: 100 });
    p.update();
    p.shouldSpill("claude-sonnet-5-5", "s");
    for (let i = 0; i < 12; i++) { advance(5 * 60_000); p.observe("s", "claude-sonnet-5-5", 200 / 12, "claude"); }
    p.update();
    // Moved; the stream it started before finishes on Claude.
    p.observe("s", "claude-sonnet-5-5", 10, "claude");
    expect(p.shouldSpill("claude-sonnet-5-5", "s")).toBe(true);
  });

  it("spills nothing while the fallback is not ready", () => {
    const { p } = planner({ remaining: 500, perHour: 100, ready: false });
    p.update();
    expect(p.snapshot()).toMatchObject({ spilling: false, fallbackReady: false });
  });

  it("never moves a session out on a request carrying auto-mode safeguards", () => {
    // The safeguards request itself must reach Anthropic; it also must not
    // count as the session's request on the fallback lane...
    const { p, advance } = planner({ remaining: 500, perHour: 100 });
    p.update();
    p.shouldSpill("claude-sonnet-5-5", "s");
    for (let i = 0; i < 12; i++) { advance(5 * 60_000); p.observe("s", "claude-sonnet-5-5", 200 / 12, "claude"); }
    p.update();
    const movesBefore = p.snapshot().moves.toFallback;
    expect(p.shouldSpill("claude-sonnet-5-5", "s", undefined, undefined, true)).toBe(false);
    expect(p.judge("claude-sonnet-5-5", "s", undefined, undefined, true)).toBe(false);
    expect(p.snapshot().moves.toFallback).toBe(movesBefore);
    // ...while the same session's ordinary request still spills.
    expect(p.shouldSpill("claude-sonnet-5-5", "s")).toBe(true);
  });

  it("starts under 70% of the forecast and stops at 80%", () => {
    // 1000 of demand before the only reset, so share = remaining / 1000.
    let remaining = 840;
    const p = new SpillPlanner(resolveSpillPlannerConfig({ enabled: true, enforce: true }), {
      now: () => NOW,
      seats: () => [{ id: "seat-1", remaining, resetAt: NOW + 10 * H, weekly: 1e6 }],
      forecast: flat(100),
    });
    const at = (r: number) => { remaining = r; p.update(); return p.snapshot().spilling; };
    expect(at(840)).toBe(false); // short, but far from the wall: the seats still serve
    expect(at(700)).toBe(false);
    expect(at(690)).toBe(true);
    expect(at(790)).toBe(true); // hysteresis
    expect(at(800)).toBe(false);
  });

  /** Claude spends 10/h against a target of 50/h, with these sessions on the fallback. */
  function withParked(rates: Record<string, [model: string, perHour: number]>, movesPerMinute = 2) {
    let now = NOW;
    const p = new SpillPlanner(resolveSpillPlannerConfig({ enabled: true, enforce: true, movesPerMinute }), {
      now: () => now,
      seats: () => [{ id: "seat-1", remaining: 500, resetAt: NOW + 10 * H, weekly: 1e6 }],
      forecast: flat(100),
    });
    p.update();
    // One observation of rate/3 reads as `rate` an hour (20-minute decay constant).
    p.observe("on-claude", "claude-opus-5-5", 10 / 3, "claude");
    for (const [id, [model, perHour]] of Object.entries(rates)) p.observe(id, model, perHour / 3, "fallback");
    return { p, advance: (ms: number) => { now += ms; } };
  }

  it("brings back the sessions that fit when the first in line does not", () => {
    const { p } = withParked({ big: ["claude-opus-5-5", 90], mid: ["claude-sonnet-5-5", 20], small: ["claude-haiku-5-5", 5] });
    p.update();
    const s = p.snapshot();
    expect(s.sessions).toMatchObject({ opus: { fallback: 1 }, sonnet: { claude: 1, fallback: 0 }, haiku: { claude: 1, fallback: 0 } });
    expect(s.moves.toClaude).toBe(2);
    expect(s.claudePerHour).toBeLessThanOrEqual(s.targetPerHour! * 0.9);
  });

  it("fills Claude to the band's lower edge, not to the target", () => {
    // Room to the target is 40/h, to the lower edge 35/h.
    const { p } = withParked({ s: ["claude-sonnet-5-5", 38] });
    p.update();
    expect(p.snapshot().sessions.sonnet).toEqual({ claude: 0, fallback: 1 });
  });

  it("does not spend the move budget on a session it skips", () => {
    const { p } = withParked({ big: ["claude-opus-5-5", 90], mid: ["claude-sonnet-5-5", 20], small: ["claude-haiku-5-5", 5] }, 1);
    p.update();
    // The one move goes to the most important session that fits.
    expect(p.snapshot().sessions).toMatchObject({ sonnet: { claude: 1 }, haiku: { claude: 0, fallback: 1 } });
  });

  it("names the sessions waiting on the fallback and whether each fits the room", () => {
    const { p } = withParked({ "big-session-id": ["claude-opus-5-5", 90], small: ["claude-haiku-5-5", 5] });
    expect(p.snapshot().waiting).toEqual([
      { session: "big-sess", cls: "opus", perHour: expect.closeTo(90), fits: false },
      { session: "small", cls: "haiku", perHour: expect.closeTo(5), fits: true },
    ]);
  });

  it("observe-only judges but never spills", () => {
    const { p, advance } = planner({ remaining: 500, perHour: 100, enforce: false });
    p.update();
    p.shouldSpill("claude-sonnet-5-5", "s");
    for (let i = 0; i < 12; i++) { advance(5 * 60_000); p.observe("s", "claude-sonnet-5-5", 200 / 12, "claude"); }
    p.update();
    expect(p.judge("claude-sonnet-5-5", "s")).toBe(true);
    expect(p.shouldSpill("claude-sonnet-5-5", "s")).toBe(false);
  });
});

describe("decideOllamaFallback with the planner", () => {
  const config: ResolvedOllamaFallbackConfig = {
    baseUrl: "http://x.invalid", apiKeyEnv: "K", minWaitSeconds: 0, model: "fb", tierMap: {}, tierEffort: {},
    contextTokens: 1_000, keyRequired: false, autoTierMap: false, spill: null,
  };
  const base = {
    config, claudeModel: "claude-opus-5-5", anthropicAvailable: () => true, poolWaitSeconds: () => 0,
    estimatedPromptTokens: 10, apiKey: () => "k",
  };
  it("spills a planned session while Claude could still serve", () => {
    expect(decideOllamaFallback({ ...base, plannedSpill: () => true })).toMatchObject({ use: true, spill: true });
    expect(decideOllamaFallback({ ...base, plannedSpill: () => false })).toMatchObject({ use: false, reason: "anthropic-available" });
  });
  it("still refuses a planned session too large for the fallback", () => {
    expect(decideOllamaFallback({ ...base, estimatedPromptTokens: 5_000, plannedSpill: () => true }))
      .toMatchObject({ use: false, reason: "too-large" });
  });
});
