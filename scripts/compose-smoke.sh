#!/usr/bin/env bash
# Stage 06: proves compose.yaml as shipped (guest build) comes up healthy bound to loopback only.
# Uses its own compose project name, JELLY_PORT (default 4185; must be free), and always tears
# down its container, network and image. No volumes exist to delete. Never pulls.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
PORT="${JELLY_PORT:-4185}"
PROJECT="jelly-timeline-composesmoke"
# A distinct image tag so a developer's own jelly-timeline:local is never overwritten or removed.
export JELLY_PORT="$PORT" JELLY_IMAGE="jelly-timeline-composesmoke:local" VITE_SUPABASE_URL="" VITE_SUPABASE_ANON_KEY=""
command -v ss >/dev/null 2>&1 || { echo "ss (iproute2) is required for the free-port check" >&2; exit 2; }
if ss -ltn | awk '{print $4}' | grep -Eq "[:.]${PORT}\$"; then
  echo "port ${PORT} is already in use; set JELLY_PORT to a free port" >&2; exit 2
fi
cleanup() {
  docker compose -p "$PROJECT" down --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$JELLY_IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker compose -p "$PROJECT" config -q
echo "compose config valid"
docker compose -p "$PROJECT" build --pull=false -q 2>/dev/null || docker compose -p "$PROJECT" build -q
docker compose -p "$PROJECT" up -d --wait --wait-timeout 60
binding="$(docker compose -p "$PROJECT" port jelly-timeline 8080)"
echo "published: ${binding}"
[[ "$binding" == "127.0.0.1:${PORT}" ]] || { echo "FAIL: expected loopback-only binding 127.0.0.1:${PORT}, got ${binding}" >&2; exit 1; }
cid="$(docker compose -p "$PROJECT" ps -q jelly-timeline)"
[[ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.State.Health.Status}}' "$cid")" == "true healthy" ]] || { echo "FAIL: container not read-only+healthy" >&2; exit 1; }
[[ "$(curl -fsS "http://127.0.0.1:${PORT}/healthz")" == "ok" ]] || { echo "FAIL: /healthz" >&2; exit 1; }
[[ "$(curl -fsS "http://127.0.0.1:${PORT}/readyz")" == "ready" ]] || { echo "FAIL: /readyz" >&2; exit 1; }
body="$(curl -fsS "http://127.0.0.1:${PORT}/")"
[[ "$body" == *'<div id="root"></div>'* ]] || { echo "FAIL: app shell" >&2; exit 1; }
headers="$(curl -fsSI "http://127.0.0.1:${PORT}/")"
grep -qi "^content-security-policy: default-src 'self'" <<<"$headers" || { echo "FAIL: CSP header" >&2; exit 1; }
cleanup
! docker image inspect "$JELLY_IMAGE" >/dev/null 2>&1 || { echo "FAIL: smoke image not removed" >&2; exit 1; }
echo "COMPOSE SMOKE PASSED (loopback ${PORT}, read-only, healthy, /healthz /readyz /, CSP)"
