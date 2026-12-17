import Database from 'better-sqlite3';

export type DB = Database.Database;

/** Each entry upgrades the schema by one version (PRAGMA user_version). Never edit a shipped entry. */
const migrations: string[] = [
  /* v1 */ `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE ups (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    driver TEXT NOT NULL,
    vendor_id TEXT,
    product_id TEXT,
    serial TEXT,
    bus TEXT,
    extra_options TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE readings (
    ups_id INTEGER NOT NULL REFERENCES ups(id) ON DELETE CASCADE,
    ts INTEGER NOT NULL,
    status TEXT,
    charge REAL,
    runtime REAL,
    load REAL,
    input_voltage REAL,
    output_voltage REAL,
    battery_voltage REAL,
    output_current REAL
  );
  CREATE INDEX readings_ups_ts ON readings(ups_id, ts);
  CREATE INDEX readings_ts ON readings(ts);
  CREATE TABLE logs (
    id INTEGER PRIMARY KEY,
    ts INTEGER NOT NULL,
    level TEXT NOT NULL,
    ups_id INTEGER REFERENCES ups(id) ON DELETE SET NULL,
    source TEXT NOT NULL,
    message TEXT NOT NULL
  );
  CREATE INDEX logs_ts ON logs(ts);
  `,
  /* v2: scripts and staged power plans (M2) */ `
  CREATE TABLE scripts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    timeout_sec INTEGER NOT NULL DEFAULT 120,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE stages (
    id INTEGER PRIMARY KEY,
    ups_id INTEGER NOT NULL REFERENCES ups(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('shutdown', 'restore')),
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    parallel INTEGER NOT NULL DEFAULT 0,
    charge_below REAL,
    runtime_below_sec INTEGER,
    on_battery_sec INTEGER,
    on_low_battery INTEGER NOT NULL DEFAULT 0,
    charge_above REAL,
    delay_sec INTEGER NOT NULL DEFAULT 0,
    only_if_shutdown INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX stages_ups ON stages(ups_id, kind, position);
  CREATE TABLE stage_scripts (
    stage_id INTEGER NOT NULL REFERENCES stages(id) ON DELETE CASCADE,
    script_id INTEGER NOT NULL REFERENCES scripts(id) ON DELETE RESTRICT,
    position INTEGER NOT NULL,
    PRIMARY KEY (stage_id, script_id)
  );
  CREATE TABLE script_runs (
    id INTEGER PRIMARY KEY,
    script_id INTEGER REFERENCES scripts(id) ON DELETE SET NULL,
    script_name TEXT NOT NULL,
    stage_id INTEGER REFERENCES stages(id) ON DELETE SET NULL,
    stage_name TEXT,
    ups_id INTEGER REFERENCES ups(id) ON DELETE SET NULL,
    trigger TEXT NOT NULL,
    status TEXT NOT NULL,
    exit_code INTEGER,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    output TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX script_runs_started ON script_runs(started_at);
  `,
  /* v3: identify identical UPS units by the physical USB port they are plugged into */ `
  ALTER TABLE ups ADD COLUMN usb_port TEXT;
  `,
];

export function openDb(file: string): DB {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db: DB) {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < migrations.length; v++) {
    db.transaction(() => {
      db.exec(migrations[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}
