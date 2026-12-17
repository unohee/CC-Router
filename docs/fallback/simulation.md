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
| | planner | **96** / 81 / 59 / 45 | **3.1** | **2.2** | 2.6 | 219 |
| | keep-opus | 92 / 92 / 36 / 26 | 9.2 | 6.0 | 2.0 | 208 |
| one-seat-left | reactive | 67 / 66 / 67 / 60 | 53.3 | 39.4 | 19.6 | 220 |
| | planner | **89** / 67 / 50 / 46 | **22.7** | **15.6** | 22.0 | 220 |
| | keep-opus | 77 / 74 / 42 / 37 | 42.6 | 30.9 | 19.8 | 220 |
| all-spent | reactive | 65 / 63 / 65 / 67 | 59.3 | 39.9 | 25.5 | 220 |
| | planner | **85** / 64 / 51 / 56 | **32.0** | **20.8** | 26.5 | 220 |
| burst-day | reactive | 77 / 72 / 71 / 77 | 43.7 | 25.4 | 13.3 | 219 |
| | planner | **94** / 76 / 53 / 61 | **15.0** | **8.3** | 14.2 | 220 |
| ollama-outage | reactive | 67 / 72 / 67 / 55 | 54.4 | 32.7 | 14.3 | 214 |
| | planner | **93** / 70 / 53 / 37 | **16.8** | **9.4** | 15.7 | 220 |
| credit-low | reactive | 61 / 65 / 71 / 67 | 55.0 | 38.3 | 53.4 | 7 |
| | planner | 61 / 65 / 70 / 67 | 54.5 | 38.0 | 53.6 | 10 |
| large-context | reactive | 71 / 66 / 58 / 59 | 59.5 | 40.8 | 50.1 | 210 |
| | planner | **89** / 64 / 47 / 45 | **23.3** | **14.7** | **23.5** | 220 |
| seat-loss | reactive | 82 / 81 / 76 / 77 | 32.7 | 25.5 | 5.1 | 172 |
| | planner | **98** / 79 / 59 / 51 | **6.2** | **4.0** | 5.8 | 202 |
| five-hour | all three | 98 / 95 / 96 / 96 | 2.2 | 1.4 | 0 | 38 |
| forecast-low | reactive | 61 / 60 / 59 / 66 | 68.6 | 49.7 | 36.2 | 220 |
| | planner | **78** / 60 / 49 / 42 | **37.9** | **27.9** | 37.5 | 220 |
| forecast-high | reactive | 100 / 100 / 100 / 100 | 0 | 0 | 0 | 0 |
| | planner | 100 / 96 / 83 / 73 | 0 | 0 | 0 | 49 |
| quiet-after-reset | all three | 100 / 100 / 100 / 100 | 0 | 0 | 0 | 0 |

## Findings

1. **Where it helps.** Whenever the pool is short before its next refills, the
   planner keeps frontier on Claude 17–31 points more often and cuts the hours
   the whole pool is dark by 45–90%. Opus keeps about the same share of Claude
   either way (the seats hold what they hold); the difference is that it is
   spread instead of lost in long outages.
2. **Where it does nothing.** With room in the seats (`healthy`,
   `quiet-after-reset`) or a short 5-hour squeeze (`five-hour`), it never
   spills.
3. **The cost.** Sessions switch provider more often (about 0.3 switches per
   session against 0.07–0.09) and sonnet/haiku land on the fallback earlier.
   An over-high forecast (`forecast-high`) spills some sonnet needlessly ($49
   here); stranding at resets stays at zero in every scenario.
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

## Running it

```
npx vitest run src/__tests__/fallback-sim.test.ts src/__tests__/spill-planner.test.ts
```

## Configuration

```json
"routing": { "spillPlanner": { "enabled": true, "enforce": true } }
```

Optional: `protect` (default `["frontier"]`), `horizonHours` (168),
`startBelow` / `stopAbove` (0.95 / 0.98, the seats' share of the forecast at
which spilling starts and stops), `band` (0.1), `movesPerMinute` (2).
`/cc-router/health` reports the planner under `spillPlanner`: the binding
reset, the Claude spend target against the actual, sessions per lane and
class, and moves.
