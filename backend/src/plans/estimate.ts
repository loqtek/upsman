import type { UpsLive } from '../ups/types.js';
import type { StageRow } from './types.js';

/*
 * Rough timing for the power plan timeline. Assumes the current load stays the
 * same and the battery drains linearly, which real batteries do not do near the
 * end, so these are estimates only. Keep in sync with frontend/src/planEstimate.ts.
 */

/** Runtime a full battery would give at the current load, in seconds. */
export function fullRuntimeSec(u: Pick<UpsLive, 'charge' | 'runtime'>): number | null {
  if (u.runtime === null || u.charge === null || u.charge <= 0) return null;
  return u.runtime / (u.charge / 100);
}

/** Charge (%) at which the UPS raises its low-battery flag; NUT reports it as battery.charge.low. */
export function lowBatteryCharge(u: Pick<UpsLive, 'vars'>): number {
  const v = Number(u.vars['battery.charge.low']);
  return Number.isFinite(v) && v > 0 && v < 100 ? v : 10;
}

/**
 * Seconds after the power goes off at which a shutdown stage would fire,
 * starting from `startCharge`. Triggers are OR-ed, so it is the earliest one.
 * Null when nothing can be estimated (no runtime data and no time trigger).
 */
export function shutdownEta(
  s: Pick<StageRow, 'charge_below' | 'runtime_below_sec' | 'on_battery_sec' | 'on_low_battery'>,
  rFull: number | null,
  startCharge: number,
  lowCharge: number,
): number | null {
  const at: number[] = [];
  const toCharge = (x: number) => Math.max(0, ((startCharge - x) / 100) * (rFull ?? 0));
  if (s.on_battery_sec !== null) at.push(s.on_battery_sec);
  if (rFull !== null) {
    if (s.charge_below !== null) at.push(toCharge(s.charge_below));
    if (s.runtime_below_sec !== null) at.push(Math.max(0, (startCharge / 100) * rFull - s.runtime_below_sec));
    if (s.on_low_battery) at.push(toCharge(lowCharge));
  }
  return at.length ? Math.min(...at) : null;
}
