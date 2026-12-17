export interface ScriptRow {
  id: number;
  name: string;
  description: string;
  content: string;
  timeout_sec: number;
  created_at: number;
  updated_at: number;
}

export type StageKind = 'shutdown' | 'restore';

export interface StageRow {
  id: number;
  ups_id: number;
  kind: StageKind;
  name: string;
  position: number;
  enabled: number;
  parallel: number;
  /** shutdown: fire when charge <= this */
  charge_below: number | null;
  /** shutdown: fire when estimated runtime <= this */
  runtime_below_sec: number | null;
  /** shutdown: fire after this long on battery */
  on_battery_sec: number | null;
  /** shutdown: fire when the UPS raises its low-battery flag */
  on_low_battery: number;
  /** restore: wait until charge >= this */
  charge_above: number | null;
  /** restore: wait this long after power returns */
  delay_sec: number;
  /** restore: only run if at least one shutdown stage ran during the outage */
  only_if_shutdown: number;
  created_at: number;
}

export type RunTrigger = 'stage' | 'manual' | 'test';
export type RunStatus = 'running' | 'ok' | 'failed' | 'timeout' | 'skipped';

export interface RunRow {
  id: number;
  script_id: number | null;
  script_name: string;
  stage_id: number | null;
  stage_name: string | null;
  ups_id: number | null;
  trigger: RunTrigger;
  status: RunStatus;
  exit_code: number | null;
  started_at: number;
  finished_at: number | null;
  output: string;
}

export interface Run {
  id: number;
  scriptId: number | null;
  scriptName: string;
  stageId: number | null;
  stageName: string | null;
  upsId: number | null;
  trigger: RunTrigger;
  status: RunStatus;
  exitCode: number | null;
  startedAt: number;
  finishedAt: number | null;
  output: string;
}

export const toRun = (r: RunRow): Run => ({
  id: r.id,
  scriptId: r.script_id,
  scriptName: r.script_name,
  stageId: r.stage_id,
  stageName: r.stage_name,
  upsId: r.ups_id,
  trigger: r.trigger,
  status: r.status,
  exitCode: r.exit_code,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  output: r.output,
});
