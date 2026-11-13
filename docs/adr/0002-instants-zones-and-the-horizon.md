# ADR-0002: Instants plus IANA zone at the edge; the horizon is two instants

## Status
Accepted (stage 02).

## Context
SPEC: store dated events as instants plus zone; the daily solver uses a normalized horizon and handles 23 and 25 hour days; never subtract naive midnights. The audit found `Temporal` absent in Node 22 and found that `Intl.supportedValuesOf('timeZone')` omits valid aliases such as `Asia/Kolkata` and `UTC` (F-03).

## Decision
- Persisted times are UTC instants (ISO-8601 with `Z`) plus the IANA zone of the day.
- One module, `src/time/zone.ts`, owns all conversion, built on `Intl.DateTimeFormat` with two-pass offset resolution (the method already proven in `tests/unit/host-timezone.test.ts`). No date library and no Temporal polyfill for now; the surface is four functions and is cheaper to test than to import.
- A zone is valid if `new Intl.DateTimeFormat('en', { timeZone })` does not throw. List membership is never used.
- **Horizon** = `{ date, zone, startInstant, endInstant, lengthMin }`. `lengthMin` is the elapsed minutes between the instants, so a full spring-forward day is 1380 and a fall-back day is 1500. The solver only ever sees `lengthMin`.
- The user picks a day window as two local wall times (default 00:00 to 00:00 next day; the fixture uses 07:00 to 23:00). An end at or before the start means the next calendar day (**overnight horizon**). The day is filed under the start date. Maximum length 36 hours.
- **DST gap** (a wall time that does not exist): the time is moved forward by the size of the gap and the item is flagged for the user. **DST fold** (a wall time that occurs twice): the earlier instant is chosen when the user types a wall time; once stored as an instant it is unambiguous.
- Ribbon geometry is elapsed time. On a 25 hour day the repeated hour appears twice on the rail, with the offset shown.
- Labels are produced from the instant and the zone (`clockLabel` in the specimen already does this), never from `startMinuteOfDay + offset`.

## Consequences
- The solver needs no DST logic at all; DST is a property of the horizon length and of labels.
- Results depend on the runtime's tz database. Tests use explicit zones and fixed expected offsets (F-05), never the host zone.
- If a later need exceeds this module (recurrence rules, for example), a pinned `Temporal` polyfill can replace its internals without touching the solver or storage format.
