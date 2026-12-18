<script lang="ts">
  import * as Card from "$lib/components/ui/card";
  import type { AccountsView } from "$lib/model/accounts";
  import { cn } from "$lib/utils";
  import CreditMeter from "./CreditMeter.svelte";
  import LastHour from "./LastHour.svelte";
  import Placement from "./Placement.svelte";
  import QuotaMeter from "./QuotaMeter.svelte";
  import StateMark from "./StateMark.svelte";

  // One row per account, dense enough that the card stands beside the pool map at the
  // same height. It used to switch to a seven-column table above 980px, but the column
  // is 5/12 of a 1440px page: that branch could never run, so the roomy card layout was
  // the only one ever drawn -- 620px taller than the map it sits next to.
  let { view, focus = $bindable(null) }: { view: AccountsView; focus?: string | null } = $props();

  // The map leads and the list follows: focusing either one dims the other's siblings,
  // so a seat can be traced from the chart to its numbers and back.
  const set = (id: string | null) => (focus = id);
</script>

<section aria-labelledby="acc-h" class="min-w-0">
<Card.Root class="h-full gap-3 py-4">
  <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
    <h2 id="acc-h" class="m-0 text-[15px] font-semibold">Accounts</h2>
    <span id="accsum" class="text-[12px] text-muted-foreground">{view.summary}</span>
  </Card.Header>
  <Card.Content class="px-4">
    <ul class="m-0 flex list-none flex-col p-0" id="accounts" data-dim-rows={focus !== null ? "true" : undefined}>
      {#each view.rows as row (row.key)}
        <li
          id={row.kind === "seat" ? `acc-${row.id}` : undefined}
          class="acc-row group/row border-t border-border py-2.5 first:border-t-0 first:pt-0 last:pb-0"
          data-account={row.id}
          data-focused={focus === row.id ? "true" : undefined}
          onpointerenter={() => set(row.kind === "seat" ? row.id : null)}
          onpointerleave={() => set(null)}
        >
          <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <h3 class="m-0 text-[14px] font-semibold">
              {row.id} <span class="font-normal text-[12px] text-muted-foreground">{row.provider}</span>
            </h3>
            <StateMark mark={row.status} class="text-[13px]" />
          </div>

          <div class="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1">
            {#if row.kind === "seat"}
              <div><QuotaMeter view={row.fiveHour} owner={row.id} /><p class="sr-only">{row.fiveHour.label} window</p></div>
              <div><QuotaMeter view={row.sevenDay} owner={row.id} /></div>
            {:else}
              <div class="col-span-2"><CreditMeter {row} /></div>
            {/if}
          </div>

          <dl class="mt-1.5 m-0 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[12px] text-muted-foreground">
            {#if row.kind === "seat"}
              <div class="flex items-baseline gap-1"><dt class="sr-only">Placement</dt><dd class="m-0"><Placement view={row.placement} /></dd></div>
            {/if}
            <div class="flex items-baseline gap-1"><dt class="sr-only">Last hour</dt><dd class="m-0"><LastHour view={row.lastHour} /></dd></div>
            <div class="flex items-baseline gap-1"><dt class="sr-only">Activity</dt><dd class="m-0 tabular-nums">{row.requests} req · {row.errors} err</dd></div>
            <div class="flex items-baseline gap-1"><dt class="sr-only">Last used</dt><dd class="m-0">last {row.lastUsed}</dd></div>
            <div class="flex min-w-0 items-baseline gap-1">
              <dt class="sr-only">{row.kind === "seat" ? "Token" : "Authentication"}</dt>
              <dd class={cn("m-0 truncate", row.kind === "seat" && "font-mono text-[12px]")} title={row.kind === "seat" ? row.token : row.auth}>
                {row.kind === "seat" ? row.token : row.auth}
              </dd>
            </div>
          </dl>
        </li>
      {/each}
    </ul>
  </Card.Content>
</Card.Root>
</section>
