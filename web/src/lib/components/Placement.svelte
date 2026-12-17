<script lang="ts">
  import type { PlacementView } from "$lib/model/accounts";

  let { view }: { view: PlacementView } = $props();
</script>

{#if view.kind === "none"}
  <span class="text-muted-foreground">{view.text}</span>
{:else}
  <span class="block" title={view.headTitle}>{view.head}</span>
  <span class="block text-[12px] text-muted-foreground" title={view.subTitle}>{view.sub}</span>
{/if}
