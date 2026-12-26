// One consistent copy of the database and the signing seed a day, newest 7 kept.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, copyFileSync, readdirSync, rmSync, existsSync, chmodSync } from 'node:fs';
const from = process.env.DATA_DIR ?? '/var/lib/foreglow', to = process.env.BACKUP_DIR ?? '/opt/backups/foreglow';
mkdirSync(to, { recursive: true, mode: 0o700 });
const file = `${to}/signs-${new Date().toISOString().slice(0, 10)}.sqlite`;
rmSync(file, { force: true });
const db = new DatabaseSync(`${from}/signs.sqlite`); db.exec(`VACUUM INTO '${file}'`); db.close(); chmodSync(file, 0o600);
for (const f of ['pq-seed', 'push-keys.json']) if (existsSync(`${from}/${f}`)) { copyFileSync(`${from}/${f}`, `${to}/${f}`); chmodSync(`${to}/${f}`, 0o600); }
for (const f of readdirSync(to).filter((f) => /^signs-\d{4}-\d\d-\d\d\.sqlite$/.test(f)).sort().slice(0, -7)) rmSync(`${to}/${f}`);
