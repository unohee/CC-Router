/**
 * Token usage kept per hour and per model, so the dashboard can show history
 * that outlives a restart.
 *
 * `stats` only holds totals since the process started plus the last hundred
 * log entries, which is nothing a day-by-day view can be built from. This is the
 * missing layer: an additive store keyed by (hour, provider, model), pruned to a
 * fixed retention, small enough to rewrite whole.
 *
 * Hours are stored rather than days so that "which day" can be decided later,
 * in the viewer's own time zone. A day boundary baked in at write time would be
 * wrong for everyone not on the server's clock.
 */

import { PLACEMENT_REASONS, emptyPlacementCounts, type PlacementCounts, type PlacementReason } from "./seat-metrics.js";
import type { BridgeUsage } from "../protocol/openai-usage.js";

export type UsageProvider = "anthropic" | "openai" | "ollama" | "opengateway";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/**
 * Two days longer than the 90 the page shows. A viewer 14 hours ahead of UTC has
 * a local "90 days ago" midnight that is earlier than `now - 90d`, so keeping
 * exactly 90 would clip the oldest displayed day.
 */
export const RETENTION_DAYS = 92;
/** Distinct model names kept; later ones are folded into "other". */
export const MAX_MODELS = 32;

export const UNKNOWN_MODEL = "unknown";
export const OTHER_MODEL = "other";

export interface UsageSample {
  /** When the usage happened. Clamped into the retention window. */
  ts: number;
  provider: UsageProvider;
  /** Client-influenced, so untrusted: anything may arrive here. */
  model: unknown;
  /** Undefined means "not measured", which is not the same as 0. */
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheCreation?: number;
  /** Count one metered request. Set on exactly one of a request's records. */
  request?: boolean;
}

export interface UsageBucket {
  /** Start of the hour, epoch ms. */
  hour: number;
  provider: UsageProvider;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  requests: number;
}

/**
 * What went wrong in one hour, pool-wide: the supply side of the history.
 *
 * Kept per hour only (no provider, no model, no account): the question it
 * answers is "when did the pool struggle", and the open usage endpoint must not
 * carry account ids.
 */
export interface IncidentCounts {
  /** Upstream 5xx (529 included) and connection failures before an answer. */
  errors: number;
  /** Upstream 429s. */
  rateLimited: number;
  /** Requests the admission throttle held back, and for how long in total. */
  throttleWaits: number;
  throttleWaitMs: number;
  /** Short requests that skipped the throttle's wait. */
  throttleBypass: number;
}

export interface IncidentBucket extends IncidentCounts {
  /** Start of the hour, epoch ms. */
  hour: number;
}

export interface IncidentSample extends Partial<IncidentCounts> {
  /** When it happened. Clamped into the retention window. */
  ts: number;
}

export const INCIDENT_FIELDS: ReadonlyArray<keyof IncidentCounts> = [
  "errors", "rateLimited", "throttleWaits", "throttleWaitMs", "throttleBypass",
];

/**
 * On-disk shape. Rows are tuples to keep the file small.
 *
 * `incidents` was added later without bumping `version`: a router rolled back
 * to a build that predates it still reads the file (and drops only the
 * incidents), where a new version number would make it discard the whole
 * history.
 */
export interface UsageFile {
  version: 1;
  /** First time anything was recorded; never pruned. Null until then. */
  since: number | null;
  rows: Array<[
    hourSec: number, provider: UsageProvider, model: string,
    input: number, output: number, cacheRead: number, cacheCreation: number, requests: number,
  ]>;
  incidents?: Array<[
    hourSec: number, errors: number, rateLimited: number,
    throttleWaits: number, throttleWaitMs: number, throttleBypass: number,
  ]>;
  /** Session placements per hour, in PLACEMENT_REASONS order. Added like
   *  `incidents`, without a version bump, for the same reason. */
  placements?: Array<[hourSec: number, ...counts: number[]]>;
}

/** Session placements in one hour, pool-wide, by reason. */
export interface PlacementBucket extends PlacementCounts {
  /** Start of the hour, epoch ms. */
  hour: number;
}

/**
 * A model name that is safe to store, key on and print.
 *
 * It arrives from request bodies, and a plain-object lookup upstream can even
 * hand back a function for a name like "constructor". Anything that is not a
 * non-empty string becomes "unknown"; the rest is cut to one bounded, printable
 * line.
 */
export function sanitizeModel(raw: unknown): string {
  if (typeof raw !== "string") return UNKNOWN_MODEL;
  const cleaned = raw.trim().replace(/[^\x20-\x7e]/g, "?").slice(0, 80);
  return cleaned === "" || cleaned === "-" ? UNKNOWN_MODEL : cleaned;
}

/** A usable count: finite, non-negative, whole. Everything else is 0. */
function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function isProvider(value: unknown): value is UsageProvider {
  return value === "anthropic" || value === "openai" || value === "ollama" || value === "opengateway";
}

export interface UsageHistoryOptions {
  now?: () => number;
  retentionDays?: number;
  maxModels?: number;
}

export class UsageHistory {
  private readonly now: () => number;
  private readonly retentionMs: number;
  private readonly maxModels: number;
  // Maps only: model names are untrusted, and an object keyed by "__proto__"
  // would not behave.
  private readonly byKey = new Map<string, UsageBucket>();
  private readonly models = new Set<string>();
  private readonly incidentByHour = new Map<number, IncidentBucket>();
  private readonly placementByHour = new Map<number, PlacementBucket>();
  private firstSeen: number | null = null;
  private isDirty = false;
  private lastPruneHour = -Infinity;

  constructor(opts: UsageHistoryOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.retentionMs = (opts.retentionDays ?? RETENTION_DAYS) * DAY_MS;
    this.maxModels = opts.maxModels ?? MAX_MODELS;
  }

  get since(): number | null { return this.firstSeen; }
  get dirty(): boolean { return this.isDirty; }

  /** Add one sample. Safe to call with anything: bad numbers count as 0. */
  record(sample: UsageSample): void {
    const unmeasured = sample.input === undefined && sample.output === undefined
      && sample.cacheRead === undefined && sample.cacheCreation === undefined;
    // A response whose usage could not be read must not leave a bucket behind:
    // that would turn "not measured" into a recorded zero.
    if (unmeasured && !sample.request) return;
    if (!isProvider(sample.provider)) return;

    const now = this.now();
    const ts = Number.isFinite(sample.ts) ? Math.min(Math.max(sample.ts, now - this.retentionMs), now) : now;
    const hour = Math.floor(ts / HOUR_MS) * HOUR_MS;
    const bucket = this.bucketFor(hour, sample.provider, this.modelKey(sanitizeModel(sample.model)));

    bucket.input += count(sample.input);
    bucket.output += count(sample.output);
    bucket.cacheRead += count(sample.cacheRead);
    bucket.cacheCreation += count(sample.cacheCreation);
    if (sample.request) bucket.requests += 1;

    if (this.firstSeen === null || ts < this.firstSeen) this.firstSeen = ts;
    this.isDirty = true;
    if (hour > this.lastPruneHour) this.prune();
  }

  /** A copy, so callers cannot mutate the store through it. */
  buckets(): UsageBucket[] {
    return [...this.byKey.values()].map(b => ({ ...b }));
  }

  /**
   * Add one incident. Bad numbers count as 0, and a sample that adds nothing
   * leaves no bucket behind (an hour with no row reads as a quiet hour anyway).
   *
   * `since` is not moved: it marks when token usage began to be recorded, and
   * the page uses it to tell "no data" from "nothing used".
   */
  recordIncident(sample: IncidentSample): void {
    const add = INCIDENT_FIELDS.map(f => count(sample[f]));
    if (add.every(n => n === 0)) return;
    const now = this.now();
    const ts = Number.isFinite(sample.ts) ? Math.min(Math.max(sample.ts, now - this.retentionMs), now) : now;
    const hour = Math.floor(ts / HOUR_MS) * HOUR_MS;
    const bucket = this.incidentBucketFor(hour);
    INCIDENT_FIELDS.forEach((f, i) => { bucket[f] += add[i]; });
    this.isDirty = true;
    if (hour > this.lastPruneHour) this.prune();
  }

  /**
   * Count one session placement (a first pin, or a move with its reason).
   * Unknown reasons are ignored.
   */
  recordPlacement(reason: PlacementReason, ts: number = this.now()): void {
    if (!PLACEMENT_REASONS.includes(reason)) return;
    const now = this.now();
    const at = Number.isFinite(ts) ? Math.min(Math.max(ts, now - this.retentionMs), now) : now;
    const hour = Math.floor(at / HOUR_MS) * HOUR_MS;
    this.placementBucketFor(hour)[reason] += 1;
    this.isDirty = true;
    if (hour > this.lastPruneHour) this.prune();
  }

  /** A copy, so callers cannot mutate the store through it. */
  placements(): PlacementBucket[] {
    return [...this.placementByHour.values()].map(b => ({ ...b }));
  }

  /** Placements summed over the hours that overlap the last `ms` (whole hours). */
  placementTotals(ms: number): PlacementCounts {
    const from = Math.floor((this.now() - ms) / HOUR_MS) * HOUR_MS;
    const out = emptyPlacementCounts();
    for (const b of this.placementByHour.values()) {
      if (b.hour < from) continue;
      for (const r of PLACEMENT_REASONS) out[r] += b[r];
    }
    return out;
  }

  /** A copy, so callers cannot mutate the store through it. */
  incidents(): IncidentBucket[] {
    return [...this.incidentByHour.values()].map(b => ({ ...b }));
  }

  /** Drop buckets that have aged out. Returns how many went. */
  prune(): number {
    const now = this.now();
    this.lastPruneHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    const cutoff = now - this.retentionMs;
    let removed = 0;
    for (const [key, b] of this.byKey) {
      if (b.hour + HOUR_MS <= cutoff) { this.byKey.delete(key); removed++; }
    }
    for (const [hour] of this.incidentByHour) {
      if (hour + HOUR_MS <= cutoff) { this.incidentByHour.delete(hour); removed++; }
    }
    for (const [hour] of this.placementByHour) {
      if (hour + HOUR_MS <= cutoff) { this.placementByHour.delete(hour); removed++; }
    }
    if (removed > 0) {
      this.models.clear();
      for (const b of this.byKey.values()) this.trackModel(b.model);
      this.isDirty = true;
    }
    return removed;
  }

  toFile(): UsageFile {
    const rows = [...this.byKey.values()]
      .sort((a, b) => a.hour - b.hour || (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0) || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0))
      .map(b => [b.hour / 1000, b.provider, b.model, b.input, b.output, b.cacheRead, b.cacheCreation, b.requests] as UsageFile["rows"][number]);
    const incidents = [...this.incidentByHour.values()]
      .sort((a, b) => a.hour - b.hour)
      .map(b => [b.hour / 1000, b.errors, b.rateLimited, b.throttleWaits, b.throttleWaitMs, b.throttleBypass] as NonNullable<UsageFile["incidents"]>[number]);
    const placements = [...this.placementByHour.values()]
      .sort((a, b) => a.hour - b.hour)
      .map(b => [b.hour / 1000, ...PLACEMENT_REASONS.map(r => b[r])] as NonNullable<UsageFile["placements"]>[number]);
    return { version: 1, since: this.firstSeen, rows, incidents, placements };
  }

  /** Call only after the snapshot reached disk; a failed write must stay dirty. */
  markClean(): void { this.isDirty = false; }

  /**
   * Merge a file into the store. False when the file is not a usage file at
   * all, in which case nothing was taken. Individual rows that are malformed are
   * skipped rather than failing the whole history.
   */
  restore(raw: unknown): boolean {
    if (typeof raw !== "object" || raw === null) return false;
    const file = raw as { version?: unknown; since?: unknown; rows?: unknown; incidents?: unknown; placements?: unknown };
    if (file.version !== 1 || !Array.isArray(file.rows)) return false;

    for (const row of file.rows as unknown[]) {
      if (!Array.isArray(row) || row.length !== 8) continue;
      const [hourSec, provider, model, input, output, cacheRead, cacheCreation, requests] = row as unknown[];
      if (typeof hourSec !== "number" || !Number.isFinite(hourSec) || !isProvider(provider)) continue;
      const hour = Math.floor(hourSec * 1000 / HOUR_MS) * HOUR_MS;
      const b = this.bucketFor(hour, provider, this.modelKey(sanitizeModel(model)));
      b.input += count(input);
      b.output += count(output);
      b.cacheRead += count(cacheRead);
      b.cacheCreation += count(cacheCreation);
      b.requests += count(requests);
    }
    // Absent in files written before incidents were kept: those load with none.
    if (Array.isArray(file.incidents)) {
      for (const row of file.incidents as unknown[]) {
        if (!Array.isArray(row) || row.length !== 1 + INCIDENT_FIELDS.length) continue;
        const [hourSec, ...values] = row as unknown[];
        if (typeof hourSec !== "number" || !Number.isFinite(hourSec)) continue;
        const b = this.incidentBucketFor(Math.floor(hourSec * 1000 / HOUR_MS) * HOUR_MS);
        INCIDENT_FIELDS.forEach((f, i) => { b[f] += count(values[i]); });
      }
    }
    // Absent in files written before placements were counted.
    if (Array.isArray(file.placements)) {
      for (const row of file.placements as unknown[]) {
        if (!Array.isArray(row) || row.length !== 1 + PLACEMENT_REASONS.length) continue;
        const [hourSec, ...values] = row as unknown[];
        if (typeof hourSec !== "number" || !Number.isFinite(hourSec)) continue;
        const b = this.placementBucketFor(Math.floor(hourSec * 1000 / HOUR_MS) * HOUR_MS);
        PLACEMENT_REASONS.forEach((r, i) => { b[r] += count(values[i]); });
      }
    }
    if (typeof file.since === "number" && Number.isFinite(file.since)
      && (this.firstSeen === null || file.since < this.firstSeen)) {
      this.firstSeen = file.since;
    }
    // The dirty flag is left alone on purpose: what was merged is already on disk,
    // but anything recorded before the merge is not, and must still be saved.
    this.prune();
    return true;
  }

  private bucketFor(hour: number, provider: UsageProvider, model: string): UsageBucket {
    const key = `${hour}|${provider}|${model}`;
    let bucket = this.byKey.get(key);
    if (!bucket) {
      bucket = { hour, provider, model, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, requests: 0 };
      this.byKey.set(key, bucket);
      this.trackModel(model);
    }
    return bucket;
  }

  private placementBucketFor(hour: number): PlacementBucket {
    let bucket = this.placementByHour.get(hour);
    if (!bucket) {
      bucket = { hour, ...emptyPlacementCounts() };
      this.placementByHour.set(hour, bucket);
    }
    return bucket;
  }

  private incidentBucketFor(hour: number): IncidentBucket {
    let bucket = this.incidentByHour.get(hour);
    if (!bucket) {
      bucket = { hour, errors: 0, rateLimited: 0, throttleWaits: 0, throttleWaitMs: 0, throttleBypass: 0 };
      this.incidentByHour.set(hour, bucket);
    }
    return bucket;
  }

  /** Count real model names only; "unknown" and "other" are not subject to the cap. */
  private trackModel(model: string): void {
    if (model !== UNKNOWN_MODEL && model !== OTHER_MODEL) this.models.add(model);
  }

  /** The name to key on: a new name past the cap is folded into "other". */
  private modelKey(model: string): string {
    if (model === UNKNOWN_MODEL || model === OTHER_MODEL || this.models.has(model)) return model;
    return this.models.size >= this.maxModels ? OTHER_MODEL : model;
  }
}

/**
 * The sample for one OpenAI response, or null when it reported no usage.
 *
 * The bridge has already split inclusive OpenAI input into fresh input and
 * cache reads. Preserve the optional reading without inventing a measured zero.
 * Historical rows recorded before this split cannot be backfilled.
 */
export function openAISample(
  usage: BridgeUsage | undefined,
  model: unknown,
  ts: number,
): UsageSample | null {
  if (!usage) return null;
  return { ts, provider: "openai", model, input: usage.input_tokens, output: usage.output_tokens,
    ...(usage.cache_read_input_tokens !== undefined ? { cacheRead: usage.cache_read_input_tokens } : {}), request: true };
}

/**
 * A request answered by the Ollama fallback, as a usage-history sample.
 *
 * Its own provider, so these tokens are never counted against a Claude account
 * or read as OpenAI traffic. Provider-reported cache reads are preserved.
 */
export function ollamaSample(
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined,
  model: unknown,
  ts: number,
): UsageSample | null {
  if (!usage) return null;
  return {
    ts, provider: "ollama", model, input: usage.input_tokens, output: usage.output_tokens,
    cacheRead: usage.cache_read_input_tokens, cacheCreation: usage.cache_creation_input_tokens,
    request: true,
  };
}

/** A request answered by the OpenGateway fallback; its own provider, like Ollama's. */
export function openGatewaySample(
  usage: Parameters<typeof ollamaSample>[0],
  model: unknown,
  ts: number,
): UsageSample | null {
  const sample = ollamaSample(usage, model, ts);
  return sample ? { ...sample, provider: "opengateway" } : null;
}

/** The process-wide store the proxy records into and the usage endpoint reads. */
export const usageHistory = new UsageHistory();
