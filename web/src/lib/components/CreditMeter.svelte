<script lang="ts">
  import type { FallbackRow } from "$lib/model/accounts";
  import { cn } from "$lib/utils";
  import { FILL_BG, TONE_TEXT } from "./tone";

  let { row }: { row: FallbackRow } = $props();
</script>

<div class="min-w-40">
  {#if row.meter}
    <div
      class="meter-track relative h-2 overflow-hidden rounded-full border border-track-outline bg-track"
      role="meter"
      aria-label="{row.id} {row.creditLabel.toLowerCase()}"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={row.meter.fillPct}
      aria-valuetext={row.meterText}
    >
      <div class={cn("meter-fill h-full rounded-full", FILL_BG[row.meter.fill])} style:width="{row.meter.fillPct}%"></div>
    </div>
  {:else if row.key === "ollama"}
    <div class="meter-track hatch h-2 rounded-full border border-dashed border-track-outline" role="img" aria-label="{row.id} {row.creditLabel.toLowerCase()}: {row.meterText}"></div>
  {/if}
  <div class={cn("flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px]", row.key === "ollama" && "mt-1.5")}>
    <span class="sr-only">{row.creditLabel}:</span>
    {#if row.headline}<strong class="text-[13px] font-semibold">{row.headline}</strong>{/if}
    {#each row.notes as note, i (i)}
      <span class={cn(note.tone ? TONE_TEXT[note.tone] : "text-muted-foreground")} title={note.title}>{note.text}</span>
    {/each}
  </div>
</div>
