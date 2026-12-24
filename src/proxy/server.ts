import express from "express";
import type { BridgeUsage } from "../protocol/openai-usage.js";
import { createProxyMiddleware, type Options as ProxyOptions } from "http-proxy-middleware";
import { ServerResponse } from "http";
import { timingSafeEqual } from "crypto";
import type { IncomingMessage } from "http";
import type { Socket } from "net";
import type { Request } from "express";
import { TokenPool, EmptyPoolError, NoAvailableAccountError } from "./token-pool.js";
import {
  recordRateLimitCooldown, parseRetryAfterSeconds, isBare429, bare429CooldownSeconds,
  resetBare429Streak, clearCooldownsAfterProbe, DEFAULT_429_COOLDOWN_SECONDS,
} from "./model-cooldown.js";
import { CompactAskGuard, expensiveMove } from "./session-migration.js";
import { SessionContextTracker } from "./session-context-tracker.js";
import { writeEndpoint, removeEndpoint } from "../config/endpoint.js";
import { needsRefresh, refreshAccountToken, refreshAfterRejection, saveAccounts, startRefreshLoop } from "./token-refresher.js";
import { loadAccounts, loadOpenAIAccounts, saveOpenAIAccounts, accountsFileExists, readAccountsFromPath, readConfig, writeConfig, serialize, readSessionAssignments, writeSessionAssignments, getProxyRequestTimeoutMs, getThrottleConfig, getSoftCapUtil, getAllowOverageCredits, getWeeklyPace, getBalanceRules, getCapacityWeights, getGovernorConfig, getSpillPlannerConfig, getFailoverEnabled, migrateLegacyAccountProviders, setProviderAccountsEnabled, setAsideUnloadedAnthropicAccounts } from "../config/manager.js";
import { admissionLimit, createThrottleGate } from "./throttle.js";
import { isShortRequest } from "./short-request.js";
import type { ThrottleGate } from "./throttle.js";
import { fallbackReason, logOllamaFallback, logOllamaTransition } from "./logger.js";
import { logRoute, logError, logStartup, logFallback, logOpenAIRoute, logSessionRepin, logSessionOutgrewCodex, logSessionMove, logSessionCompaction, logSessionReassign, log429Diagnostic, logBlockedClient, logThrottleWait } from "./logger.js";
import { stats } from "./stats.js";
import { readBuildInfo } from "./build-info.js";
import { InFlightCounter, countsAsInFlight } from "./in-flight.js";
import { drainServer, forceConnectionClose, resolveDrainLimitMs, trackConnections } from "./drain.js";
import { armFirstByteTimer, guardedRelay, headersDeadlineMs, isFirstByteTimeout, resolveStreamGuard, StreamGuardCounters, STALL_COOLDOWN_SECONDS } from "./stream-guard.js";
import { freezePersistence, thawPersistence, persistenceFrozen } from "../config/persistence-gate.js";
import { isToWorker, type FromWorker, type SupervisorView } from "../daemon/handoff-protocol.js";
import type { LogEntry } from "./stats.js";
import { PROXY_PORT, LITELLM_URL, USAGE_PATH, OLLAMA_BUDGET_PATH, QUOTA_HISTORY_PATH, ACCOUNT_STATE_PATH, CONTINUITY_PATH } from "../config/paths.js";
import { ContinuityLedger, causeOfStatus, claudeCliVersion, loadVerifiedClients } from "./continuity-ledger.js";
import { restoreAccountState, snapshotAccountState } from "../config/account-state.js";
import { quotaHistory, quotaHistoryView, parseQuotaDays, strandedSeats } from "./quota-history.js";
import { extractRateLimits } from "./rate-limit-headers.js";
import { computeSupply, costWeighted, demandProfile, forecastDemand, type DemandProfile, type PoolSupply } from "./supply-model.js";
import { SpillPlanner, cappedSeat, type PlannerSeat } from "./spill-planner.js";
import { hasClaudeCodeIdentity } from "./client-identity.js";
import { FailoverCounters, isFailoverStatus, readCapped, reasonOfStatus, relayResponse, type FailoverOutcome, type FailoverState, type StoredRefusal } from "./failover.js";
import { PROBE_ACCOUNT_HEADER } from "./messages-cross-route.js";
import { DemandGovernor, PRIORITY_HEADER, governedSpill, governedThrottleUtil, governedWeeklyPace } from "./demand-governor.js";

import { readUsageFile, quarantineUsageFile, createUsageFlusher, writeUsageFile } from "../config/usage-store.js";
import { usageHistory, openAISample, ollamaSample, openGatewaySample, DAY_MS, HOUR_MS } from "./usage-history.js";
import { resolveOllamaFallbackConfig, resolveOpenGatewayFallbackConfig, resolveOpenRouterFallbackConfig, readOllamaApiKey, ollamaReadiness, decideOllamaFallback, type SpillCause } from "../providers/ollama/fallback-policy.js";
import { pinnedProviderFor, rememberPinnedProvider, prunePins } from "../providers/openrouter/pin.js";
import { createOpenGatewayCreditsMonitor } from "../providers/opengateway/credits.js";
import { createOpenRouterCreditsMonitor, creditsExhausted } from "../providers/openrouter/credits.js";
import { createOllamaQuotaMonitor } from "../providers/ollama/cloud-quota.js";
import { OllamaDailyBudget, budgetBalanceOf, resolveOllamaDailyBudgetConfig } from "../providers/ollama/daily-budget.js";

import { resolveUpstream429Relay, clientRetryAfterSeconds, makeUpstream429Retryable, isRetryableQuota429 } from "./upstream-429-relay.js";
import { createUsageSummaryProvider } from "./usage-summary.js";
import { createUsageSeriesProvider } from "./usage-series.js";
import { DEFAULT_WEEKLY_PACE, FIVE_HOUR_SEC, weeklyPace, type WeeklyPace } from "./weekly-pace.js";
import { computeSeverity, weeklyWindowOf, BURST_WINDOW_MS } from "./severity.js";
import type { WeeklyWindow } from "./severity.js";
import { writePid, removePid } from "../daemon/pid.js";
import type { Account, AccountRateLimits, AccountRecord, AuthState } from "./types.js";
import { canServeOpenAI, createOpenAIAccountPicker } from "../providers/openai/account-pool.js";
import { resolveCodexFiveHourBudget } from "../providers/openai/five-hour-budget.js";
import { codexCanHold, targetCanHoldContext, estimatePromptTokens } from "../providers/openai/context-limits.js";
import { prepareOpenAIAccountForRequest, startOpenAIRefreshLoop } from "../providers/openai/token-refresher.js";
import { startCodexUsageLoop } from "../providers/openai/usage-probe.js";
import type { OpenAISubscriptionAccount } from "../providers/openai/token-refresher.js";
import { createSeats, isFirstPlacement, pinnedAnthropicAccount } from "./seat-metrics.js";
import { seatSizes, type SeatSize } from "./seat-size.js";
import { balanceView } from "./balance-view.js";
import { mountResponsesRoutes } from "./responses-server.js";
import { createTierDiscovery, fetchOllamaCandidates } from "../providers/tier-matching.js";
import { fetchAnthropicModels, fetchOpenAICodexModelCatalog } from "../providers/model-discovery.js";
import { mountMessagesCrossProviderRoute } from "./messages-cross-route.js";
import { SessionRouter } from "./session-router.js";
import type { SessionTarget } from "./session-router.js";
import { discoverAnthropicModelIds, mountModelsRoute } from "./models-server.js";
import { mountWebDashboard } from "./web-dashboard.js";
import { normalizeBlockedUserAgents, matchBlockedUserAgent, blockedClientError, createBlockLogGate } from "./client-block.js";
import type { ModelRoutingConfig } from "../protocol/model-ref.js";
import chalk from "chalk";

// Augment Request to carry the selected account and pending log entry
declare module "express-serve-static-core" {
  interface Request {
    _ccAccount?: Account;
    _startTime?: number;
    _pendingLog?: Partial<LogEntry>;
    /** In-router failover for this request (POST /v1/messages only). */
    _ccFailover?: FailoverState;
    /** Set by the cross-provider route: answer from Ollama once every account
     *  has refused. True when it answered (or the client is gone). */
    _ccOllamaFailover?: () => Promise<boolean>;
    /** Set by the cross-provider route: the request carries Claude Code's
     *  auto-mode safeguards pair (proxy/safeguards.ts). Anthropic accounts only. */
    _ccSafeguards?: boolean;
  }
}

export interface ServerOptions {
  port?: number;
  /** Forward to LiteLLM. If not set, goes directly to Anthropic. */
  litellmUrl?: string;
  accountsPath?: string;
  /** Where hourly usage history is kept. Defaults to usage.json beside accounts.json. */
  usagePath?: string;
  /** Where per-account quota readings are kept. Defaults to quota-history.json beside accounts.json. */
  quotaHistoryPath?: string;
  /** How often seats are judged stranded (quota-history.ts outcomes); a minute by default. */
  outcomesTickMs?: number;
  /** Where cooldowns and last rate-limit readings are kept. Defaults to account-state.json beside accounts.json. */
  accountStatePath?: string;
}

export interface HealthAccountView {
  id: string;
  provider: "anthropic_subscription" | "openai_subscription";
  enabled: boolean;
  healthy: boolean;
  busy: boolean;
  modelCooldowns?: Record<string, number>;
  coolingUntil?: number;
  requestCount: number;
  errorCount: number;
  expiresInMs: number;
  lastUsedMs: number;
  lastRefreshMs: number;
  /** Token refresh health (Anthropic accounts). "needs-relogin": the refresh token was refused. */
  auth?: { state: AuthState; lastAttemptMs?: number; lastError?: string };
  rateLimits?: AccountRateLimits;
  sessionLimitPercent?: number;
  weeklyLimitPercent?: number;
  /** Whether upstream has ever named a 7-day window for this account (Anthropic accounts only). */
  weeklyWindow?: WeeklyWindow;
  /** Where the 7-day window stands against an even spend over the week. */
  weeklyPace?: WeeklyPace;
  /** The same for the 5-hour window (slack from `routing.weeklyPace.fiveHourSlack`). */
  fiveHourPace?: WeeklyPace;
}

export interface OperationalStatus {
  mode: string;
  target: string;
  auth: { required: boolean };
  providers: {
    anthropic: ProviderOperationalStatus;
    openai: ProviderOperationalStatus;
  };
  endpoints: {
    health: string;
    accounts: string;
    messages: string;
    responses: string;
    models: string;
  };
  routing: {
    anthropicDefaultModel?: string;
    openAIDefaultModel?: string;
    anthropicAliases: string[];
    openAIAliases: string[];
  };
  capabilities: {
    anthropicMessages: boolean;
    openAIResponses: boolean;
    crossProviderMessages: boolean;
    dynamicModels: boolean;
    accountManagement: boolean;
  };
}

export interface ProviderOperationalStatus {
  configured: boolean;
  accounts: number;
  healthy: number;
  enabled: number;
}

export function createOperationalStatus(opts: {
  mode: string;
  target: string;
  authRequired: boolean;
  accounts: HealthAccountView[];
  modelRouting?: ModelRoutingConfig;
}): OperationalStatus {
  const anthropicAccounts = opts.accounts.filter(a => a.provider === "anthropic_subscription");
  const openAIAccounts = opts.accounts.filter(a => a.provider === "openai_subscription");
  const modelRouting = opts.modelRouting ?? {};

  return {
    mode: opts.mode,
    target: opts.target,
    auth: { required: opts.authRequired },
    providers: {
      anthropic: providerStatus(anthropicAccounts),
      openai: providerStatus(openAIAccounts),
    },
    endpoints: {
      health: "/cc-router/health",
      accounts: "/cc-router/accounts",
      messages: "/v1/messages",
      responses: "/v1/responses",
      models: "/v1/models",
    },
    routing: {
      anthropicDefaultModel: modelRouting.anthropicDefaultModel,
      openAIDefaultModel: modelRouting.openAIDefaultModel,
      anthropicAliases: Object.keys(modelRouting.anthropicAliases ?? {}).sort(),
      openAIAliases: Object.keys(modelRouting.openAIAliases ?? {}).sort(),
    },
    capabilities: {
      anthropicMessages: anthropicAccounts.length > 0,
      openAIResponses: openAIAccounts.length > 0,
      crossProviderMessages: openAIAccounts.length > 0,
      dynamicModels: true,
      accountManagement: true,
    },
  };
}

export function createHealthAccountViews(
  anthropicAccounts: Account[],
  openAIAccounts: OpenAISubscriptionAccount[],
): HealthAccountView[] {
  return [
    ...anthropicAccounts.map(publicAnthropicAccountView),
    ...openAIAccounts.map(publicOpenAIAccountView),
  ];
}

function publicAnthropicAccountView(a: Account): HealthAccountView {
  return {
    id: a.id,
    provider: "anthropic_subscription",
    enabled: a.enabled,
    sessionLimitPercent: a.sessionLimitPercent,
    weeklyLimitPercent: a.weeklyLimitPercent,
    healthy: a.enabled !== false && a.healthy,
    busy: a.busy || (a.coolingUntil ?? 0) > Date.now(),
    coolingUntil: a.coolingUntil,
    modelCooldowns: Object.fromEntries(Object.entries(a.modelCooldowns ?? {}).filter(([, until]) => until > Date.now())),
    requestCount: a.requestCount,
    errorCount: a.errorCount,
    expiresInMs: a.tokens.expiresAt - Date.now(),
    lastUsedMs: a.lastUsed,
    lastRefreshMs: a.lastRefresh,
    auth: {
      state: a.authState ?? "ok",
      ...(a.lastRefreshAttempt ? { lastAttemptMs: a.lastRefreshAttempt } : {}),
      ...(a.lastRefreshError ? { lastError: a.lastRefreshError } : {}),
    },
    rateLimits: a.rateLimits,
    weeklyWindow: weeklyWindowOf(a),
    weeklyPace: weeklyPace(a.rateLimits.sevenDayUtil, a.rateLimits.sevenDayReset, Date.now(),
      (getWeeklyPace() ?? DEFAULT_WEEKLY_PACE).slack),
    fiveHourPace: weeklyPace(a.rateLimits.fiveHourUtil, a.rateLimits.fiveHourReset, Date.now(),
      (getWeeklyPace() ?? DEFAULT_WEEKLY_PACE).fiveHourSlack, FIVE_HOUR_SEC),
  };
}

function publicOpenAIAccountView(a: OpenAISubscriptionAccount): HealthAccountView {
  const expiresInMs = a.expiresAt - Date.now();
  return {
    id: a.id,
    provider: "openai_subscription",
    enabled: a.enabled !== false,
    // A quota-exhausted account is not healthy, mirroring how a rate-limited
    // Anthropic account is reported.
    healthy: a.enabled !== false && expiresInMs > 0 && a.rateLimits?.status !== "rate_limited",
    busy: false,
    requestCount: a.requestCount ?? 0,
    errorCount: a.errorCount ?? 0,
    expiresInMs,
    lastUsedMs: a.lastUsed ?? 0,
    lastRefreshMs: 0,
    ...(a.rateLimits ? { rateLimits: a.rateLimits } : {}),
  };
}

// pinnedAnthropicAccount lives in seat-metrics.ts (shared with the balance
// simulator); re-exported here for existing importers.
export { pinnedAnthropicAccount } from "./seat-metrics.js";

function providerStatus(accounts: HealthAccountView[]): ProviderOperationalStatus {
  return {
    configured: accounts.length > 0,
    accounts: accounts.length,
    healthy: accounts.filter(a => a.healthy).length,
    enabled: accounts.filter(a => a.enabled !== false).length,
  };
}

// Mutates entry and updates aggregate counters with token usage from Anthropic's
// response. Called asynchronously after the log entry is already stored,
// so the dashboard picks up the values on the next poll.
/** Where Claude spend is reported once a server runs (the spill planner). */
let onAnthropicSpend: ((sessionId: string, model: string, costWeighted: number) => void) | null = null;

function applyInputUsage(entry: LogEntry, usage: Record<string, number>): void {
  entry.cacheReadTokens = usage["cache_read_input_tokens"] ?? 0;
  entry.cacheCreationTokens = usage["cache_creation_input_tokens"] ?? 0;
  entry.inputTokens = usage["input_tokens"] ?? 0;

  stats.totalCacheReadTokens += entry.cacheReadTokens;
  stats.totalCacheCreationTokens += entry.cacheCreationTokens;
  stats.totalInputTokens += entry.inputTokens;

  // The request is counted here, on the input half, and not again on the output
  // half: the two arrive at different moments but are one request. entry.ts is
  // when the request began, so both halves land in the same hourly bucket.
  usageHistory.record({
    ts: entry.ts, provider: "anthropic", model: entry.model,
    input: entry.inputTokens, cacheRead: entry.cacheReadTokens, cacheCreation: entry.cacheCreationTokens,
    request: true,
  });
  // Per account, for the supply model: the usage store above is pool-wide.
  const spend = costWeighted({
    input: entry.inputTokens, cacheRead: entry.cacheReadTokens, cacheCreation: entry.cacheCreationTokens,
  });
  quotaHistory.addSpend(entry.accountId, spend);
  onAnthropicSpend?.(entry.sessionId ?? "", entry.model, spend);
}

function applyOutputUsage(entry: LogEntry, usage: Record<string, number>): void {
  entry.outputTokens = usage["output_tokens"] ?? 0;
  stats.totalOutputTokens += entry.outputTokens;
  usageHistory.record({ ts: entry.ts, provider: "anthropic", model: entry.model, output: entry.outputTokens });
  const spend = costWeighted({ output: entry.outputTokens });
  quotaHistory.addSpend(entry.accountId, spend);
  onAnthropicSpend?.(entry.sessionId ?? "", entry.model, spend);
}

/**
 * The supply model over the pool's live readings and both histories. Memoised
 * for a minute: health is polled every few seconds, and the inputs change by
 * the hour.
 */
const SUPPLY_TTL_MS = 60_000;
let supplyMemo: { at: number; value: PoolSupply } | null = null;
function supplySnapshot(accounts: ReadonlyArray<Account>, now: number, seatSizes?: ReadonlyMap<string, SeatSize>): PoolSupply {
  if (supplyMemo && now - supplyMemo.at < SUPPLY_TTL_MS) return supplyMemo.value;
  const value = computeSupply({
    now,
    seatSizes,
    live: accounts.filter(a => a.enabled).map(a => ({
      id: a.id,
      fiveHour: { util: a.rateLimits.fiveHourUtil, resetAt: a.rateLimits.fiveHourReset },
      sevenDay: { util: a.rateLimits.sevenDayUtil, resetAt: a.rateLimits.sevenDayReset },
      readAt: a.rateLimits.lastUpdated,
    })),
    readings: quotaHistory.readings(),
    buckets: usageHistory.buckets().filter(b => b.provider === "anthropic"),
    since: usageHistory.since,
  });
  supplyMemo = { at: now, value };
  return value;
}

export async function startServer(opts: ServerOptions = {}): Promise<void> {
  const port = opts.port ?? PROXY_PORT;

  // Direct-to-Anthropic (standalone) or via LiteLLM (full mode).
  // Priority: explicit option > LITELLM_URL env var > direct to Anthropic
  const litellmUrl = opts.litellmUrl ?? LITELLM_URL;
  const target = litellmUrl ?? "https://api.anthropic.com";
  const mode = litellmUrl ? "litellm" : "standalone";

  const accountsPath = opts.accountsPath;

  if (!accountsFileExists(accountsPath)) {
    console.error(chalk.red("\n✗ accounts.json not found."));
    console.error(chalk.yellow("  Run: cc-router setup\n"));
    process.exit(1);
  }

  migrateLegacyAccountProviders(accountsPath);
  const accounts = accountsPath ? readAccountsFromPath(accountsPath) : loadAccounts();
  const openAIAccounts = loadOpenAIAccounts(accountsPath);
  if (accounts.length === 0 && openAIAccounts.length === 0) {
    console.error(chalk.red("\n✗ No accounts found in accounts.json."));
    console.error(chalk.yellow("  Run: cc-router setup\n"));
    process.exit(1);
  }

  // Over extra-usage credit is spent by the operator's own Claude clients, not
  // by the router: a seat whose included quota is spent is refused here unless
  // `routing.allowOverageCredits` says otherwise.
  const pool = new TokenPool(accounts, { allowOverageCredits: getAllowOverageCredits() });

  // Cooldowns and last readings from before the restart (account-state.ts), so
  // an account that was exhausted is routed around instead of tried again.
  const accountStatePath = opts.accountStatePath ?? ACCOUNT_STATE_PATH;
  const accountStateRead = readUsageFile(accountStatePath);
  if (accountStateRead.status === "corrupt") {
    console.log(chalk.yellow(`  account state at ${accountStatePath} could not be read${accountStateRead.movedTo ? ` — kept as ${accountStateRead.movedTo}` : ""}; starting fresh`));
  } else if (accountStateRead.status === "ok") {
    const restored = restoreAccountState(accounts, accountStateRead.data, Date.now());
    if (restored.cooling.length > 0 || restored.readings.length > 0) {
      console.log(chalk.gray(`  account state restored: ${restored.readings.length} reading(s)${restored.cooling.length > 0 ? `, still cooling: ${restored.cooling.join(", ")}` : ""}`));
    }
  }
  // Written only when it changed, every 10 s and at shutdown. The snapshot is
  // small (a few fields per account), so comparing it whole is cheap.
  let lastAccountState = "";
  let accountStateWarned = false;
  const flushAccountState = (): void => {
    const snap = snapshotAccountState(pool.getAll(), Date.now());
    const key = JSON.stringify(snap.accounts);
    if (key === lastAccountState) return;
    const written = writeUsageFile(accountStatePath, snap);
    if (written.ok) {
      lastAccountState = key;
      accountStateWarned = false;
    } else if (!accountStateWarned) {
      // Once until a write succeeds again, not every ten seconds.
      accountStateWarned = true;
      console.log(chalk.yellow(`  could not save account state to ${accountStatePath}: ${written.error}`));
    }
  };
  setInterval(flushAccountState, 10_000).unref();
  process.on("exit", flushAccountState);
  const initialConfig = readConfig();
  const codexBudget = resolveCodexFiveHourBudget(initialConfig.codexFiveHourBudget);
  const pickOpenAIAccount = createOpenAIAccountPicker(openAIAccounts, codexBudget ?? undefined);
  const modelRouting = initialConfig.modelRouting ?? {};

  // Ollama fallback — opt-in, null unless enabled. Problems that make it
  // unusable are reported once here, not on every request it then declines.
  const ollamaConfig = resolveOllamaFallbackConfig(initialConfig.ollamaFallback);
  const ollamaQuota = ollamaConfig ? createOllamaQuotaMonitor({
    config: ollamaConfig,
    apiKey: () => readOllamaApiKey(ollamaConfig),
  }) : null;
  const ollamaBudget = resolveOllamaDailyBudgetConfig(ollamaConfig?.dailyBudget)
    ? new OllamaDailyBudget({
        config: resolveOllamaDailyBudgetConfig(ollamaConfig?.dailyBudget)!,
        statePath: OLLAMA_BUDGET_PATH,
      })
    : null;
  const upstream429Relay = resolveUpstream429Relay(initialConfig.upstream429Relay);
  if (ollamaConfig) {
    if (!ollamaConfig.model) {
      console.warn(chalk.yellow("⚠ Ollama fallback is enabled but no model is set — it will stay inactive."));
      console.warn(chalk.gray("  Run: cc-router configure --ollama-model <model>"));
    } else if (ollamaConfig.keyRequired && !readOllamaApiKey(ollamaConfig)) {
      console.warn(chalk.yellow(`⚠ Ollama fallback: ${ollamaConfig.baseUrl} needs an API key, but ${ollamaConfig.apiKeyEnv} is not set — it will stay inactive.`));
    } else {
      console.log(chalk.gray(`  Ollama fallback: ${ollamaConfig.model} via ${ollamaConfig.baseUrl} when every account is blocked for over ${ollamaConfig.minWaitSeconds}s`));
    }
  }
  /** The latest balance the monitor has, as the budget wants it. */
  const latestBalance = () => budgetBalanceOf(ollamaQuota?.snapshot());
  /** Latest budget verdict as health wants it. */
  const budgetSnapshot = () => ollamaBudget?.verdict(latestBalance()) ?? null;

  // OpenGateway fallback — opt-in, null unless enabled. Tried before Ollama.
  const opengatewayConfig = resolveOpenGatewayFallbackConfig(initialConfig.opengatewayFallback);
  if (opengatewayConfig) {
    if (!opengatewayConfig.model && !opengatewayConfig.tierMap.opus) {
      console.warn(chalk.yellow("⚠ OpenGateway fallback is enabled but no model is set — it will stay inactive."));
    } else if (opengatewayConfig.keyRequired && !readOllamaApiKey(opengatewayConfig)) {
      console.warn(chalk.yellow(`⚠ OpenGateway fallback: ${opengatewayConfig.apiKeyEnv} is not set — it will stay inactive.`));
    } else {
      console.log(chalk.gray(`  OpenGateway fallback: ${opengatewayConfig.model} (frontier → ${opengatewayConfig.tierMap.frontier ?? opengatewayConfig.model}) via ${opengatewayConfig.baseUrl} when every account is blocked`));
    }
  }
  const opengatewayCredits = opengatewayConfig
    ? createOpenGatewayCreditsMonitor({
        baseUrl: opengatewayConfig.baseUrl,
        apiKey: () => readOllamaApiKey(opengatewayConfig),
      })
    : null;

  // OpenRouter low-cost lane — opt-in, null unless enabled. Tried after
  // OpenGateway, and only for the Sonnet and Haiku tiers (its resolver drops
  // the rest). The provider that answers a session is pinned so the prompt
  // cache follows the conversation instead of being re-billed cold.
  const openrouterConfig = resolveOpenRouterFallbackConfig(initialConfig.openrouterFallback);
  if (openrouterConfig) {
    if (!openrouterConfig.model) {
      console.warn(chalk.yellow("⚠ OpenRouter fallback is enabled but no model is set — it will stay inactive."));
    } else if (!readOllamaApiKey(openrouterConfig)) {
      console.warn(chalk.yellow(`⚠ OpenRouter fallback: ${openrouterConfig.apiKeyEnv} is not set — it will stay inactive.`));
    } else {
      console.log(chalk.gray(`  OpenRouter fallback: ${openrouterConfig.model} via ${openrouterConfig.baseUrl} (providers: ${openrouterConfig.providers.join(" → ")}, sonnet/haiku only)`));
    }
  }
  // The lane's spendable balance. Unlike OpenGateway's, this one gates: at or
  // under the reserve the lane refuses instead of earning a 402 mid-session.
  const openrouterCredits = openrouterConfig
    ? createOpenRouterCreditsMonitor({
        baseUrl: openrouterConfig.baseUrl,
        apiKey: () => readOllamaApiKey(openrouterConfig),
      })
    : null;
  const openrouterCreditsSpent = (): boolean => {
    const c = openrouterCredits?.snapshot();
    return c !== undefined && creditsExhausted(c);
  };
  const openRouterPins = new Map<string, string>();
  const openrouterStatus = {
    serving: false,
    lastServedAt: null as number | null,
    requests: 0,
    errors: 0,
    lastProvider: null as string | null,
    lastSkipReason: null as string | null,
    lastSkipAt: null as number | null,
  };
  const opengatewayStatus = {
    serving: false,
    lastServedAt: null as number | null,
    requests: 0,
    errors: 0,
    lastSkipReason: null as string | null,
    lastSkipAt: null as number | null,
  };

  /** What /cc-router/health reports about the Ollama fallback. `serving` is
   *  true from an Ollama answer until the next successful Anthropic one. */
  const ollamaStatus = {
    serving: false,
    lastServedAt: null as number | null,
    requests: 0,
    /** Requests answered while Anthropic could still serve (spill). */
    spilled: 0,
    errors: 0,
    lastSkipReason: null as string | null,
    lastSkipAt: null as number | null,
  };

  // Session affinity — see session-router.ts for why request-level round-robin
  // and prompt caching work against each other.
  // Assignments are flushed on a timer rather than on every change: a busy
  // router reassigns often, and the snapshot only has to be recent enough that
  // a restart lands sessions back on their own accounts.
  let sessionFlush: NodeJS.Timeout | null = null;
  const softCapUtil = getSoftCapUtil();
  const weeklyPaceCfg = getWeeklyPace();
  // The demand governor (demand-governor.ts). Off by default; enabled without
  // `enforce` it judges and logs a stage but applies nothing.
  const governor = new DemandGovernor(getGovernorConfig(), {
    onChange: ({ from, to, reason, enforce }) => {
      const msg = `governor stage ${from} → ${to}${enforce ? "" : " (observe only)"} — ${reason}`;
      console.log(chalk.yellow(`  ${msg}`));
      stats.addLog({ ts: Date.now(), accountId: "pool", model: "-", type: "route", details: msg });
    },
  });
  // Judged once at start and then every minute, from the supply model and the
  // last day's Anthropic spend. A pinned stage takes effect from the start.
  // Seat sizes are created further down (placement needs the throttle first);
  // the supply model reads them through this so both views hold one measurement.
  let seatSizesNow: () => ReadonlyMap<string, SeatSize> | undefined = () => undefined;
  const governorTick = (): void => {
    if (!governor.config.enabled) return;
    const now = Date.now();
    const supply = supplySnapshot(pool.getAll(), now, seatSizesNow());
    const spentLast24h = usageHistory.buckets()
      .filter(b => b.provider === "anthropic" && b.hour + HOUR_MS > now - DAY_MS && b.hour <= now)
      .reduce((n, b) => n + costWeighted(b), 0);
    governor.update({ spentLast24h, forecastNext24h: supply.demand.next24h, budget: supply.budget.today });
  };
  // The spill planner (spill-planner.ts): ahead of the wall, hold Claude's
  // spend to what the seats can carry until they refill, and move whole
  // sessions to Ollama, lowest priority first. Its forecast counts every
  // provider: demand a fallback served during an outage is still demand.
  let profileMemo: { at: number; profile: DemandProfile | null } | null = null;
  const plannerProfile = (now: number): DemandProfile | null => {
    if (profileMemo && now - profileMemo.at < 60_000) return profileMemo.profile;
    profileMemo = { at: now, profile: demandProfile(usageHistory.buckets(), usageHistory.since, now) };
    return profileMemo.profile;
  };
  const spillPlanner = new SpillPlanner(getSpillPlannerConfig(), {
    seats: (): PlannerSeat[] => {
      const now = Date.now();
      const supply = supplySnapshot(pool.getAll(), now, seatSizesNow());
      const sizes = seatSizesNow();
      return pool.getAll().filter(a => a.enabled && a.healthy).map(a => {
        const sup = supply.accounts.find(x => x.id === a.id);
        const perPct = sup?.sevenDay.capacity.tokensPerPercent ?? null;
        const weekly = sizes?.get(a.id)?.tokensPerWeek ?? (perPct !== null ? perPct * 100 : null);
        return {
          id: a.id,
          ...cappedSeat(sup?.sevenDay.remaining ?? null, weekly, a.weeklyLimitPercent),
          resetAt: a.rateLimits.sevenDayReset > 0 ? a.rateLimits.sevenDayReset * 1000 : null,
        };
      });
    },
    forecast: (from, to) => {
      const profile = plannerProfile(Date.now());
      return profile ? forecastDemand(profile, from, to) : 0;
    },
    fallbackReady: () => {
      if (!ollamaConfig || !ollamaReadiness(ollamaConfig).ready) return false;
      if (budgetSnapshot()?.allow === false) return false;
      const bal = latestBalance();
      return bal === null || bal.spendableUsd > 0;
    },
  });
  /** Why a fallback answered, for every fallback provider's log line. */
  const whyFallback = (spillCause: SpillCause | undefined, poolWaitSeconds: number): string => fallbackReason({
    spillCause, poolWaitSeconds,
    poolUtil: governedSpill(ollamaConfig?.spill ?? null, governor.applied, governor.config)?.poolUtil,
    share: spillPlanner.snapshot().plan?.share,
  });
  onAnthropicSpend = (sessionId, model, spend) => spillPlanner.observe(sessionId, model, spend, "claude");
  const spillPlannerTick = (): void => {
    if (!spillPlanner.config.enabled) return;
    const before = spillPlanner.snapshot().spilling;
    spillPlanner.update();
    const snap = spillPlanner.snapshot();
    if (snap.spilling !== before) {
      const msg = snap.spilling
        ? `spill planner on${snap.enforce ? "" : " (observe only)"} — ${snap.plan?.reason ?? ""}`
        : "spill planner off — the seats carry the forecast";
      console.log(chalk.yellow(`  ${msg}`));
      stats.addLog({ ts: Date.now(), accountId: "pool", model: "-", type: "route", details: msg });
    }
  };
  /** Pacing in force: the configured one, or the governor's from stage 1 on. */
  const paceInForce = () => governedWeeklyPace(weeklyPaceCfg ?? null, governor.applied);
  const sessionRouter = new SessionRouter({
    softCapUtil,
    balance: getBalanceRules(),
    weeklyPace: paceInForce,
    onReassign: ({ sessionId, from, to, reason }) => {
      usageHistory.recordPlacement(reason);
      const why = reason === "soft-cap" ? `soft cap ${Math.round((softCapUtil ?? 0) * 100)}%`
        : reason === "weekly-pace" ? "ahead of weekly pace"
        : "account unservable";
      // Only the soft-cap reason needs its own console line: other moves are
      // already logged with their cost by `logSessionMove` / `logSessionRepin`,
      // which do not know why a retainable pin was given up.
      if (reason !== "unservable") logSessionReassign(sessionId, from.accountId, to.accountId, why);
      const msg = `session ${sessionId.slice(0, 8)} reassigned ${from.accountId} → ${to.accountId} (${why})`;
      stats.addLog({ ts: Date.now(), accountId: to.accountId, model: "-", type: "route", details: msg });
    },
    onAssignmentsChanged: () => {
      if (sessionFlush) return;
      sessionFlush = setTimeout(() => {
        sessionFlush = null;
        writeSessionAssignments(sessionRouter.snapshot(), sessionRouter.loadSnapshot());
      }, 2_000);
      sessionFlush.unref?.();
    },
  });

  /**
   * Write the snapshot now instead of at the end of the debounce window.
   *
   * The debounce exists because ordinary routing changes assignments on nearly
   * every request. A repin is the opposite: rare, and expensive enough that
   * losing it to a kill inside the window costs a full prompt-cache rewrite on
   * the next start. `process.on("exit")` does not run on SIGKILL, so there is
   * no later chance to save it.
   */
  const flushSessionAssignments = (): void => {
    if (sessionFlush) {
      clearTimeout(sessionFlush);
      sessionFlush = null;
    }
    writeSessionAssignments(sessionRouter.snapshot(), sessionRouter.loadSnapshot());
  };
  // Restore before serving: a session that arrives first thing after a restart
  // must find its old account, not be handed a new one.
  const savedSessions = readSessionAssignments();
  sessionRouter.restore(savedSessions.sessions as Parameters<typeof sessionRouter.restore>[0]);
  sessionRouter.restoreLoad(savedSessions.load as Parameters<typeof sessionRouter.restoreLoad>[0]);

  // Snapshot on the way out, whichever way that is. The graceful path below
  // covers signals, but auto-update restarts call process.exit directly and
  // would otherwise discard the pending debounce — losing exactly the
  // assignments a restart is about to need.
  process.on("exit", () => {
    writeSessionAssignments(sessionRouter.snapshot(), sessionRouter.loadSnapshot());
  });

  // Hourly usage history. Restore before serving so a restart adds to the past
  // instead of starting a new one. A file that is not JSON was already moved
  // aside by the reader; one that is JSON but not a usage file is moved here.
  // Either way the history starts empty rather than the next save overwriting
  // what could not be read.
  const usagePath = opts.usagePath ?? USAGE_PATH;
  const usageRead = readUsageFile(usagePath);
  if (usageRead.status === "corrupt") {
    console.log(chalk.yellow(`  usage history at ${usagePath} could not be read${usageRead.movedTo ? ` — kept as ${usageRead.movedTo}` : ""}; starting empty`));
  } else if (usageRead.status === "ok" && !usageHistory.restore(usageRead.data)) {
    const moved = quarantineUsageFile(usagePath);
    console.log(chalk.yellow(`  usage history at ${usagePath} is not a usage file${moved ? ` — kept as ${moved}` : ""}; starting empty`));
  }
  // A fixed interval rather than a debounce: usage changes on every request, and
  // a debounce that restarts on each change never fires under steady traffic.
  // Only a dirty history is written, so an idle router writes nothing.
  const flushUsage = createUsageFlusher(usageHistory, usagePath, msg => console.log(chalk.yellow(`  ${msg}`)));
  setInterval(flushUsage, 30_000).unref();
  process.on("exit", flushUsage);

  // Per-account quota readings, restored and saved the same way as the usage
  // history above. A file that cannot be used is kept aside, never overwritten.
  const quotaPath = opts.quotaHistoryPath ?? QUOTA_HISTORY_PATH;
  const quotaRead = readUsageFile(quotaPath);
  if (quotaRead.status === "corrupt") {
    console.log(chalk.yellow(`  quota history at ${quotaPath} could not be read${quotaRead.movedTo ? ` — kept as ${quotaRead.movedTo}` : ""}; starting empty`));
  } else if (quotaRead.status === "ok" && !quotaHistory.restore(quotaRead.data)) {
    const moved = quarantineUsageFile(quotaPath);
    console.log(chalk.yellow(`  quota history at ${quotaPath} is not a quota history file${moved ? ` — kept as ${moved}` : ""}; starting empty`));
  }
  const flushQuota = createUsageFlusher(quotaHistory, quotaPath, msg => console.log(chalk.yellow(`  ${msg}`)), undefined, "quota history");
  setInterval(flushQuota, 30_000).unref();
  process.on("exit", flushQuota);

  // Continuity ledger: every failure a client saw, by cause and hour, and every
  // worker handoff. Kept beside the usage history so a reload does not reset it.
  // Claude Code versions the real-client conformance suite passed for
  // (src/continuity/verified-clients.json, copied into dist/ by the build).
  const verifiedClients = loadVerifiedClients();
  const continuity = new ContinuityLedger(Date.now, verifiedClients);
  const continuityRead = readUsageFile(CONTINUITY_PATH);
  if (continuityRead.status === "ok" && !continuity.restore(continuityRead.data)) {
    const moved = quarantineUsageFile(CONTINUITY_PATH);
    console.log(chalk.yellow(`  continuity ledger at ${CONTINUITY_PATH} is not a ledger${moved ? ` — kept as ${moved}` : ""}; starting empty`));
  }
  const flushContinuity = createUsageFlusher(continuity, CONTINUITY_PATH, msg => console.log(chalk.yellow(`  ${msg}`)), undefined, "continuity ledger");
  setInterval(flushContinuity, 30_000).unref();
  process.on("exit", flushContinuity);
  // First judgement once both histories are back, then every minute.
  governorTick();
  setInterval(governorTick, 60_000).unref();
  spillPlannerTick();
  setInterval(spillPlannerTick, 60_000).unref();
  // Outcomes (quota-history.ts): every tick, a seat at or past the soft cap
  // on its week while another seat under the cap has a fifth of its week left
  // is stranded for the tick's length; a weekly reset that passed with no
  // reading since is noted from what the seat last held.
  const outcomesTickMs = opts.outcomesTickMs ?? 60_000;
  const outcomesTick = (): void => {
    const now = Date.now();
    quotaHistory.noteElapsedResets(now);
    const cap = getSoftCapUtil();
    if (cap === undefined) return;
    const seats = pool.getAll().map(a => ({
      id: a.id, usable: a.enabled && a.healthy && a.authState !== "needs-relogin",
      sevenDayUtil: a.rateLimits.sevenDayUtil, sevenDayReset: a.rateLimits.sevenDayReset,
    }));
    for (const id of strandedSeats(seats, cap, now / 1000)) quotaHistory.noteStranded(id, outcomesTickMs / 60_000, now);
  };
  setInterval(outcomesTick, outcomesTickMs).unref();
  // One ask per session per window, held for the life of the process: the
  // client answers the ask by compacting and retrying, and a retry that is
  // still large must not be asked again or the session compacts in a loop.
  const compactAskGuard = new CompactAskGuard();
  // Sees client-side compaction, which nothing else in the router can.
  const contextTracker = new SessionContextTracker();
  const contextMigration = initialConfig.contextMigration ?? {};
  const sessionAffinityEnabled = initialConfig.sessionAffinity !== false;
  // OpenAI joins the session pool only when explicitly enabled AND a default
  // model exists — without one, "openai/default" would go out as a literal.
  const sessionPoolIncludesOpenAI =
    initialConfig.sessionPoolIncludesOpenAI === true && !!modelRouting.openAIDefaultModel?.trim();

  // Seat predicates and placement metrics live in seat-metrics.ts, shared with
  // the balance simulator so it ranks seats exactly as this router does.
  // Seat sizes from the quota history (seat-size.ts), recomputed at most every
  // five minutes: readings arrive hourly, and placement asks on every request.
  let sizeMemo: { at: number; sizes: Map<string, SeatSize> } | null = null;
  const currentSeatSizes = (): Map<string, SeatSize> => {
    const now = Date.now();
    if (sizeMemo && now - sizeMemo.at < 5 * 60_000) return sizeMemo.sizes;
    const sizes = seatSizes(pool.getAll().map(a => a.id), quotaHistory.readings(), now, getCapacityWeights());
    sizeMemo = { at: now, sizes };
    return sizes;
  };
  seatSizesNow = currentSeatSizes;
  // The admission gate is created below (it needs the throttle config); the
  // seat metrics read it late so placement can see a full queue.
  let saturationOf: (id: string) => number = () => 0;
  const seats = createSeats({
    pool, openAIAccounts, canServeOpenAI: a => canServeOpenAI(a, codexBudget ?? undefined),
    sizeOf: id => currentSeatSizes().get(id)?.relative ?? 1,
    saturationOf: id => saturationOf(id),
    rank: (c, usable, utilOf, mode) => sessionRouter.rank(c, usable, utilOf, mode),
  });
  // Retention is judged more leniently than placement — see TokenPool.canRetain.
  const sessionTargetRetainable = seats.retainable;
  const sessionTargetUsable = seats.usable;
  const sessionTargetUtil = seats.metrics;

  // ─── Admission throttle (opt-in — OFF by default) ──────────────────────────
  // Paces upstream sends and caps per-account concurrency as an account's quota
  // utilization rises. This is scheduling, not token reduction: it trades a
  // short wait for the burst that would produce a 429 — and a 429 makes Claude
  // Code retry, which burns more tokens than the wait it avoided. Caps and this
  // gate are orthogonal layers; nothing here touches pin/cap predicates.
  const throttleCfg = getThrottleConfig();
  const throttleGate: ThrottleGate = createThrottleGate(throttleCfg);
  // In flight over the slots the gate allows at the seat's utilization
  // (throttle.ts admissionLimit); 0 with the throttle off, which is "unknown".
  saturationOf = id => {
    if (!throttleCfg.enabled) return 0;
    const a = pool.getById(id);
    if (!a) return 0;
    const limit = admissionLimit(Math.max(a.rateLimits.fiveHourUtil, a.rateLimits.sevenDayUtil), throttleCfg);
    return Number.isFinite(limit) && limit > 0 ? throttleGate.inFlight(id) / limit : 0;
  };

  /** Worst of an account's two quota windows — the tighter window is what
   *  actually stops it, so the maximum is the honest read on headroom. */
  const accountUtil = (a: Account): number =>
    Math.max(a.rateLimits.fiveHourUtil, a.rateLimits.sevenDayUtil);

  // Make saturation visible in the dashboard instead of being silent: one log
  // when every enabled+healthy Anthropic account is at/above hardUtil, one when
  // it recovers. Transitions only — never per request.
  let throttledSaturated = false;
  const reportSaturation = (a: Account): void => {
    if (!throttleCfg.enabled || !throttleCfg.logSaturation) return;
    const candidates = pool.getAll().filter(x => x.enabled && x.healthy);
    const saturated = candidates.length > 0 && candidates.every(x => accountUtil(x) >= throttleCfg.hardUtil);
    if (saturated === throttledSaturated) return;
    throttledSaturated = saturated;
    const msg = saturated
      ? `all accounts saturated — pacing sends (>= ${Math.round(throttleCfg.hardUtil * 100)}% quota)`
      : `${a.id} recovered below saturation — pacing at normal rate again`;
    logError(a.id, 0, msg);
    stats.addLog({ ts: Date.now(), accountId: a.id, model: "-", type: saturated ? "error" : "route", details: msg });
  };

  /**
   * Where this session's next request should go.
   *
   * `estimatedPromptTokens` is what makes the placement context-aware. A Codex
   * account is offered — and an existing Codex pin is kept — only while it
   * could still hold the conversation. Deciding that here, rather than at the
   * refusal, is the entire point: Codex answers an oversized session by
   * refusing inside an HTTP 200 stream, so the cost never appears as an error,
   * only as a re-pin and a full prefix rewrite into the next account.
   *
   * The ceiling used to be applied by the operator instead, as a global
   * `autoCompactWindow` on the client. That capped every session in the pool,
   * including ones pinned to a Claude account with room to spare, to make one
   * target's limit safe. Applying it per request, to the target that actually
   * has the limit, leaves the Claude accounts their full window.
   */
  const resolveSessionTarget = (
    sessionId: string,
    estimatedPromptTokens: number | null = null,
    model?: string,
    targetOpts?: { anthropicOnly?: boolean },
  ): SessionTarget | null => {
    if (!sessionAffinityEnabled) return null;

    // A safeguards request can only be classified by an Anthropic account
    // (proxy/safeguards.ts). OpenAI leaves the candidate list — and, through
    // the predicates below, loses any pin it held, because `resolve` keeps an
    // existing pin on the retention predicate alone.
    const anthropicOnly = targetOpts?.anthropicOnly === true;
    const codexFits = !anthropicOnly && codexCanHold(estimatedPromptTokens);
    const candidates: SessionTarget[] = pool.getAll().map(a => ({
      provider: "anthropic" as const, accountId: a.id,
    }));
    if (sessionPoolIncludesOpenAI && codexFits) {
      for (const a of openAIAccounts) candidates.push({ provider: "openai", accountId: a.id });
    }

    // Leaving Codex out of `candidates` only governs where a *new* session is
    // placed: `resolve` keeps an existing pin on the strength of the retention
    // predicate alone, without consulting the candidate list. So the predicates
    // are what actually release a pin the conversation has outgrown.
    const providerAllowed = (t: SessionTarget): boolean => !anthropicOnly || t.provider === "anthropic";
    const usableNow = (t: SessionTarget): boolean =>
      providerAllowed(t) && sessionTargetUsable(t, model) && targetCanHoldContext(t.provider, estimatedPromptTokens);
    const retainableNow = (t: SessionTarget): boolean =>
      providerAllowed(t) && sessionTargetRetainable(t, model) && targetCanHoldContext(t.provider, estimatedPromptTokens);

    const before = sessionRouter.peek(sessionId);
    const target = sessionRouter.resolve(sessionId, candidates, usableNow, sessionTargetUtil, retainableNow);
    if (isFirstPlacement(before, target)) usageHistory.recordPlacement("placed");

    // Report the move only once it has actually happened. `resolve` returns
    // null and leaves the pin alone when no Anthropic account is usable either,
    // and announcing a move that did not occur would send an operator looking
    // for a session on an account it never reached. The generic reassignment
    // line `onReassign` writes does not carry the reason, and the reason is the
    // whole point of this one.
    if (before?.provider === "openai" && target?.provider === "anthropic" && estimatedPromptTokens !== null) {
      logSessionOutgrewCodex(sessionId, estimatedPromptTokens);
    }

    // An Anthropic-to-Anthropic move is the expensive case the migration policy
    // exists to price, and until now it logged only as a reassignment with no
    // cost attached. Reported here rather than from `onReassign` because this is
    // the only scope holding the request's estimated size.
    const move = expensiveMove(before, target, estimatedPromptTokens);
    if (move) {
      logSessionMove(sessionId, move.fromAccountId, move.toAccountId, move.estimatedTokens);
      stats.addLog({
        ts: Date.now(), accountId: move.toAccountId, model: model ?? "-", type: "route",
        details: `move ${sessionId.slice(0, 8)} ${move.fromAccountId} → ${move.toAccountId} — re-writing ~${Math.round(move.estimatedTokens / 1_000)}K tokens`,
        sessionId,
      });
    }

    return target;
  };

  // Log when the pool falls back to a capped account — makes the cap bypass
  // visible in the dashboard's "RECENT ACTIVITY" instead of being silent.
  pool.onCapBypass = (a) => {
    const msg = `all accounts capped — routing to ${a.id} (5h: ${Math.round(a.rateLimits.fiveHourUtil * 100)}%, 7d: ${Math.round(a.rateLimits.sevenDayUtil * 100)}%)`;
    logError(a.id, 0, msg);
    stats.addLog({ ts: Date.now(), accountId: a.id, model: "-", type: "error", details: msg });
  };

  // Surface rate-limit recovery in the dashboard so users see the account
  // rejoin the rotation instead of wondering why it stayed red.
  pool.onCooldownExpired = (a) => {
    const msg = `${a.id} cooldown expired — rate limit cleared`;
    stats.addLog({ ts: Date.now(), accountId: a.id, model: "-", type: "route", details: msg });
  };

  startRefreshLoop(accounts);
  startOpenAIRefreshLoop(openAIAccounts, saveOpenAIAccounts);
  startCodexUsageLoop(openAIAccounts);

  // Tier matching — opt-in per provider. Fills tiers the configured maps leave
  // unset, so the top tier (opus, and the advisor's fable) reaches each
  // fallback's strongest model instead of the single default.
  const openAIAutoTiers = modelRouting.openAIAutoTierMap === true;
  const tierDiscovery = openAIAutoTiers || ollamaConfig?.autoTierMap
    ? createTierDiscovery({
      codexCatalog: openAIAutoTiers ? async () => {
        const account = openAIAccounts.find(a => a.enabled !== false);
        if (!account) return [];
        if (!await prepareOpenAIAccountForRequest(account, openAIAccounts, saveOpenAIAccounts)) return [];
        return fetchOpenAICodexModelCatalog(account);
      } : undefined,
      ollamaCatalog: ollamaConfig?.autoTierMap
        ? () => fetchOllamaCandidates(ollamaConfig.baseUrl, readOllamaApiKey(ollamaConfig), ollamaConfig.model)
        : undefined,
      onChange: (provider, tiers) => {
        const pairs = Object.entries(tiers).map(([tier, model]) => `${tier}→${model}`).join(", ");
        console.log(chalk.gray(`  ${provider === "openai" ? "Codex" : "Ollama"} tiers matched: ${pairs}`));
      },
    })
    : null;
  tierDiscovery?.refresh().catch(() => {});

  const app = express();
  // Which build this process is, and how many client requests it is still
  // answering. Both go to health: a deploy waits for its own sha and, before a
  // cold restart, for a quiet moment.
  const buildInfo = readBuildInfo();
  const inFlight = new InFlightCounter();
  app.use((req, res, next) => {
    if (countsAsInFlight(req)) {
      inFlight.track(res);
      continuity.recordClient(claudeCliVersion(req.headers["user-agent"]));
      // A failure status that reached the client is a continuity failure.
      res.once("finish", () => {
        const cause = causeOfStatus(res.statusCode);
        if (cause) continuity.record(cause);
      });
    }
    // Draining: serve this one, then let the client reconnect elsewhere.
    if (draining) forceConnectionClose(res);
    next();
  });
  const proxyRequestTimeoutMs = getProxyRequestTimeoutMs();

  // The usage page is mounted ahead of the secret check on purpose; see
  // mountWebDashboard for why that is not an exposure.
  mountWebDashboard(app, {
    usage: createUsageSummaryProvider(usageHistory),
    series: createUsageSeriesProvider(usageHistory),
  });

  // ─── Proxy auth middleware ─────────────────────────────────────────────────
  // If a proxySecret is configured, all requests must present it as EITHER
  //   "Authorization: Bearer <secret>" (Claude Code CLI, HTTP clients)
  //   OR "x-api-key: <secret>" (Claude Desktop via mitmproxy, Anthropic SDK)
  // The /cc-router/health endpoint is always exempt so monitoring and PM2
  // healthchecks keep working.
  const { proxySecret } = initialConfig;
  if (proxySecret) {
    const secretBuf = Buffer.from(proxySecret, "utf-8");
    app.use((req, res, next) => {
      if (req.path === "/cc-router/health") return next();

      const auth = (req.headers["authorization"] as string | undefined) ?? "";
      const bearerToken = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const apiKey = (req.headers["x-api-key"] as string | undefined) ?? "";
      const presented = bearerToken || apiKey;
      const presentedBuf = Buffer.from(presented, "utf-8");

      if (
        presentedBuf.length !== secretBuf.length ||
        !timingSafeEqual(presentedBuf, secretBuf)
      ) {
        res.status(401).json({
          type: "error",
          error: { type: "authentication_error", message: "Invalid or missing proxy authentication token" },
        });
        return;
      }
      next();
    });
  }

  // ─── Blocked clients ───────────────────────────────────────────────────────
  // Opt-in (`blockedUserAgents`). Runs after authentication so an anonymous
  // caller cannot probe the list, and before every /v1 handler so a refused
  // client never reaches account selection, the throttle or upstream.
  const blockedUserAgents = normalizeBlockedUserAgents(initialConfig.blockedUserAgents);
  if (blockedUserAgents.length > 0) {
    const shouldLogBlock = createBlockLogGate();
    app.use("/v1", (req, res, next) => {
      const userAgent = req.headers["user-agent"];
      const pattern = matchBlockedUserAgent(userAgent, blockedUserAgents);
      if (pattern === null) return next();

      const gate = shouldLogBlock(pattern);
      if (gate.log) {
        logBlockedClient(pattern, userAgent, gate.suppressed);
        stats.addLog({
          ts: Date.now(), accountId: "router", model: "-", type: "error", statusCode: 403,
          details: `blocked client ${pattern} — refused before any account was chosen`,
        });
      }
      res.status(403).json(blockedClientError(pattern));
    });
  }

  // ─── Health endpoint (cc-router internal, NOT proxied) ────────────────────
  // Per-account quota readings. Registered after the secret check, unlike the
  // usage history: these rows name accounts, and no page needs them unauthenticated.
  app.get("/cc-router/quota-history", (req, res) => {
    const raw = req.query["days"];
    const days = parseQuotaDays(typeof raw === "string" ? raw : undefined);
    res.set("cache-control", "no-store");
    res.json(quotaHistoryView(quotaHistory, { now: Date.now(), days }));
  });
  // Read-only: without this, any other method would fall through to the
  // catch-all proxy below and reach upstream.
  app.all("/cc-router/quota-history", (_req, res) => {
    res.set("allow", "GET, HEAD").status(405).json({ error: "method not allowed" });
  });

  app.get("/cc-router/health", (_req, res) => {
    // Sweep expired cooldowns on each poll so the dashboard reflects recovery
    // even during idle periods when no /v1 request would trigger getNext().
    pool.sweepExpiredCooldowns();
    const accountViews = createHealthAccountViews(pool.getAll(), openAIAccounts);
    res.json({
      status: accountViews.some(a => a.healthy) ? "ok" : "degraded",
      build: buildInfo,
      inFlight: inFlight.snapshot(),
      // Present only under `cc-router supervise`: which worker generation this
      // is and how the last handoff went (finished, dropped, unsaved).
      supervisor: supervisorView,
      worker: { pid: process.pid, draining, frozen: persistenceFrozen() },
      mode,
      target,
      operational: createOperationalStatus({
        mode,
        target,
        authRequired: Boolean(proxySecret),
        accounts: accountViews,
        modelRouting,
      }),
      uptime: stats.getUptimeSeconds(),
      totalRequests: stats.totalRequests,
      totalErrors: stats.totalErrors,
      totalRefreshes: stats.totalRefreshes,
      totalCacheReadTokens: stats.totalCacheReadTokens,
      totalCacheCreationTokens: stats.totalCacheCreationTokens,
      totalInputTokens: stats.totalInputTokens,
      totalOutputTokens: stats.totalOutputTokens,
      accounts: accountViews,
      // Whether the router may spend a seat's extra-usage credit once its plan
      // quota is spent (routing.allowOverageCredits). The dashboard reads it to
      // say why a spent seat is being held back.
      allowOverageCredits: getAllowOverageCredits(),
      recentLogs: stats.getRecentLogs(50),
      // The last hour's latency and error figures. The 50 rows above cover
      // minutes on a busy pool, too few for a p95.
      performance: stats.perf.snapshot(Date.now()),
      // Capacity, demand forecast, today's budget and projected exhaustion per
      // account. Cost-weighted tokens; "unknown" until enough readings pair up.
      supply: supplySnapshot(pool.getAll(), Date.now(), seatSizesNow()),
      governor: governor.snapshot(),
      spillPlanner: spillPlanner.snapshot(),
      // POST /v1/messages requests retried inside the router, by how they ended
      // and by what refused them. Totals since the router started.
      failover: failoverCounters.snapshot(),
      // Session placements by reason (a first pin, or a move and why), from the
      // persisted hourly store: whole hours overlapping the last hour / day.
      placements: {
        lastHour: usageHistory.placementTotals(HOUR_MS),
        lastDay: usageHistory.placementTotals(DAY_MS),
      },
      // What placement sees for each seat right now (balance-view.ts): sizes,
      // pace ratios, the rank a new session would be placed by.
      balance: balanceView(
        pool.getAll(),
        sessionRouter.explain(
          pool.getAll().map(a => ({ provider: "anthropic" as const, accountId: a.id })),
          t => sessionTargetUsable(t), sessionTargetUtil),
        currentSeatSizes(),
        { lastHour: usageHistory.placementTotals(HOUR_MS), lastDay: usageHistory.placementTotals(DAY_MS) },
        Date.now(),
        (id, windowMs) => quotaHistory.outcomes(id, windowMs),
      ),
      // What clients actually saw go wrong, last hour and last day, and every
      // worker handoff: the evidence for "a session is never cut".
      continuity: continuity.snapshot(),
      // Upstreams that went quiet: streams failed over before their first byte,
      // and streams ended retryably after a stall, a break or a cut.
      streamGuard: streamGuardCounters.snapshot(streamGuard),
      // The one verdict both status surfaces draw. The 429 count reads the whole
      // buffer for the window, not the 50 rows above, which a busy pool fills in
      // under a minute.
      severity: computeSeverity(accountViews, stats.getLogsSince(Date.now() - BURST_WINDOW_MS), Date.now()),
      openrouterFallback: openrouterConfig
        ? {
          model: openrouterConfig.model || null,
          tierMap: openrouterConfig.tierMap,
          baseUrl: openrouterConfig.baseUrl,
          providers: openrouterConfig.providers,
          allowFallbacks: openrouterConfig.allowFallbacks,
          keyPresent: Boolean(readOllamaApiKey(openrouterConfig)),
          credits: openrouterCredits?.snapshot() ?? null,
          ...(() => {
            const r = ollamaReadiness(openrouterConfig);
            return r.ready && openrouterCreditsSpent()
              ? { ready: false, inactiveReason: "credits-exhausted" as const }
              : r;
          })(),
          serving: openrouterStatus.serving,
          lastServedAt: openrouterStatus.lastServedAt,
          lastProvider: openrouterStatus.lastProvider,
          pinnedSessions: openRouterPins.size,
          requests: openrouterStatus.requests,
          errors: openrouterStatus.errors,
          lastSkipReason: openrouterStatus.lastSkipReason,
          lastSkipAt: openrouterStatus.lastSkipAt,
        }
        : null,
      opengatewayFallback: opengatewayConfig
        ? {
          model: opengatewayConfig.model || null,
          tierMap: opengatewayConfig.tierMap,
          baseUrl: opengatewayConfig.baseUrl,
          minWaitSeconds: opengatewayConfig.minWaitSeconds,
          keyPresent: Boolean(readOllamaApiKey(opengatewayConfig)),
          credits: opengatewayCredits?.snapshot() ?? null,
          ...ollamaReadiness(opengatewayConfig),
          serving: opengatewayStatus.serving,
          lastServedAt: opengatewayStatus.lastServedAt,
          requests: opengatewayStatus.requests,
          errors: opengatewayStatus.errors,
          lastSkipReason: opengatewayStatus.lastSkipReason,
          lastSkipAt: opengatewayStatus.lastSkipAt,
        }
        : null,
      ollamaFallback: ollamaConfig
        ? {
          enabled: true,
          model: ollamaConfig.model || null,
          tierMap: ollamaConfig.tierMap,
          tierEffort: ollamaConfig.tierEffort,
          baseUrl: ollamaConfig.baseUrl,
          minWaitSeconds: ollamaConfig.minWaitSeconds,
          // Readiness, so a missing key shows before the pool is blocked. The
          // key is read from this process's environment — under a service
          // manager that is the unit's, not the operator's shell. Only its
          // presence is reported, never the value.
          keyRequired: ollamaConfig.keyRequired,
          keyPresent: Boolean(readOllamaApiKey(ollamaConfig)),
          ...ollamaReadiness(ollamaConfig),
          serving: ollamaStatus.serving,
          lastServedAt: ollamaStatus.lastServedAt,
          requests: ollamaStatus.requests,
          spilled: ollamaStatus.spilled,
          errors: ollamaStatus.errors,
          lastSkipReason: ollamaStatus.lastSkipReason,
          lastSkipAt: ollamaStatus.lastSkipAt,
          quota: ollamaQuota?.snapshot(),
          budget: ollamaBudget ? budgetSnapshot() : null,
          matchedTiers: ollamaConfig.autoTierMap ? tierDiscovery?.ollama() ?? {} : null,
        }
        : { enabled: false },
    });
  });

  // ─── Account management endpoints (authenticated) ─────────────────────────
  // These are mounted BEFORE the /v1/* proxy middleware so they don't get
  // forwarded to Anthropic. express.json() is scoped to this sub-router so
  // the SSE streaming on /v1/* is never touched (see comment at /v1 handler).
  const accountsRouter = express.Router();
  accountsRouter.use(express.json({ limit: "32kb" }));

  // Shape returned to clients — NEVER includes access/refresh tokens.
  accountsRouter.get("/", (_req, res) => {
    res.json({ accounts: createHealthAccountViews(pool.getAll(), openAIAccounts) });
  });

  accountsRouter.patch("/providers/:provider", (req, res) => {
    const providerParam = req.params.provider;
    if (providerParam !== "anthropic_subscription" && providerParam !== "openai_subscription") {
      res.status(400).json({ error: "provider must be anthropic_subscription or openai_subscription" });
      return;
    }

    const body = (req.body ?? {}) as { enabled?: unknown };
    if (typeof body.enabled !== "boolean") {
      res.status(400).json({ error: "enabled must be boolean" });
      return;
    }

    const provider = providerParam;
    const snapshots = {
      anthropic: pool.getAll().map(a => ({ id: a.id, enabled: a.enabled })),
      openai: openAIAccounts.map(a => ({ id: a.id, enabled: a.enabled })),
    };

    const applyRuntime = (enabled: boolean) => {
      if (provider === "anthropic_subscription") {
        for (const account of pool.getAll()) {
          pool.updateAccount(account.id, { enabled });
        }
      } else {
        for (const account of openAIAccounts) {
          account.enabled = enabled;
        }
      }
    };

    const rollback = () => {
      for (const snapshot of snapshots.anthropic) {
        pool.updateAccount(snapshot.id, { enabled: snapshot.enabled });
      }
      for (const snapshot of snapshots.openai) {
        const account = openAIAccounts.find(a => a.id === snapshot.id);
        if (account) account.enabled = snapshot.enabled;
      }
    };

    applyRuntime(body.enabled);
    try {
      const changed = setProviderAccountsEnabled(provider, body.enabled, accountsPath);
      res.json({ provider, enabled: body.enabled, changed });
    } catch (err) {
      rollback();
      const message = err instanceof Error ? err.message : String(err);
      logError("accounts", 0, `Failed to persist provider state: ${message}`);
      res.status(500).json({ error: `Failed to persist accounts.json: ${message}` });
    }
  });

  /**
   * Persist the pool to disk, returning a structured result instead of
   * throwing. Callers hold a rollback closure for in-memory state in case
   * the disk write fails — so a ENOSPC / EACCES doesn't leave the server
   * silently out of sync with accounts.json.
   */
  const tryPersist = (rollback: () => void): { ok: true } | { ok: false; message: string } => {
    try {
      saveAccounts(pool.getAll());
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      try { rollback(); } catch { /* best effort */ }
      logError("accounts", 0, `Failed to persist accounts.json: ${message}`);
      return { ok: false, message };
    }
  };

  accountsRouter.patch("/:id", (req, res) => {
    const { id } = req.params;
    const body = (req.body ?? {}) as {
      enabled?: unknown;
      sessionLimitPercent?: unknown;
      weeklyLimitPercent?: unknown;
    };

    const patch: { enabled?: boolean; sessionLimitPercent?: number; weeklyLimitPercent?: number } = {};
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") {
        res.status(400).json({ error: "enabled must be boolean" });
        return;
      }
      patch.enabled = body.enabled;
    }
    for (const key of ["sessionLimitPercent", "weeklyLimitPercent"] as const) {
      const v = body[key];
      if (v === undefined) continue;
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100) {
        res.status(400).json({ error: `${key} must be a number between 0 and 100` });
        return;
      }
      patch[key] = v;
    }

    // Snapshot the previous values so we can roll back on persistence failure
    const existing = pool.findById(id);
    if (!existing) {
      res.status(404).json({ error: `Account "${id}" not found` });
      return;
    }
    const prev = {
      enabled: existing.enabled,
      sessionLimitPercent: existing.sessionLimitPercent,
      weeklyLimitPercent: existing.weeklyLimitPercent,
    };

    const updated = pool.updateAccount(id, patch);
    if (!updated) {
      res.status(404).json({ error: `Account "${id}" not found` });
      return;
    }

    const result = tryPersist(() => {
      pool.updateAccount(id, prev);
    });
    if (!result.ok) {
      res.status(500).json({ error: `Failed to persist accounts.json: ${result.message}` });
      return;
    }
    res.json({ account: publicAnthropicAccountView(updated) });
  });

  accountsRouter.post("/", (req, res) => {
    const body = (req.body ?? {}) as Partial<AccountRecord>;
    const required: (keyof AccountRecord)[] = ["id", "accessToken", "refreshToken", "expiresAt"];
    for (const k of required) {
      if (body[k] === undefined || body[k] === null || body[k] === "") {
        res.status(400).json({ error: `Missing required field: ${k}` });
        return;
      }
    }
    if (typeof body.id !== "string" || typeof body.accessToken !== "string" ||
        typeof body.refreshToken !== "string" || typeof body.expiresAt !== "number") {
      res.status(400).json({ error: "Invalid field types on account record" });
      return;
    }
    if (pool.findById(body.id)) {
      res.status(409).json({ error: `Account "${body.id}" already exists` });
      return;
    }

    const record: AccountRecord = {
      id: body.id,
      accessToken: body.accessToken,
      refreshToken: body.refreshToken,
      expiresAt: body.expiresAt,
      scopes: Array.isArray(body.scopes) ? body.scopes : ["user:inference", "user:profile"],
      enabled: body.enabled,
      sessionLimitPercent: body.sessionLimitPercent,
      weeklyLimitPercent: body.weeklyLimitPercent,
    };

    let added;
    try {
      added = pool.addAccount(record);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    const result = tryPersist(() => {
      pool.removeAccount(record.id);
    });
    if (!result.ok) {
      res.status(500).json({ error: `Failed to persist accounts.json: ${result.message}` });
      return;
    }
    res.status(201).json({ account: publicAnthropicAccountView(added) });
  });

  // Replace an account's credentials in place (a re-login). Unlike DELETE+POST this
  // keeps session pins, user caps and counters, and never leaves the seat missing.
  accountsRouter.put("/:id", (req, res) => {
    const { id } = req.params;
    const body = (req.body ?? {}) as Partial<AccountRecord>;
    if (typeof body.accessToken !== "string" || body.accessToken === "" ||
        typeof body.refreshToken !== "string" || body.refreshToken === "" ||
        typeof body.expiresAt !== "number" || !Number.isFinite(body.expiresAt)) {
      res.status(400).json({ error: "accessToken, refreshToken and expiresAt are required" });
      return;
    }
    if (body.id !== undefined && body.id !== id) {
      res.status(400).json({ error: `Body id "${String(body.id)}" does not match "${id}"` });
      return;
    }
    const previous = pool.replaceTokens(id, {
      accessToken: body.accessToken,
      refreshToken: body.refreshToken,
      expiresAt: body.expiresAt,
      scopes: Array.isArray(body.scopes) ? body.scopes : ["user:inference", "user:profile"],
    });
    if (!previous) {
      res.status(404).json({ error: `Account "${id}" not found` });
      return;
    }
    const result = tryPersist(() => {
      pool.replaceTokens(id, previous);
    });
    if (!result.ok) {
      res.status(500).json({ error: `Failed to persist accounts.json: ${result.message}` });
      return;
    }
    res.json({ account: publicAnthropicAccountView(pool.findById(id)!) });
  });

  accountsRouter.delete("/:id", (req, res) => {
    const { id } = req.params;
    // Refuse to remove the last account — downstream /v1/* would have no
    // token to route with and the pool would throw EmptyPoolError on the
    // next request. Users who want an empty pool should `cc-router stop`.
    if (pool.getAll().length <= 1) {
      res.status(409).json({ error: "Cannot remove the last account — at least one must remain" });
      return;
    }
    const existing = pool.findById(id);
    if (!existing) {
      res.status(404).json({ error: `Account "${id}" not found` });
      return;
    }
    // Snapshot for rollback. serialize() gives us a persistable AccountRecord.
    const snapshot = serialize([existing])[0];
    const removed = pool.removeAccount(id);
    if (!removed) {
      res.status(404).json({ error: `Account "${id}" not found` });
      return;
    }

    const result = tryPersist(() => {
      pool.addAccount(snapshot);
    });
    if (!result.ok) {
      res.status(500).json({ error: `Failed to persist accounts.json: ${result.message}` });
      return;
    }
    res.json({ ok: true, id });
  });

  // A worker handing over has frozen its writes: a change made now would live
  // only in its memory and vanish when it exits. Ask the client to retry; the
  // successor takes it within seconds.
  app.use("/cc-router/accounts", (req, res, next) => {
    if (req.method === "GET" || !persistenceFrozen()) return next();
    res.set("retry-after", "5").status(503).json({ error: "router is handing over to a new worker; retry in a few seconds" });
  });
  app.use("/cc-router/accounts", accountsRouter);

  mountModelsRoute(app, {
    getAnthropicAccounts: () => pool.getAll(),
    getOpenAIAccounts: () => openAIAccounts,
    getModelRouting: () => modelRouting,
    setModelRouting: async (next) => {
      Object.keys(modelRouting).forEach(key => {
        delete modelRouting[key as keyof typeof modelRouting];
      });
      Object.assign(modelRouting, next);
      writeConfig({ ...readConfig(), modelRouting: next });
    },
    prepareOpenAIAccount: (account) => prepareOpenAIAccountForRequest(account, openAIAccounts, saveOpenAIAccounts),
  });

  // Learn each account's model list without waiting for a client to ask, so
  // per-account gating (Mythos via CVP) is in force from the first request.
  const refreshAccountModels = () => {
    discoverAnthropicModelIds(pool.getAll(), fetchAnthropicModels).catch(() => {});
  };
  setTimeout(refreshAccountModels, 5_000).unref();
  setInterval(refreshAccountModels, 30 * 60_000).unref();

  mountResponsesRoutes(app, {
    getOpenAIAccount: pickOpenAIAccount,
    prepareOpenAIAccount: (account) => prepareOpenAIAccountForRequest(account, openAIAccounts, saveOpenAIAccounts),
    modelRouting,
  });

  // OpenAI responses never pass the Anthropic proxy middleware, so their
  // usage has to be folded into the aggregates here or the totals only ever
  // count one provider.
  const recordOpenAIUsage = (usage: BridgeUsage | undefined, model: string): void => {
    if (!usage) return;
    stats.totalInputTokens += usage.input_tokens;
    stats.totalCacheReadTokens += usage.cache_read_input_tokens ?? 0;
    stats.totalOutputTokens += usage.output_tokens;
    const sample = openAISample(usage, model, Date.now());
    if (sample) usageHistory.record(sample);
  };

  mountMessagesCrossProviderRoute(app, {
    getOpenAIAccount: (preferredAccountId?: string) => {
      // Honour the session pin while that account can still serve; otherwise
      // fall back to plain rotation.
      if (preferredAccountId) {
        const pinned = openAIAccounts.find(a => a.id === preferredAccountId && canServeOpenAI(a, codexBudget ?? undefined));
        if (pinned) return pinned;
      }
      return pickOpenAIAccount();
    },
    prepareOpenAIAccount: (account) => prepareOpenAIAccountForRequest(account, openAIAccounts, saveOpenAIAccounts),
    modelRouting,
    matchedOpenAITiers: () => (openAIAutoTiers ? tierDiscovery?.openAI() : undefined) ?? {},
    crossProviderFallback: initialConfig.crossProviderFallback === true,
    hasAvailableAnthropicAccount: (model) => pool.hasAvailableAccount(model),
    resolveSessionTarget,
    peekSessionTarget: (sessionId: string) =>
      sessionAffinityEnabled ? sessionRouter.peek(sessionId) : null,
    inspectSessionPin: (target, model) =>
      target.provider === "anthropic" ? pool.blockState(target.accountId, model) : { kind: "none" },
    hasAlternativeAccount: (excludeAccountId, model) =>
      pool.getAll().some(a => a.id !== excludeAccountId && pool.canServe(a.id, model)),
    compactAskGuard,
    contextTracker,
    // Holding a session only delays a request that was going to be re-routed
    // anyway, so it is on unless switched off. Asking the client to compact
    // induces the failure mode this area exists to prevent, so it is off until
    // explicitly opted into — see ProxyConfig.contextMigration.
    holdOnCooldown: contextMigration.holdOnCooldown !== false,
    askClientToCompact: contextMigration.askClientToCompact === true,
    onCompactionObserved: ({ sessionId, accountId, fromTokens, toTokens }) => {
      logSessionCompaction(sessionId, fromTokens, toTokens);
      stats.addLog({
        ts: Date.now(), accountId, model: "-", type: "route",
        details: `compacted ${sessionId.slice(0, 8)} — ~${Math.round(fromTokens / 1_000)}K → ~${Math.round(toTokens / 1_000)}K`,
        sessionId,
      });
    },
    onMigrationWait: ({ sessionId, accountId, retryAfterSeconds, estimatedRewriteTokens }) => {
      const detail = `hold ${sessionId.slice(0, 8)} on ${accountId} — waiting ${retryAfterSeconds}s beats re-writing ~${Math.round(estimatedRewriteTokens / 1_000)}K tokens`;
      logError(accountId, 429, detail);
      stats.addLog({
        ts: Date.now(), accountId, model: "-", type: "route", statusCode: 429,
        details: detail, sessionId,
      });
    },
    onCompactAsk: ({ sessionId, accountId, estimatedPromptTokens, limitTokens }) => {
      const detail = `asked ${sessionId.slice(0, 8)} to compact before leaving ${accountId} (~${Math.round(estimatedPromptTokens / 1_000)}K > ${Math.round(limitTokens / 1_000)}K)`;
      logError(accountId, 400, detail);
      stats.addLog({
        ts: Date.now(), accountId, model: "-", type: "route", statusCode: 400,
        details: detail, sessionId,
      });
    },
    onOpenAISessionUnservable: (sessionId: string, model?: string) => {
      if (!sessionAffinityEnabled) return null;
      // Anthropic candidates only: resolving against the full set would just
      // re-pick the account that has already refused this session. repinOnto is
      // idempotent, so concurrent refusals converge on one account.
      const anthropicOnly: SessionTarget[] = pool.getAll().map(a => ({
        provider: "anthropic" as const, accountId: a.id,
      }));
      const replacement = sessionRouter.repinOnto(
        sessionId, anthropicOnly, t => sessionTargetUsable(t, model), sessionTargetUtil,
        t => sessionTargetRetainable(t, model),
      );
      if (replacement) {
        usageHistory.recordPlacement("repin");
        logSessionRepin(sessionId, replacement.accountId);
        // Also surface it in RECENT ACTIVITY: a re-pin costs a full cache
        // rewrite, and account churn is unreadable if only the console shows it.
        stats.addLog({
          ts: Date.now(), accountId: replacement.accountId, model: "-", type: "route",
          details: `repin ${sessionId.slice(0, 8)} — OpenAI refused the session`,
          sessionId,
        });
      }
      // Persist immediately rather than waiting out the debounce: a kill inside
      // that window would restore the OpenAI pin this call just abandoned.
      flushSessionAssignments();
      // Note the layering: the pin is already dropped above, so a null return
      // means "no Anthropic account was usable either", not "keep the OpenAI
      // pin". The next request places this session fresh.
      return replacement;
    },
    onSessionRoute: ({ sessionId, openAIAccountId, upstreamModel, usage, failedAfterStart, clientClosed, ...activity }) => {
      logOpenAIRoute(openAIAccountId, upstreamModel, `pin=${sessionId.slice(0, 8)}`);
      recordOpenAIUsage(usage, upstreamModel);
      // Usage is still recorded — those tokens were spent — but a response that
      // died mid-generation is logged as an error, or the dashboard reports a
      // truncated answer as a clean route.
      if (failedAfterStart) stats.totalErrors++;
      stats.addLog({
        ts: Date.now(), accountId: openAIAccountId, model: upstreamModel,
        type: failedAfterStart ? "error" : "route",
        details: failedAfterStart
          ? `session ${sessionId.slice(0, 8)} — ${openAIAccountId} failed mid-response`
          : clientClosed ? `session ${sessionId.slice(0, 8)} → ${openAIAccountId} — client disconnected`
          : `session ${sessionId.slice(0, 8)} → ${openAIAccountId}`,
        inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens, sessionId,
        cacheReadTokens: usage?.cache_read_input_tokens,
        ...(clientClosed ? { clientClosed: true } : {}),
        ...activity,
      });
    },
    onExplicitRoute: ({ openAIAccountId, upstreamModel, usage, failedAfterStart, clientClosed, ...activity }) => {
      logOpenAIRoute(openAIAccountId, upstreamModel);
      recordOpenAIUsage(usage, upstreamModel);
      if (failedAfterStart) stats.totalErrors++;
      stats.addLog({
        ts: Date.now(), accountId: openAIAccountId, model: upstreamModel,
        type: failedAfterStart ? "error" : "route",
        details: failedAfterStart
          ? `explicit openai/* → ${openAIAccountId} — upstream failed mid-response`
          : clientClosed ? `explicit openai/* → ${openAIAccountId} — client disconnected`
          : `explicit openai/* → ${openAIAccountId}`,
        inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
        cacheReadTokens: usage?.cache_read_input_tokens,
        // A hang-up is neither an error nor a completion in the last-hour figures.
        ...(clientClosed ? { clientClosed: true } : {}),
        ...activity,
      });
    },
    ...(opengatewayConfig ? {
      opengatewayFallback: {
        config: opengatewayConfig,
        poolWaitSeconds: (model?: string) => pool.secondsUntilAvailable(model),
        apiKey: () => readOllamaApiKey(opengatewayConfig),
        timeoutMs: proxyRequestTimeoutMs,
        // The same planned lane Ollama gets. OpenGateway is the last provider in
        // the chain, so a spill Ollama could not take (credit spent, or its own
        // 429) must land here rather than back on the pool the planner was
        // trying to spare.
        plannedSpill: (model, sessionId, body, priority, safeguards) =>
          spillPlanner.shouldSpill(model, sessionId, body, priority, safeguards),
      },
    } : {}),
    ...(openrouterConfig ? {
      openrouterFallback: {
        config: openrouterConfig,
        providers: openrouterConfig.providers,
        allowFallbacks: openrouterConfig.allowFallbacks,
        providerFor: (sessionId?: string) => pinnedProviderFor(sessionId, openRouterPins),
        onServed: (sessionId?: string, provider?: string) => {
          rememberPinnedProvider(sessionId, provider, openRouterPins);
          prunePins(openRouterPins);
          if (provider) openrouterStatus.lastProvider = provider;
        },
        poolWaitSeconds: (model?: string) => pool.secondsUntilAvailable(model),
        apiKey: () => readOllamaApiKey(openrouterConfig),
        // Spent credit closes the lane through the policy's own budget gate, so
        // the skip shows in health as reserve-exhausted and the chain moves on.
        budget: () => openrouterCreditsSpent()
          ? { allow: false, reason: "reserve-exhausted" as const, budgetUsd: null, spentUsd: 0, remainingUsd: 0, day: "" }
          : null,
        timeoutMs: proxyRequestTimeoutMs,
        plannedSpill: (model, sessionId, body, priority, safeguards) =>
          spillPlanner.shouldSpill(model, sessionId, body, priority, safeguards),
      },
    } : {}),
    onOpenRouterSkip: (reason) => {
      openrouterStatus.lastSkipReason = reason;
      openrouterStatus.lastSkipAt = Date.now();
    },
    onOpenRouterFallback: ({ upstreamModel, poolWaitSeconds, spill: _spill, spillCause, usage, failedAfterStart, clientClosed, provider, ...activity }) => {
      if (usage) spillPlanner.observe(activity.sessionId ?? "", undefined, costWeighted({
        input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens ?? 0,
      }), "fallback");
      const why = whyFallback(spillCause, poolWaitSeconds);
      openrouterStatus.serving = true;
      openrouterStatus.requests++;
      openrouterStatus.lastServedAt = Date.now();
      console.log(chalk.cyan(`⇄ OPENROUTER → ${upstreamModel}`) + chalk.gray(` via ${provider ?? "?"} (${why})`));
      if (usage) {
        stats.totalInputTokens += usage.input_tokens;
        stats.totalOutputTokens += usage.output_tokens;
        stats.totalCacheReadTokens += usage.cache_read_input_tokens ?? 0;
        const sample = openGatewaySample(usage, upstreamModel, Date.now());
        if (sample) usageHistory.record(sample);
      }
      if (failedAfterStart) {
        stats.totalErrors++;
        openrouterStatus.errors++;
      }
      const msg = `${why} — answered by OpenRouter (${upstreamModel} via ${provider ?? "?"})`;
      stats.addLog({
        ts: Date.now(), accountId: "openrouter", model: upstreamModel,
        type: failedAfterStart ? "error" : "route",
        details: failedAfterStart ? `${msg} — upstream failed mid-response`
          : clientClosed ? `${msg} — client disconnected` : msg,
        inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
        cacheReadTokens: usage?.cache_read_input_tokens,
        ...(clientClosed ? { clientClosed: true } : {}),
        ...activity,
      });
    },
    onOpenGatewaySkip: (reason) => {
      opengatewayStatus.lastSkipReason = reason;
      opengatewayStatus.lastSkipAt = Date.now();
    },
    onOpenGatewayFallback: ({ upstreamModel, poolWaitSeconds, spill: _spill, spillCause, usage, failedAfterStart, clientClosed, ...activity }) => {
      if (usage) spillPlanner.observe(activity.sessionId ?? "", undefined, costWeighted({
        input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens ?? 0,
      }), "fallback");
      const why = whyFallback(spillCause, poolWaitSeconds);
      opengatewayStatus.serving = true;
      opengatewayStatus.requests++;
      opengatewayStatus.lastServedAt = Date.now();
      console.log(chalk.magenta(`⇄ OPENGATEWAY → ${upstreamModel}`) + chalk.gray(` (${why})`));
      if (usage) {
        stats.totalInputTokens += usage.input_tokens;
        stats.totalOutputTokens += usage.output_tokens;
        stats.totalCacheReadTokens += usage.cache_read_input_tokens ?? 0;
        const sample = openGatewaySample(usage, upstreamModel, Date.now());
        if (sample) usageHistory.record(sample);
      }
      if (failedAfterStart) {
        stats.totalErrors++;
        opengatewayStatus.errors++;
      }
      const msg = `${why} — answered by OpenGateway (${upstreamModel})`;
      stats.addLog({
        ts: Date.now(), accountId: "opengateway", model: upstreamModel,
        type: failedAfterStart ? "error" : "route",
        details: failedAfterStart ? `${msg} — upstream failed mid-response`
          : clientClosed ? `${msg} — client disconnected` : msg,
        inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
        cacheReadTokens: usage?.cache_read_input_tokens,
        ...(clientClosed ? { clientClosed: true } : {}),
        ...activity,
      });
    },
    ...(ollamaConfig ? {
      ollamaFallback: {
        config: ollamaConfig,
        poolWaitSeconds: (model?: string) => pool.secondsUntilAvailable(model),
        apiKey: () => readOllamaApiKey(ollamaConfig),
        timeoutMs: proxyRequestTimeoutMs,
        matchedTiers: () => tierDiscovery?.ollama() ?? {},
        ...(ollamaBudget ? { budget: budgetSnapshot } : {}),
        // The spill in force: as configured, widened by the governor from stage 3.
        spill: () => governedSpill(ollamaConfig.spill, governor.applied, governor.config),
        // Tight = no usable account still has 5-hour room below the spill line.
        poolTight: (model?: string) => {
          const spill = governedSpill(ollamaConfig.spill, governor.applied, governor.config);
          return spill !== null && !pool.getAll().some(a =>
            a.enabled && a.healthy && pool.canServe(a.id, model) && a.rateLimits.fiveHourUtil < spill.poolUtil);
        },
        // The spill planner's lane for this request's session.
        plannedSpill: (model, sessionId, body, priority, safeguards) =>
          spillPlanner.shouldSpill(model, sessionId, body, priority, safeguards),
      },
    } : {}),
    onOllamaSkip: (reason) => {
      ollamaStatus.lastSkipReason = reason;
      ollamaStatus.lastSkipAt = Date.now();
    },
    onOllamaFallback: ({ upstreamModel, poolWaitSeconds, spill, spillCause, usage, failedAfterStart, clientClosed, ...activity }) => {
      if (usage) spillPlanner.observe(activity.sessionId ?? "", undefined, costWeighted({
        input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens ?? 0,
      }), "fallback");
      if (!ollamaStatus.serving && !spill) {
        logOllamaTransition("ollama", `every account blocked for ${poolWaitSeconds}s`);
        ollamaStatus.serving = true;
      }
      ollamaStatus.requests++;
      if (spill) ollamaStatus.spilled++;
      ollamaStatus.lastServedAt = Date.now();
      // A completed response is where the provider will have spent its credit:
      // fold the balance drop since the last reading into today's budget.
      ollamaBudget?.observe(latestBalance());
      const why = whyFallback(spillCause, poolWaitSeconds);
      logOllamaFallback(upstreamModel, why,
        failedAfterStart ? "— failed mid-response" : clientClosed ? "— client disconnected" : undefined);
      // Its own provider in the history, and never an Anthropic account's
      // counters: these tokens were not spent on any Claude subscription.
      if (usage) {
        stats.totalInputTokens += usage.input_tokens;
        stats.totalOutputTokens += usage.output_tokens;
        stats.totalCacheReadTokens += usage.cache_read_input_tokens ?? 0;
        const sample = ollamaSample(usage, upstreamModel, Date.now());
        if (sample) usageHistory.record(sample);
      }
      if (failedAfterStart) {
        stats.totalErrors++;
        ollamaStatus.errors++;
      }
      const msg = `${why} — answered by Ollama (${upstreamModel})`;
      stats.addLog({
        ts: Date.now(), accountId: "ollama", model: upstreamModel,
        type: failedAfterStart ? "error" : "route",
        details: failedAfterStart ? `${msg} — upstream failed mid-response`
          : clientClosed ? `${msg} — client disconnected` : msg,
        inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
        cacheReadTokens: usage?.cache_read_input_tokens,
        ...(clientClosed ? { clientClosed: true } : {}),
        ...activity,
      });
    },
    onFallback: ({ openAIAccountId, upstreamModel, usage, failedAfterStart, clientClosed, ...activity }) => {
      const msg = `all Anthropic accounts exhausted — routing to ${openAIAccountId} (${upstreamModel})`;
      logFallback(openAIAccountId, upstreamModel);
      recordOpenAIUsage(usage, upstreamModel);
      if (failedAfterStart) stats.totalErrors++;
      stats.addLog({
        ts: Date.now(), accountId: openAIAccountId, model: upstreamModel,
        type: failedAfterStart ? "error" : "route",
        details: failedAfterStart ? `${msg} — upstream failed mid-response`
          : clientClosed ? `${msg} — client disconnected` : msg,
        inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
        cacheReadTokens: usage?.cache_read_input_tokens,
        ...(clientClosed ? { clientClosed: true } : {}),
        ...activity,
      });
    },
  });

  // ─── Proxy middleware ──────────────────────────────────────────────────────
  // The event handlers below do all the per-response accounting (rate-limit
  // readings, cooldowns, usage, logs). Two proxies share them: the plain one
  // pipes every response straight through, and the failover one (POST
  // /v1/messages) looks at the status first and may try another account.
  const proxyOn: NonNullable<ProxyOptions<Request, ServerResponse>["on"]> = {
      proxyReq: (proxyReq, req) => {
        const account = (req as Request)._ccAccount;
        if (!account) return;

        // Replace the placeholder/proxy auth token with the real OAuth token.
        // Claude Code sends ANTHROPIC_AUTH_TOKEN as "Authorization: Bearer proxy-managed".
        // We replace it with the real OAuth token for this account.
        proxyReq.setHeader("authorization", `Bearer ${account.tokens.accessToken}`);

        // Remove x-api-key if present — OAuth authentication uses Authorization Bearer,
        // not x-api-key. Having both set can cause conflicts at Anthropic's side.
        proxyReq.removeHeader("x-api-key");

        // Ask upstream for an uncompressed body. Claude Code sends
        // accept-encoding: gzip and Anthropic honours it — which silently
        // disabled ALL token metering below, since the usage parser skips
        // compressed bodies (verified against live traffic, 2026-08-20).
        // This is a localhost proxy; the bandwidth saved by compression is
        // worth less than being able to read what passes through.
        proxyReq.setHeader("accept-encoding", "identity");

        // CRITICAL: api.anthropic.com requires the "oauth-2025-04-20" beta flag to
        // accept OAuth tokens (sk-ant-oat01-*). Without it the request is rejected
        // with "OAuth authentication is currently not supported."
        // APPEND — do NOT replace — so existing betas (tools, computer-use, etc.) are preserved.
        const existingBeta = proxyReq.getHeader("anthropic-beta");
        const betas = existingBeta
          ? String(existingBeta).split(",").map(b => b.trim()).filter(Boolean)
          : [];
        if (!betas.includes("oauth-2025-04-20")) {
          betas.push("oauth-2025-04-20");
          proxyReq.setHeader("anthropic-beta", betas.join(","));
        }

        // All other headers are forwarded automatically by http-proxy-middleware:
        //   anthropic-version         — required by Anthropic API
        //   X-Claude-Code-Session-Id  — session aggregation header sent by Claude Code
        //   content-type              — always application/json
        if ((req as Request)._ccRawBody) {
          proxyReq.setHeader("content-length", Buffer.byteLength((req as Request)._ccRawBody!));
          proxyReq.write((req as Request)._ccRawBody);
        }
      },

      proxyRes: (proxyRes, req) => {
        const account = (req as Request)._ccAccount;
        if (!account) return;

        const status = proxyRes.statusCode ?? 0;
        const durationMs = (req as Request)._startTime
          ? Date.now() - (req as Request)._startTime!
          : undefined;

        // Complete the pending log entry with response info
        const pendingLog = (req as Request)._pendingLog ?? {
          ts: Date.now(),
          accountId: account.id,
          model: "-",
          type: "route" as const,
        };
        pendingLog.statusCode = status;
        if (durationMs !== undefined) pendingLog.durationMs = durationMs;

        // Extract rate-limit headers BEFORE branching on status — the 429
        // branch below needs `rl.claim` (which window Anthropic says is
        // actually limiting: "five_hour" vs "seven_day") to explain WHY the
        // account got rate-limited, not just that it did.
        const rl = extractRateLimits(proxyRes.headers as Record<string, string | string[] | undefined>);
        if (rl) {
          account.rateLimits = rl;
          // `rl` replaces the previous reading whole, so whether this account has a
          // weekly window at all has to be remembered here, not read back from it.
          account.quotaReadings = (account.quotaReadings ?? 0) + 1;
          if (rl.sevenDayReset > 0 || rl.sevenDayUtil > 0) account.sevenDayWindowSeen = true;
          // At most one reading per account per hour; later ones are ignored.
          quotaHistory.sample(account.id, rl);
        }

        // A served request ends a bare-429 streak: the "consecutive" in the
        // escalating cooldown means refused again with nothing served between.
        if (status < 400) resetBare429Streak(account);
        if (status < 400 && typeof (req as Request).headers[PROBE_ACCOUNT_HEADER] === "string" && clearCooldownsAfterProbe(account)) {
          console.log(chalk.green(`  ${account.id}: probe answered — cooldown cleared`));
        }

        // The first Anthropic answer after a stretch on Ollama closes it.
        if (status < 400 && opengatewayStatus.serving) opengatewayStatus.serving = false;
        if (status < 400 && ollamaStatus.serving) {
          ollamaStatus.serving = false;
          logOllamaTransition("anthropic", `${account.id} answered`);
        }

        if (status === 401) {
          // Token invalid or expired mid-request.
          // Forward the 401 to the client (Claude Code will retry on 401).
          // Schedule a background refresh so the next request succeeds.
          stats.totalErrors++;
          account.errorCount++;
          pendingLog.type = "error";
          pendingLog.details = "token invalid";
          logError(account.id, 401, "Token invalid — scheduling background refresh");

          // Upstream rejected the access token, so it is dead whatever expiresAt says:
          // a failed refresh must take the seat out of rotation, not leave it to 401 again.
          const sentAuth = (proxyRes as unknown as { req?: { getHeader?: (n: string) => unknown } }).req?.getHeader?.("authorization");
          const rejected = typeof sentAuth === "string" && sentAuth.startsWith("Bearer ") ? sentAuth.slice(7) : undefined;
          refreshAfterRejection(account, rejected).then(ok => {
            if (ok) saveAccounts(pool.getAll());
          }).catch(console.error);
        } else if (status === 429) {
          // Rate limited — put account on cooldown for Retry-After seconds.
          stats.totalErrors++;
          usageHistory.recordIncident({ ts: Date.now(), rateLimited: 1 });
          const rawRetryAfterHeader = proxyRes.headers["retry-after"];
          const rawRetryAfter = Array.isArray(rawRetryAfterHeader) ? rawRetryAfterHeader[0] : rawRetryAfterHeader;
          const statedRetry = parseRetryAfterSeconds(rawRetryAfter);
          // A 429 that names no window, sends no Retry-After and reports the
          // account as still allowed says nothing about this account's quota,
          // so it gets a short, escalating cooldown instead of a flat minute.
          const bare = isBare429(statedRetry, rl, req._ccAnthropicModel);
          // A bare 429 for a request without Claude Code identity is upstream
          // refusing that client, not this account running out: relay it and
          // leave the account (and its bare-429 streak) alone. Otherwise one
          // such client would walk its refusals through every account.
          const foreign = bare && !hasClaudeCodeIdentity((req as Request).headers);
          if (!foreign) account.errorCount++;
          const retryAfter = foreign ? 0
            : statedRetry ?? (bare ? bare429CooldownSeconds(account) : DEFAULT_429_COOLDOWN_SECONDS);
          const scoped = foreign ? false : recordRateLimitCooldown(account, req._ccAnthropicModel, rl?.claim ?? "", retryAfter);
          log429Diagnostic({
            accountId: account.id,
            bare,
            cooldownSeconds: retryAfter,
            streak: bare ? account.bare429Streak ?? 0 : 0,
            retryAfter: rawRetryAfter,
            limitStatus: rl?.status ?? "none",
            claim: rl?.claim ?? "",
            userAgent: (req as Request).headers["user-agent"],
            sessionId: String((req as Request).headers["x-claude-code-session-id"] ?? "").trim() || undefined,
            model: req._ccAnthropicModel,
          });
          const windowLabel = rl?.claim === "five_hour" ? "5-hour limit"
            : rl?.claim === "seven_day" ? "weekly limit"
            : null;
          const reason = scoped ? `rate limited (model: ${req._ccAnthropicModel})`
            : windowLabel ? `rate limited (${windowLabel})` : "rate limited";
          // The cooldown above is now part of the pool, so the wait computed here
          // already routes around this account. See upstream-429-relay.ts.
          let relayNote = "";
          if (upstream429Relay === "retryable" && isRetryableQuota429(proxyRes.headers, rl, statedRetry)) {
            const model = req._ccAnthropicModel;
            const estimated = estimatePromptTokens((req as Request)._ccRawBody);
            // The same fallbacks, in the same order, the retry would meet in
            // messages-cross-route: Codex first (when configured), then Ollama.
            // A safeguards request has none — the retry must reach an Anthropic
            // account, so its Retry-After names the pool's own wait
            // (proxy/safeguards.ts).
            const fallbackServes = () =>
              req._ccSafeguards !== true
              && ((initialConfig.crossProviderFallback === true
                && Boolean(modelRouting.openAIDefaultModel)
                && openAIAccounts.some(a => canServeOpenAI(a, codexBudget ?? undefined))
                && codexCanHold(estimated))
              || decideOllamaFallback({
                config: ollamaConfig,
                claudeModel: model,
                anthropicAvailable: () => pool.hasAvailableAccount(model),
                poolWaitSeconds: () => pool.secondsUntilAvailable(model),
                estimatedPromptTokens: estimated,
                apiKey: () => (ollamaConfig ? readOllamaApiKey(ollamaConfig) : undefined),
              }).use);
            const clientWait = clientRetryAfterSeconds(
              pool.secondsUntilAvailable(model),
              fallbackServes,
              retryAfter,
              pool.getAll().some(a => a.healthy),
            );
            const removed = makeUpstream429Retryable(proxyRes.headers, clientWait);
            // Only call it a plan limit when upstream named one; the unified
            // headers ride on every response, including bare 429s.
            const planLimit = removed > 0 && (rl?.status === "rate_limited" || /^(five_hour|seven_day)/.test(rl?.claim ?? ""));
            relayNote = ` — client retries in ${clientWait}s${planLimit ? " (plan-limit headers withheld)" : ""}`;
          }
          const outcome = foreign
            ? "relayed, account not cooled (request lacks Claude Code identity)"
            : `cooldown ${retryAfter}s`;
          pendingLog.type = "error";
          // Diagnostic: the upstream quota view this 429 was judged on, so a
          // refused seat shows whether a window still reads full and when it resets.
          const upstreamView = rl
            ? ` [upstream status=${rl.status} claim=${rl.claim || "-"} 5h=${rl.fiveHourUtil}@${rl.fiveHourReset} 7d=${rl.sevenDayUtil}@${rl.sevenDayReset}]`
            : " [upstream: no quota headers]";
          pendingLog.details = `${reason} — ${outcome}${relayNote}${upstreamView}`;
          logError(account.id, 429, `${reason} — ${outcome}${relayNote}${upstreamView}`);

        } else if (status === 529) {
          // Anthropic service overloaded — short cooldown on this account.
          stats.totalErrors++;
          usageHistory.recordIncident({ ts: Date.now(), errors: 1 });
          account.errorCount++;
          pendingLog.type = "error";
          pendingLog.details = "service overloaded — cooldown 30s";
          logError(account.id, 529, "Service overloaded — cooldown 30s");

          account.coolingUntil = Math.max(account.coolingUntil ?? 0, Date.now() + 30_000);
        } else if (status >= 400) {
          // Everything else upstream refused. Chief among them is the 400 for a
          // prompt past the model's window: it is forwarded to the client, which
          // reacts by compacting, so the only trace left in the router was a
          // routine "route" line with a 400 next to it. An operator watching a
          // session compact in a loop had nothing here to tell them why, and
          // the answer had to be dug out of the client's own transcript.
          //
          // Counted globally but NOT against the account: the request was
          // refused on its own merits, and marking the account would put an
          // error on the one column an operator reads to decide an account is
          // unhealthy.
          stats.totalErrors++;
          // Only a server-side failure is a supply incident; a 4xx is the
          // request's own fault and says nothing about the pool.
          if (status >= 500) usageHistory.recordIncident({ ts: Date.now(), errors: 1 });
          pendingLog.type = "error";
          pendingLog.details = `upstream refused (${status})`;
          logError(account.id, status, "upstream refused the request");
        }

        const entry = pendingLog as LogEntry;
        stats.addLog(entry);
        // durationMs above stops at the headers; a streamed answer takes far
        // longer than that to finish, and the latency figures need the finish.
        // A response the client abandoned never ends, and keeps no total.
        const startedAt = (req as Request)._startTime;
        if (startedAt) proxyRes.once("end", () => { entry.totalMs = Date.now() - startedAt; });

        // ── Capture token usage from Anthropic response body ─────────────────
        // SSE streams carry usage across two events:
        //   message_start  → input_tokens, cache_read/creation_input_tokens
        //   message_delta   → output_tokens
        // Non-streaming JSON carries all fields in a single usage object.
        // We use incremental line parsing (not buffering) so we can capture
        // both events without holding the full stream in memory.
        const contentType = String(proxyRes.headers["content-type"] ?? "");
        const encoding = String(proxyRes.headers["content-encoding"] ?? "");
        const isCompressed = /gzip|br|deflate/.test(encoding);

        if (!isCompressed && (contentType.includes("text/event-stream") || contentType.includes("application/json"))) {
          const isSSE = contentType.includes("text/event-stream");

          if (isSSE) {
            let lineBuf = "";
            let gotInput = false;
            let gotOutput = false;

            proxyRes.on("data", (chunk: Buffer) => {
              if (gotInput && gotOutput) return;
              lineBuf += chunk.toString("utf8");
              const lines = lineBuf.split("\n");
              lineBuf = lines.pop() ?? ""; // keep incomplete last line

              for (const line of lines) {
                if (!line.startsWith("data: ")) continue;
                try {
                  const evt = JSON.parse(line.slice(6)) as {
                    type?: string;
                    message?: { usage?: Record<string, number> };
                    usage?: Record<string, number>;
                  };
                  if (!gotInput && evt.type === "message_start" && evt.message?.usage) {
                    applyInputUsage(entry, evt.message.usage);
                    gotInput = true;
                  }
                  if (!gotOutput && evt.type === "message_delta" && evt.usage) {
                    applyOutputUsage(entry, evt.usage);
                    gotOutput = true;
                  }
                } catch { /* partial JSON across chunk boundary — next chunk will complete it */ }
              }
            });
          } else {
            // Non-streaming JSON: buffer full body then parse once
            let buf = "";
            proxyRes.on("data", (chunk: Buffer) => { buf += chunk.toString("utf8"); });
            proxyRes.on("end", () => {
              try {
                const body = JSON.parse(buf) as {
                  usage?: Record<string, number>;
                  error?: { message?: string };
                };
                if (body.usage) {
                  applyInputUsage(entry, body.usage);
                  applyOutputUsage(entry, body.usage);
                }
                // Upstream says why it refused; without this the log records
                // only that it did. "prompt is too long: N tokens > M maximum"
                // names both the limit and how far past it the session ran,
                // which is the whole diagnosis for a compaction loop.
                // `entry` is the object stats is holding, so this reaches the
                // dashboard the same way the usage above does.
                const reason = body.error?.message?.trim();
                if (status === 429 && reason) {
                  // Append rather than replace: the cooldown the router chose
                  // is what an operator reads this line for, and the old
                  // replacement dropped it.
                  entry.details = `${entry.details ?? "rate limited"} — upstream said: ${reason.slice(0, 200)}`;
                  logError(account.id, 429, `upstream said: ${reason.slice(0, 200)}`);
                } else if (status >= 400 && reason) {
                  entry.details = `upstream refused (${status}): ${reason.slice(0, 200)}`;
                }
              } catch { /* ignore */ }
            });
          }
        }
      },

      error: (err: Error, _req: IncomingMessage, res: ServerResponse | Socket) => {
        stats.totalErrors++;
        usageHistory.recordIncident({ ts: Date.now(), errors: 1 });
        logError("proxy", 0, err.message);

        // Complete the pending log entry for connection-level errors
        const pendingLog = (_req as Request)._pendingLog;
        if (pendingLog) {
          pendingLog.type = "error";
          pendingLog.statusCode = 0;
          pendingLog.details = err.message;
          if ((_req as Request)._startTime) {
            pendingLog.durationMs = Date.now() - (_req as Request)._startTime!;
          }
          stats.addLog(pendingLog as LogEntry);
        }

        // The failover proxy answers this itself, on another account or with
        // the final refusal.
        if ((_req as Request)._ccFailover?.suppressErrorReply) return;

        // res may be a Socket (WebSocket upgrade) — only respond on HTTP ServerResponse
        if (res instanceof ServerResponse && !res.headersSent) {
          // Match Anthropic's error response format so Claude Code handles it gracefully
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            type: "error",
            error: { type: "proxy_error", message: err.message },
          }));
        }
      },
  };

  // IMPORTANT: the plain proxy keeps selfHandleResponse false (the default):
  // http-proxy pipes the response, SSE included, without our involvement.
  const proxyOptions = {
    target,
    changeOrigin: true,
    // Express strips the /v1 mount prefix from req.url before passing it to middleware.
    // pathRewrite restores it so the proxy forwards /v1/messages, not /messages.
    pathRewrite: (path: string) => `/v1${path}`,
    // Long timeouts — Claude Code requests can be >5min (thinking, agents)
    proxyTimeout: proxyRequestTimeoutMs,
    timeout: proxyRequestTimeoutMs,
  };
  const proxy = createProxyMiddleware<Request, ServerResponse>({ ...proxyOptions, on: proxyOn });

  // ─── In-router failover (POST /v1/messages) ───────────────────────────────
  // 429, 529, 500/502/503/504 and connection errors before any response byte
  // are retried on the next eligible account with the identical raw body, once
  // per account; then the Ollama fallback; then the last refusal is relayed.
  // The decision is taken at the response headers, before anything reaches the
  // client, so nothing is retried after the first byte. Every other response
  // is piped through exactly as the plain proxy would (relayResponse).
  const failoverEnabled = getFailoverEnabled();
  const failoverCounters = new FailoverCounters(failoverEnabled);
  /** Count how a request that entered failover ended, once. */
  const endFailover = (req: Request, outcome: FailoverOutcome): void => {
    const st = req._ccFailover;
    if (!st?.entered || st.ended) return;
    st.ended = true;
    failoverCounters.ended(outcome);
  };
  // Stall and break guards for POST /v1/messages (stream-guard.ts).
  const streamGuard = resolveStreamGuard(readConfig().streamGuard);
  const streamGuardCounters = new StreamGuardCounters();
  const failoverProxy = createProxyMiddleware<Request, ServerResponse>({
    ...proxyOptions,
    selfHandleResponse: true,
    on: {
      proxyReq: (proxyReq, req, res, options) => {
        proxyOn.proxyReq!(proxyReq, req, res, options);
        // An upstream that sends no headers in time is stuck, and nothing has
        // reached the client yet, so the next seat can answer it. A stream's
        // headers come at once; a non-stream request's come with its whole
        // answer, so it gets time to generate max_tokens (headersDeadlineMs).
        armFirstByteTimer(proxyReq, headersDeadlineMs(streamGuard, (req as Request).body));
      },
      proxyRes: (proxyRes, req, res) => {
        proxyOn.proxyRes!(proxyRes, req, res);
        void onFailoverResponse(proxyRes, req, res).catch(err => {
          logError("proxy", 0, `failover: ${(err as Error).message}`);
          if (!res.headersSent && !res.destroyed) {
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ type: "error", error: { type: "proxy_error", message: "failover failed" } }));
          }
        });
      },
      error: (err, req, res) => {
        const r = req as Request;
        const canRetry = r._ccFailover !== undefined && res instanceof ServerResponse && !res.headersSent;
        if (canRetry) r._ccFailover!.suppressErrorReply = true;
        proxyOn.error!(err, req, res, undefined as never);
        if (!canRetry) return;
        r._ccFailover!.suppressErrorReply = false;
        const body = Buffer.from(JSON.stringify({ type: "error", error: { type: "proxy_error", message: err.message } }));
        const timedOut = isFirstByteTimeout(err);
        if (timedOut) {
          streamGuardCounters.firstByteTimeouts++;
          // Already off this seat for this request; keep new ones off it briefly too.
          if (r._ccAccount) recordRateLimitCooldown(r._ccAccount, undefined, "", STALL_COOLDOWN_SECONDS);
        }
        void failoverNext(r, res as ServerResponse, {
          status: timedOut ? 504 : 502, headers: { "content-type": "application/json", "content-length": String(body.length) }, body,
          reason: timedOut ? err.message : `connection error (${err.message.slice(0, 80)})`, kind: timedOut ? "timeout" : "connection",
        });
      },
    },
  });

  /** Which status codes, for which requests, go to the next account. */
  const shouldFailover = (proxyRes: IncomingMessage, req: Request): boolean => {
    const status = proxyRes.statusCode ?? 0;
    if (!isFailoverStatus(status)) return false;
    if (status !== 429) return true;
    // A bare 429 for a client without Claude Code identity is upstream refusing
    // that client: another account would refuse it too.
    const raw = proxyRes.headers["retry-after"];
    const stated = parseRetryAfterSeconds(Array.isArray(raw) ? raw[0] : raw);
    const rl = extractRateLimits(proxyRes.headers as Record<string, string | string[] | undefined>);
    return !(isBare429(stated, rl, req._ccAnthropicModel) && !hasClaudeCodeIdentity(req.headers));
  };

  /**
   * After failover, the session follows the seat that answered: its old pin
   * was unusable and would be re-placed on the next request, possibly onto a
   * third seat, paying a second cache rewrite. Only when the seat it was on
   * (st.origin, the first seat, not the last hop: a later refusal comes from
   * a seat the session was never pinned to) cannot keep it, that is a 429/529
   * cooldown or the seat is otherwise unretainable. A transient 5xx or a
   * connection error leaves that seat usable, and its cache is still there.
   * An auth refusal from the origin (a 401, or its token could not be
   * refreshed) is followed too: canRetain still says yes while the refresh is
   * being retried, and a session left there would fail over again on every
   * request until the token is back.
   * Done once, here, when a seat has answered: not per hop, which pinned the
   * session to seats that then refused too. Not when another request of the
   * same session has already moved the pin off the origin meanwhile (it found
   * the origin cooling and re-placed it): a second re-pin would be a second
   * rewrite.
   */
  const followAnsweringSeat = (req: Request): void => {
    const st = req._ccFailover;
    const answered = req._ccAccount;
    if (!st?.entered || !answered || answered.id === st.origin || !sessionAffinityEnabled) return;
    const sid = String(req.headers["x-claude-code-session-id"] ?? "").trim();
    if (!sid) return;
    const authRefusal = st.originKind === "401" || st.originKind === "token-refresh";
    if (!authRefusal && pool.canRetain(st.origin, req._ccAnthropicModel)) return;
    const current = sessionRouter.peek(sid);
    if (current && !(current.provider === "anthropic" && current.accountId === st.origin)) return;
    sessionRouter.pinTo(sid, { provider: "anthropic", accountId: answered.id });
    usageHistory.recordPlacement("unservable");
  };

  async function onFailoverResponse(proxyRes: IncomingMessage, req: Request, res: ServerResponse): Promise<void> {
    if (res.headersSent || res.destroyed || !req._ccFailover || !shouldFailover(proxyRes, req)) {
      if (res.destroyed) endFailover(req, "clientGone");
      else {
        const recovered = (proxyRes.statusCode ?? 0) < 400;
        if (recovered) followAnsweringSeat(req);
        endFailover(req, recovered ? "recovered" : "refused");
      }
      if (res.headersSent || res.destroyed) { relayResponse(proxyRes, res); return; }
      const seat = req._ccAccount?.id ?? "?";
      guardedRelay(proxyRes, res, {
        idleMs: streamGuard.idleMs,
        onEnd: outcome => {
          if (outcome === "complete" || outcome === "clientGone") return;
          streamGuardCounters.record(outcome);
          continuity.record(`stream-${outcome}`);
          stats.totalErrors++;
          usageHistory.recordIncident({ ts: Date.now(), errors: 1 });
          const what = outcome === "stalled" ? `went silent for ${Math.round(streamGuard.idleMs / 1000)}s`
            : outcome === "broken" ? "broke mid-response" : "ended without message_stop";
          logError(seat, 0, `upstream stream ${what}; ended with overloaded_error so the client retries`);
          // The client's retry carries the same session: without a pause it
          // would be pinned straight back onto the seat that just stalled.
          if (req._ccAccount) recordRateLimitCooldown(req._ccAccount, undefined, "", STALL_COOLDOWN_SECONDS);
        },
      });
      return;
    }
    const status = proxyRes.statusCode ?? 0;
    const body = await readCapped(proxyRes);
    await failoverNext(req, res, { status, headers: { ...proxyRes.headers }, body, reason: `HTTP ${status}`, kind: reasonOfStatus(status) });
  }

  /** The next account to try: usable for this model, not tried yet, coolest first. */
  const nextFailoverAccount = (tried: ReadonlySet<string>, model: string | undefined): Account | null => {
    const pick = seats.failoverPick(tried, model);
    if (!pick) return null;
    pick.requestCount++;
    pick.lastUsed = Date.now();
    return pick;
  };

  async function failoverNext(req: Request, res: ServerResponse, refusal: StoredRefusal): Promise<void> {
    const st = req._ccFailover!;
    st.last = refusal;
    if (!st.entered) { st.entered = true; st.originKind = refusal.kind; failoverCounters.entered(); }
    failoverCounters.refused(refusal.kind);
    const from = req._ccAccount?.id ?? "?";
    const refusedLog = req._pendingLog;
    if (st.throttleHeld) throttleGate.release(st.throttleHeld);
    st.throttleHeld = undefined;
    if (res.destroyed) { endFailover(req, "clientGone"); return; }
    for (;;) {
      const next = nextFailoverAccount(st.tried, req._ccAnthropicModel);
      if (!next) break;
      st.tried.add(next.id);
      st.retries++;
      failoverCounters.retried();
      // The client will not see this refusal: keep it out of the 429 burst count.
      if (refusedLog) refusedLog.failedOver = true;
      const msg = `failover: ${from} answered ${refusal.reason}; retrying on ${next.id} (attempt ${st.tried.size})`;
      console.log(chalk.yellow(`  ${msg}`));
      stats.addLog({ ts: Date.now(), accountId: next.id, model: req._ccAnthropicModel ?? "-", type: "route", details: msg });
      req.url = st.url;
      if (!(await prepareAttempt(req, res, next, true))) continue;
      // If this seat answers, the session may follow it: followAnsweringSeat.
      void failoverProxy(req, res, st.next);
      return;
    }
    // Every eligible account has refused: the Ollama fallback, then the refusal.
    if (req._ccOllamaFailover && await req._ccOllamaFailover()) {
      endFailover(req, res.headersSent ? "ollama" : "clientGone");
      return;
    }
    if (res.headersSent || res.destroyed) { endFailover(req, "clientGone"); return; }
    endFailover(req, "exhausted");
    if (st.retries > 0) {
      const msg = `failover: no account left after ${st.tried.size} tried; relaying the last refusal (${refusal.reason})`;
      console.log(chalk.yellow(`  ${msg}`));
      stats.addLog({ ts: Date.now(), accountId: from, model: req._ccAnthropicModel ?? "-", type: "error", statusCode: refusal.status, details: msg });
    }
    res.writeHead(refusal.status, refusal.headers);
    res.end(refusal.body);
  }

  // ─── /v1/* — select account, refresh if needed, then proxy ───────────────
  // CRITICAL: Do NOT use express.json() here — it consumes the body stream
  // and breaks SSE streaming passthrough.
  app.use("/v1", async (req, res, next) => {
    let account: Account;
    try {
      // Reuse the pin resolved by the cross-provider route (same request), so
      // the cursor advances once. Falls back to round-robin when the request
      // carried no session header or the pinned account went unusable.
      // Probe: a request naming one seat is sent to that seat and nowhere
      // else, so its quota headers refresh without spending another seat.
      const probeId = req.headers[PROBE_ACCOUNT_HEADER];
      const probeAccount = typeof probeId === "string" ? pool.getById(probeId) : undefined;
      if (typeof probeId === "string" && !probeAccount) {
        res.status(404).json({ type: "error", error: { type: "not_found_error", message: `no Anthropic account ${probeId}` } });
        return;
      }
      const pinnedAccount = probeAccount ?? pinnedAnthropicAccount(pool, req._ccSessionTarget, req._ccAnthropicModel);
      if (pinnedAccount) {
        pinnedAccount.requestCount++;
        pinnedAccount.lastUsed = Date.now();
      }
      // No pin: the balance ranking when it is on, else the pool's round-robin.
      // A pinned request is counted as load by `resolve`; a ranked one by
      // `rank`; `markSelected` is what getNext does on its pick, done here for
      // a ranked one.
      const ranked = pinnedAccount ? null : seats.pickForRequest(req._ccAnthropicModel);
      if (ranked) { ranked.requestCount++; ranked.lastUsed = Date.now(); }
      account = pinnedAccount ?? ranked ?? pool.getNext(req._ccAnthropicModel);
    } catch (err) {
      if (err instanceof EmptyPoolError) {
        stats.totalErrors++;
        logError("proxy", 503, err.message);
        res.status(503).json({
          type: "error",
          error: { type: "no_accounts", message: err.message },
        });
        return;
      }
      if (err instanceof NoAvailableAccountError) {
        stats.totalErrors++;
        logError("pool", 429, err.message);
        // The worst thing a client can be told, and until now the one rejection
        // the activity list never showed.
        stats.addLog({
          ts: Date.now(), accountId: "pool", model: "-", type: "error", statusCode: 429,
          details: `no account available — retry in ${err.retryAfterSeconds}s`,
        });
        res.setHeader("Retry-After", String(err.retryAfterSeconds));
        // Tell Claude Code this is a retryable wait, not a plan limit. The router
        // must never put anthropic-ratelimit-unified-* headers on this response:
        // those make the client stop and show "limit reached" instead of retrying.
        res.setHeader("x-should-retry", "true");
        res.status(429).json({
          type: "error",
          error: {
            type: "rate_limit_error",
            message: "No configured account is currently available",
          },
        });
        return;
      }
      throw err;
    }

    // Stage 4: a low-priority request waits a moment first. Never an opus-tier
    // one, and never a refusal: it is sent after the wait like any other.
    const governorDelay = governor.delayFor(req.body, req._ccAnthropicModel, req.headers[PRIORITY_HEADER]);
    if (governorDelay > 0) {
      governor.noteDelayed();
      await new Promise(r => setTimeout(r, governorDelay));
    }

    // POST /v1/messages goes through the failover proxy, which may try the
    // other accounts before answering. Everything else is piped as before.
    const failover = failoverEnabled && req.method === "POST" && req.path === "/messages";
    if (failover) {
      req._ccFailover = { tried: new Set([account.id]), url: req.url, next, retries: 0, origin: account.id };
    }
    res.once("close", () => {
      const held = req._ccFailover ? req._ccFailover.throttleHeld : req._ccAccount?.id;
      if (held) throttleGate.release(held);
    });
    if (!(await prepareAttempt(req, res, account, false))) {
      // Its token could not be refreshed: under failover the next account
      // gets the request, otherwise the client gets the 401.
      if (!failover) return;
      const body = Buffer.from(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "Anthropic subscription token refresh failed" } }));
      await failoverNext(req, res, { status: 401, headers: { "content-type": "application/json", "content-length": String(body.length) }, body, reason: "token refresh failed", kind: "token-refresh" });
      return;
    }
    if (failover) void failoverProxy(req, res, next);
    else void proxy(req, res, next);
  });

  /**
   * Everything between picking an account and sending: token refresh, the
   * admission throttle, the pending log entry. False when the token could not
   * be refreshed (the plain path has then answered 401). Run again for each
   * failover attempt, with `retry` set.
   */
  async function prepareAttempt(req: Request, res: ServerResponse, account: Account, retry: boolean): Promise<boolean> {
    // Synchronous refresh if token expires within the buffer window
    if (needsRefresh(account)) {
      const ok = await refreshAccountToken(account);
      if (ok) saveAccounts(pool.getAll());
      // A refresh that fails inside the last ten minutes does not make the access token
      // unusable: it still works until expiresAt, so send with it. Refusing here would
      // 401 every request to a seat the pool still believes is healthy.
      if (!ok && account.tokens.expiresAt <= Date.now()) {
        stats.totalErrors++;
        logError(account.id, 401, "Token refresh failed");
        if (!req._ccFailover) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            type: "error",
            error: {
              type: "authentication_error",
              message: "Anthropic subscription token refresh failed",
            },
          }));
        }
        return false;
      }
    }

    // Admission throttle: pace this send and hold it below the account's
    // concurrency limit when its quota is running hot. `admit` never rejects —
    // on expiry it fails open, so the client always has a working account.
    // Both calls are no-ops while the throttle is disabled (the default).
    // Short one-shot requests (a plugin's prompt classifier, say) skip the wait
    // but still count as in flight: queued behind the session's own long
    // streams, their answer would arrive after it stopped mattering.
    // Stage 2: an account ahead of pace looks hotter to the throttle, so its
    // sends are paced earlier. A no-op while the throttle is off.
    const pace = paceInForce() ?? DEFAULT_WEEKLY_PACE;
    const ahead = Math.max(
      weeklyPace(account.rateLimits.sevenDayUtil, account.rateLimits.sevenDayReset, Date.now(), pace.slack).ahead,
      weeklyPace(account.rateLimits.fiveHourUtil, account.rateLimits.fiveHourReset, Date.now(), pace.fiveHourSlack, FIVE_HOUR_SEC).ahead,
    );
    const util = governedThrottleUtil(accountUtil(account), ahead, governor.applied, governor.config);
    const admitted = await throttleGate.admit(account.id, util, { short: isShortRequest(req.body) });
    if (admitted.waitedMs > 0 || admitted.bypassed || admitted.skipped) {
      logThrottleWait({ accountId: account.id, util, ...admitted });
      // A skip is not a delay: the request went out at once. Counting it as a
      // wait would inflate the wait figure the dashboard reads.
      if (!admitted.skipped) {
        usageHistory.recordIncident(admitted.bypassed
          ? { ts: Date.now(), throttleBypass: 1 }
          : { ts: Date.now(), throttleWaits: 1, throttleWaitMs: admitted.waitedMs });
      }
    }
    throttleGate.acquire(account.id);
    if (req._ccFailover) req._ccFailover.throttleHeld = account.id;
    reportSaturation(account);

    req._ccAccount = account;
    req._startTime = Date.now();
    const sessionId = String(req.headers["x-claude-code-session-id"] ?? "").trim();
    const source = sessionId
      ? "cli" as const
      : req.headers["x-api-key"]
      ? "desktop" as const
      : "api" as const;

    req._pendingLog = {
      ts: Date.now(),
      accountId: account.id,
      model: req._ccAnthropicModel ?? "-",
      type: "route",
      method: req.method,
      path: req.path,
      source,
      ...(sessionId ? { sessionId } : {}),
    };
    // A failover attempt is the same client request, not another one.
    if (!retry) stats.totalRequests++;

    logRoute(
      account.id,
      account.requestCount,
      Math.round((account.tokens.expiresAt - Date.now()) / 60_000),
      req._ccSessionTarget?.provider === "anthropic" && req._ccSessionTarget.accountId === account.id
        ? String(req.headers["x-claude-code-session-id"] ?? "")
        : undefined,
    );
    return true;
  }

  // ─── Catch-all — forward everything else (LiteLLM UI, /v1/models, etc.) ──
  app.use("/", createProxyMiddleware<Request, ServerResponse>({
    target,
    changeOrigin: true,
  }));

  // ─── Graceful shutdown and handoff ────────────────────────────────────────
  /** Saves everything this process holds. A frozen worker writes nothing. */
  const persistAll = () => {
    // This save replaces every Anthropic record on disk with the pool. Anything
    // added to accounts.json while the server ran — by an older CLI, or by hand —
    // is about to be destroyed, so copy it aside first and say where it went.
    // The tokens themselves are unrecoverable once overwritten.
    if (!persistenceFrozen()) {
      try {
        const setAside = setAsideUnloadedAnthropicAccounts(pool.getAll().map(a => a.id));
        if (setAside) {
          console.log(chalk.yellow(
            `  ${setAside.ids.join(", ")} were on disk but not in the pool — copied to ${setAside.file}`,
          ));
        }
      } catch (err) {
        console.log(chalk.red(`  Could not check for unloaded accounts: ${(err as Error).message}`));
      }
    }
    saveAccounts(pool.getAll());
    // Flush now: the debounce timer will not fire after exit, and losing the
    // final assignments is what makes a restart rewrite every prompt cache.
    writeSessionAssignments(sessionRouter.snapshot(), sessionRouter.loadSnapshot());
    flushUsage();
    flushAccountState();
    quotaHistory.touch();
    flushQuota();
    flushContinuity();
  };

  const drainLimitMs = resolveDrainLimitMs(readConfig().drain?.limitSeconds);
  const supervised = typeof process.send === "function" && process.env["CC_ROUTER_SUPERVISED"] === "1";
  let supervisorView: SupervisorView | null = null;
  let draining = false;
  let servedAtFreeze = 0;
  const send = (m: FromWorker) => { try { process.send?.(m); } catch { /* supervisor gone */ } };

  /**
   * Stop taking connections, let in-flight requests finish (up to the drain
   * limit), and exit. `persist` saves state at the end (a stop); a handoff
   * does not, because the worker that took over owns the files now.
   */
  const drainAndExit = async (why: string, persist: boolean) => {
    if (draining) return;
    draining = true;
    ollamaQuota?.stop();
    openrouterCredits?.stop();
    console.log(chalk.yellow(`\n${why} — draining ${inFlight.current} request(s) in flight (limit ${Math.round(drainLimitMs / 1000)}s)`));
    // A handoff also waits for kept-alive connections to close, so clients
    // reconnect to the new worker rather than meet a reset socket. A stop has
    // no successor to send them to: once nothing is in flight, it is done.
    const result = await drainServer({
      server: httpServer, inFlight, limitMs: drainLimitMs,
      ...(persist ? {} : { connections: openConnections }),
    });
    console.log(chalk.yellow(`  drained: ${result.finished} finished, ${result.dropped} ended at the limit, ${Math.round(result.durationMs / 1000)}s`));
    if (persist) {
      console.log(chalk.yellow("  saving tokens and state..."));
      persistAll();
      if (process.env["CC_ROUTER_DAEMON"] === "1" && !supervised) removePid();
      removeEndpoint();
    } else {
      send({ cc: "drained", finished: result.finished, dropped: result.dropped, unsaved: inFlight.served - servedAtFreeze, drainMs: result.durationMs });
    }
    // A moment for the ended responses to reach their sockets.
    setTimeout(() => process.exit(0), 200).unref();
  };

  // A second signal while draining means "now".
  const onStopSignal = (sig: string) => () => {
    if (draining) {
      console.log(chalk.red(`  ${sig} again — exiting without waiting`));
      persistAll();
      process.exit(0);
    }
    void drainAndExit(`${sig} received`, true);
  };
  process.on("SIGTERM", onStopSignal("SIGTERM"));
  process.on("SIGINT", onStopSignal("SIGINT"));

  if (supervised) {
    process.on("message", (m: unknown) => {
      if (!isToWorker(m)) return;
      switch (m.cc) {
        case "freeze":
          // Save first, then freeze: the successor loads exactly this.
          persistAll();
          freezePersistence();
          servedAtFreeze = inFlight.served;
          console.log(chalk.yellow("  handoff: state saved and frozen; a new worker is starting"));
          send({ cc: "frozen", servedAtFreeze });
          break;
        case "thaw":
          thawPersistence();
          console.log(chalk.yellow("  handoff abandoned: this worker keeps serving and saving"));
          break;
        case "drain":
          void drainAndExit("handoff", false);
          break;
        case "shutdown":
          void drainAndExit("stop requested by the supervisor", true);
          break;
        case "supervisor":
          supervisorView = m.view;
          continuity.recordHandoff(m.view.lastHandoff);
          continuity.noteCrashes(m.view.crashes);
          break;
      }
    });
    // The supervisor is gone (killed): finish what is in flight and save.
    process.on("disconnect", () => { void drainAndExit("supervisor disconnected", !persistenceFrozen()); });
  }

  // ─── Start ────────────────────────────────────────────────────────────────
  // HOST env var lets teams bind to 0.0.0.0 for LAN/VPS shared access.
  // Defaults to 127.0.0.1 (localhost-only) for single-user safety.
  const host = process.env["HOST"] ?? "127.0.0.1";
  const httpServer = app.listen(port, host, () => {
    writeEndpoint({ host, port, pid: process.pid });
    // Write PID for daemon/service process management. Under a supervisor the
    // pid file names the supervisor, which outlives every worker.
    if (process.env["CC_ROUTER_DAEMON"] === "1" && !supervised) {
      writePid(process.pid);
    }

    logStartup(port, host, mode, target, {
      anthropic: accounts.length,
      openai: openAIAccounts.length,
    });
  });
  const openConnections = trackConnections(httpServer);
}
