/**
 * Claude Code's server-side auto-mode safety checks (observed 2026-12-19,
 * Claude Code 2.1.352).
 *
 * In auto mode Claude Code sends POST /v1/messages?beta=true with an
 * `anthropic-beta` item starting `dangerous-tool-use-` and a top-level
 * `safeguards` array, e.g. `[{"type":"dangerous_tool_use", ...}]`. Anthropic
 * answers with `safeguard_results`, and Claude Code treats the session as
 * server-classified only when that request reached Anthropic and the results
 * came back untouched (see code.claude.com/docs/en/auto-mode-classifier-billing
 * and /en/llm-gateway-protocol).
 *
 * A provider other than Anthropic cannot produce safeguard_results, so such a
 * request must never be routed to the Ollama/OpenGateway fallback or to an
 * OpenAI account. When the router spilled one anyway, Claude Code logged
 * `[server-classifier] the platform gave no classification for this request
 * (server_no_result)` and named this gateway as incompatible for the rest of
 * the session.
 *
 * The two signals are treated as a pair: either one makes the request
 * Anthropic-only. Pure functions; nothing here reads router state.
 */

export const DANGEROUS_TOOL_USE_BETA_PREFIX = "dangerous-tool-use-";

/** True when the JSON body carries a non-empty top-level `safeguards` array. */
export function bodyCarriesSafeguards(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const safeguards = (body as { safeguards?: unknown }).safeguards;
  return Array.isArray(safeguards) && safeguards.length > 0;
}

/** True when an `anthropic-beta` item starts with `dangerous-tool-use-`. */
export function carriesDangerousToolUseBeta(
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const beta = headers["anthropic-beta"];
  const values = Array.isArray(beta) ? beta : beta === undefined ? [] : [beta];
  return values
    .flatMap(v => v.split(","))
    .some(item => item.trim().toLowerCase().startsWith(DANGEROUS_TOOL_USE_BETA_PREFIX));
}

/**
 * Whether this request carries the safeguards pair. Such a request may be
 * served by an Anthropic subscription account only, and its body (including
 * `safeguards`) and the upstream response (including `safeguard_results`) must
 * reach the client unchanged.
 */
export function carriesSafeguards(
  headers: Record<string, string | string[] | undefined>,
  body: unknown,
): boolean {
  return bodyCarriesSafeguards(body) || carriesDangerousToolUseBeta(headers);
}

