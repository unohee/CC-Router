---
version: 1
slug: "web-src-app-svelte"
primary_target: "web/src/App.svelte"
related_targets: ["src/proxy/web-dashboard.ts"]
---

# Surface brief: CC-Router web dashboard (`web/`, served at /cc-router/dashboard)

Scope: the router's read-only web dashboard, rebuilt as a Svelte 5 + Vite + Tailwind v4 + shadcn-svelte
SPA. Mode: **Operate**. Audience: the router's single operator, glancing between other work, digging in
only when something looks wrong. Job: answer "is anything wrong right now?" in about three seconds,
then let them read why (seat, window, reset, traffic) and the history. Constraints: PRODUCT.md (no
external origin, CSP without 'unsafe-inline', no markup from data, no reading never drawn as 0,
forced-colors, light and dark, reduced motion). Baseline and acceptance items: docs/design/audit-before.md.

Decision path: unattended auto-claude run, so the decision round was not served to a person; the
direction below was chosen from the roll and the challenger weighing, recorded here for review.

## Direction contract

THESIS: The pool is read like a synoptic weather chart. Every seat is a station plotted with the
meteorologist's station model: the circle's sky-cover fill (a continuous sweep) is the 7-day window, an outer arc
is the 5-hour window, a barb is last-hour traffic, and the missing-observation mark is "no reading".
It refuses the category default of KPI tiles over a generic table.

OWN-WORLD: Cool chart-paper ground (blue-grey, never cream), near-black navy ink, hairline plotting
rules at one weight. Cold-front blue is the router's accent; warm-front red appears only for Problem,
ochre only for Watch; a radar-style blue-to-teal ramp carries usage density. Public Sans with tabular
figures for everything, JetBrains Mono only for identifiers. shadcn-svelte cards and controls, 8 px radius.

STORY: The operator sees the verdict line first (Clear / Watch / Problem, reasons worst-first), then
the station map shows which seats are overcast, hatched or calm and where traffic flows, then the seat
table gives exact numbers and reset times. History, last hour, activity and diagnostics follow below.

FIRST VIEWPORT: 1440x900. Top bar: wordmark, mode and target, uptime, "updated Ns ago". Full-width
verdict strip. Then two columns: Pool map left (7/12; router node left, stations on a rank-ordered grid
right, flow lines weighted by last-hour requests), Seats table right (5/12; glyph, name, state badge,
5h and 7d bars with resets, last hour). Phone: strip, a single row of station glyphs with same-state
seats grouped, then seat cards with serving seats first.

FORM: Grounded candidate 6 of 7 (synoptic weather chart, station-model notation). seed:f0d65285cf69a2fd

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Grounded candidates (by resonance)

1. Seoul metro line diagram (the literal reading of "router"; the rut candidate).
2. Reservoir water-level boards (quota drawn down, refilled at reset).
3. Power-grid reserve-margin board with the national four-step alert scale.
4. Tide tables (two periodic refill cycles, 5h and 7d).
5. An infrastructure identity manual (transit signage standards).
6. Synoptic weather chart with station models — **assigned and built**.
7. Baseball line score (per-seat rows across hourly innings).

## Challenger verdicts and raises

- Monochrome product marketing — declined (Persuade world, loses both axes). Raise kept: the accent is
  rationed; colour appears only where it carries a state or a series.
- Centre-rail reference setting — declined. Raise kept: every rule and glyph stroke drawn at one
  device pixel, crisp at every zoom.
- Labanotation score — declined. Raise kept: length is exact time; reset countdown bars are drawn to
  scale of the window they measure.
- Zoo guide map — declined. Raise kept: one geometry drives layout and state (the map's station
  positions are the same order as the table's rows).
- Streaming title wall — declined. Raise kept: focusing a station or row reveals its detail while the
  rest dims, without navigating away.
- Exposure-record zone sheets — competitive (holds product clarity: hatch density as load, crossed
  hatches as conflict). Raise kept: "no reading" is a hatch, never an empty fill, everywhere it appears.

## Unresolved

- Whether the terminal UI should adopt the station glyph vocabulary (out of this run's scope).
- Series palette for 8+ models to be validated with the dataviz validator when the chart is built.
