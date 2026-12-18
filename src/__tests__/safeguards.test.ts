import { describe, expect, it } from "vitest";
import { bodyCarriesSafeguards, carriesDangerousToolUseBeta, carriesSafeguards } from "../proxy/safeguards.js";

// Claude Code's auto-mode safeguards pair (observed 2026-12-19, Claude Code
// 2.1.352): a `dangerous-tool-use-*` anthropic-beta item plus a top-level
// `safeguards` array. Either signal makes the request Anthropic-only, because
// only Anthropic returns `safeguard_results` and Claude Code gives up on
// server-side classification for the session when they are missing.

const BETA = "dangerous-tool-use-2026-09-03";
const SAFEGUARDS = [{ type: "dangerous_tool_use", classifier_context: { tool: "Bash" } }];

describe("bodyCarriesSafeguards", () => {
  it("reads a non-empty top-level safeguards array", () => {
    expect(bodyCarriesSafeguards({ model: "claude-haiku-5-5", safeguards: SAFEGUARDS })).toBe(true);
  });

  it("ignores an empty array, a missing field, and a non-array value", () => {
    expect(bodyCarriesSafeguards({ safeguards: [] })).toBe(false);
    expect(bodyCarriesSafeguards({ model: "claude-haiku-5-5" })).toBe(false);
    expect(bodyCarriesSafeguards({ safeguards: "dangerous_tool_use" })).toBe(false);
    expect(bodyCarriesSafeguards({ safeguards: null })).toBe(false);
  });

  it("is false for bodies that are not objects", () => {
    expect(bodyCarriesSafeguards(undefined)).toBe(false);
    expect(bodyCarriesSafeguards(null)).toBe(false);
    expect(bodyCarriesSafeguards("safeguards")).toBe(false);
  });
});

describe("carriesDangerousToolUseBeta", () => {
  it("finds the beta among a comma-separated list, in any case", () => {
    expect(carriesDangerousToolUseBeta({ "anthropic-beta": `oauth-2025-04-20,${BETA}` })).toBe(true);
    expect(carriesDangerousToolUseBeta({ "anthropic-beta": ` OAUTH-2025-04-20 , Dangerous-Tool-Use-2026-09-03 ` })).toBe(true);
  });

  it("reads a repeated header too", () => {
    expect(carriesDangerousToolUseBeta({ "anthropic-beta": ["oauth-2025-04-20", BETA] })).toBe(true);
  });

  it("does not fire for other betas or a missing header", () => {
    expect(carriesDangerousToolUseBeta({ "anthropic-beta": "oauth-2025-04-20,claude-code-20250219" })).toBe(false);
    expect(carriesDangerousToolUseBeta({})).toBe(false);
    expect(carriesDangerousToolUseBeta({ "anthropic-beta": "dangerous-tools-2026-09-03" })).toBe(false);
  });
});

describe("carriesSafeguards", () => {
  it("treats the header and the body field as one pair", () => {
    expect(carriesSafeguards({}, { safeguards: SAFEGUARDS })).toBe(true);
    expect(carriesSafeguards({ "anthropic-beta": BETA }, {})).toBe(true);
    expect(carriesSafeguards({ "anthropic-beta": BETA }, { safeguards: SAFEGUARDS })).toBe(true);
  });

  it("is false for an ordinary Claude Code request", () => {
    expect(carriesSafeguards(
      { "anthropic-beta": "oauth-2025-04-20,claude-code-20250219,interleaved-thinking-2025-05-14" },
      { model: "claude-sonnet-5-5", messages: [{ role: "user", content: "hi" }] },
    )).toBe(false);
  });
});
