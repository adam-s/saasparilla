# Temporal defect classes, specimens and engine facts

Companion to [red-team-temporal](../skills/red-team-temporal/SKILL.md), ported
from callbench's. Classes marked † were found HERE on 2026-08-13.

## Instant versus calendar date

1. † A calendar date sliced out of a UTC instant (`toISOString().slice(0,10)`)
   rather than resolved in the zone that owns the day. Every evening instant
   lands a day late west of Greenwich.
2. † A zone read from the PROCESS rather than from the product's setting. Any
   conversion that consults the host is wrong on every host but one, silently.
3. † A timestamp string with no offset. V8 reads it as LOCAL, Python as UTC —
   the same string, four hours apart, no error either side.
4. A guard that admits the case it exists for: ask what else the pattern matches.
5. `NaN` comparisons that pass. `Date.parse` returns `NaN`, and every comparison
   against `NaN` is false, so the guard accepts what it must refuse.

## DST, offsets, day length

6. A day assumed to be 24 hours. `+86_400_000` is wrong twice a year: 23 hours
   on spring-forward, 25 on fall-back.
7. An offset treated as a property of a ZONE. It is a property of an INSTANT —
   `America/New_York` is −05:00 in January and −04:00 in July.
8. † A local midnight that does not exist, or happens twice. Santiago shifts AT
   00:00, so two-pass offset arithmetic converges onto the previous day and
   leaves an hour belonging to no date.
9. A zone abbreviation, not an IANA name: `CST` is three zones, `EST` a fixed −05:00.
10. Auditing only northern, whole-hour zones.

## Precision, ties, ordering

11. Milliseconds against microseconds. A JS `Date` truncates what `timestamptz`
    stores; a truncated KEYSET CURSOR skips every row between it and the real one.
12. Two spellings of one moment: Postgres trims trailing zeros, `toISOString`
    pads — unequal about one time in ten.
13. Timestamps assumed unique or monotonic. `now()` is TRANSACTION time, so rows
    written together share it exactly; ordering needs a TOTAL order.
14. `now()` where `clock_timestamp()` was meant, or the reverse.
15. † A stored calendar date disagreeing with its instant — two writers of one
    fact. Recompute the date from the instant in that row's zone and diff.

## Durations, measurement, provenance

16. A duration measured with `Date.now()` (steppable, can run BACKWARDS) rather
    than `performance.now()`.
17. A figure measuring a different clock than it claims.
18. An unmeasured value guessed rather than abstained: absent must mean
    INCONCLUSIVE, never zero and never a pass.
19. A clock read reaching a cache key or hashed artifact, so the same input
    grades differently on a second run.
20. A duration whose unit is not in its name; a timestamp used as an identifier.
21. **Available-at against occurred-at.** Where a row's event time and the time
    we could first KNOW it differ (ingest lag, backfill), grouping by one while
    filtering by the other moves numbers retroactively. Ask which each query means.

## Tests that cannot see any of it

22. † Fixtures only on ordinary instants — midday, mid-month, the host's zone.
23. † An oracle that builds its expected value by calling the code under test.
    A verifier sharing code with the system cannot detect bugs in the shared path.
24. † A test whose expected value was computed in the host's zone, so moving the
    host moves both sides together and it passes everywhere, proving nothing.
25. † A suite that has only ever run under one `TZ`.

## Specimens — an input not on a boundary is not evidence

| Boundary | Specimen |
| --- | --- |
| Evening west of UTC | `2026-08-14T01:30:00Z` in `America/New_York` → the **13th** |
| Spring forward / fall back | `2026-03-08` / `2026-11-01` in `America/New_York` — 23h and 25h days |
| Southern, inverted DST | `America/Santiago`, `Pacific/Auckland` |
| Local midnight that does not exist | `America/Santiago` on `2026-09-06` |
| No DST at all | `America/Phoenix`, `Asia/Tokyo` |
| Non-whole-hour offset | `Asia/Kathmandu` (+05:45), `Australia/Eucla` (+08:45) |
| Half-hour DST shift | `Australia/Lord_Howe` (+10:30) |
| Extremes, never the same day | `Pacific/Kiritimati` (+14), `Pacific/Niue` (−11) |
| Edges of a day / year | `00:00:00`, `23:59:59`, `12-31T23:59:59`, a leap day |
| Sub-second | six fractional digits; a fraction ending in `0`; none |
| Format near-misses | offsetless; bare date; `T` vs space; `+00` vs `Z`; `2026/08/12` |
| Ties | several rows written in ONE transaction |

## Engine facts — confirm, never assume

Asserting one of these from memory is the failure this skill exists to catch.

- `hour12: false` can yield hour `24`, which parses as the next day. `hourCycle:
  "h23"` pins midnight to `00`. Engines differ.
- A locale's output shape is an ICU detail, not a contract. `formatToParts` with
  named parts is the stable form.
- `new Date(string)` is specified only for ISO-8601; everything else is
  implementation-defined, and date-only versus date-time strings have been read
  in different zones by the same engine.
- `now()` is `transaction_timestamp()`, frozen for the transaction;
  `clock_timestamp()` advances during it.
- `AT TIME ZONE` on a `date` converts it at the start of that day **in the
  session's zone** — rarely what the caller meant. († the digest bug.)
- `performance.now()` is monotonic; `Date.now()` is not.
- tzdata changes, including retroactively. An offset embedded in a fixture goes
  wrong with nothing in the repo changing.
