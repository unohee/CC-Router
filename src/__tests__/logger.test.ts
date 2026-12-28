import { describe, expect, it, vi } from "vitest";
import { fallbackReason, logStartup } from "../proxy/logger.js";

describe("logStartup", () => {
  it("shows total and provider account counts", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      logStartup(45692, "127.0.0.1", "direct", "anthropic", {
        anthropic: 1,
        openai: 2,
      } as never);

      expect(logSpy.mock.calls[0]?.[0]).toContain("Accounts : 3 (Claude 1, OpenAI 2)");
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe("fallbackReason", () => {
  it("names the planner, the 5-hour line or the blocked pool, never one as another", () => {
    expect(fallbackReason({ spillCause: "planner", poolWaitSeconds: 0, poolUtil: null, share: 0.624 }))
      .toBe("spill planner (seats hold 62% of the forecast)");
    expect(fallbackReason({ spillCause: "planner", poolWaitSeconds: 0 })).toBe("spill planner");
    expect(fallbackReason({ spillCause: "pool-5h", poolWaitSeconds: 0, poolUtil: 0.9, share: 1 })).toBe("spill, pool 5h ≥ 90%");
    expect(fallbackReason({ poolWaitSeconds: 28, poolUtil: 0.9, share: 0.5 })).toBe("all Anthropic accounts blocked for 28s");
  });
});
