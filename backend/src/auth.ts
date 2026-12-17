import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from './config.js';
import type { DB } from './db.js';
import type { AppLog } from './log.js';

const scrypt = promisify(crypto.scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
export const SESSION_COOKIE = 'upsman_session';

export interface SessionUser {
  id: number;
  username: string;
  mustChangePassword: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** First start: create admin/admin, which must be changed at first login. */
export async function ensureDefaultAdmin(db: DB, log: AppLog) {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  if (count > 0) return;
  db.prepare(
    'INSERT INTO users (username, password_hash, must_change_password, created_at) VALUES (?, ?, 1, ?)',
  ).run('admin', await hashPassword('admin'), Date.now());
  log.warn('auth', 'Created default user admin/admin. The password must be changed at first login.');
}

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  must_change_password: number;
}

export class Sessions {
  constructor(private db: DB) {}

  create(userId: number): string {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(token), userId, now, now + config.sessionDays * 86_400_000);
    return token;
  }

  lookup(token: string | undefined): SessionUser | null {
    if (!token) return null;
    const row = this.db
      .prepare(
        `SELECT u.id, u.username, u.must_change_password FROM sessions s
         JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(sha256(token), Date.now()) as Omit<UserRow, 'password_hash'> | undefined;
    if (!row) return null;
    return { id: row.id, username: row.username, mustChangePassword: row.must_change_password === 1 };
  }

  destroy(token: string) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }

  destroyAllForUser(userId: number, exceptToken?: string) {
    if (exceptToken) {
      this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, sha256(exceptToken));
    } else {
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
  }

  pruneExpired(): number {
    return this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now()).changes;
  }
}

/** Simple in-memory brute-force protection for the login endpoint. */
class LoginLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private max = 10,
    private windowMs = 5 * 60_000,
  ) {}
  blocked(key: string): boolean {
    const h = this.hits.get(key);
    return !!h && h.resetAt > Date.now() && h.count >= this.max;
  }
  fail(key: string) {
    const now = Date.now();
    // Forget expired entries so the map cannot grow without bound
    if (this.hits.size > 1000) {
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    }
    const h = this.hits.get(key);
    if (!h || h.resetAt <= now) this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
    else h.count++;
  }
  reset(key: string) {
    this.hits.delete(key);
  }
}

/** Routes reachable without a session. */
const PUBLIC_PATHS = new Set(['/api/auth/login', '/api/health']);
/** Routes reachable while a password change is still pending. */
const PENDING_CHANGE_PATHS = new Set(['/api/auth/me', '/api/auth/logout', '/api/auth/change-password']);

const loginSchema = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(256) });
const changeSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8, 'Password must be at least 8 characters').max(256),
  newUsername: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[A-Za-z0-9_.-]+$/, 'Username may contain letters, numbers, . _ -')
    .optional(),
});

export function registerAuth(
  app: FastifyInstance,
  db: DB,
  log: AppLog,
  sessions: Sessions,
  /** Called after sessions are removed, so live connections of ended sessions can be closed. */
  onSessionsChanged: () => void = () => undefined,
) {
  const limiter = new LoginLimiter();

  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const urlPath = req.url.split('?')[0];
    const isApi = urlPath.startsWith('/api/') || urlPath === '/ws';
    if (!isApi) return; // static UI files
    req.user = sessions.lookup(req.cookies[SESSION_COOKIE]);
    if (PUBLIC_PATHS.has(urlPath)) return;
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    if (req.user.mustChangePassword && !PENDING_CHANGE_PATHS.has(urlPath)) {
      return reply.code(403).send({ error: 'password_change_required' });
    }
  });

  const setCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      maxAge: config.sessionDays * 86_400,
    });

  app.post('/api/auth/login', async (req, reply) => {
    const body = loginSchema.parse(req.body);
    const key = req.ip;
    if (limiter.blocked(key)) {
      return reply.code(429).send({ error: 'Too many failed attempts. Try again in a few minutes.' });
    }
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(body.username) as UserRow | undefined;
    if (!user || !(await verifyPassword(body.password, user.password_hash))) {
      limiter.fail(key);
      log.warn('auth', `Failed login for "${body.username.slice(0, 64)}" from ${req.ip}`);
      return reply.code(401).send({ error: 'Invalid username or password' });
    }
    limiter.reset(key);
    setCookie(reply, sessions.create(user.id));
    log.info('auth', `User ${user.username} logged in from ${req.ip}`);
    return { id: user.id, username: user.username, mustChangePassword: user.must_change_password === 1 };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) sessions.destroy(token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    onSessionsChanged();
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => req.user);

  app.post('/api/auth/change-password', async (req, reply) => {
    const body = changeSchema.parse(req.body);
    const me = req.user!;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(me.id) as UserRow;
    if (!(await verifyPassword(body.currentPassword, user.password_hash))) {
      return reply.code(400).send({ error: 'Current password is incorrect' });
    }
    if (body.newPassword === body.currentPassword) {
      return reply.code(400).send({ error: 'New password must be different from the current one' });
    }
    if (body.newPassword.toLowerCase() === 'admin' || body.newPassword.toLowerCase() === 'password') {
      return reply.code(400).send({ error: 'Choose a less obvious password' });
    }
    const username = body.newUsername ?? user.username;
    const taken = db
      .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
      .get(username, user.id) as { id: number } | undefined;
    if (taken) return reply.code(400).send({ error: 'That username is already taken' });

    db.prepare('UPDATE users SET username = ?, password_hash = ?, must_change_password = 0 WHERE id = ?').run(
      username,
      await hashPassword(body.newPassword),
      user.id,
    );
    // Sign out every other session of this user.
    sessions.destroyAllForUser(user.id, req.cookies[SESSION_COOKIE]);
    onSessionsChanged();
    log.info(
      'auth',
      username !== user.username
        ? `User ${user.username} renamed to ${username} and changed password`
        : `User ${username} changed password`,
    );
    return { id: user.id, username, mustChangePassword: false };
  });
}
