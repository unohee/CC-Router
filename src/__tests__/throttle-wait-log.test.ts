import { describe, expect, it } from "vitest";
import { formatThrottleWait } from "../proxy/logger.js";

describe("formatThrottleWait", () => {
  it("names the account, wait, in-flight against the limit, util and short flag", () => {
    expect(formatThrottleWait({
      accountId: "max-1", waitedMs: 19_750.4, inFlight: 4, limit: 2, util: 0.912, short: false, bypassed: false, skipped: false,
    })).toBe("throttle wait max-1 waitMs=19750 inFlight=4/2 util=91% short=no");
  });

  it("marks a short request that skipped a wait as a bypass", () => {
    expect(formatThrottleWait({
      accountId: "max-2", waitedMs: 0, inFlight: 4, limit: 4, util: 0.5, short: true, bypassed: true, skipped: false,
    })).toBe("throttle bypass max-2 waitMs=0 inFlight=4/4 util=50% short=yes");
  });

  it("marks a queue too deep for a slot as a skip with no wait", () => {
    // No slot could reach this request, so it went out at once: a skip, not a
    // wait, and the dashboard's wait figure must not count it.
    expect(formatThrottleWait({
      accountId: "max-3", waitedMs: 0, inFlight: 19, limit: 2, util: 0.88, short: false, bypassed: false, skipped: true,
    })).toBe("throttle skip max-3 waitMs=0 inFlight=19/2 util=88% short=no");
  });

  it("reads an infinite limit as off and a non-finite util as unknown", () => {
    expect(formatThrottleWait({
      accountId: "a", waitedMs: 250, inFlight: 0, limit: Number.POSITIVE_INFINITY, util: Number.NaN, short: false, bypassed: false, skipped: false,
    })).toBe("throttle wait a waitMs=250 inFlight=0/off util=- short=no");
  });
});
