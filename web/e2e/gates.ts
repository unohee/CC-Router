import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import type { FixtureState } from "../fixtures/health";
import { BASE_URL } from "./env";

export const APP_PATH = "/cc-router/dashboard";

export type HistoryVariant = "ok" | "many" | "fresh" | "empty" | "fail" | "bad";

export interface Watch {
  consoleErrors: string[];
  cspViolations: () => Promise<string[]>;
}

/** Load the app against one fixture state, recording console errors and CSP violations from the first byte. */
export async function openState(page: Page, state: FixtureState, history: HistoryVariant = "ok"): Promise<Watch> {
  const consoleErrors: string[] = [];
  page.on("console", m => {
    if (m.type() !== "error") return;
    // These fixtures answer with an error status on purpose; the browser logs those fetches.
    if (state === "unreachable" && /502/.test(m.text())) return;
    if (history === "fail" && /503/.test(m.text())) return;
    consoleErrors.push(m.text());
  });
  page.on("pageerror", e => consoleErrors.push(String(e)));
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener("securitypolicyviolation", e => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await page.context().addCookies([
    { name: "cc-fixture", value: state, url: BASE_URL },
    { name: "cc-history", value: history, url: BASE_URL },
  ]);
  await page.goto(APP_PATH);
  if (state === "unreachable") await expect(page.locator("#banner")).toBeVisible();
  else await expect(page.locator("#strip")).toBeVisible();
  await expect(page.locator("#main")).toHaveAttribute("aria-busy", "false");
  if (history === "fail" || history === "bad") await expect(page.locator("#usestate")).toBeVisible();
  else await expect(page.locator("#acttot")).toBeVisible();
  return {
    consoleErrors,
    cspViolations: () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp),
  };
}

/** The gates every state, viewport and scheme must pass. */
export async function expectGates(page: Page, watch: Watch): Promise<void> {
  expect(await watch.cspViolations(), "CSP violations").toEqual([]);
  expect(watch.consoleErrors, "console errors").toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "horizontal overflow (px)").toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const found = axe.violations.map(v => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map(n => n.target.join(" ")).join(", ")}`);
  expect(found, "axe violations").toEqual([]);
}

/** WCAG relative-luminance contrast of two computed `rgb(...)` colours. */
export function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = (c.match(/[\d.]+/g) ?? ["0", "0", "0"]).slice(0, 3).map(Number).map(v => v / 255)
      .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
