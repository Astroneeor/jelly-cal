-- Two-user RLS isolation tests for supabase/migrations/0001_jelly_timeline.sql (F-10, F-11).
-- Runs as postgres via psql with ON_ERROR_STOP; any failed assertion raises and aborts the run.
-- Users are switched with `set local role authenticated` + request.jwt.claim.sub, as in the shim.

create schema jt_test;
grant usage on schema jt_test to anon, authenticated;

-- Counts assertions in a session-level setting and raises on failure.
create function jt_test.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is not true then
    raise exception 'FAIL: %', msg;
  end if;
  perform set_config('jt.n', (coalesce(nullif(current_setting('jt.n', true), ''), '0')::integer + 1)::text, false);
end $$;

create function jt_test.n(t text) returns integer language plpgsql as $$
declare c integer;
begin
  execute format('select count(*)::integer from public.%I', t) into c;
  return c;
end $$;

-- A synthetic, valid ScheduleDoc. p_anchors anchors; two tasks; two allocations.
create function jt_test.doc(p_id text, p_anchors integer default 2, p_mode text default 'proportional', p_tag text default 'A')
returns jsonb language sql as $$
  select jsonb_build_object(
    'schemaVersion', 1, 'id', p_id, 'revision', 99,
    'horizon', jsonb_build_object('date', '2026-11-12', 'zone', 'America/Toronto',
               'startInstant', '2026-11-12T12:00:00Z', 'endInstant', '2026-11-13T04:00:00Z', 'lengthMin', 960),
    'mode', p_mode, 'breakFloorMin', 5,
    'anchors', coalesce((select jsonb_agg(jsonb_build_object('id', 'a' || i, 'title', p_tag || ' anchor ' || i,
                 'startMin', i * 4, 'endMin', i * 4 + 2, 'source', 'manual') order by i)
               from generate_series(1, p_anchors) i), '[]'::jsonb),
    'tasks', jsonb_build_array(
      jsonb_build_object('id', 't1', 'title', p_tag || ' task one', 'targetMin', 60, 'minMin', 30, 'maxMin', 90,
        'priority', 1, 'weight', 5, 'splittable', true, 'minChunkMin', 15, 'placement', jsonb_build_object('kind', 'auto')),
      jsonb_build_object('id', 't2', 'title', p_tag || ' task two', 'targetMin', 30, 'minMin', 20, 'maxMin', 40,
        'priority', 2, 'weight', 1, 'splittable', false, 'after', jsonb_build_array('t1'),
        'placement', jsonb_build_object('kind', 'gaps', 'gapIds', jsonb_build_array('gap:start:a1')))),
    'allocations', jsonb_build_array(
      jsonb_build_object('id', 'al1', 'taskId', 't1', 'startMin', 100, 'endMin', 160, 'state', 'planned'),
      jsonb_build_object('id', 'al2', 'taskId', 't2', 'startMin', 200, 'endMin', 230, 'state', 'frozen')));
$$;
grant execute on function jt_test.ok(boolean, text), jt_test.n(text), jt_test.doc(text, integer, text, text) to anon, authenticated;

-- 1. A commits a new schedule and sees everything it owns.
do $$
declare
  a constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  r jsonb; t text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', a::text, true);
  r := public.commit_schedule('sched-1', 0, jt_test.doc('sched-1', 2, 'proportional', 'A'));
  perform jt_test.ok(r->>'status' = 'accepted', 'A first commit accepted: ' || r::text);
  perform jt_test.ok((r->>'revision')::int = 1, 'A first commit is revision 1');
  perform jt_test.ok(jt_test.n('schedules') = 1, 'A sees its schedule');
  perform jt_test.ok(jt_test.n('anchors') = 2, 'A sees 2 anchors');
  perform jt_test.ok(jt_test.n('tasks') = 2, 'A sees 2 tasks');
  perform jt_test.ok(jt_test.n('task_allocations') = 2, 'A sees 2 allocations');
  perform jt_test.ok(jt_test.n('schedule_revisions') = 1, 'A sees 1 revision row');
  perform jt_test.ok((select doc->>'revision' from public.schedules where id = 'sched-1') = '1', 'stored doc carries the server revision, not the client one');
  insert into public.profiles (display_zone, default_mode) values ('America/Toronto', 'target');
  perform jt_test.ok(jt_test.n('profiles') = 1, 'A sees its own profile');
  perform jt_test.ok((select owner_id from public.profiles) = a, 'owner_id defaults to auth.uid()');
  reset role;
  foreach t in array array['profiles','schedules','anchors','tasks','task_allocations','schedule_revisions'] loop
    perform jt_test.ok(jt_test.n(t) >= 1, 'baseline: ' || t || ' has rows for A (seen as superuser)');
  end loop;
end $$;

-- 2. B sees zero rows of A in every table.
do $$
declare
  b constant uuid := 'bbbbbbbb-0000-0000-0000-000000000002';
  t text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', b::text, true);
  foreach t in array array['profiles','schedules','anchors','tasks','task_allocations','schedule_revisions'] loop
    perform jt_test.ok(jt_test.n(t) = 0, 'B sees zero rows in ' || t);
  end loop;
  perform jt_test.ok((select count(*) from public.schedules where id = 'sched-1') = 0, 'B cannot select A schedule by id');
  reset role;
end $$;

-- 3. B cannot update or delete A's rows (0 rows affected, or the privilege itself is missing).
do $$
declare
  b constant uuid := 'bbbbbbbb-0000-0000-0000-000000000002';
  t text; rows_hit integer; blocked boolean;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', b::text, true);
  foreach t in array array['profiles','schedules','anchors','tasks','task_allocations','schedule_revisions'] loop
    rows_hit := 0; blocked := false;
    begin
      execute format('update public.%I set owner_id = owner_id', t);
      get diagnostics rows_hit = row_count;
    exception when insufficient_privilege then blocked := true;
    end;
    perform jt_test.ok(rows_hit = 0, 'B update touches 0 rows in ' || t);
    rows_hit := 0; blocked := false;
    begin
      execute format('delete from public.%I', t);
      get diagnostics rows_hit = row_count;
    exception when insufficient_privilege then blocked := true;
    end;
    perform jt_test.ok(rows_hit = 0, 'B delete touches 0 rows in ' || t);
  end loop;
  reset role;
  perform jt_test.ok((select count(*) from public.anchors where owner_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 2, 'A anchors intact after B writes');
  perform jt_test.ok((select count(*) from public.schedules where owner_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1, 'A schedule intact after B writes');
  perform jt_test.ok((select count(*) from public.schedule_revisions where owner_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1, 'A revisions intact after B writes');
  perform jt_test.ok((select count(*) from public.profiles where owner_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1, 'A profile intact after B writes');
end $$;

-- 4. B cannot insert rows owned by A, nor child rows pointing at A's schedule.
do $$
declare
  a constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  b constant uuid := 'bbbbbbbb-0000-0000-0000-000000000002';
  stmts text[]; labels text[]; i integer; state text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', b::text, true);
  -- owner_id = A: must be refused by row level security (42501)
  stmts := array[
    format($q$insert into public.profiles (owner_id, display_zone) values (%L, 'UTC')$q$, a),
    format($q$insert into public.schedules (owner_id, id, revision, day, zone, start_instant, end_instant, length_min, mode, break_floor_min, doc)
              values (%L, 'evil', 1, '2026-11-12', 'UTC', '2026-11-12T00:00:00Z', '2026-11-12T10:00:00Z', 600, 'target', 0, '{}')$q$, a),
    format($q$insert into public.anchors (owner_id, schedule_id, id, title, start_min, end_min, source) values (%L, 'sched-1', 'evil', 'x', 1, 2, 'manual')$q$, a),
    format($q$insert into public.tasks (owner_id, schedule_id, id, title, target_min, min_min, max_min, priority, weight, splittable, placement)
              values (%L, 'sched-1', 'evil', 'x', 10, 5, 20, 1, 1, false, '{"kind":"auto"}')$q$, a),
    format($q$insert into public.task_allocations (owner_id, schedule_id, id, task_id, start_min, end_min, state) values (%L, 'sched-1', 'evil', 't1', 1, 2, 'planned')$q$, a),
    format($q$insert into public.schedule_revisions (owner_id, schedule_id, revision, doc) values (%L, 'sched-1', 77, '{}')$q$, a)
  ];
  labels := array['profiles','schedules','anchors','tasks','task_allocations','schedule_revisions'];
  for i in 1..array_length(stmts, 1) loop
    state := null;
    begin
      execute stmts[i];
    exception when others then state := sqlstate;
    end;
    perform jt_test.ok(state = '42501', 'B insert with owner_id = A refused by RLS in ' || labels[i] || ' (got ' || coalesce(state, 'no error') || ')');
  end loop;
  -- owner_id = B but pointing at A's schedule: B owns no such schedule, so the composite FK refuses it.
  stmts := array[
    $q$insert into public.anchors (schedule_id, id, title, start_min, end_min, source) values ('sched-1', 'evil', 'x', 1, 2, 'manual')$q$,
    $q$insert into public.tasks (schedule_id, id, title, target_min, min_min, max_min, priority, weight, splittable, placement)
       values ('sched-1', 'evil', 'x', 10, 5, 20, 1, 1, false, '{"kind":"auto"}')$q$,
    $q$insert into public.task_allocations (schedule_id, id, task_id, start_min, end_min, state) values ('sched-1', 'evil', 't1', 1, 2, 'planned')$q$,
    $q$insert into public.schedule_revisions (schedule_id, revision, doc) values ('sched-1', 77, '{}')$q$
  ];
  labels := array['anchors','tasks','task_allocations','schedule_revisions'];
  for i in 1..array_length(stmts, 1) loop
    state := null;
    begin
      execute stmts[i];
    exception when others then state := sqlstate;
    end;
    perform jt_test.ok(state in ('23503', '42501'), 'B child row pointing at A schedule refused in ' || labels[i] || ' (got ' || coalesce(state, 'no error') || ')');
  end loop;
  reset role;
  perform jt_test.ok((select count(*) from public.anchors where id = 'evil') = 0, 'no evil child rows were written');
end $$;

-- 5. B commits the SAME schedule id as its own; A is unaffected.
do $$
declare
  a constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  b constant uuid := 'bbbbbbbb-0000-0000-0000-000000000002';
  r jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', b::text, true);
  r := public.commit_schedule('sched-1', 0, jt_test.doc('sched-1', 3, 'target', 'B'));
  perform jt_test.ok(r->>'status' = 'accepted' and (r->>'revision')::int = 1, 'B commits the same id as its own revision 1: ' || r::text);
  perform jt_test.ok(jt_test.n('schedules') = 1 and jt_test.n('anchors') = 3, 'B sees only its own rows');
  perform jt_test.ok((select mode from public.schedules where id = 'sched-1') = 'target', 'B sees its own mode');
  reset role;
  perform jt_test.ok((select mode from public.schedules where owner_id = a and id = 'sched-1') = 'proportional', 'A mode untouched by B commit');
  perform jt_test.ok((select revision from public.schedules where owner_id = a and id = 'sched-1') = 1, 'A revision untouched by B commit');
  perform jt_test.ok((select count(*) from public.anchors where owner_id = a) = 2, 'A anchors untouched by B commit');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', a::text, true);
  perform jt_test.ok(jt_test.n('schedules') = 1 and jt_test.n('anchors') = 2, 'A still sees exactly its own rows');
  perform jt_test.ok((select title from public.anchors order by id limit 1) like 'A anchor%', 'A sees A titles, never B titles');
  reset role;
end $$;

-- 6. anon can read and insert nothing and cannot execute commit_schedule.
do $$
declare
  t text; state text;
begin
  set local role anon;
  foreach t in array array['profiles','schedules','anchors','tasks','task_allocations','schedule_revisions'] loop
    state := null;
    begin
      perform jt_test.n(t);
    exception when others then state := sqlstate;
    end;
    perform jt_test.ok(state = '42501', 'anon cannot select from ' || t || ' (got ' || coalesce(state, 'no error') || ')');
    state := null;
    begin
      execute format('insert into public.%I default values', t);
    exception when others then state := sqlstate;
    end;
    perform jt_test.ok(state = '42501', 'anon cannot insert into ' || t || ' (got ' || coalesce(state, 'no error') || ')');
  end loop;
  state := null;
  begin
    perform public.commit_schedule('sched-1', 0, jt_test.doc('sched-1'));
  exception when others then state := sqlstate;
  end;
  perform jt_test.ok(state = '42501', 'anon cannot execute commit_schedule (got ' || coalesce(state, 'no error') || ')');
  reset role;
end $$;

-- 7. authenticated role without a sub claim: commit_schedule raises.
do $$
declare state text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '', true);
  begin
    perform public.commit_schedule('sched-9', 0, jt_test.doc('sched-9'));
  exception when others then state := sqlstate;
  end;
  perform jt_test.ok(state = '28000', 'commit_schedule without a signed-in user raises (got ' || coalesce(state, 'no error') || ')');
  perform jt_test.ok(jt_test.n('schedules') = 0, 'no user means no rows visible');
  reset role;
  perform jt_test.ok((select count(*) from public.schedules where id = 'sched-9') = 0, 'nothing was written for the unauthenticated call');
end $$;

-- 8. Revision checks: correct base increments and replaces child rows; stale base conflicts and changes nothing.
do $$
declare
  a constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  r jsonb; before_doc jsonb; before_anchor_titles text; before_updated timestamptz; newdoc jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', a::text, true);
  newdoc := jt_test.doc('sched-1', 1, 'overflow', 'A2');
  r := public.commit_schedule('sched-1', 1, newdoc);
  perform jt_test.ok(r->>'status' = 'accepted' and (r->>'revision')::int = 2, 'correct base 1 -> revision 2: ' || r::text);
  perform jt_test.ok(jt_test.n('anchors') = 1, 'child anchors were replaced (2 -> 1)');
  perform jt_test.ok((select title from public.anchors) = 'A2 anchor 1', 'replaced anchor has the new title');
  perform jt_test.ok((select mode from public.schedules where id = 'sched-1') = 'overflow', 'schedule row updated');
  perform jt_test.ok(jt_test.n('schedule_revisions') = 2, 'one revision row per accepted commit (2)');

  select doc, updated_at into before_doc, before_updated from public.schedules where id = 'sched-1';
  select string_agg(title, ',' order by id) into before_anchor_titles from public.anchors;

  -- stale base 1 (server is at 2)
  r := public.commit_schedule('sched-1', 1, jt_test.doc('sched-1', 5, 'target', 'STALE'));
  perform jt_test.ok(r->>'status' = 'conflict', 'stale base returns conflict: ' || r::text);
  perform jt_test.ok((r->>'revision')::int = 2, 'conflict reports the current revision');
  perform jt_test.ok(r->'doc' = before_doc, 'conflict returns the current server doc');
  perform jt_test.ok((r#>>'{doc,revision}')::int = 2, 'conflict doc carries the server revision');
  -- base 0 but a row exists is also a conflict
  r := public.commit_schedule('sched-1', 0, jt_test.doc('sched-1', 5, 'target', 'STALE'));
  perform jt_test.ok(r->>'status' = 'conflict' and (r->>'revision')::int = 2, 'base 0 with an existing row conflicts');
  -- base ahead of the server is also not accepted
  r := public.commit_schedule('sched-1', 7, jt_test.doc('sched-1', 5, 'target', 'STALE'));
  perform jt_test.ok(r->>'status' = 'conflict', 'base ahead of server conflicts');
  -- base > 0 and no such schedule: rejected as unknown
  r := public.commit_schedule('nope', 3, jt_test.doc('nope'));
  perform jt_test.ok(r->>'status' = 'rejected' and r->>'detail' = 'unknown schedule', 'positive base on an unknown schedule is rejected: ' || r::text);

  perform jt_test.ok((select revision from public.schedules where id = 'sched-1') = 2, 'revision unchanged after conflicts');
  perform jt_test.ok((select doc from public.schedules where id = 'sched-1') = before_doc, 'doc unchanged after conflicts');
  perform jt_test.ok((select updated_at from public.schedules where id = 'sched-1') = before_updated, 'updated_at unchanged after conflicts');
  perform jt_test.ok((select string_agg(title, ',' order by id) from public.anchors) = before_anchor_titles, 'child rows unchanged after conflicts');
  perform jt_test.ok(jt_test.n('schedule_revisions') = 2 and jt_test.n('tasks') = 2 and jt_test.n('task_allocations') = 2, 'log and other child rows unchanged after conflicts');
  perform jt_test.ok(jt_test.n('schedules') = 1, 'no stray schedule created by the unknown-schedule call');
  reset role;
end $$;

-- 9. schedule_revisions is append-only for its owner.
do $$
declare
  a constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  state text; hit integer := -1;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', a::text, true);
  state := null;
  begin update public.schedule_revisions set revision = revision + 100; exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '42501', 'owner cannot update revision rows (privilege)');
  state := null;
  begin delete from public.schedule_revisions; exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '42501', 'owner cannot delete revision rows (privilege)');
  reset role;
  -- Even with the table privilege granted, the missing policy must still block (rolled back below).
  begin
    grant update, delete on public.schedule_revisions to authenticated;
    set local role authenticated;
    perform set_config('request.jwt.claim.sub', a::text, true);
    update public.schedule_revisions set revision = revision + 100;
    get diagnostics hit = row_count;
    perform jt_test.ok(hit = 0, 'with the grant, update still touches 0 revision rows (no update policy)');
    delete from public.schedule_revisions;
    get diagnostics hit = row_count;
    perform jt_test.ok(hit = 0, 'with the grant, delete still touches 0 revision rows (no delete policy)');
    raise exception 'rollback-marker';
  exception when raise_exception then
    if sqlerrm <> 'rollback-marker' then raise; end if;
  end;
  perform jt_test.ok(not has_table_privilege('authenticated', 'public.schedule_revisions', 'update'), 'the temporary grant was rolled back');
  perform jt_test.ok((select count(*) from public.schedule_revisions where owner_id = a) = 2, 'A revision rows intact');
  perform jt_test.ok((select min(revision) from public.schedule_revisions where owner_id = a) = 1, 'revision numbers were not altered');
end $$;

-- 10. Invalid documents are rejected and write nothing.
do $$
declare
  a constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  r jsonb; base_doc jsonb; d jsonb; cases jsonb[]; names text[]; i integer; before_doc jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', a::text, true);
  select doc into before_doc from public.schedules where id = 'sched-1';
  base_doc := jt_test.doc('sched-1', 2, 'target', 'BAD');
  cases := array[
    jsonb_set(base_doc, '{anchors,0,endMin}', '4'),                         -- start >= end (start 4, end 4)
    jt_test.doc('sched-1', 201),                                            -- 201 anchors
    jt_test.doc('some-other-id', 2),                                        -- wrong id
    jsonb_set(base_doc, '{schemaVersion}', '2'),                            -- unsupported version
    base_doc - 'allocations',                                               -- missing array
    jsonb_set(base_doc, '{mode}', '"chaos"'),                               -- bad mode
    jsonb_set(base_doc, '{breakFloorMin}', '500'),                          -- break floor out of range
    jsonb_set(base_doc, '{anchors,0,title}', to_jsonb(repeat('x', 121))),   -- title too long
    jsonb_set(base_doc, '{anchors,0,endMin}', '961'),                       -- beyond horizon
    jsonb_set(base_doc, '{tasks,0,minMin}', '70'),                          -- min > target
    jsonb_set(base_doc, '{allocations,0,taskId}', '"ghost"'),               -- unknown task
    jsonb_set(base_doc, '{anchors,0,startMin}', '1.5'),                     -- not an integer
    to_jsonb('not an object'::text),
    jsonb_set(base_doc, '{horizon,lengthMin}', '5000')
  ];
  names := array['start>=end','201 anchors','wrong id','schema version 2','missing allocations','bad mode','bad break floor','long title','beyond horizon','min>target','unknown task','fractional minute','scalar document','horizon too long'];
  for i in 1..array_length(cases, 1) loop
    r := public.commit_schedule('sched-1', 2, cases[i]);
    perform jt_test.ok(r->>'status' = 'rejected' and coalesce(r->>'detail', '') <> '', 'invalid doc rejected: ' || names[i] || ' -> ' || r::text);
  end loop;
  perform jt_test.ok((select revision from public.schedules where id = 'sched-1') = 2, 'revision unchanged after rejected docs');
  perform jt_test.ok((select doc from public.schedules where id = 'sched-1') = before_doc, 'doc unchanged after rejected docs');
  perform jt_test.ok(jt_test.n('anchors') = 1 and jt_test.n('tasks') = 2 and jt_test.n('task_allocations') = 2 and jt_test.n('schedule_revisions') = 2, 'child rows and log unchanged after rejected docs');
  reset role;
end $$;

-- 11. Table CHECK constraints hold even for direct inserts. The owner cannot insert directly at all
-- (commit_schedule is the only write path), so the constraints are exercised as the table owner,
-- for A (owner_id defaults to auth.uid()).
do $$
declare
  a constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  state text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', a::text, true);
  state := null;
  begin insert into public.anchors (schedule_id, id, title, start_min, end_min, source) values ('sched-1', 'ok', 'x', 1, 5, 'manual'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '42501', 'owner cannot insert child rows directly (got ' || coalesce(state, 'no error') || ')');
  state := null;
  begin update public.schedules set doc = doc where id = 'sched-1'; exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '42501', 'owner cannot update schedules directly (got ' || coalesce(state, 'no error') || ')');
  reset role;
  state := null;
  begin insert into public.anchors (schedule_id, id, title, start_min, end_min, source) values ('sched-1', 'bad', 'x', 50, 50, 'manual'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'direct anchor insert with start_min >= end_min violates CHECK (got ' || coalesce(state, 'no error') || ')');
  state := null;
  begin insert into public.anchors (schedule_id, id, title, start_min, end_min, source) values ('sched-1', 'bad', 'x', -1, 5, 'manual'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'negative start_min violates CHECK');
  state := null;
  begin insert into public.anchors (schedule_id, id, title, start_min, end_min, source) values ('sched-1', 'bad', '', 1, 5, 'manual'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'empty title violates CHECK');
  state := null;
  begin insert into public.tasks (schedule_id, id, title, target_min, min_min, max_min, priority, weight, splittable, placement) values ('sched-1', 'bad', 'x', 10, 20, 30, 1, 1, false, '{}'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'min_min > target_min violates CHECK');
  state := null;
  begin insert into public.tasks (schedule_id, id, title, target_min, min_min, max_min, priority, weight, splittable, placement) values ('sched-1', 'bad', 'x', 10, 5, 30, 10, 1, false, '{}'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'priority 10 violates CHECK');
  state := null;
  begin insert into public.tasks (schedule_id, id, title, target_min, min_min, max_min, priority, weight, splittable, placement) values ('sched-1', 'bad', 'x', 10, 5, 30, 1, 101, false, '{}'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'weight 101 violates CHECK');
  state := null;
  begin insert into public.task_allocations (schedule_id, id, task_id, start_min, end_min, state) values ('sched-1', 'bad', 't1', 1, 5, 'done'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'unknown allocation state violates CHECK');
  state := null;
  begin insert into public.anchors (schedule_id, id, title, start_min, end_min, source) values ('sched-1', 'bad', 'x', 1, 5, 'google'); exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'unknown anchor source violates CHECK');
  state := null;
  begin
    insert into public.schedules (id, revision, day, zone, start_instant, end_instant, length_min, mode, break_floor_min, doc)
    values ('bad', 0, '2026-11-12', 'UTC', '2026-11-12T00:00:00Z', '2026-11-12T10:00:00Z', 600, 'target', 0, '{}');
  exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'revision 0 violates CHECK');
  state := null;
  begin
    insert into public.schedules (id, revision, day, zone, start_instant, end_instant, length_min, mode, break_floor_min, doc)
    values ('bad', 1, '2026-11-12', 'UTC', '2026-11-12T00:00:00Z', '2026-11-12T10:00:00Z', 2161, 'target', 0, '{}');
  exception when others then state := sqlstate; end;
  perform jt_test.ok(state = '23514', 'length_min 2161 violates CHECK');
end $$;

-- 12. Row level security is enabled and forced on all six tables.
do $$
declare t text; en boolean; fo boolean;
begin
  foreach t in array array['profiles','schedules','anchors','tasks','task_allocations','schedule_revisions'] loop
    select relrowsecurity, relforcerowsecurity into en, fo from pg_class where oid = ('public.' || t)::regclass;
    perform jt_test.ok(en is true, t || ' has row level security enabled');
    perform jt_test.ok(fo is true, t || ' has row level security forced');
    perform jt_test.ok(not has_table_privilege('anon', 'public.' || t, 'select'), 'anon has no select privilege on ' || t);
    perform jt_test.ok(not has_table_privilege('public', 'public.' || t, 'select') , 'PUBLIC has no select privilege on ' || t) ;
  end loop;
  perform jt_test.ok((select count(*) from pg_policies where schemaname = 'public' and tablename = 'schedule_revisions') = 2, 'schedule_revisions has exactly two policies (select, insert)');
  perform jt_test.ok(not exists (select 1 from pg_policies where schemaname = 'public' and roles <> '{authenticated}'), 'every policy is for authenticated only');
  perform jt_test.ok(not has_function_privilege('anon', 'public.commit_schedule(text, integer, jsonb)', 'execute'), 'anon cannot execute commit_schedule (catalog)');
  perform jt_test.ok(has_function_privilege('authenticated', 'public.commit_schedule(text, integer, jsonb)', 'execute'), 'authenticated can execute commit_schedule');
  -- commit_schedule is SECURITY DEFINER (the caller has no write privilege); it must pin an empty search_path.
  perform jt_test.ok((select prosecdef from pg_proc where proname = 'commit_schedule') is true, 'commit_schedule is security definer');
  perform jt_test.ok((select proconfig from pg_proc where proname = 'commit_schedule') = array['search_path=""'], 'commit_schedule pins an empty search_path');
  perform jt_test.ok(not has_function_privilege('public', 'public.commit_schedule(text, integer, jsonb)', 'execute'), 'PUBLIC cannot execute commit_schedule');
  -- authenticated holds exactly: profiles s/i/u/d; everything else select only. Nothing else, ever.
  foreach t in array array['profiles','schedules','anchors','tasks','task_allocations','schedule_revisions'] loop
    perform jt_test.ok(has_table_privilege('authenticated', 'public.' || t, 'select'), 'authenticated can select ' || t);
    perform jt_test.ok(not has_table_privilege('authenticated', 'public.' || t, 'truncate'), 'authenticated has no TRUNCATE on ' || t);
    perform jt_test.ok(not has_table_privilege('authenticated', 'public.' || t, 'references'), 'authenticated has no REFERENCES on ' || t);
    perform jt_test.ok(not has_table_privilege('authenticated', 'public.' || t, 'trigger'), 'authenticated has no TRIGGER on ' || t);
    perform jt_test.ok(has_table_privilege('authenticated', 'public.' || t, 'insert') = (t = 'profiles'), 'authenticated insert on ' || t || ' only for profiles');
    perform jt_test.ok(has_table_privilege('authenticated', 'public.' || t, 'update') = (t = 'profiles'), 'authenticated update on ' || t || ' only for profiles');
    perform jt_test.ok(has_table_privilege('authenticated', 'public.' || t, 'delete') = (t = 'profiles'), 'authenticated delete on ' || t || ' only for profiles');
  end loop;
end $$;

-- 13. A revision-log row that already holds the next number (written out of band) does not wedge
-- the day: commit_schedule skips past it and still answers with a status.
do $$
declare
  a constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  r jsonb; cur integer;
begin
  select revision into cur from public.schedules where owner_id = a and id = 'sched-1';
  insert into public.schedule_revisions (owner_id, schedule_id, revision, doc) values (a, 'sched-1', cur + 1, '{}');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', a::text, true);
  r := public.commit_schedule('sched-1', cur, jt_test.doc('sched-1', 2, 'target', 'A3'));
  perform jt_test.ok(r->>'status' = 'accepted' and (r->>'revision')::int = cur + 2, 'commit skips a taken revision number: ' || r::text);
  r := public.commit_schedule('sched-1', cur, jt_test.doc('sched-1', 2, 'target', 'STALE'));
  perform jt_test.ok(r->>'status' = 'conflict' and (r->>'revision')::int = cur + 2, 'the old base now conflicts: ' || r::text);
  reset role;
end $$;

select 'SQL ASSERTIONS PASSED: ' || current_setting('jt.n') as result;

drop schema jt_test cascade;
