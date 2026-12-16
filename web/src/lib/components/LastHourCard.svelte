<script lang="ts">
  import * as Card from "$lib/components/ui/card";
  import * as Table from "$lib/components/ui/table";
  import type { PerfCardView } from "$lib/model/lasthour";
  import { cn } from "$lib/utils";
  import { TONE_TEXT } from "./tone";

  let { view }: { view: PerfCardView } = $props();
  let width = $state(0);
  const wide = $derived(width >= 640);
</script>

<section id="perf" aria-labelledby="perf-h">
  <Card.Root class="gap-3 py-4">
    <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
      <h2 id="perf-h" class="m-0 text-[15px] font-semibold">Last hour</h2>
      <span id="perfsum" class="text-[12px] text-muted-foreground">{view.summary}</span>
    </Card.Header>
    <Card.Content class="flex flex-col gap-4 px-4">
      <dl id="kpis" class="m-0 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
        {#each view.kpis as k (k.label)}
          <div class="flex flex-col gap-0.5 border-l-2 border-border pl-3" title={k.tip || undefined} data-na={k.value === null ? "true" : undefined}>
            <dt class="text-[12px] text-muted-foreground">{k.label}</dt>
            {#if k.value === null}
              <dd class="m-0 text-[15px] leading-7 text-muted-foreground italic">no reading</dd>
            {:else}
              <dd class="m-0 text-[20px] leading-7 font-semibold tabular-nums">{k.value}</dd>
            {/if}
            {#if k.sub}<dd class="m-0 text-[12px] text-muted-foreground">{k.sub}</dd>{/if}
          </div>
        {/each}
      </dl>

      <div bind:clientWidth={width} id="perfmodels" data-layout={wide ? "table" : "list"}>
        {#if view.empty}
          <p id="perfbody" class="m-0 text-[13px] text-muted-foreground">{view.empty}</p>
        {:else if view.models.length && wide}
          <Table.Root>
            <Table.Header>
              <Table.Row>
                <Table.Head>Model</Table.Head>
                <Table.Head class="text-right">Requests</Table.Head>
                <Table.Head class="text-right">Errors</Table.Head>
                <Table.Head class="text-right">Finish p50</Table.Head>
                <Table.Head class="text-right">Finish p95</Table.Head>
                <Table.Head class="text-right">Output speed</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body id="perfbody">
              {#each view.models as m (m.model)}
                <Table.Row class="hover:bg-transparent">
                  <Table.Cell class="max-w-0 truncate" title={m.model}>{m.model}</Table.Cell>
                  <Table.Cell class="text-right tabular-nums">{m.requests}</Table.Cell>
                  <Table.Cell class="text-right tabular-nums">
                    {#if m.mark}<span class={cn("mr-1 font-bold", TONE_TEXT[m.mark.tone])} aria-hidden="true">{m.mark.glyph}</span><span class="sr-only">{m.mark.text}: </span>{/if}{m.errors}
                  </Table.Cell>
                  <Table.Cell class="text-right tabular-nums">{m.p50}</Table.Cell>
                  <Table.Cell class="text-right tabular-nums">{m.p95}</Table.Cell>
                  <Table.Cell class="text-right tabular-nums">{m.speed}</Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        {:else if view.models.length}
          <ul id="perfbody" class="m-0 flex list-none flex-col divide-y divide-border p-0">
            {#each view.models as m (m.model)}
              <li class="py-2.5 first:pt-0 last:pb-0">
                <p class="m-0 truncate text-[13px] font-medium" title={m.model}>{m.model}</p>
                <dl class="mt-1 grid grid-cols-3 gap-x-3 gap-y-1 text-[13px]">
                  <div><dt class="text-[12px] text-muted-foreground">Requests</dt><dd class="m-0 tabular-nums">{m.requests}</dd></div>
                  <div>
                    <dt class="text-[12px] text-muted-foreground">Errors</dt>
                    <dd class="m-0 tabular-nums">
                      {#if m.mark}<span class={cn("mr-1 font-bold", TONE_TEXT[m.mark.tone])} aria-hidden="true">{m.mark.glyph}</span><span class="sr-only">{m.mark.text}: </span>{/if}{m.errors}
                    </dd>
                  </div>
                  <div><dt class="text-[12px] text-muted-foreground">Speed</dt><dd class="m-0 tabular-nums">{m.speed}</dd></div>
                  <div><dt class="text-[12px] text-muted-foreground">Finish p50</dt><dd class="m-0 tabular-nums">{m.p50}</dd></div>
                  <div><dt class="text-[12px] text-muted-foreground">Finish p95</dt><dd class="m-0 tabular-nums">{m.p95}</dd></div>
                </dl>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </Card.Content>
  </Card.Root>
</section>
