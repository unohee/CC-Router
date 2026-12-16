import { dur, num, rate, secs } from "./format";
import type { PerfStat, PerfView } from "./health";
import type { Mark } from "./verdict";

const ERR_LOUD = 0.05;

export function errMark(x: PerfStat): Mark | null {
  if (!x.errorRate || x.errorRate < ERR_LOUD) return null;
  return x.errors === x.rateLimited ? { tone: "watch", glyph: "▲", text: "mostly 429" } : { tone: "problem", glyph: "■", text: "errors" };
}

export interface Kpi {
  label: string;
  value: string | null;
  sub: string;
  tip: string;
}

export interface ModelPerfRow {
  model: string;
  requests: string;
  errors: string;
  mark: Mark | null;
  p50: string;
  p95: string;
  speed: string;
}

export interface PerfCardView {
  summary: string;
  kpis: Kpi[];
  models: ModelPerfRow[];
  empty: string | null;
}

const tokS = (x: number | null) => (x === null ? null : `${Math.round(x)} tok/s`);

export function perfCardView(p: PerfView | null): PerfCardView {
  if (!p) return { summary: "this router does not report it", kpis: [{ label: "Requests", value: null, sub: "", tip: "" }], models: [], empty: null };
  const x = p.pool;
  const errSub = x.requests === 0 ? ""
    : `${num(x.errors)} ${x.errors === 1 ? "error" : "errors"}${x.rateLimited > 0 ? ` · ${num(x.rateLimited)}× 429` : ""}`;
  const kpis: Kpi[] = [
    { label: "Requests", value: num(x.requests), sub: x.completed < x.requests ? `${num(x.completed)} finished` : "",
      tip: "Requests that reached an upstream in the last hour." },
    { label: "Error rate", value: x.errorRate === null ? null : rate(x.errorRate), sub: errSub,
      tip: "Status 400 and above, 429 included, and responses that failed partway. A client that hung up is not counted." },
    { label: "Finish p50", value: x.p50Ms === null ? null : secs(x.p50Ms), sub: "",
      tip: "Half of the finished requests took less than this, from request to the end of the response." },
    { label: "Finish p95", value: x.p95Ms === null ? null : secs(x.p95Ms), sub: "",
      tip: "One in twenty finished requests took longer than this." },
    { label: "Output speed", value: tokS(x.outputTokensPerSecond), sub: x.outputTokensPerSecond === null ? "" : "median, wait included",
      tip: "Output tokens divided by the whole response time, so the wait for the first token is included." },
  ];
  const names = Object.keys(p.models).sort((a, b) => p.models[b].requests - p.models[a].requests || (a < b ? -1 : 1));
  const models = names.map(m => {
    const r = p.models[m];
    return {
      model: m,
      requests: num(r.requests),
      errors: r.errors > 0 ? `${num(r.errors)} · ${rate(r.errorRate || 0)}` : "0",
      mark: errMark(r),
      p50: r.p50Ms === null ? "–" : secs(r.p50Ms),
      p95: r.p95Ms === null ? "–" : secs(r.p95Ms),
      speed: tokS(r.outputTokensPerSecond) ?? "–",
    };
  });
  return {
    summary: p.observedMs < p.windowMs ? `only ${dur(p.observedMs)} observed — the router restarted within the hour` : "rolling, kept in memory",
    kpis,
    models,
    empty: models.length === 0 ? "No requests in the last hour." : null,
  };
}
