import { Link } from 'react-router-dom';
import GettingStarted from '../components/GettingStarted';
import LogList from '../components/LogList';
import UpsCard from '../components/UpsCard';
import { useLive, useUpsList } from '../live';

export default function Dashboard() {
  const { logs, connected } = useLive();
  const ups = useUpsList();
  const recent = logs.slice(-12).reverse();
  const names = new Map(ups.map((u) => [u.id, u.displayName]));

  return (
    <div className="page">
      <header className="page-head">
        <h1>Dashboard</h1>
        <Link to="/ups/new" className="btn primary">
          Add UPS
        </Link>
      </header>

      {ups.length > 0 && <GettingStarted />}

      {ups.length === 0 ? (
        <div className="card empty">
          <h2>No UPS added yet</h2>
          <p className="muted">
            Plug your UPS in over USB, then add it here. Use <strong>Scan USB</strong> on the next page to find it
            automatically.
          </p>
          <Link to="/ups/new" className="btn primary">
            Add your first UPS
          </Link>
          {!connected && <p className="muted small">Connecting to the server…</p>}
        </div>
      ) : (
        <div className="ups-grid">
          {ups.map((u) => (
            <UpsCard key={u.id} ups={u} />
          ))}
        </div>
      )}

      <section className="card">
        <div className="row between">
          <h2>Recent events</h2>
          <Link to="/logs" className="btn ghost small">
            Open live log
          </Link>
        </div>
        <LogList entries={recent} upsNames={names} empty="No events yet." />
      </section>
    </div>
  );
}
