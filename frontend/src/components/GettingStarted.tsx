import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useLive } from '../live';

interface Overview {
  upsCount: number;
  scriptCount: number;
  stageCount: number;
  runCount: number;
}

const DISMISS_KEY = 'upsman.gettingStarted.dismissed';

/** Setup checklist on the dashboard; disappears once everything is done or when dismissed. */
export default function GettingStarted() {
  const [o, setO] = useState<Overview | null>(null);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1');
  const { runs, ups } = useLive();

  useEffect(() => {
    if (dismissed) return;
    api<Overview>('/api/overview')
      .then(setO)
      .catch(() => undefined);
    // Re-check when UPS units appear or a script runs
  }, [dismissed, runs.size, ups.size]);

  if (dismissed || !o) return null;

  const steps = [
    {
      done: o.upsCount > 0,
      title: 'Add your UPS',
      text: 'Plug it in over USB and use Scan USB to find it.',
      to: '/ups/new',
      action: 'Add UPS',
    },
    {
      done: o.scriptCount > 0,
      title: 'Create shutdown and restore scripts',
      text: "Start from a template (SSH shutdown, Proxmox, Wake-on-LAN) and add upsman's SSH key to your servers.",
      to: '/scripts/new',
      action: 'New script',
    },
    {
      done: o.stageCount > 0,
      title: 'Build a power plan',
      text: 'Decide what shuts down at which battery level, and what comes back when power returns.',
      to: '/plans',
      action: 'Power plans',
    },
    {
      done: o.runCount > 0,
      title: 'Rehearse it',
      text: 'Test-run a script, or turn on dry run mode and cut power on a simulated UPS.',
      to: '/scripts',
      action: 'Scripts',
    },
  ];
  if (steps.every((s) => s.done)) return null;
  const next = steps.findIndex((s) => !s.done);

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, '1');
    setDismissed(true);
  };

  return (
    <section className="card getting-started">
      <div className="row between">
        <h2>Getting started</h2>
        <button className="btn ghost small" onClick={dismiss}>
          Hide
        </button>
      </div>
      <ol>
        {steps.map((s, i) => (
          <li key={s.title} className={s.done ? 'done' : i === next ? 'next' : ''}>
            <span className="step-mark" aria-hidden>
              {s.done ? '✓' : i + 1}
            </span>
            <div className="step-text">
              <strong>{s.title}</strong>
              <span className="muted small">{s.text}</span>
            </div>
            {!s.done && (
              <Link to={s.to} className={`btn small ${i === next ? 'primary' : ''}`}>
                {s.action}
              </Link>
            )}
            <span className="sr-only">{s.done ? '(done)' : ''}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
