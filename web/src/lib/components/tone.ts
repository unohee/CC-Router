import type { Tone } from "$lib/model/verdict";

export const TONE_TEXT: Record<Tone, string> = {
  ok: "text-ok",
  watch: "text-watch-ink",
  problem: "text-problem",
  muted: "text-muted-foreground",
};

export const FILL_BG: Record<Tone | "normal", string> = {
  normal: "bg-primary",
  ok: "bg-primary",
  watch: "bg-watch",
  problem: "bg-problem",
  muted: "bg-muted-foreground",
};
