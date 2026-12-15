// Übersicht der Mehr- und Minderkosten aller Protokollpunkte eines Projekts
import { useMemo, useState } from 'react';
import { useGlobal, useProjectData } from '../data';
import { Modal } from './ui';
import { fmtDate, fmtEur, COST_STATUS_LABEL, type CostChangeStatus, type Item, type Protocol } from '../../../shared/src/index';

type D = ReturnType<typeof useProjectData>;
const eur = (n: number) => fmtEur(n);

/** jüngstes Protokoll, in dem der Punkt vorkommt */
export function latestProtocolOf(item: Item, protocols: Protocol[]) {
  return protocols.filter((p) => !p.deleted && p.itemIds.includes(item.id)).sort((a, b) => (a.date === b.date ? b.seq - a.seq : b.date.localeCompare(a.date)))[0];
}

export function CostOverview({ d, onOpen, onClose }: { d: D; onOpen: (protocolId: string, itemId: string, typeKey: string) => void; onClose: () => void }) {
  const { companyMap } = useGlobal();
  const [status, setStatus] = useState<'' | CostChangeStatus | 'offen'>('');
  const [company, setCompany] = useState('');
  const all = useMemo(
    () =>
      d.items
        .filter((i) => !i.deleted && i.costChange && (i.costChange.amount || i.costChange.ref))
        .map((i) => ({ i, p: latestProtocolOf(i, d.protocols) }))
        .sort((a, b) => a.i.code.localeCompare(b.i.code, 'de', { numeric: true })),
    [d.items, d.protocols],
  );
  const rows = all.filter(({ i }) => {
    const c = i.costChange!;
    if (status === 'offen' && !['angekuendigt', 'angebot', 'geprueft'].includes(c.status)) return false;
    if (status && status !== 'offen' && c.status !== status) return false;
    if (company && (i.companyId || '_team') !== company) return false;
    return true;
  });
  const sum = (pred: (i: Item) => boolean) => {
    let plus = 0;
    let minus = 0;
    for (const { i } of rows) {
      const c = i.costChange!;
      if (!pred(i) || c.status === 'abgelehnt') continue;
      if (c.kind === 'minder') minus += c.amount || 0;
      else plus += c.amount || 0;
    }
    return { plus, minus, saldo: plus - minus };
  };
  const total = sum(() => true);
  const ordered = sum((i) => i.costChange!.status === 'beauftragt');
  const open = sum((i) => i.costChange!.status !== 'beauftragt');
  const companies = [...new Set(all.map(({ i }) => i.companyId || '_team'))];

  const csv = () => {
    const q = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Nr.', 'Punkt', 'Firma', 'Art', 'Betrag netto', 'Status', 'Nachtrags-/Angebotsnr.', 'Bemerkung', 'Protokoll', 'Datum'].map(q).join(';')];
    for (const { i, p } of rows) {
      const c = i.costChange!;
      lines.push(
        [
          i.code,
          i.title,
          i.companyId ? companyMap.get(i.companyId)?.name || '' : 'Projektteam',
          c.kind === 'minder' ? 'Minderkosten' : 'Mehrkosten',
          c.amount != null ? (c.kind === 'minder' ? -c.amount : c.amount).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }) : '',
          COST_STATUS_LABEL[c.status],
          c.ref || '',
          c.note || '',
          p?.code || '',
          p ? fmtDate(p.date) : '',
        ]
          .map(q)
          .join(';'),
      );
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(d.project?.number || 'Projekt') + '_Mehr-Minderkosten'}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  return (
    <Modal
      title="Mehr- und Minderkosten"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" disabled={!rows.length} onClick={csv}>
            <i className="fa-solid fa-file-csv" /> CSV
          </button>
          <button className="btn primary" onClick={onClose}>
            Schließen
          </button>
        </>
      }
    >
      <div className="tb-row" style={{ marginBottom: 8 }}>
        <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="">Status: alle</option>
          <option value="offen">noch nicht beauftragt</option>
          {Object.entries(COST_STATUS_LABEL).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select value={company} onChange={(e) => setCompany(e.target.value)}>
          <option value="">Firma: alle</option>
          {companies.map((id) => (
            <option key={id} value={id}>
              {id === '_team' ? 'Projektteam' : companyMap.get(id)?.name || id}
            </option>
          ))}
        </select>
      </div>
      <div className="cc-sums">
        <div>
          <span className="muted small">beauftragt</span>
          <b>{eur(ordered.saldo)}</b>
        </div>
        <div>
          <span className="muted small">noch offen</span>
          <b>{eur(open.saldo)}</b>
        </div>
        <div>
          <span className="muted small">Mehrkosten</span>
          <b className="cc-plus">{eur(total.plus)}</b>
        </div>
        <div>
          <span className="muted small">Minderkosten</span>
          <b className="cc-minus">{eur(total.minus)}</b>
        </div>
        <div>
          <span className="muted small">Saldo netto</span>
          <b>{eur(total.saldo)}</b>
        </div>
      </div>
      {!all.length && <div className="empty">Noch keine Mehr- oder Minderkosten erfasst. Im Punkt unter „Mehr- oder Minderkosten“ eintragen.</div>}
      {!!rows.length && (
        <div className="tablewrap" style={{ maxHeight: '55vh', overflowY: 'auto' }}>
          <table className="list">
            <thead>
              <tr>
                <th>Nr.</th>
                <th>Punkt</th>
                <th>Firma</th>
                <th>Status</th>
                <th className="r">Mehrkosten</th>
                <th className="r">Minderkosten</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ i, p }) => {
                const c = i.costChange!;
                return (
                  <tr key={i.id} className={'click' + (c.status === 'abgelehnt' ? ' cc-rej' : '')} onClick={() => p && onOpen(p.id, i.id, p.typeKey)} title={p ? `in ${p.code} öffnen` : ''}>
                    <td className="small">{i.code}</td>
                    <td>
                      {i.title}
                      {(c.ref || c.note) && <div className="muted small">{[c.ref && 'Nr. ' + c.ref, c.note].filter(Boolean).join(' · ')}</div>}
                    </td>
                    <td className="small">{i.companyId ? companyMap.get(i.companyId)?.name : 'Projektteam'}</td>
                    <td className="small">{COST_STATUS_LABEL[c.status]}</td>
                    <td className="r cc-plus">{c.kind === 'mehr' && c.amount != null ? eur(c.amount) : ''}</td>
                    <td className="r cc-minus">{c.kind === 'minder' && c.amount != null ? eur(c.amount) : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="muted small" style={{ marginTop: 6 }}>
        Beträge netto. Abgelehnte Positionen sind durchgestrichen und zählen nicht zur Summe. Ein Klick öffnet den Punkt im jüngsten Protokoll.
      </div>
    </Modal>
  );
}
