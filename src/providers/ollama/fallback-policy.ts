import { claudeTierOf } from "../../protocol/model-ref.js";
import type { OllamaEffort, OllamaFallbackConfig } from "../../config/manager.js";
import type { TierModels } from "../tier-matching.js";
import type { OllamaDailyBudgetConfig, OllamaBudgetVerdict } from "./daily-budget.js";
import { OPENROUTER_DEFAULT_PROVIDERS } from "../openrouter/pin.js";

/**
 * When an Anthropic request may be answered by Ollama instead.
 *
 * Ollama is the last resort, behind both the pool and the Codex fallback: it
 * answers with a different model, so it is only worth it when the alternative
 * is a long wait. A short wait is better spent letting Claude Code sit out the
 * router's own 429 + Retry-After (CLAUDE_CODE_RETRY_WATCHDOG), which keeps the
 * conversation on the model it started with.
 *
 * Everything here is pure: the route supplies the pool readings, so every
 * branch can be tested without a server.
 */

export const OLLAMA_DEFAULT_BASE_URL = "https://ollama.com";
export const OLLAMA_DEFAULT_API_KEY_ENV = "OLLAMA_API_KEY";
export const OLLAMA_DEFAULT_MIN_WAIT_SECONDS = 900;
// Compared against estimatePromptTokens, which divides body bytes by
// BYTES_PER_TOKEN (3.6). Measured 2026-12-16 against ollama.com's own usage for
// Claude Code-like bodies (half Korean prose, half code): about 5.4 bytes per
// token, so the estimate runs ~1.5x the real count and a 1M-token wall reads as
// ~1.59M. The 1M-context models (deepseek-v4.1-flash, ergo) accept up to about
// 1.0M tokens and refuse past it; 1,600,000 estimate units therefore admits a
// conversation up to the wall, and a request the model would refuse is still
// caught here first. Lower it for smaller-context models.
export const OLLAMA_DEFAULT_CONTEXT_TOKENS = 1_600_000;

/** OllamaFallbackConfig with every default applied. */
export interface ResolvedOllamaFallbackConfig {
  baseUrl: string;
  apiKeyEnv: string;
  minWaitSeconds: number;
  /** Empty when unset; the decision then answers "no-model". */
  model: string;
  tierMap: { frontier?: string; opus?: string; sonnet?: string; haiku?: string };
  /** Effort per tier; unset tiers leave the client's thinking settings alone. */
  tierEffort: { opus?: OllamaEffort; sonnet?: OllamaEffort; haiku?: OllamaEffort };
  contextTokens: number;
  /** The endpoint refuses requests without a key (Ollama Cloud). */
  keyRequired: boolean;
  /** Fill unset tiers from the live catalog (providers/tier-matching.ts). */
  autoTierMap: boolean;
  /** Daily USD budget gate (daily-budget.ts). */
  dailyBudget?: OllamaDailyBudgetConfig;
  /** Spill: answer some tiers from Ollama while Anthropic can still serve, once
   *  the pool's 5-hour headroom is nearly gone. Null when off. */
  spill: OllamaSpillConfig | null;
  /** When set, only these tiers may use this fallback; anything else is refused
   *  with "tier-not-allowed" even if `model` would have answered it. The
   *  OpenRouter lane sets this so a misconfigured tier map or a default model
   *  cannot pull Opus traffic onto the cheap model. Unset allows every tier. */
  onlyTiers?: OllamaSpillTier[];
}

export type OllamaSpillTier = "opus" | "sonnet" | "haiku";

export interface OllamaSpillConfig {
  /** Tiers that may spill. Opus is never spilled unless listed. */
  tiers: OllamaSpillTier[];
  /** The pool is tight when no usable account has 5-hour utilization below this (0–1). */
  poolUtil: number;
}

export const OLLAMA_DEFAULT_SPILL_TIERS: OllamaSpillTier[] = ["haiku", "sonnet"];
export const OLLAMA_DEFAULT_SPILL_POOL_UTIL = 0.9;

/** Null unless `enabled` is true; bad fields fall back to the defaults. */
export function resolveOllamaSpillConfig(raw: unknown): OllamaSpillConfig | null {
  if (typeof raw !== "object" || raw === null || (raw as { enabled?: unknown }).enabled !== true) return null;
  const r = raw as { tiers?: unknown; poolUtil?: unknown };
  const tiers = Array.isArray(r.tiers)
    ? [...new Set(r.tiers.filter((t): t is OllamaSpillTier => t === "opus" || t === "sonnet" || t === "haiku"))]
    : [];
  const poolUtil = typeof r.poolUtil === "number" && Number.isFinite(r.poolUtil) && r.poolUtil > 0 && r.poolUtil <= 1
    ? r.poolUtil : OLLAMA_DEFAULT_SPILL_POOL_UTIL;
  return { tiers: tiers.length > 0 ? tiers : OLLAMA_DEFAULT_SPILL_TIERS, poolUtil };
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

const EFFORTS: ReadonlySet<string> = new Set(["off", "low", "medium", "high"]);

function cleanEffort(value: unknown): OllamaEffort | undefined {
  return typeof value === "string" && EFFORTS.has(value.trim()) ? value.trim() as OllamaEffort : undefined;
}

function cleanNumber(value: unknown, fallback: number, min: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= min ? value : fallback;
}

/**
 * Ollama Cloud rejects unauthenticated requests; a local daemon (which proxies
 * `:cloud` models itself) needs no key. Decided by host so a self-hosted
 * daemon on any address keeps working without one.
 */
export function ollamaKeyRequired(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "ollama.com" || host.endsWith(".ollama.com")
      || host === "opengateway.ai" || host.endsWith(".opengateway.ai")
      || host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

/**
 * Null unless the operator opted in. config.json is hand-editable, so every
 * field is coerced rather than trusted.
 */
export function resolveOllamaFallbackConfig(
  raw: OllamaFallbackConfig | undefined,
): ResolvedOllamaFallbackConfig | null {
  if (!raw || raw.enabled !== true) return null;
  const baseUrl = (cleanString(raw.baseUrl) ?? OLLAMA_DEFAULT_BASE_URL).replace(/\/+$/, "");
  const tierMap = typeof raw.tierMap === "object" && raw.tierMap !== null ? raw.tierMap : {};
  const tierEffort: Record<string, unknown> = typeof raw.tierEffort === "object" && raw.tierEffort !== null
    ? raw.tierEffort as Record<string, unknown> : {};
  return {
    baseUrl,
    apiKeyEnv: cleanString(raw.apiKeyEnv) ?? OLLAMA_DEFAULT_API_KEY_ENV,
    minWaitSeconds: cleanNumber(raw.minWaitSeconds, OLLAMA_DEFAULT_MIN_WAIT_SECONDS, 0),
    model: cleanString(raw.model) ?? "",
    tierMap: {
      frontier: cleanString(tierMap.frontier),
      opus: cleanString(tierMap.opus),
      sonnet: cleanString(tierMap.sonnet),
      haiku: cleanString(tierMap.haiku),
    },
    tierEffort: {
      opus: cleanEffort(tierEffort["opus"]),
      sonnet: cleanEffort(tierEffort["sonnet"]),
      haiku: cleanEffort(tierEffort["haiku"]),
    },
    contextTokens: cleanNumber(raw.contextTokens, OLLAMA_DEFAULT_CONTEXT_TOKENS, 1),
    keyRequired: ollamaKeyRequired(baseUrl),
    autoTierMap: raw.autoTierMap === true,
    dailyBudget: raw.dailyBudget,
    spill: resolveOllamaSpillConfig(raw.spill),
  };
}

export const OPENGATEWAY_DEFAULT_BASE_URL = "https://apis.opengateway.ai";
export const OPENGATEWAY_DEFAULT_API_KEY_ENV = "OPENGATEWAY_API_KEY";

/**
 * OpenGateway speaks the Anthropic Messages API (/v1/messages, Bearer key), so
 * it reuses the Ollama fallback's policy and transport with different defaults.
 * Unlike Ollama it defaults to falling back as soon as the pool is blocked.
 */
export function resolveOpenGatewayFallbackConfig(
  raw: OllamaFallbackConfig | undefined,
): ResolvedOllamaFallbackConfig | null {
  if (!raw || raw.enabled !== true) return null;
  return resolveOllamaFallbackConfig({
    ...raw,
    baseUrl: raw.baseUrl ?? OPENGATEWAY_DEFAULT_BASE_URL,
    apiKeyEnv: raw.apiKeyEnv ?? OPENGATEWAY_DEFAULT_API_KEY_ENV,
    minWaitSeconds: raw.minWaitSeconds ?? 0,
    contextTokens: raw.contextTokens ?? OLLAMA_DEFAULT_CONTEXT_TOKENS,
  });
}

export const OPENROUTER_DEFAULT_BASE_URL = "https://openrouter.ai/api";
export const OPENROUTER_DEFAULT_API_KEY_ENV = "OPENROUTER_API_KEY";

/** OpenRouter with its provider list and fallback policy attached. */
export interface ResolvedOpenRouterFallbackConfig extends ResolvedOllamaFallbackConfig {
  /** Providers to pin, in the order the lane should try them. */
  providers: string[];
  /** Whether a request may move off the pinned provider when it refuses. */
  allowFallbacks: boolean;
}

/**
 * OpenRouter speaks the Anthropic Messages API at /v1/messages, so it reuses
 * the Ollama fallback's policy and transport. It is a low-cost lane for the
 * Sonnet and Haiku tiers: opus and frontier are dropped from the tier map so a
 * request for them is never answered by the cheap model.
 */
export function resolveOpenRouterFallbackConfig(
  raw: (OllamaFallbackConfig & { providers?: string[]; allowFallbacks?: boolean }) | undefined,
): ResolvedOpenRouterFallbackConfig | null {
  if (!raw || raw.enabled !== true) return null;
  const resolved = resolveOllamaFallbackConfig({
    ...raw,
    baseUrl: raw.baseUrl ?? OPENROUTER_DEFAULT_BASE_URL,
    apiKeyEnv: raw.apiKeyEnv ?? OPENROUTER_DEFAULT_API_KEY_ENV,
    minWaitSeconds: raw.minWaitSeconds ?? 0,
    contextTokens: raw.contextTokens ?? OLLAMA_DEFAULT_CONTEXT_TOKENS,
  });
  if (!resolved) return null;
  const providers = Array.isArray(raw.providers)
    ? raw.providers.filter(p => typeof p === "string" && p.trim() !== "").map(p => p.trim())
    : [...OPENROUTER_DEFAULT_PROVIDERS];
  return {
    ...resolved,
    // The cheap lane is for Sonnet and Haiku only; an Opus or frontier request
    // must not land on it, even though the shared resolver copied those tiers.
    // `onlyTiers` is the real gate: clearing the tier map alone would leave the
    // default `model` answering Opus, which is what this lane must never do.
    tierMap: { ...resolved.tierMap, opus: undefined, frontier: undefined },
    onlyTiers: ["sonnet", "haiku"],
    providers: providers.length > 0 ? providers : [...OPENROUTER_DEFAULT_PROVIDERS],
    allowFallbacks: raw.allowFallbacks !== false,
  };
}

/** The key as the environment holds it right now; never cached or stored. */
export function readOllamaApiKey(
  config: Pick<ResolvedOllamaFallbackConfig, "apiKeyEnv">,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return cleanString(env[config.apiKeyEnv]);
}

/**
 * Whether the fallback could answer right now if the pool were blocked, and
 * if not, why. Configuration-level only: the per-request reasons (pool wait,
 * size) live in the decision below.
 */
export function ollamaReadiness(
  config: Pick<ResolvedOllamaFallbackConfig, "model" | "keyRequired" | "apiKeyEnv">,
  env: NodeJS.ProcessEnv = process.env,
): { ready: boolean; inactiveReason: "no-model" | "no-api-key" | null } {
  if (!config.model) return { ready: false, inactiveReason: "no-model" };
  if (config.keyRequired && !readOllamaApiKey(config, env)) return { ready: false, inactiveReason: "no-api-key" };
  return { ready: true, inactiveReason: null };
}

/**
 * The Ollama model that answers in place of `claudeModel` (already
 * alias-resolved). Keeps the request's tier when `tierMap` names one, so an
 * opus request is not answered by the model chosen for haiku. `matched` comes
 * from the live catalog and only fills tiers `tierMap` leaves unset.
 */
export function ollamaModelFor(
  claudeModel: string | undefined,
  config: Pick<ResolvedOllamaFallbackConfig, "model" | "tierMap">,
  matched: TierModels = {},
): string {
  const classified = claudeTierOf(claudeModel);
  // An explicit frontier mapping wins; otherwise frontier keeps Ollama's
  // existing policy of counting as opus.
  if (classified === "frontier" && config.tierMap.frontier) return config.tierMap.frontier;
  const tier = classified === "frontier" ? "opus" : classified;
  return (tier ? config.tierMap[tier] ?? matched[tier] : undefined) ?? config.model;
}

/** The effort configured for `claudeModel`'s tier, if any. Frontier counts as opus. */
export function ollamaEffortFor(
  claudeModel: string | undefined,
  config: Pick<ResolvedOllamaFallbackConfig, "tierEffort">,
): OllamaEffort | undefined {
  const classified = claudeTierOf(claudeModel);
  const tier = classified === "frontier" ? "opus" : classified;
  return tier ? config.tierEffort?.[tier] : undefined;
}

export type OllamaSkipReason =
  | "disabled"
  /** The request carries Claude Code's auto-mode safeguards pair; only
   *  Anthropic can answer it (proxy/safeguards.ts). */
  | "safeguards"
  | "budget-exhausted"
  | "reserve-exhausted"
  | "balance-unknown"
  | "no-model"
  | "anthropic-available"
  | "anthropic-will-serve"
  | "pool-empty"
  | "reset-near"
  | "too-large"
  | "no-api-key"
  | "tier-not-allowed";

/** Why a request was spilled while Anthropic could still serve: the pool's
 *  5-hour headroom is nearly gone, or the spill planner holds the week's quota. */
export type SpillCause = "pool-5h" | "planner";

export type OllamaDecision =
  | { use: true; model: string; waitSeconds: number; effort?: OllamaEffort; spill?: true; spillCause?: SpillCause }
  | { use: false; reason: OllamaSkipReason; detail?: string };

export interface OllamaDecisionInput {
  config: ResolvedOllamaFallbackConfig | null;
  /** Alias-resolved Claude model the request asked for. */
  claudeModel: string | undefined;
  /** TokenPool.hasAvailableAccount — read first and cheaply. */
  anthropicAvailable: () => boolean;
  /** TokenPool.secondsUntilAvailable — read only once the pool is known blocked. */
  poolWaitSeconds: () => number;
  estimatedPromptTokens: number | null;
  apiKey: () => string | undefined;
  /** Catalog-matched tiers; read only once Ollama is chosen. */
  matchedTiers?: () => TierModels;
  /** Daily-budget verdict; null verdicts (feature off) skip the check. */
  budget?: () => OllamaBudgetVerdict | null;
  /** Whether the pool's 5-hour headroom is nearly gone. Read only when spill is
   *  configured, the request's tier may spill, and Anthropic could still serve. */
  poolTight?: () => boolean;
  /** The spill planner (proxy/spill-planner.ts) put this request's session on
   *  the fallback lane. Read only while Anthropic could still serve. */
  plannedSpill?: () => boolean;
  /** The request carries Claude Code's auto-mode safeguards pair
   *  (proxy/safeguards.ts). Anthropic subscription accounts only: a fallback
   *  could not return `safeguard_results`, so Claude Code would abandon
   *  server-side auto-mode classification for the rest of the session. */
  safeguards?: boolean;
}

/** A tier name for `claudeModel`, with frontier counted as opus. */
function spillTierOf(claudeModel: string | undefined): OllamaSpillTier | undefined {
  const c = claudeTierOf(claudeModel);
  const t = c === "frontier" ? "opus" : c;
  return t === "opus" || t === "sonnet" || t === "haiku" ? t : undefined;
}

export function decideOllamaFallback(input: OllamaDecisionInput): OllamaDecision {
  const { config } = input;
  if (!config) return { use: false, reason: "disabled" };
  if (!config.model) return { use: false, reason: "no-model" };
  // A lane restricted to some tiers refuses the others before any spill or
  // wait logic: the default `model` would otherwise answer an Opus request with
  // the cheap model whenever the tier map has no opus entry.
  if (config.onlyTiers) {
    const tier = spillTierOf(input.claudeModel);
    if (!tier || !config.onlyTiers.includes(tier)) {
      return {
        use: false,
        reason: "tier-not-allowed",
        detail: `${input.claudeModel ?? "unknown"} is outside ${config.onlyTiers.join("/")}`,
      };
    }
  }
  // Claude Code's auto-mode safeguards pair is Anthropic's alone: no fallback
  // provider can return `safeguard_results`, and answering without it makes
  // Claude Code treat this router as incompatible and classify locally for the
  // rest of the session (measured live 2026-12-19, proxy/safeguards.ts).
  // Refused before any spill or wait check, so neither the tight-5h spill nor
  // a blocked pool can route it away.
  if (input.safeguards === true) return { use: false, reason: "safeguards" };
  // Spill: Anthropic can still serve, but its 5-hour headroom is nearly gone, so
  // the tiers the operator listed go to Ollama now instead of after the 429; or
  // the spill planner put the session on the fallback lane ahead of the wall.
  // Everything below except the wait checks still applies to a spilled request.
  let spillCause: SpillCause | null = null;
  if (input.anthropicAvailable()) {
    const tier = spillTierOf(input.claudeModel);
    const tight = !!config.spill && !!tier && config.spill.tiers.includes(tier) && input.poolTight?.() === true;
    if (!tight && input.plannedSpill?.() !== true) {
      return { use: false, reason: "anthropic-available" };
    }
    spillCause = tight ? "pool-5h" : "planner";
  }

  const wait = spillCause ? 0 : input.poolWaitSeconds();
  if (!spillCause) {
    // getNext() still hands out a busy or over-cap account, so Anthropic answers
    // this request in degraded form; Ollama must not pre-empt that.
    if (wait <= 0) return { use: false, reason: "anthropic-will-serve" };
    // Nothing is blocked, there is simply nothing to route to (no account, or
    // every one disabled). That is a configuration state answered with a 503, not
    // a wait Ollama could bridge.
    if (!Number.isFinite(wait)) return { use: false, reason: "pool-empty" };
    if (wait <= config.minWaitSeconds) {
      return { use: false, reason: "reset-near", detail: `reset in ${wait}s <= ${config.minWaitSeconds}s` };
    }
  }

  // Unknown size passes, as with codexCanHold: the guard stops a KNOWN
  // oversized conversation, it must not disable the fallback on a path that
  // could not measure one.
  const est = input.estimatedPromptTokens;
  if (est !== null && est > config.contextTokens) {
    return { use: false, reason: "too-large", detail: `~${est} tokens > ${config.contextTokens}` };
  }

  if (config.keyRequired && !input.apiKey()) return { use: false, reason: "no-api-key" };

  const b = input.budget?.();
  if (b && !b.allow) {
    const detail = b.budgetUsd === null ? undefined
      : `$${b.spentUsd.toFixed(2)} of $${b.budgetUsd.toFixed(2)} spent${b.remainingUsd === null ? "" : `, $${b.remainingUsd.toFixed(2)} left`} (day ${b.day})`;
    return { use: false, reason: b.reason as "budget-exhausted" | "reserve-exhausted" | "balance-unknown", detail };
  }

  const effort = ollamaEffortFor(input.claudeModel, config);
  return {
    use: true,
    model: ollamaModelFor(input.claudeModel, config, input.matchedTiers?.()),
    waitSeconds: wait,
    ...(effort ? { effort } : {}),
    ...(spillCause ? { spill: true as const, spillCause } : {}),
  };
}
