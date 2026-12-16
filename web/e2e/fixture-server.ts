import express from "express";
import { mountWebApp } from "../../src/proxy/web-app";
import { FIXTURE_STATES, fixtureHealth, type FixtureState } from "../fixtures/health";

export const FIXTURE_COOKIE = "cc-fixture";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const isState = (s: string | undefined): s is FixtureState => !!s && (FIXTURE_STATES as string[]).includes(s);

const port = Number(arg("port") ?? 0);
const defaultState: FixtureState = isState(arg("state")) ? (arg("state") as FixtureState) : "problem";

const app = express();
app.get("/cc-router/health", (req, res) => {
  const cookie = /(?:^|;\s*)cc-fixture=([a-z-]+)/.exec(req.headers.cookie ?? "")?.[1];
  const state = isState(cookie) ? cookie : defaultState;
  const doc = fixtureHealth(state);
  if (!doc) {
    res.status(502).set("cache-control", "no-store").send("bad gateway");
    return;
  }
  res.set("cache-control", "no-store").json(doc);
});
mountWebApp(app);

const server = app.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  const bound = typeof addr === "object" && addr ? addr.port : port;
  console.log(`fixture router on http://127.0.0.1:${bound} (default state ${defaultState})`);
});
