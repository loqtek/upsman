import fs from 'node:fs';
import path from 'node:path';

/** USB vendor IDs of common UPS makers. Keep in sync with scripts/find-ups.sh. */
export const UPS_VENDORS: Record<string, string> = {
  '0764': 'CyberPower',
  '051d': 'APC',
  '0463': 'Eaton / MGE',
  '09ae': 'Tripp Lite',
  '06da': 'Phoenixtec / Liebert',
  '10af': 'Liebert',
  '0665': 'Cypress (various UPS)',
  '0925': 'Richcomm (various UPS)',
  '050d': 'Belkin',
  '0592': 'Powerware',
  '0d9f': 'Powercom',
  '2b2d': 'Ablerex',
  '1cb0': 'Legrand',
};

export interface UsbDevice {
  vendorId: string;
  productId: string;
  manufacturer: string | null;
  product: string | null;
  serial: string | null;
  bus: string;
  device: string;
  /** Physical port path as Linux names it, e.g. "1-1.3". Stable while the cable stays in that port. */
  port: string;
  likelyUps: boolean;
}

/** Where a device is right now: bus and device number (the latter changes on every replug). */
export interface UsbLocation {
  bus: number;
  device: number;
  vendorId: string | null;
}

/** USB port paths as sysfs names them: "<bus>-<port>[.<port>...]" */
export const USB_PORT_RE = /^\d{1,3}-\d{1,3}(\.\d{1,3}){0,6}$/;

/**
 * Current bus and device number of whatever is plugged into a physical USB port,
 * or null if the port is empty. When `vendorId` is given, a device from another
 * vendor in that port counts as empty, so a UPS is never confused with, say, a
 * keyboard that was plugged into its port.
 */
export function resolveUsbPort(sysDir: string, port: string, vendorId?: string | null): UsbLocation | null {
  if (!USB_PORT_RE.test(port)) return null;
  const dir = path.join(sysDir, port);
  const bus = Number(attr(dir, 'busnum'));
  const device = Number(attr(dir, 'devnum'));
  if (!bus || !device) return null;
  const vid = attr(dir, 'idVendor');
  if (vendorId && vid && vid.toLowerCase() !== vendorId.toLowerCase()) return null;
  return { bus, device, vendorId: vid };
}

const attr = (dir: string, name: string): string | null => {
  try {
    return fs.readFileSync(path.join(dir, name), 'utf8').trim() || null;
  } catch {
    return null;
  }
};

/**
 * Scan sysfs for USB devices that look like a UPS (known vendor or a HID
 * device whose name mentions UPS/battery/power). Works inside the container
 * because /sys is mounted read-only by Docker.
 */
export function scanUsb(sysDir: string, includeAll = false): UsbDevice[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(sysDir);
  } catch {
    return [];
  }
  const out: UsbDevice[] = [];
  for (const name of entries) {
    if (name.includes(':')) continue; // interfaces
    const dir = path.join(sysDir, name);
    const vendorId = attr(dir, 'idVendor');
    const productId = attr(dir, 'idProduct');
    if (!vendorId || !productId || vendorId === '1d6b') continue; // 1d6b = root hubs

    const ifaces = entries.filter((e) => e.startsWith(name + ':'));
    const hid = ifaces.some((i) => attr(path.join(sysDir, i), 'bInterfaceClass') === '03');
    const manufacturer = attr(dir, 'manufacturer');
    const product = attr(dir, 'product');
    const likelyUps =
      hid && (!!UPS_VENDORS[vendorId] || /ups|uninterruptible|battery|power/i.test(`${manufacturer} ${product}`));
    if (!likelyUps && !includeAll) continue;

    out.push({
      vendorId,
      productId,
      manufacturer: manufacturer ?? UPS_VENDORS[vendorId] ?? null,
      product,
      serial: attr(dir, 'serial'),
      bus: (attr(dir, 'busnum') ?? '0').padStart(3, '0'),
      device: (attr(dir, 'devnum') ?? '0').padStart(3, '0'),
      port: name,
      likelyUps,
    });
  }
  return out.sort((a, b) => a.port.localeCompare(b.port, undefined, { numeric: true }));
}
