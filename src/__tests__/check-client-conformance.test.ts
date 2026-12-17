import { describe, expect, it, vi, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The checker is the command that decides whether a client upgrade broke the
// "never cut" guarantee, so its rule is asserted here rather than only run by hand.
// It is loaded through a URL because it is an .mjs script, not a module under src/.
const checker = await import(new URL("../../scripts/check-client-conformance.mjs", import.meta.url).href);

const quiet = () => ({ log: () => {}, error: () => {} });

afterEach(() => { vi.unstubAllGlobals(); });

/** A health answer as the router sends it: continuity.clients.unverified. */
function health(unverified: string[]): Response {
  return new Response(JSON.stringify({ continuity: { clients: { unverified } } }), {
    status: 200, headers: { "content-type": "application/json" },
  });
}

describe("check-client-conformance", () => {
  it("passes when the router names no unverified version", async () => {
    vi.stubGlobal("fetch", async () => health([]));
    await expect(checker.main(["http://router.test"], quiet())).resolves.toBe(0);
  });

  it("passes when the only unverified versions are older than the newest verified one", async () => {
    // The router's list is computed by the build it is running, so it goes on naming
    // versions this file verified after that build shipped. Those are not news.
    vi.stubGlobal("fetch", async () => health(["2.1.339", "2.1.327"]));
    await expect(checker.main(["http://router.test"], quiet())).resolves.toBe(0);
  });

  it("fails when a version newer than every verified one is being served", async () => {
    vi.stubGlobal("fetch", async () => health(["2.1.351", "2.1.399"]));
    await expect(checker.main(["http://router.test"], quiet())).resolves.toBe(1);
  });

  it("fails when the health endpoint does not answer", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("ECONNREFUSED"); });
    await expect(checker.main(["http://router.test"], quiet())).resolves.toBe(2);
  });

  it("says which command refreshes the list", async () => {
    const errors: string[] = [];
    vi.stubGlobal("fetch", async () => health(["2.1.399"]));
    await checker.main(["http://router.test"], { log: () => {}, error: (m: string) => errors.push(m) });
    expect(errors.join("\n")).toContain("client-conformance.real.test.ts");
  });

  it("reads the verified list newest first, so the rule has one end to compare to", () => {
    const versions = checker.verifiedVersions();
    expect(versions.length).toBeGreaterThan(0);
    expect(versions[0]).toBe("2.1.351");
  });

  it("reads the health URL from an environment file when none is passed", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-conformance-"));
    const file = join(dir, "deploy.env");
    writeFileSync(file, "DEPLOY_SSH=host\nDEPLOY_HEALTH_URL=http://router.example:3456/\n");
    vi.stubEnv("CC_ROUTER_DEPLOY_ENV", file);
    try {
      expect(checker.healthUrl([])).toBe("http://router.example:3456");
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
