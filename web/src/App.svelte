<script lang="ts">
  import AccountsCard from "$lib/components/AccountsCard.svelte";
  import Diagnostics from "$lib/components/Diagnostics.svelte";
  import LastHourCard from "$lib/components/LastHourCard.svelte";
  import PoolMap from "$lib/components/PoolMap.svelte";
  import OutageBanner from "$lib/components/OutageBanner.svelte";
  import RecentActivity from "$lib/components/RecentActivity.svelte";
  import StatusStrip from "$lib/components/StatusStrip.svelte";
  import TokenUsage from "$lib/components/TokenUsage.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
  import { accountsView } from "$lib/model/accounts";
  import { viewerZone } from "$lib/model/dates";
  import { diagnosticsView } from "$lib/model/diagnostics";
  import { perfCardView } from "$lib/model/lasthour";
  import { poolMapView } from "$lib/model/poolmap";
  import { validPerf, validSeverity } from "$lib/model/health";
  import { headerMeta, outageAge, outageReason, sinceLine, updatedText } from "$lib/model/page";
  import { stripView } from "$lib/model/verdict";
  import { HealthPoll } from "$lib/state/health.svelte";
  import { ActivitySeries, UsageHistory } from "$lib/state/usage.svelte";

  const health = new HealthPoll();
  const history = new UsageHistory();
  const activity = new ActivitySeries();
  $effect(() => health.start());
  $effect(() => history.start());
  $effect(() => activity.start());

  const sev = $derived(health.data ? validSeverity(health.data.severity) : null);
  const perf = $derived(health.data ? validPerf(health.data.performance) : null);
  const accounts = $derived(health.data ? accountsView(health.data, sev, perf, health.now) : null);
  const diagnostics = $derived(health.data ? diagnosticsView(health.data, health.now) : null);
  const poolMap = $derived(accounts ? poolMapView(accounts, perf) : null);
  let focus = $state<string | null>(null);
  const tz = viewerZone() || undefined;
</script>

  <div class="mx-auto flex max-w-[1440px] flex-col gap-4 px-4 pt-6 pb-12 md:px-6">
    <TopBar meta={health.data ? headerMeta(health.data) : "Connecting…"} updated={updatedText(health.okAt, health.localNow)} />

    {#if health.failure}
      <OutageBanner reason={outageReason(health.failure)} age={outageAge(health.okAt, health.localNow)} />
    {:else if health.data}
      <StatusStrip view={stripView(sev)} />
    {/if}

    <main id="main" class="flex flex-col gap-4" aria-busy={!health.data && !health.failure} data-stale={health.failure && health.data ? "true" : undefined}>
      {#if accounts && health.data}
        <!-- Both columns stretch to the taller one: the map and the list describe the same
             seats side by side, and equal-height cards read as one instrument, not two
             unrelated blocks. No sticky: a pinned map beside a taller list left a 620px
             void that moved as you scrolled. -->
        <div class="grid items-stretch gap-4 lg:grid-cols-12">
          {#if poolMap && poolMap.stations.length}
            <div class="min-w-0 lg:col-span-7"><PoolMap view={poolMap} bind:focus /></div>
            <div class="min-w-0 lg:col-span-5"><AccountsCard view={accounts} bind:focus /></div>
          {:else}
            <div class="min-w-0 lg:col-span-12"><AccountsCard view={accounts} {focus} /></div>
          {/if}
        </div>
        <p id="since" class="m-0 max-w-[70ch] text-[12px] text-muted-foreground">{sinceLine(health.data)}</p>
      {/if}
      <TokenUsage {history} {activity} now={health.localNow} />
      {#if health.data}
        <LastHourCard view={perfCardView(perf)} />
        <RecentActivity logs={health.data.recentLogs} p95={perf?.pool.p95Ms ?? null} {tz} />
        {#if diagnostics}<Diagnostics view={diagnostics} />{/if}
      {/if}
    </main>
  </div>
