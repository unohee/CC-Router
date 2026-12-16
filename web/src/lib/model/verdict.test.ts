import { describe, expect, it } from "vitest";
import { account, fixtureHealth, FIXTURE_STATES, health, inMin, NO_LIMITS } from "../../../fixtures/health";
import { validSeverity } from "./health";
import { headerMeta, outageText, sinceLine, updatedText } from "./page";
import { stripView } from "./verdict";

const strip = (doc: Record<string, unknown>) => stripView(validSeverity(doc.severity));

describe("the status strip", () => {
  it("is quiet when the pool is healthy: a tick and one sentence", () => {
    expect(strip(health([account({ id: "a" }), account({ id: "b" })]))).toEqual({
      level: "ok", tone: "ok", glyph: "✓", verdict: "All 2 accounts healthy", reasons: [],
    });
  });

  it("says Watch, with the reasons, when an account runs hot", () => {
    const s = strip(health([account({ id: "a" }), account({
      id: "seat-2", rateLimits: { ...NO_LIMITS, fiveHourUtil: 0.84, fiveHourReset: inMin(30), lastUpdated: Date.now() },
    })]));
    expect(s).toMatchObject({ level: "watch", tone: "watch", glyph: "▲", verdict: "Watch", reasons: ["seat-2 5h 84%"] });
  });

  it("says Problem, worst first, when an account is cooling, and counts the 429s", () => {
    const rejected = Array.from({ length: 3 }, (_, i) => ({ ts: Date.now() - i * 1000, accountId: "rigel", model: "-", type: "error", statusCode: 429 }));
    const s = strip(health([
      account({ id: "rigel", coolingUntil: Date.now() + 240_000 }),
      account({ id: "lyra", rateLimits: { ...NO_LIMITS, fiveHourUtil: 0.96, fiveHourReset: inMin(30), lastUpdated: Date.now() } }),
    ], { recentLogs: rejected }));
    expect(s).toMatchObject({ level: "problem", tone: "problem", glyph: "■", verdict: "Problem" });
    expect(s.reasons.join(" · ")).toMatch(/^rigel cooling \d+m · lyra 5h 96% · 429 ×3 in 5m$/);
  });

  it("does not claim health it was not told of: a missing or malformed verdict reads as unknown", () => {
    for (const severity of [undefined, null, "ok", { pool: "fine" },
      { pool: "ok", headline: "x", reasons: [], accounts: [{ id: "a", rung: "__proto__", state: "ok" }], thresholds: { watch: 0.8, problem: 0.95 } },
      { pool: "ok", headline: "x", reasons: [3], accounts: [], thresholds: { watch: 0.8, problem: 0.95 } },
      { pool: "ok", headline: "x", reasons: [], accounts: [], thresholds: { watch: "0.8", problem: 0.95 } },
    ]) {
      expect(strip({ ...health([account()]), severity }), JSON.stringify(severity)).toMatchObject({ level: "unknown", glyph: "?", verdict: "Status unknown" });
    }
  });

  it("has a verdict for every fixture state the e2e suite renders, and none for an unreachable router", () => {
    for (const state of FIXTURE_STATES) {
      const doc = fixtureHealth(state);
      if (state === "unreachable") { expect(doc).toBeNull(); continue; }
      const level = strip(doc as Record<string, unknown>).level;
      const expected = state === "healthy" || state === "no-reading" ? "ok" : state;
      expect(level, state).toBe(expected);
    }
  });
});

describe("page lines", () => {
  it("keeps the counters since start to one line, with the error rate when there are requests", () => {
    expect(sinceLine(health([account()]))).toBe(
      "Since the router started: 200 requests · 5 errors (2.5%) · input 93 · output 12.3K · cache read 451K · 3 token refreshes");
    const idle = sinceLine(health([account()], { totalRequests: 0, totalErrors: 0, totalRefreshes: 1 }));
    expect(idle).toContain("0 requests · 0 errors ·");
    expect(idle).not.toContain("%");
    expect(idle).toMatch(/1 token refresh$/);
  });

  it("says where the router sends traffic and how long it has been up", () => {
    expect(headerMeta(health([]))).toBe("standalone → https://api.anthropic.com · up 2h 0m");
  });

  it("says plainly when the router cannot be reached, and how old the data on screen is", () => {
    const now = Date.now();
    expect(outageText("socket hang up", 0, now)).toBe("Can't reach the router (socket hang up).");
    expect(outageText("the router answered HTTP 503", now - 65_000, now)).toBe("Can't reach the router (the router answered HTTP 503). Showing data from 1m ago.");
    expect(updatedText(0, now)).toBe("");
    expect(updatedText(now - 3000, now)).toBe("updated 3s ago");
  });
});
