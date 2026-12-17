<script lang="ts">
  import type { ShareRow } from "$lib/model/history";

  let { rows, empty, id }: { rows: ShareRow[]; empty: string | null; id: string } = $props();
</script>

<ul {id} class="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">
  {#if empty}
    <li class="text-muted-foreground">{empty}</li>
  {/if}
  {#each rows as r, i (i)}
    <li class="grid grid-cols-[minmax(0,1fr)_5rem_7.5rem] items-center gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_7.5rem]">
      <span class="min-w-0 truncate" title={r.title ?? r.name}>{r.name}</span>
      <div
        class="meter-track relative h-2 overflow-hidden rounded-full border border-track-outline bg-track"
        role="meter"
        aria-label={r.name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={r.valueNow}
      >
        <div class="meter-fill h-full rounded-full bg-primary" style:width="{r.width}%"></div>
      </div>
      <span class="text-right text-[12px] whitespace-nowrap text-muted-foreground">{r.value}</span>
    </li>
  {/each}
</ul>
