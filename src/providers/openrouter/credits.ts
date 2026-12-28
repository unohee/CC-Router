/**
 * Polls OpenRouter's GET /v1/credits and /v1/key so the router knows how much
 * the low-cost lane can still spend. Unlike the OpenGateway reading this one
 * gates the lane: once the spendable amount is at or under the reserve, the
 * lane refuses (a request would only come back 402), and it reopens by itself
 * when a later poll shows credit again. An unreadable balance never closes it.
 */

export interface OpenRouterCredits {
  status: "known" | "unavailable";
  checkedAt: number | null;
  /** Account-wide prepaid balance: total_credits - total_usage. */
  accountRemainingUsd?: number;
  /** What this key may still spend under its own limit; null when it has none or it could not be read. */
  keyRemainingUsd?: number | null;
  /** The smaller of the two: what the lane can actually spend. */
  availableUsd?: number;
  reason?: string;
}

const POLL_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;
/** Below this the lane stops: a single long prompt costs cents, and a 402 mid-session is worse than a skip. */
export const OPENROUTER_RESERVE_USD = 0.5;

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function data(body: unknown): Record<string, unknown> | null {
  if (typeof body !== "object" || body === null) return null;
  const d = (body as Record<string, unknown>)["data"];
  return typeof d === "object" && d !== null ? (d as Record<string, unknown>) : null;
}

/** Null unless the body carries numeric total_credits and total_usage. */
export function parseOpenRouterCredits(body: unknown): number | null {
  const d = data(body);
  if (!d || !finite(d["total_credits"]) || !finite(d["total_usage"])) return null;
  return d["total_credits"] - d["total_usage"];
}

/** The key's remaining limit: a number, null for a key with no limit, undefined for an unreadable body. */
export function parseOpenRouterKeyRemaining(body: unknown): number | null | undefined {
  const d = data(body);
  if (!d) return undefined;
  if (d["limit_remaining"] === null) return null;
  return finite(d["limit_remaining"]) ? d["limit_remaining"] : undefined;
}

/** True when a known reading leaves no more than the reserve to spend. */
export function creditsExhausted(c: OpenRouterCredits, reserveUsd = OPENROUTER_RESERVE_USD): boolean {
  return c.status === "known" && c.availableUsd !== undefined && c.availableUsd <= reserveUsd;
}

export interface OpenRouterCreditsMonitor {
  snapshot(): OpenRouterCredits;
  stop(): void;
}

export function createOpenRouterCreditsMonitor(opts: {
  /** The API root as configured, e.g. https://openrouter.ai/api. */
  baseUrl: string;
  apiKey: () => string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
  pollMs?: number;
}): OpenRouterCreditsMonitor {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  let state: OpenRouterCredits = { status: "unavailable", checkedAt: null, reason: "not checked yet" };

  const get = async (path: string, key: string): Promise<unknown> => {
    const res = await fetchImpl(`${opts.baseUrl}/v1/${path}`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };

  const refresh = async (): Promise<void> => {
    const key = opts.apiKey();
    if (!key) { state = { status: "unavailable", checkedAt: now(), reason: "no API key" }; return; }
    // The key's own limit refines the account balance but is not required: a
    // failed /key read leaves the account balance as the figure.
    const [credits, keyInfo] = await Promise.allSettled([get("credits", key), get("key", key)]);
    if (credits.status === "rejected") {
      const e: unknown = credits.reason;
      state = { status: "unavailable", checkedAt: now(), reason: e instanceof Error ? e.message : "request failed" };
      return;
    }
    const account = parseOpenRouterCredits(credits.value);
    if (account === null) { state = { status: "unavailable", checkedAt: now(), reason: "unexpected credits response" }; return; }
    const keyRemaining = keyInfo.status === "fulfilled" ? parseOpenRouterKeyRemaining(keyInfo.value) : undefined;
    state = {
      status: "known",
      checkedAt: now(),
      accountRemainingUsd: account,
      keyRemainingUsd: keyRemaining ?? null,
      availableUsd: typeof keyRemaining === "number" ? Math.min(account, keyRemaining) : account,
    };
  };

  void refresh();
  const timer = setInterval(() => { void refresh(); }, opts.pollMs ?? POLL_MS);
  timer.unref();
  return { snapshot: () => state, stop: () => clearInterval(timer) };
}
