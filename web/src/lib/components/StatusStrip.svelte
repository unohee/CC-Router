<script lang="ts">
  import type { StripView } from "$lib/model/verdict";
  import { cn } from "$lib/utils";
  import { TONE_TEXT } from "./tone";

  let { view }: { view: StripView } = $props();

  const frame: Record<StripView["level"], string> = {
    ok: "border-border bg-card",
    unknown: "border-dashed border-track-outline bg-card",
    watch: "border-watch bg-watch-wash",
    problem: "border-problem bg-problem-wash",
  };
</script>

<section
  id="strip"
  class={cn("strip flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border px-4 py-3", frame[view.level])}
  data-level={view.level}
  aria-label="Pool status"
>
  <span class={cn("w-[1.1em] text-center text-base font-bold", TONE_TEXT[view.tone])} aria-hidden="true">{view.glyph}</span>
  <span class="text-[15px] font-semibold" role="status">{view.verdict}</span>
  {#if view.reasons.length > 0}
    <span class={cn("min-w-0", view.level === "problem" ? "text-foreground" : "text-muted-foreground")}>
      {view.reasons.join(" · ")}
    </span>
  {/if}
</section>
