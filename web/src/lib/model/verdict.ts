import type { AccountRung, PoolSeverity } from "./health";

export type Tone = "ok" | "watch" | "problem" | "muted";

export interface Mark {
  tone: Tone;
  glyph: string;
  text: string;
}

export const TONE_OF: Record<AccountRung, Tone> = { ok: "ok", watch: "watch", problem: "problem", off: "muted" };
export const GLYPH_OF: Record<AccountRung, string> = { ok: "✓", watch: "▲", problem: "■", off: "–" };

export interface StripView {
  level: "ok" | "watch" | "problem" | "unknown";
  tone: Tone;
  glyph: string;
  verdict: string;
  reasons: string[];
}

/** The verdict as the router decided it; this page never re-derives one. */
export function stripView(sev: PoolSeverity | null): StripView {
  if (!sev) {
    return { level: "unknown", tone: "muted", glyph: "?", verdict: "Status unknown", reasons: ["The router sent no status verdict."] };
  }
  return { level: sev.pool, tone: TONE_OF[sev.pool], glyph: GLYPH_OF[sev.pool], verdict: sev.headline, reasons: [...sev.reasons] };
}
