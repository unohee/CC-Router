import { expect, test } from "@playwright/test";
import { expectGates, openState } from "./gates";

const stations = "#poolmap [data-station]";

test("one station per seat, in the Accounts table's order", async ({ page }) => {
  await openState(page, "problem");
  const seats = await page.locator("#accounts [data-account]").evaluateAll(els =>
    [...new Set(els.map(e => e.getAttribute("data-account") ?? ""))].filter(id => id.startsWith("seat-")));
  const drawn = await page.locator(stations).evaluateAll(els => els.map(e => e.getAttribute("data-station")));
  expect(drawn).toEqual(seats);
});

test("a seat with no reading is hatched and says so, never 0%", async ({ page }) => {
  await openState(page, "no-reading");
  await expect(page.locator(`${stations} .pm-disc-none`)).toHaveCount(await page.locator(stations).count());
  await expect(page.locator(`${stations} .pm-wedge`)).toHaveCount(0);
  await expect(page.locator("#poolmap")).toContainText("no reading");
  await expect(page.locator("#poolmap")).not.toContainText(/\b0%/);
});

test("the printed 7-day percentage equals the table's", async ({ page }) => {
  await openState(page, "healthy");
  for (const id of ["seat-1", "seat-2", "seat-3"]) {
    const table = await page.locator(`#accounts [data-account="${id}"] [data-window="7-day"] strong`).first().textContent();
    await expect(page.locator(`#poolmap [data-station="${id}"]`)).toContainText(`7d ${table?.trim()}`);
  }
});

test("a cooling seat is ringed in the problem tone and its state is written beside it", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "the phone row carries the glyph only; the state is in the seat card below");
  await openState(page, "problem");
  const seat1 = page.locator('#poolmap [data-station="seat-1"]');
  await expect(seat1.locator('.pm-ring[data-ring="problem"]')).toHaveCount(1);
  await expect(seat1).toContainText(/cooling/);
});

test("focusing a station dims the other seats in the Accounts table", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "stations are not focusable in the phone row");
  await openState(page, "healthy");
  await page.locator('#poolmap [data-station="seat-2"]').focus();
  await expect(page.locator("#accounts")).toHaveAttribute("data-dim-rows", "true");
  await expect(page.locator('#accounts [data-account="seat-2"]').first()).toHaveAttribute("data-focused", "true");
  await expect(page.locator('#poolmap [data-station="seat-1"]')).toHaveAttribute("data-dim", "true");
  await page.locator('#poolmap [data-station="seat-2"]').blur();
  await expect(page.locator("#accounts")).not.toHaveAttribute("data-dim-rows", "true");
});

test("the pool map sits beside the accounts on desktop and above them on phone", async ({ page }, info) => {
  await openState(page, "healthy");
  const map = await page.locator("#poolmap").boundingBox();
  const acc = await page.locator("#acc-h").boundingBox();
  expect(map && acc).toBeTruthy();
  if (info.project.name === "desktop") expect(Math.abs(map!.y - (acc!.y - 20))).toBeLessThan(40);
  else expect(map!.y + map!.height).toBeLessThanOrEqual(acc!.y);
});

test("no running animation under reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openState(page, "healthy");
  const running = await page.evaluate(() => document.getAnimations().filter(a => (a.effect as KeyframeEffect | null)?.target?.closest?.("#poolmap")).length);
  expect(running).toBe(0);
  await expect(page.locator("#poolmap .pm-pulse")).toHaveCount(0);
});

for (const state of ["healthy", "problem", "no-reading"] as const) {
  for (const mode of ["light", "dark", "forced"] as const) {
    test(`${state} · ${mode}: the pool map passes the gates`, async ({ page }) => {
      if (mode === "forced") await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
      else await page.emulateMedia({ colorScheme: mode });
      const watch = await openState(page, state);
      await expect(page.locator("#poolmap")).toBeVisible();
      await expectGates(page, watch);
    });
  }
}

for (const state of ["healthy", "problem", "no-reading"] as const) {
  test(`${state}: every label stays inside the map`, async ({ page }, info) => {
    test.skip(info.project.name === "phone", "the phone row has no in-map labels");
    await openState(page, state);
    const spill = await page.evaluate(() => {
      const svg = document.querySelector<SVGSVGElement>("#poolmap svg[role='group']");
      if (!svg) return ["no map"];
      const width = svg.viewBox.baseVal.width;
      return [...svg.querySelectorAll<SVGTextElement>("text")]
        .filter(t => { const b = t.getBBox(); return b.x + b.width > width; })
        .map(t => t.textContent ?? "");
    });
    expect(spill).toEqual([]);
  });
}

test("the longest state, extra usage held, stays inside the map", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "the phone row has no in-map labels");
  await page.route("**/cc-router/health", async route => {
    const res = await route.fetch();
    const doc = await res.json();
    await route.fulfill({ response: res, json: { ...doc, allowOverageCredits: false } });
  });
  await openState(page, "problem");
  await expect(page.locator("#poolmap")).toContainText("plan quota spent — extra usage held");
  const spill = await page.evaluate(() => {
    const svg = document.querySelector<SVGSVGElement>("#poolmap svg[role='group']")!;
    const width = svg.viewBox.baseVal.width;
    return [...svg.querySelectorAll<SVGTextElement>("text")].filter(t => t.getBBox().x + t.getBBox().width > width).map(t => t.textContent);
  });
  expect(spill).toEqual([]);
});
