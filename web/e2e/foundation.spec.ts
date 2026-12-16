import { expect, test } from "@playwright/test";
import { FIXTURE_STATES } from "../fixtures/health";
import { APP_PATH, expectGates, openState } from "./gates";

const SCHEMES = [
  { name: "light", media: { colorScheme: "light" as const } },
  { name: "dark", media: { colorScheme: "dark" as const } },
  { name: "forced-colors", media: { forcedColors: "active" as const } },
];

for (const state of FIXTURE_STATES) {
  for (const scheme of SCHEMES) {
    test(`${state} · ${scheme.name}: no CSP violation, console error, axe violation or overflow`, async ({ page }) => {
      await page.emulateMedia(scheme.media);
      const watch = await openState(page, state);
      await expectGates(page, watch);
    });
  }
}

test("the verdict strip is the first thing after the header, with the accounts straight after it", async ({ page }) => {
  await openState(page, "problem");
  const order = await page.evaluate(() => {
    const at = (sel: string) => document.querySelector(sel)?.getBoundingClientRect().top ?? -1;
    return [at("header"), at("#strip"), at("#acc-h"), at("#since")];
  });
  expect(order.every(y => y >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

test("problem: says Problem with the reasons worst first, and marks the cooling seat", async ({ page }) => {
  await openState(page, "problem");
  const strip = page.locator("#strip");
  await expect(strip).toHaveAttribute("data-level", "problem");
  await expect(strip.getByRole("status")).toHaveText("Problem");
  await expect(strip).toContainText(/seat-1 cooling \d+h\d+m · seat-2 5h 97% · 429 ×3 in 5m/);
  await expect(page.locator('[data-account="seat-1"]').first()).toContainText(/cooling \d+h \d+m/);
  await expect(page.locator('[data-account="seat-4"]').first()).toContainText("disabled");
});

test("healthy: one quiet sentence and no reasons", async ({ page }) => {
  await openState(page, "healthy");
  const strip = page.locator("#strip");
  await expect(strip).toHaveAttribute("data-level", "ok");
  await expect(strip).toHaveText(/All 3 accounts healthy\s*$/);
});

test("watch: names the hot window", async ({ page }) => {
  await openState(page, "watch");
  await expect(page.locator("#strip")).toHaveAttribute("data-level", "watch");
  await expect(page.locator("#strip")).toContainText("seat-1 5h 84%");
});

test("no reading: every window says so, as an image of no reading, never as a 0% meter", async ({ page }) => {
  await openState(page, "no-reading");
  await expect(page.locator('#accounts [role="meter"]')).toHaveCount(0);
  const unread = page.locator('[role="img"][aria-label*="window"]');
  await expect(unread).toHaveCount(4);
  for (const label of await unread.evaluateAll(els => els.map(e => e.getAttribute("aria-label") ?? ""))) {
    expect(label).toMatch(/: not measured yet$/);
  }
  await expect(page.locator("#accounts")).not.toContainText(/\b0%/);
});

test("unreachable: a banner says so and no verdict is shown as if it were current", async ({ page }) => {
  await openState(page, "unreachable");
  await expect(page.locator("#banner")).toContainText("Can't reach the router (the router answered HTTP 502).");
  await expect(page.locator("#strip")).toHaveCount(0);
  await expect(page.locator("#accounts")).toHaveCount(0);
});

test("a router lost after a good poll: the banner replaces the verdict and says how old the data on screen is", async ({ page }) => {
  const watch = await openState(page, "healthy");
  await page.route("**/cc-router/health", route => route.fulfill({ status: 502, body: "bad gateway" }));
  await expect(page.locator("#banner")).toContainText("Can't reach the router (the router answered HTTP 502).", { timeout: 10_000 });
  await expect(page.locator("#banner")).toContainText(/Showing data from \d+s ago\./);
  await expect(page.locator("#banner [role=alert]")).toHaveText("Can't reach the router (the router answered HTTP 502).");
  await expect(page.locator("#strip")).toHaveCount(0);
  await expect(page.locator("#main")).toHaveAttribute("data-stale", "true");
  await expect(page.locator('[data-account="seat-1"]').first()).toBeVisible();
  watch.consoleErrors.splice(0);
  await expectGates(page, { ...watch, consoleErrors: [] });
});

test("a reading meter carries its value", async ({ page }) => {
  await openState(page, "healthy");
  const meter = page.locator('[role="meter"][aria-label="seat-1 5-hour window"]');
  await expect(meter).toHaveAttribute("aria-valuenow", "18");
  await expect(meter).toHaveAttribute("aria-valuetext", /^18% used, resets in 2h 1\dm$/);
});

test("a missing reading explains itself, from the keyboard and by touch", async ({ page }, info) => {
  await openState(page, "no-reading");
  const note = page.getByRole("button", { name: "not measured yet" }).first();
  if (info.project.name === "phone") await note.tap();
  else { await note.focus(); await page.keyboard.press("Enter"); }
  await expect(note).toHaveAttribute("aria-expanded", "true");
  const panel = page.locator('[data-slot="popover-content"]');
  await expect(panel).toContainText("has not served a request since the router started");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("the page is served under a CSP without 'unsafe-inline' and loads nothing from another origin", async ({ page }) => {
  const origins = new Set<string>();
  page.on("request", r => origins.add(new URL(r.url()).origin));
  const res = await page.goto(APP_PATH);
  const csp = res?.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain("unsafe-inline");
  await expect(page.locator("#strip")).toBeVisible();
  expect([...origins]).toEqual([new URL(page.url()).origin]);
});

test("ages on screen run on this machine's clock even when the router's clock is ahead", async ({ page }) => {
  await page.route("**/cc-router/health", async route => {
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), date: new Date(Date.now() + 90_000).toUTCString() } });
  });
  await openState(page, "healthy");
  await page.waitForTimeout(1500);
  await expect(page.locator("#updated")).toHaveText(/^updated [0-9]s ago$/);
});
