import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db.js';
import type { Hub } from '../hub.js';
import type { AppLog } from '../log.js';
import type { UpsLive } from '../ups/types.js';
import { toRun, type Run, type RunRow, type RunTrigger, type ScriptRow, type StageRow } from './types.js';

const MAX_OUTPUT = 64 * 1024;
const MAX_LOGGED_LINES = 40;

export interface RunRequest {
  script: ScriptRow;
  trigger: RunTrigger;
  event: 'shutdown' | 'restore' | 'test';
  ups?: UpsLive;
  stage?: StageRow;
  dryRun?: boolean;
}

/**
 * Executes user scripts with bash inside the container, with a timeout, an
 * environment describing the UPS, output capture and a persisted run record.
 */
export class ScriptRunner {
  private runDir: string;
  private active = new Map<number, () => void>();

  constructor(
    private deps: { db: DB; log: AppLog; hub: Hub; dataDir: string },
  ) {
    this.runDir = path.join(deps.dataDir, 'run');
    fs.mkdirSync(this.runDir, { recursive: true });
    // Any "running" rows left from a previous process can never finish.
    deps.db
      .prepare("UPDATE script_runs SET status = 'failed', finished_at = ?, output = output || ? WHERE status = 'running'")
      .run(Date.now(), '\n[upsman restarted while this script was running]');
  }

  get(id: number): Run | undefined {
    const row = this.deps.db.prepare('SELECT * FROM script_runs WHERE id = ?').get(id) as RunRow | undefined;
    return row && toRun(row);
  }

  list(opts: { limit: number; scriptId?: number; upsId?: number }): Run[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.scriptId) {
      where.push('script_id = ?');
      args.push(opts.scriptId);
    }
    if (opts.upsId) {
      where.push('ups_id = ?');
      args.push(opts.upsId);
    }
    // Output is fetched per run; keep list payloads small.
    const sql = `SELECT id, script_id, script_name, stage_id, stage_name, ups_id, trigger, status, exit_code,
      started_at, finished_at, '' AS output FROM script_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY id DESC LIMIT ?`;
    return (this.deps.db.prepare(sql).all(...args, opts.limit) as RunRow[]).map(toRun);
  }

  run(req: RunRequest): Promise<Run> {
    return this.start(req).done;
  }

  /** Start a run and return its id immediately; `done` resolves when it finishes. */
  start(req: RunRequest): { id: number; done: Promise<Run> } {
    const { db, log, hub } = this.deps;
    const { script, ups, stage } = req;
    const upsId = ups?.id ?? null;
    const startedAt = Date.now();
    const info = db
      .prepare(
        `INSERT INTO script_runs (script_id, script_name, stage_id, stage_name, ups_id, trigger, status, started_at)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`,
      )
      .run(script.id, script.name, stage?.id ?? null, stage?.name ?? null, upsId, req.trigger, startedAt);
    const id = Number(info.lastInsertRowid);
    hub.broadcast({ type: 'run', run: this.get(id) });

    const finish = (status: Run['status'], exitCode: number | null, output: string) => {
      db.prepare('UPDATE script_runs SET status = ?, exit_code = ?, finished_at = ?, output = ? WHERE id = ?').run(
        status,
        exitCode,
        Date.now(),
        output,
        id,
      );
      const run = this.get(id)!;
      hub.broadcast({ type: 'run', run: { ...run, output: '' } });
      return run;
    };

    if (req.dryRun) {
      log.info('script', `[dry run] would run "${script.name}"${stage ? ` for stage "${stage.name}"` : ''}`, upsId);
      return { id, done: Promise.resolve(finish('skipped', null, 'Dry run mode is on: the script was not executed.')) };
    }

    log.info('script', `Running "${script.name}"${stage ? ` (stage "${stage.name}")` : ''}`, upsId);
    const file = path.join(this.runDir, `run-${id}.sh`);
    fs.writeFileSync(file, script.content.replace(/\r\n/g, '\n'), { mode: 0o700 });

    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: '/root',
      LANG: 'C.UTF-8',
      TZ: process.env.TZ ?? 'UTC',
      UPSMAN_EVENT: req.event,
      UPSMAN_TRIGGER: req.trigger,
      UPSMAN_SCRIPT_NAME: script.name,
      UPSMAN_STAGE_NAME: stage?.name ?? '',
      UPSMAN_UPS_ID: ups ? String(ups.id) : '',
      UPSMAN_UPS_NAME: ups?.displayName ?? '',
      UPSMAN_UPS_STATE: ups?.state ?? '',
      UPSMAN_UPS_CHARGE: ups?.charge != null ? String(ups.charge) : '',
      UPSMAN_UPS_RUNTIME: ups?.runtime != null ? String(ups.runtime) : '',
      UPSMAN_UPS_LOAD: ups?.load != null ? String(ups.load) : '',
    };

    const done = new Promise<Run>((resolve) => {
      let output = '';
      let truncated = false;
      let logged = 0;
      let pendingLine = '';
      let timedOut = false;

      const logLine = (line: string) => {
        if (!line.trim()) return;
        if (logged < MAX_LOGGED_LINES) log.info('script', `${script.name}: ${line.slice(0, 500)}`, upsId);
        else if (logged === MAX_LOGGED_LINES) log.info('script', `${script.name}: (more output in the run record)`, upsId);
        logged++;
      };
      const onData = (chunk: Buffer) => {
        const s = chunk.toString('utf8');
        if (output.length < MAX_OUTPUT) output += s.slice(0, MAX_OUTPUT - output.length);
        else truncated = true;
        pendingLine += s;
        const lines = pendingLine.split('\n');
        pendingLine = lines.pop() ?? '';
        lines.forEach(logLine);
      };

      let child: ChildProcess;
      try {
        child = spawn('bash', [file], { cwd: this.deps.dataDir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        fs.rmSync(file, { force: true });
        log.error('script', `"${script.name}" could not start: ${String(e)}`, upsId);
        return resolve(finish('failed', null, String(e)));
      }

      // Kill the whole process group (bash + ssh etc.)
      const killGroup = (sig: NodeJS.Signals) => {
        try {
          if (child.pid) process.kill(-child.pid, sig);
        } catch {
          /* already gone */
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killGroup('SIGTERM');
        setTimeout(() => killGroup('SIGKILL'), 5000);
      }, script.timeout_sec * 1000);
      this.active.set(id, () => killGroup('SIGTERM'));

      child.stdout!.on('data', onData);
      child.stderr!.on('data', onData);
      child.on('error', (e) => {
        output += `\n${String(e)}`;
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        this.active.delete(id);
        logLine(pendingLine);
        fs.rmSync(file, { force: true });
        if (truncated) output += '\n[output truncated]';
        const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
        let status: Run['status'];
        if (timedOut) {
          status = 'timeout';
          output += `\n[killed after ${script.timeout_sec}s timeout]`;
          log.error('script', `"${script.name}" timed out after ${script.timeout_sec}s`, upsId);
        } else if (code === 0) {
          status = 'ok';
          log.info('script', `"${script.name}" finished OK in ${secs}s`, upsId);
        } else {
          status = 'failed';
          log.error('script', `"${script.name}" failed with exit code ${code} after ${secs}s`, upsId);
        }
        resolve(finish(status, code, output));
      });
    });
    return { id, done };
  }

  /** Stop all running scripts (on shutdown of upsman). */
  stopAll() {
    for (const kill of this.active.values()) kill();
  }
}
