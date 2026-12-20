import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, copyFileSync } from "fs";
import { DEFAULT_WEEKLY_PACE, type WeeklyPaceConfig } from "../proxy/weekly-pace.js";
import { resolveGovernorConfig, type GovernorConfig } from "../proxy/demand-governor.js";
import { resolveSpillPlannerConfig, type SpillPlannerConfig } from "../proxy/spill-planner.js";
import { randomBytes } from "crypto";
import { CONFIG_DIR, ACCOUNTS_PATH, CONFIG_PATH, SESSIONS_PATH } from "./paths.js";
import { persistenceFrozen } from "./persistence-gate.js";
import type { Account, AccountRecord } from "../proxy/types.js";
import { DEFAULT_RATE_LIMITS, ACCOUNT_USER_DEFAULTS, clampPercent } from "../proxy/types.js";
import type { OpenAISubscriptionAccount } from "../providers/openai/token-refresher.js";
import type { ModelRoutingConfig } from "../protocol/model-ref.js";
import type { OllamaDailyBudgetConfig } from "../providers/ollama/daily-budget.js";
import type { CodexFiveHourBudgetConfig } from "../providers/openai/five-hour-budget.js";
import { DEFAULT_THROTTLE } from "../proxy/throttle.js";
import type { ThrottleConfig } from "../proxy/throttle.js";

export const DEFAULT_PROXY_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

export function ensureConfigDir(): void {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true });
  }
}

export function accountsFileExists(path?: string): boolean {
  return existsSync(path ?? ACCOUNTS_PATH);
}

export function readAccountsRaw(): unknown[] {
  return readRawFromPath(ACCOUNTS_PATH);
}

function readRawFromPath(path: string): unknown[] {
  if (!existsSync(path)) return [];
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return [];
  }
}

/** Deserialize Account[] from an explicit file path */
export function readAccountsFromPath(path: string): Account[] {
  return deserialize(readRawFromPath(path) as AccountRecord[]);
}

// Escritura atómica: escribe a .tmp y renombra — evita JSON corrupto si el proceso muere mid-write
/**
 * Session assignments survive a restart here. Without this the router forgets
 * which account each live conversation belongs to, reassigns it, and the whole
 * prompt cache is re-written into the new account — measured at 917K tokens
 * for a single session.
 */
export function readSessionAssignments(): { sessions: unknown[]; load: unknown[] } {
  try {
    const raw = readFileSync(SESSIONS_PATH, "utf-8");
    const parsed = JSON.parse(raw) as { sessions?: unknown[]; load?: unknown[] };
    return {
      sessions: Array.isArray(parsed?.sessions) ? parsed.sessions : [],
      // Absent in files written before the load window was kept.
      load: Array.isArray(parsed?.load) ? parsed.load : [],
    };
  } catch {
    // Missing, unreadable or corrupt: start empty rather than fail to boot.
    return { sessions: [], load: [] };
  }
}

/** `load` is the router's load window (SessionRouter.loadSnapshot), saved
 *  beside the pins so a reload does not read every seat as idle. An older
 *  build ignores the key. */
export function writeSessionAssignments(sessions: unknown[], load: unknown[] = []): void {
  // A worker handing over leaves sessions.json to its successor (persistence-gate.ts).
  if (persistenceFrozen()) return;
  try {
    ensureConfigDir();
    const tmp = SESSIONS_PATH + ".tmp";
    writeFileSync(tmp, JSON.stringify({ version: 1, sessions, load }), "utf-8");
    renameSync(tmp, SESSIONS_PATH);
  } catch {
    // Losing the snapshot costs one round of reassignment, not correctness.
  }
}

export function writeAccountsAtomic(data: unknown[]): void {
  ensureConfigDir();
  writeAccountsAtomicToPath(ACCOUNTS_PATH, data);
}

function writeAccountsAtomicToPath(path: string, data: unknown[]): void {
  // A worker handing over must not overwrite the tokens its successor rotates.
  if (persistenceFrozen()) return;
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  renameSync(tmp, path);
}

export function writeAnthropicAccountsPreservingOtherProviders(data: AccountRecord[]): void {
  ensureConfigDir();
  const existing = readAccountsRaw() as AccountRecord[];
  const nonAnthropic = existing.filter(a =>
    a.provider !== undefined && a.provider !== "anthropic_subscription"
  );
  writeAccountsAtomicToPath(ACCOUNTS_PATH, [...data, ...nonAnthropic]);
}

/**
 * Copy off the Anthropic records on disk that the running pool does not hold.
 *
 * The server's saves replace every Anthropic record with its in-memory pool, so
 * a record that reached disk by another route (a hand edit, an older CLI) is
 * destroyed by the next save with no trace. Calling this just before such a
 * save makes that loss recoverable: the records go to a sibling file, 0600 like
 * accounts.json itself. Returns where they went, or null if there was nothing
 * to keep.
 */
export function setAsideUnloadedAnthropicAccounts(
  loadedIds: readonly string[],
  path: string = ACCOUNTS_PATH,
): { file: string; ids: string[] } | null {
  const raw = readRawFromPath(path);
  if (!Array.isArray(raw)) return null;
  const loaded = new Set(loadedIds);
  const orphans = (raw as AccountRecord[]).filter(a =>
    (a.provider === undefined || a.provider === "anthropic_subscription") && !loaded.has(a.id),
  );
  if (orphans.length === 0) return null;

  const file = `${path}.unloaded-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  writeFileSync(file, JSON.stringify(orphans, null, 2), { encoding: "utf-8", mode: 0o600 });
  return { file, ids: orphans.map(a => a.id) };
}

export function upsertAccountRecord(record: AccountRecord): void {
  ensureConfigDir();
  const existing = readAccountsRaw() as AccountRecord[];
  const next = [
    ...existing.filter(a => !(a.id === record.id && a.provider === record.provider)),
    record,
  ];
  writeAccountsAtomicToPath(ACCOUNTS_PATH, next);
}

export function removeAccountRecordById(id: string): AccountRecord | null {
  ensureConfigDir();
  const existing = readAccountsRaw() as AccountRecord[];
  const removed = existing.find(a => a.id === id) ?? null;
  if (!removed) return null;

  writeAccountsAtomicToPath(ACCOUNTS_PATH, existing.filter(a => a.id !== id));
  return removed;
}

export type AccountProvider = "anthropic_subscription" | "openai_subscription";

function normalizeAccountProvider(record: AccountRecord): AccountProvider {
  return record.provider === "openai_subscription"
    ? "openai_subscription"
    : "anthropic_subscription";
}

export function migrateLegacyAccountProviders(path = ACCOUNTS_PATH): boolean {
  const records = readRawFromPath(path) as AccountRecord[];
  let changed = false;
  const migrated = records.map(record => {
    if (record.provider !== undefined) return record;
    changed = true;
    return { ...record, provider: "anthropic_subscription" as const };
  });
  if (changed) writeAccountsAtomicToPath(path, migrated);
  return changed;
}

export function setProviderAccountsEnabled(
  provider: AccountProvider,
  enabled: boolean,
  path = ACCOUNTS_PATH,
): number {
  const records = readRawFromPath(path) as AccountRecord[];
  let changed = 0;
  const next = records.map(record => {
    if (normalizeAccountProvider(record) !== provider) return record;
    changed++;
    return { ...record, provider: normalizeAccountProvider(record), enabled };
  });
  if (changed > 0) writeAccountsAtomicToPath(path, next);
  return changed;
}

/** Deserialize flat AccountRecord[] from the default path into runtime Account[] */
export function loadAccounts(): Account[] {
  return deserialize(readAccountsRaw() as AccountRecord[]);
}

/** Load OpenAI ChatGPT/Codex subscription accounts without mixing them into the Anthropic pool. */
export function loadOpenAIAccounts(path?: string): OpenAISubscriptionAccount[] {
  const records = readRawFromPath(path ?? ACCOUNTS_PATH) as AccountRecord[];
  return records
    .filter(a => a.provider === "openai_subscription")
    .map(a => ({
      id: a.id,
      provider: "openai_subscription" as const,
      accessToken: a.accessToken,
      refreshToken: a.refreshToken,
      expiresAt: a.expiresAt,
      enabled: a.enabled !== false,
    }));
}

export function saveOpenAIAccounts(accounts: OpenAISubscriptionAccount[]): void {
  ensureConfigDir();
  const existing = readAccountsRaw() as AccountRecord[];
  const nonOpenAI = existing.filter(a => a.provider !== "openai_subscription");
  const records: AccountRecord[] = accounts.map(a => ({
    id: a.id,
    provider: "openai_subscription",
    accessToken: a.accessToken,
    refreshToken: a.refreshToken,
    expiresAt: a.expiresAt,
    scopes: ["openid", "profile", "email", "offline_access"],
    enabled: a.enabled,
  }));
  writeAccountsAtomicToPath(ACCOUNTS_PATH, [...nonOpenAI, ...records]);
}

// ─── Proxy config (password, future settings) ─────────────────────────────────

/**
 * Client mode config — when present, this machine is acting as a CLIENT to a
 * remote (or local) CC-Router instance instead of running its own proxy.
 * Claude Code's ANTHROPIC_BASE_URL points at `remoteUrl`; Claude Desktop
 * (optionally) is intercepted via mitmproxy and redirected to the same URL.
 */
/** See ProxyConfig.ollamaFallback. Read through resolveOllamaFallbackConfig,
 *  which applies the defaults and coerces hand-edited values. */
export type OllamaEffort = "off" | "low" | "medium" | "high";

export interface OllamaFallbackConfig {
  enabled: boolean;
  baseUrl?: string;
  /** Name of the environment variable that holds the API key. */
  apiKeyEnv?: string;
  /** Fall back only when the pool's earliest reset is further away than this. */
  minWaitSeconds?: number;
  /** Upstream model used when the request's Claude tier is not in `tierMap`. */
  model: string;
  tierMap?: { frontier?: string; opus?: string; sonnet?: string; haiku?: string };
  /** Reasoning effort per Claude tier, applied to the Ollama request. "off"
   *  disables thinking; a level turns thinking on and passes the level as
   *  output_config.effort. Unset tiers keep the client's own thinking settings. */
  tierEffort?: { opus?: OllamaEffort; sonnet?: OllamaEffort; haiku?: OllamaEffort };
  /** Fill tiers `tierMap` leaves unset from the live Ollama Cloud catalog
   *  (providers/tier-matching.ts). Off unless true. */
  autoTierMap?: boolean;
  /** Largest estimated prompt the fallback model is asked to carry. */
  contextTokens?: number;
  /** Daily USD budget for Ollama Cloud (providers/ollama/daily-budget.ts). Opt-in.
   *  `monthlyUsd` is the period's included allowance; `reserveUsd` is a hard floor. */
  dailyBudget?: OllamaDailyBudgetConfig;
  /** Answer the listed tiers from Ollama while Anthropic can still serve, once
   *  no usable account has 5-hour utilization below `poolUtil`. Opt-in. */
  spill?: { enabled?: boolean; tiers?: Array<"opus" | "sonnet" | "haiku">; poolUtil?: number };
}

export interface ClientConfig {
  /** Full URL of the CC-Router server, e.g. "http://192.168.1.50:3456" or "https://proxy.example.com" */
  remoteUrl: string;
  /** Optional Bearer secret for authenticating against the remote proxy */
  remoteSecret?: string;
  /** True once `cc-router client connect --desktop` has successfully provisioned mitmproxy */
  desktopEnabled?: boolean;
  /** True when the mitmproxy interceptor is installed as an OS service (auto-starts on boot) */
  desktopAutoStart?: boolean;
}

/** Persisted run preferences — asked once on first `cc-router start`, reused afterwards. */
export interface RunPreferences {
  /** How the proxy runs: foreground terminal, detached background, or OS-level auto-start service */
  mode: "foreground" | "background" | "service";
  /** Bind to 0.0.0.0 (true) vs 127.0.0.1 (false) — true when serving other devices on the network */
  serverMode: boolean;
  /** Port to listen on (default 3456) */
  port: number;
  /** Automatically configure Claude Code (~/.claude/settings.json) to use the proxy on start */
  configureClaudeCode?: boolean;
}

export interface ProxyConfig {
  proxySecret?: string;
  /** Upstream proxy request timeout in milliseconds. Default: 300000 (5 minutes). */
  proxyRequestTimeoutMs?: number;
  /** Deprecated typo-compatible alias for proxyRequestTimeoutMs. */
  proxyRequesTime?: number;
  /** Auto-update on patch/minor releases. Default: true (enabled). Set to false to disable. */
  /** Opt-in: refuse /v1 requests whose User-Agent starts with any of these
   *  (case-insensitive prefixes, e.g. "omp/") with a 403 that says why, before an
   *  account is chosen. For clients upstream rejects on subscription tokens: left
   *  alone, each one gets a header-less 429 that cools the account it landed on.
   *  Default: none blocked. */
  blockedUserAgents?: string[];
  /** Default and alias model routing for Claude and OpenAI subscription providers. */
  modelRouting?: ModelRoutingConfig;
  /** Opt-in automatic fallback: when every Anthropic account is exhausted, reroute
   *  a /v1/messages request to a healthy OpenAI subscription account instead of
   *  degrading. Requires modelRouting.openAIDefaultModel to be set. Default: false (disabled). */
  crossProviderFallback?: boolean;
  /** Opt-in last resort: when every Anthropic account is blocked and the
   *  earliest reset is further away than `minWaitSeconds`, answer /v1/messages
   *  from an Anthropic-Messages-compatible Ollama endpoint instead of a 429.
   *  Absent, or `enabled !== true`, leaves routing untouched. The API key is
   *  read from `process.env[apiKeyEnv]` per request and is never stored here.
   *  Defaults: baseUrl "https://ollama.com", apiKeyEnv "OLLAMA_API_KEY",
   *  minWaitSeconds 900, contextTokens 1600000 (compared against the
   *  BYTES_PER_TOKEN estimate, which runs about 1.5x the real token count). */
  ollamaFallback?: OllamaFallbackConfig;
  /** OpenGateway (Anthropic-compatible /v1/messages) as a fallback when every
   *  Claude seat is blocked. Same shape as ollamaFallback; tried after it.
   *  `tierMap.frontier` answers Fable/Mythos-class requests. */
  opengatewayFallback?: OllamaFallbackConfig;
  /** OpenRouter (Anthropic-compatible /v1/messages) as a low-cost lane for the
   *  Sonnet and Haiku tiers, tried after OpenGateway. Same shape as
   *  ollamaFallback plus `providers`: the OpenRouter providers to pin, in
   *  order (default ["Fireworks","ModelRun"], measured 2026-12-20 for cache
   *  cost). The provider is pinned per session so the prompt cache survives
   *  the conversation. Only `tierMap.sonnet` and `tierMap.haiku` are honoured;
   *  opus and frontier stay on Claude and the earlier fallbacks. */
  openrouterFallback?: OllamaFallbackConfig & {
    providers?: string[];
    /** Refuse to move to another provider when the pinned one is unavailable,
     *  instead of answering from a provider whose cache is cold. Default true. */
    allowFallbacks?: boolean;
  };
  /** Router-defined cap on the Codex 5h quota window (providers/openai/five-hour-budget.ts). Opt-in. */
  codexFiveHourBudget?: CodexFiveHourBudgetConfig;
  /** How an upstream 429 reaches the client. "retryable" (default) withholds the
   *  anthropic-ratelimit-unified-* headers and sends a short Retry-After so the
   *  client retries and is routed to another account, instead of Claude Code
   *  stopping on one pool account's plan limit. "passthrough" relays it verbatim. */
  upstream429Relay?: "retryable" | "passthrough";
  /** Pin each Claude Code session to one account so its prompt cache survives.
   *  Default: true. Sessions without the header keep plain round-robin. */
  sessionAffinity?: boolean;
  /** Let session assignment also hand whole sessions to an OpenAI subscription
   *  account, not just Anthropic ones. Off by default — it changes which model
   *  answers, so it must be opted into. Requires modelRouting.openAIDefaultModel. */
  sessionPoolIncludesOpenAI?: boolean;
  /** Opt-in request pacing / admission throttle. OFF by default: absent (or
   *  `enabled: false`) leaves the proxy's scheduling behavior byte-identical to
   *  no-throttle. When on, requests to an account are spaced out and their
   *  concurrency is capped as that account's quota utilization rises. This is
   *  scheduling only — it does not reduce token consumption. */
  throttle?: Partial<ThrottleConfig>;
  /** How the router prices moving a large session between accounts.
   *
   *  `holdOnCooldown` keeps a large session on its own account while that
   *  account is briefly cooling down, answering 429 + Retry-After instead of
   *  re-writing the whole prompt cache elsewhere. Default: true — it only ever
   *  delays a request that was going to be re-routed anyway.
   *
   *  `askClientToCompact` answers a 400 "prompt is too long" before an
   *  unavoidable move, so Claude Code compacts its own history and the move
   *  carries a small prefix. Default: FALSE. It deliberately induces client
   *  compaction, which is the one failure mode this whole area exists to avoid,
   *  and that the client compacts-and-retries rather than surfacing an error to
   *  the user rests on a single observation (2026-09-18). Opt in once that is
   *  confirmed on a long session; the flag exists so it can be switched off
   *  again without rebuilding a proxy that other machines depend on. */
  contextMigration?: {
    holdOnCooldown?: boolean;
    askClientToCompact?: boolean;
  };
  /** Session placement tuning. */
  /** Token refresh tuning. `leadMinutes`: how long before an access token
   *  expires the background loop refreshes it (default 240). A dead refresh
   *  token is found that long before the outage instead of ten minutes before. */
  tokenRefresh?: { leadMinutes?: number };
  /** How long a stopping or handing-over router waits for in-flight requests
   *  before ending them with a retryable overloaded_error (default 600 s). */
  drain?: { limitSeconds?: number };
  /** A request whose upstream sends no headers within firstByteSeconds (default
   *  120; plus 20 ms per max_tokens for non-stream requests) fails over; a
   *  stream silent for idleSeconds (default 180), broken or cut short ends with
   *  a retryable overloaded_error. 0 disables. */
  streamGuard?: { firstByteSeconds?: number; idleSeconds?: number };
  routing?: {
    /** Utilization (0–1) at which an account stops taking new sessions and
     *  hands its pinned ones to an account with room — only while one exists.
     *  Opt-in: absent, or outside (0, 1), keeps placement as it was. */
    softCapUtil?: number;
    /** Allow a seat's paid extra-usage (overage) credit to answer requests
     *  once its included quota is spent. Default false: the router refuses
     *  (relaying the seat's 429 / falling back) instead, so extra usage is only
     *  ever spent from a client talking to Anthropic directly. */
    allowOverageCredits?: boolean;
    /** Weekly pacing: prefer seats spending their 7-day window no faster than
     *  the week elapses. Opt-in: off unless `enabled` is true. */
    weeklyPace?: { enabled?: boolean; slack?: number; migrateAhead?: number; fiveHour?: boolean; fiveHourSlack?: number };
    /** How `softCapUtil` and `weeklyPace` judge seats. `legacy: true` keeps the
     *  rules from before the balance work (session-router.ts, `balance`). */
    balance?: {
      legacy?: boolean;
      /** Per-account weekly quota relative to a typical seat (1), used only
       *  while that seat's size cannot be measured from its quota history
       *  (seat-size.ts). E.g. { "kyte": 2 }. */
      capacityWeight?: Record<string, number>;
    };
    /** In-router failover for POST /v1/messages (server.ts). On unless
     *  `enabled` is explicitly false. */
    failover?: { enabled?: boolean };
    /** Demand governor (proxy/demand-governor.ts). Off unless `enabled`;
     *  observe-only unless `enforce` too. */
    governor?: {
      enabled?: boolean; enforce?: boolean; stageOverride?: number;
      thresholds?: number[]; hysteresis?: number; delayMs?: number; throttleBoost?: number; spillPoolUtil?: number;
    };
    /** Spill planner (proxy/spill-planner.ts). Off unless `enabled`;
     *  observe-only unless `enforce` too. */
    spillPlanner?: {
      enabled?: boolean; enforce?: boolean; protect?: string[]; horizonHours?: number;
      startBelow?: number; stopAbove?: number; band?: number; movesPerMinute?: number;
    };
  };
  /** Present only when this machine is in "client" mode (connected to a remote CC-Router) */
  client?: ClientConfig;
  /** Run preferences — asked once on first start, reused on subsequent starts */
  runPreferences?: RunPreferences;
}

export function readConfig(): ProxyConfig {
  if (!existsSync(CONFIG_PATH)) return {};
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as ProxyConfig;
  } catch (err) {
    console.warn(`Warning: ${CONFIG_PATH} contains invalid JSON: ${(err as Error).message}`);
    try {
      const backupPath = CONFIG_PATH + ".bak";
      copyFileSync(CONFIG_PATH, backupPath);
      console.warn(`  Backup saved to ${backupPath}`);
    } catch { /* best-effort backup */ }
    console.warn(`  Using default configuration for this session.`);
    return {};
  }
}

export function getProxyRequestTimeoutMs(): number {
  const { proxyRequestTimeoutMs, proxyRequesTime } = readConfig();
  const timeoutMs = proxyRequestTimeoutMs ?? proxyRequesTime;
  return typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_PROXY_REQUEST_TIMEOUT_MS;
}

/**
 * Resolve the throttle settings, merged over `DEFAULT_THROTTLE` and normalized.
 * Absent config yields a disabled throttle with the documented defaults, so the
 * proxy's behavior is unchanged until an operator opts in. config.json is
 * hand-editable, so every field is coerced: a stray string/null must not become
 * NaN, an instant timeout, or an unbounded wait.
 */
export function getThrottleConfig(): ThrottleConfig {
  const raw = readConfig().throttle ?? {};
  const num = (value: unknown, fallback: number): number =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const clamped = (value: unknown, fallback: number, min: number, max: number): number =>
    Math.min(Math.max(num(value, fallback), min), max);

  const startUtil = clamped(raw.startUtil, DEFAULT_THROTTLE.startUtil, 0, 1);
  const hardUtil = clamped(raw.hardUtil, DEFAULT_THROTTLE.hardUtil, 0, 1);
  // A degenerate range would make the ramp divide by zero; treat it as an
  // operator error and fall back to the pair of documented defaults.
  const rampValid = hardUtil > startUtil;
  return {
    enabled: raw.enabled === true,
    perAccountMaxInFlight: Math.max(0, num(raw.perAccountMaxInFlight, DEFAULT_THROTTLE.perAccountMaxInFlight)),
    startUtil: rampValid ? startUtil : DEFAULT_THROTTLE.startUtil,
    hardUtil: rampValid ? hardUtil : DEFAULT_THROTTLE.hardUtil,
    maxWaitMs: Math.max(0, num(raw.maxWaitMs, DEFAULT_THROTTLE.maxWaitMs)),
    slotWaitMs: Math.max(0, num(raw.slotWaitMs, DEFAULT_THROTTLE.slotWaitMs)),
    pollMaxDelayMs: Math.max(0, num(raw.pollMaxDelayMs, DEFAULT_THROTTLE.pollMaxDelayMs)),
    minIntervalMs: Math.max(0, num(raw.minIntervalMs, DEFAULT_THROTTLE.minIntervalMs)),
    logSaturation: raw.logSaturation === false ? false : DEFAULT_THROTTLE.logSaturation,
  };
}

/**
 * The session soft cap, or undefined when it is off. config.json is
 * hand-editable, so anything that is not a number strictly between 0 and 1 —
 * including a percent like 90 — reads as off rather than as a cap that would
 * evict every account.
 */
export function getSoftCapUtil(): number | undefined {
  return parseSoftCapUtil(readConfig().routing);
}

/** Whether the balance rules judge seats (true unless `routing.balance.legacy` is true). */
export function getBalanceRules(): boolean {
  return parseBalanceRules(readConfig().routing);
}

/** `getBalanceRules` on a given `routing` block. */
export function parseBalanceRules(routing: ProxyConfig["routing"] | undefined): boolean {
  return routing?.balance?.legacy !== true;
}

/** `routing.balance.capacityWeight`, or undefined. Values are checked by seat-size.ts. */
export function getCapacityWeights(): Record<string, unknown> | undefined {
  return parseCapacityWeights(readConfig().routing);
}

/** `getCapacityWeights` on a given `routing` block. */
export function parseCapacityWeights(routing: ProxyConfig["routing"] | undefined): Record<string, unknown> | undefined {
  const w = routing?.balance?.capacityWeight;
  return w && typeof w === "object" && !Array.isArray(w) ? w : undefined;
}

/** Whether the router may spend seats' overage (extra usage) credit. */
export function getAllowOverageCredits(): boolean {
  return readConfig().routing?.allowOverageCredits === true;
}

/** `getSoftCapUtil` on a given `routing` block, for callers that hold one. */
export function parseSoftCapUtil(routing: ProxyConfig["routing"] | undefined): number | undefined {
  const v = routing?.softCapUtil;
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1 ? v : undefined;
}

/**
 * Weekly pacing settings, or undefined when it is off. Out-of-range values
 * fall back to the defaults rather than disabling or inverting the rule.
 */
/** In-router failover: on unless `routing.failover.enabled` is false. */
export function getFailoverEnabled(): boolean {
  return readConfig().routing?.failover?.enabled !== false;
}

/** Access tokens last 8 h; refresh at half-life by default. */
export const DEFAULT_REFRESH_LEAD_MINUTES = 240;

/** `tokenRefresh.leadMinutes` in ms, bad values at the default, clamped to 10 min – 7 h. */
export function getRefreshLeadMs(): number {
  const raw = readConfig().tokenRefresh?.leadMinutes;
  const min = typeof raw === "number" && Number.isFinite(raw) ? raw : DEFAULT_REFRESH_LEAD_MINUTES;
  return Math.min(420, Math.max(10, min)) * 60_000;
}

/** `routing.governor`, every bad field at its default; off when absent. */
export function getGovernorConfig(): GovernorConfig {
  return resolveGovernorConfig(readConfig().routing?.governor);
}

/** `routing.spillPlanner`, every bad field at its default; off when absent. */
export function getSpillPlannerConfig(): SpillPlannerConfig {
  return resolveSpillPlannerConfig(readConfig().routing?.spillPlanner);
}

export function getWeeklyPace(): WeeklyPaceConfig | undefined {
  return parseWeeklyPace(readConfig().routing);
}

/** `getWeeklyPace` on a given `routing` block, for callers that hold one. */
export function parseWeeklyPace(routing: ProxyConfig["routing"] | undefined): WeeklyPaceConfig | undefined {
  const raw = routing?.weeklyPace;
  if (!raw || raw.enabled !== true) return undefined;
  const frac = (v: unknown, d: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1 ? v : d;
  return {
    slack: frac(raw.slack, DEFAULT_WEEKLY_PACE.slack),
    migrateAhead: frac(raw.migrateAhead, DEFAULT_WEEKLY_PACE.migrateAhead),
    fiveHour: raw.fiveHour === true,
    fiveHourSlack: frac(raw.fiveHourSlack, DEFAULT_WEEKLY_PACE.fiveHourSlack),
  };
}

function normalizeProxyConfig(cfg: ProxyConfig): ProxyConfig {
  const { proxyRequesTime, ...normalized } = cfg;
  const timeoutMs = normalized.proxyRequestTimeoutMs ?? proxyRequesTime;
  normalized.proxyRequestTimeoutMs =
    typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_PROXY_REQUEST_TIMEOUT_MS;
  return normalized;
}

export function writeConfig(cfg: ProxyConfig): void {
  if (persistenceFrozen()) return;
  ensureConfigDir();
  const tmp = CONFIG_PATH + ".tmp";
  writeFileSync(tmp, JSON.stringify(normalizeProxyConfig(cfg), null, 2), "utf-8");
  renameSync(tmp, CONFIG_PATH);
}

export function generateProxySecret(): string {
  return "cc-rtr-" + randomBytes(16).toString("hex");
}

// ─── Accounts ─────────────────────────────────────────────────────────────────

function deserialize(records: AccountRecord[]): Account[] {
  return records.filter(a => a.provider === undefined || a.provider === "anthropic_subscription").map(a => ({
    id: a.id,
    tokens: {
      accessToken: a.accessToken,
      refreshToken: a.refreshToken,
      expiresAt: a.expiresAt,
      scopes: a.scopes ?? ["user:inference", "user:profile"],
    },
    healthy: true,
    busy: false,
    requestCount: 0,
    errorCount: 0,
    lastUsed: 0,
    lastRefresh: 0,
    consecutiveErrors: 0,
    rateLimits: { ...DEFAULT_RATE_LIMITS },
    enabled: a.enabled !== false,                         // default true
    sessionLimitPercent: a.sessionLimitPercent !== undefined
      ? clampPercent(a.sessionLimitPercent)
      : ACCOUNT_USER_DEFAULTS.sessionLimitPercent,
    weeklyLimitPercent: a.weeklyLimitPercent !== undefined
      ? clampPercent(a.weeklyLimitPercent)
      : ACCOUNT_USER_DEFAULTS.weeklyLimitPercent,
  }));
}

/** Serialize runtime Account[] back to the flat on-disk AccountRecord[] shape. */
export function serialize(accounts: Account[]): AccountRecord[] {
  return accounts.map(a => ({
    id: a.id,
    provider: "anthropic_subscription",
    accessToken: a.tokens.accessToken,
    refreshToken: a.tokens.refreshToken,
    expiresAt: a.tokens.expiresAt,
    scopes: a.tokens.scopes,
    enabled: a.enabled,
    sessionLimitPercent: a.sessionLimitPercent,
    weeklyLimitPercent: a.weeklyLimitPercent,
  }));
}
