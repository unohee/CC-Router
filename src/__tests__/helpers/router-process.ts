import type { ChildProcess } from "node:child_process";
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { connect, createServer, type Socket } from "node:net";

/**
 * Ports for routers spawned as child processes, handed out once per host while the
 * claiming process lives.
 *
 * The range sits below the kernel's ephemeral range (Linux 32768–60999, macOS and
 * Windows 49152–65535), so no listen(0) or outgoing connection takes a port between
 * the pick and the child's bind, and below Kubernetes' NodePort range (30000–32767).
 * A NAT rule can send loopback connections for a port elsewhere while nothing local
 * listens on it, so a bind there succeeds and the test's requests reach another
 * server: on a k3s host, 30081–30084 answered with a SOCKS5 refusal (05 FF). Any
 * redirect, in this range or not, fails the self-connect check.
 *
 * Test workers are separate processes, and other test runs share the host. A claim is a
 * UDP socket bound to the same number: the bind is atomic across processes, it does not
 * occupy the TCP port the router needs, and the kernel drops it when the claimer exits.
 */
export const ROUTER_PORTS = { low: 20_000, high: 30_000 } as const;
const SELF_CONNECT_MS = 3_000;
const claims: UdpSocket[] = [];

function claim(port: number): Promise<UdpSocket | null> {
  return new Promise(resolve => {
    const socket = createSocket("udp4");
    socket.once("error", () => { socket.close(); resolve(null); });
    socket.bind({ port, address: "127.0.0.1", exclusive: true }, () => { socket.unref(); resolve(socket); });
  });
}

function reachesItself(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer();
    let client: Socket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client?.destroy();
      server.close(() => resolve(ok));
    };
    server.on("connection", accepted => {
      if (accepted.remotePort === client?.localPort) settle(true);
      else accepted.destroy();
    });
    server.once("error", () => { settled = true; resolve(false); });
    server.listen(port, "127.0.0.1", () => {
      client = connect({ host: "127.0.0.1", port });
      client.once("error", () => settle(false));
      timer = setTimeout(() => settle(false), SELF_CONNECT_MS);
    });
  });
}

export async function routerPort(range: { low: number; high: number } = ROUTER_PORTS): Promise<number> {
  const size = range.high - range.low;
  const start = Math.floor(Math.random() * size);
  for (let i = 0; i < size; i++) {
    const port = range.low + (start + i) % size;
    const held = await claim(port);
    if (!held) continue;
    if (await reachesItself(port)) {
      claims.push(held);
      return port;
    }
    held.close();
  }
  throw new Error(`no usable port in ${range.low}–${range.high - 1}`);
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

/**
 * Ask a router child process to stop, on the signal this platform delivers.
 *
 * On Windows `SIGTERM` to another process is a plain terminate: the router's
 * drain handler never runs, so a test that expects a stream to finish (or a
 * `router.json` to be removed) sees a process that vanished instead. SIGBREAK
 * is the signal Node raises on Windows that a process can be sent, and
 * `stopDaemon` sends it there for the same reason.
 */
export function stopSignal(platform: NodeJS.Platform = process.platform): NodeJS.Signals {
  return platform === "win32" ? "SIGBREAK" : "SIGTERM";
}

export function signalStop(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  child.kill(stopSignal(platform));
}

/**
 * Ask a router child to drain and exit, the way `cc-router stop` does it: over HTTP,
 * which is the only path Windows has. Falls back to the signal when the port does not
 * answer, so a router wedged before it started serving is still stopped.
 *
 * Returns once the stop was asked for (202), not once the process has exited; the
 * caller waits for `exit` itself, as it does after a signal.
 */
export async function requestStop(child: ChildProcess, base: string, secret = ""): Promise<void> {
  if (child.exitCode !== null) return;
  let refused: string | null = null;
  try {
    const res = await fetch(`${base}/cc-router/stop`, {
      method: "POST",
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
      signal: AbortSignal.timeout(2_000),
    });
    if (res.ok) return;
    refused = `HTTP ${res.status}`;
  } catch { /* the port is gone: fall through to the signal */ }
  // A refused stop is silent on Windows: the signal fallback ends the process without
  // draining, so the test goes on to fail on what the stop should have saved. Say which
  // one happened, so the cause is in the output rather than in the next assertion.
  if (refused) process.stderr.write(`requestStop: ${base}/cc-router/stop answered ${refused}\n`);
  signalStop(child);
}

/** `requestStop` for a synchronous callback; the request is sent, not awaited. */
export function requestStopNow(child: ChildProcess, base: string, secret = ""): void {
  void requestStop(child, base, secret);
}

/** Ask a supervised router to hand over; SIGHUP reaches a process only on POSIX. */
export function requestReloadNow(child: ChildProcess, base: string, secret = ""): void {
  void (async () => {
    if (child.exitCode !== null) return;
    try {
      const res = await fetch(`${base}/cc-router/reload`, {
        method: "POST",
        headers: secret ? { authorization: `Bearer ${secret}` } : {},
        signal: AbortSignal.timeout(2_000),
      });
      if (res.ok) return;
      process.stderr.write(`requestReloadNow: ${base}/cc-router/reload answered HTTP ${res.status}\n`);
    } catch (e) {
      process.stderr.write(`requestReloadNow: ${base}/cc-router/reload failed: ${(e as Error).message}\n`);
    }
    if (process.platform !== "win32") process.kill(child.pid!, "SIGHUP");
  })();
}

/** POST to the supervisor's control port (`reload` or `stop`); sent, not awaited. */
export function requestControl(controlBase: string | undefined, action: "reload" | "stop"): void {
  if (!controlBase) throw new Error("this router has no control port: start it supervised");
  void fetch(`${controlBase}/${action}`, { method: "POST", signal: AbortSignal.timeout(2_000) }).catch(() => {});
}
