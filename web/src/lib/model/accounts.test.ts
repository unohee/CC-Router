import { describe, expect, it } from "vitest";
import { computeSeverity, windowReading } from "../../../../src/proxy/severity";
import { account, health, inMin, NO_LIMITS, perfSnapshot } from "../../../fixtures/health";
import { accountsView, type AccountRow, type FallbackRow, type SeatRow } from "./accounts";
import { validPerf, validSeverity, type HealthView } from "./health";
import type { WindowView } from "./windows";

function view(doc: Record<string, unknown>, now = Date.now()) {
  const h = doc as HealthView;
  return accountsView(h, validSeverity(h.severity), validPerf(h.performance), now);
}
const seat = (r: AccountRow) => r as SeatRow;
const fallback = (r: AccountRow) => r as FallbackRow;
const words = (w: WindowView) => (w.kind === "reading" ? [`${w.pct}%`, w.mark?.text ?? "", ...w.notes.map(n => n.text)] : [w.note]).join(" ");

describe("accounts table", () => {
  it("shows Codex quotas and the Ollama monthly credit balance in the same table", () => {
    const v = view(health([account({
      id: "codex", provider: "openai_subscription",
      rateLimits: { ...NO_LIMITS, fiveHourUtil: 0.23, sevenDayUtil: 0.67, fiveHourReset: inMin(60), sevenDayReset: inMin(3000), lastUpdated: Date.now(), plan: "pro" },
    })], {
      ollamaFallback: {
        enabled: true, ready: true, keyRequired: true, keyPresent: true, model: "deepseek-v4-pro", requests: 4, errors: 0,
        quota: { status: "known", source: "https://ollama.com/api/balance", checkedAt: Date.now() - 30_000, balance: { includedUsd: 273.04, allowanceUsd: 300, purchasedUsd: 5 }, resetsAt: Date.now() + 86_400_000 },
      },
    }));
    const [codex, ollama] = v.rows;
    expect(seat(codex).provider).toBe("Codex · pro");
    expect(words(seat(codex).fiveHour)).toContain("23%");
    expect(words(seat(codex).sevenDay)).toContain("67%");
    const o = fallback(ollama);
    expect(o.id).toBe("Ollama Cloud");
    expect(o.headline).toBe("$273.04 / $300.00 remaining");
    expect(o.notes.map(n => n.text)).toEqual(expect.arrayContaining(["monthly credits · 9% used", "prepaid remaining $5.00"]));
    expect(o.notes.some(n => n.text.startsWith("checked"))).toBe(true);
    expect(o.notes.find(n => n.title === "https://ollama.com/api/balance")?.text).toBe("Ollama balance API");
    expect(o.auth).toBe("API key set");
    expect(v.summary).toBe("1 of 1 subscription accounts ok");
  });

  it("marks exhausted monthly and prepaid credits as a problem, but keeps prepaid capacity available", () => {
    for (const purchasedUsd of [0, 5]) {
      const v = view(health([], { ollamaFallback: {
        enabled: true, ready: true, serving: true,
        quota: { status: "known", source: "https://ollama.com/api/balance", checkedAt: Date.now(), balance: { includedUsd: 0, allowanceUsd: 300, purchasedUsd }, resetsAt: Date.now() + 60_000 },
      } }));
      const o = fallback(v.rows[0]);
      if (purchasedUsd === 0) {
        expect(o.status).toMatchObject({ tone: "problem", glyph: "■", text: "credits exhausted" });
      } else {
        expect(o.status).toMatchObject({ tone: "ok", text: "serving" });
        expect(o.notes.map(n => n.text)).toContain("prepaid remaining $5.00");
      }
    }
  });

  it("does not turn a missing or stale Ollama balance into zero usage", () => {
    for (const quota of [undefined,
      { status: "unavailable", source: "https://ollama.com/api/balance", checkedAt: Date.now(), reason: "HTTP 503", resetsAt: null },
      { status: "known", source: "https://ollama.com/api/balance", checkedAt: Date.now() - 120_000, balance: { includedUsd: 300, allowanceUsd: 300, purchasedUsd: 0 }, resetsAt: Date.now() - 60_000 },
    ]) {
      const o = fallback(view(health([], { ollamaFallback: { enabled: true, ready: true, quota } })).rows[0]);
      expect(o.meterText).toMatch(/quota (unavailable|reset)/);
      expect(o.meter).toBeNull();
      expect(o.headline).toBeNull();
      expect(o.notes.map(n => n.text).join(" ")).not.toContain("0% used");
    }
  });

  it("shows a negative credit balance as reported while keeping the meter bounded", () => {
    const o = fallback(view(health([], { ollamaFallback: {
      enabled: true, ready: true,
      quota: { status: "known", source: "https://ollama.com/api/balance", checkedAt: Date.now(), balance: { includedUsd: -15, allowanceUsd: 300, purchasedUsd: 0 }, resetsAt: Date.now() + 60_000 },
    } })).rows[0]);
    expect(o.headline).toBe("$-15.00 / $300.00 remaining");
    expect(o.notes.map(n => n.text)).toContain("monthly credits · 105% used");
    expect(o.meter).toMatchObject({ pct: 105, fillPct: 100 });
  });

  it("does not draw an unmeasured account as 0%", () => {
    const s = seat(view(health([account()])).rows[0]);
    expect(s.fiveHour).toMatchObject({ kind: "none", note: "not measured yet" });
    expect(s.sevenDay).toMatchObject({ kind: "none", note: "not measured yet" });
  });

  it("shows a reading, and says 'no reading' for a window with no figure and no reset time", () => {
    const s = seat(view(health([account({
      rateLimits: { ...NO_LIMITS, status: "allowed", fiveHourUtil: 0.43, fiveHourReset: inMin(72), lastUpdated: Date.now() },
    })])).rows[0]);
    expect(words(s.fiveHour)).toContain("43%");
    expect(words(s.fiveHour)).toMatch(/resets in 1h 1\dm/);
    expect(s.sevenDay).toMatchObject({ kind: "none", note: "no reading" });
  });

  it("explains a missing reading rather than leaving it a mystery", () => {
    const s = seat(view(health([account({
      rateLimits: { ...NO_LIMITS, status: "allowed", fiveHourUtil: 0.2, fiveHourReset: inMin(30), lastUpdated: Date.now() },
    })])).rows[0]);
    expect(s.sevenDay.kind).toBe("none");
    const why = s.sevenDay.kind === "none" ? s.sevenDay.why : "";
    expect(why).toContain("did not report");
    expect(why).toContain("has not opened yet");
  });

  it("says a 7-day window is not reported, not unmeasured, for a seat whose responses never name one", () => {
    const s = seat(view(health([account({
      weeklyWindow: "not-reported",
      rateLimits: { ...NO_LIMITS, status: "allowed", fiveHourUtil: 0.2, fiveHourReset: inMin(30), lastUpdated: Date.now() },
    })])).rows[0]);
    expect(s.sevenDay).toMatchObject({ kind: "none", note: "no 7d window reported" });
  });

  it("refuses to show a utilisation whose window has already reset", () => {
    const s = seat(view(health([account({
      rateLimits: { ...NO_LIMITS, status: "allowed", fiveHourUtil: 0.93, fiveHourReset: inMin(-5), lastUpdated: Date.now() },
    })])).rows[0]);
    expect(s.fiveHour).toMatchObject({ kind: "none", note: "reset since last reading" });
  });

  it("flags heat with a mark and a word, and clamps the fill at the track", () => {
    const v = view(health([
      account({ id: "hot", rateLimits: { ...NO_LIMITS, fiveHourUtil: 0.8, fiveHourReset: inMin(30), lastUpdated: Date.now() } }),
      account({ id: "full", rateLimits: { ...NO_LIMITS, fiveHourUtil: 1.01, fiveHourReset: inMin(30), lastUpdated: Date.now() } }),
    ]));
    const [hot, full] = v.rows.map(r => seat(r).fiveHour);
    expect(hot).toMatchObject({ kind: "reading", pct: 80, mark: { glyph: "▲", text: "hot" }, fill: "watch" });
    expect(full).toMatchObject({ kind: "reading", pct: 101, fillPct: 100, mark: { glyph: "■", text: "at limit" }, fill: "problem" });
  });

  it("marks a routing cap only when it is below 100%", () => {
    const v = view(health([
      account({ id: "capped", sessionLimitPercent: 90, rateLimits: { ...NO_LIMITS, fiveHourUtil: 0.2, fiveHourReset: inMin(30), lastUpdated: Date.now() } }),
      account({ id: "open", rateLimits: { ...NO_LIMITS, fiveHourUtil: 0.2, fiveHourReset: inMin(30), lastUpdated: Date.now() } }),
    ]));
    const [capped, open] = v.rows.map(r => seat(r).fiveHour);
    expect(capped.capPct).toBe(90);
    expect(words(capped)).toContain("cap 90%");
    expect(open.capPct).toBeNull();
  });

  it("says why an account is not serving, and counts ok by the Status rule, not by health's flag", () => {
    const v = view(health([
      account({ id: "off", enabled: false, healthy: false }),
      account({ id: "cool", coolingUntil: Date.now() + 600_000 }),
      account({ id: "lim", rateLimits: { ...NO_LIMITS, status: "rate_limited", lastUpdated: Date.now() } }),
      account({ id: "fine" }),
    ]));
    const [off, cool, lim] = v.rows.map(r => seat(r).status.text);
    expect(off).toBe("disabled");
    expect(cool).toMatch(/^cooling 10m$/);
    expect(lim).toBe("rate limited");
    expect(v.summary).toBe("1 of 4 ok");
  });

  it("reads each account's state from the verdict, with the time left on a cooldown", () => {
    const v = view(health([
      account({ id: "off", enabled: false, healthy: false }),
      account({ id: "all", coolingUntil: Date.now() + 600_000 }),
      account({ id: "fam", modelCooldowns: { opus: Date.now() + 300_000 } }),
      account({ id: "gone", expiresInMs: -5 }),
      account({ id: "near", rateLimits: { ...NO_LIMITS, fiveHourUtil: 0.96, fiveHourReset: inMin(30), lastUpdated: Date.now() } }),
      account({ id: "full", rateLimits: { ...NO_LIMITS, fiveHourUtil: 1.01, fiveHourReset: inMin(30), lastUpdated: Date.now() } }),
    ], { allowOverageCredits: true }));
    expect(v.rows.map(r => seat(r).status.text)).toEqual(["disabled", "cooling 10m", "opus cooling 5m", "token expired", "near limit", "at limit"]);
  });

  it("holds a seat whose plan quota is spent, unless overage credit is allowed", () => {
    const spent = account({ rateLimits: { ...NO_LIMITS, sevenDayUtil: 1, sevenDayReset: inMin(600), lastUpdated: Date.now() } });
    expect(seat(view(health([spent], { allowOverageCredits: false })).rows[0]).status).toMatchObject({ tone: "watch", text: "plan quota spent — extra usage held" });
    expect(seat(view(health([spent], { allowOverageCredits: true })).rows[0]).status.text).toBe("at limit");
    expect(seat(view(health([spent])).rows[0]).status.text).toBe("at limit");
  });

  it("says 'no verdict' for every account when the router sent none", () => {
    const doc = { ...health([account()]), severity: { pool: "fine" } };
    expect(seat(view(doc).rows[0]).status).toMatchObject({ tone: "muted", glyph: "?", text: "no verdict" });
  });

  it("colours a meter by the cut-offs the router sent, not by numbers of its own", () => {
    const rl = { ...NO_LIMITS, fiveHourUtil: 0.55, fiveHourReset: inMin(30), lastUpdated: Date.now() };
    const strict = health([account({ rateLimits: rl })]);
    strict.severity = { ...strict.severity, thresholds: { watch: 0.5, problem: 0.6 } };
    expect(seat(view(strict).rows[0]).fiveHour).toMatchObject({ fill: "watch" });
    expect(seat(view(health([account({ rateLimits: rl })])).rows[0]).fiveHour).toMatchObject({ fill: "normal" });
  });

  it("reads a window as a reading exactly when the router's verdict does", () => {
    const cases: Record<string, unknown>[] = [
      { ...NO_LIMITS, fiveHourUtil: 0.99, lastUpdated: 0 },
      { ...NO_LIMITS, status: "allowed", lastUpdated: Date.now() },
      { ...NO_LIMITS, fiveHourUtil: 0.99, fiveHourReset: inMin(-5), lastUpdated: Date.now() },
      { ...NO_LIMITS, fiveHourUtil: 0.85, fiveHourReset: inMin(30), lastUpdated: Date.now() },
      { ...NO_LIMITS, fiveHourUtil: 0.97, fiveHourReset: inMin(30), lastUpdated: Date.now() },
      { ...NO_LIMITS, fiveHourUtil: 0.9, fiveHourReset: 0, lastUpdated: Date.now() },
      { ...NO_LIMITS, fiveHourUtil: 0.5, fiveHourReset: inMin(30), fiveHourReported: false, lastUpdated: Date.now() },
    ];
    for (const rateLimits of cases) {
      const acct = account({ rateLimits });
      const shown = seat(view(health([acct])).rows[0]).fiveHour.kind === "reading";
      const server = windowReading(rateLimits as never, "fiveHour", Date.now());
      expect(shown, JSON.stringify(rateLimits)).toBe(server.ok);
      const rung = computeSeverity([acct] as never, [], Date.now()).accounts[0].rung;
      expect(rung === "ok", JSON.stringify(rateLimits)).toBe(!(server.ok && server.util >= 0.8));
    }
  });

  it("puts each account's last hour in its row, and 'no reading' when the router sends none", () => {
    const v = view(health([account(), account({ id: "seat-2" })]));
    expect(seat(v.rows[0]).lastHour).toMatchObject({ kind: "stats", requests: "40 req · p50 12.4 s", errors: "2.5% errors · 1× 429", mark: null });
    expect(seat(v.rows[1]).lastHour).toEqual({ kind: "none", text: "no requests" });
    const broken = view(health([account()], { performance: { pool: "broken" } }));
    expect(seat(broken.rows[0]).lastHour).toEqual({ kind: "none", text: "no reading" });
  });

  it("marks a loud error rate with a symbol, and a 429-only one as a watch", () => {
    const loud = view(health([account()], { performance: perfSnapshot({ accounts: { "seat-1": { requests: 10, errors: 2, rateLimited: 0, errorRate: 0.2, completed: 8, p50Ms: 1000, p95Ms: 2000, outputTokensPerSecond: 50 } } }) }));
    expect(seat(loud.rows[0]).lastHour).toMatchObject({ mark: { glyph: "■", tone: "problem" } });
    const throttled = view(health([account()], { performance: perfSnapshot({ accounts: { "seat-1": { requests: 10, errors: 2, rateLimited: 2, errorRate: 0.2, completed: 8, p50Ms: 1000, p95Ms: 2000, outputTokensPerSecond: 50 } } }) }));
    expect(seat(throttled.rows[0]).lastHour).toMatchObject({ mark: { glyph: "▲", tone: "watch" } });
  });

  it("shows placement from the balance block, and says so when the router runs legacy rules or sends none", () => {
    const seats = [{ id: "seat-1", rank: 1, load: 0, placeable: true, tier: "on-pace", score: 0.5, weekRatio: 0.92, fiveHourRatio: null, paceDeficitPerHour: 381_000, remainingTokens: 1, size: { relative: 3.09, source: "measured", errorBand: 0.01, samples: 120, spanHours: 300 } }];
    const rl = { ...NO_LIMITS, sevenDayUtil: 0.11, sevenDayReset: inMin(600), lastUpdated: Date.now() };
    const s = seat(view(health([account({ rateLimits: rl })], { balance: { rules: "balance", seats } })).rows[0]);
    expect(s.placement).toMatchObject({ kind: "seat", head: "#1 · on-pace", sub: "size 3.09x ±1% · short 381K/h" });
    expect(s.placement.kind === "seat" && s.placement.subTitle).toContain("over 13 days");
    expect(words(s.sevenDay)).toContain("pace 0.92 (ahead)");
    expect(seat(view(health([account()], { balance: { rules: "legacy" } })).rows[0]).placement).toEqual({ kind: "none", text: "legacy rules" });
    expect(seat(view(health([account()])).rows[0]).placement).toEqual({ kind: "none", text: "—" });
  });

  it("shows OpenGateway's prepaid balance, and says when it is unknown", () => {
    const og = (credits: unknown) => fallback(view(health([], { opengatewayFallback: { model: "deepseek/x", ready: true, keyPresent: true, tierMap: { frontier: "amazon/ergo" }, credits } })).rows[0]);
    expect(og({ status: "known", balanceUsd: 6.3, checkedAt: Date.now() - 60_000 })).toMatchObject({ headline: "$6.30 remaining", status: { text: "ready" } });
    expect(og({ status: "known", balanceUsd: 0 }).status).toMatchObject({ tone: "problem", text: "credits exhausted" });
    expect(og({ status: "unknown", reason: "HTTP 500" })).toMatchObject({ headline: null, meterText: "balance unavailable" });
  });

  it("shows OpenRouter's lane with its provider order and pin", () => {
    const or = (over: Record<string, unknown> = {}) => fallback(view(health([], {
      openrouterFallback: {
        model: "deepseek/deepseek-v4.1-flash-1214", ready: true, keyPresent: true,
        providers: ["Fireworks", "ModelRun"], pinnedSessions: 3, lastProvider: "Fireworks", ...over,
      },
    })).rows[0]);
    const row = or();
    expect(row).toMatchObject({ id: "OpenRouter", provider: "deepseek/deepseek-v4.1-flash-1214", status: { text: "ready" } });
    expect(row.meterText).toBe("pinned to Fireworks");
    const notes = (row.notes ?? []).map(n => n.text);
    expect(notes).toContain("providers: Fireworks → ModelRun");
    expect(notes).toContain("3 sessions pinned");
    expect(notes).toContain("Sonnet and Haiku only");
    // No pin yet is a normal first-run state, not an error.
    expect(or({ lastProvider: null, pinnedSessions: 0 }).meterText).toBe("no provider pinned yet");
    expect(or({ keyPresent: false }).status.text).toBe("ready");
  });
});

describe("OpenRouter lane credits", () => {
  const or = (over: Record<string, unknown>) => fallback(view(health([], {
    openrouterFallback: { model: "deepseek/x", ready: true, keyPresent: true, lastProvider: "Fireworks", ...over },
  })).rows[0]);

  it("shows what the lane can spend, and the key limit when it is the smaller figure", () => {
    const row = or({ credits: { status: "known", availableUsd: 5, accountRemainingUsd: 20.9, keyRemainingUsd: 5, checkedAt: Date.now() - 60_000 } });
    expect(row).toMatchObject({ headline: "$5.00 remaining", status: { text: "ready" } });
    expect((row.notes ?? []).map(n => n.text)).toContain("key limit $5.00 (account $20.90)");
  });

  it("marks the lane exhausted when the router closed it on credit", () => {
    const row = or({ ready: false, inactiveReason: "credits-exhausted", credits: { status: "known", availableUsd: 0.3 } });
    expect(row.status).toMatchObject({ tone: "problem", text: "credits exhausted" });
    expect(row.headline).toBe("$0.30 remaining");
  });

  it("says the balance is unavailable without closing the lane", () => {
    const row = or({ credits: { status: "unavailable", reason: "HTTP 500" } });
    expect(row).toMatchObject({ headline: null, status: { text: "ready" } });
    expect((row.notes ?? []).map(n => n.text)).toContain("balance unavailable");
  });
});

describe("weekly windows and old readings", () => {
  const noWeekly = (over: Record<string, unknown> = {}) => ({
    ...NO_LIMITS, status: "allowed", fiveHourUtil: 0.3, fiveHourReset: inMin(60), lastUpdated: Date.now(), ...over,
  });

  it("says a 7-day window was not reported only when the router has seen enough responses without one", () => {
    const [teams, fresh] = view(health([
      account({ id: "teams", weeklyWindow: "not-reported", rateLimits: noWeekly() }),
      account({ id: "fresh", weeklyWindow: "unknown", rateLimits: noWeekly() }),
    ])).rows.map(seat);
    expect(teams.sevenDay).toMatchObject({ kind: "none", note: "no 7d window reported" });
    expect(teams.sevenDay.kind === "none" && teams.sevenDay.why).toContain("what was reported, not what the plan is");
    expect(fresh.sevenDay).toMatchObject({ kind: "none", note: "no reading" });
  });

  it("leaves the 5-hour side alone, and a 7-day window that exists keeps its figure", () => {
    const [row] = view(health([account({
      id: "kyte", weeklyWindow: "seen", rateLimits: noWeekly({ sevenDayUtil: 0.5, sevenDayReset: inMin(3000) }),
    })])).rows.map(seat);
    expect(words(row.fiveHour)).toMatch(/^30%/);
    expect(words(row.sevenDay)).toMatch(/^50%/);
  });

  it("says how old the reading is beside a warning built on it", () => {
    const idle = account({
      id: "kyte", weeklyWindow: "seen",
      rateLimits: noWeekly({ fiveHourUtil: 0, fiveHourReset: 0, sevenDayUtil: 0.88, sevenDayReset: inMin(3000), lastUpdated: Date.now() - 43 * 3_600_000 }),
    });
    const [lyra, kyte] = view(health([account({ id: "lyra", rateLimits: noWeekly() }), idle])).rows.map(seat);
    expect(words(kyte.sevenDay)).toContain("88%");
    expect(words(kyte.sevenDay)).toContain("read 1d 19h ago");
    expect(words(lyra.fiveHour)).not.toContain("read ");
  });

  it("does not age-stamp a reading that is current", () => {
    const [hot] = view(health([account({ id: "hot", rateLimits: noWeekly({ fiveHourUtil: 0.85 }) })])).rows.map(seat);
    expect(words(hot.fiveHour)).not.toContain("read ");
  });
});
