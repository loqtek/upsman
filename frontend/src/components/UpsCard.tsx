import { Link } from 'react-router-dom';
import { fmtAgo, fmtDuration, fmtNum, fmtRuntime } from '../format';
import { useLive } from '../live';
import type { UpsLive } from '../types';
import { StateBadge } from './StateBadge';

export function chargeClass(charge: number | null) {
  if (charge === null) return '';
  if (charge <= 20) return 'bad';
  if (charge <= 50) return 'warn';
  return 'good';
}

export function ChargeBar({ charge }: { charge: number | null }) {
  return (
    <div className="charge-bar" role="meter" aria-valuenow={charge ?? 0} aria-valuemin={0} aria-valuemax={100}>
      <div className={`charge-fill ${chargeClass(charge)}`} style={{ width: `${Math.max(0, Math.min(100, charge ?? 0))}%` }} />
    </div>
  );
}

export default function UpsCard({ ups }: { ups: UpsLive }) {
  const live = ups.state !== 'offline' && ups.state !== 'disabled';
  const onBattery = ups.state === 'on_battery' || ups.state === 'low_battery';
  const plan = useLive().plans.get(ups.id);
  return (
    <Link to={`/ups/${ups.id}`} className={`card ups-card ${onBattery ? 'alerting' : ''}`}>
      {plan && plan.phase !== 'idle' && (
        <div className="plan-chip small">
          {plan.running
            ? `Running stage: ${plan.running}`
            : plan.phase === 'outage'
              ? plan.firedShutdown.length
                ? `Outage: ${plan.firedShutdown.length} shutdown stage(s) ran`
                : 'Outage: no shutdown stage has run yet'
              : `Power back: waiting for restore stages (${plan.firedRestore.length} ran)`}
        </div>
      )}
      <div className="row between">
        <div className="truncate">
          <div className="card-title truncate">{ups.displayName}</div>
          <div className="muted small truncate">
            {ups.driver === 'simulated' ? 'Simulated' : [ups.manufacturer, ups.model].filter(Boolean).join(' ') || 'USB UPS'}
          </div>
        </div>
        <StateBadge state={ups.state} />
      </div>

      <div className="big-charge">
        <span className={`value ${chargeClass(live ? ups.charge : null)}`}>{live ? fmtNum(ups.charge) : '—'}</span>
        <span className="unit">%</span>
      </div>
      <ChargeBar charge={live ? ups.charge : null} />

      <div className="mini-stats">
        <div>
          <span className="muted">Runtime</span>
          <strong>{live ? fmtRuntime(ups.runtime) : '—'}</strong>
        </div>
        <div>
          <span className="muted">Load</span>
          <strong>{live ? fmtNum(ups.load, '%') : '—'}</strong>
        </div>
        <div>
          <span className="muted">Input</span>
          <strong>{live ? fmtNum(ups.inputVoltage, ' V') : '—'}</strong>
        </div>
      </div>

      <div className="muted small card-foot">
        {ups.error ? (
          <span className="text-bad">{ups.error}</span>
        ) : onBattery ? (
          <span className="text-warn">On battery for {fmtDuration(Date.now() - ups.stateSince)}</span>
        ) : (
          <>Updated {fmtAgo(ups.lastUpdate)}</>
        )}
      </div>
    </Link>
  );
}
