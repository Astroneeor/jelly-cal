# ADR-0005: Guest mode is the product; IndexedDB first, with a visible fallback

## Status
Accepted (stage 02). Contract in `src/adapters/ports.ts` (`ScheduleStore`).

## Context
SPEC: local IndexedDB guest mode always works; local JSON import and export. ACCEPTANCE: guest offline mode must survive an API outage; reload and export/import are in the E2E journey. F-09 and F-20 list storage being unavailable and malformed imports.

## Decision
- Every commit is written to IndexedDB (via pinned `idb`) before any network call. The UI never waits on sync.
- Stores: `schedules` (current `ScheduleDoc` by id), `revisions` (append-only, keyed `[id, revision]`), `meta`. A commit writes both in one transaction.
- If IndexedDB cannot be opened, the app runs on a memory store with `durability: 'memory-only'` and shows a persistent banner offering JSON export. It does not pretend to save.
- Export is the `ScheduleDoc` JSON with `schemaVersion`. Import validates structure and version, runs `checkScheduleInvariants` on the stored allocations, and only then writes, as a new revision so it can be undone. A file with a newer `schemaVersion` is refused with a message, not half-read.
- No analytics, no third-party requests, no remote fonts. The export contains only the user's schedule.
- Test data is synthetic (`src/fixtures`). No real calendars or personal data enter the repo.

## Consequences
- A guest who never signs in has the complete planner, and losing the network changes nothing they can see except the sync status.
- Clearing site data deletes guest schedules. The app says so where export is offered.
- `fake-indexeddb` is needed for unit tests of the store; the reload test runs in the real browser.
