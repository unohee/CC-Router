import { DAY_MS, HOUR_MS, type IncidentBucket, type UsageBucket, type UsageProvider } from "../../src/proxy/usage-history";
import { parseSeriesRange, summarizeSeries } from "../../src/proxy/usage-series";
import { summarizeUsage, type UsageSource } from "../../src/proxy/usage-summary";

export type HistoryFixture = "ok" | "many" | "fresh" | "empty";
export const HISTORY_FIXTURES: HistoryFixture[] = ["ok", "many", "fresh", "empty"];

interface ModelPlan {
  provider: UsageProvider;
  model: string;
  /** Requests in a busy hour. */
  rate: number;
  /** Tokens per request, split below. */
  size: number;
}

const POOL: ModelPlan[] = [
  { provider: "anthropic", model: "claude-opus-5-5", rate: 140, size: 160_000 },
  { provider: "anthropic", model: "claude-sonnet-5-5", rate: 40, size: 90_000 },
  { provider: "ollama", model: "deepseek-v4.1-flash:cloud", rate: 30, size: 60_000 },
  { provider: "openai", model: "gpt-6.1-sol", rate: 12, size: 50_000 },
  { provider: "anthropic", model: "claude-haiku-5-5", rate: 18, size: 4_000 },
  { provider: "opengateway", model: "deepseek/deepseek-v4.1-flash-ultrafast", rate: 3, size: 40_000 },
];

const MANY: ModelPlan[] = Array.from({ length: 12 }, (_, i) => ({
  provider: i % 3 === 0 ? "openai" : "anthropic",
  model: `model-${String(i + 1).padStart(2, "0")}`,
  rate: 40 - i * 3,
  size: 20_000,
}));

/** A small deterministic generator, so a fixture is the same on every request of a run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Busy in the working day, quiet at night, in the fixture's own local hours. */
function diurnal(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  return h >= 9 && h <= 23 ? 0.6 + 0.4 * Math.sin(((h - 9) / 14) * Math.PI) : 0.05;
}

export function fixtureSource(kind: HistoryFixture, now = Date.now()): UsageSource {
  if (kind === "empty") return { buckets: () => [], incidents: () => [], since: null };
  const plan = kind === "many" ? MANY : POOL;
  const thisHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const since = kind === "fresh" ? thisHour - 20 * HOUR_MS + 37 * 60_000 : thisHour - 62 * DAY_MS + 37 * 60_000;
  // Two idle stretches of 48 h: each holds a whole calendar day in any time zone,
  // recorded with nothing used (the heatmap's recorded zero).
  const idle = (hour: number) => [9, 23].some(d => hour >= thisHour - (d + 1) * DAY_MS && hour < thisHour - (d - 1) * DAY_MS);
  const r = rng(42);
  const buckets: UsageBucket[] = [];
  const incidents: IncidentBucket[] = [];
  for (let hour = Math.floor(since / HOUR_MS) * HOUR_MS; hour <= thisHour; hour += HOUR_MS) {
    if (idle(hour)) continue;
    const load = diurnal(new Date(hour).getUTCHours() + 9);
    for (const m of plan) {
      const requests = Math.round(m.rate * load * (0.6 + r() * 0.8));
      if (requests <= 0) continue;
      const tokens = requests * m.size * (0.7 + r() * 0.6);
      const cached = m.provider === "anthropic" ? 0.95 : 0.5;
      buckets.push({
        hour, provider: m.provider, model: m.model, requests,
        cacheRead: Math.round(tokens * cached),
        cacheCreation: Math.round(tokens * 0.03),
        input: Math.round(tokens * (0.02 - 0.01 * cached)),
        output: Math.round(requests * (300 + r() * 900)),
      });
    }
    if (r() < 0.18) {
      incidents.push({
        hour, errors: Math.round(r() * 6), rateLimited: Math.round(r() * 14),
        throttleWaits: Math.round(r() * 300), throttleWaitMs: Math.round(r() * 3_600_000), throttleBypass: Math.round(r() * 40),
      });
    }
  }
  return { buckets: () => buckets, incidents: () => incidents, since };
}

export function fixtureSummary(kind: HistoryFixture, tz?: string, now = Date.now()) {
  return summarizeUsage(fixtureSource(kind, now), { now, tz });
}

export function fixtureSeries(kind: HistoryFixture, range: unknown, tz?: string, now = Date.now()) {
  return summarizeSeries(fixtureSource(kind, now), { now, tz, range: parseSeriesRange(range) });
}
