// Übersicht und manuelles Auslösen der automatischen Sicherungen (nur Administratoren)
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, FILES_DIR, BACKUP_DIR, BACKUP_KINDS, backupNow, listBackups, type BackupKind } from './db';
import { authenticate, requireAdmin } from './auth';

let filesSize = { bytes: 0, count: 0, at: 0 };
function dirSize(dir: string) {
  let bytes = 0;
  let count = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        bytes += fs.statSync(p).size;
        count++;
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return { bytes, count };
}

export function backupRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', authenticate);
    r.addHook('preHandler', requireAdmin);

    r.get('/api/admin/backups', async () => {
      if (Date.now() - filesSize.at > 10 * 60_000) filesSize = { ...dirSize(FILES_DIR), at: Date.now() };
      const dbFile = path.join(DATA_DIR, 'protokollwesen.db');
      const counts = db.prepare(`SELECT type, COUNT(*) n FROM records WHERE deleted=0 GROUP BY type`).all() as { type: string; n: number }[];
      const kosten = (db.prepare(`SELECT COUNT(*) n FROM kosten WHERE deleted=0 AND kind='project'`).get() as { n: number }).n;
      return {
        dataDir: DATA_DIR,
        dbSize: fs.existsSync(dbFile) ? fs.statSync(dbFile).size : 0,
        files: filesSize,
        counts: Object.fromEntries(counts.map((c) => [c.type, c.n])),
        kostenProjekte: kosten,
        keep: BACKUP_KINDS,
        backups: listBackups(),
      };
    });

    r.post('/api/admin/backups', async () => {
      const t = backupNow('manuell');
      return { ok: true, file: t && path.basename(t) };
    });

    r.get('/api/admin/backups/:kind/:name', async (req, reply) => {
      const { kind, name } = req.params as { kind: BackupKind; name: string };
      if (!(kind in BACKUP_KINDS) || !/^[\w.-]+\.db$/.test(name)) return reply.code(400).send({ error: 'Ungültig' });
      const p = path.join(BACKUP_DIR, kind, name);
      if (!fs.existsSync(p)) return reply.code(404).send({ error: 'Nicht gefunden' });
      reply.header('Content-Type', 'application/octet-stream');
      reply.header('Content-Disposition', `attachment; filename="${name}"`);
      return reply.send(fs.createReadStream(p));
    });
  });
}
