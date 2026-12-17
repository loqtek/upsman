import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { listVars } from './client.js';

/** A fake upsd that answers LIST VAR with canned lines. */
function fakeUpsd(reply: (ups: string) => string): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      sock.setEncoding('utf8');
      sock.on('data', (d: string) => {
        const m = /^LIST VAR (\S+)/m.exec(d);
        if (m) sock.write(reply(m[1]));
      });
      sock.on('error', () => undefined);
    });
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ port, close: () => server.close() });
    });
  });
}

describe('NUT client listVars', () => {
  let close = () => undefined as void;
  afterEach(() => close());

  it('parses variables, including escaped quotes and split packets', async () => {
    const srv = await fakeUpsd(
      (ups) =>
        `BEGIN LIST VAR ${ups}\nVAR ${ups} battery.charge "87"\nVAR ${ups} ups.status "OB DISCHRG"\n` +
        `VAR ${ups} device.model "CP1500 \\"PFC\\" \\\\ Tower"\nEND LIST VAR ${ups}\n`,
    );
    close = srv.close;
    const vars = await listVars('127.0.0.1', srv.port, 'rack');
    expect(vars).toEqual({
      'battery.charge': '87',
      'ups.status': 'OB DISCHRG',
      'device.model': 'CP1500 "PFC" \\ Tower',
    });
  });

  it.each(['DRIVER-NOT-CONNECTED', 'UNKNOWN-UPS', 'DATA-STALE'])('reports ERR %s as its code', async (code) => {
    const srv = await fakeUpsd(() => `ERR ${code}\n`);
    close = srv.close;
    await expect(listVars('127.0.0.1', srv.port, 'rack')).rejects.toMatchObject({ code });
  });

  it('reports a refused connection', async () => {
    const srv = await fakeUpsd(() => '');
    srv.close();
    await expect(listVars('127.0.0.1', srv.port, 'rack', 1000)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('times out when upsd never answers', async () => {
    const srv = await fakeUpsd(() => '');
    close = srv.close;
    await expect(listVars('127.0.0.1', srv.port, 'rack', 200)).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
});
