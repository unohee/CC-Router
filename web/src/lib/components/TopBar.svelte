<script lang="ts">
  let { meta, updated }: { meta: string; updated: string } = $props();
</script>

<header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
  <div class="flex items-center gap-3">
    <svg class="size-7 shrink-0" viewBox="0 0 32 32" aria-hidden="true">
      <circle class="fill-none stroke-primary" cx="16" cy="16" r="12" stroke-width="2.5" />
      <path class="fill-primary" d="M16 4a12 12 0 0 1 0 24z" />
    </svg>
    <div>
      <h1 class="m-0 text-[20px] leading-tight font-[650] tracking-[-0.01em]">CC-Router</h1>
      <p class="m-0 text-[13px] text-muted-foreground">{meta}</p>
    </div>
  </div>
  <p id="updated" class="m-0 text-[12px] text-muted-foreground" aria-live="off">{updated}</p>
</header>
