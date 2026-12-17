<script lang="ts">
  import { ARC_R, RING_R, STATION_R, arcPath, wedgePath, type Station } from "$lib/model/poolmap";

  let { station, cx, cy, barbs = true }: { station: Station; cx: number; cy: number; barbs?: boolean } = $props();
  const seven = $derived(station.sevenDay);
  const five = $derived(station.fiveHour);
</script>

<g class="pm-station" data-tone={station.tone}>
  {#if station.ring}
    <circle class="pm-ring" data-ring={station.ring} {cx} {cy} r={RING_R} />
  {/if}
  {#if five.kind === "reading"}
    <circle class="pm-arc-track" {cx} {cy} r={ARC_R} />
    <path class="pm-arc" data-tone={five.tone} d={arcPath(cx, cy, ARC_R, five.sweep)} />
  {:else}
    <circle class="pm-arc-none" {cx} {cy} r={ARC_R} />
  {/if}
  {#if seven.kind === "reading"}
    <circle class="pm-disc" {cx} {cy} r={STATION_R} />
    <path class="pm-wedge" data-tone={seven.tone} d={wedgePath(cx, cy, STATION_R, seven.sweep)} />
    <circle class="pm-disc-rim" {cx} {cy} r={STATION_R} />
  {:else}
    <circle class="pm-disc-none" {cx} {cy} r={STATION_R} />
  {/if}
  {#if barbs}
    {#each { length: station.barbs } as _, k (k)}
      <line class="pm-barb" x1={cx - RING_R - 6 - k * 6} y1={cy} x2={cx - RING_R - 11 - k * 6} y2={cy - 10} />
    {/each}
  {/if}
</g>
