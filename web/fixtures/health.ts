import { computeSeverity } from "../../src/proxy/severity";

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

function balanceFor(ids: string[], overCap: string[] = []) {
  return {
    rules: "balance",
    seats: ids.map((id, i) => ({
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
      return health(accts, { performance: perfFor(accts.map(a => a.id)), balance: balanceFor(accts.map(a => a.id)), ...fallbacks }, now);
    }
    case "watch": {
      const accts = seats([
        { rateLimits: reading(now, 0.84, 0.62) },
        { rateLimits: reading(now, 0.12, 0.33) },
        { rateLimits: reading(now, 0.4, 0.71) },
      ]);
      return health(accts, { performance: perfFor(accts.map(a => a.id)), balance: balanceFor(accts.map(a => a.id)), ...fallbacks }, now);
    }
    case "problem": {
      const logs = [0, 1, 2].map(i => ({ ts: now - i * 20_000, accountId: "seat-2", model: "claude-opus-5-5", type: "error", statusCode: 429 }));
      const accts = seats([
        { coolingUntil: now + 4 * 3_600_000, rateLimits: reading(now, 0.2, 1.0) },
        { rateLimits: reading(now, 0.97, 0.66) },
        { rateLimits: reading(now, 0.25, 0.4) },
        { enabled: false, healthy: false },
      ]);
      return health(accts, { recentLogs: logs, performance: perfFor(accts.slice(0, 3).map(a => a.id)), balance: balanceFor(accts.slice(0, 3).map(a => a.id), ["seat-1"]), ...fallbacks }, now);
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
