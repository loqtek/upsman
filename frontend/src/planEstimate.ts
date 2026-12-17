import type { Stage, UpsLive } from './types';

/*
 * Rough timing for the power plan timeline. Assumes the current load stays the
 * same and the battery drains linearly, which real batteries do not do near the
 * end, so these are estimates only. Keep in sync with backend/src/plans/estimate.ts.
 */

/** Runtime a full battery would give at the current load, in seconds. */
export function fullRuntimeSec(u: Pick<UpsLive, 'charge' | 'runtime'>): number | null {
  if (u.runtime === null || u.charge === null || u.charge <= 0) return null;
  return u.runtime / (u.charge / 100);
}

/** Charge (%) at which the UPS raises its low-battery flag (NUT: battery.charge.low). */
export function lowBatteryCharge(u: Pick<UpsLive, 'vars'>): number {
  const v = Number(u.vars['battery.charge.low']);
  return Number.isFinite(v) && v > 0 && v < 100 ? v : 10;
}

/**
 * Seconds after the power goes off at which a shutdown stage would fire,
 * starting from `startCharge`. Triggers are OR-ed, so it is the earliest one.
 */
export function shutdownEta(
  s: Pick<Stage, 'chargeBelow' | 'runtimeBelowSec' | 'onBatterySec' | 'onLowBattery'>,
  rFull: number | null,
  startCharge: number,
  lowCharge: number,
): number | null {
  const at: number[] = [];
  const toCharge = (x: number) => Math.max(0, ((startCharge - x) / 100) * (rFull ?? 0));
  if (s.onBatterySec !== null) at.push(s.onBatterySec);
  if (rFull !== null) {
    if (s.chargeBelow !== null) at.push(toCharge(s.chargeBelow));
    if (s.runtimeBelowSec !== null) at.push(Math.max(0, (startCharge / 100) * rFull - s.runtimeBelowSec));
    if (s.onLowBattery) at.push(toCharge(lowCharge));
  }
  return at.length ? Math.min(...at) : null;
}

export interface TimelineContext {
  /** Full-battery runtime at today's load */
  rFull: number | null;
  /** Charge the timeline starts from: 100 before an outage, the live value during one */
  startCharge: number;
  /** Seconds already spent on battery (0 when there is no outage) */
  elapsed: number;
  lowCharge: number;
  /** Estimated seconds from the timeline start until the battery is empty */
  batteryEmpty: number | null;
}

/**
 * Seconds from the power going off (when idle) or from now (during an outage)
 * until a shutdown stage fires.
 */
export function stageEta(s: Stage, ctx: TimelineContext): number | null {
  const shifted = { ...s, onBatterySec: s.onBatterySec === null ? null : Math.max(0, s.onBatterySec - ctx.elapsed) };
  return shutdownEta(shifted, ctx.rFull, ctx.startCharge, ctx.lowCharge);
}
