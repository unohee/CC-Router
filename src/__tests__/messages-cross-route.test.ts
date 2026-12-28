import { describe, expect, it, vi } from "vitest";
import { createServer } from "http";
import express from "express";
import { ReadableStream } from "stream/web";
import { mountMessagesCrossProviderRoute, PROBE_ACCOUNT_HEADER } from "../proxy/messages-cross-route.js";
import { resolveOpenRouterFallbackConfig } from "../providers/ollama/fallback-policy.js";
import type { OpenAIResponsesRequest } from "../protocol/openai-responses-types.js";
import type { SessionTarget } from "../proxy/session-router.js";

describe("mountMessagesCrossProviderRoute", () => {
  it("translates Claude Code openai/* messages into Responses and returns Anthropic-shaped JSON", async () => {
    const forwardedBodies: OpenAIResponsesRequest[] = [];
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60 * 60 * 1000,
        enabled: true,
      }),
      forwardOpenAI: async ({ body }) => {
        forwardedBodies.push(body);
        return new Response(JSON.stringify({
          id: "resp_1",
          model: "gpt-5.5",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "Done." }],
            },
          ],
          usage: { input_tokens: 4, output_tokens: 2 },
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.5",
          max_tokens: 128,
          messages: [{ role: "user", content: "hi" }],
          stream: false,
        }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        id: "resp_1",
        type: "message",
        role: "assistant",
        model: "gpt-5.5",
        content: [{ type: "text", text: "Done." }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 4, output_tokens: 2 },
      });
      expect(forwardedBodies).toEqual([
        {
          model: "gpt-5.5",
          input: [
            { role: "user", content: [{ type: "input_text", text: "hi" }] },
          ],
          max_output_tokens: 128,
          stream: false,
        },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("applies configured OpenAI aliases when Claude Code cross-routes to OpenAI", async () => {
    const forwardedBodies: OpenAIResponsesRequest[] = [];
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      modelRouting: { openAIAliases: { codex: "gpt-5-codex" } },
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60 * 60 * 1000,
        enabled: true,
      }),
      forwardOpenAI: async ({ body }) => {
        forwardedBodies.push(body);
        return new Response(JSON.stringify({
          id: "resp_1",
          model: "gpt-5-codex",
          output: [],
          usage: {},
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/codex",
          max_tokens: 128,
          messages: [{ role: "user", content: "hi" }],
        }),
      });

      expect(res.status).toBe(200);
      expect(forwardedBodies[0].model).toBe("gpt-5-codex");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("refreshes the selected OpenAI account before Claude Code cross-routing", async () => {
    const prepare = vi.fn().mockResolvedValue(true);
    const forward = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: "resp_1",
      model: "gpt-5.5",
      output: [],
      usage: {},
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60_000,
        enabled: true,
      }),
      prepareOpenAIAccount: prepare,
      forwardOpenAI: forward,
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.5",
          messages: [{ role: "user", content: "hi" }],
        }),
      });

      expect(res.status).toBe(200);
      expect(prepare).toHaveBeenCalledOnce();
      expect(forward).toHaveBeenCalledOnce();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("collapses OpenAI Responses SSE into Anthropic-shaped JSON for non-stream messages", async () => {
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60 * 60 * 1000,
        enabled: true,
      }),
      forwardOpenAI: async () => new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode("data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_1\",\"model\":\"gpt-5.4-mini\"}}\n\n"));
            controller.enqueue(encoder.encode("data: {\"type\":\"response.output_text.delta\",\"delta\":\"Done.\"}\n\n"));
            controller.enqueue(encoder.encode("data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\",\"model\":\"gpt-5.4-mini\",\"usage\":{\"input_tokens\":4,\"output_tokens\":2}}}\n\n"));
            controller.close();
          },
        }) as BodyInit,
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        },
      ),
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.4-mini",
          max_tokens: 128,
          messages: [{ role: "user", content: "hi" }],
          stream: false,
        }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({
        id: "resp_1",
        type: "message",
        role: "assistant",
        model: "gpt-5.4-mini",
        content: [{ type: "text", text: "Done." }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 4, output_tokens: 2 },
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("collapses a function-call SSE into tool_use blocks, preserving model ordering", async () => {
    const app = express();
    const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60 * 60 * 1000,
        enabled: true,
      }),
      forwardOpenAI: async () => new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            const push = (event: unknown) => controller.enqueue(encoder.encode(sse(event)));
            push({ type: "response.created", response: { id: "resp_1", model: "gpt-5.6-terra" } });
            push({ type: "response.output_text.delta", output_index: 0, delta: "Checking." });
            push({ type: "response.output_item.done", output_index: 0, item: { type: "message" } });
            push({
              type: "response.output_item.added",
              output_index: 1,
              item: { type: "function_call", call_id: "call_1", name: "get_weather", arguments: "" },
            });
            push({ type: "response.function_call_arguments.delta", output_index: 1, delta: "{\"city\":\"Seoul\"}" });
            push({
              type: "response.output_item.done",
              output_index: 1,
              item: { type: "function_call", call_id: "call_1", name: "get_weather", arguments: "{\"city\":\"Seoul\"}" },
            });
            push({ type: "response.completed", response: { id: "resp_1", model: "gpt-5.6-terra", usage: { input_tokens: 63, output_tokens: 19 } } });
            controller.close();
          },
        }) as BodyInit,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.6-terra",
          max_tokens: 128,
          messages: [{ role: "user", content: "weather?" }],
          stream: false,
        }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        id: "resp_1",
        type: "message",
        role: "assistant",
        model: "gpt-5.6-terra",
        content: [
          { type: "text", text: "Checking." },
          { type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Seoul" } },
        ],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 63, output_tokens: 19 },
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("streams a function call back as Anthropic tool_use SSE events", async () => {
    const app = express();
    const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60 * 60 * 1000,
        enabled: true,
      }),
      forwardOpenAI: async () => new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            const push = (event: unknown) => controller.enqueue(encoder.encode(sse(event)));
            push({ type: "response.created", response: { id: "resp_1", model: "gpt-5.6-terra" } });
            push({
              type: "response.output_item.added",
              output_index: 0,
              item: { type: "function_call", call_id: "call_1", name: "get_weather", arguments: "" },
            });
            push({ type: "response.function_call_arguments.delta", output_index: 0, delta: "{\"city\":\"Seoul\"}" });
            push({
              type: "response.output_item.done",
              output_index: 0,
              item: { type: "function_call", call_id: "call_1", name: "get_weather", arguments: "{\"city\":\"Seoul\"}" },
            });
            push({ type: "response.completed", response: { id: "resp_1", usage: { output_tokens: 19 } } });
            controller.close();
          },
        }) as BodyInit,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.6-terra",
          max_tokens: 128,
          messages: [{ role: "user", content: "weather?" }],
          stream: true,
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.text();
      const payloads = body
        .split("\n")
        .filter(line => line.startsWith("data: "))
        .map(line => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);

      expect(payloads.find(p => p.type === "content_block_start")).toEqual({
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "call_1", name: "get_weather", input: {} },
      });
      expect(payloads.find(p => p.type === "content_block_delta")).toEqual({
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: "{\"city\":\"Seoul\"}" },
      });
      expect(payloads.find(p => p.type === "message_delta")).toMatchObject({
        delta: { stop_reason: "tool_use" },
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("streams OpenAI Responses SSE back as Anthropic Messages SSE", async () => {
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60 * 60 * 1000,
        enabled: true,
      }),
      forwardOpenAI: async () => new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode("data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_1\",\"model\":\"gpt-5.5\"}}\n\n"));
            controller.enqueue(encoder.encode("data: {\"type\":\"response.output_text.delta\",\"delta\":\"Hi\"}\n\n"));
            controller.enqueue(encoder.encode("data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\",\"model\":\"gpt-5.5\",\"usage\":{\"input_tokens\":3,\"output_tokens\":1}}}\n\n"));
            controller.close();
          },
        }) as BodyInit,
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        },
      ),
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.5",
          max_tokens: 128,
          messages: [{ role: "user", content: "hi" }],
          stream: true,
        }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const text = await res.text();
      expect(text).toContain("data: {\"type\":\"message_start\"");
      expect(text).toContain("data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hi\"}}");
      expect(text).toContain("data: {\"type\":\"message_stop\"}");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("forwards a non-2xx OpenAI status as-is for explicit openai/* routing (not fallback)", async () => {
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60 * 60 * 1000,
        enabled: true,
      }),
      forwardOpenAI: async () => new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429,
        headers: { "content-type": "application/json" },
      }),
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.5",
          messages: [{ role: "user", content: "hi" }],
        }),
      });

      // 429 has no JSON body translator branch of its own — openAIResponseToAnthropicMessage
      // still runs on whatever JSON came back, but the status code itself must pass through.
      expect(res.status).toBe(429);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("returns 502 for explicit openai/* routing when the OpenAI request itself throws", async () => {
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "openai-victor",
        provider: "openai_subscription",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60 * 60 * 1000,
        enabled: true,
      }),
      forwardOpenAI: async () => { throw new Error("network unreachable"); },
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.5",
          messages: [{ role: "user", content: "hi" }],
        }),
      });

      expect(res.status).toBe(502);
      expect((await res.json()).error.type).toBe("api_error");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("passes non-openai models to later Anthropic proxy middleware with replayable raw body", async () => {
    const app = express();
    const nextSpy = vi.fn();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => null,
      forwardOpenAI: async () => new Response("unused"),
    });
    app.use("/v1/messages", (req, res) => {
      nextSpy();
      res.json({
        rawBody: req._ccRawBody?.toString("utf8"),
      });
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const body = {
        model: "claude/sonnet",
        messages: [{ role: "user", content: "hi" }],
      };
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ rawBody: JSON.stringify(body) });
      expect(nextSpy).toHaveBeenCalledOnce();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("strips the anthropic/ prefix discovery adds before the Anthropic proxy sees the body", async () => {
    const app = express();
    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => null,
      forwardOpenAI: async () => new Response("unused"),
    });
    app.use("/v1/messages", (req, res) => {
      res.json({ model: req._ccAnthropicModel, rawBody: req._ccRawBody?.toString("utf8") });
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");
    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "anthropic/claude-mythos-5-2", messages: [{ role: "user", content: "hi" }] }),
      });
      const out = await res.json() as { model: string; rawBody: string };
      expect(out.model).toBe("claude-mythos-5-2");
      expect(JSON.parse(out.rawBody).model).toBe("claude-mythos-5-2");
    } finally {
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
  });

  it("reports an explicit openai/* request so it is not invisible in logs", async () => {
    const onExplicitRoute = vi.fn();
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "codex", provider: "openai_subscription", accessToken: "a",
        refreshToken: "r", expiresAt: Date.now() + 3_600_000, enabled: true,
      }),
      modelRouting: { openAIAliases: { fast: "gpt-5.6-luna" } },
      onExplicitRoute,
      forwardOpenAI: async () => new Response(JSON.stringify({
        id: "r", model: "gpt-5.6-luna",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
        usage: {},
      }), { status: 200, headers: { "content-type": "application/json" } }),
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/fast", max_tokens: 8,
          messages: [{ role: "user", content: "hi" }], stream: false,
        }),
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }

    // The alias is reported resolved, matching what actually went upstream.
    expect(onExplicitRoute).toHaveBeenCalledWith(expect.objectContaining({
      openAIAccountId: "codex",
      upstreamModel: "gpt-5.6-luna",
      usage: { input_tokens: 0, output_tokens: 0 },
      method: "POST",
      path: "/v1/messages",
      statusCode: 200,
      source: "api",
    }));
    expect(onExplicitRoute.mock.calls[0]?.[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it("degrades to Anthropic when a 200 stream carries an upstream rejection", async () => {
    // Codex reports an over-long context as response.failed inside a 200
    // stream. Treating that as success would hand the client an empty message.
    const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
    const nextSpy = vi.fn();
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "codex", provider: "openai_subscription", accessToken: "a",
        refreshToken: "r", expiresAt: Date.now() + 3_600_000, enabled: true,
      }),
      modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
      crossProviderFallback: true,
      hasAvailableAnthropicAccount: () => false,
      forwardOpenAI: async () => new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode(sse({ type: "response.created", response: { id: "r" } })));
            controller.enqueue(encoder.encode(sse({
              type: "response.failed",
              response: { id: "r", error: { message: "Your input exceeds the context window of this model." } },
            })));
            controller.close();
          },
        }) as BodyInit,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    });
    app.use((_req, _res, next) => { nextSpy(); next(); });
    app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-5", max_tokens: 8,
          messages: [{ role: "user", content: "hi" }], stream: true,
        }),
      });

      expect(await res.json()).toEqual({ servedBy: "anthropic" });
      expect(nextSpy).toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  it("degrades to Anthropic when a tool stream is invalid before the first byte", async () => {
    // The fail-closed guards raise OpenAIProtocolError. Nothing had been
    // written yet, so the request is still salvageable: it must reach
    // Anthropic, not end as an empty 200 the client cannot distinguish from a
    // real answer.
    const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
    const nextSpy = vi.fn();
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      getOpenAIAccount: () => ({
        id: "codex", provider: "openai_subscription", accessToken: "a",
        refreshToken: "r", expiresAt: Date.now() + 3_600_000, enabled: true,
      }),
      modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
      crossProviderFallback: true,
      hasAvailableAnthropicAccount: () => false,
      forwardOpenAI: async () => new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode(sse({ type: "response.created", response: { id: "r" } })));
            // A function call announced with no name: unrunnable.
            controller.enqueue(encoder.encode(sse({
              type: "response.output_item.added",
              output_index: 0,
              item: { type: "function_call", call_id: "c1", name: "" },
            })));
            controller.close();
          },
        }) as BodyInit,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    });
    app.use((_req, _res, next) => { nextSpy(); next(); });
    app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-5", max_tokens: 8,
          messages: [{ role: "user", content: "hi" }], stream: true,
        }),
      });

      expect(await res.json()).toEqual({ servedBy: "anthropic" });
      expect(nextSpy).toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  // AGT-3898: Codex keeps generating for as long as its stream is read, so a
  // reader left running after the client leaves spends quota on nobody.
  describe("when the client hangs up mid-response", () => {
    const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

    /** An upstream that sends an opening and some text, then never finishes. */
    const endlessUpstream = () => {
      const state = { cancelled: 0, opened: 0 };
      const response = () => { state.opened++; return new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode(sse({ type: "response.created", response: { id: "r" } })));
            controller.enqueue(encoder.encode(sse({ type: "response.output_text.delta", output_index: 0, delta: "Partial" })));
          },
          cancel() { state.cancelled++; },
        }) as BodyInit,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ); };
      return { state, response };
    };

    const mount = (upstream: ReturnType<typeof endlessUpstream>) => {
      const onExplicitRoute = vi.fn();
      const app = express();
      mountMessagesCrossProviderRoute(app, {
        onExplicitRoute,
        getOpenAIAccount: () => ({
          id: "codex", provider: "openai_subscription", accessToken: "a",
          refreshToken: "r", expiresAt: Date.now() + 3_600_000, enabled: true,
        }),
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        forwardOpenAI: async () => upstream.response(),
      });
      return { app, onExplicitRoute };
    };

    const until = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 10));
    };

    const withServer = async (app: express.Express, run: (port: number) => Promise<void>) => {
      const server = createServer(app);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");
      try {
        await run(address.port);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          server.close(err => err ? reject(err) : resolve());
        });
      }
    };

    const post = (port: number, stream: boolean, signal: AbortSignal) =>
      fetch(`http://127.0.0.1:${port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.6-terra", max_tokens: 8,
          messages: [{ role: "user", content: "hi" }], stream,
        }),
        signal,
      });

    it("cancels the upstream stream and reports a disconnect, not a failure", async () => {
      const upstream = endlessUpstream();
      const { app, onExplicitRoute } = mount(upstream);

      await withServer(app, async port => {
        const abort = new AbortController();
        const res = await post(port, true, abort.signal);
        const reader = res.body!.getReader();
        const { value } = await reader.read();
        // The partial answer reached the client before it left.
        expect(new TextDecoder().decode(value)).toContain("message_start");
        abort.abort();

        await until(() => onExplicitRoute.mock.calls.length > 0 && upstream.state.cancelled > 0);
        expect(upstream.state.cancelled).toBe(1);
        expect(onExplicitRoute).toHaveBeenCalledTimes(1);
        const info = onExplicitRoute.mock.calls[0]![0];
        expect(info.clientClosed).toBe(true);
        // The account did nothing wrong: blaming it would move the session.
        expect(info.failedAfterStart).toBeUndefined();
      });
    });

    it("cancels the upstream while collecting a non-stream answer", async () => {
      // Codex always streams, so a non-stream request still holds a reader open
      // until the answer is complete.
      const upstream = endlessUpstream();
      const { app, onExplicitRoute } = mount(upstream);

      await withServer(app, async port => {
        const abort = new AbortController();
        const pending = post(port, false, abort.signal).catch(() => null);
        // Hang up only once the upstream answer is open: a fixed sleep let a
        // loaded host abort before there was anything to cancel.
        await until(() => upstream.state.opened > 0);
        abort.abort();
        await pending;

        await until(() => onExplicitRoute.mock.calls.length > 0 && upstream.state.cancelled > 0);
        expect(upstream.state.cancelled).toBe(1);
        expect(onExplicitRoute).toHaveBeenCalledWith(expect.objectContaining({ clientClosed: true }));
        expect(onExplicitRoute.mock.calls[0]![0].failedAfterStart).toBeUndefined();
      });
    });
  });

  it("ends an already-started stream with an error event when the tool call turns out invalid", async () => {
    // Past the first byte nothing can be retried. The stream must still carry
    // a terminal error: stopping silently leaves the client unable to tell a
    // refused response from a complete one.
    const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
    const onExplicitRoute = vi.fn();
    const app = express();

    mountMessagesCrossProviderRoute(app, {
      onExplicitRoute,
      getOpenAIAccount: () => ({
        id: "codex", provider: "openai_subscription", accessToken: "a",
        refreshToken: "r", expiresAt: Date.now() + 3_600_000, enabled: true,
      }),
      modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
      forwardOpenAI: async () => new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode(sse({ type: "response.created", response: { id: "r" } })));
            // Real text goes out first, committing the response...
            controller.enqueue(encoder.encode(sse({ type: "response.output_text.delta", output_index: 0, delta: "Checking" })));
            // ...then a tool call whose arguments never parse.
            controller.enqueue(encoder.encode(sse({
              type: "response.output_item.added",
              output_index: 1,
              item: { type: "function_call", call_id: "c1", name: "search" },
            })));
            controller.enqueue(encoder.encode(sse({
              type: "response.function_call_arguments.delta", output_index: 1, delta: "{\"q\":\"unter",
            })));
            controller.enqueue(encoder.encode(sse({
              type: "response.output_item.done", output_index: 1, item: { type: "function_call" },
            })));
            controller.close();
          },
        }) as BodyInit,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-5.6-terra", max_tokens: 8,
          messages: [{ role: "user", content: "hi" }], stream: true,
        }),
      });

      const body = await res.text();
      expect(body).toContain("Checking");
      expect(body).toContain('"type":"error"');
      expect(body).toContain("Invalid or incomplete response from OpenAI");

      // Arguments stream out as they arrive, so the partial JSON has already
      // gone — that cannot be undone once the response is committed. What the
      // guard buys is that the tool call is never *completed*: the block is
      // never stopped and no message_delta/message_stop arrives, so a client
      // reading to the end sees a terminated response rather than a tool call
      // it should run. The error event is the last thing on the wire.
      expect(body).not.toContain("content_block_stop");
      expect(body).not.toContain("message_delta");
      expect(body).not.toContain("message_stop");
      expect(body.trimEnd().endsWith(
        'data: {"type":"error","error":{"type":"api_error","message":"Invalid or incomplete response from OpenAI"}}',
      )).toBe(true);

      // The account handed over an unrunnable tool call, so it must be reported
      // as having failed rather than as a clean route — otherwise the session
      // stays pinned to it and hits the same truncation every turn.
      expect(onExplicitRoute).toHaveBeenCalledWith(expect.objectContaining({ failedAfterStart: true }));
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
      });
    }
  });

  describe("session affinity", () => {
    const openAIAccount = {
      id: "openai-victor",
      provider: "openai_subscription" as const,
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: Date.now() + 60 * 60 * 1000,
      enabled: true,
    };

    async function withServer(app: express.Express, fn: (url: string) => Promise<void>) {
      const server = createServer(app);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");
      try {
        await fn(`http://127.0.0.1:${address.port}`);
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close(err => err ? reject(err) : resolve());
        });
      }
    }

    it("routes a Claude-model request to OpenAI when the session is pinned there", async () => {
      const app = express();
      const forwarded: OpenAIResponsesRequest[] = [];
      const onSessionRoute = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        onSessionRoute,
        forwardOpenAI: async ({ body }) => {
          forwarded.push(body);
          return new Response(JSON.stringify({
            id: "resp_1", model: "gpt-5.6-terra",
            output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] }],
            usage: { input_tokens: 4, output_tokens: 1 },
          }), { status: 200, headers: { "content-type": "application/json" } });
        },
      });

      await withServer(app, async (url) => {
        const res = await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-1" },
          body: JSON.stringify({
            model: "claude-sonnet-5",        // a Claude model, not openai/*
            max_tokens: 128,
            messages: [{ role: "user", content: "hi" }],
            stream: false,
          }),
        });

        expect(res.status).toBe(200);
        // The pinned session resolved "openai/default" to the configured model.
        expect(forwarded[0]?.model).toBe("gpt-5.6-terra");
      });

      expect(onSessionRoute).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: "sess-1",
        openAIAccountId: "openai-victor",
        upstreamModel: "gpt-5.6-terra",
        usage: { input_tokens: 4, output_tokens: 1 },
        method: "POST",
        path: "/v1/messages",
        statusCode: 200,
        source: "cli",
      }));
      expect(onSessionRoute.mock.calls[0]?.[0].durationMs).toBeGreaterThanOrEqual(0);
    });

    it("sends a pinned session to its own OpenAI account instead of the next in rotation", async () => {
      const app = express();
      const second = { ...openAIAccount, id: "openai-second" };
      const accounts = [openAIAccount, second];
      const used: string[] = [];
      let rotation = 0;

      mountMessagesCrossProviderRoute(app, {
        // Mirrors the real picker: a preferred id wins, otherwise rotate.
        getOpenAIAccount: (preferredAccountId?: string) => {
          if (preferredAccountId) return accounts.find(a => a.id === preferredAccountId) ?? null;
          return accounts[rotation++ % accounts.length];
        },
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-second" }),
        forwardOpenAI: async ({ account }) => {
          used.push(account.id);
          return new Response(JSON.stringify({
            id: "resp_1", model: "gpt-5.6-terra",
            output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
            usage: { input_tokens: 1, output_tokens: 1 },
          }), { status: 200, headers: { "content-type": "application/json" } });
        },
      });

      await withServer(app, async (url) => {
        for (let i = 0; i < 2; i++) {
          await fetch(`${url}/v1/messages`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-pinned" },
            body: JSON.stringify({
              model: "claude-sonnet-5", max_tokens: 8,
              messages: [{ role: "user", content: "hi" }], stream: false,
            }),
          });
        }
      });

      // Rotation would have produced [openai-victor, openai-second].
      expect(used).toEqual(["openai-second", "openai-second"]);
    });

    it("keeps an explicit openai/* request on the account its session is already pinned to", async () => {
      const app = express();
      const second = { ...openAIAccount, id: "openai-second" };
      const accounts = [openAIAccount, second];
      const used: string[] = [];
      const resolveSessionTarget = vi.fn();
      let rotation = 0;

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: (preferredAccountId?: string) => {
          if (preferredAccountId) return accounts.find(a => a.id === preferredAccountId) ?? null;
          return accounts[rotation++ % accounts.length];
        },
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        peekSessionTarget: () => ({ provider: "openai", accountId: "openai-second" }),
        resolveSessionTarget,
        forwardOpenAI: async ({ account }) => {
          used.push(account.id);
          return new Response(JSON.stringify({
            id: "r", model: "gpt-5.6-terra",
            output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
            usage: { input_tokens: 1, output_tokens: 1 },
          }), { status: 200, headers: { "content-type": "application/json" } });
        },
      });

      await withServer(app, async (url) => {
        for (let i = 0; i < 2; i++) {
          await fetch(`${url}/v1/messages`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-x" },
            body: JSON.stringify({
              model: "openai/gpt-5.6-terra", max_tokens: 8,
              messages: [{ role: "user", content: "hi" }], stream: false,
            }),
          });
        }
      });

      expect(used).toEqual(["openai-second", "openai-second"]);
      // Peeking must not create an assignment. This is a deliberate trade-off:
      // an unassigned session calling openai/* keeps plain picker rotation
      // (so with 2+ OpenAI accounts those calls are not account-affine), but in
      // exchange one explicit call never silently commits the session — and
      // therefore its later Claude-model requests — to OpenAI. Diverting a
      // whole conversation on the strength of a single explicit call is the
      // worse surprise of the two.
      expect(resolveSessionTarget).not.toHaveBeenCalled();
    });

    it("echoes the requested Claude model in responses served by OpenAI", async () => {
      // Claude Code treats "gpt-5.6-*" as an unrecognised model and clamps its
      // assumed context window to 200k, which sends long sessions into
      // autocompact thrashing. The proxy therefore reports the model the
      // client asked for; the upstream model stays visible in logs/dashboard.
      const app = express();
      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        forwardOpenAI: async () => new Response(JSON.stringify({
          id: "resp_1", model: "gpt-5.6-terra",
          output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] }],
          usage: { input_tokens: 40, output_tokens: 2 },
        }), { status: 200, headers: { "content-type": "application/json" } }),
      });

      await withServer(app, async (url) => {
        const res = await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-echo" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: false,
          }),
        });
        const body = await res.json() as { model: string; usage: { input_tokens: number } };

        expect(body.model).toBe("claude-sonnet-5");
        expect(body.usage.input_tokens).toBe(40);
      });
    });

    it("streams the requested Claude model and honest usage back for a pinned session", async () => {
      const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
      const app = express();
      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        forwardOpenAI: async () => new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              const push = (event: unknown) => controller.enqueue(encoder.encode(sse(event)));
              push({ type: "response.created", response: { id: "r", model: "gpt-5.6-terra" } });
              push({ type: "response.output_text.delta", output_index: 0, delta: "hi" });
              push({ type: "response.completed", response: { id: "r", usage: { input_tokens: 55, output_tokens: 3 } } });
              controller.close();
            },
          }) as BodyInit,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      });

      await withServer(app, async (url) => {
        const res = await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-echo-s" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: true,
          }),
        });
        const text = await res.text();
        const events = text.split("\n").filter(l => l.startsWith("data: "))
          .map(l => JSON.parse(l.slice(6)) as Record<string, any>);

        expect(events.find(e => e.type === "message_start")?.message.model).toBe("claude-sonnet-5");
        expect(events.find(e => e.type === "message_delta")?.usage).toEqual({ input_tokens: 55, output_tokens: 3 });
      });
    });

    it("does not rename the model on an explicit openai/* request", async () => {
      const app = express();
      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: {},
        forwardOpenAI: async () => new Response(JSON.stringify({
          id: "r", model: "gpt-5.6-luna",
          output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
          usage: {},
        }), { status: 200, headers: { "content-type": "application/json" } }),
      });

      await withServer(app, async (url) => {
        const res = await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "openai/gpt-5.6-luna", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: false,
          }),
        });

        // The caller named the OpenAI model on purpose — reporting it back is
        // accurate, not a compatibility hazard.
        expect(((await res.json()) as { model: string }).model).toBe("gpt-5.6-luna");
      });
    });

    it("re-pins the session to Anthropic when its OpenAI account refuses it", async () => {
      // Codex refuses a session whose context has outgrown its window, and the
      // refusal arrives inside a 200 stream. Without a re-pin the openai pin
      // survives, the downstream Anthropic handler ignores it, and every later
      // request round-robins — rewriting the whole prompt cache each time.
      const app = express();
      const seen: Array<SessionTarget | undefined> = [];

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        onOpenAISessionUnservable: () => ({ provider: "anthropic", accountId: "kyte" }),
        forwardOpenAI: async () => new Response("context too long", { status: 400 }),
      });
      app.use("/v1/messages", (req, res) => {
        seen.push(req._ccSessionTarget);
        res.json({ ok: true });
      });

      await withServer(app, async (url) => {
        await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-refused" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: false,
          }),
        });
      });

      expect(seen).toEqual([{ provider: "anthropic", accountId: "kyte" }]);
    });

    it("re-pins after a failure that arrives mid-response", async () => {
      // Once bytes are out the response cannot be retried — but the account
      // still failed, and leaving the session on it means a truncated answer
      // every turn while the logs read as success.
      const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
      const app = express();
      const onSessionRoute = vi.fn();
      const onOpenAISessionUnservable = vi.fn(
        () => ({ provider: "anthropic", accountId: "kyte" }) as SessionTarget,
      );

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        onSessionRoute,
        onOpenAISessionUnservable,
        forwardOpenAI: async () => {
          // pull(), not start(): controller.error() discards anything still
          // queued, so enqueueing and erroring in one tick would mean no byte
          // ever reached the client — the opposite of the case under test.
          const encoder = new TextEncoder();
          let stage = 0;
          return new Response(
            new ReadableStream({
              pull(controller) {
                if (stage === 0) {
                  controller.enqueue(encoder.encode(sse({ type: "response.created", response: { id: "r" } })));
                } else if (stage === 1) {
                  // Real content: this commits the response, nothing can be retried.
                  controller.enqueue(encoder.encode(sse({
                    type: "response.output_text.delta", output_index: 0, delta: "partial",
                  })));
                } else {
                  controller.error(new Error("upstream died mid-generation"));
                }
                stage++;
              },
            }) as BodyInit,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        },
      });

      await withServer(app, async (url) => {
        await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-midfail" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: true,
          }),
        });
      });

      expect(onOpenAISessionUnservable).toHaveBeenCalledWith("sess-midfail");
      expect(onSessionRoute).toHaveBeenCalledWith(
        expect.objectContaining({ failedAfterStart: true }),
      );
    });

    it("re-pins when response.failed arrives after partial content", async () => {
      // Codex can accept, emit some output, then report the failure as an
      // event rather than dropping the connection. Same consequence for the
      // session, different shape on the wire.
      const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
      const app = express();
      const onSessionRoute = vi.fn();
      const onOpenAISessionUnservable = vi.fn(
        () => ({ provider: "anthropic", accountId: "kyte" }) as SessionTarget,
      );

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        onSessionRoute,
        onOpenAISessionUnservable,
        forwardOpenAI: async () => new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              const push = (e: unknown) => controller.enqueue(encoder.encode(sse(e)));
              push({ type: "response.created", response: { id: "r" } });
              push({ type: "response.output_text.delta", output_index: 0, delta: "partial" });
              push({ type: "response.failed", response: { error: { message: "gave up" } } });
              controller.close();
            },
          }) as BodyInit,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      });

      await withServer(app, async (url) => {
        await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-lateffail" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: true,
          }),
        });
      });

      expect(onOpenAISessionUnservable).toHaveBeenCalledWith("sess-lateffail");
      // The activity row must not read as a clean route either.
      expect(onSessionRoute).toHaveBeenCalledWith(
        expect.objectContaining({ failedAfterStart: true }),
      );
    });

    it("reports a mid-response failure on the explicit openai/* route too", async () => {
      // This route deliberately does not move pins, but a truncated answer
      // still must not be recorded as a clean route.
      const app = express();
      const onExplicitRoute = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        onExplicitRoute,
        forwardOpenAI: async () => new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              const push = (e: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
              push({ type: "response.created", response: { id: "r" } });
              push({ type: "response.output_text.delta", output_index: 0, delta: "partial" });
              push({ type: "response.failed", response: { error: { message: "gave up" } } });
              controller.close();
            },
          }) as BodyInit,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      });

      await withServer(app, async (url) => {
        const res = await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "openai/gpt-5.6-terra", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: true,
          }),
        });
        await res.text();
      });

      expect(onExplicitRoute).toHaveBeenCalledWith(
        expect.objectContaining({ failedAfterStart: true }),
      );
    });

    it("falls through instead of committing an empty 200 when the stream dies before any content", async () => {
      // The stream opens, then the transport drops before a single delta. No
      // header has been flushed yet, so this is still recoverable — ending the
      // response here would hand the client a blank success and record the
      // account as having served the session.
      const app = express();
      const onSessionRoute = vi.fn();
      const onOpenAISessionUnservable = vi.fn(
        () => ({ provider: "anthropic", accountId: "kyte" }) as SessionTarget,
      );
      const fellThrough = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        onSessionRoute,
        onOpenAISessionUnservable,
        forwardOpenAI: async () => new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.created", response: { id: "r" } })}\n\n`));
            },
            pull(controller) {
              controller.error(new Error("connection reset"));
            },
          }) as BodyInit,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      });
      // Stands in for the Anthropic proxy this route falls through to.
      app.use((_req, res) => { fellThrough(); res.status(200).json({ served: "anthropic" }); });

      await withServer(app, async (url) => {
        const res = await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-early-drop" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: true,
          }),
        });
        expect(await res.json()).toEqual({ served: "anthropic" });
      });

      expect(fellThrough).toHaveBeenCalledTimes(1);
      // Nothing was served by OpenAI, so it must not be logged as a route.
      expect(onSessionRoute).not.toHaveBeenCalled();
    });

    // Uses a *streaming* upstream on purpose. A non-streaming response returns
    // before any of this logic runs, so asserting there proves nothing — the
    // path that could wrongly raise the flag is the one that streamed cleanly.
    it("does not mark a clean streamed response as failed", async () => {
      const app = express();
      const onSessionRoute = vi.fn();
      const onOpenAISessionUnservable = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        onSessionRoute,
        onOpenAISessionUnservable,
        forwardOpenAI: async () => new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              const push = (e: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
              push({ type: "response.created", response: { id: "r", model: "gpt-5.6-terra" } });
              push({ type: "response.output_text.delta", output_index: 0, delta: "ok" });
              push({ type: "response.completed", response: { id: "r", model: "gpt-5.6-terra", usage: { input_tokens: 3, output_tokens: 1 } } });
              controller.close();
            },
          }) as BodyInit,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      });

      await withServer(app, async (url) => {
        const res = await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-clean" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: true,
          }),
        });
        await res.text();
      });

      expect(onOpenAISessionUnservable).not.toHaveBeenCalled();
      expect(onSessionRoute.mock.calls[0]?.[0].failedAfterStart).toBeUndefined();
    });

    it("re-pins when the refusal arrives inside a 200 stream", async () => {
      // This is the shape actually seen in production: Codex accepts the
      // connection, then reports the failure as a response.failed event. No
      // HTTP status marks it, so only this path can notice the account is
      // unusable for this session.
      const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
      const app = express();
      const seen: Array<SessionTarget | undefined> = [];

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        onOpenAISessionUnservable: () => ({ provider: "anthropic", accountId: "kyte" }),
        forwardOpenAI: async () => new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(encoder.encode(sse({ type: "response.created", response: { id: "r" } })));
              controller.enqueue(encoder.encode(sse({
                type: "response.failed",
                response: { error: { message: "input exceeds the context window" } },
              })));
              controller.close();
            },
          }) as BodyInit,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      });
      app.use("/v1/messages", (req, res) => {
        seen.push(req._ccSessionTarget);
        res.json({ ok: true });
      });

      await withServer(app, async (url) => {
        await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-stream-refused" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: true,
          }),
        });
      });

      expect(seen).toEqual([{ provider: "anthropic", accountId: "kyte" }]);
    });

    it("leaves the pin alone when nothing offers a replacement", async () => {
      const app = express();
      const seen: Array<SessionTarget | undefined> = [];

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "openai", accountId: "openai-victor" }),
        onOpenAISessionUnservable: () => null,
        forwardOpenAI: async () => new Response("nope", { status: 500 }),
      });
      app.use("/v1/messages", (req, res) => {
        seen.push(req._ccSessionTarget);
        res.json({ ok: true });
      });

      await withServer(app, async (url) => {
        await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-none" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 8,
            messages: [{ role: "user", content: "hi" }], stream: false,
          }),
        });
      });

      expect(seen).toEqual([{ provider: "openai", accountId: "openai-victor" }]);
    });

    it("passes through to the Anthropic proxy when the session is pinned to Anthropic", async () => {
      const app = express();
      const forwardOpenAI = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget: () => ({ provider: "anthropic", accountId: "intrect" }),
        forwardOpenAI,
      });
      app.use((req, res) => {
        // Stand-in for the downstream Anthropic proxy — assert the pin was stashed.
        res.status(200).json({ pinned: req._ccSessionTarget });
      });

      await withServer(app, async (url) => {
        const res = await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-2" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 128,
            messages: [{ role: "user", content: "hi" }], stream: false,
          }),
        });

        expect(await res.json()).toEqual({ pinned: { provider: "anthropic", accountId: "intrect" } });
        expect(forwardOpenAI).not.toHaveBeenCalled();
      });
    });

    it("does not resolve a session target when the request carries no session header", async () => {
      const app = express();
      const resolveSessionTarget = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        resolveSessionTarget,
      });
      app.use((_req, res) => res.status(200).json({ ok: true }));

      await withServer(app, async (url) => {
        await fetch(`${url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "claude-sonnet-5", max_tokens: 128,
            messages: [{ role: "user", content: "hi" }], stream: false,
          }),
        });

        expect(resolveSessionTarget).not.toHaveBeenCalled();
      });
    });
  });

  describe("cross-provider fallback", () => {
    async function withServer(
      app: express.Express,
      run: (baseUrl: string) => Promise<void>,
    ): Promise<void> {
      const server = createServer(app);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");
      try {
        await run(`http://127.0.0.1:${address.port}`);
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close(err => err ? reject(err) : resolve());
        });
      }
    }

    function jsonOpenAIResponse(text: string) {
      return async () => new Response(JSON.stringify({
        id: "resp_fallback",
        model: "gpt-5-codex",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }

    it("does NOT fall back when crossProviderFallback is disabled, even if Anthropic is exhausted", async () => {
      const app = express();
      const nextSpy = vi.fn();
      const getOpenAIAccount = vi.fn(() => null);

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount,
        forwardOpenAI: async () => new Response("unused"),
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        // crossProviderFallback intentionally omitted — default off
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.json({ ok: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(nextSpy).toHaveBeenCalledOnce();
        expect(getOpenAIAccount).not.toHaveBeenCalled();
      });
    });

    it("preserves the request's tier when routing to OpenAI", async () => {
      const seen: Array<{ requested: string; sent: string }> = [];
      const app = express();

      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => ({
          id: "codex", provider: "openai_subscription", accessToken: "a",
          refreshToken: "r", expiresAt: Date.now() + 3_600_000, enabled: true,
        }),
        modelRouting: {
          openAIDefaultModel: "gpt-5-codex",
          openAITierMap: { opus: "gpt-5.6-sol", sonnet: "gpt-5.6-terra", haiku: "gpt-5.6-luna" },
        },
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        forwardOpenAI: async ({ body }) => {
          seen.push({ requested: "", sent: body.model });
          return new Response(JSON.stringify({
            id: "r", model: body.model,
            output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
            usage: {},
          }), { status: 200, headers: { "content-type": "application/json" } });
        },
      });

      const server = createServer(app);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");

      try {
        for (const model of ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"]) {
          await fetch(`http://127.0.0.1:${address.port}/v1/messages`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: "user", content: "hi" }] }),
          });
        }
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close(err => err ? reject(err) : resolve());
        });
      }

      // Each tier keeps its own counterpart instead of collapsing onto one model.
      expect(seen.map(s => s.sent)).toEqual(["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"]);
    });

    it("falls back to the configured default model when the Claude model has no known tier", async () => {
      const app = express();
      const nextSpy = vi.fn();
      const forwardedBodies: OpenAIResponsesRequest[] = [];
      const onFallback = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        getOpenAIAccount: () => ({
          id: "codex",
          provider: "openai_subscription",
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: Date.now() + 60 * 60 * 1000,
          enabled: true,
        }),
        forwardOpenAI: async ({ body }) => {
          forwardedBodies.push(body);
          return jsonOpenAIResponse("Done.")();
        },
        onFallback,
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.json({ ok: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          // Not a recognised family word, so no tier can be inferred.
          body: JSON.stringify({ model: "claude-instant-1", max_tokens: 64, messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(forwardedBodies[0]?.model).toBe("gpt-5-codex");
        expect(nextSpy).not.toHaveBeenCalled();
        expect(onFallback).toHaveBeenCalledWith(expect.objectContaining({
          openAIAccountId: "codex",
          upstreamModel: "gpt-5-codex",
          usage: { input_tokens: 1, output_tokens: 1 },
          method: "POST",
          path: "/v1/messages",
          statusCode: 200,
          source: "api",
        }));
        expect(onFallback.mock.calls[0]?.[0].durationMs).toBeGreaterThanOrEqual(0);
      });
    });

    it("falls through to next() (no error) when Anthropic is exhausted and no OpenAI account is available", async () => {
      const app = express();
      const nextSpy = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        getOpenAIAccount: () => null,
        forwardOpenAI: async () => new Response("unused"),
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.status(200).json({ degraded: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ degraded: true });
        expect(nextSpy).toHaveBeenCalledOnce();
      });
    });

    it("falls through to next() (no error) when the OpenAI account fails to prepare/refresh", async () => {
      const app = express();
      const nextSpy = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        getOpenAIAccount: () => ({
          id: "codex",
          provider: "openai_subscription",
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: Date.now() + 60 * 60 * 1000,
          enabled: true,
        }),
        prepareOpenAIAccount: async () => false,
        forwardOpenAI: async () => new Response("unused"),
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.status(200).json({ degraded: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ degraded: true });
        expect(nextSpy).toHaveBeenCalledOnce();
      });
    });

    it("falls through without calling getOpenAIAccount when no OpenAI default model is configured", async () => {
      const app = express();
      const nextSpy = vi.fn();
      const getOpenAIAccount = vi.fn(() => null);

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        // modelRouting.openAIDefaultModel intentionally unset
        getOpenAIAccount,
        forwardOpenAI: async () => new Response("unused"),
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.json({ ok: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(nextSpy).toHaveBeenCalledOnce();
        expect(getOpenAIAccount).not.toHaveBeenCalled();
      });
    });

    it("does not touch OpenAI at all when Anthropic still has capacity", async () => {
      const app = express();
      const nextSpy = vi.fn();
      const getOpenAIAccount = vi.fn(() => null);

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => true,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        getOpenAIAccount,
        forwardOpenAI: async () => new Response("unused"),
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.json({ ok: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(nextSpy).toHaveBeenCalledOnce();
        expect(getOpenAIAccount).not.toHaveBeenCalled();
      });
    });

    it("falls through to next() (does not surface it) when OpenAI itself responds with an error status", async () => {
      const app = express();
      const nextSpy = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        getOpenAIAccount: () => ({
          id: "codex",
          provider: "openai_subscription",
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: Date.now() + 60 * 60 * 1000,
          enabled: true,
        }),
        forwardOpenAI: async () => new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        }),
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.status(200).json({ degraded: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ degraded: true });
        expect(nextSpy).toHaveBeenCalledOnce();
      });
    });

    it("falls through to next() (no crash) when prepareOpenAIAccount (token refresh) throws", async () => {
      const app = express();
      const nextSpy = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        getOpenAIAccount: () => ({
          id: "codex",
          provider: "openai_subscription",
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: Date.now() + 60 * 60 * 1000,
          enabled: true,
        }),
        prepareOpenAIAccount: async () => { throw new Error("refresh endpoint unreachable"); },
        forwardOpenAI: async () => new Response("unused"),
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.status(200).json({ degraded: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ degraded: true });
        expect(nextSpy).toHaveBeenCalledOnce();
      });
    });

    it("falls through to next() (no crash) when the OpenAI request itself throws", async () => {
      const app = express();
      const nextSpy = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        getOpenAIAccount: () => ({
          id: "codex",
          provider: "openai_subscription",
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: Date.now() + 60 * 60 * 1000,
          enabled: true,
        }),
        forwardOpenAI: async () => { throw new Error("network unreachable"); },
      });
      app.use("/v1/messages", (req, res) => { nextSpy(); res.status(200).json({ degraded: true }); });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ degraded: true });
        expect(nextSpy).toHaveBeenCalledOnce();
      });
    });

    it("does not touch explicit openai/* routing behavior (onFallback never fires for it)", async () => {
      const app = express();
      const onFallback = vi.fn();

      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5-codex" },
        getOpenAIAccount: () => ({
          id: "codex",
          provider: "openai_subscription",
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: Date.now() + 60 * 60 * 1000,
          enabled: true,
        }),
        forwardOpenAI: jsonOpenAIResponse("Done."),
        onFallback,
      });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "openai/gpt-5-codex", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(res.status).toBe(200);
        expect(onFallback).not.toHaveBeenCalled();
      });
    });
    it("hands a planned spill to OpenGateway when Ollama does not answer", async () => {
      // The chain's last provider must know the planner's lane: with Ollama's
      // credit spent (or its own 429), a planned spill that fell through to
      // OpenGateway used to judge "anthropic-available" and drop back onto the
      // pool the planner was sparing.
      const app = express();
      let ogModel: string | undefined;
      const served: unknown[] = [];
      mountMessagesCrossProviderRoute(app, {
        onOpenGatewayFallback: info => { served.push({ spill: info.spill, spillCause: info.spillCause }); },
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => true,
        getOpenAIAccount: () => null,
        ollamaFallback: {
          config: {
            baseUrl: "http://ollama.invalid", apiKeyEnv: "K", minWaitSeconds: 0, model: "glm:cloud",
            tierMap: {}, tierEffort: {}, contextTokens: 1_600_000, keyRequired: false, autoTierMap: false, spill: null,
          },
          poolWaitSeconds: () => 0,
          apiKey: () => "k",
          timeoutMs: 1_000,
          // Ollama refuses: the chain then asks OpenGateway.
          fetchImpl: (async () => {
            throw new Error("ollama down");
          }) as unknown as typeof fetch,
          plannedSpill: () => true,
        },
        opengatewayFallback: {
          config: {
            baseUrl: "http://og.invalid", apiKeyEnv: "K", minWaitSeconds: 0, model: "og-model",
            tierMap: {}, tierEffort: {}, contextTokens: 1_600_000, keyRequired: false, autoTierMap: false, spill: null,
          },
          poolWaitSeconds: () => 0,
          apiKey: () => "k",
          timeoutMs: 1_000,
          // Also a planner lane, as server.ts now wires it.
          plannedSpill: () => true,
          fetchImpl: (async (_url: string, init: { body?: string }) => {
            ogModel = JSON.parse(String(init.body ?? "{}")).model;
            return new Response(JSON.stringify({
              id: "og1", type: "message", role: "assistant", model: "og-model",
              content: [{ type: "text", text: "from opengateway" }],
              stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
            }), { status: 200, headers: { "content-type": "application/json" } });
          }) as unknown as typeof fetch,
        },
      });
      app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-spill-og" },
          body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }),
        });
        // The client's own model name is echoed back; what proves OpenGateway
        // answered is the text, and that the Anthropic middleware never ran.
        expect(await res.json()).toMatchObject({ content: [{ type: "text", text: "from opengateway" }] });
      });
      expect(ogModel).toBe("og-model");
      // The log line's reason comes from here: a planned spill, not a blocked pool.
      expect(served).toEqual([{ spill: true, spillCause: "planner" }]);
    });

    it("sends server tool blocks to Ollama as text and to OpenGateway untouched", async () => {
      const app = express();
      const sent: Record<string, string[]> = {};
      const lane = (name: string, answer: () => Response) => ({
        config: {
          baseUrl: `http://${name}.invalid`, apiKeyEnv: "K", minWaitSeconds: 0, model: `${name}-model`,
          tierMap: {}, tierEffort: {}, contextTokens: 1_600_000, keyRequired: false, autoTierMap: false, spill: null,
        },
        poolWaitSeconds: () => 3600,
        apiKey: () => "k",
        timeoutMs: 1_000,
        fetchImpl: (async (_url: string, init: { body?: string }) => {
          sent[name] = JSON.parse(String(init.body)).messages[1].content.map((b: { type: string }) => b.type);
          return answer();
        }) as unknown as typeof fetch,
      });
      mountMessagesCrossProviderRoute(app, {
        hasAvailableAnthropicAccount: () => false,
        getOpenAIAccount: () => null,
        ollamaFallback: lane("ollama", () => new Response("Internal Server Error", { status: 500 })),
        opengatewayFallback: lane("og", () => new Response(JSON.stringify({
          id: "og1", type: "message", role: "assistant", model: "og-model",
          content: [{ type: "text", text: "from opengateway" }],
          stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
        }), { status: 200, headers: { "content-type": "application/json" } })),
      });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 16, messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: [
              { type: "server_tool_use", id: "srvtoolu_1", name: "advisor", input: {} },
              { type: "advisor_tool_result", tool_use_id: "srvtoolu_1", content: { type: "advisor_result", text: "fine" } },
            ] },
            { role: "user", content: "go on" },
          ] }),
        });
        expect(res.status).toBe(200);
      });
      expect(sent).toEqual({ ollama: ["text", "text"], og: ["server_tool_use", "advisor_tool_result"] });
    });

    it("answers a planned Sonnet spill from OpenRouter and pins the provider per session", async () => {
      // The lane's value rests on the provider pin: a fresh provider each turn
      // re-bills the whole prompt prefix, which measured 8x the cost of one
      // that keeps the cache. The first answer must also teach the pin which
      // provider served, so the next request asks for that one first.
      const app = express();
      const bodies: Array<Record<string, unknown>> = [];
      const served: Array<{ sessionId?: string; provider?: string }> = [];
      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => true,
        getOpenAIAccount: () => null,
        openrouterFallback: {
          config: {
            baseUrl: "http://or.invalid", apiKeyEnv: "K", minWaitSeconds: 0,
            model: "deepseek/deepseek-v4.1-flash-1214",
            tierMap: {}, tierEffort: {}, contextTokens: 1_600_000, keyRequired: false,
            autoTierMap: false, spill: null,
          },
          providers: ["Fireworks", "ModelRun"],
          allowFallbacks: true,
          providerFor: sessionId => (sessionId === "sess-or" ? "ModelRun" : null),
          onServed: (sessionId, provider) => served.push({ sessionId, provider }),
          poolWaitSeconds: () => 0,
          apiKey: () => "k",
          timeoutMs: 1_000,
          plannedSpill: () => true,
          fetchImpl: (async (_url: string, init: { body?: string }) => {
            bodies.push(JSON.parse(String(init.body ?? "{}")));
            const body = bodies[bodies.length - 1];
            return new Response(JSON.stringify({
              id: "or1", type: "message", role: "assistant", model: String(body["model"]),
              provider: "ModelRun",
              content: [{ type: "text", text: "from openrouter" }],
              stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
            }), { status: 200, headers: { "content-type": "application/json" } });
          }) as unknown as typeof fetch,
        },
      });
      app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-or" },
          body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }),
        });
        expect(await res.json()).toMatchObject({ content: [{ type: "text", text: "from openrouter" }] });
      });

      // The pinned provider leads the order; the configured backups follow it
      // but are not repeated.
      expect(bodies[0]["provider"]).toEqual({ order: ["ModelRun", "Fireworks"], allow_fallbacks: true });
      expect(bodies[0]["model"]).toBe("deepseek/deepseek-v4.1-flash-1214");
      expect(served).toEqual([{ sessionId: "sess-or", provider: "ModelRun" }]);
    });

    it("never sends an Opus request to the OpenRouter lane", async () => {
      const app = express();
      const fetchImpl = vi.fn();
      // The resolver is what keeps Opus off the lane; build the route config
      // the way server.ts does, so this test covers the real path.
      const resolved = resolveOpenRouterFallbackConfig({
        enabled: true, model: "cheap", tierMap: { opus: "cheap-opus" },
      })!;
      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => true,
        getOpenAIAccount: () => null,
        openrouterFallback: {
          config: resolved,
          providers: ["Fireworks"],
          allowFallbacks: true,
          poolWaitSeconds: () => 0,
          apiKey: () => "k",
          timeoutMs: 1_000,
          plannedSpill: () => true,
          fetchImpl: fetchImpl as unknown as typeof fetch,
        },
      });
      app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-claude-code-session-id": "sess-opus" },
          body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }),
        });
        expect(await res.json()).toEqual({ servedBy: "anthropic" });
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });

  describe("quota probe", () => {
    async function withServer(app: express.Express, fn: (url: string) => Promise<void>) {
      const server = createServer(app);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");
      try {
        await fn(`http://127.0.0.1:${address.port}`);
      } finally {
        await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      }
    }
    const post = (url: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
      fetch(`${url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const blockedOllama = (fetchImpl: unknown) => ({
      config: {
        baseUrl: "http://ollama.invalid", apiKeyEnv: "K", minWaitSeconds: 0, model: "glm:cloud",
        tierMap: {}, tierEffort: {}, contextTokens: 1_600_000, keyRequired: false, autoTierMap: false, spill: null,
      },
      poolWaitSeconds: () => 7200,
      apiKey: () => "k",
      timeoutMs: 1_000,
      fetchImpl: fetchImpl as typeof fetch,
    });

    it("reaches the named seat instead of the fallback, so a blocked pool can be probed", async () => {
      const app = express();
      const fetchImpl = vi.fn();
      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: false,
        hasAvailableAnthropicAccount: () => false,
        getOpenAIAccount: () => null,
        ollamaFallback: blockedOllama(fetchImpl),
      });
      app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

      await withServer(app, async (url) => {
        const res = await post(url, {
          model: "claude-haiku-5-5", max_tokens: 1, messages: [{ role: "user", content: "hi" }],
        }, { [PROBE_ACCOUNT_HEADER]: "rigel" });
        expect(await res.json()).toEqual({ servedBy: "anthropic" });
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("still falls back for an ordinary request to the same blocked pool", async () => {
      const app = express();
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
        id: "m", type: "message", role: "assistant", model: "glm:cloud", content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
      }), { status: 200, headers: { "content-type": "application/json" } }));
      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: false,
        hasAvailableAnthropicAccount: () => false,
        getOpenAIAccount: () => null,
        ollamaFallback: blockedOllama(fetchImpl),
      });
      app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

      await withServer(app, async (url) => {
        await post(url, { model: "claude-haiku-5-5", max_tokens: 1, messages: [{ role: "user", content: "hi" }] });
      });
      expect(fetchImpl).toHaveBeenCalled();
    });
  });

  describe("auto-mode safeguards: Anthropic accounts only", () => {
    // Claude Code treats a session as server-classified only when a request
    // carrying the `dangerous-tool-use-*` beta / top-level `safeguards` array
    // reached Anthropic and its `safeguard_results` came back untouched. See
    // proxy/safeguards.ts. Every provider-changing decision yields to this.
    const SAFEGUARDS = [{ type: "dangerous_tool_use", classifier_context: { tool: "Bash" } }];
    const beta = "oauth-2025-04-20,claude-code-20250219,dangerous-tool-use-2026-09-03";
    const openAIAccount = {
      id: "openai-victor", provider: "openai_subscription" as const,
      accessToken: "access", refreshToken: "refresh",
      expiresAt: Date.now() + 60 * 60 * 1000, enabled: true,
    };

    async function withServer(app: express.Express, fn: (url: string) => Promise<void>) {
      const server = createServer(app);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");
      try {
        await fn(`http://127.0.0.1:${address.port}`);
      } finally {
        await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      }
    }

    const post = (url: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
      fetch(`${url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });

    it("refuses an explicit openai/* request instead of asking an OpenAI account to classify it", async () => {
      const app = express();
      const forwardOpenAI = vi.fn();
      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        forwardOpenAI,
      });
      app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

      await withServer(app, async (url) => {
        const res = await post(url, {
          model: "openai/gpt-5.6-terra", max_tokens: 16, safeguards: SAFEGUARDS,
          messages: [{ role: "user", content: "hi" }],
        }, { "anthropic-beta": beta });
        expect(res.status).toBe(400);
        expect((await res.json() as { error: { type: string } }).error.type).toBe("invalid_request_error");
      });
      expect(forwardOpenAI).not.toHaveBeenCalled();
    });

    it("asks for an Anthropic-only placement, and does not send a session pinned to OpenAI there", async () => {
      const app = express();
      const forwardOpenAI = vi.fn();
      const placements: unknown[] = [];
      mountMessagesCrossProviderRoute(app, {
        getOpenAIAccount: () => openAIAccount,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        // What server.ts does: an anthropicOnly request drops the OpenAI pin
        // and is placed on an Anthropic account.
        resolveSessionTarget: (_id: string, _tokens: number | null, _model?: string, o?: { anthropicOnly?: boolean }) => {
          placements.push(o);
          return o?.anthropicOnly ? { provider: "anthropic", accountId: "intrect" } : { provider: "openai", accountId: "openai-victor" };
        },
        forwardOpenAI,
      });
      app.use((req, res) => res.status(200).json({ servedBy: "anthropic", pinned: req._ccSessionTarget }));

      await withServer(app, async (url) => {
        const res = await post(url, {
          model: "claude-sonnet-5", max_tokens: 16, safeguards: SAFEGUARDS,
          messages: [{ role: "user", content: "hi" }],
        }, { "x-claude-code-session-id": "sess-safeguards" });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ servedBy: "anthropic", pinned: { provider: "anthropic", accountId: "intrect" } });
      });
      expect(placements).toEqual([{ anthropicOnly: true }]);
      expect(forwardOpenAI).not.toHaveBeenCalled();
    });

    it("does not take the Ollama fallback, however blocked the Anthropic pool is", async () => {
      const app = express();
      const fetchImpl = vi.fn();
      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        getOpenAIAccount: () => null,
        ollamaFallback: {
          config: {
            baseUrl: "http://ollama.invalid", apiKeyEnv: "K", minWaitSeconds: 0, model: "glm:cloud",
            tierMap: {}, tierEffort: {}, contextTokens: 1_600_000, keyRequired: false, autoTierMap: false, spill: null,
          },
          poolWaitSeconds: () => 7200,
          apiKey: () => "k",
          timeoutMs: 1_000,
          fetchImpl: fetchImpl as unknown as typeof fetch,
        },
      });
      app.use((_req, res) => res.status(503).json({
        type: "error", error: { type: "no_accounts", message: "no Anthropic account" },
      }));

      await withServer(app, async (url) => {
        const res = await post(url, {
          model: "claude-haiku-5-5", max_tokens: 16, safeguards: SAFEGUARDS,
          messages: [{ role: "user", content: "hi" }],
        }, { "anthropic-beta": beta });
        // The client gets the Anthropic path's own answer, not an Ollama one.
        expect(res.status).toBe(503);
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("keeps the ordinary cross-provider fallback for a request without the safeguards pair", async () => {
      // The regression pin: nothing above may change what an ordinary request does.
      const app = express();
      let served = 0;
      mountMessagesCrossProviderRoute(app, {
        crossProviderFallback: true,
        hasAvailableAnthropicAccount: () => false,
        modelRouting: { openAIDefaultModel: "gpt-5.6-terra" },
        getOpenAIAccount: () => openAIAccount,
        forwardOpenAI: async () => {
          served++;
          return new Response(JSON.stringify({
            id: "r", model: "gpt-5.6-terra",
            output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "from openai" }] }],
            usage: { input_tokens: 1, output_tokens: 1 },
          }), { status: 200, headers: { "content-type": "application/json" } });
        },
      });
      app.use((_req, res) => res.status(200).json({ servedBy: "anthropic" }));

      await withServer(app, async (url) => {
        const res = await post(url, {
          model: "claude-haiku-5-5", max_tokens: 16,
          messages: [{ role: "user", content: "hi" }],
        }, { "anthropic-beta": "oauth-2025-04-20,claude-code-20250219" });
        expect(res.status).toBe(200);
      });
      expect(served).toBe(1);
    });
  });
});
