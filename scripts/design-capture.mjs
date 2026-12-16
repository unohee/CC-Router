#!/usr/bin/env node
// Created: 2026-12-16
// Purpose: Capture design evidence (screenshots, axe-core, layout metrics) of the dashboard the
//          current build serves, fed with the live router's data with account and session
//          identifiers anonymized, so the evidence can be committed to a public repository.
// Dependencies: a built dist/ (npm run build), @playwright/test, @axe-core/playwright, express
// Test Status: run manually for docs/design/before (2026-12-16)
//
//   node scripts/design-capture.mjs --out docs/design/before [--source http://host:3456] [--path /cc-router/dashboard]
//
// The source defaults to DEPLOY_HEALTH_URL from $CC_ROUTER_DEPLOY_ENV (~/.cc-router/deploy.env).
// Everything read from the source is anonymized before the page sees it, because the captures
// are committed to a public repository:
//   - each account id becomes "seat-N" everywhere it appears (including log text), session ids
//     become "session-N", and any other run of 8+ hex digits in text (session prefixes, request
//     refs) becomes "0000…";
//   - money (every field ending in "Usd") is replaced by a synthetic figure;
//   - absolute volumes (tokens, requests, counts) are multiplied by one fixed factor, so shapes,
//     shares and ratios are kept while the real volumes are not published. Fractions (0..1),
//     timestamps, durations, ranks and percentages are left as they are.
// Nothing is written to the source router; every request to it is a read.
import { randomInt } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import express from "express";
import { chromium } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

function sourceFromEnvFile() {
  const file = process.env.CC_ROUTER_DEPLOY_ENV || join(homedir(), ".cc-router", "deploy.env");
  if (!existsSync(file)) return undefined;
  const m = readFileSync(file, "utf8").match(/^DEPLOY_HEALTH_URL=(.*)$/m);
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : undefined;
}

const source = (opt("source", sourceFromEnvFile()) || "").replace(/\/$/, "");
const out = resolve(opt("out", "docs/design/capture"));
const pagePath = opt("path", "/cc-router/dashboard");
if (!source) {
  console.error("no source: pass --source or set DEPLOY_HEALTH_URL in the deploy env file");
  process.exit(2);
}
const dist = resolve("dist/proxy/web-dashboard.js");
if (!existsSync(dist)) {
  console.error("dist/ is not built: run npm run build first");
  process.exit(2);
}
const { mountWebDashboard } = await import(dist);
mkdirSync(out, { recursive: true });

// ─── Anonymization ───────────────────────────────────────────────────────────
// The factor and the money figures are drawn fresh on every run and never written anywhere, so a
// published capture cannot be scaled back to the real volumes or balances.
/** One factor for every absolute volume, so shares and shapes survive. */
const VOLUME_SCALE = 0.25 + randomInt(0, 400) / 1000;
const syntheticUsd = new Map();
/** Keys whose numbers are not volumes: times, durations, positions, percentages, settings. */
const NOT_VOLUME = /(^|_)(ts|t|pid|port|step|day|days|hour|hours|rank|tier|generation|known|unknown|samples|resets|version|start|end|date)$|Days$|At$|Ms$|ms$|Sec|Seconds|Minutes|Hours|Reset|reset|Until|until|since|Since|uptime|Uptime|Percent|percent|Util|util|Ratio|ratio|Limit|limit|status|code|Code|relative|errorBand|score|pace|Pace|target|ahead/;
const sessionIds = new Map();
/** Epoch milliseconds under any key; epoch seconds only appear under time-named keys (excluded above). */
const isTimestamp = n => n > 1e12;

function scrubText(s, seatRe, seat) {
  let out = seatRe ? s.replace(seatRe, m => seat.get(m)) : s;
  // Ids mix letters and digits; an all-digit run (a model's date suffix) is left alone.
  out = out.replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{8,}\b/gi, m => "0".repeat(Math.min(m.length, 8)));
  return out;
}

function anonymize(data, accountIds = []) {
  const seat = new Map(accountIds.map((id, i) => [id, `seat-${i + 1}`]));
  // Longest first, so an id that contains another is replaced whole.
  const order = [...seat.keys()].sort((a, b) => b.length - a.length);
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const seatRe = order.length ? new RegExp(`\\b(${order.map(esc).join("|")})\\b`, "g") : null;
  const walk = (v, key = "") => {
    if (typeof v === "string") {
      if (/session/i.test(key) && v) {
        if (!sessionIds.has(v)) sessionIds.set(v, `session-${sessionIds.size + 1}`);
        return sessionIds.get(v);
      }
      if (/email/i.test(key)) return v ? "redacted" : v;
      return scrubText(v, seatRe, seat);
    }
    if (typeof v === "number") {
      if (/Usd$/.test(key)) {
        // One synthetic figure per field, stable across polls, unrelated to the real one.
        if (!syntheticUsd.has(key)) syntheticUsd.set(key, /allowance/i.test(key) ? 100 : randomInt(500, 9000) / 100);
        return syntheticUsd.get(key);
      }
      if (!Number.isFinite(v) || NOT_VOLUME.test(key) || isTimestamp(v)) return v;
      if (Number.isInteger(v) && Math.abs(v) > 1) return Math.round(v * VOLUME_SCALE);
      if (Math.abs(v) > 1) return Math.round(v * VOLUME_SCALE * 100) / 100;
      return v; // fractions and 0/1 stay
    }
    if (Array.isArray(v)) return v.map(x => walk(x, key));
    if (v && typeof v === "object") {
      const o = {};
      for (const [k, x] of Object.entries(v)) o[seat.has(k) ? seat.get(k) : k] = walk(x, k);
      return o;
    }
    return v;
  };
  return walk(data);
}

let knownAccountIds = [];
async function readSource(path) {
  const r = await fetch(`${source}${path}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) return { status: r.status };
  return { status: 200, json: await r.json() };
}

// ─── Local server ────────────────────────────────────────────────────────────
const app = express();
app.get("/cc-router/health", async (_req, res) => {
  try {
    const r = await readSource("/cc-router/health");
    if (r.status !== 200) return res.status(502).end();
    knownAccountIds = (Array.isArray(r.json.accounts) ? r.json.accounts : []).map(a => String(a.id));
    res.set("cache-control", "no-store").json(anonymize(r.json, knownAccountIds));
  } catch {
    res.status(502).end();
  }
});
for (const p of ["/cc-router/usage-history", "/cc-router/usage-series"]) {
  app.get(p, async (req, res) => {
    try {
      const q = new URLSearchParams(req.query).toString();
      const r = await readSource(`${p}${q ? `?${q}` : ""}`);
      if (r.status !== 200) return res.status(r.status).end();
      res.set("cache-control", "no-store").json(anonymize(r.json, knownAccountIds));
    } catch {
      res.status(502).end();
    }
  });
}
mountWebDashboard(app);
const server = await new Promise(ok => { const s = app.listen(0, "127.0.0.1", () => ok(s)); });
const base = `http://127.0.0.1:${server.address().port}`;

// ─── Capture ─────────────────────────────────────────────────────────────────
const variants = [
  { name: "desktop-light", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "desktop-dark", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  { name: "phone-light", viewport: { width: 390, height: 844 }, colorScheme: "light", mobile: true },
  { name: "phone-dark", viewport: { width: 390, height: 844 }, colorScheme: "dark", mobile: true },
  { name: "desktop-forced-colors", viewport: { width: 1280, height: 800 }, colorScheme: "dark", forcedColors: "active" },
];

const browser = await chromium.launch();
const report = { source: "live router, anonymized", page: pagePath, capturedAt: new Date().toISOString(), variants: {} };
try {
  for (const v of variants) {
    const context = await browser.newContext({
      viewport: v.viewport,
      deviceScaleFactor: v.mobile ? 2 : 1,
      isMobile: !!v.mobile,
      hasTouch: !!v.mobile,
      colorScheme: v.colorScheme,
      forcedColors: v.forcedColors ?? "none",
      timezoneId: "Asia/Seoul",
      locale: "en-US",
    });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on("console", m => { if (m.type() === "error") consoleErrors.push(m.text()); });
    page.on("pageerror", e => consoleErrors.push(String(e)));
    await page.addInitScript(() => {
      window.__cspViolations = [];
      document.addEventListener("securitypolicyviolation", e => {
        window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`);
      });
    });
    await page.goto(`${base}${pagePath}`, { waitUntil: "networkidle" });
    // Health polls every few seconds and history once a minute; give both one round.
    await page.waitForTimeout(4000);
    await page.screenshot({ path: join(out, `${v.name}.png`), fullPage: true });

    const layout = await page.evaluate(() => {
      const doc = document.documentElement;
      const small = [];
      for (const el of document.querySelectorAll("button, a[href], select, input, summary, [tabindex]")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        if (r.width < 44 || r.height < 44) {
          small.push({ el: el.id ? `${el.tagName.toLowerCase()}#${el.id}` : el.tagName.toLowerCase(), w: Math.round(r.width), h: Math.round(r.height) });
        }
      }
      const fonts = new Set();
      for (const el of document.querySelectorAll("body *")) {
        const s = getComputedStyle(el);
        if (el.childNodes.length && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) fonts.add(s.fontSize);
      }
      return {
        scrollWidth: doc.scrollWidth,
        clientWidth: doc.clientWidth,
        horizontalOverflow: doc.scrollWidth > doc.clientWidth,
        pageHeight: doc.scrollHeight,
        smallTargets: small,
        fontSizes: [...fonts].sort((a, b) => parseFloat(a) - parseFloat(b)),
        cspViolations: window.__cspViolations,
      };
    });

    let axe;
    try {
      const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      axe = r.violations.map(x => ({ id: x.id, impact: x.impact, help: x.help, nodes: x.nodes.length, targets: x.nodes.slice(0, 5).map(n => n.target.join(" ")) }));
    } catch (e) {
      axe = { error: String(e) };
    }
    report.variants[v.name] = { ...layout, consoleErrors, axe };
    await context.close();
    console.log(`captured ${v.name}`);
  }
} finally {
  await browser.close();
  server.close();
}
writeFileSync(join(out, "capture-report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(`wrote ${out}`);
