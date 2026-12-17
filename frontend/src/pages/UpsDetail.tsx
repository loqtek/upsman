import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorText } from '../api';
import { useConfirm, useToast } from '../components/Feedback';
import HistoryCharts from '../components/HistoryCharts';
import LogList from '../components/LogList';
import { StateBadge } from '../components/StateBadge';
import { ChargeBar, chargeClass } from '../components/UpsCard';
import { fmtAgo, fmtDuration, fmtNum, fmtRuntime } from '../format';
import { useLive } from '../live';
import type { LogEntry } from '../types';

const FLAG_TEXT: Record<string, string> = {
  OL: 'Online',
  OB: 'On battery',
  LB: 'Low battery',
  HB: 'High battery',
  RB: 'Replace battery',
  CHRG: 'Charging',
  DISCHRG: 'Discharging',
  BYPASS: 'Bypass',
  CAL: 'Calibrating',
  OFF: 'Output off',
  OVER: 'Overloaded',
  TRIM: 'Trimming',
  BOOST: 'Boosting',
  FSD: 'Forced shutdown',
};

export default function UpsDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { ups: all, logs: liveLogs } = useLive();
  const ups = all.get(id);
  const [history, setHistory] = useState<LogEntry[]>([]);
  const confirm = useConfirm();
  const toast = useToast();
  const [showVars, setShowVars] = useState(false);
  const [simCharge, setSimCharge] = useState(50);

  useEffect(() => {
    api<LogEntry[]>(`/api/logs?upsId=${id}&limit=50`)
      .then(setHistory)
      .catch(() => setHistory([]));
  }, [id]);

  const events = useMemo(() => {
    const maxId = history[0]?.id ?? 0;
    const fresh = liveLogs.filter((l) => l.upsId === id && l.id > maxId).reverse();
    return [...fresh, ...history].slice(0, 50);
  }, [history, liveLogs, id]);

  if (!ups) {
    return (
      <div className="page">
        <div className="card empty">
          <h2>UPS not found</h2>
          <Link to="/" className="btn">
            Back to dashboard
          </Link>
        </div>
      </div>
    );
  }

  const live = ups.state !== 'offline' && ups.state !== 'disabled';
  const onBattery = ups.state === 'on_battery' || ups.state === 'low_battery';
  const names = new Map([[ups.id, ups.displayName]]);

  const act = async (fn: () => Promise<unknown>, okText: string) => {
    try {
      await fn();
      toast.ok(okText);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const restartDriver = async () => {
    toast.info('Restarting the NUT driver…');
    try {
      const r = await api<{ ok: boolean }>(`/api/ups/${id}/restart-driver`, { method: 'POST' });
      if (r.ok) toast.ok('Driver restarted');
      else toast.error('The driver did not start. The live log has the reason.');
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const remove = async () => {
    const yes = await confirm({
      title: `Remove "${ups.displayName}"?`,
      message: 'Its history and its power plan stages are deleted. This cannot be undone. Scripts are kept.',
      confirmLabel: 'Remove UPS',
      danger: true,
    });
    if (!yes) return;
    try {
      await api(`/api/ups/${id}`, { method: 'DELETE' });
      toast.ok(`Removed "${ups.displayName}"`);
      navigate('/');
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const simulate = (body: object, text: string) => act(() => api(`/api/ups/${id}/simulate`, { body }), text);

  return (
    <div className="page">
      <header className="page-head">
        <div className="truncate">
          <div className="row gap">
            <h1 className="truncate">{ups.displayName}</h1>
            <StateBadge state={ups.state} />
          </div>
          <div className="muted small">
            {ups.driver === 'simulated'
              ? 'Simulated UPS (for testing)'
              : [
                  ups.manufacturer,
                  ups.model,
                  ups.serialNumber && `S/N ${ups.serialNumber}`,
                  ups.config.usbPort && `USB port ${ups.config.usbPort}`,
                ]
                  .filter(Boolean)
                  .join(' · ') ||
                'USB UPS'}
          </div>
        </div>
        <div className="row gap wrap">
          {ups.driver === 'usbhid-ups' && (
            <button className="btn" onClick={restartDriver}>
              Restart driver
            </button>
          )}
          <Link to={`/plans/${id}`} className="btn">
            Power plan
          </Link>
          <Link to={`/ups/${id}/edit`} className="btn">
            Edit
          </Link>
          <button className="btn danger" onClick={remove}>
            Remove
          </button>
        </div>
      </header>

      {ups.error && (
        <div className="alert error">
          <strong>No data:</strong> {ups.error}
        </div>
      )}

      <div className="stat-grid">
        <div className="card stat">
          <span className="muted">Battery charge</span>
          <span className={`stat-value ${chargeClass(live ? ups.charge : null)}`}>{live ? fmtNum(ups.charge, '%') : '—'}</span>
          <ChargeBar charge={live ? ups.charge : null} />
        </div>
        <div className="card stat">
          <span className="muted">Runtime</span>
          <span className="stat-value">{live ? fmtRuntime(ups.runtime) : '—'}</span>
        </div>
        <div className="card stat">
          <span className="muted">Load</span>
          <span className="stat-value">{live ? fmtNum(ups.load, '%') : '—'}</span>
        </div>
        <div className="card stat">
          <span className="muted">Input / output</span>
          <span className="stat-value">
            {live ? `${fmtNum(ups.inputVoltage)} / ${fmtNum(ups.outputVoltage)} V` : '—'}
          </span>
        </div>
        <div className="card stat">
          <span className="muted">{onBattery ? 'On battery for' : 'In this state for'}</span>
          <span className="stat-value">{fmtDuration(Date.now() - ups.stateSince)}</span>
          <span className="muted small">Updated {fmtAgo(ups.lastUpdate)}</span>
        </div>
      </div>

      {ups.flags.length > 0 && (
        <div className="flags">
          {ups.flags.map((f) => (
            <span key={f} className={`flag ${['OB', 'LB', 'RB', 'OVER', 'FSD'].includes(f) ? 'flag-bad' : ''}`}>
              {FLAG_TEXT[f] ?? f}
            </span>
          ))}
        </div>
      )}

      {ups.driver === 'simulated' && (
        <section className="card sim">
          <h2>Simulator controls</h2>
          <p className="muted small">
            Fake power events to test logging and this UPS's <Link to={`/plans/${id}`}>power plan</Link>. Turn on dry run
            mode in Settings first if the plan's scripts touch real servers.
          </p>
          <div className="row gap wrap">
            <button className="btn danger" disabled={onBattery} onClick={() => simulate({ action: 'power_loss' }, 'Simulated power loss')}>
              Cut power
            </button>
            <button className="btn primary" disabled={!onBattery} onClick={() => simulate({ action: 'power_restore' }, 'Simulated power restore')}>
              Restore power
            </button>
            <span className="row gap">
              <input
                type="range"
                min={0}
                max={100}
                value={simCharge}
                onChange={(e) => setSimCharge(Number(e.target.value))}
                aria-label="Simulated charge"
              />
              <button className="btn" onClick={() => simulate({ action: 'set_charge', charge: simCharge }, `Charge set to ${simCharge}%`)}>
                Set charge to {simCharge}%
              </button>
            </span>
          </div>
        </section>
      )}

      <HistoryCharts upsId={id} />

      <section className="card">
        <h2>Events</h2>
        <LogList entries={events} upsNames={names} empty="No events for this UPS yet." />
      </section>

      <section className="card">
        <button className="btn ghost" onClick={() => setShowVars((v) => !v)} aria-expanded={showVars}>
          {showVars ? 'Hide' : 'Show'} all reported values ({Object.keys(ups.vars).length})
        </button>
        {showVars && (
          <table className="vars">
            <tbody>
              {Object.entries(ups.vars)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, v]) => (
                  <tr key={k}>
                    <td className="mono">{k}</td>
                    <td className="mono">{v}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
