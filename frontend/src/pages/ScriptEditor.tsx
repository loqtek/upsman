import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, errorText } from '../api';
import { useConfirm, useToast } from '../components/Feedback';
import RunList, { RunOutput } from '../components/Runs';
import { useUpsList } from '../live';
import { fieldErrors, TEMPLATES, type ScriptTemplate } from '../templates';
import type { Script, ScriptInput } from '../types';

const USE_LABEL = { shutdown: 'Power loss', restore: 'Power back', any: 'Any' };

function TemplatePicker({ onPick }: { onPick: (t: ScriptTemplate) => void }) {
  return (
    <div className="template-grid">
      {TEMPLATES.map((t) => (
        <button key={t.id} type="button" className="card template" onClick={() => onPick(t)}>
          <span className={`tag use-${t.use}`}>{USE_LABEL[t.use]}</span>
          <strong>{t.name}</strong>
          <span className="muted small">{t.description}</span>
        </button>
      ))}
    </div>
  );
}

export default function ScriptEditor() {
  const params = useParams();
  const [search, setSearch] = useSearchParams();
  const editId = params.id ? Number(params.id) : null;
  const navigate = useNavigate();
  const upsList = useUpsList();
  const upsNames = useMemo(() => new Map(upsList.map((u) => [u.id, u.displayName])), [upsList]);

  const [template, setTemplate] = useState<ScriptTemplate | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [edited, setEdited] = useState(false); // content changed by hand: stop regenerating
  const [form, setForm] = useState<ScriptInput>({ name: '', description: '', content: '', timeoutSec: 120 });
  const [script, setScript] = useState<Script | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const [testUps, setTestUps] = useState<number | ''>('');
  const [testRun, setTestRun] = useState<number | null>(null);

  // Load an existing script
  useEffect(() => {
    if (!editId) return;
    api<Script>(`/api/scripts/${editId}`)
      .then((s) => {
        setScript(s);
        setForm({ name: s.name, description: s.description, content: s.content, timeoutSec: s.timeoutSec });
        setEdited(true);
      })
      .catch((e) => setError(errorText(e)));
  }, [editId]);

  // ?template=<id> preselects a template
  useEffect(() => {
    const id = search.get('template');
    if (!editId && id && !template) {
      const t = TEMPLATES.find((x) => x.id === id);
      if (t) pick(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, editId]);

  const errors = template ? fieldErrors(template, values) : {};
  const fieldsValid = Object.keys(errors).length === 0;

  function pick(t: ScriptTemplate) {
    const v = Object.fromEntries(t.fields.map((f) => [f.key, f.default]));
    setTemplate(t);
    setValues(v);
    setEdited(false);
    setForm({
      name: t.id === 'custom' ? '' : t.name,
      description: t.id === 'custom' ? '' : t.description,
      content: t.render(v),
      timeoutSec: t.timeoutSec(v),
    });
    setSearch({ template: t.id }, { replace: true });
  }

  const setField = (k: string, v: string) => {
    const next = { ...values, [k]: v };
    setValues(next);
    if (template && !edited) {
      setForm((f) => ({
        ...f,
        content: template.render(next),
        timeoutSec: template.timeoutSec(next),
        // Keep a name that still reflects the template, e.g. "Shut down a Linux server (nas)"
        name: !f.name || f.name.startsWith(template.name) ? `${template.name}${next.host ? ` (${next.host})` : ''}` : f.name,
      }));
    }
  };

  const regenerate = async () => {
    if (!template) return;
    if (
      edited &&
      !(await confirm({
        title: 'Replace your edits?',
        message: 'The script is generated again from the settings above; changes you typed into it are lost.',
        confirmLabel: 'Replace',
      }))
    )
      return;
    setEdited(false);
    setForm((f) => ({ ...f, content: template.render(values), timeoutSec: template.timeoutSec(values) }));
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (template && !edited && !fieldsValid) {
      setError('Fix the highlighted template fields first.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const body = { ...form, timeoutSec: Number(form.timeoutSec) };
      if (editId) {
        const s = await api<Script>(`/api/scripts/${editId}`, { method: 'PUT', body });
        setScript(s);
        toast.ok('Script saved');
      } else {
        const s = await api<Script>('/api/scripts', { body });
        toast.ok(`Created "${s.name}". Add it to a stage under Power plans.`);
        navigate(`/scripts/${s.id}`, { replace: true });
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!script) return;
    const yes = await confirm({
      title: `Delete "${script.name}"?`,
      message: 'Its run history is kept.',
      confirmLabel: 'Delete script',
      danger: true,
    });
    if (!yes) return;
    try {
      await api(`/api/scripts/${script.id}`, { method: 'DELETE' });
      toast.ok(`Deleted "${script.name}"`);
      navigate('/scripts');
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const runTest = async () => {
    if (!script) return;
    const yes = await confirm({
      title: `Run "${script.name}" now?`,
      message: (
        <>
          This really executes the saved script. If it shuts down or restarts servers, they will go down.
          {form.content !== script.content && (
            <p>
              <strong>You have unsaved changes:</strong> the saved version runs.
            </p>
          )}
        </>
      ),
      confirmLabel: 'Run now',
      danger: true,
    });
    if (!yes) return;
    setError('');
    try {
      const r = await api<{ runId: number }>(`/api/scripts/${script.id}/run`, { body: { upsId: testUps || null } });
      setTestRun(r.runId);
    } catch (e) {
      setError(errorText(e));
    }
  };

  // New script, no template chosen yet
  if (!editId && !template) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <h1>New script</h1>
            <p className="muted small">Pick a starting point. You can edit the generated script before saving.</p>
          </div>
          <Link to="/scripts" className="btn ghost">
            Cancel
          </Link>
        </header>
        <TemplatePicker onPick={pick} />
      </div>
    );
  }

  if (editId && !script) return <div className="page muted">{error || 'Loading…'}</div>;

  return (
    <div className="page narrow-wide">
      <header className="page-head">
        <div>
          <h1>{editId ? form.name || 'Script' : 'New script'}</h1>
          {template && !editId && <p className="muted small">From template: {template.name}</p>}
        </div>
        <div className="row gap">
          {!editId && (
            <button
              className="btn ghost"
              onClick={() => {
                setTemplate(null);
                setSearch({}, { replace: true });
              }}
            >
              Choose another template
            </button>
          )}
          {editId && (
            <button className="btn danger" onClick={remove}>
              Delete
            </button>
          )}
        </div>
      </header>

      {script && script.usedIn.length > 0 && (
        <div className="muted small">
          Used in: {script.usedIn.map((u) => `${upsNames.get(u.upsId) ?? 'UPS'} → ${u.kind} stage "${u.name}"`).join(', ')}
        </div>
      )}

      <form className="form-grid" onSubmit={save}>
        {template && !editId && template.fields.length > 0 && (
          <section className="card">
            <h2>Settings</h2>
            <div className="field-grid">
              {template.fields.map((f) => (
                <label key={f.key}>
                  {f.label}
                  <input
                    className="mono"
                    value={values[f.key] ?? ''}
                    placeholder={f.placeholder}
                    onChange={(e) => setField(f.key, e.target.value)}
                    aria-invalid={!!errors[f.key]}
                  />
                  {errors[f.key] && values[f.key] !== '' ? (
                    <span className="field-error">{errors[f.key]}</span>
                  ) : (
                    f.help && <span className="hint">{f.help}</span>
                  )}
                </label>
              ))}
            </div>
          </section>
        )}

        <section className="card form-grid">
          <div className="form-row">
            <label>
              Name
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={80} required />
            </label>
            <label>
              Timeout (seconds)
              <input
                type="number"
                min={5}
                max={3600}
                value={form.timeoutSec}
                onChange={(e) => setForm({ ...form, timeoutSec: Number(e.target.value) })}
              />
              <span className="hint">The script is killed if it runs longer.</span>
            </label>
          </div>
          <label>
            Description
            <input
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              maxLength={500}
              placeholder="Optional"
            />
          </label>
          <label>
            <span className="row between">
              <span>Script (bash)</span>
              {template && !editId && edited && (
                <button type="button" className="btn ghost small" onClick={regenerate}>
                  Regenerate from settings
                </button>
              )}
            </span>
            <textarea
              className="mono code"
              rows={22}
              spellCheck={false}
              value={form.content}
              onChange={(e) => {
                setEdited(true);
                setForm({ ...form, content: e.target.value });
              }}
            />
          </label>
          {error && <div className="alert error">{error}</div>}
          <div className="row gap">
            <button className="btn primary" disabled={busy}>
              {busy ? 'Saving…' : editId ? 'Save' : 'Create script'}
            </button>
            <Link to="/scripts" className="btn ghost">
              Back to scripts
            </Link>
          </div>
        </section>
      </form>

      {script && (
        <section className="card">
          <h2>Test run</h2>
          <p className="muted small">
            Runs the saved script right now. Pick a UPS to fill the <code>UPSMAN_UPS_*</code> variables.
          </p>
          <div className="row gap wrap">
            <select value={testUps} onChange={(e) => setTestUps(e.target.value ? Number(e.target.value) : '')} aria-label="UPS">
              <option value="">No UPS</option>
              {upsList.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName}
                </option>
              ))}
            </select>
            <button className="btn danger" onClick={runTest}>
              Run now
            </button>
          </div>
          {testRun && <RunOutput runId={testRun} />}
          <h3>History</h3>
          <RunList scriptId={script.id} upsNames={upsNames} limit={15} empty="This script has not run yet." />
        </section>
      )}
    </div>
  );
}
