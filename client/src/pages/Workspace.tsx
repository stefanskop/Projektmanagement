// Arbeitsansicht: Projekt → Protokollart → Protokoll → Punkt → Bearbeitung
import { TaskLinkField, AttachScheduleDialog } from './Schedule';
import { AudioRecordDialog } from '../components/AudioRecorder';
import { useAiEnabled, runAi } from '../ai';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { save, remove, getRec } from '../db';
import { useProjectData, useProjects, useGlobal, useSettings, addFile, useFileUrlEx } from '../data';
import { generateProtocolPdf } from '../pdfgen';
import { LazyInput, RichEditor, RichView, ContactSelect, ListSelect, DateInput, Modal } from '../components/ui';
import { rememberProject, SyncBadge, useUser } from '../App';
import { NewProtocol } from './Project';
import { SketchEditor } from '../components/Sketch';
import { ProjectTabs } from '../components/ProjectTabs';
import { CopyProtocolDialog, deleteProtocol } from '../components/ProtocolCopy';
import { PlanViewer } from '../components/PlanViewer';
import { AttendeesTab, HeadTab, NextMeetingTab, SendDialog, AdoptDialog, DefaultsTab } from './Protocol';
import { ItemTransferDialog } from '../components/ItemTransfer';
import { mapUrl, gpsText, deviceLocation } from '../gps';
import { CostOverview } from '../components/CostOverview';
import {
  fmtDate,
  todayIso,
  isoWeek,
  contactName,
  groupedItems,
  entriesForItemInProtocol,
  isProtocolLocked,
  itemCode,
  nextItemSeq,
  projectLists,
  makeSnapshot,
  itemInProtocol,
  type Protocol,
  type Item,
  type Entry,
  type GroupBy,
  type FileMeta,
  type Plan,
  type PlanMarker,
  type ItemStatus,
  isOpenStatus,
  STATUS_LABEL,
  richTextToPlain,
  isSubItem,
  nextSubCode,
  addDays,
  MODE_LABEL,
  type Company,
  type CostChange,
  COST_STATUS_LABEL,
  fmtEur,
} from '../../../shared/src/index';

type D = ReturnType<typeof useProjectData>;

function usePref<T>(key: string, init: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key);
      return s ? (JSON.parse(s) as T) : init;
    } catch {
      return init;
    }
  });
  return [
    v,
    (n: T) => {
      setV(n);
      try {
        localStorage.setItem(key, JSON.stringify(n));
      } catch {}
    },
  ];
}

const dueText = (iso?: string | null) => (iso ? `KW ${isoWeek(iso)} | ${fmtDate(iso).slice(0, 6)}${iso.slice(2, 4)}` : '');

// ---- Spaltenbreiten frei ziehbar (wie im Terminplan), je Gerät gespeichert ----
const COL_DEF = { w1: 220, w2: 290, w3: 330 } as const;
type ColKey = keyof typeof COL_DEF;
function colWidths(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(COL_DEF) as ColKey[]) {
    let v: number | null = null;
    try {
      v = Number(localStorage.getItem('pw.ws.' + k)) || null;
    } catch {
      /* ohne Speicher */
    }
    if (v) out['--' + k] = v + 'px';
  }
  return out;
}
function ColResize({ k }: { k: ColKey }) {
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const col = e.currentTarget.parentElement!;
    const ws = col.closest('.ws') as HTMLElement;
    const x0 = e.clientX;
    const w0 = col.getBoundingClientRect().width;
    let w = w0;
    document.body.classList.add('col-resizing');
    const mv = (ev: PointerEvent) => {
      w = Math.round(Math.max(150, Math.min(window.innerWidth * 0.6, w0 + ev.clientX - x0)));
      ws.style.setProperty('--' + k, w + 'px');
    };
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('col-resizing');
      try {
        localStorage.setItem('pw.ws.' + k, String(w));
      } catch {
        /* ohne Speicher */
      }
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const reset = (e: React.MouseEvent<HTMLDivElement>) => {
    (e.currentTarget.closest('.ws') as HTMLElement).style.removeProperty('--' + k);
    try {
      localStorage.removeItem('pw.ws.' + k);
    } catch {
      /* ohne Speicher */
    }
  };
  return <div className="ws-rs" onPointerDown={down} onDoubleClick={reset} title="Breite ziehen · Doppelklick = Standardbreite" />;
}

export function Workspace() {
  const { pid } = useParams();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const user = useUser();
  const d = useProjectData(pid);
  const { projects } = useProjects();
  const settings = useSettings();
  useEffect(() => {
    if (pid) rememberProject(pid);
  }, [pid]);
  const [showClosed, setShowClosed] = usePref('pw.showClosed', true);
  const [creating, setCreating] = useState(false);
  const [dialog, setDialog] = useState<'' | 'daten' | 'senden' | 'uebernehmen' | 'kosten'>('');
  const [menu, setMenu] = useState<string | null>(null);
  const [copyOf, setCopyOf] = useState<Protocol | null>(null);
  const [busy, setBusy] = useState(false);

  const typeKey = sp.get('art') || '';
  const select = (patch: Record<string, string | null>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
    setSp(n, { replace: true });
  };

  const typeName = (k: string) => settings.protocolTypes.find((t) => t.key === k)?.name || k;
  const lists = d.project ? projectLists(d.project, settings) : null;
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of d.protocols) m.set(p.typeKey, (m.get(p.typeKey) || 0) + 1);
    return m;
  }, [d.protocols]);
  const protocols = d.protocols
    .filter((p) => !typeKey || p.typeKey === typeKey)
    .filter((p) => showClosed || p.status !== 'abgeschlossen' || p.id === sp.get('p'))
    .sort((a, b) => (a.date === b.date ? b.seq - a.seq : b.date.localeCompare(a.date)));
  const protocol = (sp.get('p') && d.protocolMap.get(sp.get('p')!)) || protocols[0];
  const itemId = sp.get('i');

  if (!d.loaded) return null;
  if (!d.project) return <div className="empty">Projekt nicht gefunden (evtl. noch nicht synchronisiert).</div>;
  const project = d.project;
  const locked = protocol ? isProtocolLocked(protocol) : false;
  const protocolSel = protocol;

  const close = async (target?: Protocol) => {
    const protocol = target || protocolSel;
    if (!protocol) return;
    if (!confirm(protocol.mode === 'fortlaufend' ? 'Protokoll abschließen? Die Inhalte werden danach gesperrt.' : 'Protokoll als abgeschlossen markieren?')) return;
    await save<Protocol>('protocol', protocol.id, {
      status: 'abgeschlossen',
      closedAt: new Date().toISOString(),
      closedBy: user.id,
      snapshot: protocol.mode === 'fortlaufend' ? makeSnapshot(protocol, d.itemMap) : null,
    });
  };
  const unlock = async (target?: Protocol) => {
    const protocol = target || protocolSel;
    if (protocol && confirm('Protokoll wieder freischalten? Änderungen sind danach wieder möglich.')) await save<Protocol>('protocol', protocol.id, { status: 'entwurf', snapshot: null });
  };
  const preview = async () => {
    if (!protocol) return;
    setBusy(true);
    const w = window.open('', '_blank');
    try {
      const { blob } = await generateProtocolPdf(protocol.id);
      const url = URL.createObjectURL(blob);
      if (w) w.location.href = url;
      else location.href = url;
    } catch (e: any) {
      w?.close();
      alert('PDF konnte nicht erstellt werden: ' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const newItem = async (opts: { parentId?: string; title?: string } = {}) => {
    if (!protocol || locked || !lists) return;
    const parent = opts.parentId ? d.itemMap.get(opts.parentId) : undefined;
    const seq = nextItemSeq(protocol, d.items);
    const cur = itemId ? d.itemMap.get(itemId) : undefined;
    const isDefectType = !!settings.protocolTypes.find((t) => t.key === protocol.typeKey)?.defects;
    const dv = protocol.itemDefaults || {};
    const cat = dv.category || cur?.category || lists.categories[0];
    const base: Partial<Item> = parent
      ? {
          companyId: parent.companyId ?? null,
          responsibleId: parent.responsibleId ?? null,
          category: parent.category,
          itemType: parent.itemType,
          trade: parent.trade,
          location: parent.location,
          dueTo: parent.dueTo ?? null,
          defect: parent.defect,
          defectType: parent.defectType,
          status: parent.status === 'erledigt' ? 'offen' : parent.status,
        }
      : {
          category: cat,
          itemType: dv.itemType || cur?.itemType || cat,
          ...(dv.companyId ? { companyId: dv.companyId, responsibleId: dv.responsibleId ?? null } : {}),
          ...(dv.trade ? { trade: dv.trade } : {}),
          ...(dv.location ? { location: dv.location } : {}),
          ...(dv.dueDays != null ? { dueTo: addDays(protocol.date, dv.dueDays) } : {}),
          ...(isDefectType ? { defect: true, defectType: settings.defectTypes[0], location: dv.location || cur?.location } : {}),
        };
    const status = base.status || dv.status || (isDefectType || protocol.mode === 'kurz' ? 'offen' : 'info');
    const id = await save<Item>(
      'item',
      null,
      {
        originProtocolId: protocol.id,
        code: parent ? nextSubCode(parent, d.items) : itemCode(protocol.code, seq),
        title: opts.title || '',
        priority: (!parent && dv.priority) || 'normal',
        observerIds: [],
        ...base,
        status,
        parentId: parent?.id ?? null,
      },
      protocol.projectId,
    );
    await save<Entry>('entry', null, { itemId: id, protocolId: protocol.id, date: protocol.date, text: null, addendum: false, fileIds: [] }, protocol.projectId);
    const fresh = (await getRec<Protocol>(protocol.id)) || protocol;
    await save<Protocol>('protocol', protocol.id, { itemIds: [...fresh.itemIds, id] });
    if (opts.title) return;
    select({ p: protocol.id, i: id });
    setTimeout(() => document.querySelector<HTMLInputElement>('.detail .kurztext input')?.focus(), 200);
  };

  const wsClass = ['ws', itemId ? 'has-item' : ''].join(' ');
  return (
    <div className="ws-wrap">
      <div className="ws-top">
        <span className="ws-title"><i className="fa-solid fa-clipboard-list" /> Protokolle</span>
        <label className="toggle">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Abgeschlossene
        </label>
        <div className="grow" />
        <button className="btn" onClick={() => setDialog('kosten')} title="Mehr- und Minderkosten aller Punkte des Projekts">
          € Mehr-/Minderkosten
        </button>
        {protocol && (
          <>
            <button className="btn" onClick={() => setDialog('daten')} title="Kopfdaten, Teilnehmer, nächste Besprechung">
              ⚙ Protokolldaten
            </button>
            <button className="btn" disabled={busy} onClick={preview}>
              Vorschau
            </button>
            <button className="btn" onClick={() => setDialog('senden')}>
              ✉ Senden
            </button>
            {protocol.status === 'entwurf' ? (
              <button className="btn primary" onClick={() => close()}>
                Abschließen
              </button>
            ) : (
              (user.role === 'admin' || protocol.mode === 'standard') && (
                <button className="btn" onClick={() => unlock()}>
                  🔓 Freischalten
                </button>
              )
            )}
          </>
        )}
      </div>

      <div className={wsClass} style={colWidths() as React.CSSProperties}>
        {/* Spalte 1: Protokollarten */}
        <div className="ws-col col-types">
          <ColResize k="w1" />
          <div className="col-h">Protokollarten</div>
          <div className="col-body">
            <button className={'type-row' + (!typeKey ? ' on' : '')} onClick={() => select({ art: null, p: null, i: null })}>
              <span className="tname">📁 Alle Protokolle</span>
              <span className="cnt">{d.protocols.length}</span>
            </button>
            {lists?.protocolTypes.map((t) => (
              <button key={t.key} className={'type-row' + (typeKey === t.key ? ' on' : '')} onClick={() => select({ art: t.key, p: null, i: null })}>
                <span className="tmeta">
                  <span className="pfx">{t.prefix}</span> {MODE_LABEL[t.mode] || t.mode}
                </span>
                <span className="tname">{t.name}</span>
                <span className="cnt">{counts.get(t.key) || 0}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Spalte 2: Protokolle */}
        <div className="ws-col col-protocols">
          <ColResize k="w2" />
          <div className="col-h">
            <select className="compact-only" value={typeKey} onChange={(e) => select({ art: e.target.value || null, p: null, i: null })}>
              <option value="">Alle Protokollarten</option>
              {lists?.protocolTypes.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.name}
                </option>
              ))}
            </select>
            <span className="wide-only">Protokolle</span>
          </div>
          <div className="col-body">
            {!protocols.length && <div className="empty small">Keine Protokolle.</div>}
            {protocols.map((p) => {
              const open = p.itemIds.filter((id) => isOpenStatus(itemInProtocol(d.itemMap.get(id) || ({} as Item), p).status)).length;
              return (
                <div role="button" tabIndex={0} key={p.id} className={'proto-card' + (protocol?.id === p.id ? ' on' : '')} onClick={() => select({ p: p.id, i: null })}>
                  <div className="pc-top">
                    <span
                      className="pc-menu"
                      role="button"
                      title="Aktionen"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenu(menu === p.id ? null : p.id);
                      }}
                    >
                      <i className="fa-solid fa-ellipsis" />
                    </span>
                    {menu === p.id && (
                      <span className="pc-pop" onClick={(e) => e.stopPropagation()} onMouseLeave={() => setMenu(null)}>
                        <button onClick={() => (setMenu(null), select({ p: p.id, i: null }), setDialog('daten'))}>
                          <i className="fa-solid fa-pen" /> Details bearbeiten
                        </button>
                        <button onClick={() => (setMenu(null), setCopyOf(p))}>
                          <i className="fa-regular fa-copy" /> Kopieren
                        </button>
                        {p.status === 'entwurf' ? (
                          <button onClick={() => (setMenu(null), close(p))}>
                            <i className="fa-solid fa-lock" /> Protokoll abschließen
                          </button>
                        ) : (
                          (user.role === 'admin' || p.mode === 'standard') && (
                            <button onClick={() => (setMenu(null), unlock(p))}>
                              <i className="fa-solid fa-lock-open" /> Freischalten
                            </button>
                          )
                        )}
                        <button onClick={() => (setMenu(null), select({ p: p.id, i: null }), setDialog('senden'))}>
                          <i className="fa-regular fa-paper-plane" /> PDF senden
                        </button>
                        <button
                          className="danger"
                          onClick={async () => {
                            setMenu(null);
                            if (await deleteProtocol(p)) select({ p: null, i: null });
                          }}
                        >
                          <i className="fa-regular fa-trash-can" /> Löschen
                        </button>
                      </span>
                    )}
                    <span className="pfx">{p.code}</span>
                    <span className="muted small">{MODE_LABEL[p.mode] || p.mode}</span>
                  </div>
                  <div className="pc-title">{p.title || typeName(p.typeKey)}</div>
                  <div className="pc-meta">
                    <span>{fmtDate(p.date)}</span>
                    <span>
                      Einträge <span className="badge blue">{p.itemIds.length}</span>
                    </span>
                    <span>
                      Offen <span className="badge red">{open}</span>
                    </span>
                    <span className="icons">
                      {p.status === 'abgeschlossen' && <span title="abgeschlossen">🔒</span>}
                      {p.sentAt && <span title={'versendet ' + fmtDate(p.sentAt)}>✉</span>}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="col-f">
            <button className="btn primary" onClick={() => setCreating(true)}>
              + Protokoll erstellen
            </button>
          </div>
        </div>

        {/* Spalte 3: Punkte */}
        <ItemsColumn
          d={d}
          protocol={protocol}
          locked={locked}
          itemId={itemId}
          onSelect={(i) => select({ p: protocol?.id || null, i })}
          onNew={(o) => newItem(o)}
          onAdopt={() => setDialog('uebernehmen')}
          protocols={protocols}
          onProtocol={(id) => select({ p: id, i: null })}
          onTransferred={(tpid, prid, art) => (tpid === project.id ? select({ art: typeKey ? art : null, p: prid, i: null }) : nav(`/p/${tpid}?art=${art}&p=${prid}`))}
        />

        {/* Spalte 4: Bearbeitung */}
        <div className="ws-col col-detail">
          {protocol && itemId && d.itemMap.get(itemId) ? (
            <ItemDetail
              key={itemId}
              d={d}
              protocol={protocol}
              item={d.itemMap.get(itemId)!}
              locked={locked}
              onBack={() => select({ i: null })}
              onRemoved={() => select({ i: null })}
              onOpen={(i) => select({ p: protocol.id, i })}
              onNewSub={(parentId) => newItem({ parentId })}
              onTransferred={(tpid, prid, art) => (tpid === project.id ? select({ art: typeKey ? art : null, p: prid, i: null }) : nav(`/p/${tpid}?art=${art}&p=${prid}`))}
            />
          ) : (
            <div className="empty">{protocol ? 'Punkt auswählen oder neu erstellen.' : 'Protokoll auswählen oder erstellen.'}</div>
          )}
        </div>
      </div>

      {creating && <NewProtocol d={d} initialType={typeKey || undefined} onClose={() => setCreating(false)} onCreated={(id) => (setCreating(false), select({ art: d.protocolMap.get(id)?.typeKey || typeKey || null, p: id, i: null }))} />}
      {dialog === 'daten' && protocol && <ProtocolDialog d={d} protocol={protocol} locked={locked} onClose={() => setDialog('')} />}
      {dialog === 'senden' && protocol && <SendDialog d={d} protocol={protocol} typeName={typeName(protocol.typeKey)} onClose={() => setDialog('')} />}
      {dialog === 'uebernehmen' && protocol && <AdoptDialog d={d} protocol={protocol} onClose={() => setDialog('')} />}
      {dialog === 'kosten' && <CostOverview d={d} onClose={() => setDialog('')} onOpen={(prid, iid, art) => (setDialog(''), select({ art: typeKey ? art : null, p: prid, i: iid }))} />}
      {copyOf && (
        <CopyProtocolDialog
          protocol={copyOf}
          onClose={() => setCopyOf(null)}
          onDone={(tpid, prid) => {
            setCopyOf(null);
            if (tpid === project.id) select({ art: copyOf.typeKey, p: prid, i: null });
            else nav(`/p/${tpid}?art=${copyOf.typeKey}&p=${prid}`);
          }}
        />
      )}
    </div>
  );
}

function ProtocolDialog({ d, protocol, locked, onClose }: { d: D; protocol: Protocol; locked: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<'kopf' | 'teilnehmer' | 'naechste' | 'vorgaben'>('kopf');
  return (
    <Modal
      title={`Protokolldaten ${protocol.code}`}
      wide
      onClose={onClose}
      actions={
        <button className="btn primary" onClick={onClose}>
          Fertig
        </button>
      }
    >
      <div className="tabs">
        {(
          [
            ['kopf', 'Kopfdaten & Texte'],
            ['teilnehmer', 'Teilnehmer & Verteiler'],
            ['naechste', 'Nächste Besprechung'],
            ['vorgaben', 'Vorgaben für neue Punkte'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'kopf' && <HeadTab d={d} protocol={protocol} locked={locked} />}
      {tab === 'vorgaben' && <DefaultsTab d={d} protocol={protocol} locked={locked} />}
      {tab === 'teilnehmer' && <AttendeesTab d={d} protocol={protocol} locked={locked} />}
      {tab === 'naechste' && <NextMeetingTab d={d} protocol={protocol} locked={locked} />}
    </Modal>
  );
}

// ---- Filter und Kartenansicht der Punktliste (je Gerät gespeichert) ----
type ItemFilter = {
  status: ItemStatus[];
  companyId: string;
  responsibleId: string;
  itemType: string;
  trade: string;
  category: string;
  location: string;
  due: '' | 'over' | 'week' | 'set' | 'none';
  prio: boolean;
  defect: boolean;
  neu: boolean;
  cost?: boolean;
};
const NO_FILTER: ItemFilter = { status: [], companyId: '', responsibleId: '', itemType: '', trade: '', category: '', location: '', due: '', prio: false, defect: false, neu: false, cost: false };
const filterCount = (f: ItemFilter) => (Object.keys(NO_FILTER) as (keyof ItemFilter)[]).filter((k) => (Array.isArray(f[k]) ? (f[k] as any[]).length : !!f[k])).length;

type CardCfg = { status: boolean; company: boolean; trade: boolean; category: boolean; itemType: boolean; due: boolean; files: boolean; text: boolean; neu: boolean };
const CARD_DEF: CardCfg = { status: true, company: true, trade: true, category: true, itemType: false, due: true, files: true, text: false, neu: true };
const CARD_LABEL: Record<keyof CardCfg, string> = {
  status: 'Status',
  company: 'Firma',
  trade: 'Gewerk',
  category: 'Zusatzfeld',
  itemType: 'Typ',
  due: 'Fälligkeit',
  files: 'Anhänge & Unterpunkte',
  text: 'Langtext (Vorschau)',
  neu: 'Kennzeichnung „neu“',
};

function ItemsColumn({
  d,
  protocol,
  locked,
  itemId,
  onSelect,
  onNew,
  onAdopt,
  protocols,
  onProtocol,
  onTransferred,
}: {
  d: D;
  protocol?: Protocol;
  locked: boolean;
  itemId: string | null;
  onSelect: (id: string) => void;
  onNew: (o?: { parentId?: string; title?: string }) => void | Promise<void>;
  onAdopt: () => void;
  protocols: Protocol[];
  onProtocol: (id: string) => void;
  onTransferred: (projectId: string, protocolId: string, typeKey: string) => void;
}) {
  const { companyMap, contactMap } = useGlobal();
  const [q, setQ] = useState('');
  const [f, setF] = usePref<ItemFilter>('pw.itemFilter', NO_FILTER);
  const [card, setCard] = usePref<CardCfg>('pw.cardCfg', CARD_DEF);
  const cfg = { ...CARD_DEF, ...card };
  const flt = { ...NO_FILTER, ...f };
  const [showFilter, setShowFilter] = useState(false);
  const [cardDlg, setCardDlg] = useState(false);
  const [selMode, setSelMode] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [xfer, setXfer] = useState<'' | 'copy' | 'move'>('');
  const [quick, setQuick] = useState('');
  useEffect(() => {
    setSel([]);
  }, [protocol?.id]);
  const groups = useMemo(() => (protocol ? groupedItems(protocol, d.itemMap) : []), [protocol, d.itemMap]);
  const all = groups.flatMap((g) => g.items);
  const ql = q.toLowerCase();
  const kurz = protocol?.mode === 'kurz';
  const fileCount = (it: Item) => d.entries.filter((e) => e.itemId === it.id && !e.deleted).reduce((n, e) => n + e.fileIds.length, 0);
  const subCount = (it: Item) => all.filter((x) => x.parentId === it.id).length;
  const firstText = (it: Item) => {
    const es = (protocol ? entriesForItemInProtocol(it, protocol, d.entries, d.protocolMap) : []).reverse();
    for (const e of es) {
      const t = richTextToPlain(e.text).trim();
      if (t) return t;
    }
    return '';
  };
  // „neu“ nur, wenn das Protokoll auch übernommene Punkte enthält (sonst wäre alles neu)
  const hasCarried = !!protocol && all.some((i) => i.originProtocolId !== protocol.id);
  const isNew = (it: Item) => hasCarried && it.originProtocolId === protocol!.id;
  const today = todayIso();
  const weekEnd = addDays(today, 7);
  const match = (it: Item) => {
    if (q && !`${it.code} ${it.title}`.toLowerCase().includes(ql) && !d.entries.some((e) => e.itemId === it.id && JSON.stringify(e.text || '').toLowerCase().includes(ql))) return false;
    if (flt.status.length && !flt.status.includes(it.status)) return false;
    if (flt.companyId && (it.companyId || '_team') !== flt.companyId) return false;
    if (flt.responsibleId && it.responsibleId !== flt.responsibleId) return false;
    if (flt.itemType && it.itemType !== flt.itemType) return false;
    if (flt.trade && it.trade !== flt.trade) return false;
    if (flt.category && it.category !== flt.category) return false;
    if (flt.location && !(it.location || '').toLowerCase().includes(flt.location.toLowerCase())) return false;
    const due = it.dueTo || it.dueFrom;
    if (flt.due === 'over' && !(due && due < today && isOpenStatus(it.status))) return false;
    if (flt.due === 'week' && !(due && due >= today && due <= weekEnd)) return false;
    if (flt.due === 'set' && !due) return false;
    if (flt.due === 'none' && due) return false;
    if (flt.prio && it.priority !== 'hoch') return false;
    if (flt.defect && !it.defect) return false;
    if (flt.neu && !isNew(it)) return false;
    if (flt.cost && !it.costChange) return false;
    return true;
  };
  const shownCount = all.filter(match).length;
  const nf = filterCount(flt);
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
  const companies = uniq(all.map((i) => i.companyId))
    .map((id) => companyMap.get(id))
    .filter((c): c is Company => !!c)
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const toggleSel = (id: string) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  const bulk = async (patch: (it: Item) => Partial<Item>) => {
    for (const id of sel) {
      const it = d.itemMap.get(id);
      if (it) await save<Item>('item', id, patch(it));
    }
  };
  const bulkRemove = async () => {
    if (!protocol || !sel.length) return;
    if (!confirm(`${sel.length} Punkte aus ${protocol.code} entfernen? Punkte, die nur hier vorkommen, werden gelöscht.`)) return;
    const fresh = (await getRec<Protocol>(protocol.id)) || protocol;
    await save<Protocol>('protocol', protocol.id, { itemIds: fresh.itemIds.filter((x) => !sel.includes(x)) });
    for (const id of sel) {
      for (const e of d.entries.filter((e) => e.itemId === id && e.protocolId === protocol.id)) await remove('entry', e.id);
      const it = d.itemMap.get(id);
      const elsewhere = d.protocols.some((p) => p.id !== protocol.id && p.itemIds.includes(id));
      if (it && it.originProtocolId === protocol.id && !elsewhere) await remove('item', id);
    }
    for (const it of all) if (it.parentId && sel.includes(it.parentId) && !sel.includes(it.id)) await save<Item>('item', it.id, { parentId: null });
    setSel([]);
  };
  const toggleDone = (it: Item) => !locked && save<Item>('item', it.id, statusPatch(it, it.status === 'erledigt' ? 'offen' : 'erledigt'));
  const setFlt = (patch: Partial<ItemFilter>) => setF({ ...flt, ...patch });

  return (
    <div className="ws-col col-items">
      <ColResize k="w3" />
      <div className="col-h">
        <select className="compact-only" value={protocol?.id || ''} onChange={(e) => onProtocol(e.target.value)}>
          {protocols.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} – {p.title} ({fmtDate(p.date)})
            </option>
          ))}
        </select>
        <input placeholder="Suchen…" value={q} onChange={(e) => setQ(e.target.value)} />
        {protocol && (
          <select
            title="Gliederung"
            value={protocol.groupBy}
            disabled={locked}
            style={{ maxWidth: 130 }}
            onChange={(e) => save<Protocol>('protocol', protocol.id, { groupBy: e.target.value as GroupBy })}
          >
            <option value="category">Zusatzfeld</option>
            <option value="trade">Gewerk</option>
            <option value="itemType">Typ</option>
            <option value="none">ohne</option>
          </select>
        )}
      </div>
      {protocol && (
        <div className="items-tools">
          <button className={'btn small' + (showFilter || nf ? ' on' : '')} onClick={() => setShowFilter(!showFilter)} title="Punkte filtern">
            <i className="fa-solid fa-filter" /> Filter{nf ? ` (${nf})` : ''}
          </button>
          <button className={'btn small' + (selMode ? ' on' : '')} onClick={() => (setSelMode(!selMode), setSel([]))} title="Mehrere Punkte auswählen">
            <i className="fa-regular fa-square-check" /> Auswahl
          </button>
          <button className="btn small" onClick={() => setCardDlg(true)} title="Einstellen, welche Angaben die Punktkarten zeigen">
            <i className="fa-solid fa-sliders" />
          </button>
          <span className="grow" />
          {(nf > 0 || q) && (
            <span className="muted small">
              {shownCount} von {all.length}
            </span>
          )}
        </div>
      )}
      {protocol && showFilter && (
        <div className="item-filter">
          <div className="chips-row">
            {(['offen', 'behoben', 'erledigt', 'info'] as ItemStatus[]).map((st) => (
              <button
                key={st}
                className={'fchip st-' + st + (flt.status.includes(st) ? ' on' : '')}
                onClick={() => setFlt({ status: flt.status.includes(st) ? flt.status.filter((x) => x !== st) : [...flt.status, st] })}
              >
                {st === 'behoben' ? 'Zu prüfen' : STATUS_LABEL[st]}
              </button>
            ))}
          </div>
          <div className="ff-grid">
            <select value={flt.companyId} onChange={(e) => setFlt({ companyId: e.target.value, responsibleId: '' })}>
              <option value="">Firma: alle</option>
              <option value="_team">Projektteam</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select value={flt.responsibleId} onChange={(e) => setFlt({ responsibleId: e.target.value })}>
              <option value="">Zuständig: alle</option>
              {uniq(all.filter((i) => !flt.companyId || (i.companyId || '_team') === flt.companyId).map((i) => i.responsibleId)).map((id) => (
                <option key={id} value={id}>
                  {contactName(contactMap.get(id))}
                </option>
              ))}
            </select>
            <select value={flt.itemType} onChange={(e) => setFlt({ itemType: e.target.value })}>
              <option value="">Typ: alle</option>
              {uniq(all.map((i) => i.itemType)).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <select value={flt.trade} onChange={(e) => setFlt({ trade: e.target.value })}>
              <option value="">Gewerk: alle</option>
              {uniq(all.map((i) => i.trade)).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <select value={flt.category} onChange={(e) => setFlt({ category: e.target.value })}>
              <option value="">Zusatzfeld: alle</option>
              {uniq(all.map((i) => i.category)).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <input placeholder="Lage enthält …" value={flt.location} onChange={(e) => setFlt({ location: e.target.value })} />
            <select value={flt.due} onChange={(e) => setFlt({ due: e.target.value as ItemFilter['due'] })}>
              <option value="">Fälligkeit: alle</option>
              <option value="over">überfällig</option>
              <option value="week">fällig in 7 Tagen</option>
              <option value="set">mit Termin</option>
              <option value="none">ohne Termin</option>
            </select>
          </div>
          <div className="chips-row">
            <label className="check">
              <input type="checkbox" checked={flt.prio} onChange={(e) => setFlt({ prio: e.target.checked })} /> hohe Priorität
            </label>
            <label className="check">
              <input type="checkbox" checked={flt.defect} onChange={(e) => setFlt({ defect: e.target.checked })} /> nur Mängel
            </label>
            <label className="check">
              <input type="checkbox" checked={flt.neu} onChange={(e) => setFlt({ neu: e.target.checked })} /> nur neue
            </label>
            <label className="check">
              <input type="checkbox" checked={!!flt.cost} onChange={(e) => setFlt({ cost: e.target.checked })} /> Mehr-/Minderkosten
            </label>
            <span className="grow" />
            <button className="btn small ghost" disabled={!nf} onClick={() => setF(NO_FILTER)}>
              Zurücksetzen
            </button>
          </div>
        </div>
      )}
      <div className="col-body">
        {protocol && locked && <div className="notice blue small">🔒 Abgeschlossen und gesperrt.</div>}
        {protocol && !groups.length && <div className="empty small">Noch keine Punkte.</div>}
        {protocol && !!all.length && !shownCount && <div className="empty small">Kein Punkt passt zum Filter.</div>}
        {groups.map((g) => {
          const items = g.items.filter(match);
          if (!items.length) return null;
          return (
            <div key={g.key || '_'}>
              {protocol!.groupBy !== 'none' && <div className="grp">{g.key || 'ohne Zuordnung'}</div>}
              {items.map((it) => {
                const due = it.dueTo || it.dueFrom;
                const fc = fileCount(it);
                const sc = subCount(it);
                const sub = isSubItem(it, protocol!);
                const txt = cfg.text ? firstText(it) : '';
                return (
                  <div
                    role="button"
                    tabIndex={0}
                    key={it.id}
                    className={['item-card', it.status, it.priority === 'hoch' ? 'hoch' : '', itemId === it.id ? 'on' : '', sub ? 'sub' : '', kurz ? 'kurz' : '', sel.includes(it.id) ? 'picked' : ''].join(' ')}
                    onClick={() => (selMode ? toggleSel(it.id) : onSelect(it.id))}
                    onKeyDown={(e) => e.key === 'Enter' && (selMode ? toggleSel(it.id) : onSelect(it.id))}
                  >
                    <div className="ic-top">
                      {selMode && <input type="checkbox" readOnly checked={sel.includes(it.id)} className="ic-sel" />}
                      {kurz && !selMode && (
                        <input
                          type="checkbox"
                          className="ic-done"
                          title={it.status === 'erledigt' ? 'wieder öffnen' : 'abhaken'}
                          disabled={locked}
                          checked={it.status === 'erledigt'}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleDone(it)}
                        />
                      )}
                      <span className="pfx">{it.code}</span>
                      {cfg.neu && isNew(it) && <span className="badge-neu">NEU</span>}
                      <span className="ic-status">
                        {it.defect && <span className="badge red">Mangel</span>}{' '}
                        {cfg.status && !kurz && (it.status === 'info' ? '' : it.status === 'erledigt' ? 'Erledigt ✓' : STATUS_LABEL[it.status])}
                      </span>
                    </div>
                    <div className="ic-title">{it.title || <i className="muted">(ohne Kurztext)</i>}</div>
                    {cfg.company && (
                      <div className="ic-company">
                        {it.companyId ? companyMap.get(it.companyId)?.name : 'Projektteam'}
                        {it.taskId && <i className="fa-solid fa-chart-gantt" style={{ marginLeft: 6, color: '#7c3aed' }} title="Mit Terminplan verknüpft" />}
                      </div>
                    )}
                    {txt && <div className="ic-text">{txt}</div>}
                    {(cfg.trade || cfg.category || cfg.itemType) && (
                      <div className="ic-meta">
                        {cfg.trade && <span>⚒ {it.trade || '–'}</span>}
                        {cfg.category && <span>🏷 {it.category || '–'}</span>}
                        {cfg.itemType && <span>◇ {it.itemType || '–'}</span>}
                      </div>
                    )}
                    {(cfg.due || cfg.files) && (
                      <div className="ic-meta">
                        {cfg.due ? <span className={due && due < today && isOpenStatus(it.status) ? 'overdue' : ''}>⚑ {due ? dueText(due) : '–'}</span> : <span />}
                        <span>
                          {cfg.files && fc > 0 && <span title={`${fc} Anhänge`}>📎{fc} </span>}
                          {cfg.files && sc > 0 && <span title={`${sc} Unterpunkte`}>↳{sc} </span>}
                          {it.costChange?.amount ? (
                            <span className={'cc-badge ' + it.costChange.kind + (it.costChange.status === 'abgelehnt' ? ' rej' : '')} title={(it.costChange.kind === 'minder' ? 'Minderkosten' : 'Mehrkosten') + ' · ' + COST_STATUS_LABEL[it.costChange.status]}>
                              {it.costChange.kind === 'minder' ? '−' : '+'}
                              {eur0(it.costChange.amount)}
                            </span>
                          ) : null}
                          {it.priority === 'hoch' && <span className="prio-dot" title="Hohe Priorität" />}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {protocol && selMode && (
        <div className="bulk-bar">
          <div className="tb-row">
            <b>{sel.length} gewählt</b>
            <button className="btn small ghost" onClick={() => setSel(sel.length === shownCount ? [] : all.filter(match).map((i) => i.id))}>
              {sel.length === shownCount && shownCount ? 'keine' : 'alle'}
            </button>
            <span className="grow" />
            <button className="btn small ghost" onClick={() => (setSelMode(false), setSel([]))}>
              Fertig
            </button>
          </div>
          <div className="tb-row">
            {!locked && (
              <>
                <select value="" disabled={!sel.length} onChange={(e) => e.target.value && bulk((it) => statusPatch(it, e.target.value as ItemStatus))}>
                  <option value="">Status …</option>
                  <option value="info">Info</option>
                  <option value="offen">Offen</option>
                  <option value="behoben">Behoben gemeldet</option>
                  <option value="erledigt">Erledigt</option>
                </select>
                <select
                  value=""
                  disabled={!sel.length}
                  onChange={(e) => e.target.value && bulk(() => ({ companyId: e.target.value === '_team' ? null : e.target.value, responsibleId: null }))}
                >
                  <option value="">Firma …</option>
                  <option value="_team">Projektteam</option>
                  {[...companyMap.values()]
                    .filter((c) => !c.deleted)
                    .sort((a, b) => a.name.localeCompare(b.name, 'de'))
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
                <DateInput value={null} disabled={!sel.length} placeholder="fällig bis …" onChange={(v) => bulk(() => ({ dueTo: v }))} style={{ width: 130 }} />
              </>
            )}
          </div>
          <div className="tb-row">
            <button className="btn small" disabled={!sel.length} onClick={() => setXfer('copy')}>
              <i className="fa-regular fa-copy" /> Kopieren nach …
            </button>
            {!locked && (
              <button className="btn small" disabled={!sel.length} onClick={() => setXfer('move')}>
                <i className="fa-solid fa-arrow-right-arrow-left" /> Verschieben nach …
              </button>
            )}
            {!locked && (
              <button className="btn small danger" disabled={!sel.length} onClick={bulkRemove}>
                <i className="fa-regular fa-trash-can" /> Entfernen
              </button>
            )}
          </div>
        </div>
      )}
      {protocol && !locked && !selMode && kurz && (
        <form
          className="quick-add"
          onSubmit={async (e) => {
            e.preventDefault();
            const t = quick.trim();
            if (!t) return;
            setQuick('');
            await onNew({ title: t });
          }}
        >
          <input value={quick} placeholder="Neuer Punkt … (Enter)" onChange={(e) => setQuick(e.target.value)} />
          <button className="btn small primary" disabled={!quick.trim()}>
            +
          </button>
        </form>
      )}
      {protocol && !locked && !selMode && (
        <div className="col-f">
          <button className="btn" onClick={onAdopt}>
            Übernehmen
          </button>
          <button className="btn primary" onClick={() => onNew()}>
            + Punkt erstellen
          </button>
        </div>
      )}
      {cardDlg && (
        <Modal
          title="Punktkarten"
          onClose={() => setCardDlg(false)}
          actions={
            <>
              <button className="btn" onClick={() => setCard(CARD_DEF)}>
                Standard
              </button>
              <button className="btn primary" onClick={() => setCardDlg(false)}>
                Fertig
              </button>
            </>
          }
        >
          <div className="muted small" style={{ marginBottom: 8 }}>
            Welche Angaben sollen die Karten in der Punktliste zeigen? Die Einstellung gilt auf diesem Gerät.
          </div>
          <div className="grid2">
            {(Object.keys(CARD_DEF) as (keyof CardCfg)[]).map((k) => (
              <label key={k} className="check" style={{ display: 'flex' }}>
                <input type="checkbox" checked={cfg[k]} onChange={(e) => setCard({ ...cfg, [k]: e.target.checked })} /> {CARD_LABEL[k]}
              </label>
            ))}
          </div>
        </Modal>
      )}
      {xfer && protocol && (
        <ItemTransferDialog
          d={d}
          protocol={protocol}
          itemIds={sel}
          mode={xfer}
          onClose={() => setXfer('')}
          onDone={(tpid, prid, art) => {
            setXfer('');
            setSel([]);
            setSelMode(false);
            onTransferred(tpid, prid, art);
          }}
        />
      )}
    </div>
  );
}

export function ItemDetail({
  d,
  protocol,
  item: raw,
  locked,
  onBack,
  onRemoved,
  onOpen,
  onNewSub,
  onTransferred,
}: {
  d: D;
  protocol: Protocol;
  item: Item;
  locked: boolean;
  onBack: () => void;
  onRemoved: () => void;
  onOpen?: (id: string) => void;
  onNewSub?: (parentId: string) => void;
  onTransferred?: (projectId: string, protocolId: string, typeKey: string) => void;
}) {
  const settings = useSettings();
  const { contacts, companies, companyMap, contactMap } = useGlobal();
  const lists = projectLists(d.project!, settings);
  const inProtocol = protocol.itemIds.includes(raw.id);
  const item = itemInProtocol(raw, protocol);
  const ro = locked || !inProtocol;
  const entries = entriesForItemInProtocol(item, protocol, d.entries, d.protocolMap);
  const setItem = (patch: Partial<Item>) => !ro && save<Item>('item', item.id, patch);
  const participantIds = d.project!.participants.map((p) => p.contactId);
  const participantCompanies = new Set(participantIds.map((id) => contactMap.get(id)?.companyId).filter(Boolean) as string[]);
  const companyOptions = [...companies].sort((a, b) => Number(participantCompanies.has(b.id)) - Number(participantCompanies.has(a.id)) || a.name.localeCompare(b.name, 'de'));
  const responsibleIds = item.companyId ? contacts.filter((c) => c.companyId === item.companyId).map((c) => c.id) : participantIds;
  const origin = d.protocolMap.get(item.originProtocolId);
  const children = protocol.itemIds.map((id) => d.itemMap.get(id)).filter((c): c is Item => !!c && !c.deleted && c.parentId === item.id).map((c) => itemInProtocol(c, protocol));
  children.sort((a, b) => a.code.localeCompare(b.code, 'de', { numeric: true }));
  const parent = isSubItem(item, protocol) ? d.itemMap.get(item.parentId!) : undefined;

  const newEntry = async () => {
    const today = todayIso();
    const date = today > protocol.date ? today : protocol.date;
    return save<Entry>('entry', null, { itemId: item.id, protocolId: protocol.id, date, text: null, addendum: today > protocol.date, fileIds: [] }, protocol.projectId);
  };
  // Anhänge kommen in den jüngsten bearbeitbaren Eintrag dieses Protokolls
  const attach = async (files: FileList | File[] | null) => {
    if (!files?.length || ro) return;
    const target = [...entries].reverse().find((e) => e.protocolId === protocol.id);
    let targetId = target?.id;
    if (!targetId) targetId = await newEntry();
    const ids: string[] = [];
    for (const f of Array.from(files)) ids.push(await addFile(f, protocol.projectId, undefined, { gps: true }));
    // aktuellen Stand frisch lesen (mehrere Uploads kurz hintereinander)
    const fresh = await getRec<Entry>(targetId);
    await save<Entry>('entry', targetId, { fileIds: [...(fresh?.fileIds || []), ...ids] });
  };
  const removeItem = async () => {
    const isOrigin = item.originProtocolId === protocol.id;
    const elsewhere = d.protocols.some((p) => p.id !== protocol.id && p.itemIds.includes(item.id));
    if (!confirm(isOrigin && !elsewhere ? `Punkt ${item.code} löschen?` : `Punkt ${item.code} aus diesem Protokoll entfernen?`)) return;
    await save<Protocol>('protocol', protocol.id, { itemIds: protocol.itemIds.filter((x) => x !== item.id) });
    for (const e of d.entries.filter((e) => e.itemId === item.id && e.protocolId === protocol.id)) await remove('entry', e.id);
    if (isOrigin && !elsewhere) await remove('item', item.id);
    for (const c of children) await save<Item>('item', c.id, { parentId: null });
    onRemoved();
  };
  const [schedDlg, setSchedDlg] = useState(false);
  const [audioDlg, setAudioDlg] = useState(false);
  const [menu, setMenu] = useState(false);
  const [xfer, setXfer] = useState<'' | 'copy' | 'move'>('');
  const [makeSub, setMakeSub] = useState(false);
  const aiOn = useAiEnabled();
  const attachments = entries.flatMap((e) => e.fileIds.map((fid) => ({ fid, entry: e, editable: !ro && e.protocolId === protocol.id })));

  return (
    <div className="detail">
      <div className="d-head">
        <button className="btn small compact-back" onClick={onBack}>
          ← Liste
        </button>
        <div>
          <div className="small muted">
            {d.project!.name} › {protocol.code}
          </div>
          <div className="d-code">
            <span className="pfx">{item.code}</span>
            <span className="small muted">
              erstellt {fmtDate(item.createdAt?.slice(0, 10))} {origin && origin.id !== protocol.id ? `in ${origin.code}` : ''}
            </span>
          </div>
        </div>
        <div className="grow" />
        <label className={'prio-toggle' + (item.priority === 'hoch' ? ' on' : '')}>
          <input type="checkbox" disabled={ro} checked={item.priority === 'hoch'} onChange={(e) => setItem({ priority: e.target.checked ? 'hoch' : 'normal' })} />
          {item.priority === 'hoch' ? 'Hohe Priorität' : 'Keine Priorität'} ⚑
        </label>
        {!ro && (
          <button className="btn small ghost danger" title="Punkt entfernen" onClick={removeItem}>
            🗑
          </button>
        )}
        {onTransferred && inProtocol && (
          <span className="pc-menu-wrap">
            <button className="btn small ghost" title="Weitere Aktionen" onClick={() => setMenu(!menu)}>
              <i className="fa-solid fa-ellipsis" />
            </button>
            {menu && (
              <span className="pc-pop" onMouseLeave={() => setMenu(false)}>
                {!ro && !parent && onNewSub && (
                  <button onClick={() => (setMenu(false), onNewSub(item.id))}>
                    <i className="fa-solid fa-turn-down fa-flip-horizontal" /> Unterpunkt hinzufügen
                  </button>
                )}
                {!ro && !parent && !children.length && (
                  <button onClick={() => (setMenu(false), setMakeSub(true))}>
                    <i className="fa-solid fa-indent" /> In Unterpunkt umwandeln …
                  </button>
                )}
                {!ro && parent && (
                  <button onClick={() => (setMenu(false), setItem({ parentId: null }))}>
                    <i className="fa-solid fa-outdent" /> Zum Hauptpunkt machen
                  </button>
                )}
                <button onClick={() => (setMenu(false), setXfer('copy'))}>
                  <i className="fa-regular fa-copy" /> Kopieren nach …
                </button>
                {!ro && (
                  <button onClick={() => (setMenu(false), setXfer('move'))}>
                    <i className="fa-solid fa-arrow-right-arrow-left" /> Verschieben nach …
                  </button>
                )}
              </span>
            )}
          </span>
        )}
      </div>
      {parent && (
        <div className="sub-parent small">
          Unterpunkt von{' '}
          <button className="linklike" onClick={() => onOpen?.(parent.id)}>
            {parent.code} {parent.title}
          </button>
        </div>
      )}

      <label className="f kurztext">
        Kurztext
        {ro ? (
          <div className="ro-text">{item.title}</div>
        ) : (
          <span className="row" style={{ flexWrap: 'nowrap', gap: 6, alignItems: 'center' }}>
            <LazyInput value={item.title} placeholder="Titel des Punktes" onSave={(v) => setItem({ title: v })} />
            {aiOn && (
              <button
                type="button"
                className="btn small"
                style={{ flex: 'none', minWidth: 0 }}
                title="KI: Kurztext aus den Einträgen vorschlagen"
                onClick={async () => {
                  const txt = entries.map((e) => richTextToPlain(e.text)).join('\n').trim();
                  if (!txt) return alert('Zuerst einen Eintrag schreiben – daraus wird der Kurztext vorgeschlagen.');
                  try {
                    const t = (await runAi('kurztext', txt)).split('\n')[0].replace(/^[„"']|[“"']$/g, '').trim();
                    if (t && (!item.title || confirm(`Kurztext ersetzen?\n\nbisher: ${item.title}\nneu: ${t}`))) setItem({ title: t });
                  } catch (e: any) {
                    alert(e.message || String(e));
                  }
                }}
              >
                ✨
              </button>
            )}
          </span>
        )}
      </label>

      <div className="f-label">Langtext</div>
      <div className="entries">
        {!ro && (
          <button className="btn small" style={{ marginBottom: 8 }} onClick={newEntry}>
            + Eintrag
          </button>
        )}
        {/* neueste Einträge oben */}
        {[...entries].reverse().map((e) => (
          <EntryBlock key={e.id} d={d} entry={e} editable={!ro && e.protocolId === protocol.id} />
        ))}
      </div>

      <div className="fields">
        <label className="f">
          Firma
          <select value={item.companyId || ''} disabled={ro} onChange={(e) => setItem({ companyId: e.target.value || null, responsibleId: null })}>
            <option value="">Projektteam</option>
            {companyOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="f">
          Zuständig
          {ro ? (
            <input disabled value={contactName(item.responsibleId ? contactMap.get(item.responsibleId) : null)} />
          ) : (
            <ContactSelect value={item.responsibleId} contacts={contacts} companies={companyMap} onlyIds={responsibleIds} onChange={(v) => setItem({ responsibleId: v })} />
          )}
        </label>
        <label className="f">
          Beobachter
          <select value="" disabled={ro} onChange={(e) => e.target.value && setItem({ observerIds: [...item.observerIds, e.target.value] })}>
            <option value="">{item.observerIds.length ? item.observerIds.map((id) => companyMap.get(id)?.name || contactName(contactMap.get(id))).join(', ') : '+ hinzufügen…'}</option>
            {companyOptions
              .filter((c) => !item.observerIds.includes(c.id))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  + {c.name}
                </option>
              ))}
          </select>
          {!!item.observerIds.length && !ro && (
            <span className="chips" style={{ marginTop: 4 }}>
              {item.observerIds.map((id) => (
                <span key={id} className="chip">
                  {companyMap.get(id)?.name || contactName(contactMap.get(id))}
                  <button type="button" onClick={() => setItem({ observerIds: item.observerIds.filter((x) => x !== id) })}>
                    ×
                  </button>
                </span>
              ))}
            </span>
          )}
        </label>
        <label className="f">
          Typ
          {ro ? <input disabled value={item.itemType || ''} /> : <ListSelect value={item.itemType} options={lists.itemTypes} onChange={(v) => setItem({ itemType: v })} />}
        </label>
        <label className="f">
          Gewerk
          {ro ? <input disabled value={item.trade || ''} /> : <ListSelect value={item.trade} options={lists.trades} onChange={(v) => setItem({ trade: v })} />}
        </label>
        <label className="f">
          Lage
          <LazyInput disabled={ro} value={item.location || ''} placeholder="z.B. EG, Vestibül" onSave={(v) => setItem({ location: v })} />
        </label>
        <label className="f">
          Zusatzfeld
          {ro ? <input disabled value={item.category || ''} /> : <ListSelect value={item.category} options={lists.categories} onChange={(v) => setItem({ category: v })} />}
        </label>
        <label className="f">
          Status
          <select value={item.status} disabled={ro} onChange={(e) => setItem(statusPatch(item, e.target.value as ItemStatus))}>
            <option value="info">Info</option>
            <option value="offen">Offen</option>
            <option value="behoben">Behoben gemeldet</option>
            <option value="erledigt">Erledigt</option>
          </select>
        </label>
        <label className="f">
          Zu erledigen von
          <DateInput disabled={ro} value={item.dueFrom} onChange={(v) => setItem({ dueFrom: v })} />
        </label>
        <label className="f">
          Zu erledigen bis
          <DateInput disabled={ro} value={item.dueTo} onChange={(v) => setItem({ dueTo: v })} />
        </label>
      </div>
      <TaskLinkField d={d} taskId={item.taskId} disabled={ro} onChange={(p) => setItem(p)} />

      <CostChangeBox item={item} ro={ro} onSet={(costChange) => setItem({ costChange })} />

      <div className="defect-box">
        <label className="check" style={{ margin: 0 }}>
          <input type="checkbox" disabled={ro} checked={!!item.defect} onChange={(e) => setItem({ defect: e.target.checked, ...(e.target.checked && !item.defectType ? { defectType: settings.defectTypes[0] } : {}) })} />
          <b>Als Mangel führen</b>
        </label>
        {item.defect && (
          <div className="fields" style={{ marginTop: 8 }}>
            <label className="f">
              Mangelart
              {ro ? <input disabled value={item.defectType || ''} /> : <ListSelect value={item.defectType} options={settings.defectTypes} onChange={(v) => setItem({ defectType: v })} />}
            </label>
            <label className="f">
              Abzug / Kosten (€)
              <LazyInput
                disabled={ro}
                inputMode="decimal"
                value={item.cost != null ? String(item.cost).replace('.', ',') : ''}
                onSave={(v) => {
                  const n = parseFloat(v.replace(/\./g, '').replace(',', '.'));
                  setItem({ cost: v.trim() && !isNaN(n) ? n : null });
                }}
              />
            </label>
            <label className="f">
              Behoben gemeldet am
              <DateInput disabled={ro} value={item.fixedReportedAt} onChange={(v) => setItem({ fixedReportedAt: v })} />
            </label>
            <label className="f">
              Abgenommen am
              <DateInput disabled={ro} value={item.acceptedAt} onChange={(v) => setItem({ acceptedAt: v })} />
            </label>
          </div>
        )}
      </div>

      {!parent && (children.length > 0 || (!ro && onNewSub)) && (
        <div className="attach">
          <div className="attach-h">
            <b>Unterpunkte</b> <span className="badge">{children.length}</span>
            <div className="grow" />
            {!ro && onNewSub && (
              <button className="btn small" onClick={() => onNewSub(item.id)}>
                + Unterpunkt
              </button>
            )}
          </div>
          {children.map((c) => (
            <button key={c.id} className={'sub-row ' + c.status} onClick={() => onOpen?.(c.id)}>
              <span className="pfx">{c.code}</span>
              <span className="grow">{c.title || <i className="muted">(ohne Kurztext)</i>}</span>
              <span className="small muted">{c.status === 'info' ? '' : STATUS_LABEL[c.status]}</span>
            </button>
          ))}
        </div>
      )}
      <MarkerSection d={d} item={item} ro={ro} onSet={(planMarkers) => setItem({ planMarkers })} />
      {xfer && onTransferred && (
        <ItemTransferDialog d={d} protocol={protocol} itemIds={[item.id]} mode={xfer} onClose={() => setXfer('')} onDone={(a, b, c) => (setXfer(''), onTransferred(a, b, c))} />
      )}
      {makeSub && (
        <Modal title={`${item.code} als Unterpunkt einordnen`} onClose={() => setMakeSub(false)}>
          <div className="muted small" style={{ marginBottom: 6 }}>
            Unter welchen Punkt soll {item.code} fallen? Die Nummer bleibt erhalten.
          </div>
          <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
            <table className="list">
              <tbody>
                {protocol.itemIds
                  .map((id) => d.itemMap.get(id))
                  .filter((p): p is Item => !!p && !p.deleted && p.id !== item.id && !isSubItem(p, protocol))
                  .sort((a, b) => a.code.localeCompare(b.code, 'de', { numeric: true }))
                  .map((p) => (
                    <tr key={p.id} className="click" onClick={() => (setMakeSub(false), setItem({ parentId: p.id }))}>
                      <td className="small" style={{ width: 110 }}>
                        {p.code}
                      </td>
                      <td>{p.title}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}
      {audioDlg && <AudioRecordDialog onAttach={(f) => attach([f])} onClose={() => setAudioDlg(false)} />}
      {schedDlg && <AttachScheduleDialog d={d} preselectTaskId={item.taskId} onAttach={(files) => attach(files)} onClose={() => setSchedDlg(false)} />}

      <div className="attach">
        <div className="attach-h">
          <b>Anhänge</b> <span className="badge">{attachments.length}</span>
          <div className="grow" />
          {!ro && (
            <>
              <label className="btn small">
                📷 Foto
                <input type="file" accept="image/*" multiple hidden onChange={(e) => (attach(e.target.files), (e.target.value = ''))} />
              </label>
              <label className="btn small">
                📎 Datei
                <input type="file" multiple hidden onChange={(e) => (attach(e.target.files), (e.target.value = ''))} />
              </label>
              <button className="btn small" onClick={() => setAudioDlg(true)} title="Sprachnotiz aufnehmen und anhängen">
                🎙 Audio
              </button>
              {!!d.schedules.length && (
                <button className="btn small" onClick={() => setSchedDlg(true)} title="Terminplan (ganz oder Zeitraum) als PDF und Bild anhängen">
                  📅 Terminplan
                </button>
              )}
            </>
          )}
        </div>
        {!attachments.length && <div className="muted small">Keine Anhänge. Fotos erscheinen im PDF, andere Dateien werden namentlich aufgeführt.</div>}
        <div className="attach-list">
          {attachments.map(({ fid, entry, editable }) => (
            <Attachment
              key={fid}
              meta={d.fileMap.get(fid)}
              id={fid}
              editable={editable}
              origin={d.protocolMap.get(entry.protocolId)?.code}
              onRemove={async () => {
                const fresh = await getRec<Entry>(entry.id);
                await save<Entry>('entry', entry.id, { fileIds: (fresh?.fileIds || []).filter((x) => x !== fid) });
              }}
              projectId={protocol.projectId}
              onReplace={async (newId) => {
                const fresh = await getRec<Entry>(entry.id);
                await save<Entry>('entry', entry.id, { fileIds: (fresh?.fileIds || []).map((x) => (x === fid ? newId : x)) });
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function EntryBlock({ d, entry, editable }: { d: D; entry: Entry; editable: boolean }) {
  const proto = d.protocolMap.get(entry.protocolId);
  const set = (patch: Partial<Entry>) => save<Entry>('entry', entry.id, patch);
  return (
    <div className={'entry' + (editable ? '' : ' locked') + (entry.addendum ? ' addendum' : '')}>
      <div className="when">
        <span className="e-label">Eintrag</span>
        {editable ? (
          <>
            <DateInput value={entry.date} onChange={(v) => v && set({ date: v })} style={{ width: 150 }} />
            <label className="check" style={{ margin: 0 }} title="Nachträgliche Ergänzung – wird im PDF kursiv gedruckt">
              <input type="checkbox" checked={entry.addendum} onChange={(e) => set({ addendum: e.target.checked })} /> Ergänzung (kursiv)
            </label>
            <div className="grow" />
            <button className="btn small ghost danger" title="Eintrag löschen" onClick={() => confirm('Eintrag löschen?') && remove('entry', entry.id)}>
              ✕
            </button>
          </>
        ) : (
          <>
            <b>{fmtDate(entry.date)}</b> {proto && <span className="badge">{proto.code}</span>}
          </>
        )}
      </div>
      {editable ? <RichEditor value={entry.text} onSave={(v) => set({ text: v })} placeholder="Text eingeben…" /> : <RichView value={entry.text} />}
    </div>
  );
}

function Attachment({ id, meta, editable, origin, onRemove, onReplace, projectId }: { id: string; meta?: FileMeta; editable: boolean; origin?: string; onRemove: () => void; onReplace: (newId: string) => void; projectId: string }) {
  const [sketch, setSketch] = useState(false);
  const { url, retry } = useFileUrlEx(id);
  const [big, setBig] = useState(false);
  const isImg = meta?.mime?.startsWith('image/');
  const isAudio = meta?.mime?.startsWith('audio/');
  useEffect(() => {
    if (!big) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setBig(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [big]);
  const size = meta?.size ? (meta.size > 1e6 ? (meta.size / 1e6).toFixed(1) + ' MB' : Math.round(meta.size / 1e3) + ' kB') : '';
  return (
    <div className="att">
      {isImg ? (
        url ? <img src={url} alt="" onClick={() => setBig(true)} onError={retry} /> : <div className="att-ph">lädt…</div>
      ) : isAudio ? (
        <div className="att-file att-audio">
          🎙 <span>{meta?.name || 'Sprachnotiz'}</span>
          {url ? <audio controls preload="none" src={url} /> : <span className="muted small">lädt…</span>}
        </div>
      ) : (
        <a className="att-file" href={url} download={meta?.name} target="_blank" rel="noreferrer">
          📄 <span>{meta?.name || 'Datei'}</span>
          <span className="muted small">{size}</span>
        </a>
      )}
      <div className="att-cap">
        {editable ? <LazyInput value={meta?.caption || ''} placeholder="Anmerkung" onSave={(v) => save<FileMeta>('file', id, { caption: v })} /> : <span className="small">{meta?.caption}</span>}
        {origin && <span className="badge">{origin}</span>}
        {isImg && meta?.gps && (
          <a className="gps-link" href={mapUrl(meta.gps)} target="_blank" rel="noreferrer" title={`Aufnahmeort ${gpsText(meta.gps)}${meta.gps.source === 'geraet' ? ' (Gerätestandort)' : ''} – auf der Karte zeigen`}>
            <i className="fa-solid fa-location-dot" />
          </a>
        )}
        {editable && isImg && !meta?.gps && (
          <button
            className="btn small ghost"
            title="Aktuellen Standort des Geräts als Aufnahmeort speichern"
            onClick={async () => {
              const g = await deviceLocation();
              if (g) save<FileMeta>('file', id, { gps: g });
              else alert('Standort nicht verfügbar. Bitte die Ortung für diese Seite im Browser erlauben.');
            }}
          >
            <i className="fa-solid fa-location-crosshairs" />
          </button>
        )}
        {editable && isImg && (
          <button className="btn small ghost" title="Zeichnen / markieren" onClick={() => setSketch(true)}>
            ✎
          </button>
        )}
        {editable && (
          <button className="btn small ghost danger" title="Entfernen" onClick={onRemove}>
            ✕
          </button>
        )}
      </div>
      {sketch && <SketchEditor fileId={id} projectId={projectId} onClose={() => setSketch(false)} onSaved={onReplace} />}
      {big && url && (
        <div className="lightbox" onClick={() => setBig(false)}>
          <img src={url} alt="" />
        </div>
      )}
    </div>
  );
}

function MarkerSection({ d, item, ro, onSet }: { d: D; item: Item; ro: boolean; onSet: (m: PlanMarker[]) => void }) {
  const [choose, setChoose] = useState(false);
  const [placing, setPlacing] = useState<Plan | null>(null);
  const [showing, setShowing] = useState<PlanMarker | null>(null);
  const markers = item.planMarkers || [];
  const activePlans = d.plans.filter((p) => p.active);
  if (!markers.length && (ro || !d.plans.length)) return null;
  return (
    <div className="attach">
      <div className="attach-h">
        <b>Planmarker</b> <span className="badge">{markers.length}</span>
        <div className="grow" />
        {!ro && !!activePlans.length && (
          <button className="btn small" onClick={() => setChoose(true)}>
            📍 Im Plan verorten
          </button>
        )}
      </div>
      <div className="chips">
        {markers.map((m, k) => {
          const p = d.planMap.get(m.planId);
          return (
            <span key={k} className="chip">
              <button onClick={() => setShowing(m)} title="Im Plan anzeigen">
                📍 {p ? p.name : 'Plan gelöscht'}
                {p?.index ? ` (Index ${p.index})` : ''}
              </button>
              {!ro && <button onClick={() => onSet(markers.filter((_, j) => j !== k))}>×</button>}
            </span>
          );
        })}
      </div>
      {choose && (
        <Modal title="Plan wählen" onClose={() => setChoose(false)}>
          <table className="list">
            <tbody>
              {activePlans.map((p) => (
                <tr key={p.id} className="click" onClick={() => (setChoose(false), setPlacing(p))}>
                  <td>
                    <b>{p.name}</b>
                  </td>
                  <td className="small">{p.index && 'Index ' + p.index}</td>
                  <td className="small muted">{p.folder}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
      {placing && (
        <PlanViewer
          plan={placing}
          placeLabel={`${item.code}: in den Plan tippen, um den Marker zu setzen`}
          markers={markers.filter((m) => m.planId === placing.id).map((m) => ({ marker: m, label: item.code }))}
          onPlace={(m) => {
            onSet([...markers, m]);
            setPlacing(null);
          }}
          onClose={() => setPlacing(null)}
        />
      )}
      {showing && d.planMap.get(showing.planId) && (
        <PlanViewer
          plan={d.planMap.get(showing.planId)!}
          markers={d.items.flatMap((i) =>
            (i.planMarkers || []).filter((m) => m.planId === showing.planId).map((m) => ({ marker: m, label: i.code, title: i.title, highlight: i.id === item.id && m === showing })),
          )}
          onClose={() => setShowing(null)}
        />
      )}
    </div>
  );
}

/** Statuswechsel inkl. Datumsfelder (behoben gemeldet / abgenommen) */
export function statusPatch(item: Item, status: ItemStatus): Partial<Item> {
  const t = todayIso();
  const p: Partial<Item> = { status, doneAt: status === 'erledigt' ? t : null };
  if (status === 'behoben' && !item.fixedReportedAt) p.fixedReportedAt = t;
  if (status === 'erledigt' && item.defect && !item.acceptedAt) p.acceptedAt = t;
  if (status === 'offen') p.acceptedAt = null;
  return p;
}

const eur0 = (n: number) => fmtEur(n, 0);
const parseEur = (v: string) => {
  const t = v.replace(/[€\s]/g, '');
  const n = parseFloat(t.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t);
  return v.trim() && !isNaN(n) ? Math.abs(n) : null;
};

/** Mehr- oder Minderkosten, die aus einem Punkt entstehen */
function CostChangeBox({ item, ro, onSet }: { item: Item; ro: boolean; onSet: (c: CostChange | null) => void }) {
  const c = item.costChange;
  // frisch lesen, damit schnell hintereinander geänderte Felder sich nicht überschreiben
  const set = async (patch: Partial<CostChange>) => {
    const cur = (await getRec<Item>(item.id))?.costChange || c;
    onSet({ kind: 'mehr', amount: null, status: 'angekuendigt', ...(cur || {}), ...patch });
  };
  if (!c && ro) return null;
  return (
    <div className={'defect-box cc-box' + (c ? ' ' + c.kind : '')}>
      <label className="check" style={{ margin: 0 }}>
        <input type="checkbox" disabled={ro} checked={!!c} onChange={(e) => onSet(e.target.checked ? { kind: 'mehr', amount: null, status: 'angekuendigt' } : null)} />
        <b>Mehr- oder Minderkosten</b>
      </label>
      {c && (
        <div className="fields" style={{ marginTop: 8 }}>
          <label className="f">
            Art
            <select disabled={ro} value={c.kind} onChange={(e) => set({ kind: e.target.value as CostChange['kind'] })}>
              <option value="mehr">Mehrkosten</option>
              <option value="minder">Minderkosten</option>
            </select>
          </label>
          <label className="f">
            Betrag netto (€)
            <LazyInput key={String(c.amount)} disabled={ro} inputMode="decimal" placeholder="z.B. 1.250,00" value={c.amount != null ? c.amount.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''} onSave={(v) => set({ amount: parseEur(v) })} />
          </label>
          <label className="f">
            Status
            <select disabled={ro} value={c.status} onChange={(e) => set({ status: e.target.value as CostChange['status'] })}>
              {Object.entries(COST_STATUS_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="f">
            Nachtrags-/Angebotsnr.
            <LazyInput disabled={ro} value={c.ref || ''} onSave={(v) => set({ ref: v.trim() })} />
          </label>
          <label className="f" style={{ gridColumn: '1 / -1' }}>
            Bemerkung
            <LazyInput disabled={ro} value={c.note || ''} placeholder="z.B. Grund, Berechnungsgrundlage" onSave={(v) => set({ note: v.trim() })} />
          </label>
        </div>
      )}
    </div>
  );
}
