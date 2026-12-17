<script lang="ts">
  import * as Card from "$lib/components/ui/card";
  import type { IncidentsView } from "$lib/model/history";
  import { cn } from "$lib/utils";

  let { view }: { view: IncidentsView } = $props();
</script>

<section aria-labelledby="inc-h" id="inccard">
  <Card.Root class="gap-3 py-4">
    <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
      <h3 id="inc-h" class="m-0 text-[15px] font-semibold">Incidents</h3>
      <span class="text-[12px] text-muted-foreground">last 1 · 7 · 30 days</span>
    </Card.Header>
    <Card.Content class="grid gap-x-8 gap-y-4 px-4 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <dl id="inclist" class="m-0 grid h-fit grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13px]">
        {#each view.facts as f (f.label)}
          <dt class="text-muted-foreground" title={f.title}>{f.label}</dt>
          <dd class="m-0 text-right whitespace-nowrap" title={f.title}>{f.value}</dd>
        {/each}
      </dl>
      <figure class="m-0 flex flex-col gap-2">
        <figcaption class="text-[12px] font-medium text-muted-foreground">Last {view.hours.length} hours, 429s and errors by hour</figcaption>
        <div id="inchours" class="flex h-14 items-end gap-[2px] border-b border-track-outline" role="img" aria-label={view.label}>
          {#each view.hours as h, i (i)}
            <span class={cn("block flex-1 rounded-t-[2px]", h.hit ? "bg-problem" : "bg-border")} style:height="{h.height}%" title={h.title}></span>
          {/each}
        </div>
      </figure>
    </Card.Content>
  </Card.Root>
</section>
