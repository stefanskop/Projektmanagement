// Suche & Filter über alle Protokollpunkte (Volltext inkl. Einträge, viele Filter, Export als PDF)
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ldb } from '../db';
import { useGlobal, useProjects, useSettings } from '../data';
import { DateInput } from '../components/ui';
import { loadPdfMake, defaultLogo, imageDataUrl } from '../pdfgen';
import { normalize, richTextToPlain, fmtDate, todayIso, contactName, STATUS_LABEL, type Item, type Protocol, type Entry, type AnyRecord, type ItemStatus } from '../../../shared/src/index';

const LS = 'pw.search';
const load = <T,>(k: string, f: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? JSON.parse(v) : f;
  } catch {
    return f;
  }
};
const store = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* egal */
  }
};

type F = {
  project: string; // '' = alle
  onlyTasks: boolean;
  onlyDefects: boolean;
  overdue: boolean;
  types: string[];
  protocols: string[];
  status: string[];
  trades: string[];
  companies: string[];
  responsible: string[];
  observers: string[];
  itemTypes: string[];
  locations: string[];
  priority: string[];
  categories: string[];
  dueFromA: string | null;
  dueFromB: string | null;
  dueToA: string | null;
  dueToB: string | null;
};
const EMPTY: F = {
  project: '',
  onlyTasks: false,
  onlyDefects: false,
  overdue: false,
  types: [],
  protocols: [],
  status: [],
  trades: [],
  companies: [],
  responsible: [],
  observers: [],
  itemTypes: [],
  locations: [],
  priority: [],
  categories: [],
  dueFromA: null,
  dueFromB: null,
  dueToA: null,
  dueToB: null,
};

const live = <T extends AnyRecord>(l?: AnyRecord[]) => (l || []).filter((r) => !r.deleted).map((r) => normalize(r) as T);

function Multi({ label, options, value, onChange }: { label: string; options: { v: string; l: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const sel = options.filter((o) => value.includes(o.v));
  const ql = q.toLowerCase();
  return (
    <div className="ms" ref={ref}>
      <button type="button" className={'ms-btn' + (value.length ? ' on' : '')} onClick={() => setOpen(!open)} disabled={!options.length}>
        <span className="ms-l">{label}</span>
        <span className="ms-v">{sel.length ? (sel.length === 1 ? sel[0].l : `${sel.length} gewählt`) : ''}</span>
        <i className="fa-solid fa-caret-down" />
      </button>
      {open && (
        <div className="ms-pop">
          {options.length > 8 && <input autoFocus placeholder="Suchen …" value={q} onChange={(e) => setQ(e.target.value)} />}
          <div className="ms-list">
            {options
              .filter((o) => !q || o.l.toLowerCase().includes(ql))
              .map((o) => (
                <label key={o.v} className="ms-o">
                  <input type="checkbox" checked={value.includes(o.v)} onChange={(e) => onChange(e.target.checked ? [...value, o.v] : value.filter((x) => x !== o.v))} /> {o.l}
                </label>
              ))}
          </div>
          {!!value.length && (
            <button type="button" className="btn small" onClick={() => onChange([])}>
              Auswahl löschen
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const STATUS_ICON: Record<ItemStatus, string> = { info: 'fa-circle-info st-info', offen: 'fa-circle st-offen', behoben: 'fa-circle-half-stroke st-behoben', erledigt: 'fa-circle-check st-erledigt' };

export function SearchPage() {
  const nav = useNavigate();
  const settings = useSettings();
  const { projects } = useProjects();
  const { companies, contacts, companyMap, contactMap } = useGlobal();
  const [q, setQ] = useState<string>(() => load(LS + '.q', ''));
  const [f, setF] = useState<F>(() => {
    const saved = load<Partial<F>>(LS + '.f', {});
    let last = '';
    try {
      last = localStorage.getItem('pw.lastProject') || '';
    } catch {}
    return { ...EMPTY, project: last, ...saved };
  });
  const [history, setHistory] = useState<string[]>(() => load(LS + '.h', []));
  const [sort, setSort] = useState<'neu' | 'alt' | 'nr'>(() => load(LS + '.sort', 'neu'));
  const [group, setGroup] = useState<boolean>(() => load(LS + '.group', true));
  const [showFilter, setShowFilter] = useState(true);
  const [busy, setBusy] = useState('');
  useEffect(() => store(LS + '.f', f), [f]);
  useEffect(() => store(LS + '.q', q), [q]);
  useEffect(() => store(LS + '.sort', sort), [sort]);
  useEffect(() => store(LS + '.group', group), [group]);
  const set = (x: Partial<F>) => setF({ ...f, ...x });

  const itemsR = useLiveQuery(() => ldb.records.where('type').equals('item').toArray(), []);
  const protR = useLiveQuery(() => ldb.records.where('type').equals('protocol').toArray(), []);
  const entR = useLiveQuery(() => ldb.records.where('type').equals('entry').toArray(), []);
  const projMap = new Map(projects.map((p) => [p.id, p]));
  const items = useMemo(() => live<Item>(itemsR).filter((i) => projMap.has(i.projectId)), [itemsR, projects]);
  const protocols = useMemo(() => live<Protocol>(protR).filter((p) => projMap.has(p.projectId)), [protR, projects]);
  const protMap = useMemo(() => new Map(protocols.map((p) => [p.id, p])), [protocols]);
  // je Punkt: Text aller Einträge (für die Volltextsuche), letztes Eintragsdatum
  const entryInfo = useMemo(() => {
    const m = new Map<string, { text: string; last: string }>();
    for (const e of live<Entry>(entR)) {
      const cur = m.get(e.itemId) || { text: '', last: '' };
      cur.text += ' ' + richTextToPlain(e.text);
      if (e.date > cur.last) cur.last = e.date;
      m.set(e.itemId, cur);
    }
    return m;
  }, [entR]);
  // neuestes Protokoll, in dem der Punkt vorkommt
  const latestProt = useMemo(() => {
    const m = new Map<string, Protocol>();
    for (const p of [...protocols].sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq)) for (const id of p.itemIds) m.set(id, p);
    return m;
  }, [protocols]);

  const scope = items.filter((i) => !f.project || i.projectId === f.project);
  const uniq = (arr: (string | null | undefined)[]) => [...new Set(arr.filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'de'));
  const opts = {
    types: settings.protocolTypes.map((t) => ({ v: t.key, l: t.name })),
    protocols: protocols
      .filter((p) => !f.project || p.projectId === f.project)
      .filter((p) => !f.types.length || f.types.includes(p.typeKey))
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((p) => ({ v: p.id, l: `${p.code} ${p.title || ''} (${fmtDate(p.date)})${f.project ? '' : ' · ' + (projMap.get(p.projectId)?.name || '')}` })),
    status: (['info', 'offen', 'behoben', 'erledigt'] as const).map((s) => ({ v: s, l: STATUS_LABEL[s] })),
    trades: uniq(scope.map((i) => i.trade)).map((v) => ({ v, l: v })),
    companies: uniq(scope.map((i) => i.companyId))
      .map((v) => ({ v, l: companyMap.get(v)?.name || '?' }))
      .sort((a, b) => a.l.localeCompare(b.l, 'de')),
    responsible: uniq(scope.map((i) => i.responsibleId))
      .map((v) => ({ v, l: contactName(contactMap.get(v)) || '?' }))
      .sort((a, b) => a.l.localeCompare(b.l, 'de')),
    observers: uniq(scope.flatMap((i) => i.observerIds))
      .map((v) => ({ v, l: contactName(contactMap.get(v)) || companyMap.get(v)?.name || '?' }))
      .sort((a, b) => a.l.localeCompare(b.l, 'de')),
    itemTypes: uniq(scope.map((i) => i.itemType)).map((v) => ({ v, l: v })),
    locations: uniq(scope.map((i) => i.location)).map((v) => ({ v, l: v })),
    priority: [
      { v: 'hoch', l: 'hoch' },
      { v: 'normal', l: 'normal' },
    ],
    categories: uniq(scope.map((i) => i.category)).map((v) => ({ v, l: v })),
  };
  void companies;
  void contacts;

  // Suchbegriffe: alle Wörter müssen vorkommen; "…" für feste Wortfolgen
  const terms = (q.match(/"[^"]+"|\S+/g) || []).map((t) => t.replace(/"/g, '').toLowerCase()).filter(Boolean);
  const today = todayIso();
  const hits = scope
    .filter((i) => {
      if (f.onlyTasks && !(i.status === 'offen' || i.status === 'behoben')) return false;
      if (f.onlyDefects && !i.defect) return false;
      if (f.overdue && !((i.status === 'offen' || i.status === 'behoben') && (i.dueTo || i.dueFrom) && (i.dueTo || i.dueFrom)! < today)) return false;
      const lp = latestProt.get(i.id) || protMap.get(i.originProtocolId);
      if (f.types.length && !(lp && f.types.includes(lp.typeKey))) return false;
      if (f.protocols.length && !protocols.some((p) => f.protocols.includes(p.id) && p.itemIds.includes(i.id))) return false;
      if (f.status.length && !f.status.includes(i.status)) return false;
      if (f.trades.length && !f.trades.includes(i.trade || '')) return false;
      if (f.companies.length && !f.companies.includes(i.companyId || '')) return false;
      if (f.responsible.length && !f.responsible.includes(i.responsibleId || '')) return false;
      if (f.observers.length && !i.observerIds.some((o) => f.observers.includes(o))) return false;
      if (f.itemTypes.length && !f.itemTypes.includes(i.itemType || '')) return false;
      if (f.locations.length && !f.locations.includes(i.location || '')) return false;
      if (f.priority.length && !f.priority.includes(i.priority)) return false;
      if (f.categories.length && !f.categories.includes(i.category || '')) return false;
      if (f.dueFromA && !(i.dueFrom && i.dueFrom >= f.dueFromA)) return false;
      if (f.dueFromB && !(i.dueFrom && i.dueFrom <= f.dueFromB)) return false;
      if (f.dueToA && !(i.dueTo && i.dueTo >= f.dueToA)) return false;
      if (f.dueToB && !(i.dueTo && i.dueTo <= f.dueToB)) return false;
      if (terms.length) {
        const hay = [
          i.code,
          i.title,
          i.location,
          i.trade,
          i.category,
          i.itemType,
          i.defectType,
          i.companyId ? companyMap.get(i.companyId)?.name : '',
          i.responsibleId ? contactName(contactMap.get(i.responsibleId)) : '',
          entryInfo.get(i.id)?.text,
        ]
          .join(' ')
          .toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    })
    .map((i) => {
      const lp = latestProt.get(i.id) || protMap.get(i.originProtocolId);
      return { i, p: lp, date: entryInfo.get(i.id)?.last || lp?.date || '' };
    });
  hits.sort((a, b) => (sort === 'nr' ? a.i.code.localeCompare(b.i.code, 'de', { numeric: true }) : sort === 'alt' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));

  // Gruppierung: Projekt → Protokoll
  const grouped: { key: string; proj: string; prot?: Protocol; list: typeof hits }[] = [];
  if (group) {
    for (const h of hits) {
      const key = (h.p?.id || '_') + h.i.projectId;
      let g = grouped.find((x) => x.key === key);
      if (!g) {
        g = { key, proj: h.i.projectId, prot: h.p, list: [] };
        grouped.push(g);
      }
      g.list.push(h);
    }
  } else grouped.push({ key: 'all', proj: '', list: hits });

  const commitQuery = () => {
    const t = q.trim();
    if (!t) return;
    const h = [t, ...history.filter((x) => x !== t)].slice(0, 12);
    setHistory(h);
    store(LS + '.h', h);
  };
  const activeFilters = Object.entries(f).filter(([k, v]) => k !== 'project' && (Array.isArray(v) ? v.length : !!v)).length;
  const snippet = (i: Item) => {
    if (!terms.length) return '';
    const txt = entryInfo.get(i.id)?.text || '';
    const low = txt.toLowerCase();
    const pos = Math.min(...terms.map((t) => low.indexOf(t)).filter((x) => x >= 0));
    if (!isFinite(pos)) return '';
    return (pos > 40 ? '… ' : '') + txt.slice(Math.max(0, pos - 40), pos + 120).trim() + ' …';
  };
  const mark = (s: string) => {
    if (!terms.length || !s) return s;
    const re = new RegExp('(' + terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
    return s.split(re).map((part, k) => (k % 2 ? <mark key={k}>{part}</mark> : part));
  };

  const exportPdf = async () => {
    setBusy('PDF …');
    const w = window.open('', '_blank');
    try {
      const body: any[] = [['Nr.', 'Kurztext / letzter Eintrag', 'Firma', 'Status', 'Frist'].map((t) => ({ text: t, bold: true, fontSize: 8, fillColor: '#e1ebf5' }))];
      for (const g of grouped) {
        if (group) body.push([{ text: `${projMap.get(g.proj)?.name || ''}${g.prot ? ' – ' + g.prot.code + ' ' + (g.prot.title || '') : ''}`, bold: true, fontSize: 9, colSpan: 5, margin: [0, 4, 0, 0] }, '', '', '', '']);
        for (const { i } of g.list) {
          const lastText = (() => {
            const es = live<Entry>(entR).filter((e) => e.itemId === i.id).sort((a, b) => b.date.localeCompare(a.date));
            return es[0] ? `${fmtDate(es[0].date)}: ${richTextToPlain(es[0].text).slice(0, 220)}` : '';
          })();
          body.push([
            { text: i.code, fontSize: 7.5, color: '#2f8fc5' },
            { stack: [{ text: i.title, bold: true, fontSize: 8.5 }, lastText ? { text: lastText, fontSize: 7.5, color: '#444' } : ''] },
            { text: i.companyId ? companyMap.get(i.companyId)?.name || '' : 'Projektteam', fontSize: 7.5 },
            { text: (STATUS_LABEL[i.status] || i.status) + (i.defect ? ' (Mangel)' : ''), fontSize: 7.5 },
            { text: fmtDate(i.dueTo || i.dueFrom), fontSize: 7.5, color: (i.dueTo || i.dueFrom || '9') < today && i.status !== 'erledigt' && i.status !== 'info' ? '#b00045' : '#111' },
          ]);
        }
      }
      const logo = settings.logoFileId ? await imageDataUrl(settings.logoFileId) : await defaultLogo();
      const crit = [q && `Suche: „${q}“`, f.project && 'Projekt: ' + (projMap.get(f.project)?.name || ''), activeFilters ? `${activeFilters} Filter aktiv` : ''].filter(Boolean).join(' · ');
      const doc = {
        pageSize: 'A4',
        pageOrientation: 'landscape',
        pageMargins: [36, 64, 36, 40],
        defaultStyle: { font: 'Roboto', fontSize: 8 },
        header: { columns: [{ text: [settings.companyName, settings.companyAddress].filter(Boolean).join(' - '), fontSize: 7.5, margin: [36, 30, 0, 0] }, logo ? { image: logo, fit: [110, 32], alignment: 'right', margin: [0, 16, 36, 0] } : ''] },
        footer: (p: number, n: number) => ({ columns: [{ text: `Stand ${fmtDate(today)}`, fontSize: 7.5, color: '#6b6b6b' }, { text: `Seite ${p}/${n}`, alignment: 'right', fontSize: 8 }], margin: [36, 12, 36, 0] }),
        content: [
          { text: `Suchergebnis – ${hits.length} Punkte`, fontSize: 15, bold: true, color: '#555' },
          { text: crit, fontSize: 8.5, color: '#6b6b6b', margin: [0, 2, 0, 8] },
          { table: { headerRows: 1, widths: [62, '*', 120, 70, 50], body, dontBreakRows: true }, layout: { hLineWidth: () => 0.4, vLineWidth: () => 0, hLineColor: () => '#d0d5dd', paddingTop: () => 3, paddingBottom: () => 3 } },
        ],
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

  return (
    <div className="ws-wrap">
      <div className="srch">
        {showFilter && (
          <aside className="srch-f">
            <div className="srch-fh">
              <b>Filter</b>
              <button className="btn small" onClick={() => setF({ ...EMPTY, project: f.project })}>
                Zurücksetzen
              </button>
            </div>
            <label className="f">
              Projekt
              <select value={f.project} onChange={(e) => set({ project: e.target.value, protocols: [] })}>
                <option value="">Alle Projekte</option>
                {projects
                  .filter((p) => !p.archived || p.id === f.project)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.number ? p.number + ' ' : ''}
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="toggle-line">
              <input type="checkbox" checked={f.onlyTasks} onChange={(e) => set({ onlyTasks: e.target.checked })} /> Nur Aufgaben (offen / behoben gemeldet)
            </label>
            <label className="toggle-line">
              <input type="checkbox" checked={f.overdue} onChange={(e) => set({ overdue: e.target.checked })} /> Nur überfällige
            </label>
            <label className="toggle-line">
              <input type="checkbox" checked={f.onlyDefects} onChange={(e) => set({ onlyDefects: e.target.checked })} /> Nur Mängel
            </label>
            <Multi label="Protokollart" options={opts.types} value={f.types} onChange={(v) => set({ types: v })} />
            <Multi label="Protokolle" options={opts.protocols} value={f.protocols} onChange={(v) => set({ protocols: v })} />
            <Multi label="Status" options={opts.status} value={f.status} onChange={(v) => set({ status: v })} />
            <Multi label="Gewerk" options={opts.trades} value={f.trades} onChange={(v) => set({ trades: v })} />
            <Multi label="Firma" options={opts.companies} value={f.companies} onChange={(v) => set({ companies: v })} />
            <Multi label="Zuständig" options={opts.responsible} value={f.responsible} onChange={(v) => set({ responsible: v })} />
            <Multi label="Beobachter" options={opts.observers} value={f.observers} onChange={(v) => set({ observers: v })} />
            <Multi label="Typ" options={opts.itemTypes} value={f.itemTypes} onChange={(v) => set({ itemTypes: v })} />
            <Multi label="Lage" options={opts.locations} value={f.locations} onChange={(v) => set({ locations: v })} />
            <Multi label="Priorität" options={opts.priority} value={f.priority} onChange={(v) => set({ priority: v })} />
            <Multi label="Zusatzfeld" options={opts.categories} value={f.categories} onChange={(v) => set({ categories: v })} />
            <div className="f-label">
              <i className="fa-regular fa-calendar" /> Zu erledigen von
            </div>
            <div className="grid2 tight">
              <DateInput value={f.dueFromA} onChange={(v) => set({ dueFromA: v })} placeholder="Von" />
              <DateInput value={f.dueFromB} onChange={(v) => set({ dueFromB: v })} placeholder="Bis" />
            </div>
            <div className="f-label">
              <i className="fa-regular fa-calendar" /> Zu erledigen bis
            </div>
            <div className="grid2 tight">
              <DateInput value={f.dueToA} onChange={(v) => set({ dueToA: v })} placeholder="Von" />
              <DateInput value={f.dueToB} onChange={(v) => set({ dueToB: v })} placeholder="Bis" />
            </div>
          </aside>
        )}
        <section className="srch-r">
          <div className="srch-bar">
            <button className={'btn small' + (showFilter ? ' on' : '')} onClick={() => setShowFilter(!showFilter)} title="Filter ein-/ausblenden">
              <i className="fa-solid fa-filter" />
              {activeFilters ? ` ${activeFilters}` : ''}
            </button>
            <span className="srch-in">
              <i className="fa-solid fa-magnifying-glass" />
              <input
                autoFocus
                list="srch-hist"
                placeholder="Suchbegriff (Kurztext, Einträge, Nr., Firma …) – mehrere Wörter, „feste Wortfolge“"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onBlur={commitQuery}
                onKeyDown={(e) => e.key === 'Enter' && commitQuery()}
              />
              <datalist id="srch-hist">
                {history.map((h) => (
                  <option key={h} value={h} />
                ))}
              </datalist>
              {q && (
                <button className="x" onClick={() => setQ('')} title="Leeren">
                  <i className="fa-solid fa-xmark" />
                </button>
              )}
            </span>
            <select className="g-zoom" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} title="Sortierung">
              <option value="neu">Neueste zuerst</option>
              <option value="alt">Älteste zuerst</option>
              <option value="nr">nach Nummer</option>
            </select>
            <button className={'btn small' + (group ? ' on' : '')} onClick={() => setGroup(!group)} title="Nach Projekt und Protokoll gruppieren">
              <i className="fa-solid fa-layer-group" />
            </button>
            <button className="btn small red" onClick={exportPdf} disabled={!hits.length || !!busy} title="Ergebnis als PDF">
              <i className="fa-solid fa-file-pdf" /> PDF
            </button>
          </div>
          <div className="srch-list">
            <div className="srch-cnt">{hits.length === 1 ? '1 Treffer' : `${hits.length} Treffer`}</div>
            {grouped.map((g) => (
              <div key={g.key}>
                {group && (
                  <div className="srch-gh">
                    <i className="fa-regular fa-clipboard" /> {g.prot ? `${g.prot.code} ${g.prot.title || ''}` : 'ohne Protokoll'}
                    {!f.project && <span className="muted"> · {projMap.get(g.proj)?.name}</span>}
                    {g.prot && <span className="muted small"> · {fmtDate(g.prot.date)}</span>}
                  </div>
                )}
                {g.list.map(({ i, p, date }) => {
                  const due = i.dueTo || i.dueFrom;
                  const over = due && due < today && (i.status === 'offen' || i.status === 'behoben');
                  const sn = snippet(i);
                  return (
                    <button key={i.id} className="srch-card" onClick={() => nav(`/p/${i.projectId}?${p ? 'p=' + p.id + '&' : ''}i=${i.id}`)}>
                      <div className="srch-top">
                        <span className="pfx">{mark(i.code)}</span>
                        {i.defect && <span className="badge red">Mangel</span>}
                        {i.priority === 'hoch' && <span className="badge red">hoch</span>}
                        <span className="grow" />
                        {due && <span className={'small' + (over ? ' overdue' : '')}>Frist {fmtDate(due)}</span>}
                        <span className="small muted">{fmtDate(date)}</span>
                      </div>
                      <div className="srch-title">{mark(i.title) || <i className="muted">(ohne Kurztext)</i>}</div>
                      <div className="srch-meta">
                        <span className="srch-proj">{projMap.get(i.projectId)?.name}</span>
                        <span>{i.companyId ? companyMap.get(i.companyId)?.name : 'Projektteam'}</span>
                        {i.trade && <span>⚒ {i.trade}</span>}
                      </div>
                      {sn && <div className="srch-sn">{mark(sn)}</div>}
                      <i className={'fa-solid srch-st ' + STATUS_ICON[i.status]} title={STATUS_LABEL[i.status]} />
                    </button>
                  );
                })}
              </div>
            ))}
            {!hits.length && <div className="empty">Keine Treffer. Suchbegriff oder Filter ändern.</div>}
          </div>
        </section>
      </div>
    </div>
  );
}
