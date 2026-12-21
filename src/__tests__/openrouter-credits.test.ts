import { describe, expect, it } from "vitest";
import {
  createOpenRouterCreditsMonitor, creditsExhausted, parseOpenRouterCredits, parseOpenRouterKeyRemaining,
} from "../providers/openrouter/credits.js";

describe("parseOpenRouterCredits", () => {
  it("is total_credits minus total_usage", () => {
    expect(parseOpenRouterCredits({ data: { total_credits: 1055, total_usage: 1034.1 } })).toBeCloseTo(20.9);
  });
  it("rejects bodies without both numbers", () => {
    expect(parseOpenRouterCredits({ data: { total_credits: 5 } })).toBeNull();
    expect(parseOpenRouterCredits(null)).toBeNull();
  });
});

describe("parseOpenRouterKeyRemaining", () => {
  it("reads a limit, a missing limit and a bad body apart", () => {
    expect(parseOpenRouterKeyRemaining({ data: { limit_remaining: 99.9 } })).toBe(99.9);
    expect(parseOpenRouterKeyRemaining({ data: { limit_remaining: null } })).toBeNull();
    expect(parseOpenRouterKeyRemaining({ data: {} })).toBeUndefined();
  });
});

describe("creditsExhausted", () => {
  it("closes only on a known reading at or under the reserve", () => {
    expect(creditsExhausted({ status: "known", checkedAt: 1, availableUsd: 0.2 })).toBe(true);
    expect(creditsExhausted({ status: "known", checkedAt: 1, availableUsd: 0.5 })).toBe(true);
    expect(creditsExhausted({ status: "known", checkedAt: 1, availableUsd: 20 })).toBe(false);
    expect(creditsExhausted({ status: "unavailable", checkedAt: 1, reason: "HTTP 500" })).toBe(false);
  });
});

describe("createOpenRouterCreditsMonitor", () => {
  const wait = () => new Promise(r => setTimeout(r, 20));
  const reply = (credits: unknown, key: unknown, keyStatus = 200) => (async (u: unknown) =>
    String(u).endsWith("/v1/credits")
      ? new Response(JSON.stringify(credits), { status: 200 })
      : new Response(JSON.stringify(key), { status: keyStatus })) as typeof fetch;

  it("spends the smaller of the account balance and the key's limit, and sends Bearer", async () => {
    let auth = "";
    const inner = reply({ data: { total_credits: 100, total_usage: 80 } }, { data: { limit_remaining: 5 } });
    const m = createOpenRouterCreditsMonitor({
      baseUrl: "https://x/api", apiKey: () => "k", pollMs: 3_600_000,
      fetchImpl: (async (u: unknown, init?: RequestInit) => {
        auth = String((init?.headers as Record<string, string>)["authorization"]);
        return inner(u as string, init);
      }) as typeof fetch,
    });
    await wait();
    expect(m.snapshot()).toMatchObject({ status: "known", accountRemainingUsd: 20, keyRemainingUsd: 5, availableUsd: 5 });
    expect(auth).toBe("Bearer k");
    m.stop();
  });

  it("uses the account balance when the key read fails", async () => {
    const m = createOpenRouterCreditsMonitor({
      baseUrl: "https://x/api", apiKey: () => "k", pollMs: 3_600_000,
      fetchImpl: reply({ data: { total_credits: 100, total_usage: 80 } }, {}, 500),
    });
    await wait();
    expect(m.snapshot()).toMatchObject({ status: "known", availableUsd: 20, keyRemainingUsd: null });
    m.stop();
  });

  it("is unavailable without a key or on HTTP errors", async () => {
    const noKey = createOpenRouterCreditsMonitor({ baseUrl: "https://x", apiKey: () => undefined, pollMs: 3_600_000 });
    await wait();
    expect(noKey.snapshot()).toMatchObject({ status: "unavailable", reason: "no API key" });
    noKey.stop();
    const bad = createOpenRouterCreditsMonitor({
      baseUrl: "https://x", apiKey: () => "k", pollMs: 3_600_000,
      fetchImpl: (async () => new Response("no", { status: 401 })) as typeof fetch,
    });
    await wait();
    expect(bad.snapshot()).toMatchObject({ status: "unavailable", reason: "HTTP 401" });
    bad.stop();
  });
});
