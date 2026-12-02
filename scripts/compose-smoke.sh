#!/usr/bin/env bash
# Validates the two compose files without starting anything (the app needs real secrets to run):
#   compose.yaml                 local/Coolify deploy: loopback-only port, read-only, caps dropped, jelly-net external
#   deploy/homelab/compose.yaml  homelab stack: no host ports, Traefik labels for jelly.neeorlab.dev, coolify + jelly-net
# For a running image use: node scripts/container-smoke.mjs
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 2; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

JELLY_PORT=4185 docker compose -f compose.yaml --env-file /dev/null config --format json > "$tmp/app.json"
touch "$tmp/.env"   # the homelab stack reads its secrets from .env next to compose.yaml; an empty one is enough here
JELLY_SRC="$PWD" docker compose -f deploy/homelab/compose.yaml --project-directory "$tmp" config --format json > "$tmp/homelab.json"

python3 - "$tmp/app.json" "$tmp/homelab.json" <<'PY'
import json, sys
app = json.load(open(sys.argv[1]))["services"]["jellytime"]
lab = json.load(open(sys.argv[2]))["services"]["jellytime"]
fails = []
def check(name, ok):
    print(("PASS  " if ok else "FAIL  ") + name)
    if not ok: fails.append(name)
for label, s in (("compose.yaml", app), ("homelab", lab)):
    check(f"{label}: read_only", s.get("read_only") is True)
    check(f"{label}: cap_drop ALL", s.get("cap_drop") == ["ALL"])
    check(f"{label}: no-new-privileges", "no-new-privileges:true" in s.get("security_opt", []))
    check(f"{label}: init", s.get("init") is True)
    check(f"{label}: healthcheck on /healthz", "/healthz" in " ".join(s["healthcheck"]["test"]))
    check(f"{label}: on jelly-net", "jelly-net" in s.get("networks", {}))
    check(f"{label}: build arg VITE_TURNSTILE_SITE_KEY only", list(s["build"].get("args", {})) == ["VITE_TURNSTILE_SITE_KEY"])
ports = app.get("ports", [])
check("compose.yaml: only a loopback port", len(ports) == 1 and ports[0].get("host_ip") == "127.0.0.1" and ports[0]["target"] == 8080)
check("homelab: no host ports", not lab.get("ports"))
check("homelab: on coolify network", "coolify" in lab.get("networks", {}))
L = lab.get("labels", {})
check("homelab: Traefik router for jelly.neeorlab.dev on the http entrypoint",
      L.get("traefik.enable") == "true" and L.get("traefik.http.routers.jellytime.rule") == "Host(`jelly.neeorlab.dev`)"
      and L.get("traefik.http.routers.jellytime.entrypoints") == "http"
      and L.get("traefik.http.services.jellytime.loadbalancer.server.port") == "8080"
      and L.get("traefik.docker.network") == "coolify")
check("homelab: no compress middleware (SSE)", not any("compress" in k for k in L))
print("\nCOMPOSE CONFIG: " + ("PASS" if not fails else f"FAIL ({len(fails)})"))
sys.exit(1 if fails else 0)
PY
