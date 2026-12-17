import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api';
import type { User } from '../types';

interface Props {
  user: User;
  /** First-login flow: full-screen, cannot be skipped. */
  forced?: boolean;
  onDone: (u: User) => void;
  onLogout?: () => void;
}

export default function ChangePassword({ user, forced, onDone, onLogout }: Props) {
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNew] = useState('');
  const [confirm, setConfirm] = useState('');
  const [newUsername, setNewUsername] = useState(user.username);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const mismatch = confirm.length > 0 && confirm !== newPassword;
  const tooShort = newPassword.length > 0 && newPassword.length < 8;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mismatch || tooShort) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const u = await api<User>('/api/auth/change-password', {
        body: {
          currentPassword,
          newPassword,
          newUsername: newUsername.trim() !== user.username ? newUsername.trim() : undefined,
        },
      });
      setCurrent('');
      setNew('');
      setConfirm('');
      setSuccess('Password updated.');
      onDone(u);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const form = (
    <form className={forced ? 'card auth-card' : 'form-grid'} onSubmit={submit}>
      {forced && (
        <>
          <h2>Set a new password</h2>
          <p className="muted">
            You signed in with the default credentials. Choose a new password before continuing. You can also change the
            username.
          </p>
        </>
      )}
      <label>
        Username
        <input autoComplete="username" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} />
      </label>
      <label>
        Current password
        <input
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </label>
      <label>
        New password
        <input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNew(e.target.value)} />
        {tooShort && <span className="field-error">At least 8 characters</span>}
      </label>
      <label>
        Confirm new password
        <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        {mismatch && <span className="field-error">Passwords do not match</span>}
      </label>
      {error && <div className="alert error">{error}</div>}
      {success && !forced && <div className="alert ok">{success}</div>}
      <div className="row gap">
        <button
          className="btn primary"
          disabled={busy || !currentPassword || !newPassword || mismatch || tooShort || !confirm}
        >
          {busy ? 'Saving…' : forced ? 'Save and continue' : 'Change password'}
        </button>
        {forced && onLogout && (
          <button type="button" className="btn ghost" onClick={onLogout}>
            Sign out
          </button>
        )}
      </div>
    </form>
  );

  return forced ? <div className="center-screen">{form}</div> : form;
}
