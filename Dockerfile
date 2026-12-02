# syntax=docker/dockerfile:1
# Jellytime v2: one image = the built React SPA (dist/) + the Node/Hono server (server/dist/main.js).
# The server serves the SPA from STATIC_DIR, the /api and /auth/v1 routes, and /healthz + /readyz on :8080.
# See DEPLOY.md and deploy/SECURITY-HEADERS.md.
#
#   docker build --build-arg VITE_TURNSTILE_SITE_KEY=<public site key> -t jellytime:local .
#
# Only PUBLIC values are build args (they end up in the browser bundle). Every secret is runtime env (.env).
# Runs as the unprivileged `node` user (uid 1000) and writes nothing to its filesystem, so it works with
# `read_only: true`, `cap_drop: [ALL]` and `no-new-privileges` (a /tmp tmpfs is provided by compose).
#
# Build contract with server/ (see DEPLOY.md "Image layout"):
#   server/package.json + server/package-lock.json, `npm run build` writes server/dist/main.js
#   (bundling any ../src/cal imports), runtime dependencies listed under "dependencies".

ARG NODE_IMAGE=node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a

# ---- 1. web: npm ci + vite build -> /app/dist ------------------------------------------------------
FROM ${NODE_IMAGE} AS web
WORKDIR /app
ENV CI=1 NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json package-lock.json .npmrc ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts
# .dockerignore is an allowlist: root configs, *.html, src/, public/, server/, deploy/check-public-config.mjs.
COPY . .
ARG VITE_TURNSTILE_SITE_KEY=""
RUN node deploy/check-public-config.mjs && npx vite build

# ---- 2. server: npm ci + build -> /app/server/dist/main.js, then prune to production deps ----------
FROM ${NODE_IMAGE} AS server
WORKDIR /app/server
ENV CI=1 NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false
COPY server/package.json server/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts
# The server imports pure shared modules from ../src/cal and ../src/time (no React); its build bundles them.
COPY server/ ./
COPY src/cal /app/src/cal
COPY src/time /app/src/time
RUN npm run build \
 && test -f dist/main.js \
 && npm prune --omit=dev --ignore-scripts \
 && mkdir -p node_modules

# ---- 3. runtime -------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
LABEL org.opencontainers.image.title="jellytime" \
      org.opencontainers.image.description="Jellytime v2: calendar + flexible tasks (SPA + Node server, nonroot)"
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/dist \
    NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app
# Root-owned files: the app user can read but not modify anything in the image.
COPY --from=web    /app/dist                /app/dist
COPY --from=server /app/server/package.json /app/server/package.json
COPY --from=server /app/server/node_modules /app/server/node_modules
COPY --from=server /app/server/dist         /app/server/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --start-interval=1s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "--enable-source-maps", "server/dist/main.js"]
