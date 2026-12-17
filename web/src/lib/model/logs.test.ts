import { describe, expect, it } from "vitest";
import { logKeys, logsView, NO_FILTER, validLogs, type LogEntry, type LogFilter } from "./logs";

const T = Date.UTC(2026, 11, 16, 5, 30, 0);
const P95 = 31_000;
const LOGS = [
  { ts: T - 1000, accountId: "lyra", model: "claude-opus-5-5", type: "route", method: "POST", path: "/messages", statusCode: 200,
    durationMs: 900, totalMs: 40_000, outputTokens: 800, inputTokens: 2, cacheReadTokens: 90_000, cacheCreationTokens: 10_000, sessionId: "76aa4214-db3b" },
  { ts: T - 2000, accountId: "vega", model: "claude-sonnet-5-5", type: "error", method: "POST", path: "/messages", statusCode: 429, durationMs: 300, details: "rate limited" },
  { ts: T - 3000, accountId: "lyra", model: "claude-opus-5-5", type: "route", method: "POST", path: "/messages", statusCode: 200, durationMs: 1200 },
  { ts: T - 4000, accountId: "ollama", model: "kimi", type: "route", method: "POST", path: "/messages", statusCode: 200, durationMs: 5000, totalMs: 5000, clientClosed: true },
];
const view = (f: Partial<LogFilter> = {}, showAll = false, logs: unknown = LOGS) => logsView(logs, { ...NO_FILTER, ...f }, P95, showAll, "UTC");

describe("dashboard recent activity", () => {
  it("shows status, the whole duration when finished, speed, cache share and session", () => {
    const [first, second] = view().rows;
    expect(first).toMatchObject({
      time: "05:29:59", account: "lyra", model: "claude-opus-5-5", status: { text: "200", mark: null },
      duration: { text: "40.0 s", partial: false }, speed: "20 tok/s", cache: "90%", session: "76aa4214", sessionFull: "76aa4214-db3b",
      tokens: "2 in · 800 out · 90K cached",
    });
    expect(second.status).toEqual({ text: "429", mark: { tone: "watch", glyph: "▲", text: "rate limited" } });
    expect(second.event).toMatchObject({ glyph: "■", text: "error" });
  });

  it("names an unfinished duration as the wait for headers, not as the response time", () => {
    const d = view().rows[2].duration;
    expect(d).toMatchObject({ text: "headers 1.2 s", partial: true, mark: null });
    expect(d.title).toContain("had not finished");
  });

  it("marks a response slower than the hour's p95, and a client that left", () => {
    const rows = view().rows;
    expect(rows[0].duration.mark).toMatchObject({ glyph: "▲" });
    expect(rows[0].duration.title).toBe("Slower than the last hour's p95 (31.0 s)");
    expect(rows[3].event).toEqual({ tone: "muted", glyph: "–", text: "client left" });
  });

  it("filters by account, by model, to errors and to slow responses", () => {
    expect(view().accounts).toEqual(["lyra", "ollama", "vega"]);
    expect(view().models).toEqual(["claude-opus-5-5", "claude-sonnet-5-5", "kimi"]);
    const lyra = view({ account: "lyra" });
    expect(lyra.rows).toHaveLength(2);
    expect(lyra.summary).toBe("2 of 4 match · newest first");
    expect(view({ errors: true }).rows.map(r => r.account)).toEqual(["vega"]);
    expect(view({ slow: true }).rows).toHaveLength(1);
    const none = view({ slow: true, model: "kimi" });
    expect(none.rows).toEqual([]);
    expect(none.empty).toBe("No events match these filters.");
  });

  it("does not count a client that left as an error", () => {
    expect(view({ errors: true }).rows.map(r => r.account)).not.toContain("ollama");
  });

  it("keeps a chosen filter listed after its events have scrolled out of the buffer", () => {
    expect(view({ account: "rigel" }).accounts).toEqual(["lyra", "ollama", "vega", "rigel"]);
  });

  it("drops the slow filter while the router has no p95, so it cannot hide every event", () => {
    const v = logsView(LOGS, { ...NO_FILTER, slow: true }, null, false, "UTC");
    expect(v.rows).toHaveLength(4);
    expect(v.summary).toBe("newest first · open a row for its details");
    expect(logsView(LOGS, NO_FILTER, null, false, "UTC").rows[0].duration.mark).toBeNull();
  });

  it("says nothing has happened yet rather than showing an empty table", () => {
    const v = view({}, false, []);
    expect(v.summary).toBe("nothing yet");
    expect(v.empty).toBeNull();
    expect(v.more).toBeNull();
  });
});

describe("the newest 20 events", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ts: T - i * 1000, accountId: "lyra", model: "claude-x", type: "route", details: `event ${i}` }));

  it("shows the newest 20 and offers the rest", () => {
    const v = view({}, false, many);
    expect(v.rows).toHaveLength(20);
    expect(v.rows[0].details).toBe("event 0");
    expect(v.more).toBe("Show all 30");
    const all = view({}, true, many);
    expect(all.rows).toHaveLength(30);
    expect(all.more).toBe("Show fewer");
  });

  it("keeps an open row listed when newer events push it past the newest 20", () => {
    const keys = view({}, false, many).rows.map(r => r.key);
    const newer = [...Array.from({ length: 3 }, (_, i) => ({ ts: T + (i + 1) * 1000, accountId: "lyra", model: "claude-x", type: "route" })), ...many];
    const v = logsView(newer, NO_FILTER, P95, false, "UTC", new Set([keys[19]]));
    expect(v.rows).toHaveLength(21);
    expect(v.rows.at(-1)!.key).toBe(keys[19]);
    expect(v.more).toBe("Show all 33");
  });

  it("counts what matches the filters, not the whole buffer", () => {
    const mixed = many.map((l, i) => (i % 2 ? { ...l, accountId: "vega" } : l));
    expect(view({ account: "lyra" }, false, mixed).more).toBeNull();
  });
});

describe("row keys", () => {
  it("are stable across a refresh and unique even for events in the same millisecond", () => {
    const twin = { ts: T, accountId: "lyra", model: "m", type: "route", path: "/messages" } as LogEntry;
    const keys = logKeys([twin, { ...twin }, { ...twin, sessionId: "s" }]);
    expect(new Set(keys).size).toBe(3);
    expect(logKeys([twin, { ...twin }, { ...twin, sessionId: "s" }])).toEqual(keys);
    const before = view().rows.map(r => r.key);
    const after = view({}, false, [{ ts: T, accountId: "new", model: "m", type: "route" }, ...LOGS]).rows.map(r => r.key);
    expect(after.slice(1)).toEqual(before);
  });
});

describe("what the router sends", () => {
  it("drops an entry of the wrong shape instead of drawing half of it", () => {
    const logs = validLogs([...LOGS, null, "x", { ts: "now", accountId: "a", type: "route" }, { ts: T, accountId: "a", type: "launch" },
      { ts: T, accountId: "a", type: "route", details: { html: "<b>" } }]);
    expect(logs).toHaveLength(4);
    expect(validLogs({ length: 3 })).toEqual([]);
  });
});
