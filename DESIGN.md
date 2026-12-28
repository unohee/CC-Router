---
name: CC-Router dashboard
description: A synoptic chart of a subscription pool — every seat plotted as a station, read in one glance.
status: seed
colors:
  ground: "#eef2f5"
  surface: "#ffffff"
  ink: "#0e1621"
  ink-2: "#4a5868"
  rule: "#d3dbe4"
  outline: "#7d8a99"
  track: "#e3e9f0"
  accent: "#1d5bd8"
  ok: "#17794a"
  watch-fill: "#b06a00"
  watch-ink: "#8a5a00"
  problem: "#c8322b"
  ground-dark: "#0a0f15"
  surface-dark: "#111923"
  ink-dark: "#e6edf5"
  ink-2-dark: "#a3b1c2"
  rule-dark: "#263241"
  outline-dark: "#6b7a8c"
  track-dark: "#1c2632"
  accent-dark: "#5b9cff"
  ok-dark: "#3fbf7f"
  watch-dark: "#f0b43c"
  problem-dark: "#ff6b5e"
typography:
  display:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "tnum"
  label:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.35
  figure:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.1
    fontFeature: "tnum"
  mono:
    fontFamily: "JetBrains Mono Variable, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  sm: "4px"
  md: "8px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "32px"
components:
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: "16px"
  verdict-strip-problem:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "12px 16px"
  badge-ok:
    textColor: "{colors.ok}"
    rounded: "{rounded.full}"
    padding: "2px 8px"
  badge-watch:
    textColor: "{colors.watch-ink}"
    rounded: "{rounded.full}"
    padding: "2px 8px"
  badge-problem:
    textColor: "{colors.problem}"
    rounded: "{rounded.full}"
    padding: "2px 8px"
  button-segment:
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "6px 12px"
  button-segment-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
---

# Design System: CC-Router dashboard

> **Seed.** Written before the build, from the direction contract in
> `.impeccable/surfaces/web-src-app-svelte.md` and the baseline in `docs/design/audit-before.md`.
> It is regenerated in scan mode from the shipped app at the end of the rebuild; until then the tokens
> are the build's target, not a description of shipped code.

## Overview

The dashboard is an **Operate** surface for one operator who glances at it between other work. Its
job is the question in PRODUCT.md — *is anything wrong right now?* — answered in about three seconds,
then the reasons, then the numbers, then the history.

The visual world is the **synoptic weather chart**. A meteorologist reads a whole region's state from
a sheet of station plots: each station is a small circle whose fill says how covered the sky is, with
a barb for the wind and a standard mark when an observation is missing. CC-Router's pool is the same
kind of thing — a handful of stations (seats) whose state is a few quantities on a schedule — so the
dashboard borrows the chart's **type, palette, density and one signature move** (the station model,
drawn on the **pool map**) and nothing else. Navigation, tables, filters, tabs and disclosure are
ordinary **shadcn-svelte** components on a **Svelte 5 + Vite + Tailwind v4** stack; nothing on the page
is a costume of a weather service's interface.

Principles carried from PRODUCT.md, as design rules:

- **Quiet when healthy.** A healthy pool is ink on chart paper with one blue accent. Colour arrives
  with a state: ochre for Watch, warm-front red for Problem.
- **Honest unknowns are drawn, not just written.** A missing reading is a hatch (the station's
  missing-observation mark), never an empty fill that could read as 0%.
- **The canvas is whatever it lands in.** Layouts respond to their container, not to one breakpoint;
  the verdict and the seats are never clipped.

## Colors

Strategy: **Restrained** — tinted neutrals from chart paper, one accent, and state colours that only
appear where they carry meaning. All values are shadcn-svelte CSS variables in `web/src/app.css`
(`--background`, `--card`, `--foreground`, `--muted-foreground`, `--border`, `--ring`, `--primary`,
`--chart-1..8`) plus the product's own `--state-ok`, `--state-watch`, `--state-watch-ink`,
`--state-problem`, `--track`, `--track-outline`, `--hatch`. Dark mode redefines every one of them under
`.dark` and `prefers-color-scheme: dark`; forced-colors maps them to system colours.

### Primary
- **Cold-front blue** (`accent` #1d5bd8 / dark #5b9cff): the router itself — the router node and its
  flow lines on the pool map, focus rings, the active segment, quota fills in a healthy window.
  5.93:1 on the card (light), 6.44:1 (dark).

### Neutral
- **Chart paper** (`ground` #eef2f5 / #0a0f15) for the page, **sheet** (`surface` #ffffff / #111923)
  for cards. Never cream.
- **Ink** (`ink` #0e1621, 18.2:1) for figures and names; **ink-2** (`ink-2` #4a5868, 7.3:1) for labels
  and secondary text. There is no lighter text colour: anything that is text is at least 4.5:1.
- **Rules** (`rule` #d3dbe4) are decoration only (table hairlines). **Outline** (`outline` #7d8a99,
  3.52:1 on the card) bounds every meter track and ring so graphics meet 3:1 (WCAG 1.4.11).

### State
- **OK** (`ok` #17794a): the word and the glyph only; a healthy seat is not painted green.
- **Watch** (`watch-fill` #b06a00 for fills, 3.50:1 against the track; `watch-ink` #8a5a00 for text).
- **Problem** (`problem` #c8322b, 5.32:1): the verdict strip's border and mark, a cooling seat's
  badge, the 429 bars. Reserved: no chart series and no decoration uses red.

### Data series
- `--chart-1..8`: a radar-inspired blue/teal/olive/slate family for models in the activity chart; red,
  ochre and green are excluded so a series never reads as a state. To be validated with the dataviz
  validator when the chart is built (both themes, colour-vision deficiency).
- Usage density (heatmap): a single blue ramp; recorded zero is an outlined cell (≥3:1), no data is a
  dashed outline — the two are always distinguishable.

### Named Rules
- **The accent is rationed.** If a screen shows blue in more than the router, the focus ring and the
  healthy fills, something is decorating.
- **Hatch means unknown.** Diagonal hatching is used for "no reading" and for nothing else.

## Typography

**Public Sans** (variable, self-hosted via Fontsource): a public-service workhorse face with true
tabular figures — the register of a weather service's printed bulletins, not of a startup.
**JetBrains Mono** (variable, self-hosted) only for identifiers: session ids, request paths, build sha.

### Hierarchy
- **Display** 20/1.2, 650: the page title only.
- **Title** 15/1.3, 600: card headings.
- **Figure** 24/1.1, 600, tabular: headline numbers (last-hour requests, error rate, p50/p95).
- **Body** 14/1.45, tabular figures on.
- **Label** 12/1.35, 500: column heads, axis labels, units. **12 px is the floor**; nothing smaller.
- Prose (footnotes, explanations) is capped at 70ch.

## Layout

- Page max width 1440 px, 16 px gutters on phone, 24 px from 768 px.
- **First viewport (desktop):** top bar → full-width verdict strip → two columns, **Pool map** (7/12)
  beside **Accounts** (5/12, the same card height as the map). Below: Activity, Daily tokens, Models / Details, Incidents, Last hour,
  Recent activity, Diagnostics (collapsed). The order is the legacy page's, kept: verdict first,
  diagnostics last.
- **One row per account at every width.** The Accounts card is a list, not a table: the column is 5/12
  of a 1440 px page, so a seven-column table cannot fit there at any viewport, and a width-switched
  table branch is dead code. Facts wrap into a single labelled line per row instead.
- **Phone:** strip, then the pool map as one row of station glyphs with same-state seats grouped
  ("4 seats over 7-day cap"), then seat cards with serving seats first (audit F-07).
- Targets: 44 px on coarse pointers, 32 px minimum otherwise (audit F-06).

## Elevation & Depth

Flat, like a printed chart. Cards are separated by the paper ground and a 1 px rule, no shadows. The
only lift is the focused station or row: the rest of the map dims to 55% while one is focused.

## Shapes

8 px radius on cards and inputs, 4 px on segments and small controls, full radius on badges. Station
glyphs are circles; every plotted stroke is 1 device pixel (or 1.5 px for the outline ring), drawn
crisp at any zoom.

## Components

All from shadcn-svelte (copied into `web/src/lib/components/ui/` by its CLI), themed only through the
CSS variables above: Card, Table (Last hour, Outcomes), Badge, Button, Select and checkbox
(activity filters, Recent activity), Collapsible (Diagnostics, log row detail, Activity as table),
Popover (the "why" notes on a quota window), Separator. The segments are a plain button group
(state in `aria-pressed`), and the activity chart is authored SVG — neither a toggle-group nor a chart library
is loaded.

### Buttons
Segments for range (24h / 7d / 30d / 90d) and measure (Requests / Output tokens / All tokens): a button
group with ink fill on the active item, `aria-pressed` carrying the state. Text buttons ("Show as table", "Show all 50") are ghost buttons.

### Cards / Containers
One card per job, a title row with a right-aligned summary in ink-2. No nested cards.

### Inputs / Fields
Selects and checkboxes for the Recent-activity filters, labelled, 44 px tall on coarse pointers.

### Verdict strip
Full width, first after the top bar. Clear: ink text with an OK glyph, no border colour. Watch: ochre
border and glyph with a 7% ochre wash (no thick side rule: a side tab reads as decoration). Problem: warm-front red border and glyph, a 6% red wash. The words come from the
router's `severity`; the strip never computes its own. Forced-colors: Problem 2 px solid, Watch dashed.

### Quota meter
A track bounded by the outline colour; fill in accent, ochre or red by the router's cut-offs; a
routing-cap tick when the cap is under 100%; **hatched track and the words "no reading" when there is
no reading**, with no meter role (an image named "no reading") — audit F-01, F-04.

### Pool map (signature component)
An SVG synoptic sheet. The **router** sits at the left as a single filled node in cold-front blue.
Each **seat** is a **station model**:
- the inner circle's fill, read like sky cover, is the 7-day window's utilization — drawn as a
  **continuous** sweep, not snapped to eighths, so the router's cut-offs (e.g. 90%) are never blurred;
  the exact percentage is always printed beside the glyph and in the Accounts row;
- an outer arc around it is the 5-hour window;
- a barb on the flow side carries last-hour requests (one short barb per step of a scale shown in the
  legend);
- a cooling or over-cap seat gets a red or ochre ring and its badge text beside the glyph;
- **no reading** draws the station's missing-observation mark: a hatched circle, never an empty one.

Flow lines run from the router to each seat, stroke width by last-hour requests (zero traffic = a
hairline). Stations are placed in placement-rank order, the same order as the Accounts rows. The sheet is
measured against the card it is drawn in — which the grid stretches to the Accounts card's height —
and its station pitch spreads to fill that height (up to 2.4x the natural pitch), so the drawing and
the list are one object rather than a short picture beside a tall column. Focusing a station
(keyboard or pointer) lights its own flow line and dims the rest; focusing an account row does the
same to the map, so the seat can be traced in either direction. Under
`prefers-reduced-motion` there are no pulses or transitions; otherwise a request in the last poll sends
one pulse along its flow line (≤ 600 ms, opacity and offset only). The stations also arrive in rank
order after the sheet is laid out (260 ms, 45 ms apart), the one authored entrance on the page. Under
forced-colors every stroke uses `CanvasText`, fills become hatches, and state is carried by the badge
text. The map has a text equivalent: the Accounts list, linked by `aria-describedby`.

### Pace line
Under the range totals: one line comparing the current rate with the last 7 days. Both figures come
from the router, and neither depends on the range on screen — the baseline is the mean of the last 7
complete local days (today excluded, and divided by only the days recording covered), and the current
rate is the trailing 24 hours with the hour in progress scaled by the share of it that has passed.
"12% faster than the last 7 days: 3.3K requests/day against 2.9K/day."

The comparison is fixed on purpose. A range-dependent mean made the same moment read "on pace" at 30
days and "faster" at 90, and a 90-day mean carried the router's early low-use days. The figure
compared follows the measure on screen: requests against a request rate, tokens against a token
rate. Within 15% is drawn quiet; 15–50% ochre; past that red. With no covered baseline day the line
is not shown at all.

## Do's and Don'ts

### Do:
- Read the verdict, state words and cut-offs from `/cc-router/health`; never recompute them in the page.
- Draw "no reading" with the hatch and the words, everywhere (meter, ring, table, map).
- Render every upstream string as text; keep the CSP free of `'unsafe-inline'`.
- Keep the same order of seats in the map, the table and the phone cards.
- Pair every colour with a word or glyph.

### Don't:
- Don't use isobars, fronts or weather icons as decoration: the world lends the station model and the
  palette, not a weather costume.
- Don't add KPI tiles above the verdict, gradients, glows, or purple.
- Don't use red or ochre for anything that is not a state.
- Don't use text smaller than 12 px or any text colour below 4.5:1.
- Don't load anything from another origin (fonts included).
