-- Worst case before the migration: global default privileges granting ALL on every new table (in any schema) to
-- anon, authenticated and service_role. 0002 must still end with only its own minimal grants.
alter default privileges grant all on tables to anon, authenticated, service_role;
alter default privileges grant all on sequences to anon, authenticated, service_role;
