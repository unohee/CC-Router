import type { Swatch } from "$lib/model/activity";

/** Spelled out so the Tailwind compiler sees every class. */
const FILL = ["fill-muted-foreground", "fill-chart-1", "fill-chart-2", "fill-chart-3", "fill-chart-4", "fill-chart-5", "fill-chart-6", "fill-chart-7", "fill-chart-8"];

export function swatchFill(s: Swatch): string {
  return FILL[s.color] ?? FILL[0];
}

export function swatchPaint(s: Swatch): string | undefined {
  return s.pattern ? `url(#${s.pattern})` : undefined;
}
