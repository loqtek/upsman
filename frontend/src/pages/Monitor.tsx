import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import Sparkline, { type SparkPoint } from '../components/Sparkline';
import { StateBadge } from '../components/StateBadge';
import { ChargeBar, chargeClass } from '../components/UpsCard';
import { fmtAgo, fmtDuration, fmtNum, fmtRuntime, STATE_LABEL } from '../format';
import { useLive, useUpsList } from '../live';
import type { History, PlanStatus, UpsLive, UpsState } from '../types';

type View = 'tiles' | 'table';
const VIEW_KEY = 'upsman.monitor.view';

const isOnBattery = (s: UpsState) => s === 'on_battery' || s === 'low_battery';
const hasData = (u: UpsLive) => u.state !== 'offline' && u.state !== 'disabled';

/** Re-render every second so "for 3m" and "updated 5s ago" stay current. */
function useTick(ms = 1000) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => set((n) => n + 1), ms);
    return () => window.clearInterval(t);
  }, [ms]);
}

/** Last hour of history for every UPS, refreshed every 30 s. */
function useHistories(ids: number[]) {
  const [data, setData] = useState<Map<number, History>>(new Map());
  const key = ids.join(',');
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const results = await Promise.all(
        ids.map((id) =>
          api<History>(`/api/ups/${id}/history?range=1h`)
            .then((h) => [id, h] as const)
            .catch(() => null),
        ),
      );
      if (alive) setData(new Map(results.filter((r): r is readonly [number, History] => r !== null)));
    };
    void load();
    const t = window.setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return data;
}

/** History points plus the live reading, so the line ends at the number shown above it. */
function sparkPoints(h: History | undefined, u: UpsLive, field: 'charge' | 'load'): SparkPoint[] {
  const pts: SparkPoint[] = (h?.points ?? []).map((p) => ({ t: p.t, value: p[field], onBattery: p.onBattery === 1 }));
  if (hasData(u) && u.lastUpdate) pts.push({ t: u.lastUpdate, value: u[field], onBattery: isOnBattery(u.state) });
  return pts;
}

function planText(p: PlanStatus | undefined): string | null {
  if (!p || p.phase === 'idle') return null;
  if (p.running) return `Running stage: ${p.running}`;
  if (p.phase === 'outage')
    return p.firedShutdown.length
      ? `Outage: ${p.firedShutdown.length} shutdown stage(s) ran`
      : 'Outage: no shutdown stage has run yet';
  return `Power back: ${p.firedRestore.length} restore stage(s) ran`;
}

/** Data older than three poll intervals is flagged: the reading on screen may no longer be true. */
function isStale(u: UpsLive, pollSec: number) {
  return hasData(u) && !!u.lastUpdate && Date.now() - u.lastUpdate > Math.max(15, pollSec * 3) * 1000;
}

function Tile({ u, history, plan, pollSec }: { u: UpsLive; history?: History; plan?: PlanStatus; pollSec: number }) {
  const live = hasData(u);
  const stale = isStale(u, pollSec);
  const planLine = planText(plan);
  const metrics: [string, string][] = [
    ['Load', live ? fmtNum(u.load, '%') : '—'],
    ['Input', live ? fmtNum(u.inputVoltage, ' V', 1) : '—'],
    ['Output', live ? fmtNum(u.outputVoltage, ' V', 1) : '—'],
    ['Battery', live ? fmtNum(u.batteryVoltage, ' V', 1) : '—'],
  ];
  if (u.outputCurrent !== null) metrics.push(['Current', live ? fmtNum(u.outputCurrent, ' A', 1) : '—']);

  return (
    <article className={`card mon-tile state-border-${u.state} ${stale ? 'stale' : ''}`}>
      <header className="row between">
        <div className="truncate">
          <Link to={`/ups/${u.id}`} className="mon-name truncate">
            {u.displayName}
          </Link>
          <div className="muted small truncate">
            {u.driver === 'simulated'
              ? 'Simulated'
              : [u.model, u.config.usbPort && `port ${u.config.usbPort}`].filter(Boolean).join(' · ') || 'USB UPS'}
          </div>
        </div>
        <div className="mon-state">
          <StateBadge state={u.state} />
          <span className="muted small">for {fmtDuration(Date.now() - u.stateSince)}</span>
        </div>
      </header>

      <div className="mon-main">
        <div>
          <div className="muted small">Charge</div>
          <div className={`mon-big ${chargeClass(live ? u.charge : null)}`}>
            {live ? fmtNum(u.charge) : '—'}
            <span className="unit">%</span>
          </div>
        </div>
        <div>
          <div className="muted small">Runtime</div>
          <div className="mon-big">{live ? fmtRuntime(u.runtime) : '—'}</div>
        </div>
      </div>
      <ChargeBar charge={live ? u.charge : null} />

      <dl className="mon-metrics">
        {metrics.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>

      <div className="mon-sparks">
        <div>
          <div className="muted small">Charge, last hour</div>
          <Sparkline points={sparkPoints(history, u, 'charge')} domain={[0, 100]} format={(v) => `${v.toFixed(0)}%`} label="Charge" />
        </div>
        <div>
          <div className="muted small">Load, last hour</div>
          <Sparkline points={sparkPoints(history, u, 'load')} domain={[0, 100]} format={(v) => `${v.toFixed(0)}%`} label="Load" />
        </div>
      </div>

      <footer className="mon-foot small">
        {planLine && <div className="plan-chip">{planLine}</div>}
        {u.error ? (
          <span className="text-bad">{u.error}</span>
        ) : stale ? (
          <span className="text-warn">No new data for {fmtDuration(Date.now() - (u.lastUpdate ?? 0))}</span>
        ) : (
          <span className="muted">Updated {fmtAgo(u.lastUpdate)}</span>
        )}
      </footer>
    </article>
  );
}

function Table({ ups, plans, pollSec }: { ups: UpsLive[]; plans: Map<number, PlanStatus>; pollSec: number }) {
  return (
    <div className="card mon-table-wrap">
      <table className="mon-table">
        <thead>
          <tr>
            <th>UPS</th>
            <th>Status</th>
            <th className="num">Charge</th>
            <th className="num">Runtime</th>
            <th className="num">Load</th>
            <th className="num">Input</th>
            <th className="num">Output</th>
            <th className="num">Battery</th>
            <th>Power plan</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          {ups.map((u) => {
            const live = hasData(u);
            const stale = isStale(u, pollSec);
            return (
              <tr key={u.id} className={`state-row-${u.state}`}>
                <td>
                  <Link to={`/ups/${u.id}`}>{u.displayName}</Link>
                </td>
                <td>
                  <StateBadge state={u.state} />{' '}
                  <span className="muted small">{fmtDuration(Date.now() - u.stateSince)}</span>
                </td>
                <td className={`num ${chargeClass(live ? u.charge : null)}`}>{live ? fmtNum(u.charge, '%') : '—'}</td>
                <td className="num">{live ? fmtRuntime(u.runtime) : '—'}</td>
                <td className="num">{live ? fmtNum(u.load, '%') : '—'}</td>
                <td className="num">{live ? fmtNum(u.inputVoltage, ' V', 1) : '—'}</td>
                <td className="num">{live ? fmtNum(u.outputVoltage, ' V', 1) : '—'}</td>
                <td className="num">{live ? fmtNum(u.batteryVoltage, ' V', 1) : '—'}</td>
                <td className="small">{planText(plans.get(u.id)) ?? <span className="muted">Standing by</span>}</td>
                <td className="small">
                  {u.error ? (
                    <span className="text-bad">{u.error}</span>
                  ) : (
                    <span className={stale ? 'text-warn' : 'muted'}>{fmtAgo(u.lastUpdate)}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function Monitor() {
  useTick();
  const ups = useUpsList();
  const { plans, connected, settings } = useLive();
  const histories = useHistories(ups.map((u) => u.id));
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'tiles'));
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement);
  const pollSec = settings?.pollIntervalSec ?? 5;

  const chooseView = (v: View) => {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  };

  // Wall mode hides the sidebar so the page works as a wall display. The browser's
  // own full screen is requested too, but wall mode does not depend on it (some
  // browsers and embedded views refuse it). Leaving browser full screen (Esc) or
  // pressing Esc leaves wall mode.
  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement) setFullscreen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle('kiosk', fullscreen);
    return () => document.body.classList.remove('kiosk');
  }, [fullscreen]);

  const toggleFullscreen = useCallback(() => {
    if (fullscreen) {
      setFullscreen(false);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    } else {
      setFullscreen(true);
      document.documentElement.requestFullscreen?.().catch(() => undefined);
    }
  }, [fullscreen]);

  const counts = useMemo(() => {
    const c: Partial<Record<UpsState, number>> = {};
    for (const u of ups) c[u.state] = (c[u.state] ?? 0) + 1;
    return c;
  }, [ups]);
  const alerting = ups.filter((u) => isOnBattery(u.state));
  const order: UpsState[] = ['online', 'on_battery', 'low_battery', 'offline', 'unknown', 'disabled'];

  return (
    <div className="page monitor">
      <header className="page-head">
        <div>
          <h1>Monitor</h1>
          <div className="mon-summary">
            {ups.length === 0 && <span className="muted small">No UPS added yet.</span>}
            {order
              .filter((s) => counts[s])
              .map((s) => (
                <span key={s} className={`summary-chip state-${s}`}>
                  <span className={`dot state-${s}`} /> {counts[s]} {STATE_LABEL[s].toLowerCase()}
                </span>
              ))}
            <span className="muted small mon-clock">{new Date().toLocaleTimeString()}</span>
          </div>
        </div>
        <div className="row gap wrap">
          <div className="seg" role="tablist" aria-label="View">
            <button role="tab" aria-selected={view === 'tiles'} className={view === 'tiles' ? 'active' : ''} onClick={() => chooseView('tiles')}>
              Tiles
            </button>
            <button role="tab" aria-selected={view === 'table'} className={view === 'table' ? 'active' : ''} onClick={() => chooseView('table')}>
              Table
            </button>
          </div>
          <button className="btn" onClick={toggleFullscreen}>
            {fullscreen ? 'Exit full screen' : 'Full screen'}
          </button>
        </div>
      </header>

      {!connected && (
        <div className="alert warn">Live connection lost. Reconnecting; the values below may be out of date.</div>
      )}
      {alerting.length > 0 && (
        <div className="alert outage-banner">
          <strong>{alerting.some((u) => u.state === 'low_battery') ? 'LOW BATTERY' : 'On battery'}:</strong>{' '}
          {alerting
            .map((u) => `${u.displayName} (${fmtNum(u.charge, '%')}, ${fmtRuntime(u.runtime)} left)`)
            .join(' · ')}
        </div>
      )}

      {ups.length === 0 ? (
        <div className="card empty">
          <p className="muted">Add a UPS to monitor it here.</p>
          <Link to="/ups/new" className="btn primary">
            Add UPS
          </Link>
        </div>
      ) : view === 'tiles' ? (
        <div className="mon-grid">
          {ups.map((u) => (
            <Tile key={u.id} u={u} history={histories.get(u.id)} plan={plans.get(u.id)} pollSec={pollSec} />
          ))}
        </div>
      ) : (
        <Table ups={ups} plans={plans} pollSec={pollSec} />
      )}
    </div>
  );
}
