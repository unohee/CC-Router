import { isCurrentAnswer, validSeries, type Metric, type SeriesRange, type UsageSeries } from "$lib/model/activity";
import { viewerZone } from "$lib/model/dates";
import { validUsage, type UsageSummary } from "$lib/model/history";

export const USAGE_HISTORY_PATH = "/cc-router/usage-history";
export const USAGE_SERIES_PATH = "/cc-router/usage-series";
const REFRESH_MS = 60_000;
const TIMEOUT_MS = 8_000;

async function getJson(url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Load now, then every minute while the tab is visible, and on return to a tab whose data is over 30 s old. */
function refreshEveryMinute(load: () => Promise<void>, okAt: () => number): () => void {
  void load();
  const timer = setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
  const onVisible = () => { if (!document.hidden && Date.now() - okAt() > 30_000) void load(); };
  document.addEventListener("visibilitychange", onVisible);
  return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
}

const reasonOf = (err: unknown) => (err instanceof Error ? (err.name === "AbortError" ? "timed out" : err.message) : String(err));

/** The token history: a request of its own, so a slow or missing history never turns into "can't reach the router". */
export class UsageHistory {
  data = $state<UsageSummary | null>(null);
  okAt = $state(0);
  failure = $state<string | null>(null);
  #inflight = false;

  start(): () => void {
    return refreshEveryMinute(() => this.load(), () => this.okAt);
  }

  async load(): Promise<void> {
    if (this.#inflight) return;
    this.#inflight = true;
    const zone = viewerZone();
    try {
      const body = validUsage(await getJson(`${USAGE_HISTORY_PATH}${zone ? `?tz=${encodeURIComponent(zone)}` : ""}`));
      if (!body) throw new Error("unexpected response");
      this.data = body;
      this.okAt = Date.now();
      this.failure = null;
    } catch (err) {
      this.failure = reasonOf(err);
    } finally {
      this.#inflight = false;
    }
  }
}

/** The activity chart's series. The measure switches locally; the range asks again, and an answer for a range already left is dropped. */
export class ActivitySeries {
  range = $state<SeriesRange>("24h");
  metric = $state<Metric>("requests");
  data = $state<UsageSeries | null>(null);
  okAt = $state(0);
  failure = $state<string | null>(null);
  #ticket = 0;

  start(): () => void {
    return refreshEveryMinute(() => this.load(), () => this.okAt);
  }

  setRange(range: SeriesRange): void {
    if (range === this.range) return;
    this.range = range;
    void this.load();
  }

  async load(): Promise<void> {
    const ticket = ++this.#ticket;
    const asked = this.range;
    const zone = viewerZone();
    try {
      const body = await getJson(`${USAGE_SERIES_PATH}?range=${asked}${zone ? `&tz=${encodeURIComponent(zone)}` : ""}`);
      if (!isCurrentAnswer(ticket, this.#ticket, asked, this.range)) return;
      const series = validSeries(body, asked);
      if (!series) throw new Error("unexpected response");
      this.data = series;
      this.okAt = Date.now();
      this.failure = null;
    } catch (err) {
      if (ticket !== this.#ticket) return;
      this.failure = reasonOf(err);
    }
  }
}
