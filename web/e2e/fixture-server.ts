import express from "express";
import { mountWebDashboard } from "../../src/proxy/web-dashboard";
import { FIXTURE_STATES, fixtureHealth, type FixtureState } from "../fixtures/health";
import { fixtureSeries, fixtureSummary, HISTORY_FIXTURES, type HistoryFixture } from "../fixtures/usage";

export const FIXTURE_COOKIE = "cc-fixture";
export const HISTORY_COOKIE = "cc-history";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function cookie(header: string | undefined, name: string): string | undefined {
  return new RegExp(`(?:^|;\\s*)${name}=([a-z-]+)`).exec(header ?? "")?.[1];
}

const isState = (s: string | undefined): s is FixtureState => !!s && (FIXTURE_STATES as string[]).includes(s);
const isHistory = (s: string | undefined): s is HistoryFixture => !!s && (HISTORY_FIXTURES as string[]).includes(s);

const port = Number(arg("port") ?? 0);
const defaultState: FixtureState = isState(arg("state")) ? (arg("state") as FixtureState) : "problem";
const defaultHistory = arg("history") ?? "ok";

const app = express();
app.get("/cc-router/health", (req, res) => {
  const asked = cookie(req.headers.cookie, FIXTURE_COOKIE);
  const doc = fixtureHealth(isState(asked) ? asked : defaultState);
  if (!doc) {
    res.status(502).set("cache-control", "no-store").send("bad gateway");
    return;
  }
  res.set("cache-control", "no-store").json(doc);
});

// The history endpoints are the router's own routes (mountWebDashboard); a cookie picks
// the fixture behind them, or stands in for a failing ("fail") or foreign ("bad") answer.
let history: HistoryFixture = "ok";
app.use(["/cc-router/usage-history", "/cc-router/usage-series"], (req, res, next) => {
  const asked = cookie(req.headers.cookie, HISTORY_COOKIE) ?? defaultHistory;
  if (asked === "fail") { res.status(503).set("cache-control", "no-store").json({ error: "usage history is unavailable" }); return; }
  if (asked === "bad") { res.set("cache-control", "no-store").json(fixtureHealth("healthy")); return; }
  history = isHistory(asked) ? asked : "ok";
  next();
});
mountWebDashboard(app, {
  usage: tz => fixtureSummary(history, tz),
  series: (range, tz) => fixtureSeries(history, range, tz),
});

const server = app.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  const bound = typeof addr === "object" && addr ? addr.port : port;
  console.log(`fixture router on http://127.0.0.1:${bound} (default state ${defaultState}, history ${defaultHistory})`);
});
