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
| dashboard script (accounts table, Codex/Ollama/OpenGateway rows, no-reading, caps, why not serving, text not markup, counters since start, newest 20 events, outage) | `accounts.test.ts`, `verdict.test.ts` (since line, outage text), `logs.test.ts` (newest 20, 'Show all N'); e2e `foundation.spec.ts` (outage banner, lost router), `parity.spec.ts` (more, upstream text as text) | covered |
| dashboard token history | `history.test.ts`; e2e `history.spec.ts` (viewer zone, empty history) | covered |
| the grid of days | `history.test.ts` (squares, levels, text, months, weekdays, facts, keys); e2e (pointer and keyboard picking, F-09 contrast). 'Starts a grid wider than its card at the newest week' has no successor by design: 90 days at 16 px fit a 390 px card, so there is no sideways scroll to start | covered |
| models and details | `history.test.ts` (shares, 2 % floor, `<1%`, providers, empty, cache ratio, mix); e2e (`<1%`, hostile model name as text); vitest guard against `{@html}`/`innerHTML` in `web/src` | covered |
| when history cannot be had | `history.test.ts` (wrong shape, levels, window figures, failure text); e2e (503 isolated, foreign reply) | covered |
| usage-history route | unchanged legacy route tests in `web-dashboard.test.ts` (the endpoint is the router's, not the page's) | kept as is |
| the status strip | `verdict.test.ts`; e2e `foundation.spec.ts` (order, problem/watch/healthy) | covered |
| dashboard last hour | `lasthour.test.ts` (pool figures, 'no reading' never zero, observed share after a restart, no or malformed block, per-model rows with symbol marks); `accounts.test.ts` (per-account last hour); e2e `parity.spec.ts` | covered |
| dashboard activity chart | `activity.test.ts` (stacking, no-data, partial, textures, slots, legend rules, reading text, keys, table, ranges); e2e `history.spec.ts` (keyboard slider, measure vs range, stale answer, table, textures, hostile model name in the legend) | covered |
| dashboard recent activity | `logs.test.ts` (status, whole duration, speed, cache share, session, headers-only duration, slower than p95, client left, filters, a client that left is not an error, a gone filter stays listed, stable unique keys, malformed rows dropped); e2e `parity.spec.ts` (filters, more, a row opened by keyboard stays open and focused across polls, also while newer events push it past the newest 20 — audit F-02/F-03; the slow filter is cleared when the p95 goes away, target sizes — F-06) | covered |
| weekly windows and old readings | `accounts.test.ts` ('weekly windows and old readings': not reported vs no reading, 5-hour side untouched, 'read 1d 19h ago' beside the warning, no stamp on a current reading); `verdict.test.ts` (strip reason with the age, a non-numeric age refused) | covered |
| diagnostics | `diagnostics.test.ts` (hidden with no blocks, a malformed block hides only its card, the folded line and its marked items, failover and continuity cards); e2e `parity.spec.ts` (starts folded, folds and unfolds with storage blocked, remembers the fold under the legacy key, `#ops` opens it without overwriting the fold, gates with it open) | covered |
| outcomes card | `diagnostics.test.ts` ('outcomes card': per-seat rows, sums, stranded time marked, hidden for missing or malformed outcomes and legacy rules) | covered |
| placement column | `accounts.test.ts` (balance placement, legacy rules, none) | covered |
| a 5-hour window the response did not report | `accounts.test.ts` ('reads a window as a reading exactly when the router's verdict does', `fiveHourReported: false`) | covered |
| supply capacities | `diagnostics.test.ts` ('supply capacities': known capacity with its band, unknown against its gate, an older router's capacity, runs out before the reset, unknown budget) | covered |

Every legacy section is asserted present on `/cc-router/dashboard` under the same heading by `parity.spec.ts`,
which read the names from the legacy page while it existed.
Every row is covered and `/cc-router` now redirects to the rebuilt app, so the legacy page and its tests were removed. The section names that `parity.spec.ts` checks are now a fixed list in the spec.
