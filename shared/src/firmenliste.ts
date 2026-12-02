// Firmenliste/Firmenkartei aus Excel (.xlsx/.xlsm) → Firmen mit allen Zusatzangaben
// Erkennt die Skop-Firmenkartei (Blätter „Firmen“, „Auswahl“, „GISA-Abgleich“, „Befugnisse“, „Insolvenzprüfung“, „Verbindungen“,
// „Fachleistungen“) und ebenso einfache Firmenlisten (eine Tabelle mit Spalten wie Firma, Straße, PLZ, Ort, E-Mail, Telefon, Gewerk).
import type { Company, CompanyTrade, CompanyGisa } from './model';
import type { ImpCompany, ImpPerson } from './contactimport';
import { splitName } from './contactimport';

type Cell = string | number | boolean | Date | null | undefined;
export type Sheets = Record<string, Cell[][]>;

const str = (v: Cell) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).replace(/\s+/g, ' ').trim());
const date = (v: Cell) => (v instanceof Date ? v.toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.test(str(v)) ? str(v).slice(0, 10) : /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(str(v)) ? str(v).split('.').reverse().map((x) => x.padStart(2, '0')).join('-') : '');

/** Tabelle mit Kopfzeile finden (Kopfzeile in den ersten 15 Zeilen, muss alle Pflichtspalten enthalten) */
function table(rows: Cell[][] | undefined, required: string[]) {
  if (!rows) return null;
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const head = rows[i].map((c) => str(c).toLowerCase());
    if (required.every((r) => head.includes(r.toLowerCase()))) {
      const idx = (name: string) => head.indexOf(name.toLowerCase());
      return {
        rows: rows.slice(i + 1).filter((r) => r.some((c) => str(c))),
        get: (r: Cell[], ...names: string[]) => {
          for (const n of names) {
            const k = idx(n);
            if (k >= 0 && str(r[k])) return r[k];
          }
          return null;
        },
        has: (n: string) => idx(n) >= 0,
      };
    }
  }
  return null;
}

/** „Herr Ing. Max Muster, Bauleiter / Frau Eva Gruber; eva@x.at“ → Personen */
export function parseContactText(text: string): ImpPerson[] {
  const out: ImpPerson[] = [];
  for (const raw of text.split(/\s+\/\s+|\s*;\s*(?=[A-ZÄÖÜ]|Herr|Frau)|\s+und\s+/)) {
    let s = raw.trim();
    if (!s) continue;
    const email = (s.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [])[0] || '';
    s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/, '').replace(/[;,]\s*$/, '').trim();
    const phone = (s.match(/(?:\+43|0)[\d\s/-]{6,}/) || [])[0] || '';
    if (phone) s = s.replace(phone, '').trim();
    let fn = '';
    const m = /^(.*?)(?:,\s*|\s+-\s+|\s+)(Geschäftsführer(?:in)?|GF|Inhaber(?:in)?|Prokurist(?:in)?|Bauleiter(?:in)?|Projektleiter(?:in)?|Techniker(?:in)?|Spartenleiter.*|Leitung.*|Vertrieb.*|Verkauf.*|Kalkulation.*|Büro.*)$/i.exec(s);
    if (m) {
      s = m[1].trim();
      fn = m[2].trim();
    } else if (s.includes(',')) {
      const [a, ...b] = s.split(',');
      s = a.trim();
      fn = b.join(',').trim();
    }
    s = s.replace(/^(Herrn?|Frau|Fr\.|Hr\.)\s+/i, '').trim();
    if (!/[A-Za-zÄÖÜäöü]{2,}\s+[A-Za-zÄÖÜäöü]{2,}/.test(s) || /\d/.test(s)) continue;
    const n = splitName(s);
    if (!n.lastName) continue;
    // "Müller Jürgen" (Nachname zuerst, nach Titel) erkennen wir nicht sicher → so übernehmen
    out.push({ ...n, function: fn, email, phone: phone.trim() });
  }
  return out;
}

export interface WorkbookResult {
  companies: ImpCompany[];
  kind: 'firmenkartei' | 'liste';
  warnings: string[];
  stats: { companies: number; trades: number; gisa: number; contacts: number };
}

export function parseCompanyWorkbook(sheets: Sheets): WorkbookResult {
  const warnings: string[] = [];
  // Firmenblatt suchen: bevorzugt „Firmen“, sonst das erste Blatt mit Spalte „Firma“
  const names = Object.keys(sheets);
  const firmName = names.find((n) => /^firmen$/i.test(n)) || names.find((n) => table(sheets[n], ['Firma']));
  const T = firmName ? table(sheets[firmName], ['Firma']) : null;
  if (!T) return { companies: [], kind: 'liste', warnings: ['Keine Tabelle mit der Spalte „Firma“ gefunden.'], stats: { companies: 0, trades: 0, gisa: 0, contacts: 0 } };
  const kartei = !!(T.has('ID') && sheets['Auswahl']);

  // Fachleistungen: Büronummer → Kostenbereich
  const kbOf = new Map<string, string>();
  const FL = table(sheets['Fachleistungen'], ['Kostenbereich', 'Interne Büronummer']);
  FL?.rows.forEach((r) => kbOf.set(str(FL.get(r, 'Interne Büronummer')), str(FL.get(r, 'Kostenbereich'))));

  // Gewerke je Firma mit Befugnis-Prüfstand
  const tradesOf = new Map<string, CompanyTrade[]>();
  const AU = table(sheets['Auswahl'], ['ID', 'Gewerk']);
  AU?.rows.forEach((r) => {
    const id = str(AU.get(r, 'ID'));
    if (!id) return;
    const t: CompanyTrade = {
      kb: str(AU.get(r, 'Kostenbereich')),
      nr: str(AU.get(r, 'Interne Büronummer')),
      name: str(AU.get(r, 'Gewerk')),
      befugnis: str(AU.get(r, 'Befugnis')) || undefined,
      gisaStatus: str(AU.get(r, 'GISA-Prüfstand')) || undefined,
    };
    const l = tradesOf.get(id) || [];
    if (!l.some((x) => x.nr === t.nr && x.name === t.name)) l.push(t);
    tradesOf.set(id, l);
  });

  // GISA-Befunde
  const gisaOf = new Map<string, CompanyGisa[]>();
  const GI = table(sheets['GISA-Abgleich'] || sheets['Registerfunde'], ['ID', 'GISA-Zahl']);
  GI?.rows.forEach((r) => {
    const id = str(GI.get(r, 'ID'));
    const zahl = str(GI.get(r, 'GISA-Zahl'));
    if (!id || !zahl) return;
    const l = gisaOf.get(id) || [];
    if (l.some((g) => g.zahl === zahl)) return;
    l.push({
      zahl,
      status: str(GI.get(r, 'Amtlicher Status')),
      wortlaut: str(GI.get(r, 'Amtlicher Gewerbewortlaut', 'Wortlaut lt. WKO')),
      inhaber: str(GI.get(r, 'Gewerbeinhaber laut GISA')),
      fn: str(GI.get(r, 'FN laut GISA')),
      standort: str(GI.get(r, 'Hauptstandort laut GISA', 'Standort lt. Kartei')),
      datum: date(GI.get(r, 'GISA-Prüfdatum', 'Recherchedatum')),
      quelle: str(GI.get(r, 'Quelle', 'Amtliche Quelle')),
      link: str(GI.get(r, 'Quellenlink')),
    });
    gisaOf.set(id, l);
  });

  // WKO-Profil (Befugnisse)
  const wkoOf = new Map<string, string>();
  const BE = table(sheets['Befugnisse'], ['ID', 'Profilquelle']);
  BE?.rows.forEach((r) => {
    const id = str(BE.get(r, 'ID'));
    const l = str(BE.get(r, 'Profilquelle'));
    if (id && /^https?:/.test(l) && !wkoOf.has(id)) wkoOf.set(id, l);
  });

  // Insolvenzprüfung
  const insOf = new Map<string, Company['insolvencyInfo']>();
  const IN = table(sheets['Insolvenzprüfung'], ['ID', 'Recherchebefund']);
  IN?.rows.forEach((r) => {
    const id = str(IN.get(r, 'ID'));
    if (!id) return;
    insOf.set(id, {
      gericht: str(IN.get(r, 'Gericht')),
      az: str(IN.get(r, 'Aktenzeichen')),
      einordnung: str(IN.get(r, 'Einordnung')),
      quelle: str(IN.get(r, 'Fallquelle')),
      edikt: str(IN.get(r, 'Ediktsbefund')),
      datum: date(IN.get(r, 'Prüfdatum', 'Recherchedatum')),
    });
  });

  // Verbindungen (Konzern, Gesellschafter …)
  const conOf = new Map<string, NonNullable<Company['connections']>>();
  const VB = table(sheets['Verbindungen'], ['ID', 'Gesellschaft / Gruppe']);
  VB?.rows.forEach((r) => {
    const id = str(VB.get(r, 'ID'));
    const name = str(VB.get(r, 'Gesellschaft / Gruppe'));
    if (!id || !name) return;
    const l = conOf.get(id) || [];
    l.push({ name, art: str(VB.get(r, 'Art der Verbindung')), link: str(VB.get(r, 'Quellenlink')) });
    conOf.set(id, l);
  });

  const companies: ImpCompany[] = [];
  let nTrades = 0,
    nGisa = 0,
    nContacts = 0;
  for (const r of T.rows) {
    const name = str(T.get(r, 'Firma', 'Firmenname', 'Name'));
    if (!name) continue;
    const id = str(T.get(r, 'ID', 'Firmen-ID'));
    const street = str(T.get(r, 'Straße', 'Strasse', 'Adresse'));
    const zip = str(T.get(r, 'PLZ'));
    const city = str(T.get(r, 'Ort'));
    let trades = id ? tradesOf.get(id) || [] : [];
    if (!trades.length) {
      // aus den ersten drei Spalten („KB 1 … | KB 2 …“, „02 | 01“, „Abbruch | Baumeister“)
      const nrs = str(T.get(r, 'Interne Büronummer')).split('|').map((x) => x.trim());
      const gw = str(T.get(r, 'Gewerk', 'Gewerke', 'Branche')).split(/\s*[|,;]\s*/).filter(Boolean);
      const kbs = str(T.get(r, 'Kostenbereich')).split('|').map((x) => x.trim());
      trades = gw.map((g, i) => ({ name: g, nr: nrs[i] || undefined, kb: kbOf.get(nrs[i]) || (kbs.length === gw.length ? kbs[i] : kbs.length === 1 ? kbs[0] : undefined) }));
    }
    nTrades += trades.length;
    const gisa = id ? gisaOf.get(id) || [] : [];
    nGisa += gisa.length;
    const contactText = str(T.get(r, 'Kontakt', 'Ansprechperson', 'Ansprechpartner'));
    const persons = contactText ? parseContactText(contactText) : [];
    nContacts += persons.length;
    const web = str(T.get(r, 'Website', 'Webseite', 'Homepage', 'Internet'));
    const extra: Partial<Company> = {
      extId: id || undefined,
      street,
      zip,
      city,
      web: web.replace(/^https?:\/\//, '').replace(/\/$/, ''),
      fn: str(T.get(r, 'FN', 'Firmenbuchnummer')),
      trades,
      group: str(T.get(r, 'Gruppe', 'Konzern')),
      legalStatus: str(T.get(r, 'Rechtsträger')),
      insolvency: str(T.get(r, 'Insolvenz')),
      insolvencyInfo: id ? insOf.get(id) || null : null,
      gisa,
      connections: id ? conOf.get(id) || [] : [],
      eviUrl: str(T.get(r, 'EVI-Link')),
      wkoUrl: id ? wkoOf.get(id) || '' : '',
      webCheck: str(T.get(r, 'Webbefund')),
      webCheckDate: date(T.get(r, 'Web-Datum')) || null,
      emailSuggestion: str(T.get(r, 'E-Mail-Vorschlag')),
      origin: str(T.get(r, 'Herkunft')),
      sources: str(T.get(r, 'Erstquelle', 'Quelle')),
      contactText,
      uid: str(T.get(r, 'UID', 'UID-Nr.', 'UID-Nummer')).replace(/\s/g, '').toUpperCase() || undefined,
    };
    // leere Angaben nicht übertragen
    for (const k of Object.keys(extra) as (keyof Company)[]) {
      const v = extra[k] as any;
      if (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length)) delete extra[k];
    }
    companies.push({
      name,
      trade: trades.map((t) => t.name).join(', '),
      email: str(T.get(r, 'E-Mail', 'Email', 'Mail')),
      phone: str(T.get(r, 'Telefon', 'Tel', 'Tel.')),
      address: [street, [zip, city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      web: extra.web,
      uid: extra.uid,
      persons,
      extra,
    });
  }
  if (!companies.length) warnings.push('In der Tabelle wurden keine Firmen gefunden.');
  return { companies, kind: kartei ? 'firmenkartei' : 'liste', warnings, stats: { companies: companies.length, trades: nTrades, gisa: nGisa, contacts: nContacts } };
}
