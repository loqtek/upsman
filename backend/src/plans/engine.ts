import type { DB } from '../db.js';
import type { Hub } from '../hub.js';
import type { AppLog } from '../log.js';
import type { SettingsStore } from '../settings.js';
import type { UpsMonitor } from '../ups/monitor.js';
import type { UpsLive } from '../ups/types.js';
import { fullRuntimeSec, lowBatteryCharge, shutdownEta } from './estimate.js';
import type { ScriptRunner } from './runner.js';
import type { Run, ScriptRow, StageRow } from './types.js';

export type PlanPhase = 'idle' | 'outage' | 'restoring';

export interface PlanStatus {
  upsId: number;
  phase: PlanPhase;
  outageStart: number | null;
  powerBackAt: number | null;
  firedShutdown: number[];
  firedRestore: number[];
  /** Name of the stage whose scripts are executing right now. */
  running: string | null;
}

const fmtMin = (sec: number) => (sec % 60 === 0 ? `${sec / 60} min` : `${sec}s`);

/** Why a shutdown stage should fire now, or null. Conditions are OR-ed: whichever comes first. */
export function shutdownReason(s: StageRow, u: UpsLive, outageStart: number, now: number): string | null {
  if (s.charge_below !== null && u.charge !== null && u.charge <= s.charge_below) {
    return `charge ${u.charge}% <= ${s.charge_below}%`;
  }
  if (s.runtime_below_sec !== null && u.runtime !== null && u.runtime <= s.runtime_below_sec) {
    return `runtime ${Math.round(u.runtime)}s <= ${s.runtime_below_sec}s`;
  }
  if (s.on_battery_sec !== null && now - outageStart >= s.on_battery_sec * 1000) {
    return `on battery for ${fmtMin(s.on_battery_sec)}`;
  }
  if (s.on_low_battery && u.state === 'low_battery') return 'UPS reports low battery';
  return null;
}

/**
 * The staged power plan. For each UPS it tracks one outage at a time:
 *  - on battery: fires each enabled shutdown stage (in order) once its trigger is met
 *  - power back: remaining shutdown stages are dropped; restore stages fire once
 *    their delay/charge conditions are met
 * Each stage fires at most once per outage. Scripts of one UPS run one stage at
 * a time, in the order the stages fired.
 */
export class PlanEngine {
  private states = new Map<number, PlanStatus>();
  private queues = new Map<number, Promise<void>>();

  constructor(
    private deps: { db: DB; log: AppLog; hub: Hub; settings: SettingsStore; monitor: UpsMonitor; runner: ScriptRunner },
  ) {
    deps.monitor.on('update', (u: UpsLive) => this.onUpdate(u));
  }

  status(upsId: number): PlanStatus {
    let s = this.states.get(upsId);
    if (!s) {
      s = { upsId, phase: 'idle', outageStart: null, powerBackAt: null, firedShutdown: [], firedRestore: [], running: null };
      this.states.set(upsId, s);
    }
    return s;
  }

  allStatus(): PlanStatus[] {
    return this.deps.monitor.list().map((u) => this.status(u.id));
  }

  private publish(s: PlanStatus) {
    this.deps.hub.broadcast({ type: 'plan', status: s });
  }

  stages(upsId: number): StageRow[] {
    return this.deps.db
      .prepare('SELECT * FROM stages WHERE ups_id = ? ORDER BY kind, position, id')
      .all(upsId) as StageRow[];
  }

  stageScripts(stageId: number): ScriptRow[] {
    return this.deps.db
      .prepare(
        `SELECT s.* FROM stage_scripts ss JOIN scripts s ON s.id = ss.script_id
         WHERE ss.stage_id = ? ORDER BY ss.position`,
      )
      .all(stageId) as ScriptRow[];
  }

  /** Forget the current outage (e.g. stuck waiting for a restore condition). */
  reset(upsId: number) {
    const s = this.status(upsId);
    Object.assign(s, { phase: 'idle', outageStart: null, powerBackAt: null, firedShutdown: [], firedRestore: [] });
    this.deps.log.info('plan', 'Power plan state reset by user', upsId);
    this.publish(s);
  }

  private onUpdate(u: UpsLive) {
    const { log } = this.deps;
    const s = this.status(u.id);
    const now = Date.now();
    const all = this.stages(u.id).filter((st) => st.enabled);
    const shutdown = all.filter((st) => st.kind === 'shutdown');
    const restore = all.filter((st) => st.kind === 'restore');
    const before = JSON.stringify(s);

    const onBattery = u.state === 'on_battery' || u.state === 'low_battery';

    if (onBattery) {
      if (s.phase === 'idle') {
        Object.assign(s, { phase: 'outage', outageStart: now, powerBackAt: null, firedShutdown: [], firedRestore: [] });
        if (shutdown.length) log.warn('plan', `${u.displayName}: power plan armed (${shutdown.length} shutdown stage(s))`, u.id);
      } else if (s.phase === 'restoring') {
        if (s.firedRestore.length) {
          // Some machines were already brought back: treat this as a new outage.
          Object.assign(s, { phase: 'outage', outageStart: now, powerBackAt: null, firedShutdown: [], firedRestore: [] });
          log.warn('plan', `${u.displayName}: power lost again after restore started; starting the shutdown plan over`, u.id);
        } else {
          Object.assign(s, { phase: 'outage', powerBackAt: null });
          log.warn('plan', `${u.displayName}: power lost again before restore; continuing the same outage`, u.id);
        }
      }
      const due: { st: StageRow; reason: string }[] = [];
      for (const st of shutdown) {
        if (s.firedShutdown.includes(st.id)) continue;
        const reason = shutdownReason(st, u, s.outageStart ?? now, now);
        if (reason) due.push({ st, reason });
      }
      // Several stages can come due in one reading (a sudden drop, or upsman
      // restarting mid-outage). Run them in timeline order, i.e. the order they
      // would have fired from a full battery, so e.g. VMs stop before their host.
      if (due.length > 1) {
        const rFull = fullRuntimeSec(u);
        const low = lowBatteryCharge(u);
        const key = (st: StageRow) => shutdownEta(st, rFull, 100, low) ?? Number.POSITIVE_INFINITY;
        due.sort((a, b) => key(a.st) - key(b.st) || a.st.position - b.st.position);
      }
      for (const { st, reason } of due) {
        s.firedShutdown.push(st.id);
        this.fire(u, st, `Shutdown stage "${st.name}" triggered: ${reason}`);
      }
    } else if (u.state === 'online') {
      if (s.phase === 'outage') {
        s.phase = 'restoring';
        s.powerBackAt = now;
        const skipped = shutdown.filter((st) => !s.firedShutdown.includes(st.id)).length;
        log.info(
          'plan',
          `${u.displayName}: power is back; ${s.firedShutdown.length} shutdown stage(s) ran${skipped ? `, ${skipped} skipped` : ''}`,
          u.id,
        );
      }
      if (s.phase === 'restoring') {
        const applicable = restore.filter((st) => !st.only_if_shutdown || s.firedShutdown.length > 0);
        for (const st of applicable) {
          if (s.firedRestore.includes(st.id)) continue;
          const waited = now - (s.powerBackAt ?? now);
          if (waited < st.delay_sec * 1000) continue;
          if (st.charge_above !== null && (u.charge === null || u.charge < st.charge_above)) continue;
          s.firedRestore.push(st.id);
          const why = [`power back for ${fmtMin(Math.round(waited / 1000))}`];
          if (st.charge_above !== null) why.push(`charge ${u.charge}% >= ${st.charge_above}%`);
          this.fire(u, st, `Restore stage "${st.name}" triggered: ${why.join(', ')}`);
        }
        if (applicable.every((st) => s.firedRestore.includes(st.id))) {
          if (s.firedShutdown.length || s.firedRestore.length) {
            // Queued behind the restore scripts so it is logged once they have finished.
            this.enqueue(u.id, async () => {
              log.info('plan', `${u.displayName}: power plan complete for this outage`, u.id);
            });
          }
          Object.assign(s, { phase: 'idle', outageStart: null, powerBackAt: null, firedShutdown: [], firedRestore: [] });
        }
      }
    }
    // offline / unknown / disabled: never act on missing data

    if (JSON.stringify(s) !== before) this.publish(s);
  }

  private fire(u: UpsLive, stage: StageRow, message: string) {
    const { log, settings } = this.deps;
    if (stage.kind === 'shutdown') log.warn('plan', `${u.displayName}: ${message}`, u.id);
    else log.info('plan', `${u.displayName}: ${message}`, u.id);
    this.enqueue(u.id, () => this.execute(u, stage, 'stage', settings.get().dryRun));
  }

  /** Run a stage's scripts right away (UI "Run now"), outside the outage logic. */
  runStageNow(stage: StageRow): Promise<Run[]> {
    const u = this.deps.monitor.get(stage.ups_id);
    if (!u) return Promise.resolve([]);
    this.deps.log.warn('plan', `${u.displayName}: stage "${stage.name}" run manually`, u.id);
    let result: Run[] = [];
    return this.enqueue(u.id, async () => {
      result = await this.execute(u, stage, 'manual', false);
    }).then(() => result);
  }

  private enqueue(upsId: number, job: () => Promise<unknown>): Promise<void> {
    const prev = this.queues.get(upsId) ?? Promise.resolve();
    const next = prev.then(
      () => job().then(() => undefined),
      () => job().then(() => undefined),
    );
    this.queues.set(
      upsId,
      next.catch((e) => {
        this.deps.log.error('plan', `Stage execution error: ${String(e)}`, upsId);
      }),
    );
    return next;
  }

  private async execute(u: UpsLive, stage: StageRow, trigger: 'stage' | 'manual', dryRun: boolean): Promise<Run[]> {
    const { log, runner, monitor } = this.deps;
    const scripts = this.stageScripts(stage.id);
    if (!scripts.length) {
      log.warn('plan', `Stage "${stage.name}" has no scripts`, u.id);
      return [];
    }
    const s = this.status(u.id);
    s.running = stage.name;
    this.publish(s);
    const current = () => monitor.get(u.id) ?? u;
    const event = stage.kind;
    let runs: Run[];
    try {
      if (stage.parallel) {
        runs = await Promise.all(scripts.map((script) => runner.run({ script, trigger, event, ups: current(), stage, dryRun })));
      } else {
        runs = [];
        for (const script of scripts) runs.push(await runner.run({ script, trigger, event, ups: current(), stage, dryRun }));
      }
    } finally {
      s.running = null;
      this.publish(s);
    }
    const bad = runs.filter((r) => r.status === 'failed' || r.status === 'timeout').length;
    const msg = `Stage "${stage.name}" finished: ${runs.length - bad} of ${runs.length} script(s) OK`;
    if (bad) log.error('plan', msg, u.id);
    else log.info('plan', msg, u.id);
    return runs;
  }
}
