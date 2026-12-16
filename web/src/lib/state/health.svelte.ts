import type { HealthView } from "$lib/model/health";

export const HEALTH_PATH = "/cc-router/health";
const POLL_MS = 3000;
const TIMEOUT_MS = 4000;

export class HealthPoll {
  data = $state<HealthView | null>(null);
  okAt = $state(0);
  failure = $state<string | null>(null);
  /** The router's clock, for countdowns to times the router sent. */
  now = $state(Date.now());
  /** This machine's clock, for ages of things this page did (okAt and the history's own fetches). */
  localNow = $state(Date.now());
  #skew = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #inflight = false;

  start(): () => void {
    const tick = setInterval(() => { this.#tick(); }, 1000);
    const onVisible = () => { if (!document.hidden) void this.poll(); };
    document.addEventListener("visibilitychange", onVisible);
    void this.poll();
    return () => {
      clearInterval(tick);
      clearTimeout(this.#timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }

  #tick(): void {
    this.localNow = Date.now();
    this.now = this.localNow + this.#skew;
  }

  async poll(): Promise<void> {
    if (this.#inflight) return;
    this.#inflight = true;
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(HEALTH_PATH, { cache: "no-store", signal: ctrl.signal });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`the router answered HTTP ${res.status}`);
      }
      const date = Date.parse(res.headers.get("date") ?? "");
      if (!Number.isNaN(date)) this.#skew = date - Date.now();
      const body = (await res.json()) as HealthView;
      this.data = body;
      this.okAt = Date.now();
      this.#tick();
      this.failure = null;
    } catch (err) {
      this.failure = err instanceof Error ? (err.name === "AbortError" ? "timed out" : err.message) : String(err);
      this.#tick();
    } finally {
      clearTimeout(timeout);
      this.#inflight = false;
      clearTimeout(this.#timer);
      if (!document.hidden) this.#timer = setTimeout(() => void this.poll(), POLL_MS);
    }
  }
}
