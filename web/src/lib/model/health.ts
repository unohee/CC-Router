import type { AccountRung, AccountState, PoolSeverity, Rung } from "../../../../src/proxy/severity";

export type { AccountRung, AccountState, PoolSeverity, Rung };

export interface RateLimitsView {
  status?: string;
  fiveHourUtil?: number;
  fiveHourReset?: number;
  fiveHourReported?: boolean;
  sevenDayUtil?: number;
  sevenDayReset?: number;
  lastUpdated?: number;
  plan?: string;
  claim?: string;
}

export interface PaceView {
  target: number;
  ahead: number;
}

export interface AccountView {
  id: string;
  provider?: string;
  enabled?: boolean;
  healthy?: boolean;
  coolingUntil?: number;
  modelCooldowns?: Record<string, number>;
  requestCount?: number;
  errorCount?: number;
  expiresInMs?: number;
  lastUsedMs?: number;
  sessionLimitPercent?: number;
  weeklyLimitPercent?: number;
  rateLimits?: RateLimitsView;
  weeklyWindow?: "seen" | "not-reported" | "unknown";
  weeklyPace?: PaceView;
  fiveHourPace?: PaceView;
}

export interface PerfStat {
  requests: number;
  errors: number;
  rateLimited: number;
  completed: number;
  errorRate: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  outputTokensPerSecond: number | null;
}

export interface PerfView {
  windowMs: number;
  observedMs: number;
  pool: PerfStat;
  accounts: Record<string, PerfStat>;
  models: Record<string, PerfStat>;
}

export interface BalanceSeatView {
  id: string;
  rank: number;
  load: number;
  score?: number;
  tier?: string;
  placeable?: boolean;
  overCap?: boolean;
  usable?: boolean;
  weekRatio: number | null;
  fiveHourRatio: number | null;
  paceDeficitPerHour: number | null;
  remainingTokens: number | null;
  size: { relative: number; source: string; errorBand?: number; samples?: number; spanHours?: number };
}

export interface OpenGatewayView {
  model?: string;
  ready?: boolean;
  serving?: boolean;
  inactiveReason?: string | null;
  keyPresent?: boolean;
  requests?: number;
  errors?: number;
  lastServedAt?: number;
  tierMap?: { frontier?: string };
  credits?: { status?: string; balanceUsd?: number; checkedAt?: number; reason?: string };
}

/** OpenRouter's low-cost lane (Sonnet and Haiku only, provider pinned per session). */
export interface OpenRouterView {
  model?: string | null;
  ready?: boolean;
  serving?: boolean;
  inactiveReason?: string | null;
  keyPresent?: boolean;
  requests?: number;
  errors?: number;
  lastServedAt?: number;
  lastProvider?: string | null;
  pinnedSessions?: number;
  providers?: string[];
  /** What the lane can still spend: the smaller of the account balance and the key's limit. */
  credits?: { status?: string; availableUsd?: number; accountRemainingUsd?: number; keyRemainingUsd?: number | null; checkedAt?: number; reason?: string };
}

export interface OllamaView {
  enabled?: boolean;
  model?: string;
  ready?: boolean;
  serving?: boolean;
  inactiveReason?: string | null;
  keyRequired?: boolean;
  keyPresent?: boolean;
  requests?: number;
  errors?: number;
  lastServedAt?: number;
  quota?: {
    status?: string;
    source?: string;
    checkedAt?: number;
    reason?: string;
    resetsAt?: number | null;
    balance?: { includedUsd?: number; allowanceUsd?: number; purchasedUsd?: number };
  };
  budget?: { budgetUsd: number | null; spentUsd: number; allow: boolean } | null;
}

export interface HealthView {
  mode?: string;
  target?: string;
  uptime?: number;
  totalRequests?: number;
  totalErrors?: number;
  totalRefreshes?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalCacheReadTokens?: number;
  allowOverageCredits?: boolean;
  accounts?: AccountView[];
  severity?: unknown;
  performance?: unknown;
  recentLogs?: unknown;
  failover?: unknown;
  continuity?: unknown;
  supply?: unknown;
  balance?: { rules?: string; seats?: unknown[] };
  opengatewayFallback?: OpenGatewayView | null;
  openrouterFallback?: OpenRouterView | null;
  ollamaFallback?: OllamaView | null;
}

const isNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
export { isNum };

const RUNGS: Record<string, true> = { ok: true, watch: true, problem: true, off: true };

export function validSeverity(v: unknown): PoolSeverity | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  if (s.pool !== "ok" && s.pool !== "watch" && s.pool !== "problem") return null;
  if (typeof s.headline !== "string" || !Array.isArray(s.reasons) || !Array.isArray(s.accounts)) return null;
  const t = s.thresholds as Record<string, unknown> | undefined;
  if (!t || !isNum(t.watch) || !isNum(t.problem)) return null;
  if (!s.reasons.every(r => typeof r === "string")) return null;
  for (const a of s.accounts as Record<string, unknown>[]) {
    if (!a || typeof a.id !== "string" || typeof a.state !== "string") return null;
    if (typeof a.rung !== "string" || !Object.prototype.hasOwnProperty.call(RUNGS, a.rung)) return null;
    if ((a.until !== undefined && !isNum(a.until)) || (a.util !== undefined && !isNum(a.util)) || (a.age !== undefined && !isNum(a.age))) return null;
  }
  return v as PoolSeverity;
}

function validStat(x: unknown): x is PerfStat {
  if (!x || typeof x !== "object") return false;
  const s = x as Record<string, unknown>;
  if (!isNum(s.requests) || !isNum(s.errors) || !isNum(s.rateLimited) || !isNum(s.completed)) return false;
  return (["errorRate", "p50Ms", "p95Ms", "outputTokensPerSecond"] as const).every(k => s[k] === null || isNum(s[k]));
}

export function validPerf(p: unknown): PerfView | null {
  if (!p || typeof p !== "object") return null;
  const v = p as Record<string, unknown>;
  if (!isNum(v.windowMs) || !isNum(v.observedMs) || !validStat(v.pool)) return null;
  if (!v.accounts || typeof v.accounts !== "object" || !v.models || typeof v.models !== "object") return null;
  if (!Object.values(v.accounts).every(validStat) || !Object.values(v.models).every(validStat)) return null;
  return p as PerfView;
}

function validBalanceSeat(x: unknown): x is BalanceSeatView {
  if (!x || typeof x !== "object") return false;
  const s = x as Record<string, unknown>;
  const nullableNum = (k: string) => s[k] === null || isNum(s[k]);
  const size = s.size as Record<string, unknown> | undefined;
  return typeof s.id === "string" && isNum(s.rank) && isNum(s.load)
    && nullableNum("weekRatio") && nullableNum("fiveHourRatio") && nullableNum("paceDeficitPerHour") && nullableNum("remainingTokens")
    && !!size && isNum(size.relative) && typeof size.source === "string";
}

export function balanceSeatOf(h: HealthView, id: string): BalanceSeatView | null {
  const b = h.balance;
  if (!b || b.rules !== "balance" || !Array.isArray(b.seats)) return null;
  const seat = b.seats.find(s => !!s && (s as { id?: unknown }).id === id);
  return validBalanceSeat(seat) ? seat : null;
}
