import { expect, test } from "@playwright/test";
import { contrast, expectGates, openState, type HistoryVariant } from "./gates";

const VARIANTS: HistoryVariant[] = ["ok", "many", "fresh", "empty", "fail", "bad"];

for (const history of VARIANTS) {
  for (const scheme of ["light", "dark"] as const) {
    test(`history ${history} · ${scheme}: no CSP violation, console error, axe violation or overflow`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const watch = await openState(page, "healthy", history);
      await expectGates(page, watch);
    });
  }
}

test("history ok · forced-colors: the gates hold", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  const watch = await openState(page, "healthy", "ok");
  await expectGates(page, watch);
});

test("asks for the history and the series in the viewer's own time zone, as requests separate from health", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", r => { const u = new URL(r.url()); if (u.pathname.startsWith("/cc-router/usage")) asked.push(u.pathname + u.search); });
  await openState(page, "healthy");
  expect(asked).toContain("/cc-router/usage-history?tz=Asia%2FSeoul");
  expect(asked).toContain("/cc-router/usage-series?range=24h&tz=Asia%2FSeoul");
});

test("the chart reads one hour at a time from the keyboard, as a slider whose value is the hour's breakdown", async ({ page }) => {
  await openState(page, "healthy", "fresh");
  const chart = page.getByRole("slider");
  await chart.focus();
  await page.keyboard.press("End");
  await expect(page.locator("#actinfo")).toContainText("so far this hour");
  await expect(chart).toHaveAttribute("aria-valuetext", /so far this hour: claude-opus-5-5 /);
  await page.keyboard.press("Home");
  await expect(page.locator("#actinfo")).toContainText("no data: recording had not started");
  await expect(chart).toHaveAttribute("aria-valuenow", "0");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await expect(chart).toHaveAttribute("aria-valuenow", "5");
  await expect(page.locator("#actinfo")).toContainText(/ — \d[\d.,K]* requests: claude-opus-5-5 /);
});

test("switches the measure without a new request, and the range with one", async ({ page }) => {
  await openState(page, "healthy");
  const series: string[] = [];
  page.on("request", r => { if (r.url().includes("/cc-router/usage-series")) series.push(r.url()); });
  await page.locator("#measure-output").click();
  await expect(page.locator("#measure-output")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#actlegend")).toContainText(/\d(\.\d)?[KM] · \d+%/);
  expect(series).toHaveLength(0);
  await page.locator("#range-7d").click();
  await expect(page.locator("#range-7d")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#acttot")).toContainText("Last 7 days");
  expect(series.some(u => u.includes("range=7d"))).toBe(true);
});

test("drops an answer for a range the viewer has already left", async ({ page }) => {
  await openState(page, "healthy");
  let held = 0;
  await page.route("**/cc-router/usage-series?range=7d*", async route => {
    held++;
    await new Promise(r => setTimeout(r, 1500));
    await route.continue();
  });
  await page.locator("#range-7d").click();
  await page.locator("#range-24h").click();
  await page.waitForTimeout(2500);
  expect(held, "the 7d answer was held back").toBeGreaterThanOrEqual(1);
  await expect(page.locator("#range-24h")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#acttot")).toContainText("Last 24 hours");
  await expect(page.locator("#actstate")).toHaveCount(0);
});

test("offers every bar as a table row, newest first, with 'no data' before recording", async ({ page }) => {
  await openState(page, "healthy", "fresh");
  await page.locator("#acttable").click();
  await expect(page.locator("#acttable")).toHaveAttribute("aria-expanded", "true");
  const rows = page.locator("#acttablewrap tbody tr");
  await expect(rows).toHaveCount(24);
  await expect(rows.last()).toContainText("no data");
  await expect(page.locator("#acttablewrap thead th").first()).toHaveText("Hour");
  await expect(page.locator("#acttablewrap thead th").last()).toHaveText("Total");
});

test("renders more than eight models individually, past the eighth with textures", async ({ page }) => {
  await openState(page, "healthy", "many");
  await expect(page.locator("#actlegend li")).toHaveCount(12);
  await expect(page.locator("#chartbox pattern")).toHaveCount(4);
});

test("a day's breakdown, by pointer and from the keyboard, with recorded-zero days distinct from no-data days", async ({ page }) => {
  await openState(page, "healthy", "ok");
  const grid = page.getByRole("listbox", { name: /Daily token use/ });
  const zero = grid.locator('[data-level="zero"]').first();
  await zero.click();
  await expect(page.locator("#hminfo")).toContainText("nothing recorded");
  await expect(zero).toHaveAttribute("aria-selected", "true");
  await grid.focus();
  await page.keyboard.press("End");
  const last = grid.locator('[role="option"]').last();
  await expect(last).toHaveAttribute("aria-selected", "true");
  await expect(grid).toHaveAttribute("aria-activedescendant", (await last.getAttribute("id")) ?? "");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#hminfo")).not.toContainText((await last.getAttribute("data-date")) ?? "x");

  // Audit F-09: a recorded zero and a day without data both stand out from the card (>= 3:1) and from each other.
  const look = (sel: string) => grid.locator(sel).first().evaluate(el => {
    const s = getComputedStyle(el);
    const card = getComputedStyle(el.closest("[data-slot=card]")!).backgroundColor;
    return { border: s.borderTopColor, style: s.borderTopStyle, card };
  });
  const z = await look('[data-level="zero"]');
  const n = await look('[data-level="none"]');
  expect(contrast(z.border, z.card)).toBeGreaterThanOrEqual(3);
  expect(contrast(n.border, n.card)).toBeGreaterThanOrEqual(3);
  expect([z.style, n.style]).toEqual(["solid", "dashed"]);
});

test("models: a tiny share reads <1%, never 0%", async ({ page }) => {
  await openState(page, "healthy", "ok");
  await expect(page.locator("#mlist")).toContainText("<1%");
  await expect(page.locator("#mlist")).not.toContainText(/ 0%/);
});

test("when the history fails, it says so in its own place and the live view stays whole", async ({ page }) => {
  await openState(page, "healthy", "fail");
  await expect(page.locator("#usestate")).toContainText("Token history is unavailable (HTTP 503).");
  await expect(page.locator("#actstate")).toContainText("The activity chart is unavailable (HTTP 503).");
  await expect(page.locator("#banner")).toHaveCount(0);
  await expect(page.locator("#strip")).toHaveAttribute("data-level", "ok");
  await expect(page.locator('[data-account="seat-1"]').first()).toBeVisible();
});

test("refuses a reply of the wrong shape instead of half-drawing it", async ({ page }) => {
  await openState(page, "healthy", "bad");
  await expect(page.locator("#usestate")).toContainText("unexpected response");
  await expect(page.locator("#hmgrid")).toHaveCount(0);
});

test("says nothing has been recorded rather than showing zeros", async ({ page }) => {
  await openState(page, "healthy", "empty");
  await expect(page.locator("#usesum")).toHaveText("nothing recorded yet");
  await expect(page.locator("#mlist")).toContainText("No usage in the last 30 days.");
});

test("controls are big enough to hit: 32 px with a mouse, 44 px on touch (audit F-06)", async ({ page }, info) => {
  await openState(page, "healthy");
  const min = info.project.name === "phone" ? 44 : 32;
  for (const id of ["#range-24h", "#range-7d", "#measure-requests", "#acttable"]) {
    const box = await page.locator(id).boundingBox();
    expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(min);
  }
});

test("no text is smaller than 12 px (audit F-15)", async ({ page }) => {
  await openState(page, "healthy");
  const small = await page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || !n.textContent?.trim() || el.closest(".sr-only")) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 12) out.push(`${size}px: ${n.textContent.trim().slice(0, 40)}`);
    }
    return out;
  });
  expect(small).toEqual([]);
});

test("gates hold on the other views too: a week of hours, and the table open over twelve models", async ({ page }) => {
  const watch = await openState(page, "healthy", "many");
  await page.locator("#range-7d").click();
  await expect(page.locator("#acttot")).toContainText("Last 7 days");
  await page.locator("#acttable").click();
  await expect(page.locator("#acttablewrap tbody tr")).toHaveCount(168);
  await expectGates(page, watch);
  await page.locator("#acttablewrap").focus();
  await expect(page.locator("#acttablewrap")).toBeFocused();
});

test("puts a hostile model name in the page as text, never as markup", async ({ page }) => {
  const evil = "<img src=x onerror=alert(1)>";
  const dialogs: string[] = [];
  page.on("dialog", d => { dialogs.push(d.message()); void d.dismiss(); });
  await page.route("**/cc-router/usage-history*", async route => {
    const body = await (await route.fetch()).json();
    body.models.rows[0].model = evil;
    await route.fulfill({ json: body });
  });
  await page.route("**/cc-router/usage-series*", async route => {
    const body = await (await route.fetch()).json();
    body.series[0].model = evil;
    await route.fulfill({ json: body });
  });
  await openState(page, "healthy");
  await expect(page.locator("#mlist")).toContainText(evil);
  await expect(page.locator("#actlegend")).toContainText(evil);
  await expect(page.locator("#usage img")).toHaveCount(0);
  expect(dialogs).toEqual([]);
});
