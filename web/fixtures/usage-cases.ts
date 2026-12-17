/** Small hand-made replies for exact cases, the same shapes the legacy page's tests used. */

export const totals = (total: number, over: Record<string, unknown> = {}) =>
  ({ total, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, requests: 0, ...over });

/** `n` consecutive days from `start`, each given by `make(i)`. */
export function dayRun(start: string, n: number, make: (i: number) => Record<string, unknown> = () => ({})) {
  const [y, m, d] = start.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => ({
    date: new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10), ...totals(0), level: 0, ...make(i),
  }));
}

export function usageSummary(over: Record<string, unknown> = {}) {
  return {
    generatedAt: Date.now(), tz: "Asia/Seoul", tzFallback: false, since: Date.parse("2026-10-01T00:00:00Z"),
    windows: {
      "1d": { ...totals(1_200_000, { input: 1000, output: 2000, cacheRead: 1_190_000, cacheCreation: 7000, requests: 12 }), partial: false },
      "7d": { ...totals(9_000_000, { input: 5000, output: 9000, cacheRead: 8_900_000, cacheCreation: 86_000, requests: 80 }), partial: false },
      "14d": { ...totals(20_000_000, { requests: 150 }), partial: true },
      "30d": { ...totals(40_000_000, { input: 40_000, output: 90_000, cacheRead: 39_000_000, cacheCreation: 870_000, requests: 400 }), partial: true },
    },
    cells: [{ pad: true }, { pad: true }, ...dayRun("2026-10-04", 3, i => ({ total: i * 100, level: i }))],
    models: {
      windowDays: 30,
      rows: [
        { model: "claude-sonnet-5-5", provider: "anthropic", total: 30_000_000, share: 0.75, requests: 300 },
        { model: "gpt-5.6-terra", provider: "openai", total: 6_000_000, share: 0.15, requests: 60 },
      ],
      others: { count: 2, total: 4_000_000, share: 0.1 },
    },
    details: {
      windowDays: 30, displayDays: 90, cacheHitRatio: 0.8, avgTokensPerRequest: 100_000,
      busiest: { date: "2026-10-06", total: 200 }, activeDays: 2, recordedDays: 3,
    },
    ...over,
  };
}

/** A 24-hour series: three models, recording from the fourth hour. */
export function usageSeries(over: Record<string, unknown> = {}) {
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  return {
    generatedAt: Date.now(), tz: "Asia/Seoul", tzFallback: false, since: hour - 20 * 3_600_000,
    range: "24h", step: "hour",
    series: [
      { model: "claude-opus-5-5", provider: "anthropic" },
      { model: "gpt-6.1-sol", provider: "openai" },
      { model: "gpt-6-luna", provider: "openai" },
    ],
    points: Array.from({ length: 24 }, (_, i) => ({
      start: hour - (23 - i) * 3_600_000, date: "2026-10-26", recorded: i >= 3,
      requests: i >= 3 ? [10 + i, 2, 1] : [0, 0, 0],
      output: i >= 3 ? [1000, 200, 0] : [0, 0, 0],
      total: i >= 3 ? [500_000, 80_000, 1000] : [0, 0, 0],
    })),
    totals: { requests: 500, input: 10, output: 24_000, cacheRead: 9_000_000, cacheCreation: 10, total: 12_000_000, cacheHitRatio: 0.96 },
    ...over,
  };
}
