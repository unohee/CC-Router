# CC-Router

**Local multi-account router for Claude Max and OpenAI ChatGPT/Codex subscriptions.**  
Distribute Claude Code requests across Claude subscriptions, and expose an OpenAI Responses-compatible route for Codex CLI through the same proxy.

> An independent repository that began as a fork of
> [VictorMinemu/CC-Router](https://github.com/VictorMinemu/CC-Router) and has been maintained
> separately since October 2026. It is not published to npm and does not update itself;
> see [docs/fork.md](docs/fork.md) for what diverged and why.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

![CC-Router Dashboard](assets/dashboard.png)

### Features

- **Session-affinity load balancing** — each Claude Code session is pinned to one account so its prompt cache stays warm; new sessions go to the least-loaded account with the most quota left
- **OpenAI accounts in the pool (opt-in)** — whole sessions can be assigned to an OpenAI ChatGPT/Codex subscription account, tools included; each conversation stays on one provider
- **Model tier routing (opt-in)** — Claude opus/sonnet/haiku requests map to comparable Codex models (sol/terra/luna) instead of collapsing onto one default; reasoning effort passes through
- **Multi-provider routing** — route `openai/*` models to OpenAI ChatGPT/Codex subscription accounts and Claude models to Claude subscriptions
- **Transparent Claude proxy** — Claude Code works normally; streaming, thinking, tool use, prompt caching all pass through
- **Codex CLI support** — configure Codex to use CC-Router as a Responses-compatible provider
- **Automatic token refresh** — OAuth tokens are refreshed before they expire, saved atomically to disk
- **Rate limit awareness** — detects 429/529 responses and cools accounts down; quota utilization is parsed for both Claude (`anthropic-ratelimit-*`) and Codex (`x-codex-*`) accounts and steers session assignment
- **Session soft cap (opt-in)** — moves pinned sessions off an account nearing its quota while another has room, and places new sessions on the window about to reset first, so hand-offs happen before the 429 instead of after it
- **Quota-aware throttle (opt-in)** — paces upstream sends and caps per-account concurrency as an account's quota utilization rises, trading a short wait for the burst-driven 429 and the retry that follows; off by default
- **Token accounting** — input/output/cache tokens per request and in aggregate, for both providers, on the live dashboard
- **Client mode** — connect to a remote CC-Router from any machine with one command (`cc-router client connect <url>`)
- **Claude Desktop support** — route Cowork / Agent-mode traffic through CC-Router via mitmproxy interception (macOS, Windows, Linux)
- **Guided setup wizard** — interactive `cc-router setup` extracts tokens from Keychain or credentials file, configures everything
- **Live dashboard** — real-time terminal UI that leads with one line saying whether anything is wrong, then one line per account (state, 5-hour and 7-day quota) and recent activity; it fits itself to the tmux pane it is in
- **Web usage page** — the same verdict in a browser at `/cc-router/dashboard`: a status strip first, then per-account 5-hour and 7-day meters, 90 days of token history, recent activity, and failover, continuity and supply folded under Diagnostics; light and dark, phone-friendly
- **Proxy authentication** — optional Bearer / x-api-key secret for internet-exposed deployments
- **Multiple deployment modes** — background daemon, native OS auto-start (launchd/systemd), foreground, Docker Compose
- **Cross-platform** — macOS, Linux, Windows; Node.js 20+

---

> **Warning**  
> Read the [disclaimer](#disclaimer) before using this tool.

---

## How it works

```
Claude Code  (terminal)  ─┐
                          │  ANTHROPIC_BASE_URL=http://localhost:3456
                          │
Claude Desktop  ─[mitmproxy]─┐  (optional — intercepts api.anthropic.com)
                             │
                             ▼
┌─────────────────────────────────────┐
│  CC-Router  :3456                   │
│                                     │
│  1. Receives /v1/messages or        │
│     /v1/responses                   │
│  2. Parses model provider prefix    │
│  3. Picks a Claude or OpenAI account│
│  4. Refreshes token if expiring     │
│  5. Injects Authorization: Bearer   │
│  6. Forwards to Anthropic, OpenAI   │
│     Codex backend, or LiteLLM       │
└──────────────┬──────────────────────┘
               │
               ▼
        api.anthropic.com
        (authenticated with
         OAuth token of account N)
```

All standard Claude Code features work transparently on the Claude route: streaming, extended thinking, tool use, prompt caching. OpenAI subscription routing is available for Codex-compatible Responses requests and Claude Code cross-routing with the limitations documented below.

**Claude Desktop support** is opt-in and requires a small interceptor (mitmproxy) because Claude Desktop doesn't expose a custom API endpoint setting. See [Claude Desktop support](#claude-desktop-support).

---

## Use cases

### Heavy user — one account isn't enough

Claude Max has rate limits per account. If you hit them regularly mid-session — waiting for cooldowns, getting 429s — you're a good candidate.

With two accounts you double your effective rate limit. With three, you triple it. The proxy distributes requests automatically; you don't change how you use Claude Code at all.

```text
1 account  →  hit limit, wait 60s, continue
3 accounts →  request rotates across all three, limit effectively tripled
```

---

### Team sharing accounts — fewer subscriptions, same throughput

A team of five doesn't need five Max subscriptions. In practice, developers don't all peak at the same time. Three accounts can comfortably serve five people working normal hours.

#### Example setup: 5 devs, 3 accounts

```text
cc-router (hosted on a shared machine or VPS)
     │
     ├── max-account-1   ← alice's subscription
     ├── max-account-2   ← bob's subscription
     └── max-account-3   ← carol's subscription
           │
           └── serves: alice, bob, carol, dave, eve
```

Each developer sets their `ANTHROPIC_BASE_URL` to the shared proxy. Done. The proxy handles routing and token refresh invisibly.

#### Cost example

| Setup | Monthly cost |
|-------|-------------|
| 5 individual Max subscriptions | 5 × $100 = **$500/mo** |
| 3 shared via cc-router | 3 × $100 = **$300/mo** |

You save $200/mo without any loss in capability for a typical team workload.

---

### Hosting cc-router on a shared machine

Run cc-router on a machine everyone on the team can reach — a home server, a VPS, or a spare machine on the office network.

#### On the server

```bash
git clone https://github.com/unohee/CC-Router.git && cd CC-Router
npm install && npm run build && npm link
cc-router setup          # configure the 3 shared accounts
cc-router start          # first run asks: background/boot/server mode — choose "server mode"
```

When you enable server mode during `cc-router start`, the proxy automatically binds to all interfaces (`0.0.0.0`) and prints instructions for connecting clients.

#### On each developer's machine

No installation needed. Just set two environment variables in `~/.claude/settings.json`:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://192.168.1.50:3456",
    "ANTHROPIC_AUTH_TOKEN": "proxy-managed"
  }
}
```

Replace `192.168.1.50` with the server's IP or hostname. Then run `claude` normally.

Or use the CLI to write the settings automatically:

```bash
cc-router configure --port 3456
# Then manually update ANTHROPIC_BASE_URL to the remote IP
```

---

### Hosting on a VPS (internet-accessible)

If your team is distributed or works remotely, run cc-router on a VPS and expose it over HTTPS via a reverse proxy.

#### Recommended nginx config

```nginx
server {
    listen 443 ssl;
    server_name cc-router.yourcompany.com;

    # ... SSL cert config (e.g. Let's Encrypt) ...

    location / {
        proxy_pass http://127.0.0.1:3456;
        proxy_buffering off;          # required for SSE streaming
        proxy_read_timeout 300s;      # required for long thinking requests
        proxy_set_header X-Forwarded-For $remote_addr;
    }
}
```

For longer requests, set `proxyRequestTimeoutMs` in `~/.cc-router/config.json` (milliseconds) and keep `proxy_read_timeout` at least as high.

Each developer then points to:
```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "https://cc-router.yourcompany.com",
    "ANTHROPIC_AUTH_TOKEN": "proxy-managed"
  }
}
```

**Security note:** if the proxy is internet-accessible, add authentication at the nginx level (basic auth, mTLS, or IP allowlist) so only your team can use it. cc-router does not implement user authentication itself.

---

## Quickstart

```bash
# 1. Install (from source — this fork is not on npm)
git clone https://github.com/unohee/CC-Router.git && cd CC-Router
npm install && npm run build && npm link

# 2. Wizard: extract tokens + configure Claude Code automatically
cc-router setup

# 3. Start the proxy
cc-router start

# 4. Use Claude Code normally — the proxy is transparent
claude
```

That's it. Claude Code will route through the proxy without any further changes.

On first run, `cc-router start` asks how you want to run (background/foreground, auto-start on boot, server mode) and remembers your choice. Next time, it just starts. To change preferences later:
```bash
cc-router start --reconfigure
```

---

## Installation

**Requirements:** Node.js 20 or 22.

This fork installs from source. `npm link` puts `cc-router` on your PATH pointing at the
checkout, so `git pull && npm run build` is the whole upgrade path.

```bash
git clone https://github.com/unohee/CC-Router.git
cd CC-Router
npm install
npm run build
npm link
```

Verify:
```bash
cc-router --version
```

---

## Setup by platform

### macOS

cc-router can extract OAuth tokens directly from the macOS Keychain — no manual copy-pasting needed.

```bash
cc-router setup
# Select "Extract automatically from macOS Keychain"
```

For multiple accounts, you need to switch accounts in Claude Code between extractions:
```bash
# Account 1 is already logged in — run setup and extract
cc-router setup

# To add account 2:
claude logout && claude login   # log in with account 2
cc-router setup --add           # extract and merge
claude logout && claude login   # log back in with account 1
```

### Linux

Tokens are read from `~/.claude/.credentials.json`:
```bash
cc-router setup
# Select "Read from ~/.claude/.credentials.json"
```

Make sure Claude Code is installed and you have run `claude login` at least once.

### Windows

Same as Linux — tokens are read from `~/.claude/.credentials.json` (Windows path: `%USERPROFILE%\.claude\.credentials.json`).

```bash
cc-router setup
```

---

## CLI Reference

```text
cc-router setup              Interactive wizard: extract tokens + configure Claude Code
cc-router setup --add        Add another account to an existing configuration

cc-router start              Start proxy (asks preferences on first run, then remembers)
cc-router start --foreground Run in the foreground (stays in terminal)
cc-router start --reconfigure  Re-ask run preferences (background/service/server mode)
cc-router start --litellm    Start with LiteLLM in Docker (advanced mode)

cc-router stop               Stop proxy (offers to remove auto-start / config)
cc-router stop --keep-config Stop proxy only (keep settings.json)
cc-router stop --full        Stop + remove auto-start + revert Claude Code (no prompts)
cc-router revert             Same as stop --full

cc-router status             Live dashboard (updates every 2s, press q to quit)
cc-router status --json      Print current stats as JSON and exit

cc-router models list        List models discovered live from provider APIs
cc-router models list --json Print discovered models + routing as JSON
cc-router models set --claude-model anthropic/claude-sonnet-4-6
cc-router models set --openai-model openai/gpt-5-codex

cc-router logs               View proxy logs (background mode)
cc-router logs -f            Follow log output in real time
cc-router logs --lines 100   Show last 100 lines

cc-router accounts list      List configured accounts (live stats if proxy is running)
cc-router accounts add       Add an account interactively
cc-router accounts relogin   Replace a seat whose refresh token was refused (keeps caps and pins)
cc-router accounts login-openai  Sign in to OpenAI subscription auth with device code
cc-router accounts add-openai  Add an OpenAI subscription account manually (experimental)
cc-router accounts remove <id>  Remove a Claude or OpenAI account

cc-router configure          (Re)write ~/.claude/settings.json
cc-router configure codex    (Re)write ~/.codex/config.toml for Codex CLI
cc-router configure codex --model openai/gpt-5-codex
cc-router configure models --claude-model claude-sonnet-4-6 --openai-model gpt-5-codex
cc-router configure --show   Show current Claude Code proxy settings
cc-router configure --remove Remove cc-router settings (same as revert without stopping)

cc-router configure --enable-fallback           Route to OpenAI when every Claude account is exhausted
cc-router configure --enable-retry-watchdog     Let Claude Code wait for the earliest reset instead of failing
cc-router configure --enable-ollama-fallback --ollama-model <m>  Answer from Ollama when the reset is far away
cc-router configure --enable-session-pool-openai  Let whole sessions be assigned to OpenAI accounts
cc-router configure --enable-model-tiers        Map Claude tiers to comparable Codex models
cc-router configure --disable-session-affinity  Pick an account per request instead of per session
cc-router configure --enable-throttle           Pace requests to accounts whose quota is running hot
cc-router configure --throttle-max-inflight 4   Max concurrent in-flight requests per account
cc-router configure --throttle-min-interval 250 Spacing (ms) between sends at full saturation
cc-router configure --throttle-start-util 0.75  Utilization below which no pacing applies
cc-router configure --throttle-hard-util 0.95   Utilization at which concurrency is 1, spacing max

cc-router client connect <url>       Connect Claude Code to a remote CC-Router
cc-router client connect --desktop   Also configure Claude Desktop interception
cc-router client disconnect          Revert all client configuration
cc-router client status              Show connection + remote server health
cc-router client start-desktop       Start mitmproxy interceptor for Claude Desktop
cc-router client stop-desktop        Stop mitmproxy interceptor

cc-router docker up          Start full Docker stack (cc-router + LiteLLM)
cc-router docker up --build  Rebuild cc-router image before starting
cc-router docker down        Stop Docker containers
cc-router docker logs        Tail all Docker logs
cc-router docker ps          Show container status
cc-router docker restart [service]  Restart a service
```

---

## Modes of operation

### Standalone (default — no Docker)

```text
Claude Code → cc-router:3456 → api.anthropic.com
```

Best for personal use. No Docker required. Runs in the background by default, auto-starts on boot if you choose.

```bash
cc-router start
```

### Full mode with LiteLLM (optional — requires Docker)

```text
Claude Code → cc-router:3456 → LiteLLM:4000 → api.anthropic.com
```

Adds a LiteLLM layer for usage logging, rate limiting, and a web dashboard at `http://localhost:4000/ui`.

```bash
cc-router docker up
# or: cc-router start --litellm
```

See [docs/litellm-setup.md](docs/litellm-setup.md) for details.

---

## Session affinity and the multi-provider pool

Account selection is per **session**, not per request. Claude Code resends the whole
conversation every turn and leans on Anthropic's prompt cache, but that cache lives with
the account that wrote it — spreading one conversation across accounts makes every account
re-write the prefix (cache writes cost 1.25x base input; reads cost 0.1x). So each session
is pinned to one account, and *different* sessions spread across the pool: new sessions go
to the usable account holding the fewest live sessions, ties broken by remaining quota,
then rotation. If the pinned account becomes unavailable the session is reassigned —
availability beats cache locality.

With `--enable-session-pool-openai` (requires an OpenAI default model), whole sessions can
be assigned to an OpenAI subscription account. That session's Claude-model requests are
translated to the Responses API — tools, streaming and multi-turn included — and answered
by the mapped Codex model. Responses echo the requested Claude model name so Claude Code
keeps its context-window assumptions; the real upstream model is shown in logs (`⇢ codex`)
and on the dashboard. Subagents carry their own session ids, so a single Claude Code task
using subagents naturally spreads across providers without breaking any cache.

### Keeping a session inside what Codex can hold

The model echo above has a cost, and the router is what pays it.

`codex/models` advertises a hard limit of **872,000** tokens (and an ordinary
window of 272,000), but the backend is the authority: measured on 2026-10-25 by
sending real source trees straight to it, gpt-6.1-sol accepted 913,300 input
tokens and refused at about 930,000 — a wall of roughly 920K. Claude Code, told
it is talking to a Claude model, will happily grow a session past that. When it
does, Codex refuses **every** request for that session — and the refusal arrives
inside an HTTP 200 stream, so no status code marks the account as unusable.

So the router sizes each request before it routes it, and stops handing a
session to a Codex account once its estimate passes **750,000** tokens-worth of
prompt. That estimate divides the body by the measured 3.6 bytes per token, so
it stops a session at roughly 700K real tokens, leaving 235K of estimate
headroom for one more turn's growth and the estimate's own error. The wall that
headroom is measured against is **985,000** in the same estimate units (913,300
real tokens accepted, ~930,000 refused). Headroom matters because being refused
is not free — the session is re-pinned and its whole prefix is rewritten into
the next account's cache, measured at 600-750K tokens. The numbers live in
`src/providers/openai/context-limits.ts`.

This needs nothing configured on the client. Earlier versions asked for a
matching ceiling in `~/.claude/settings.json`:

```jsonc
{ "autoCompactWindow": 800000 }   // no longer needed
```

That setting is global — it knows nothing about which account a session landed
on, so it also capped sessions pinned to a Claude account that could hold 1M.
Every session in the pool compacted ~200k early to accommodate the one target
that could not hold more. If you set it for this reason, you can take it out;
if you set it for your own reasons, it still works and the router does not
fight it.

A session the account cannot serve — refused for size, or failing partway
through — is re-pinned to a Claude account on the spot, so it settles rather
than rotating; look for `⤳ repin` in the log. That needs session affinity on and
a usable Claude account; with neither there is nowhere to move it to.

With `--enable-model-tiers`, tier is preserved across the bridge:

| Requested | Answered by |
|---|---|
| `claude-fable-*`, `claude-mythos-*` (`frontier`) | `gpt-6-astra` |
| `claude-opus-*` | `gpt-6.1-sol` |
| `claude-sonnet-*` | `gpt-5.6-terra` |
| `claude-haiku-*` | `gpt-5.6-luna` |

Unmapped or unrecognised models fall back to the configured OpenAI default. Edit
`modelRouting.openAITierMap` in `~/.cc-router/config.json` to change a tier.

To follow the live Codex catalog instead of a fixed table, set
`modelRouting.openAIAutoTierMap: true`. Every six hours the router reads
`codex/models` and matches by family — `astra` for the `frontier` tier (Fable
and Mythos), `sol` for Opus and Sonnet, `luna` for Haiku — taking the newest
model of each. If Astra is absent, frontier can use Sol; Opus does not
implicitly upgrade to Astra when Sol is absent and instead uses the configured
default. Sonnet can use Terra, and Haiku can use Terra if Luna is absent.
It only fills tiers `openAITierMap` leaves unset. For compatibility, an explicit
`opus` override also applies to frontier until an explicit `frontier` override
is set; auto-matched Opus is never inherited by frontier. A failed read keeps
the last match, and the router logs the match each time it changes. This split
does not change reasoning effort: `openAIReasoningEffort` still applies to
Claude fallback/session routes, while explicit OpenAI requests keep their effort.
Ollama retains its existing shared top tier for Fable, Mythos, and Opus.

---

## Codex CLI support (experimental)

CC-Router exposes an OpenAI Responses-compatible endpoint for Codex CLI at `/v1/responses`. This lets Codex use OpenAI ChatGPT/Codex subscription accounts through the same local router that Claude Code uses for Claude subscriptions.

Configure Codex:

```bash
cc-router configure codex --model openai/gpt-5-codex
```

This writes a managed provider block to `~/.codex/config.toml`:

```toml
model = "openai/gpt-5-codex"
model_provider = "cc-router"

[model_providers.cc-router]
name = "CC-Router"
base_url = "http://localhost:3456/v1"
wire_api = "responses"
env_key = "CC_ROUTER_TOKEN"
```

Configure router-side model defaults and aliases:

```bash
cc-router configure models \
  --claude-model claude-sonnet-4-6 \
  --openai-model gpt-5-codex
```

This writes `modelRouting` to `~/.cc-router/config.json`. It sets the Claude default, the OpenAI default, and practical aliases so `claude/sonnet`, `sonnet`, `openai/default`, and `openai/codex` resolve to the models you selected. Restart the router after changing these values.

Model discovery is dynamic. `GET /v1/models` returns an OpenAI-compatible model list by querying the configured Anthropic and OpenAI subscription APIs live:

```bash
curl http://localhost:3456/v1/models
```

Results are provider-prefixed, for example `anthropic/claude-sonnet-4-6` and `openai/gpt-5-codex`. Configured aliases such as `openai/codex` are added when their upstream model is available. If one provider is temporarily unavailable, CC-Router still returns the models discovered from the other providers.

Then run Codex with the proxy secret in `CC_ROUTER_TOKEN` when your router is password-protected:

```bash
CC_ROUTER_TOKEN=cc-rtr-your-secret codex -m openai/gpt-5.5
```

Model prefixes:

| Prefix | Upstream |
|--------|----------|
| `openai/*` | OpenAI ChatGPT/Codex subscription route |
| `claude/*` | Claude subscription route |
| `anthropic/*` | Claude subscription route |

Examples after the configuration above:

| Public model | Routed upstream model |
|--------------|----------------------|
| `openai/codex` | `gpt-5-codex` |
| `openai/default` | `gpt-5-codex` |
| `claude/sonnet` | `claude-sonnet-4-6` |

Claude Code can also send a `/v1/messages` request with an `openai/*` model. CC-Router translates that Anthropic Messages request into an OpenAI Responses request and converts JSON or basic text SSE responses back into Anthropic-shaped message responses.

Current limitation: OpenAI-to-Anthropic streaming currently covers text deltas and final usage. Streaming tool-call normalization is still experimental.

OpenAI subscription account records are separated from Claude accounts with `provider: "openai_subscription"` so they do not enter the Anthropic token pool:

```json
{
  "id": "openai-primary",
  "provider": "openai_subscription",
  "accessToken": "eyJ...",
  "refreshToken": "...",
  "expiresAt": 1999999999000,
  "scopes": ["openid", "profile", "email", "offline_access"]
}
```

Recommended OpenAI subscription login:

```bash
cc-router accounts login-openai
```

This uses the Codex device-code auth flow: the CLI prints a verification URL and one-time code, you approve the login in your browser, and CC-Router saves the resulting OpenAI subscription account record.

Manual account entry is also available for debugging:

```bash
cc-router accounts add-openai
```

This prompts for the OpenAI access token, refresh token, expiry timestamp, and scopes, validates the record shape, and saves it without overwriting Claude accounts.

---

## Automatic fallback to OpenAI (opt-in)

CC-Router can automatically reroute a Claude Code request to a healthy OpenAI subscription account when every configured Claude account is rate-limited, unhealthy, or over its cap — instead of degrading to a capped/busy Claude account as it does by default. This is **off by default**: most users of this tool won't have OpenAI accounts configured, and nobody should get a silent model swap without opting in.

Requirements:

- At least one OpenAI subscription account (`cc-router accounts login-openai`)
- An OpenAI default model configured (`cc-router configure models --openai-model gpt-5-codex`)

Enable it:

```bash
cc-router configure --enable-fallback
```

When it triggers, the console prints a distinct `FALLBACK` log line, and the event appears in `/cc-router/health`'s recent activity. If no OpenAI account is available either, the request proceeds through the normal (possibly degraded) Claude flow exactly as it did before this feature existed — a fallback attempt never turns into a hard failure.

To use one Codex model and fixed reasoning effort for Claude fallback requests,
merge this into `~/.cc-router/config.json`, remove any `modelRouting.openAITierMap`,
and restart the router:

```json
{
  "crossProviderFallback": true,
  "sessionPoolIncludesOpenAI": false,
  "modelRouting": {
    "openAIDefaultModel": "gpt-6.1-sol",
    "openAIReasoningEffort": "medium"
  }
}
```

`openAIReasoningEffort` overrides the Claude request's effort on fallback and
OpenAI-pinned session routes. Without it, the request's effort passes through.
Explicit `openai/*` requests and `/v1/responses` retain their requested effort.
When Ollama fallback is also enabled, Codex is attempted first; Ollama is tried
if Codex cannot serve before a response has started, subject to Ollama's wait
and context limits below. Requests exceeding Codex's context guard skip directly
to Ollama. Keeping `sessionPoolIncludesOpenAI` false prevents new sessions from
being assigned to Codex while Claude is available.

Disable it:

```bash
cc-router configure --disable-fallback
```

---

## Waiting out an exhausted pool (opt-in)

When every Claude account is limited, the router answers `429` with `Retry-After` set to the earliest reset across the pool and `x-should-retry: true`. Claude Code on its own gives up on any `Retry-After` above 60 seconds, so a 5-hour or 7-day window ends the request immediately. Claude Code's retry watchdog keeps it waiting instead:

```bash
cc-router configure --enable-retry-watchdog    # writes CLAUDE_CODE_RETRY_WATCHDOG=1 into ~/.claude/settings.json
cc-router configure --disable-retry-watchdog
```

Measured with Claude Code 2.1.303: without the watchdog a `Retry-After: 75` fails at once; with it the client waits the full value (an hour for `Retry-After: 3600`) and retries, also when the 429 is an upstream plan-limit response forwarded as-is. It applies to Claude Code sessions started after the change. While it waits, the session is idle; see the Ollama fallback below to keep working instead.

### One account's limit is not the session's

When a single account answers 429 for its 5-hour or weekly window, the router puts that account on cooldown and tells the client to retry instead of relaying the refusal verbatim. It withholds the `anthropic-ratelimit-unified-*` headers (which make Claude Code stop with "limit reached") and sends `Retry-After: 1` with `x-should-retry: true` when another account, the Codex fallback or the Ollama fallback can take the retry, or the pool's earliest reset otherwise. Claude Code retries a header-free 429 under 60 seconds on its own, without the watchdog, and the retry is routed to another account.

Only quota refusals are rewritten: a named window, `rate_limited` status or a stated `Retry-After`. Bare 429s and any upstream `x-should-retry: false` are relayed untouched. To restore the old verbatim relay:

```json
{ "upstream429Relay": "passthrough" }
```

A large session (200K+ tokens) pinned to the refusing account is held for at most 60 seconds rather than moved, since a longer hold ends sessions running without the watchdog.

---

## OpenRouter low-cost lane (opt-in)

A cheaper second opinion for the **Sonnet and Haiku** tiers. When the spill or
blocked-pool logic already decided a request should leave Claude, OpenRouter is
tried after Ollama and OpenGateway, with one of the open models instead of a
Claude seat. Opus and Fable/Mythos requests never reach this lane: the resolver
sets `onlyTiers: ["sonnet", "haiku"]` and the decision refuses anything else
with `tier-not-allowed`, whatever `model` or `tierMap` say.

```bash
# The key is read from $OPENROUTER_API_KEY in cc-router's environment.
cc-router configure --enable-openrouter-fallback
cc-router configure --openrouter-model deepseek/deepseek-v4.1-flash-1214
cc-router configure --openrouter-providers Fireworks,ModelRun
cc-router configure --disable-openrouter-fallback
```

- **The provider is pinned per session.** OpenRouter keeps a conversation on one
  provider only under its default routing; `sort: "price"` on every request
  would move the session between providers and re-bill the whole prompt prefix
  cold. Measured on a ~110K-token prefix (2026-12-20): a warm provider billed
  $0.0000125–0.0011 per cached turn, while a cold one re-billed about $0.0099.
  The router asks for the session's pinned provider first and the configured
  backups after it, then remembers whichever provider answered.
- **`Fireworks` first.** Pinned to Fireworks, OpenRouter serves
  `service_tier: "flex"` and does not bill cache reads: a five-turn
  conversation over a 110K prefix cost $0.000063 there, against $0.000587 on
  ModelRun (the backup) and $0.0011 on Wafer. Flex is idle-capacity service, so
  `allow_fallbacks` (default on) lets a refusal move to the next provider at the
  cost of a cold prefix.
- **The default model is `deepseek/deepseek-v4.1-flash-1214`** — Artificial
  Analysis intelligence 38, engineering 41, coding_agent 49 (Haiku 5.5: 34/39/30,
  Sonnet 5.5: 52/55/56). Cheaper open models score far lower and are not used.
- `/cc-router/health` reports `openrouterFallback` (`providers`, `lastProvider`,
  `pinnedSessions`, `requests`, `errors`, `lastSkipReason`, `keyPresent`, never
  the key). Usage appears in the history under provider `openrouter`.
- `openrouterFallback.allowFallbacks: false` in `config.json` refuses to leave
  the pinned provider; the request then falls back to the earlier providers'
  behaviour instead of paying for a cold prefix elsewhere.

## Fallback to Ollama (opt-in)

When every Claude account is blocked **and** the earliest reset is further away than `minWaitSeconds` (default 900), CC-Router can answer `/v1/messages` from an Anthropic-compatible Ollama endpoint instead of a 429. Closer resets keep the 429 above, so a short wait never swaps the model. The decision is made per request with no session pin: the first request after an account frees up goes back to Claude.

```bash
# Ollama Cloud directly (key read from $OLLAMA_API_KEY in cc-router's environment — set it in the service unit)
cc-router configure --enable-ollama-fallback --ollama-model <cloud model>
# or through a local Ollama daemon that is signed in (no key needed, ":cloud" model names)
cc-router configure --enable-ollama-fallback --ollama-base-url http://127.0.0.1:11434 --ollama-model deepseek-v4.1-flash:cloud
cc-router configure --ollama-min-wait 900 --ollama-context-tokens 1048576
cc-router configure --disable-ollama-fallback
```

- Ollama's responses carry `thinking` blocks without a `signature`. The router strips them (and renumbers the remaining blocks) so they never enter Claude Code's history, where Anthropic would reject them once the session returns.
- Anthropic server tool calls in the history (`server_tool_use` and their results, e.g. `advisor`) are sent to Ollama as text blocks. Ollama Cloud answered 500 to them.
- The response `model` is rewritten to the Claude model the client asked for. `/v1/messages/count_tokens`, which Ollama does not support, is answered locally while the fallback would be used.
- `--ollama-context-tokens` is compared against the router's size estimate (bytes / 2), which runs about twice the real token count of a Claude Code request. Lower it for models with a small context window; larger requests keep the 429.
- If Ollama fails before the first byte (including its own 429 when credits run out) the client gets the router's 429, so the retry watchdog still applies.
- Optional per-tier models: `ollamaFallback.tierMap: { "opus": "...", "sonnet": "...", "haiku": "..." }` in `config.json`.
- `ollamaFallback.autoTierMap: true` fills the tiers `tierMap` leaves unset from the Ollama Cloud catalog. Opus (and fable) gets the largest tool-capable model, sonnet the largest one from another family, and haiku keeps `model`. Ollama publishes no quality ranking, so this uses parameter size as a stand-in. For a local daemon the catalog comes from `ollama.com/api/tags` without a key, and names are rewritten to the daemon's form (`kimi-k3:cloud`, `deepseek-v4-pro:0813-cloud`). Larger models use more of the monthly credit. `/cc-router/health` shows the match as `ollamaFallback.matchedTiers`.
- `/cc-router/health` reports `ollamaFallback` (`ready`, `keyPresent`, `serving`, `requests`, `errors`, `lastSkipReason`, never the key). Tokens appear in the usage history under provider `ollama`.
- The account table at `/cc-router/dashboard` and `cc-router status` also show
  Codex's reported 5-hour/weekly windows and Ollama Cloud's monthly credit balance,
  prepaid balance, and renewal time. Ollama balance telemetry is refreshed every
  60 seconds without making an inference request. For a signed-in local daemon,
  older versions without `/api/balance` use the local user's Ollama signing key
  only after confirming the daemon and cloud account match. Direct cloud routing
  uses the configured API key. Missing, failed, stale, or unsupported readings
  show `quota unavailable`; request counts are never treated as a credit quota.

### Daily spend cap for Ollama Cloud (opt-in)

Ollama Cloud is billed monthly (`$300` included). The router reads the balance every
60 seconds and can stop serving when its own daily allowance runs out — so all of
Claude's fallback paths stopping is still the safe direction, because a whole month
is never spent in the first days.

```json
{
  "ollamaFallback": {
    "dailyBudget": { "enabled": true, "monthlyUsd": 300, "tz": "Asia/Seoul", "reserveUsd": 0 }
  }
}
```

- Today's allowance is the remaining credit spread over the budget days left in the
  period; a running-low month slows down rather than stopping outright, and the spend
  resets with the budget day in `tz` (default: the router's own zone).
- Spending is the balance going down, measured on consecutive polls — `includedUsd`,
  not tokens priced by the router. Two consumers sharing the account each see the
  other's drop charged to their day, which is the safe direction.
- `balance-unknown` refuses to fall back: the router cannot check a cap it cannot see.
  A bad zone or a missing figure resolves to "off", never "free".
- Today's spend survives a restart in `ollama-budget.json` beside `accounts.json`.

### Router cap on Codex five-hour quota (opt-in)

Codex already stops at its own 5-hour plan window. The router can stop earlier, so a
window never closes at the worst moment of the month.

```json
{ "codexFiveHourBudget": { "enabled": true, "fiveHourPercent": 80 } }
```

Below the cap Codex keeps serving; at or above it `canServeOpenAI` returns false for
the picker, session pins and retry decisions, and the request falls through to
Anthropic or Ollama as if the account were exhausted. The cap and the plan's own
"exhausted at 100%" state are separate checks: the cap is a schedule the router
chose, the plan state is what Codex reported. A five-hour reading the plan has not
published yet is treated as room.

---

## Session soft cap (opt-in)

With session affinity, a session stays on its account until that account answers 429 — so every hand-off reaches Claude Code as a failed request and a retry. A soft cap moves sessions earlier, on their next request, while another account still has room. Set it in `config.json`:

```json
{ "routing": { "softCapUtil": 0.9 } }
```

- An account at or above `softCapUtil` takes no new sessions, and its pinned sessions move to an account below the cap — within the same provider, so a Claude session is never handed to OpenAI by this rule.
- When every account is past the cap, pins stay where they are and the last of each window is still spent. The cap never makes an account "unavailable", so it cannot trigger cross-provider fallback on its own.
- New sessions go to the account that can absorb work fastest: `(cap − util) / minutes-to-reset / (1 + live sessions)`. Quota left in a window that is about to reset is spent first; an account with no open window is held in reserve, which keeps the accounts' windows staggered instead of running out together.
- A pin whose window resets within 15 minutes is kept even past the cap — the quota is about to refill. Each move costs one prompt-cache rewrite on the new account; moves are logged as `⤳ reassign <session> <from> → <to> (soft cap 90%)`.

Must be a fraction strictly between 0 and 1; anything else (including `90`) leaves placement exactly as it was.

### How seats are judged: the balance rules

Once `softCapUtil` or `weeklyPace` is set, seats are judged by the **balance rules** (session-router.ts, `balance`). They replaced the rules above on 2026-11-19 after the live pool showed two seats at 95-98% of their week taking new sessions while two others sat at 53-65% and the Max 20x seat at 19%. With neither key set, placement is exactly as it always was.

- **The soft cap filters before pace.** A seat at or past the cap takes a new session only when every usable seat is. (Pace used to run first and could narrow the choice to one seat that was over the cap.)
- **Pace is a ratio, and holds up to the reset.** For each window, `pace = share of the quota left / share of the window left`: 1 is an even spend, below 1 the seat is spending faster than the window allows. A seat is ahead on a window when its ratio is under `1 − slack` (`fiveHourSlack` for the 5-hour window): under the balance rules `slack` is the tolerance on the **ratio**, not a utilization allowance above the line as it was under the legacy rules, so `slack: 0.10` means a seat is on pace down to 0.90 of an even spend however much of the week is left. The two windows are never compared with each other.
- **New sessions go where the most quota is about to be lost.** Among seats under the cap, those on pace on both windows come first, then those ahead only on the 5-hour window (it refills within hours), then the closest to weekly pace. Within that set the score is the cost-weighted tokens left per hour to the weekly reset:

  ```
  (cap − weeklyUtil) × size / max(hours to weekly reset, 1) × (cap − fiveHourUtil)² / (1 + load)
  ```

  `size` is the seat's weekly quota against a typical seat (next section). `load` is the requests the seat was given in the last ten minutes, as sessions at a request a minute: an idle pin adds nothing. The 5-hour headroom is squared because a session stays for hours. A seat with no weekly reading (never read, or its week reset and no response has named the new window yet) is in no pace set by rule: it competes in whichever set the measured seats resolve to, scored with util 0 and a full week to its reset, so it wins a session or two, its first response gives it a reading, and from then on it is judged on that. It is never shut out while measured seats have room, and never takes every session either: its load counts like any seat's.
- **A pinned session moves only to escape a dry week.** It leaves for pace when its seat's weekly ratio is under 0.75 (projected to run out a quarter of the week early), another on-pace seat has a ratio at least 0.35 higher, and the pin is at least 30 minutes old. (`migrateAhead` is legacy-only: the balance rules use these fixed margins and ignore it.) A 5-hour burst never moves a pin. The release is time-based: the ratio rises as the week elapses, so a seat that stops spending is on pace again by itself. A pin shed over the soft cap goes only to a seat with 40% of its window under the cap.
- **Failover and requests without a session use the same ranking.** The failover pick is the seat a new session would be placed on. After failover the session is pinned to the seat that answered (one cache rewrite, not two) only when the seat it was on is cooling or otherwise cannot keep it; a transient 5xx or a connection error leaves the pin where it is, since that seat still holds the cache. A request without a session id takes the seats under the cap in turn.
- **A reload keeps what placement knew.** Pins are saved with the time they were placed, so a restored pin keeps its 30-minute dwell (a file from before this carries `lastSeen` instead, which stands in); the ten-minute load window is saved and restored with them (`sessions.json`: `{ version, sessions, load }`), so the seats do not all read as idle for the first ten minutes after a deploy.

**Seat size** (`seat-size.ts`): utilization is a share of each seat's own quota, so the router measures how many cost-weighted tokens move a seat's weekly utilization by one point, from its hourly quota history (3 pairs of readings and 0.08 of movement are enough; readings older than 14 days are ignored). Sizes are relative to the median measured seat; within 1.2× of it a seat counts as typical. On the live pool the Max 20x seat measured 2.03× a Team seat, not the 4× its plan name suggests. The measurement is within ±12.5% at worst: headers round utilization to 0.01, so the estimate is off by at most 0.01 over the utilization the pairs moved, and 0.08 of movement is the least accepted; health reports each seat's actual bound as `size.errorBand` (the ratio of two measured seats carries both bounds), with `size.spanHours` for the history it covers. A seat the history cannot measure yet takes `routing.balance.capacityWeight[id]` (a multiplier against a typical seat), and otherwise 1:

```json
{ "routing": { "balance": { "capacityWeight": { "kyte": 2 } } } }
```

**Escape hatch.** `routing.balance.legacy: true` restores the rules as they were before, under the same `softCapUtil` and `weeklyPace` keys:

```json
{ "routing": { "balance": { "legacy": true } } }
```

**Seeing it.** Health has a `balance` block: `rules` (`balance` or `legacy`), one entry per seat with `size` (and its `source`: `measured`, `weight` or `equal`; `samples`, `spanHours` and `errorBand` for a measured one), `remainingTokens`, `weekRatio`, `fiveHourRatio`, `fiveHourReported` (false for a seat whose plan reports no 5-hour window: its ratio is null, not 0; null for a seat never read), `paceDeficitPerHour` (cost-weighted tokens per hour by which an even spend from now to the weekly reset falls short of the pace line, the quota per hour of an even spend over the whole week: positive, the seat is behind pace and must spend that much less than the line to last; negative, it has that much to spare, lost at the reset unless spent; it replaces `surplusPerHour`, which was the same number with the opposite sign), `onPace`, `overCap`, `tier` (`on-pace`, `week-ok`, `behind` or `over-cap`: the set placement put the seat in), `score` (the balance score the rank orders by), `load`, `rank` (where a new session goes, 1 first) and `placeable`; plus `placements` by reason for the last hour and day. The web dashboard's Accounts table shows the same pace ratio beside each window and a Placement column (rank, size, surplus); the terminal dashboard shows `place #n pace r` on each account row when the pane is wide enough. These are the figures placement ranks by, not a second computation. `scripts/smoke-remote.sh` fails a deploy whose health has no `balance` block.

**Whether it worked.** Each seat also carries `outcomes` over the last 7 days: `resets` (weekly resets seen), `unusedAtReset` (the share of the weekly quota the seat still had when its week reset, averaged over those resets: quota that could have served sessions; null until a reset is seen) and `strandedMinutes` (time at or past the soft cap on its week while another seat under the cap still had at least a fifth of its week left: sessions on it had to move or wait although the pool had room). A reset is seen from the headers (a later reset time than the last reading) or, for a seat idle through its reset, from the minute tick; stranded time is judged every minute. Both are kept per seat in the quota history (`quota-history.json`, same 92-day retention, restored after a restart). The dashboard's Diagnostics has an Outcomes card, and `smoke-remote.sh` prints an `outcomes` line and fails without the field.

The rules were chosen in a simulator that drives the router's own placement code over days of synthetic traffic on frozen pools (`src/__tests__/balance/`, scores in `docs/balance/baseline.json`); every change to placement must be no worse than that baseline on every pool. One pool, `live-week`, is the live router's own recorded readings and demand (`scripts/balance-capture.mjs`), and the simulator's prediction for it is checked against what the router then measured: `scripts/balance-outcomes-report.mjs` writes `docs/balance/live-outcomes-<date>.md` from a saved health, per seat the share left unused at its weekly reset and the minutes stranded at the cap, measured beside predicted, with a verdict (the figures are quoted in [troubleshooting](docs/troubleshooting.md#every-seat-is-behind-pace)).

---

## Request pacing / admission throttle (opt-in)

When an account's quota utilization climbs toward its ceiling, CC-Router can **pace** the requests it sends to that account instead of firing them off in a burst and collecting 429s. This is **off by default**: absent (or `enabled: false`) leaves scheduling exactly as it is today.

To be explicit about what this is and is not: **this paces requests — it does not reduce token consumption.** No prompt is trimmed, no account is capped, no session is moved. What it reduces is burst-driven 429s and the retry waste that follows them — a 429 makes Claude Code retry, and a retry re-sends the conversation, which costs more tokens than the short wait it avoided.

Enable it:

```bash
cc-router configure --enable-throttle
```

Tune it in the same call (each flag also works on its own):

```bash
cc-router configure --enable-throttle --throttle-max-inflight 4 --throttle-min-interval 250
```

- `--throttle-max-inflight <n>` — max concurrent in-flight requests per account. `0` disables the concurrency gate.
- `--throttle-min-interval <ms>` — spacing kept between two consecutive sends to one account, reached at `hardUtil`. `0` disables pacing (concurrency cap still applies).
- `--throttle-start-util <0-1>` — utilization below which nothing is restricted.
- `--throttle-hard-util <0-1>` — utilization at/above which concurrency is 1 and spacing is at its maximum.

Config keys (all under `throttle` in `config.json`):

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Master switch. |
| `perAccountMaxInFlight` | `4` | Concurrent requests allowed per account; `0` disables the gate. |
| `startUtil` | `0.75` | Below this utilization, no restriction. |
| `hardUtil` | `0.95` | At/above this, concurrency 1 and maximum spacing. |
| `maxWaitMs` | `20000` | Hard cap on any single pacing wait before the request proceeds anyway. |
| `slotWaitMs` | `1000` | How long a request already next in line polls for a concurrency slot. Deliberately short: an expired slot poll sends the request anyway, so it buys nothing and costs its whole length. |
| `pollMaxDelayMs` | `250` | Sleep slice while waiting for a free slot. |
| `minIntervalMs` | `0` | Minimum spacing between sends to one account; `0` disables pacing. |
| `logSaturation` | `true` | Log once when every enabled+healthy account is saturated, and once on recovery. |

Utilization is read as the worse of the account's two windows (`max(fiveHourUtil, sevenDayUtil)`) — the tighter window is what actually stops the account.

Behavior guarantees:

- **A request is never rejected by the throttle.** If a wait expires, the request proceeds anyway (fail-open) — the client always has a working account.
- **No wait is taken that cannot end in a slot.** Because an expired slot poll fails open, waiting on a queue this request cannot reach sends it at the same moment a no-wait would, only later. So a request that is not next in line is sent at once, and one that is gets a short poll budget (`slotWaitMs`). Measured 2026-12-17 on the live pool: of 17,413 slot waits, 15,951 (91.6%) expired without ever landing a slot — 86 hours of client latency that changed no send.
- **No 429 is ever synthesized** toward the client, and the router's own cooldown is untouched. Caps and pacing are orthogonal layers.
- **Session affinity is untouched**, so a session is never moved (and never pays a prompt-cache rewrite) because of pacing.
- **Short requests skip the wait.** A request that is non-streaming, declares no tools and asks for at most 4096 output tokens — the shape of a plugin's `$.model.classify` / `$.model.complete` call — is admitted at once instead of queueing behind its session's long streams. It still counts toward the account's in-flight total.

Every admission the throttle actually delays is logged, as is every short request that skipped a wait it would otherwise have taken, and every normal request sent at once because no slot could reach it:

```
[2026-11-03 10:31:02Z] ⏳ throttle wait max-1 waitMs=20000 inFlight=4/4 util=81% short=no
[2026-11-03 10:31:05Z] ⏳ throttle bypass max-1 waitMs=0 inFlight=4/4 util=81% short=yes
[2026-12-17 14:18:39Z] ⏳ throttle skip max-1 waitMs=0 inFlight=19/2 util=88% short=no
```

`skip` lines are not counted as waits in the usage history: the request was sent at once, so there was no delay to report.

Disable it:

```bash
cc-router configure --disable-throttle
```

Check what's in effect:

```bash
cc-router configure --show
```

---

## Keeping the token supply steady

Every seat in the pool now has a 5-hour **and** a 7-day window. The pieces below keep the pool from running dry before the windows refill. Each one is described with its `config.json` keys. Only failover is on by default; everything else is opt-in.

### Continuity: a session is never cut while the pool has quota

The router's promise: as long as some seat can still serve, a Claude Code session behind it is not cut off,
by a deploy, a restart, a dead token, a refusing or failing upstream, or one that goes quiet. Each piece
below keeps part of it; together they are tested end to end by `src/__tests__/never-cut.e2e.test.ts`.

| What goes wrong | What the router does | Config |
|---|---|---|
| A seat refuses (401, 429, 5xx) or the connection fails before any byte | The request goes to the next seat with the same body; the client sees nothing | `routing.failover.enabled` (default on) |
| An upstream sends no headers in time | Abandoned and failed over (reason `timeout`) | `streamGuard.firstByteSeconds` (120; non-stream requests also get 20 ms per `max_tokens`) |
| A stream goes silent, breaks or is cut after its first byte | Ended with `overloaded_error`, which Claude Code retries; the seat sits out 30 s so the retry goes elsewhere | `streamGuard.idleSeconds` (180) |
| A refresh token dies (`invalid_grant`) | Found hours early; the seat takes no new work and its sessions move; no client sees its 401 | `tokenRefresh.leadMinutes` (240) |
| A deploy | `systemctl --user reload`: a new worker takes the socket, the old one finishes its streams | `drain.limitSeconds` (600) |
| A stop or restart | No new connections; requests in flight finish, then state is saved | `drain.limitSeconds` |
| A worker crashes | The supervisor replaces it in about a second | — |

**Limits.** When every seat is out of quota, the client gets a 429 with `Retry-After` (the honest answer;
the retry watchdog waits it out). A stream still running at the drain limit is ended with `overloaded_error`.
Nothing after the first byte is ever replayed, since that would duplicate output and tool calls; the client
retries instead. A crashed worker refuses new connections for about a second. The supervisor process itself
only picks up new code on a cold restart (`systemctl --user restart`), never on a reload.

**Verify a new Claude Code version.** The guarantee also depends on the client: every ending above has to be one
Claude Code retries. `src/__tests__/client-conformance.real.test.ts` checks exactly that with the real CLI, headless
and isolated (a throwaway config dir, a local fake upstream, no account touched). After Claude Code updates, run it
on a machine where the new version is installed:

```bash
CC_ROUTER_REAL_CLIENT=1 npx vitest run src/__tests__/client-conformance.real.test.ts   # CLAUDE_BIN=... to pick a binary
```

When every case passes it adds the version to `src/continuity/verified-clients.json` and rewrites
[docs/continuity/client-conformance.md](docs/continuity/client-conformance.md); commit both and deploy. Health
reports the versions that sent traffic in the last day as `continuity.clients` (`versions`, `unverified`), the
dashboard's Continuity card lists them, and `scripts/smoke-remote.sh` warns (without failing) about any version that
was never verified.

**The continuity ledger** is the evidence. Health reports `continuity`: every failure a client actually saw,
by cause (`http-401`, `http-429`, `http-5xx`, `stream-stalled`, `stream-broken`, `stream-truncated`) for the
last hour and the last day, and every handoff with what it finished and dropped. Refusals absorbed by
failover never reach a client and are not counted there. It is kept in `continuity.json` beside
`accounts.json` (`CONTINUITY_PATH` moves it), so restarts and reloads do not reset it; the dashboard has a
Continuity card. `scripts/smoke-remote.sh` fails a deploy whose last finished handoff dropped a request.

### In-router failover (on by default)

A `POST /v1/messages` that meets a refusal is retried **inside the router**, before the client sees anything:

1. **The next account.** A 401, a 429, a 529, a 500/502/503/504, a connection that fails before any response byte, an upstream that sends no headers within `streamGuard.firstByteSeconds` (default 120; a non-stream request also gets 20 ms per `max_tokens`), or a token that could not be refreshed sends the request, with the identical body, to the coolest usable account not yet tried. Each account is tried once at most. A seat marked `needs-relogin` is tried only after every other seat, and only while its access token still works.
2. **Ollama.** When every eligible account has refused, the request goes to the Ollama fallback, if `ollamaFallback` is configured and its policy accepts it (minimum wait, size, budget).
3. **The last refusal.** Otherwise the last upstream refusal is passed to the client as received.

What it never does:

- It never retries once a byte has reached the client. The decision is taken at the response headers, so SSE streams pass through unchanged.
- It never retries other 4xx (400, 403, 404, 413, …): those are the request's own fault. A 401 is the exception: behind the router it is about the seat's own OAuth token (revoked or expired early), never the client's, so another seat can answer it.
- It never retries a bare 429 for a client without Claude Code identity: upstream is refusing that client, and every account would refuse it too.
- It never leaves a client hanging after the first byte. A stream that goes silent for `streamGuard.idleSeconds` (default 180), breaks, or ends without `message_stop` is closed with an Anthropic `overloaded_error` event, which Claude Code retries; a JSON body that breaks has its connection cut. Health counts these under `streamGuard`.

Each step is logged as `failover: <from> answered HTTP 429; retrying on <to> (attempt 2)`. Health reports `failover`: requests that entered the chain, retries, `byOutcome` (`recovered`, `refused`, `ollama`, `exhausted`, `clientGone`) and `byReason` (`401`, `429`, `529`, `500`, `502`, `503`, `504`, `connection`, `timeout`, `token-refresh`). The dashboard has a Failover card. A refusal the router failed over from is left out of the 429 burst count, because the client never saw it.

```json
{ "routing": { "failover": { "enabled": false } } }
```

`routing.failover.enabled: false` turns it off. The client then gets the first refusal and retries on its own, as before.

### Weekly and 5-hour pacing (opt-in)

`routing.weeklyPace` places new sessions on the seats that are spending their window no faster than it elapses. A seat is on pace while `util ≤ elapsed share of the window + slack`.

```json
{ "routing": { "weeklyPace": { "enabled": true, "slack": 0.10, "migrateAhead": 0.15, "fiveHour": true, "fiveHourSlack": 0.20 } } }
```

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Master switch. |
| `slack` | `0.10` | Legacy rules: allowance above the linear line of the 7-day window. Balance rules: tolerance on the pace ratio (on pace down to `1 − slack` of an even spend). |
| `migrateAhead` | `0.15` | **Legacy-only.** Under the legacy rules a pinned session moves to an on-pace seat once its seat is this far ahead; the balance rules move on fixed margins (ratio under 0.75, a target 0.35 higher, 30 minutes of dwell) and ignore it. |
| `fiveHour` | `false` | Also pace the 5-hour window; the worse of the two counts. |
| `fiveHourSlack` | `0.20` | Allowance for the 5-hour window, which is burstier. |

Pace only reorders. When every seat is ahead, the least-ahead one still takes the session, and nothing is refused. Health shows `weeklyPace` and `fiveHourPace` per account (the legacy line), and `balance.seats[].weekRatio` / `fiveHourRatio`, the ratio the balance rules place by (see [How seats are judged](#how-seats-are-judged-the-balance-rules)).

### Ollama spill (opt-in)

`ollamaFallback.spill` sends the listed tiers to Ollama **before** the pool is empty. This happens once no usable account has 5-hour utilization below `poolUtil`. Without it, Ollama is used only after every account is blocked.

```json
{ "ollamaFallback": { "spill": { "enabled": true, "tiers": ["haiku", "sonnet"], "poolUtil": 0.9 } } }
```

Opus is never spilled unless you list it. Spilled requests obey the same key, size and budget guards as the emergency fallback, and are counted separately as `spilled` in health.

### Supply model

The router keeps two histories, and from them a supply model works out four things:

- **The histories.**
  - The hourly usage store (`usage.json`): tokens, plus upstream errors, 429s and throttle waits per hour. It is served by `/cc-router/usage-history` and has an Incidents card.
  - A per-account quota history (`quota-history.json`): each account's 5-hour and 7-day utilization and resets, sampled at most once per hour. It is served behind the proxy secret by `GET /cc-router/quota-history?days=N`.
- **Capacity:** cost-weighted tokens per 1% of each window, per account. The 7-day capacity is the seat-size measurement (`seat-size.ts`, the one placement sizes seats by: 3 paired hourly readings that moved the week by 0.08 in all, from the last 14 days, with its error band), so one measurement feeds both the balance rules and this card, `supply.accounts[].sevenDay.remaining` equals `balance.seats[].remainingTokens`, and a capacity is known within hours of readings. The 5-hour capacity keeps its own pairing and is `unknown` until 24 paired readings exist. The weights are input 1, output 5, cache write 1.25, cache read 0.1.
- **Demand:** the forecast for the rest of each window, from the last 14 days by hour of day.
- **Today's pool budget:** what the pool can spend today and keep every known account on pace.
- **Run-out times:** when each window is projected to reach 100%.

It is read-only and appears in health as `supply`, with a Supply card on the dashboard.

### Demand governor (opt-in, observe first)

`routing.governor` compares the last and the next 24 hours of demand with today's budget. From that it picks a stage, and the stages are cumulative:

| Stage | Effect |
| --- | --- |
| 0 | Normal. |
| 1 | Pace placement (weekly and 5-hour), even when `weeklyPace` is off. |
| 2 | The admission throttle starts earlier on accounts ahead of pace (+`throttleBoost`). |
| 3 | Ollama spill widened: the spill line drops to `spillPoolUtil` for the listed tiers (haiku and sonnet when none are configured). |
| 4 | Low-priority requests wait `delayMs` before they are sent. Low priority means short one-shots, haiku-tier requests, or `x-cc-router-priority: low`. |

```json
{ "routing": { "governor": { "enabled": true, "enforce": false } } }
```

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Judge a stage and log it. |
| `enforce` | `false` | Apply the stage. Without it the governor only observes. |
| `stageOverride` | none | Pin a stage (0–4) whatever the pressure. |
| `thresholds` | `[0.9, 1.0, 1.15, 1.3]` | Pressure at which stages 1–4 begin. |
| `hysteresis` | `0.05` | How far below a threshold pressure must fall to step down. |
| `delayMs` | `2000` | Stage 4 wait. |
| `throttleBoost` | `0.15` | Stage 2 utilization added for ahead-of-pace accounts. |
| `spillPoolUtil` | `0.75` | Stage 3 spill line. |

It never refuses a request, and it never delays anything opus-tier. With no budget yet (capacity still unknown), it holds stage 0. Every stage change is logged as `governor stage 0 → 2 — demand at 104% of today's budget`. Health shows `governor` with the stage, what is applied, the pressure, the reason and the last 24 hours.

### Token health

Every account reports `auth.state` in health: `ok`, `refresh-failing` (a passing error, retried) or
`needs-relogin` (the refresh token was refused, so only a new login helps). The background loop refreshes
a token when less than `tokenRefresh.leadMinutes` remain (default 240), so a dead refresh token is found hours
before the outage. A `needs-relogin` seat takes no new work while another seat can serve, and the
sessions pinned to it move at once (a cache rewrite now rather than a 401 later). It is used only as a
last resort, while its access token still works, instead of answering 429. No client is shown its 401.
Recover a seat with `cc-router accounts relogin <id>`; see
[docs/oauth-tokens.md](docs/oauth-tokens.md) for why a leftover CLI login breaks refresh.

```json
{ "tokenRefresh": { "leadMinutes": 240 } }
```

### State that survives a restart

Cooldowns (account-wide and per model) and each account's last rate-limit reading are saved to `account-state.json` beside `accounts.json`. The write is atomic and the file is mode 0600, every 10 s when the state changed and at shutdown. On start they are restored unless expired, so a restarted router routes around an account it saw exhausted. `ACCOUNT_STATE_PATH` and `QUOTA_HISTORY_PATH` move the files.

### Reload without dropping a request (`cc-router supervise`)

`cc-router supervise --port 3456` runs the router as a worker under a small supervisor that holds the
listening socket. `kill -HUP <supervisor pid>` (in systemd: `systemctl --user reload cc-router`) replaces the
worker without dropping anything:

1. The old worker saves all state, then freezes: it writes nothing more and refreshes no token.
2. A new worker starts from the release `process.argv[1]` points at now (a `current` symlink switched by the
   deploy), loads that state, and starts listening. The port is never unbound.
3. The old worker stops accepting, finishes its in-flight streams and exits. Its report (finished, dropped,
   unsaved) appears in health as `supervisor.lastHandoff`.

If the new worker does not come up within two minutes, it is killed and the old worker is thawed and keeps
serving. A worker that crashes is replaced after a second (new connections are refused for that second,
which clients retry). Only one worker ever refreshes tokens or writes
`accounts.json` and the history files: a refresh token rotates on use, and two holders would kill it.

Stopping (SIGTERM or Ctrl+C, with or without the supervisor) drains the same way: no new connections, the
requests in flight finish, then state is saved. A stream still running after `drain.limitSeconds` (default
600) is ended with an Anthropic `overloaded_error` event, which Claude Code retries. A second signal exits at
once. Under systemd use `KillMode=mixed` and a `TimeoutStopSec` above the drain limit;
[deploy/cc-router.service.in](deploy/cc-router.service.in) is the unit `scripts/deploy-remote.sh` installs.

```json
{ "drain": { "limitSeconds": 600 } }
```

---

## Client mode — connecting to an existing CC-Router

If someone on your team already hosts a CC-Router instance (on a VPS, home server, or another machine on the LAN), you don't need to install accounts locally. You just point your Claude Code at the remote proxy.

The setup wizard asks about this at the very first step:

```bash
cc-router setup
# → What do you want to do?
#   • Host CC-Router on this machine
#   • Connect to an existing CC-Router server  ← pick this
```

Or use the dedicated command directly:

```bash
# Quick connect — just point Claude Code at the remote proxy
cc-router client connect http://192.168.1.50:3456 --secret cc-rtr-abc123...

# Check status
cc-router client status

# Disconnect (restores Claude Code defaults)
cc-router client disconnect
```

Client mode writes `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` into `~/.claude/settings.json`, so Claude Code talks directly to the remote proxy. Nothing runs locally — no accounts, no proxy process, no resources.

### CLI reference

```text
cc-router client connect <url>       Connect Claude Code to a CC-Router server
cc-router client connect --desktop   Also configure Claude Desktop interception
cc-router client connect -s <secret> Pass the proxy secret inline (or use --secret)
cc-router client disconnect          Revert all client configuration
cc-router client status              Show current connection + remote server health
cc-router client start-desktop       Start the Claude Desktop mitmproxy interceptor
cc-router client stop-desktop        Stop the Claude Desktop interceptor
```

---

## Claude Desktop support

Claude Desktop (chat + Cowork) **can be routed through CC-Router**, but unlike Claude Code it does not respect `ANTHROPIC_BASE_URL`. It talks directly to `api.anthropic.com` via an embedded Anthropic SDK. To redirect its traffic, CC-Router uses [mitmproxy](https://mitmproxy.org/) in *local redirect mode* — a process-scoped interceptor that only captures Claude Desktop's network traffic and forwards it to the proxy.

This is **opt-in** — the setup wizard will ask if you want it.

### Requirements

- **mitmproxy ≥ 10.1.5** (macOS, Windows) or **≥ 11.1** (Linux — requires kernel ≥ 6.8)
- Admin access to install the mitmproxy CA certificate
- On macOS: manual approval of mitmproxy's Network Extension (one time, via System Settings)

### Installing mitmproxy

```bash
# macOS
brew install mitmproxy

# Windows
# Download the installer from https://mitmproxy.org/downloads/
# (or: pip install mitmproxy)

# Linux
pip install mitmproxy        # kernel 6.8+ required for local mode
```

### Enabling Desktop interception

During `cc-router setup` or `cc-router client connect`, answer **Yes** when asked about Claude Desktop. The wizard will:

1. Check that mitmproxy is installed
2. Generate the mitmproxy CA certificate (if not already present)
3. Install the CA into the OS trust store (requires sudo/admin)
4. Write the redirect addon to `~/.cc-router/interceptor/addon.py`
5. On macOS, prompt you to approve the Network Extension

Then start the interceptor:

```bash
cc-router client start-desktop
```

Open Claude Desktop and send a message. The request will be intercepted, redirected to CC-Router, and round-robinned across your accounts just like Claude Code traffic.

### Stopping / removing Desktop interception

```bash
cc-router client stop-desktop    # Stop the interceptor (keep configuration)
cc-router client disconnect      # Stop + remove all client config
```

### How it works under the hood

```
Claude Desktop
     │
     │  tries to connect to api.anthropic.com:443
     ▼
mitmproxy (local mode)
     │  addon.py rewrites scheme/host to CC-Router
     ▼
CC-Router :3456 ──► api.anthropic.com  (with OAuth Bearer token)
```

mitmproxy's local mode is *process-scoped* — it only intercepts traffic from the Claude process, not your browser, curl, or any other app. The OS-level interception uses:

| Platform | Mechanism |
|----------|-----------|
| macOS    | Network Extension (App Proxy Provider API) |
| Windows  | WinDivert (WFP kernel driver) |
| Linux    | eBPF (kernel ≥ 6.8) |

### Troubleshooting

- **macOS: "provider rejected new flow"** — re-enable Mitmproxy Redirector in System Settings → General → Login Items & Extensions → Network Extensions, then restart mitmproxy.
- **Windows: UAC prompt every start** — expected; mitmproxy's redirector needs admin at runtime.
- **Linux: "eBPF program failed to load"** — check your kernel version with `uname -r`. You need ≥ 6.8.
- **Chat shows "failed to connect"** — make sure CC-Router is reachable from the mitmproxy process. Run `curl http://localhost:3456/cc-router/health` to verify the proxy is up.

---

## Reverting to normal Claude Code

To stop using cc-router and go back to normal Claude Code authentication:

```bash
cc-router revert
```

This stops the proxy process, removes the auto-start service (if installed), and removes cc-router's settings from `~/.claude/settings.json`. Claude Code will use its own authentication on the next launch.

For a gentler approach, `cc-router stop` interactively asks what you want to clean up.

---

## Status dashboard

```bash
cc-router status
```

```text
 CC-Router ■ Problem — lyra 5h 96% · rigel cooling 4m · 429 ×3 in 5m      up 2h 14m · 2s ago
 ■ lyra         NEAR      5h ████████  96% ↻2h36m  7d ███░░░░░  40% ↻1d3h
 ▲ heewon       hot       5h ███████░  84% ↻2h36m  7d ██░░░░░░  30% ↻1d3h
 ■ rigel        COOL 4m   5h ███░░░░░  41% ↻2h36m  7d ██░░░░░░  20% ↻1d3h
 – kyte         off       5h ███░░░░░  41% ↻2h36m  7d ██░░░░░░  20% ↻1d3h
 ✓ vega         ok        5h not measured yet      7d not measured yet
 RECENT ACTIVITY
▶ 14:23:01  ✗ cli pool           error        429  no account available — retry in 214s
  14:22:58  ✗ cli rigel          /messages    429  rate limited (5-hour limit) — cooldown 18000s
  14:22:45  → cli vega           /messages    200 1205ms ↑99% 507.3k↑ 125↓
 q quit · Tab focus · ↑↓ select · Enter details · m models · n add account
```

The first line is the verdict. When everything is fine it reads `✓ All 5 accounts healthy` and nothing else on the screen is trying to get your attention.
Otherwise it names what is wrong, worst first. The same words and the same cut-offs are used by the [web page](#web-usage-page):

| Verdict | When |
|---------|------|
| `Problem` | an account is cooling down (the whole account or one model family), rate limited, unhealthy or has an expired token; a window is at 95% or more; or three or more upstream 429s in the last five minutes |
| `Watch` | a window is at 80% or more |
| healthy | none of the above. An account you switched off is not a problem; it is shown as `off` |

A window that has no reading (never measured, no figure, or reset since the last response) is shown as such and is never counted as a percentage.

The dashboard draws into whatever pane it is in and is meant for tmux splits. It never draws more lines than the pane has, and when space runs out it keeps things in this order: the verdict line, one line per account, the activity log, then everything else. In a wide pane an account row also shows plan, request and error counts and token expiry; totals and the operations block appear only when there is room to spare. Press `Enter` on a log row to open its details (they need a taller pane); resizing the pane re-fits the layout immediately. Below about 24 columns it shows the verdict alone.

Press `q` to quit. Run with `--json` for non-interactive output; the JSON includes an `operational` block with capabilities, endpoints, provider readiness, auth status, and model routing. Secrets and account tokens are never included.

The dashboard is also a control surface. In local mode it controls the local proxy; in client mode it controls the remote CC-Router configured by `cc-router client connect`.

| Key | Action |
|-----|--------|
| `Tab` | Switch focus between logs, accounts, and models |
| `Enter` | Open or close the details of the selected log row |
| `n` | Add a Claude account |
| `e` | Enable/disable selected Claude account |
| `w` / `s` | Change selected Claude account weekly/session cap |
| `d` | Delete selected Claude account |
| `m` / `r` | Load or refresh discovered provider models |
| `c` | Set selected `anthropic/*` model as Claude default |
| `o` | Set selected `openai/*` model as OpenAI default |

List and change models without waiting for a package update:

```bash
cc-router models list
cc-router models set --claude-model anthropic/claude-sonnet-4-6
cc-router models set --openai-model openai/gpt-5-codex
```

When the proxy is running, `models set` updates the live router and persists the new defaults. If the proxy is offline, it writes the configuration for the next start.

---

## Security

- Tokens are stored locally in `~/.cc-router/accounts.json`, **never in the repository**
- The file is excluded by `.gitignore`
- Writes are atomic (write to `.tmp`, then rename) — no corruption on crash
- Keychain reads use `execFile` with a fixed argument array — no shell injection
- No telemetry and no self-update: this fork makes no outbound call except to Anthropic and OpenAI

See [docs/security.md](docs/security.md) for details.

---

## Web usage page

Open `http://<router-host>:3456/cc-router/dashboard` (or just `/cc-router`) in any browser. It is read-only and refreshes every few seconds from `/cc-router/health`, the same data the terminal dashboard shows.

- **A meter shows nothing rather than a guess.** Usage comes from upstream response headers, so an account that has not served a request since the router started reads *not measured yet*. A window with no figure and no reset time reads *no reading*: either upstream never sent one, or the window reset and a new one has not opened. Neither is drawn as 0%.
- **The strip comes first.** The page opens with one line saying whether anything is wrong (`All 5 accounts healthy`, `Watch`, or `Problem` with the reasons), then the pool map beside the accounts, then token history, the last hour and recent activity. The router decides this once and sends it with `/cc-router/health` as `severity`; the terminal dashboard reads the same field, so the two cannot disagree. While the router cannot be reached the strip steps aside for a banner rather than repeating an old "healthy".
- **The pool map.** The router and its seats drawn as a station chart: each seat's disc fills with its 7-day usage (the exact % beside it), an outer arc is its 5-hour window, and the line from the router thickens with last-hour requests. A cooling seat is ringed red; a window with no reading is hatched, never drawn empty. Focusing a seat highlights its row in the accounts table, which is the map's text equivalent.
- **Diagnostics sit folded at the bottom.** The Failover, Continuity and Supply cards are under one *Diagnostics* line at the end of the page. Its folded line still names anything that needs a look, in amber: client-visible failures in the last day, streams dropped at a handoff, unverified Claude Code versions. The browser remembers whether you left it open.
- **Colour is never the only signal.** Meters turn amber from 80% and red from 95%, and say so in words (`hot`, `near limit`, `at limit`); every state carries a symbol and a word. A short notch on a meter marks a routing cap set below 100%.
- **It is not behind the proxy secret.** A browser navigation cannot carry an `Authorization` header, and the page holds no data of its own — what it shows comes from `/cc-router/health`, which is already open for monitoring. Everything that has a side effect or a token behind it (`/v1/*`, `/cc-router/accounts`) still requires the secret. If the router is reachable beyond a network you trust, that means account names and utilisation are readable there; put it behind a reverse proxy or bind it to a private interface.
- Upstream error text appears in the activity list. The page renders it as text only and ships a CSP with no inline script or style at all, so it cannot be turned into markup. The page is a bundled Svelte app (`web/`, built into `dist/web` by `npm run build`); `/cc-router/next`, its address before the cutover, redirects to the dashboard.

---

## Disclaimer

> CC-Router uses the OAuth tokens of your own Claude Max subscriptions.
>
> **Read Anthropic's Terms of Service before using this tool.**  
> Using multiple Max subscriptions to increase throughput may violate the ToS. Anthropic has been known to ban accounts for unusual OAuth usage patterns.
>
> The authors are not responsible for any account bans, loss of access, or other consequences resulting from the use of this software. Use at your own risk.

---

## Contributing

This repository is maintained by one person and has its issue tracker disabled.
[CONTRIBUTING.md](CONTRIBUTING.md) describes the development setup and the checks a change
is expected to pass.

---

## License

[MIT](LICENSE)
