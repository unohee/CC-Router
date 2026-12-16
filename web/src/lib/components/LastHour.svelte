<script lang="ts">
  import type { LastHourView } from "$lib/model/accounts";
  import { cn } from "$lib/utils";
  import { TONE_TEXT } from "./tone";

  let { view }: { view: LastHourView } = $props();
</script>

{#if view.kind === "none"}
  <span class="text-muted-foreground">{view.text}</span>
{:else}
  <span class="block" title={view.title}>{view.requests}</span>
  <span class="block text-[12px] text-muted-foreground">
    {#if view.mark}<span class={cn("mr-1 font-bold", TONE_TEXT[view.mark.tone])} aria-hidden="true">{view.mark.glyph}</span>{/if}{view.errors}
  </span>
{/if}
