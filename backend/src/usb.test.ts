import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from './db.js';
import { upsConfSection } from './nut/supervisor.js';
import { identityConflict, type UpsInput } from './routes/ups.js';
import type { UpsRow } from './ups/types.js';
import { resolveUsbPort, scanUsb } from './usb.js';

/**
 * Builds a fake /sys/bus/usb/devices: two identical CyberPower units (same
 * vendor, product and serial) on one bus in ports 1-1.2 and 1-1.3, a USB
 * keyboard, and the root hub.
 */
export function makeFakeSysfs(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upsman-sysfs-'));
  const dev = (name: string, attrs: Record<string, string>, ifaceClass?: string) => {
    fs.mkdirSync(path.join(root, name));
    for (const [k, v] of Object.entries(attrs)) fs.writeFileSync(path.join(root, name, k), v + '\n');
    if (ifaceClass) {
      fs.mkdirSync(path.join(root, `${name}:1.0`));
      fs.writeFileSync(path.join(root, `${name}:1.0`, 'bInterfaceClass'), ifaceClass + '\n');
    }
  };
  const cp = { idVendor: '0764', idProduct: '0501', manufacturer: 'CPS', product: 'CP1500PFCLCD', serial: '000000000000', busnum: '1' };
  dev('usb1', { idVendor: '1d6b', idProduct: '0002', busnum: '1', devnum: '1' });
  dev('1-1.2', { ...cp, devnum: '4' }, '03');
  dev('1-1.3', { ...cp, devnum: '5' }, '03');
  dev('1-1.4', { idVendor: '046d', idProduct: 'c31c', product: 'USB Keyboard', busnum: '1', devnum: '6' }, '03');
  return root;
}

const row = (over: Partial<UpsRow>): UpsRow => ({
  id: 1,
  name: 'rack',
  display_name: 'Rack',
  driver: 'usbhid-ups',
  vendor_id: '0764',
  product_id: '0501',
  serial: '000000000000',
  bus: null,
  usb_port: null,
  extra_options: '',
  enabled: 1,
  created_at: 0,
  ...over,
});

describe('USB scan and port resolution', () => {
  let sys: string;
  beforeAll(() => {
    sys = makeFakeSysfs();
  });
  afterAll(() => fs.rmSync(sys, { recursive: true, force: true }));

  it('finds both identical UPS units with their ports, and skips the keyboard and root hub', () => {
    const found = scanUsb(sys);
    expect(found.map((d) => [d.port, d.vendorId, d.device])).toEqual([
      ['1-1.2', '0764', '004'],
      ['1-1.3', '0764', '005'],
    ]);
    expect(scanUsb(sys, true).map((d) => d.port)).toEqual(['1-1.2', '1-1.3', '1-1.4']);
  });

  it('resolves a port to its current bus and device number', () => {
    expect(resolveUsbPort(sys, '1-1.3', '0764')).toEqual({ bus: 1, device: 5, vendorId: '0764' });
  });

  it('treats an empty port, a foreign device or a malformed port as not found', () => {
    expect(resolveUsbPort(sys, '1-1.9', '0764')).toBeNull();
    expect(resolveUsbPort(sys, '1-1.4', '0764')).toBeNull(); // keyboard in that port
    expect(resolveUsbPort(sys, '../etc', '0764')).toBeNull();
  });

  it('follows a replug: the same port with a new device number', () => {
    fs.writeFileSync(path.join(sys, '1-1.3', 'devnum'), '9\n');
    expect(resolveUsbPort(sys, '1-1.3', '0764')?.device).toBe(9);
    fs.writeFileSync(path.join(sys, '1-1.3', 'devnum'), '5\n');
  });

  it('writes ups.conf matching exactly the device in the configured port', () => {
    const section = upsConfSection(row({ usb_port: '1-1.3' }), (p, v) => resolveUsbPort(sys, p, v));
    expect(section).toContain('bus = "^0*1$"');
    expect(section).toContain('device = "^0*5$"');
    expect(section).toContain('serial = "000000000000"');
  });

  it('never lets a UPS whose port is empty match its identical twin', () => {
    const section = upsConfSection(row({ usb_port: '1-1.9' }), (p, v) => resolveUsbPort(sys, p, v));
    expect(section).toMatch(/device = "\^port-1-1\.9-empty\$"/);
    expect(section).not.toMatch(/bus = /);
  });

  it('keeps the older bus-only setting working when no port is set', () => {
    expect(upsConfSection(row({ bus: '002' }))).toContain('bus = "002"');
  });
});

describe('identityConflict', () => {
  const input = (over: Partial<UpsInput>): UpsInput => ({
    displayName: 'B',
    driver: 'usbhid-ups',
    vendorId: '0764',
    productId: '0501',
    serial: '000000000000',
    bus: null,
    usbPort: null,
    extraOptions: '',
    enabled: true,
    ...over,
  });
  const dbWith = (port: string | null) => {
    const db = openDb(':memory:');
    db.prepare(
      `INSERT INTO ups (id, name, display_name, driver, vendor_id, product_id, serial, usb_port, created_at)
       VALUES (1, 'a', 'Rack UPS', 'usbhid-ups', '0764', '0501', '000000000000', ?, 0)`,
    ).run(port);
    return db;
  };

  it('allows identical units in different ports', () => {
    expect(identityConflict(dbWith('1-1.2'), input({ usbPort: '1-1.3' }))).toBeNull();
  });

  it('refuses the same port twice', () => {
    expect(identityConflict(dbWith('1-1.2'), input({ usbPort: '1-1.2' }))).toMatch(/already used/);
  });

  it('refuses an identical unit while the existing one has no port', () => {
    expect(identityConflict(dbWith(null), input({ usbPort: '1-1.3' }))).toMatch(/USB port each is plugged into/);
    expect(identityConflict(dbWith(null), input({}))).toMatch(/already added/);
  });

  it('allows editing the existing unit to add its port', () => {
    expect(identityConflict(dbWith(null), input({ usbPort: '1-1.2' }), 1)).toBeNull();
  });

  it('ignores different models', () => {
    expect(identityConflict(dbWith(null), input({ productId: '0601' }))).toBeNull();
  });
});
