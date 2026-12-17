import { EventEmitter } from 'node:events';
import type { DB } from './db.js';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  upsId: number | null;
  source: string;
  message: string;
}

interface LogRow {
  id: number;
  ts: number;
  level: LogLevel;
  ups_id: number | null;
  source: string;
  message: string;
}

const toEntry = (r: LogRow): LogEntry => ({
  id: r.id,
  ts: r.ts,
  level: r.level,
  upsId: r.ups_id,
  source: r.source,
  message: r.message,
});

/** Application event log: persisted to SQLite and pushed live to connected browsers. */
export class AppLog extends EventEmitter {
  private insert;

  constructor(private db: DB) {
    super();
    this.insert = db.prepare('INSERT INTO logs (ts, level, ups_id, source, message) VALUES (?, ?, ?, ?, ?)');
  }

  write(level: LogLevel, source: string, message: string, upsId: number | null = null): LogEntry {
    const ts = Date.now();
    let id = 0;
    try {
      id = Number(this.insert.run(ts, level, upsId, source, message).lastInsertRowid);
    } catch (err) {
      // A deleted UPS id would violate the FK; keep the message without the link.
      id = Number(this.insert.run(ts, level, null, source, message).lastInsertRowid);
    }
    const entry: LogEntry = { id, ts, level, upsId, source, message };
    const line = `${new Date(ts).toISOString()} [${level}] ${source}: ${message}`;
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
    this.emit('entry', entry);
    return entry;
  }

  info(source: string, message: string, upsId: number | null = null) {
    return this.write('info', source, message, upsId);
  }
  warn(source: string, message: string, upsId: number | null = null) {
    return this.write('warn', source, message, upsId);
  }
  error(source: string, message: string, upsId: number | null = null) {
    return this.write('error', source, message, upsId);
  }

  query(opts: { limit: number; beforeId?: number; upsId?: number; levels?: LogLevel[]; search?: string }): LogEntry[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.beforeId) {
      where.push('id < ?');
      args.push(opts.beforeId);
    }
    if (opts.upsId) {
      where.push('ups_id = ?');
      args.push(opts.upsId);
    }
    if (opts.levels?.length) {
      where.push(`level IN (${opts.levels.map(() => '?').join(',')})`);
      args.push(...opts.levels);
    }
    if (opts.search) {
      where.push("message LIKE ? ESCAPE '\\'");
      args.push(`%${opts.search.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    }
    const sql = `SELECT * FROM logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
    args.push(opts.limit);
    return (this.db.prepare(sql).all(...args) as LogRow[]).map(toEntry);
  }
}
