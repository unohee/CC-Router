<script lang="ts" generics="T extends string">
  import { cn } from "$lib/utils";

  let { label, options, value, onpick, id }: {
    label: string;
    options: { value: T; label: string }[];
    value: T;
    onpick: (v: T) => void;
    id: string;
  } = $props();
</script>

<div class="inline-flex gap-1" role="group" aria-label={label} {id}>
  {#each options as o (o.value)}
    <button
      type="button"
      id="{id}-{o.value}"
      aria-pressed={value === o.value}
      class={cn(
        "h-8 rounded-sm border px-3 text-[13px] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:h-11",
        value === o.value ? "border-foreground bg-foreground font-medium text-background" : "border-input bg-card text-foreground hover:bg-muted",
      )}
      onclick={() => onpick(o.value)}
    >
      {o.label}
    </button>
  {/each}
</div>
