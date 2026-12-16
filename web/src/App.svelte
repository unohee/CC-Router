<script lang="ts">
  import AccountsCard from "$lib/components/AccountsCard.svelte";
  import OutageBanner from "$lib/components/OutageBanner.svelte";
  import StatusStrip from "$lib/components/StatusStrip.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import { accountsView } from "$lib/model/accounts";
  import { validPerf, validSeverity } from "$lib/model/health";
  import { headerMeta, outageText, sinceLine, updatedText } from "$lib/model/page";
  import { stripView } from "$lib/model/verdict";
  import { HealthPoll } from "$lib/state/health.svelte";

  const health = new HealthPoll();
  $effect(() => health.start());

  const sev = $derived(health.data ? validSeverity(health.data.severity) : null);
  const perf = $derived(health.data ? validPerf(health.data.performance) : null);
  const accounts = $derived(health.data ? accountsView(health.data, sev, perf, health.now) : null);
</script>

<Tooltip.Provider delayDuration={150}>
  <div class="mx-auto flex max-w-[1440px] flex-col gap-4 px-4 pt-6 pb-12 md:px-6">
    <TopBar meta={health.data ? headerMeta(health.data) : "Connecting…"} updated={updatedText(health.okAt, health.now)} />

    {#if health.failure}
      <OutageBanner text={outageText(health.failure, health.okAt, health.now)} />
    {:else if health.data}
      <StatusStrip view={stripView(sev)} />
    {/if}

    <main id="main" class="flex flex-col gap-4" aria-busy={!health.data && !health.failure} data-stale={health.failure && health.data ? "true" : undefined}>
      {#if accounts && health.data}
        <AccountsCard view={accounts} />
        <p id="since" class="m-0 max-w-[70ch] text-[12px] text-muted-foreground">{sinceLine(health.data)}</p>
      {/if}
    </main>
  </div>
</Tooltip.Provider>
