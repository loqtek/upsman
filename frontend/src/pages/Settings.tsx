import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText } from '../api';
import { useToast } from '../components/Feedback';
import type { Settings, SystemInfo, User } from '../types';
import ChangePassword from './ChangePassword';

export default function SettingsPage({ user, onUserChange }: { user: User; onUserChange: (u: User) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    api<Settings>('/api/settings').then(setSettings).catch((e) => setMsg({ kind: 'error', text: errorText(e) }));
    api<SystemInfo>('/api/system').then(setSystem).catch(() => undefined);
  }, []);

  const set = (k: Exclude<keyof Settings, 'dryRun'>, v: string) =>
    setSettings((s) => (s ? { ...s, [k]: Number(v) } : s));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setBusy(true);
    setMsg(null);
    try {
      setSettings(await api<Settings>('/api/settings', { method: 'PUT', body: settings }));
      toast.ok('Settings saved');
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>Settings</h1>
      </header>

      <section className="card">
        <h2>Monitoring, retention and automation</h2>
        {settings ? (
          <form className="form-grid" onSubmit={save}>
            <label>
              Keep history and logs for (days)
              <input
                type="number"
                min={1}
                max={3650}
                value={settings.logRetentionDays}
                onChange={(e) => set('logRetentionDays', e.target.value)}
              />
              <span className="hint">Older samples and log entries are deleted every hour. Default 30.</span>
            </label>
            <div className="form-row">
              <label>
                Poll every (seconds)
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={settings.pollIntervalSec}
                  onChange={(e) => set('pollIntervalSec', e.target.value)}
                />
                <span className="hint">How often each UPS is read. Default 5.</span>
              </label>
              <label>
                Save a history sample every (seconds)
                <input
                  type="number"
                  min={5}
                  max={3600}
                  value={settings.recordIntervalSec}
                  onChange={(e) => set('recordIntervalSec', e.target.value)}
                />
                <span className="hint">State changes are always saved. Default 30.</span>
              </label>
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.dryRun}
                onChange={(e) => setSettings({ ...settings, dryRun: e.target.checked })}
              />
              Dry run mode: log which power plan stages would run, without executing scripts
            </label>
            <span className="hint">
              Use this to rehearse a plan against real servers. "Run now" and test runs still execute.
            </span>
            {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
            <div>
              <button className="btn primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save settings'}
              </button>
            </div>
          </form>
        ) : (
          <div className="muted">{msg?.text ?? 'Loading…'}</div>
        )}
      </section>

      <section className="card">
        <h2>Account</h2>
        <ChangePassword user={user} onDone={onUserChange} />
      </section>

      {system && (
        <section className="card">
          <h2>System</h2>
          <dl className="kv">
            <dt>Version</dt>
            <dd>{system.version}</dd>
            <dt>NUT (USB UPS support)</dt>
            <dd>{system.nutAvailable ? `Installed (internal server on 127.0.0.1:${system.nutPort})` : 'Not installed in this environment'}</dd>
          </dl>
        </section>
      )}
    </div>
  );
}
