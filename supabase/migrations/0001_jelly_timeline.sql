-- Jelly Timeline sync schema (ADR-0006). Plain SQL: runs on Supabase and on plain Postgres 16
-- once the test shim (supabase/tests/00_supabase_shim.sql) provides roles anon/authenticated and auth.uid().
-- Every table: owner_id, RLS enabled AND forced, one policy per operation, no anon access.
begin;

create table public.profiles (
  owner_id      uuid primary key default auth.uid(),
  display_zone  text,
  default_mode  text check (default_mode is null or default_mode in ('proportional', 'target', 'overflow')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.schedules (
  owner_id         uuid not null default auth.uid(),
  id               text not null check (char_length(id) between 1 and 100),
  revision         integer not null check (revision >= 1),
  day              date not null,
  zone             text not null,
  start_instant    timestamptz not null,
  end_instant      timestamptz not null,
  length_min       integer not null check (length_min between 1 and 2160),
  mode             text not null check (mode in ('proportional', 'target', 'overflow')),
  break_floor_min  integer not null check (break_floor_min between 0 and 120),
  doc              jsonb not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  primary key (owner_id, id),
  check (end_instant > start_instant)
);

create table public.anchors (
  owner_id     uuid not null default auth.uid(),
  schedule_id  text not null,
  id           text not null check (char_length(id) between 1 and 100),
  title        text not null check (char_length(title) between 1 and 120),
  start_min    integer not null check (start_min >= 0),
  end_min      integer not null,
  source       text not null check (source in ('manual', 'ics', 'template')),
  primary key (owner_id, schedule_id, id),
  foreign key (schedule_id, owner_id) references public.schedules (id, owner_id) on delete cascade,
  check (start_min < end_min)
);

create table public.tasks (
  owner_id        uuid not null default auth.uid(),
  schedule_id     text not null,
  id              text not null check (char_length(id) between 1 and 100),
  title           text not null check (char_length(title) between 1 and 120),
  target_min      integer not null,
  min_min         integer not null check (min_min >= 1),
  max_min         integer not null,
  priority        integer not null check (priority between 1 and 9),
  weight          integer not null check (weight between 0 and 100),
  splittable      boolean not null,
  min_chunk_min   integer check (min_chunk_min is null or min_chunk_min >= 1),
  after_ids       jsonb,
  placement       jsonb not null,
  primary key (owner_id, schedule_id, id),
  foreign key (schedule_id, owner_id) references public.schedules (id, owner_id) on delete cascade,
  check (min_min <= target_min and target_min <= max_min)
);

create table public.task_allocations (
  owner_id     uuid not null default auth.uid(),
  schedule_id  text not null,
  id           text not null check (char_length(id) between 1 and 100),
  task_id      text not null,
  start_min    integer not null check (start_min >= 0),
  end_min      integer not null,
  state        text not null check (state in ('planned', 'frozen', 'completed')),
  primary key (owner_id, schedule_id, id),
  foreign key (schedule_id, owner_id) references public.schedules (id, owner_id) on delete cascade,
  check (start_min < end_min)
);

create table public.schedule_revisions (
  owner_id     uuid not null default auth.uid(),
  schedule_id  text not null,
  revision     integer not null check (revision >= 1),
  doc          jsonb not null,
  created_at   timestamptz not null default now(),
  primary key (owner_id, schedule_id, revision),
  foreign key (schedule_id, owner_id) references public.schedules (id, owner_id) on delete cascade
);

-- Row level security: enabled and forced on every table, deny by default.
alter table public.profiles enable row level security;
alter table public.profiles force row level security;
alter table public.schedules enable row level security;
alter table public.schedules force row level security;
alter table public.anchors enable row level security;
alter table public.anchors force row level security;
alter table public.tasks enable row level security;
alter table public.tasks force row level security;
alter table public.task_allocations enable row level security;
alter table public.task_allocations force row level security;
alter table public.schedule_revisions enable row level security;
alter table public.schedule_revisions force row level security;

-- Privileges. Start from nothing: a Supabase project's default privileges grant ALL (including
-- TRUNCATE, which RLS does not cover, REFERENCES and TRIGGER) on new public tables to anon and
-- authenticated, so a plain `grant` would leave those in place. Then grant the minimum:
--  - profiles: the owner reads and writes their own row directly (RLS below).
--  - schedules and its derived child rows, and the revision log: read-only for the owner. The only
--    write path is commit_schedule, which validates the document and enforces the optimistic
--    revision check; nobody can rewrite schedules.revision/doc around it. schedule_revisions is
--    append-only and written by commit_schedule alone.
revoke all on table public.profiles from anon, authenticated, public;
revoke all on table public.schedules from anon, authenticated, public;
revoke all on table public.anchors from anon, authenticated, public;
revoke all on table public.tasks from anon, authenticated, public;
revoke all on table public.task_allocations from anon, authenticated, public;
revoke all on table public.schedule_revisions from anon, authenticated, public;
grant select, insert, update, delete on table public.profiles to authenticated;
grant select on table public.schedules to authenticated;
grant select on table public.anchors to authenticated;
grant select on table public.tasks to authenticated;
grant select on table public.task_allocations to authenticated;
grant select on table public.schedule_revisions to authenticated;

-- Policies (owner_id = (select auth.uid()); child rows also need a parent with the same owner).

create policy profiles_select_own on public.profiles
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy profiles_insert_own on public.profiles
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy profiles_update_own on public.profiles
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy profiles_delete_own on public.profiles
  for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy schedules_select_own on public.schedules
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy schedules_insert_own on public.schedules
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy schedules_update_own on public.schedules
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy schedules_delete_own on public.schedules
  for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy anchors_select_own on public.anchors
  for select to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = anchors.schedule_id and s.owner_id = anchors.owner_id));

create policy anchors_insert_own on public.anchors
  for insert to authenticated
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = anchors.schedule_id and s.owner_id = anchors.owner_id));

create policy anchors_update_own on public.anchors
  for update to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = anchors.schedule_id and s.owner_id = anchors.owner_id))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = anchors.schedule_id and s.owner_id = anchors.owner_id));

create policy anchors_delete_own on public.anchors
  for delete to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = anchors.schedule_id and s.owner_id = anchors.owner_id));

create policy tasks_select_own on public.tasks
  for select to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = tasks.schedule_id and s.owner_id = tasks.owner_id));

create policy tasks_insert_own on public.tasks
  for insert to authenticated
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = tasks.schedule_id and s.owner_id = tasks.owner_id));

create policy tasks_update_own on public.tasks
  for update to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = tasks.schedule_id and s.owner_id = tasks.owner_id))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = tasks.schedule_id and s.owner_id = tasks.owner_id));

create policy tasks_delete_own on public.tasks
  for delete to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = tasks.schedule_id and s.owner_id = tasks.owner_id));

create policy task_allocations_select_own on public.task_allocations
  for select to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = task_allocations.schedule_id and s.owner_id = task_allocations.owner_id));

create policy task_allocations_insert_own on public.task_allocations
  for insert to authenticated
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = task_allocations.schedule_id and s.owner_id = task_allocations.owner_id));

create policy task_allocations_update_own on public.task_allocations
  for update to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = task_allocations.schedule_id and s.owner_id = task_allocations.owner_id))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = task_allocations.schedule_id and s.owner_id = task_allocations.owner_id));

create policy task_allocations_delete_own on public.task_allocations
  for delete to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = task_allocations.schedule_id and s.owner_id = task_allocations.owner_id));

create policy schedule_revisions_select_own on public.schedule_revisions
  for select to authenticated
  using (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = schedule_revisions.schedule_id and s.owner_id = schedule_revisions.owner_id));

create policy schedule_revisions_insert_own on public.schedule_revisions
  for insert to authenticated
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.schedules s where s.id = schedule_revisions.schedule_id and s.owner_id = schedule_revisions.owner_id));

-- commit_schedule: the only write path. SECURITY DEFINER because the caller holds no write
-- privilege on these tables (see above). It therefore scopes every statement to auth.uid()
-- explicitly, references every object schema-qualified, and runs with an empty search_path.
-- The function owner must bypass RLS (superuser, or BYPASSRLS like Supabase's `postgres` role),
-- since the RLS policies are for `authenticated` only; checked here so a wrong owner fails loudly.
do $chk$
begin
  if not exists (select 1 from pg_roles where rolname = current_user and (rolsuper or rolbypassrls)) then
    raise exception 'commit_schedule must be created by a role that bypasses row level security (got %)', current_user;
  end if;
end $chk$;

create function public.commit_schedule(p_schedule_id text, p_base_revision integer, p_doc jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid      uuid := auth.uid();
  v_reason   text := null;
  v_e        jsonb;
  v_len      integer;
  v_cur_rev  integer;
  v_cur_doc  jsonb;
  v_new_rev  integer;
  v_rows     integer;
  v_doc      jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;

  -- 2. validate before touching anything
  begin
    if p_doc is null or jsonb_typeof(p_doc) <> 'object' then
      v_reason := 'document is not an object';
    elsif p_doc->'schemaVersion' is distinct from '1'::jsonb then
      v_reason := 'unsupported schemaVersion';
    elsif p_schedule_id is null or char_length(p_schedule_id) not between 1 and 100 then
      v_reason := 'bad schedule id';
    elsif p_doc->>'id' is distinct from p_schedule_id then
      v_reason := 'document id does not match schedule id';
    elsif p_base_revision is null or p_base_revision < 0 then
      v_reason := 'bad base revision';
    elsif pg_column_size(p_doc) > 1048576 then
      v_reason := 'document too large';
    elsif jsonb_typeof(p_doc->'anchors') is distinct from 'array'
       or jsonb_typeof(p_doc->'tasks') is distinct from 'array'
       or jsonb_typeof(p_doc->'allocations') is distinct from 'array'
       or jsonb_typeof(p_doc->'horizon') is distinct from 'object' then
      v_reason := 'missing anchors, tasks, allocations or horizon';
    elsif jsonb_array_length(p_doc->'anchors') > 200 then
      v_reason := 'too many anchors';
    elsif jsonb_array_length(p_doc->'tasks') > 500 then
      v_reason := 'too many tasks';
    elsif jsonb_array_length(p_doc->'allocations') > 2000 then
      v_reason := 'too many allocations';
    elsif coalesce(p_doc->>'mode', '') not in ('proportional', 'target', 'overflow') then
      v_reason := 'bad mode';
    elsif jsonb_typeof(p_doc->'breakFloorMin') is distinct from 'number'
       or p_doc->>'breakFloorMin' !~ '^\d{1,3}$' or (p_doc->>'breakFloorMin')::integer > 120 then
      v_reason := 'bad breakFloorMin';
    elsif jsonb_typeof(p_doc#>'{horizon,lengthMin}') is distinct from 'number'
       or p_doc#>>'{horizon,lengthMin}' !~ '^\d{1,4}$'
       or (p_doc#>>'{horizon,lengthMin}')::integer not between 1 and 2160 then
      v_reason := 'bad horizon length';
    elsif coalesce(p_doc#>>'{horizon,date}', '') !~ '^\d{4}-\d{2}-\d{2}$'
       or char_length(coalesce(p_doc#>>'{horizon,zone}', '')) not between 1 and 100
       or jsonb_typeof(p_doc#>'{horizon,startInstant}') is distinct from 'string'
       or jsonb_typeof(p_doc#>'{horizon,endInstant}') is distinct from 'string' then
      v_reason := 'bad horizon';
    elsif (p_doc#>>'{horizon,endInstant}')::timestamptz <= (p_doc#>>'{horizon,startInstant}')::timestamptz then
      v_reason := 'horizon end must be after start';
    else
      v_len := (p_doc#>>'{horizon,lengthMin}')::integer;
      perform (p_doc#>>'{horizon,date}')::date;

      for v_e in select value from jsonb_array_elements(p_doc->'anchors') loop
        if jsonb_typeof(v_e) <> 'object'
           or jsonb_typeof(v_e->'id') is distinct from 'string' or char_length(v_e->>'id') not between 1 and 100
           or jsonb_typeof(v_e->'title') is distinct from 'string' or char_length(v_e->>'title') not between 1 and 120
           or jsonb_typeof(v_e->'startMin') is distinct from 'number' or v_e->>'startMin' !~ '^\d{1,5}$'
           or jsonb_typeof(v_e->'endMin') is distinct from 'number' or v_e->>'endMin' !~ '^\d{1,5}$'
           or coalesce(v_e->>'source', '') not in ('manual', 'ics', 'template') then
          v_reason := 'bad anchor'; exit;
        elsif (v_e->>'startMin')::integer >= (v_e->>'endMin')::integer or (v_e->>'endMin')::integer > v_len then
          v_reason := 'anchor minutes out of range'; exit;
        end if;
      end loop;

      if v_reason is null then
        for v_e in select value from jsonb_array_elements(p_doc->'tasks') loop
          if jsonb_typeof(v_e) <> 'object'
             or jsonb_typeof(v_e->'id') is distinct from 'string' or char_length(v_e->>'id') not between 1 and 100
             or jsonb_typeof(v_e->'title') is distinct from 'string' or char_length(v_e->>'title') not between 1 and 120
             or jsonb_typeof(v_e->'targetMin') is distinct from 'number' or v_e->>'targetMin' !~ '^\d{1,5}$'
             or jsonb_typeof(v_e->'minMin') is distinct from 'number' or v_e->>'minMin' !~ '^\d{1,5}$'
             or jsonb_typeof(v_e->'maxMin') is distinct from 'number' or v_e->>'maxMin' !~ '^\d{1,5}$'
             or jsonb_typeof(v_e->'priority') is distinct from 'number' or v_e->>'priority' !~ '^\d$'
             or jsonb_typeof(v_e->'weight') is distinct from 'number' or v_e->>'weight' !~ '^\d{1,3}$'
             or jsonb_typeof(v_e->'splittable') is distinct from 'boolean'
             or jsonb_typeof(v_e->'placement') is distinct from 'object'
             or (v_e ? 'minChunkMin' and (jsonb_typeof(v_e->'minChunkMin') is distinct from 'number' or v_e->>'minChunkMin' !~ '^\d{1,5}$'))
             or (v_e ? 'after' and jsonb_typeof(v_e->'after') is distinct from 'array') then
            v_reason := 'bad task'; exit;
          elsif (v_e->>'minMin')::integer < 1
             or (v_e->>'minMin')::integer > (v_e->>'targetMin')::integer
             or (v_e->>'targetMin')::integer > (v_e->>'maxMin')::integer
             or (v_e->>'maxMin')::integer > v_len
             or (v_e->>'priority')::integer not between 1 and 9
             or (v_e->>'weight')::integer > 100
             or (v_e ? 'minChunkMin' and ((v_e->>'minChunkMin')::integer < 1 or (v_e->>'minChunkMin')::integer > (v_e->>'minMin')::integer)) then
            v_reason := 'task minutes out of range'; exit;
          end if;
        end loop;
      end if;

      if v_reason is null then
        for v_e in select value from jsonb_array_elements(p_doc->'allocations') loop
          if jsonb_typeof(v_e) <> 'object'
             or jsonb_typeof(v_e->'id') is distinct from 'string' or char_length(v_e->>'id') not between 1 and 100
             or jsonb_typeof(v_e->'taskId') is distinct from 'string'
             or jsonb_typeof(v_e->'startMin') is distinct from 'number' or v_e->>'startMin' !~ '^\d{1,5}$'
             or jsonb_typeof(v_e->'endMin') is distinct from 'number' or v_e->>'endMin' !~ '^\d{1,5}$'
             or coalesce(v_e->>'state', '') not in ('planned', 'frozen', 'completed') then
            v_reason := 'bad allocation'; exit;
          elsif (v_e->>'startMin')::integer >= (v_e->>'endMin')::integer or (v_e->>'endMin')::integer > v_len then
            v_reason := 'allocation minutes out of range'; exit;
          end if;
        end loop;
      end if;

      if v_reason is null then
        if (select count(distinct x->>'id') from jsonb_array_elements(p_doc->'anchors') x) <> jsonb_array_length(p_doc->'anchors')
           or (select count(distinct x->>'id') from jsonb_array_elements(p_doc->'tasks') x) <> jsonb_array_length(p_doc->'tasks')
           or (select count(distinct x->>'id') from jsonb_array_elements(p_doc->'allocations') x) <> jsonb_array_length(p_doc->'allocations') then
          v_reason := 'duplicate ids';
        elsif exists (
          select 1 from jsonb_array_elements(p_doc->'allocations') a
          where not exists (select 1 from jsonb_array_elements(p_doc->'tasks') t where t->>'id' = a->>'taskId')
        ) then
          v_reason := 'allocation names an unknown task';
        end if;
      end if;
    end if;
  exception when others then
    v_reason := 'malformed document';
  end;

  if v_reason is not null then
    return jsonb_build_object('status', 'rejected', 'detail', v_reason);
  end if;

  -- 3. optimistic revision check
  select s.revision, s.doc into v_cur_rev, v_cur_doc
    from public.schedules s
   where s.owner_id = v_uid and s.id = p_schedule_id
   for update;

  if not found then
    if p_base_revision <> 0 then
      return jsonb_build_object('status', 'rejected', 'detail', 'unknown schedule');
    end if;
    v_new_rev := 1;
    v_doc := jsonb_set(p_doc, '{revision}', to_jsonb(v_new_rev));
  else
    -- Never reuse a revision number already in the log (a row written by an earlier, partial or
    -- out-of-band write would otherwise make every later commit of this day fail).
    select greatest(v_cur_rev, coalesce(max(r.revision), 0)) + 1 into v_new_rev
      from public.schedule_revisions r
     where r.owner_id = v_uid and r.schedule_id = p_schedule_id;
    v_doc := jsonb_set(p_doc, '{revision}', to_jsonb(v_new_rev));
  end if;

  -- 4. the write itself, all or nothing. Any key collision is answered with a status, never raised.
  begin
    if v_cur_rev is null then
      -- a concurrent first commit of the same day lands in the unique_violation handler below
      insert into public.schedules (owner_id, id, revision, day, zone, start_instant, end_instant, length_min, mode, break_floor_min, doc)
      values (v_uid, p_schedule_id, v_new_rev,
              (p_doc#>>'{horizon,date}')::date, p_doc#>>'{horizon,zone}',
              (p_doc#>>'{horizon,startInstant}')::timestamptz, (p_doc#>>'{horizon,endInstant}')::timestamptz,
              (p_doc#>>'{horizon,lengthMin}')::integer, p_doc->>'mode', (p_doc->>'breakFloorMin')::integer, v_doc);
    else
      update public.schedules
         set revision = v_new_rev, day = (p_doc#>>'{horizon,date}')::date, zone = p_doc#>>'{horizon,zone}',
             start_instant = (p_doc#>>'{horizon,startInstant}')::timestamptz, end_instant = (p_doc#>>'{horizon,endInstant}')::timestamptz,
             length_min = (p_doc#>>'{horizon,lengthMin}')::integer, mode = p_doc->>'mode',
             break_floor_min = (p_doc->>'breakFloorMin')::integer, doc = v_doc, updated_at = now()
       where owner_id = v_uid and id = p_schedule_id and revision = p_base_revision;
      get diagnostics v_rows = row_count;
      if v_rows = 0 then
        return jsonb_build_object('status', 'conflict', 'revision', v_cur_rev, 'doc', v_cur_doc);
      end if;
      delete from public.anchors where owner_id = v_uid and schedule_id = p_schedule_id;
      delete from public.tasks where owner_id = v_uid and schedule_id = p_schedule_id;
      delete from public.task_allocations where owner_id = v_uid and schedule_id = p_schedule_id;
    end if;

    insert into public.anchors (owner_id, schedule_id, id, title, start_min, end_min, source)
    select v_uid, p_schedule_id, a->>'id', a->>'title', (a->>'startMin')::integer, (a->>'endMin')::integer, a->>'source'
      from jsonb_array_elements(p_doc->'anchors') a;

    insert into public.tasks (owner_id, schedule_id, id, title, target_min, min_min, max_min, priority, weight, splittable, min_chunk_min, after_ids, placement)
    select v_uid, p_schedule_id, t->>'id', t->>'title', (t->>'targetMin')::integer, (t->>'minMin')::integer, (t->>'maxMin')::integer,
           (t->>'priority')::integer, (t->>'weight')::integer, (t->>'splittable')::boolean,
           (t->>'minChunkMin')::integer, t->'after', t->'placement'
      from jsonb_array_elements(p_doc->'tasks') t;

    insert into public.task_allocations (owner_id, schedule_id, id, task_id, start_min, end_min, state)
    select v_uid, p_schedule_id, a->>'id', a->>'taskId', (a->>'startMin')::integer, (a->>'endMin')::integer, a->>'state'
      from jsonb_array_elements(p_doc->'allocations') a;

    insert into public.schedule_revisions (owner_id, schedule_id, revision, doc)
    values (v_uid, p_schedule_id, v_new_rev, v_doc);
  exception when unique_violation then
    -- Everything in this block was rolled back. Report what the server holds now.
    select s.revision, s.doc into v_cur_rev, v_cur_doc from public.schedules s where s.owner_id = v_uid and s.id = p_schedule_id;
    if v_cur_rev is null then
      return jsonb_build_object('status', 'rejected', 'detail', 'write collided; try again');
    end if;
    return jsonb_build_object('status', 'conflict', 'revision', v_cur_rev, 'doc', v_cur_doc);
  end;

  return jsonb_build_object('status', 'accepted', 'revision', v_new_rev);
end;
$fn$;

revoke all on function public.commit_schedule(text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.commit_schedule(text, integer, jsonb) to authenticated;

commit;
