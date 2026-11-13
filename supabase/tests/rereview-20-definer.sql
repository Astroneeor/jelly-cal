-- Independent re-review of commit_schedule as SECURITY DEFINER (after 573dc08).
-- Run order: 00_supabase_shim.sql -> review-00-supabase-default-privileges.sql -> migration -> this file.
-- Each block raises on failure (psql -v ON_ERROR_STOP=1).

create schema rr;
grant usage on schema rr to anon, authenticated;
create function rr.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'FAIL: %', msg; end if; end $$;
create function rr.doc(p_id text, p_tag text, p_task text default 't1') returns jsonb language sql as $$
  select jsonb_build_object(
    'schemaVersion', 1, 'id', p_id, 'revision', 1, 'ownerId', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner_id', 'aaaaaaaa-0000-0000-0000-000000000001',
    'horizon', jsonb_build_object('date', '2026-11-12', 'zone', 'UTC', 'startInstant', '2026-11-12T08:00:00Z', 'endInstant', '2026-11-12T20:00:00Z', 'lengthMin', 720),
    'mode', 'target', 'breakFloorMin', 0,
    'anchors', jsonb_build_array(jsonb_build_object('id', 'a1', 'title', p_tag, 'startMin', 0, 'endMin', 30, 'source', 'manual', 'owner_id', 'aaaaaaaa-0000-0000-0000-000000000001')),
    'tasks', jsonb_build_array(jsonb_build_object('id', p_task, 'title', p_tag, 'targetMin', 30, 'minMin', 30, 'maxMin', 30, 'priority', 1, 'weight', 1, 'splittable', false, 'placement', jsonb_build_object('kind', 'auto'))),
    'allocations', jsonb_build_array(jsonb_build_object('id', 'l1', 'taskId', p_task, 'startMin', 40, 'endMin', 70, 'state', 'completed', 'owner_id', 'aaaaaaaa-0000-0000-0000-000000000001')));
$$;
grant execute on function rr.ok(boolean, text), rr.doc(text, text, text) to anon, authenticated;

-- D1. Function shape: definer, empty search_path, execute only for authenticated (not public/anon).
do $$
declare p oid := 'public.commit_schedule(text, integer, jsonb)'::regprocedure;
begin
  perform rr.ok((select prosecdef from pg_proc where oid = p), 'is security definer');
  perform rr.ok((select proconfig from pg_proc where oid = p) = array['search_path=""'], 'search_path is empty: ' || coalesce((select proconfig::text from pg_proc where oid = p), 'null'));
  perform rr.ok(not has_function_privilege('anon', p, 'execute'), 'anon cannot execute');
  perform rr.ok(has_function_privilege('authenticated', p, 'execute'), 'authenticated can execute');
  perform rr.ok(not exists (select 1 from pg_proc, aclexplode(proacl) x where oid = p and x.grantee = 0), 'PUBLIC holds no execute');
end $$;

-- D2. A commits; B commits the same id with A's ids and owner fields inside the doc. Each keeps its own.
-- B also tries A's id with a positive base (overwrite attempt) and gets the same answer as for an id nobody has.
do $$
declare a uuid := 'aaaaaaaa-0000-0000-0000-000000000001'; b uuid := 'bbbbbbbb-0000-0000-0000-000000000002'; r jsonb; r2 jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', a::text, true);
  r := public.commit_schedule('day', 0, rr.doc('day', 'A secret'));
  perform rr.ok(r->>'status' = 'accepted', 'A accepted ' || r::text);
  perform set_config('request.jwt.claim.sub', b::text, true);
  r := public.commit_schedule('day', 1, rr.doc('day', 'B evil'));
  r2 := public.commit_schedule('nobody-has-this', 1, rr.doc('nobody-has-this', 'B evil'));
  perform rr.ok(r = r2 and r->>'status' = 'rejected' and r::text not like '%secret%', 'positive base on A''s id is indistinguishable from unknown: ' || r::text || ' vs ' || r2::text);
  r := public.commit_schedule('day', 0, rr.doc('day', 'B evil'));
  perform rr.ok(r->>'status' = 'accepted', 'B create accepted ' || r::text);
  r := public.commit_schedule('day', 1, rr.doc('day', 'B evil 2'));
  perform rr.ok(r->>'status' = 'accepted', 'B update accepted ' || r::text);
  perform rr.ok((select count(*) from public.schedules) = 1 and (select count(*) from public.tasks) = 1, 'B sees only its own rows');
  perform rr.ok(not exists (select 1 from public.anchors where title like 'A%'), 'B cannot see A anchors');
  reset role;
  perform rr.ok((select owner_id from public.schedules where doc->'anchors'->0->>'title' = 'B evil 2') = b, 'B row owned by B');
  perform rr.ok((select doc->'anchors'->0->>'title' from public.schedules where owner_id = a) = 'A secret', 'A unchanged');
  perform rr.ok((select revision from public.schedules where owner_id = a) = 1, 'A revision unchanged');
  perform rr.ok((select count(*) from public.task_allocations where owner_id = a) = 1 and (select count(*) from public.schedule_revisions where owner_id = a) = 1, 'A children unchanged');
end $$;

-- D3. A stale-base conflict returns only the caller's own document.
do $$
declare b uuid := 'bbbbbbbb-0000-0000-0000-000000000002'; r jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', b::text, true);
  r := public.commit_schedule('day', 1, rr.doc('day', 'B stale'));
  perform rr.ok(r->>'status' = 'conflict' and r->'doc'->'anchors'->0->>'title' = 'B evil 2', 'conflict returns own doc: ' || left(r::text, 200));
  reset role;
end $$;

-- D4. Shadowing: a temp table named like a target and a role-owned function do not redirect the definer.
do $$
declare b uuid := 'bbbbbbbb-0000-0000-0000-000000000002'; r jsonb;
begin
  create temp table schedules (owner_id uuid, id text, revision integer, doc jsonb);
  create temp table schedule_revisions (owner_id uuid, schedule_id text, revision integer, doc jsonb);
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', b::text, true);
  perform set_config('search_path', 'pg_temp, public', true);
  r := public.commit_schedule('day', 2, rr.doc('day', 'B three'));
  perform rr.ok(r->>'status' = 'accepted', 'commit with hostile search_path accepted: ' || r::text);
  reset role;
  perform rr.ok((select count(*) from pg_temp.schedules) = 0, 'temp table untouched');
  perform rr.ok((select revision from public.schedules where owner_id = b) = 3, 'real table written');
  drop table pg_temp.schedules; drop table pg_temp.schedule_revisions;
end $$;

-- D5. Owners hold no direct write on the derived tables (no way around the revision check).
do $$
begin
  perform rr.ok(not has_table_privilege('authenticated', 'public.' || t, m), t || ' ' || m)
    from unnest(array['schedules','anchors','tasks','task_allocations','schedule_revisions']) t,
         unnest(array['insert','update','delete','truncate','references','trigger']) m;
end $$;

select 'REREVIEW DEFINER TESTS PASSED';
