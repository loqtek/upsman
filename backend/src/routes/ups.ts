import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { DB } from '../db.js';
import type { AppLog } from '../log.js';
import type { NutSupervisor } from '../nut/supervisor.js';
import type { UpsMonitor } from '../ups/monitor.js';
import type { Simulator } from '../ups/simulator.js';
import type { UpsRow } from '../ups/types.js';
import { scanUsb, USB_PORT_RE } from '../usb.js';

const RESERVED_OPTIONS = new Set(['driver', 'port', 'desc', 'vendorid', 'productid', 'serial', 'bus', 'device', 'busport']);
const OPTION_LINE = /^[A-Za-z_][A-Za-z0-9_.]*(\s*=\s*("[^"\r\n]*"|[^"\r\n]*))?$/;

const hexId = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{4}$/, 'Must be 4 hex digits, e.g. 0764')
  .transform((s) => s.toLowerCase());

const upsSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[^\r\n"]+$/, 'Name cannot contain quotes or line breaks'),
    driver: z.enum(['usbhid-ups', 'simulated']),
    vendorId: hexId.nullish(),
    productId: hexId.nullish(),
    serial: z
      .string()
      .trim()
      .max(64)
      .regex(/^[\x20-\x7e]*$/, 'Serial contains unsupported characters')
      .nullish(),
    bus: z
      .string()
      .trim()
      .regex(/^\d{1,3}$/, 'Bus must be a number, e.g. 001')
      .nullish(),
    usbPort: z.string().trim().regex(USB_PORT_RE, 'USB port looks like 1-1.3 (see Scan USB)').nullish(),
    extraOptions: z.string().max(2000).default(''),
    enabled: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.driver === 'usbhid-ups' && !v.vendorId) {
      ctx.addIssue({ code: 'custom', path: ['vendorId'], message: 'Vendor ID is required for a USB UPS' });
    }
    for (const raw of v.extraOptions.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const key = line.split('=')[0].trim().toLowerCase();
      if (!OPTION_LINE.test(line)) {
        ctx.addIssue({ code: 'custom', path: ['extraOptions'], message: `Invalid option line: ${line}` });
      } else if (RESERVED_OPTIONS.has(key)) {
        ctx.addIssue({ code: 'custom', path: ['extraOptions'], message: `"${key}" is set by upsman; use the form fields` });
      }
    }
  });

export type UpsInput = z.infer<typeof upsSchema>;

const empty = (s: string | null | undefined) => (s && s.length ? s : null);

/** A USB port pins the unit precisely, so it replaces the older bus-only setting. */
const usbIdentity = (v: UpsInput) => {
  if (v.driver !== 'usbhid-ups') return { port: null, bus: null };
  const port = empty(v.usbPort);
  return { port, bus: port ? null : empty(v.bus) };
};

function slugify(db: DB, displayName: string, exceptId?: number): string {
  const base =
    displayName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'ups';
  let name = base;
  for (let i = 2; ; i++) {
    const row = db.prepare('SELECT id FROM ups WHERE name = ?').get(name) as { id: number } | undefined;
    if (!row || row.id === exceptId) return name;
    name = `${base}-${i}`;
  }
}

/**
 * Refuse a UPS that NUT could not tell apart from one already configured: the
 * driver would attach to whichever unit it finds first, and the power plan of
 * one UPS could act on the other's battery. Units with the same vendor, product
 * and serial must each be pinned to their USB port (or, legacy, distinct buses).
 */
export function identityConflict(db: DB, v: UpsInput, exceptId?: number): string | null {
  if (v.driver !== 'usbhid-ups') return null;
  const port = empty(v.usbPort);
  const bus = port ? null : empty(v.bus);
  const rows = db.prepare("SELECT * FROM ups WHERE driver = 'usbhid-ups'").all() as UpsRow[];
  for (const r of rows) {
    if (r.id === exceptId) continue;
    const sameModel =
      r.vendor_id === (v.vendorId ?? null) &&
      r.product_id === empty(v.productId) &&
      r.serial === empty(v.serial);
    if (!sameModel) continue;
    if (port && r.usb_port) {
      if (port === r.usb_port) return `USB port ${port} is already used by "${r.display_name}"`;
      continue; // identical units in different ports: fine
    }
    if (!port && !r.usb_port) {
      if (bus && r.bus && bus !== r.bus) continue; // legacy: distinct buses
      if (!bus && !r.bus) return `This UPS is already added as "${r.display_name}"`;
    }
    return (
      `"${r.display_name}" reports the same vendor, product and serial number, so the two can only be told apart ` +
      `by the USB port each is plugged into. Set the USB port on both (Scan USB → Use this fills it in), ` +
      `starting with "${r.display_name}".`
    );
  }
  return null;
}

const RANGES: Record<string, number> = {
  '1h': 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 24 * 3_600_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
};

export function registerUpsRoutes(
  app: FastifyInstance,
  deps: { db: DB; log: AppLog; monitor: UpsMonitor; sim: Simulator; nut: NutSupervisor },
) {
  const { db, log, monitor, sim, nut } = deps;
  const idParam = z.object({ id: z.coerce.number().int().positive() });

  const getRow = (id: number) => db.prepare('SELECT * FROM ups WHERE id = ?').get(id) as UpsRow | undefined;

  app.get('/api/ups', async () => monitor.list());

  app.get('/api/ups/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const u = monitor.get(id);
    return u ?? reply.code(404).send({ error: 'UPS not found' });
  });

  app.post('/api/ups', async (req, reply) => {
    const v = upsSchema.parse(req.body);
    const conflict = identityConflict(db, v);
    if (conflict) return reply.code(400).send({ error: conflict });
    const name = slugify(db, v.displayName);
    const usb = usbIdentity(v);
    const info = db
      .prepare(
        `INSERT INTO ups (name, display_name, driver, vendor_id, product_id, serial, bus, usb_port, extra_options, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        name,
        v.displayName,
        v.driver,
        empty(v.vendorId),
        empty(v.productId),
        empty(v.serial),
        usb.bus,
        usb.port,
        v.extraOptions.trim(),
        v.enabled ? 1 : 0,
        Date.now(),
      );
    const id = Number(info.lastInsertRowid);
    log.info('config', `Added UPS "${v.displayName}" (${v.driver})`, id);
    await monitor.reload();
    return reply.code(201).send(monitor.get(id));
  });

  app.put('/api/ups/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const row = getRow(id);
    if (!row) return reply.code(404).send({ error: 'UPS not found' });
    const v = upsSchema.parse(req.body);
    const conflict = identityConflict(db, v, id);
    if (conflict) return reply.code(400).send({ error: conflict });
    const name = v.displayName === row.display_name ? row.name : slugify(db, v.displayName, id);
    const usb = usbIdentity(v);
    db.prepare(
      `UPDATE ups SET name = ?, display_name = ?, driver = ?, vendor_id = ?, product_id = ?, serial = ?, bus = ?,
       usb_port = ?, extra_options = ?, enabled = ? WHERE id = ?`,
    ).run(
      name,
      v.displayName,
      v.driver,
      empty(v.vendorId),
      empty(v.productId),
      empty(v.serial),
      usb.bus,
      usb.port,
      v.extraOptions.trim(),
      v.enabled ? 1 : 0,
      id,
    );
    log.info('config', `Updated UPS "${v.displayName}"`, id);
    await monitor.reload();
    return monitor.get(id);
  });

  app.delete('/api/ups/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const row = getRow(id);
    if (!row) return reply.code(404).send({ error: 'UPS not found' });
    db.prepare('DELETE FROM ups WHERE id = ?').run(id);
    log.info('config', `Removed UPS "${row.display_name}" and its history`);
    await monitor.reload();
    return { ok: true };
  });

  app.get('/api/ups/:id/history', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { range } = z.object({ range: z.enum(['1h', '6h', '24h', '7d', '30d']).default('24h') }).parse(req.query);
    if (!getRow(id)) return reply.code(404).send({ error: 'UPS not found' });
    const span = RANGES[range];
    const since = Date.now() - span;
    // ~360 points per chart regardless of range
    const bucket = Math.max(1000, Math.floor(span / 360));
    const points = db
      .prepare(
        `SELECT (ts / ?) * ? AS t,
                ROUND(AVG(charge), 1) AS charge,
                ROUND(AVG(runtime)) AS runtime,
                ROUND(AVG(load), 1) AS load,
                ROUND(AVG(input_voltage), 1) AS inputVoltage,
                ROUND(AVG(output_voltage), 1) AS outputVoltage,
                ROUND(AVG(battery_voltage), 2) AS batteryVoltage,
                ROUND(AVG(output_current), 2) AS outputCurrent,
                MAX(CASE WHEN status IN ('on_battery', 'low_battery') THEN 1 ELSE 0 END) AS onBattery,
                MAX(CASE WHEN status = 'offline' THEN 1 ELSE 0 END) AS offline
         FROM readings WHERE ups_id = ? AND ts >= ?
         GROUP BY ts / ? ORDER BY t`,
      )
      .all(bucket, bucket, id, since, bucket);
    return { range, bucketMs: bucket, since, points };
  });

  app.post('/api/ups/:id/restart-driver', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const row = getRow(id);
    if (!row) return reply.code(404).send({ error: 'UPS not found' });
    if (row.driver !== 'usbhid-ups') return reply.code(400).send({ error: 'Only USB UPS units have a driver' });
    log.info('nut', `Driver restart requested for "${row.display_name}"`, id);
    const ok = await nut.restartDriver(row.name);
    return { ok };
  });

  app.post('/api/ups/:id/simulate', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const row = getRow(id);
    if (!row) return reply.code(404).send({ error: 'UPS not found' });
    if (row.driver !== 'simulated') return reply.code(400).send({ error: 'Only simulated UPS units can be controlled' });
    const body = z
      .discriminatedUnion('action', [
        z.object({ action: z.literal('power_loss') }),
        z.object({ action: z.literal('power_restore') }),
        z.object({ action: z.literal('set_charge'), charge: z.number().min(0).max(100) }),
      ])
      .parse(req.body);
    if (body.action === 'power_loss') sim.setPower(id, true);
    else if (body.action === 'power_restore') sim.setPower(id, false);
    else sim.setCharge(id, body.charge);
    log.info('simulator', `${row.display_name}: ${body.action.replace('_', ' ')}${body.action === 'set_charge' ? ` ${body.charge}%` : ''}`, id);
    return { ok: true };
  });

  app.get('/api/usb/devices', async (req) => {
    const { all } = z.object({ all: z.coerce.boolean().default(false) }).parse(req.query);
    const added = db.prepare("SELECT * FROM ups WHERE driver = 'usbhid-ups'").all() as UpsRow[];
    return scanUsb(config.sysUsbDir, all).map((d) => {
      const match = added.find(
        (r) =>
          r.vendor_id === d.vendorId &&
          (!r.product_id || r.product_id === d.productId) &&
          (!r.serial || r.serial === d.serial) &&
          (r.usb_port ? r.usb_port === d.port : !r.bus || r.bus === d.bus),
      );
      return { ...d, addedAs: match ? { id: match.id, displayName: match.display_name } : null };
    });
  });
}
