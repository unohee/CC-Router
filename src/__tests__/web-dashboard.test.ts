import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { Server } from "node:http";
import express from "express";
import { USAGE_HISTORY_PATH, USAGE_SERIES_PATH, mountWebDashboard } from "../proxy/web-dashboard.js";

describe("usage-history route", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>(r => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  async function serve(usage?: (tz: string | undefined) => unknown): Promise<string> {
    const app = express();
    mountWebDashboard(app, usage ? { usage } : {});
    server = createServer(app);
    await new Promise<void>(r => server!.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  it("serves the summary as JSON that must not be cached or sniffed", async () => {
    const base = await serve(tz => ({ got: tz }));
    const res = await fetch(`${base}${USAGE_HISTORY_PATH}?tz=Asia%2FSeoul`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.json()).toEqual({ got: "Asia/Seoul" });
  });

  it("passes no zone when none was given, or when the query holds more than one", async () => {
    const seen: Array<string | undefined> = [];
    const base = await serve(tz => { seen.push(tz); return {}; });
    await fetch(`${base}${USAGE_HISTORY_PATH}`);
    await fetch(`${base}${USAGE_HISTORY_PATH}?tz=a&tz=b`);
    await fetch(`${base}${USAGE_HISTORY_PATH}?tz[x]=y`);
    expect(seen).toEqual([undefined, undefined, undefined]);
  });

  it("answers a failure with nothing about its cause, since the caller is unauthenticated", async () => {
    const base = await serve(() => { throw new Error("secret internal detail at /Users/x/file.ts:1"); });
    const res = await fetch(base + USAGE_HISTORY_PATH);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("secret internal detail");
    expect(text).not.toContain("/Users");
  });

  it("is not mounted when there is no history to serve", async () => {
    const base = await serve();
    expect((await fetch(base + USAGE_HISTORY_PATH)).status).toBe(404);
  });
});

describe("usage-series route", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>(r => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  async function serve(series?: (range: string | undefined, tz: string | undefined) => unknown): Promise<string> {
    const app = express();
    mountWebDashboard(app, series ? { series } : {});
    server = createServer(app);
    await new Promise<void>(r => server!.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  it("passes a single range and zone through, and serves JSON that must not be cached", async () => {
    const base = await serve((range, tz) => ({ range, tz }));
    const res = await fetch(`${base}${USAGE_SERIES_PATH}?range=7d&tz=Asia%2FSeoul`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ range: "7d", tz: "Asia/Seoul" });
    const doubled = await fetch(`${base}${USAGE_SERIES_PATH}?range=a&range=b`);
    expect(await doubled.json()).toEqual({});
  });

  it("is not mounted when there is no series to serve", async () => {
    const base = await serve();
    expect((await fetch(base + USAGE_SERIES_PATH)).status).toBe(404);
  });
});
