import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api';
import { useConfirm, useToast } from '../components/Feedback';
import RunList, { RunBadge } from '../components/Runs';
import { fmtAgo } from '../format';
import { useUpsList } from '../live';
import type { Script, StageKind } from '../types';

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Plain-HTTP pages may not allow the clipboard API: fall back to a hidden textarea
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    window.setTimeout(() => setDone(false), 1500);
  };
  return (
    <button type="button" className="btn small" onClick={copy}>
      {done ? 'Copied' : label}
    </button>
  );
}

function SshKeyCard() {
  const [key, setKey] = useState<string | null | undefined>(undefined);
  const [host, setHost] = useState('');
  const [user, setUser] = useState('root');
  const [port, setPort] = useState(22);
  const [test, setTest] = useState<{ ok: boolean; output: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirm = useConfirm();
  const toast = useToast();

  useEffect(() => {
    api<{ publicKey: string | null }>('/api/ssh')
      .then((r) => setKey(r.publicKey))
      .catch((e) => setError(errorText(e)));
  }, []);

  const regenerate = async () => {
    const yes = await confirm({
      title: 'Create a new SSH key?',
      message:
        'Every server that trusts the current key will refuse upsman until you add the new key. Shutdown scripts fail until then.',
      confirmLabel: 'Create new key',
      danger: true,
    });
    if (!yes) return;
    try {
      setKey((await api<{ publicKey: string | null }>('/api/ssh/regenerate', { method: 'POST' })).publicKey);
      toast.ok('New SSH key created. Add it to your servers.');
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const runTest = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setTest(null);
    setError('');
    try {
      setTest(await api('/api/ssh/test', { body: { host: host.trim(), user: user.trim(), port } }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const oneLiner = key ? `mkdir -p ~/.ssh && echo '${key}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys` : '';

  return (
    <section className="card">
      <div className="row between">
        <h2>SSH key</h2>
        {key && (
          <button className="btn ghost small" onClick={regenerate}>
            Regenerate
          </button>
        )}
      </div>
      <p className="muted small">
        Scripts log in to your servers with this key. Add it to <code>~/.ssh/authorized_keys</code> of the user the
        script connects as, on every server it needs to reach.
      </p>
      {key === undefined && !error && <div className="muted small">Loading…</div>}
      {key === null && <div className="alert warn">No SSH key: ssh-keygen is not available where upsman runs.</div>}
      {key && (
        <>
          <div className="key-box">
            <code className="mono">{key}</code>
            <CopyButton text={key} />
          </div>
          <div className="row gap wrap small">
            <span className="muted">Or run this on the server:</span>
            <CopyButton text={oneLiner} label="Copy install command" />
          </div>
          <form className="test-ssh" onSubmit={runTest}>
            <input placeholder="Host or IP" value={host} onChange={(e) => setHost(e.target.value)} aria-label="Host" />
            <input placeholder="User" value={user} onChange={(e) => setUser(e.target.value)} aria-label="User" />
            <input
              type="number"
              min={1}
              max={65535}
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
              aria-label="Port"
            />
            <button className="btn" disabled={busy || !host.trim() || !user.trim()}>
              {busy ? 'Testing…' : 'Test connection'}
            </button>
          </form>
          {test && (
            <div className={`alert ${test.ok ? 'ok' : 'error'}`}>
              <pre className="mono plain">{test.output || (test.ok ? 'Connected' : 'Failed')}</pre>
            </div>
          )}
        </>
      )}
      {error && <div className="alert error">{error}</div>}
    </section>
  );
}

/** Scripts grouped by when they run; a script used in both kinds of stage appears in both groups. */
const GROUPS: { key: string; title: string; hint: string; kind: StageKind | null; match: (s: Script) => boolean }[] = [
  {
    key: 'off',
    title: 'When the power goes off',
    hint: 'Run by shutdown stages while the UPS is on battery.',
    kind: 'shutdown',
    match: (s) => s.usedIn.some((u) => u.kind === 'shutdown'),
  },
  {
    key: 'on',
    title: 'When the power comes back',
    hint: 'Run by restore stages after mains power returns.',
    kind: 'restore',
    match: (s) => s.usedIn.some((u) => u.kind === 'restore'),
  },
  {
    key: 'unused',
    title: 'Not used in a power plan yet',
    hint: 'These only run when you test them.',
    kind: null,
    match: (s) => s.usedIn.length === 0,
  },
];

export default function Scripts() {
  const [scripts, setScripts] = useState<Script[] | null>(null);
  const [error, setError] = useState('');
  const upsList = useUpsList();
  const upsNames = useMemo(() => new Map(upsList.map((u) => [u.id, u.displayName])), [upsList]);

  useEffect(() => {
    api<Script[]>('/api/scripts')
      .then(setScripts)
      .catch((e) => setError(errorText(e)));
  }, []);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Scripts</h1>
          <p className="muted small">Scripts run inside the upsman container. Add them to stages under Power plans.</p>
        </div>
        <Link to="/scripts/new" className="btn primary">
          New script
        </Link>
      </header>

      {error && <div className="alert error">{error}</div>}

      <section className="card">
        <h2>Your scripts</h2>
        <p className="muted small">
          Grouped by when they run. Which scripts run, and in what order, is set on the{' '}
          <Link to="/plans">Power plans</Link> timeline.
        </p>
        {scripts && scripts.length === 0 && (
          <div className="empty-inline">
            <p className="muted">No scripts yet. Start from a template: SSH shutdown, Proxmox, Wake-on-LAN, and more.</p>
            <Link to="/scripts/new" className="btn primary">
              Create your first script
            </Link>
          </div>
        )}
        {scripts &&
          scripts.length > 0 &&
          GROUPS.map((g) => {
            const list = scripts.filter((s) => g.match(s));
            if (!list.length) return null;
            return (
              <div key={g.key} className="script-group">
                <h3>{g.title}</h3>
                <span className="hint">{g.hint}</span>
                <div className="script-list">
                  {list.map((s) => {
                    const uses = g.kind ? s.usedIn.filter((u) => u.kind === g.kind) : [];
                    return (
                      <Link key={s.id} to={`/scripts/${s.id}`} className="script-row">
                        <div className="truncate">
                          <strong>{s.name}</strong>
                          <div className="muted small truncate">{s.description || 'No description'}</div>
                        </div>
                        <div className="muted small truncate">
                          {uses.length
                            ? uses.map((u) => `${upsNames.get(u.upsId) ?? 'UPS'}: ${u.name}`).join(', ')
                            : 'Add it to a stage under Power plans'}
                        </div>
                        <div className="row gap small">
                          {s.lastRun ? (
                            <>
                              <RunBadge status={s.lastRun.status} />
                              <span className="muted">{fmtAgo(s.lastRun.startedAt)}</span>
                            </>
                          ) : (
                            <span className="muted">Never run</span>
                          )}
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        {!scripts && !error && <div className="muted">Loading…</div>}
      </section>

      <SshKeyCard />

      <section className="card">
        <h2>Recent runs</h2>
        <RunList upsNames={upsNames} limit={30} />
      </section>
    </div>
  );
}
