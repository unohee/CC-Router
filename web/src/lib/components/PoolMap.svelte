<script lang="ts">
  import { untrack } from "svelte";
  import * as Card from "$lib/components/ui/card";
  import { RING_R, type PoolMapView, type Station } from "$lib/model/poolmap";
  import StationGlyph from "./StationGlyph.svelte";

  let { view, focus = $bindable(null) }: { view: PoolMapView; focus?: string | null } = $props();

  let width = $state(0);
  const compact = $derived(width > 0 && width < 520);

  // One pulse per seat whose last-hour count rose since the previous poll.
  let pulses = $state<Record<string, number>>({});
  let seen: Record<string, number> = {};
  $effect(() => {
    const next: Record<string, number> = {};
    for (const s of view.stations) {
      if (s.requests === null) continue;
      next[s.id] = s.requests;
      const before = seen[s.id];
      if (before !== undefined && s.requests > before) untrack(() => (pulses[s.id] = (pulses[s.id] ?? 0) + 1));
    }
    seen = next;
  });

  function figures(s: Station): string {
    const seven = s.sevenDay.kind === "reading" ? `7d ${s.sevenDay.pct}%` : "7d no reading";
    const five = s.fiveHour.kind === "reading" ? `5h ${s.fiveHour.pct}%` : "5h no reading";
    return `${seven} · ${five} · ${load(s)}`;
  }

  function load(s: Station): string {
    return s.requests === null ? "last hour: no reading" : `${s.requests} req/h`;
  }
</script>

<section aria-labelledby="pm-h" id="poolmap" class="min-w-0">
<Card.Root class="h-full gap-3 py-4">
  <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
    <h2 id="pm-h" class="m-0 text-[15px] font-semibold">Pool map</h2>
    <span id="pmsum" class="text-[12px] text-muted-foreground">{view.summary}</span>
  </Card.Header>
  <Card.Content class="px-4">
    <svg class="pm-defs" aria-hidden="true" width="0" height="0" focusable="false">
      <defs>
        <pattern id="pm-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line class="pm-hatch-line" x1="0" y1="0" x2="0" y2="5" />
        </pattern>
      </defs>
    </svg>
    <div bind:clientWidth={width} data-layout={compact ? "row" : "map"}>
      {#if compact}
        <ul class="m-0 flex list-none flex-wrap gap-x-3 gap-y-3 p-0" aria-describedby="acc-h">
          {#each view.stations as s (s.id)}
            <li data-station={s.id} class="flex w-[88px] flex-col items-center text-center">
              <svg viewBox="0 0 64 60" width="64" height="60" role="img" aria-label={s.label} class="block">
                <StationGlyph station={s} cx={32} cy={30} barbs={false} />
              </svg>
              <span class="text-[12px] font-semibold">{s.id}</span>
              <span class="text-[12px] text-muted-foreground">{s.sevenDay.kind === "reading" ? `7d ${s.sevenDay.pct}%` : "no reading"}</span>
            </li>
          {/each}
        </ul>
      {:else}
        <svg
          viewBox="0 0 {view.width} {view.height}"
          class="block h-auto w-full"
          role="group"
          aria-labelledby="pm-h"
          aria-describedby="pmsum acc-h"
          data-focus={focus ?? undefined}
        >
          {#each view.stations as s (s.id)}
            <path class="pm-flow" data-hairline={s.flow.hairline} data-unknown={s.flow.unknown} d={s.flow.d} stroke-width={s.flow.width} />
            {#key pulses[s.id]}
              {#if pulses[s.id]}<path class="pm-pulse" d={s.flow.d} />{/if}
            {/key}
          {/each}
          {#each view.fallbacks as f (f.id)}
            <path class="pm-flow" data-hairline="true" data-fallback="true" d={f.flow.d} stroke-width="1" />
          {/each}

          <g class="pm-router">
            <circle class="pm-router-node" cx={view.router.x} cy={view.router.y} r={view.router.r} />
            <circle class="pm-router-core" cx={view.router.x} cy={view.router.y} r={6} />
            <text class="pm-label pm-strong" x={view.router.x} y={view.router.y + view.router.r + 18} text-anchor="middle">router</text>
          </g>

          {#each view.stations as s (s.id)}
            <a
              href="#acc-{s.id}"
              class="pm-node"
              data-station={s.id}
              data-dim={focus !== null && focus !== s.id ? "true" : undefined}
              onfocus={() => (focus = s.id)}
              onblur={() => (focus = null)}
              onpointerenter={() => (focus = s.id)}
              onpointerleave={() => (focus = null)}
            >
              <circle class="pm-hit" cx={s.x} cy={s.y} r={RING_R + 6} />
              <StationGlyph station={s} cx={s.x} cy={s.y} />
              <text class="pm-label pm-strong" x={s.x + RING_R + 12} y={s.y - 8}>{s.id}</text>
              <text class="pm-label" x={s.x + RING_R + 12} y={s.y + 8}>{figures(s)}</text>
              <text class="pm-label pm-muted" x={s.x + RING_R + 12} y={s.y + 24} data-tone={s.tone}>{s.state}</text>
            </a>
          {/each}

          {#each view.fallbacks as f (f.id)}
            <g class="pm-fallback" data-fallback={f.id}>
              <rect class="pm-fallback-node" x={f.x - 10} y={f.y - 10} width="20" height="20" rx="3" />
              <text class="pm-label pm-strong" x={f.x + RING_R + 12} y={f.y - 2}>{f.id}</text>
              <text class="pm-label pm-muted" x={f.x + RING_R + 12} y={f.y + 14}>fallback · {f.state}</text>
            </g>
          {/each}
        </svg>
        <p class="mt-2 mb-0 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
          <span>disc: 7-day used</span><span>arc: 5-hour used</span><span>line: last-hour load</span><span>hatch: no reading</span>
        </p>
      {/if}
    </div>
  </Card.Content>
</Card.Root>
</section>
