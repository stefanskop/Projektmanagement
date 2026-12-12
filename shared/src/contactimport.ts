// Import von Firmen & Kontakten: Kontaktliste als PDF (Baumaster bzw. gleicher Aufbau), Outlook-Visitenkarten (vCard .vcf), Outlook-CSV
import type { PdfPage } from './baumaster';

export interface ImpPerson {
  title?: string;
  firstName: string;
  lastName: string;
  function?: string;
  email?: string;
  phone?: string;
  mobile?: string;
}
export interface ImpCompany {
  name: string; // '' = ohne Firma
  trade?: string;
  email?: string;
  phone?: string;
  address?: string;
  uid?: string;
  web?: string;
  persons: ImpPerson[];
  /** weitere Firmenangaben (Firmenkartei: ID, Gewerke, GISA, Firmenbuch …) */
  extra?: Partial<import('./model').Company>;
}

const clean = (s?: string) => (s || '').replace(/\s+/g, ' ').trim();
const TITLES = /^(Ing\.?|DI|Dipl\.-Ing\.?|Dipl\.Ing\.?|Dipl\.-Kfm\.?|Mag\.?|Mag\.a|Dr\.?|Dr\.in|Bmstr\.?|Bmst\.?|BM|Baumeister|Prof\.?|MSc|BSc|MBA|Arch\.?|DI\(FH\)|FH-Prof\.?|Ök\.-Rat|KR|Komm\.-Rat|Bakk\.?|Mst\.?|Ing\.in)$/i;

/** "Dipl.-Ing. Max Muster" → Titel, Vorname, Nachname (Nachname = letztes Wort) */
export function splitName(full: string): { title: string; firstName: string; lastName: string } {
  const words = clean(full).split(' ').filter(Boolean);
  const title: string[] = [];
  while (words.length > 1 && TITLES.test(words[0])) title.push(words.shift()!);
  const lastName = words.length > 1 ? words.pop()! : words.pop() || '';
  return { title: title.join(' '), firstName: words.join(' '), lastName };
}

// ---------------------------------------------------------------- PDF-Kontaktliste
/**
 * Kontaktliste mit den Spalten Firma/Name · Gewerk/Position · E-Mail · Telefon · Adresse
 * (Baumaster „Kontakte-Liste“). Firmenzeilen stehen am linken Rand, Personen sind eingerückt.
 */
export function parseContactListPdf(pages: PdfPage[]): { companies: ImpCompany[]; warnings: string[] } {
  const warnings: string[] = [];
  const companies: ImpCompany[] = [];
  const byName = new Map<string, ImpCompany>();
  let found = false;
  for (const pg of pages) {
    const words = pg.words;
    // Spaltenköpfe suchen
    const hName = words.find((w) => /^Firma\/?/.test(w.s));
    if (!hName) continue;
    // weitere Spaltenköpfe in derselben Zeile wie „Firma/Name“
    const head = (re: RegExp) => words.find((w) => Math.abs(w.y - hName.y) < 3 && re.test(w.s));
    const hTrade = head(/^Gewerk/);
    const hMail = head(/^E-?$|^E-Mail/);
    const hTel = head(/^Telefon/);
    const hAdr = head(/^Adresse/);
    if (!hName || !hTrade || !hMail || !hTel || !hAdr) continue;
    found = true;
    const cols = [hName.x, hTrade.x, hMail.x, hTel.x, hAdr.x];
    const colOf = (x: number) => (x >= cols[4] - 2 ? 4 : x >= cols[3] - 2 ? 3 : x >= cols[2] - 2 ? 2 : x >= cols[1] - 2 ? 1 : 0);
    const body = words.filter((w) => w.y > hName.y + 4 && !/^Seite\s*\d/.test(w.s) && !(w.y > pg.height - 40));
    // Zeilen bilden
    const lines: { y: number; words: typeof body }[] = [];
    for (const w of [...body].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const l = lines.find((l) => Math.abs(l.y - w.y) < 2.5);
      if (l) l.words.push(w);
      else lines.push({ y: w.y, words: [w] });
    }
    lines.sort((a, b) => a.y - b.y);
    // Datensätze: neue Zeile in der Namensspalte mit Abstand > 14 pt oder anderer Einrückung
    type Rec = { indent: number; y: number; lastY: number; cells: string[][] };
    const recs: Rec[] = [];
    for (const l of lines) {
      const ws = l.words.sort((a, b) => a.x - b.x);
      const first = ws[0];
      void first;
      const nameWords = ws.filter((w) => colOf(w.x) === 0);
      const cur = recs[recs.length - 1];
      const startsNew = !cur || (nameWords.length > 0 && (l.y - cur.lastY > 14 || Math.abs(nameWords[0].x - cur.indent) > 4));
      const rec: Rec = startsNew ? { indent: nameWords[0]?.x ?? first.x, y: l.y, lastY: l.y, cells: [[], [], [], [], []] } : cur!;
      if (startsNew) recs.push(rec);
      // Zellen zeilenweise sammeln (je Zeile ein Eintrag, damit Umbrüche erkennbar bleiben)
      // Wörter einer Zelle zusammensetzen; direkt aneinander stehende Teile (z.B. „Dr.-“ „Hans-“) ohne Leerzeichen
      const perCol: string[] = ['', '', '', '', ''];
      const lastEnd: number[] = [-99, -99, -99, -99, -99];
      for (const w of ws) {
        const c = colOf(w.x);
        perCol[c] += perCol[c] && w.x - lastEnd[c] > 1.2 ? ' ' + w.s : w.s;
        lastEnd[c] = w.x + (w.w || 0);
      }
      perCol.forEach((p, i) => p && rec.cells[i].push(p));
      rec.lastY = l.y;
    }
    let company: ImpCompany | null = null;
    for (const r of recs) {
      const [name, trade, mail, tel, adr] = r.cells;
      const joinWrap = (parts: string[]) => clean(parts.join(' '));
      const email = mail.join('').replace(/\s+/g, '');
      const phone = clean(tel.reduce((s, p) => (s && /^[-/]/.test(p) ? s + p : s ? s + ' ' + p : p), ''));
      const isCompany = Math.abs(r.indent - cols[0]) <= 4;
      if (isCompany) {
        const nm = clean(name.join(' '));
        if (!nm) continue;
        const key = nm.toLowerCase();
        company = byName.get(key) || null; // Firma über Seitenumbruch wiederholt
        if (!company) {
          company = { name: nm, trade: joinWrap(trade), email, phone, address: joinWrap(adr), persons: [] };
          byName.set(key, company);
          companies.push(company);
        }
      } else {
        const full = clean(name.join(' '));
        if (!full) continue;
        if (!company) {
          company = { name: '', persons: [] };
          companies.push(company);
        }
        const n = splitName(full);
        const p: ImpPerson = { ...n, function: joinWrap(trade), email, phone };
        if (!company.persons.some((x) => x.firstName === p.firstName && x.lastName === p.lastName)) company.persons.push(p);
      }
    }
  }
  if (!found) warnings.push('In der PDF-Datei wurde keine Kontaktliste mit den Spalten „Firma/Name, Gewerk/Position, E-Mail, Telefon, Adresse“ gefunden.');
  return { companies, warnings };
}

// ---------------------------------------------------------------- vCard (Outlook-Visitenkarte)
function decodeQP(s: string, charset: string) {
  const bytes: number[] = [];
  const src = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '=' && /^[0-9A-F]{2}$/i.test(src.substr(i + 1, 2))) {
      bytes.push(parseInt(src.substr(i + 1, 2), 16));
      i += 2;
    } else bytes.push(src.charCodeAt(i) & 255);
  }
  try {
    return new TextDecoder(/1252|latin|8859/i.test(charset) ? 'windows-1252' : 'utf-8').decode(new Uint8Array(bytes));
  } catch {
    return String.fromCharCode(...bytes);
  }
}

const unesc = (s: string) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1');

export function parseVcards(text: string): ImpCompany[] {
  // Zeilenumbrüche/Faltungen auflösen (auch Quoted-Printable-Fortsetzungen)
  const raw = text.replace(/\r\n/g, '\n').replace(/=\n/g, '=\u0000').split('\n');
  const lines: string[] = [];
  for (const l of raw) {
    if (/^[ \t]/.test(l) && lines.length) lines[lines.length - 1] += l.slice(1);
    else if (lines.length && /=\u0000$/.test(lines[lines.length - 1])) lines[lines.length - 1] = lines[lines.length - 1].replace(/=\u0000$/, '') + l;
    else lines.push(l);
  }
  const cards: Record<string, { params: string; value: string }[]>[] = [];
  let cur: Record<string, { params: string; value: string }[]> | null = null;
  for (const l0 of lines) {
    const l = l0.replace(/\u0000/g, '');
    if (/^BEGIN:VCARD/i.test(l)) cur = {};
    else if (/^END:VCARD/i.test(l)) {
      if (cur) cards.push(cur);
      cur = null;
    } else if (cur) {
      const m = /^(?:[\w-]+\.)?([\w-]+)((?:;[^:]*)?):(.*)$/.exec(l);
      if (!m) continue;
      const key = m[1].toUpperCase();
      let value = m[3];
      const params = m[2] || '';
      if (/ENCODING=QUOTED-PRINTABLE|;QUOTED-PRINTABLE/i.test(params)) value = decodeQP(value, (/CHARSET=([\w-]+)/i.exec(params) || [])[1] || 'utf-8');
      (cur[key] ||= []).push({ params: params.toUpperCase(), value });
    }
  }
  const out = new Map<string, ImpCompany>();
  for (const c of cards) {
    const get = (k: string) => c[k]?.[0]?.value || '';
    const n = get('N').split(';').map(unesc);
    const fn = unesc(get('FN'));
    const org = unesc(get('ORG').split(';')[0] || '');
    let person: ImpPerson | null = null;
    if (n[0] || n[1]) person = { title: clean(n[3]), firstName: clean([n[1], n[2]].filter(Boolean).join(' ')), lastName: clean(n[0]) };
    else if (fn && fn !== org) person = { ...splitName(fn) };
    const tels = c.TEL || [];
    const tel = (re: RegExp) => tels.find((t) => re.test(t.params))?.value || '';
    const mobile = tel(/CELL/);
    const work = tel(/WORK/) || tels.find((t) => !/CELL|FAX/.test(t.params))?.value || '';
    const emails = (c.EMAIL || []).map((e) => e.value.trim()).filter(Boolean);
    const adrRec = (c.ADR || []).find((a) => /WORK/.test(a.params)) || (c.ADR || [])[0];
    let address = '';
    if (adrRec) {
      const a = adrRec.value.split(';').map(unesc);
      // PO;ext;Straße;Ort;Region;PLZ;Land
      address = clean([a[2], [a[5], a[3]].filter(Boolean).join(' '), a[6]].filter((x) => clean(x)).join(', '));
    }
    const key = org.toLowerCase();
    const co = out.get(key) || { name: org, persons: [] as ImpPerson[] };
    out.set(key, co);
    if (org && !co.address && address) co.address = address;
    if (org && !co.web && get('URL')) co.web = get('URL');
    if (person) {
      co.persons.push({ ...person, function: clean(unesc(get('TITLE')) || unesc(get('ROLE'))), email: emails[0] || '', phone: clean(work), mobile: clean(mobile) });
    } else if (org) {
      co.email ||= emails[0] || '';
      co.phone ||= clean(work || mobile);
    }
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- Outlook-CSV
function parseCsv(text: string): string[][] {
  const sep = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** Outlook „Exportieren → CSV“ (deutsche oder englische Spaltennamen) */
export function parseOutlookCsv(text: string): ImpCompany[] {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  if (rows.length < 2) return [];
  const h = rows[0].map((x) => x.trim().toLowerCase());
  const col = (...names: string[]) => names.map((n) => h.indexOf(n.toLowerCase())).find((i) => i >= 0) ?? -1;
  const ix = {
    title: col('Anrede', 'Titel', 'Title'),
    first: col('Vorname', 'First Name'),
    middle: col('Weitere Vornamen', 'Middle Name'),
    last: col('Nachname', 'Last Name'),
    company: col('Firma', 'Company'),
    job: col('Position', 'Job Title'),
    dept: col('Abteilung', 'Department'),
    mail: col('E-Mail-Adresse', 'E-mail Address', 'E-Mail Address'),
    tel: col('Telefon geschäftlich', 'Business Phone'),
    mobile: col('Mobiltelefon', 'Mobile Phone'),
    street: col('Straße geschäftlich', 'Business Street'),
    zip: col('Postleitzahl geschäftlich', 'Business Postal Code'),
    city: col('Ort geschäftlich', 'Business City'),
    country: col('Land/Region geschäftlich', 'Business Country/Region'),
    web: col('Webseite', 'Web Page'),
    cat: col('Kategorien', 'Categories'),
  };
  if (ix.last < 0 && ix.company < 0) return [];
  const out = new Map<string, ImpCompany>();
  for (const r of rows.slice(1)) {
    const g = (i: number) => (i >= 0 ? clean(r[i]) : '');
    const org = g(ix.company);
    const key = org.toLowerCase();
    const co = out.get(key) || { name: org, persons: [] as ImpPerson[] };
    out.set(key, co);
    const address = [g(ix.street), [g(ix.zip), g(ix.city)].filter(Boolean).join(' '), g(ix.country)].filter(Boolean).join(', ');
    if (org && address && !co.address) co.address = address;
    if (org && g(ix.web) && !co.web) co.web = g(ix.web);
    if (org && g(ix.cat) && !co.trade) co.trade = g(ix.cat);
    if (g(ix.first) || g(ix.last))
      co.persons.push({
        title: /^(herr|frau|mr\.?|mrs\.?|ms\.?)$/i.test(g(ix.title)) ? '' : g(ix.title),
        firstName: [g(ix.first), g(ix.middle)].filter(Boolean).join(' '),
        lastName: g(ix.last),
        function: g(ix.job) || g(ix.dept),
        email: g(ix.mail),
        phone: g(ix.tel),
        mobile: g(ix.mobile),
      });
    else if (org) {
      co.email ||= g(ix.mail);
      co.phone ||= g(ix.tel);
    }
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- Gewerke
/** "Elektriker, HKLS Installationen" → ["Elektriker", "HKLS Installationen"] */
export function tradesOf(s?: string | null) {
  return (s || '')
    .split(/\s*[,;/]\s*|\s+\+\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Text aus einem Firmenverzeichnis (FirmenABC, WKO, Herold, Impressum) → Kontaktdaten */
export function parsePastedCompany(text: string) {
  const t = text.replace(/\r/g, '');
  const email = (t.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [])[0] || '';
  const web = (t.match(/\b(?:https?:\/\/)?(?:www\.)[\w-]+(?:\.[\w-]+)+(?:\/[^\s]*)?/i) || [])[0] || '';
  const uid = ((t.match(/\bATU\s?\d{8}\b/i) || [])[0] || '').replace(/\s/g, '').toUpperCase();
  const fn = (t.match(/\bFN\s?\d{1,6}\s?[a-z]\b/i) || [])[0] || '';
  const phone = clean((t.match(/(?:Tel(?:efon)?\.?:?\s*)?((?:\+43|0043|0)[\d\s/()-]{6,})/i) || [])[1] || '');
  // Adresse: Zeile mit Straße + Hausnummer und Zeile/Teil mit 4-stelliger PLZ
  const lines = t.split('\n').map(clean).filter(Boolean);
  let address = '';
  const plz = lines.findIndex((l) => /\b\d{4}\s+[A-ZÄÖÜ][\wäöüß.\- ]+/.test(l) && !/@|tel|fax/i.test(l));
  if (plz >= 0) {
    const l = lines[plz];
    if (/\d+[a-z]?\s*,?\s*\d{4}\s/.test(l)) address = l;
    else if (plz > 0 && /\d/.test(lines[plz - 1]) && !/@|tel|fax/i.test(lines[plz - 1])) address = `${lines[plz - 1]}, ${l}`;
    else address = l;
  }
  return { email, web, uid, fn, phone, address: address.replace(/^Adresse:?\s*/i, '') };
}

// ---------------------------------------------------------------- E-Mail-Signatur
const LEGAL = /(\bGmbH\b|\bm\.\s?b\.\s?H\.?|\bmbH\b|Ges\.?\s?m\.?\s?b\.?\s?H|\bGesmbH\b|\bKG\b|\bOG\b|\be\.\s?U\.?|\bAG\b|\bSE\b|\bZT\b|gesellschaft|Ziviltechnik|Genossenschaft|\beGen\b|\bVerein\b|Ingenieurb(ü|ue)ro|\bArchitekt(en|ur)?\b|\bBaumeister\b|\bBau(unternehmung|unternehmen)?\b|Tischlerei|Malerei|Spenglerei|Dachdeckerei|\bElektro|Installation|Metallbau|Schlosserei|Fliesen|Holzbau|Zimmerei|\bGemeinde\b|Stadtamt|Magistrat|Amt der|\bLand\s+O)/i;
const GREET = /^(mit\s+)?(freundlich\w*|besten?|herzlich\w*|liebe|viele|sch(ö|oe)ne)\s+gr(ü|ue)(ß|ss)\w*|^mfg\b|^lg\b|^vg\b|^best regards|^kind regards|^regards|^gr(ü|ue)(ß|ss)e|^danke|^vielen dank|^hochachtungsvoll/i;
const NOISE = /^(diese e-?mail|this e-?mail|disclaimer|vertraulich|confidential|bitte denken sie|please consider|sent from|von meinem|gesendet von|-{2,}|_{2,}|\*{2,})/i;
const isMobile = (p: string) => /^(\+43|0043|0)\s?\(?0?\)?\s?6[5-9]\d/.test(p.replace(/[^\d+]/g, '').replace(/^0043/, '+43').replace(/^\+430/, '+43')) || /^(\+43|0043)\s?6[5-9]/.test(p) || /^06[5-9]/.test(p.trim());

export interface SignatureResult {
  company: { name: string; address: string; phone: string; email: string; web: string; uid: string; fn: string };
  person: ImpPerson | null;
}

/** E-Mail-Signatur (oder Visitenkarten-Text) → Firma + Ansprechperson */
export function parseSignature(text: string): SignatureResult {
  // Trennzeichen in einzeiligen Signaturen ("Tel 0732 … | office@…") in Zeilen auflösen
  let lines = text
    .replace(/\r/g, '')
    .split('\n')
    .flatMap((l) => l.split(/\s+[|·•]\s+|\s{3,}/))
    .map(clean)
    .filter(Boolean);
  const gi = lines.findIndex((l) => GREET.test(l));
  if (gi >= 0 && gi < lines.length - 1) lines = lines.slice(gi + 1);
  const ni = lines.findIndex((l) => NOISE.test(l));
  if (ni > 1) lines = lines.slice(0, ni);

  const emails = [...text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0]);
  const general = emails.find((e) => /^(office|info|buero|büro|kontakt|contact|mail|post|zentrale|verwaltung|service)@/i.test(e));
  const personal = emails.find((e) => e !== general);
  // Telefonnummern mit Bezeichnung
  let phone = '',
    mobile = '';
  const phoneRe = /((?:\+|00)\s?\d{2}[\d\s/()\-.]{6,}\d|0\d[\d\s/()\-.]{5,}\d)/;
  for (const l of lines) {
    if (/@|www\.|https?:/i.test(l) && !/tel|mobil|handy|fon/i.test(l)) continue;
    const m = phoneRe.exec(l);
    if (!m) continue;
    const nr = clean(m[1]);
    if (/fax|^f[.:]/i.test(l)) continue;
    if (/mobil|handy|mob\.|^m[.:]|cell/i.test(l)) mobile ||= nr;
    else if (/tel|fon|phone|^t[.:]/i.test(l)) phone ||= nr;
    else if (isMobile(nr)) mobile ||= nr;
    else phone ||= nr;
  }
  const base = parsePastedCompany(lines.join('\n'));
  // Firma: Zeile mit Rechtsform/Branchenbegriff, ohne Kontaktangaben
  const contactLike = (l: string) => /@|www\.|https?:|\d{4}\s+[A-ZÄÖÜ]|tel|fax|mobil|uid|atu\d|fn\s?\d/i.test(l);
  let companyLine = lines.find((l) => LEGAL.test(l) && !contactLike(l) && l.length < 90) || '';
  companyLine = companyLine.replace(/\s*[,–-]\s*(?:[A-ZÄÖÜ][\wäöüß.-]+\s?)*\d.*$/, '').trim();
  // Person: erste Zeile, die wie ein Name aussieht (2–5 Wörter, keine Ziffern, nicht die Firma)
  const nameLike = (l: string) =>
    !contactLike(l) && !/\d/.test(l) && l !== companyLine && !LEGAL.test(l) && /^([A-ZÄÖÜ][\wäöüßéèáàç.'-]*\.?\s+){1,4}[A-ZÄÖÜ][\wäöüßéèáàç'-]+(,?\s*(MSc|BSc|MBA|MA|BA|MEng|BEng))?$/.test(l);
  const pi = lines.findIndex((l) => nameLike(l) && !/^(leit|gesch|projekt|bau|team)/i.test(l));
  let person: ImpPerson | null = null;
  if (pi >= 0) {
    const n = splitName(lines[pi].replace(/,?\s*(MSc|BSc|MBA|MA|BA|MEng|BEng)$/, ''));
    const next = lines[pi + 1];
    const FUNC = /leit|führ|fuehr|techni|plan|polier|projekt|assist|sekret|meister|inhaber|vertrieb|verkauf|büro|buero|architekt|ingenieur|kalkul|einkauf|disponent|monteur|kaufm|manag|direkt|prokur|bauherr|sachbearb|referent|koordin|obmann|bürgermeister|ziviltechn|statik|gf\b|ceo|cto|head|lead|engineer/i;
    const fn = next && !contactLike(next) && next !== companyLine && next.length < 60 && (!nameLike(next) || FUNC.test(next)) ? next : '';
    person = { ...n, function: fn, email: personal || (general && !personal ? '' : ''), phone: phone && !mobile ? '' : '', mobile };
    // Durchwahl/Mobil gehört eher zur Person, Zentrale zur Firma
    if (mobile) person.mobile = mobile;
    if (personal) person.email = personal;
  }
  // Firmenname aus der Mail-Domain ableiten, falls keine Zeile passt
  if (!companyLine && (general || personal)) {
    const d = (general || personal)!.split('@')[1].split('.')[0];
    if (!/^(gmail|gmx|aon|hotmail|outlook|yahoo|icloud|a1|chello|live|web)$/i.test(d)) companyLine = d.charAt(0).toUpperCase() + d.slice(1);
  }
  return {
    company: { name: companyLine, address: base.address, phone, email: general || (person ? '' : personal || ''), web: base.web, uid: base.uid, fn: base.fn },
    person,
  };
}

// ---------------------------------------------------------------- Firmen-Abgleich (Dubletten)
const LEGAL_WORDS = new Set(['gmbh', 'gesmbh', 'gesmbhco', 'mbh', 'ges', 'gesellschaft', 'co', 'kg', 'og', 'eu', 'ag', 'se', 'nfg', 'nfgkg', 'und', 'der', 'die', 'das', 'firma', 'fa', 'ing', 'bmst', 'di', 'mag', 'dr', 'dipl']);
const umlaut = (s: string) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
/** Kernname ohne Rechtsform/Titel: "Irkowsky & Leitner Gesellschaft m.b.H." → "irkowsky leitner" */
export function coreName(name?: string | null) {
  return umlaut(name || '')
    .replace(/\bm\.?\s?b\.?\s?h\.?/g, ' ')
    .replace(/\bges\.?\s?m\.?\s?b\.?\s?h\.?/g, ' ')
    .replace(/\be\.\s?u\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !LEGAL_WORDS.has(w))
    .join(' ')
    .trim();
}
const FREE = /^(gmail\.com|googlemail\.com|gmx\.\w+|aon\.at|a1\.net|chello\.at|hotmail\.\w+|outlook\.\w+|live\.\w+|yahoo\.\w+|icloud\.com|me\.com|web\.de|liwest\.at|drei\.at|kabsi\.at|utanet\.at|inode\.at|tele2\.at|magenta\.at|t-online\.de)$/i;
export const mailDomain = (e?: string | null) => {
  const d = (e || '').split(/[;,\s]/)[0].split('@')[1]?.toLowerCase().trim() || '';
  return d && !FREE.test(d) ? d : '';
};
const tokens = (s: string) => new Set(coreName(s).split(' ').filter((w) => w.length >= 4));

/** Wahrscheinlich dieselbe Firma? (Kernname gleich, oder gleiche Mail-Domain + gemeinsames Namenswort, Ort passt) */
export function sameCompany(a: { name: string; email?: string; zip?: string; city?: string; address?: string; web?: string }, b: { name: string; email?: string; zip?: string; city?: string; address?: string; web?: string }) {
  const ca = coreName(a.name),
    cb = coreName(b.name);
  if (!ca || !cb) return false;
  const placeA = (a.zip || (a.address || '').match(/\b\d{4}\b/)?.[0] || '').trim();
  const placeB = (b.zip || (b.address || '').match(/\b\d{4}\b/)?.[0] || '').trim();
  const placeOk = !placeA || !placeB || placeA === placeB;
  if (ca === cb) return placeOk;
  const ta = tokens(a.name),
    tb = tokens(b.name);
  const common = [...ta].filter((t) => tb.has(t)).length;
  const da = mailDomain(a.email) || (a.web || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].toLowerCase();
  const db = mailDomain(b.email) || (b.web || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].toLowerCase();
  // Name abweichend: nur mit bekanntem, gleichem Standort (sonst z.B. Niederlassungen derselben Firma)
  const samePlace = !!placeA && placeA === placeB;
  if (da && da === db && common >= 1 && samePlace) return true;
  // ein Name enthält den anderen vollständig ("Irkowsky Leitner" ⊂ "Irkowsky Leitner Gesellschaft …")
  if (samePlace && common >= 1 && (ca.startsWith(cb + ' ') || cb.startsWith(ca + ' ')) && Math.min(ca.length, cb.length) >= 6) return true;
  return false;
}

// ---------------------------------------------------------------- Firma zu einem Namen finden (für alle Importe)
type CoLike = { id: string; name: string; email?: string | null; zip?: string | null; city?: string | null; address?: string | null; web?: string | null };
/**
 * Vorhandene Firma zu einem Namen aus einer Importdatei suchen.
 * Reihenfolge: gleicher Name → gleicher Kernname ohne Rechtsform („XY GmbH“ = „XY Ges.m.b.H.“) → sameCompany (Mail-Domain/Ort).
 * Mit `loose` zusätzlich: alle Namenswörter kommen in genau EINER Firma vor („Mayr“ → „Elektro Mayr GmbH“), nie bei mehreren Treffern.
 */
export function findCompany<T extends CoLike>(name: string, companies: T[], opts: { email?: string; address?: string; loose?: boolean } = {}): T | undefined {
  const n = clean(name).toLowerCase();
  if (!n) return undefined;
  const exact = companies.find((c) => clean(c.name).toLowerCase() === n);
  if (exact) return exact;
  const core = coreName(name);
  if (!core) return undefined;
  const byCore = companies.filter((c) => coreName(c.name) === core);
  if (byCore.length === 1) return byCore[0];
  const probe = { name, email: opts.email, address: opts.address };
  if (byCore.length > 1) return byCore.find((c) => sameCompany(probe, c as any)) || byCore[0];
  const similar = companies.find((c) => sameCompany(probe, c as any));
  if (similar) return similar;
  if (opts.loose && core.replace(/\s/g, '').length >= 4) {
    const words = core.split(' ');
    const hits = companies.filter((c) => {
      const cw = new Set(coreName(c.name).split(' '));
      return words.every((w) => cw.has(w));
    });
    if (hits.length === 1) return hits[0];
  }
  return undefined;
}
