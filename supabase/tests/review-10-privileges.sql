-- Independent review (gate 4). [Now run by scripts/pgtest.sh after 10_rls.sql.]
-- How to run (one throwaway container, nothing published; do not run while pgtest.sh is running,
-- because pgtest.sh force-removes any container named jelly-timeline-pgtest):
--   docker run -d --pull never --name jt-review-pg --tmpfs /var/lib/postgresql/data \
--     -e POSTGRES_PASSWORD=throwaway postgres:16-alpine
--   (wait for pg_isready -U postgres inside it)
--   for f in supabase/tests/00_supabase_shim.sql supabase/tests/review-00-supabase-default-privileges.sql \
--            supabase/migrations/0001_jelly_timeline.sql supabase/tests/review-10-privileges.sql; do
--     docker exec -i jt-review-pg psql -v ON_ERROR_STOP=1 -q -U postgres < "$f" || break; done
--   docker rm -f jt-review-pg
-- Expected today: aborts at P1 (defect). Each block is a separate assertion; comment one out to see the next.
-- P0 (control, without review-00): run shim -> migration -> this file; P1 should then pass, P2/P3 still fail.

\set ON_ERROR_STOP 1
create schema if not exists jt_review;
create or replace function jt_review.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'REVIEW FAIL: %', msg; end if; end $$;
grant usage on schema jt_review to authenticated;
grant execute on function jt_review.ok(boolean, text) to authenticated;

-- P1. authenticated must hold only select/insert/update/delete (select/insert on schedule_revisions).
-- With Supabase default privileges, `grant select, insert, update, delete` does not remove TRUNCATE,
-- REFERENCES, TRIGGER (nor UPDATE/DELETE on schedule_revisions). TRUNCATE is not subject to RLS.
do $$
declare t text; p text;
begin
  foreach t in array array['profiles','schedules','anchors','tasks','task_allocations','schedule_revisions'] loop
    foreach p in array array['TRUNCATE','REFERENCES','TRIGGER'] loop
      perform jt_review.ok(not has_table_privilege('authenticated', 'public.' || t, p), 'authenticated holds ' || p || ' on ' || t);
    end loop;
  end loop;
  perform jt_review.ok(not has_table_privilege('authenticated', 'public.schedule_revisions', 'UPDATE'), 'authenticated holds UPDATE on schedule_revisions (append-only rests on RLS alone)');
end $$;

-- P1b. Behavioural: user B can wipe user A's schedule with TRUNCATE (RLS does not apply). Rolled back.
begin;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', true);
set local role authenticated;
select jt_review.ok(
  public.commit_schedule('day-2026-11-12', 0, jsonb_build_object(
    'schemaVersion', 1, 'id', 'day-2026-11-12', 'revision', 1,
    'horizon', jsonb_build_object('date','2026-11-12','zone','UTC','startInstant','2026-11-12T00:00:00Z','endInstant','2026-11-13T00:00:00Z','lengthMin',1440),
    'mode','target','breakFloorMin',0,'anchors','[]'::jsonb,'tasks','[]'::jsonb,'allocations','[]'::jsonb))->>'status' = 'accepted', 'A commit');
select set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', true);
do $$
declare state text := null;
begin
  begin truncate public.schedules cascade; exception when others then state := sqlstate; end;
  perform jt_review.ok(state = '42501', 'user B could TRUNCATE schedules (all owners) (got ' || coalesce(state, 'no error') || ')');
end $$;
rollback;

-- P2. The optimistic revision check is the only sanctioned write path, but the grants let an owner
-- rewrite schedules.revision/doc directly (bypassing commit_schedule validation and the base check).
begin;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', true);
set local role authenticated;
select public.commit_schedule('day-2026-11-12', 0, jsonb_build_object(
    'schemaVersion', 1, 'id', 'day-2026-11-12', 'revision', 1,
    'horizon', jsonb_build_object('date','2026-11-12','zone','UTC','startInstant','2026-11-12T00:00:00Z','endInstant','2026-11-13T00:00:00Z','lengthMin',1440),
    'mode','target','breakFloorMin',0,'anchors','[]'::jsonb,'tasks','[]'::jsonb,'allocations','[]'::jsonb));
do $$
declare state text := null; hit integer := 0;
begin
  begin
    update public.schedules set revision = 1, doc = '{"not":"a schedule"}'::jsonb where id = 'day-2026-11-12';
    get diagnostics hit = row_count;
  exception when others then state := sqlstate; end;
  perform jt_review.ok(hit = 0, 'owner rewrote schedules.doc directly, bypassing commit_schedule (state ' || coalesce(state, 'none') || ')');
end $$;
rollback;

-- P3. An owner who inserts a future schedule_revisions row makes every later commit_schedule raise
-- (unhandled unique_violation) instead of returning a status: sync for that day is wedged.
begin;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', true);
set local role authenticated;
select public.commit_schedule('day-2026-11-12', 0, jsonb_build_object(
    'schemaVersion', 1, 'id', 'day-2026-11-12', 'revision', 1,
    'horizon', jsonb_build_object('date','2026-11-12','zone','UTC','startInstant','2026-11-12T00:00:00Z','endInstant','2026-11-13T00:00:00Z','lengthMin',1440),
    'mode','target','breakFloorMin',0,'anchors','[]'::jsonb,'tasks','[]'::jsonb,'allocations','[]'::jsonb));
-- [coder fix P1/P2: owners no longer hold INSERT on schedule_revisions (commit_schedule, SECURITY DEFINER, is the
--  only writer). If the owner's insert is refused (42501), the same forged row is planted as the table owner, so the
--  assertion below about commit_schedule's handling still runs. Any other outcome fails.]
do $$
declare state text := null;
begin
  begin insert into public.schedule_revisions (schedule_id, revision, doc) values ('day-2026-11-12', 2, '{}'::jsonb);
  exception when others then state := sqlstate; end;
  perform jt_review.ok(state is null or state = '42501', 'forging a revision row failed oddly: ' || coalesce(state, ''));
  perform set_config('jt_review.planted', case when state is null then 'owner' else 'refused' end, true);
end $$;
reset role;
insert into public.schedule_revisions (owner_id, schedule_id, revision, doc)
select 'aaaaaaaa-0000-0000-0000-00000000000a', 'day-2026-11-12', 2, '{}'::jsonb where current_setting('jt_review.planted') = 'refused';
set local role authenticated;
do $$
declare state text := null; r jsonb;
begin
  begin
    r := public.commit_schedule('day-2026-11-12', 1, (select doc from public.schedules where id = 'day-2026-11-12'));
  exception when others then state := sqlstate; end;
  perform jt_review.ok(state is null, 'commit_schedule raised ' || coalesce(state, '') || ' after a forged revision row instead of returning a status');
end $$;
rollback;

select 'REVIEW PRIVILEGE CHECKS PASSED';
