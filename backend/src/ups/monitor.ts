import { EventEmitter } from 'node:events';
import type { DB } from '../db.js';
import type { Hub } from '../hub.js';
import type { AppLog } from '../log.js';
import { listVars, NutError, nutErrorText } from '../nut/client.js';
import type { NutSupervisor } from '../nut/supervisor.js';
import type { SettingsStore } from '../settings.js';
import type { Simulator } from './simulator.js';
import { STATUS_FLAG_TEXT, type UpsLive, type UpsRow, type UpsState } from './types.js';

const num = (v: string | undefined): number | null => {
  if (v === undefined || v === '') return null;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

const fmtRuntime = (sec: number | null) => {
  if (sec === null) return '?';
  const m = Math.floor(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m ${Math.round(sec % 60)}s`;
};

/** Flags worth a log line when they appear on a UPS. */
const NOTABLE_FLAGS = ['RB', 'OVER', 'BYPASS', 'FSD', 'CAL', 'OFF'];

export interface Transition {
  ups: UpsLive;
  from: UpsState;
  to: UpsState;
}

/**
 * Polls every UPS on an interval, keeps the live state, logs state changes,
 * records history samples and broadcasts updates to the UI.
 * Emits `transition` (Transition) on state changes and `update` (UpsLive) after
 * every poll; the power plan engine listens to `update`.
 */
export class UpsMonitor extends EventEmitter {
  private live = new Map<number, UpsLive>();
  private rows: UpsRow[] = [];
  private lastRecorded = new Map<number, number>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private insertReading;

  constructor(
    private deps: {
      db: DB;
      log: AppLog;
      settings: SettingsStore;
      nut: NutSupervisor;
      sim: Simulator;
      hub: Hub;
      nutPort: number;
    },
  ) {
    super();
    this.insertReading = deps.db.prepare(
      `INSERT INTO readings (ups_id, ts, status, charge, runtime, load, input_voltage, output_voltage, battery_voltage, output_current)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    deps.settings.on('change', () => this.schedule());
  }

  async start() {
    await this.reload();
    this.schedule();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private schedule() {
    this.stop();
    const ms = this.deps.settings.get().pollIntervalSec * 1000;
    this.timer = setInterval(() => void this.pollAll(), ms);
  }

  /** Re-read the UPS list from the database and re-apply NUT config. Call after any UPS change. */
  async reload() {
    this.rows = this.deps.db.prepare('SELECT * FROM ups ORDER BY id').all() as UpsRow[];
    const ids = new Set(this.rows.map((r) => r.id));
    for (const id of [...this.live.keys()]) {
      if (!ids.has(id)) {
        this.live.delete(id);
        this.deps.sim.remove(id);
        this.deps.hub.broadcast({ type: 'ups_removed', id });
      }
    }
    for (const r of this.rows) {
      const prev = this.live.get(r.id);
      const next = this.baseLive(r, prev);
      this.live.set(r.id, next);
    }
    // Driver starts can take several seconds (retries when a UPS is unplugged):
    // apply in the background so the UI does not wait on it.
    const rows = this.rows;
    void this.deps.nut
      .apply(rows)
      .catch((e) => this.deps.log.error('nut', `Applying NUT configuration failed: ${String(e)}`))
      .then(() => this.pollAll());
    await this.pollAll();
  }

  list(): UpsLive[] {
    return this.rows.map((r) => this.live.get(r.id)!).filter(Boolean);
  }

  get(id: number): UpsLive | undefined {
    return this.live.get(id);
  }

  private baseLive(r: UpsRow, prev?: UpsLive): UpsLive {
    const config = {
      vendorId: r.vendor_id,
      productId: r.product_id,
      serial: r.serial,
      bus: r.bus,
      usbPort: r.usb_port,
      extraOptions: r.extra_options,
    };
    if (prev) {
      return { ...prev, name: r.name, displayName: r.display_name, driver: r.driver, enabled: !!r.enabled, config };
    }
    return {
      id: r.id,
      name: r.name,
      displayName: r.display_name,
      driver: r.driver,
      enabled: !!r.enabled,
      config,
      state: r.enabled ? 'unknown' : 'disabled',
      flags: [],
      charge: null,
      runtime: null,
      load: null,
      inputVoltage: null,
      outputVoltage: null,
      batteryVoltage: null,
      outputCurrent: null,
      manufacturer: null,
      model: null,
      serialNumber: null,
      lastUpdate: null,
      stateSince: Date.now(),
      error: null,
      vars: {},
    };
  }

  private async pollAll() {
    if (this.polling) return;
    this.polling = true;
    try {
      await Promise.all(this.rows.map((r) => this.pollOne(r)));
    } finally {
      this.polling = false;
    }
  }

  private async read(r: UpsRow): Promise<Record<string, string>> {
    if (r.driver === 'simulated') return this.deps.sim.read(r.id, r.serial || `SIM${r.id.toString().padStart(4, '0')}`);
    if (!this.deps.nut.available) throw new NutError('NO-NUT', 'NUT is not installed in this environment');
    return listVars('127.0.0.1', this.deps.nutPort, r.name);
  }

  private async pollOne(r: UpsRow) {
    const prev = this.live.get(r.id);
    if (!prev) return;
    const now = Date.now();

    if (!r.enabled) {
      if (prev.state !== 'disabled') this.update(prev, { ...prev, state: 'disabled', stateSince: now, error: null });
      return;
    }

    let next: UpsLive;
    try {
      const vars = await this.read(r);
      const flags = (vars['ups.status'] ?? '').split(/\s+/).filter(Boolean);
      let state: UpsState = 'unknown';
      if (flags.includes('OB')) state = flags.includes('LB') ? 'low_battery' : 'on_battery';
      else if (flags.includes('OL')) state = 'online';
      next = {
        ...prev,
        state,
        flags,
        charge: num(vars['battery.charge']),
        runtime: num(vars['battery.runtime']),
        load: num(vars['ups.load']),
        inputVoltage: num(vars['input.voltage']),
        outputVoltage: num(vars['output.voltage']),
        batteryVoltage: num(vars['battery.voltage']),
        outputCurrent: num(vars['output.current']),
        manufacturer: vars['device.mfr'] ?? vars['ups.mfr'] ?? null,
        model: vars['device.model'] ?? vars['ups.model'] ?? null,
        serialNumber: vars['device.serial'] ?? vars['ups.serial'] ?? null,
        lastUpdate: now,
        error: null,
        vars,
      };
      if (r.driver === 'usbhid-ups') this.deps.nut.healthy(r.name);
    } catch (e) {
      const code = e instanceof NutError ? e.code : 'ERROR';
      const message = e instanceof NutError ? nutErrorText(code) : String(e);
      if (r.driver === 'usbhid-ups' && this.deps.nut.starting(r.name)) {
        // Expected while the driver/upsd come up: keep the previous state, no outage logged.
        if (prev.error !== 'Starting NUT driver…') {
          const waiting = { ...prev, error: 'Starting NUT driver…' };
          this.live.set(r.id, waiting);
          this.deps.hub.broadcast({ type: 'ups', ups: waiting });
        }
        return;
      }
      next = { ...prev, state: 'offline', flags: [], error: message };
      if (r.driver === 'usbhid-ups') void this.deps.nut.recover(r.name, code);
    }
    if (next.state !== prev.state) next.stateSince = now;
    this.update(prev, next);
  }

  private update(prev: UpsLive, next: UpsLive) {
    if (!this.live.has(next.id)) return; // removed while a poll was in flight
    this.live.set(next.id, next);
    if (prev.state !== next.state) this.onTransition(prev, next);
    this.logNewFlags(prev, next);
    this.record(next, prev.state !== next.state);
    this.deps.hub.broadcast({ type: 'ups', ups: next });
    this.emit('update', next);
  }

  private onTransition(prev: UpsLive, next: UpsLive) {
    const { log } = this.deps;
    const name = next.displayName;
    const detail = `charge ${next.charge ?? '?'}%, runtime ${fmtRuntime(next.runtime)}`;
    const from = prev.state;
    const to = next.state;

    if (to === 'offline') {
      log.error('ups', `${name}: lost communication - ${next.error}`, next.id);
    } else if (to === 'disabled') {
      log.info('ups', `${name}: monitoring disabled`, next.id);
    } else if (to === 'on_battery') {
      if (from === 'low_battery') log.warn('ups', `${name}: battery no longer low (${detail})`, next.id);
      else log.warn('ups', `${name}: POWER LOST - running on battery (${detail})`, next.id);
    } else if (to === 'low_battery') {
      log.error('ups', `${name}: LOW BATTERY (${detail})`, next.id);
    } else if (to === 'online') {
      if (from === 'on_battery' || from === 'low_battery') {
        const secs = Math.round((Date.now() - prev.stateSince) / 1000);
        log.info('ups', `${name}: power restored after ${fmtRuntime(secs)} on battery (${detail})`, next.id);
      } else if (from === 'offline') {
        log.info('ups', `${name}: communication restored, online (${detail})`, next.id);
      } else {
        log.info('ups', `${name}: online (${detail})`, next.id);
      }
    } else if (to === 'unknown' && from !== 'unknown') {
      log.warn('ups', `${name}: unrecognised status "${next.flags.join(' ')}"`, next.id);
    }
    this.emit('transition', { ups: next, from, to } satisfies Transition);
  }

  private logNewFlags(prev: UpsLive, next: UpsLive) {
    for (const f of NOTABLE_FLAGS) {
      const had = prev.flags.includes(f);
      const has = next.flags.includes(f);
      if (has && !had) this.deps.log.warn('ups', `${next.displayName}: ${STATUS_FLAG_TEXT[f]}`, next.id);
      else if (!has && had && next.state !== 'offline')
        this.deps.log.info('ups', `${next.displayName}: no longer "${STATUS_FLAG_TEXT[f]}"`, next.id);
    }
  }

  private record(u: UpsLive, force: boolean) {
    if (u.state === 'disabled') return;
    const now = Date.now();
    const interval = this.deps.settings.get().recordIntervalSec * 1000;
    if (!force && now - (this.lastRecorded.get(u.id) ?? 0) < interval) return;
    this.lastRecorded.set(u.id, now);
    // While offline the last known values are stale: store gaps, not repeats.
    const v = u.state === 'offline' ? null : u;
    this.insertReading.run(
      u.id,
      now,
      u.state,
      v?.charge ?? null,
      v?.runtime ?? null,
      v?.load ?? null,
      v?.inputVoltage ?? null,
      v?.outputVoltage ?? null,
      v?.batteryVoltage ?? null,
      v?.outputCurrent ?? null,
    );
  }
}
