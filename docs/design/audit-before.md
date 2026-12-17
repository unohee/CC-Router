# Dashboard audit — before the rebuild (2026-12-16)

`/impeccable audit` of the legacy web dashboard (`src/proxy/web-dashboard.ts`, served at
`/cc-router/dashboard`), build `feafa48` (confirmed from the live `/cc-router/health` `build.sha`),
as deployed on the router host.

**How the evidence was gathered**

- Detector: `impeccable detect --json` against the live URL at the default 1280x800 and at
  `--viewport 390x844` → [`before/detector-1280x800.json`](before/detector-1280x800.json),
  [`before/detector-390x844.json`](before/detector-390x844.json) (host replaced by `<router-host>`).
  The whole output, for reference:

  ```text
  1280x800  line-length  warning  #usage > p.foot      ~192 chars on 2 of 2 rendered lines (aim for <80)
  1280x800  line-length  warning  div.wrap > p.foot    ~195 chars on 3 of 4 rendered lines (aim for <80)
  390x844   []  (no findings; a deliberately bad page at the same viewport exits 2, so this is a real pass)
  ```
- Screenshots, axe-core 4.14.1 (WCAG 2.0/2.1/2.2 A+AA tags) and layout metrics:
  `node scripts/design-capture.mjs --out docs/design/before` → the legacy page served by the real
  `mountWebDashboard`, fed the live router's data **anonymized for a public repository**: account ids
  become `seat-N`, session ids `session-N`, other hex ids in log text `00000000`; every dollar figure
  is synthetic; absolute volumes (tokens, requests) are multiplied by one factor drawn at random per
  run and not recorded, so shares, shapes and ratios are real but the volumes and balances shown are
  not. Chromium 159 via Playwright 1.65; desktop 1280x800 DPR 1, phone 390x844 DPR 2 with touch;
  light, dark and forced-colors. Raw results: [`before/capture-report.json`](before/capture-report.json).
  The anonymized session ids show as `session-` in the log because the page prints the first eight
  characters; that truncation is an artifact of the anonymization, not a finding.
- Keyboard focus survival across a poll: Playwright against the live URL, focus on a Recent-activity
  row, wait 7 s (two polls), read `document.activeElement`.
- Contrast: WCAG relative luminance computed from the `:root` tokens in `web-dashboard.ts`.

Screenshots: [desktop light](before/desktop-light.png) · [desktop dark](before/desktop-dark.png) ·
[phone light](before/phone-light.png) · [phone dark](before/phone-dark.png) ·
[desktop forced-colors](before/desktop-forced-colors.png).

The live pool was in a Problem state at capture time (four of five Claude seats over their 7-day
cap, one serving), which is the state the page most needs to get right.

## Audit Health Score

| Dimension | Score | Key finding |
|-----------|-------|-------------|
| Accessibility | 2 | No-reading quota meters are `role="meter"` with no value (axe critical); keyboard focus on a log row is lost on every 3 s poll |
| Performance | 3 | Lean and dependency-free, pauses when hidden; whole tables are rebuilt on every poll |
| Theming | 3 | Every colour is a token with a dark override; meter tracks and the "recorded zero" swatch fall below 3:1 |
| Responsive Design | 2 | At 1280 the Accounts table is wider than its card (last column clipped, Status wraps one word per line); the phone page is ~13,800 px tall |
| Implementation Integrity | 3 | Coherent, product-specific system; isolated drift in vocabulary, legend numbering and line length |

**Total: 13/20 — Acceptable (significant work needed).**

## Implementation Integrity Verdict

**Pass.** The page expresses a product-specific system, not a generic admin template: the router
decides severity once (`severity` in health) and both surfaces read it; quota windows, pace, placement
rank and seat outcomes are first-class; "no reading" is a distinct state from 0% everywhere it was
checked (5-hour meters on four cooling seats read "no reading", the OpenAI seat reads "not reported");
recorded-zero and no-data are distinct in the heatmap. Upstream text goes in through `textContent`
only and the CSP pins the one script and one style by hash; the capture recorded zero CSP violations
and zero console errors in all five variants. The detector found two `line-length` warnings at
1280x800 (both explanatory footnotes) and nothing at 390x844. What fails is execution at the edges,
listed below, not the system.

## Executive Summary

- Audit Health Score: **13/20** (Acceptable).
- Findings: **P0 0 · P1 6 · P2 4 · P3 5**.
- Top issues:
  1. Quota meters with no reading are announced as meters with no value (axe `aria-required-attr`,
     critical, 5 nodes) — the honest "no reading" state is the one that breaks for screen readers.
  2. Keyboard focus is destroyed every 3 s in Recent activity: the table is rebuilt wholesale on each
     poll, so a focused row is replaced and focus falls to `<body>`.
  3. The Accounts table does not fit 1280 px: the last column is cut off behind a horizontal scroller
     that cannot be reached by keyboard, and the Status column collapses to one word per line.
  4. Meter tracks are 1.29:1 (light) / 1.46:1 (dark) against the card, and an amber fill is 1.39:1
     against its track; quota bars, the page's main graphic, fail non-text contrast.
  5. On a phone the page is ~13,800 CSS px tall; four identical "over cap" seat cards push the one
     serving seat below the fold.
- Next: rebuild on the shadcn-svelte stack with the truth contract kept (see DESIGN.md and the run
  plan); every finding below is an acceptance item for the rebuild.

## Findings

| ID | Priority | Dimension | Finding | Status |
|----|----------|-----------|---------|--------|
| F-01 | P1 | Accessibility | No-reading quota meters carry `role="meter"` without `aria-valuenow` (axe aria-required-attr, critical, 5 nodes) | open |
| F-02 | P1 | Accessibility | Keyboard focus on a Recent-activity row is lost to `<body>` on every 3 s poll | open |
| F-03 | P1 | Accessibility | `aria-expanded` on table rows (`tr.row`), not allowed for role `row` in a table (axe aria-conditional-attr, serious, 20 nodes) | open |
| F-04 | P1 | Accessibility | Meter track vs card 1.29:1 light / 1.46:1 dark; amber fill vs track 1.39:1 (WCAG 1.4.11 needs 3:1) | open |
| F-05 | P1 | Responsive | Accounts table overflows its card at 1280: last column clipped behind a scroller with no keyboard access (axe scrollable-region-focusable); Status wraps one word per line | open |
| F-06 | P1 | Responsive | Touch targets on phone: range/measure segmented buttons 23 px tall (below WCAG 2.5.8's 24 px), filter checkboxes 13 px, selects 27 px | open |
| F-07 | P2 | Responsive | Phone page ~13,800 CSS px tall; four identical over-cap seat cards (~370 px each) precede the only serving seat | open |
| F-08 | P3 | Accessibility | `--muted` glyphs 3.50:1 on the light card (the ↻ / – log-kind marks and the "?" no-verdict mark); the words beside them are in ink | open |
| F-09 | P2 | Theming | Recorded-zero heatmap cell 1.16:1 light / 1.25:1 dark against the card, lowest usage step 1.49:1 / 1.46:1: the recorded-zero vs no-data distinction the product requires is barely visible | open |
| F-10 | P2 | Implementation Integrity | One state, three vocabularies: strip "seat-1 cooling 4d7h", row status "plan quota spent — extra usage held", placement "over cap · over-cap" | open |
| F-11 | P3 | Implementation Integrity | Activity legend numbers are fixed 30-day colour slots (so colours hold across ranges), but read as ranks with gaps (1, 2, 4, 5, 6, 8) | open |
| F-12 | P2 | Responsive | Recent-activity Details cell clipped at 1280 ("compacted 0000… — ~437…", a compaction note) with no wrap or disclosure | open |
| F-13 | P3 | Implementation Integrity | Detector `line-length`: two footnotes run ~192–195 characters per line at 1280 | open |
| F-14 | P3 | Performance | 110 KB inline document served `no-store`; tables rebuilt with `replaceChildren` on every poll (the cause of F-02) | open |
| F-15 | P3 | Theming | No type scale: six sizes from 11 px to 20 px, `system-ui` only, 11 px used for axis text | open |

## Detailed Findings by Severity

### P1 Major

**[P1] F-01 No-reading meters announced as valueless meters**
- **Location**: `web-dashboard.ts` meter builder (`meter.setAttribute("role", "meter")`, lines ~591, ~798, ~1469).
- **Category**: Accessibility · **WCAG**: 4.1.2 Name, Role, Value (A).
- **Impact**: For exactly the state PRODUCT.md insists on being honest about, a screen reader hears
  "meter" with no value, which reads as broken rather than "no reading".
- **Recommendation**: Give a no-reading window no meter role (an image or text with "no reading" as
  its name); give a reading meter `aria-valuenow/min/max` and a `aria-valuetext` like "64%, resets in 2h".
- **Suggested command**: `/impeccable harden`

**[P1] F-02 Focus lost on every poll**
- **Location**: Recent activity (`$("logbody").replaceChildren(...)`, line ~1068), run every `POLL_MS = 3000`.
- **Category**: Accessibility · **WCAG**: 2.4.3 Focus Order, 2.1.1 Keyboard (A).
- **Impact**: Verified live: focus a row, wait two polls, `document.activeElement` is `<body>`.
  Keyboard users cannot read row details; anyone mid-selection loses their place.
- **Recommendation**: Keyed, diffed rendering that keeps row nodes for unchanged entries (Svelte
  `{#each … (key)}`), or restore focus by key after a render.
- **Suggested command**: `/impeccable harden`

**[P1] F-03 `aria-expanded` on table rows**
- **Location**: `tr.setAttribute("aria-expanded", …)` (line ~1012).
- **Category**: Accessibility · **WCAG**: 4.1.2 (A).
- **Impact**: Assistive tech may ignore or misreport the expanded state of a log row.
- **Recommendation**: Put the disclosure on a button inside the row (`aria-expanded` +
  `aria-controls` on the button), or use a treegrid deliberately.
- **Suggested command**: `/impeccable harden`

**[P1] F-04 Quota bars fail non-text contrast**
- **Location**: `--track` (#cde2fb light / #0d366b dark) on `--surface`; `.fill.warn` (#fab219) on `--track`.
- **Category**: Accessibility · **WCAG**: 1.4.11 Non-text Contrast (AA).
- **Impact**: The quota bar is the page's main graphic; its extent and its amber state are hard to
  see, and in dark mode an empty "no reading" track nearly disappears (see the phone-dark capture).
- **Recommendation**: Tracks with a ≥3:1 boundary (outline or darker track), fills chosen against the
  track, and a hatched track for "no reading" so it differs from 0% without reading the label.
- **Suggested command**: `/impeccable colorize`

**[P1] F-05 Accounts table does not fit its card at 1280**
- **Location**: Accounts `section > .scroll` table (10 columns).
- **Category**: Responsive / Accessibility · **WCAG**: 2.1.1 (the scroller is not focusable).
- **Impact**: On a common laptop width the Last-hour column is clipped and the Status column wraps
  one word per line ("plan / quota / spent / — / extra / usage / held"), making each row ~180 px tall.
- **Recommendation**: Fewer, denser columns (state as a badge plus a one-line reason; placement and
  last hour folded into the row's secondary line), container-query layouts rather than one 720 px breakpoint.
- **Suggested command**: `/impeccable layout`

**[P1] F-06 Small touch targets on phone**
- **Location**: `.seg button` (24h/7d/30d, Requests/Output/All), filter checkboxes and selects.
- **Category**: Responsive · **WCAG**: 2.5.8 Target Size (Minimum) (AA) for the 23 px buttons.
- **Impact**: Mis-taps on the controls that change what the chart shows.
- **Recommendation**: 44 px targets on coarse pointers (`@media (pointer:coarse)`), 32 px minimum otherwise.
- **Suggested command**: `/impeccable adapt`

### P2 Minor

**[P2] F-07 Phone page length buries the serving seat** — `Accounts` cards stack every field for
every seat; four cooling seats show the same four lines. Collapse seats that share a state into one
summary line with the seats named, keep the serving seat first. `/impeccable distill`

**[P2] F-09 Recorded zero is nearly invisible** — `--h0` is `rgba(11,11,11,.07)` (≈ #ebebea, 1.16:1
on the light card) and `rgba(255,255,255,.08)` (≈ #2c2c2b, 1.25:1 in dark); the lowest usage step
`--h1` is 1.49:1 / 1.46:1. A recorded zero looks like empty paper, while the product requires zero and
no-data to be told apart (no-data is dashed, which does read). Give recorded-zero a visible outline or
tint at ≥3:1 and keep no-data dashed. `/impeccable colorize`

**[P2] F-10 One state, three vocabularies** — the strip says "cooling 4d7h", the row says "plan quota
spent — extra usage held", the placement says "over cap · over-cap". Define one state vocabulary
(word + glyph + reason) and use it in the strip, row and map alike. `/impeccable clarify`

**[P2] F-12 Clipped log details** — long Details text (compaction notes) is cut at the card edge at
1280 with no wrap or disclosure. Wrap in the expanded row or truncate with the full text one tap away.
`/impeccable layout`

### P3 Polish

**[P3] F-08 Muted marks below 4.5:1** — `--muted` (#898781) on `--surface` (#fcfcfb) is 3.50:1. It is
applied to glyphs only (`glyph(kind.tone, …)`: ↻ refresh, – client left, ? no verdict); the event words
beside them are in ink, so meaning survives. Draw the marks in `--ink2` (7.73:1). `/impeccable colorize`

**[P3] F-11 Legend slot numbers read as ranks** — the Activity legend numbers are colour/texture slots
fixed over the 30-day ranking (`web-dashboard.ts` ~1899: "Series are fixed over the 30-day ranking so
colours hold across ranges"), and the legend lists only models used in the drawn range, so a 24-hour
legend reads 1, 2, 4, 5, 6, 8 — like a ranking with gaps. Keep the stable colours, drop or restyle the
numbers so they do not read as ranks. `/impeccable clarify`

**[P3] F-13 Footnotes too wide** — detector `line-length` on `#usage > p.foot` and `div.wrap > p.foot`;
cap prose at ~70ch. `/impeccable typeset`

**[P3] F-14 Wholesale re-render, uncached document** — 110 KB HTML with `cache-control: no-store`,
and every table rebuilt each poll. Hashed, cacheable assets and keyed rendering fix both (and F-02).
`/impeccable optimize`

**[P3] F-15 No type scale** — 11, 12, 13, 14, 18, 20 px with `system-ui` only; 11 px axis text. A
defined scale with a 12 px floor. `/impeccable typeset`

## Patterns & Systemic Issues

- **Imperative full re-render** is behind F-02 and F-14 and makes every interactive affordance
  (focus, expanded rows, hover reading) fragile under the 3 s poll.
- **Contrast was tuned for text, not for graphics**: tokens pass for body text but tracks, swatches and
  muted marks (F-04, F-08, F-09) fall under 3:1, which matters because the page's argument is graphic.
- **One breakpoint (720 px)** for a 10-column table: the layout is either a wide table or stacked
  cards, with nothing for the 900–1300 px band where it actually breaks (F-05, F-07, F-12).
- **State vocabulary is assembled per surface** rather than defined once (F-10, F-11).

## Positive Findings

- Severity is decided by the router and read, not recomputed; the strip comes first and says Problem
  with the reasons worst-first. Keep this exactly.
- Honest unknowns: "no reading", "not reported", "no requests" are never drawn as 0%.
- Security posture: `textContent`-only DOM, hash-pinned CSP, `nosniff`, `DENY` framing, no third-party
  origin; zero CSP violations and console errors measured.
- forced-colors handled deliberately (problem strip 2 px solid, watch dashed, meters re-coloured to system colours).
- Status words and symbols always accompany colour.
- The activity chart is keyboard-readable hour by hour and has a "Show as table" alternative.
- Polling pauses while the tab is hidden; no horizontal page scroll at 390 px; detector clean on phone.

## Recommended Actions

1. **[P1] `/impeccable harden`**: meter semantics for no-reading (F-01), keyed rendering that keeps
   focus (F-02), disclosure buttons instead of `aria-expanded` rows (F-03).
2. **[P1] `/impeccable layout`**: an Accounts layout that fits 1024–1440 without a hidden scroller (F-05), wrapped details (F-12).
3. **[P1] `/impeccable colorize`**: tracks, fills, recorded-zero and muted text at ≥3:1 / 4.5:1 (F-04, F-08, F-09).
4. **[P1] `/impeccable adapt`**: 44 px coarse-pointer targets (F-06).
5. **[P2] `/impeccable distill`**: group seats that share a state on phone, serving seat first (F-07).
6. **[P2] `/impeccable clarify`**: one state vocabulary across strip, rows and map; legend ranks (F-10, F-11).
7. **[P3] `/impeccable typeset`** and **`/impeccable optimize`**: type scale, prose measure, cacheable assets (F-13–F-15).
8. **`/impeccable polish`** as the final pass.

Re-run `/impeccable audit` after the rebuild (`docs/design/audit-after.md`, same table shapes: a
`| Dimension | Score | Key finding |` table and the `| ID | Priority | Dimension | Finding | Status |`
table with each F-nn above carried over and its status set to `resolved` or `open`).

## Run decisions (unattended auto-claude run, 2026-12-16)

- **Anonymized evidence.** `unohee/CC-Router` is public and the live ids include the owner's name, so
  the committed captures use anonymized live data (see "How the evidence was gathered"); the detector,
  the focus probe and the build check ran on the live URL directly and publish no live data.
- **No decision page.** impeccable's decision round (serve-question) needs a person; nobody answers
  in this run, so the roll (seed `f0d65285cf69a2fd`, assigned index 6) was honoured, the challenger
  verdicts were written to `.impeccable/surfaces/web-src-app-svelte.md`, and DESIGN.md is a seed to be
  regenerated from the shipped app at the end of the rebuild.
- **Findings checked against code, not assumed.** F-09's contrast is computed from the real `--h0`
  and `--h1` tokens; F-11 was reframed after reading why the legend numbers are fixed slots; F-08 was
  lowered to P3 after confirming the muted colour is on glyphs only, with the words in ink.
- **Score table shape.** No index column, so a parser reading `| Dimension | Score |` reads the score.
