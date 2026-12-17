export type UpsDriver = 'usbhid-ups' | 'simulated';
export type UpsState = 'online' | 'on_battery' | 'low_battery' | 'offline' | 'unknown' | 'disabled';

export interface UpsLive {
  id: number;
  name: string;
  displayName: string;
  driver: UpsDriver;
  enabled: boolean;
  config: {
    vendorId: string | null;
    productId: string | null;
    serial: string | null;
    bus: string | null;
    usbPort: string | null;
    extraOptions: string;
  };
  state: UpsState;
  flags: string[];
  charge: number | null;
  runtime: number | null;
  load: number | null;
  inputVoltage: number | null;
  outputVoltage: number | null;
  batteryVoltage: number | null;
  outputCurrent: number | null;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  lastUpdate: number | null;
  stateSince: number;
  error: string | null;
  vars: Record<string, string>;
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  upsId: number | null;
  source: string;
  message: string;
}

export interface User {
  id: number;
  username: string;
  mustChangePassword: boolean;
}

export interface Settings {
  logRetentionDays: number;
  pollIntervalSec: number;
  recordIntervalSec: number;
  dryRun: boolean;
}

export type RunStatus = 'running' | 'ok' | 'failed' | 'timeout' | 'skipped';

export interface Run {
  id: number;
  scriptId: number | null;
  scriptName: string;
  stageId: number | null;
  stageName: string | null;
  upsId: number | null;
  trigger: 'stage' | 'manual' | 'test';
  status: RunStatus;
  exitCode: number | null;
  startedAt: number;
  finishedAt: number | null;
  output: string;
}

export interface Script {
  id: number;
  name: string;
  description: string;
  content: string;
  timeoutSec: number;
  createdAt: number;
  updatedAt: number;
  usedIn: { id: number; name: string; kind: StageKind; upsId: number }[];
  lastRun: Run | null;
}

export interface ScriptInput {
  name: string;
  description: string;
  content: string;
  timeoutSec: number;
}

export type StageKind = 'shutdown' | 'restore';

export interface StageInput {
  kind: StageKind;
  name: string;
  enabled: boolean;
  parallel: boolean;
  chargeBelow: number | null;
  runtimeBelowSec: number | null;
  onBatterySec: number | null;
  onLowBattery: boolean;
  chargeAbove: number | null;
  delaySec: number;
  onlyIfShutdown: boolean;
  scriptIds: number[];
}

export interface Stage extends StageInput {
  id: number;
  upsId: number;
  position: number;
}

export type PlanPhase = 'idle' | 'outage' | 'restoring';

export interface PlanStatus {
  upsId: number;
  phase: PlanPhase;
  outageStart: number | null;
  powerBackAt: number | null;
  firedShutdown: number[];
  firedRestore: number[];
  running: string | null;
}

export interface SystemInfo {
  version: string;
  nutAvailable: boolean;
  nutPort: number;
}

export interface HistoryPoint {
  t: number;
  charge: number | null;
  runtime: number | null;
  load: number | null;
  inputVoltage: number | null;
  outputVoltage: number | null;
  batteryVoltage: number | null;
  outputCurrent: number | null;
  onBattery: 0 | 1;
  offline: 0 | 1;
}

export interface History {
  range: string;
  bucketMs: number;
  since: number;
  points: HistoryPoint[];
}

export interface UsbDevice {
  vendorId: string;
  productId: string;
  manufacturer: string | null;
  product: string | null;
  serial: string | null;
  bus: string;
  device: string;
  /** Physical USB port path, e.g. "1-1.3" */
  port: string;
  likelyUps: boolean;
  addedAs: { id: number; displayName: string } | null;
}

export interface UpsInput {
  displayName: string;
  driver: UpsDriver;
  vendorId: string | null;
  productId: string | null;
  serial: string | null;
  bus: string | null;
  usbPort: string | null;
  extraOptions: string;
  enabled: boolean;
}
