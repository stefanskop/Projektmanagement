import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db, scheduleBackups } from './db';
import { authRoutes, ensureAdmin } from './auth';
import { syncRoutes, ensureSettings } from './sync';
import { fileRoutes } from './files';
import { mailRoutes } from './mail';
import { kostenRoutes } from './kosten';
import { companyRoutes } from './companies';
import { backupRoutes } from './backup';
import { lookupRoutes } from './lookup';
import { projectBackupRoutes } from './projectbackup';
import { aiRoutes } from './ai';
import { aiRechnungRoutes } from './airechnung';
import { ksvRoutes, scheduleKsv } from './ksv';


ensureAdmin();
ensureSettings();
scheduleBackups();
scheduleKsv();

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' }, bodyLimit: 10 * 1024 * 1024, trustProxy: true });

app.get('/api/health', async () => ({ ok: true, version: process.env.APP_VERSION || 'dev', time: new Date().toISOString() }));
authRoutes(app);
syncRoutes(app);
fileRoutes(app);
mailRoutes(app);
kostenRoutes(app);
companyRoutes(app);
backupRoutes(app);
lookupRoutes(app);
projectBackupRoutes(app);
aiRoutes(app);
aiRechnungRoutes(app);
ksvRoutes(app);

// Web-App ausliefern
const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = [process.env.CLIENT_DIR, path.resolve(here, '../../client/dist'), path.resolve(here, '../client')].find((d) => d && fs.existsSync(d));
if (clientDir) {
  app.register(fastifyStatic, {
    root: clientDir,
    setHeaders: (res, p) => {
      if (p.endsWith('index.html') || p.endsWith('sw.js') || p.endsWith('kosten-sync.js') || p.endsWith('kosten-ki.js')) res.setHeader('Cache-Control', 'no-cache');
    },
  });
  // Kostenverfolgung: /kosten → /kosten/
  app.get('/kosten', (_req, reply) => reply.redirect('/kosten/'));
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Nicht gefunden' });
    if (req.url.startsWith('/kosten/')) return reply.sendFile('kosten/index.html');
    return reply.sendFile('index.html');
  });
}

const port = parseInt(process.env.PORT || '8080', 10);
app.listen({ port, host: '0.0.0.0' }).then(() => console.log(`Projektmanagement läuft auf Port ${port}`));

/**
 * Sauber beenden bei SIGTERM/SIGINT (docker stop, Synology Container Manager „Stoppen“).
 * Als PID 1 im Container ignoriert Node diese Signale sonst – der Container ließe sich nur per Kill beenden.
 * Verbindungen werden getrennt und die Datenbank geschlossen; nach 8 Sekunden wird hart beendet.
 */
let beendet = false;
const beenden = (signal: string) => {
  if (beendet) return;
  beendet = true;
  console.log(`${signal} empfangen – Projektmanagement wird beendet`);
  setTimeout(() => process.exit(0), 8000).unref();
  app.server.closeAllConnections?.();
  app.close()
    .then(() => { try { db.close(); } catch { /* bereits geschlossen */ } })
    .catch((e) => console.error(e))
    .finally(() => process.exit(0));
};
process.on('SIGTERM', () => beenden('SIGTERM'));
process.on('SIGINT', () => beenden('SIGINT'));
