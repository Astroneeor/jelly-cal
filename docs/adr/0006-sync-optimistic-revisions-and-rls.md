# ADR-0006: Opt-in sync through Supabase with optimistic revision checks

## Status
Accepted as design (stage 02). Cannot be verified against a real Supabase project on this host: no credentials (F-14).

## Context
SPEC backend: tables `profiles`, `schedules`, `anchors`, `tasks`, `task_allocations`, `schedule_revisions`; every row scoped to `owner_id`; optimistic revision checks; never last-write-wins silently; two-user RLS isolation tests. DEPLOYMENT: key-optional, same build with and without keys; only the public key in the bundle; RLS mandatory.

## Decision
- The sync adapter is chosen at runtime: `SupabaseSync` when `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are present, otherwise `NullSync` (`state() === 'disabled'`). Both are in the one bundle. Those two values are public by design; nothing else is given a `VITE_` name.
- Schema: the six tables, each with `owner_id uuid not null default auth.uid()`, RLS enabled and forced, and one policy per operation of the form `owner_id = (select auth.uid())`. Child tables also check that their parent schedule has the same owner. No `anon` grants. Amended in QA 04: every table first gets `revoke all ... from anon, authenticated, public` (a stock Supabase project's default privileges otherwise leave TRUNCATE/REFERENCES/TRIGGER, and TRUNCATE ignores RLS); owners keep direct write only on `profiles`, and schedule tables plus `schedule_revisions` are read-only to them.
- Writes go through one function, `commit_schedule(p_schedule_id, p_base_revision, p_doc jsonb)`, `security definer` with an empty `search_path` (amended in QA 04: with invoker, anything the function writes the owner could also write directly, bypassing validation and the revision check; the owner is taken only from `auth.uid()`, and EXECUTE is granted only to `authenticated`), in one transaction:
  `update schedules set revision = revision + 1 … where id = p_schedule_id and revision = p_base_revision`. Zero rows updated means the base is stale: the function returns the current server document and changes nothing. Otherwise it replaces the child rows and appends to `schedule_revisions`.
- The function validates `p_doc` before writing: schema version, array sizes (at most 200 anchors and 500 tasks per day), integer minute ranges, `start < end`, title length. Tables repeat the range rules as `CHECK` constraints. A document that fails is rejected with a reason; nothing is stored.
- The device records the server revision it last pulled or had accepted (`ScheduleStore.getSyncBase` / `setSyncBase`), separately from the local `ScheduleDoc.revision`. That stored value is the `p_base_revision` of the next push. Amended in QA 04: the base is keyed by signed-in account and day, so a different account on the same device pushes with base 0 (create-or-conflict), never with another account's base.
- The client maps a stale base to `PushOutcome.conflict`. The UI then shows both versions and the user chooses "keep mine", "take theirs" or exports first. Until they choose, local edits continue and stay local.
- Migrations are plain SQL in `supabase/migrations`, transactional, each with a tested rollback script.
- Tests run on a disposable `postgres:16-alpine` container named `jelly-timeline-pgtest`, unpublished port, with a small shim creating the `authenticated` role and `auth.uid()` from a session setting (F-13). Two users, every table, every operation.
- The Google Calendar adapter is present and disabled (`enabled: false`, with a reason string). No OAuth token is stored anywhere in this build.

## Consequences
- Conflicts are per day document, not per field. Two devices editing different tasks on the same day still conflict. This is deliberate: a merged schedule nobody solved could break invariants.
- The shim proves policy logic, not Supabase's real auth, API exposure or storage. Staging verification stays listed as unverified until credentials exist.
- Rate limiting is a Supabase and Cloudflare setting, delivered as documented configuration and unverified until applied.
- A custom API server is not needed for this scope (ADR-0007).
