import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { fmtDuration, fmtTime } from '../format';
import { useLive } from '../live';
import type { Run, RunStatus } from '../types';

const STATUS_LABEL: Record<RunStatus, string> = {
  running: 'Running',
  ok: 'OK',
  failed: 'Failed',
  timeout: 'Timed out',
  skipped: 'Dry run',
};

export function RunBadge({ status }: { status: RunStatus }) {
  return <span className={`badge run-${status}`}>{STATUS_LABEL[status]}</span>;
}

/** Live output of one run: fetched once finished, polled while running. */
export function RunOutput({ runId }: { runId: number }) {
  const { runs } = useLive();
  const [run, setRun] = useState<Run | null>(null);
  const liveStatus = runs.get(runId)?.status;

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const load = () =>
      api<Run>(`/api/runs/${runId}`)
        .then((r) => {
          if (!alive) return;
          setRun(r);
          if (r.status === 'running') timer = window.setTimeout(load, 1000);
        })
        .catch(() => undefined);
    load();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [runId, liveStatus]);

  if (!run) return <div className="muted small">Loading output…</div>;
  return (
    <div className="run-output">
      <div className="row gap small muted">
        <RunBadge status={run.status} />
        {run.exitCode !== null && <span>exit code {run.exitCode}</span>}
        {run.finishedAt && <span>took {fmtDuration(run.finishedAt - run.startedAt)}</span>}
      </div>
      <pre className="mono">{run.output || (run.status === 'running' ? 'Waiting for output…' : '(no output)')}</pre>
    </div>
  );
}

interface Props {
  /** Only runs of this script / UPS */
  scriptId?: number;
  upsId?: number;
  limit?: number;
  upsNames?: Map<number, string>;
  empty?: string;
}

/** Run history; newly started runs appear live via the WebSocket. */
export default function RunList({ scriptId, upsId, limit = 25, upsNames, empty = 'No runs yet.' }: Props) {
  const { runs: liveRuns } = useLive();
  const [base, setBase] = useState<Run[]>([]);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    const p = new URLSearchParams({ limit: String(limit) });
    if (scriptId) p.set('scriptId', String(scriptId));
    if (upsId) p.set('upsId', String(upsId));
    api<Run[]>(`/api/runs?${p}`)
      .then(setBase)
      .catch(() => setBase([]));
  }, [scriptId, upsId, limit]);

  const runs = useMemo(() => {
    const m = new Map(base.map((r) => [r.id, r]));
    for (const r of liveRuns.values()) {
      if (scriptId && r.scriptId !== scriptId) continue;
      if (upsId && r.upsId !== upsId) continue;
      m.set(r.id, r);
    }
    return [...m.values()].sort((a, b) => b.id - a.id).slice(0, limit);
  }, [base, liveRuns, scriptId, upsId, limit]);

  if (!runs.length) return <div className="muted small">{empty}</div>;
  return (
    <div className="run-list">
      {runs.map((r) => (
        <div key={r.id} className="run-item">
          <button className="run-row" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
            <span className="log-ts">{fmtTime(r.startedAt, true)}</span>
            <RunBadge status={r.status} />
            <span className="truncate">
              <strong>{r.scriptName}</strong>
              <span className="muted">
                {' · '}
                {r.trigger === 'stage' ? `stage "${r.stageName}"` : r.trigger === 'manual' ? `run now: "${r.stageName}"` : 'test run'}
                {r.upsId && upsNames?.get(r.upsId) ? ` · ${upsNames.get(r.upsId)}` : ''}
              </span>
            </span>
            <span className="muted small">{r.finishedAt ? fmtDuration(r.finishedAt - r.startedAt) : '…'}</span>
          </button>
          {open === r.id && <RunOutput runId={r.id} />}
        </div>
      ))}
    </div>
  );
}
