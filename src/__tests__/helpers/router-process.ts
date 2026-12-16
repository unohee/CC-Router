import type { ChildProcess } from "node:child_process";
import { createServer } from "node:net";

/**
 * Ports for routers spawned as child processes, drawn below the kernel's ephemeral range
 * (Linux 32768–60999, macOS and Windows 49152–65535).
 *
 * The old way, listen(0) → read the port → close → hand it to the child, races everything
 * else that takes ephemeral ports in the meantime: other workers' listen(0) and every
 * outgoing connection's local port, which also blocks a later bind on that address. Under
 * load that lost a few times per full run (EADDRINUSE from the child). Nothing allocates in
 * this range on its own, so only an explicit, still-bound user can collide, and the bind
 * check below catches that one. The start is random, not keyed to a worker id, because
 * separate test runs on the same host share the range.
 */
const ROUTER_PORT_LOW = 20_000;
const ROUTER_PORT_HIGH = 32_000;
const handedOut = new Set<number>();

function canBind(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

export async function routerPort(): Promise<number> {
  for (let i = 0; i < 500; i++) {
    const port = ROUTER_PORT_LOW + Math.floor(Math.random() * (ROUTER_PORT_HIGH - ROUTER_PORT_LOW));
    if (handedOut.has(port)) continue;
    if (await canBind(port)) {
      handedOut.add(port);
      return port;
    }
  }
  throw new Error(`no bindable port in ${ROUTER_PORT_LOW}–${ROUTER_PORT_HIGH}`);
}

/**
 * How long a spawned router may take to print "Listening:".
 *
 * Unloaded it boots in about 0.3 s. Everything above that is headroom for a
 * host busy with parallel test files: boots past 8 s were observed at load
 * average 69, and the eight files that spawn routers had drifted to 5, 8 and
 * 10 s budgets of their own. One number, shared, so they cannot drift again.
 */
export const ROUTER_BOOT_MS = 30_000;

/** Resolves once the router says it is listening; rejects with its output if it exits or the budget runs out. */
export function waitForListening(child: ChildProcess, logs: () => string, budgetMs = ROUTER_BOOT_MS): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setInterval(() => {
      if (logs().includes("Listening:")) { clearInterval(timer); clearTimeout(timeout); resolve(); }
      else if (child.exitCode !== null) { clearInterval(timer); clearTimeout(timeout); reject(new Error(logs())); }
    }, 25);
    const timeout = setTimeout(() => { clearInterval(timer); reject(new Error(logs() || "startup timeout")); }, budgetMs);
  });
}

/**
 * Polls until `check` holds. Use it instead of sleeping a fixed time before
 * asserting on something the router does asynchronously: a fixed sleep is a
 * guess that fails as soon as the host is slower than the guess.
 */
export async function waitFor(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise(r => setTimeout(r, 20));
  }
}
