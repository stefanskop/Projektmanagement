import type { FastifyInstance } from 'fastify';
import nodemailer from 'nodemailer';
import fs from 'node:fs';
import path from 'node:path';
import { getServerSetting, setServerSetting, FILES_DIR, db } from './db';
import crypto from 'node:crypto';
import { authenticate, requireAdmin } from './auth';
import { accessibleProjects } from './sync';

interface Smtp {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string; // "Skop Bauconsulting GmbH <office@skop-bauconsulting.at>"
  bccSelf: boolean;
  /** öffentliche Adresse für Links in E-Mails, z.B. https://skop-bauconsulting.synology.me:8443 */
  publicUrl?: string;
}

// Vorgabe: Internex (SSL/TLS zwingend, Benutzer = vollständige E-Mail-Adresse)
const DEFAULT_SMTP: Smtp = { host: 'mti62028113.secure-node.com', port: 465, secure: true, user: 'office@skop-bauconsulting.at', password: '', from: 'Skop Bauconsulting GmbH <office@skop-bauconsulting.at>', bccSelf: true };

/** Absender immer gültig: „Firma <adresse>“ – leeres Feld → Benutzername des Postfachs */
function sender(s: Smtp) {
  const addr = (/<([^>]+)>/.exec(s.from || '')?.[1] || (/@/.test(s.from || '') ? s.from : '') || s.user || '').trim();
  let name = (s.from || '').replace(/<[^>]*>/, '').replace(/"/g, '').trim();
  if (!name || name.includes('@')) {
    try {
      const row = db.prepare(`SELECT data FROM records WHERE id='settings'`).get() as { data: string } | undefined;
      name = (row && JSON.parse(row.data).companyName) || '';
    } catch {}
  }
  return { addr, from: name ? { name, address: addr } : addr };
}

function transport(s: Smtp) {
  return nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: s.user && s.password ? { user: s.user, pass: s.password } : undefined });
}

export function mailRoutes(app: FastifyInstance) {
  // Öffentlicher, persönlicher Link: Datei anzeigen und Aufruf protokollieren (ohne Anmeldung)
  app.get('/d/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const sh = /^[A-Za-z0-9_-]{16,64}$/.test(token) ? (db.prepare(`SELECT * FROM shares WHERE token=?`).get(token) as any) : null;
    const p = sh && path.join(FILES_DIR, String(sh.file_id).slice(0, 2), sh.file_id);
    if (!sh || !fs.existsSync(p)) return reply.code(404).type('text/html; charset=utf-8').send('<p style="font-family:sans-serif">Dieser Link ist ungültig oder das Dokument wurde entfernt.</p>');
    db.prepare(`INSERT INTO share_access(token, ts, ip, ua) VALUES(?,?,?,?)`).run(token, new Date().toISOString(), req.ip, String(req.headers['user-agent'] || '').slice(0, 300));
    const name = String(sh.filename || 'Dokument.pdf');
    const ext = name.toLowerCase().split('.').pop();
    const type = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'application/octet-stream';
    reply.header('Content-Type', type);
    reply.header('Content-Disposition', `inline; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.header('Cache-Control', 'private, no-store');
    return reply.send(fs.createReadStream(p));
  });

  app.register(async (r) => {
    r.addHook('preHandler', authenticate);

    r.get('/api/admin/smtp', { preHandler: requireAdmin }, async () => {
      const s = getServerSetting<Smtp>('smtp', DEFAULT_SMTP);
      return { ...s, password: s.password ? '********' : '' };
    });

    r.put('/api/admin/smtp', { preHandler: requireAdmin }, async (req) => {
      const cur = getServerSetting<Smtp>('smtp', DEFAULT_SMTP);
      const b = req.body as Partial<Smtp>;
      const next: Smtp = { ...cur, ...b, port: Number(b.port ?? cur.port), password: b.password && b.password !== '********' ? b.password : cur.password };
      setServerSetting('smtp', next);
      return { ok: true };
    });

    r.post('/api/admin/smtp/test', { preHandler: requireAdmin }, async (req, reply) => {
      const s = getServerSetting<Smtp>('smtp', DEFAULT_SMTP);
      try {
        await transport(s).verify();
        const snd = sender(s);
        if (!snd.addr) return reply.code(400).send({ error: 'Absender-Adresse fehlt (Feld „Absender“ bzw. „Benutzername“ ausfüllen)' });
        await transport(s).sendMail({ from: snd.from, to: req.user!.email, subject: 'Projektmanagement – Testnachricht', text: 'Der E-Mail-Versand funktioniert.' });
        return { ok: true };
      } catch (e: any) {
        return reply.code(400).send({ error: e.message });
      }
    });

    r.post('/api/mail/send', { bodyLimit: 40 * 1024 * 1024 }, async (req, reply) => {
      const s = getServerSetting<Smtp>('smtp', DEFAULT_SMTP);
      if (!s.host) return reply.code(400).send({ error: 'E-Mail-Versand ist noch nicht eingerichtet (Einstellungen → E-Mail)' });
      const b = req.body as {
        to: string[];
        names?: Record<string, string>;
        cc?: string[];
        subject: string;
        text: string;
        attachments?: { filename: string; base64: string }[];
        /** Dateien aus der Server-Ablage (Protokoll-PDF, Pläne, Anhänge) */
        fileIds?: { id: string; filename: string }[];
        /** 'link' = jeder Empfänger erhält persönliche Links (Lesenachweis); 'anhang' = Dateien im Anhang */
        mode?: 'link' | 'anhang';
        projectId?: string;
        protocolId?: string;
        kind?: string;
      };
      const mode = b.mode === 'link' ? 'link' : 'anhang';
      const recipients = [...new Set((b.to || []).map((x) => String(x).trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
      if (!recipients.length) return reply.code(400).send({ error: 'Keine gültige Empfängeradresse' });
      const files: { filename: string; path?: string; content?: Buffer; id?: string; contentType?: string }[] = (b.attachments || []).map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.base64, 'base64'),
        // Kalendereinladungen als UTF-8 kennzeichnen, damit Umlaute korrekt ankommen
        contentType: /\.ics$/i.test(a.filename) ? 'text/calendar; charset=utf-8; method=PUBLISH' : undefined,
      }));
      for (const f of b.fileIds || []) {
        if (!/^[a-zA-Z0-9-]{8,64}$/.test(f.id)) continue;
        const p = path.join(FILES_DIR, f.id.slice(0, 2), f.id);
        if (!fs.existsSync(p)) return reply.code(409).send({ error: `„${f.filename}“ ist noch nicht auf dem Server – bitte warten, bis „Synchronisiert“ angezeigt wird, und erneut senden.` });
        files.push({ filename: f.filename, path: p, id: f.id });
      }
      const snd = sender(s);
      if (!snd.addr) return reply.code(400).send({ error: 'Absender-Adresse fehlt – bitte unter Einstellungen → E-Mail-Versand „Absender“ ausfüllen.' });
      const base = String(s.publicUrl || '').trim().replace(/\/+$/, '');
      if (mode === 'link' && !/^https?:\/\//.test(base))
        return reply.code(400).send({ error: 'Für den Versand als Link fehlt die öffentliche Adresse (Einstellungen → E-Mail-Versand → „Öffentliche Adresse für Links“).' });
      if (mode === 'link' && files.some((f) => !f.id)) return reply.code(400).send({ error: 'Als Link können nur Dateien aus der Ablage versendet werden.' });
      const total = files.reduce((n, f) => n + (f.content ? f.content.length : fs.statSync(f.path!).size), 0);
      if (mode === 'anhang' && total > 20 * 1024 * 1024)
        return reply.code(413).send({ error: `Anhänge zu groß (${(total / 1048576).toFixed(1)} MB). Die meisten Mailserver nehmen höchstens ca. 20 MB an – bitte als Link senden oder weniger Dateien wählen.` });

      const mailId = crypto.randomUUID();
      const now = new Date().toISOString();
      const log: { email: string; name?: string; tokens: string[]; ok: boolean; error?: string }[] = [];
      const insShare = db.prepare(`INSERT INTO shares(token, mail_id, file_id, filename, recipient, created_at) VALUES(?,?,?,?,?,?)`);
      const tr = transport(s);
      let firstError = '';
      try {
        if (mode === 'link') {
          // jede Person erhält eine eigene Mail mit persönlichen Links
          for (const to of recipients) {
            const tokens: string[] = [];
            const lines: string[] = [];
            for (const f of files) {
              const tok = crypto.randomBytes(18).toString('base64url');
              insShare.run(tok, mailId, f.id!, f.filename, to, now);
              tokens.push(tok);
              lines.push(`${f.filename}:\n${base}/d/${tok}`);
            }
            const text = `${b.text}\n\n${files.length === 1 ? 'Dokument' : 'Dokumente'} zum Öffnen bzw. Herunterladen:\n\n${lines.join('\n\n')}\n`;
            try {
              await tr.sendMail({ from: snd.from, to, cc: b.cc, replyTo: req.user!.email, subject: b.subject, text });
              log.push({ email: to, name: b.names?.[to], tokens, ok: true });
            } catch (e: any) {
              firstError ||= e.message;
              log.push({ email: to, name: b.names?.[to], tokens, ok: false, error: e.message });
            }
          }
          if (s.bccSelf)
            await tr
              .sendMail({ from: snd.from, to: snd.addr, subject: '[Kopie] ' + b.subject, text: `${b.text}\n\n— versendet als persönliche Links an: ${recipients.join(', ')}` })
              .catch(() => {});
        } else {
          await tr.sendMail({
            from: snd.from,
            to: snd.addr, // Empfänger im BCC, damit Adressen nicht offengelegt werden
            bcc: [...recipients, ...(s.bccSelf ? [snd.addr] : [])],
            cc: b.cc,
            replyTo: req.user!.email,
            subject: b.subject,
            text: b.text,
            attachments: files.map((f) => ({ filename: f.filename, path: f.path, content: f.content, contentType: f.contentType })),
          });
          for (const to of recipients) log.push({ email: to, name: b.names?.[to], tokens: [], ok: true });
        }
      } catch (e: any) {
        firstError = e.message;
        for (const to of recipients) if (!log.some((l) => l.email === to)) log.push({ email: to, name: b.names?.[to], tokens: [], ok: false, error: e.message });
      }
      const okCount = log.filter((l) => l.ok).length;
      db.prepare(
        `INSERT INTO mails(id, project_id, protocol_id, kind, mode, subject, body, files, recipients, sent_by, sent_by_name, created_at, error) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        mailId,
        b.projectId || null,
        b.protocolId || null,
        b.kind || 'sonstiges',
        mode,
        b.subject,
        b.text,
        JSON.stringify(files.map((f) => ({ id: f.id || null, filename: f.filename }))),
        JSON.stringify(log),
        req.user!.id,
        req.user!.name,
        now,
        firstError || null,
      );
      console.log(`[mail] ${mode} an ${okCount}/${recipients.length} Empfänger (${(total / 1048576).toFixed(1)} MB) von ${req.user!.email}${firstError ? ' – Fehler: ' + firstError : ''}`);
      if (!okCount) return reply.code(502).send({ error: 'Versand fehlgeschlagen: ' + firstError });
      return { ok: true, id: mailId, sent: okCount, failed: recipients.length - okCount, error: firstError || undefined };
    });

    /** Für den Versanddialog: ist der Versand als Link möglich? */
    r.get('/api/mail/config', async () => {
      const s = getServerSetting<Smtp>('smtp', DEFAULT_SMTP);
      return { configured: !!s.host, linkAvailable: /^https?:\/\//.test(String(s.publicUrl || '')) };
    });

    /** Gesendete E-Mails eines Projekts inkl. Lesenachweis */
    r.get('/api/mails', async (req) => {
      const { project } = req.query as { project?: string };
      if (project && !accessibleProjects(req.user!).has(project)) return { items: [] };
      const rows = (project ? db.prepare(`SELECT * FROM mails WHERE project_id=? ORDER BY created_at DESC LIMIT 500`).all(project) : db.prepare(`SELECT * FROM mails ORDER BY created_at DESC LIMIT 200`).all()) as any[];
      const acc = db.prepare(`SELECT COUNT(*) n, MIN(ts) first, MAX(ts) last FROM share_access WHERE token=?`);
      return {
        items: rows.map((m) => ({
          id: m.id,
          projectId: m.project_id,
          protocolId: m.protocol_id,
          kind: m.kind,
          mode: m.mode,
          subject: m.subject,
          body: m.body,
          files: JSON.parse(m.files),
          sentBy: m.sent_by_name,
          createdAt: m.created_at,
          error: m.error,
          recipients: (JSON.parse(m.recipients) as any[]).map((rc) => {
            let n = 0;
            let first: string | null = null;
            let last: string | null = null;
            for (const t of rc.tokens || []) {
              const a = acc.get(t) as any;
              n += a.n;
              if (a.first && (!first || a.first < first)) first = a.first;
              if (a.last && (!last || a.last > last)) last = a.last;
            }
            return { email: rc.email, name: rc.name, ok: rc.ok, error: rc.error, opened: n, firstOpened: first, lastOpened: last };
          }),
        })),
      };
    });
  });
}
