import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, errorText } from '../api';
import { useConfirm, useToast } from '../components/Feedback';
import RunList from '../components/Runs';
import StageForm, { DEFAULT_STAGE } from '../components/StageForm';
import { StateBadge } from '../components/StateBadge';
import { fmtDuration, fmtNum, fmtRuntime } from '../format';
import { useLive, useUpsList } from '../live';
import { fullRuntimeSec, lowBatteryCharge, stageEta, type TimelineContext } from '../planEstimate';
import type { PlanStatus, Script, Stage, StageInput, StageKind, UpsLive } from '../types';

/** A sensible starting point for a homelab: thresholds are deliberately conservative. */
const TYPICAL_PLAN: StageInput[] = [
  {
    ...DEFAULT_STAGE.shutdown,
    name: 'Stop non-critical VMs and containers',
    chargeBelow: 70,
    onBatterySec: 600,
  },
  {
    ...DEFAULT_STAGE.shutdown,
    name: 'Shut down servers',
    chargeBelow: 40,
    runtimeBelowSec: 600,
  },
  {
    ...DEFAULT_STAGE.shutdown,
    name: 'Shut down the hypervisor and the upsman host',
    chargeBelow: 20,
    runtimeBelowSec: 300,
    onLowBattery: true,
  },
  {
    ...DEFAULT_STAGE.restore,
    name: 'Wake servers and start VMs',
    delaySec: 300,
    chargeAbove: 50,
  },
];

export function triggerText(s: Stage): string {
  if (s.kind === 'shutdown') {
    const parts: string[] = [];
    if (s.chargeBelow !== null) parts.push(`charge ≤ ${s.chargeBelow}%`);
    if (s.runtimeBelowSec !== null) parts.push(`runtime ≤ ${fmtRuntime(s.runtimeBelowSec)}`);
    if (s.onBatterySec !== null) parts.push(`${fmtDuration(s.onBatterySec * 1000)} on battery`);
    if (s.onLowBattery) parts.push('UPS low-battery signal');
    return 'Runs at ' + parts.join(' or ') + ', whichever comes first';
  }
  const parts = [s.delaySec ? `power has been back for ${fmtDuration(s.delaySec * 1000)}` : 'as soon as power is back'];
  if (s.chargeAbove !== null) parts.push(`the battery is back to ${s.chargeAbove}%`);
  return 'Runs when ' + parts.join(' and ');
}

const approx = (sec: number) => (sec < 60 ? '< 1 min' : `≈ ${fmtDuration(sec * 1000)}`);

function useTick() {
  const [, set] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => set((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, []);
}

/** One row of a timeline: time label on the left, marker on the rail, content on the right. */
function TimelineRow({
  time,
  variant,
  children,
}: {
  time: ReactNode;
  variant: 'event' | 'step' | 'step-done' | 'step-next' | 'step-off' | 'now' | 'end' | 'form';
  children: ReactNode;
}) {
  return (
    <li className={`tl-row tl-${variant}`}>
      <div className="tl-time">{time}</div>
      <div className="tl-rail" aria-hidden>
        <span className="tl-marker" />
      </div>
      <div className="tl-content">{children}</div>
    </li>
  );
}

interface StageCardProps {
  s: Stage;
  scriptName: Map<number, string>;
  ran: boolean;
  warning?: string | null;
  disabledActions: boolean;
  onEdit: () => void;
  onToggle: () => void;
  onRun: () => void;
  onDelete: () => void;
}

function StageCard({ s, scriptName, ran, warning, disabledActions, onEdit, onToggle, onRun, onDelete }: StageCardProps) {
  return (
    <div className={`card stage-card ${s.enabled ? '' : 'disabled'} ${ran ? 'fired' : ''}`}>
      <div className="row between wrap gap">
        <div className="row gap wrap">
          <strong>{s.name}</strong>
          {!s.enabled && <span className="tag">Disabled</span>}
          {ran && <span className="tag tag-fired">Ran this outage</span>}
          {s.parallel && s.scriptIds.length > 1 && <span className="tag">Scripts run at the same time</span>}
          {s.kind === 'restore' && s.onlyIfShutdown && <span className="tag">Only after a shutdown stage ran</span>}
        </div>
        {!disabledActions && (
          <div className="stage-actions">
            <button className="btn ghost small" onClick={onToggle}>
              {s.enabled ? 'Disable' : 'Enable'}
            </button>
            <button className="btn ghost small" onClick={onRun} disabled={!s.scriptIds.length}>
              Run now
            </button>
            <button className="btn small" onClick={onEdit}>
              Edit
            </button>
            <button className="btn ghost small danger" onClick={onDelete}>
              Delete
            </button>
          </div>
        )}
      </div>
      <div className="muted small">{triggerText(s)}</div>
      {s.scriptIds.length === 0 ? (
        <div className="text-warn small">No scripts yet: this stage does nothing. Use Edit to add some.</div>
      ) : (
        <ol className="tl-scripts">
          {s.scriptIds.map((id) => (
            <li key={id}>
              <Link to={`/scripts/${id}`}>{scriptName.get(id) ?? `Script ${id}`}</Link>
            </li>
          ))}
        </ol>
      )}
      {warning && <div className="text-warn small">{warning}</div>}
    </div>
  );
}

export default function Plans() {
  useTick();
  const params = useParams();
  const navigate = useNavigate();
  const upsList = useUpsList();
  const { plans } = useLive();
  const confirm = useConfirm();
  const toast = useToast();
  const upsId = params.upsId ? Number(params.upsId) : null;
  const ups = upsList.find((u) => u.id === upsId);

  const [stages, setStages] = useState<Stage[]>([]);
  const [scripts, setScripts] = useState<Script[]>([]);
  const [editing, setEditing] = useState<{ id: number | null; kind: StageKind } | null>(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!upsId) return;
    api<{ stages: Stage[] }>(`/api/ups/${upsId}/stages`)
      .then((r) => setStages(r.stages))
      .catch((e) => setError(errorText(e)));
  }, [upsId]);

  useEffect(() => {
    load();
    setEditing(null);
    api<Script[]>('/api/scripts')
      .then(setScripts)
      .catch(() => setScripts([]));
  }, [load]);

  const scriptName = useMemo(() => new Map(scripts.map((s) => [s.id, s.name])), [scripts]);
  const upsNames = useMemo(() => new Map(upsList.map((u) => [u.id, u.displayName])), [upsList]);

  if (!upsId) {
    if (upsList.length) return <Navigate to={`/plans/${upsList[0].id}`} replace />;
    return (
      <div className="page">
        <h1>Power plans</h1>
        <div className="card empty">
          <p className="muted">Add a UPS first, then build its shutdown and restore plan here.</p>
          <Link to="/ups/new" className="btn primary">
            Add UPS
          </Link>
        </div>
      </div>
    );
  }

  const status = plans.get(upsId);

  const save = async (v: StageInput) => {
    setBusy(true);
    setFormError('');
    try {
      if (editing?.id) await api(`/api/stages/${editing.id}`, { method: 'PUT', body: v });
      else await api(`/api/ups/${upsId}/stages`, { body: v });
      setEditing(null);
      load();
    } catch (e) {
      setFormError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, okText?: string) => {
    try {
      await fn();
      if (okText) toast.ok(okText);
      load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const remove = async (s: Stage) => {
    const yes = await confirm({
      title: `Delete stage "${s.name}"?`,
      message: 'The scripts themselves are kept.',
      confirmLabel: 'Delete stage',
      danger: true,
    });
    if (yes) await act(() => api(`/api/stages/${s.id}`, { method: 'DELETE' }), `Deleted "${s.name}"`);
  };

  const runNow = async (s: Stage) => {
    const yes = await confirm({
      title: `Run "${s.name}" now?`,
      message: (
        <>
          This really executes the stage's {s.scriptIds.length} script(s), even though there is no outage. Servers they
          shut down will go down. Dry run mode does not apply to this button.
        </>
      ),
      confirmLabel: 'Run now',
      danger: true,
    });
    if (yes) await act(() => api(`/api/stages/${s.id}/run`, { method: 'POST' }), `Started "${s.name}": see Recent runs below`);
  };

  const createTypical = async () => {
    setBusy(true);
    try {
      for (const s of TYPICAL_PLAN) await api(`/api/ups/${upsId}/stages`, { body: s });
      toast.ok('Stages created. Edit each one to add its scripts.');
      load();
    } catch (e) {
      toast.error(errorText(e));
      load();
    } finally {
      setBusy(false);
    }
  };

  const toggle = (s: Stage) => act(() => api(`/api/stages/${s.id}`, { method: 'PUT', body: { ...s, enabled: !s.enabled } }));

  const card = (s: Stage, ran: boolean, warning?: string | null) =>
    editing?.id === s.id ? (
      <StageForm initial={s} scripts={scripts} busy={busy} error={formError} onSave={save} onCancel={() => setEditing(null)} />
    ) : (
      <StageCard
        s={s}
        scriptName={scriptName}
        ran={ran}
        warning={warning}
        disabledActions={!!editing}
        onEdit={() => setEditing({ id: s.id, kind: s.kind })}
        onToggle={() => toggle(s)}
        onRun={() => runNow(s)}
        onDelete={() => remove(s)}
      />
    );

  const addRow = (kind: StageKind) =>
    editing?.id === null && editing.kind === kind ? (
      <TimelineRow time="New" variant="form">
        <StageForm initial={{ ...DEFAULT_STAGE[kind] }} scripts={scripts} busy={busy} error={formError} onSave={save} onCancel={() => setEditing(null)} />
      </TimelineRow>
    ) : null;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Power plans</h1>
          <p className="muted small">What runs while the battery drains, and what runs when the power comes back.</p>
        </div>
        <Link to="/scripts" className="btn ghost">
          Manage scripts
        </Link>
      </header>

      <div className="seg ups-tabs" role="tablist">
        {upsList.map((u) => (
          <button key={u.id} role="tab" aria-selected={u.id === upsId} className={u.id === upsId ? 'active' : ''} onClick={() => navigate(`/plans/${u.id}`)}>
            {u.displayName}
          </button>
        ))}
      </div>

      {!ups ? (
        <div className="card muted">UPS not found.</div>
      ) : (
        <>
          <div className="row gap wrap">
            <StateBadge state={ups.state} />
            <span className="muted small">
              Charge {fmtNum(ups.charge, '%')} · runtime {fmtRuntime(ups.runtime)} · load {fmtNum(ups.load, '%')}
            </span>
            {ups.driver === 'simulated' && (
              <Link to={`/ups/${ups.id}`} className="small link">
                Simulated UPS: test this plan with Cut power
              </Link>
            )}
            {status && status.phase !== 'idle' && (
              <button
                className="btn small"
                onClick={async () => {
                  const yes = await confirm({
                    title: 'Reset the power plan?',
                    message:
                      'upsman forgets the current outage: stages that already ran can run again, and pending restore stages are dropped.',
                    confirmLabel: 'Reset',
                  });
                  if (yes) await act(() => api(`/api/ups/${upsId}/plan/reset`, { method: 'POST' }), 'Power plan reset');
                }}
              >
                Reset plan
              </button>
            )}
          </div>

          {error && <div className="alert error">{error}</div>}
          {scripts.length === 0 && (
            <div className="alert warn">
              Stages run scripts, and you have none yet. <Link to="/scripts/new">Create a script</Link> first (templates for
              SSH shutdown, Proxmox and Wake-on-LAN are included).
            </div>
          )}

          {stages.length === 0 && !editing && (
            <section className="card typical-plan">
              <h2>Start from a typical plan?</h2>
              <p className="muted small">
                Creates these stages without scripts. Then use <strong>Edit</strong> on each stage to add the scripts it
                should run, and adjust the thresholds to your battery.
              </p>
              <ol className="small">
                {TYPICAL_PLAN.map((s) => (
                  <li key={s.name}>
                    <strong>{s.name}</strong>: {triggerText({ ...s, id: 0, upsId: 0, position: 0 })}
                  </li>
                ))}
              </ol>
              <div>
                <button className="btn primary" onClick={createTypical} disabled={busy}>
                  Create these stages
                </button>
              </div>
            </section>
          )}

          <div className="plan-columns">
            <PowerOffTimeline
              ups={ups}
              stages={stages.filter((s) => s.kind === 'shutdown')}
              status={status}
              card={card}
              addRow={addRow('shutdown')}
              canAdd={!editing}
              onAdd={() => setEditing({ id: null, kind: 'shutdown' })}
            />
            <PowerBackTimeline
              stages={stages.filter((s) => s.kind === 'restore')}
              status={status}
              card={card}
              addRow={addRow('restore')}
              canAdd={!editing}
              onAdd={() => setEditing({ id: null, kind: 'restore' })}
            />
          </div>

          <section className="card">
            <h2>Recent runs for this UPS</h2>
            <RunList upsId={upsId} upsNames={upsNames} limit={20} />
          </section>
        </>
      )}
    </div>
  );
}

interface TimelineProps {
  stages: Stage[];
  status: PlanStatus | undefined;
  card: (s: Stage, ran: boolean, warning?: string | null) => ReactNode;
  addRow: ReactNode;
  canAdd: boolean;
  onAdd: () => void;
}

function PowerOffTimeline({ ups, stages, status, card, addRow, canAdd, onAdd }: TimelineProps & { ups: UpsLive }) {
  const inOutage = status?.phase === 'outage';
  const elapsed = inOutage && status?.outageStart ? (Date.now() - status.outageStart) / 1000 : 0;
  const rFull = fullRuntimeSec(ups);
  const startCharge = inOutage && ups.charge !== null ? ups.charge : 100;
  const ctx: TimelineContext = {
    rFull,
    startCharge,
    elapsed,
    lowCharge: lowBatteryCharge(ups),
    batteryEmpty: rFull !== null ? (startCharge / 100) * rFull : null,
  };
  const fired = new Set(status?.firedShutdown ?? []);

  // Timeline order: what has run first, then by estimated time, then list position
  const rows = stages
    .map((s) => ({ s, eta: fired.has(s.id) ? -1 : s.enabled ? stageEta(s, ctx) : null }))
    .sort((a, b) => (a.eta ?? Infinity) - (b.eta ?? Infinity) || a.s.position - b.s.position);
  const nextId = rows.find((r) => r.s.enabled && !fired.has(r.s.id))?.s.id;

  const timeFor = (r: { s: Stage; eta: number | null }) => {
    if (fired.has(r.s.id)) return 'Ran';
    if (!r.s.enabled) return 'Off';
    if (r.eta === null) return '?';
    return inOutage ? `in ${approx(r.eta)}` : approx(r.eta);
  };
  const variantFor = (s: Stage) =>
    fired.has(s.id) ? 'step-done' : !s.enabled ? 'step-off' : inOutage && s.id === nextId ? 'step-next' : 'step';
  const warningFor = (r: { s: Stage; eta: number | null }) =>
    !fired.has(r.s.id) && r.s.enabled && r.eta !== null && ctx.batteryEmpty !== null && r.eta >= ctx.batteryEmpty - 60
      ? 'Expected after the battery runs out at the current load, so this stage may never run. Use an earlier trigger.'
      : null;

  const doneRows = rows.filter((r) => fired.has(r.s.id));
  const pendingRows = rows.filter((r) => !fired.has(r.s.id));

  return (
    <section className="plan-section">
      <div className="row between">
        <div>
          <h2>When the power goes off</h2>
          <p className="muted small">
            Stages run in this order as the battery drains. Each runs once per outage. If the power comes back first,
            the rest are skipped.
          </p>
        </div>
        {canAdd && (
          <button className="btn" onClick={onAdd}>
            Add stage
          </button>
        )}
      </div>

      <ol className="timeline">
        <TimelineRow time={inOutage ? `${fmtDuration(elapsed * 1000)} ago` : 'Start'} variant="event">
          <strong>Power goes off</strong>
          <div className="muted small">
            The UPS switches to battery.
            {rFull !== null &&
              !inOutage &&
              ` A full battery lasts about ${fmtRuntime(rFull)} at the current load (${fmtNum(ups.load, '%')}).`}
          </div>
        </TimelineRow>

        {doneRows.map((r) => (
          <TimelineRow key={r.s.id} time={timeFor(r)} variant={variantFor(r.s)}>
            {card(r.s, true)}
          </TimelineRow>
        ))}

        {inOutage && (
          <TimelineRow time="Now" variant="now">
            <strong>On battery for {fmtDuration(elapsed * 1000)}</strong>
            <div className="muted small">
              {fmtNum(ups.charge, '%')} charge, about {fmtRuntime(ups.runtime)} left.
              {status?.running ? ` Running now: ${status.running}.` : ''}
            </div>
          </TimelineRow>
        )}

        {pendingRows.map((r) => (
          <TimelineRow key={r.s.id} time={timeFor(r)} variant={variantFor(r.s)}>
            {card(r.s, false, warningFor(r))}
          </TimelineRow>
        ))}

        {addRow}

        {stages.length === 0 && !addRow && (
          <TimelineRow time="" variant="step-off">
            <div className="muted small">No stages yet: nothing is shut down. Use Add stage.</div>
          </TimelineRow>
        )}

        <TimelineRow time={ctx.batteryEmpty !== null ? (inOutage ? `in ${approx(ctx.batteryEmpty)}` : approx(ctx.batteryEmpty)) : '?'} variant="end">
          <strong>Battery empty</strong>
          <div className="muted small">Anything still running loses power.</div>
        </TimelineRow>
      </ol>
      <p className="muted small">
        Times are estimates from the UPS's current load and runtime{inOutage ? '' : ', starting from a full battery'}.
        Batteries drain faster near the end, so leave a margin.
      </p>
    </section>
  );
}

function PowerBackTimeline({ stages, status, card, addRow, canAdd, onAdd }: TimelineProps) {
  const restoring = status?.phase === 'restoring';
  const backFor = restoring && status?.powerBackAt ? (Date.now() - status.powerBackAt) / 1000 : 0;
  const fired = new Set(status?.firedRestore ?? []);
  const rows = [...stages].sort(
    (a, b) => a.delaySec - b.delaySec || (a.chargeAbove ?? 0) - (b.chargeAbove ?? 0) || a.position - b.position,
  );

  const timeFor = (s: Stage) => {
    if (fired.has(s.id)) return 'Ran';
    if (!s.enabled) return 'Off';
    if (restoring) {
      const left = s.delaySec - backFor;
      return left > 0 ? `in ${approx(left)}` : s.chargeAbove !== null ? 'Waiting for charge' : 'Due';
    }
    return s.delaySec ? `after ${fmtDuration(s.delaySec * 1000)}` : 'Right away';
  };

  return (
    <section className="plan-section">
      <div className="row between">
        <div>
          <h2>When the power comes back</h2>
          <p className="muted small">
            Bring machines back once the power is stable. Shutdown stages that have not run yet are cancelled.
          </p>
        </div>
        {canAdd && (
          <button className="btn" onClick={onAdd}>
            Add stage
          </button>
        )}
      </div>

      <ol className="timeline">
        <TimelineRow time={restoring ? `${fmtDuration(backFor * 1000)} ago` : 'Start'} variant="event">
          <strong>Power comes back</strong>
          <div className="muted small">The UPS is on mains power again and starts recharging.</div>
        </TimelineRow>

        {rows.map((s) => (
          <TimelineRow
            key={s.id}
            time={timeFor(s)}
            variant={fired.has(s.id) ? 'step-done' : !s.enabled ? 'step-off' : 'step'}
          >
            {card(s, fired.has(s.id))}
          </TimelineRow>
        ))}

        {addRow}

        {stages.length === 0 && !addRow && (
          <TimelineRow time="" variant="step-off">
            <div className="muted small">No stages yet: nothing is started again automatically. Use Add stage.</div>
          </TimelineRow>
        )}
      </ol>
    </section>
  );
}
