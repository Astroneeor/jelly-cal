/** Entry point: config → Postgres → Google + sync services → HTTP on PORT (default 8080). */
import { serve } from '@hono/node-server';
import { resolve } from 'node:path';
import { createApp } from './app';
import { JwksCache } from './auth/jwt';
import { TurnstileGate } from './auth/turnstile';
import { ConfigError, loadConfig } from './config';
import { PgStore } from './db/pg';
import { GoogleConnections } from './google/connection';
import { Hub } from './http/hub';
import { createLogger } from './log';
import { CalendarSync } from './sync/calendar';
import { TaskSync } from './sync/tasks';
import { WatchManager } from './sync/watch';
import { SyncWorker } from './sync/worker';

function main() {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) { process.stderr.write(`${e.message}\n`); process.exit(2); }
    throw e;
  }
  const log = createLogger(cfg.logLevel);
  const store = new PgStore(cfg.databaseUrl);
  const hub = new Hub();
  const f = globalThis.fetch.bind(globalThis);
  const conns = new GoogleConnections({
    store, hub, log, fetch: f, clientId: cfg.googleClientId, clientSecret: cfg.googleClientSecret, publicOrigin: cfg.publicOrigin, tokenKey: cfg.tokenEncKey,
  });
  const api = (owner: string) => conns.api(owner);
  const calendars = new CalendarSync({ store, hub, log, api });
  const tasks = new TaskSync({ store, hub, api });
  const watch = new WatchManager({ store, log, api, publicOrigin: cfg.publicOrigin });
  const worker = new SyncWorker({ store, log, conns, calendars, tasks, watch });
  const turnstile = new TurnstileGate({
    store, log, fetch: f, secret: cfg.turnstileSecret, disabled: cfg.turnstileDisabled, cookieKey: cfg.cookieSecret, hostname: new URL(cfg.publicOrigin).hostname,
  });
  const app = createApp({
    store, hub, log, conns, calendars, watch, worker, turnstile, fetch: f,
    jwtKeys: new JwksCache(cfg.jwksUrl, f), jwtIssuer: cfg.jwtIssuer, gotrueUrl: cfg.gotrueUrl, serviceRoleKey: cfg.serviceRoleKey,
    publicOrigin: cfg.publicOrigin, staticDir: resolve(cfg.staticDir), clientIpHeader: cfg.clientIpHeader,
  });

  const server = serve({ fetch: app.fetch, port: cfg.port, hostname: '0.0.0.0' }, (info) => {
    log.info('listening', { port: info.port, turnstile: cfg.turnstileDisabled ? 'disabled' : 'on', worker: cfg.workerDisabled ? 'off' : 'on', push: watch.enabled ? 'on' : 'off' });
  });
  if (!cfg.workerDisabled) worker.start();

  let stopping = false;
  const shutdown = (sig: string) => {
    if (stopping) return;
    stopping = true;
    log.info('shutting down', { sig });
    server.close();
    void worker.stop().then(() => store.close()).finally(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', { err: e instanceof Error ? e.name : 'unknown' }));
}

main();
