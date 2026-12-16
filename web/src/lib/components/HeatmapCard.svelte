<script lang="ts">
  import * as Card from "$lib/components/ui/card";
  import { heatmapView, nextDay, type HeatLevel, type UsageSummary } from "$lib/model/history";
  import { cn } from "$lib/utils";

  let { data }: { data: UsageSummary } = $props();

  const view = $derived(heatmapView(data));
  let picked = $state<string | null>(null);
  const index = $derived(picked === null ? -1 : view.squares.findIndex(s => s.date === picked));
  const info = $derived(index >= 0 ? view.squares[index].text : "Select a day, or focus the grid and use the arrow keys, for its breakdown.");

  const LEVEL: Record<HeatLevel, string> = {
    none: "border border-dashed border-track-outline bg-transparent",
    zero: "border border-track-outline bg-card",
    "1": "bg-heat-1",
    "2": "bg-heat-2",
    "3": "bg-heat-3",
    "4": "bg-heat-4",
  };

  function onkey(e: KeyboardEvent) {
    const next = nextDay(index < 0 ? view.squares.length - 1 : index, e.key, view.squares.length);
    if (next === null) return;
    e.preventDefault();
    picked = view.squares[next].date;
  }
  function onclick(e: MouseEvent) {
    const date = (e.target as HTMLElement).closest<HTMLElement>("[data-date]")?.dataset.date;
    if (date) picked = date;
  }
</script>

<section aria-labelledby="hm-h">
  <Card.Root class="gap-3 py-4">
    <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
      <h3 id="hm-h" class="m-0 text-[15px] font-semibold">Daily tokens</h3>
      <span class="text-[12px] text-muted-foreground">{view.summary}</span>
    </Card.Header>
    <Card.Content class="grid gap-x-8 gap-y-4 px-4 md:grid-cols-[auto_minmax(0,1fr)]">
      <div class="flex flex-col gap-2">
        <div class="grid grid-cols-[2rem_auto] gap-x-1">
          <div></div>
          <div class="heat-months grid h-4 text-[12px] text-muted-foreground" aria-hidden="true" style:grid-template-columns="repeat({view.weeks}, 1.1875rem)">
            {#each view.months as m (m.col)}
              <span class="whitespace-nowrap" style:grid-column-start={m.col}>{m.label}</span>
            {/each}
          </div>
          <div class="grid grid-rows-7 gap-[3px] text-[12px] leading-4 text-muted-foreground" aria-hidden="true">
            {#each view.weekdays as w (w.row)}
              <span style:grid-row-start={w.row}>{w.label}</span>
            {/each}
          </div>
          <div
            id="hmgrid"
            class="grid w-max grid-flow-col grid-rows-7 gap-[3px] rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            style:grid-template-columns="repeat({view.weeks}, 1rem)"
            role="listbox"
            aria-label="Daily token use, one square per day, oldest first. Arrow keys move a day or a week."
            aria-activedescendant={picked ? `day-${picked}` : undefined}
            tabindex="0"
            onkeydown={onkey}
            {onclick}
          >
            {#each view.squares as s (s.date)}
              <div
                class={cn("heat size-4 cursor-pointer rounded-[3px]", LEVEL[s.level], s.date === picked && "ring-2 ring-foreground ring-offset-1 ring-offset-card")}
                id="day-{s.date}"
                data-date={s.date}
                data-level={s.level}
                style:grid-column-start={s.col}
                style:grid-row-start={s.row}
                role="option"
                aria-selected={s.date === picked}
                aria-label={s.text}
                title={s.text}
              ></div>
            {/each}
          </div>
        </div>
        <p id="hminfo" class="m-0 max-w-[70ch] text-[13px] text-muted-foreground" aria-live="polite">{info}</p>
        <p class="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground" aria-hidden="true">
          <span class="inline-flex items-center gap-1"><i class="inline-block size-3 rounded-[3px] border border-dashed border-track-outline"></i>no data</span>
          <span class="inline-flex items-center gap-1"><i class="inline-block size-3 rounded-[3px] border border-track-outline bg-card"></i>none used</span>
          <span class="inline-flex items-center gap-1">less <i class="inline-block size-3 rounded-[3px] bg-heat-1"></i><i class="inline-block size-3 rounded-[3px] bg-heat-2"></i><i class="inline-block size-3 rounded-[3px] bg-heat-3"></i><i class="inline-block size-3 rounded-[3px] bg-heat-4"></i> more</span>
        </p>
      </div>
      <dl id="hmfacts" class="m-0 grid h-fit grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13px]">
        {#each view.facts as f (f.label)}
          <dt class="text-muted-foreground" title={f.title}>{f.label}</dt>
          <dd class="m-0 text-right" title={f.title}>{f.value}</dd>
        {/each}
      </dl>
    </Card.Content>
  </Card.Root>
</section>
