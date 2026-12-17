import { describe, expect, it } from "vitest";
import { capacity, continuity, ctWindow, failover, outcomes, supply, supplyAccount, supWin } from "../../../fixtures/diagnostics";
import { account, health } from "../../../fixtures/health";
import { diagnosticsView } from "./diagnostics";
import type { HealthView } from "./health";

const NOW = Date.now();
const diag = (over: Record<string, unknown>) => diagnosticsView(health([account()], over, NOW) as HealthView, NOW);
const line = (over: Record<string, unknown>) => diag(over).line.map(p => p.text).join(" · ");
const attention = (over: Record<string, unknown>) => diag(over).line.filter(p => p.attention).map(p => p.text);

describe("diagnostics", () => {
  it("stays hidden when the router sends none of the blocks", () => {
    const v = diag({});
    expect([v.failover, v.continuity, v.supply, v.outcomes]).toEqual([null, null, null, null]);
    expect(v.line).toEqual([]);
  });

  it("shows when one block is valid, and a malformed block hides only its own card", () => {
    const v = diag({ continuity: continuity({}, NOW), failover: { enabled: "yes" }, supply: supply({ budget: { today: "lots" } as never }) });
    expect(v.continuity).not.toBeNull();
    expect(v.failover).toBeNull();
    expect(v.supply).toBeNull();
    expect(v.line.map(p => p.text)).toEqual(["no client-visible failure in the last day"]);
  });

  it("sums all three on the folded line, with nothing marked when all is well", () => {
    const over = { continuity: continuity({}, NOW), failover: failover({}, NOW), supply: supply({}, NOW) };
    expect(line(over)).toBe("no client-visible failure in the last day · 3 failovers · pool budget today 12M");
    expect(attention(over)).toEqual([]);
  });

  it("marks client-visible failures, dropped streams and unverified clients on the folded line", () => {
    const over = {
      continuity: continuity({
        lastDay: ctWindow({ "http-429": 2, "stream-stalled": 1 }),
        handoffs: { lastDay: 1, droppedLastDay: 1, last: null, recent: [] },
        clients: { versions: [{ version: "2.2.0", verified: false, requestsLastDay: 5, lastSeen: NOW }], unverified: ["2.2.0"], verified: [] },
      }, NOW),
      failover: failover({ enabled: false }, NOW),
      supply: supply({ accounts: [supplyAccount("rigel", { sevenDay: supWin({ exhaustsAt: NOW + 3_600_000, exhaustsBeforeReset: true }) })] }, NOW),
    };
    expect(attention(over)).toEqual(["3 client-visible failures in the last day", "1 stream dropped at a handoff", "1 unverified Claude Code version"]);
    expect(line(over)).toContain("failover off");
    expect(line(over)).toContain("1 account out before the 7-day reset");
  });
});

describe("failover card", () => {
  it("counts requests, retries and the last one, and names what refused", () => {
    const f = diag({ failover: failover({}, NOW) }).failover!;
    expect(f.summary).toBe("3 requests · 4 retries · last 10m ago");
    expect(f.rows.map(r => `${r.label}: ${r.value}`)).toEqual([
      "Recovered on another account: 3", "Answered by a fallback: 0", "Refusal passed on: 0",
      "Refused after a retry: 0", "Client hung up: 0", "Refused by: HTTP 429 ×4",
    ]);
  });

  it("says when failover is off, or has not been needed", () => {
    expect(diag({ failover: failover({ enabled: false }, NOW) }).failover!.summary).toBe("off (routing.failover.enabled is false)");
    expect(diag({ failover: failover({ requests: 0, retries: 0, lastAt: null }, NOW) }).failover!.summary).toBe("no request needed it yet");
  });
});

describe("continuity card", () => {
  it("lists failures by cause, handoffs and the client versions seen", () => {
    const c = diag({ continuity: continuity({ lastHour: ctWindow({ "http-5xx": 1 }), lastDay: ctWindow({ "http-5xx": 1, "stream-broken": 2 }) }, NOW) }).continuity!;
    expect(c.summary).toBe("3 failures seen by clients in the last day");
    expect(Object.fromEntries(c.rows.map(r => [r.label, r.value]))).toEqual({
      "Last hour": "1 — 5xx answered ×1",
      "Last day": "3 — 5xx answered ×1 · stream broke ×2",
      "Handoffs, last day": "2",
      "Last handoff": "1m ago",
      "Worker crashes": "0",
      "Claude Code versions": "2.1.327 ×40",
    });
  });

  it("leaves out what an unsupervised or older router does not send", () => {
    const c = diag({ continuity: { ...continuity({ workerCrashes: null }, NOW), clients: undefined } }).continuity!;
    expect(c.rows.map(r => r.label)).toEqual(["Last hour", "Last day", "Handoffs, last day", "Last handoff"]);
  });
});

describe("outcomes card", () => {
  const seat = (id: string, o: unknown) => ({
    id, size: { relative: 1, source: "equal", tokensPerWeek: null, samples: 0 }, remainingTokens: null, weekRatio: 1, fiveHourRatio: null,
    paceDeficitPerHour: null, onPace: true, overCap: false, usable: true, load: 0, rank: 1, placeable: true, ...(o === undefined ? {} : { outcomes: o }),
  });
  const balance = (seats: unknown[]) => ({ rules: "balance", seats, placements: { lastHour: {}, lastDay: {} } });

  it("shows each seat's weekly resets, unused share and stranded time, and sums them on the card and the folded line", () => {
    const over = { balance: balance([
      seat("lyra", outcomes({ resets: 2, unusedAtReset: 0.23, strandedMinutes: 47 })),
      seat("kyte", outcomes({ resets: 1, unusedAtReset: 0.05, strandedMinutes: 150 })),
      seat("vega", outcomes()),
    ]) };
    const o = diag(over).outcomes!;
    expect(o.rows.map(r => `${r.id} ${r.resets} ${r.unused} ${r.stranded}`)).toEqual(["lyra 2 23% 47 min", "kyte 1 5% 2.5 h", "vega 0 — none"]);
    expect(o.summary).toBe("unused at reset 14% on average · 3.3 h stranded in 7 days");
    expect(o.rows.filter(r => r.loud).map(r => r.stranded)).toEqual(["2.5 h"]);
    expect(attention(over)).toEqual(["3.3 h stranded at the cap this week"]);
  });

  it("stays hidden for seats with no outcomes or a malformed field, and says so when no reset has been seen", () => {
    expect(diag({ balance: balance([seat("lyra", undefined)]) }).outcomes).toBeNull();
    expect(diag({ balance: balance([seat("lyra", { days: 7, resets: "2", strandedMinutes: 1, unusedAtReset: null })]) }).outcomes).toBeNull();
    expect(diag({ balance: { ...balance([seat("lyra", outcomes())]), rules: "legacy" } }).outcomes).toBeNull();
    const quiet = { balance: balance([seat("lyra", outcomes()), seat("kyte", outcomes({ strandedMinutes: 20 }))]) };
    expect(diag(quiet).outcomes!.summary).toBe("no weekly reset seen yet · 20 min stranded in 7 days");
    expect(attention(quiet)).toEqual([]);
  });
});

describe("supply capacities", () => {
  const cap = (over: Record<string, unknown>) => capacity({ status: "unknown", tokensPerPercent: null, samples: 0, minSamples: 3, moved: 0, minMoved: 0.08, errorBand: null, ...over });

  it("shows a known capacity with its error band, and an unknown one against the gate it did not pass", () => {
    const s = diag({ supply: supply({ accounts: [
      supplyAccount("kyte", {
        fiveHour: supWin({ capacity: cap({ samples: 11, minSamples: 24, moved: 0.3, minMoved: 0.02 }), remaining: null }),
        sevenDay: supWin({ capacity: cap({ status: "ok", samples: 18, tokensPerPercent: 6_948_000, moved: 0.27, errorBand: 0.037 }), remaining: 444_000_000 }),
      }),
      supplyAccount("lyra", {
        fiveHour: supWin({ capacity: cap({ samples: 2 }), remaining: null }),
        sevenDay: supWin({ capacity: cap({ samples: 3, moved: 0.04 }), remaining: null }),
      }),
    ] }, NOW) }).supply!;
    expect(s.rows.map(r => `${r.id} ${r.fiveHour} ${r.sevenDay} ${r.left} ${r.runsOut}`)).toEqual([
      "kyte unknown (11 of 24 pairs) 6.9M ±4% 444M lasts to reset",
      "lyra unknown (2 of 3 pairs) unknown (moved 4% of 8%) — lasts to reset",
    ]);
  });

  it("draws an older router's capacity (no gates in the estimate) as before", () => {
    const old = { status: "unknown", samples: 5, tokensPerPercent: null };
    const s = diag({ supply: { ...supply({}, NOW), accounts: [{ id: "lyra", fiveHour: { ...supWin(), capacity: old }, sevenDay: { ...supWin(), capacity: { status: "ok", samples: 30, tokensPerPercent: 2_000_000 } } }] } }).supply!;
    expect(s.rows.map(r => `${r.id} ${r.fiveHour} ${r.sevenDay} ${r.left} ${r.runsOut}`)).toEqual(["lyra unknown (5 pairs) 2.0M 40M lasts to reset"]);
  });

  it("says when an account runs out before its reset, and what the pool can spend today", () => {
    const s = diag({ supply: supply({
      accounts: [supplyAccount("rigel", { fiveHour: supWin({ exhaustsAt: NOW + 90 * 60_000, exhaustsBeforeReset: true }), sevenDay: supWin({ exhaustsAt: NOW + 30 * 3_600_000, exhaustsBeforeReset: true }) })],
      budget: { today: null, known: 0, unknown: 1 }, demand: { profileHours: 0, next24h: null },
    }, NOW) }).supply!;
    expect(s.rows[0].runsOut).toBe("5h in 1h 30m · 7d in 1d 6h");
    expect(s.summary).toBe("0 of 1 accounts with a known 7-day capacity");
    expect(s.kpis.map(k => k.value)).toEqual(["unknown", "no history"]);
  });
});
