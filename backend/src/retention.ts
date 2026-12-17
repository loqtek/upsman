import type { Sessions } from './auth.js';
import type { DB } from './db.js';
import type { AppLog } from './log.js';
import type { SettingsStore } from './settings.js';

/** Deletes history and log entries older than the retention setting. Runs hourly. */
export function startRetention(db: DB, log: AppLog, settings: SettingsStore, sessions: Sessions) {
  const prune = () => {
    const days = settings.get().logRetentionDays;
    const cutoff = Date.now() - days * 86_400_000;
    const readings = db.prepare('DELETE FROM readings WHERE ts < ?').run(cutoff).changes;
    const logs = db.prepare('DELETE FROM logs WHERE ts < ?').run(cutoff).changes;
    db.prepare("DELETE FROM script_runs WHERE started_at < ? AND status != 'running'").run(cutoff);
    sessions.pruneExpired();
    if (readings || logs) {
      log.info('retention', `Removed ${readings} history samples and ${logs} log entries older than ${days} days`);
      db.pragma('optimize');
    }
  };
  prune();
  const timer = setInterval(prune, 3_600_000);
  return { prune, stop: () => clearInterval(timer) };
}
