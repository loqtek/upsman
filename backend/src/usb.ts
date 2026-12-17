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
  likelyUps: boolean;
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
      likelyUps,
    });
  }
  return out.sort((a, b) => a.bus.localeCompare(b.bus) || a.device.localeCompare(b.device));
}
