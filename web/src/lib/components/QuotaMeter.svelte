<script lang="ts">
  import type { WindowView } from "$lib/model/windows";
  import { cn } from "$lib/utils";
  import StateMark from "./StateMark.svelte";
  import { FILL_BG } from "./tone";
  import WhyNote from "./WhyNote.svelte";

  let { view, owner }: { view: WindowView; owner: string } = $props();
  const name = $derived(`${owner} ${view.label} window`);
</script>

<div class="min-w-40" data-window={view.label}>
  {#if view.kind === "reading"}
    <div
      class="meter-track relative h-2 overflow-hidden rounded-full border border-track-outline bg-track"
      role="meter"
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={view.fillPct}
      aria-valuetext={view.ariaText}
    >
      <div class={cn("meter-fill h-full rounded-full", FILL_BG[view.fill])} style:width="{view.fillPct}%"></div>
      {#if view.capPct !== null}
        <div class="meter-cap absolute inset-y-0 w-0.5 bg-foreground" style:left="calc({view.capPct}% - 1px)"></div>
      {/if}
    </div>
    <div class="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px]">
      <strong class="text-[13px] font-semibold text-foreground">{view.pct}%</strong>
      {#if view.mark}<StateMark mark={view.mark} class="text-muted-foreground" />{/if}
      {#each view.notes as note (note.text)}
        {#if note.title}
          <WhyNote text={note.text} why={note.title} />
        {:else}
          <span class="text-muted-foreground">{note.text}</span>
        {/if}
      {/each}
    </div>
  {:else}
    <div
      class="meter-track hatch relative h-2 rounded-full border border-dashed border-track-outline"
      role="img"
      aria-label="{name}: {view.note}"
    >
      {#if view.capPct !== null}
        <div class="meter-cap absolute inset-y-0 w-0.5 bg-foreground" style:left="calc({view.capPct}% - 1px)"></div>
      {/if}
    </div>
    <div class="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[12px]">
      <WhyNote text={view.note} why={view.why} />
      {#if view.capPct !== null}<span class="text-muted-foreground">cap {view.capPct}%</span>{/if}
    </div>
  {/if}
</div>
