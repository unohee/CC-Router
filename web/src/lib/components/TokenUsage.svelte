<script lang="ts">
  import * as Card from "$lib/components/ui/card";
  import { detailsView, historyFailure, incidentsView, modelsView, usageLine } from "$lib/model/history";
  import type { ActivitySeries, UsageHistory } from "$lib/state/usage.svelte";
  import ActivityCard from "./ActivityCard.svelte";
  import HeatmapCard from "./HeatmapCard.svelte";
  import IncidentsCard from "./IncidentsCard.svelte";
  import ShareList from "./ShareList.svelte";

  let { history, activity, now }: { history: UsageHistory; activity: ActivitySeries; now: number } = $props();

  const d = $derived(history.data);
  const models = $derived(d ? modelsView(d) : null);
  const details = $derived(d ? detailsView(d) : null);
  const incidents = $derived(d ? incidentsView(d.incidents, d.tz) : null);
</script>

<section id="usage" class="flex flex-col gap-4" aria-labelledby="use-h">
  <div class="flex flex-wrap items-baseline justify-between gap-x-4">
    <h2 id="use-h" class="m-0 text-[15px] font-semibold">Token usage</h2>
    {#if d}<span id="usesum" class="text-[12px] text-muted-foreground">{usageLine(d)}</span>{/if}
  </div>
  {#if history.failure}
    <p id="usestate" class="m-0 max-w-[70ch] rounded-lg border border-dashed border-track-outline bg-card px-4 py-3 text-[13px]" role="status">
      {historyFailure(history.failure, history.okAt, now)}
    </p>
  {/if}

  <ActivityCard {activity} {now} />

  {#if d && models && details}
    <HeatmapCard data={d} />
    <div class="grid gap-4 md:grid-cols-2">
      <section aria-labelledby="mod-h">
        <Card.Root class="h-full gap-3 py-4">
          <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
            <h3 id="mod-h" class="m-0 text-[15px] font-semibold">Models</h3>
            <span class="text-[12px] text-muted-foreground">last {models.windowDays} days, by tokens</span>
          </Card.Header>
          <Card.Content class="px-4"><ShareList id="mlist" rows={models.rows} empty={models.empty} /></Card.Content>
        </Card.Root>
      </section>
      <section aria-labelledby="det-h">
        <Card.Root class="h-full gap-3 py-4">
          <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
            <h3 id="det-h" class="m-0 text-[15px] font-semibold">Details</h3>
            <span class="text-[12px] text-muted-foreground">last {details.windowDays} days</span>
          </Card.Header>
          <Card.Content class="flex flex-col gap-3 px-4">
            <dl id="detlist" class="m-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13px]">
              {#each details.facts as f (f.label)}
                <dt class="text-muted-foreground" title={f.title}>{f.label}</dt>
                <dd class="m-0 text-right" title={f.title}>{f.value}</dd>
              {/each}
            </dl>
            <h4 class="m-0 text-[12px] font-medium text-muted-foreground">Token mix</h4>
            <ShareList id="mixlist" rows={details.mix} empty={details.mixEmpty} />
          </Card.Content>
        </Card.Root>
      </section>
    </div>
    {#if incidents}<IncidentsCard view={incidents} />{/if}
    <p class="m-0 max-w-[56ch] text-[12px] text-muted-foreground">
      History is kept by the router from the first run of this version; usage before that was never recorded. Counts cover responses the router could
      read usage from. Models are as requested. OpenAI rows recorded since 27 Oct 2026 split cached input out; earlier OpenAI rows count it inside
      input. Because the two cannot be told apart, the cache ratio covers Claude accounts only.
    </p>
  {/if}
</section>
