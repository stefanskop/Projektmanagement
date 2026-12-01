import { useRef, useState } from 'react';
import { api } from '../api';
import { useGlobal } from '../data';
import { save, remove } from '../db';
import { Modal } from '../components/ui';
import { SyncBadge } from '../App';
import { contactName, parsePastedCompany, type Company, type Contact } from '../../../shared/src/index';
import { ContactImportDialog } from '../components/ContactImport';
import { QuickAddDialog } from '../components/QuickAdd';
import { TradeListDialog } from '../components/TradeList';

export function ContactsPage() {
  const { companies, contacts } = useGlobal();
  const [q, setQ] = useState('');
  const [editCompany, setEditCompany] = useState<Partial<Company> | null>(null);
  const [editContact, setEditContact] = useState<Partial<Contact> | null>(null);
  const [imp, setImp] = useState(false);
  const [quick, setQuick] = useState(false);
  const [trades, setTrades] = useState(false);
  const ql = q.toLowerCase();
  const byCompany = (cid: string | null) => contacts.filter((c) => (c.companyId || null) === cid);
  const match = (c: Contact) => !q || `${contactName(c)} ${c.email} ${c.function}`.toLowerCase().includes(ql);
  const groups = [...companies.map((co) => ({ co, list: byCompany(co.id) })), { co: null as Company | null, list: byCompany(null) }].filter(
    (g) => !q || (g.co && g.co.name.toLowerCase().includes(ql)) || g.list.some(match),
  );
  return (
    <>
      <div className="topbar">
        <h1>Firmen & Kontakte</h1>
        <div className="grow" />
        <button className="btn primary" onClick={() => setQuick(true)} title="E-Mail-Signatur oder Visitenkarten-Text einfügen">
          <i className="fa-solid fa-wand-magic-sparkles" /> Schnell anlegen
        </button>
        <button className="btn" onClick={() => setImp(true)}>
          <i className="fa-solid fa-file-import" /> Import (PDF / Outlook)
        </button>
        <button className="btn" onClick={() => setTrades(true)}>
          <i className="fa-solid fa-list-check" /> Gewerkeliste
        </button>
        <button className="btn" onClick={() => setEditCompany({})}>
          + Firma
        </button>
        <button className="btn primary" onClick={() => setEditContact({})}>
          + Kontakt
        </button>
      </div>
      <input placeholder="Suchen…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 360, marginBottom: 12 }} />
      {groups.map(({ co, list }) =>
        co || list.length ? (
          <div className="card" key={co?.id || 'none'}>
            <div className="row" style={{ alignItems: 'center' }}>
              <div>
                <b>{co ? co.name : 'Ohne Firma'}</b>
                {co && <div className="muted small">{[co.address, co.uid && 'UID ' + co.uid, co.phone, co.email].filter(Boolean).join(' · ')}</div>}
              </div>
              {co && (
                <div style={{ flex: '0 0 auto', display: 'flex', gap: 6 }}>
                  <button className="btn small" onClick={() => setEditContact({ companyId: co.id })}>
                    + Kontakt
                  </button>
                  <button className="btn small" onClick={() => setEditCompany(co)}>
                    Bearbeiten
                  </button>
                </div>
              )}
            </div>
            {!!list.length && (
              <table className="list" style={{ marginTop: 8 }}>
                <tbody>
                  {list.filter((c) => match(c) || (co && co.name.toLowerCase().includes(ql))).map((c) => (
                    <tr key={c.id} className="click" onClick={() => setEditContact(c)}>
                      <td style={{ width: '28%' }}>
                        {c.title ? c.title + ' ' : ''}
                        {contactName(c)}
                      </td>
                      <td className="small muted">{c.function}</td>
                      <td className="small">{[c.phone, c.mobile].filter(Boolean).join(' · ')}</td>
                      <td className="small">{c.email}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : null,
      )}
      {editCompany && <CompanyForm value={editCompany} onClose={() => setEditCompany(null)} />}
      {editContact && <ContactForm value={editContact} onClose={() => setEditContact(null)} />}
      {imp && <ContactImportDialog onClose={() => setImp(false)} />}
      {quick && <QuickAddDialog onClose={() => setQuick(false)} />}
      {trades && <TradeListDialog onClose={() => setTrades(false)} />}
    </>
  );
}

export function CompanyForm({ value, onClose, onSaved }: { value: Partial<Company>; onClose: () => void; onSaved?: (id: string) => void }) {
  const [c, setC] = useState({ name: '', address: '', phone: '', email: '', uid: '', trade: '', web: '', ...value });
  const [paste, setPaste] = useState<string | null>(null);
  const f = (k: 'name' | 'address' | 'phone' | 'email' | 'uid' | 'trade' | 'web') => ({ value: c[k] || '', onChange: (e: any) => setC({ ...c, [k]: e.target.value }) });
  const q = encodeURIComponent(c.name || '');
  const LBL: Record<string, string> = { address: 'Adresse', phone: 'Telefon', email: 'E-Mail', uid: 'UID', web: 'Webseite' };
  /** gefundene Angaben übernehmen: leere Felder sofort, vorhandene nur nach Rückfrage (bzw. gar nicht bei automatischer Suche) */
  const apply = (r: Partial<Record<'address' | 'phone' | 'email' | 'uid' | 'web', string>>, ask: boolean, cur = c) => {
    const next = { ...cur };
    const taken: string[] = [];
    (['address', 'phone', 'email', 'uid', 'web'] as const).forEach((k) => {
      const v = (r[k] || '').trim();
      if (!v || v === next[k]) return;
      if (!next[k] || (ask && confirm(`${LBL[k]} ersetzen?\n\nbisher: ${next[k]}\nneu: ${v}`))) {
        (next as any)[k] = v;
        taken.push(LBL[k]);
      }
    });
    setC(next);
    return taken;
  };
  const takePaste = () => {
    const n = apply(parsePastedCompany(paste || ''), true);
    setPaste(null);
    if (!n.length) alert('Im eingefügten Text wurden keine neuen Angaben (Adresse, Telefon, E-Mail, UID, Webseite) gefunden.');
  };
  // Firmendaten von der Homepage (Impressum) holen
  const [look, setLook] = useState<{ busy?: boolean; msg?: string; err?: boolean } | null>(null);
  const looked = useRef(new Set<string>());
  const cRef = useRef(c);
  cRef.current = c;
  const fromWeb = async (auto: boolean) => {
    const cur = cRef.current;
    const key = (cur.web || cur.email || '').trim().toLowerCase();
    if (!key) return !auto && setLook({ msg: 'Bitte zuerst Webseite oder E-Mail-Adresse der Firma eintragen.', err: true });
    if (auto && (looked.current.has(key) || (cur.address && cur.phone && cur.email && cur.uid))) return;
    looked.current.add(key);
    setLook({ busy: true, msg: `Suche Firmendaten auf der Homepage …` });
    try {
      const r = await api<{ source: string; web: string; address: string; phone: string; email: string; uid: string; fn: string }>('/api/lookup/website', { body: cur.web ? { url: cur.web } : { email: cur.email } });
      const taken = apply(r, !auto, cRef.current);
      setLook({ msg: taken.length ? `Übernommen von ${r.source.replace(/^https?:\/\//, '')}: ${taken.join(', ')}${r.fn ? ' · ' + r.fn : ''}` : `Auf ${r.source.replace(/^https?:\/\//, '')} keine weiteren Angaben gefunden.` });
    } catch (e: any) {
      setLook({ msg: e.status ? e.message : 'Server nicht erreichbar', err: true });
    }
  };
  // bei neuen Firmen automatisch, sobald Webseite oder E-Mail eingetragen ist
  const autoLook = () => !value.id && setTimeout(() => fromWeb(true), 50);
  return (
    <Modal
      title={value.id ? 'Firma bearbeiten' : 'Neue Firma'}
      onClose={onClose}
      actions={
        <>
          {value.id && (
            <button className="btn danger" onClick={() => confirm('Firma löschen? Kontakte bleiben erhalten.') && remove('company', value.id!).then(onClose)}>
              Löschen
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button
            className="btn primary"
            disabled={!c.name}
            onClick={async () => {
              const id = await save<Company>('company', value.id || null, { name: c.name, address: c.address, phone: c.phone, email: c.email, uid: c.uid, trade: c.trade, web: c.web });
              onSaved?.(id);
              onClose();
            }}
          >
            Speichern
          </button>
        </>
      }
    >
      <div className="grid2">
        <label className="f">
          Firmenname *
          <input {...f('name')} autoFocus />
        </label>
        <label className="f">
          Gewerk
          <input {...f('trade')} placeholder="z.B. Baumeister, Elektro" />
        </label>
      </div>
      <div className="grid2">
        <label className="f">
          Adresse
          <input {...f('address')} />
        </label>
        <label className="f">
          UID-Nr.
          <input {...f('uid')} placeholder="ATU…" />
        </label>
      </div>
      <div className="grid2">
        <label className="f">
          Telefon
          <input {...f('phone')} />
        </label>
        <label className="f">
          E-Mail
          <input {...f('email')} onBlur={autoLook} />
        </label>
      </div>
      <label className="f">
        Webseite
        <span className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
          <input {...f('web')} placeholder="www.…" onBlur={autoLook} />
          <button type="button" className="btn small" style={{ flex: 'none', minWidth: 0 }} disabled={look?.busy} onClick={() => fromWeb(false)} title="Adresse, Telefon, E-Mail und UID von der Homepage (Impressum) übernehmen">
            <i className={'fa-solid ' + (look?.busy ? 'fa-spinner fa-spin' : 'fa-globe')} /> Von Homepage holen
          </button>
        </span>
      </label>
      {look?.msg && <div className={'small ' + (look.err ? 'notice' : 'muted')} style={{ margin: '-4px 0 8px' }}>{look.msg}</div>}
      <div className="lookup">
        <span className="small muted">Firmendaten nachschlagen:</span>
        <a className="btn small" target="_blank" rel="noreferrer" href={`https://www.google.com/search?q=${q}+site%3Afirmenabc.at`}>
          FirmenABC
        </a>
        <a className="btn small" target="_blank" rel="noreferrer" href={`https://www.google.com/search?q=${q}+site%3Afirmen.wko.at`}>
          WKO Firmen A–Z
        </a>
        <a className="btn small" target="_blank" rel="noreferrer" href={`https://www.google.com/search?q=${q}+Impressum`}>
          Impressum
        </a>
        <button type="button" className="btn small" onClick={() => setPaste('')}>
          <i className="fa-regular fa-paste" /> Text übernehmen
        </button>
      </div>
      {paste !== null && (
        <div className="paste-box">
          <div className="small">Kontaktblock der Firmenseite (FirmenABC, WKO, Impressum …) markieren, kopieren und hier einfügen – Adresse, Telefon, E-Mail, UID und Webseite werden erkannt:</div>
          <textarea rows={6} autoFocus value={paste} onChange={(e) => setPaste(e.target.value)} />
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn small primary" style={{ flex: 'none' }} disabled={!paste.trim()} onClick={takePaste}>
              Übernehmen
            </button>
            <button type="button" className="btn small" style={{ flex: 'none' }} onClick={() => setPaste(null)}>
              Abbrechen
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function ContactForm({ value, onClose, onSaved }: { value: Partial<Contact>; onClose: () => void; onSaved?: (id: string) => void }) {
  const { companies } = useGlobal();
  const [c, setC] = useState<Partial<Contact>>({ firstName: '', lastName: '', title: '', function: '', phone: '', email: '', companyId: null, ...value });
  const [newCompany, setNewCompany] = useState('');
  const f = (k: 'firstName' | 'lastName' | 'title' | 'function' | 'phone' | 'mobile' | 'email') => ({ value: (c[k] as string) || '', onChange: (e: any) => setC({ ...c, [k]: e.target.value }) });
  return (
    <Modal
      title={value.id ? 'Kontakt bearbeiten' : 'Neuer Kontakt'}
      onClose={onClose}
      actions={
        <>
          {value.id && (
            <button className="btn danger" onClick={() => confirm('Kontakt löschen?') && remove('contact', value.id!).then(onClose)}>
              Löschen
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button
            className="btn primary"
            disabled={!c.lastName && !c.firstName}
            onClick={async () => {
              let companyId = c.companyId || null;
              if (companyId === '__new' && newCompany.trim()) {
                // gleichnamige Firma wiederverwenden statt doppelt anzulegen
                const existing = companies.find((co) => co.name.trim().toLowerCase() === newCompany.trim().toLowerCase());
                companyId = existing ? existing.id : await save<Company>('company', null, { name: newCompany.trim() });
              }
              if (companyId === '__new') companyId = null;
              const { id: _i, type: _t, rev: _r, ...rest } = c as any;
              const id = await save<Contact>('contact', value.id || null, { ...rest, companyId });
              onSaved?.(id);
              onClose();
            }}
          >
            Speichern
          </button>
        </>
      }
    >
      <label className="f">
        Firma
        <select value={c.companyId || ''} onChange={(e) => setC({ ...c, companyId: e.target.value || null })}>
          <option value="">– ohne Firma –</option>
          <option value="__new">+ neue Firma…</option>
          {companies.map((co) => (
            <option key={co.id} value={co.id}>
              {co.name}
            </option>
          ))}
        </select>
      </label>
      {c.companyId === '__new' && (
        <label className="f">
          Name der neuen Firma
          <input value={newCompany} onChange={(e) => setNewCompany(e.target.value)} />
        </label>
      )}
      <div className="grid3">
        <label className="f">
          Titel
          <input {...f('title')} placeholder="Bmstr. / DI …" />
        </label>
        <label className="f">
          Vorname
          <input {...f('firstName')} />
        </label>
        <label className="f">
          Nachname
          <input {...f('lastName')} />
        </label>
      </div>
      <label className="f">
        Funktion / Gewerk (Vorgabe)
        <input {...f('function')} />
      </label>
      <div className="grid3">
        <label className="f">
          Telefon
          <input {...f('phone')} />
        </label>
        <label className="f">
          Mobil
          <input {...f('mobile')} />
        </label>
        <label className="f">
          E-Mail
          <input type="email" {...f('email')} />
        </label>
      </div>
    </Modal>
  );
}

/** Mehrfachauswahl von Kontakten inkl. Neuanlage */
export function ContactPicker({ exclude = [], onPick, onClose }: { exclude?: string[]; onPick: (ids: string[]) => void; onClose: () => void }) {
  const { contacts, companyMap } = useGlobal();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const ql = q.toLowerCase();
  const list = contacts
    .filter((c) => !exclude.includes(c.id))
    .filter((c) => !q || `${contactName(c)} ${c.companyId ? companyMap.get(c.companyId)?.name : ''} ${c.function}`.toLowerCase().includes(ql))
    .sort((a, b) => ((a.companyId && companyMap.get(a.companyId)?.name) || '').localeCompare((b.companyId && companyMap.get(b.companyId)?.name) || '', 'de'));
  return (
    <Modal
      title="Beteiligte hinzufügen"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={() => setCreating(true)}>
            + Neuer Kontakt
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!sel.length} onClick={() => onPick(sel)}>
            {sel.length} hinzufügen
          </button>
        </>
      }
    >
      <input placeholder="Name, Firma oder Gewerk suchen…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div style={{ maxHeight: '50vh', overflowY: 'auto', marginTop: 8 }}>
        <table className="list">
          <tbody>
            {list.map((c) => (
              <tr key={c.id} className="click" onClick={() => setSel(sel.includes(c.id) ? sel.filter((x) => x !== c.id) : [...sel, c.id])}>
                <td style={{ width: 30 }}>
                  <input type="checkbox" readOnly checked={sel.includes(c.id)} />
                </td>
                <td>{contactName(c)}</td>
                <td className="small">{c.companyId && companyMap.get(c.companyId)?.name}</td>
                <td className="small muted">{c.function}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && <div className="empty">Keine Kontakte gefunden.</div>}
      </div>
      {creating && <ContactForm value={{}} onClose={() => setCreating(false)} onSaved={(id) => setSel((s) => [...s, id])} />}
    </Modal>
  );
}
