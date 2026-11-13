-- Independent review (gate 4). [Now run by scripts/pgtest.sh between the shim and the migration.]
-- Models what a real Supabase project already has before any migration: default privileges that
-- grant ALL on new public tables/functions to anon and authenticated (Supabase's stock setup).
-- Run order on a throwaway postgres:16-alpine (see review-10-privileges.sql header):
--   00_supabase_shim.sql -> review-00-supabase-default-privileges.sql -> migration -> review-10-privileges.sql
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
