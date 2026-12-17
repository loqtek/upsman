import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppLog } from '../log.js';
import type { UpsRow } from '../ups/types.js';

const exists = (p: string) => {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

function findBinary(name: string): string | null {
  // /lib/nut first: Debian's /sbin/upsd is a wrapper script that checks nut.conf
  const dirs = ['/lib/nut', '/usr/lib/nut', '/usr/sbin', '/sbin', '/usr/bin', '/bin', ...(process.env.PATH ?? '').split(':')];
  for (const d of dirs) {
    if (d && exists(path.join(d, name))) return path.join(d, name);
  }
  return null;
}

interface RunResult {
  ok: boolean;
  output: string;
}

function run(cmd: string, args: string[], timeoutMs = 30_000): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim();
      resolve({ ok: !err, output: output || (err ? err.message : '') });
    });
  });
}

const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** One `[name]` section of ups.conf for a USB UPS handled by usbhid-ups. */
export function upsConfSection(u: UpsRow): string {
  const lines = [`[${u.name}]`, `  driver = usbhid-ups`, `  port = auto`, `  desc = ${quote(u.display_name)}`];
  if (u.vendor_id) lines.push(`  vendorid = ${u.vendor_id}`);
  if (u.product_id) lines.push(`  productid = ${u.product_id}`);
  if (u.serial) lines.push(`  serial = ${quote(u.serial)}`);
  if (u.bus) lines.push(`  bus = ${quote(u.bus)}`);
  for (const raw of u.extra_options.split('\n')) {
    const line = raw.trim();
    if (line && !line.startsWith('#')) lines.push(`  ${line}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Owns the NUT processes inside the container: writes /etc/nut/*.conf from the
 * database, starts/stops one usbhid-ups driver per UPS, and keeps upsd
 * (bound to 127.0.0.1 only) running. Nothing is exposed on the network.
 */
export class NutSupervisor {
  available = false;
  private upsdrvctl: string | null = null;
  private upsd: string | null = null;
  private sections = new Map<string, string>(); // name -> applied ups.conf section
  /** Recovery back-off per UPS name (or "__upsd__"): next allowed attempt and failure count. */
  private backoff = new Map<string, { next: number; failures: number }>();
  /** Until when a freshly (re)started driver is given time to connect before errors count. */
  private graceUntil = new Map<string, number>();
  private busy: Promise<void> = Promise.resolve();
  private pending = 0;

  constructor(
    private log: AppLog,
    private opts: { port: number; confDir: string; stateDir: string },
  ) {}

  init() {
    this.upsdrvctl = findBinary('upsdrvctl');
    this.upsd = findBinary('upsd');
    this.available = !!(this.upsdrvctl && this.upsd);
    if (!this.available) {
      this.log.warn(
        'nut',
        'NUT is not installed in this environment; USB UPS monitoring is disabled (simulated UPS units still work).',
      );
    }
  }

  /** Serialise all NUT operations so config writes and restarts never interleave. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    this.pending++;
    const run = () => fn().finally(() => this.pending--);
    const next = this.busy.then(run, run);
    this.busy = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * True while NUT is being (re)configured or a driver was just started. Read
   * errors during this window are expected and should not count as an outage.
   */
  starting(name: string): boolean {
    return this.pending > 0 || (this.graceUntil.get(name) ?? 0) > Date.now();
  }

  /** The monitor reports a good read: reset that UPS's recovery back-off. */
  healthy(name: string) {
    this.backoff.delete(name);
    this.backoff.delete('__upsd__');
  }

  /** Returns false if a recovery attempt for `key` is still backing off; otherwise books the attempt. */
  private allowAttempt(key: string): boolean {
    const now = Date.now();
    const b = this.backoff.get(key) ?? { next: 0, failures: 0 };
    if (now < b.next) return false;
    // 1, 2, 4, 8 ... minutes, capped at 15
    const delay = Math.min(15 * 60_000, 60_000 * 2 ** b.failures);
    this.backoff.set(key, { next: now + delay, failures: b.failures + 1 });
    return true;
  }

  /** Bring NUT in line with the given UPS list (only enabled USB units are used). */
  apply(all: UpsRow[]): Promise<void> {
    return this.serial(async () => {
      if (!this.available) return;
      const wanted = new Map<string, string>();
      for (const u of all) if (u.enabled && u.driver === 'usbhid-ups') wanted.set(u.name, upsConfSection(u));

      const stop = [...this.sections.keys()].filter((n) => wanted.get(n) !== this.sections.get(n));
      const start = [...wanted.keys()].filter((n) => wanted.get(n) !== this.sections.get(n));

      for (const name of start) this.backoff.delete(name);
      for (const name of stop) await this.driverCmd('stop', name);
      this.writeConfig(wanted);
      this.sections = wanted;

      if (wanted.size === 0) {
        await this.stopUpsd();
        return;
      }
      for (const name of start) await this.driverCmd('start', name);
      await this.ensureUpsd(true);
    });
  }

  /** Called by the monitor when a UPS read fails; restarts the failing piece with back-off. */
  recover(name: string, code: string): Promise<void> {
    return this.serial(async () => {
      if (!this.available || !this.sections.has(name)) return;
      if (code === 'ECONNREFUSED') {
        if (this.upsdRunning() || !this.allowAttempt('__upsd__')) return;
        this.log.warn('nut', 'NUT server is not running; starting it');
        await this.ensureUpsd(false);
      } else if (code === 'DRIVER-NOT-CONNECTED' || code === 'DATA-STALE' || code === 'UNKNOWN-UPS') {
        if (!this.allowAttempt(name)) return;
        const b = this.backoff.get(name)!;
        this.log.warn(
          'nut',
          `Restarting NUT driver for ${name} (${code}); next retry in ${Math.round((b.next - Date.now()) / 60_000)} min if it keeps failing`,
        );
        await this.driverCmd('stop', name, true);
        await this.driverCmd('start', name);
        if (code === 'UNKNOWN-UPS') await this.ensureUpsd(true);
      }
    });
  }

  restartDriver(name: string): Promise<boolean> {
    return this.serial(async () => {
      if (!this.available || !this.sections.has(name)) return false;
      await this.driverCmd('stop', name, true);
      return this.driverCmd('start', name);
    });
  }

  shutdown(): Promise<void> {
    return this.serial(async () => {
      if (!this.available) return;
      for (const name of this.sections.keys()) await this.driverCmd('stop', name, true);
      await this.stopUpsd();
    });
  }

  private writeConfig(wanted: Map<string, string>) {
    const dir = this.opts.confDir;
    fs.mkdirSync(dir, { recursive: true });
    const header = '# Generated by upsman - changes here are overwritten.\n';
    const write = (file: string, content: string) => fs.writeFileSync(path.join(dir, file), content, { mode: 0o640 });

    write('nut.conf', `${header}MODE=standalone\n`);
    write(
      'ups.conf',
      `${header}maxretry = 3\nretrydelay = 5\n\n${[...wanted.values()].join('\n')}`,
    );
    write('upsd.conf', `${header}LISTEN 127.0.0.1 ${this.opts.port}\nMAXAGE 25\n`);
    // upsd wants a users file; upsman only reads data, so this user has no rights.
    if (!fs.existsSync(path.join(dir, 'upsd.users')) || !fs.readFileSync(path.join(dir, 'upsd.users'), 'utf8').includes('upsman')) {
      write('upsd.users', `${header}[upsman]\n  password = ${crypto.randomBytes(18).toString('base64url')}\n`);
    }
  }

  private async driverCmd(action: 'start' | 'stop', name: string, quiet = false): Promise<boolean> {
    const res = await run(this.upsdrvctl!, ['-u', 'root', action, name], 60_000);
    if (action === 'start') this.graceUntil.set(name, Date.now() + 20_000);
    else this.graceUntil.delete(name);
    if (!res.ok && !quiet) {
      this.log.error('nut', `Driver ${action} failed for ${name}: ${lastLines(res.output)}`);
    } else if (res.ok && action === 'start') {
      this.log.info('nut', `Driver started for ${name}`);
    }
    return res.ok;
  }

  private upsdRunning(): boolean {
    try {
      const pid = Number(fs.readFileSync(path.join(this.opts.stateDir, 'upsd.pid'), 'utf8').trim());
      if (!pid) return false;
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private async ensureUpsd(reloadIfRunning: boolean) {
    if (this.upsdRunning()) {
      if (reloadIfRunning) {
        const res = await run(this.upsd!, ['-c', 'reload']);
        if (res.ok) return;
        this.log.warn('nut', `upsd reload failed, restarting: ${lastLines(res.output)}`);
      } else {
        return;
      }
      await this.stopUpsd();
    }
    const res = await run(this.upsd!, ['-u', 'root']);
    if (res.ok) this.log.info('nut', `NUT server started on 127.0.0.1:${this.opts.port}`);
    else this.log.error('nut', `Failed to start NUT server: ${lastLines(res.output)}`);
  }

  private async stopUpsd() {
    if (!this.upsdRunning()) return;
    await run(this.upsd!, ['-c', 'stop']);
  }
}

const lastLines = (s: string, n = 3) => s.split('\n').filter(Boolean).slice(-n).join(' | ') || 'no output';
