// Import von Firmen & Kontakten: PDF-Kontaktliste (Baumaster), Outlook-Visitenkarten (.vcf), Outlook-CSV.
// Firmen und Kontakte sind projektübergreifend gespeichert – sie bleiben erhalten, auch wenn Projekte gelöscht werden.
import { useMemo, useState } from 'react';
import { save, saveMany, getRec } from '../db';
import { uuid } from '../../../shared/src/index';
import { useGlobal } from '../data';
import { extractPdf } from '../pdfextract';
import { Modal } from './ui';
import { sameCompany, coreName, mailDomain, parseCompanyWorkbook, parseContactListPdf, parseVcards, parseOutlookCsv, type ImpCompany, type ImpPerson, type Company, type Contact, type Project } from '../../../shared/src/index';

const norm = (s?: string | null) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Text einer Datei lesen: UTF-8, sonst Windows-1252 (ältere Outlook-Exporte) */
async function readText(f: File) {
  const buf = await f.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

type Plan = {
  co: ImpCompany;
  existing?: Company;
  coChanges: string[];
  persons: { p: ImpPerson; existing?: Contact; changes: string[] }[];
};

const CO_FIELDS: [keyof ImpCompany, keyof Company, string][] = [
  ['trade', 'trade', 'Gewerk'],
  ['email', 'email', 'E-Mail'],
  ['phone', 'phone', 'Telefon'],
  ['address', 'address', 'Adresse'],
  ['uid', 'uid', 'UID'],
  ['web', 'web', 'Webseite'],
];
/** Bezeichnungen der Zusatzfelder (Firmenkartei) */
const EXTRA_LABEL: Record<string, string> = {
  extId: 'Firmen-ID',
  street: 'Straße',
  zip: 'PLZ',
  city: 'Ort',
  fn: 'FN',
  trades: 'Gewerke',
  group: 'Gruppe',
  legalStatus: 'Firmenbuch',
  insolvency: 'Insolvenz',
  insolvencyInfo: 'Insolvenzprüfung',
  gisa: 'GISA',
  connections: 'Verbindungen',
  eviUrl: 'EVI',
  wkoUrl: 'WKO',
  webCheck: 'Webbefund',
  webCheckDate: 'Web-Datum',
  emailSuggestion: 'E-Mail-Vorschlag',
  origin: 'Herkunft',
  sources: 'Quelle',
  contactText: 'Kontakt',
};
const same = (a: unknown, b: unknown) => (typeof a === 'string' || typeof b === 'string' ? norm(String(a ?? '')) === norm(String(b ?? '')) : JSON.stringify(a ?? null) === JSON.stringify(b ?? null));

/** Excel-Arbeitsmappe einlesen (alle Blätter außer reinen Gewerke-Registern) */
async function readWorkbook(f: File) {
  const m: any = await import('read-excel-file');
  const names: string[] = await m.readSheetNames(f);
  const hasFirmen = names.includes('Firmen');
  const sheets: Record<string, any[][]> = {};
  for (const n of names) {
    if (hasFirmen && /^(o?KB\d|oKB|Start|Gewerke$|Paketliste|Importbelege|Quellen|Firmenzuordnung)/i.test(n)) continue;
    sheets[n] = await m.default(f, { sheet: n });
  }
  return parseCompanyWorkbook(sheets);
}

const P_FIELDS: [keyof ImpPerson, keyof Contact, string][] = [
  ['title', 'title', 'Titel'],
  ['function', 'function', 'Funktion'],
  ['email', 'email', 'E-Mail'],
  ['phone', 'phone', 'Telefon'],
  ['mobile', 'mobile', 'Mobil'],
];

export function ContactImportDialog({ project, onClose }: { project?: Project; onClose: () => void }) {
  const { companies, contacts } = useGlobal();
  const [data, setData] = useState<ImpCompany[] | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [warn, setWarn] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [toProject, setToProject] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [show, setShow] = useState<'alle' | 'neu' | 'geaendert'>('alle');

  const read = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy('Lese Dateien …');
    const all: ImpCompany[] = [];
    const w: string[] = [];
    for (const f of Array.from(list)) {
      try {
        if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
          const r = parseContactListPdf(await extractPdf(await f.arrayBuffer()));
          all.push(...r.companies);
          w.push(...r.warnings.map((x) => `${f.name}: ${x}`));
        } else if (/\.xls[xm]$/i.test(f.name)) {
          setBusy(`Lese ${f.name} …`);
          const r = await readWorkbook(f);
          all.push(...r.companies);
          w.push(...r.warnings.map((x) => `${f.name}: ${x}`));
          if (r.kind === 'firmenkartei') w.push(`${f.name}: Firmenkartei erkannt – ${r.stats.companies} Firmen, ${r.stats.trades} Gewerkzuordnungen, ${r.stats.gisa} GISA-Befunde, ${r.stats.contacts} Ansprechpersonen.`);
        } else if (/\.vcf$/i.test(f.name) || /vcard/i.test(f.type)) all.push(...parseVcards(await readText(f)));
        else if (/\.csv$/i.test(f.name)) {
          const r = parseOutlookCsv(await readText(f));
          if (!r.length) w.push(`${f.name}: keine Outlook-Kontakte erkannt (Spalten „Vorname“, „Nachname“, „Firma“ …)`);
          all.push(...r);
        } else w.push(`${f.name}: Dateityp nicht unterstützt (PDF, Excel, VCF oder CSV)`);
      } catch (e: any) {
        w.push(`${f.name}: ${e.message || e}`);
      }
    }
    // gleiche Firmen aus mehreren Dateien zusammenführen
    const merged = new Map<string, ImpCompany>();
    for (const c of all) {
      const k = c.extra?.extId || norm(c.name);
      const m = merged.get(k);
      if (!m) merged.set(k, { ...c, persons: [...c.persons] });
      else {
        for (const [f] of CO_FIELDS) if (!m[f] && c[f]) (m as any)[f] = c[f];
        if (c.extra) m.extra = { ...(c.extra || {}), ...(m.extra || {}) };
        for (const p of c.persons) if (!m.persons.some((x) => norm(x.firstName + ' ' + x.lastName) === norm(p.firstName + ' ' + p.lastName))) m.persons.push(p);
      }
    }
    setFiles(Array.from(list).map((f) => f.name));
    setData([...merged.values()]);
    setWarn(w);
    setBusy('');
  };

  // Abgleich mit dem vorhandenen Bestand
  // Index für die unscharfe Zuordnung (Kernname, Namenswörter, Mail-Domain)
  const idx = useMemo(() => {
    const byTok = new Map<string, Company[]>();
    const add = (k: string, c: Company) => k && byTok.set(k, [...(byTok.get(k) || []), c]);
    for (const c of companies) {
      add('#' + coreName(c.name), c);
      for (const t of coreName(c.name).split(' ')) if (t.length >= 4) add(t, c);
      add('@' + mailDomain(c.email), c);
    }
    return byTok;
  }, [companies]);
  const candidates = (p: { name: string; email?: string }) => {
    const set = new Set<Company>();
    for (const k of ['#' + coreName(p.name), '@' + mailDomain(p.email), ...coreName(p.name).split(' ').filter((t) => t.length >= 4)]) for (const c of idx.get(k) || []) set.add(c);
    return [...set];
  };
  const claimed = new Set<string>(); // jede vorhandene Firma höchstens einmal zuordnen
  const plan: Plan[] = (data || []).map((co) => {
    const probe = { name: co.name, email: co.email, zip: co.extra?.zip, city: co.extra?.city, address: co.address, web: co.web };
    const free = (c: Company) => !c.extId || !co.extra?.extId || c.extId === co.extra.extId;
    const existing = co.name
      ? (co.extra?.extId && companies.find((c) => c.extId === co.extra!.extId)) ||
        companies.find((c) => norm(c.name) === norm(co.name) && (!co.extra?.zip || !c.zip || c.zip === co.extra.zip) && free(c)) ||
        candidates(probe).find((c) => free(c) && !claimed.has(c.id) && sameCompany(probe, c))
      : undefined;
    if (existing) claimed.add(existing.id);
    const diff = <A, B>(src: A, dst: B | undefined, fields: [keyof A, keyof B, string][]) =>
      fields.filter(([a, b]) => src[a] && norm(String(src[a])) !== norm(String((dst as any)?.[b] || '')) && (overwrite || !(dst as any)?.[b])).map(([, , l]) => l);
    const coChanges = existing
      ? [
          ...diff(co, existing, CO_FIELDS),
          ...Object.entries(co.extra || {})
            .filter(([k, v]) => !same(v, (existing as any)[k]) && (overwrite || !(existing as any)[k] || (Array.isArray((existing as any)[k]) && !(existing as any)[k].length)))
            .map(([k]) => EXTRA_LABEL[k] || k),
        ]
      : [];
    const pool = contacts.filter((c) => (c.companyId || null) === (existing?.id || null));
    const persons = co.persons.map((p) => {
      const ex =
        pool.find((c) => norm(c.firstName) === norm(p.firstName) && norm(c.lastName) === norm(p.lastName)) ||
        (p.email ? pool.find((c) => norm(c.email) === norm(p.email) && norm(c.lastName) === norm(p.lastName)) : undefined);
      return { p, existing: ex, changes: ex ? diff(p, ex, P_FIELDS) : [] };
    });
    return { co, existing, coChanges, persons };
  });
  const stats = {
    coNew: plan.filter((x) => x.co.name && !x.existing).length,
    coUpd: plan.filter((x) => x.existing && x.coChanges.length).length,
    pNew: plan.reduce((n, x) => n + x.persons.filter((p) => !p.existing).length, 0),
    pUpd: plan.reduce((n, x) => n + x.persons.filter((p) => p.existing && p.changes.length).length, 0),
    pAll: plan.reduce((n, x) => n + x.persons.length, 0),
  };

  const [err, setErr] = useState('');
  const run = async () => {
    setErr('');
    setBusy('Speichere …');
    try {
      await doRun();
    } catch (e: any) {
      setErr('Import fehlgeschlagen: ' + (e?.message || e) + '. Bereits gespeicherte Teile bleiben erhalten – der Import kann gefahrlos wiederholt werden, vorhandene Einträge werden dabei erkannt.');
    } finally {
      setBusy('');
    }
  };
  const doRun = async () => {
    const batch: { type: 'company' | 'contact'; id: string | null; set: Record<string, unknown> }[] = [];
    const newParticipants: { contactId: string; role: string }[] = [];
    for (const x of plan) {
      let companyId: string | null = x.existing?.id || null;
      const coPatch: Partial<Company> = {};
      for (const [a, b] of CO_FIELDS) if (x.co[a] && (overwrite || !(x.existing as any)?.[b])) (coPatch as any)[b] = x.co[a];
      for (const [k, v] of Object.entries(x.co.extra || {}))
        if (!x.existing || (!same(v, (x.existing as any)[k]) && (overwrite || !(x.existing as any)[k] || (Array.isArray((x.existing as any)[k]) && !(x.existing as any)[k].length)))) (coPatch as any)[k] = v;
      if (x.co.name && !x.existing) {
        companyId = uuid();
        batch.push({ type: 'company', id: companyId, set: { name: x.co.name, ...coPatch } });
      } else if (x.existing && x.coChanges.length) batch.push({ type: 'company', id: x.existing.id, set: coPatch });
      for (const { p, existing, changes } of x.persons) {
        const patch: Partial<Contact> = {};
        for (const [a, b] of P_FIELDS) if (p[a] && (overwrite || !(existing as any)?.[b])) (patch as any)[b] = p[a];
        let cid = existing?.id;
        if (!existing) {
          cid = uuid();
          batch.push({ type: 'contact', id: cid, set: { firstName: p.firstName, lastName: p.lastName, companyId, ...patch } });
        } else if (changes.length) batch.push({ type: 'contact', id: existing.id, set: patch });
        if (toProject && cid) newParticipants.push({ contactId: cid, role: p.function || x.co.trade || '' });
      }
    }
    for (let i = 0; i < batch.length; i += 200) {
      setBusy(`Speichere ${Math.min(i + 200, batch.length)}/${batch.length} …`);
      await saveMany(batch.slice(i, i + 200));
    }
    if (project && toProject && newParticipants.length) {
      const cur = (await getRec<Project>(project.id))?.participants || project.participants;
      const have = new Set(cur.map((p) => p.contactId));
      const add = newParticipants.filter((p) => !have.has(p.contactId)).map((p) => ({ ...p, defaultDistribution: true }));
      if (add.length) await save<Project>('project', project.id, { participants: [...cur, ...add] });
    }
    setBusy('');
    setDone(
      `Import abgeschlossen: ${stats.coNew} neue Firmen, ${stats.coUpd} Firmen ergänzt, ${stats.pNew} neue Kontakte, ${stats.pUpd} Kontakte ergänzt.` +
        (toProject && project ? ' Die Kontakte wurden dem Projekt zugeordnet.' : ''),
    );
  };

  if (done)
    return (
      <Modal
        title="Kontakte importiert"
        onClose={onClose}
        actions={
          <button className="btn primary" onClick={onClose}>
            OK
          </button>
        }
      >
        <p>{done}</p>
        <p className="small muted">Firmen und Kontakte stehen in allen Projekten und in der Kostenverfolgung zur Verfügung – auch wenn einzelne Projekte gelöscht werden.</p>
      </Modal>
    );

  const visible = plan.filter((x) => (show === 'neu' ? !x.existing || x.persons.some((p) => !p.existing) : show === 'geaendert' ? x.coChanges.length || x.persons.some((p) => p.changes.length) : true));
  return (
    <Modal
      title="Kontakte importieren"
      wide
      onClose={onClose}
      actions={
        <>
          {busy && <span className="badge orange">{busy}</span>}
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!data || !!busy || (!stats.coNew && !stats.coUpd && !stats.pNew && !stats.pUpd && !toProject)} onClick={run}>
            Importieren
          </button>
        </>
      }
    >
      <p className="small">
        Unterstützt werden: <b>Firmenliste/Firmenkartei als Excel</b> (.xlsx/.xlsm – alle Angaben inkl. Firmen-ID, Gewerke, GISA, Firmenbuch, Insolvenzprüfung, Verbindungen), <b>Kontaktliste als PDF</b> (z.B. Baumaster „Kontakte-Liste“ mit Firma, Gewerk, E-Mail, Telefon, Adresse), <b>Outlook-Visitenkarten</b> (.vcf – in Outlook Kontakt
        öffnen → Datei → Speichern unter → vCard, oder mehrere Kontakte als Visitenkarten weiterleiten) und <b>Outlook-Export</b> (.csv – Datei → Öffnen und Exportieren → Exportieren →
        Kommagetrennte Werte). Mehrere Dateien gleichzeitig möglich.
      </p>
      <label className="btn">
        <i className="fa-solid fa-folder-open" /> Dateien wählen (PDF, Excel, VCF, CSV)
        <input type="file" multiple accept=".pdf,.xlsx,.xlsm,.vcf,.csv,application/pdf,text/vcard,text/x-vcard,text/csv" hidden onChange={(e) => (read(e.target.files), (e.target.value = ''))} />
      </label>
      {!!files.length && <span className="small" style={{ marginLeft: 10 }}>{files.join(', ')}</span>}
      {err && (
        <div className="notice red" style={{ marginTop: 8 }}>
          {err}
        </div>
      )}
      {warn.map((w, i) => (
        <div key={i} className="notice" style={{ marginTop: 8 }}>
          {w}
        </div>
      ))}
      {data && (
        <>
          <div className="imp-stats">
            <span>
              <b>{plan.filter((x) => x.co.name).length}</b> Firmen · <b>{stats.pAll}</b> Kontakte gelesen
            </span>
            <span className="badge green">{stats.coNew} Firmen neu</span>
            <span className="badge blue">{stats.coUpd} Firmen ergänzt</span>
            <span className="badge green">{stats.pNew} Kontakte neu</span>
            <span className="badge blue">{stats.pUpd} Kontakte ergänzt</span>
          </div>
          <label className="check">
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> Vorhandene Angaben mit den Daten aus der Datei überschreiben (1:1). Ohne Haken werden nur leere
            Felder ergänzt.
          </label>
          {project && (
            <label className="check">
              <input type="checkbox" checked={toProject} onChange={(e) => setToProject(e.target.checked)} /> Alle importierten Kontakte zusätzlich diesem Projekt als Beteiligte zuordnen
            </label>
          )}
          <div className="kc-seg" style={{ margin: '8px 0' }}>
            {(['alle', 'neu', 'geaendert'] as const).map((k) => (
              <button key={k} className={show === k ? 'on' : ''} onClick={() => setShow(k)}>
                {k === 'alle' ? 'Alle' : k === 'neu' ? 'Nur neue' : 'Nur Änderungen'}
              </button>
            ))}
          </div>
          <div className="tablewrap" style={{ maxHeight: 420, overflowY: 'auto' }}>
            <table className="list imp-table">
              <thead>
                <tr>
                  <th>Firma / Name</th>
                  <th>Gewerk / Funktion</th>
                  <th>E-Mail</th>
                  <th>Telefon</th>
                  <th>Adresse</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visible.map((x, i) => (
                  <ImpRows key={i} x={x} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}

function St({ isNew, changes }: { isNew: boolean; changes: string[] }) {
  if (isNew) return <span className="badge green">neu</span>;
  if (changes.length) return <span className="badge blue" title={changes.join(', ')}>ergänzt: {changes.join(', ')}</span>;
  return <span className="badge">vorhanden</span>;
}

function ImpRows({ x }: { x: Plan }) {
  return (
    <>
      <tr className="imp-co">
        <td>
          <b>{x.co.name || 'Ohne Firma'}</b>
          {x.existing && x.existing.name.trim().toLowerCase() !== x.co.name.trim().toLowerCase() && <div className="small muted">= vorhanden als „{x.existing.name}“</div>}
        </td>
        <td>{x.co.trade}</td>
        <td className="small">{x.co.email}</td>
        <td className="small">{x.co.phone}</td>
        <td className="small">{x.co.address}</td>
        <td>{x.co.name && <St isNew={!x.existing} changes={x.coChanges} />}</td>
      </tr>
      {x.persons.map(({ p, existing, changes }, i) => (
        <tr key={i}>
          <td style={{ paddingLeft: 22 }}>{[p.title, p.firstName, p.lastName].filter(Boolean).join(' ')}</td>
          <td className="small">{p.function}</td>
          <td className="small">{p.email}</td>
          <td className="small">{[p.phone, p.mobile].filter(Boolean).join(' · ')}</td>
          <td />
          <td>
            <St isNew={!existing} changes={changes} />
          </td>
        </tr>
      ))}
    </>
  );
}
