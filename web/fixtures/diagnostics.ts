import { CONTINUITY_CAUSES, type ContinuitySnapshot, type ContinuityWindow } from "../../src/proxy/continuity-ledger";
import type { FailoverReason, FailoverSnapshot } from "../../src/proxy/failover";
import type { SeatOutcomes } from "../../src/proxy/quota-history";
import type { AccountSupply, CapacityEstimate, PoolSupply, WindowSupply } from "../../src/proxy/supply-model";

export function ctWindow(byCause: Partial<ContinuityWindow["byCause"]> = {}): ContinuityWindow {
  const full = Object.fromEntries(CONTINUITY_CAUSES.map(c => [c, byCause[c] ?? 0])) as ContinuityWindow["byCause"];
  return { total: Object.values(full).reduce((a, b) => a + b, 0), byCause: full };
}

export function continuity(over: Partial<ContinuitySnapshot> = {}, now = Date.now()): ContinuitySnapshot {
  return {
    lastHour: ctWindow(), lastDay: ctWindow(),
    handoffs: {
      lastDay: 2, droppedLastDay: 0, recent: [],
      last: { generation: 4, at: now - 60_000, fromPid: 4101, toPid: 4188, finished: 3, dropped: 0, unsaved: 0, drainMs: 4200 },
    },
    workerCrashes: 0,
    clients: { versions: [{ version: "2.1.327", verified: true, requestsLastDay: 40, lastSeen: now - 30_000 }], unverified: [], verified: ["2.1.327"] },
    ...over,
  };
}

const REASONS: FailoverReason[] = ["401", "429", "529", "500", "502", "503", "504", "connection", "timeout", "token-refresh"];

export function failover(over: Partial<FailoverSnapshot> = {}, now = Date.now()): FailoverSnapshot {
  return {
    enabled: true, requests: 3, retries: 4, lastAt: now - 600_000,
    byOutcome: { recovered: 3, ollama: 0, exhausted: 0, refused: 0, clientGone: 0 },
    byReason: Object.fromEntries(REASONS.map(r => [r, r === "429" ? 4 : 0])) as FailoverSnapshot["byReason"],
    ...over,
  };
}

export function capacity(over: Partial<CapacityEstimate> = {}): CapacityEstimate {
  return { status: "ok", tokensPerPercent: 2_000_000, samples: 30, minSamples: 3, moved: 0.4, minMoved: 0.08, errorBand: 0.025, ...over };
}

export function supWin(over: Partial<WindowSupply> = {}): WindowSupply {
  return { capacity: capacity(), remaining: 40_000_000, poolDemandToReset: null, exhaustsAt: null, exhaustsBeforeReset: false, ...over };
}

export function supply(over: Partial<PoolSupply> = {}, now = Date.now()): PoolSupply {
  return {
    generatedAt: now,
    accounts: [{ id: "lyra", fiveHour: supWin(), sevenDay: supWin() }],
    demand: { profileHours: 336, next24h: 9_000_000 },
    budget: { today: 12_000_000, known: 1, unknown: 0 },
    ...over,
  };
}

export function supplyAccount(id: string, over: Partial<AccountSupply> = {}): AccountSupply {
  return { id, fiveHour: supWin(), sevenDay: supWin(), ...over };
}

export function outcomes(over: Partial<SeatOutcomes & { days: number }> = {}): SeatOutcomes & { days: number } {
  return { days: 7, resets: 0, unusedAtReset: null, strandedMinutes: 0, ...over };
}
