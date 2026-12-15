/**
 * Polls OpenGateway's GET /v1/credits so the router can show how much
 * prepaid balance the fallback has left. Display only: it never gates routing.
 */

export interface OpenGatewayCredits {
  status: "known" | "unavailable";
  checkedAt: number | null;
  /** Remaining prepaid balance in USD. */
  balanceUsd?: number;
  availableUsd?: number;
  reason?: string;
}

const POLL_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Null unless the body carries a numeric balance. */
export function parseOpenGatewayCredits(body: unknown): { balanceUsd: number; availableUsd: number } | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (!finite(b["balance"])) return null;
  return { balanceUsd: b["balance"], availableUsd: finite(b["available_balance"]) ? b["available_balance"] : b["balance"] };
}

export interface OpenGatewayCreditsMonitor {
  snapshot(): OpenGatewayCredits;
  stop(): void;
}

export function createOpenGatewayCreditsMonitor(opts: {
  baseUrl: string;
  apiKey: () => string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
  pollMs?: number;
}): OpenGatewayCreditsMonitor {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  let state: OpenGatewayCredits = { status: "unavailable", checkedAt: null, reason: "not checked yet" };

  const refresh = async (): Promise<void> => {
    const key = opts.apiKey();
    if (!key) { state = { status: "unavailable", checkedAt: now(), reason: "no API key" }; return; }
    try {
      const res = await fetchImpl(`${opts.baseUrl}/v1/credits`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) { state = { status: "unavailable", checkedAt: now(), reason: `HTTP ${res.status}` }; return; }
      const parsed = parseOpenGatewayCredits(await res.json());
      state = parsed
        ? { status: "known", checkedAt: now(), ...parsed }
        : { status: "unavailable", checkedAt: now(), reason: "unexpected credits response" };
    } catch (e) {
      state = { status: "unavailable", checkedAt: now(), reason: e instanceof Error ? e.message : "request failed" };
    }
  };

  void refresh();
  const timer = setInterval(() => { void refresh(); }, opts.pollMs ?? POLL_MS);
  timer.unref();
  return { snapshot: () => state, stop: () => clearInterval(timer) };
}
