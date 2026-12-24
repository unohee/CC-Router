# Fallback load balancing: simulation

When most seats are spent, the pool used to run the last one flat out, then send
**everything** (the main conversation included) to the fallback until a seat
reset. The spill planner (`src/proxy/spill-planner.ts`) instead holds Claude's
spend to what the seats can carry until they refill, and moves whole sessions
to Ollama ahead of the wall, lowest priority first (haiku and anything marked
low, then sonnet, then opus; frontier is never moved).

## Method

`src/__tests__/fallback/sim.ts` runs a week in five-minute steps and drives the
router's own `SpillPlanner` and `decideOllamaFallback`. Seats, demand and
prices are synthetic (`fallback/scenarios.ts`): seat-N with relative sizes,
demand as a multiple of the pool's weekly supply on a workday curve, sessions
with lognormal intensity, a 200K-token prefix rewrite per provider switch.
Figures below are the mean of six seeds.

Policies:

- **reactive**: today's behaviour. Claude until no seat can serve, then Ollama,
  then OpenGateway, then the client waits on a 429.
- **planner**: the spill planner, frontier protected (the shipped default).
- **planner-keep-opus**: the planner with frontier and opus protected.

The existing 5-hour spill (`ollamaFallback.spill` / governor stage 3) scored
the same as reactive everywhere except `five-hour`: it never fires on a seat
that reports no 5-hour window.

Columns: share of each class's demand Claude served (frontier/opus/sonnet/haiku);
**dark** = hours no seat could serve; **F-off** = hours some frontier demand
was off Claude; **wait** = hours some demand went unserved; fallback spend.

| scenario | policy | F / O / S / H on Claude | dark | F-off | wait | Ollama $ |
|---|---|---|---|---|---|---|
| healthy | all three | 100 / 100 / 100 / 100 | 0 | 0 | 0 | 0 |
| deficit-week | reactive | 80 / 79 / 78 / 83 | 28.1 | 17.5 | 1.4 | 204 |
| | planner | **96** / 80 / 65 / 59 | **2.7** | **1.9** | 2.2 | 210 |
| | keep-opus | 88 / 88 / 49 / 46 | 12.8 | 7.4 | 1.7 | 207 |
| one-seat-left | reactive | 67 / 66 / 67 / 60 | 53.3 | 39.4 | 19.6 | 220 |
| | planner | **89** / 66 / 54 / 50 | **22.2** | **15.2** | 21.5 | 220 |
| | keep-opus | 77 / 75 / 41 / 39 | 42.4 | 30.8 | 19.8 | 220 |
| all-spent | reactive | 65 / 63 / 65 / 67 | 59.3 | 39.9 | 25.5 | 220 |
| | planner | **85** / 63 / 52 / 59 | **31.8** | **20.6** | 26.2 | 220 |
| burst-day | reactive | 77 / 72 / 71 / 77 | 43.7 | 25.4 | 13.3 | 219 |
| | planner | **94** / 73 / 61 / 65 | **15.2** | **8.5** | 14.6 | 220 |
| ollama-outage | reactive | 67 / 72 / 67 / 55 | 54.4 | 32.7 | 14.3 | 214 |
| | planner | **93** / 69 / 55 / 39 | **16.4** | **9.0** | 15.2 | 220 |
| credit-low | reactive | 61 / 65 / 71 / 67 | 55.0 | 38.3 | 53.4 | 7 |
| | planner | 61 / 65 / 70 / 67 | 54.5 | 38.0 | 53.6 | 9 |
| large-context | reactive | 71 / 66 / 58 / 59 | 59.5 | 40.8 | 50.1 | 210 |
| | planner | **89** / 64 / 49 / 48 | **23.2** | **14.6** | **23.3** | 218 |
| seat-loss | reactive | 82 / 81 / 76 / 77 | 32.7 | 25.5 | 5.1 | 172 |
| | planner | **98** / 80 / 67 / 70 | **5.7** | **3.7** | 5.5 | 178 |
| five-hour | all three | 98 / 95 / 96 / 96 | 2.2 | 1.4 | 0 | 38 |
| forecast-low | reactive | 61 / 60 / 59 / 66 | 68.6 | 49.7 | 36.2 | 220 |
| | planner | **78** / 60 / 53 / 44 | **37.9** | **27.8** | 37.6 | 220 |
| forecast-high | all three | 100 / 100 / 100 / 100 | 0 | 0 | 0 | 0 |
| quiet-after-reset | all three | 100 / 100 / 100 / 100 | 0 | 0 | 0 | 0 |

## Findings

1. **Where it helps.** Whenever the pool is short before its next refills, the
   planner keeps frontier on Claude 16–26 points more often and cuts the hours
   the whole pool is dark by 45–90%. Opus keeps about the same share of Claude
   either way (the seats hold what they hold); the difference is that it is
   spread instead of lost in long outages.
2. **Where it does nothing.** With room in the seats (`healthy`,
   `quiet-after-reset`), a short 5-hour squeeze (`five-hour`) or a forecast
   that only runs high (`forecast-high`), it never spills.
3. **The cost.** Sessions switch provider more often (0.2–0.3 switches per
   session against 0.05–0.09) and sonnet/haiku land on the fallback earlier.
   The planner strands no more quota at resets than reactive does.
4. **When both pools are short.** `credit-low` and the tail of
   `one-seat-left`: the seats and the fallback credit together hold less than
   the demand, and about the same hours of 429 waiting remain under every
   policy. Routing decides who waits, not whether; only more capacity or less
   demand changes that. While the fallback cannot take sessions (no key, daily
   budget spent, balance gone) the planner spills nothing, so sessions are not
   moved out only to bounce back.
5. **OpenGateway** is never a spill target, only the outage fallback, so its
   small balance is kept for real outages.
6. **Session granularity.** With only ten or so sessions open, moving one
   moves a tenth of the spend. The planner therefore targets an absolute
   Claude spend rate measured from each session's recent spend, rather than a
   fraction of sessions, and moves the busiest session of the lowest class
   first; it also cancels a constant forecast bias out of the target.

7. **When to start.** Spilling used to start once the seats held under 95% of
   the forecast. It now starts under 70% and stops at 80%: frontier and the
   dark hours come out the same within noise, `forecast-high` no longer spends
   $49 for nothing, and a moderate deficit no longer sends sessions away, and
   the fallback's credit with them, while every seat is open. Observed live on
   2026-12-24: five open seats, a share of 0.84, and the fallback's prepaid
   credit draining days before the wall it was kept for.
8. **Bringing sessions back.** The return pass used to stop at the first
   session too busy for the room, so one large opus session kept every smaller
   one away while Claude ran a third under its target. It now passes over that
   session, and fills Claude to the band's lower edge rather than to the
   target: filled to the target, sessions bounce straight back out (0.39
   switches per session against 0.28 in `one-seat-left`, over twelve seeds).

## Running it

```
npx vitest run src/__tests__/fallback-sim.test.ts src/__tests__/spill-planner.test.ts
```

## Configuration

```json
"routing": { "spillPlanner": { "enabled": true, "enforce": true } }
```

Optional: `protect` (default `["frontier"]`), `horizonHours` (168),
`startBelow` / `stopAbove` (0.7 / 0.8, the seats' share of the forecast at
which spilling starts and stops), `band` (0.1), `movesPerMinute` (2).
`/cc-router/health` reports the planner under `spillPlanner`: the binding
reset, the Claude spend target against the actual, sessions per lane and
class, moves, and `waiting`: the busiest sessions on the fallback and whether
each fits the room left on Claude. A seat counts as supply only up to its
account's `weeklyLimitPercent`.
