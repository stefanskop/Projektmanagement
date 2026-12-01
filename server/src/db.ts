import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const FILES_DIR = path.join(DATA_DIR, 'files');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
fs.mkdirSync(FILES_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'protokollwesen.db'));
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

// Versionierte Datenbank-Umstellungen. NIE bestehende Schritte ändern – nur neue anhängen.
const MIGRATIONS: string[] = [
  // 1: Grundgerüst
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'mitarbeiter',
    pw_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE tokens (
    hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device TEXT,
    created_at TEXT NOT NULL,
    last_seen TEXT,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE records (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    project_id TEXT,
    data TEXT NOT NULL,
    rev INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  );
  CREATE INDEX records_rev ON records(rev);
  CREATE INDEX records_project ON records(project_id);
  CREATE TABLE changes (
    rev INTEGER PRIMARY KEY AUTOINCREMENT,
    record_id TEXT NOT NULL,
    fields TEXT NOT NULL,
    user_id TEXT,
    device TEXT,
    ts TEXT NOT NULL
  );
  CREATE INDEX changes_record ON changes(record_id, rev);
  CREATE TABLE mutations (mid TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
  CREATE TABLE server_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // 2: Kostenverfolgung Hochbau (ganze Projekte als JSON-Dokument, mit Versionsnummer)
  `
  CREATE TABLE kosten (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    data TEXT NOT NULL,
    rev INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    owner TEXT,
    access TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE kosten_history (
    id TEXT NOT NULL,
    rev INTEGER NOT NULL,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    PRIMARY KEY (id, rev)
  );
  `,
  // 3: Gesendete E-Mails, persönliche Links mit Lesenachweis
  `
  CREATE TABLE mails (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    protocol_id TEXT,
    kind TEXT NOT NULL DEFAULT 'sonstiges',
    mode TEXT NOT NULL DEFAULT 'anhang',
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    files TEXT NOT NULL DEFAULT '[]',
    recipients TEXT NOT NULL DEFAULT '[]',
    sent_by TEXT,
    sent_by_name TEXT,
    created_at TEXT NOT NULL,
    error TEXT
  );
  CREATE INDEX mails_project ON mails(project_id, created_at);
  CREATE TABLE shares (
    token TEXT PRIMARY KEY,
    mail_id TEXT,
    file_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    recipient TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX shares_mail ON shares(mail_id);
  CREATE TABLE share_access (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL,
    ts TEXT NOT NULL,
    ip TEXT,
    ua TEXT
  );
  CREATE INDEX share_access_token ON share_access(token);
  `,
  // 4: Zwei-Faktor-Anmeldung (TOTP), Geräte, Anmeldeprotokoll
  `
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN totp_pending TEXT;
  ALTER TABLE users ADD COLUMN totp_recovery TEXT;
  ALTER TABLE users ADD COLUMN totp_last INTEGER;
  ALTER TABLE tokens ADD COLUMN ip TEXT;
  ALTER TABLE tokens ADD COLUMN ua TEXT;
  ALTER TABLE tokens ADD COLUMN mfa INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE login_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    email TEXT,
    user_id TEXT,
    ip TEXT,
    ua TEXT,
    ok INTEGER NOT NULL,
    info TEXT
  );
  CREATE INDEX login_log_ts ON login_log(ts);
  `,
];

export function migrate() {
  db.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const row = db.prepare(`SELECT value FROM meta WHERE key='schema'`).get() as { value: string } | undefined;
  let v = row ? parseInt(row.value, 10) : 0;
  while (v < MIGRATIONS.length) {
    const sql = MIGRATIONS[v];
    db.transaction(() => {
      db.exec(sql);
      db.prepare(`INSERT INTO meta(key,value) VALUES('schema',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(String(v + 1));
    })();
    v++;
    console.log(`[db] Umstellung auf Schema ${v} durchgeführt`);
  }
}

export function getServerSetting<T>(key: string, fallback: T): T {
  const r = db.prepare(`SELECT value FROM server_settings WHERE key=?`).get(key) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as T) : fallback;
}
export function setServerSetting(key: string, value: unknown) {
  db.prepare(`INSERT INTO server_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(key, JSON.stringify(value));
}

/**
 * Automatische Sicherung der Datenbank (Protokolle, Kontakte, Pläne, Mängel UND Kostenverfolgung):
 *  - stündlich: die letzten 48 Stände (backups/stuendlich)
 *  - täglich:   die letzten 90 Tage   (backups/taeglich)
 * Dateien (Fotos, Pläne, PDFs, Rechnungen) liegen unter files/ und werden nie überschrieben oder gelöscht.
 * Zusätzlich empfohlen: Hyper Backup des gesamten Datenordners auf ein zweites Medium.
 */
export const BACKUP_KINDS = { stuendlich: 48, taeglich: 90, manuell: 20 } as const;
export type BackupKind = keyof typeof BACKUP_KINDS;

export function backupNow(kind: BackupKind, stamp?: string) {
  const dir = path.join(BACKUP_DIR, kind);
  fs.mkdirSync(dir, { recursive: true });
  const st = stamp || new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const target = path.join(dir, `projektmanagement-${st}.db`);
  if (fs.existsSync(target)) return null;
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - BACKUP_KINDS[kind]))) fs.unlinkSync(path.join(dir, f));
  return target;
}

export function listBackups() {
  const out: Record<string, { name: string; size: number; time: string }[]> = {};
  for (const kind of Object.keys(BACKUP_KINDS)) {
    const dir = path.join(BACKUP_DIR, kind);
    out[kind] = fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((f) => f.endsWith('.db'))
          .sort()
          .reverse()
          .map((f) => {
            const st = fs.statSync(path.join(dir, f));
            return { name: f, size: st.size, time: st.mtime.toISOString() };
          })
      : [];
  }
  return out;
}

export function scheduleBackups() {
  const run = () => {
    try {
      const now = new Date();
      const hour = now.toISOString().slice(0, 13).replace('T', '-');
      if (backupNow('stuendlich', hour)) console.log(`[backup] stündlich ${hour}`);
      if (backupNow('taeglich', now.toISOString().slice(0, 10))) console.log(`[backup] täglich ${now.toISOString().slice(0, 10)}`);
      // alte Sicherungen aus früheren Versionen (Hauptordner) nach 30 Tagen entfernen
      for (const f of fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db'))) {
        const p = path.join(BACKUP_DIR, f);
        if (Date.now() - fs.statSync(p).mtimeMs > 30 * 86400_000) fs.unlinkSync(p);
      }
    } catch (e) {
      console.error('[backup] fehlgeschlagen', e);
    }
  };
  setTimeout(run, 30_000);
  setInterval(run, 10 * 60_000); // alle 10 Minuten prüfen, je Stunde/Tag höchstens eine Sicherung
}

// Umstellungen sofort beim Laden ausführen (vor allen vorbereiteten Abfragen)
migrate();
