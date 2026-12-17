import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import express from "express";
import { WEB_APP_CSP, WEB_APP_OLD_PATH, WEB_APP_PATH, WEB_ASSETS_PATH, mountWebApp } from "../proxy/web-app.js";
import { DASHBOARD_CSP, LEGACY_DASHBOARD_PATH, mountWebDashboard } from "../proxy/web-dashboard.js";

const INDEX = '<!doctype html><html><head><meta name="cc-router-dashboard" content="svelte"><script type="module" src="/cc-router/ui/assets/app-abc.js"></script></head><body><div id="app"></div></body></html>';

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function bundle(withIndex = true): string {
  const root = mkdtempSync(join(tmpdir(), "cc-router-web-"));
  dirs.push(root);
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets", "app-abc.js"), "console.log(1)");
  writeFileSync(join(root, "favicon.svg"), "<svg/>");
  if (withIndex) writeFileSync(join(root, "index.html"), INDEX);
  return root;
}

async function serve(mount: (app: express.Express) => void): Promise<string> {
  const app = express();
  mount(app);
  // Stands in for the proxy catch-all: anything that falls through is visible.
  app.use((_req, res) => { res.status(299).send("fell through to the proxy"); });
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise(r => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

describe("web app route", () => {
  it("serves the bundle's page under a CSP that allows only its own files, without 'unsafe-inline'", async () => {
    const base = await serve(app => mountWebApp(app, bundle()));
    const res = await fetch(`${base}${WEB_APP_PATH}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('name="cc-router-dashboard"');
    expect(res.headers.get("content-security-policy")).toBe(WEB_APP_CSP);
    expect(WEB_APP_CSP).toContain("script-src 'self'");
    expect(WEB_APP_CSP).toContain("style-src 'self'");
    expect(WEB_APP_CSP).toContain("connect-src 'self'");
    expect(WEB_APP_CSP).not.toMatch(/unsafe-inline|unsafe-eval|https?:/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("caches hashed assets for good and everything else not at all", async () => {
    const base = await serve(app => mountWebApp(app, bundle()));
    const asset = await fetch(`${base}${WEB_ASSETS_PATH}/assets/app-abc.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(asset.headers.get("content-type")).toMatch(/javascript/);
    const icon = await fetch(`${base}${WEB_ASSETS_PATH}/favicon.svg`);
    expect(icon.headers.get("cache-control")).toBe("no-cache");
  });

  it("answers a missing asset with 404 instead of letting it reach the proxy", async () => {
    const base = await serve(app => mountWebApp(app, bundle()));
    for (const path of ["/assets/nope.js", "/fonts/missing.woff2", "/"]) {
      const res = await fetch(`${base}${WEB_ASSETS_PATH}${path}`);
      expect(res.status, path).toBe(404);
      // Unauthenticated route: the body names nothing about the host (no stack, no install path).
      expect(await res.text(), path).toBe("not found\n");
    }
  });

  it("says the bundle is not built rather than serving nothing", async () => {
    const base = await serve(app => mountWebApp(app, bundle(false)));
    const res = await fetch(`${base}${WEB_APP_PATH}`);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("npm run build");
  });

  it("serves the rebuilt app at /cc-router/dashboard and /cc-router, and redirects /cc-router/next", async () => {
    const base = await serve(app => mountWebDashboard(app, { webRoot: bundle() }));
    const page = await fetch(`${base}/cc-router/dashboard`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toBe(WEB_APP_CSP);
    expect(await page.text()).toContain('name="cc-router-dashboard"');
    const root = await fetch(`${base}/cc-router`, { redirect: "manual" });
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe(WEB_APP_PATH);
    const old = await fetch(`${base}${WEB_APP_OLD_PATH}`, { redirect: "manual" });
    expect(old.status).toBe(302);
    expect(old.headers.get("location")).toBe(WEB_APP_PATH);
  });

  it("keeps the legacy page reachable at its own path, with its own hash-pinned CSP", async () => {
    const base = await serve(app => mountWebDashboard(app, { webRoot: bundle() }));
    const legacy = await fetch(`${base}${LEGACY_DASHBOARD_PATH}`);
    expect(legacy.status).toBe(200);
    expect(legacy.headers.get("content-security-policy")).toBe(DASHBOARD_CSP);
    expect(await legacy.text()).not.toContain("cc-router-dashboard");
    const next = await fetch(`${base}${WEB_APP_PATH}`);
    expect(next.headers.get("content-security-policy")).toBe(WEB_APP_CSP);
  });
});
