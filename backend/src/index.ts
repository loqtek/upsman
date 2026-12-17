import fs from 'node:fs';
import path from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { ensureDefaultAdmin, registerAuth, SESSION_COOKIE, Sessions } from './auth.js';
import { config } from './config.js';
import { openDb } from './db.js';
import { Hub } from './hub.js';
import { AppLog } from './log.js';
import { NutSupervisor } from './nut/supervisor.js';
import { PlanEngine } from './plans/engine.js';
import { ScriptRunner } from './plans/runner.js';
import { SshKeys } from './plans/ssh.js';
import { registerPlanRoutes } from './routes/plans.js';
import { startRetention } from './retention.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerUpsRoutes } from './routes/ups.js';
import { SettingsStore } from './settings.js';
import { UpsMonitor } from './ups/monitor.js';
import { Simulator } from './ups/simulator.js';
import { resolveUsbPort } from './usb.js';

async function main() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = openDb(path.join(config.dataDir, 'upsman.db'));
  const log = new AppLog(db);
  const settings = new SettingsStore(db);
  const sessions = new Sessions(db);
  const hub = new Hub();
  const sim = new Simulator();
  const nut = new NutSupervisor(log, {
    port: config.nutPort,
    confDir: config.nutConfDir,
    stateDir: config.nutStateDir,
    resolvePort: (port, vendorId) => resolveUsbPort(config.sysUsbDir, port, vendorId),
  });

  log.info('system', `upsman ${config.version} starting`);
  await ensureDefaultAdmin(db, log);
  nut.init();

  log.on('entry', (entry) => hub.broadcast({ type: 'log', entry }));
  settings.on('change', (s) => hub.broadcast({ type: 'settings', settings: s }));

  const monitor = new UpsMonitor({ db, log, settings, nut, sim, hub, nutPort: config.nutPort });
  const runner = new ScriptRunner({ db, log, hub, dataDir: config.dataDir });
  const engine = new PlanEngine({ db, log, hub, settings, monitor, runner });
  const ssh = new SshKeys(config.dataDir, log);
  await ssh.ensure();
  const retention = startRetention(db, log, settings, sessions);

  const app = Fastify({ logger: false, trustProxy: true, bodyLimit: 256 * 1024 });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      const where = first?.path.length ? `${first.path.join('.')}: ` : '';
      return reply.code(400).send({ error: `${where}${first?.message ?? 'Invalid request'}`, issues: err.issues });
    }
    const e = err as { statusCode?: number; message?: string };
    const status = e.statusCode ?? 500;
    if (status >= 500) log.error('http', String(e.message ?? err));
    return reply.code(status).send({ error: status >= 500 ? 'Internal server error' : (e.message ?? 'Error') });
  });

  // Basic hardening for a LAN web app; 'unsafe-inline' styles are needed by the chart library.
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
        "connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
  });

  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket);
  const pruneSockets = () =>
    hub.prune((token) => {
      const u = sessions.lookup(token);
      return !!u && !u.mustChangePassword;
    });
  registerAuth(app, db, log, sessions, pruneSockets);
  const socketTimer = setInterval(pruneSockets, 60_000);
  registerSystemRoutes(app, { log, settings, nut, prune: retention.prune });
  registerUpsRoutes(app, { db, log, monitor, sim, nut });
  registerPlanRoutes(app, { db, log, runner, engine, ssh, monitor });

  app.get('/ws', { websocket: true }, (socket, req) => {
    hub.add(socket, req.cookies[SESSION_COOKIE]);
    socket.send(
      JSON.stringify({
        type: 'snapshot',
        ups: monitor.list(),
        plans: engine.allStatus(),
        settings: settings.get(),
        logs: log.query({ limit: 200 }).reverse(),
      }),
    );
  });

  if (config.staticDir && fs.existsSync(config.staticDir)) {
    await app.register(fastifyStatic, { root: config.staticDir, wildcard: false });
    // Single-page app: unknown non-API paths serve index.html
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && req.url !== '/ws') {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  await monitor.start();
  await app.listen({ port: config.port, host: config.host });
  log.info('system', `Web UI listening on http://${config.host}:${config.port}`);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('system', `Received ${signal}, shutting down`);
    monitor.stop();
    retention.stop();
    clearInterval(socketTimer);
    runner.stopAll();
    await app.close().catch(() => undefined);
    await nut.shutdown().catch(() => undefined);
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
