// Exits nonzero while any Claude Code version the live router served is newer than
// the newest one in src/continuity/verified-clients.json.
//
//   node scripts/check-client-conformance.mjs               the live router, from $DEPLOY_HEALTH_URL
//   node scripts/check-client-conformance.mjs --offline     the file alone, no network
//   node scripts/check-client-conformance.mjs <health-url>  one URL
//
// Reads the base URL from $CC_ROUTER_DEPLOY_ENV (default ~/.cc-router/deploy.env,
// key DEPLOY_HEALTH_URL), as the other scripts do.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const VERIFIED = join(repo, "src", "continuity", "verified-clients.json");

/** The versions the conformance suite has passed, newest first. */
function verifiedVersions(path = VERIFIED) {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const list = Array.isArray(raw?.verified) ? raw.verified : [];
  return list
    .map(v => (typeof v === "string" ? v : v?.version))
    .filter(v => typeof v === "string")
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

/** Whether dotted `a` is newer than `b`, compared numerically. */
function newerThan(a, b) {
  return a.localeCompare(b, undefined, { numeric: true }) > 0;
}

/** The live router's base URL: an argument, or $DEPLOY_HEALTH_URL from the deploy env file. */
function healthUrl(argv) {
  const explicit = argv.find(a => /^https?:\/\//.test(a));
  if (explicit) return explicit.replace(/\/+$/, "");
  const envFile = process.env.CC_ROUTER_DEPLOY_ENV ?? join(process.env.HOME ?? "", ".cc-router", "deploy.env");
  try {
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const m = /^\s*DEPLOY_HEALTH_URL\s*=\s*(.+?)\s*$/.exec(line);
      if (m) return m[1].replace(/^["']|["']$/g, "").replace(/\/+$/, "");
    }
  } catch { /* no env file: fall through to the failure below */ }
  return null;
}

async function main(argv, { log = console.log, error = console.error } = {}) {
  const verified = verifiedVersions();
  if (verified.length === 0) {
    error("check-client-conformance: src/continuity/verified-clients.json lists no version");
    return 1;
  }
  if (argv.includes("--offline")) {
    log(`verified: ${verified.join(", ")}`);
    return 0;
  }
  const base = healthUrl(argv);
  if (!base) {
    error("check-client-conformance: no health URL (pass one, or set DEPLOY_HEALTH_URL in ~/.cc-router/deploy.env)");
    return 1;
  }
  let health;
  try {
    const res = await fetch(`${base}/cc-router/health`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    health = await res.json();
  } catch (err) {
    error(`check-client-conformance: ${base}/cc-router/health did not answer: ${err.message}`);
    return 2;
  }
  const served = health?.continuity?.clients?.unverified;
  const listed = Array.isArray(served) ? served.filter(v => typeof v === "string") : [];
  // The router computes its list from the build it is running, so it keeps naming
  // versions verified after that build shipped, and versions older than the newest
  // verified one. Neither can be cleared by a verification run, so only a version
  // newer than the newest verified one fails this check.
  const newest = verified[0];
  const unverified = listed.filter(v => newerThan(v, newest));
  if (unverified.length === 0) {
    log(`every client version served in the last day is verified up to ${newest}`);
    return 0;
  }
  error(`check-client-conformance: unverified Claude Code version(s) served: ${unverified.join(", ")}`);
  error("  run: CC_ROUTER_REAL_CLIENT=1 CLAUDE_BIN=$(command -v claude) npx vitest run src/__tests__/client-conformance.real.test.ts");
  return 1;
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  main(process.argv.slice(2)).then(code => process.exit(code)).catch(err => {
    console.error(`check-client-conformance: ${err.message}`);
    process.exit(2);
  });
}

export { main, verifiedVersions, healthUrl };
