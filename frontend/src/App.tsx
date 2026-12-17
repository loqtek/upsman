import { useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api, UNAUTHORIZED_EVENT } from './api';
import Layout from './components/Layout';
import { LiveProvider } from './live';
import ChangePassword from './pages/ChangePassword';
import Dashboard from './pages/Dashboard';
import Login from './pages/Login';
import Logs from './pages/Logs';
import Monitor from './pages/Monitor';
import Plans from './pages/Plans';
import ScriptEditor from './pages/ScriptEditor';
import Scripts from './pages/Scripts';
import SettingsPage from './pages/Settings';
import UpsDetail from './pages/UpsDetail';
import UpsForm from './pages/UpsForm';
import type { User } from './types';

export default function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  const refresh = useCallback(() => {
    api<User | null>('/api/auth/me')
      .then((u) => setUser(u))
      .catch(() => setUser(null));
  }, []);

  useEffect(() => {
    refresh();
    const onUnauthorized = () => setUser(null);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [refresh]);

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setUser(null);
  };

  if (user === undefined) return <div className="center-screen muted">Loading…</div>;
  if (!user) return <Login onLogin={setUser} />;
  if (user.mustChangePassword) return <ChangePassword user={user} forced onDone={setUser} onLogout={logout} />;

  return (
    <LiveProvider>
      <Layout user={user} onLogout={logout}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/ups/new" element={<UpsForm />} />
          <Route path="/ups/:id" element={<UpsDetail />} />
          <Route path="/ups/:id/edit" element={<UpsForm />} />
          <Route path="/monitor" element={<Monitor />} />
          <Route path="/plans" element={<Plans />} />
          <Route path="/plans/:upsId" element={<Plans />} />
          <Route path="/scripts" element={<Scripts />} />
          <Route path="/scripts/new" element={<ScriptEditor />} />
          <Route path="/scripts/:id" element={<ScriptEditor />} />
          <Route path="/logs" element={<Logs />} />
          <Route path="/settings" element={<SettingsPage user={user} onUserChange={setUser} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </LiveProvider>
  );
}
