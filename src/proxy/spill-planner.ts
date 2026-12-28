/**
 * The spill planner: decide ahead of the wall how fast the Claude pool may
 * spend, and move whole sessions to the fallback, lowest priority first, to
 * hold it there.
 *
 * Without it the pool runs flat out until the last seat is spent, and then
 * every request, the main conversation included, goes to the fallback until
 * a seat resets. When the pool is short anyway (its seats hold less than the
 * demand it will see before they refill), the fallback serves the same total
 * either way; what changes is WHICH requests it serves. The planner spends
 * the scarce Claude quota on the sessions that need it most and keeps the
 * pool from going dark.
 *
 * How fast Claude may spend (`claudeShare`). The pool's supply only grows at
 * a seat's reset, so the binding constraints sit just before each reset:
 *
 *     S(T) = quota left now + refills that land before T
 *     D(T) = forecast demand from now until T
 *     share = min(1, min over T of S(T) / D(T))
 *
 * with T over every reset within the horizon and the horizon's end. The
 * target is an absolute rate, share x the forecast for this hour, re-judged
 * every minute: a receding-horizon "taut string" that never runs the pool dry
 * before supply returns. A forecast off by a constant factor cancels out of
 * the rate (it scales S/D and the hour's forecast inversely), and a burst the
 * forecast missed is spilled rather than burnt.
 *
 * Who moves (`SpillPlanner`). Sessions are measured, not sampled: each one's
 * recent spend is tracked, and while Claude spends over the target the
 * planner moves the session of the most expendable class (haiku and anything
 * marked low, then sonnet, then opus; frontier is protected by default) with
 * the largest recent spend, so one switch moves the most. Under the target it
 * brings sessions back, most important class first, passing over any too busy
 * for the room left. A session stays where it was put: its prompt cache lives
 * there, and a switch rewrites the prefix.
 * A session the fallback could not take (too large, provider down, budget
 * spent) is held on Claude for a while instead of being moved again.
 */

import { claudeTierOf } from "../protocol/model-ref.js";
import { isShortRequest } from "./short-request.js";

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
export const WEEK_MS = 7 * 24 * HOUR_MS;

/** Spill classes, most expendable first. */
export type SpillClass = "haiku" | "sonnet" | "opus" | "frontier";
export const SPILL_ORDER: readonly SpillClass[] = ["haiku", "sonnet", "opus", "frontier"];

export interface PlannerSeat {
  id: string;
  /** Cost-weighted tokens left in the open 7-day window; 0 while spent, null if unknown. */
  remaining: number | null;
  /** When the 7-day window resets, epoch ms; null when unknown. */
  resetAt: number | null;
  /** Cost-weighted tokens a full week holds; null when unknown. */
  weekly: number | null;
}

export interface ShareInput {
  now: number;
  /** Seats that can serve now or after a reset. Leave out disabled and dead ones. */
  seats: ReadonlyArray<PlannerSeat>;
  /** Forecast pool demand between two instants (cost-weighted tokens). */
  forecast: (from: number, to: number) => number;
  horizonMs?: number;
}

export interface SharePlan {
  /** Share of the forecast demand Claude can carry, 0–1. */
  share: number;
  /** The instant that limits the share: a reset, or the horizon end. Null when nothing limits it. */
  bindingAt: number | null;
  /** Supply and demand up to `bindingAt`. */
  supply: number | null;
  demand: number | null;
  reason: string;
}

/**
 * A seat as the planner may spend it: the operator's `weeklyLimitPercent` holds
 * part of the week back, now and after every reset. Counting that part as
 * supply promised quota the pool then refuses to serve. Unknown stays unknown.
 */
export function cappedSeat(
  remaining: number | null, weekly: number | null, limitPercent: number,
): Pick<PlannerSeat, "remaining" | "weekly"> {
  const cap = Math.min(100, Math.max(0, limitPercent)) / 100;
  if (cap === 1) return { remaining, weekly };
  if (weekly === null) return { remaining: null, weekly: null };
  return { remaining: remaining === null ? null : Math.max(0, remaining - weekly * (1 - cap)), weekly: weekly * cap };
}

/** Pure. See the header: min over every reset of supply-before-it over demand-until-it. */
export function claudeShare(input: ShareInput): SharePlan {
  const { now } = input;
  const horizon = now + (input.horizonMs ?? WEEK_MS);
  const known = input.seats.map(s => s.weekly).filter((w): w is number => w !== null && w > 0);
  const meanWeekly = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : null;
  if (input.seats.length === 0) return { share: 1, bindingAt: null, supply: null, demand: null, reason: "no seats" };

  let supplyNow = 0;
  const refills: Array<{ at: number; amount: number }> = [];
  for (const s of input.seats) {
    let remaining = s.remaining;
    let resetAt = s.resetAt;
    const weekly = s.weekly ?? meanWeekly;
    // A reading from a window that has since rolled: the seat is full again.
    if (resetAt !== null && resetAt <= now) {
      remaining = weekly;
      resetAt += Math.max(1, Math.ceil((now - resetAt) / WEEK_MS)) * WEEK_MS;
    }
    if (remaining === null) {
      return { share: 1, bindingAt: null, supply: null, demand: null, reason: `quota left on ${s.id} is unknown` };
    }
    supplyNow += Math.max(0, remaining);
    if (resetAt === null) continue;
    if (weekly === null) {
      return { share: 1, bindingAt: null, supply: null, demand: null, reason: `size of ${s.id} is unknown` };
    }
    for (let r = resetAt; r < horizon; r += WEEK_MS) refills.push({ at: r, amount: weekly });
  }
  refills.sort((a, b) => a.at - b.at);

  let best: SharePlan = { share: 1, bindingAt: null, supply: null, demand: null, reason: "supply covers the forecast" };
  let supply = supplyNow;
  const check = (at: number) => {
    const demand = input.forecast(now, at);
    if (!(demand > 0)) return;
    const ratio = supply / demand;
    if (ratio < best.share) best = { share: Math.max(0, ratio), bindingAt: at, supply, demand, reason: "" };
  };
  for (const refill of refills) {
    // Just before this refill, everything earlier counts, this one does not.
    check(refill.at);
    supply += refill.amount;
  }
  check(horizon);
  if (best.bindingAt !== null) {
    const hours = Math.round((best.bindingAt - now) / HOUR_MS);
    best.reason = `seats hold ${Math.round(best.share * 100)}% of the demand forecast for the next ${hours}h`;
  }
  return best;
}

/**
 * The spill class of a request. Opus and frontier keep their tier whatever
 * else is true; otherwise a short one-shot or a request marked low counts as
 * haiku. An unrecognised model counts as opus: spilled only as late as opus.
 */
export function spillClassOf(model: string | undefined, body?: unknown, priorityHeader?: unknown): SpillClass {
  const tier = claudeTierOf(model);
  if (tier === "frontier") return "frontier";
  if (tier === "opus" || tier === null) return "opus";
  if (typeof priorityHeader === "string" && priorityHeader.trim().toLowerCase() === "low") return "haiku";
  if (body !== undefined && isShortRequest(body)) return "haiku";
  return tier;
}

export interface SpillPlannerConfig {
  enabled: boolean;
  /** Without it the planner judges and counts but sends nothing to the fallback. */
  enforce: boolean;
  /** Classes never moved to the fallback ahead of the wall. */
  protect: SpillClass[];
  horizonHours: number;
  /** Spilling starts once the seats hold less than this share of the forecast ... */
  startBelow: number;
  /** ... and stops once they hold at least this much. */
  stopAbove: number;
  /** Sessions move to the fallback while Claude spends over target x (1 + band),
   *  and back while that keeps it under target x (1 - band). */
  band: number;
  /** At most this many sessions move per minute, either way. */
  movesPerMinute: number;
}

/**
 * Spilling starts late on purpose. Starting at 0.95 sent sessions away while
 * every seat was still open, spent the fallback's credit days before the wall
 * it was for, and spilled for nothing whenever the forecast ran high. Starting
 * at 0.7 protects frontier and the pool about as well (docs/fallback/simulation.md).
 */
export const DEFAULT_SPILL_PLANNER: SpillPlannerConfig = {
  enabled: false,
  enforce: false,
  protect: ["frontier"],
  horizonHours: 168,
  startBelow: 0.7,
  stopAbove: 0.8,
  band: 0.1,
  movesPerMinute: 2,
};

/** `routing.spillPlanner` from config, every bad field at its default. */
export function resolveSpillPlannerConfig(raw: unknown): SpillPlannerConfig {
  const d = DEFAULT_SPILL_PLANNER;
  if (typeof raw !== "object" || raw === null) return { ...d, protect: [...d.protect] };
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, def: number, lo: number, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : def;
  const protect = Array.isArray(r["protect"])
    ? [...new Set(r["protect"].filter((c): c is SpillClass => SPILL_ORDER.includes(c as SpillClass)))]
    : [...d.protect];
  const startBelow = num(r["startBelow"], d.startBelow, 0, 1);
  return {
    enabled: r["enabled"] === true,
    enforce: r["enforce"] === true,
    protect,
    horizonHours: num(r["horizonHours"], d.horizonHours, 1, 24 * 31),
    startBelow,
    stopAbove: Math.max(startBelow, num(r["stopAbove"], d.stopAbove, 0, 1)),
    band: num(r["band"], d.band, 0.01, 0.5),
    movesPerMinute: Math.round(num(r["movesPerMinute"], d.movesPerMinute, 1, 50)),
  };
}

export interface SpillPlannerDeps {
  now?: () => number;
  seats: () => ReadonlyArray<PlannerSeat>;
  forecast: (from: number, to: number) => number;
  /** Whether the fallback can take spilled sessions now (configured, keyed,
   *  within budget). While it cannot, nothing is spilled. */
  fallbackReady?: () => boolean;
}

type Lane = "claude" | "fallback";

interface TrackedSession {
  cls: SpillClass;
  lane: Lane;
  /** Exponentially decayed spend, cost-weighted tokens per hour, as of `at`. */
  rate: number;
  at: number;
  /** The fallback could not take it: keep it on Claude until then. */
  heldUntil: number;
  /** A request of it was judged for the fallback since it last moved there. A
   *  Claude answer before that is one already in flight when it moved. */
  sentToFallback: boolean;
}

/** Decay constant of the spend rates. */
const RATE_TAU_MS = 20 * MIN_MS;
/** A session not seen for this long is forgotten. */
const SESSION_IDLE_MS = 60 * MIN_MS;
/** Fallback-lane sessions named in the snapshot. */
const WAITING_SHOWN = 10;
/** How long a session the fallback refused stays on Claude. */
const HOLD_MS = 30 * MIN_MS;

const decayed = (rate: number, at: number, now: number) => rate * Math.exp(-Math.max(0, now - at) / RATE_TAU_MS);

export interface SpillPlannerSnapshot {
  enabled: boolean;
  enforce: boolean;
  protect: SpillClass[];
  /** Whether spilling is on (judged; acted on only under enforce). */
  spilling: boolean;
  /** False while the fallback cannot take spilled sessions; spilling is then off. */
  fallbackReady: boolean;
  plan: SharePlan | null;
  /** Claude spend the planner holds to, and what it is now (cost-weighted tokens per hour). */
  targetPerHour: number | null;
  claudePerHour: number;
  fallbackPerHour: number;
  /** Sessions on each lane, by class. */
  sessions: Record<SpillClass, { claude: number; fallback: number }>;
  /** The busiest sessions on the fallback lane: id prefix, class, recent spend
   *  an hour, and whether it fits the room left on Claude. While Claude is
   *  under target, one that does not fit is why it stays away. */
  waiting: Array<{ session: string; cls: SpillClass; perHour: number; fits: boolean }>;
  /** Sessions moved either way since start. */
  moves: { toFallback: number; toClaude: number };
  updatedAt: number | null;
}

export class SpillPlanner {
  private spilling = false;
  private fallbackReady = true;
  private plan: SharePlan | null = null;
  private target: number | null = null;
  private updatedAt: number | null = null;
  private readonly sessions = new Map<string, TrackedSession>();
  /** Spend without a session, by lane. */
  private readonly anon = { claude: { rate: 0, at: 0 }, fallback: { rate: 0, at: 0 } };
  private readonly moves = { toFallback: 0, toClaude: 0 };

  constructor(readonly config: SpillPlannerConfig, private readonly deps: SpillPlannerDeps) {}

  private now(): number { return (this.deps.now ?? Date.now)(); }

  private laneRate(lane: Lane, now: number): number {
    let total = decayed(this.anon[lane].rate, this.anon[lane].at, now);
    for (const s of this.sessions.values()) if (s.lane === lane) total += decayed(s.rate, s.at, now);
    return total;
  }

  /** Re-judge the target from the latest seats and forecast, then move sessions toward it. */
  update(): void {
    if (!this.config.enabled) return;
    const now = this.now();
    for (const [id, s] of this.sessions) if (now - s.at > SESSION_IDLE_MS) this.sessions.delete(id);
    this.plan = claudeShare({ now, seats: this.deps.seats(), forecast: this.deps.forecast, horizonMs: this.config.horizonHours * HOUR_MS });
    this.fallbackReady = this.deps.fallbackReady?.() ?? true;
    if (!this.spilling && this.plan.share < this.config.startBelow) this.spilling = true;
    else if (this.spilling && this.plan.share >= this.config.stopAbove) this.spilling = false;
    if (!this.fallbackReady) this.spilling = false;
    this.target = this.spilling ? this.plan.share * this.deps.forecast(now, now + HOUR_MS) : null;
    this.updatedAt = now;

    if (this.target === null) {
      // Not spilling: everyone home.
      for (const s of this.sessions.values()) if (s.lane === "fallback") { s.lane = "claude"; this.moves.toClaude++; }
      return;
    }
    const { band } = this.config;
    let claude = this.laneRate("claude", now);
    let budget = this.config.movesPerMinute;
    const live = [...this.sessions.values()];
    const order = (c: SpillClass) => SPILL_ORDER.indexOf(c);
    if (claude > this.target * (1 + band)) {
      const out = live
        .filter(s => s.lane === "claude" && !this.config.protect.includes(s.cls) && s.heldUntil <= now)
        .sort((a, b) => order(a.cls) - order(b.cls) || decayed(b.rate, b.at, now) - decayed(a.rate, a.at, now));
      for (const s of out) {
        if (budget-- <= 0 || claude <= this.target) break;
        this.moveOut(s);
        claude -= decayed(s.rate, s.at, now);
      }
    } else if (claude < this.returnLine()) {
      const back = live
        .filter(s => s.lane === "fallback")
        .sort((a, b) => order(b.cls) - order(a.cls) || decayed(a.rate, a.at, now) - decayed(b.rate, b.at, now));
      for (const s of back) {
        const r = decayed(s.rate, s.at, now);
        if (budget <= 0) break;
        // Too busy for the room left: pass over it, so one large session does
        // not keep every smaller one off Claude while the target goes unused.
        // The room ends at the band's lower edge, not at the target: filled to
        // the target, the next busy minute sends a session straight back out.
        if (claude + r > this.returnLine()) continue;
        budget--;
        s.lane = "claude";
        this.moves.toClaude++;
        claude += r;
      }
    }
  }

  /** Claude spend up to which sessions are brought back; no limit while not spilling. */
  private returnLine(): number {
    return this.target === null ? Infinity : this.target * (1 - this.config.band);
  }

  private moveOut(s: TrackedSession): void {
    s.lane = "fallback";
    s.sentToFallback = false;
    this.moves.toFallback++;
  }

  /** Whether this request's session belongs on the fallback lane (judged even when not enforcing). */
  judge(
    model: string | undefined,
    sessionId: string,
    body?: unknown,
    priorityHeader?: unknown,
    /** The request carries Claude Code's auto-mode safeguards pair
     *  (proxy/safeguards.ts): only Anthropic can classify it, so the planner
     *  must never send it to the fallback. The session itself is left alone —
     *  this request simply does not move it out. */
    safeguards = false,
  ): boolean {
    if (safeguards) return false;
    if (!this.config.enabled || !this.spilling || this.target === null) return false;
    const cls = spillClassOf(model, body, priorityHeader);
    const now = this.now();
    if (!sessionId) {
      // No session to keep together: the expendable classes go while Claude is over target.
      return !this.config.protect.includes(cls) && cls !== "opus" && this.laneRate("claude", now) > this.target;
    }
    let s = this.sessions.get(sessionId);
    if (!s) {
      // A new session takes Claude while there is room under the target, or
      // when it outranks a session already there: that one moves out instead
      // (the session of the lowest class, the busiest within it).
      let lane: Lane = "claude";
      if (!this.config.protect.includes(cls) && this.laneRate("claude", now) >= this.target) {
        const order = (c: SpillClass) => SPILL_ORDER.indexOf(c);
        const victim = [...this.sessions.values()]
          .filter(v => v.lane === "claude" && order(v.cls) < order(cls) && !this.config.protect.includes(v.cls) && v.heldUntil <= now)
          .sort((a, b) => order(a.cls) - order(b.cls) || decayed(b.rate, b.at, now) - decayed(a.rate, a.at, now))[0];
        if (victim) this.moveOut(victim); else lane = "fallback";
      }
      s = { cls, lane, rate: 0, at: now, heldUntil: 0, sentToFallback: false };
      this.sessions.set(sessionId, s);
    }
    // A session keeps its first class: a subagent's haiku call rides with its parent.
    if (s.lane === "fallback") s.sentToFallback = true;
    return s.lane === "fallback";
  }

  /** `judge`, but true only when the planner may act on it. */
  shouldSpill(model: string | undefined, sessionId: string, body?: unknown, priorityHeader?: unknown, safeguards = false): boolean {
    return this.judge(model, sessionId, body, priorityHeader, safeguards) && this.config.enforce;
  }

  /**
   * Spend observed after a response: `servedBy` is where it actually went.
   * A fallback-lane session served by Claude was refused by the fallback (or
   * the planner is only observing): it is held on Claude for a while.
   */
  observe(sessionId: string, model: string | undefined, costWeighted: number, servedBy: Lane): void {
    if (!this.config.enabled || !(costWeighted > 0)) return;
    const now = this.now();
    const add = (r: { rate: number; at: number }) => {
      r.rate = decayed(r.rate, r.at, now) + costWeighted * (HOUR_MS / RATE_TAU_MS);
      r.at = now;
    };
    if (!sessionId) { add(this.anon[servedBy]); return; }
    let s = this.sessions.get(sessionId);
    if (!s) {
      s = { cls: spillClassOf(model), lane: servedBy, rate: 0, at: now, heldUntil: 0, sentToFallback: false };
      this.sessions.set(sessionId, s);
    }
    if (s.lane === "fallback" && servedBy === "claude" && s.sentToFallback && this.config.enforce) {
      s.lane = "claude";
      s.heldUntil = now + HOLD_MS;
    }
    add(s);
  }

  snapshot(): SpillPlannerSnapshot {
    const now = this.now();
    const sessions = Object.fromEntries(SPILL_ORDER.map(c => [c, { claude: 0, fallback: 0 }])) as SpillPlannerSnapshot["sessions"];
    for (const s of this.sessions.values()) sessions[s.cls][s.lane]++;
    const claudePerHour = this.laneRate("claude", now);
    const waiting = [...this.sessions]
      .filter(([, s]) => s.lane === "fallback")
      .map(([id, s]) => {
        const perHour = decayed(s.rate, s.at, now);
        return { session: id.slice(0, 8), cls: s.cls, perHour, fits: claudePerHour + perHour <= this.returnLine() };
      })
      .sort((a, b) => b.perHour - a.perHour)
      .slice(0, WAITING_SHOWN);
    return {
      enabled: this.config.enabled,
      enforce: this.config.enforce,
      protect: [...this.config.protect],
      spilling: this.config.enabled && this.spilling,
      fallbackReady: this.fallbackReady,
      plan: this.plan,
      targetPerHour: this.target,
      claudePerHour,
      fallbackPerHour: this.laneRate("fallback", now),
      sessions,
      waiting,
      moves: { ...this.moves },
      updatedAt: this.updatedAt,
    };
  }
}
