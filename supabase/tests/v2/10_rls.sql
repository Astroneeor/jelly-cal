-- Two-user RLS isolation and privilege tests for supabase/migrations/0002_jellytime_v2.sql.
-- Runs as postgres via psql with ON_ERROR_STOP; any failed assertion raises and aborts the run.
-- Users act through the server role exactly like the server does: set role jellytime_server, then per request
-- set local role authenticated + request.jwt.claims.

create schema jt2_test;
grant usage on schema jt2_test to public;

create function jt2_test.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception 'FAIL: %', msg; end if;
  perform set_config('jt2.n', (coalesce(nullif(current_setting('jt2.n', true), ''), '0')::integer + 1)::text, false);
end $$;

-- Runs a statement and returns the SQLSTATE it failed with ('' when it succeeded).
create function jt2_test.err(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return '';
exception when others then
  return sqlstate;
end $$;

create function jt2_test.n(stmt text) returns integer language plpgsql as $$
declare c integer;
begin
  execute format('select count(*)::integer from (%s) q', stmt) into c;
  return c;
end $$;
grant execute on all functions in schema jt2_test to public;

create function jt2_test.as_user(u uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'aud', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
end $$;
grant execute on function jt2_test.as_user(uuid) to public;

insert into auth.users (id) values ('aaaaaaaa-0000-4000-8000-000000000001'), ('bbbbbbbb-0000-4000-8000-000000000002');

-- 0. Catalog: RLS on and forced everywhere; nothing granted to anon/public; private schema closed to users.
do $$
declare r record;
begin
  for r in select n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname in ('jellytime', 'jellytime_private') and c.relkind = 'r'
  loop
    perform jt2_test.ok(r.relrowsecurity and r.relforcerowsecurity, format('RLS enabled+forced on %s.%s', r.nspname, r.relname));
  end loop;
  perform jt2_test.ok((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('jellytime', 'jellytime_private') and c.relkind = 'r') = 13, '13 tables');
  perform jt2_test.ok(not exists (select 1 from information_schema.role_table_grants where table_schema like 'jellytime%' and grantee in ('anon', 'PUBLIC', 'service_role')), 'no table grants to anon/public/service_role');
  perform jt2_test.ok(not exists (select 1 from information_schema.role_table_grants where table_schema = 'jellytime_private' and grantee = 'authenticated'), 'no private table grants to authenticated');
  perform jt2_test.ok(not exists (select 1 from information_schema.column_privileges where table_schema like 'jellytime%' and grantee in ('anon', 'PUBLIC', 'service_role')), 'no column grants to anon/public/service_role');
  perform jt2_test.ok(not has_schema_privilege('authenticated', 'jellytime_private', 'usage'), 'authenticated has no usage on jellytime_private');
  perform jt2_test.ok(not has_schema_privilege('anon', 'jellytime_private', 'usage'), 'anon has no usage on jellytime_private');
  perform jt2_test.ok(not has_schema_privilege('anon', 'jellytime', 'usage'), 'anon has no usage on jellytime');
  perform jt2_test.ok(not has_schema_privilege('service_role', 'jellytime_private', 'usage'), 'service_role has no usage on jellytime_private');
  perform jt2_test.ok(has_schema_privilege('jellytime_server', 'jellytime_private', 'usage'), 'server role reaches jellytime_private');
  perform jt2_test.ok(not (select rolbypassrls or rolsuper from pg_roles where rolname = 'jellytime_server'), 'server role has no bypassrls/superuser');
  perform jt2_test.ok(not has_table_privilege('authenticated', 'jellytime.events', 'insert,update,delete'), 'users cannot write the events mirror');
  perform jt2_test.ok(not has_table_privilege('authenticated', 'jellytime.tasks', 'insert,update,delete'), 'users cannot write the tasks mirror');
  perform jt2_test.ok(not has_column_privilege('authenticated', 'jellytime.calendars', 'summary', 'update'), 'users cannot rename calendars');
  perform jt2_test.ok(has_column_privilege('authenticated', 'jellytime.calendars', 'selected', 'update'), 'users can (de)select calendars');
end $$;

-- 1. The server role writes mirror rows for both users and fills the private tables.
set role jellytime_server;
do $$
declare a uuid := 'aaaaaaaa-0000-4000-8000-000000000001'; b uuid := 'bbbbbbbb-0000-4000-8000-000000000002';
begin
  insert into jellytime.calendars (owner_id, google_id, summary, selected) values (a, 'pa@x', 'A primary', true), (b, 'pb@x', 'B primary', true), (a, 'shared@x', 'Shared', true), (b, 'shared@x', 'Shared', true);
  insert into jellytime.events (owner_id, calendar_id, google_id, title, all_day, start_at, end_at, range_start, range_end)
    values (a, 'pa@x', 'e1', 'A secret', false, now(), now() + interval '1 hour', now(), now() + interval '1 hour'),
           (b, 'pb@x', 'e1', 'B secret', false, now(), now() + interval '1 hour', now(), now() + interval '1 hour'),
           (a, 'shared@x', 's1', 'Shared A copy', false, now(), now() + interval '1 hour', now(), now() + interval '1 hour'),
           (b, 'shared@x', 's1', 'Shared B copy', false, now(), now() + interval '1 hour', now(), now() + interval '1 hour');
  insert into jellytime.task_lists (owner_id, google_id, title) values (a, 'L', 'A list'), (b, 'L', 'B list');
  insert into jellytime.tasks (owner_id, google_id, list_id, title) values (a, 't1', 'L', 'A task'), (b, 't1', 'L', 'B task');
  insert into jellytime_private.google_connections (owner_id, refresh_token_enc, refresh_token_iv, scopes) values (a, '\x00', '\x000000000000000000000000', '{openid}'), (b, '\x00', '\x000000000000000000000000', '{openid}');
  insert into jellytime_private.sync_state (owner_id, resource, sync_token) values (a, 'events:pa@x', 'tok-a'), (b, 'events:pb@x', 'tok-b');
  insert into jellytime_private.watch_channels (id, owner_id, kind, calendar_id, resource_id, token_hash, expires_at) values ('ch-a', a, 'events', 'pa@x', 'r', '\x01', now() + interval '1 day');
  insert into jellytime_private.oauth_states (state_hash, owner_id, browser_hash, code_verifier, expires_at) values ('\x02', a, '\x03', 'v', now() + interval '10 minutes');
  insert into jellytime_private.turnstile_passes (id_hash, expires_at) values ('\x04', now() + interval '10 minutes');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.events') = 4, 'server sees all events');
  perform jt2_test.ok(jt2_test.n('select * from jellytime_private.google_connections') = 2, 'server sees private tables');
end $$;

-- 2. User A, through the server's per-request transaction: sees only A's rows, writes only what is granted.
begin;
select jt2_test.as_user('aaaaaaaa-0000-4000-8000-000000000001');
do $$
declare a uuid := 'aaaaaaaa-0000-4000-8000-000000000001'; b uuid := 'bbbbbbbb-0000-4000-8000-000000000002';
begin
  perform jt2_test.ok(current_user = 'authenticated', 'running as authenticated');
  perform jt2_test.ok(auth.uid() = a, 'auth.uid() is A');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.calendars') = 2, 'A sees its 2 calendars');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.events') = 2, 'A sees its 2 events');
  perform jt2_test.ok(jt2_test.n($q$select * from jellytime.events where title like 'B%' or title = 'Shared B copy'$q$) = 0, 'A sees no B event text');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.tasks') = 1, 'A sees 1 task');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.task_lists') = 1, 'A sees 1 list');

  -- own rows
  insert into jellytime.prefs (owner_id, data) values (auth.uid(), '{"theme":"dark"}');
  insert into jellytime.profiles (owner_id, display_name) values (auth.uid(), 'A');
  insert into jellytime.jelly_tasks (owner_id, id, title, duration_min) values (auth.uid(), 'j1', 'A jelly', 30);
  insert into jellytime.jelly_meta (owner_id, task_id, duration_min) values (auth.uid(), 't1', 45);
  perform jt2_test.ok(jt2_test.n('select * from jellytime.jelly_tasks') = 1, 'A sees its jelly task');

  -- rows for someone else are refused by RLS (42501 = insufficient_privilege / RLS violation)
  perform jt2_test.ok(jt2_test.err(format($q$insert into jellytime.prefs (owner_id, data) values (%L, '{}')$q$, b)) = '42501', 'A cannot insert B prefs');
  perform jt2_test.ok(jt2_test.err(format($q$insert into jellytime.jelly_tasks (owner_id, id, title, duration_min) values (%L, 'x', 'x', 30)$q$, b)) = '42501', 'A cannot insert B jelly task');
  perform jt2_test.ok(jt2_test.err(format($q$insert into jellytime.jelly_meta (owner_id, task_id) values (%L, 't1')$q$, b)) = '42501', 'A cannot insert B jelly meta');
  perform jt2_test.ok(jt2_test.err($q$update jellytime.jelly_tasks set owner_id = 'bbbbbbbb-0000-4000-8000-000000000002' where id = 'j1'$q$) = '42501', 'A cannot hand a row to B');

  -- updates/deletes of B rows silently match nothing
  update jellytime.calendars set selected = false where owner_id = b;
  delete from jellytime.jelly_tasks where owner_id = b;
  update jellytime.calendars set selected = false, color_override = '#123456' where google_id = 'shared@x';

  -- mirror tables are read-only for users; calendar metadata beyond selected/colour is read-only
  perform jt2_test.ok(jt2_test.err($q$insert into jellytime.events (owner_id, calendar_id, google_id, all_day, start_date, end_date, range_start, range_end) values (auth.uid(), 'pa@x', 'x', true, '2026-01-01', '2026-01-02', now(), now())$q$) = '42501', 'A cannot insert events');
  perform jt2_test.ok(jt2_test.err($q$update jellytime.events set title = 'x'$q$) = '42501', 'A cannot update events');
  perform jt2_test.ok(jt2_test.err($q$delete from jellytime.events$q$) = '42501', 'A cannot delete events');
  perform jt2_test.ok(jt2_test.err($q$delete from jellytime.tasks$q$) = '42501', 'A cannot delete tasks');
  perform jt2_test.ok(jt2_test.err($q$update jellytime.calendars set summary = 'x'$q$) = '42501', 'A cannot rename calendars');
  perform jt2_test.ok(jt2_test.err($q$delete from jellytime.calendars$q$) = '42501', 'A cannot delete calendars');
  perform jt2_test.ok(jt2_test.err($q$insert into jellytime.calendars (owner_id, google_id) values (auth.uid(), 'new')$q$) = '42501', 'A cannot add calendars');

  -- server-only tables are unreachable
  perform jt2_test.ok(jt2_test.err('select * from jellytime_private.google_connections') = '42501', 'A cannot read google_connections');
  perform jt2_test.ok(jt2_test.err('select * from jellytime_private.sync_state') = '42501', 'A cannot read sync_state');
  perform jt2_test.ok(jt2_test.err('select * from jellytime_private.watch_channels') = '42501', 'A cannot read watch_channels');
  perform jt2_test.ok(jt2_test.err('select * from jellytime_private.oauth_states') = '42501', 'A cannot read oauth_states');
  perform jt2_test.ok(jt2_test.err('select * from jellytime_private.turnstile_passes') = '42501', 'A cannot read turnstile_passes');
  perform jt2_test.ok(jt2_test.err($q$insert into jellytime_private.turnstile_passes (id_hash, expires_at) values ('\x09', now())$q$) = '42501', 'A cannot mint turnstile passes');
end $$;
commit;

-- 3. User B sees its own world, untouched by A.
begin;
select jt2_test.as_user('bbbbbbbb-0000-4000-8000-000000000002');
do $$
begin
  perform jt2_test.ok(jt2_test.n('select * from jellytime.calendars where selected') = 2, 'B calendars still selected');
  perform jt2_test.ok(jt2_test.n($q$select * from jellytime.calendars where color_override is not null$q$) = 0, 'A colour override did not touch B');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.prefs') = 0, 'B sees no prefs of A');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.jelly_tasks') = 0, 'B sees no jelly tasks of A');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.jelly_meta') = 0, 'B sees no jelly meta of A');
  perform jt2_test.ok(jt2_test.n($q$select * from jellytime.events where title = 'B secret'$q$) = 1, 'B sees its event');
  perform jt2_test.ok(jt2_test.n($q$select * from jellytime.events where title like 'A%'$q$) = 0, 'B sees no A event');
end $$;
commit;

-- 4. Without claims, `authenticated` sees nothing (auth.uid() is null).
begin;
set local role authenticated;
do $$
begin
  perform jt2_test.ok(auth.uid() is null, 'no claims, no uid');
  perform jt2_test.ok(jt2_test.n('select * from jellytime.events') = 0, 'no claims, no rows');
end $$;
commit;
reset role;

-- 5. anon and service_role reach nothing.
begin;
set local role anon;
do $$
begin
  perform jt2_test.ok(jt2_test.err('select * from jellytime.events') = '42501', 'anon cannot read events');
  perform jt2_test.ok(jt2_test.err('select * from jellytime.prefs') = '42501', 'anon cannot read prefs');
  perform jt2_test.ok(jt2_test.err('select * from jellytime_private.google_connections') = '42501', 'anon cannot read tokens');
end $$;
commit;
begin;
set local role service_role;
do $$
begin
  perform jt2_test.ok(jt2_test.err('select * from jellytime_private.google_connections') = '42501', 'service_role cannot read tokens');
  perform jt2_test.ok(jt2_test.err('select * from jellytime.events') = '42501', 'service_role cannot read events');
end $$;
commit;

-- 6. Deleting the auth user (what GoTrue does) removes every row of that user, in every table.
delete from auth.users where id = 'aaaaaaaa-0000-4000-8000-000000000001';
do $$
declare a uuid := 'aaaaaaaa-0000-4000-8000-000000000001'; t text; c integer;
begin
  foreach t in array array['jellytime.profiles', 'jellytime.prefs', 'jellytime.calendars', 'jellytime.events', 'jellytime.task_lists', 'jellytime.tasks',
    'jellytime.jelly_meta', 'jellytime.jelly_tasks', 'jellytime_private.google_connections', 'jellytime_private.sync_state', 'jellytime_private.watch_channels', 'jellytime_private.oauth_states']
  loop
    execute format('select count(*) from %s where owner_id = %L', t, a) into c;
    perform jt2_test.ok(c = 0, format('cascade emptied %s for A', t));
  end loop;
  perform jt2_test.ok((select count(*) from jellytime.events) = 2, 'B events survive');
end $$;

select 'RLS assertions passed: ' || current_setting('jt2.n');
drop schema jt2_test cascade;
delete from auth.users;
