// Projektsicherung: ein Projekt samt Protokollen, Punkten, Einträgen, Dateien (Fotos, Pläne, PDFs), Mängeln,
// Terminplänen, Kostenverfolgung (inkl. Rechnungs-PDFs) und beteiligten Firmen/Kontakten als eine .tar-Datei.
// Einlesen: nicht mehr vorhandenes/gelöschtes Projekt → Wiederherstellung mit gleichen IDs,
// noch vorhandenes Projekt → Kopie mit neuen IDs. Firmen & Kontakte werden nie überschrieben.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { db, DATA_DIR, FILES_DIR } from './db';
import { authenticate } from './auth';
import { accessibleProjects, applyMutations } from './sync';
import type { Mutation } from '../../shared/src/index';

const FORMAT = 'projektmanagement-projektsicherung';
const filePath = (id: string) => path.join(FILES_DIR, id.slice(0, 2), id);
const kfilePath = (id: string) => path.join(FILES_DIR, 'kosten', id.slice(0, 2), id);
const SAFE = /^[a-zA-Z0-9_-]{4,80}$/;

// ---------------------------------------------------------------- tar (ustar)
function tarHeader(name: string, size: number) {
  const h = Buffer.alloc(512, 0);
  h.write(name.slice(0, 100), 0, 'utf8');
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148);
  h.write('0', 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
const pad = (size: number) => Buffer.alloc((512 - (size % 512)) % 512, 0);

async function* tarStream(entries: { name: string; data?: Buffer; file?: string }[]) {
  for (const e of entries) {
    if (e.data) {
      yield tarHeader(e.name, e.data.length);
      yield e.data;
      yield pad(e.data.length);
    } else if (e.file) {
      let size = 0;
      try {
        size = fs.statSync(e.file).size;
      } catch {
        continue;
      }
      yield tarHeader(e.name, size);
      for await (const chunk of fs.createReadStream(e.file)) yield chunk as Buffer;
      yield pad(size);
    }
  }
  yield Buffer.alloc(1024, 0);
}

/** Einträge einer .tar-Datei lesen (ohne alles in den Speicher zu laden) */
function tarIndex(file: string) {
  const fd = fs.openSync(file, 'r');
  const out: { name: string; offset: number; size: number }[] = [];
  try {
    const total = fs.fstatSync(fd).size;
    let pos = 0;
    const h = Buffer.alloc(512);
    while (pos + 512 <= total) {
      fs.readSync(fd, h, 0, 512, pos);
      if (h.every((b) => b === 0)) break;
      if (h.toString('latin1', 257, 262) !== 'ustar') throw new Error('Keine gültige Projektsicherung (.tar)');
      const name = h.toString('utf8', 0, 100).replace(/\0.*$/, '');
      const size = parseInt(h.toString('latin1', 124, 136).replace(/\0.*$/, '').trim() || '0', 8);
      out.push({ name, offset: pos + 512, size });
      pos += 512 + size + ((512 - (size % 512)) % 512);
    }
  } finally {
    fs.closeSync(fd);
  }
  return out;
}
const readEntry = (file: string, e: { offset: number; size: number }) => {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(e.size);
    fs.readSync(fd, b, 0, e.size, e.offset);
    return b;
  } finally {
    fs.closeSync(fd);
  }
};

// ---------------------------------------------------------------- Inhalt sammeln
function collect(projectId: string) {
  const rows = db.prepare(`SELECT id, type, data FROM records WHERE project_id=? AND deleted=0`).all(projectId) as { id: string; type: string; data: string }[];
  const records = rows.map((r) => JSON.parse(r.data));
  const project = records.find((r) => r.type === 'project');
  if (!project) throw new Error('Projekt nicht gefunden');
  // beteiligte Firmen und Kontakte (Beteiligte, Punkte, Terminplan)
  const contactIds = new Set<string>();
  const companyIds = new Set<string>();
  for (const p of project.participants || []) contactIds.add(p.contactId);
  for (const r of records) {
    if (r.type === 'item') {
      if (r.companyId) companyIds.add(r.companyId);
      if (r.responsibleId) contactIds.add(r.responsibleId);
      for (const o of r.observerIds || []) (contactIds.add(o), companyIds.add(o));
    }
    if (r.type === 'protocol') for (const a of r.attendees || []) contactIds.add(a.contactId);
    if (r.type === 'task' && r.companyId) companyIds.add(r.companyId);
  }
  const globals: any[] = [];
  const getRec = db.prepare(`SELECT data FROM records WHERE id=? AND deleted=0`);
  for (const id of contactIds) {
    const r = getRec.get(id) as any;
    if (!r) continue;
    const c = JSON.parse(r.data);
    if (c.type !== 'contact') continue;
    globals.push(c);
    if (c.companyId) companyIds.add(c.companyId);
  }
  for (const id of companyIds) {
    const r = getRec.get(id) as any;
    if (r && JSON.parse(r.data).type === 'company') globals.push(JSON.parse(r.data));
  }
  // Kostenverfolgung dieses Projekts
  const kosten = (db.prepare(`SELECT id, kind, data FROM kosten WHERE kind='project' AND deleted=0`).all() as any[])
    .map((k) => ({ id: k.id, kind: k.kind, data: JSON.parse(k.data) }))
    .filter((k) => k.data?.meta?.pwProjectId === projectId);
  // Rechnungs-PDFs u.a. der Kostenverfolgung: alle IDs im Dokument, zu denen eine Datei existiert
  const kfiles = new Set<string>();
  const walk = (v: any) => {
    if (typeof v === 'string') {
      if (SAFE.test(v) && fs.existsSync(kfilePath(v))) kfiles.add(v);
    } else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
  };
  kosten.forEach((k) => walk(k.data));
  const files = records.filter((r) => r.type === 'file').map((r) => r.id as string);
  return { project, records, globals, kosten, files, kfiles: [...kfiles] };
}

// ---------------------------------------------------------------- Einlesen
function restore(file: string, user: any, device?: string) {
  const idx = tarIndex(file);
  const get = (n: string) => idx.find((e) => e.name === n);
  const man = get('manifest.json');
  if (!man) throw new Error('Keine Projektsicherung (manifest.json fehlt)');
  const manifest = JSON.parse(readEntry(file, man).toString('utf8'));
  if (manifest.format !== FORMAT) throw new Error('Unbekanntes Dateiformat');
  const records: any[] = JSON.parse(readEntry(file, get('records.json')!).toString('utf8'));
  const globals: any[] = get('globals.json') ? JSON.parse(readEntry(file, get('globals.json')!).toString('utf8')) : [];
  const kosten: any[] = get('kosten.json') ? JSON.parse(readEntry(file, get('kosten.json')!).toString('utf8')) : [];
  const project = records.find((r) => r.type === 'project');
  if (!project) throw new Error('Projekt fehlt in der Sicherung');

  const exists = db.prepare(`SELECT deleted FROM records WHERE id=?`).get(project.id) as any;
  const copy = !!exists && !exists.deleted;
  // Kopie: alle projektbezogenen IDs neu vergeben (Firmen/Kontakte bleiben)
  const map = new Map<string, string>();
  if (copy) {
    for (const r of records) map.set(r.id, crypto.randomUUID());
    for (const k of kosten) map.set(k.id, crypto.randomUUID());
  }
  const remap = (v: any): any => {
    if (!copy) return v;
    if (typeof v === 'string') return map.get(v) ?? v;
    if (Array.isArray(v)) return v.map(remap);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x)]));
    return v;
  };

  // Dateien zuerst (Fotos, Pläne, PDFs) – Inhalte sind unveränderlich
  let nFiles = 0;
  for (const e of idx) {
    const m = /^(files|kfiles)\/([a-zA-Z0-9_-]{4,80})$/.exec(e.name);
    if (!m) continue;
    const id = m[1] === 'files' ? remap(m[2]) : m[2];
    const dest = m[1] === 'files' ? filePath(id) : kfilePath(id);
    if (fs.existsSync(dest)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const fd = fs.openSync(file, 'r');
    try {
      const out = fs.openSync(dest + '.tmp', 'w');
      const buf = Buffer.alloc(1024 * 1024);
      let done = 0;
      while (done < e.size) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, e.size - done), e.offset + done);
        fs.writeSync(out, buf, 0, n);
        done += n;
      }
      fs.closeSync(out);
      fs.renameSync(dest + '.tmp', dest);
      nFiles++;
    } finally {
      fs.closeSync(fd);
    }
  }

  const now = new Date().toISOString();
  const strip = (r: any) => {
    const { id, type, rev, ...rest } = r;
    void rev;
    return { id, type, rest };
  };
  const muts: Mutation[] = [];
  // Firmen und Kontakte: nur wenn nicht (mehr) vorhanden
  const getRow = db.prepare(`SELECT deleted, rev FROM records WHERE id=?`);
  let nGlobals = 0;
  for (const g of [...globals.filter((x) => x.type === 'company'), ...globals.filter((x) => x.type === 'contact')]) {
    const cur = getRow.get(g.id) as any;
    if (cur && !cur.deleted) continue;
    const { id, type, rest } = strip(g);
    muts.push({ mid: crypto.randomUUID(), id, type, projectId: null, baseRev: cur?.rev || 0, set: { ...rest, deleted: false }, ts: now });
    nGlobals++;
  }
  // Projekt zuerst, dann der Rest
  const ordered = [project, ...records.filter((r) => r !== project)];
  for (const r0 of ordered) {
    const r = remap(r0);
    const { id, type, rest } = strip(r);
    const cur = getRow.get(id) as any;
    if (type === 'project') {
      if (copy) rest.name = `${rest.name} (Kopie)`;
      rest.archived = false;
      if (!(rest.memberUserIds || []).includes(user.id)) rest.memberUserIds = [...(rest.memberUserIds || []), user.id];
    }
    muts.push({ mid: crypto.randomUUID(), id, type, projectId: type === 'project' ? id : rest.projectId, baseRev: cur?.rev || 0, set: { ...rest, deleted: false }, ts: now });
  }
  const res = applyMutations(user, device, muts, { skipLock: true });
  if (res.rejected.length) throw new Error(`${res.rejected.length} Datensätze abgelehnt: ${res.rejected[0].reason}`);

  // Kostenverfolgung
  let nKosten = 0;
  for (const k0 of kosten) {
    const k = { ...k0, id: remap(k0.id), data: remap(k0.data) };
    k.data.meta = { ...(k.data.meta || {}), pwProjectId: remap(project.id) };
    if (copy && k.data.meta.projekt) k.data.meta.projekt = `${k.data.meta.projekt} (Kopie)`;
    if (k.data.id) k.data.id = k.id;
    const cur = db.prepare(`SELECT rev, deleted FROM kosten WHERE id=?`).get(k.id) as any;
    if (cur && !cur.deleted) continue;
    if (cur) db.prepare(`UPDATE kosten SET data=?, rev=rev+1, deleted=0, updated_at=?, updated_by=? WHERE id=?`).run(JSON.stringify(k.data), now, user.name, k.id);
    else
      db.prepare(`INSERT INTO kosten(id,kind,data,rev,deleted,owner,access,updated_at,updated_by,created_at) VALUES(?,?,?,1,0,?,'[]',?,?,?)`).run(k.id, k.kind || 'project', JSON.stringify(k.data), user.id, now, user.name, now);
    nKosten++;
  }
  return {
    projectId: remap(project.id) as string,
    name: copy ? `${project.name} (Kopie)` : project.name,
    mode: copy ? 'kopie' : exists ? 'wiederhergestellt' : 'neu',
    records: records.length,
    files: nFiles,
    contacts: nGlobals,
    kosten: nKosten,
    createdAt: manifest.createdAt,
  };
}

export function projectBackupRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', authenticate);
    r.addContentTypeParser('application/x-tar', (_req, payload, done) => done(null, payload));

    r.get('/api/projects/:id/backup', async (req, reply) => {
      const { id } = req.params as any;
      if (!accessibleProjects(req.user!).has(id)) return reply.code(403).send({ error: 'Kein Zugriff' });
      let c: ReturnType<typeof collect>;
      try {
        c = collect(id);
      } catch (e: any) {
        return reply.code(404).send({ error: e.message });
      }
      const manifest = {
        format: FORMAT,
        version: 1,
        app: process.env.APP_VERSION || 'dev',
        createdAt: new Date().toISOString(),
        createdBy: req.user!.name,
        project: { id: c.project.id, number: c.project.number, name: c.project.name },
        counts: { records: c.records.length, files: c.files.length, kosten: c.kosten.length, kfiles: c.kfiles.length, contacts: c.globals.length },
      };
      const entries = [
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 1)) },
        { name: 'records.json', data: Buffer.from(JSON.stringify(c.records)) },
        { name: 'globals.json', data: Buffer.from(JSON.stringify(c.globals)) },
        { name: 'kosten.json', data: Buffer.from(JSON.stringify(c.kosten)) },
        ...c.files.map((f) => ({ name: `files/${f}`, file: filePath(f) })),
        ...c.kfiles.map((f) => ({ name: `kfiles/${f}`, file: kfilePath(f) })),
      ];
      const safe = `${c.project.number ? c.project.number + '_' : ''}${c.project.name}`.replace(/[^\wäöüÄÖÜß.-]+/g, '_').slice(0, 80);
      const fname = `Projektsicherung_${safe}_${new Date().toISOString().slice(0, 10)}.tar`;
      reply.header('Content-Type', 'application/x-tar');
      reply.header('Content-Disposition', `attachment; filename="${fname.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(fname)}`);
      return reply.send(Readable.from(tarStream(entries)));
    });

    r.post('/api/projects/restore', { bodyLimit: 8 * 1024 * 1024 * 1024 }, async (req, reply) => {
      const tmpDir = path.join(DATA_DIR, 'tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmp = path.join(tmpDir, `restore-${crypto.randomUUID()}.tar`);
      try {
        await pipeline(req.body as any, fs.createWriteStream(tmp));
        return restore(tmp, req.user!, req.device);
      } catch (e: any) {
        return reply.code(400).send({ error: e.message || String(e) });
      } finally {
        fs.rm(tmp, { force: true }, () => {});
      }
    });
  });
}
