const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function num(n: number | undefined | null): string {
  return compact.format(n || 0);
}

/** "4d 7h", "2h 36m", "4m", "12s": the legacy page's duration, kept so the two pages read alike. */
export function dur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

export function ago(ts: number | undefined, now: number): string {
  return ts && ts > 0 ? `${dur(now - ts)} ago` : "never";
}

/** Milliseconds under a second, seconds to one place under a minute, then a duration. */
export function secs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return dur(ms);
}

/** One decimal below 10 %, where the difference matters. */
export function rate(x: number): string {
  return x < 0.1 && x > 0 ? `${(x * 100).toFixed(1)}%` : `${Math.round(x * 100)}%`;
}

export function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}
