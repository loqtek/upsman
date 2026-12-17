import type { UpsState } from './types';

export function fmtRuntime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '—';
  const m = Math.floor(sec / 60);
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  const s = Math.round(sec % 60);
  if (m >= 1) return s ? `${m}m ${s}s` : `${m}m`;
  return `${Math.round(sec)}s`;
}

export const fmtNum = (v: number | null | undefined, unit = '', digits = 0) =>
  v === null || v === undefined ? '—' : `${v.toFixed(digits)}${unit}`;

export function fmtTime(ts: number, withDate = false): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (!withDate) return time;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

export function fmtAgo(ts: number | null): string {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export const STATE_LABEL: Record<UpsState, string> = {
  online: 'Online',
  on_battery: 'On battery',
  low_battery: 'Low battery',
  offline: 'No connection',
  unknown: 'Unknown',
  disabled: 'Disabled',
};
