<script lang="ts">
  let { reason, age }: { reason: string; age: string } = $props();
</script>

<div id="banner" class="outage flex items-baseline gap-3 rounded-lg border-2 border-problem bg-problem-wash px-4 py-3">
  <span class="font-bold text-problem" aria-hidden="true">■</span>
  <p class="m-0 max-w-[70ch]">
    <span role="alert">{reason}</span>
    {#if age}<span class="text-muted-foreground"> {age}</span>{/if}
  </p>
</div>
