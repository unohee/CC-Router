import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { ROUTER_BOOT_MS, ROUTER_PORTS } from "./helpers/router-process.js";

interface Claimer { child: ChildProcess; result: Promise<{ ports: number[]; error?: string }> }

const CLAIMER = `
import { routerPort } from './src/__tests__/helpers/router-process.ts';
import { createInterface } from 'node:readline';
const { low, high, count } = JSON.parse(process.env.CLAIM);
const lines = createInterface({ input: process.stdin });
console.log('ready');
await new Promise(go => lines.once('line', go));
const ports = [];
try { for (let i = 0; i < count; i++) ports.push(await routerPort({ low, high })); console.log(JSON.stringify({ ports })); }
catch (err) { console.log(JSON.stringify({ ports, error: err.message })); }
`;

async function claimer(low: number, high: number, count: number): Promise<Claimer> {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", CLAIMER], {
    env: { ...process.env, CLAIM: JSON.stringify({ low, high, count }) },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout! });
  const [first] = await once(lines, "line") as [string];
  if (first !== "ready") throw new Error(`claimer said ${first}`);
  const result = once(lines, "line").then(([line]) => JSON.parse(line as string) as { ports: number[]; error?: string });
  return { child, result };
}

const go = (c: Claimer) => c.child.stdin!.write("go\n");

async function release(c: Claimer): Promise<void> {
  const exited = c.child.exitCode === null && c.child.signalCode === null ? once(c.child, "exit") : Promise.resolve();
  c.child.stdin!.end();
  await exited;
}

const OUTSIDE_ROUTER_PORTS = { low: 15_000, high: ROUTER_PORTS.low };

function window(size: number): { low: number; high: number } {
  const { low: from, high: to } = OUTSIDE_ROUTER_PORTS;
  const low = from + Math.floor(Math.random() * (to - from - size));
  return { low, high: low + size };
}

it("never hands one port to two processes claiming at once", async () => {
  const { low, high } = window(64);
  const claimers = await Promise.all(Array.from({ length: 6 }, () => claimer(low, high, 8)));
  try {
    claimers.forEach(go);
    const results = await Promise.all(claimers.map(c => c.result));
    for (const r of results) expect(r).toEqual({ ports: expect.any(Array) });
    const ports = results.flatMap(r => r.ports);
    expect(ports).toHaveLength(48);
    expect(new Set(ports).size).toBe(48);
    for (const p of ports) expect(p >= low && p < high).toBe(true);
  } finally {
    await Promise.all(claimers.map(release));
  }
}, 2 * ROUTER_BOOT_MS);

it("keeps a port claimed until the claiming process dies", async () => {
  const { low, high } = window(64);
  const holder = await claimer(low, high, 1);
  let port: number;
  try {
    go(holder);
    const held = await holder.result;
    expect(held.error).toBeUndefined();
    port = held.ports[0];

    const rival = await claimer(port, port + 1, 1);
    go(rival);
    expect((await rival.result).error).toMatch(/^no usable port/);
    await release(rival);
  } finally {
    const exited = holder.child.exitCode === null && holder.child.signalCode === null ? once(holder.child, "exit") : Promise.resolve();
    holder.child.kill("SIGKILL");
    await exited;
  }

  const heir = await claimer(port, port + 1, 1);
  go(heir);
  expect(await heir.result).toEqual({ ports: [port] });
  await release(heir);
}, 2 * ROUTER_BOOT_MS);
