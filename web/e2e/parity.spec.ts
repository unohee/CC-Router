import { expect, test, type Page } from "@playwright/test";
import { HOSTILE_DETAILS } from "../fixtures/health";
import { expectGates, openState } from "./gates";

const SECTIONS = [
  "Accounts", "Activity", "Daily tokens", "Models", "Details", "Incidents", "Last hour", "Recent activity",
  "Diagnostics", "Failover", "Continuity", "Supply", "Outcomes",
];
const OPEN_KEY = "cc-router.diagnostics.open";

const headings = (page: Page) => page.locator("h2, h3").allTextContents().then(t => t.map(s => s.trim()));
const openDiagnostics = (page: Page) => page.addInitScript(key => localStorage.setItem(key, "1"), OPEN_KEY);
const rows = (page: Page) => page.locator("#logbody > [data-key]");

test("every section of the legacy page is on /cc-router/dashboard, under the same name", async ({ page, request }) => {
  const legacy = await (await request.get("/cc-router/dashboard/legacy")).text();
  const legacyNames = [...legacy.matchAll(/<h2 id="[^"]+">([^<]+)<\/h2>/g)].map(m => m[1]);
  expect(legacyNames.filter(n => n !== "Token usage").sort()).toEqual([...SECTIONS].sort());

  await openDiagnostics(page);
  await openState(page, "healthy");
  const names = await headings(page);
  for (const s of [...SECTIONS, "Token usage"]) expect(names, s).toContain(s);
  for (const id of ["#perf", "#logs", "#ops", "#focard", "#ctcard", "#supcard", "#outcard", "#inccard"]) await expect(page.locator(id)).toBeVisible();
});

test("keeps the legacy order: the strip first, accounts next, history, the last hour and activity, diagnostics last", async ({ page }) => {
  await openState(page, "healthy");
  const order = await page.evaluate(() => ["#strip", "#accounts", "#usage", "#perf", "#logs", "#ops"].map(sel => {
    const el = document.querySelector(sel);
    return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : -1;
  }));
  expect(order.every(y => y >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

for (const state of ["healthy", "problem"] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`${state} · ${scheme} with diagnostics open: no CSP violation, console error, axe violation or overflow`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await openDiagnostics(page);
      const watch = await openState(page, state);
      await expect(page.locator("#outcard")).toBeVisible();
      await expectGates(page, watch);
    });
  }
}

test("forced colors with diagnostics open and a row expanded: the gates hold", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openDiagnostics(page);
  const watch = await openState(page, "problem");
  const key = await rows(page).nth(5).getAttribute("data-key");
  const opener = page.locator(`[data-key="${key}"] button`);
  await opener.click();
  await expect(opener).toHaveAttribute("aria-expanded", "true");
  await expectGates(page, watch);
  await expect(opener).toHaveAttribute("aria-expanded", "true");
});

test("last hour: pool figures, and 'no reading' rather than zero before anything was measured", async ({ page }) => {
  await openState(page, "healthy");
  await expect(page.locator("#kpis")).toContainText("2.5%");
  await expect(page.locator("#kpis")).toContainText("31.0 s");
  await expect(page.locator("#perfbody")).toContainText("claude-opus-5-5");

  await openState(page, "no-reading");
  const kpis = page.locator("#kpis > div");
  await expect(kpis).toHaveCount(5);
  for (const i of [1, 2, 3, 4]) {
    await expect(kpis.nth(i)).toContainText("no reading");
    await expect(kpis.nth(i)).not.toContainText(/\b0(\.0)?\s?(%|s|ms|tok)/);
  }
  await expect(page.locator("#perfbody")).toHaveText("No requests in the last hour.");
  await expect(page.locator("#perfsum")).toContainText("only 40s observed");
});

test("recent activity filters by account, model, errors and slow responses", async ({ page }) => {
  await openState(page, "healthy");
  await expect(rows(page)).toHaveCount(20);
  await page.locator("#faccount").selectOption("seat-2");
  await expect(page.locator("#logsum")).toHaveText(/^\d+ of 34 match · newest first$/);
  for (const t of await rows(page).allTextContents()) expect(t).toContain("seat-2");
  await page.locator("#faccount").selectOption("");
  await page.locator("#ferr").check();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator("#logbody")).not.toContainText("client left");
  await page.locator("#ferr").uncheck();
  await page.locator("#fslow").check();
  await expect(rows(page)).toHaveCount(6);
  await page.locator("#fmodel").selectOption("claude-sonnet-5-5");
  await page.locator("#fslow").uncheck();
  await page.locator("#ferr").check();
  await expect(page.locator("#logbody")).toHaveText("No events match these filters.");
});

test("shows the newest 20 events and the rest on request", async ({ page }) => {
  await openState(page, "healthy");
  await expect(page.locator("#more")).toHaveText("Show all 34");
  await page.locator("#more").click();
  await expect(rows(page)).toHaveCount(34);
  await expect(page.locator("#more")).toHaveText("Show fewer");
  await page.locator("#more").click();
  await expect(rows(page)).toHaveCount(20);
});

test("a row opens for its full details, and a poll keeps it open and keeps the focus where it was (audit F-02, F-03)", async ({ page }) => {
  await openState(page, "healthy");
  const row = rows(page).nth(1);
  const key = await row.getAttribute("data-key");
  const opener = page.locator(`[data-key="${key}"] button`);
  await expect(opener).toHaveAttribute("aria-expanded", "false");
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(opener).toHaveAttribute("aria-expanded", "true");
  const panel = page.locator(`#${await opener.getAttribute("aria-controls")}`);
  await expect(panel).toContainText("session-2-0000-0000");
  await expect(panel).toContainText("Slower than the last hour's p95");

  for (let i = 0; i < 2; i++) await page.waitForResponse(r => r.url().endsWith("/cc-router/health") && r.ok());
  await expect(opener).toBeFocused();
  await expect(opener).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Space");
  await expect(opener).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toHaveCount(0);
});

test("puts upstream text in the page as text, never as markup", async ({ page }) => {
  await openState(page, "healthy");
  const opener = rows(page).nth(18).getByRole("button");
  await opener.click();
  await expect(page.locator(`#${await opener.getAttribute("aria-controls")}`)).toContainText(HOSTILE_DETAILS);
  await expect(page.locator("#logs img")).toHaveCount(0);
  expect(await page.title()).not.toBe("pwned");
});

test("diagnostics start folded with the summary in view, and remember the viewer's fold", async ({ page }) => {
  await openState(page, "problem");
  await expect(page.locator("#focard")).toBeHidden();
  await expect(page.locator("#opssum .att")).toHaveText([
    "▲ 3 client-visible failures in the last day", "▲ 1 unverified Claude Code version", "▲ 3.0 h stranded at the cap this week",
  ]);
  await page.locator("#opsdet > summary").click();
  await expect(page.locator("#focard")).toBeVisible();
  await expect(page.locator("#supbody li").first()).toContainText(/▲ runs out 7d in \d+h/);
  await expect(page.locator("#outbody .att")).toHaveText("▲ 2.5 h");
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), OPEN_KEY)).toBe("1");
  await page.reload();
  await expect(page.locator("#focard")).toBeVisible();
  await page.locator("#opsdet > summary").click();
  await expect(page.locator("#focard")).toBeHidden();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), OPEN_KEY)).toBe("0");
});

test("a router that sends no diagnostics has no Diagnostics section, and an empty activity list says so plainly", async ({ page }) => {
  await openState(page, "no-reading");
  await expect(page.locator("#ops")).toHaveCount(0);
  await expect(page.locator("#logsum")).toHaveText("nothing yet");
  await expect(page.locator("#more")).toHaveCount(0);
});

test("a malformed diagnostics block hides only its own card", async ({ page }) => {
  await page.route("**/cc-router/health", async route => {
    const body = await (await route.fetch()).json();
    body.failover = { enabled: "yes" };
    await route.fulfill({ json: body });
  });
  await openDiagnostics(page);
  await openState(page, "healthy");
  await expect(page.locator("#ctcard")).toBeVisible();
  await expect(page.locator("#focard")).toHaveCount(0);
  await expect(page.locator("#opssum")).not.toContainText("failover");
});

test("the new controls are big enough to hit: 32 px with a mouse, 44 px on touch (audit F-06)", async ({ page }, info) => {
  await openState(page, "healthy");
  const touch = info.project.name === "phone";
  for (const sel of ["#faccount", "#fmodel", "#more", "#logbody [data-key] button >> nth=0"]) {
    const box = await page.locator(sel).boundingBox();
    expect(box?.height ?? 0, sel).toBeGreaterThanOrEqual(touch ? 44 : 32);
  }
  for (const sel of ["label:has(#ferr)", "label:has(#fslow)", "#opsdet > summary"]) {
    const box = await page.locator(sel).boundingBox();
    expect(box?.height ?? 0, sel).toBeGreaterThanOrEqual(touch ? 44 : 24);
  }
});

test("a link to #ops opens the diagnostics without a remembered fold", async ({ page }) => {
  await openState(page, "healthy");
  await expect(page.locator("#focard")).toBeHidden();
  await page.goto("/cc-router/dashboard#ops");
  await expect(page.locator("#focard")).toBeVisible();
  await page.evaluate(() => { window.location.hash = ""; });
  await page.reload();
  await expect(page.locator("#focard")).toBeHidden();
  await page.evaluate(() => { window.location.hash = "ops"; });
  await expect(page.locator("#focard")).toBeVisible();
});

test("an open row stays open and focused while newer events arrive and push it past the newest 20 (audit F-02)", async ({ page }) => {
  let polls = 0;
  await page.route("**/cc-router/health", async route => {
    const body = await (await route.fetch()).json();
    const newest = body.recentLogs[0].ts;
    for (let i = 0; i < polls; i++) {
      body.recentLogs.unshift({ ts: newest + (i + 1) * 1000, accountId: "seat-9", model: "claude-opus-5-5", type: "route", statusCode: 200, totalMs: 4000 });
    }
    polls++;
    await route.fulfill({ json: body });
  });
  await openState(page, "healthy");
  const key = await rows(page).nth(19).getAttribute("data-key");
  const opener = page.locator(`[data-key="${key}"] button`);
  await opener.focus();
  await page.keyboard.press("Enter");
  const seen = polls;
  await expect.poll(() => polls, { timeout: 15_000 }).toBeGreaterThan(seen + 2);
  await expect(rows(page).first()).toContainText("seat-9");
  await expect(opener).toBeFocused();
  await expect(opener).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(`#${await opener.getAttribute("aria-controls")}`)).toBeVisible();
  expect(await rows(page).count()).toBeGreaterThan(20);
});

test("clears the slow filter when the router stops reporting a p95, instead of hiding every event behind it", async ({ page }) => {
  let noPerf = false;
  await page.route("**/cc-router/health", async route => {
    const body = await (await route.fetch()).json();
    if (noPerf) body.performance = null;
    await route.fulfill({ json: body });
  });
  await openState(page, "healthy");
  await page.locator("#fslow").check();
  await expect(rows(page)).toHaveCount(6);
  noPerf = true;
  await expect(page.locator("#fslow")).toBeDisabled();
  await expect(page.locator("#fslow")).not.toBeChecked();
  await expect(rows(page)).toHaveCount(20);
  await expect(page.locator("#perfsum")).toHaveText("this router does not report it");
});

test("folds and unfolds without storage, and starts folded (a page whose storage is blocked)", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } });
  });
  const watch = await openState(page, "healthy");
  await expect(page.locator("#focard")).toBeHidden();
  await page.locator("#opsdet > summary").click();
  await expect(page.locator("#focard")).toBeVisible();
  await page.locator("#opsdet > summary").click();
  await expect(page.locator("#focard")).toBeHidden();
  expect(watch.consoleErrors).toEqual([]);
});
