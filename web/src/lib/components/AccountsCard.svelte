<script lang="ts">
  import * as Card from "$lib/components/ui/card";
  import * as Table from "$lib/components/ui/table";
  import type { AccountsView } from "$lib/model/accounts";
  import CreditMeter from "./CreditMeter.svelte";
  import LastHour from "./LastHour.svelte";
  import Placement from "./Placement.svelte";
  import QuotaMeter from "./QuotaMeter.svelte";
  import StateMark from "./StateMark.svelte";

  let { view, focus = null }: { view: AccountsView; focus?: string | null } = $props();
  let width = $state(0);
  const wide = $derived(width >= 980);
</script>

<section aria-labelledby="acc-h">
<Card.Root class="gap-3 py-4">
  <Card.Header class="flex flex-wrap items-baseline justify-between gap-x-4 px-4">
    <h2 id="acc-h" class="m-0 text-[15px] font-semibold">Accounts</h2>
    <span id="accsum" class="text-[12px] text-muted-foreground">{view.summary}</span>
  </Card.Header>
  <Card.Content class="px-4">
    <div bind:clientWidth={width} data-layout={wide ? "table" : "cards"} id="accounts" data-dim-rows={focus !== null ? "true" : undefined}>
      {#if wide}
        <Table.Root>
          <Table.Header>
            <Table.Row>
              <Table.Head class="w-[12%]">Account</Table.Head>
              <Table.Head class="w-[14%]">State</Table.Head>
              <Table.Head class="w-[18%]">5-hour window</Table.Head>
              <Table.Head class="w-[18%]">7-day window</Table.Head>
              <Table.Head class="w-[13%]">Placement</Table.Head>
              <Table.Head class="w-[13%]">Last hour</Table.Head>
              <Table.Head class="w-[12%]">Activity</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each view.rows as row (row.key)}
              <Table.Row id={row.kind === "seat" ? `acc-${row.id}` : undefined} data-account={row.id} data-focused={focus === row.id ? "true" : undefined} class="align-top transition-opacity hover:bg-transparent">
                <Table.Cell class="whitespace-normal">
                  <span class="block font-semibold">{row.id}</span>
                  <span class="block text-[12px] text-muted-foreground">{row.provider}</span>
                </Table.Cell>
                <Table.Cell class="whitespace-normal"><StateMark mark={row.status} /></Table.Cell>
                {#if row.kind === "seat"}
                  <Table.Cell class="whitespace-normal"><QuotaMeter view={row.fiveHour} owner={row.id} /></Table.Cell>
                  <Table.Cell class="whitespace-normal"><QuotaMeter view={row.sevenDay} owner={row.id} /></Table.Cell>
                  <Table.Cell class="whitespace-normal"><Placement view={row.placement} /></Table.Cell>
                {:else}
                  <Table.Cell class="whitespace-normal" colspan={2}><CreditMeter {row} /></Table.Cell>
                  <Table.Cell class="whitespace-normal"><span class="text-muted-foreground">fallback</span></Table.Cell>
                {/if}
                <Table.Cell class="whitespace-normal"><LastHour view={row.lastHour} /></Table.Cell>
                <Table.Cell class="whitespace-normal text-[12px] text-muted-foreground">
                  <span class="block text-[14px] text-foreground">{row.requests} req · {row.errors} err</span>
                  <span class="block">last {row.lastUsed}</span>
                  <span class="block">{row.kind === "seat" ? row.token : row.auth}</span>
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      {:else}
        <ul class="m-0 flex list-none flex-col divide-y divide-border p-0">
          {#each view.rows as row (row.key)}
            <li id={row.kind === "seat" ? `acc-${row.id}` : undefined} class="py-3 transition-opacity first:pt-0 last:pb-0" data-account={row.id} data-focused={focus === row.id ? "true" : undefined}>
              <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 class="m-0 text-[14px] font-semibold">
                  {row.id} <span class="font-normal text-[12px] text-muted-foreground">{row.provider}</span>
                </h3>
                <StateMark mark={row.status} />
              </div>
              <div class="mt-2 grid gap-3 sm:grid-cols-2">
                {#if row.kind === "seat"}
                  <div><p class="mb-1 text-[12px] font-medium text-muted-foreground">5-hour window</p><QuotaMeter view={row.fiveHour} owner={row.id} /></div>
                  <div><p class="mb-1 text-[12px] font-medium text-muted-foreground">7-day window</p><QuotaMeter view={row.sevenDay} owner={row.id} /></div>
                {:else}
                  <div class="sm:col-span-2"><p class="mb-1 text-[12px] font-medium text-muted-foreground">{row.creditLabel}</p><CreditMeter {row} /></div>
                {/if}
              </div>
              <dl class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-4">
                {#if row.kind === "seat"}
                  <div><dt class="text-[12px] text-muted-foreground">Placement</dt><dd class="m-0"><Placement view={row.placement} /></dd></div>
                {/if}
                <div><dt class="text-[12px] text-muted-foreground">Last hour</dt><dd class="m-0"><LastHour view={row.lastHour} /></dd></div>
                <div><dt class="text-[12px] text-muted-foreground">Activity</dt><dd class="m-0">{row.requests} req · {row.errors} err</dd></div>
                <div><dt class="text-[12px] text-muted-foreground">Last used</dt><dd class="m-0">{row.lastUsed}</dd></div>
                <div><dt class="text-[12px] text-muted-foreground">{row.kind === "seat" ? "Token" : "Authentication"}</dt><dd class="m-0">{row.kind === "seat" ? row.token : row.auth}</dd></div>
              </dl>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </Card.Content>
</Card.Root>
</section>
