import { useEffect, useMemo, useState } from 'react';
import { useGlobal } from '../data';
import { save, remove, assignMissingExtIds } from '../db';
import { Modal } from '../components/ui';
import { CompanyDetail, RatingPicker, companyWarnings } from '../components/CompanyDetail';
import { CompanySyncDialog } from '../components/CompanySync';
import { DuplicatesDialog } from '../components/Duplicates';
import { contactName, tradesOf, type Company, type Contact, type CompanyTrade } from '../../../shared/src/index';
import { ContactImportDialog } from '../components/ContactImport';
import { QuickAddDialog } from '../components/QuickAdd';
import { TradeListDialog } from '../components/TradeList';
import { KsvBanner, KsvDialog } from '../components/Ksv';

export function ContactsPage() {
  const { companies, contacts } = useGlobal();
  const noId = companies.filter((c) => !c.deleted && !(c.extId || "").trim()).length;
  const [q, setQ] = useState(() => sessionStorage.getItem('pw.fk.q') || '');
  const [trade, setTrade] = useState('');
  const [rate, setRate] = useState<'' | 'gut' | 'schlecht' | 'ohne'>('');
  const [onlyWarn, setOnlyWarn] = useState(false);
  const [sort, setSort] = useState<{ k: 'name' | 'rating' | 'ort' | 'id'; d: 1 | -1 }>({ k: 'name', d: 1 });
  const [editCompany, setEditCompany] = useState<Partial<Company> | null>(null);
  const [editContact, setEditContact] = useState<Partial<Contact> | null>(null);
  const [imp, setImp] = useState(false);
  const [quick, setQuick] = useState(false);
  const [ksv, setKsv] = useState(false);
  const [trades, setTrades] = useState(false);
  const [sync, setSync] = useState(false);
  const [dups, setDups] = useState(false);
  const [limit, setLimit] = useState(150);
  useEffect(() => sessionStorage.setItem('pw.fk.q', q), [q]);
  const byCompany = useMemo(() => {
    const m = new Map<string, Contact[]>();
    for (const c of contacts) {
      const k = c.companyId || '_';
      m.set(k, [...(m.get(k) || []), c]);
    }
    return m;
  }, [contacts]);
  // Gewerke-Auswahl (nach Büronummer sortiert)
  const tradeOptions = useMemo(() => {
    const m = new Map<string, { label: string; key: string; n: number }>();
    for (const co of companies)
      for (const t of co.trades?.length ? co.trades : tradesOf(co.trade).map((name) => ({ name }) as CompanyTrade)) {
        const key = t.name.toLowerCase();
        const e = m.get(key) || { label: (t.nr ? t.nr + ' ' : '') + t.name, key, n: 0 };
        e.n++;
        m.set(key, e);
      }
    return [...m.values()].sort((a, b) => a.label.localeCompare(b.label, 'de', { numeric: true }));
  }, [companies]);
  const ql = q.toLowerCase().trim();
  const list = companies
    .filter((co) => {
      if (trade && !(co.trades?.length ? co.trades.map((t) => t.name) : tradesOf(co.trade)).some((t) => t.toLowerCase() === trade)) return false;
      if (rate === 'gut' && !(co.rating && co.rating <= 2)) return false;
      if (rate === 'schlecht' && !(co.rating && co.rating >= 4)) return false;
      if (rate === 'ohne' && co.rating) return false;
      if (onlyWarn && !companyWarnings(co).length) return false;
      if (!ql) return true;
      const hay = [co.name, co.extId, co.trade, co.city, co.zip, co.address, co.email, co.phone, co.group, co.uid, co.fn, ...(byCompany.get(co.id) || []).map((k) => `${contactName(k)} ${k.email || ''}`)].join(' ').toLowerCase();
      return ql.split(/\s+/).every((w) => hay.includes(w));
    })
    .sort((a, b) => {
      const v = (c: Company) => (sort.k === 'rating' ? c.rating || 9 : sort.k === 'ort' ? `${c.zip || ''} ${c.city || ''}` : sort.k === 'id' ? c.extId || 'zzz' : c.name);
      const x = v(a),
        y = v(b);
      return (typeof x === 'number' ? (x as number) - (y as number) : String(x).localeCompare(String(y), 'de', { numeric: true })) * sort.d;
    });
  const noCompany = (byCompany.get('_') || []).filter((k) => !ql || `${contactName(k)} ${k.email} ${k.function}`.toLowerCase().includes(ql));
  const th = (k: typeof sort.k, label: string, w?: number) => (
    <th style={{ width: w, cursor: 'pointer' }} onClick={() => setSort({ k, d: sort.k === k ? ((-sort.d) as 1 | -1) : 1 })}>
      {label} {sort.k === k ? (sort.d === 1 ? '▲' : '▼') : ''}
    </th>
  );
  const exportXlsx = async () => {
    const write = (await import('write-excel-file')).default as any;
    const head = ['Firmen-ID', 'Firma', 'Gewerke', 'Straße', 'PLZ', 'Ort', 'Telefon', 'E-Mail', 'Webseite', 'UID', 'FN', 'Note', 'Bewertung', 'Hinweise', 'Ansprechpersonen'].map((v) => ({ value: v, fontWeight: 'bold', backgroundColor: '#E1EBF5' }));
    const rows = list.map((co) =>
      [co.extId, co.name, co.trade, co.street || co.address, co.zip, co.city, co.phone, co.email, co.web, co.uid, co.fn, co.rating ?? '', co.ratingNote, companyWarnings(co).join('; '), (byCompany.get(co.id) || []).map((k) => [contactName(k), k.function, k.phone || k.mobile, k.email].filter(Boolean).join(' – ')).join('\n')].map((v) => ({ value: v === undefined || v === null ? '' : v, wrap: true })),
    );
    await write([head, ...rows], { columns: [{ width: 10 }, { width: 36 }, { width: 28 }, { width: 26 }, { width: 7 }, { width: 18 }, { width: 16 }, { width: 28 }, { width: 22 }, { width: 13 }, { width: 10 }, { width: 6 }, { width: 30 }, { width: 24 }, { width: 50 }], fileName: `Firmenkartei_${new Date().toISOString().slice(0, 10)}.xlsx` });
  };
  return (
    <>
      <div className="topbar">
        <h1>Firmen & Kontakte</h1>
        <span className="badge">{companies.length} Firmen · {contacts.length} Kontakte</span>
        <div className="grow" />
        <button className="btn primary" onClick={() => setQuick(true)} title="E-Mail-Signatur oder Visitenkarten-Text einfügen">
          <i className="fa-solid fa-wand-magic-sparkles" /> Schnell anlegen
        </button>
        <button className="btn" onClick={() => setImp(true)} title="Firmenliste (Excel), Kontaktliste (PDF), Outlook-Visitenkarten oder CSV einlesen">
          <i className="fa-solid fa-file-import" /> Import
        </button>
        <button className="btn" onClick={() => setSync(true)} title="UID-Nummern (VIES) und Homepages aller Firmen abgleichen">
          <i className="fa-solid fa-rotate" /> Firmendaten abgleichen
        </button>
        <button className="btn" onClick={() => setKsv(true)} title="Insolvenzliste des KSV1870 mit der Firmenkartei abgleichen">
          <i className="fa-solid fa-scale-balanced" /> Insolvenz-Check
        </button>
        <button className="btn" onClick={() => setTrades(true)}>
          <i className="fa-solid fa-list-check" /> Gewerkeliste
        </button>
        <button className="btn" onClick={() => setDups(true)} title="Doppelt angelegte Firmen finden und zusammenführen">
          <i className="fa-solid fa-code-merge" /> Dubletten
        </button>
        {noId > 0 && (
          <button
            className="btn"
            title="Allen Firmen ohne ID die nächste fortlaufende Nummer geben (F0001, F0002 …)"
            onClick={async () => {
              if (!confirm(`${noId} Firmen haben noch keine ID.\n\nJetzt fortlaufende IDs vergeben (alphabetisch, ab der höchsten vorhandenen Nummer)?`)) return;
              const n = await assignMissingExtIds();
              alert(`${n} Firmen-IDs vergeben.`);
            }}
          >
            <i className="fa-solid fa-hashtag" /> IDs vergeben ({noId})
          </button>
        )}
        <button className="btn" onClick={exportXlsx} title="Gefilterte Liste als Excel">
          <i className="fa-solid fa-file-excel" />
        </button>
        <button className="btn" onClick={() => setEditCompany({})}>
          + Firma
        </button>
        <button className="btn" onClick={() => setEditContact({})}>
          + Kontakt
        </button>
      </div>
      <KsvBanner companies={companies} />
      {ksv && <KsvDialog companies={companies} onClose={() => setKsv(false)} />}
      <div className="fk-bar">
        <span className="search-in">
          <i className="fa-solid fa-magnifying-glass" />
          <input placeholder="Suche: Firma, Ort, Gewerk, ID, UID, Ansprechperson, E-Mail …" value={q} onChange={(e) => setQ(e.target.value)} />
        </span>
        <select value={trade} onChange={(e) => setTrade(e.target.value)} style={{ maxWidth: 260 }}>
          <option value="">Alle Gewerke</option>
          {tradeOptions.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label} ({t.n})
            </option>
          ))}
        </select>
        <select value={rate} onChange={(e) => setRate(e.target.value as typeof rate)} style={{ maxWidth: 190 }}>
          <option value="">Alle Bewertungen</option>
          <option value="gut">Note 1–2</option>
          <option value="schlecht">Note 4–5</option>
          <option value="ohne">nicht bewertet</option>
        </select>
        <label className="check" style={{ margin: 0 }}>
          <input type="checkbox" checked={onlyWarn} onChange={(e) => setOnlyWarn(e.target.checked)} /> nur mit Hinweisen (Insolvenz, gelöscht)
        </label>
        <span className="small muted">{list.length} Treffer</span>
      </div>
      <div className="tablewrap">
        <table className="list fk-table">
          <thead>
            <tr>
              {th('rating', 'Note', 120)}
              {th('id', 'ID', 70)}
              {th('name', 'Firma')}
              <th>Gewerke</th>
              {th('ort', 'Ort', 170)}
              <th>Telefon</th>
              <th>E-Mail</th>
              <th style={{ width: 60 }}>Pers.</th>
            </tr>
          </thead>
          <tbody>
            {list.slice(0, limit).map((co) => {
              const w = companyWarnings(co);
              const ks = byCompany.get(co.id) || [];
              return (
                <tr key={co.id} className="click" onClick={() => setEditCompany(co)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <RatingPicker small value={co.rating} onChange={(v) => save<Company>('company', co.id, { rating: v, ratedAt: v ? new Date().toISOString() : null })} />
                  </td>
                  <td className="small muted">{co.extId}</td>
                  <td>
                    <b>{co.name}</b>
                    {w.length > 0 && (
                      <span className="badge red" title={w.join('\n')} style={{ marginLeft: 6 }}>
                        ⚠
                      </span>
                    )}
                    {co.group && <div className="small muted">{co.group}</div>}
                  </td>
                  <td className="small">{co.trade}</td>
                  <td className="small">{[co.zip, co.city].filter(Boolean).join(' ') || co.address}</td>
                  <td className="small">{co.phone}</td>
                  <td className="small">{co.email}</td>
                  <td className="small c">{ks.length || ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.length > limit && (
        <button className="btn" style={{ margin: '10px auto', display: 'block' }} onClick={() => setLimit(limit + 300)}>
          weitere {Math.min(300, list.length - limit)} von {list.length - limit} anzeigen
        </button>
      )}
      {!!noCompany.length && !trade && !rate && !onlyWarn && (
        <div className="card" style={{ marginTop: 14 }}>
          <b>Kontakte ohne Firma ({noCompany.length})</b>
          <table className="list compact" style={{ marginTop: 6 }}>
            <tbody>
              {noCompany.map((k) => (
                <tr key={k.id} className="click" onClick={() => setEditContact(k)}>
                  <td>{[k.title, contactName(k)].filter(Boolean).join(' ')}</td>
                  <td className="small muted">{k.function}</td>
                  <td className="small">{[k.phone, k.mobile].filter(Boolean).join(' · ')}</td>
                  <td className="small">{k.email}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editCompany && <CompanyDetail value={editCompany} onClose={() => setEditCompany(null)} onEditContact={(k) => setEditContact(k)} />}
      {editContact && <ContactForm value={editContact} onClose={() => setEditContact(null)} />}
      {imp && <ContactImportDialog onClose={() => setImp(false)} />}
      {quick && <QuickAddDialog onClose={() => setQuick(false)} />}
      {trades && <TradeListDialog onClose={() => setTrades(false)} />}
      {dups && <DuplicatesDialog onClose={() => setDups(false)} />}
      {sync && <CompanySyncDialog companies={list} onClose={() => setSync(false)} />}
    </>
  );
}

/** Bearbeiten einer Firma (alle Angaben) – Name bleibt für bestehende Aufrufe erhalten */
export const CompanyForm = CompanyDetail;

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
