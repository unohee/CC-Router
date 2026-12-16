// Created: 2026-12-15
// Purpose: Local router with every seat blocked (fake Anthropic 429) answering through the REAL fallbacks
//          (Ollama Cloud first when OLLAMA_API_KEY is set, else OpenGateway).
// Dependencies: node_modules (tsx), OPENGATEWAY_API_KEY in the environment.
// Test Status: manual. Run from the repo root: OPENGATEWAY_API_KEY=... node scripts/opengateway-live-check.mjs
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

if (!process.env.OPENGATEWAY_API_KEY) throw new Error("OPENGATEWAY_API_KEY missing");
const listen = async (s) => { s.listen(0, "127.0.0.1"); await once(s, "listening"); return s.address().port; };
const anthropic = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(429, { "content-type": "application/json", "retry-after": "7200" });
    res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "limited" } }));
  });
});
const aPort = await listen(anthropic);
const probe = createServer(); const port = await listen(probe); await new Promise(r => probe.close(r));
const dir = mkdtempSync(join(tmpdir(), "og-live-"));
writeFileSync(join(dir, "accounts.json"), JSON.stringify([{ id: "fixture", accessToken: "x", refreshToken: "x", expiresAt: Date.now() + 86_400_000, scopes: [], enabled: true }]));
writeFileSync(join(dir, "config.json"), JSON.stringify({
  routing: { failover: { enabled: false } },
  opengatewayFallback: { enabled: true, model: "deepseek/deepseek-v4.1-flash-ultrafast", tierMap: { frontier: "amazon/ergo-1.0-ultrafast" } },
  ...(process.env.OLLAMA_API_KEY ? { ollamaFallback: { enabled: true, model: "deepseek-v4.1-flash:cloud", tierMap: { frontier: "ergo:cloud" }, minWaitSeconds: 0 } } : {}),
}));
const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
  `import {startServer} from './src/proxy/server.ts'; await startServer({port:${port}, litellmUrl:'http://127.0.0.1:${aPort}'});`], {
  env: { ...process.env, HOST: "127.0.0.1", CC_ROUTER_DAEMON: "0", ACCOUNTS_PATH: join(dir, "accounts.json"), CONFIG_PATH: join(dir, "config.json"), SESSIONS_PATH: join(dir, "sessions.json") },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = ""; child.stdout.on("data", b => logs += b); child.stderr.on("data", b => logs += b);
const base = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = false;
try {
  for (let i = 0; i < 60 && !logs.includes("OpenGateway fallback"); i++) await sleep(500);
  const hdr = { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-claude-code-session-id": "0123456789abcdef" };
  const send = (model, stream, content = "Reply with exactly: pong") => fetch(`${base}/v1/messages`, { method: "POST", headers: hdr, signal: AbortSignal.timeout(600000),
    body: JSON.stringify({ model, max_tokens: 200, stream, messages: [{ role: "user", content }] }) });
  const first = await send("claude-sonnet-4-6", false);   // upstream 429 cools the only seat
  console.log("seat-blocking request ->", first.status);
  await sleep(500);
  for (const [model, stream] of [["claude-sonnet-4-6", false], ["claude-sonnet-4-6", true], ["claude-fable-5-2", false]]) {
    const r = await send(model, stream); const t = await r.text();
    const ok = r.status === 200;
    let text = stream ? [...t.matchAll(/"text":"([^"]*)"/g)].map(m => m[1]).join("") : (JSON.parse(t).content ?? []).filter(b => b.type === "text").map(b => b.text).join("");
    console.log(`${model} stream=${stream} -> ${r.status} text=${JSON.stringify(text.slice(0, 60))} thinkingBlocks=${/"type":\s*"(redacted_)?thinking"/.test(t)}`);
    if (!ok || !text) failed = true;
  }
  // A near-wall conversation (~850K real tokens) must still be admitted: the
  // ceiling is in estimate units, and the estimate runs ~1.5x the real count.
  const filler = ("The router falls back to another provider when every seat is blocked. " + "\n").repeat(80);
  const big = await send("claude-sonnet-4-6", false, filler.repeat(Math.ceil(4_600_000 / filler.length)) + "\nReply with exactly: pong");
  const bigText = await big.text();
  console.log(`big-context (~4.6MB body) -> ${big.status} text=${JSON.stringify((bigText.match(/"text":"([^"]*)"/) ?? [])[1] ?? "").slice(0, 40)}`);
  if (big.status !== 200) failed = true;
  const h = await (await fetch(`${base}/cc-router/health`)).json();
  const og = h.opengatewayFallback, ol = h.ollamaFallback;
  // Ollama Cloud answers first when configured; OpenGateway is the one behind it.
  const firstProvider = process.env.OLLAMA_API_KEY ? "ollama" : "opengateway";
  const fb = firstProvider === "ollama" ? ol : og;
  console.log("health:", JSON.stringify({ first: firstProvider, requests: fb?.requests, errors: fb?.errors, serving: fb?.serving,
    credits: og?.credits?.balanceUsd, ollamaBalance: ol?.quota?.balance }));
  console.log("routed:", (logs.match(/(OPENGATEWAY|OLLAMA) → \S+/g) ?? []).join(" | "));
  if (!fb || fb.requests < 4 || fb.errors) failed = true;
  // Token and model usage must be recorded under the answering fallback's provider.
  const u = await (await fetch(`${base}/cc-router/usage-history`)).json();
  const rows = (u.models?.rows ?? []).filter(r => r.provider === firstProvider);
  console.log("usage:", JSON.stringify(rows.map(r => ({ model: r.model, total: r.total, requests: r.requests }))));
  if (rows.length < 2 || rows.some(r => !(r.total > 0))) failed = true;
} finally {
  child.kill("SIGTERM"); await Promise.race([once(child, "exit"), sleep(2000)]); if (child.exitCode === null) child.kill("SIGKILL");
  anthropic.close(); rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? "RESULT: FAIL" : "RESULT: PASS"); process.exit(failed ? 1 : 0);
