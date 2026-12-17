import net from 'node:net';

/** Error reported by upsd (ERR <code>) or a connection failure (code = errno). */
export class NutError extends Error {
  constructor(
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

const unescape = (s: string) => s.replace(/\\(.)/g, '$1');
const VAR_RE = /^VAR \S+ (\S+) "((?:[^"\\]|\\.)*)"$/;

/**
 * Read every variable of one UPS from upsd using the NUT network protocol
 * (`LIST VAR <ups>`). One short-lived connection per call keeps it simple and
 * self-healing when upsd restarts.
 */
export function listVars(host: string, port: number, ups: string, timeoutMs = 4000): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    const vars: Record<string, string> = {};
    let buf = '';
    let done = false;

    const finish = (err: Error | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!sock.destroyed) {
        sock.end('LOGOUT\n');
        sock.destroy();
      }
      if (err) reject(err);
      else resolve(vars);
    };

    const timer = setTimeout(() => finish(new NutError('TIMEOUT', `upsd did not answer within ${timeoutMs} ms`)), timeoutMs);

    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(`LIST VAR ${ups}\n`));
    sock.on('error', (e: NodeJS.ErrnoException) => finish(new NutError(e.code ?? 'ECONN', e.message)));
    sock.on('close', () => finish(new NutError('CLOSED', 'upsd closed the connection')));
    sock.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (line.startsWith('ERR ')) {
          const code = line.slice(4).trim();
          return finish(new NutError(code, nutErrorText(code)));
        }
        if (line.startsWith('END LIST VAR')) return finish(null);
        const m = VAR_RE.exec(line);
        if (m) vars[m[1]] = unescape(m[2]);
      }
    });
  });
}

export function nutErrorText(code: string): string {
  switch (code) {
    case 'DRIVER-NOT-CONNECTED':
      return 'NUT driver is not connected to the UPS (check the USB cable)';
    case 'DATA-STALE':
      return 'UPS data is stale (driver stopped receiving updates)';
    case 'UNKNOWN-UPS':
      return 'UPS is not configured in NUT yet';
    case 'ECONNREFUSED':
      return 'NUT server is not running';
    default:
      return `NUT error: ${code}`;
  }
}
