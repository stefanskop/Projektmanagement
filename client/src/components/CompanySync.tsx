// Firmendaten abgleichen: UID-Nummern beim EU-Dienst VIES (amtlich: Name, Adresse, Gültigkeit) und Homepage/Impressum der Firmen.
// Gefundene Abweichungen werden angezeigt und nach Auswahl übernommen.
import { useRef, useState } from 'react';
import { api } from '../api';
import { saveMany } from '../db';
import { Modal } from './ui';
import { splitAddress } from './CompanyDetail';
import type { Company } from '../../../shared/src/index';

type Field = 'name' | 'street' | 'zip' | 'city' | 'phone' | 'email' | 'uid' | 'web' | 'fn';
const LABEL: Record<Field, string> = { name: 'Firmenname', street: 'Straße', zip: 'PLZ', city: 'Ort', phone: 'Telefon', email: 'E-Mail', uid: 'UID', web: 'Webseite', fn: 'FN' };
type Change = { field: Field; from: string; to: string; source: string; on: boolean };
type Res = { co: Company; changes: Change[]; info: string[]; uidValid?: boolean; error?: string };

const norm = (s?: string | null) => (s || '').toLowerCase().replace(/[\s.,\-–/]+/g, '').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
const FREEMAIL = /@(gmail\.com|gmx\.\w+|aon\.at|a1\.net|chello\.at|hotmail\.\w+|outlook\.\w+|live\.\w+|yahoo\.\w+|icloud\.com|web\.de|liwest\.at)$/i;

export function CompanySyncDialog({ companies, onClose }: { companies: Company[]; onClose: () => void }) {
  const [opt, setOpt] = useState({ vies: true, web: true, skipRecent: true });
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<Res[]>([]);
  const [saved, setSaved] = useState('');
  const stop = useRef(false);

  const recent = (c: Company) => c.checkedAt && Date.now() - new Date(c.checkedAt).getTime() < 30 * 86400_000;
  const todo = companies.filter((c) => (opt.vies && c.uid) || (opt.web && (c.web || (c.email && !FREEMAIL.test(c.email))))).filter((c) => !opt.skipRecent || !recent(c));

  const checkOne = async (co: Company): Promise<Res> => {
    const res: Res = { co, changes: [], info: [] };
    const add = (field: Field, to: string | undefined, source: string) => {
      const v = (to || '').trim();
      const cur = ((co as any)[field] || '').trim();
      if (!v || norm(v) === norm(cur)) return;
      if (res.changes.some((c) => c.field === field)) return;
      res.changes.push({ field, from: cur, to: v, source, on: !cur || source === 'VIES' });
    };
    if (opt.vies && co.uid) {
      try {
        const r = await api<{ valid: boolean; name: string; address: string }>('/api/lookup/uid', { body: { uid: co.uid } });
        res.uidValid = r.valid;
        if (!r.valid) res.info.push('UID ungültig');
        else {
          res.info.push('UID gültig');
          if (r.name && norm(r.name) !== norm(co.name)) add('name', r.name, 'VIES');
          if (r.address) {
            const a = splitAddress(r.address);
            add('street', a.street, 'VIES');
            add('zip', a.zip, 'VIES');
            add('city', a.city, 'VIES');
          }
        }
      } catch (e: any) {
        res.info.push('VIES: ' + (e.message || e));
      }
    }
    if (opt.web && (co.web || (co.email && !FREEMAIL.test(co.email)))) {
      try {
        const r = await api<{ source: string; web: string; address: string; phone: string; email: string; uid: string; fn: string }>('/api/lookup/website', { body: co.web ? { url: co.web } : { email: co.email } });
        const src = 'Homepage';
        if (r.address) {
          const a = splitAddress(r.address);
          add('street', a.street, src);
          add('zip', a.zip, src);
          add('city', a.city, src);
        }
        add('phone', r.phone, src);
        add('email', r.email, src);
        add('uid', r.uid, src);
        add('fn', (r.fn || '').replace(/^FN\s*/i, '').replace(/\s+/g, ''), src);
        if (!co.web) add('web', r.web, src);
        res.info.push('Homepage gelesen');
      } catch (e: any) {
        res.info.push('Homepage: ' + (e.message || e).replace(/^Webseite \S+ nicht erreichbar: /, 'nicht erreichbar – '));
      }
    }
    return res;
  };

  const run = async () => {
    stop.current = false;
    setRunning(true);
    setResults([]);
    setSaved('');
    const list = todo;
    setProgress({ done: 0, total: list.length });
    const out: Res[] = [];
    let i = 0;
    // zwei gleichzeitig (schont VIES und die Firmenseiten)
    const worker = async () => {
      while (!stop.current && i < list.length) {
        const co = list[i++];
        const r = await checkOne(co);
        out.push(r);
        setResults([...out]);
        setProgress((p) => ({ ...p, done: p.done + 1 }));
        await new Promise((res) => setTimeout(res, 400));
      }
    };
    await Promise.all([worker(), worker()]);
    setRunning(false);
  };

  const toggle = (ri: number, ci: number) => setResults(results.map((r, i) => (i !== ri ? r : { ...r, changes: r.changes.map((c, k) => (k === ci ? { ...c, on: !c.on } : c)) })));
  const all = (on: boolean) => setResults(results.map((r) => ({ ...r, changes: r.changes.map((c) => ({ ...c, on })) })));
  const apply = async () => {
    const now = new Date().toISOString();
    const batch = results.map((r) => {
      const set: Record<string, unknown> = { checkedAt: now };
      if (r.uidValid !== undefined) Object.assign(set, { uidValid: r.uidValid, uidCheckedAt: now });
      for (const c of r.changes) if (c.on) set[c.field] = c.to;
      const street = (set.street as string) ?? r.co.street;
      const zip = (set.zip as string) ?? r.co.zip;
      const city = (set.city as string) ?? r.co.city;
      if ('street' in set || 'zip' in set || 'city' in set) set.address = [street, [zip, city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      return { type: 'company' as const, id: r.co.id, set };
    });
    for (let k = 0; k < batch.length; k += 200) await saveMany(batch.slice(k, k + 200));
    const n = results.reduce((s, r) => s + r.changes.filter((c) => c.on).length, 0);
    setSaved(`${n} Änderungen bei ${results.filter((r) => r.changes.some((c) => c.on)).length} Firmen übernommen; ${results.length} Firmen als abgeglichen markiert.`);
  };

  const withChanges = results.filter((r) => r.changes.length);
  return (
    <Modal
      title="Firmendaten abgleichen"
      wide
      onClose={() => {
        stop.current = true;
        onClose();
      }}
      actions={
        <>
          {running && <span className="badge orange">{`Prüfe ${progress.done}/${progress.total} …`}</span>}
          {running ? (
            <button className="btn" onClick={() => (stop.current = true)}>
              Anhalten
            </button>
          ) : (
            <button className="btn" onClick={onClose}>
              Schließen
            </button>
          )}
          {!results.length || running ? (
            <button className="btn primary" disabled={running || !todo.length} onClick={run}>
              Abgleich starten ({todo.length} Firmen)
            </button>
          ) : (
            <button className="btn primary" disabled={!!saved} onClick={apply}>
              Ausgewählte Änderungen übernehmen
            </button>
          )}
        </>
      }
    >
      <p className="small">
        Abgeglichen werden die {companies.length} Firmen der aktuellen Liste (Filter/Suche gelten):
      </p>
      <label className="check">
        <input type="checkbox" checked={opt.vies} onChange={(e) => setOpt({ ...opt, vies: e.target.checked })} /> <b>UID-Nummer beim EU-Dienst VIES prüfen</b> – amtlich: Gültigkeit, Firmenname und Adresse (Firmen mit UID)
      </label>
      <label className="check">
        <input type="checkbox" checked={opt.web} onChange={(e) => setOpt({ ...opt, web: e.target.checked })} /> <b>Homepage / Impressum lesen</b> – Adresse, Telefon, E-Mail, UID, FN (Firmen mit Webseite oder Firmen-E-Mail)
      </label>
      <label className="check">
        <input type="checkbox" checked={opt.skipRecent} onChange={(e) => setOpt({ ...opt, skipRecent: e.target.checked })} /> Firmen überspringen, die in den letzten 30 Tagen abgeglichen wurden
      </label>
      <p className="small muted">
        WKO Firmen A–Z, FirmenABC und GISA bieten keine Schnittstelle für automatische Abfragen – dafür gibt es bei jeder Firma die Knöpfe zum Nachschlagen. Änderungen werden erst nach Ihrer Auswahl
        übernommen; leere Felder und amtliche VIES-Angaben sind vorausgewählt.
      </p>
      {running && (
        <div className="progress">
          <div style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
        </div>
      )}
      {saved && <div className="notice">{saved}</div>}
      {!!results.length && (
        <>
          <div className="row" style={{ alignItems: 'center', margin: '8px 0' }}>
            <b style={{ flex: 'none' }}>
              {withChanges.length} Firmen mit Abweichungen · {results.length - withChanges.length} ohne Änderungen
            </b>
            <button className="btn small" style={{ flex: 'none' }} onClick={() => all(true)}>
              alle auswählen
            </button>
            <button className="btn small" style={{ flex: 'none' }} onClick={() => all(false)}>
              keine
            </button>
          </div>
          <div className="tablewrap" style={{ maxHeight: 420, overflowY: 'auto' }}>
            <table className="list compact">
              <thead>
                <tr>
                  <th>Firma</th>
                  <th>Feld</th>
                  <th>bisher</th>
                  <th>neu</th>
                  <th>Quelle</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, ri) =>
                  r.changes.length ? (
                    r.changes.map((c, ci) => (
                      <tr key={r.co.id + c.field}>
                        <td className="small">{ci === 0 && <b>{r.co.name}</b>}</td>
                        <td className="small">
                          <label className="check" style={{ margin: 0 }}>
                            <input type="checkbox" checked={c.on} onChange={() => toggle(ri, ci)} /> {LABEL[c.field]}
                          </label>
                        </td>
                        <td className="small muted">{c.from || '–'}</td>
                        <td className="small">
                          <b>{c.to}</b>
                        </td>
                        <td className="small">{c.source}</td>
                      </tr>
                    ))
                  ) : (
                    <tr key={r.co.id}>
                      <td className="small">{r.co.name}</td>
                      <td className="small muted" colSpan={4}>
                        {r.info.join(' · ') || 'keine Änderungen'}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}
