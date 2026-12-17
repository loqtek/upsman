import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, errorText } from '../api';
import { useConfirm, useToast } from '../components/Feedback';
import RunList from '../components/Runs';
import StageForm, { DEFAULT_STAGE } from '../components/StageForm';
import { StateBadge } from '../components/StateBadge';
import { fmtDuration, fmtRuntime } from '../format';
import { useLive, useUpsList } from '../live';
import type { PlanStatus, Script, Stage, StageInput, StageKind } from '../types';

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
    return parts.join(' or ');
  }
  const parts = [s.delaySec ? `power back for ${fmtDuration(s.delaySec * 1000)}` : 'as soon as power is back'];
  if (s.chargeAbove !== null) parts.push(`charge ≥ ${s.chargeAbove}%`);
  return parts.join(' and ') + (s.onlyIfShutdown ? ' (only after a shutdown stage ran)' : '');
}

function PlanBanner({ status, stages, onReset }: { status: PlanStatus | undefined; stages: Stage[]; onReset: () => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, []);
  if (!status || status.phase === 'idle') {
    return (
      <div className="plan-banner idle">
        <strong>Standing by.</strong> <span className="muted">Stages run automatically when this UPS goes on battery.</span>
      </div>
    );
  }
  const shutdownCount = stages.filter((s) => s.kind === 'shutdown' && s.enabled).length;
  return (
    <div className={`plan-banner ${status.phase}`}>
      <div>
        {status.phase === 'outage' ? (
          <>
            <strong>Outage in progress</strong> for {fmtDuration(Date.now() - (status.outageStart ?? Date.now()))}.{' '}
            {status.firedShutdown.length} of {shutdownCount} shutdown stage(s) ran.
          </>
        ) : (
          <>
            <strong>Power is back</strong> for {fmtDuration(Date.now() - (status.powerBackAt ?? Date.now()))}. Waiting for
            restore stages ({status.firedRestore.length} ran).
          </>
        )}
        {status.running && <div className="small">Running now: {status.running}</div>}
      </div>
      <button className="btn small" onClick={onReset} title="Forget this outage, e.g. if a restore condition will never be met">
        Reset
      </button>
    </div>
  );
}

export default function Plans() {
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

  const section = (kind: StageKind) => {
    const list = stages.filter((s) => s.kind === kind);
    const fired = kind === 'shutdown' ? status?.firedShutdown : status?.firedRestore;
    return (
      <section className="plan-section">
        <div className="row between">
          <div>
            <h2>{kind === 'shutdown' ? 'When power is lost' : 'When power comes back'}</h2>
            <p className="muted small">
              {kind === 'shutdown'
                ? 'Each stage runs once per outage, as soon as its trigger is met. If power returns first, later stages are skipped.'
                : 'Bring machines back after the outage. Remaining shutdown stages are cancelled when power returns.'}
            </p>
          </div>
          {!editing && (
            <button className="btn" onClick={() => setEditing({ id: null, kind })}>
              Add {kind} stage
            </button>
          )}
        </div>

        {editing && editing.kind === kind && editing.id === null && (
          <StageForm
            initial={{ ...DEFAULT_STAGE[kind] }}
            scripts={scripts}
            busy={busy}
            error={formError}
            onSave={save}
            onCancel={() => setEditing(null)}
          />
        )}

        {list.length === 0 && !(editing?.kind === kind && editing.id === null) && (
          <div className="muted small stage-empty">No {kind} stages.</div>
        )}

        <ol className="stage-list">
          {list.map((s, i) =>
            editing?.id === s.id ? (
              <li key={s.id}>
                <StageForm initial={s} scripts={scripts} busy={busy} error={formError} onSave={save} onCancel={() => setEditing(null)} />
              </li>
            ) : (
              <li key={s.id} className={`card stage ${s.enabled ? '' : 'disabled'} ${fired?.includes(s.id) ? 'fired' : ''}`}>
                <div className="stage-num">{i + 1}</div>
                <div className="stage-body">
                  <div className="row gap wrap">
                    <strong>{s.name}</strong>
                    {!s.enabled && <span className="tag">Disabled</span>}
                    {fired?.includes(s.id) && <span className="tag tag-fired">Ran this outage</span>}
                    {s.parallel && s.scriptIds.length > 1 && <span className="tag">Parallel</span>}
                  </div>
                  <div className="muted small">{triggerText(s)}</div>
                  <div className="chips">
                    {s.scriptIds.length === 0 && <span className="text-warn small">No scripts: this stage does nothing</span>}
                    {s.scriptIds.map((id) => (
                      <Link key={id} to={`/scripts/${id}`} className="chip">
                        {scriptName.get(id) ?? `Script ${id}`}
                      </Link>
                    ))}
                  </div>
                </div>
                {!editing && (
                  <div className="stage-actions">
                    <button className="btn ghost small" onClick={() => act(() => api(`/api/stages/${s.id}/move`, { body: { direction: 'up' } }))} disabled={i === 0} aria-label="Move up">
                      ↑
                    </button>
                    <button
                      className="btn ghost small"
                      onClick={() => act(() => api(`/api/stages/${s.id}/move`, { body: { direction: 'down' } }))}
                      disabled={i === list.length - 1}
                      aria-label="Move down"
                    >
                      ↓
                    </button>
                    <button className="btn ghost small" onClick={() => toggle(s)}>
                      {s.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button className="btn ghost small" onClick={() => runNow(s)} disabled={!s.scriptIds.length}>
                      Run now
                    </button>
                    <button className="btn small" onClick={() => setEditing({ id: s.id, kind })}>
                      Edit
                    </button>
                    <button className="btn ghost small danger" onClick={() => remove(s)}>
                      Delete
                    </button>
                  </div>
                )}
              </li>
            ),
          )}
        </ol>
      </section>
    );
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Power plans</h1>
          <p className="muted small">What to shut down as the battery drains, and what to bring back afterwards.</p>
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
              Charge {ups.charge ?? '—'}% · runtime {fmtRuntime(ups.runtime)}
            </span>
            {ups.driver === 'simulated' && (
              <Link to={`/ups/${ups.id}`} className="small link">
                Simulated UPS: test this plan with “Cut power”
              </Link>
            )}
          </div>

          <PlanBanner
            status={status}
            stages={stages}
            onReset={async () => {
              const yes = await confirm({
                title: 'Reset the power plan?',
                message:
                  'upsman forgets the current outage: stages that already ran can run again, and pending restore stages are dropped.',
                confirmLabel: 'Reset',
              });
              if (yes) await act(() => api(`/api/ups/${upsId}/plan/reset`, { method: 'POST' }), 'Power plan reset');
            }}
          />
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

          {section('shutdown')}
          {section('restore')}

          <section className="card">
            <h2>Recent runs for this UPS</h2>
            <RunList upsId={upsId} upsNames={upsNames} limit={20} />
          </section>
        </>
      )}
    </div>
  );
}
