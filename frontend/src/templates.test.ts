import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { fieldErrors, TEMPLATES } from './templates';

const SAMPLE: Record<string, string> = {
  host: 'pve.lan',
  user: 'root',
  port: '22',
  command: 'shutdown -h now',
  vms: '101, 102',
  cts: '200',
  timeout: '180',
  wait: '300',
  macs: 'aa:bb:cc:dd:ee:ff, 11-22-33-44-55-66',
  broadcast: '192.168.1.255',
  wolport: '9',
  delay: '1',
};

const hasBash = spawnSync('bash', ['--version']).status === 0;
const values = (t: (typeof TEMPLATES)[number]) =>
  Object.fromEntries(t.fields.map((f) => [f.key, SAMPLE[f.key] ?? f.default]));

describe('script templates', () => {
  it.each(TEMPLATES.map((t) => [t.id, t] as const))('%s accepts sample values', (_id, t) => {
    expect(fieldErrors(t, values(t))).toEqual({});
    expect(t.timeoutSec(values(t))).toBeGreaterThanOrEqual(5);
  });

  const itWithBash = hasBash ? it : it.skip;
  itWithBash.each(TEMPLATES.map((t) => [t.id, t] as const))('%s renders valid bash', (_id, t) => {
    const res = spawnSync('bash', ['-n'], { input: t.render(values(t)) });
    expect(res.stderr.toString()).toBe('');
    expect(res.status).toBe(0);
  });

  it('normalises MAC addresses for wakeonlan', () => {
    const wol = TEMPLATES.find((t) => t.id === 'wol')!;
    expect(wol.render(values(wol))).toContain('MACS="aa:bb:cc:dd:ee:ff 11:22:33:44:55:66"');
  });

  it('normalises guest ID lists', () => {
    const t = TEMPLATES.find((x) => x.id === 'proxmox-stop')!;
    expect(t.render(values(t))).toContain('VMS="101 102"');
  });

  it('rejects values that could break out of the script', () => {
    const t = TEMPLATES.find((x) => x.id === 'linux-shutdown')!;
    const ok = values(t);
    expect(fieldErrors(t, { ...ok, host: 'a"; rm -rf /' }).host).toBeTruthy();
    expect(fieldErrors(t, { ...ok, user: 'root$(id)' }).user).toBeTruthy();
    expect(fieldErrors(t, { ...ok, command: "x'; rm -rf / #" }).command).toBeTruthy();
    expect(fieldErrors(t, { ...ok, port: '22; id' }).port).toBeTruthy();
    const p = TEMPLATES.find((x) => x.id === 'proxmox-stop')!;
    expect(fieldErrors(p, { ...values(p), vms: '101; reboot' }).vms).toBeTruthy();
  });

  it('requires mandatory fields', () => {
    const t = TEMPLATES.find((x) => x.id === 'linux-shutdown')!;
    expect(fieldErrors(t, { ...values(t), host: '' }).host).toBe('Required');
  });
});
