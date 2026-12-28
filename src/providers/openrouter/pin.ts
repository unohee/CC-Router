/**
 * OpenRouter provider pinning for the low-cost lane.
 *
 * OpenRouter's default routing keeps a conversation on the provider it started
 * with "while its prompt cache is warm". That stickiness is what makes caching
 * work here: a Claude Code conversation re-sends a large, growing prefix every
 * turn, and a provider that keeps the prefix cached bills the 100K+ tokens at
 * its cache-read rate instead of its prompt rate.
 *
 * Measured on 2026-12-20 (deepseek-v4.1-flash-1214, ~110K-token prefix,
 * five-turn conversation): Fireworks pinned always served `service_tier`
 * "flex" and billed $0.0000125 per cached turn; ModelRun $0.000117; Together
 * $0.000141 but dropped the cache as soon as the user message changed;
 * Hyperbolic $0.000173; Pearl Research $0.000338; Wafer $0.001103.
 *
 * Pinning is per session rather than per request because `sort: "price"` and a
 * fresh `order` on every call bypass OpenRouter's sticky routing, and a cold
 * provider re-bills the whole prefix: on the same workload that turned
 * $1.91/day into $16/day for the sonnet tier.
 */

/** Providers in the order the lane should try them, best measured first. */
export const OPENROUTER_DEFAULT_PROVIDERS = ["Fireworks", "ModelRun"] as const;

/**
 * The `provider` routing object for one OpenRouter request.
 *
 * `order` names the pinned provider first and the backups after it, so a
 * provider that refuses (flex is idle-capacity service) still gets answered;
 * `allowFallbacks: false` is only used when the operator pins one provider and
 * wants a refusal to surface as a skip rather than silently moving to a
 * provider whose cache is cold.
 */
export function openRouterProviderRouting(
  providers: readonly string[],
  allowFallbacks: boolean,
): Record<string, unknown> | undefined {
  const order = providers.filter(p => typeof p === "string" && p.trim() !== "");
  if (order.length === 0) return undefined;
  return { order, allow_fallbacks: allowFallbacks };
}

/**
 * The provider a session is pinned to, or null when it should pick one.
 *
 * The first request of a session has no warm cache anywhere, so the choice is
 * free; after that the pinned provider is the one holding the prefix. An empty
 * or missing session id cannot be tracked across requests and is left to
 * OpenRouter's own sticky routing.
 */
export function pinnedProviderFor(
  sessionId: string | undefined,
  pinned: Map<string, string>,
): string | null {
  if (!sessionId) return null;
  return pinned.get(sessionId) ?? null;
}

/** Record the provider that answered so the rest of the session follows it. */
export function rememberPinnedProvider(
  sessionId: string | undefined,
  provider: string | undefined,
  pinned: Map<string, string>,
): void {
  if (!sessionId || !provider) return;
  pinned.set(sessionId, provider);
}

/**
 * Which provider OpenRouter actually used, from the response body.
 *
 * The Anthropic-shaped response does not carry it, so callers read the first
 * provider name from the OpenAI-style `provider` field when present and fall
 * back to the pinned order otherwise.
 */
export function providerFromResponse(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  const direct = record["provider"];
  if (typeof direct === "string" && direct.trim() !== "") return direct;
  return undefined;
}

/** Bound the pin table so a long-running router does not grow without limit. */
export const OPENROUTER_PIN_LIMIT = 2000;

export function prunePins(pinned: Map<string, string>, limit = OPENROUTER_PIN_LIMIT): void {
  while (pinned.size > limit) {
    const oldest = pinned.keys().next().value;
    if (oldest === undefined) return;
    pinned.delete(oldest);
  }
}
