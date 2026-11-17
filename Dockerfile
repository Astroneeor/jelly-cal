# Jelly Calendar: static bundle served by Caddy as a nonroot user (ADR-0007, DEPLOY.md).
# Both base images are pinned by digest and were already present on the build host.
# Guest-only build (sync off):   docker build -t jelly-timeline .
# Sync build (PUBLIC values only): docker build --build-arg VITE_SUPABASE_URL=https://<project>.supabase.co \
#                                   --build-arg VITE_SUPABASE_ANON_KEY=<public anon key> -t jelly-timeline .
# Google sign-in:  --build-arg VITE_GOOGLE_CLIENT_ID=<id>.apps.googleusercontent.com (a public client id; see docs/GOOGLE-SETUP.md)
# Never pass a service-role key, database password or OAuth secret here; the build refuses JWTs whose role is not anon.

FROM node:22.23.4-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS build
WORKDIR /app
ENV CI=1 NPM_CONFIG_UPDATE_NOTIFIER=false PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json vite.config.ts playwright.config.ts index.html specimen.html ./
COPY src ./src
COPY tests ./tests
COPY deploy/check-public-config.mjs ./deploy/check-public-config.mjs
ARG VITE_SUPABASE_URL=""
ARG VITE_SUPABASE_ANON_KEY=""
ARG VITE_GOOGLE_CLIENT_ID=""
RUN node deploy/check-public-config.mjs && npm run build

FROM caddy:2-alpine@sha256:78bd35025c7ba85961dd149ae670315129954e77abe2383ac47c89106b35ade9 AS runtime
ARG VITE_SUPABASE_URL=""
ENV JELLY_CSP_CONNECT=${VITE_SUPABASE_URL} \
    XDG_CONFIG_HOME=/tmp/caddy-config \
    XDG_DATA_HOME=/tmp/caddy-data
LABEL org.opencontainers.image.title="jelly-timeline" \
      org.opencontainers.image.description="Calendar with jelly time (static bundle, Caddy, nonroot)"
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --start-interval=1s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
