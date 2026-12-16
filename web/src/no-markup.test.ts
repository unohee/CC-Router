import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(svelte|ts)$/.test(name) && !name.endsWith(".test.ts") ? [p] : [];
  });
}

describe("upstream text reaches the page as text only", () => {
  it("no source renders markup from data", () => {
    const offenders = files(SRC).flatMap(p => {
      const text = readFileSync(p, "utf8");
      return [/\{@html\b/, /\.innerHTML\s*=/, /\.outerHTML\s*=/, /insertAdjacentHTML\(/].filter(re => re.test(text)).map(re => `${p}: ${re}`);
    });
    expect(offenders).toEqual([]);
  });
});
