import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The real-client suite costs a real `claude` run, so it is opt-in. The point of
// these cases is that "opt-in" has three states, not two, and the suite answered
// two of them the same way: an operator who set CC_ROUTER_REAL_CLIENT=1 and whose
// binary was unusable got `14 skipped` and exit 0 -- a green that measured
// nothing, on the file whose whole job is to say the evidence is current.
//
// The file is driven as a subprocess because the distinction lives at module
// load (the env is read once, at import), so importing it three ways in one
// process would only measure the first.

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(dirname(here));
const suite = join(here, "client-conformance.real.test.ts");

// Walk up the way Node resolves, not repo-relative: in a checkout without its own
// node_modules (a fresh worktree, a detached verification checkout) the joined
// path is a file that does not exist, and every case below failed with
// `expected 1 to be +0` for a reason unrelated to what it measures.
const vitest = ((): string => {
  let dir = repo;
  for (;;) {
    const candidate = join(dir, "node_modules", "vitest", "vitest.mjs");
    if (existsSync(candidate)) return candidate;
    const up = dirname(dir);
    if (up === dir) throw new Error("vitest is not installed: no node_modules/vitest/vitest.mjs above this checkout");
    dir = up;
  }
})();

/** Runs the suite in its own process with the environment it is given. */
function runSuite(env: Record<string, string>): { code: number; out: string } {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("ANTHROPIC_") && !k.startsWith("CLAUDE_") && k !== "CC_ROUTER_REAL_CLIENT"),
  );
  try {
    const out = execFileSync(process.execPath, [vitest, "run", suite], {
      cwd: repo, encoding: "utf8", stdio: "pipe", timeout: 300_000,
      env: { ...clean, ...env },
    });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

describe("the real-client suite is opt-in in three states", () => {
  it("skips quietly, and exits 0, when nothing asked for it", () => {
    const { code, out } = runSuite({});
    expect(code).toBe(0);
    expect(out).toMatch(/14 skipped/);
  }, 120_000);

  it("fails when the run was asked for but no usable binary exists", () => {
    // The exact shape the previous bug produced: requested, unusable, green.
    const { code, out } = runSuite({ CC_ROUTER_REAL_CLIENT: "1", CLAUDE_BIN: "/nonexistent/claude" });
    expect(code).not.toBe(0);
    expect(out).toMatch(/no usable claude binary/);
    // And it must not pretend the cases ran.
    expect(out).not.toMatch(/14 passed/);
    // This file matches the `unit` project (vitest.config.ts excludes only
    // *-http.test.ts), so vitest's default 5 s timeout would apply and each
    // case spawns a nested `node vitest.mjs`; a cold npm ci runner can exceed it.
  }, 120_000);

  it("runs the 14 cases when asked for and a real binary is given", () => {
    const real = process.env["CC_ROUTER_REAL_CLIENT_TEST_BIN"] ?? join(process.env["HOME"] ?? "", ".local", "bin", "claude");
    if (!existsSync(real)) return; // no client on this machine: the other two cases still hold
    const { code, out } = runSuite({ CC_ROUTER_REAL_CLIENT: "1", CLAUDE_BIN: real });
    expect(code).toBe(0);
    expect(out).toMatch(/14 passed/);
  }, 300_000);
});
