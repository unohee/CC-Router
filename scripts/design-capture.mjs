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

const unrecordedVolumeScale = 0.25 + randomInt(0, 400) / 1000;
const syntheticUsdByKey = new Map();
const NOT_VOLUME_KEY = /(^|_)(ts|t|pid|port|step|day|days|hour|hours|rank|tier|generation|known|unknown|samples|resets|version|start|end|date)$|Days$|At$|Ms$|ms$|Sec|Seconds|Minutes|Hours|Reset|reset|Until|until|since|Since|uptime|Uptime|Percent|percent|Util|util|Ratio|ratio|Limit|limit|status|code|Code|relative|errorBand|score|pace|Pace|target|ahead/;
const sessionIds = new Map();
const isEpochMs = n => n > 1e12;
const HEX_ID_WITH_LETTERS_AND_DIGITS = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{8,}\b/gi;

function scrubText(s, seatRe, seat) {
  const seatsReplaced = seatRe ? s.replace(seatRe, m => seat.get(m)) : s;
  return seatsReplaced.replace(HEX_ID_WITH_LETTERS_AND_DIGITS, m => "0".repeat(Math.min(m.length, 8)));
}

function anonymize(data, accountIds = []) {
  const seat = new Map(accountIds.map((id, i) => [id, `seat-${i + 1}`]));
  const idsLongestFirst = [...seat.keys()].sort((a, b) => b.length - a.length);
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const seatRe = idsLongestFirst.length ? new RegExp(`\\b(${idsLongestFirst.map(esc).join("|")})\\b`, "g") : null;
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
        if (!syntheticUsdByKey.has(key)) syntheticUsdByKey.set(key, /allowance/i.test(key) ? 100 : randomInt(500, 9000) / 100);
        return syntheticUsdByKey.get(key);
      }
      const isFraction = Math.abs(v) <= 1;
      if (!Number.isFinite(v) || NOT_VOLUME_KEY.test(key) || isEpochMs(v) || isFraction) return v;
      if (Number.isInteger(v)) return Math.round(v * unrecordedVolumeScale);
      return Math.round(v * unrecordedVolumeScale * 100) / 100;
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
    const oneHealthPollMs = 4000;
    await page.waitForTimeout(oneHealthPollMs);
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
