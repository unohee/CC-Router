import { describe, expect, it, vi, afterEach } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The checker is the command that decides whether a client upgrade broke the
// "never cut" guarantee, so its rule is asserted here rather than only run by hand.
// It is loaded through a URL because it is an .mjs script, not a module under src/.
const checker = await import(new URL("../../scripts/check-client-conformance.mjs", import.meta.url).href);

const quiet = () => ({ log: () => {}, error: () => {} });

afterEach(() => { vi.unstubAllGlobals(); });

/** A health answer as the router sends it: continuity.clients.versions. */
function health(versions: string[]): Response {
  return new Response(JSON.stringify({ continuity: { clients: { versions: versions.map(version => ({ version })) } } }), {
    status: 200, headers: { "content-type": "application/json" },
  });
}

describe("check-client-conformance", () => {
  it("passes when the router names no unverified version", async () => {
    vi.stubGlobal("fetch", async () => health([]));
    await expect(checker.main(["http://router.test"], quiet())).resolves.toBe(0);
  });

  it("passes for a served version this file has verified, whatever the router calls it", async () => {
    // The router's own `unverified` list is computed by the build it is running, so a
    // router deployed before a version was verified keeps calling it unverified. The
    // check reads the served versions and judges them against this file instead.
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
      continuity: { clients: { unverified: ["2.1.339"], versions: [{ version: "2.1.339" }] } },
    }), { status: 200 }));
    await expect(checker.main(["http://router.test"], quiet())).resolves.toBe(0);
  });

  it("fails when any served version is missing from this file", async () => {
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
    // Assert the ORDER, not a version literal: the list grows every time the
    // suite verifies a new client, and a literal here fails on that growth
    // rather than on a broken sort.
    const versions = checker.verifiedVersions();
    expect(versions.length).toBeGreaterThan(0);
    const file = JSON.parse(readFileSync(new URL("../continuity/verified-clients.json", import.meta.url), "utf8"));
    const newest = file.verified
      .map((v: { version: string }) => v.version)
      .sort((a: string, b: string) => b.localeCompare(a, undefined, { numeric: true }))[0];
    expect(versions[0]).toBe(newest);
    // Numeric-aware, not lexicographic: "2.1.9" must sort below "2.1.10".
    expect([...versions].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))).toEqual([...versions].reverse());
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
