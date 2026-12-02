-- Rollback for 0002_jellytime_v2.sql: both schemas with everything in them (which also drops every grant the server
-- role had), then the server role itself.
-- Destroys all Jellytime v2 data (mirrors can be re-synced from Google; prefs and own jelly tasks cannot).
begin;

drop schema if exists jellytime_private cascade;
drop schema if exists jellytime cascade;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'jellytime_server') then
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute 'revoke authenticated from jellytime_server';
    end if;
    execute 'drop role jellytime_server';
  end if;
end $$;

commit;
