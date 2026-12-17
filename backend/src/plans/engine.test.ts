import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DB } from '../db.js';
import type { Hub } from '../hub.js';
import { AppLog } from '../log.js';
import { SettingsStore } from '../settings.js';
import type { UpsMonitor } from '../ups/monitor.js';
import type { UpsLive, UpsState } from '../ups/types.js';
import { PlanEngine } from './engine.js';
import type { RunRequest, ScriptRunner } from './runner.js';
import type { StageRow } from './types.js';

const T0 = new Date('2026-01-01T00:00:00Z').getTime();

function makeUps(state: UpsState, charge: number | null, runtime: number | null = 1200): UpsLive {
  return {
    id: 1,
    name: 'rack',
    displayName: 'Rack',
    driver: 'simulated',
    enabled: true,
    config: { vendorId: null, productId: null, serial: null, bus: null, extraOptions: '' },
    state,
    flags: [],
    charge,
    runtime,
    load: 30,
    inputVoltage: 120,
    outputVoltage: 120,
    batteryVoltage: 24,
    outputCurrent: null,
    manufacturer: null,
    model: null,
    serialNumber: null,
    lastUpdate: Date.now(),
    stateSince: Date.now(),
    error: null,
    vars: {},
  };
}

describe('PlanEngine', () => {
  let db: DB;
  let monitor: EventEmitter & { list: () => UpsLive[]; get: () => UpsLive };
  let runner: { run: ReturnType<typeof vi.fn> };
  let settings: SettingsStore;
  let engine: PlanEngine;
  let current: UpsLive;

  /** Names of stages whose scripts were run, in order. */
  const ran = () => runner.run.mock.calls.map((c) => (c[0] as RunRequest).stage!.name);
  const flush = () => new Promise((r) => setImmediate(r));
  const at = async (secondsAfterT0: number, state: UpsState, charge: number | null, runtime: number | null = 1200) => {
    vi.setSystemTime(T0 + secondsAfterT0 * 1000);
    current = makeUps(state, charge, runtime);
    monitor.emit('update', current);
    await flush();
    await flush();
  };

  const addStage = (s: Partial<StageRow> & Pick<StageRow, 'kind' | 'name'>) => {
    const pos = (db.prepare('SELECT COUNT(*) AS c FROM stages WHERE kind = ?').get(s.kind) as { c: number }).c;
    const id = Number(
      db
        .prepare(
          `INSERT INTO stages (ups_id, kind, name, position, enabled, parallel, charge_below, runtime_below_sec,
           on_battery_sec, on_low_battery, charge_above, delay_sec, only_if_shutdown, created_at)
           VALUES (1, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 0)`,
        )
        .run(
          s.kind,
          s.name,
          pos,
          s.enabled ?? 1,
          s.charge_below ?? null,
          s.runtime_below_sec ?? null,
          s.on_battery_sec ?? null,
          s.on_low_battery ?? 0,
          s.charge_above ?? null,
          s.delay_sec ?? 0,
          s.only_if_shutdown ?? 1,
        ).lastInsertRowid,
    );
    db.prepare('INSERT INTO stage_scripts (stage_id, script_id, position) VALUES (?, 1, 0)').run(id);
    return id;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    db = openDb(':memory:');
    db.prepare("INSERT INTO ups (id, name, display_name, driver, created_at) VALUES (1, 'rack', 'Rack', 'simulated', 0)").run();
    db.prepare("INSERT INTO scripts (id, name, content, created_at, updated_at) VALUES (1, 's', 'true', 0, 0)").run();
    const log = new AppLog(db);
    settings = new SettingsStore(db);
    current = makeUps('online', 100);
    monitor = Object.assign(new EventEmitter(), { list: () => [current], get: () => current });
    runner = {
      run: vi.fn(async (req: RunRequest) => ({ id: 1, status: req.dryRun ? 'skipped' : 'ok', scriptName: req.script.name })),
    };
    engine = new PlanEngine({
      db,
      log,
      hub: { broadcast: () => undefined } as unknown as Hub,
      settings,
      monitor: monitor as unknown as UpsMonitor,
      runner: runner as unknown as ScriptRunner,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    db.close();
  });

  it('fires shutdown stages in order as their thresholds are crossed, once each', async () => {
    addStage({ kind: 'shutdown', name: 'stop vms', charge_below: 80 });
    addStage({ kind: 'shutdown', name: 'shutdown hosts', charge_below: 20 });

    await at(0, 'on_battery', 95);
    expect(ran()).toEqual([]);
    await at(10, 'on_battery', 80);
    expect(ran()).toEqual(['stop vms']);
    await at(20, 'on_battery', 60);
    await at(30, 'on_battery', 79);
    expect(ran()).toEqual(['stop vms']);
    await at(40, 'low_battery', 19);
    expect(ran()).toEqual(['stop vms', 'shutdown hosts']);
    expect(engine.status(1).phase).toBe('outage');
  });

  it('fires every met stage in order when the first reading is already low', async () => {
    addStage({ kind: 'shutdown', name: 'a', charge_below: 80 });
    addStage({ kind: 'shutdown', name: 'b', charge_below: 20 });
    await at(0, 'on_battery', 10);
    expect(ran()).toEqual(['a', 'b']);
  });

  it('runs stages that come due together in timeline order, not list order', async () => {
    // Listed "wrong way round": the host shutdown first, the VM stop second
    addStage({ kind: 'shutdown', name: 'shutdown hosts', charge_below: 20 });
    addStage({ kind: 'shutdown', name: 'stop vms', charge_below: 80 });
    await at(0, 'on_battery', 10, 300);
    expect(ran()).toEqual(['stop vms', 'shutdown hosts']);
  });

  it('supports runtime, time-on-battery and low-battery triggers', async () => {
    addStage({ kind: 'shutdown', name: 'runtime', runtime_below_sec: 300 });
    addStage({ kind: 'shutdown', name: 'time', on_battery_sec: 600 });
    addStage({ kind: 'shutdown', name: 'lb', on_low_battery: 1 });

    await at(0, 'on_battery', 90, 1000);
    expect(ran()).toEqual([]);
    await at(60, 'on_battery', 85, 290);
    expect(ran()).toEqual(['runtime']);
    await at(599, 'on_battery', 80, 280);
    expect(ran()).toEqual(['runtime']);
    await at(600, 'on_battery', 80, 280);
    expect(ran()).toEqual(['runtime', 'time']);
    await at(700, 'low_battery', 70, 270);
    expect(ran()).toEqual(['runtime', 'time', 'lb']);
  });

  it('skips remaining shutdown stages when power returns, then runs restore stages after the delay', async () => {
    addStage({ kind: 'shutdown', name: 'stop vms', charge_below: 80 });
    addStage({ kind: 'shutdown', name: 'shutdown hosts', charge_below: 20 });
    addStage({ kind: 'restore', name: 'wake', delay_sec: 120 });

    await at(0, 'on_battery', 75);
    await at(30, 'online', 74);
    expect(engine.status(1).phase).toBe('restoring');
    await at(100, 'online', 76);
    expect(ran()).toEqual(['stop vms']);
    await at(150, 'online', 78);
    expect(ran()).toEqual(['stop vms', 'wake']);
    expect(engine.status(1).phase).toBe('idle');
  });

  it('waits for the restore charge condition', async () => {
    addStage({ kind: 'shutdown', name: 'stop', charge_below: 80 });
    addStage({ kind: 'restore', name: 'wake', charge_above: 50 });
    await at(0, 'on_battery', 40);
    await at(10, 'online', 40);
    await at(500, 'online', 49);
    expect(ran()).toEqual(['stop']);
    await at(600, 'online', 50);
    expect(ran()).toEqual(['stop', 'wake']);
  });

  it('does not restore after a blip in which no shutdown stage ran (default)', async () => {
    addStage({ kind: 'shutdown', name: 'stop', charge_below: 50 });
    addStage({ kind: 'restore', name: 'wake' });
    await at(0, 'on_battery', 99);
    await at(5, 'online', 99);
    await at(60, 'online', 99);
    expect(ran()).toEqual([]);
    expect(engine.status(1).phase).toBe('idle');
  });

  it('runs a restore stage after any outage when only_if_shutdown is off', async () => {
    addStage({ kind: 'shutdown', name: 'stop', charge_below: 50 });
    addStage({ kind: 'restore', name: 'notify', only_if_shutdown: 0 });
    await at(0, 'on_battery', 99);
    await at(5, 'online', 99);
    expect(ran()).toEqual(['notify']);
  });

  it('continues the same outage if power fails again before any restore stage ran', async () => {
    addStage({ kind: 'shutdown', name: 'stop', charge_below: 80 });
    addStage({ kind: 'restore', name: 'wake', delay_sec: 60 });
    await at(0, 'on_battery', 70);
    await at(10, 'online', 70);
    await at(20, 'on_battery', 70);
    expect(ran()).toEqual(['stop']);
    expect(engine.status(1).phase).toBe('outage');
    await at(30, 'online', 70);
    await at(100, 'online', 72);
    expect(ran()).toEqual(['stop', 'wake']);
  });

  it('starts a new outage if power fails again after a restore stage ran', async () => {
    addStage({ kind: 'shutdown', name: 'stop', charge_below: 80 });
    addStage({ kind: 'restore', name: 'wake' });
    addStage({ kind: 'restore', name: 'late', delay_sec: 600 });
    await at(0, 'on_battery', 70);
    await at(10, 'online', 70);
    expect(ran()).toEqual(['stop', 'wake']);
    await at(20, 'on_battery', 70);
    expect(ran()).toEqual(['stop', 'wake', 'stop']);
  });

  it('never acts on offline or unknown readings', async () => {
    addStage({ kind: 'shutdown', name: 'stop', charge_below: 80 });
    await at(0, 'offline', 5);
    await at(10, 'unknown', 5);
    expect(ran()).toEqual([]);
    expect(engine.status(1).phase).toBe('idle');
  });

  it('ignores disabled stages', async () => {
    addStage({ kind: 'shutdown', name: 'off', charge_below: 80, enabled: 0 });
    await at(0, 'on_battery', 10);
    expect(ran()).toEqual([]);
  });

  it('passes dry run mode to the runner', async () => {
    settings.update({ dryRun: true });
    addStage({ kind: 'shutdown', name: 'stop', charge_below: 80 });
    await at(0, 'on_battery', 70);
    expect((runner.run.mock.calls[0][0] as RunRequest).dryRun).toBe(true);
  });

  it('reset returns the plan to idle', async () => {
    addStage({ kind: 'shutdown', name: 'stop', charge_below: 80 });
    addStage({ kind: 'restore', name: 'wake', charge_above: 100 });
    await at(0, 'on_battery', 70);
    await at(10, 'online', 70);
    expect(engine.status(1).phase).toBe('restoring');
    engine.reset(1);
    expect(engine.status(1).phase).toBe('idle');
  });
});
