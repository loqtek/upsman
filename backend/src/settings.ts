import { EventEmitter } from 'node:events';
import { z } from 'zod';
import type { DB } from './db.js';

export const settingsSchema = z.object({
  logRetentionDays: z.number().int().min(1).max(3650),
  pollIntervalSec: z.number().int().min(1).max(300),
  recordIntervalSec: z.number().int().min(5).max(3600),
  /** Log what power-plan stages would run without executing scripts. */
  dryRun: z.boolean(),
});

export type Settings = z.infer<typeof settingsSchema>;

const DEFAULTS: Settings = {
  logRetentionDays: 30,
  pollIntervalSec: 5,
  recordIntervalSec: 30,
  dryRun: false,
};

export class SettingsStore extends EventEmitter {
  private cache: Settings;

  constructor(private db: DB) {
    super();
    this.cache = this.load();
  }

  private load(): Settings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    const stored: Record<string, unknown> = {};
    for (const r of rows) {
      try {
        stored[r.key] = JSON.parse(r.value);
      } catch {
        /* ignore corrupt value, default applies */
      }
    }
    const merged = { ...DEFAULTS, ...stored };
    const parsed = settingsSchema.safeParse(merged);
    return parsed.success ? parsed.data : { ...DEFAULTS };
  }

  get(): Settings {
    return { ...this.cache };
  }

  update(patch: Partial<Settings>): Settings {
    const next = settingsSchema.parse({ ...this.cache, ...patch });
    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    this.db.transaction(() => {
      for (const [k, v] of Object.entries(next)) upsert.run(k, JSON.stringify(v));
    })();
    this.cache = next;
    this.emit('change', this.get());
    return this.get();
  }
}
