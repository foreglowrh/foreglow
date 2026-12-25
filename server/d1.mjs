// A small D1-compatible layer over node:sqlite, so the engine runs on a plain Node server.
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args.map((a) => (a === undefined ? null : typeof a === 'boolean' ? Number(a) : a))); }
  exec() {
    const s = this.db.prepare(this.sql);
    if (s.columns().length) return { results: s.all(...this.args).map((r) => ({ ...r })), success: true, meta: { changes: 0 } };
    const r = s.run(...this.args);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async all() { return this.exec(); }
  async run() { return this.exec(); }
  async first(col) { const r = this.exec().results[0] ?? null; return col && r ? r[col] : r; }
}

export function openD1(file, migrations, schema = '') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY)');
  const done = new Set(db.prepare('SELECT name FROM _migrations').all().map((r) => r.name));
  for (const f of readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    tx(db, () => { db.exec(readFileSync(join(migrations, f), 'utf8')); db.prepare('INSERT INTO _migrations VALUES (?)').run(f); });
  }
  if (schema) db.exec(schema);
  return {
    prepare: (sql) => new Stmt(db, sql),
    batch: async (stmts) => tx(db, () => stmts.map((s) => s.exec())),
    close: () => db.close(),
  };
}

function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
