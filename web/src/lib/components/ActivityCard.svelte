<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import {
    chartGeometry, hint, legendRows, METRIC_KEYS, METRICS, nextPoint, paceInsight, pointText, RANGE_KEYS, SlotMap, tableView,
    totalsLine, trendInsight,
    type Metric, type SeriesRange,
  } from "$lib/model/activity";
  import { dur } from "$lib/model/format";
  import type { ActivitySeries } from "$lib/state/usage.svelte";
  import { cn } from "$lib/utils";
  import Segmented from "./Segmented.svelte";
  import { TONE_TEXT } from "./tone";
  import { swatchFill, swatchPaint } from "./swatch";

  let { activity, now }: { activity: ActivitySeries; now: number } = $props();

  const slots = new SlotMap();
  let width = $state(0);
  let selected = $state<number | null>(null);
  let showTable = $state(false);

  const d = $derived(activity.data && activity.data.range === activity.range ? activity.data : null);
  const geo = $derived(d ? chartGeometry(d, activity.metric, slots, width) : null);
  const legend = $derived(d ? legendRows(d, activity.metric, slots) : []);
  const table = $derived(d && showTable ? tableView(d, activity.metric) : null);
  const index = $derived(d && selected !== null ? d.points.findIndex(p => p.start === selected) : -1);
  const info = $derived(d ? (index >= 0 ? pointText(d, index, activity.metric) : hint(d)) : "");
  const totals = $derived(d ? totalsLine(d) : null);
  const pace = $derived(d ? paceInsight(d, activity.metric) : null);
  const trend = $derived(d ? trendInsight(d, activity.metric) : null);

  const rangeOptions = RANGE_KEYS.map(r => ({ value: r, label: r }));
  const metricOptions = METRIC_KEYS.map(m => ({ value: m, label: m === "requests" ? "Requests" : m === "output" ? "Output tokens" : "All tokens" }));

  function pick(i: number) {
    if (!d) return;
    selected = d.points[Math.max(0, Math.min(d.points.length - 1, i))].start;
  }
  function atPointer(e: PointerEvent | MouseEvent) {
    if (!geo) return;
    const svg = e.currentTarget as SVGSVGElement;
    const r = svg.getBoundingClientRect();
    const px = (e.clientX - r.left) * (geo.width / (r.width || geo.width));
    pick(Math.floor((px - geo.left) / geo.slot));
  }
  function onkey(e: KeyboardEvent) {
    if (!d) return;
    const next = nextPoint(index, e.key, d.points.length);
    if (next === null) return;
    e.preventDefault();
    pick(next);
  }
  function setRange(r: SeriesRange) {
    selected = null;
    activity.setRange(r);
  }
  function setMetric(m: Metric) {
    activity.metric = m;
  }
</script>

<section aria-labelledby="act-h">
  <Card.Root class="gap-3 py-4">
    <Card.Header class="flex flex-wrap items-center justify-between gap-3 px-4">
      <h3 id="act-h" class="m-0 text-[15px] font-semibold">Activity</h3>
      <div class="flex flex-wrap gap-2">
        <Segmented id="range" label="Range" options={rangeOptions} value={activity.range} onpick={setRange} />
        <Segmented id="measure" label="Measure" options={metricOptions} value={activity.metric} onpick={setMetric} />
      </div>
    </Card.Header>
    <Card.Content class="flex flex-col gap-3 px-4">
      {#if activity.failure}
        <p id="actstate" class="m-0 max-w-[70ch] text-[13px]" role="status">
          The activity chart is unavailable ({activity.failure}).{activity.okAt ? ` Showing data from ${dur(now - activity.okAt)} ago.` : ""}
        </p>
      {/if}
      {#if totals}
        <p id="acttot" class="m-0 text-[13px] text-muted-foreground"><strong class="font-semibold text-foreground">{totals.lead}</strong> · {totals.rest}</p>
        {#if pace || trend}
          <div id="actpace" class="flex flex-col gap-1 text-[13px]">
            {#if pace}
              <p class="m-0" title={pace.title}>
                <span class={cn("mr-1 font-bold", TONE_TEXT[pace.tone])} aria-hidden="true">{pace.tone === "ok" ? "–" : pace.tone === "watch" ? "▲" : "■"}</span>{pace.text}
              </p>
            {/if}
            {#if trend}<p class="m-0 text-muted-foreground">{trend.text}</p>{/if}
          </div>
        {/if}
      {:else if !activity.failure}
        <p class="m-0 text-[13px] text-muted-foreground" aria-busy="true">Loading the {activity.range} series…</p>
      {/if}
      {#if d && geo}
        <div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <div class="min-w-0 overflow-x-auto" bind:clientWidth={width} id="chartbox">
            <svg
              class="chart block outline-none focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
              width={geo.width}
              height={geo.height}
              viewBox="0 0 {geo.width} {geo.height}"
              tabindex="0"
              role="slider"
              aria-roledescription="chart"
              aria-label={geo.aria}
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={d.points.length - 1}
              aria-valuenow={index >= 0 ? index : d.points.length - 1}
              aria-valuetext={index >= 0 ? info : pointText(d, d.points.length - 1, activity.metric)}
              onpointermove={atPointer}
              onclick={atPointer}
              onkeydown={onkey}
            >
              <defs>
                {#each geo.patterns as p (p.id)}
                  <pattern id={p.id} patternUnits="userSpaceOnUse" width={p.size} height={p.size}>
                    <rect class={swatchFill({ color: p.color, pattern: null })} width={p.size} height={p.size} />
                    <path class="stroke-card" d="M0 {p.size}L{p.size} 0" stroke-width="1.5" />
                  </pattern>
                {/each}
              </defs>
              {#each geo.ticks as t (t.y)}
                <line class={t.base ? "stroke-track-outline" : "stroke-border"} x1={geo.left} x2={geo.width - 4} y1={t.y} y2={t.y} stroke-width="1" />
                <text class="fill-muted-foreground text-[12px]" x={geo.left - 6} y={t.y + 4} text-anchor="end">{t.label}</text>
              {/each}
              {#if index >= 0}
                <rect class="fill-foreground/8" x={geo.left + index * geo.slot} y={geo.top} width={geo.slot} height={geo.plot} />
              {/if}
              {#each geo.bars as b (b.index)}
                {#if b.nodata}
                  <rect class="fill-hatch" data-bar="nodata" x={b.x} y={geo.top + geo.plot - 2} width={b.w} height="2" />
                {:else}
                  {#each b.segments as s (s.series)}
                    <rect
                      class={cn(s.swatch.pattern ? "" : swatchFill(s.swatch), b.partial && "opacity-55")}
                      data-bar={b.partial ? "partial" : "bar"}
                      fill={swatchPaint(s.swatch)}
                      x={b.x}
                      y={s.y}
                      width={b.w}
                      height={s.h}
                    ><title>{s.title}</title></rect>
                  {/each}
                {/if}
              {/each}
              {#each geo.xLabels as l (l.x)}
                <text class="fill-muted-foreground text-[12px]" x={l.x} y={geo.height - 6} text-anchor={l.anchor}>{l.label}</text>
              {/each}
            </svg>
          </div>
          <ul id="actlegend" class="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]" aria-label="Models, totals for this range">
            {#each legend as r (r.key)}
              <li class="grid grid-cols-[0.75rem_minmax(0,1fr)_auto] items-baseline gap-2">
                <svg width="12" height="12" aria-hidden="true" class="self-center">
                  <rect class={r.swatch.pattern ? "" : swatchFill(r.swatch)} fill={swatchPaint(r.swatch)} width="12" height="12" rx="2" />
                </svg>
                <span class="min-w-0 break-words" title={r.name}>{r.name}</span>
                <span class="text-[12px] whitespace-nowrap text-muted-foreground">{r.value}</span>
              </li>
            {:else}
              <li class="text-muted-foreground">No model has been used yet.</li>
            {/each}
          </ul>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p id="actinfo" class="m-0 max-w-[70ch] text-[13px] text-muted-foreground" aria-live="polite">{info}</p>
          <Button variant="ghost" class="h-8 pointer-coarse:h-11" id="acttable" aria-controls="acttablewrap" aria-expanded={showTable} onclick={() => (showTable = !showTable)}>
            {showTable ? "Hide table" : "Show as table"}
          </Button>
        </div>
        {#if table}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <div id="acttablewrap" class="overflow-x-auto rounded-md border border-border focus-visible:outline-2 focus-visible:outline-ring" tabindex="0" role="region" aria-label="Activity as a table, scrolls sideways">
            <table class="w-full border-collapse text-[13px]">
              <caption class="sr-only">Activity per {d.step}, {activity.metric === "requests" ? "requests" : activity.metric === "output" ? "output tokens" : "all tokens"}, newest first</caption>
              <thead>
                <tr>
                  {#each table.head as h, i (i)}
                    <th scope="col" class={cn("border-b border-border px-3 py-2 font-medium text-muted-foreground", i === 0 ? "text-left" : "text-right")}>{h}</th>
                  {/each}
                </tr>
              </thead>
              <tbody>
                {#each table.rows as r (r.key)}
                  <tr class="border-b border-border last:border-0">
                    <td class="px-3 py-1.5 whitespace-nowrap">{r.label}</td>
                    {#if r.cells}
                      {#each r.cells as c, i (i)}<td class="px-3 py-1.5 text-right">{c}</td>{/each}
                    {:else}
                      <td class="px-3 py-1.5 text-muted-foreground" colspan={table.head.length - 1}>no data</td>
                    {/if}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {/if}
    </Card.Content>
  </Card.Root>
</section>
