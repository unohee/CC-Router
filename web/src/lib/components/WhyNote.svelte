<script lang="ts">
  import * as Tooltip from "$lib/components/ui/tooltip";

  let { text, why }: { text: string; why: string } = $props();
</script>

{#if why}
  <Tooltip.Root>
    <Tooltip.Trigger
      class="cursor-help rounded-sm text-muted-foreground underline decoration-dotted underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
    >
      {text}
    </Tooltip.Trigger>
    <Tooltip.Content class="max-w-72 text-[12px] leading-snug">{why}</Tooltip.Content>
  </Tooltip.Root>
{:else}
  <span class="text-muted-foreground">{text}</span>
{/if}
