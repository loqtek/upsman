import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { Script, StageInput, StageKind } from '../types';

export const DEFAULT_STAGE: Record<StageKind, StageInput> = {
  shutdown: {
    kind: 'shutdown',
    name: '',
    enabled: true,
    parallel: false,
    chargeBelow: 50,
    runtimeBelowSec: null,
    onBatterySec: null,
    onLowBattery: false,
    chargeAbove: null,
    delaySec: 0,
    onlyIfShutdown: true,
    scriptIds: [],
  },
  restore: {
    kind: 'restore',
    name: '',
    enabled: true,
    parallel: false,
    chargeBelow: null,
    runtimeBelowSec: null,
    onBatterySec: null,
    onLowBattery: false,
    chargeAbove: null,
    delaySec: 120,
    onlyIfShutdown: true,
    scriptIds: [],
  },
};

const toMin = (sec: number | null) => (sec === null ? '' : String(Math.round((sec / 60) * 10) / 10));
const toSec = (min: string) => Math.max(0, Math.round(Number(min) * 60));

interface Props {
  initial: StageInput;
  scripts: Script[];
  busy: boolean;
  error: string;
  onSave: (v: StageInput) => void;
  onCancel: () => void;
}

/** Edit one stage: its trigger conditions and its ordered list of scripts. */
export default function StageForm({ initial, scripts, busy, error, onSave, onCancel }: Props) {
  const [v, setV] = useState<StageInput>(initial);
  // Remember values of unticked triggers so re-ticking restores them
  const [charge, setCharge] = useState(String(initial.chargeBelow ?? 50));
  const [runtime, setRuntime] = useState(toMin(initial.runtimeBelowSec) || '5');
  const [onBatt, setOnBatt] = useState(toMin(initial.onBatterySec) || '10');
  const [chargeAbove, setChargeAbove] = useState(String(initial.chargeAbove ?? 50));
  const [addId, setAddId] = useState<number | ''>('');

  const shutdown = v.kind === 'shutdown';
  const set = (patch: Partial<StageInput>) => setV((s) => ({ ...s, ...patch }));
  const byId = new Map(scripts.map((s) => [s.id, s]));
  const available = scripts.filter((s) => !v.scriptIds.includes(s.id));
  const noTrigger =
    shutdown && v.chargeBelow === null && v.runtimeBelowSec === null && v.onBatterySec === null && !v.onLowBattery;

  const move = (i: number, d: -1 | 1) => {
    const ids = [...v.scriptIds];
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    set({ scriptIds: ids });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave(v);
  };

  return (
    <form className="card stage-form form-grid" onSubmit={submit}>
      <label>
        Stage name
        <input
          value={v.name}
          onChange={(e) => set({ name: e.target.value })}
          placeholder={shutdown ? 'e.g. Stop non-critical VMs' : 'e.g. Wake servers and start VMs'}
          maxLength={80}
          required
          autoFocus
        />
      </label>

      <fieldset>
        <legend>{shutdown ? 'Run when any of these is true while on battery' : 'Run when power is back and'}</legend>
        {shutdown ? (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={v.chargeBelow !== null}
                onChange={(e) => set({ chargeBelow: e.target.checked ? Number(charge) : null })}
              />
              Battery charge is at or below
              <input
                type="number"
                className="inline-num"
                min={1}
                max={100}
                value={charge}
                onChange={(e) => {
                  setCharge(e.target.value);
                  if (v.chargeBelow !== null) set({ chargeBelow: Number(e.target.value) });
                }}
              />
              %
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={v.runtimeBelowSec !== null}
                onChange={(e) => set({ runtimeBelowSec: e.target.checked ? toSec(runtime) : null })}
              />
              Estimated runtime is at or below
              <input
                type="number"
                className="inline-num"
                min={0}
                step={0.5}
                value={runtime}
                onChange={(e) => {
                  setRuntime(e.target.value);
                  if (v.runtimeBelowSec !== null) set({ runtimeBelowSec: toSec(e.target.value) });
                }}
              />
              minutes
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={v.onBatterySec !== null}
                onChange={(e) => set({ onBatterySec: e.target.checked ? toSec(onBatt) : null })}
              />
              Running on battery for
              <input
                type="number"
                className="inline-num"
                min={0}
                step={0.5}
                value={onBatt}
                onChange={(e) => {
                  setOnBatt(e.target.value);
                  if (v.onBatterySec !== null) set({ onBatterySec: toSec(e.target.value) });
                }}
              />
              minutes
            </label>
            <label className="check">
              <input type="checkbox" checked={v.onLowBattery} onChange={(e) => set({ onLowBattery: e.target.checked })} />
              The UPS signals low battery
            </label>
            {noTrigger && <span className="field-error">Choose at least one trigger.</span>}
          </>
        ) : (
          <>
            <label className="check">
              Power has been back for
              <input
                type="number"
                className="inline-num"
                min={0}
                step={0.5}
                value={toMin(v.delaySec)}
                onChange={(e) => set({ delaySec: toSec(e.target.value) })}
              />
              minutes
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={v.chargeAbove !== null}
                onChange={(e) => set({ chargeAbove: e.target.checked ? Number(chargeAbove) : null })}
              />
              and the battery has recharged to at least
              <input
                type="number"
                className="inline-num"
                min={0}
                max={100}
                value={chargeAbove}
                onChange={(e) => {
                  setChargeAbove(e.target.value);
                  if (v.chargeAbove !== null) set({ chargeAbove: Number(e.target.value) });
                }}
              />
              %
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={v.onlyIfShutdown}
                onChange={(e) => set({ onlyIfShutdown: e.target.checked })}
              />
              Only if a shutdown stage ran during the outage
            </label>
            <span className="hint">
              Without this, a short power blip that never reached a shutdown stage would also run these scripts.
            </span>
          </>
        )}
      </fieldset>

      <fieldset>
        <legend>Scripts</legend>
        {v.scriptIds.length === 0 && <div className="muted small">No scripts added yet.</div>}
        <ol className="stage-scripts">
          {v.scriptIds.map((id, i) => (
            <li key={id}>
              <span className="truncate">{byId.get(id)?.name ?? `Script ${id}`}</span>
              <span className="row gap">
                <button type="button" className="btn ghost small" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">
                  ↑
                </button>
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => move(i, 1)}
                  disabled={i === v.scriptIds.length - 1}
                  aria-label="Move down"
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => set({ scriptIds: v.scriptIds.filter((x) => x !== id) })}
                >
                  Remove
                </button>
              </span>
            </li>
          ))}
        </ol>
        <div className="row gap wrap">
          <select value={addId} onChange={(e) => setAddId(e.target.value ? Number(e.target.value) : '')} aria-label="Script to add">
            <option value="">{available.length ? 'Choose a script…' : 'No more scripts'}</option>
            {available.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            disabled={!addId}
            onClick={() => {
              if (addId) set({ scriptIds: [...v.scriptIds, addId] });
              setAddId('');
            }}
          >
            Add
          </button>
          <Link to="/scripts/new" className="btn ghost small">
            Create a script
          </Link>
        </div>
        <label className="check">
          <input type="checkbox" checked={v.parallel} onChange={(e) => set({ parallel: e.target.checked })} />
          Run these scripts at the same time (otherwise one after another, in this order)
        </label>
      </fieldset>

      <label className="check">
        <input type="checkbox" checked={v.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        Stage enabled
      </label>

      {error && <div className="alert error">{error}</div>}
      <div className="row gap">
        <button className="btn primary" disabled={busy || noTrigger}>
          {busy ? 'Saving…' : 'Save stage'}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
