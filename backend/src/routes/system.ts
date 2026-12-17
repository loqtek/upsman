import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { AppLog } from '../log.js';
import type { NutSupervisor } from '../nut/supervisor.js';
import { settingsSchema, type SettingsStore } from '../settings.js';

export function registerSystemRoutes(
  app: FastifyInstance,
  deps: { log: AppLog; settings: SettingsStore; nut: NutSupervisor; prune: () => void },
) {
  const { log, settings, nut } = deps;

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/system', async () => ({
    version: config.version,
    nutAvailable: nut.available,
    nutPort: config.nutPort,
  }));

  app.get('/api/settings', async () => settings.get());

  app.put('/api/settings', async (req) => {
    const patch = settingsSchema.partial().parse(req.body);
    const before = settings.get();
    const after = settings.update(patch);
    const changed = (Object.keys(patch) as (keyof typeof after)[])
      .filter((k) => before[k] !== after[k])
      .map((k) => `${k} ${before[k]} -> ${after[k]}`);
    if (changed.length) log.info('config', `Settings changed: ${changed.join(', ')}`);
    if (patch.logRetentionDays !== undefined && patch.logRetentionDays < before.logRetentionDays) deps.prune();
    return after;
  });

  app.get('/api/logs', async (req) => {
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(1000).default(200),
        beforeId: z.coerce.number().int().positive().optional(),
        upsId: z.coerce.number().int().positive().optional(),
        levels: z
          .string()
          .optional()
          .transform((s) => (s ? s.split(',').filter((l): l is 'info' | 'warn' | 'error' => ['info', 'warn', 'error'].includes(l)) : undefined)),
        search: z.string().max(200).optional(),
      })
      .parse(req.query);
    return log.query(q);
  });
}
