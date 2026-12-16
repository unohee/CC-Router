import { describe, expect, it } from "vitest";
import { perfSnapshot, perfStat } from "../../../fixtures/health";
import { validPerf } from "./health";
import { perfCardView } from "./lasthour";

const card = (p: unknown) => perfCardView(validPerf(p));

describe("dashboard last hour", () => {
  it("shows requests, error rate, finish p50 and p95 and output speed for the pool", () => {
    const k = card(perfSnapshot()).kpis;
    expect(k.map(x => x.label)).toEqual(["Requests", "Error rate", "Finish p50", "Finish p95", "Output speed"]);
    expect(k.map(x => x.value)).toEqual(["40", "2.5%", "12.4 s", "31.0 s", "61 tok/s"]);
    expect(k[0].sub).toBe("38 finished");
    expect(k[1].sub).toBe("1 error · 1× 429");
    expect(k[4].sub).toBe("median, wait included");
  });

  it("says 'no reading', never zero, for a figure the router has not measured", () => {
    const empty = perfStat({ requests: 0, errors: 0, rateLimited: 0, errorRate: null, completed: 0, p50Ms: null, p95Ms: null, outputTokensPerSecond: null });
    const v = card(perfSnapshot({ pool: empty, accounts: {}, models: {} }));
    expect(v.kpis[0].value).toBe("0");
    for (const k of v.kpis.slice(1)) {
      expect(k.value).toBeNull();
      expect(k.sub).toBe("");
    }
    expect(v.models).toEqual([]);
    expect(v.empty).toBe("No requests in the last hour.");
  });

  it("says how much of the hour it has seen after a restart", () => {
    expect(card(perfSnapshot({ observedMs: 12 * 60_000 })).summary).toBe("only 12m observed — the router restarted within the hour");
    expect(card(perfSnapshot()).summary).toBe("rolling, kept in memory");
  });

  it("keeps the page whole when the router sends no performance figures", () => {
    for (const p of [undefined, { pool: "broken" }, perfSnapshot({ models: { x: { requests: "1" } } })]) {
      const v = card(p);
      expect(v.summary).toBe("this router does not report it");
      expect(v.kpis).toEqual([{ label: "Requests", value: null, sub: "", tip: "" }]);
      expect(v.models).toEqual([]);
    }
  });

  it("lists each model's figures, busiest first, and marks errors with a symbol, not colour alone", () => {
    const v = card(perfSnapshot({
      models: {
        "claude-sonnet-5-5": perfStat({ requests: 10, errors: 2, rateLimited: 0, errorRate: 0.2 }),
        "claude-opus-5-5": perfStat({ requests: 30, errors: 0, rateLimited: 0, errorRate: 0 }),
        "claude-haiku-5-5": perfStat({ requests: 10, errors: 1, rateLimited: 1, errorRate: 0.1, p50Ms: null, p95Ms: null, outputTokensPerSecond: null }),
      },
    }));
    expect(v.models.map(m => m.model)).toEqual(["claude-opus-5-5", "claude-haiku-5-5", "claude-sonnet-5-5"]);
    const [opus, haiku, sonnet] = v.models;
    expect(opus).toMatchObject({ errors: "0", mark: null });
    expect(sonnet).toMatchObject({ errors: "2 · 20%", mark: { glyph: "■", tone: "problem" } });
    expect(haiku).toMatchObject({ errors: "1 · 10%", mark: { glyph: "▲", tone: "watch" }, p50: "–", p95: "–", speed: "–" });
  });
});
