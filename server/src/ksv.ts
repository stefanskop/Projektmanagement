// Insolvenzliste des KSV1870 (https://www.ksv.at/presse/insolvenzfaelle)
// Die NAS liest die öffentliche Liste einmal im Monat ein (nur neue Seiten) und speichert sie ein Jahr lang.
// Der Abgleich mit der Firmenkartei passiert in der App (Firmen & Kontakte).
import type { FastifyInstance } from 'fastify';
import { authenticate } from './auth';
import { getServerSetting, setServerSetting } from './db';

const BASE = 'https://www.ksv.at';
const LIST = BASE + '/presse/insolvenzfaelle';
const KEEP_DAYS = 365;
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mär: 3, mae: 3, mar: 3, apr: 4, mai: 5, jun: 6, jul: 7, aug: 8, sep: 9, okt: 10, nov: 11, dez: 12 };

export interface KsvEntry {
  /** Insolvenznummer aus der Adresse, z.B. 211597A */
  nr: string;
  name: string;
  /** „1150 Wien“ */
  place: string;
  /** Veröffentlichung (ISO-Datum) */
  date: string;
  url: string;
}
interface KsvStore {
  updatedAt?: string;
  lastError?: string;
  entries: KsvEntry[];
}

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/\s+/g, ' ')
    .trim();

/** Tag + Monat ohne Jahr → ISO-Datum (Jahr so, dass das Datum nicht in der Zukunft liegt) */
function isoDate(day: number, mon: string, now = new Date()) {
  const m = MONTHS[mon.toLowerCase().replace(/[^a-zäöü]/g, '').slice(0, 3)];
  if (!m) return '';
  let y = now.getFullYear();
  if (new Date(y, m - 1, day).getTime() > now.getTime() + 2 * 86400_000) y--;
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** eine Listenseite zerlegen */
export function parseKsvList(html: string, now = new Date()): KsvEntry[] {
  // nur der Hauptbereich (Detailseiten enthalten zusätzlich einen Kalenderstreifen)
  const main = html.slice(Math.max(0, html.indexOf('<main')), html.lastIndexOf('</main>') > 0 ? html.lastIndexOf('</main>') : undefined);
  const out: KsvEntry[] = [];
  const re = /<time>\s*(\d{1,2})\s*<span>([^<]+)<\/span>\s*<\/time>|<a href="(\/insolvenzfaelle\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let date = '';
  for (let m: RegExpExecArray | null; (m = re.exec(main)); ) {
    if (m[1]) {
      date = isoDate(+m[1], m[2], now);
      continue;
    }
    const name = decode(/c-incalendar__company[^>]*>([\s\S]*?)<\/div>/.exec(m[4])?.[1] || '');
    if (!name || !date) continue;
    const place = decode(/<(?:label|span)[^>]*>([\s\S]*?)<\/(?:label|span)>/.exec(m[4].replace(/c-incalendar__company[^>]*>[\s\S]*?<\/div>/, ''))?.[1] || '');
    const slug = m[3];
    out.push({ nr: /-(\d+[a-z]?)$/i.exec(slug)?.[1] || slug.split('/').pop() || '', name, place, date, url: BASE + slug });
  }
  return out;
}

async function fetchText(url: string) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Projektmanagement-Insolvenzabgleich/1.0)', 'Accept-Language': 'de-AT,de;q=0.9' } });
    if (!r.ok) throw new Error(`KSV1870 nicht erreichbar (${r.status})`);
    return await r.text();
  } catch (e: any) {
    if (e.name === 'AbortError') throw new Error('KSV1870 antwortet nicht');
    if (e.message === 'fetch failed') throw new Error('KSV1870 nicht erreichbar – hat die NAS Internetzugang?');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

const store = (): KsvStore => getServerSetting<KsvStore>('ksv', { entries: [] });
let running: Promise<{ added: number }> | null = null;

/** neue Einträge holen: Seiten durchblättern, bis nur noch Bekanntes kommt */
export function refreshKsv(): Promise<{ added: number }> {
  if (running) return running;
  running = (async () => {
    const s = store();
    const known = new Set(s.entries.map((e) => e.url));
    const newest = s.entries.reduce((m, e) => (e.date > m ? e.date : m), '');
    const found: KsvEntry[] = [];
    try {
      for (let page = 0; page < 60; page++) {
        const list = parseKsvList(await fetchText(page ? `${LIST}?page=${page}` : LIST));
        if (!list.length) break;
        const fresh = list.filter((e) => !known.has(e.url));
        found.push(...fresh);
        fresh.forEach((e) => known.add(e.url));
        // bekannte Tage erreicht (2 Tage Überlappung für Nachträge)
        const oldest = list.reduce((m, e) => (e.date < m ? e.date : m), '9999');
        if (newest && oldest < new Date(new Date(newest).getTime() - 2 * 86400_000).toISOString().slice(0, 10)) break;
        await new Promise((r) => setTimeout(r, 1500)); // die Seite schonen
      }
      const limit = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString().slice(0, 10);
      const entries = [...found, ...s.entries].filter((e) => e.date >= limit).sort((a, b) => b.date.localeCompare(a.date));
      setServerSetting('ksv', { updatedAt: new Date().toISOString(), entries } satisfies KsvStore);
      if (found.length) console.log(`[ksv] ${found.length} neue Insolvenzfälle eingelesen (gesamt ${entries.length})`);
      return { added: found.length };
    } catch (e: any) {
      // bereits Gefundenes trotzdem behalten
      if (found.length) setServerSetting('ksv', { ...s, entries: [...found, ...s.entries], lastError: e.message } satisfies KsvStore);
      else setServerSetting('ksv', { ...s, lastError: e.message } satisfies KsvStore);
      console.log('[ksv] ' + e.message);
      throw e;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Details eines Falls (Verfahrensart, Eröffnung, Anmeldefrist, Adresse) */
export function parseKsvDetail(html: string) {
  const main = html.slice(Math.max(0, html.indexOf('<main')));
  const text = decode(main.replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, ' ').replace(/<\/(div|p|li|dt|dd|h\d|span|label)>/g, '\n'));
  const lines = main
    .replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, ' ')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<\/(div|p|li|dt|dd|h\d|span|label|td|th)>/g, '\n')
    .split('\n')
    .map(decode)
    .filter(Boolean);
  const after = (label: string) => {
    const i = lines.findIndex((l) => l.toLowerCase() === label.toLowerCase());
    return i >= 0 ? lines[i + 1] || '' : '';
  };
  const dm = (re: RegExp) => re.exec(text)?.[1] || '';
  const de = (s: string) => (/(\d{2})\.(\d{2})\.(\d{4})/.exec(s) ? s.replace(/.*?(\d{2})\.(\d{2})\.(\d{4}).*/, '$3-$2-$1') : '');
  return {
    art: after('Insolvenzart'),
    nr: after('Insolvenznummer'),
    eroeffnung: de(dm(/Eröffnung:\s*(\d{2}\.\d{2}\.\d{4})/)),
    anmeldefrist: de(dm(/Anmeldefrist:\s*(\d{2}\.\d{2}\.\d{4})/)),
    gericht: after('Gericht') || after('Insolvenzgericht'),
    address: lines.find((l) => /\b\d{4}\s+\S/.test(l) && /\d/.test(l.split(',')[0] || '') && l.includes(',')) || '',
  };
}

export function ksvRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', authenticate);
    // kompakt: [nr, name, place, date, url-pfad]
    r.get('/api/ksv', async () => {
      const s = store();
      return { updatedAt: s.updatedAt || null, lastError: s.lastError || null, entries: s.entries.map((e) => [e.nr, e.name, e.place, e.date, e.url.replace(BASE, '')]) };
    });
    r.post('/api/ksv/refresh', async (_req, reply) => {
      try {
        return await refreshKsv();
      } catch (e: any) {
        return reply.code(502).send({ error: e.message });
      }
    });
    r.get('/api/ksv/detail', async (req, reply) => {
      const p = String((req.query as any).path || '');
      if (!/^\/insolvenzfaelle\/[\w-]+$/.test(p)) return reply.code(400).send({ error: 'ungültig' });
      try {
        return parseKsvDetail(await fetchText(BASE + p));
      } catch (e: any) {
        return reply.code(502).send({ error: e.message });
      }
    });
  });
}

/** einmal im Monat: täglich nachsehen, ob der letzte Abruf älter als 30 Tage ist (auch nach Neustart der NAS) */
export const KSV_INTERVAL_DAYS = 30;
export function scheduleKsv() {
  const run = () => {
    const s = store();
    const last = s.updatedAt ? new Date(s.updatedAt).getTime() : 0;
    if (Date.now() - last >= KSV_INTERVAL_DAYS * 86400_000) refreshKsv().catch(() => {});
  };
  setTimeout(run, 60_000).unref?.();
  setInterval(run, 24 * 3600_000).unref?.();
}
