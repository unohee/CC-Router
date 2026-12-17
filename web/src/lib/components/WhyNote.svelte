<script lang="ts">
  import * as Popover from "$lib/components/ui/popover";

  let { text, why }: { text: string; why: string } = $props();
</script>

{#if why}
  <Popover.Root>
    <Popover.Trigger
      class="cursor-help rounded-sm text-muted-foreground underline decoration-dotted underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:py-2"
    >
      {text}
    </Popover.Trigger>
    <Popover.Content class="w-72 p-3 text-[12px] leading-snug" side="top">{why}</Popover.Content>
  </Popover.Root>
{:else}
  <span class="text-muted-foreground">{text}</span>
{/if}
