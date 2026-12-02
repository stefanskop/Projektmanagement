// KSV1870-Insolvenzliste mit der Firmenkartei abgleichen.
// Die NAS liest die öffentliche Liste einmal im Monat ein; hier werden Treffer angezeigt und auf Wunsch bei der Firma vermerkt.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { saveMany } from '../db';
import { Modal } from './ui';
import { coreName, fmtDate, type Company } from '../../../shared/src/index';

export interface KsvCase {
  nr: string;
  name: string;
  place: string;
  date: string;
  path: string;
}
type KsvData = { updatedAt: string | null; lastError: string | null; cases: KsvCase[] };

let cache: { at: number; data: KsvData } | null = null;
const subs = new Set<(d: KsvData) => void>();
async function loadKsv(force = false): Promise<KsvData> {
  if (!force && cache && Date.now() - cache.at < 30 * 60_000) return cache.data;
  const r = await api<{ updatedAt: string | null; lastError: string | null; entries: [string, string, string, string, string][] }>('/api/ksv');
  const data = { updatedAt: r.updatedAt, lastError: r.lastError, cases: r.entries.map(([nr, name, place, date, path]) => ({ nr, name, place, date, path })) };
  cache = { at: Date.now(), data };
  subs.forEach((f) => f(data));
  return data;
}
export function useKsv() {
  const [d, setD] = useState<KsvData | null>(cache?.data || null);
  useEffect(() => {
    subs.add(setD);
    loadKsv().then(setD, () => {});
    return () => void subs.delete(setD);
  }, []);
  return d;
}

const zipOf = (s?: string) => /\b(\d{4})\b/.exec(s || '')?.[1] || '';
const sorted = (s: string) => s.split(' ').sort().join(' ');

export interface KsvHit {
  co: Company;
  ksv: KsvCase;
  /** true = PLZ stimmt überein; false = Firma ohne PLZ, nur Name */
  sure: boolean;
}
/** Treffer: gleicher Firmenname (ohne Rechtsform, Reihenfolge egal) und gleiche PLZ, sofern bei der Firma eine PLZ eingetragen ist */
export function matchKsv(companies: Company[], cases: KsvCase[], all = false): KsvHit[] {
  const idx = new Map<string, KsvCase[]>();
  for (const k of cases) {
    const key = sorted(coreName(k.name));
    if (key.length < 3) continue;
    idx.set(key, [...(idx.get(key) || []), k]);
  }
  const out: KsvHit[] = [];
  for (const co of companies) {
    if (co.deleted) continue;
    const key = sorted(coreName(co.name));
    const list = idx.get(key);
    if (!list) continue;
    const zip = co.zip || zipOf(co.address);
    for (const k of list) {
      if (!all && (co.ksvChecked || []).includes(k.nr)) continue;
      const kz = zipOf(k.place);
      if (zip && kz && zip !== kz) continue;
      out.push({ co, ksv: k, sure: !!zip && zip === kz });
    }
  }
  return out.sort((a, b) => b.ksv.date.localeCompare(a.ksv.date));
}

/** Hinweisleiste über der Firmenliste */
export function KsvBanner({ companies }: { companies: Company[] }) {
  const ksv = useKsv();
  const [open, setOpen] = useState(false);
  const hits = useMemo(() => (ksv ? matchKsv(companies, ksv.cases) : []), [ksv, companies]);
  return (
    <>
      {hits.length > 0 && (
        <div className="notice red" style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '0 0 10px' }}>
          <i className="fa-solid fa-triangle-exclamation" />
          <span>
            <b>KSV1870:</b> {hits.length === 1 ? `„${hits[0].co.name}“ steht` : `${hits.length} Firmen aus Ihrer Kartei stehen`} in der aktuellen Insolvenzliste.
          </span>
          <div className="grow" />
          <button className="btn small" onClick={() => setOpen(true)}>
            Prüfen
          </button>
        </div>
      )}
      {open && <KsvDialog companies={companies} onClose={() => setOpen(false)} />}
    </>
  );
}

export function KsvDialog({ companies, onClose }: { companies: Company[]; onClose: () => void }) {
  const ksv = useKsv();
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const hits = useMemo(() => (ksv ? matchKsv(companies, ksv.cases, showAll) : []), [ksv, companies, showAll]);

  const mark = async (h: KsvHit, take: boolean) => {
    setBusy(h.ksv.nr + h.co.id);
    setMsg('');
    try {
      const set: Record<string, unknown> = { ksvChecked: [...new Set([...(h.co.ksvChecked || []), h.ksv.nr])] };
      if (take) {
        let d: { art?: string; eroeffnung?: string; anmeldefrist?: string; gericht?: string; nr?: string } = {};
        try {
          d = await api(`/api/ksv/detail?path=${encodeURIComponent(h.ksv.path)}`);
        } catch {
          /* Details sind optional */
        }
        const art = d.art || 'Insolvenzverfahren';
        const datum = d.eroeffnung || h.ksv.date;
        set.insolvency = `${art} eröffnet am ${fmtDate(datum)} (KSV1870)`;
        set.insolvencyInfo = {
          einordnung: art,
          gericht: d.gericht || undefined,
          az: d.nr || h.ksv.nr,
          datum,
          edikt: d.anmeldefrist ? `Anmeldefrist ${fmtDate(d.anmeldefrist)}` : undefined,
          quelle: 'https://www.ksv.at' + h.ksv.path,
        };
      }
      await saveMany([{ type: 'company', id: h.co.id, set }]);
    } catch (e: any) {
      setMsg(e.message || String(e));
    } finally {
      setBusy('');
    }
  };
  const refresh = async () => {
    setBusy('refresh');
    setMsg('');
    try {
      const r = await api<{ added: number }>('/api/ksv/refresh', { body: {} });
      await loadKsv(true);
      setMsg(r.added ? `${r.added} neue Fälle eingelesen.` : 'Die Liste ist aktuell.');
    } catch (e: any) {
      setMsg(e.message || String(e));
    } finally {
      setBusy('');
    }
  };

  const oldest = ksv?.cases.length ? ksv.cases[ksv.cases.length - 1].date : '';
  return (
    <Modal
      title="Insolvenz-Abgleich KSV1870"
      wide
      onClose={onClose}
      actions={
        <>
          <label className="check" style={{ margin: 0 }}>
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> auch bereits geprüfte anzeigen
          </label>
          <div className="grow" />
          <button className="btn" disabled={!!busy} onClick={refresh}>
            {busy === 'refresh' ? 'Lade …' : 'Liste jetzt aktualisieren'}
          </button>
          <button className="btn primary" onClick={onClose}>
            Schließen
          </button>
        </>
      }
    >
      <p className="small">
        Abgeglichen wird die öffentliche Insolvenzliste des{' '}
        <a href="https://www.ksv.at/presse/insolvenzfaelle" target="_blank" rel="noreferrer">
          KSV1870
        </a>{' '}
        mit allen {companies.length} Firmen der Kartei (gleicher Firmenname und gleiche PLZ). Die NAS aktualisiert die Liste automatisch einmal im Monat und sammelt die Fälle der letzten 12 Monate; bei Bedarf jederzeit über „Liste jetzt aktualisieren“.
        {ksv && (
          <>
            {' '}
            Stand: <b>{ksv.updatedAt ? new Date(ksv.updatedAt).toLocaleString('de-AT') : 'noch nicht eingelesen'}</b> · {ksv.cases.length} Fälle{oldest && ` seit ${fmtDate(oldest)}`}.
          </>
        )}
      </p>
      {ksv?.lastError && <div className="notice">Letzter Abruf fehlgeschlagen: {ksv.lastError}</div>}
      {msg && <div className="notice">{msg}</div>}
      {!ksv ? (
        <p className="muted">Lade …</p>
      ) : !hits.length ? (
        <p className="muted">
          <i className="fa-solid fa-circle-check" style={{ color: '#2e7d32' }} /> Keine Firma aus Ihrer Kartei in der Insolvenzliste{showAll ? '' : ' (bzw. alle Treffer bereits geprüft)'}.
        </p>
      ) : (
        <div className="tablewrap" style={{ maxHeight: 460, overflowY: 'auto' }}>
          <table className="list compact">
            <thead>
              <tr>
                <th>Firma in der Kartei</th>
                <th>KSV1870-Fall</th>
                <th>veröffentlicht</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {hits.map((h) => {
                const done = (h.co.ksvChecked || []).includes(h.ksv.nr);
                return (
                  <tr key={h.co.id + h.ksv.nr}>
                    <td className="small">
                      <b>{h.co.name}</b> {h.co.extId && <span className="pfx">{h.co.extId}</span>}
                      <div className="muted">{[h.co.zip, h.co.city].filter(Boolean).join(' ') || h.co.address || 'keine PLZ eingetragen'}</div>
                    </td>
                    <td className="small">
                      <a href={'https://www.ksv.at' + h.ksv.path} target="_blank" rel="noreferrer">
                        {h.ksv.name}
                      </a>
                      <div className="muted">
                        {h.ksv.place} {!h.sure && <span className="badge orange">nur Name gleich – bitte prüfen</span>}
                      </div>
                    </td>
                    <td className="small">{fmtDate(h.ksv.date)}</td>
                    <td className="small" style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                      {done ? (
                        <span className="muted">geprüft{h.co.insolvencyInfo?.az === h.ksv.nr ? ' – vermerkt' : ''}</span>
                      ) : (
                        <>
                          <button className="btn small danger" disabled={!!busy} onClick={() => mark(h, true)} title="Insolvenz bei der Firma vermerken (Warnhinweis in allen Projekten)">
                            {busy === h.ksv.nr + h.co.id ? '…' : 'Bei Firma vermerken'}
                          </button>{' '}
                          <button className="btn small" disabled={!!busy} onClick={() => mark(h, false)} title="Ist eine andere Firma – nicht mehr anzeigen">
                            andere Firma
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
