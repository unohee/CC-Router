/**
 * A simulator of the pool and its fallbacks, in five-minute steps over days:
 * where each session's demand is served (a Claude seat, Ollama, OpenGateway,
 * or nowhere, so the client waits on a 429) under a routing policy.
 *
 * It drives the router's own decision code: decideOllamaFallback for every
 * fallback choice (spill and blackout alike) and SpillPlanner for the planned
 * policies. What it models instead of running:
 *
 * - **Seats.** Each has a 7-day window with a fixed reset and, if the scenario
 *   gives one, a 5-hour window that opens on first use. Within the pool, demand
 *   goes to the usable seat whose 7-day window resets first, so no policy is
 *   penalised for stranding a seat the placement code would not have used:
 *   placement between seats is the balance simulator's subject (../balance).
 * - **Fallbacks.** A balance in USD drawn at a flat price per million
 *   cost-weighted tokens, outage windows, and, for Ollama, the router's daily
 *   budget (the spendable balance spread over the days left in the period).
 *   A provider at zero balance refuses.
 * - **Clients.** Sessions arrive by an hourly profile and live for a while.
 *   Each step a class's demand is split evenly over its open sessions. A
 *   session that changes provider pays `switchPenalty` once on the new one:
 *   its prompt prefix is written again there. Demand nobody serves is counted
 *   and dropped (the client would wait and retry; the backlog is not
 *   replayed, which flatters every policy equally).
 *
 * Deterministic: a seeded generator, no clock reads.
 */
import { decideOllamaFallback, type ResolvedOllamaFallbackConfig } from "../../providers/ollama/fallback-policy.js";
import type { OllamaBudgetVerdict } from "../../providers/ollama/daily-budget.js";
import type { ClassMix } from "./scenarios.js";
import {
  SPILL_ORDER, SpillPlanner, resolveSpillPlannerConfig,
  type PlannerSeat, type SpillClass,
} from "../../proxy/spill-planner.js";
import { rng } from "../balance/sim.js";

export const MIN_MS = 60_000;
export const HOUR_MS = 60 * MIN_MS;
export const DAY_MS = 24 * HOUR_MS;
export const WEEK_MS = 7 * DAY_MS;
const STEP_MS = 5 * MIN_MS;
/** Runs start on a Monday, 00:00 UTC, so hour-of-day profiles line up. */
export const SIM_EPOCH = Date.UTC(2026, 10, 16, 0, 0);

export const MODEL_OF: Record<SpillClass, string> = {
  frontier: "claude-fable-5-2", opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5",
};

export interface SimSeat {
  id: string;
  /** Cost-weighted tokens a full week holds. */
  weekly: number;
  /** Share of the week already spent at the start. */
  used: number;
  /** Hours from the start until the 7-day window resets. */
  resetInHours: number;
  /** Cost-weighted tokens one 5-hour window holds; absent when the seat reports none. */
  fiveHour?: number;
  /** Hours (from, to) the seat is unhealthy: refused, and left out of the plan. */
  down?: Array<[number, number]>;
}

export interface SimFallback {
  /** USD per million cost-weighted tokens. */
  usdPerMtok: number;
  balanceUsd: number;
  /** Hours (from, to) the provider answers 5xx. */
  outages?: Array<[number, number]>;
  /** Ollama only: the router's daily budget gate, over a period this many days long from the start. */
  dailyBudgetDays?: number;
}

export interface Scenario {
  name: string;
  summary: string;
  days: number;
  seed: number;
  seats: SimSeat[];
  demand: {
    /** Mean demand as a multiple of the pool's weekly supply rate. */
    level: number;
    /** Multiplier by hour from the start, for bursts. */
    burst?: (hour: number) => number;
    /** Relative demand by class. */
    mix: ClassMix;
    /** Sessions opened per hour, around the clock; each one's spend follows the workday curve. */
    sessionsPerHour: number;
    meanSessionHours: number;
    /** Share of sessions too large for a fallback's context window. */
    tooLarge?: number;
  };
  /** The planner's forecast relative to the real demand (forecast error). */
  forecastScale?: number;
  ollama: SimFallback;
  opengateway: SimFallback;
  /** Cost-weighted tokens a provider switch costs the session (its prefix rewritten). */
  switchPenalty: number;
}

export type PolicyName = "reactive" | "governor-spill" | "planner" | "planner-keep-opus";
export const POLICIES: readonly PolicyName[] = ["reactive", "governor-spill", "planner", "planner-keep-opus"];

type Provider = "claude" | "ollama" | "opengateway" | "unserved";
export interface Totals { claude: number; ollama: number; opengateway: number; unserved: number }

export interface SimResult {
  scenario: string;
  policy: PolicyName;
  byClass: Record<SpillClass, Totals>;
  /** Share of each class's demand Claude served. */
  claudeShare: Record<SpillClass, number>;
  /** Hours no seat could serve at all. */
  blackoutHours: number;
  /** Hours some frontier demand was served off Claude or not at all. */
  frontierOffHours: number;
  /** Hours some frontier or opus demand was served off Claude or not at all. */
  premiumOffHours: number;
  /** Hours some demand went unserved (the client waited on a 429). */
  unservedHours: number;
  usd: { ollama: number; opengateway: number };
  left: { ollama: number; opengateway: number };
  /** Seat quota left unused at a reset. */
  stranded: number;
  /** Seat quota still left when the run ends: kept for after it, not lost. */
  carry: number;
  sessions: number;
  switches: number;
  /** Cost-weighted tokens spent rewriting prefixes after a switch. */
  penalty: number;
  /** Demand sent to a fallback while a seat could still have served it. */
  spilled: number;
  /** Per hour, when asked for: where demand went. */
  timeline?: Array<Totals & { hour: number; blackout: boolean }>;
}

const ZERO = (): Totals => ({ claude: 0, ollama: 0, opengateway: 0, unserved: 0 });
const inWindows = (h: number, w?: Array<[number, number]>) => !!w?.some(([a, b]) => h >= a && h < b);

/** A workday curve by UTC hour, mean 1. */
export const WORKDAY: number[] = (() => {
  const raw = [0.5, 0.5, 0.9, 1.3, 1.3, 1.2, 1.1, 1.1, 1.4, 1.6, 1.3, 1.2, 1.4, 1.5, 1.2, 0.9, 0.7, 0.5, 0.35, 0.35, 0.35, 0.4, 0.3, 0.5];
  const mean = raw.reduce((a, b) => a + b, 0) / raw.length;
  return raw.map(x => x / mean);
})();

interface SeatState {
  spec: SimSeat;
  used: number;
  resetAt: number;
  fhUsed: number;
  fhResetAt: number | null;
}

interface Session {
  id: string;
  cls: SpillClass;
  endAt: number;
  tooLarge: boolean;
  /** Relative intensity, lognormal with mean 1. */
  weight: number;
  last: Provider | null;
}

const fallbackConfig = (spill: ResolvedOllamaFallbackConfig["spill"]): ResolvedOllamaFallbackConfig => ({
  baseUrl: "http://fallback.invalid", apiKeyEnv: "SIM_KEY", minWaitSeconds: 0, model: "fallback-model",
  tierMap: {}, tierEffort: {}, contextTokens: 1_600_000, keyRequired: false, autoTierMap: false, spill,
});

export function simulate(sc: Scenario, policy: PolicyName, opts: { timeline?: boolean } = {}): SimResult {
  const rand = rng(sc.seed);
  const start = SIM_EPOCH;
  const end = start + sc.days * DAY_MS;
  const seats: SeatState[] = sc.seats.map(s => ({
    spec: s, used: s.used * s.weekly, resetAt: start + s.resetInHours * HOUR_MS, fhUsed: 0, fhResetAt: null,
  }));
  const supplyPerHour = sc.seats.reduce((a, s) => a + s.weekly, 0) / (WEEK_MS / HOUR_MS);
  const baseRate = (t: number) => sc.demand.level * supplyPerHour * WORKDAY[new Date(t).getUTCHours()];
  const mixTotal = SPILL_ORDER.reduce((a, c) => a + sc.demand.mix[c], 0);

  const hourOf = (t: number) => (t - start) / HOUR_MS;
  const seatUsable = (s: SeatState, t: number) =>
    !inWindows(hourOf(t), s.spec.down) && s.used < s.spec.weekly - 1
    && (s.spec.fiveHour === undefined || s.fhUsed < s.spec.fiveHour - 1);

  // Fallback money.
  const money = { ollama: sc.ollama.balanceUsd, opengateway: sc.opengateway.balanceUsd };
  const spent = { ollama: 0, opengateway: 0 };
  let budgetDay = -1, budgetAllowance = 0, budgetSpentToday = 0;
  const budgetVerdict = (t: number): OllamaBudgetVerdict | null => {
    const days = sc.ollama.dailyBudgetDays;
    if (days === undefined) return null;
    const day = Math.floor((t - start) / DAY_MS);
    if (day !== budgetDay) {
      budgetDay = day;
      budgetAllowance = money.ollama / Math.max(1, days - day);
      budgetSpentToday = 0;
    }
    const allow = budgetSpentToday < budgetAllowance;
    return {
      allow, reason: allow ? "ok" : "budget-exhausted", budgetUsd: budgetAllowance,
      spentUsd: budgetSpentToday, remainingUsd: Math.max(0, budgetAllowance - budgetSpentToday), day: String(day),
    };
  };
  const fallbackUp = (name: "ollama" | "opengateway", t: number) =>
    money[name] > 0 && !inWindows(hourOf(t), sc[name].outages);

  // The planner, configured as the router would be.
  const planner = policy === "planner" || policy === "planner-keep-opus"
    ? new SpillPlanner(resolveSpillPlannerConfig({
      enabled: true, enforce: true, protect: policy === "planner" ? ["frontier"] : ["frontier", "opus"],
    }), {
      now: () => clock,
      seats: (): PlannerSeat[] => seats
        .filter(s => !inWindows(hourOf(clock), s.spec.down))
        .map(s => ({ id: s.spec.id, remaining: Math.max(0, s.spec.weekly - s.used), resetAt: s.resetAt, weekly: s.spec.weekly })),
      forecast: (from, to) => {
        let total = 0;
        for (let h = Math.floor(from / HOUR_MS) * HOUR_MS; h < to; h += HOUR_MS) {
          const overlap = Math.min(to, h + HOUR_MS) - Math.max(from, h);
          if (overlap > 0) total += baseRate(h) * (sc.forecastScale ?? 1) * (overlap / HOUR_MS);
        }
        return total;
      },
      fallbackReady: () => fallbackUp("ollama", clock) && (budgetVerdict(clock)?.allow ?? true),
    })
    : null;
  const spillCfg = policy === "governor-spill" ? { tiers: ["haiku" as const, "sonnet" as const], poolUtil: 0.9 } : null;
  const ollamaCfg = fallbackConfig(spillCfg);
  const ogCfg = fallbackConfig(null);

  const byClass = Object.fromEntries(SPILL_ORDER.map(c => [c, ZERO()])) as Record<SpillClass, Totals>;
  const res = {
    blackoutHours: 0, frontierOffHours: 0, premiumOffHours: 0, unservedHours: 0,
    stranded: 0, switches: 0, penalty: 0, spilled: 0,
  };
  const timeline: NonNullable<SimResult["timeline"]> = [];
  const sessions: Session[] = [];
  let made = 0;
  const open = (cls: SpillClass, t: number): Session => {
    const s: Session = {
      id: `s-${sc.seed}-${made++}`, cls, last: null,
      endAt: t + Math.max(STEP_MS, -Math.log(1 - rand()) * sc.demand.meanSessionHours * HOUR_MS),
      tooLarge: rand() < (sc.demand.tooLarge ?? 0),
      weight: Math.exp(0.8 * gauss() - 0.32),
    };
    sessions.push(s);
    return s;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const pickClass = (): SpillClass => {
    let x = rand() * mixTotal;
    for (const c of SPILL_ORDER) { x -= sc.demand.mix[c]; if (x < 0) return c; }
    return "opus";
  };

  // The run opens on a pool already in use.
  for (let i = Math.round(sc.demand.sessionsPerHour * sc.demand.meanSessionHours); i > 0; i--) open(pickClass(), start);

  let clock = start;
  for (let t = start; t < end; t += STEP_MS) {
    clock = t;
    const stepH = STEP_MS / HOUR_MS;
    // Resets.
    for (const s of seats) {
      while (t >= s.resetAt) {
        res.stranded += Math.max(0, s.spec.weekly - s.used);
        s.used = 0;
        s.resetAt += WEEK_MS;
      }
      if (s.fhResetAt !== null && t >= s.fhResetAt) { s.fhUsed = 0; s.fhResetAt = null; }
    }
    // Arrivals and departures.
    const arrivals = sc.demand.sessionsPerHour * stepH;
    let n = Math.floor(arrivals) + (rand() < arrivals % 1 ? 1 : 0);
    while (n-- > 0) open(pickClass(), t);
    for (let i = sessions.length - 1; i >= 0; i--) if (sessions[i].endAt <= t) sessions.splice(i, 1);

    planner?.update();
    const anyUsable = seats.some(s => seatUsable(s, t));
    if (!anyUsable) res.blackoutHours += stepH;
    const poolWaitSeconds = () => {
      let wait = Infinity;
      for (const s of seats) {
        const h = hourOf(t);
        const downEnd = s.spec.down?.find(([a, b]) => h >= a && h < b)?.[1];
        let ready = t;
        if (downEnd !== undefined) ready = Math.max(ready, start + downEnd * HOUR_MS);
        if (s.used >= s.spec.weekly - 1) ready = Math.max(ready, s.resetAt);
        if (s.spec.fiveHour !== undefined && s.fhUsed >= s.spec.fiveHour - 1 && s.fhResetAt !== null) ready = Math.max(ready, s.fhResetAt);
        wait = Math.min(wait, (ready - t) / 1000);
      }
      return Math.max(0, Math.ceil(wait));
    };
    // Tight, as server.ts reads it: no usable seat still under the spill line
    // on the 5-hour window. A seat that reports none reads 0.
    const poolTight = () => !seats.some(s => seatUsable(s, t)
      && (s.spec.fiveHour === undefined ? 0 : s.fhUsed / s.spec.fiveHour) < 0.9);

    const burst = sc.demand.burst?.(hourOf(t)) ?? 1;
    const off = { frontier: false, premium: false, unserved: false };
    const order = [...sessions].sort(() => rand() - 0.5);
    // A session's spend: the expected demand per open session, by its own weight.
    // Classes are drawn by demand share, so each class's mean is its share.
    const perSession = baseRate(t) * burst * stepH / (sc.demand.sessionsPerHour * sc.demand.meanSessionHours);

    for (const sess of order) {
      let amount = perSession * sess.weight;
      const decide = (cfg: ResolvedOllamaFallbackConfig, available: boolean, withPlanner: boolean) => decideOllamaFallback({
        config: cfg,
        claudeModel: MODEL_OF[sess.cls],
        anthropicAvailable: () => available,
        poolWaitSeconds,
        estimatedPromptTokens: sess.tooLarge ? 2_000_000 : 100_000,
        apiKey: () => "sim",
        budget: cfg === ollamaCfg ? () => budgetVerdict(t) : undefined,
        poolTight,
        ...(withPlanner && planner ? { plannedSpill: () => planner.shouldSpill(MODEL_OF[sess.cls], sess.id) } : {}),
      });
      // The blackout chain: Ollama, then OpenGateway, then the client waits.
      const chain = (): Provider => {
        if (fallbackUp("ollama", t) && decide(ollamaCfg, false, false).use) return "ollama";
        if (fallbackUp("opengateway", t) && decide(ogCfg, false, false).use) return "opengateway";
        return "unserved";
      };
      let want: Provider;
      if (!anyUsable) want = chain();
      else if (fallbackUp("ollama", t) && decide(ollamaCfg, true, true).use) want = "ollama";
      // Ollama refused a planned spill: the chain falls through to OpenGateway
      // with the same planner lane, as routes/messages-cross-route.ts now does.
      else if (fallbackUp("opengateway", t) && decide(ogCfg, true, true).use) want = "opengateway";
      else want = "claude";
      // Both fallbacks take spill traffic when the pool could still serve:
      // OpenGateway is the last provider that keeps a planned session off Claude.
      if ((want === "ollama" || want === "opengateway") && anyUsable) res.spilled += amount;

      if (sess.last !== null && want !== "unserved" && want !== sess.last) {
        res.switches++;
        res.penalty += sc.switchPenalty;
        amount += sc.switchPenalty;
      }

      const serve = (p: Provider, x: number) => {
        byClass[sess.cls][p] += x;
        if (opts.timeline) {
          const hour = Math.floor(hourOf(t));
          while (timeline.length <= hour) timeline.push({ hour: timeline.length, blackout: false, claude: 0, ollama: 0, opengateway: 0, unserved: 0 });
          timeline[hour][p] += x;
          if (!anyUsable) timeline[hour].blackout = true;
        }
        if (p === "ollama" || p === "opengateway") {
          const usd = x / 1e6 * sc[p].usdPerMtok;
          money[p] = Math.max(0, money[p] - usd);
          spent[p] += usd;
          if (p === "ollama") budgetSpentToday += usd;
        }
        if (p !== "claude" && x > 0 && sess.cls === "frontier") off.frontier = true;
        if (p !== "claude" && x > 0 && (sess.cls === "frontier" || sess.cls === "opus")) off.premium = true;
        if (p === "unserved" && x > 0) off.unserved = true;
        if (p !== "unserved") {
          sess.last = p;
          planner?.observe(sess.id, MODEL_OF[sess.cls], x, p === "claude" ? "claude" : "fallback");
        }
      };

      if (want !== "claude") { serve(want, amount); continue; }
      // Claude: the usable seat that resets first; a spent seat fails over.
      let left = amount;
      for (const s of [...seats].filter(x => seatUsable(x, t)).sort((a, b) => a.resetAt - b.resetAt)) {
        let room = s.spec.weekly - s.used;
        if (s.spec.fiveHour !== undefined) room = Math.min(room, s.spec.fiveHour - s.fhUsed);
        const take = Math.min(left, Math.max(0, room));
        if (take <= 0) continue;
        s.used += take;
        if (s.spec.fiveHour !== undefined) {
          s.fhUsed += take;
          if (s.fhResetAt === null) s.fhResetAt = t + 5 * HOUR_MS;
        }
        left -= take;
        if (left <= 0) break;
      }
      serve("claude", amount - left);
      if (left > 0) serve(chain(), left);
    }
    if (off.frontier) res.frontierOffHours += stepH;
    if (off.premium) res.premiumOffHours += stepH;
    if (off.unserved) res.unservedHours += stepH;
  }

  const claudeShare = Object.fromEntries(SPILL_ORDER.map(c => {
    const t = byClass[c];
    const total = t.claude + t.ollama + t.opengateway + t.unserved;
    return [c, total > 0 ? t.claude / total : 1];
  })) as Record<SpillClass, number>;
  return {
    scenario: sc.name, policy, byClass, claudeShare,
    ...res,
    usd: spent, left: { ...money },
    carry: seats.reduce((a, s) => a + Math.max(0, s.spec.weekly - s.used), 0),
    sessions: made,
    ...(opts.timeline ? { timeline } : {}),
  };
}
