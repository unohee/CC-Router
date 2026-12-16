# Legacy dashboard tests → rebuilt dashboard tests

The legacy page (`src/proxy/web-dashboard.ts`) is pinned by `src/__tests__/web-dashboard.test.ts`
(101 `it`s in 18 `describe`s). Each legacy `describe` is mapped here to the tests that carry its
behaviours for the rebuilt app; the legacy page and its tests are removed only when every row has a
successor. Unit tests are vitest (`web/src/lib/model/*.test.ts`, project `web`); e2e are Playwright
(`web/e2e/*.spec.ts`) over the fixture server.

| Legacy `describe` | Successor | Status |
|---|---|---|
| dashboard document (CSP by hash, nothing but the router, valid JS) | `src/__tests__/web-app.test.ts` (CSP without `'unsafe-inline'`, headers, 404 body); e2e `foundation.spec.ts` (zero CSP violations, one origin) | covered |
| dashboard route (hardening headers, `/cc-router` redirect) | `web-app.test.ts`; the redirect moves with the cutover milestone | partly (redirect at cutover) |
| dashboard script (accounts table, Codex/Ollama/OpenGateway rows, no-reading, caps, why not serving, text not markup, counters since start, newest 20 events, outage) | `accounts.test.ts`, `verdict.test.ts` (since line, outage text); e2e `foundation.spec.ts` (outage banner, lost router); recent-activity items → parity milestone | partly (recent activity) |
| dashboard token history | `history.test.ts`; e2e `history.spec.ts` (viewer zone, empty history) | covered |
| the grid of days | `history.test.ts` (squares, levels, text, months, weekdays, facts, keys); e2e (pointer and keyboard picking, F-09 contrast). 'Starts a grid wider than its card at the newest week' has no successor by design: 90 days at 16 px fit a 390 px card, so there is no sideways scroll to start | covered |
| models and details | `history.test.ts` (shares, 2 % floor, `<1%`, providers, empty, cache ratio, mix); e2e (`<1%`, hostile model name as text); vitest guard against `{@html}`/`innerHTML` in `web/src` | covered |
| when history cannot be had | `history.test.ts` (wrong shape, levels, window figures, failure text); e2e (503 isolated, foreign reply) | covered |
| usage-history route | unchanged legacy route tests in `web-dashboard.test.ts` (the endpoint is the router's, not the page's) | kept as is |
| the status strip | `verdict.test.ts`; e2e `foundation.spec.ts` (order, problem/watch/healthy) | covered |
| dashboard last hour | parity milestone | open |
| dashboard activity chart | `activity.test.ts` (stacking, no-data, partial, textures, slots, legend rules, reading text, keys, table, ranges); e2e `history.spec.ts` (keyboard slider, measure vs range, stale answer, table, textures, hostile model name in the legend) | covered |
| dashboard recent activity | parity milestone | open |
| weekly windows and old readings | `accounts.test.ts` (no 7d window reported, reading age via verdict) — rest at the parity milestone | partly |
| diagnostics | parity milestone | open |
| outcomes card | parity milestone | open |
| placement column | `accounts.test.ts` (balance placement, legacy rules, none) | covered |
| a 5-hour window the response did not report | `accounts.test.ts` ('reads a window as a reading exactly when the router's verdict does', `fiveHourReported: false`) | covered |
| supply capacities | parity milestone | open |
