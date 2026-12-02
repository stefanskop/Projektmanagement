// Firmendaten von der Homepage einer Firma (Startseite + Impressum) übernehmen.
// Wird nur auf Knopfdruck bzw. beim Anlegen einer Firma ausgelöst und ruft ausschließlich die Webseite dieser Firma ab.
import dns from 'node:dns/promises';
import net from 'node:net';
import type { FastifyInstance } from 'fastify';
import { authenticate } from './auth';
import { parsePastedCompany } from '../../shared/src/index';

const FREEMAIL = /(^|\.)(gmail\.com|googlemail\.com|gmx\.(at|net|de)|aon\.at|a1\.net|chello\.at|hotmail\.\w+|outlook\.\w+|live\.\w+|yahoo\.\w+|icloud\.com|me\.com|web\.de|t-online\.de|liwest\.at|drei\.at|kabsi\.at|utanet\.at|inode\.at|tele2\.at|magenta\.at)$/i;

/** keine Abrufe ins eigene Netz (Router, NAS …) */
function privateIp(ip: string) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const s = ip.toLowerCase();
  if (s.startsWith('::ffff:')) return privateIp(s.slice(7));
  return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb') || s.startsWith('ff');
}

async function checkHost(host: string) {
  if (process.env.LOOKUP_ALLOW_PRIVATE === '1') return;
  if (/^localhost$|\.local$|\.lan$|(^|\.)fritz\.box$/i.test(host)) throw new Error('Adresse im eigenen Netz ist nicht erlaubt');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error('Adresse im eigenen Netz ist nicht erlaubt');
}

async function get(url: string, depth = 0): Promise<{ url: string; html: string }> {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol) || (u.port && !['80', '443'].includes(u.port) && process.env.LOOKUP_ALLOW_PRIVATE !== '1')) throw new Error('Nur http/https erlaubt');
  await checkHost(u.hostname);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(u, {
      redirect: 'manual',
      signal: ctl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Projektmanagement-Firmendaten/1.0)', Accept: 'text/html,*/*;q=0.5', 'Accept-Language': 'de-AT,de;q=0.9' },
    });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      if (depth > 4) throw new Error('Zu viele Weiterleitungen');
      return get(new URL(r.headers.get('location')!, u).toString(), depth + 1);
    }
    if (!r.ok) throw new Error(`Seite nicht erreichbar (${r.status})`);
    // höchstens 2 MB lesen
    const reader = r.body!.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > 2_000_000) {
        await reader.cancel();
        break;
      }
    }
    const buf = Buffer.concat(chunks);
    const cs = /charset=([\w-]+)/i.exec(r.headers.get('content-type') || '')?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 4000).toString('latin1'))?.[1] || 'utf-8';
    let html: string;
    try {
      html = new TextDecoder(cs.toLowerCase()).decode(buf);
    } catch {
      html = buf.toString('utf8');
    }
    return { url: u.toString(), html };
  } finally {
    clearTimeout(t);
  }
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', ndash: '–', mdash: '—', copy: '©' };
export function htmlToText(html: string) {
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d|\/address|\/section|\/td|\/dd|\/dt)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&(\w+);/g, (m, n) => ENT[n] ?? m)
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Links einer Seite (href + Linktext) */
function links(html: string, base: string) {
  const out: { href: string; text: string }[] = [];
  const re = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try {
      out.push({ href: new URL(m[1], base).toString(), text: htmlToText(m[2]).toLowerCase() });
    } catch {
      /* ungültig */
    }
  }
  return out;
}

export async function lookupWebsite(input: { url?: string; email?: string }) {
  let host = '';
  let given = '';
  if (input.url) {
    const u = new URL(/^https?:\/\//i.test(input.url.trim()) ? input.url.trim() : 'https://' + input.url.trim());
    host = u.hostname;
    if (/^https?:\/\//i.test(input.url.trim())) given = u.origin + '/';
  }
  else if (input.email) {
    const d = String(input.email).split('@')[1]?.trim().toLowerCase() || '';
    if (!d) throw new Error('Keine Webseite oder E-Mail-Adresse angegeben');
    if (FREEMAIL.test(d)) throw new Error(`Die E-Mail-Adresse (@${d}) gehört zu einem allgemeinen Mail-Anbieter – bitte die Webseite der Firma eintragen.`);
    host = d;
  } else throw new Error('Keine Webseite oder E-Mail-Adresse angegeben');
  host = host.replace(/^www\./, '');
  await checkHost(host); // Adressen im eigenen Netz (Router, NAS …) gar nicht erst versuchen
  // Startseite (mit und ohne www, https vor http)
  let home: { url: string; html: string } | null = null;
  let lastErr: any;
  for (const u of [...(given ? [given] : []), `https://www.${host}/`, `https://${host}/`, `http://www.${host}/`]) {
    try {
      home = await get(u);
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!home) {
    const code = lastErr?.cause?.code || lastErr?.code || '';
    const why =
      code === 'ENOTFOUND' || code === 'EAI_AGAIN'
        ? 'Adresse nicht gefunden – Webseite prüfen bzw. hat die NAS Internetzugang?'
        : code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'UND_ERR_CONNECT_TIMEOUT' || lastErr?.name === 'AbortError'
          ? 'keine Antwort (Zeitüberschreitung oder Verbindung abgelehnt)'
          : /certificate|CERT/i.test(String(lastErr?.cause?.message || code))
            ? 'Zertifikatsfehler der Webseite'
            : lastErr?.message || 'unbekannter Fehler';
    throw new Error(`Webseite ${host} nicht erreichbar: ${why}`);
  }
  const origin = new URL(home.url).origin;
  const ls = links(home.html, home.url).filter((l) => new URL(l.href).hostname.replace(/^www\./, '') === new URL(origin).hostname.replace(/^www\./, ''));
  const imp = ls.find((l) => /impressum|imprint/.test(l.href.toLowerCase() + ' ' + l.text)) || ls.find((l) => /kontakt|contact/.test(l.href.toLowerCase() + ' ' + l.text));
  const pages: { url: string; html: string }[] = [];
  const tryUrls = imp ? [imp.href] : [`${origin}/impressum`, `${origin}/impressum/`, `${origin}/de/impressum`, `${origin}/kontakt`];
  for (const u of tryUrls) {
    try {
      pages.push(await get(u));
      break;
    } catch {
      /* nächste */
    }
  }
  pages.push(home);
  // Daten bevorzugt aus dem Impressum, fehlende aus der Startseite
  const res = { source: pages[0].url, web: origin.replace(/^https?:\/\//, ''), address: '', phone: '', email: '', uid: '', fn: '' };
  for (const p of pages) {
    const text = htmlToText(p.html);
    const r = parsePastedCompany(text);
    const mail = /href=["']mailto:([^"'?]+)/i.exec(p.html)?.[1];
    const tel = /href=["']tel:([^"']+)/i.exec(p.html)?.[1];
    res.email ||= (mail && decodeURIComponent(mail).trim()) || r.email;
    res.phone ||= r.phone || (tel ? decodeURIComponent(tel).replace(/\s+/g, ' ').trim() : '');
    res.address ||= r.address;
    res.uid ||= r.uid;
    res.fn ||= r.fn;
  }
  if (!res.address && !res.phone && !res.uid && !res.email)
    throw new Error(`Auf ${host} wurden keine Kontaktangaben gefunden – vermutlich wird die Seite erst im Browser aufgebaut. Bitte das Impressum öffnen, Text kopieren und „Schnell anlegen“ bzw. „Text übernehmen“ verwenden.`);
  return res;
}

/** UID-Nummer beim EU-Dienst VIES prüfen (amtlich, kostenlos) – liefert Gültigkeit, Name und Adresse */
export async function checkUid(raw: string) {
  const uid = String(raw || '').replace(/[\s.-]/g, '').toUpperCase();
  const m = /^([A-Z]{2})([0-9A-Z]{2,13})$/.exec(uid);
  if (!m) throw new Error('UID-Nummer nicht gültig formatiert (z.B. ATU12345678)');
  const cc = m[1] === 'GR' ? 'EL' : m[1];
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(`https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${cc}/vat/${encodeURIComponent(m[2])}`, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    const j: any = await r.json().catch(() => ({}));
    if (j.userError && !/^(VALID|INVALID)$/.test(j.userError)) throw new Error(`VIES-Dienst derzeit nicht verfügbar (${j.userError}) – bitte später erneut versuchen`);
    const valid = !!(j.isValid ?? j.valid);
    const clean = (s: any) => (typeof s === 'string' && !/^-+$/.test(s.trim()) ? s.trim() : '');
    const address = clean(j.address)
      .split(/\n+/)
      .map((x: string) => x.trim())
      .filter(Boolean)
      .join(', ')
      .replace(/\b(AT|A)-(?=\d{4})/g, '');
    return { uid, valid, name: clean(j.name), address, checkedAt: new Date().toISOString() };
  } catch (e: any) {
    if (e.name === 'AbortError') throw new Error('VIES antwortet nicht (Zeitüberschreitung)');
    if (e.message === 'fetch failed') throw new Error('VIES nicht erreichbar – hat die NAS Internetzugang?');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

export function lookupRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', authenticate);
    r.post('/api/lookup/uid', async (req, reply) => {
      try {
        return await checkUid((req.body as any)?.uid);
      } catch (e: any) {
        return reply.code(400).send({ error: e.message || String(e) });
      }
    });
    r.post('/api/lookup/website', async (req, reply) => {
      const { url, email } = (req.body || {}) as any;
      try {
        return await lookupWebsite({ url, email });
      } catch (e: any) {
        return reply.code(400).send({ error: e.message || String(e) });
      }
    });
  });
}
