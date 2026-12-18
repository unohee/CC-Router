import { expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { routerPort, waitFor, waitForListening } from "./helpers/router-process.js";

// Claude Code's server-side auto-mode safety checks, end to end through a real
// router (observed 2026-12-19, Claude Code 2.1.352).
//
// A request carrying the `dangerous-tool-use-*` beta and a top-level
// `safeguards` array must be answered by Anthropic, not by the Ollama spill
// that would otherwise take an ordinary request of the same tier, and the
// response's `safeguard_results` must reach the client untouched. Live, the
// router spilled such a request to Ollama and Claude Code answered with
// `[server-classifier] the platform gave no classification for this request
// (server_no_result)`, dropping server-side auto mode for the session.

const SAFEGUARDS = [{ type: "dangerous_tool_use", classifier_context: { tools: ["Bash"], turns: 3 } }];
const SAFEGUARD_RESULTS = [{ type: "dangerous_tool_use", result: "allowed", classifier_version: "2026-09-03" }];
const ORDINARY_BETA = "oauth-2025-04-20,claude-code-20250219";
const BETA = `${ORDINARY_BETA},dangerous-tool-use-2026-09-03`;
// 5-hour utilization at 95%: above the spill line, so an ordinary haiku request
// spills while the account itself is still usable.
const ALLOWED = { "anthropic-ratelimit-unified-status": "allowed", "anthropic-ratelimit-unified-5h-utilization": "0.95" };

function jsonReply(stream: boolean) {
  const message = {
    id: "msg_safeguards", type: "message", role: "assistant", model: "claude-haiku-5-5",
    content: [{ type: "text", text: "from anthropic" }],
    stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
    safeguard_results: SAFEGUARD_RESULTS,
  };
  if (!stream) return JSON.stringify(message);
  const event = (type: string, data: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  return [
    event("message_start", { message: { ...message, content: [], safeguard_results: SAFEGUARD_RESULTS } }),
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "from anthropic" } }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 }, safeguard_results: SAFEGUARD_RESULTS }),
    event("message_stop", {}),
  ].join("");
}

const OLLAMA_JSON = {
  id: "o1", type: "message", role: "assistant", model: "glm:cloud",
  content: [{ type: "text", text: "from ollama" }],
  stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
};

async function listen(server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as { port: number }).port;
}

interface Seen { headers: IncomingMessage["headers"]; body: Record<string, unknown> }

interface Ctx {
  send: (opts?: { body?: Record<string, unknown>; beta?: string; stream?: boolean }) => Promise<Response>;
  health: () => Promise<{
    ollamaFallback: { requests?: number; spilled?: number; lastSkipReason?: string | null };
    recentLogs: { accountId: string; details?: string; statusCode?: number }[];
  }>;
  anthropicSeen: Seen[];
  ollamaSeen: Seen[];
}

async function withRouter(run: (ctx: Ctx) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "cc-router-safeguards-test-"));
  const anthropicSeen: Seen[] = [];
  const anthropic: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}") as Record<string, unknown>;
      anthropicSeen.push({ headers: req.headers, body });
      if (req.url?.startsWith("/v1/messages/count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 1 }));
        return;
      }
      res.writeHead(200, {
        "content-type": body["stream"] === true ? "text/event-stream" : "application/json",
        ...ALLOWED,
      });
      res.end(jsonReply(body["stream"] === true));
    });
  });
  const ollamaSeen: Seen[] = [];
  const ollama: Server = createServer((req, res) => {
    // Balance telemetry is not an inference and must not count as a fallback.
    if (req.method === "GET" && req.url === "/api/balance") {
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ included: { balance_usd: 50, allowance_usd: 100 }, purchased: { balance_usd: 0 } }));
      return;
    }
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}") as Record<string, unknown>;
      ollamaSeen.push({ headers: req.headers, body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(OLLAMA_JSON));
    });
  });
  const anthropicPort = await listen(anthropic);
  const ollamaPort = await listen(ollama);

  const port = await routerPort();
  writeFileSync(join(dir, "accounts.json"), JSON.stringify([{
    id: "fixture", accessToken: "fixture", refreshToken: "fixture",
    expiresAt: Date.now() + 86_400_000, scopes: [], enabled: true,
  }]));
  writeFileSync(join(dir, "config.json"), JSON.stringify({
    routing: { failover: { enabled: false } },
    ollamaFallback: {
      enabled: true,
      baseUrl: `http://127.0.0.1:${ollamaPort}`,
      apiKeyEnv: "CC_ROUTER_TEST_OLLAMA_KEY",
      model: "glm:cloud",
      minWaitSeconds: 900,
      spill: { enabled: true, tiers: ["haiku", "sonnet"], poolUtil: 0.9 },
    },
  }));

  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {startServer} from './src/proxy/server.ts'; await startServer({port:${port}, litellmUrl:'http://127.0.0.1:${anthropicPort}'});`], {
    env: {
      ...process.env, HOST: "127.0.0.1", CC_ROUTER_DAEMON: "0",
      ACCOUNTS_PATH: join(dir, "accounts.json"), CONFIG_PATH: join(dir, "config.json"),
      SESSIONS_PATH: join(dir, "sessions.json"),
      CC_ROUTER_TEST_OLLAMA_KEY: "test-ollama-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", b => { logs += b; });
  child.stderr.on("data", b => { logs += b; });
  const base = `http://127.0.0.1:${port}`;

  try {
    await waitForListening(child, () => logs);
    await run({
      send: ({ body, beta = BETA, stream = false } = {}) => fetch(`${base}/v1/messages`, {
        method: "POST", signal: AbortSignal.timeout(5000),
        headers: {
          "content-type": "application/json", "anthropic-version": "2023-06-01",
          "anthropic-beta": beta, "x-claude-code-session-id": "safeguards-session",
        },
        body: JSON.stringify({
          model: "claude-haiku-5-5", max_tokens: 16, stream,
          messages: [{ role: "user", content: "run the tests" }],
          ...body,
        }),
      }),
      health: async () => await (await fetch(`${base}/cc-router/health`, { signal: AbortSignal.timeout(3000) })).json() as Awaited<ReturnType<Ctx["health"]>>,
      anthropicSeen, ollamaSeen,
    });
  } finally {
    child.kill("SIGTERM");
    await Promise.race([once(child, "exit"), new Promise(r => setTimeout(r, 2000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
    await new Promise<void>(r => anthropic.close(() => r()));
    await new Promise<void>(r => ollama.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
}

it("answers a safeguards request on Anthropic while the same tier otherwise spills to Ollama", async () => {
  await withRouter(async ({ send, health, anthropicSeen, ollamaSeen }) => {
    // Seeds the seat's 5-hour reading at 95% while the ceiling is still open.
    expect((await send({ beta: ORDINARY_BETA })).status).toBe(200);

    // The fallback would take this one: same tier, pool above the spill line.
    const spilled = await send({ beta: ORDINARY_BETA });
    expect(spilled.status).toBe(200);
    expect(((await spilled.json()) as { content: { text: string }[] }).content[0].text).toBe("from ollama");
    await waitFor(async () => (await health()).ollamaFallback.spilled === 1, "the spill to be recorded");

    // The same request carrying the safeguards pair stays on Anthropic.
    const safeguarded = await send({ body: { safeguards: SAFEGUARDS } });
    expect(safeguarded.status).toBe(200);
    const body = await safeguarded.json() as {
      content: { text: string }[];
      safeguard_results: unknown;
    };
    expect(body.content[0].text).toBe("from anthropic");
    // Requirement 2: the field passes through untouched.
    expect(body.safeguard_results).toEqual(SAFEGUARD_RESULTS);

    // Requirement 1: Ollama never saw it, the body kept `safeguards`, and the
    // beta header kept both its items and the router's addition.
    expect(ollamaSeen).toHaveLength(1);
    const last = anthropicSeen.filter(s => s.body["messages"]).at(-1)!;
    expect(last.body["safeguards"]).toEqual(SAFEGUARDS);
    const beta = String(last.headers["anthropic-beta"]);
    expect(beta).toContain("dangerous-tool-use-2026-09-03");
    expect(beta).toContain("oauth-2025-04-20");
    const h = await health();
    expect(h.ollamaFallback.requests).toBe(1);
    expect(h.ollamaFallback.lastSkipReason).toBe("safeguards");
  });
});

it("keeps safeguard_results in a streamed answer and does not spill it", async () => {
  await withRouter(async ({ send, health, ollamaSeen }) => {
    expect((await send({ beta: ORDINARY_BETA })).status).toBe(200);
    const streamed = await send({ stream: true, body: { safeguards: SAFEGUARDS } });
    expect(streamed.status).toBe(200);
    expect(streamed.headers.get("content-type")).toContain("text/event-stream");
    const text = await streamed.text();
    expect(text).toContain("from anthropic");
    // Every streamed event that carried the field still carries it: the two
    // the fake upstream put it on, message_start and message_delta.
    expect(text.match(/"safeguard_results"/g)).toHaveLength(2);
    expect(text).toContain('"classifier_version":"2026-09-03"');
    const dataEvents = text.split("\n").filter(l => l.startsWith("data: ")).map(l => JSON.parse(l.slice(6)) as {
      type: string; safeguard_results?: unknown; message?: { safeguard_results?: unknown };
    });
    const start = dataEvents.find(e => e.type === "message_start")!;
    const delta = dataEvents.find(e => e.type === "message_delta")!;
    expect(start.message?.safeguard_results).toEqual(SAFEGUARD_RESULTS);
    expect(delta.safeguard_results).toEqual(SAFEGUARD_RESULTS);
    expect(text).toContain("event: message_stop");
    expect(ollamaSeen).toHaveLength(0);
    expect((await health()).ollamaFallback.requests).toBe(0);
  });
});

it("keeps the spill for a request carrying neither signal", async () => {
  // The regression pin for ordinary traffic: identical tier, no safeguards.
  await withRouter(async ({ send, health, ollamaSeen }) => {
    expect((await send({ beta: ORDINARY_BETA })).status).toBe(200);
    const ordinary = await send({ beta: ORDINARY_BETA });
    expect(ordinary.status).toBe(200);
    expect(((await ordinary.json()) as { content: { text: string }[] }).content[0].text).toBe("from ollama");
    expect(ollamaSeen).toHaveLength(1);
    expect((await health()).ollamaFallback.spilled).toBe(1);
  });
});
