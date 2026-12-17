import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DB } from '../db.js';
import type { AppLog } from '../log.js';
import type { PlanEngine } from '../plans/engine.js';
import type { ScriptRunner } from '../plans/runner.js';
import type { SshKeys } from '../plans/ssh.js';
import type { ScriptRow, StageRow } from '../plans/types.js';
import type { UpsMonitor } from '../ups/monitor.js';

const idParam = z.object({ id: z.coerce.number().int().positive() });

const scriptSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(''),
  content: z.string().min(1, 'The script is empty').max(64 * 1024),
  timeoutSec: z.number().int().min(5).max(3600).default(120),
});

const optNum = (min: number, max: number) => z.number().min(min).max(max).nullable().default(null);

const stageSchema = z
  .object({
    kind: z.enum(['shutdown', 'restore']),
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean().default(true),
    parallel: z.boolean().default(false),
    chargeBelow: optNum(1, 100),
    runtimeBelowSec: optNum(0, 86_400),
    onBatterySec: optNum(0, 86_400),
    onLowBattery: z.boolean().default(false),
    chargeAbove: optNum(0, 100),
    delaySec: z.number().int().min(0).max(86_400).default(0),
    onlyIfShutdown: z.boolean().default(true),
    scriptIds: z.array(z.number().int().positive()).max(50).default([]),
  })
  .superRefine((v, ctx) => {
    if (
      v.kind === 'shutdown' &&
      v.chargeBelow === null &&
      v.runtimeBelowSec === null &&
      v.onBatterySec === null &&
      !v.onLowBattery
    ) {
      ctx.addIssue({ code: 'custom', path: ['chargeBelow'], message: 'Choose at least one trigger for a shutdown stage' });
    }
    if (new Set(v.scriptIds).size !== v.scriptIds.length) {
      ctx.addIssue({ code: 'custom', path: ['scriptIds'], message: 'A script is listed twice' });
    }
  });

const hostRe = /^[A-Za-z0-9._:-]{1,253}$/;
const userRe = /^[A-Za-z0-9._-]{1,64}$/;

export function registerPlanRoutes(
  app: FastifyInstance,
  deps: { db: DB; log: AppLog; runner: ScriptRunner; engine: PlanEngine; ssh: SshKeys; monitor: UpsMonitor },
) {
  const { db, log, runner, engine, ssh, monitor } = deps;

  const getScript = (id: number) => db.prepare('SELECT * FROM scripts WHERE id = ?').get(id) as ScriptRow | undefined;
  const getStage = (id: number) => db.prepare('SELECT * FROM stages WHERE id = ?').get(id) as StageRow | undefined;

  const scriptDto = (s: ScriptRow) => {
    const usedIn = db
      .prepare(
        `SELECT st.id, st.name, st.kind, st.ups_id AS upsId FROM stage_scripts ss JOIN stages st ON st.id = ss.stage_id
         WHERE ss.script_id = ? ORDER BY st.ups_id, st.kind, st.position`,
      )
      .all(s.id);
    const lastRun = runner.list({ limit: 1, scriptId: s.id })[0] ?? null;
    return {
      id: s.id,
      name: s.name,
      description: s.description,
      content: s.content,
      timeoutSec: s.timeout_sec,
      createdAt: s.created_at,
      updatedAt: s.updated_at,
      usedIn,
      lastRun,
    };
  };

  const stageDto = (s: StageRow) => ({
    id: s.id,
    upsId: s.ups_id,
    kind: s.kind,
    name: s.name,
    position: s.position,
    enabled: !!s.enabled,
    parallel: !!s.parallel,
    chargeBelow: s.charge_below,
    runtimeBelowSec: s.runtime_below_sec,
    onBatterySec: s.on_battery_sec,
    onLowBattery: !!s.on_low_battery,
    chargeAbove: s.charge_above,
    delaySec: s.delay_sec,
    onlyIfShutdown: !!s.only_if_shutdown,
    scriptIds: engine.stageScripts(s.id).map((sc) => sc.id),
  });

  // ---------------- scripts ----------------

  app.get('/api/scripts', async () =>
    (db.prepare('SELECT * FROM scripts ORDER BY name COLLATE NOCASE').all() as ScriptRow[]).map(scriptDto),
  );

  app.get('/api/scripts/:id', async (req, reply) => {
    const s = getScript(idParam.parse(req.params).id);
    return s ? scriptDto(s) : reply.code(404).send({ error: 'Script not found' });
  });

  app.post('/api/scripts', async (req, reply) => {
    const v = scriptSchema.parse(req.body);
    const now = Date.now();
    const id = Number(
      db
        .prepare(
          'INSERT INTO scripts (name, description, content, timeout_sec, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(v.name, v.description, v.content, v.timeoutSec, now, now).lastInsertRowid,
    );
    log.info('config', `Created script "${v.name}"`);
    return reply.code(201).send(scriptDto(getScript(id)!));
  });

  app.put('/api/scripts/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    if (!getScript(id)) return reply.code(404).send({ error: 'Script not found' });
    const v = scriptSchema.parse(req.body);
    db.prepare('UPDATE scripts SET name = ?, description = ?, content = ?, timeout_sec = ?, updated_at = ? WHERE id = ?').run(
      v.name,
      v.description,
      v.content,
      v.timeoutSec,
      Date.now(),
      id,
    );
    log.info('config', `Updated script "${v.name}"`);
    return scriptDto(getScript(id)!);
  });

  app.delete('/api/scripts/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const s = getScript(id);
    if (!s) return reply.code(404).send({ error: 'Script not found' });
    const used = db
      .prepare('SELECT st.name FROM stage_scripts ss JOIN stages st ON st.id = ss.stage_id WHERE ss.script_id = ?')
      .all(id) as { name: string }[];
    if (used.length) {
      return reply
        .code(400)
        .send({ error: `Remove it from these stages first: ${used.map((u) => `"${u.name}"`).join(', ')}` });
    }
    db.prepare('DELETE FROM scripts WHERE id = ?').run(id);
    log.info('config', `Deleted script "${s.name}"`);
    return { ok: true };
  });

  /** Test run: really executes the script now, with the chosen UPS's values in the environment. */
  app.post('/api/scripts/:id/run', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const s = getScript(id);
    if (!s) return reply.code(404).send({ error: 'Script not found' });
    const { upsId } = z.object({ upsId: z.number().int().positive().nullish() }).parse(req.body ?? {});
    const ups = upsId ? monitor.get(upsId) : undefined;
    log.warn('script', `Test run of "${s.name}" started by ${req.user?.username}`, ups?.id ?? null);
    const { id: runId } = runner.start({ script: s, trigger: 'test', event: 'test', ups });
    return { runId };
  });

  app.get('/api/runs', async (req) => {
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(500).default(50),
        scriptId: z.coerce.number().int().positive().optional(),
        upsId: z.coerce.number().int().positive().optional(),
      })
      .parse(req.query);
    return runner.list(q);
  });

  app.get('/api/runs/:id', async (req, reply) => {
    const run = runner.get(idParam.parse(req.params).id);
    return run ?? reply.code(404).send({ error: 'Run not found' });
  });

  // ---------------- SSH key ----------------

  app.get('/api/ssh', async () => ({ publicKey: (await ssh.ensure()) ?? null }));

  app.post('/api/ssh/regenerate', async () => ({ publicKey: await ssh.regenerate() }));

  app.post('/api/ssh/test', async (req) => {
    const v = z
      .object({
        host: z.string().trim().regex(hostRe, 'Invalid host'),
        user: z.string().trim().regex(userRe, 'Invalid user name'),
        port: z.number().int().min(1).max(65535).default(22),
      })
      .parse(req.body);
    return ssh.test(v.host, v.user, v.port);
  });

  /** Counts for the dashboard's getting-started checklist. */
  app.get('/api/overview', async () => {
    const count = (sql: string) => (db.prepare(sql).get() as { c: number }).c;
    return {
      upsCount: count('SELECT COUNT(*) AS c FROM ups'),
      scriptCount: count('SELECT COUNT(*) AS c FROM scripts'),
      stageCount: count('SELECT COUNT(*) AS c FROM stages'),
      runCount: count('SELECT COUNT(*) AS c FROM script_runs'),
    };
  });

  // ---------------- stages / power plans ----------------

  app.get('/api/plans', async () => engine.allStatus());

  app.get('/api/ups/:id/stages', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    if (!monitor.get(id)) return reply.code(404).send({ error: 'UPS not found' });
    return { status: engine.status(id), stages: engine.stages(id).map(stageDto) };
  });

  const checkScripts = (ids: number[]) => {
    for (const sid of ids) if (!getScript(sid)) throw Object.assign(new Error(`Script ${sid} not found`), { statusCode: 400 });
  };

  const saveScripts = (stageId: number, ids: number[]) => {
    db.prepare('DELETE FROM stage_scripts WHERE stage_id = ?').run(stageId);
    const ins = db.prepare('INSERT INTO stage_scripts (stage_id, script_id, position) VALUES (?, ?, ?)');
    ids.forEach((sid, i) => ins.run(stageId, sid, i));
  };

  const stageArgs = (v: z.infer<typeof stageSchema>) => {
    const shutdown = v.kind === 'shutdown';
    return [
      v.name,
      v.enabled ? 1 : 0,
      v.parallel ? 1 : 0,
      shutdown ? v.chargeBelow : null,
      shutdown ? v.runtimeBelowSec : null,
      shutdown ? v.onBatterySec : null,
      shutdown && v.onLowBattery ? 1 : 0,
      shutdown ? null : v.chargeAbove,
      shutdown ? 0 : v.delaySec,
      shutdown || v.onlyIfShutdown ? 1 : 0,
    ];
  };

  app.post('/api/ups/:id/stages', async (req, reply) => {
    const { id: upsId } = idParam.parse(req.params);
    if (!monitor.get(upsId)) return reply.code(404).send({ error: 'UPS not found' });
    const v = stageSchema.parse(req.body);
    checkScripts(v.scriptIds);
    const pos =
      ((db.prepare('SELECT MAX(position) AS p FROM stages WHERE ups_id = ? AND kind = ?').get(upsId, v.kind) as { p: number | null })
        .p ?? -1) + 1;
    const stageId = db.transaction(() => {
      const sid = Number(
        db
          .prepare(
            `INSERT INTO stages (name, enabled, parallel, charge_below, runtime_below_sec, on_battery_sec, on_low_battery,
             charge_above, delay_sec, only_if_shutdown, ups_id, kind, position, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(...stageArgs(v), upsId, v.kind, pos, Date.now()).lastInsertRowid,
      );
      saveScripts(sid, v.scriptIds);
      return sid;
    })();
    log.info('config', `Added ${v.kind} stage "${v.name}"`, upsId);
    return reply.code(201).send(stageDto(getStage(stageId)!));
  });

  app.put('/api/stages/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const st = getStage(id);
    if (!st) return reply.code(404).send({ error: 'Stage not found' });
    const v = stageSchema.parse(req.body);
    if (v.kind !== st.kind) return reply.code(400).send({ error: 'A stage cannot change between shutdown and restore' });
    checkScripts(v.scriptIds);
    db.transaction(() => {
      db.prepare(
        `UPDATE stages SET name = ?, enabled = ?, parallel = ?, charge_below = ?, runtime_below_sec = ?, on_battery_sec = ?,
         on_low_battery = ?, charge_above = ?, delay_sec = ?, only_if_shutdown = ? WHERE id = ?`,
      ).run(...stageArgs(v), id);
      saveScripts(id, v.scriptIds);
    })();
    log.info('config', `Updated ${st.kind} stage "${v.name}"`, st.ups_id);
    return stageDto(getStage(id)!);
  });

  app.delete('/api/stages/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const st = getStage(id);
    if (!st) return reply.code(404).send({ error: 'Stage not found' });
    db.prepare('DELETE FROM stages WHERE id = ?').run(id);
    log.info('config', `Deleted ${st.kind} stage "${st.name}"`, st.ups_id);
    return { ok: true };
  });

  app.post('/api/stages/:id/move', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { direction } = z.object({ direction: z.enum(['up', 'down']) }).parse(req.body);
    const st = getStage(id);
    if (!st) return reply.code(404).send({ error: 'Stage not found' });
    const siblings = engine.stages(st.ups_id).filter((s) => s.kind === st.kind);
    const i = siblings.findIndex((s) => s.id === id);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= siblings.length) return { ok: true };
    [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
    const upd = db.prepare('UPDATE stages SET position = ? WHERE id = ?');
    db.transaction(() => siblings.forEach((s, k) => upd.run(k, s.id)))();
    return { ok: true };
  });

  app.post('/api/stages/:id/run', async (req, reply) => {
    const st = getStage(idParam.parse(req.params).id);
    if (!st) return reply.code(404).send({ error: 'Stage not found' });
    engine.runStageNow(st).catch(() => undefined);
    return { ok: true };
  });

  app.post('/api/ups/:id/plan/reset', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    if (!monitor.get(id)) return reply.code(404).send({ error: 'UPS not found' });
    engine.reset(id);
    return engine.status(id);
  });
}
