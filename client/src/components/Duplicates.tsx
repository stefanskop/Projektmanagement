// Doppelt angelegte Firmen finden und zusammenführen (Kontakte, Verweise in Protokollpunkten/Terminplänen werden umgehängt)
import { Fragment, useMemo, useState } from 'react';
import { ldb, saveMany } from '../db';
import { useGlobal } from '../data';
import { Modal } from './ui';
import { coreName, mailDomain, sameCompany, type Company, type AnyRecord } from '../../../shared/src/index';

const FILL: (keyof Company)[] = ['extId', 'street', 'zip', 'city', 'address', 'phone', 'email', 'web', 'uid', 'fn', 'group', 'legalStatus', 'insolvency', 'insolvencyInfo', 'eviUrl', 'wkoUrl', 'webCheck', 'webCheckDate', 'origin', 'sources', 'contactText', 'rating', 'ratingNote', 'note'];
const filled = (c: Company) => FILL.filter((k) => c[k]).length + (c.trades?.length || 0) + (c.gisa?.length || 0);

export function DuplicatesDialog({ onClose }: { onClose: () => void }) {
  const { companies, contacts } = useGlobal();
  const groups = useMemo(() => {
    // Kandidaten über Kernname, Namenswörter und Mail-Domain; Gruppen per Union-Find
    const idx = new Map<string, Company[]>();
    const add = (k: string, c: Company) => k && idx.set(k, [...(idx.get(k) || []), c]);
    for (const c of companies) {
      add('#' + coreName(c.name), c);
      for (const t of coreName(c.name).split(' ')) if (t.length >= 4) add(t, c);
      add('@' + mailDomain(c.email), c);
    }
    const parent = new Map(companies.map((c) => [c.id, c.id]));
    const find = (x: string): string => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
    for (const c of companies) {
      const cand = new Set<Company>();
      for (const k of ['#' + coreName(c.name), '@' + mailDomain(c.email), ...coreName(c.name).split(' ').filter((t) => t.length >= 4)]) for (const o of idx.get(k) || []) if (o.id !== c.id) cand.add(o);
      for (const o of cand) {
        if (c.extId && o.extId && c.extId !== o.extId) continue; // zwei Einträge der Firmenkartei = bewusst getrennt (Standorte)
        if (sameCompany(c, o)) parent.set(find(c.id), find(o.id));
      }
    }
    const g = new Map<string, Company[]>();
    for (const c of companies) g.set(find(c.id), [...(g.get(find(c.id)) || []), c]);
    return [...g.values()].filter((l) => l.length > 1).sort((a, b) => a[0].name.localeCompare(b[0].name, 'de'));
  }, [companies]);

  const [master, setMaster] = useState<Record<number, string>>({});
  const [skip, setSkip] = useState<Record<number, boolean>>({});
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState('');
  const masterOf = (i: number) => master[i] || [...groups[i]].sort((a, b) => Number(!!b.extId) - Number(!!a.extId) || filled(b) - filled(a))[0].id;
  const nContacts = (id: string) => contacts.filter((k) => k.companyId === id).length;

  const merge = async () => {
    setBusy('Führe zusammen …');
    const recs = (await ldb.records.toArray()).filter((r) => !r.deleted && (r.type === 'item' || r.type === 'task')) as AnyRecord[];
    const batch: { type: any; id: string; set: Record<string, unknown> }[] = [];
    let nGroups = 0;
    groups.forEach((g, i) => {
      if (skip[i]) return;
      nGroups++;
      const mid = masterOf(i);
      const m = g.find((c) => c.id === mid)!;
      const others = g.filter((c) => c.id !== mid);
      const patch: Record<string, unknown> = {};
      for (const o of others) {
        for (const k of FILL) if (!(m as any)[k] && !(k in patch) && (o as any)[k]) patch[k] = (o as any)[k];
        const trades = [...((patch.trades as any[]) || m.trades || [])];
        for (const t of o.trades || []) if (!trades.some((x) => x.name.toLowerCase() === t.name.toLowerCase())) trades.push(t);
        if (trades.length !== (m.trades || []).length) {
          patch.trades = trades;
          patch.trade = trades.map((t) => t.name).join(', ');
        } else if (!m.trade && o.trade) patch.trade = o.trade;
        const gisa = [...((patch.gisa as any[]) || m.gisa || [])];
        for (const x of o.gisa || []) if (!gisa.some((y) => y.zahl === x.zahl)) gisa.push(x);
        if (gisa.length !== (m.gisa || []).length) patch.gisa = gisa;
        // Kontakte umhängen
        for (const k of contacts.filter((k) => k.companyId === o.id)) batch.push({ type: 'contact', id: k.id, set: { companyId: mid } });
        // Verweise in Protokollpunkten und Terminplänen
        for (const r of recs as any[]) {
          const set: Record<string, unknown> = {};
          if (r.companyId === o.id) set.companyId = mid;
          if (Array.isArray(r.observerIds) && r.observerIds.includes(o.id)) set.observerIds = [...new Set(r.observerIds.map((x: string) => (x === o.id ? mid : x)))];
          if (Object.keys(set).length) batch.push({ type: r.type, id: r.id, set });
        }
        batch.push({ type: 'company', id: o.id, set: { deleted: true, mergedInto: mid } });
      }
      if (Object.keys(patch).length) batch.push({ type: 'company', id: mid, set: patch });
    });
    for (let k = 0; k < batch.length; k += 200) {
      setBusy(`Speichere ${Math.min(k + 200, batch.length)}/${batch.length} …`);
      await saveMany(batch.slice(k, k + 200));
    }
    setBusy('');
    setDone(`${nGroups} Dubletten-Gruppen zusammengeführt.`);
  };

  return (
    <Modal
      title="Doppelte Firmen zusammenführen"
      wide
      onClose={onClose}
      actions={
        <>
          {busy && <span className="badge orange">{busy}</span>}
          <button className="btn" onClick={onClose}>
            {done ? 'Schließen' : 'Abbrechen'}
          </button>
          {!done && (
            <button className="btn primary" disabled={!groups.length || !!busy} onClick={merge}>
              {groups.filter((_, i) => !skip[i]).length} Gruppen zusammenführen
            </button>
          )}
        </>
      }
    >
      {done ? (
        <div className="notice">{done}</div>
      ) : !groups.length ? (
        <p>Keine wahrscheinlichen Dubletten gefunden.</p>
      ) : (
        <>
          <p className="small">
            Gefunden über gleichen Firmennamen (ohne Rechtsform), gleiche Mail-Domain und gleichen Ort. Je Gruppe die Firma wählen, die erhalten bleibt (●). Die anderen werden aufgelöst: Ansprechpersonen und
            Verweise in Protokollpunkten/Terminplänen werden umgehängt, fehlende Angaben ergänzt. Gruppen, die keine Dubletten sind, abwählen.
          </p>
          <div className="tablewrap" style={{ maxHeight: 460, overflowY: 'auto' }}>
            <table className="list compact">
              <tbody>
                {groups.map((g, i) => (
                  <Fragment key={'g' + i}>
                    <tr key={'h' + i} className="imp-co">
                      <td colSpan={5}>
                        <label className="check" style={{ margin: 0 }}>
                          <input type="checkbox" checked={!skip[i]} onChange={(e) => setSkip({ ...skip, [i]: !e.target.checked })} /> <b>Gruppe {i + 1}</b>
                        </label>
                      </td>
                    </tr>
                    {g.map((c) => (
                      <tr key={c.id} style={{ opacity: skip[i] ? 0.45 : 1 }}>
                        <td style={{ width: 30 }}>
                          <input type="radio" name={'g' + i} checked={masterOf(i) === c.id} onChange={() => setMaster({ ...master, [i]: c.id })} />
                        </td>
                        <td>
                          {c.name} {c.extId && <span className="pfx">{c.extId}</span>}
                        </td>
                        <td className="small">{c.address || [c.zip, c.city].filter(Boolean).join(' ')}</td>
                        <td className="small">{c.email}</td>
                        <td className="small muted">{nContacts(c.id)} Pers.</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}
