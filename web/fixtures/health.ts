import { computeSeverity } from "../../src/proxy/severity";
import type { LogEntry } from "../../src/proxy/stats";
import { continuity, ctWindow, failover, outcomes, supply, supplyAccount, supWin } from "./diagnostics";

export const NO_LIMITS = {
  status: "unknown", fiveHourUtil: 0, fiveHourReset: 0, sevenDayUtil: 0, sevenDayReset: 0,
  claim: "", plan: "", requestsLimit: 0, lastUpdated: 0,
};

export const inMin = (m: number, now = Date.now()) => Math.round(now / 1000) + m * 60;

export function account(over: Record<string, unknown> = {}, now = Date.now()) {
  return {
    id: "seat-1", provider: "anthropic_subscription", enabled: true, healthy: true, busy: false,
    modelCooldowns: {}, requestCount: 12, errorCount: 0, expiresInMs: 3_600_000,
    lastUsedMs: now - 60_000, lastRefreshMs: 0, sessionLimitPercent: 100, weeklyLimitPercent: 100,
    rateLimits: NO_LIMITS,
    ...over,
  };
}

export function perfStat(over: Record<string, unknown> = {}) {
  return {
    requests: 40, errors: 1, rateLimited: 1, errorRate: 0.025, completed: 38,
    p50Ms: 12_400, p95Ms: 31_000, outputTokensPerSecond: 61.4, ...over,
  };
}

export function perfSnapshot(over: Record<string, unknown> = {}) {
  return {
    windowMs: 3_600_000, observedMs: 3_600_000, pool: perfStat(),
    accounts: { "seat-1": perfStat() }, models: { "claude-opus-5-5": perfStat() }, ...over,
  };
}

/** A health document with the verdict a real router would compute for it. */
export function health(accounts: Record<string, unknown>[], over: Record<string, unknown> = {}, now = Date.now()) {
  const doc: Record<string, unknown> = {
    status: "ok", mode: "standalone", target: "https://api.anthropic.com", uptime: 7200,
    totalRequests: 200, totalErrors: 5, totalRefreshes: 3, totalCacheReadTokens: 451_000,
    totalCacheCreationTokens: 0, totalInputTokens: 93, totalOutputTokens: 12_345,
    accounts, recentLogs: [], performance: perfSnapshot(), ...over,
  };
  return { severity: computeSeverity(doc.accounts as never, doc.recentLogs as never, now), ...doc };
}

const reading = (now: number, five: number, seven: number) => ({
  ...NO_LIMITS, status: "allowed", lastUpdated: now - 20_000,
  fiveHourUtil: five, fiveHourReset: inMin(130, now), fiveHourReported: true,
  sevenDayUtil: seven, sevenDayReset: inMin(60 * 50, now),
});

export const HOSTILE_DETAILS = "<img src=x onerror=\"document.title='pwned'\">";

const LOG_ANCHOR = Date.now();

/** Recent events whose times stay put across polls, so a row keeps its key (and its focus and open state) between refreshes. */
export function fixtureLogs(seats: string[], anchor = LOG_ANCHOR): LogEntry[] {
  const models = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"];
  const logs: LogEntry[] = Array.from({ length: 34 }, (_, i) => {
    const accountId = seats[i % seats.length];
    const totalMs = 6_000 + ((i * 7_919) % 30_000);
    const output = 300 + ((i * 131) % 1_500);
    return {
      ts: anchor - 45_000 * i - 12_000, accountId, model: models[i % models.length], type: "route", method: "POST", path: "/v1/messages",
      statusCode: 200, durationMs: 600 + (i % 5) * 140, totalMs, inputTokens: 4 + (i % 9), outputTokens: output,
      cacheReadTokens: 40_000 + i * 1_700, cacheCreationTokens: 2_000 + (i % 4) * 900,
      sessionId: `session-${(i % 6) + 1}-0000-0000`, source: "cli",
    };
  });
  logs[1] = { ...logs[1], totalMs: 48_200 };
  logs[3] = { ...logs[3], totalMs: undefined, outputTokens: undefined, durationMs: 1_240 };
  logs[6] = { ...logs[6], type: "error", statusCode: 500, totalMs: 2_100, outputTokens: undefined, details: "upstream answered 500: overloaded" };
  logs[9] = { ...logs[9], clientClosed: true, totalMs: 9_400 };
  logs[12] = { ...logs[12], type: "error", statusCode: 429, totalMs: 310, outputTokens: undefined, details: "rate limited; failed over to the next account", failedOver: true };
  logs[15] = { ...logs[15], type: "refresh", model: "-", statusCode: undefined, totalMs: undefined, durationMs: undefined, sessionId: undefined, details: "token refreshed" };
  logs[18] = { ...logs[18], details: HOSTILE_DETAILS };
  logs[21] = { ...logs[21], accountId: "ollama", model: "deepseek-v4.1-flash:cloud", totalMs: 39_800,
    details: "answered by the Ollama fallback while every subscription account was cooling; the client saw one response and no refusal" };
  return logs;
}

function diagnosticsFor(ids: string[], now: number, trouble: boolean) {
  return {
    failover: failover(trouble ? { requests: 9, retries: 14, byOutcome: { recovered: 6, ollama: 2, exhausted: 1, refused: 0, clientGone: 0 } } : {}, now),
    continuity: continuity(trouble ? {
      lastHour: ctWindow({ "http-429": 1 }), lastDay: ctWindow({ "http-429": 2, "stream-stalled": 1 }),
      clients: { versions: [{ version: "2.1.327", verified: true, requestsLastDay: 40, lastSeen: now }, { version: "2.2.0", verified: false, requestsLastDay: 6, lastSeen: now }], unverified: ["2.2.0"], verified: ["2.1.327"] },
    } : {}, now),
    supply: supply({
      accounts: ids.map((id, i) => supplyAccount(id, {
        sevenDay: supWin({ remaining: 30_000_000 + i * 18_000_000, ...(trouble && i === 0 ? { exhaustsAt: now + 20 * 3_600_000, exhaustsBeforeReset: true } : {}) }),
      })),
      budget: { today: 9_400_000 * ids.length, known: ids.length, unknown: 0 },
    }, now),
  };
}

function balanceFor(ids: string[], overCap: string[] = []) {
  return {
    rules: "balance",
    seats: ids.map((id, i) => ({
      outcomes: outcomes(overCap.includes(id) ? { resets: 1, unusedAtReset: 0.04, strandedMinutes: 150 } : { resets: 1, unusedAtReset: 0.12 + i * 0.05, strandedMinutes: 10 * i }),
      id, rank: i + 1, load: i, score: 0.4 / (i + 1), tier: overCap.includes(id) ? "over-cap" : "on-pace",
      placeable: !overCap.includes(id), overCap: overCap.includes(id), usable: !overCap.includes(id),
      weekRatio: 0.9 + i * 0.05, fiveHourRatio: 1.1 - i * 0.1, paceDeficitPerHour: (i % 2 ? -1 : 1) * 210_000 * (i + 1),
      remainingTokens: 4_000_000 * (i + 1), size: { relative: 1 + i * 0.4, source: "measured", errorBand: 0.01, samples: 120, spanHours: 300 },
    })),
  };
}

export type FixtureState = "healthy" | "watch" | "problem" | "unreachable" | "no-reading";
export const FIXTURE_STATES: FixtureState[] = ["healthy", "watch", "problem", "unreachable", "no-reading"];

/** The five pool states the e2e suite and the detector render. `unreachable` has no document: the router answers 502. */
export function fixtureHealth(state: FixtureState, now = Date.now()): Record<string, unknown> | null {
  const seats = (overs: Record<string, unknown>[]) => overs.map((o, i) => account({ id: `seat-${i + 1}`, requestCount: 40 * (i + 1), ...o }, now));
  const perfFor = (ids: string[]) => perfSnapshot({ accounts: Object.fromEntries(ids.map((id, i) => [id, perfStat({ requests: 30 + i * 12 })])) });
  const fallbacks = {
    ollamaFallback: {
      enabled: true, ready: true, keyRequired: true, keyPresent: true, model: "deepseek-v4.1-flash:cloud", requests: 120, errors: 0,
      lastServedAt: now - 50 * 60_000,
      quota: { status: "known", source: "https://ollama.com/api/balance", checkedAt: now - 40_000, balance: { includedUsd: 64.2, allowanceUsd: 100, purchasedUsd: 12.5 }, resetsAt: now + 12 * 86_400_000 },
    },
  };
  switch (state) {
    case "healthy": {
      const accts = seats([
        { rateLimits: reading(now, 0.18, 0.41) },
        { rateLimits: reading(now, 0.07, 0.22) },
        { rateLimits: reading(now, 0.31, 0.55) },
      ]);
      const ids = accts.map(a => a.id);
      return health(accts, { recentLogs: fixtureLogs(ids), performance: perfFor(ids), balance: balanceFor(ids), ...diagnosticsFor(ids, now, false), ...fallbacks }, now);
    }
    case "watch": {
      const accts = seats([
        { rateLimits: reading(now, 0.84, 0.62) },
        { rateLimits: reading(now, 0.12, 0.33) },
        { rateLimits: reading(now, 0.4, 0.71) },
      ]);
      const ids = accts.map(a => a.id);
      return health(accts, { recentLogs: fixtureLogs(ids), performance: perfFor(ids), balance: balanceFor(ids), ...diagnosticsFor(ids, now, false), ...fallbacks }, now);
    }
    case "problem": {
      const logs = [0, 1, 2].map(i => ({ ts: now - i * 20_000, accountId: "seat-2", model: "claude-opus-5-5", type: "error", statusCode: 429 }));
      const accts = seats([
        { coolingUntil: now + 4 * 3_600_000, rateLimits: reading(now, 0.2, 1.0) },
        { rateLimits: reading(now, 0.97, 0.66) },
        { rateLimits: reading(now, 0.25, 0.4) },
        { enabled: false, healthy: false },
      ]);
      const ids = accts.slice(0, 3).map(a => a.id);
      return health(accts, {
        recentLogs: [...logs, ...fixtureLogs(ids)], performance: perfFor(ids), balance: balanceFor(ids, ["seat-1"]), ...diagnosticsFor(ids, now, true), ...fallbacks,
      }, now);
    }
    case "no-reading": {
      const accts = seats([{ requestCount: 0, lastUsedMs: 0 }, { requestCount: 0, lastUsedMs: 0 }]);
      return health(accts, {
        uptime: 40, totalRequests: 0, totalErrors: 0, totalRefreshes: 0, totalCacheReadTokens: 0, totalInputTokens: 0, totalOutputTokens: 0,
        performance: perfSnapshot({ observedMs: 40_000, pool: perfStat({ requests: 0, errors: 0, rateLimited: 0, completed: 0, errorRate: null, p50Ms: null, p95Ms: null, outputTokensPerSecond: null }), accounts: {}, models: {} }),
      }, now);
    }
    case "unreachable":
      return null;
  }
}
