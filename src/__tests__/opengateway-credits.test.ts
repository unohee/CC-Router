import { describe, expect, it } from "vitest";
import { createOpenGatewayCreditsMonitor, parseOpenGatewayCredits } from "../providers/opengateway/credits.js";

describe("parseOpenGatewayCredits", () => {
  it("reads balance and available_balance", () => {
    expect(parseOpenGatewayCredits({ balance: 30.2, available_balance: 29 })).toEqual({ balanceUsd: 30.2, availableUsd: 29 });
    expect(parseOpenGatewayCredits({ balance: 5 })).toEqual({ balanceUsd: 5, availableUsd: 5 });
  });
  it("rejects bodies without a numeric balance", () => {
    expect(parseOpenGatewayCredits({ balance: "x" })).toBeNull();
    expect(parseOpenGatewayCredits(null)).toBeNull();
  });
});

describe("createOpenGatewayCreditsMonitor", () => {
  const wait = () => new Promise(r => setTimeout(r, 20));
  it("reports a known balance and sends the key as Bearer", async () => {
    let auth = "";
    const m = createOpenGatewayCreditsMonitor({
      baseUrl: "https://x", apiKey: () => "k", pollMs: 3_600_000,
      fetchImpl: (async (_u: unknown, init?: RequestInit) => {
        auth = String((init?.headers as Record<string, string>)["authorization"]);
        return new Response(JSON.stringify({ balance: 12.5 }), { status: 200 });
      }) as typeof fetch,
    });
    await wait();
    expect(m.snapshot()).toMatchObject({ status: "known", balanceUsd: 12.5 });
    expect(auth).toBe("Bearer k");
    m.stop();
  });
  it("is unavailable without a key or on HTTP errors", async () => {
    const noKey = createOpenGatewayCreditsMonitor({ baseUrl: "https://x", apiKey: () => undefined, pollMs: 3_600_000 });
    await wait();
    expect(noKey.snapshot()).toMatchObject({ status: "unavailable", reason: "no API key" });
    noKey.stop();
    const bad = createOpenGatewayCreditsMonitor({
      baseUrl: "https://x", apiKey: () => "k", pollMs: 3_600_000,
      fetchImpl: (async () => new Response("no", { status: 401 })) as typeof fetch,
    });
    await wait();
    expect(bad.snapshot()).toMatchObject({ status: "unavailable", reason: "HTTP 401" });
    bad.stop();
  });
});
