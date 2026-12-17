import type { LogEntry } from "../../../../src/proxy/stats";
import { num, secs } from "./format";
import { isNum } from "./health";
import type { Mark } from "./verdict";

export type { LogEntry };

export const LOG_ROWS = 20;

export interface LogFilter {
  account: string;
  model: string;
  errors: boolean;
  slow: boolean;
}

export const NO_FILTER: LogFilter = { account: "", model: "", errors: false, slow: false };

export interface LogRowView {
  key: string;
  time: string;
  account: string;
  event: Mark;
  model: string;
  status: { text: string; mark: Mark | null };
  duration: { text: string; mark: Mark | null; partial: boolean; title: string };
  speed: string;
  tokens: string;
  cache: string;
  session: string;
  sessionFull: string;
  details: string;
}

export interface LogsView {
  accounts: string[];
  models: string[];
  rows: LogRowView[];
  summary: string;
  empty: string | null;
  more: string | null;
}

const TYPES: Record<string, true> = { route: true, refresh: true, error: true };
const optStr = (v: unknown) => v === undefined || typeof v === "string";
const optNum = (v: unknown) => v === undefined || isNum(v);

function validEntry(x: unknown): x is LogEntry {
  if (!x || typeof x !== "object") return false;
  const l = x as Record<string, unknown>;
  return isNum(l.ts) && typeof l.accountId === "string" && typeof l.type === "string" && Object.prototype.hasOwnProperty.call(TYPES, l.type)
    && optStr(l.model) && optStr(l.details) && optStr(l.sessionId) && optStr(l.path)
    && optNum(l.statusCode) && optNum(l.durationMs) && optNum(l.totalMs)
    && optNum(l.inputTokens) && optNum(l.outputTokens) && optNum(l.cacheReadTokens) && optNum(l.cacheCreationTokens);
}

export function validLogs(v: unknown): LogEntry[] {
  return Array.isArray(v) ? v.filter(validEntry) : [];
}

export function isError(l: LogEntry): boolean {
  return !l.clientClosed && (l.type === "error" || (l.statusCode ?? 0) >= 400);
}

export function logKeys(sorted: LogEntry[]): string[] {
  const seen = new Map<string, number>();
  return sorted.map(l => {
    const base = `${l.ts}|${l.accountId}|${l.sessionId ?? ""}|${l.path ?? ""}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}#${n}` : base;
  });
}

function tokensText(l: LogEntry): string {
  const parts: string[] = [];
  if (l.inputTokens !== undefined) parts.push(`${num(l.inputTokens)} in`);
  if (l.outputTokens !== undefined) parts.push(`${num(l.outputTokens)} out`);
  if (l.cacheReadTokens) parts.push(`${num(l.cacheReadTokens)} cached`);
  return parts.join(" · ");
}

function cacheText(l: LogEntry): string {
  const read = l.cacheReadTokens ?? 0;
  const all = read + (l.cacheCreationTokens ?? 0) + (l.inputTokens ?? 0);
  if ((l.cacheReadTokens === undefined && l.cacheCreationTokens === undefined) || all <= 0) return "";
  return `${Math.round((read / all) * 100)}%`;
}

function eventOf(l: LogEntry): Mark {
  if (l.clientClosed) return { tone: "muted", glyph: "–", text: "client left" };
  if (l.type === "error") return { tone: "problem", glyph: "■", text: "error" };
  if (l.type === "refresh") return { tone: "muted", glyph: "↻", text: "refresh" };
  return { tone: "ok", glyph: "→", text: "route" };
}

function statusOf(l: LogEntry): LogRowView["status"] {
  if (!isNum(l.statusCode) || l.statusCode <= 0) return { text: "", mark: null };
  const mark: Mark | null = l.statusCode === 429 ? { tone: "watch", glyph: "▲", text: "rate limited" }
    : l.statusCode >= 400 ? { tone: "problem", glyph: "■", text: "failed" } : null;
  return { text: String(l.statusCode), mark };
}

function clock(tz: string | undefined) {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, ...(tz ? { timeZone: tz } : {}) });
}

function distinct(list: LogEntry[], key: (l: LogEntry) => string, current: string): string[] {
  const out = [...new Set(list.map(key).filter(Boolean))].sort();
  if (current && !out.includes(current)) out.push(current);
  return out;
}

export function logsView(raw: unknown, asked: LogFilter, p95: number | null, showAll: boolean, tz?: string, open: ReadonlySet<string> = new Set()): LogsView {
  const f = p95 === null ? { ...asked, slow: false } : asked;
  const all = validLogs(raw).slice().sort((a, b) => b.ts - a.ts);
  const keys = logKeys(all);
  const modelOf = (l: LogEntry) => (l.model && l.model !== "-" ? l.model : "");
  const slow = (l: LogEntry) => p95 !== null && isNum(l.totalMs) && l.totalMs > p95;
  const matched = all.map((l, i) => ({ l, key: keys[i] })).filter(({ l }) =>
    (!f.account || l.accountId === f.account) && (!f.model || l.model === f.model)
    && (!f.errors || isError(l)) && (!f.slow || slow(l)));
  const shown = showAll ? matched : matched.filter((x, i) => i < LOG_ROWS || open.has(x.key));
  const fmt = clock(tz);
  const rows = shown.map(({ l, key }): LogRowView => {
    const finished = isNum(l.totalMs);
    const late = slow(l);
    return {
      key,
      time: fmt.format(new Date(l.ts)),
      account: l.accountId,
      event: eventOf(l),
      model: modelOf(l),
      status: statusOf(l),
      duration: finished
        ? { text: secs(l.totalMs), mark: late ? { tone: "watch", glyph: "▲", text: "slow" } : null, partial: false,
          title: late && p95 !== null ? `Slower than the last hour's p95 (${secs(p95)})` : "" }
        : isNum(l.durationMs)
          ? { text: `headers ${secs(l.durationMs)}`, mark: null, partial: true,
            title: "Time until the response headers arrived; the response had not finished when this was read." }
          : { text: "", mark: null, partial: false, title: "" },
      speed: finished && (l.totalMs as number) > 0 && l.outputTokens ? `${Math.round(l.outputTokens / ((l.totalMs as number) / 1000))} tok/s` : "",
      tokens: tokensText(l),
      cache: cacheText(l),
      session: l.sessionId ? l.sessionId.slice(0, 8) : "",
      sessionFull: l.sessionId ?? "",
      details: l.details ?? "",
    };
  });
  const filtered = !!(f.account || f.model || f.errors || f.slow);
  return {
    accounts: distinct(all, l => l.accountId, f.account),
    models: distinct(all, modelOf, f.model),
    rows,
    summary: all.length === 0 ? "nothing yet"
      : filtered ? `${matched.length} of ${all.length} match · newest first` : "newest first · open a row for its details",
    empty: all.length > 0 && rows.length === 0 ? "No events match these filters." : null,
    more: matched.length > LOG_ROWS ? (showAll ? "Show fewer" : `Show all ${matched.length}`) : null,
  };
}
