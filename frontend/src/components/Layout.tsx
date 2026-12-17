import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useLive, useUpsList } from '../live';
import type { User } from '../types';
import { StateDot } from './StateBadge';

/** Browser tab title reflects the worst UPS state, so an outage is visible from another tab. */
function useStatusTitle() {
  const ups = useUpsList();
  const names = (state: string) =>
    ups
      .filter((u) => u.state === state)
      .map((u) => u.displayName)
      .join(', ');
  const low = names('low_battery');
  const onBattery = names('on_battery');
  const offline = names('offline');
  const title = low
    ? `LOW BATTERY: ${low} · upsman`
    : onBattery
      ? `On battery: ${onBattery} · upsman`
      : offline
        ? `No connection: ${offline} · upsman`
        : 'upsman';
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = 'upsman'; // signed out: no stale alert on the login page
    };
  }, [title]);
}

export default function Layout({ user, onLogout, children }: { user: User; onLogout: () => void; children: ReactNode }) {
  const { connected, settings } = useLive();
  const ups = useUpsList();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  useStatusTitle();

  // Close the mobile menu after navigating
  useEffect(() => setMenuOpen(false), [location.pathname]);

  return (
    <div className="shell">
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
        <div className="brand-row">
          <div className="brand">
            <img src="/favicon.svg" alt="" width={26} height={26} />
            <span>upsman</span>
          </div>
          <span className={`conn mobile-only ${connected ? 'ok' : 'bad'}`}>{connected ? 'Live' : 'Reconnecting…'}</span>
          <button
            className="btn ghost menu-btn"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            {menuOpen ? 'Close' : 'Menu'}
          </button>
        </div>
        <nav>
          <NavLink to="/" end>
            Dashboard
          </NavLink>
          {ups.map((u) => (
            <NavLink key={u.id} to={`/ups/${u.id}`} className="nav-sub">
              <StateDot state={u.state} />
              <span className="truncate">{u.displayName}</span>
            </NavLink>
          ))}
          <NavLink to="/ups/new" className="nav-sub nav-add" end>
            + Add UPS
          </NavLink>
          <NavLink to="/monitor">Monitor</NavLink>
          <NavLink to="/plans">Power plans</NavLink>
          <NavLink to="/scripts">Scripts</NavLink>
          <NavLink to="/logs">Live log</NavLink>
          <NavLink to="/settings">Settings</NavLink>
        </nav>
        <div className="sidebar-foot">
          <div className={`conn desktop-only ${connected ? 'ok' : 'bad'}`}>{connected ? 'Live' : 'Reconnecting…'}</div>
          <div className="muted small">
            Signed in as <strong>{user.username}</strong>
          </div>
          <button className="btn ghost small" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="content">
        {settings?.dryRun && (
          <div className="dry-run-bar">
            Dry run mode: power plan stages are logged but scripts are not executed. <NavLink to="/settings">Change</NavLink>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
