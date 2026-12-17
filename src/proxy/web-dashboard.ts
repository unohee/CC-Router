import type { Express, Request, Response } from "express";
import { mountWebApp } from "./web-app.js";

/**
 * The routes behind the router's web dashboard.
 *
 * The page itself is the bundled app in dist/web (web/, served by web-app.ts at
 * DASHBOARD_PATH). It polls `/cc-router/health` — the same JSON the terminal
 * dashboard reads — and `/cc-router/usage-history` and `/cc-router/usage-series`,
 * the token history the router keeps (usage-history.ts), which are mounted here.
 * Those two are held to the same rule as health: readable without the proxy
 * secret, which is why they carry aggregates only.
 */

export const DASHBOARD_PATH = "/cc-router/dashboard";
/** Token history summary: totals per window, day and model, no ids. */
export const USAGE_HISTORY_PATH = "/cc-router/usage-history";
/** Token history over time by model, for the activity chart. */
export const USAGE_SERIES_PATH = "/cc-router/usage-series";

export interface WebDashboardOptions {
  /** Summary of recorded token usage for a viewer's time zone. Omit to leave the endpoint unmounted. */
  usage?: (tz: string | undefined) => unknown;
  /** Usage over time by model, for a range and a viewer's time zone. Omit to leave the endpoint unmounted. */
  series?: (range: string | undefined, tz: string | undefined) => unknown;
  /** Directory of the built web app (dist/web); defaults to the one beside this module. */
  webRoot?: string;
}

/** Serve a JSON aggregate on an open route; the failure says nothing about why. */
function sendAggregate(res: Response, build: () => unknown, failure: string): void {
  res.set({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  try {
    res.send(JSON.stringify(build()));
  } catch {
    // Say nothing about why: the caller is unauthenticated.
    res.status(500).send(JSON.stringify({ error: failure }));
  }
}

/**
 * Mount the page. Call this BEFORE the proxy-secret middleware: a browser
 * navigation cannot carry an Authorization header, and the page holds no data —
 * what it shows comes from `/cc-router/health`, which is already exempt from the
 * secret for monitoring, and from `/cc-router/usage-history`, mounted here for
 * the same reason. Mounting them later would not protect anything: it would only
 * make the page unusable.
 *
 * That makes the usage-history and usage-series responses public on the router's
 * port, exactly as health is. They are therefore aggregates only — totals per
 * window, day, hour and model — with no account ids, session ids or credentials.
 */
export function mountWebDashboard(app: Express, opts: WebDashboardOptions = {}): void {
  const { usage, series } = opts;
  // `?tz=a&tz=b` parses to an array; only a single string is a value.
  const one = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
  if (usage) {
    app.get(USAGE_HISTORY_PATH, (req: Request, res: Response) => {
      sendAggregate(res, () => usage(one(req.query["tz"])), "usage history is unavailable");
    });
  }
  if (series) {
    app.get(USAGE_SERIES_PATH, (req: Request, res: Response) => {
      sendAggregate(res, () => series(one(req.query["range"]), one(req.query["tz"])), "usage series is unavailable");
    });
  }
  app.get("/cc-router", (_req: Request, res: Response) => {
    res.redirect(302, DASHBOARD_PATH);
  });
  mountWebApp(app, opts.webRoot);
}
