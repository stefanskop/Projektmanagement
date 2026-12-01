// Firma + Ansprechperson schnell anlegen: E-Mail-Signatur, Visitenkarte oder Impressum einfügen → Felder werden erkannt
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { saveMany, getRec } from '../db';
import { useGlobal, useSettings } from '../data';
import { Modal } from './ui';
import { parseSignature, uuid, tradesOf, type Company, type Contact, type Project } from '../../../shared/src/index';

const norm = (s?: string | null) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const domainOf = (e?: string | null) => (e && e.includes('@') ? e.split('@')[1].toLowerCase().trim() : '');
const FREEMAIL = /^(gmail\.com|gmx\.\w+|aon\.at|a1\.net|chello\.at|hotmail\.\w+|outlook\.\w+|live\.\w+|yahoo\.\w+|icloud\.com|web\.de|liwest\.at)$/i;

type Co = { name: string; trade: string; address: string; phone: string; email: string; web: string; uid: string };
type Pe = { title: string; firstName: string; lastName: string; function: string; phone: string; mobile: string; email: string };

export function QuickAddDialog({ project, onClose }: { project?: Project; onClose: () => void }) {
  const { companies, contacts } = useGlobal();
  const settings = useSettings();
  const [text, setText] = useState('');
  const [co, setCo] = useState<Co>({ name: '', trade: '', address: '', phone: '', email: '', web: '', uid: '' });
  const [pe, setPe] = useState<Pe>({ title: '', firstName: '', lastName: '', function: '', phone: '', mobile: '', email: '' });
  const [withPerson, setWithPerson] = useState(true);
  const [target, setTarget] = useState<string>('new'); // 'new' oder ID einer vorhandenen Firma
  const [toProject, setToProject] = useState(!!project);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // Text erkennen (bei jeder Änderung des eingefügten Texts)
  useEffect(() => {
    if (!text.trim()) return;
    const r = parseSignature(text);
    setCo((c) => ({ ...c, name: r.company.name, address: r.company.address, phone: r.company.phone, email: r.company.email, web: r.company.web, uid: r.company.uid }));
    if (r.person) {
      setPe({ title: r.person.title || '', firstName: r.person.firstName, lastName: r.person.lastName, function: r.person.function || '', phone: r.person.phone || '', mobile: r.person.mobile || '', email: r.person.email || '' });
      setWithPerson(true);
    } else setWithPerson(false);
  }, [text]);

  // vorhandene Firma erkennen: gleicher Name oder gleiche Mail-Domain
  const match = useMemo(() => {
    const byName = co.name ? companies.find((c) => norm(c.name) === norm(co.name)) : undefined;
    if (byName) return byName;
    const dom = domainOf(co.email) || domainOf(pe.email) || co.web.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].toLowerCase();
    if (!dom || FREEMAIL.test(dom)) return undefined;
    return (
      companies.find((c) => domainOf(c.email) === dom || (c.web || '').toLowerCase().includes(dom)) ||
      companies.find((c) => contacts.some((k) => k.companyId === c.id && domainOf(k.email) === dom))
    );
  }, [co.name, co.email, co.web, pe.email, companies, contacts]);
  useEffect(() => setTarget(match ? match.id : 'new'), [match?.id]);
  const existing = target !== 'new' ? companies.find((c) => c.id === target) : undefined;
  const dupPerson = existing && withPerson ? contacts.find((k) => k.companyId === existing.id && norm(k.firstName) === norm(pe.firstName) && norm(k.lastName) === norm(pe.lastName)) : undefined;

  const tradeOptions = useMemo(() => [...new Set([...settings.trades, ...companies.flatMap((c) => tradesOf(c.trade))])].sort((a, b) => a.localeCompare(b, 'de')), [settings.trades, companies]);

  const paste = async () => {
    try {
      setText(await navigator.clipboard.readText());
    } catch {
      setMsg('Einfügen aus der Zwischenablage ist hier nicht erlaubt – bitte mit Strg+V bzw. lange tippen → Einsetzen ins Feld einfügen.');
    }
  };
  const fromWeb = async () => {
    setMsg('Suche auf der Homepage …');
    try {
      const r = await api<{ source: string; address: string; phone: string; email: string; uid: string; web: string }>('/api/lookup/website', { body: co.web ? { url: co.web } : { email: co.email || pe.email } });
      const n = { ...co };
      const got: string[] = [];
      (['address', 'phone', 'email', 'uid', 'web'] as const).forEach((k) => {
        if (!n[k] && r[k]) {
          n[k] = r[k];
          got.push(k === 'address' ? 'Adresse' : k === 'phone' ? 'Telefon' : k === 'email' ? 'E-Mail' : k === 'uid' ? 'UID' : 'Webseite');
        }
      });
      setCo(n);
      setMsg(got.length ? `Ergänzt von ${r.source.replace(/^https?:\/\//, '')}: ${got.join(', ')}` : 'Auf der Homepage nichts Zusätzliches gefunden.');
    } catch (e: any) {
      setMsg('Homepage: ' + (e.status ? e.message : 'Server nicht erreichbar'));
    }
  };

  const ok = (target !== 'new' || co.name.trim()) && (!withPerson || pe.lastName.trim() || pe.firstName.trim());
  const run = async () => {
    setBusy(true);
    const batch: { type: 'company' | 'contact'; id: string | null; set: Record<string, unknown> }[] = [];
    let companyId = existing?.id || null;
    if (!existing) {
      companyId = uuid();
      batch.push({ type: 'company', id: companyId, set: { ...co, name: co.name.trim() } });
    } else {
      // vorhandene Firma: nur leere Felder ergänzen
      const patch: Partial<Company> = {};
      (['trade', 'address', 'phone', 'email', 'web', 'uid'] as const).forEach((k) => {
        if (co[k] && !(existing as any)[k]) (patch as any)[k] = co[k];
      });
      if (Object.keys(patch).length) batch.push({ type: 'company', id: existing.id, set: patch });
    }
    let contactId: string | null = null;
    if (withPerson) {
      contactId = dupPerson?.id || uuid();
      const set: Partial<Contact> = { ...pe, companyId };
      if (dupPerson) Object.keys(set).forEach((k) => !(set as any)[k] && delete (set as any)[k]);
      batch.push({ type: 'contact', id: contactId, set });
    }
    await saveMany(batch);
    if (project && toProject && contactId) {
      const cur = (await getRec<Project>(project.id))?.participants || project.participants;
      if (!cur.some((p) => p.contactId === contactId)) {
        const { save } = await import('../db');
        await save<Project>('project', project.id, { participants: [...cur, { contactId, role: pe.function || co.trade || existing?.trade || '', defaultDistribution: true }] });
      }
    }
    setBusy(false);
    onClose();
  };

  const fc = (k: keyof Co, label: string, ph = '') => (
    <label className="f">
      {label}
      <input value={co[k]} placeholder={ph} list={k === 'trade' ? 'qa-trades' : undefined} onChange={(e) => setCo({ ...co, [k]: e.target.value })} />
    </label>
  );
  const fp = (k: keyof Pe, label: string) => (
    <label className="f">
      {label}
      <input value={pe[k]} onChange={(e) => setPe({ ...pe, [k]: e.target.value })} />
    </label>
  );
  return (
    <Modal
      title="Firma & Kontakt schnell anlegen"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!ok || busy} onClick={run}>
            {existing ? (withPerson ? (dupPerson ? 'Kontakt aktualisieren' : 'Kontakt zur Firma hinzufügen') : 'Firma ergänzen') : withPerson ? 'Firma + Kontakt anlegen' : 'Firma anlegen'}
          </button>
        </>
      }
    >
      <div className="qa-paste">
        <div className="row" style={{ alignItems: 'center', gap: 8 }}>
          <span className="small" style={{ flex: 1 }}>
            <b>E-Mail-Signatur, Visitenkarten-Text oder Impressum</b> hier einfügen – Firma, Ansprechperson, Adresse, Telefon, Mobil, E-Mail, Webseite und UID werden automatisch erkannt.
          </span>
          <button type="button" className="btn small" style={{ flex: 'none' }} onClick={paste}>
            <i className="fa-regular fa-paste" /> Einfügen
          </button>
        </div>
        <textarea rows={5} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={'z.B.\nMit freundlichen Grüßen\nIng. Max Muster\nBauleiter\nMuster Bau GmbH\nHauptstraße 1, 4320 Perg\nTel. 07262 12345 | Mobil 0664 1234567\nmax.muster@musterbau.at | www.musterbau.at'} />
      </div>
      {msg && <div className="small muted" style={{ margin: '6px 0' }}>{msg}</div>}
      <div className="qa-grid">
        <div>
          <div className="qa-h">
            <i className="fa-regular fa-building" /> Firma
          </div>
          {match && (
            <select value={target} onChange={(e) => setTarget(e.target.value)} className="qa-target">
              <option value={match.id}>Vorhandene Firma verwenden: {match.name}</option>
              <option value="new">Trotzdem neue Firma anlegen</option>
            </select>
          )}
          {existing ? (
            <div className="small muted" style={{ margin: '6px 0 10px' }}>
              {[existing.address, existing.phone, existing.email].filter(Boolean).join(' · ') || 'keine weiteren Angaben'} – leere Felder werden mit den erkannten Angaben ergänzt.
            </div>
          ) : (
            <>
              {fc('name', 'Firmenname *')}
              {fc('trade', 'Gewerk', 'z.B. Maler')}
              <datalist id="qa-trades">
                {tradeOptions.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
              {fc('address', 'Adresse')}
              <div className="grid2">
                {fc('phone', 'Telefon')}
                {fc('email', 'E-Mail (allgemein)')}
              </div>
              <div className="grid2">
                {fc('web', 'Webseite')}
                {fc('uid', 'UID-Nr.')}
              </div>
              {(co.web || co.email || pe.email) && (!co.address || !co.phone || !co.uid) && (
                <button type="button" className="btn small" onClick={fromWeb}>
                  <i className="fa-solid fa-globe" /> Fehlendes von der Homepage ergänzen
                </button>
              )}
            </>
          )}
        </div>
        <div>
          <div className="qa-h">
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={withPerson} onChange={(e) => setWithPerson(e.target.checked)} /> <i className="fa-regular fa-user" /> Ansprechperson
            </label>
          </div>
          {withPerson && (
            <>
              <div className="grid3">
                {fp('title', 'Titel')}
                {fp('firstName', 'Vorname')}
                {fp('lastName', 'Nachname *')}
              </div>
              {fp('function', 'Funktion')}
              <div className="grid2">
                {fp('phone', 'Telefon / Durchwahl')}
                {fp('mobile', 'Mobil')}
              </div>
              {fp('email', 'E-Mail')}
              {dupPerson && <div className="small muted">Diese Person ist bei der Firma bereits angelegt – leere bzw. geänderte Angaben werden aktualisiert.</div>}
            </>
          )}
          {project && withPerson && (
            <label className="check" style={{ marginTop: 8 }}>
              <input type="checkbox" checked={toProject} onChange={(e) => setToProject(e.target.checked)} /> dem Projekt „{project.name}“ zuordnen
            </label>
          )}
        </div>
      </div>
    </Modal>
  );
}
