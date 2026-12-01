import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db, getServerSetting, setServerSetting } from './db';
import { newSecret, verifyTotp, otpauthUrl, newRecoveryCodes } from './totp';
import type { UserInfo } from '../../shared/src/index';

const TOKEN_DAYS = 180;

export interface AuthUser extends UserInfo {}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
    device?: string;
  }
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function rowToUser(r: any): AuthUser {
  return { id: r.id, email: r.email, name: r.name, role: r.role, active: !!r.active };
}

export function ensureAdmin() {
  const count = (db.prepare(`SELECT COUNT(*) c FROM users`).get() as any).c as number;
  if (count > 0) return;
  const email = process.env.ADMIN_EMAIL || 'admin@skop-bauconsulting.at';
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.prepare(`INSERT INTO users(id,email,name,role,pw_hash,active,created_at) VALUES(?,?,?,?,?,1,?)`).run(
    crypto.randomUUID(),
    email,
    process.env.ADMIN_NAME || 'Administrator',
    'admin',
    bcrypt.hashSync(password, 10),
    new Date().toISOString(),
  );
  console.log(`[auth] Erster Administrator angelegt: ${email}` + (process.env.ADMIN_PASSWORD ? '' : `  Passwort: ${password}`));
}

const attempts = new Map<string, { n: number; until: number }>();
/** zusätzlich je Konto (über alle Adressen): ab 20 Fehlversuchen 15 Minuten Sperre */
const accountFails = new Map<string, { n: number; until: number }>();

const securityOf = (row: any) => {
  const required = getServerSetting<boolean>('require2fa', false);
  return { totp: !!row.totp_enabled, required, mustSetup: required && !row.totp_enabled };
};

function logLogin(req: FastifyRequest, email: string, userId: string | null, ok: boolean, info: string) {
  try {
    db.prepare(`INSERT INTO login_log(ts,email,user_id,ip,ua,ok,info) VALUES(?,?,?,?,?,?,?)`).run(
      new Date().toISOString(),
      String(email || '').slice(0, 120),
      userId,
      req.ip,
      String(req.headers['user-agent'] || '').slice(0, 200),
      ok ? 1 : 0,
      info,
    );
    if (Math.random() < 0.02) db.prepare(`DELETE FROM login_log WHERE id < (SELECT MAX(id) - 5000 FROM login_log)`).run();
  } catch {
    /* Protokoll ist nicht kritisch */
  }
}

/** Diese Adressen sind auch ohne eingerichtete Zwei-Faktor-Anmeldung erlaubt (zum Einrichten) */
const SETUP_ALLOWED = ['/api/me', '/api/logout'];

export async function authenticate(req: FastifyRequest, reply: FastifyReply) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (req.query as any)?.token;
  if (!token) return reply.code(401).send({ error: 'Nicht angemeldet' });
  const row = db
    .prepare(`SELECT u.*, t.device, t.expires_at FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.hash=?`)
    .get(sha(String(token))) as any;
  if (!row || !row.active || row.expires_at < new Date().toISOString()) return reply.code(401).send({ error: 'Sitzung abgelaufen' });
  req.user = rowToUser(row);
  if (!row.totp_enabled && getServerSetting<boolean>('require2fa', false)) {
    const url = req.url.split('?')[0];
    if (!SETUP_ALLOWED.some((p) => url === p || url.startsWith(p + '/'))) return reply.code(403).send({ error: 'Bitte zuerst die Zwei-Faktor-Anmeldung einrichten', code: '2fa-setup' });
  }
  // eindeutige Kennung dieser Geräte-Anmeldung (für Konflikterkennung)
  req.device = sha(String(token)).slice(0, 16);
  db.prepare(`UPDATE tokens SET last_seen=? WHERE hash=?`).run(new Date().toISOString(), sha(String(token)));
}

export function requireAdmin(req: FastifyRequest, reply: FastifyReply, done: () => void) {
  if (req.user?.role !== 'admin') {
    reply.code(403).send({ error: 'Nur für Administratoren' });
    return;
  }
  done();
}

export function authRoutes(app: FastifyInstance) {
  app.post('/api/login', async (req, reply) => {
    const { email, password, device, code } = (req.body || {}) as any;
    const em = String(email || '').trim();
    const key = req.ip + '|' + em.toLowerCase();
    const a = attempts.get(key);
    const af = accountFails.get(em.toLowerCase());
    if ((a && a.n >= 5 && a.until > Date.now()) || (af && af.n >= 20 && af.until > Date.now())) {
      logLogin(req, em, null, false, 'gesperrt (zu viele Versuche)');
      return reply.code(429).send({ error: 'Zu viele Versuche – bitte einige Minuten warten' });
    }
    const fail = (userId: string | null, info: string, msg: string) => {
      attempts.set(key, { n: (a && a.until > Date.now() ? a.n : 0) + 1, until: Date.now() + 5 * 60_000 });
      accountFails.set(em.toLowerCase(), { n: (af && af.until > Date.now() ? af.n : 0) + 1, until: Date.now() + 15 * 60_000 });
      logLogin(req, em, userId, false, info);
      return reply.code(401).send({ error: msg });
    };
    const row = db.prepare(`SELECT * FROM users WHERE email=?`).get(em) as any;
    if (!row || !row.active || !bcrypt.compareSync(String(password || ''), row.pw_hash))
      return fail(row?.id || null, !row ? 'unbekanntes Konto' : !row.active ? 'Konto deaktiviert' : 'Passwort falsch', 'E-Mail oder Passwort falsch');
    let info = 'angemeldet';
    if (row.totp_enabled) {
      if (!code) return { need2fa: true };
      const c = String(code).trim().toLowerCase();
      const step = verifyTotp(row.totp_secret, c, row.totp_last);
      if (step) db.prepare(`UPDATE users SET totp_last=? WHERE id=?`).run(step, row.id);
      else {
        const list: string[] = JSON.parse(row.totp_recovery || '[]');
        const h = sha(c.replace(/[\s-]/g, ''));
        if (!list.includes(h)) return fail(row.id, 'Bestätigungscode falsch', 'Code falsch oder abgelaufen');
        db.prepare(`UPDATE users SET totp_recovery=? WHERE id=?`).run(JSON.stringify(list.filter((x) => x !== h)), row.id);
        info = `angemeldet mit Wiederherstellungscode (noch ${list.length - 1} übrig)`;
      }
      info = info === 'angemeldet' ? 'angemeldet (2FA)' : info;
    }
    attempts.delete(key);
    accountFails.delete(em.toLowerCase());
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    db.prepare(`INSERT INTO tokens(hash,user_id,device,created_at,last_seen,expires_at,ip,ua,mfa) VALUES(?,?,?,?,?,?,?,?,?)`).run(
      sha(token),
      row.id,
      String(device || 'Gerät').slice(0, 80),
      now.toISOString(),
      now.toISOString(),
      new Date(now.getTime() + TOKEN_DAYS * 86400_000).toISOString(),
      req.ip,
      String(req.headers['user-agent'] || '').slice(0, 200),
      row.totp_enabled ? 1 : 0,
    );
    logLogin(req, em, row.id, true, info);
    return { token, user: rowToUser(row), security: securityOf(row) };
  });

  app.register(async (r) => {
    r.addHook('preHandler', authenticate);

    r.get('/api/me', async (req) => {
      const row = db.prepare(`SELECT * FROM users WHERE id=?`).get(req.user!.id) as any;
      return { user: req.user, security: securityOf(row) };
    });

    // ---- Zwei-Faktor-Anmeldung (eigenes Konto) ----
    const curHash = (req: FastifyRequest) => sha(String((req.headers.authorization || '').slice(7)));
    r.post('/api/me/2fa/setup', async (req) => {
      const secret = newSecret();
      db.prepare(`UPDATE users SET totp_pending=? WHERE id=?`).run(secret, req.user!.id);
      return { secret, url: otpauthUrl(secret, req.user!.email) };
    });
    r.post('/api/me/2fa/enable', async (req, reply) => {
      const { code } = (req.body || {}) as any;
      const row = db.prepare(`SELECT * FROM users WHERE id=?`).get(req.user!.id) as any;
      if (!row.totp_pending) return reply.code(400).send({ error: 'Bitte die Einrichtung neu starten' });
      const step = verifyTotp(row.totp_pending, code);
      if (!step) return reply.code(400).send({ error: 'Code falsch – bitte den aktuellen Code aus der App eingeben (Uhrzeit am Handy prüfen)' });
      const codes = newRecoveryCodes();
      db.prepare(`UPDATE users SET totp_secret=?, totp_enabled=1, totp_pending=NULL, totp_last=?, totp_recovery=? WHERE id=?`).run(
        row.totp_pending,
        step,
        JSON.stringify(codes.map((c) => sha(c.replace(/-/g, '')))),
        row.id,
      );
      // alle anderen Geräte dieses Kontos abmelden (sie wurden ohne zweiten Faktor angemeldet)
      const cur = curHash(req);
      const n = db.prepare(`DELETE FROM tokens WHERE user_id=? AND hash<>?`).run(row.id, cur).changes;
      db.prepare(`UPDATE tokens SET mfa=1 WHERE hash=?`).run(cur);
      logLogin(req, row.email, row.id, true, 'Zwei-Faktor-Anmeldung eingerichtet');
      return { recovery: codes, revoked: n };
    });
    r.post('/api/me/2fa/recovery', async (req, reply) => {
      const { code } = (req.body || {}) as any;
      const row = db.prepare(`SELECT * FROM users WHERE id=?`).get(req.user!.id) as any;
      if (!row.totp_enabled) return reply.code(400).send({ error: 'Zwei-Faktor-Anmeldung ist nicht eingerichtet' });
      const step = verifyTotp(row.totp_secret, code, row.totp_last);
      if (!step) return reply.code(400).send({ error: 'Code falsch' });
      const codes = newRecoveryCodes();
      db.prepare(`UPDATE users SET totp_recovery=?, totp_last=? WHERE id=?`).run(JSON.stringify(codes.map((c) => sha(c.replace(/-/g, '')))), step, row.id);
      return { recovery: codes };
    });
    r.post('/api/me/2fa/disable', async (req, reply) => {
      const { password } = (req.body || {}) as any;
      if (getServerSetting<boolean>('require2fa', false)) return reply.code(400).send({ error: 'Die Zwei-Faktor-Anmeldung ist für alle Benutzer vorgeschrieben' });
      const row = db.prepare(`SELECT * FROM users WHERE id=?`).get(req.user!.id) as any;
      if (!bcrypt.compareSync(String(password || ''), row.pw_hash)) return reply.code(400).send({ error: 'Passwort falsch' });
      db.prepare(`UPDATE users SET totp_secret=NULL, totp_enabled=0, totp_pending=NULL, totp_recovery=NULL, totp_last=NULL WHERE id=?`).run(row.id);
      logLogin(req, row.email, row.id, true, 'Zwei-Faktor-Anmeldung ausgeschaltet');
      return { ok: true };
    });
    r.get('/api/me/2fa', async (req) => {
      const row = db.prepare(`SELECT totp_enabled, totp_recovery FROM users WHERE id=?`).get(req.user!.id) as any;
      return { enabled: !!row.totp_enabled, recoveryLeft: JSON.parse(row.totp_recovery || '[]').length, required: getServerSetting<boolean>('require2fa', false) };
    });

    // ---- Geräte (angemeldete Sitzungen) ----
    const deviceRow = (t: any, cur: string) => ({
      id: t.hash,
      userId: t.user_id,
      userName: t.name,
      email: t.email,
      device: t.device,
      ua: t.ua || '',
      ip: t.ip || '',
      createdAt: t.created_at,
      lastSeen: t.last_seen,
      mfa: !!t.mfa,
      current: t.hash === cur,
    });
    r.get('/api/me/devices', async (req) => {
      const cur = curHash(req);
      return (db.prepare(`SELECT t.*, u.name, u.email FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.user_id=? ORDER BY t.last_seen DESC`).all(req.user!.id) as any[]).map((t) => deviceRow(t, cur));
    });
    r.delete('/api/me/devices/:id', async (req) => {
      db.prepare(`DELETE FROM tokens WHERE hash=? AND user_id=?`).run((req.params as any).id, req.user!.id);
      return { ok: true };
    });

    // ---- Verwaltung (nur Administrator): alles sichtbar ----
    r.get('/api/admin/security', { preHandler: requireAdmin }, async (req) => {
      const cur = curHash(req);
      const users = (db.prepare(`SELECT * FROM users ORDER BY name`).all() as any[]).map((u) => ({ ...rowToUser(u), totp: !!u.totp_enabled, recoveryLeft: JSON.parse(u.totp_recovery || '[]').length }));
      const devices = (db.prepare(`SELECT t.*, u.name, u.email FROM tokens t JOIN users u ON u.id=t.user_id ORDER BY t.last_seen DESC`).all() as any[]).map((t) => deviceRow(t, cur));
      const log = db.prepare(`SELECT * FROM login_log ORDER BY id DESC LIMIT 300`).all();
      return { required: getServerSetting<boolean>('require2fa', false), users, devices, log };
    });
    r.post('/api/admin/security', { preHandler: requireAdmin }, async (req, reply) => {
      const { required } = (req.body || {}) as any;
      if (required) {
        const me = db.prepare(`SELECT totp_enabled FROM users WHERE id=?`).get(req.user!.id) as any;
        if (!me.totp_enabled) return reply.code(400).send({ error: 'Bitte zuerst für Ihr eigenes Konto die Zwei-Faktor-Anmeldung einrichten' });
      }
      setServerSetting('require2fa', !!required);
      return { ok: true };
    });
    r.post('/api/admin/users/:id/2fa-reset', { preHandler: requireAdmin }, async (req) => {
      const { id } = req.params as any;
      db.prepare(`UPDATE users SET totp_secret=NULL, totp_enabled=0, totp_pending=NULL, totp_recovery=NULL, totp_last=NULL WHERE id=?`).run(id);
      db.prepare(`DELETE FROM tokens WHERE user_id=?`).run(id);
      const u = db.prepare(`SELECT email FROM users WHERE id=?`).get(id) as any;
      logLogin(req, u?.email || '', id, true, `Zwei-Faktor zurückgesetzt durch ${req.user!.name}`);
      return { ok: true };
    });
    r.delete('/api/admin/devices/:id', { preHandler: requireAdmin }, async (req) => {
      db.prepare(`DELETE FROM tokens WHERE hash=?`).run((req.params as any).id);
      return { ok: true };
    });

    r.post('/api/logout', async (req) => {
      const token = (req.headers.authorization || '').slice(7);
      db.prepare(`DELETE FROM tokens WHERE hash=?`).run(sha(token));
      return { ok: true };
    });

    r.post('/api/me/password', async (req, reply) => {
      const { oldPassword, newPassword } = req.body as any;
      const row = db.prepare(`SELECT pw_hash FROM users WHERE id=?`).get(req.user!.id) as any;
      if (!bcrypt.compareSync(String(oldPassword || ''), row.pw_hash)) return reply.code(400).send({ error: 'Altes Passwort falsch' });
      if (String(newPassword || '').length < 8) return reply.code(400).send({ error: 'Mindestens 8 Zeichen' });
      db.prepare(`UPDATE users SET pw_hash=? WHERE id=?`).run(bcrypt.hashSync(newPassword, 10), req.user!.id);
      return { ok: true };
    });

    // Benutzerliste (für Anzeige von Namen; alle angemeldeten Benutzer)
    r.get('/api/users', async () => (db.prepare(`SELECT * FROM users ORDER BY name`).all() as any[]).map(rowToUser));

    r.post('/api/users', { preHandler: requireAdmin }, async (req, reply) => {
      const { email, name, role, password } = req.body as any;
      if (!email || !name || String(password || '').length < 8) return reply.code(400).send({ error: 'E-Mail, Name und Passwort (min. 8 Zeichen) erforderlich' });
      const id = crypto.randomUUID();
      try {
        db.prepare(`INSERT INTO users(id,email,name,role,pw_hash,active,created_at) VALUES(?,?,?,?,?,1,?)`).run(
          id,
          email,
          name,
          role === 'admin' ? 'admin' : 'mitarbeiter',
          bcrypt.hashSync(password, 10),
          new Date().toISOString(),
        );
      } catch {
        return reply.code(400).send({ error: 'E-Mail bereits vergeben' });
      }
      return { id };
    });

    r.patch('/api/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
      const { id } = req.params as any;
      const { name, role, active, password } = req.body as any;
      if (id === req.user!.id && (active === false || role === 'mitarbeiter')) return reply.code(400).send({ error: 'Eigenes Konto kann nicht deaktiviert/herabgestuft werden' });
      if (name !== undefined) db.prepare(`UPDATE users SET name=? WHERE id=?`).run(name, id);
      if (role !== undefined) db.prepare(`UPDATE users SET role=? WHERE id=?`).run(role === 'admin' ? 'admin' : 'mitarbeiter', id);
      if (active !== undefined) {
        db.prepare(`UPDATE users SET active=? WHERE id=?`).run(active ? 1 : 0, id);
        if (!active) db.prepare(`DELETE FROM tokens WHERE user_id=?`).run(id);
      }
      if (password) {
        if (String(password).length < 8) return reply.code(400).send({ error: 'Mindestens 8 Zeichen' });
        db.prepare(`UPDATE users SET pw_hash=? WHERE id=?`).run(bcrypt.hashSync(password, 10), id);
      }
      return { ok: true };
    });
  });
}
