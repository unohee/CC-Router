#!/usr/bin/env node
// Created: 2026-12-16
// Purpose: Fail the build when the web dashboard bundle outgrows its gzip budget or index.html
//          carries inline script/style (which the CSP would block).
// Dependencies: a built dist/web (npm run build)
// Test Status: run by milestone checks and CI
//
//   node scripts/check-web-budget.mjs [dist/web]
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const BUDGET_BYTES = { js: 160 * 1024, css: 30 * 1024 };

const root = process.argv[2] ?? "dist/web";
const assets = join(root, "assets");
if (!existsSync(join(root, "index.html")) || !existsSync(assets)) {
  console.error(`${root} is not built: run npm run build first`);
  process.exit(2);
}

const totals = { js: 0, css: 0 };
for (const name of readdirSync(assets)) {
  const kind = name.endsWith(".js") ? "js" : name.endsWith(".css") ? "css" : null;
  if (!kind) continue;
  totals[kind] += gzipSync(readFileSync(join(assets, name)), { level: 9 }).length;
}

const failures = [];
for (const kind of ["js", "css"]) {
  const line = `${kind}: ${(totals[kind] / 1024).toFixed(1)} KiB gzip of ${(BUDGET_BYTES[kind] / 1024).toFixed(0)} KiB`;
  console.log(line);
  if (totals[kind] > BUDGET_BYTES[kind]) failures.push(line);
  if (totals[kind] === 0) failures.push(`${kind}: no files found`);
}

const html = readFileSync(join(root, "index.html"), "utf8");
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) failures.push("index.html has an inline <script>");
if (/<style[\s>]/i.test(html)) failures.push("index.html has an inline <style>");
if (/\sstyle=/i.test(html)) failures.push("index.html has a style attribute");
if (/https?:\/\//i.test(html.replace(/<meta[^>]*>/gi, ""))) failures.push("index.html references another origin");

if (failures.length) {
  console.error(`web budget failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("web budget ok");
