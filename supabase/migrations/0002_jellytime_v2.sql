-- Jellytime v2 schema (docs/superpowers/specs/2026-12-01-jellytime-v2-design.md, "2. Database").
--
-- Two schemas, so nothing collides with the v1 tables in `public` (profiles, tasks, ...), which v2 does not use:
--   jellytime          user tables. RLS enabled and forced; `authenticated` sees only owner_id = auth.uid().
--   jellytime_private  server-only tables (encrypted Google tokens, sync state, push channels, OAuth states,
--                      Turnstile passes). No usage or table grants for anon / authenticated / service_role.
--
-- Server role: `jellytime_server` (created NOLOGIN here; the operator gives it a password and LOGIN, see
-- server/README.md). It owns no objects, may `set role authenticated` for per-request RLS, and reaches all tables
-- through explicit policies `to jellytime_server`. Nothing here needs BYPASSRLS or superuser at run time.
--
-- Idempotent: safe to run again (create ... if not exists, policies dropped and recreated, grants re-applied).
-- Plain SQL: runs on Supabase and on plain Postgres 16+ with the shim in supabase/tests/v2/00_shim.sql.
begin;
set local client_min_messages = warning;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'jellytime_server') then
    create role jellytime_server nologin noinherit;
  end if;
end $$;

-- The server switches to `authenticated` per request (set local role); membership is all it needs.
grant authenticated to jellytime_server;

create schema if not exists jellytime;
create schema if not exists jellytime_private;

-- ---------------------------------------------------------------- user tables

create table if not exists jellytime.profiles (
  owner_id      uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  display_name  text check (display_name is null or char_length(display_name) <= 200),
  avatar_url    text check (avatar_url is null or char_length(avatar_url) <= 2000),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists jellytime.prefs (
  owner_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data        jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and pg_column_size(data) <= 32768),
  updated_at  timestamptz not null default now()
);

create table if not exists jellytime.calendars (
  owner_id          uuid not null references auth.users (id) on delete cascade,
  google_id         text not null check (char_length(google_id) between 1 and 1024),
  summary           text not null default '',
  color             text not null default '#7c9cff',
  color_override    text check (color_override is null or color_override ~ '^#[0-9a-fA-F]{6}$'),
  access_role       text not null default 'reader' check (access_role in ('owner', 'writer', 'reader', 'freeBusyReader')),
  is_primary        boolean not null default false,
  hidden_in_google  boolean not null default false,
  time_zone         text,
  selected          boolean not null default false,
  sync_status       text not null default 'idle' check (sync_status in ('idle', 'syncing', 'error')),
  updated_at        timestamptz not null default now(),
  primary key (owner_id, google_id)
);

create table if not exists jellytime.events (
  owner_id            uuid not null references auth.users (id) on delete cascade,
  calendar_id         text not null,
  google_id           text not null check (char_length(google_id) between 1 and 1024),
  recurring_event_id  text,
  title               text not null default '',
  all_day             boolean not null,
  start_at            timestamptz,
  end_at              timestamptz,
  start_date          date,
  end_date            date,
  tz                  text not null default 'UTC',
  location            text,
  description         text,
  etag                text,
  html_link           text,
  google_updated      timestamptz,
  status              text not null default 'confirmed',
  range_start         timestamptz not null,
  range_end           timestamptz not null,
  primary key (owner_id, calendar_id, google_id),
  foreign key (owner_id, calendar_id) references jellytime.calendars (owner_id, google_id) on delete cascade,
  check ((all_day and start_date is not null and end_date is not null) or (not all_day and start_at is not null and end_at is not null)),
  check (range_end >= range_start)
);
create index if not exists events_owner_range on jellytime.events (owner_id, range_start, range_end);
create index if not exists events_owner_series on jellytime.events (owner_id, calendar_id, recurring_event_id);

create table if not exists jellytime.task_lists (
  owner_id    uuid not null references auth.users (id) on delete cascade,
  google_id   text not null check (char_length(google_id) between 1 and 1024),
  title       text not null default '',
  selected    boolean not null default true,
  updated_at  timestamptz not null default now(),
  primary key (owner_id, google_id)
);

create table if not exists jellytime.tasks (
  owner_id        uuid not null references auth.users (id) on delete cascade,
  google_id       text not null check (char_length(google_id) between 1 and 1024),
  list_id         text not null,
  title           text not null default '',
  notes           text,
  due             date,
  completed       boolean not null default false,
  position        text,
  parent          text,
  google_updated  timestamptz,
  primary key (owner_id, google_id),
  foreign key (owner_id, list_id) references jellytime.task_lists (owner_id, google_id) on delete cascade
);

create table if not exists jellytime.jelly_meta (
  owner_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id        text not null check (char_length(task_id) between 1 and 1024),
  duration_min   integer check (duration_min is null or duration_min between 5 and 1440),
  time_window    jsonb check (time_window is null or jsonb_typeof(time_window) = 'object'),
  date_override  date,
  pin_min        integer check (pin_min is null or pin_min between 0 and 1439),
  done           boolean not null default false,
  updated_at     timestamptz not null default now(),
  primary key (owner_id, task_id)
);

create table if not exists jellytime.jelly_tasks (
  owner_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id            text not null check (id ~ '^[A-Za-z0-9_-]{1,100}$'),
  title         text not null check (char_length(title) between 1 and 300),
  date          date,
  duration_min  integer not null check (duration_min between 5 and 1440),
  done          boolean not null default false,
  time_window   jsonb check (time_window is null or jsonb_typeof(time_window) = 'object'),
  pin_min       integer check (pin_min is null or pin_min between 0 and 1439),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (owner_id, id)
);

-- ---------------------------------------------------------------- server-only tables

create table if not exists jellytime_private.google_connections (
  owner_id           uuid primary key references auth.users (id) on delete cascade,
  google_sub         text,
  google_email       text,
  refresh_token_enc  bytea not null,
  refresh_token_iv   bytea not null check (octet_length(refresh_token_iv) = 12),
  key_id             text not null default 'v1',
  scopes             text[] not null default '{}',
  status             text not null default 'ok' check (status in ('ok', 'needs_reconnect')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table if not exists jellytime_private.sync_state (
  owner_id      uuid not null references auth.users (id) on delete cascade,
  resource      text not null check (char_length(resource) between 1 and 1100),
  sync_token    text,
  window_start  timestamptz,
  window_end    timestamptz,
  last_sync_at  timestamptz,
  last_error    text,
  primary key (owner_id, resource)
);

create table if not exists jellytime_private.watch_channels (
  id           text primary key,
  owner_id     uuid not null references auth.users (id) on delete cascade,
  kind         text not null check (kind in ('events', 'calendarList')),
  calendar_id  text,
  resource_id  text not null,
  token_hash   bytea not null,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now()
);
create index if not exists watch_channels_owner on jellytime_private.watch_channels (owner_id);
create index if not exists watch_channels_expiry on jellytime_private.watch_channels (expires_at);

create table if not exists jellytime_private.oauth_states (
  state_hash     bytea primary key,
  owner_id       uuid not null references auth.users (id) on delete cascade,
  browser_hash   bytea not null,
  code_verifier  text not null,
  return_to      text not null default '/settings',
  expires_at     timestamptz not null
);

create table if not exists jellytime_private.turnstile_passes (
  id_hash     bytea primary key,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- RLS

do $$
declare t text;
begin
  foreach t in array array['jellytime.profiles', 'jellytime.prefs', 'jellytime.calendars', 'jellytime.events',
    'jellytime.task_lists', 'jellytime.tasks', 'jellytime.jelly_meta', 'jellytime.jelly_tasks',
    'jellytime_private.google_connections', 'jellytime_private.sync_state', 'jellytime_private.watch_channels',
    'jellytime_private.oauth_states', 'jellytime_private.turnstile_passes']
  loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- privileges
-- Start from nothing (a Supabase project may have default privileges granting ALL to anon / authenticated /
-- service_role), then grant the minimum.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role']
  loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema jellytime from %I', r);
      execute format('revoke all on all tables in schema jellytime_private from %I', r);
      execute format('revoke all on schema jellytime_private from %I', r);
      execute format('revoke all on schema jellytime from %I', r);
    end if;
  end loop;
end $$;
revoke all on all tables in schema jellytime from public;
revoke all on all tables in schema jellytime_private from public;
revoke all on schema jellytime from public;
revoke all on schema jellytime_private from public;

grant usage on schema jellytime to authenticated, jellytime_server;
grant usage on schema jellytime_private to jellytime_server;

-- What a signed-in user may do directly (through the server's per-request `authenticated` transaction).
grant select, insert, update on jellytime.profiles to authenticated;
grant select, insert, update, delete on jellytime.prefs to authenticated;
grant select on jellytime.calendars to authenticated;
grant update (selected, color_override, updated_at) on jellytime.calendars to authenticated;
grant select on jellytime.events to authenticated;
grant select on jellytime.task_lists to authenticated;
grant update (selected, updated_at) on jellytime.task_lists to authenticated;
grant select on jellytime.tasks to authenticated;
grant select, insert, update, delete on jellytime.jelly_meta to authenticated;
grant select, insert, update, delete on jellytime.jelly_tasks to authenticated;

grant select, insert, update, delete on all tables in schema jellytime to jellytime_server;
grant select, insert, update, delete on all tables in schema jellytime_private to jellytime_server;

-- ---------------------------------------------------------------- policies

do $$
declare t text;
begin
  -- Owner policies for `authenticated`, one per operation (grants above decide which operations exist at all).
  foreach t in array array['profiles', 'prefs', 'calendars', 'events', 'task_lists', 'tasks', 'jelly_meta', 'jelly_tasks']
  loop
    execute format('drop policy if exists %I on jellytime.%I', t || '_select_own', t);
    execute format('drop policy if exists %I on jellytime.%I', t || '_insert_own', t);
    execute format('drop policy if exists %I on jellytime.%I', t || '_update_own', t);
    execute format('drop policy if exists %I on jellytime.%I', t || '_delete_own', t);
    execute format('drop policy if exists %I on jellytime.%I', t || '_server', t);
    execute format('create policy %I on jellytime.%I for select to authenticated using (owner_id = auth.uid())', t || '_select_own', t);
    execute format('create policy %I on jellytime.%I for insert to authenticated with check (owner_id = auth.uid())', t || '_insert_own', t);
    execute format('create policy %I on jellytime.%I for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid())', t || '_update_own', t);
    execute format('create policy %I on jellytime.%I for delete to authenticated using (owner_id = auth.uid())', t || '_delete_own', t);
    execute format('create policy %I on jellytime.%I for all to jellytime_server using (true) with check (true)', t || '_server', t);
  end loop;
  foreach t in array array['google_connections', 'sync_state', 'watch_channels', 'oauth_states', 'turnstile_passes']
  loop
    execute format('drop policy if exists %I on jellytime_private.%I', t || '_server', t);
    execute format('create policy %I on jellytime_private.%I for all to jellytime_server using (true) with check (true)', t || '_server', t);
  end loop;
end $$;

commit;
