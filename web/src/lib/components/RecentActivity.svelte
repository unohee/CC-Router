<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import * as Card from "$lib/components/ui/card";
  import { logsView, NO_FILTER, type LogFilter, type LogRowView } from "$lib/model/logs";
  import { cn } from "$lib/utils";
  import { TONE_TEXT } from "./tone";

  let { logs, p95, tz }: { logs: unknown; p95: number | null; tz: string | undefined } = $props();

  let filter: LogFilter = $state({ ...NO_FILTER });
  let showAll = $state(false);
  const open = new SvelteSet<string>();
  let width = $state(0);
  const wide = $derived(width >= 900);
  const view = $derived(logsView(logs, filter, p95, showAll, tz, open));

  $effect(() => {
    if (p95 === null && filter.slow) filter.slow = false;
  });

  const toggle = (key: string) => (open.has(key) ? open.delete(key) : open.add(key));
  const control = "h-8 rounded-sm border border-input bg-card px-2 text-[13px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:h-11";
  const detailsId = (i: number) => `logdet-${i}`;
</script>

{#snippet mark(m: LogRowView["event"] | null)}
  {#if m}<span class={cn("mr-1 inline-block w-[1em] text-center font-bold", TONE_TEXT[m.tone])} aria-hidden="true">{m.glyph}</span>{/if}
{/snippet}

{#snippet facts(r: LogRowView)}
  <dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[13px]">
    {#if r.tokens}<dt class="text-muted-foreground">Tokens</dt><dd class="m-0">{r.tokens}</dd>{/if}
    {#if r.cache}<dt class="text-muted-foreground">Cache share</dt><dd class="m-0">{r.cache}</dd>{/if}
    {#if r.sessionFull}<dt class="text-muted-foreground">Session</dt><dd class="m-0 font-mono text-[12px] break-all">{r.sessionFull}</dd>{/if}
    {#if r.duration.title}<dt class="text-muted-foreground">Duration</dt><dd class="m-0">{r.duration.text} — {r.duration.title}</dd>{/if}
    <dt class="text-muted-foreground">Details</dt><dd class="m-0 break-words whitespace-pre-wrap">{r.details || "—"}</dd>
  </dl>
{/snippet}

{#snippet opener(r: LogRowView, i: number)}
  <button
    type="button"
    class="inline-flex h-8 items-center gap-1 rounded-sm px-1 font-mono text-[12px] tabular-nums underline decoration-dotted underline-offset-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:h-11"
    aria-expanded={open.has(r.key)}
    aria-controls={open.has(r.key) ? detailsId(i) : undefined}
    onclick={() => toggle(r.key)}
  >
    <span aria-hidden="true" class="text-muted-foreground">{open.has(r.key) ? "▾" : "▸"}</span>{r.time}<span class="sr-only">, {r.account}, {r.event.text}: details</span>
  </button>
{/snippet}

<section id="logs" aria-labelledby="log-h">
  <Card.Root class="gap-3 py-4">
    <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
      <h2 id="log-h" class="m-0 text-[15px] font-semibold">Recent activity</h2>
      <span id="logsum" class="text-[12px] text-muted-foreground" role="status">{view.summary}</span>
    </Card.Header>
    <Card.Content class="flex flex-col gap-3 px-4">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]" role="group" aria-label="Filters">
        <label class="inline-flex items-center gap-2">Account
          <select id="faccount" class={control} bind:value={filter.account}>
            <option value="">All</option>
            {#each view.accounts as a (a)}<option value={a}>{a}</option>{/each}
          </select>
        </label>
        <label class="inline-flex min-w-0 items-center gap-2">Model
          <select id="fmodel" class={cn(control, "max-w-[14rem]")} bind:value={filter.model}>
            <option value="">All</option>
            {#each view.models as m (m)}<option value={m}>{m}</option>{/each}
          </select>
        </label>
        <label class="inline-flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
          <input id="ferr" type="checkbox" class="size-4 accent-foreground" bind:checked={filter.errors} /> Errors only
        </label>
        <label class="inline-flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
          <input id="fslow" type="checkbox" class="size-4 accent-foreground" bind:checked={filter.slow} disabled={p95 === null} /> Slower than p95
        </label>
      </div>

      <div bind:clientWidth={width} id="logwrap" data-layout={wide ? "table" : "list"}>
        {#if view.empty}
          <p id="logbody" class="m-0 text-[13px] text-muted-foreground">{view.empty}</p>
        {:else if view.rows.length && wide}
          <table class="w-full table-fixed border-collapse text-[13px]">
            <thead class="text-left text-[12px] text-muted-foreground">
              <tr class="border-b border-border">
                <th scope="col" class="w-[7.5rem] py-1.5 font-medium">Time</th>
                <th scope="col" class="w-[8%] py-1.5 font-medium">Account</th>
                <th scope="col" class="w-[9%] py-1.5 font-medium">Event</th>
                <th scope="col" class="w-[15%] py-1.5 font-medium">Model</th>
                <th scope="col" class="w-[6%] py-1.5 text-right font-medium">Status</th>
                <th scope="col" class="w-[10%] py-1.5 text-right font-medium">Duration</th>
                <th scope="col" class="w-[8%] py-1.5 text-right font-medium">Speed</th>
                <th scope="col" class="w-[6%] py-1.5 text-right font-medium">Cache</th>
                <th scope="col" class="w-[8%] py-1.5 pl-4 font-medium">Session</th>
                <th scope="col" class="py-1.5 pl-4 font-medium">Details</th>
              </tr>
            </thead>
            <tbody id="logbody">
              {#each view.rows as r, i (r.key)}
                <tr class={cn("border-b border-border align-middle", open.has(r.key) && "border-b-0 bg-muted/50")} data-key={r.key}>
                  <td class="py-0.5">{@render opener(r, i)}</td>
                  <td class="truncate">{r.account}</td>
                  <td class="whitespace-nowrap">{@render mark(r.event)}{r.event.text}</td>
                  <td class="truncate text-muted-foreground" title={r.model}>{r.model}</td>
                  <td class="text-right tabular-nums">{@render mark(r.status.mark)}{r.status.text}</td>
                  <td class="text-right tabular-nums" title={r.duration.title || undefined}>
                    {@render mark(r.duration.mark)}<span class={cn(r.duration.partial && "text-muted-foreground")}>{r.duration.text}</span>
                  </td>
                  <td class="text-right text-muted-foreground tabular-nums">{r.speed}</td>
                  <td class="text-right text-muted-foreground tabular-nums">{r.cache}</td>
                  <td class="truncate pl-4 font-mono text-[12px] text-muted-foreground" title={r.sessionFull || undefined}>{r.session}</td>
                  <td class="truncate pl-4 text-muted-foreground">{r.details}</td>
                </tr>
                {#if open.has(r.key)}
                  <tr id={detailsId(i)} class="border-b border-border bg-muted/50">
                    <td colspan="10" class="px-2 pt-1 pb-3">{@render facts(r)}</td>
                  </tr>
                {/if}
              {/each}
            </tbody>
          </table>
        {:else if view.rows.length}
          <ul id="logbody" class="m-0 flex list-none flex-col divide-y divide-border p-0">
            {#each view.rows as r, i (r.key)}
              <li class={cn("py-2", open.has(r.key) && "bg-muted/50")} data-key={r.key}>
                <div class="flex flex-wrap items-center gap-x-3 text-[13px]">
                  {@render opener(r, i)}
                  <span class="font-medium">{r.account}</span>
                  <span>{@render mark(r.event)}{r.event.text}</span>
                  {#if r.status.text}<span class="tabular-nums">{@render mark(r.status.mark)}{r.status.text}</span>{/if}
                </div>
                <p class="m-0 flex flex-wrap gap-x-3 pl-1 text-[12px] text-muted-foreground">
                  {#if r.model}<span class="max-w-full truncate">{r.model}</span>{/if}
                  {#if r.duration.text}<span class="tabular-nums">{@render mark(r.duration.mark)}{r.duration.text}</span>{/if}
                  {#if r.speed}<span class="tabular-nums">{r.speed}</span>{/if}
                  {#if r.cache}<span class="tabular-nums">cache {r.cache}</span>{/if}
                  {#if r.session}<span class="font-mono">{r.session}</span>{/if}
                </p>
                {#if open.has(r.key)}
                  <div id={detailsId(i)} class="mt-2 pl-1">{@render facts(r)}</div>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>

      {#if view.more}
        <button
          id="more"
          type="button"
          class="h-8 self-start rounded-sm border border-input bg-card px-3 text-[13px] hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:h-11"
          onclick={() => (showAll = !showAll)}
        >
          {view.more}
        </button>
      {/if}
    </Card.Content>
  </Card.Root>
</section>
