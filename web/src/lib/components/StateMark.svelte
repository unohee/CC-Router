<script lang="ts">
  import type { Mark } from "$lib/model/verdict";
  import { cn } from "$lib/utils";
  import { TONE_TEXT } from "./tone";

  let { mark, class: className = "" }: { mark: Mark; class?: string } = $props();
</script>

<span class={cn("inline-flex items-baseline gap-1.5", className)}>
  <span class={cn("w-[1em] shrink-0 text-center font-bold", TONE_TEXT[mark.tone])} aria-hidden="true">{mark.glyph}</span>
  <span>{mark.text}</span>
</span>
