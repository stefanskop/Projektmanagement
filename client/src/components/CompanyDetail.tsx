// Firma: Stammdaten, Gewerke & Befugnisse, Ansprechpersonen, Register & Prüfung, Bewertung (Schulnoten 1–5)
import { useRef, useState } from 'react';
import { api } from '../api';
import { useGlobal } from '../data';
import { save, remove } from '../db';
import { Modal } from './ui';
import { useUser } from '../App';
import { contactName, parsePastedCompany, fmtDate, type Company, type Contact, type CompanyTrade, type CompanyGisa } from '../../../shared/src/index';

export const RATING_LABEL = ['', 'sehr gut', 'gut', 'befriedigend', 'genügend', 'nicht genügend'];

export function RatingBadge({ rating, title }: { rating?: number | null; title?: string }) {
  if (!rating) return null;
  return (
    <span className={'rating r' + rating} title={title || `Bewertung: ${rating} – ${RATING_LABEL[rating]}`}>
      {rating}
    </span>
  );
}

/** Schulnote 1–5 wählen (Klick auf dieselbe Note entfernt sie) */
export function RatingPicker({ value, onChange, small }: { value?: number | null; onChange: (v: number | null) => void; small?: boolean }) {
  return (
    <span className={'rating-pick' + (small ? ' small' : '')}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          className={'rating r' + n + (value === n ? ' on' : '')}
          title={`${n} – ${RATING_LABEL[n]}`}
          onClick={(e) => {
            e.stopPropagation();
            onChange(value === n ? null : n);
          }}
        >
          {n}
        </button>
      ))}
    </span>
  );
}

/** Hinweise aus der Prüfung (Insolvenz, gelöscht) */
export function companyWarnings(c: Company) {
  const w: string[] = [];
  if (c.insolvency && /konkurs|insolvenz|sanierung|verfahren veröffentlicht|edikt veröffentlicht/i.test(c.insolvency) && !/kein eindeutiger|historisch/i.test(c.insolvency)) w.push(c.insolvency);
  if (c.legalStatus && /gelöscht/i.test(c.legalStatus)) w.push(c.legalStatus);
  if (c.uidValid === false) w.push('UID-Nummer ungültig');
  return w;
}

export function composeAddress(street?: string, zip?: string, city?: string) {
  return [street, [zip, city].filter(Boolean).join(' ')].filter((x) => x && x.trim()).join(', ');
}

/** "Hauptstraße 1, 4320 Perg" → Straße, PLZ, Ort */
export function splitAddress(a?: string) {
  const m = /^(.*?),?\s*(?:A-|AT-)?(\d{4,5})\s+([^,]+?)(?:,\s*(Österreich|Austria|Deutschland|Germany))?$/i.exec((a || '').trim());
  return m ? { street: m[1].replace(/,\s*$/, '').trim(), zip: m[2], city: m[3].trim() } : { street: a || '', zip: '', city: '' };
}

type Tab = 'stamm' | 'gewerke' | 'personen' | 'register' | 'bewertung';

export function CompanyDetail({ value, onClose, onSaved, onEditContact, initialTab = 'stamm' }: { value: Partial<Company>; onClose: () => void; onSaved?: (id: string) => void; onEditContact?: (c: Partial<Contact>) => void; initialTab?: Tab }) {
  const user = useUser();
  const { contacts, companies } = useGlobal();
  const init = () => {
    const v: Partial<Company> = { name: '', phone: '', email: '', uid: '', web: '', trades: [], ...value };
    if (!v.street && !v.zip && v.address) Object.assign(v, splitAddress(v.address));
    if (!v.trades?.length && v.trade) v.trades = v.trade.split(/\s*,\s*/).filter(Boolean).map((name) => ({ name }));
    return v;
  };
  const [c, setC] = useState<Partial<Company>>(init);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [paste, setPaste] = useState<string | null>(null);
  const set = (x: Partial<Company>) => setC((p) => ({ ...p, ...x }));
  const f = (k: keyof Company, ph = '') => ({ value: (c[k] as string) || '', placeholder: ph, onChange: (e: any) => set({ [k]: e.target.value } as any) });
  const q = encodeURIComponent(c.name || '');
  const people = value.id ? contacts.filter((k) => k.companyId === value.id) : [];
  const dup = !value.id && c.name ? companies.find((x) => x.name.trim().toLowerCase() === c.name!.trim().toLowerCase()) : undefined;

  const LBL: Record<string, string> = { street: 'Straße', zip: 'PLZ', city: 'Ort', phone: 'Telefon', email: 'E-Mail', uid: 'UID', web: 'Webseite', fn: 'FN' };
  const apply = (r: Partial<Record<'address' | 'phone' | 'email' | 'uid' | 'web' | 'fn', string>>, ask: boolean, cur = c) => {
    const next: any = { ...cur };
    const found: any = { ...r, ...(r.address ? splitAddress(r.address) : {}) };
    if (found.fn) found.fn = String(found.fn).replace(/^FN\s*/i, '').replace(/\s+/g, '');
    const taken: string[] = [];
    (['street', 'zip', 'city', 'phone', 'email', 'uid', 'web', 'fn'] as const).forEach((k) => {
      const v = (found[k] || '').trim();
      if (!v || v === next[k]) return;
      if (!next[k] || (ask && confirm(`${LBL[k]} ersetzen?\n\nbisher: ${next[k]}\nneu: ${v}`))) {
        next[k] = v;
        taken.push(LBL[k]);
      }
    });
    setC(next);
    return taken;
  };
  const [look, setLook] = useState<{ busy?: boolean; msg?: string; err?: boolean } | null>(null);
  const looked = useRef(new Set<string>());
  const cRef = useRef(c);
  cRef.current = c;
  const fromWeb = async (auto: boolean) => {
    const cur = cRef.current;
    const key = (cur.web || cur.email || '').trim().toLowerCase();
    if (!key) return !auto && setLook({ msg: 'Bitte zuerst Webseite oder E-Mail-Adresse der Firma eintragen.', err: true });
    if (auto && (looked.current.has(key) || (cur.street && cur.phone && cur.email && cur.uid))) return;
    looked.current.add(key);
    setLook({ busy: true, msg: 'Suche Firmendaten auf der Homepage …' });
    try {
      const r = await api<{ source: string; web: string; address: string; phone: string; email: string; uid: string; fn: string }>('/api/lookup/website', { body: cur.web ? { url: cur.web } : { email: cur.email } });
      const taken = apply(r, !auto, cRef.current);
      setLook({ msg: taken.length ? `Übernommen von ${r.source.replace(/^https?:\/\//, '')}: ${taken.join(', ')}` : `Auf ${r.source.replace(/^https?:\/\//, '')} keine weiteren Angaben gefunden.` });
    } catch (e: any) {
      setLook({ msg: e.status ? e.message : 'Server nicht erreichbar', err: true });
    }
  };
  const checkUid = async () => {
    if (!c.uid) return;
    setLook({ busy: true, msg: 'Prüfe UID-Nummer beim EU-Dienst VIES …' });
    try {
      const r = await api<{ valid: boolean; name: string; address: string }>('/api/lookup/uid', { body: { uid: c.uid } });
      set({ uidValid: r.valid, uidCheckedAt: new Date().toISOString() });
      if (!r.valid) return setLook({ msg: 'UID-Nummer ist laut VIES ungültig.', err: true });
      const diffs = [r.name && r.name !== c.name ? `Name laut VIES: ${r.name}` : '', r.address ? `Adresse laut VIES: ${r.address}` : ''].filter(Boolean);
      setLook({ msg: `UID gültig ✓ ${diffs.join(' · ')}` });
      if (r.address) {
        const a = splitAddress(r.address);
        if ((a.street && a.street !== c.street) || (a.zip && a.zip !== c.zip)) {
          if (confirm(`Adresse laut VIES übernehmen?\n\n${r.address}`)) set(a);
        }
      }
    } catch (e: any) {
      setLook({ msg: e.status ? e.message : 'Server nicht erreichbar', err: true });
    }
  };
  const autoLook = () => !value.id && setTimeout(() => fromWeb(true), 50);

  const doSave = async () => {
    const trades = (c.trades || []).filter((t) => t.name.trim());
    const patch: Partial<Company> = { ...c, trades, trade: trades.map((t) => t.name).join(', '), address: composeAddress(c.street, c.zip, c.city) || c.address || '' };
    delete (patch as any).id;
    delete (patch as any).type;
    delete (patch as any).rev;
    const id = await save<Company>('company', value.id || null, patch);
    onSaved?.(id);
    onClose();
  };
  const setTrade = (i: number, x: Partial<CompanyTrade>) => set({ trades: (c.trades || []).map((t, k) => (k === i ? { ...t, ...x } : t)) });
  const warn = companyWarnings(c as Company);

  return (
    <Modal
      title={value.id ? c.name || 'Firma' : 'Neue Firma'}
      wide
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
          <button className="btn primary" disabled={!c.name} onClick={doSave}>
            Speichern
          </button>
        </>
      }
    >
      <div className="cd-head">
        {c.extId && <span className="pfx">{c.extId}</span>}
        <RatingBadge rating={c.rating} />
        {warn.map((w) => (
          <span key={w} className="badge red">
            ⚠ {w}
          </span>
        ))}
      </div>
      <div className="tabs" style={{ marginTop: 4 }}>
        {(
          [
            ['stamm', 'Stammdaten'],
            ['gewerke', `Gewerke (${(c.trades || []).length})`],
            ['personen', `Ansprechpersonen (${people.length})`],
            ['register', 'Register & Prüfung'],
            ['bewertung', 'Bewertung & Notizen'],
          ] as [Tab, string][]
        ).map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>

      {tab === 'stamm' && (
        <>
          <div className="grid3">
            <label className="f" style={{ gridColumn: 'span 2' }}>
              Firmenname *
              <input {...f('name')} autoFocus={!value.id} />
            </label>
            <label className="f">
              Firmen-ID
              <input {...f('extId', c.id ? 'z.B. F0123' : 'wird automatisch vergeben')} />
            </label>
          </div>
          {dup && <div className="notice">Eine Firma „{dup.name}“ gibt es bereits.</div>}
          <div className="grid3">
            <label className="f" style={{ gridColumn: 'span 2' }}>
              Straße
              <input {...f('street')} />
            </label>
            <label className="f">
              Gruppe / Konzern
              <input {...f('group')} />
            </label>
          </div>
          <div className="grid3">
            <label className="f">
              PLZ
              <input {...f('zip')} />
            </label>
            <label className="f" style={{ gridColumn: 'span 2' }}>
              Ort
              <input {...f('city')} />
            </label>
          </div>
          <div className="grid3">
            <label className="f">
              Telefon
              <input {...f('phone')} />
            </label>
            <label className="f" style={{ gridColumn: 'span 2' }}>
              E-Mail
              <input {...f('email')} onBlur={autoLook} />
            </label>
          </div>
          <div className="grid3">
            <label className="f" style={{ gridColumn: 'span 2' }}>
              Webseite
              <span className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
                <input {...f('web', 'www.…')} onBlur={autoLook} />
                <button type="button" className="btn small" style={{ flex: 'none', minWidth: 0 }} disabled={look?.busy} onClick={() => fromWeb(false)} title="Adresse, Telefon, E-Mail und UID von der Homepage (Impressum) übernehmen">
                  <i className={'fa-solid ' + (look?.busy ? 'fa-spinner fa-spin' : 'fa-globe')} /> Homepage
                </button>
              </span>
            </label>
            <label className="f">
              UID-Nr.
              <span className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
                <input {...f('uid', 'ATU…')} />
                <button type="button" className="btn small" style={{ flex: 'none', minWidth: 0 }} disabled={!c.uid || look?.busy} onClick={checkUid} title="UID-Nummer beim EU-Dienst VIES prüfen">
                  {c.uidValid === true ? '✓' : c.uidValid === false ? '✗' : 'prüfen'}
                </button>
              </span>
            </label>
          </div>
          <label className="f" style={{ maxWidth: 240 }}>
            Firmenbuchnummer (FN)
            <input {...f('fn', 'z.B. 123456a')} />
          </label>
          {look?.msg && <div className={'small ' + (look.err ? 'notice' : 'muted')} style={{ margin: '-4px 0 8px' }}>{look.msg}</div>}
          <div className="lookup">
            <span className="small muted">Nachschlagen:</span>
            <a className="btn small" target="_blank" rel="noreferrer" href={c.wkoUrl || `https://www.google.com/search?q=${q}+site%3Afirmen.wko.at`}>
              WKO Firmen A–Z
            </a>
            <a className="btn small" target="_blank" rel="noreferrer" href={`https://www.google.com/search?q=${q}+site%3Afirmenabc.at`}>
              FirmenABC
            </a>
            {c.fn && (
              <a className="btn small" target="_blank" rel="noreferrer" href={c.eviUrl || `https://www.evi.gv.at/f/${encodeURIComponent(c.fn)}`}>
                EVI / Firmenbuch
              </a>
            )}
            <a className="btn small" target="_blank" rel="noreferrer" href="https://www.gisa.gv.at/abfrage">
              GISA
            </a>
            <button type="button" className="btn small" onClick={() => setPaste('')}>
              <i className="fa-regular fa-paste" /> Text übernehmen
            </button>
          </div>
          {paste !== null && (
            <div className="paste-box">
              <div className="small">Kontaktblock (WKO, FirmenABC, Impressum, Signatur) markieren, kopieren und hier einfügen – Adresse, Telefon, E-Mail, UID, FN und Webseite werden erkannt:</div>
              <textarea rows={6} autoFocus value={paste} onChange={(e) => setPaste(e.target.value)} />
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn small primary"
                  style={{ flex: 'none' }}
                  disabled={!paste.trim()}
                  onClick={() => {
                    const n = apply(parsePastedCompany(paste || ''), true);
                    setPaste(null);
                    if (!n.length) alert('Im eingefügten Text wurden keine neuen Angaben gefunden.');
                  }}
                >
                  Übernehmen
                </button>
                <button type="button" className="btn small" style={{ flex: 'none' }} onClick={() => setPaste(null)}>
                  Abbrechen
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'gewerke' && (
        <>
          <table className="list compact">
            <thead>
              <tr>
                <th style={{ width: 150 }}>Kostenbereich</th>
                <th style={{ width: 60 }}>Nr.</th>
                <th>Gewerk / Fachleistung</th>
                <th>Befugnis</th>
                <th>GISA-Prüfstand</th>
                <th style={{ width: 36 }} />
              </tr>
            </thead>
            <tbody>
              {(c.trades || []).map((t, i) => (
                <tr key={i}>
                  <td>
                    <input value={t.kb || ''} onChange={(e) => setTrade(i, { kb: e.target.value })} placeholder="KB 4 Bauwerk-Ausbau" />
                  </td>
                  <td>
                    <input value={t.nr || ''} onChange={(e) => setTrade(i, { nr: e.target.value })} />
                  </td>
                  <td>
                    <input value={t.name} onChange={(e) => setTrade(i, { name: e.target.value })} />
                  </td>
                  <td>
                    <input value={t.befugnis || ''} onChange={(e) => setTrade(i, { befugnis: e.target.value })} />
                  </td>
                  <td className="small">{t.gisaStatus}</td>
                  <td>
                    <button className="btn small" onClick={() => set({ trades: (c.trades || []).filter((_, k) => k !== i) })}>
                      <i className="fa-solid fa-xmark" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn small" style={{ marginTop: 6 }} onClick={() => set({ trades: [...(c.trades || []), { name: '' }] })}>
            <i className="fa-solid fa-plus" /> Gewerk
          </button>
          <p className="small muted">Die Gewerke werden für die Gewerkeliste, die Suche und die Vorbelegung im Projekt verwendet.</p>
        </>
      )}

      {tab === 'personen' && (
        <>
          {!value.id && <p className="muted">Ansprechpersonen können nach dem ersten Speichern der Firma ergänzt werden.</p>}
          {!!people.length && (
            <table className="list compact">
              <tbody>
                {people
                  .sort((a, b) => a.lastName.localeCompare(b.lastName, 'de'))
                  .map((k) => (
                    <tr key={k.id} className={onEditContact ? 'click' : ''} onClick={() => onEditContact?.(k)}>
                      <td>{[k.title, contactName(k)].filter(Boolean).join(' ')}</td>
                      <td className="small muted">{k.function}</td>
                      <td className="small">{[k.phone, k.mobile].filter(Boolean).join(' · ')}</td>
                      <td className="small">{k.email}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
          {value.id && onEditContact && (
            <button className="btn small" style={{ marginTop: 8 }} onClick={() => onEditContact({ companyId: value.id, function: c.trades?.[0]?.name || '' })}>
              <i className="fa-solid fa-user-plus" /> Ansprechperson
            </button>
          )}
          {c.contactText && (
            <p className="small muted" style={{ marginTop: 10 }}>
              Kontakt laut Firmenliste: {c.contactText}
            </p>
          )}
        </>
      )}

      {tab === 'register' && <RegisterTab c={c} set={set} />}

      {tab === 'bewertung' && (
        <>
          <div className="f-label">Bewertung (Schulnote)</div>
          <RatingPicker value={c.rating} onChange={(v) => set({ rating: v, ratedAt: v ? new Date().toISOString() : null, ratedBy: v ? user.name : null })} />
          <span className="small muted" style={{ marginLeft: 10 }}>
            {c.rating ? `${c.rating} – ${RATING_LABEL[c.rating]}` : 'nicht bewertet'}
            {c.ratedAt ? ` · ${fmtDate(c.ratedAt)}${c.ratedBy ? ' von ' + c.ratedBy : ''}` : ''}
          </span>
          <label className="f" style={{ marginTop: 12 }}>
            Begründung / Erfahrungen (z.B. Qualität, Termintreue, Preis, Zusammenarbeit)
            <textarea rows={4} value={c.ratingNote || ''} onChange={(e) => set({ ratingNote: e.target.value })} />
          </label>
          <label className="f">
            Notizen
            <textarea rows={4} value={c.note || ''} onChange={(e) => set({ note: e.target.value })} />
          </label>
        </>
      )}
    </Modal>
  );
}

function RegisterTab({ c, set }: { c: Partial<Company>; set: (x: Partial<Company>) => void }) {
  const link = (u?: string, t = 'öffnen') =>
    u ? (
      <a href={u} target="_blank" rel="noreferrer">
        {t} <i className="fa-solid fa-arrow-up-right-from-square" style={{ fontSize: 10 }} />
      </a>
    ) : null;
  return (
    <>
      <div className="grid2">
        <label className="f">
          Firmenbuch (Rechtsträger)
          <input value={c.legalStatus || ''} onChange={(e) => set({ legalStatus: e.target.value })} />
        </label>
        <label className="f">
          Insolvenz-Befund
          <input value={c.insolvency || ''} onChange={(e) => set({ insolvency: e.target.value })} />
        </label>
      </div>
      <div className="small reg-links">
        {c.fn && (
          <span>
            FN {c.fn} · {link(c.eviUrl || `https://www.evi.gv.at/f/${encodeURIComponent(c.fn)}`, 'EVI')}
          </span>
        )}
        {c.wkoUrl && <span>WKO-Profil · {link(c.wkoUrl)}</span>}
        {c.uidCheckedAt && (
          <span>
            UID {c.uidValid ? 'gültig' : 'ungültig'} (VIES, {fmtDate(c.uidCheckedAt)})
          </span>
        )}
        {c.checkedAt && <span>letzter Abgleich {fmtDate(c.checkedAt)}</span>}
      </div>
      {c.insolvencyInfo && (c.insolvencyInfo.gericht || c.insolvencyInfo.az || c.insolvencyInfo.einordnung) && (
        <div className="small" style={{ margin: '6px 0' }}>
          <b>Insolvenzprüfung:</b> {[c.insolvencyInfo.einordnung, c.insolvencyInfo.gericht, c.insolvencyInfo.az && 'AZ ' + c.insolvencyInfo.az, c.insolvencyInfo.edikt, c.insolvencyInfo.datum && fmtDate(c.insolvencyInfo.datum)].filter(Boolean).join(' · ')}{' '}
          {link(c.insolvencyInfo.quelle && /^https?:/.test(c.insolvencyInfo.quelle) ? c.insolvencyInfo.quelle : undefined, 'Quelle')}
        </div>
      )}
      <div className="f-label">GISA – Gewerbeberechtigungen ({(c.gisa || []).length})</div>
      {(c.gisa || []).length ? (
        <table className="list compact">
          <thead>
            <tr>
              <th>GISA-Zahl</th>
              <th>Status</th>
              <th>Wortlaut</th>
              <th>Standort</th>
              <th>Geprüft</th>
            </tr>
          </thead>
          <tbody>
            {(c.gisa || []).map((g: CompanyGisa, i) => (
              <tr key={i}>
                <td className="small">{g.zahl}</td>
                <td className="small">{g.status}</td>
                <td className="small">
                  {g.wortlaut} {link(g.link, '')}
                </td>
                <td className="small">{g.standort}</td>
                <td className="small">{fmtDate(g.datum)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="small muted">Keine GISA-Befunde erfasst.</p>
      )}
      {!!(c.connections || []).length && (
        <>
          <div className="f-label">Verbindungen</div>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {(c.connections || []).map((x, i) => (
              <li key={i}>
                {x.name}
                {x.art ? ` – ${x.art}` : ''} {link(x.link, '')}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="small muted" style={{ marginTop: 10 }}>
        {[c.webCheck && `Webbefund: ${c.webCheck}${c.webCheckDate ? ' (' + fmtDate(c.webCheckDate) + ')' : ''}`, c.emailSuggestion && `E-Mail-Vorschlag: ${c.emailSuggestion}`, c.origin && `Herkunft: ${c.origin}`, c.sources && `Quelle: ${c.sources}`]
          .filter(Boolean)
          .map((x) => (
            <div key={x as string}>{x}</div>
          ))}
      </div>
    </>
  );
}
