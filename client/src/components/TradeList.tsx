// Gewerkeliste: alle Firmen eines oder mehrerer Gewerke (z.B. alle Maler) – Anzeige, PDF und Excel
import { useMemo, useState } from 'react';
import { useGlobal, useSettings } from '../data';
import { loadPdfMake, defaultLogo, imageDataUrl } from '../pdfgen';
import { Modal } from './ui';
import { tradesOf, contactName, fmtDate, todayIso, type Company, type Contact, type Project } from '../../../shared/src/index';

export function TradeListDialog({ project, onClose }: { project?: Project; onClose: () => void }) {
  const { companies, contacts } = useGlobal();
  const settings = useSettings();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const [scope, setScope] = useState<'alle' | 'projekt'>('alle');
  const [persons, setPersons] = useState(true);
  const [busy, setBusy] = useState('');

  const inProject = useMemo(() => {
    const ids = new Set((project?.participants || []).map((p) => p.contactId));
    return new Set(contacts.filter((c) => ids.has(c.id) && c.companyId).map((c) => c.companyId!));
  }, [project, contacts]);
  const pool = companies.filter((c) => scope === 'alle' || inProject.has(c.id));
  // alle Gewerke mit Anzahl Firmen
  const trades = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const c of pool)
      for (const t of tradesOf(c.trade)) {
        const k = t.toLowerCase();
        const e = m.get(k) || { name: t, n: 0 };
        e.n++;
        m.set(k, e);
      }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }, [pool]);
  const ql = q.toLowerCase();
  const shown = trades.filter((t) => !q || t.name.toLowerCase().includes(ql));
  const selSet = new Set(sel.map((s) => s.toLowerCase()));
  const byContact = (co: Company) => contacts.filter((c) => c.companyId === co.id).sort((a, b) => a.lastName.localeCompare(b.lastName, 'de'));
  // Ergebnis gruppiert nach Gewerk
  const groups = sel.length
    ? [...selSet]
        .map((k) => ({
          trade: trades.find((t) => t.name.toLowerCase() === k)?.name || k,
          list: pool.filter((c) => tradesOf(c.trade).some((t) => t.toLowerCase() === k)).sort((a, b) => a.name.localeCompare(b.name, 'de')),
        }))
        .sort((a, b) => a.trade.localeCompare(b.trade, 'de'))
    : [];
  const count = new Set(groups.flatMap((g) => g.list.map((c) => c.id))).size;
  const title = groups.length === 1 ? `Gewerkeliste ${groups[0].trade}` : 'Gewerkeliste';
  const fileBase = (title + (scope === 'projekt' && project ? ' ' + (project.number || project.name) : '')).replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_');

  const xlsx = async () => {
    setBusy('XLSX …');
    try {
      const write = (await import('write-excel-file')).default as any;
      const head = ['Gewerk', 'Firma', 'Adresse', 'Telefon', 'E-Mail', 'Ansprechperson', 'Funktion', 'Telefon', 'Mobil', 'E-Mail'].map((v) => ({ value: v, fontWeight: 'bold', backgroundColor: '#E1EBF5' }));
      const rows: any[] = [[{ value: title, fontWeight: 'bold', fontSize: 14 }], [{ value: `Stand ${fmtDate(todayIso())}` }], [], head];
      for (const g of groups)
        for (const co of g.list) {
          const base = [{ value: g.trade }, { value: co.name }, { value: co.address || '' }, { value: co.phone || '' }, { value: co.email || '' }];
          const cs = persons ? byContact(co) : [];
          if (!cs.length) rows.push([...base, {}, {}, {}, {}, {}]);
          for (const c of cs) rows.push([...base, { value: [c.title, contactName(c)].filter(Boolean).join(' ') }, { value: c.function || '' }, { value: c.phone || '' }, { value: c.mobile || '' }, { value: c.email || '' }]);
        }
      await write(rows, { columns: [{ width: 22 }, { width: 34 }, { width: 36 }, { width: 16 }, { width: 28 }, { width: 24 }, { width: 20 }, { width: 16 }, { width: 16 }, { width: 30 }], fileName: fileBase + '.xlsx' });
    } finally {
      setBusy('');
    }
  };

  const pdf = async () => {
    setBusy('PDF …');
    const w = window.open('', '_blank');
    try {
      const content: any[] = [
        { text: title, fontSize: 18, bold: true, color: '#555' },
        { text: scope === 'projekt' && project ? `Projekt ${project.number ? project.number + ' ' : ''}${project.name}` : 'alle Firmen', fontSize: 9, color: '#6b6b6b', margin: [0, 0, 0, 10] },
      ];
      for (const g of groups) {
        const body: any[] = [];
        for (const co of g.list) {
          body.push([
            { stack: [{ text: co.name, bold: true, fontSize: 9.5 }, { text: co.address || '', fontSize: 8, color: '#555' }] },
            { text: co.phone || '', fontSize: 8.5 },
            { text: co.email || '', fontSize: 8.5, color: '#1a4f82' },
          ]);
          if (persons)
            for (const c of byContact(co))
              body.push([
                { text: [[c.title, contactName(c)].filter(Boolean).join(' '), c.function ? ' – ' + c.function : ''].join(''), fontSize: 8.5, margin: [10, 0, 0, 0] },
                { text: [c.phone, c.mobile].filter(Boolean).join('\n'), fontSize: 8.5 },
                { text: c.email || '', fontSize: 8.5, color: '#1a4f82' },
              ]);
        }
        content.push(
          { text: `${g.trade} (${g.list.length})`, fontSize: 12, bold: true, color: '#002E5E', margin: [0, 8, 0, 4] },
          {
            table: { widths: ['*', 95, 150], body: body.length ? body : [[{ text: 'keine Firmen', colSpan: 3, fontSize: 8.5 }, '', '']], dontBreakRows: true },
            layout: { hLineWidth: () => 0.4, vLineWidth: () => 0, hLineColor: () => '#d0d5dd', paddingTop: () => 3, paddingBottom: () => 3 },
          },
        );
      }
      const logo = settings.logoFileId ? await imageDataUrl(settings.logoFileId) : await defaultLogo();
      const doc = {
        pageSize: 'A4',
        pageMargins: [40, 70, 40, 46],
        defaultStyle: { font: 'Roboto', fontSize: 9 },
        header: { columns: [{ text: [settings.companyName, settings.companyAddress].filter(Boolean).join(' - '), fontSize: 7.5, margin: [40, 34, 0, 0] }, logo ? { image: logo, fit: [120, 34], alignment: 'right', margin: [0, 18, 40, 0] } : ''] },
        footer: (p: number, n: number) => ({ columns: [{ text: `Stand ${fmtDate(todayIso())}`, fontSize: 7.5, color: '#6b6b6b' }, { text: `Seite ${p}/${n}`, alignment: 'right', fontSize: 8 }], margin: [40, 14, 40, 0] }),
        content,
      };
      const pdfMake = await loadPdfMake();
      const blob: Blob = await new Promise((res) => pdfMake.createPdf(doc).getBlob((b: Blob) => res(b)));
      const url = URL.createObjectURL(blob);
      if (w) w.location.href = url;
      else location.href = url;
    } catch (e: any) {
      w?.close();
      alert('PDF konnte nicht erstellt werden: ' + e.message);
    } finally {
      setBusy('');
    }
  };

  const toggle = (t: string) => setSel(selSet.has(t.toLowerCase()) ? sel.filter((x) => x.toLowerCase() !== t.toLowerCase()) : [...sel, t]);
  return (
    <Modal
      title="Gewerkeliste"
      wide
      onClose={onClose}
      actions={
        <>
          {busy && <span className="badge orange">{busy}</span>}
          <span className="small muted">{sel.length ? `${count} Firmen in ${groups.length} Gewerk(en)` : 'Gewerk wählen'}</span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            Schließen
          </button>
          <button className="btn green" disabled={!count || !!busy} onClick={xlsx}>
            <i className="fa-solid fa-file-excel" /> XLSX
          </button>
          <button className="btn red" disabled={!count || !!busy} onClick={pdf}>
            <i className="fa-solid fa-file-pdf" /> PDF
          </button>
        </>
      }
    >
      <div className="row" style={{ alignItems: 'center', gap: 10 }}>
        <input placeholder="Gewerk suchen, z.B. Maler" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 260 }} />
        <button className="btn small" style={{ flex: 'none' }} onClick={() => setSel([...new Set([...sel, ...shown.map((t) => t.name)])])}>
          {q ? 'alle passenden wählen' : 'alle Gewerke wählen'}
        </button>
        <button className="btn small" style={{ flex: 'none' }} onClick={() => setSel([])} disabled={!sel.length}>
          Auswahl leeren
        </button>
        {project && (
          <div className="kc-seg" style={{ flex: 'none' }}>
            <button className={scope === 'alle' ? 'on' : ''} onClick={() => setScope('alle')}>
              Alle Firmen
            </button>
            <button className={scope === 'projekt' ? 'on' : ''} onClick={() => setScope('projekt')}>
              Nur Projekt
            </button>
          </div>
        )}
        <label className="check" style={{ flex: 'none' }}>
          <input type="checkbox" checked={persons} onChange={(e) => setPersons(e.target.checked)} /> mit Ansprechpersonen
        </label>
      </div>
      <div className="trade-chips">
        {shown.map((t) => (
          <button key={t.name} className={'chip' + (selSet.has(t.name.toLowerCase()) ? ' on' : '')} onClick={() => toggle(t.name)}>
            {t.name} <span className="muted">{t.n}</span>
          </button>
        ))}
        {!shown.length && <span className="muted small">Kein Gewerk gefunden. Das Gewerk wird bei der Firma eingetragen (Firma bearbeiten → Gewerk).</span>}
      </div>
      {groups.map((g) => (
        <div key={g.trade} className="trade-grp">
          <div className="grp">
            {g.trade} ({g.list.length})
          </div>
          <table className="list compact">
            <tbody>
              {g.list.map((co) => (
                <tr key={co.id}>
                  <td style={{ width: '34%' }}>
                    <b>{co.name}</b>
                    <div className="small muted">{co.address}</div>
                    {persons &&
                      byContact(co).map((c: Contact) => (
                        <div key={c.id} className="small">
                          {[c.title, contactName(c)].filter(Boolean).join(' ')}
                          {c.function ? ' – ' + c.function : ''} {[c.phone, c.mobile, c.email].filter(Boolean).join(' · ')}
                        </div>
                      ))}
                  </td>
                  <td className="small">{co.phone}</td>
                  <td className="small">{co.email}</td>
                  <td className="small muted">{co.trade}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Modal>
  );
}
