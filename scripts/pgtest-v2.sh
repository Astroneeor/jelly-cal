#!/usr/bin/env bash
# Jellytime v2 database tests: migration 0002 (twice: idempotent), two-user RLS + privilege checks (SQL), rollback,
# re-apply, then the server's Postgres integration suite (server/test/*.pg.test.ts) against the same database,
# connected as the dedicated jellytime_server role.
#
# Host safety: one throwaway container named jt2-server-pgtest-<pid>, from an image that is already local
# (never pulls), tmpfs data, port published on 127.0.0.1 only (random), removed on exit.
#   PGTEST_IMAGE=postgres:16-alpine (default, with supabase/tests/v2/00_shim.sql)
#   PGTEST_IMAGE=supabase/postgres:17.6.1.136 (real Supabase roles and auth schema; no shim)
set -euo pipefail

IMAGE="${PGTEST_IMAGE:-postgres:16-alpine}"
NAME="jt2-server-pgtest-$$"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG="$ROOT/supabase/migrations/0002_jellytime_v2.sql"
DOWN="$ROOT/supabase/rollback/0002_jellytime_v2.down.sql"
TESTS="$ROOT/supabase/tests/v2"
PW="pgtest-throwaway-$$"
SUPA=0
case "$IMAGE" in supabase/postgres*) SUPA=1 ;; esac

command -v docker >/dev/null 2>&1 || { echo "docker is not installed; cannot run database tests." >&2; exit 3; }
docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "Image $IMAGE is not present locally and this script never pulls." >&2; exit 3; }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --pull never --name "$NAME" --memory 1g --pids-limit 512 \
  --tmpfs /var/lib/postgresql/data -p 127.0.0.1::5432 \
  -e POSTGRES_PASSWORD="$PW" "$IMAGE" >/dev/null

ready=0
for _ in $(seq 1 90); do
  if [ "$SUPA" = 1 ]; then
    docker logs "$NAME" 2>&1 | grep -q "PostgreSQL init process complete" && docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && { ready=1; break; }
  else
    n=$(docker logs "$NAME" 2>&1 | grep -c "ready to accept connections" || true)
    [ "$n" -ge 2 ] && docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && { ready=1; break; }
  fi
  sleep 1
done
[ "$ready" = 1 ] || { echo "Postgres did not become ready." >&2; docker logs "$NAME" 2>&1 | tail -n 20 >&2; exit 4; }
sleep 2

PSQL=(docker exec -i -e PGPASSWORD="$PW" -e PGOPTIONS='-c client_min_messages=warning' "$NAME" psql -v ON_ERROR_STOP=1 -q -U postgres -h 127.0.0.1 -d postgres)
psql_file() { "${PSQL[@]}" < "$1"; }
psql_sql()  { "${PSQL[@]}" -tA -c "$1"; }

if [ "$SUPA" = 0 ]; then echo "== shim"; psql_file "$TESTS/00_shim.sql"; fi
echo "== hostile default privileges"; psql_file "$TESTS/05_default_privileges.sql"
echo "== migration";                  psql_file "$MIG"
echo "== migration again (idempotent)"; psql_file "$MIG"
# Test-only: let the test session switch into the server role (on Supabase, postgres is not a superuser).
psql_sql "grant jellytime_server to postgres" >/dev/null
echo "== rls + privilege tests";      psql_file "$TESTS/10_rls.sql"
echo "== rollback";                   psql_file "$DOWN"
left=$(psql_sql "select count(*) from pg_namespace where nspname in ('jellytime','jellytime_private')")
role=$(psql_sql "select count(*) from pg_roles where rolname = 'jellytime_server'")
[ "$left" = 0 ] && [ "$role" = 0 ] || { echo "FAIL: rollback left schemas=$left role=$role" >&2; exit 1; }
echo "rollback removed both schemas and the role"
echo "== migration (re-apply after rollback)"; psql_file "$MIG"
psql_sql "grant jellytime_server to postgres" >/dev/null

PORT=$(docker port "$NAME" 5432/tcp | head -n1 | sed 's/.*://')
psql_sql "alter role jellytime_server login password '$PW'" >/dev/null
echo "== server integration suite (as jellytime_server)"
cd "$ROOT/server"
PGTEST_URL="postgres://jellytime_server:$PW@127.0.0.1:$PORT/postgres" \
PGTEST_ADMIN_URL="postgres://postgres:$PW@127.0.0.1:$PORT/postgres" \
  npx vitest run test/*.pg.test.ts

echo "DATABASE TESTS PASSED ($IMAGE)"
