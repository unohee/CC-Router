<script lang="ts">
  import * as Card from "$lib/components/ui/card";
  import type { DiagnosticsView, KV } from "$lib/model/diagnostics";
  import { cn } from "$lib/utils";

  let { view }: { view: DiagnosticsView } = $props();

  const OPEN_KEY = "cc-router.diagnostics.open";
  const LINK = "#ops";
  let opened = $state(readOpen() || window.location.hash === LINK);

  $effect(() => {
    const follow = () => { if (window.location.hash === LINK) opened = true; };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  });

  function readOpen(): boolean {
    try {
      return window.localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  }

  function remember(e: Event) {
    const now = (e.currentTarget as HTMLDetailsElement).open;
    if (now === opened) return;
    opened = now;
    try {
      window.localStorage.setItem(OPEN_KEY, opened ? "1" : "0");
    } catch {
      return;
    }
  }

  const foot = "m-0 max-w-[56ch] text-[12px] leading-snug text-muted-foreground";
</script>

{#snippet kv(rows: KV[], id: string)}
  <dl {id} class="m-0 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
    {#each rows as r (r.label)}
      <dt class="text-muted-foreground" title={r.tip}>{r.label}</dt>
      <dd class="m-0 text-right tabular-nums" title={r.tip}>
        {r.value}{#if r.note}<span class="block text-[12px] text-muted-foreground">{r.note}</span>{/if}
      </dd>
    {/each}
  </dl>
{/snippet}

{#snippet head(id: string, title: string, sumId: string, summary: string)}
  <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
    <h3 {id} class="m-0 text-[15px] font-semibold">{title}</h3>
    <span id={sumId} class="text-[12px] text-muted-foreground">{summary}</span>
  </Card.Header>
{/snippet}

{#if view.failover || view.continuity || view.supply || view.outcomes}
  <section id="ops" aria-labelledby="ops-h">
    <details id="opsdet" open={opened} ontoggle={remember} class="group">
      <summary
        class="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-1 rounded-sm py-2 pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
      >
        <span aria-hidden="true" class="w-[1em] text-muted-foreground group-open:rotate-90">▸</span>
        <h2 id="ops-h" class="m-0 text-[15px] font-semibold">Diagnostics</h2>
        <span id="opssum" class="text-[12px] text-muted-foreground">
          {#each view.line as p, i (p.text)}{#if i}<span aria-hidden="true">{" · "}</span>{/if}<span
              class={cn(p.attention && "att font-medium text-watch-ink")}
              >{#if p.attention}<span aria-hidden="true">{"▲ "}</span>{/if}{p.text}</span
            >{/each}
        </span>
      </summary>

      <div class="mt-2 grid gap-4 lg:grid-cols-2">
        {#if view.failover}
          <section id="focard" aria-labelledby="fo-h">
            <Card.Root class="h-full gap-3 py-4">
              {@render head("fo-h", "Failover", "fosum", view.failover.summary)}
              <Card.Content class="flex flex-col gap-3 px-4">
                {@render kv(view.failover.rows, "fokpis")}
                <p class={foot}>
                  POST /v1/messages is retried on the next account after a 401, 429, 529, 5xx, a connection error or no headers in time, before any
                  byte reached the client; then the fallbacks; then the last refusal is passed on. Refusals the router failed over from are left out
                  of the 429 count above. Totals since the router started.
                </p>
              </Card.Content>
            </Card.Root>
          </section>
        {/if}

        {#if view.continuity}
          <section id="ctcard" aria-labelledby="ct-h">
            <Card.Root class="h-full gap-3 py-4">
              {@render head("ct-h", "Continuity", "ctsum", view.continuity.summary)}
              <Card.Content class="flex flex-col gap-3 px-4">
                {@render kv(view.continuity.rows, "ctkpis")}
                <p class={foot}>
                  Failures a client actually saw: a 401, 429 or 5xx answer, or a stream the router ended with overloaded_error (which Claude Code
                  retries). Refusals absorbed by failover are not counted. Handoffs are worker reloads; dropped means a stream outlived the drain
                  limit. Kept across restarts.
                </p>
              </Card.Content>
            </Card.Root>
          </section>
        {/if}

        {#if view.supply}
          <section id="supcard" aria-labelledby="sup-h">
            <Card.Root class="h-full gap-3 py-4">
              {@render head("sup-h", "Supply", "supsum", view.supply.summary)}
              <Card.Content class="flex flex-col gap-3 px-4">
                {@render kv(view.supply.kpis, "supkpis")}
                <ul id="supbody" class="m-0 flex list-none flex-col divide-y divide-border p-0">
                  {#each view.supply.rows as r (r.id)}
                    <li class="py-2 first:pt-0 last:pb-0">
                      <p class="m-0 flex flex-wrap items-baseline justify-between gap-x-3 text-[13px]">
                        <span class="font-medium">{r.id}</span>
                        <span class={cn(r.runsOut !== "lasts to reset" && "font-medium text-watch-ink")}>
                          {#if r.runsOut !== "lasts to reset"}<span aria-hidden="true">{"▲ "}</span>{"runs out "}{/if}{r.runsOut}
                        </span>
                      </p>
                      <dl class="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px] sm:grid-cols-3">
                        <div><dt class="text-muted-foreground">5-hour, per 1%</dt><dd class="m-0 tabular-nums">{r.fiveHour}</dd></div>
                        <div><dt class="text-muted-foreground">7-day, per 1%</dt><dd class="m-0 tabular-nums">{r.sevenDay}</dd></div>
                        <div><dt class="text-muted-foreground">7-day left</dt><dd class="m-0 tabular-nums">{r.left}</dd></div>
                      </dl>
                    </li>
                  {/each}
                </ul>
                <p class={foot}>
                  Cost-weighted tokens (input 1, output 5, cache write 1.25, cache read 0.1). The 7-day capacity is the seat-size measurement placement
                  uses, so "7-day left" is the figure in the Placement column. "Runs out" extrapolates the last six hours of the window's
                  utilization; the demand forecast averages the last 14 days by hour of day.
                </p>
              </Card.Content>
            </Card.Root>
          </section>
        {/if}

        {#if view.outcomes}
          <section id="outcard" aria-labelledby="out-h">
            <Card.Root class="h-full gap-3 py-4">
              {@render head("out-h", "Outcomes", "outsum", view.outcomes.summary)}
              <Card.Content class="flex flex-col gap-3 px-4">
                <table class="w-full border-collapse text-[13px]">
                  <thead class="text-left text-[12px] text-muted-foreground">
                    <tr class="border-b border-border">
                      <th scope="col" class="py-1.5 font-medium">Account</th>
                      <th scope="col" class="py-1.5 text-right font-medium">Weekly resets</th>
                      <th scope="col" class="py-1.5 text-right font-medium">Unused at reset</th>
                      <th scope="col" class="py-1.5 text-right font-medium">Stranded</th>
                    </tr>
                  </thead>
                  <tbody id="outbody">
                    {#each view.outcomes.rows as r (r.id)}
                      <tr class="border-b border-border last:border-b-0">
                        <td class="py-1.5">{r.id}</td>
                        <td class="text-right tabular-nums">{r.resets}</td>
                        <td class="text-right tabular-nums">{r.unused}</td>
                        <td class={cn("text-right tabular-nums", r.loud && "att font-medium text-watch-ink")}>
                          {#if r.loud}<span aria-hidden="true">{"▲ "}</span>{/if}{r.stranded}
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
                <p class={foot}>
                  What placement achieved, per seat, over the last week. "Unused at reset" is the share of the weekly quota the seat still had when
                  its week reset: quota that could have served sessions. "Stranded" is the time the seat sat at or past the soft cap while another
                  seat under the cap still had at least a fifth of its week left. Both kept across restarts.
                </p>
              </Card.Content>
            </Card.Root>
          </section>
        {/if}
      </div>
    </details>
  </section>
{/if}
