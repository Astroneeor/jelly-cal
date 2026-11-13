#!/usr/bin/env bash
# RLS test harness (ADR-0006, F-11..F-13, F-16).
# Host safety: touches exactly one container, named jelly-timeline-pgtest, from the already-local
# image postgres:16-alpine. No published ports, no volumes, no custom networks, no prune, no sudo.
set -euo pipefail

NAME="jelly-timeline-pgtest"
IMAGE="postgres:16-alpine"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG="$ROOT/supabase/migrations/0001_jelly_timeline.sql"
DOWN="$ROOT/supabase/rollback/0001_jelly_timeline.down.sql"
TESTS="$ROOT/supabase/tests"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is not installed; cannot run RLS tests (RLS stays unverified)." >&2
  exit 3
fi
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "Image $IMAGE is not present locally and this script never pulls. Cannot run RLS tests." >&2
  exit 3
fi

container_exists() { docker ps -a --format '{{.Names}}' | grep -qx "$NAME"; }
cleanup() {
  if container_exists; then docker rm -f "$NAME" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

# A leftover container with this exact name is ours; remove it first.
cleanup

docker run -d --pull never --name "$NAME" --memory 512m --pids-limit 256 \
  --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_PASSWORD=pgtest-throwaway \
  "$IMAGE" >/dev/null

# The image's entrypoint starts a temporary server for init, then restarts: wait for the second
# "ready to accept connections" and a successful pg_isready, at most ~40 s.
ready=0
for _ in $(seq 1 40); do
  n=$(docker logs "$NAME" 2>&1 | grep -c "ready to accept connections" || true)
  if [ "$n" -ge 2 ] && docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "Postgres did not become ready within 40 s." >&2
  docker logs "$NAME" 2>&1 | tail -n 20 >&2 || true
  exit 4
fi

psql_file() { docker exec -i "$NAME" psql -v ON_ERROR_STOP=1 -q -U postgres < "$1"; }
psql_sql()  { docker exec -i "$NAME" psql -v ON_ERROR_STOP=1 -q -tA -U postgres -c "$1"; }

echo "== shim";      psql_file "$TESTS/00_supabase_shim.sql"
# What a real Supabase project has before any migration: default privileges granting ALL on new
# public tables and functions to anon and authenticated. The migration must hold up against them.
echo "== supabase default privileges"; psql_file "$TESTS/review-00-supabase-default-privileges.sql"
echo "== migration"; psql_file "$MIG"
echo "== rls tests"; psql_file "$TESTS/10_rls.sql"
echo "== privilege review tests"; psql_file "$TESTS/review-10-privileges.sql"
echo "== rollback";  psql_file "$DOWN"

left=$(psql_sql "select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('profiles','schedules','anchors','tasks','task_allocations','schedule_revisions')) + (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'commit_schedule')")
if [ "$left" != "0" ]; then
  echo "FAIL: rollback left $left objects behind." >&2
  exit 1
fi
echo "rollback removed all six tables and commit_schedule"

echo "== migration again (re-runnable)"; psql_file "$MIG"
have=$(psql_sql "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('profiles','schedules','anchors','tasks','task_allocations','schedule_revisions')")
if [ "$have" != "6" ]; then
  echo "FAIL: re-applied migration produced $have tables, expected 6." >&2
  exit 1
fi
# Needs empty tables: runs on the freshly re-applied migration, after the rollback emptied everything.
echo "== security definer re-review tests (fresh tables)"; psql_file "$TESTS/rereview-20-definer.sql"

echo "RLS TESTS PASSED"
