import { dur, num } from "./format";
import type { HealthView } from "./health";

export function headerMeta(h: HealthView): string {
  const up = typeof h.uptime === "number" ? ` · up ${dur(h.uptime * 1000)}` : "";
  return `${h.mode ?? "router"} → ${h.target ?? "?"}${up}`;
}

/** Counters reset with the router; context for the accounts, never a headline. */
export function sinceLine(h: HealthView): string {
  const req = h.totalRequests ?? 0;
  const err = h.totalErrors ?? 0;
  const refreshes = h.totalRefreshes ?? 0;
  const pct = req > 0 ? ` (${((err / req) * 100).toFixed(1)}%)` : "";
  return `Since the router started: ${num(req)} requests · ${num(err)} errors${pct}`
    + ` · input ${num(h.totalInputTokens)} · output ${num(h.totalOutputTokens)} · cache read ${num(h.totalCacheReadTokens)}`
    + ` · ${num(refreshes)} ${refreshes === 1 ? "token refresh" : "token refreshes"}`;
}

/** The banner's live part: why the router cannot be reached. Announced once, not every second. */
export function outageReason(reason: string): string {
  return `Can't reach the router (${reason}).`;
}

/** While the router cannot be reached the last verdict would read as reassurance, so the page says how old its data is. */
export function outageAge(okAt: number, now: number): string {
  return okAt ? `Showing data from ${dur(now - okAt)} ago.` : "";
}

export function updatedText(okAt: number, now: number): string {
  return okAt ? `updated ${dur(now - okAt)} ago` : "";
}
