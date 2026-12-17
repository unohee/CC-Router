/**
 * The fallback simulator's scenarios: every situation in which the pool can
 * no longer carry its demand alone and the fallback has to take a share.
 *
 * Synthetic and anonymous. Seats are seat-N with relative sizes; a size-1
 * seat holds UNIT cost-weighted tokens a week. Demand is a multiple of the
 * pool's weekly supply rate, on a workday curve. Fallback prices are round
 * figures of the right order, not quotes.
 */
import type { SpillClass } from "../../proxy/spill-planner.js";
import type { Scenario, SimSeat } from "./sim.js";

export const UNIT = 200_000_000;

export type ClassMix = Record<SpillClass, number>;

/** Demand by class: opus carries most of it, frontier a tenth, sonnet and haiku the rest. */
export const MIX: ClassMix = { frontier: 0.12, opus: 0.66, sonnet: 0.18, haiku: 0.04 };

const seat = (n: number, size: number, used: number, resetInHours: number, extra: Partial<SimSeat> = {}): SimSeat =>
  ({ id: `seat-${n}`, weekly: size * UNIT, used, resetInHours, ...extra });

/** Five seats, reset times spread over the week. */
const spread = (used = 0.5): SimSeat[] => [
  seat(1, 0.8, used, 30), seat(2, 1.5, used, 64), seat(3, 1, used, 98), seat(4, 1, used, 132), seat(5, 3.2, used, 160),
];

/** One seat left: four spent, waiting on resets 11 h to 4 days out; the big one 80% spent with 6 days to go. */
const oneLeft = (extra: Partial<SimSeat> = {}): SimSeat[] => [
  seat(1, 0.8, 1, 79), seat(2, 1.5, 1, 92), seat(3, 1, 1, 11), seat(4, 1, 1, 11), seat(5, 3.2, 0.8, 141, extra),
];

const demand = (level: number, extra: Partial<Scenario["demand"]> = {}): Scenario["demand"] =>
  ({ level, mix: MIX, sessionsPerHour: 3, meanSessionHours: 3, ...extra });

/** Ollama: monthly credit, about 11 days of it left. OpenGateway: a small prepaid balance. */
const ollama = (extra: Partial<Scenario["ollama"]> = {}): Scenario["ollama"] => ({ usdPerMtok: 0.5, balanceUsd: 220, ...extra });
const opengateway = (extra: Partial<Scenario["opengateway"]> = {}): Scenario["opengateway"] => ({ usdPerMtok: 0.5, balanceUsd: 5, ...extra });

const base = { days: 7, switchPenalty: 200_000 };

export const SCENARIOS: Scenario[] = [
  {
    ...base, name: "healthy", seed: 11,
    summary: "Every seat has room and demand is 80% of supply: nothing should spill.",
    seats: spread(0.4), demand: demand(0.8), ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "deficit-week", seed: 12,
    summary: "Demand runs 35% over what the seats hold all week, resets spread out.",
    seats: spread(0.5), demand: demand(1.35), ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "one-seat-left", seed: 13,
    summary: "Four seats spent; the last one carries everything until resets 11 h, 3 d and 4 d out.",
    seats: oneLeft(), demand: demand(1.3), ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "all-spent", seed: 14,
    summary: "Every seat spent, the first reset 8 h out: the fallback carries everything, Ollama down for 3 h of it.",
    seats: [seat(1, 0.8, 1, 8), seat(2, 1.5, 1, 40), seat(3, 1, 1, 70), seat(4, 1, 1, 100), seat(5, 3.2, 1, 130)],
    demand: demand(1.2), ollama: ollama({ outages: [[2, 5]] }), opengateway: opengateway(),
  },
  {
    ...base, name: "burst-day", seed: 15,
    summary: "A deficit week with one day at 2.2x demand, unforecast.",
    seats: spread(0.5), demand: demand(1.2, { burst: h => (h >= 24 && h < 48 ? 2.2 : 1) }),
    ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "ollama-outage", seed: 16,
    summary: "One seat left, and Ollama answers 5xx for six hours: OpenGateway's small balance is all there is.",
    seats: oneLeft(), demand: demand(1.3), ollama: ollama({ outages: [[2, 8]] }), opengateway: opengateway(),
  },
  {
    ...base, name: "credit-low", seed: 17,
    summary: "One seat left, Ollama down to $15 with the daily budget on: both pools are short.",
    seats: oneLeft(), demand: demand(1.3), ollama: ollama({ balanceUsd: 15, dailyBudgetDays: 11 }), opengateway: opengateway(),
  },
  {
    ...base, name: "large-context", seed: 18,
    summary: "One seat left and 15% of sessions too large for the fallback's context: only Claude can serve them.",
    seats: oneLeft(), demand: demand(1.3, { tooLarge: 0.15 }), ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "seat-loss", seed: 19,
    summary: "A deficit week in which the biggest seat fails auth for 12 hours on day 2.",
    seats: spread(0.5).map(s => (s.id === "seat-5" ? { ...s, down: [[30, 42]] as Array<[number, number]> } : s)),
    demand: demand(1.3), ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "five-hour", seed: 20,
    summary: "Seats with 5-hour windows and a bursty working day: the week has room, the afternoons do not.",
    seats: spread(0.3).map(s => ({ ...s, fiveHour: s.weekly * 0.12 })),
    demand: demand(0.9, { burst: h => (h % 24 >= 8 && h % 24 < 14 ? 1.8 : 0.7) }),
    ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "forecast-low", seed: 21,
    summary: "One seat left, and the planner's forecast reads 30% under the real demand.",
    seats: oneLeft(), demand: demand(1.3), forecastScale: 0.7, ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "forecast-high", seed: 22,
    summary: "A balanced week (demand = supply), and the planner's forecast reads 40% over: does it strand quota?",
    seats: spread(0.5), demand: demand(1.0), forecastScale: 1.4, ollama: ollama(), opengateway: opengateway(),
  },
  {
    ...base, name: "quiet-after-reset", seed: 23,
    summary: "One seat left but demand is low (half of supply): the last seat suffices, nothing should spill.",
    seats: oneLeft(), demand: demand(0.5), ollama: ollama(), opengateway: opengateway(),
  },
];
