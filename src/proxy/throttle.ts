/**
 * Opt-in request pacing / admission throttle.
 *
 * This is a SCHEDULING layer, not a token-reduction layer: as one Anthropic
 * account's quota utilization climbs toward its ceiling, the proxy spaces out
 * (and caps the concurrency of) the requests it sends to that account, instead
 * of charging into a 429 that Claude Code will retry — and a retry burns more
 * tokens than the wait it avoided.
 *
 * Hard invariants:
 *   • Never rejects a request. `admit()` always resolves, even after its wait
 *     expires (fail-open) — the proxy must never leave the client with zero
 *     working account.
 *   • Never synthesizes a 429. Caps and this throttle are orthogonal layers.
 *   • Fully inert when disabled (the default): no timers, no state, no logs.
 *   • A wait that cannot end in a slot is not taken. `admit()` fails open
 *     either way, so a wait that expires sends the request at the same moment
 *     it would have been sent, only later — pure latency. See `slotWaitMs`.
 *
 * Short requests (see short-request.ts — one-shot, non-streaming, no tools,
 * small output budget, e.g. a plugin's prompt classifier) skip the wait: they
 * neither pace nor poll, and they reserve no pacing slot, but the caller still
 * `acquire()`s them, so they count toward the account's in-flight total.
 */

export interface ThrottleConfig {
  /** Master switch. Default: false (OFF) — the deployed router's behavior is
   *  unchanged until an operator opts in. */
  enabled: boolean;
  /** Max concurrent in-flight requests allowed on one account. Default: 4.
   *  `0` disables the concurrency gate entirely (pacing may still apply). */
  perAccountMaxInFlight: number;
  /** Utilization (0–1) below which no restriction applies. Default: 0.75. */
  startUtil: number;
  /** Utilization (0–1) at/above which concurrency is 1 and spacing is at
   *  maximum. Default: 0.95. */
  hardUtil: number;
  /** Hard cap on any single `admit()` wait, once its wait expires the request
   *  proceeds anyway. Default: 20000. */
  maxWaitMs: number;
  /** How long a request already next in line polls for a concurrency slot
   *  before it is sent anyway. Default: 1000.
   *
   *  Kept apart from `maxWaitMs` because the two waits fail differently. A
   *  pacing wait is a reservation: the request is genuinely held back from the
   *  upstream until its slot, so the whole budget is useful. A slot poll is a
   *  bet that some in-flight send finishes in time, and when the pool is
   *  streaming it almost never wins — measured 2026-12-17, 45% of the
   *  next-in-line polls expired, 99.9% of the deeper ones did. Every expiry ends
   *  in fail-open, which sends the request at the moment a no-wait would have.
   *  So the poll budget is short on purpose. */
  slotWaitMs: number;
  /** Sleep slice used while polling for a free concurrency slot. Default: 250. */
  pollMaxDelayMs: number;
  /** Minimum spacing (ms) between two consecutive upstream sends on one
   *  account, reached at `hardUtil`. Default: 0 — no pacing. */
  minIntervalMs: number;
  /** Log a one-shot saturation/recovery line when every enabled+healthy
   *  Anthropic account sits at/above `hardUtil`. Default: true. */
  logSaturation: boolean;
}

export const DEFAULT_THROTTLE: ThrottleConfig = {
  enabled: false,
  perAccountMaxInFlight: 4,
  startUtil: 0.75,
  hardUtil: 0.95,
  maxWaitMs: 20000,
  slotWaitMs: 1000,
  pollMaxDelayMs: 250,
  minIntervalMs: 0,
  logSaturation: true,
};

/**
 * Clamp `util` into [startUtil, hardUtil]. Non-finite readings are clamped
 * toward the least restrictive bound (an unknown quota reads as "no reading" —
 * same stance token-pool takes when utilization is unmeasured), +Infinity
 * clamps to `hardUtil`.
 */
function clampedUtil(util: number, startUtil: number, hardUtil: number): number {
  if (Number.isFinite(util)) return Math.min(Math.max(util, startUtil), hardUtil);
  return util > hardUtil ? hardUtil : startUtil;
}

/**
 * How far into the ramp `util` sits: 0 at `startUtil`, 1 at `hardUtil`.
 * A degenerate range (hardUtil <= startUtil) cannot ramp, so it reads as 0.
 */
function rampFraction(util: number, cfg: ThrottleConfig): number {
  if (!(cfg.hardUtil > cfg.startUtil)) return 0;
  const u = clampedUtil(util, cfg.startUtil, cfg.hardUtil);
  return Math.max(0, Math.min(1, (u - cfg.startUtil) / (cfg.hardUtil - cfg.startUtil)));
}

/**
 * Pure. Concurrency limit for one account at the given utilization.
 * Canonical definition, with `L0 = cfg.perAccountMaxInFlight`:
 *
 *     frac  = clamp((u - startUtil) / (hardUtil - startUtil), 0, 1)   // 0 when hardUtil <= startUtil
 *     limit = Math.max(1, Math.round(L0 - frac * (L0 - 1)))           // L0 at frac=0, exactly 1 at frac=1
 *
 * - returns cfg.perAccountMaxInFlight when util <= cfg.startUtil
 * - returns exactly 1 when util >= cfg.hardUtil
 * - linear between; rounded; NEVER below 1 (L0=3, start=0, hard=1: 0.25→3, 0.5→2, 0.9→1)
 * - if cfg.perAccountMaxInFlight <= 0, returns Number.POSITIVE_INFINITY (gate off)
 * - guards hardUtil <= startUtil and non-finite util by clamping util into [startUtil, hardUtil]
 *
 * `Math.round` is intentionally half-up, so a value landing exactly on .5 rounds
 * to the higher slot count — deterministic, not a rounding bug.
 */
export function admissionLimit(util: number, cfg: ThrottleConfig): number {
  if (!(cfg.perAccountMaxInFlight > 0)) return Number.POSITIVE_INFINITY;
  const frac = rampFraction(util, cfg);
  const max = cfg.perAccountMaxInFlight;
  return Math.max(1, Math.round(max - frac * (max - 1)));
}

/**
 * Pure. Minimum spacing (ms) the pacer must keep between two consecutive
 * upstream sends on ONE account, at the given utilization.
 * - returns 0 when !cfg.enabled, when cfg.minIntervalMs <= 0, or when
 *   util <= cfg.startUtil
 * - linearly ramps from 0 at startUtil to cfg.minIntervalMs at hardUtil,
 *   rounded to whole milliseconds (pacingIntervalMs(0.76, minIntervalMs 1000) → 50)
 * - never negative; same clamping/guard rules as admissionLimit
 */
export function pacingIntervalMs(util: number, cfg: ThrottleConfig): number {
  if (!cfg.enabled) return 0;
  if (!(cfg.minIntervalMs > 0)) return 0;
  // Integer ms: a fractional interval is meaningless to a timer and would leak
  // a non-integer into sleep().
  return Math.max(0, Math.round(rampFraction(util, cfg) * cfg.minIntervalMs));
}

export interface AdmitOptions {
  /** The request is short (see `isShortRequest`): admit it without waiting. */
  short?: boolean;
}

/**
 * Whether a request this deep in the queue will be reached by a free slot
 * before it has to give up.
 *
 * `admit()` fails open: when the budget runs out the request is sent anyway. A
 * poll that ends in fail-open therefore sends the request at exactly the moment
 * a request that never polled would have been sent — only later. So a wait pays
 * off only when the request is next in line and a slot is likely to free up
 * inside the (short) slot budget.
 *
 * Measured on the live pool (2026-12-17, one log tail, 17,413 slot waits, all on
 * one seat at 88% weekly utilization with a limit of 2 and a 20 s budget):
 *
 *     queued over the limit   waits     hit the 20 s budget   landed a slot
 *     0 (next in line)          2,278           45%                55%
 *     1                           683           80%                20%
 *     2                           708           95%                 5%
 *     3+                       13,744         99.9%              <0.1%
 *
 * 15,951 waits — 91.6% of all of them, and 86 hours of client latency in one
 * log tail — expired without ever reaching a slot. Those waits bought nothing:
 * no send was avoided, no 429 was prevented, and the request went out 20 s late.
 *
 * `inFlight <= limit` is "next in line": the request needs one release, not a
 * queue ahead of it to drain.
 */
export function nextInLine(inFlight: number, limit: number): boolean {
  return Number.isFinite(limit) && inFlight <= limit;
}

/** What one `admit()` call did, for the caller to log. Never an error. */
export interface AdmitResult {
  /** Wall time spent waiting (pacing + concurrency), by the gate's clock. */
  waitedMs: number;
  /** Echo of `AdmitOptions.short`. */
  short: boolean;
  /** A short request that skipped a wait a normal request would have taken. */
  bypassed: boolean;
  /** The concurrency wait was skipped because a slot could not reach this
   *  request in time (`nextInLine`). The request was sent at once, so the skip
   *  cost it no latency. */
  skipped: boolean;
  /** This account's in-flight count when the request arrived. */
  inFlight: number;
  /** Concurrency limit applied at this utilization (Infinity = gate off). */
  limit: number;
}

export interface ThrottleGate {
  /** Wait until this account may send. Never rejects. Never throws on expiry.
   *  Short requests (`opts.short`) return at once. */
  admit(accountId: string, util: number, opts?: AdmitOptions): Promise<AdmitResult>;
  /** Count a request as in flight for this account. */
  acquire(accountId: string): void;
  /** Remove one in-flight request for this account. Safe to call more than once. */
  release(accountId: string): void;
  inFlight(accountId: string): number;
  snapshot(): Record<string, number>;
}

export interface ThrottleGateDeps {
  /** Clock, default Date.now. */
  now?: () => number;
  /** Sleeper, default a setTimeout promise. */
  sleep?: (ms: number) => Promise<void>;
}

export function createThrottleGate(cfg: ThrottleConfig, deps?: ThrottleGateDeps): ThrottleGate {
  const now = deps?.now ?? ((): number => Date.now());
  const sleep = deps?.sleep ?? ((ms: number): Promise<void> => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const counts = new Map<string, number>();
  const nextSlot = new Map<string, number>();

  const inFlight = (accountId: string): number => counts.get(accountId) ?? 0;

  /**
   * Spend the pacing wait this request owes, and return how long that is.
   *
   * The reservation is written before the caller awaits it, so concurrent
   * callers for the same account stack up behind each other instead of all
   * reading the same stale slot.
   */
  const claimPacing = (accountId: string, interval: number): number => {
    if (interval <= 0) return 0;
    const t = now();
    const slot = Math.max(t, nextSlot.get(accountId) ?? 0);
    nextSlot.set(accountId, slot + interval);
    return Math.min(slot - t, cfg.maxWaitMs);
  };

  /**
   * Poll for a free concurrency slot, and say how long that took.
   *
   * Fails open: on expiry the request proceeds anyway, so the caller always has
   * a working path. Returns `skipped` when the request was not next in line and
   * the wait was refused up front — see `nextInLine` for the measurement behind
   * that rule.
   */
  const waitForSlot = async (accountId: string, limit: number): Promise<{ slotWaitMs: number; skipped: boolean }> => {
    if (!nextInLine(inFlight(accountId), limit)) return { slotWaitMs: 0, skipped: true };
    // The slot budget, never longer than the caller's overall wait budget.
    const budget = Math.min(cfg.slotWaitMs, cfg.maxWaitMs);
    let waited = 0;
    while (inFlight(accountId) >= limit) {
      const remaining = budget - waited;
      if (remaining <= 0 || cfg.pollMaxDelayMs <= 0) break;
      const slice = Math.min(cfg.pollMaxDelayMs, remaining);
      await sleep(slice);
      waited += slice;
    }
    return { slotWaitMs: waited, skipped: false };
  };

  return {
    inFlight,

    snapshot(): Record<string, number> {
      const out: Record<string, number> = {};
      for (const [id, n] of counts) out[id] = n;
      return out;
    },

    acquire(accountId: string): void {
      // Disabled means byte-identical to pre-throttle behavior — no counting at
      // all, so `snapshot()` stays empty and nothing observes a gate.
      if (!cfg.enabled) return;
      counts.set(accountId, inFlight(accountId) + 1);
    },

    release(accountId: string): void {
      if (!cfg.enabled) return;
      const n = inFlight(accountId);
      if (n <= 0) return;
      if (n === 1) counts.delete(accountId);
      else counts.set(accountId, n - 1);
    },

    async admit(accountId: string, util: number, opts?: AdmitOptions): Promise<AdmitResult> {
      const short = opts?.short === true;
      const entryInFlight = inFlight(accountId);

      // 1. Disabled — fully inert. No state touched, nothing awaited.
      if (!cfg.enabled) {
        return { waitedMs: 0, short, bypassed: false, skipped: false, inFlight: entryInFlight, limit: Number.POSITIVE_INFINITY };
      }

      const limit = cfg.perAccountMaxInFlight > 0 ? admissionLimit(util, cfg) : Number.POSITIVE_INFINITY;
      const interval = pacingIntervalMs(util, cfg);

      // 2. Short request — skip both waits. It reserves no pacing slot, so the
      //    normal requests queued behind it are not pushed back; it still
      //    counts as in flight once the caller acquires it.
      if (short) {
        const pacingWait = interval > 0 && (nextSlot.get(accountId) ?? 0) > now();
        const bypassed = pacingWait || entryInFlight >= limit;
        return { waitedMs: 0, short, bypassed, skipped: false, inFlight: entryInFlight, limit };
      }

      const startedAt = now();
      // Only a call that actually slept reports a wait: a clock tick during
      // synchronous work must not read as a throttle delay.
      let slept = false;

      // 3. Pacing.
      const pacingWait = claimPacing(accountId, interval);
      if (pacingWait > 0) {
        slept = true;
        await sleep(pacingWait);
      }

      // 4. Concurrency gate: poll for a slot, failing open on expiry.
      const slot = cfg.perAccountMaxInFlight > 0
        ? await waitForSlot(accountId, limit)
        : { slotWaitMs: 0, skipped: false };
      if (slot.slotWaitMs > 0) slept = true;

      return {
        waitedMs: slept ? Math.max(0, now() - startedAt) : 0,
        short, bypassed: false, skipped: slot.skipped, inFlight: entryInFlight, limit,
      };
    },
  };
}
