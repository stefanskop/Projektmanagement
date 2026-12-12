// 05 Terminplan: Vorgangstabelle + Balkendiagramm (wie MS Project), Kalender, Basisplan, Import/Export MS Project
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { save, remove, saveMany } from '../db';
import { useProjectData, useGlobal, useSettings, addFile } from '../data';
import { Modal, DateInput } from '../components/ui';
import { rememberProject } from '../App';
import { generateSchedulePdf, type SchedulePdfOptions, type Paper } from '../schedulepdf';
import {
  computeSchedule,
  sortTasks,
  outline,
  fmtDate,
  parseDeDate,
  todayIso,
  isoWeek,
  addDays,
  daysBetween,
  weekday,
  tOf,
  fmtDuration,
  parseDuration,
  fmtPreds,
  parsePreds,
  importMspXml,
  exportMspXml,
  holidaysAT,
  normalizeCalendar,
  DEFAULT_CALENDAR,
  normalizeDisplay,
  barColors,
  PALETTE,
  ROW_PALETTE,
  type ScheduleDisplay,
  type TaskStyle,
  LINK_DE,
  LINK_LABEL,
  CONSTRAINT_LABEL,
  WorkCal,
  type Schedule,
  type Task,
  type TaskLink,
  type TaskCalc,
  type ScheduleCalc,
  type ScheduleCalendar,
  type MspImport,
  type Project,
  type Company,
  type Plan,
  type PlanVersion,
  type RecordType,
  findCompany,
  type LinkType,
  type TaskConstraint,
} from '../../../shared/src/index';

type D = ReturnType<typeof useProjectData>;
type Zoom = 'tag' | 'woche' | 'monat' | 'quartal';
const PPD: Record<Zoom, number> = { tag: 26, woche: 7, monat: 2.2, quartal: 0.8 };
/** Zeilenhöhe – hängt von der eingestellten Schriftgröße ab */
let ROW = 30;
const MONTHS = ['Jän', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const MONTHS_LONG = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

const ls = {
  get<T>(k: string, f: T): T {
    try {
      const v = localStorage.getItem(k);
      return v ? (JSON.parse(v) as T) : f;
    } catch {
      return f;
    }
  },
  set(k: string, v: unknown) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* egal */
    }
  },
};

const saveTask = (id: string | null, patch: Partial<Task>, pid: string) => save<Task>('task', id, patch, pid);

function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').trim();

/** Firmen des Projekts (über die Beteiligten) */
function projectCompanies(project: Project, contactMap: Map<string, { companyId?: string | null }>, companyMap: Map<string, Company>) {
  const ids = new Set(project.participants.map((p) => contactMap.get(p.contactId)?.companyId).filter(Boolean) as string[]);
  return [...ids].map((id) => companyMap.get(id)).filter(Boolean).sort((a, b) => a!.name.localeCompare(b!.name, 'de')) as Company[];
}

export function SchedulePage() {
  const { pid } = useParams();
  const d = useProjectData(pid);
  useEffect(() => {
    if (pid) rememberProject(pid);
  }, [pid]);
  const [sid, setSid] = useState<string | null>(() => ls.get('pm-sched-' + pid, null));
  const [imp, setImp] = useState(false);
  if (!d.loaded) return null;
  if (!d.project) return <div className="empty">Projekt nicht gefunden.</div>;
  const schedule = d.schedules.find((s) => s.id === sid) || d.schedules[0];
  const choose = (id: string) => {
    setSid(id);
    ls.set('pm-sched-' + pid, id);
  };
  return (
    <>
      {schedule ? <ScheduleView key={schedule.id} d={d} schedule={schedule} onChoose={choose} onImport={() => setImp(true)} /> : <NoSchedule d={d} onCreated={choose} onImport={() => setImp(true)} />}
      {imp && <ImportDialog d={d} current={schedule || null} onClose={() => setImp(false)} onDone={choose} />}
    </>
  );
}

function NoSchedule({ d, onCreated, onImport }: { d: D; onCreated: (id: string) => void; onImport: () => void }) {
  const create = async () => {
    const name = prompt('Bezeichnung des Terminplans', 'Rahmenterminplan');
    if (!name) return;
    const id = await save<Schedule>('schedule', null, { name, start: todayIso(), calendar: { ...DEFAULT_CALENDAR } }, d.project!.id);
    onCreated(id);
  };
  return (
    <div className="ws-wrap">
      <div className="ws-top">
        <span className="ws-title">
          <i className="fa-solid fa-chart-gantt" /> Terminplan
        </span>
      </div>
      <div className="empty" style={{ maxWidth: 560, margin: '40px auto' }}>
        <p>Für dieses Projekt gibt es noch keinen Terminplan.</p>
        <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
          <button className="btn primary" style={{ flex: 'none' }} onClick={create}>
            <i className="fa-solid fa-plus" /> Neuer Terminplan
          </button>
          <button className="btn" style={{ flex: 'none' }} onClick={onImport}>
            <i className="fa-solid fa-file-import" /> Aus MS Project importieren
          </button>
        </div>
        <p className="small muted" style={{ marginTop: 18 }}>
          Import: in MS Project <b>Datei → Speichern unter → Dateityp „XML-Format“</b> wählen und die .xml-Datei hier einlesen. Das XML-Format enthält alle Vorgänge, Gliederung, Dauern,
          Verknüpfungen, Einschränkungen, Stichtage, Notizen, Basisplan, Kalender und Zusatzfelder.
        </p>
      </div>
    </div>
  );
}

import { useProjects } from '../data';
import { ldb } from '../db';
import { normalize as normalizeRecord, type AnyRecord } from '../../../shared/src/index';

/** Ansicht filtern / nach Gewerk gruppieren (nur Darstellung) */
type ViewFilter = { trades: string[]; status: '' | 'offen' | 'erledigt' | 'ueberfaellig'; from: string | null; to: string | null; group: boolean };
const NO_FILTER: ViewFilter = { trades: [], status: '', from: null, to: null, group: false };
const GRP = 'grp:';
const isGrp = (id?: string | null) => !!id && id.startsWith(GRP);
const NO_TRADE = '(ohne Gewerk)';

function ScheduleView({ d, schedule, onChoose, onImport }: { d: D; schedule: Schedule; onChoose: (id: string) => void; onImport: () => void }) {
  const project = d.project!;
  const pid = project.id;
  const settings = useSettings();
  const { companyMap, contactMap, companies } = useGlobal();
  const tasks = d.tasks.filter((t) => t.scheduleId === schedule.id);
  const sig = schedule.updatedAt + '|' + tasks.map((t) => t.id + (t.updatedAt || '')).join(',');
  const sorted = useMemo(() => sortTasks(tasks), [sig]);
  const calc = useMemo(() => computeSchedule(schedule, tasks), [sig]);
  const byId = useMemo(() => new Map(sorted.map((t) => [t.id, t])), [sorted]);
  const { children } = useMemo(() => outline(sorted), [sorted]);
  const projComp = projectCompanies(project, contactMap, companyMap);
  const disp = normalizeDisplay(schedule.display);
  ROW = Math.max(30, Math.round(disp.fontSize * 2.3));

  const key = 'pm-gantt-' + schedule.id;
  const [collapsed, setCollapsed] = useState<string[]>(() => ls.get(key + '-c', []));
  // stufenloser Zoom: Pixel je Tag; die Skala (Tage/Wochen/Monate/Quartale) ergibt sich daraus
  const [ppd, setPpd] = useState<number>(() => ls.get('pm-gantt-ppd', PPD[ls.get<Zoom>('pm-gantt-zoom', 'woche')]));
  const zoom: Zoom = ppd >= 16 ? 'tag' : ppd >= 4 ? 'woche' : ppd >= 1.3 ? 'monat' : 'quartal';
  const setZoom = (z: Zoom) => setPpd(PPD[z]);
  const [opt, setOpt] = useState(() => ls.get('pm-gantt-opt', { critical: true, baseline: true, links: true }));
  const [leftW, setLeftW] = useState<number>(() => ls.get('pm-gantt-leftw', 760));
  const [sel, setSel] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ id: string; col: string } | null>(null);
  const [dialog, setDialog] = useState<null | 'task' | 'calendar' | 'pdf' | 'schedule' | 'format' | 'display' | 'filter' | 'copyTo'>(null);
  const [vf, setVf] = useState<ViewFilter>(() => ({ ...NO_FILTER, ...ls.get('pm-gantt-vf-' + schedule.id, {}) }));
  useEffect(() => ls.set('pm-gantt-vf-' + schedule.id, vf), [vf]);
  const tradeOf = (t: Task) => t.trade || (t.companyId ? companyMap.get(t.companyId)?.trade : '') || '';
  const tradeList = [...new Set([...(project.trades || settings.trades || []), ...tasks.map(tradeOf).filter(Boolean)])];
  const [multi, setMulti] = useState(false);
  const [busy, setBusy] = useState('');
  useEffect(() => ls.set(key + '-c', collapsed), [collapsed]);
  useEffect(() => ls.set('pm-gantt-ppd', ppd), [ppd]);
  useEffect(() => ls.set('pm-gantt-opt', opt), [opt]);
  useEffect(() => ls.set('pm-gantt-leftw', leftW), [leftW]);
  const primary = sel[sel.length - 1];

  // sichtbare Zeilen (zugeklappte Sammelvorgänge)
  const visible = useMemo(() => {
    const out: Task[] = [];
    let hideBelow: number | null = null;
    for (const t of sorted) {
      if (hideBelow !== null && t.level > hideBelow) continue;
      hideBelow = null;
      out.push(t);
      if (collapsed.includes(t.id) && children.get(t.id)?.length) hideBelow = t.level;
    }
    return out;
  }, [sorted, collapsed, children]);
  // ---- Ansicht: Filter (Gewerk, Status, Zeitraum) und Gruppierung nach Gewerk
  const today = todayIso();
  const isDone = (id: string) => (calc.map.get(id)?.percent || 0) >= 100;
  const isOver = (id: string) => {
    const c = calc.map.get(id);
    return !!c && !c.summary && !c.inactive && c.percent < 100 && c.finish < today;
  };
  const overCount = sorted.filter((t) => isOver(t.id)).length;
  const filterOn = !!(vf.trades.length || vf.status || vf.from || vf.to);
  const viewOn = filterOn || vf.group;
  const matches = (t: Task) => {
    const c = calc.map.get(t.id);
    if (!c || c.summary) return false;
    if (vf.trades.length && !vf.trades.includes(tradeOf(t) || NO_TRADE)) return false;
    if (vf.status === 'offen' && isDone(t.id)) return false;
    if (vf.status === 'erledigt' && !isDone(t.id)) return false;
    if (vf.status === 'ueberfaellig' && !isOver(t.id)) return false;
    if (vf.from && c.finish < vf.from) return false;
    if (vf.to && c.start > vf.to) return false;
    return true;
  };
  const { shown, viewCalc } = useMemo(() => {
    if (!viewOn) return { shown: visible, viewCalc: calc };
    if (!vf.group) {
      const keep = new Set<string>();
      for (const t of sorted)
        if (matches(t)) {
          keep.add(t.id);
          let p = calc.map.get(t.id)?.parentId;
          while (p) {
            keep.add(p);
            p = calc.map.get(p)?.parentId ?? null;
          }
        }
      return { shown: sorted.filter((t) => keep.has(t.id)), viewCalc: calc };
    }
    // nach Gewerk gruppieren: Gewerk als Sammelzeile, darunter die Vorgänge
    const map = new Map(calc.map);
    const groups = new Map<string, Task[]>();
    for (const t of sorted) if (matches(t)) groups.set(tradeOf(t) || NO_TRADE, [...(groups.get(tradeOf(t) || NO_TRADE) || []), t]);
    const out: Task[] = [];
    for (const [trade, list] of [...groups.entries()].sort((a, b) => (a[0] === NO_TRADE ? 1 : b[0] === NO_TRADE ? -1 : a[0].localeCompare(b[0], 'de')))) {
      const id = GRP + trade;
      const cs = list.map((t) => calc.map.get(t.id)!);
      const start = cs.map((c) => c.start).sort()[0];
      const finish = cs.map((c) => c.finish).sort().reverse()[0];
      map.set(id, {
        id,
        row: 0,
        level: 1,
        parentId: null,
        summary: true,
        s: Math.min(...cs.map((c) => c.s)),
        f: Math.max(...cs.map((c) => c.f)),
        start,
        finish,
        duration: calc.cal.workdaysIncl(start, finish),
        unit: 'd',
        milestone: false,
        percent: Math.round(cs.reduce((n, c) => n + c.percent, 0) / cs.length),
        float: 0,
        critical: false,
        variance: null,
      });
      out.push({ id, type: 'task', projectId: pid, scheduleId: schedule.id, sort: 0, level: 1, name: `${trade} (${list.length})`, duration: 0, durationUnit: 'd', milestone: false, mode: 'auto', preds: [], percent: 0 } as Task);
      if (!collapsed.includes(id)) out.push(...list.map((t) => ({ ...t, level: 2 })));
    }
    return { shown: out, viewCalc: { ...calc, map } as ScheduleCalc };
  }, [visible, calc, vf, collapsed, viewOn, companyMap]);
  const rowIndex = new Map(shown.map((t, i) => [t.id, i]));
  const descendants = (id: string): string[] => (children.get(id) || []).flatMap((c) => [c, ...descendants(c)]);
  const rowOf = (id: string) => calc.map.get(id)?.row;
  const idOfRow = (r: number) => sorted[r - 1]?.id;
  const linkedItems = (taskId: string) => d.items.filter((i) => i.taskId === taskId);

  // ---------------------------------------------------- Bearbeiten
  const renumber = async (order: string[]) => {
    for (const [i, id] of order.entries()) {
      const t = byId.get(id)!;
      if (t.sort !== (i + 1) * 10) await saveTask(id, { sort: (i + 1) * 10 }, pid);
    }
  };
  const insert = async (milestone: boolean) => {
    const p = primary ? byId.get(primary) : sorted[sorted.length - 1];
    let level = p?.level || 1;
    let after = p;
    if (p && children.get(p.id)?.length && !collapsed.includes(p.id)) level = p.level + 1;
    else if (p) {
      const desc = descendants(p.id);
      if (desc.length) after = byId.get(desc[desc.length - 1]);
    }
    const idx = after ? sorted.indexOf(after) : -1;
    const a = after?.sort ?? 0;
    const b = sorted[idx + 1]?.sort ?? a + 20;
    let sort = (a + b) / 2;
    if (b - a < 1e-6) {
      await renumber(sorted.map((t) => t.id));
      sort = (idx + 1) * 10 + 5;
    }
    const id = await saveTask(
      null,
      { scheduleId: schedule.id, sort, level, name: milestone ? 'Neuer Meilenstein' : 'Neuer Vorgang', duration: milestone ? 0 : 5, durationUnit: 'd', milestone, mode: 'auto', preds: [], percent: 0 },
      pid,
    );
    setSel([id]);
    setEditing({ id, col: 'name' });
  };
  const selectedRoots = () => {
    const s = new Set(sel);
    return sorted.filter((t) => s.has(t.id)).filter((t) => {
      let p = calc.map.get(t.id)?.parentId;
      while (p) {
        if (s.has(p)) return false;
        p = calc.map.get(p)?.parentId ?? null;
      }
      return true;
    });
  };
  const indent = async (delta: 1 | -1) => {
    for (const t of selectedRoots()) {
      const idx = sorted.indexOf(t);
      if (delta === 1 && (idx === 0 || sorted[idx - 1].level < t.level)) continue; // kein Vorgänger auf gleicher Ebene
      if (delta === -1 && t.level <= 1) continue;
      for (const id of [t.id, ...descendants(t.id)]) await saveTask(id, { level: byId.get(id)!.level + delta }, pid);
    }
  };
  const move = async (dir: -1 | 1) => {
    if (!primary) return;
    const t = byId.get(primary)!;
    const block = [t.id, ...descendants(t.id)];
    const ids = sorted.map((x) => x.id);
    const start = ids.indexOf(t.id);
    const rest = ids.filter((id) => !block.includes(id));
    // Geschwister-Block davor/danach suchen
    const parentId = calc.map.get(t.id)!.parentId;
    const siblings = sorted.filter((x) => calc.map.get(x.id)!.parentId === parentId).map((x) => x.id);
    const si = siblings.indexOf(t.id);
    const other = siblings[si + dir];
    if (!other) return;
    let pos: number;
    if (dir === -1) pos = rest.indexOf(other);
    else {
      const ob = [other, ...descendants(other)];
      pos = rest.indexOf(ob[ob.length - 1]) + 1;
    }
    void start;
    rest.splice(pos, 0, ...block);
    await renumber(rest);
  };
  const link = async () => {
    const list = sorted.filter((t) => sel.includes(t.id));
    if (list.length < 2) return alert('Mindestens zwei Vorgänge auswählen (Mehrfachauswahl oder Strg/⇧ + Klick).');
    for (let i = 1; i < list.length; i++) {
      const t = list[i];
      if (t.preds.some((l) => l.taskId === list[i - 1].id)) continue;
      await saveTask(t.id, { preds: [...t.preds, { taskId: list[i - 1].id, type: 'FS', lag: 0, lagUnit: 'd' }] }, pid);
    }
  };
  const unlink = async () => {
    const s = new Set(sel);
    for (const t of sorted.filter((t) => s.has(t.id))) {
      const preds = t.preds.filter((l) => !s.has(l.taskId));
      if (preds.length !== t.preds.length) await saveTask(t.id, { preds }, pid);
    }
  };
  const del = async () => {
    const ids = new Set(selectedRoots().flatMap((t) => [t.id, ...descendants(t.id)]));
    if (!ids.size) return;
    if (!confirm(`${ids.size} Vorgang/Vorgänge löschen?`)) return;
    for (const id of ids) await remove('task', id);
    for (const t of sorted) {
      if (ids.has(t.id)) continue;
      const preds = t.preds.filter((l) => !ids.has(l.taskId));
      if (preds.length !== t.preds.length) await saveTask(t.id, { preds }, pid);
    }
    for (const i of d.items.filter((i) => i.taskId && ids.has(i.taskId))) await save('item', i.id, { taskId: null });
    setSel([]);
  };
  const saveBaseline = async () => {
    if (!confirm(schedule.baselineAt ? `Basisplan vom ${fmtDate(schedule.baselineAt)} durch den aktuellen Stand ersetzen?` : 'Aktuellen Stand als Basisplan (Soll-Termine) speichern?')) return;
    setBusy('Speichere Basisplan …');
    for (const t of sorted) {
      const c = calc.map.get(t.id)!;
      await saveTask(t.id, { baseline: { start: c.start, finish: c.finish, duration: c.duration } }, pid);
    }
    await save<Schedule>('schedule', schedule.id, { baselineAt: new Date().toISOString() });
    setBusy('');
  };
  const clearBaseline = async () => {
    if (!confirm('Basisplan löschen?')) return;
    for (const t of sorted) if (t.baseline) await saveTask(t.id, { baseline: null }, pid);
    await save<Schedule>('schedule', schedule.id, { baselineAt: null });
  };
  const exportXml = () => {
    const xml = exportMspXml({ title: schedule.name, schedule, tasks: sorted, calc, companyName: (id) => companyMap.get(id)?.name || '' });
    downloadBlob(new Blob([xml], { type: 'application/xml' }), safeName(`${project.number ? project.number + ' - ' : ''}${schedule.name}.xml`));
  };
  const copySchedule = async () => {
    const name = prompt('Bezeichnung der Kopie (z.B. neuer Index)', schedule.name + ' – Kopie');
    if (!name) return;
    setBusy('Kopiere …');
    const nid = await save<Schedule>('schedule', null, { name, start: schedule.start, calendar: schedule.calendar, statusDate: schedule.statusDate, baselineAt: schedule.baselineAt }, pid);
    const map = new Map<string, string>();
    for (const t of sorted) map.set(t.id, crypto.randomUUID());
    for (const t of sorted) {
      const { id, rev, createdAt, updatedAt, updatedBy, createdBy, ...rest } = t as any;
      await saveTask(map.get(t.id)!, { ...rest, scheduleId: nid, preds: t.preds.filter((l) => map.has(l.taskId)).map((l) => ({ ...l, taskId: map.get(l.taskId)! })) }, pid);
    }
    setBusy('');
    onChoose(nid);
  };
  const deleteSchedule = async () => {
    if (!confirm(`Terminplan „${schedule.name}“ mit ${sorted.length} Vorgängen löschen?`)) return;
    if (!confirm('Wirklich löschen? Dies kann nicht rückgängig gemacht werden.')) return;
    setBusy('Lösche …');
    await remove('schedule', schedule.id);
    for (const t of sorted) await remove('task', t.id);
    setBusy('');
    const other = d.schedules.find((s) => s.id !== schedule.id);
    if (other) onChoose(other.id);
  };

  // Zelle übernehmen
  const commitCell = async (t: Task, col: string, v: string) => {
    if (isGrp(t.id)) return;
    const c = calc.map.get(t.id)!;
    if (col === 'name') {
      if (v.trim() && v !== t.name) await saveTask(t.id, { name: v.trim() }, pid);
    } else if (col === 'dur') {
      if (c.summary) return;
      const p = parseDuration(v);
      if (!p) return alert('Dauer nicht verständlich. Beispiele: 5, 5 T, 3 W, 28 fT (fortlaufende Tage), 0 = Meilenstein');
      await saveTask(t.id, { duration: p.duration, durationUnit: p.unit, milestone: p.duration === 0 }, pid);
    } else if (col === 'start' || col === 'finish') {
      const iso = v.trim() ? parseDeDate(v) : null;
      if (v.trim() && !iso) return alert('Datum bitte als tt.mm.jjjj eingeben.');
      if (col === 'start') {
        if (t.mode === 'manual') await saveTask(t.id, { manualStart: iso }, pid);
        else await saveTask(t.id, { constraint: iso ? { type: 'SNET', date: iso } : null }, pid);
      } else if (iso) {
        if (c.summary) return;
        if (t.milestone) await saveTask(t.id, { constraint: { type: 'SNET', date: iso } }, pid);
        else if (iso < c.start) alert('Ende liegt vor dem Anfang.');
        else {
          const dur = t.durationUnit === 'ed' ? daysBetween(c.start, iso) + 1 : calc.cal.workdaysIncl(c.start, iso);
          await saveTask(t.id, { duration: Math.max(1, dur) }, pid);
        }
      }
    } else if (col === 'preds') {
      const r = parsePreds(v, idOfRow);
      const own = new Set([t.id, ...descendants(t.id)]);
      const links = r.links.filter((l) => !own.has(l.taskId));
      if (r.errors.length) alert(r.errors.join('\n'));
      // Abstand/Art bereits bestehender Verknüpfungen bleiben, wenn nur die Nummer genannt ist
      await saveTask(t.id, { preds: links }, pid);
    } else if (col === 'pct') {
      const n = Math.max(0, Math.min(100, Math.round(parseFloat(v.replace(',', '.')) || 0)));
      if (n !== t.percent) await saveTask(t.id, { percent: n }, pid);
    } else if (col === 'company') {
      await saveTask(t.id, { companyId: v || null }, pid);
    } else if (col === 'trade') {
      await saveTask(t.id, { trade: v || null }, pid);
    }
  };

  // Tastatur
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (dialog || editing) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const i = primary ? shown.findIndex((t) => t.id === primary) : -1;
      if (e.key === 'ArrowDown' && i < shown.length - 1) {
        setSel([shown[i + 1].id]);
        e.preventDefault();
      } else if (e.key === 'ArrowUp' && i > 0) {
        setSel([shown[i - 1].id]);
        e.preventDefault();
      } else if ((e.key === 'Enter' || e.key === 'F2') && primary && !isGrp(primary)) {
        setEditing({ id: primary, col: 'name' });
        e.preventDefault();
      } else if (e.key === 'Insert' && !viewOn) insert(false);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const click = (id: string, e: React.MouseEvent | React.PointerEvent) => {
    if (multi || e.ctrlKey || e.metaKey) setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
    else if (e.shiftKey && primary) {
      const a = shown.findIndex((t) => t.id === primary),
        b = shown.findIndex((t) => t.id === id);
      const [x, y] = a < b ? [a, b] : [b, a];
      setSel([...shown.slice(x, y + 1).map((t) => t.id).filter((v) => v !== primary && !isGrp(v)), primary]);
    } else setSel([id]);
  };

  // Gemeinsames Scrollen
  const L = useRef<HTMLDivElement>(null);
  const R = useRef<HTMLDivElement>(null);
  const syncing = useRef(false);
  const onScroll = (from: 'l' | 'r') => {
    if (syncing.current) return;
    syncing.current = true;
    const a = from === 'l' ? L.current : R.current;
    const b = from === 'l' ? R.current : L.current;
    if (a && b && b.scrollTop !== a.scrollTop) b.scrollTop = a.scrollTop;
    requestAnimationFrame(() => (syncing.current = false));
  };

  const baselineOn = opt.baseline && sorted.some((t) => t.baseline);
  const tl = useMemo(() => timeline(calc, sorted, zoom, ppd), [calc, zoom, ppd]);
  // Zoom um einen Punkt (Mausposition bzw. Bildmitte), das Datum dort bleibt stehen
  const keepDate = useRef<{ date: string; ax: number } | null>(null);
  const zoomBy = (f: number, ax?: number) => {
    const el = R.current;
    if (!el) return;
    const a = ax ?? el.clientWidth / 2;
    keepDate.current = { date: addDays(tl.from, Math.round((el.scrollLeft + a) / tl.ppd)), ax: a };
    setPpd((p) => Math.max(0.35, Math.min(60, p * f)));
  };
  useEffect(() => {
    const k = keepDate.current;
    if (k && R.current) R.current.scrollLeft = Math.max(0, tl.x(k.date) - k.ax);
    keepDate.current = null;
  }, [tl]);
  const fit = () => {
    const el = R.current;
    if (!el) return;
    const days = daysBetween(calc.start, calc.finish) + 24;
    setPpd(Math.max(0.35, Math.min(60, (el.clientWidth - 30) / days)));
    keepDate.current = { date: addDays(calc.start, -7), ax: 0 };
  };
  // Strg/⌘ + Mausrad bzw. Trackpad-Pinch (Browser melden ihn als Strg+Rad) und Pinch am iPad
  const tlRef = useRef(tl);
  tlRef.current = tl;
  const zoomRef = useRef(zoomBy);
  zoomRef.current = zoomBy;
  useEffect(() => {
    const el = R.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomRef.current(Math.exp(-e.deltaY * 0.01), e.clientX - el.getBoundingClientRect().left);
    };
    let last = 1;
    const gs = (e: any) => {
      e.preventDefault();
      last = 1;
    };
    const gc = (e: any) => {
      e.preventDefault();
      const f = e.scale / last;
      last = e.scale;
      if (Math.abs(f - 1) > 0.01) zoomRef.current(f, (e.clientX ?? el.clientWidth / 2) - el.getBoundingClientRect().left);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', gs as any);
    el.addEventListener('gesturechange', gc as any);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('gesturestart', gs as any);
      el.removeEventListener('gesturechange', gc as any);
    };
  }, []);
  const setFont = (delta: number) => {
    const fs = Math.max(10, Math.min(22, disp.fontSize + delta));
    if (fs !== disp.fontSize) save<Schedule>('schedule', schedule.id, { display: { ...disp, fontSize: fs } });
  };
  const scrollToDate = (iso: string) => {
    if (R.current) R.current.scrollLeft = Math.max(0, tl.x(iso) - 80);
  };
  const firstScroll = useRef(false);
  useEffect(() => {
    if (firstScroll.current || !R.current) return;
    firstScroll.current = true;
    const t = todayIso();
    scrollToDate(t > calc.start && t < calc.finish ? addDays(t, -14) : calc.start);
  }, [tl]);


  // Spaltentrenner ziehen
  const dragSplit = (e: React.PointerEvent) => {
    const x0 = e.clientX,
      w0 = leftW;
    const mv = (ev: PointerEvent) => setLeftW(Math.max(120, Math.min(window.innerWidth - 160, w0 + ev.clientX - x0)));
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };

  // beim Bearbeiten einer Zelle scrollt der Browser die Tabelle seitlich – danach zurück
  const editScroll = useRef<number | null>(null);
  useEffect(() => {
    if (editing && editScroll.current === null) editScroll.current = L.current?.scrollLeft ?? 0;
    if (!editing && editScroll.current !== null) {
      const x = editScroll.current;
      editScroll.current = null;
      requestAnimationFrame(() => L.current && (L.current.scrollLeft = x));
    }
  }, [editing]);
  const prim = primary ? byId.get(primary) : undefined;
  const toggleDone = async (t: Task) => {
    const c = calc.map.get(t.id);
    if (!c) return;
    if (c.summary) {
      // Sammelvorgang: alle Untervorgänge abhaken bzw. wieder öffnen
      const done = c.percent >= 100;
      for (const id of descendants(t.id)) {
        const x = byId.get(id)!;
        if (!calc.map.get(id)?.summary && (done ? x.percent >= 100 : x.percent < 100)) await saveTask(id, { percent: done ? 0 : 100 }, pid);
      }
    } else await saveTask(t.id, { percent: t.percent >= 100 ? 0 : 100 }, pid);
  };
  const crit = calc.list.filter((c) => c.critical && !c.summary).length;
  const warnCount = calc.list.filter((c) => c.warning).length;

  return (
    <div className="ws-wrap">
      <div className="ws-top">
        <span className="ws-title">
          <i className="fa-solid fa-chart-gantt" /> Terminplan
        </span>
        <select className="proj-select" style={{ width: 260 }} value={schedule.id} onChange={(e) => (e.target.value === '__new' ? newSchedule(pid, onChoose) : onChoose(e.target.value))}>
          {d.schedules.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          <option value="__new">+ Neuer Terminplan …</option>
        </select>
        <button className="btn small" title="Terminplan: Bezeichnung, Anfang, Kopieren, Löschen" onClick={() => setDialog('schedule')}>
          <i className="fa-solid fa-ellipsis" />
        </button>
        <span className="small muted">
          {fmtDate(calc.start)} – {fmtDate(calc.finish)} · {calc.cal.workdaysIncl(calc.start, calc.finish)} AT
          {schedule.baselineAt && <> · Basisplan {fmtDate(schedule.baselineAt)}</>}
        </span>
        <div className="grow" />
        {busy && <span className="badge orange">{busy}</span>}
        <button className="btn" onClick={() => setDialog('display')} title="Darstellung: Schriftgröße, Farben, Farbe je Firma, Beschriftung">
          <i className="fa-solid fa-brush" /> Darstellung
        </button>
        <button className="btn" onClick={() => setDialog('calendar')} title="Arbeitskalender: Feiertage, Weihnachtspause, Betriebsurlaub">
          <i className="fa-regular fa-calendar-days" /> Kalender
        </button>
        <button className="btn" onClick={onImport}>
          <i className="fa-solid fa-file-import" /> Import
        </button>
        <button className="btn" onClick={exportXml} title="Für MS Project (Datei → Öffnen → XML)">
          <i className="fa-solid fa-file-export" /> Export
        </button>
        <button className="btn primary" onClick={() => setDialog('pdf')}>
          <i className="fa-regular fa-file-pdf" /> PDF
        </button>
      </div>
      <div className="g-tb">
        <button className="btn small" disabled={viewOn} onClick={() => insert(false)} title="Neuer Vorgang unter der Auswahl (Einfg)">
          <i className="fa-solid fa-plus" /> Vorgang
        </button>
        <button className="btn small" disabled={viewOn} onClick={() => insert(true)} title="Neuer Meilenstein">
          <i className="fa-solid fa-diamond" /> Meilenstein
        </button>
        <span className="g-sep" />
        <button className="btn small" disabled={!sel.length || viewOn} onClick={() => indent(-1)} title="Ausrücken (höhere Ebene)">
          <i className="fa-solid fa-outdent" />
        </button>
        <button className="btn small" disabled={!sel.length || viewOn} onClick={() => indent(1)} title="Einrücken (wird Untervorgang → Sammelvorgang darüber)">
          <i className="fa-solid fa-indent" />
        </button>
        <button className="btn small" disabled={!prim || viewOn} onClick={() => move(-1)} title="Nach oben">
          <i className="fa-solid fa-arrow-up" />
        </button>
        <button className="btn small" disabled={!prim || viewOn} onClick={() => move(1)} title="Nach unten">
          <i className="fa-solid fa-arrow-down" />
        </button>
        <span className="g-sep" />
        <button className="btn small" disabled={sel.length < 2} onClick={link} title="Ausgewählte Vorgänge Ende–Anfang verknüpfen">
          <i className="fa-solid fa-link" />
        </button>
        <button className="btn small" disabled={sel.length < 2} onClick={unlink} title="Verknüpfungen zwischen den ausgewählten Vorgängen lösen">
          <i className="fa-solid fa-link-slash" />
        </button>
        <button className="btn small" disabled={!prim} onClick={() => setDialog('task')} title="Vorgang bearbeiten (Doppelklick)">
          <i className="fa-solid fa-pen" />
        </button>
        <button className="btn small" disabled={!sel.length} onClick={() => setDialog('format')} title="Format der ausgewählten Vorgänge: Farbe, Text, Größe">
          <i className="fa-solid fa-palette" /> Format
        </button>
        <button className="btn small danger" disabled={!sel.length || sel.some(isGrp)} onClick={del} title="Löschen">
          <i className="fa-regular fa-trash-can" />
        </button>
        <button className="btn small" disabled={!sel.filter((x) => !isGrp(x)).length} onClick={() => setDialog('copyTo')} title="Ausgewählte Vorgänge (mit Untervorgängen) in einen anderen Terminplan oder ein anderes Projekt kopieren">
          <i className="fa-regular fa-copy" /> Kopieren nach …
        </button>
        <label className={'btn small' + (multi ? ' on' : '')} title="Mehrfachauswahl (für iPad; am PC Strg/⇧ + Klick)">
          <input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} style={{ display: 'none' }} />
          <i className="fa-regular fa-square-check" /> Mehrfach
        </label>
        <span className="g-sep" />
        <select
          className="g-zoom"
          value={zoom}
          onChange={(e) => {
            keepDate.current = R.current ? { date: addDays(tl.from, Math.round((R.current.scrollLeft + R.current.clientWidth / 2) / tl.ppd)), ax: R.current.clientWidth / 2 } : null;
            setZoom(e.target.value as Zoom);
          }}
        >
          <option value="tag">Tage</option>
          <option value="woche">Wochen</option>
          <option value="monat">Monate</option>
          <option value="quartal">Quartale</option>
        </select>
        <span className="g-zoombtns">
          <button className="btn small" onClick={() => zoomBy(1 / 1.35)} title="Verkleinern (Strg + Mausrad, am iPad mit zwei Fingern)">
            <i className="fa-solid fa-magnifying-glass-minus" />
          </button>
          <button className="btn small" onClick={() => zoomBy(1.35)} title="Vergrößern (Strg + Mausrad, am iPad mit zwei Fingern)">
            <i className="fa-solid fa-magnifying-glass-plus" />
          </button>
          <button className="btn small" onClick={fit} title="Ganzen Terminplan auf Bildschirmbreite einpassen">
            <i className="fa-solid fa-arrows-left-right-to-line" /> Einpassen
          </button>
        </span>
        <span className="g-zoombtns">
          <button className="btn small" onClick={() => setFont(-1)} title="Schrift kleiner">
            A−
          </button>
          <button className="btn small" onClick={() => setFont(1)} title="Schrift größer (Zeilen werden mit höher)">
            A+
          </button>
        </span>
        <button className="btn small" onClick={() => scrollToDate(addDays(todayIso(), -7))}>
          Heute
        </button>
        <button className="btn small" onClick={() => prim && scrollToDate(addDays(calc.map.get(prim.id)!.start, -7))} disabled={!prim} title="Zum ausgewählten Vorgang">
          <i className="fa-solid fa-crosshairs" />
        </button>
        <span className="g-sep" />
        <label className="toggle small">
          <input type="checkbox" checked={opt.critical} onChange={(e) => setOpt({ ...opt, critical: e.target.checked })} /> Kritischer Weg{crit ? ` (${crit})` : ''}
        </label>
        <label className="toggle small">
          <input type="checkbox" checked={opt.links} onChange={(e) => setOpt({ ...opt, links: e.target.checked })} /> Verknüpfungen
        </label>
        <label className="toggle small">
          <input type="checkbox" checked={opt.baseline} onChange={(e) => setOpt({ ...opt, baseline: e.target.checked })} /> Basisplan
        </label>
        <button className="btn small" onClick={saveBaseline} title="Aktuellen Stand als Soll-Termine speichern">
          <i className="fa-regular fa-floppy-disk" /> Basisplan speichern
        </button>
        {schedule.baselineAt && (
          <button className="btn small" onClick={clearBaseline} title="Basisplan löschen">
            <i className="fa-solid fa-xmark" />
          </button>
        )}
        <span className="g-sep" />
        <button className={'btn small' + (filterOn ? ' on' : '')} onClick={() => setDialog('filter')} title="Ansicht filtern: Gewerk, Status, Zeitraum">
          <i className="fa-solid fa-filter" /> Filter{filterOn ? ' ✓' : ''}
        </button>
        <label className="toggle small" title="Vorgänge nach Gewerk gruppieren (nur Ansicht)">
          <input type="checkbox" checked={vf.group} onChange={(e) => setVf({ ...vf, group: e.target.checked })} /> nach Gewerk
        </label>
        {viewOn && (
          <button className="btn small" onClick={() => setVf(NO_FILTER)} title="Filter und Gruppierung aufheben – danach ist die Gliederung wieder bearbeitbar">
            <i className="fa-solid fa-xmark" /> Ansicht zurücksetzen
          </button>
        )}
        {overCount > 0 && (
          <button className={'badge red' + (vf.status === 'ueberfaellig' ? ' on' : '')} style={{ cursor: 'pointer', border: 'none' }} onClick={() => setVf({ ...vf, status: vf.status === 'ueberfaellig' ? '' : 'ueberfaellig' })} title="Nicht erledigte Vorgänge, deren Ende vor heute liegt – klicken zum Filtern">
            ⏰ {overCount} überfällig
          </button>
        )}
        {warnCount > 0 && (
          <span className="badge orange" title={calc.warnings.join('\n') || 'Vorgänge mit ⚠ prüfen'}>
            ⚠ {warnCount} Hinweis{warnCount > 1 ? 'e' : ''}
          </span>
        )}
      </div>
      <div className="gantt" style={{ fontSize: disp.fontSize, ['--gr' as any]: ROW + 'px' }}>
        <div className="g-left" ref={L} onScroll={() => onScroll('l')} style={{ width: leftW }}>
          <GridTable
            visible={shown}
            calc={viewCalc}
            tradeOf={tradeOf}
            trades={tradeList}
            isOver={isOver}
            onToggleDone={toggleDone}
            viewOn={viewOn}
            sel={sel}
            editing={editing}
            setEditing={setEditing}
            onClick={click}
            onOpen={(id) => {
              setSel([id]);
              setDialog('task');
            }}
            onCommit={commitCell}
            collapsed={collapsed}
            toggle={(id) => setCollapsed(collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id])}
            rowOf={rowOf}
            companyMap={companyMap}
            projComp={projComp}
            companies={companies}
            baseline={baselineOn}
            linkedCount={(id) => linkedItems(id).length}
            disp={disp}
            onAdd={() => insert(false)}
          />
        </div>
        <div className="g-split" onPointerDown={dragSplit} title="Breite ändern" />
        <div className="g-right" ref={R} onScroll={() => onScroll('r')}>
          <GanttChart
            tl={tl}
            zoom={zoom}
            visible={shown}
            rowIndex={rowIndex}
            calc={viewCalc}
            isOver={isOver}
            byId={byId}
            sel={sel}
            opt={{ ...opt, baseline: baselineOn }}
            companyMap={companyMap}
            disp={disp}
            onClick={click}
            onOpen={(id) => {
              setSel([id]);
              setDialog('task');
            }}
            onMove={async (t, days) => {
              const c = calc.map.get(t.id)!;
              const target = addDays(c.start, days);
              const iso = t.milestone ? target : calc.cal.date(calc.cal.ceil(target));
              if (t.mode === 'manual') await saveTask(t.id, { manualStart: iso }, pid);
              else await saveTask(t.id, { constraint: { type: 'SNET', date: iso } }, pid);
            }}
            onResize={async (t, days) => {
              const c = calc.map.get(t.id)!;
              const fin = addDays(c.finish, days);
              if (fin < c.start) return;
              const dur = t.durationUnit === 'ed' ? daysBetween(c.start, fin) + 1 : calc.cal.workdaysIncl(c.start, fin);
              await saveTask(t.id, { duration: Math.max(1, dur) }, pid);
            }}
            onLink={async (fromId, toId) => {
              if (isGrp(fromId) || isGrp(toId)) return;
              const t = byId.get(toId)!;
              if (fromId === toId || t.preds.some((l) => l.taskId === fromId)) return;
              if (descendants(toId).includes(fromId) || descendants(fromId).includes(toId)) return alert('Sammelvorgang und eigener Untervorgang können nicht verknüpft werden.');
              await saveTask(toId, { preds: [...t.preds, { taskId: fromId, type: 'FS', lag: 0, lagUnit: 'd' }] }, pid);
            }}
          />
        </div>
      </div>
      {dialog === 'task' && prim && (
        <TaskDialog
          task={prim}
          calc={calc}
          sorted={sorted}
          companies={companies}
          projComp={projComp}
          trades={tradeList}
          linked={linkedItems(prim.id)}
          descendants={descendants(prim.id)}
          onClose={() => setDialog(null)}
          onSave={(patch) => saveTask(prim.id, patch, pid).then(() => setDialog(null))}
        />
      )}
      {dialog === 'format' && (
        <FormatDialog
          tasks={sorted.filter((t) => sel.includes(t.id))}
          onClose={() => setDialog(null)}
          onApply={async (patch, reset) => {
            for (const t of sorted.filter((x) => sel.includes(x.id))) await saveTask(t.id, { style: reset ? null : { ...(t.style || {}), ...patch } }, pid);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'display' && (
        <DisplayDialog
          schedule={schedule}
          disp={disp}
          companies={[...new Set(sorted.map((t) => t.companyId).filter(Boolean) as string[])].map((id) => companyMap.get(id)).filter(Boolean) as Company[]}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'calendar' && <CalendarDialog schedule={schedule} calc={calc} onClose={() => setDialog(null)} />}
      {dialog === 'filter' && <ViewFilterDialog vf={vf} trades={[...tradeList, NO_TRADE]} onClose={() => setDialog(null)} onApply={(v) => (setVf(v), setDialog(null))} />}
      {dialog === 'copyTo' && (
        <CopyTasksDialog
          d={d}
          schedule={schedule}
          tasks={sorted.filter((t) => new Set(selectedRoots().flatMap((r) => [r.id, ...descendants(r.id)])).has(t.id))}
          onClose={() => setDialog(null)}
          onDone={(sid, samePid) => {
            setDialog(null);
            if (samePid) onChoose(sid);
          }}
        />
      )}
      {dialog === 'schedule' && <ScheduleDialog schedule={schedule} onClose={() => setDialog(null)} onCopy={copySchedule} onDelete={deleteSchedule} />}
      {dialog === 'pdf' && (
        <PdfDialog
          project={project}
          schedule={schedule}
          sorted={sorted}
          calc={calc}
          collapsed={collapsed}
          opt={{ ...opt, baseline: baselineOn }}
          settingsLogo={settings.logoFileId}
          companyName={(id) => companyMap.get(id)?.name || ''}
          tradeOf={tradeOf}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

async function newSchedule(pid: string, onChoose: (id: string) => void) {
  const name = prompt('Bezeichnung des neuen Terminplans', 'Detailterminplan');
  if (!name) return;
  onChoose(await save<Schedule>('schedule', null, { name, start: todayIso(), calendar: { ...DEFAULT_CALENDAR } }, pid));
}

// ------------------------------------------------------------------ Darstellung
function textStyle(st: TaskStyle | null | undefined, base: number): React.CSSProperties {
  if (!st) return {};
  return {
    color: st.text || undefined,
    fontWeight: st.bold ? 700 : undefined,
    fontStyle: st.italic ? 'italic' : undefined,
    fontSize: st.size && st.size !== 1 ? Math.round(base * st.size) : undefined,
  };
}

const SIZES: [number, string][] = [
  [0.85, 'klein'],
  [1, 'normal'],
  [1.15, 'groß'],
  [1.3, 'sehr groß'],
];

function ColorPick({ value, onChange, colors, none = 'Standard' }: { value?: string | null; onChange: (c: string | null) => void; colors: string[]; none?: string }) {
  return (
    <div className="cpick">
      <button type="button" className={'cp none' + (!value ? ' on' : '')} onClick={() => onChange(null)} title={none}>
        {none}
      </button>
      {colors.map((c) => (
        <button type="button" key={c} className={'cp' + (value === c ? ' on' : '')} style={{ background: c }} onClick={() => onChange(c)} title={c} />
      ))}
      <label className="cp custom" title="Eigene Farbe">
        <input type="color" value={value || '#4a86c5'} onChange={(e) => onChange(e.target.value)} />
        <i className="fa-solid fa-eye-dropper" />
      </label>
    </div>
  );
}

/** Format der ausgewählten Vorgänge */
function FormatDialog({ tasks, onClose, onApply }: { tasks: Task[]; onClose: () => void; onApply: (patch: TaskStyle, reset?: boolean) => void }) {
  const first = tasks[0]?.style || {};
  const [st, setSt] = useState<TaskStyle>({ bar: first.bar ?? null, text: first.text ?? null, row: first.row ?? null, bold: !!first.bold, italic: !!first.italic, size: first.size || 1 });
  const set = (x: Partial<TaskStyle>) => setSt({ ...st, ...x });
  return (
    <Modal
      title={tasks.length === 1 ? `Format: ${tasks[0].name}` : `Format für ${tasks.length} Vorgänge`}
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={() => onApply({}, true)} title="Eigene Formatierung entfernen">
            Zurücksetzen
          </button>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" onClick={() => onApply(st)}>
            Übernehmen
          </button>
        </>
      }
    >
      <div className="f-label">Balkenfarbe</div>
      <ColorPick value={st.bar} onChange={(c) => set({ bar: c })} colors={PALETTE} />
      <div className="f-label">Textfarbe</div>
      <ColorPick value={st.text} onChange={(c) => set({ text: c })} colors={PALETTE} />
      <div className="f-label">Zeile hervorheben</div>
      <ColorPick value={st.row} onChange={(c) => set({ row: c })} colors={ROW_PALETTE} none="keine" />
      <div className="row" style={{ alignItems: 'center', marginTop: 10 }}>
        <label className="f" style={{ maxWidth: 200 }}>
          Textgröße
          <select value={st.size || 1} onChange={(e) => set({ size: +e.target.value })}>
            {SIZES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="check" style={{ flex: 'none' }}>
          <input type="checkbox" checked={!!st.bold} onChange={(e) => set({ bold: e.target.checked })} /> <b>fett</b>
        </label>
        <label className="check" style={{ flex: 'none' }}>
          <input type="checkbox" checked={!!st.italic} onChange={(e) => set({ italic: e.target.checked })} /> <i>kursiv</i>
        </label>
      </div>
      <div className="fmt-prev" style={{ background: st.row || '#fff' }}>
        <span style={textStyle(st, 13)}>{tasks[0]?.name || 'Vorgang'}</span>
        <span className="fmt-bar" style={{ background: st.bar || '#4a86c5' }} />
      </div>
      <p className="small muted">Gilt am Bildschirm und im PDF. Eine eigene Balkenfarbe hat Vorrang vor Firmenfarbe und kritischem Weg; kritische Vorgänge bekommen dann einen roten Rahmen.</p>
    </Modal>
  );
}

/** Darstellung des ganzen Terminplans */
function DisplayDialog({ schedule, disp, companies, onClose }: { schedule: Schedule; disp: ScheduleDisplay; companies: Company[]; onClose: () => void }) {
  const [d, setD] = useState<ScheduleDisplay>(disp);
  const col = (k: keyof ScheduleDisplay['colors'], label: string) => (
    <>
      <div className="f-label">{label}</div>
      <ColorPick value={d.colors[k]} onChange={(c) => setD({ ...d, colors: { ...d.colors, [k]: c || normalizeDisplay(null).colors[k] } })} colors={PALETTE} />
    </>
  );
  return (
    <Modal
      title="Darstellung des Terminplans"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={() => setD(normalizeDisplay(null))}>
            Standard wiederherstellen
          </button>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" onClick={() => save<Schedule>('schedule', schedule.id, { display: d }).then(onClose)}>
            Speichern
          </button>
        </>
      }
    >
      <div className="grid3">
        <label className="f">
          Schriftgröße Bildschirm
          <select value={d.fontSize} onChange={(e) => setD({ ...d, fontSize: +e.target.value })}>
            {[11, 12, 13, 14, 15, 16, 18, 20].map((v) => (
              <option key={v} value={v}>
                {v} px{v === 13 ? ' (Standard)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="f">
          Schriftgröße PDF
          <select value={d.pdfFont} onChange={(e) => setD({ ...d, pdfFont: +e.target.value })}>
            {[0.8, 0.9, 1, 1.15, 1.3, 1.5].map((v) => (
              <option key={v} value={v}>
                {Math.round(v * 100)} %{v === 1 ? ' (Standard)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="f">
          Beschriftung neben den Balken
          <select value={d.label} onChange={(e) => setD({ ...d, label: e.target.value as ScheduleDisplay['label'] })}>
            <option value="firma">Firma</option>
            <option value="name">Vorgangsname</option>
            <option value="beides">Vorgangsname · Firma</option>
            <option value="keine">keine</option>
          </select>
        </label>
      </div>
      {col('task', 'Vorgänge')}
      {col('critical', 'Kritischer Weg')}
      {col('summary', 'Sammelvorgänge')}
      {col('milestone', 'Meilensteine')}
      <label className="check" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={d.byCompany} onChange={(e) => setD({ ...d, byCompany: e.target.checked })} /> <b>Balken in der Farbe der Firma</b> (z.B. je Gewerk eine Farbe)
      </label>
      {d.byCompany && (
        <div className="comp-colors">
          {!companies.length && <p className="small muted">Noch keinem Vorgang ist eine Firma zugeordnet.</p>}
          {companies.map((c, i) => (
            <div key={c.id} className="row" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
              <span style={{ flex: '0 0 220px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
              <ColorPick
                value={d.companyColors[c.id] || null}
                onChange={(v) => {
                  const cc = { ...d.companyColors };
                  if (v) cc[c.id] = v;
                  else delete cc[c.id];
                  setD({ ...d, companyColors: cc });
                }}
                colors={PALETTE.slice(0, 13)}
                none={i === 0 ? 'Standard' : 'Std.'}
              />
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Tabelle
function CellInput({ initial, onDone, type = 'text' }: { initial: string; onDone: (v: string | null) => void; type?: string }) {
  const [v, setV] = useState(initial);
  const done = useRef(false);
  const fin = (x: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(x);
  };
  return (
    <input
      className="g-input"
      autoFocus
      type={type}
      value={v}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => fin(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          fin(v);
        }
        if (e.key === 'Escape') fin(null);
      }}
    />
  );
}

function GridTable(p: {
  visible: Task[];
  calc: ScheduleCalc;
  sel: string[];
  editing: { id: string; col: string } | null;
  setEditing: (e: { id: string; col: string } | null) => void;
  onClick: (id: string, e: React.MouseEvent) => void;
  onOpen: (id: string) => void;
  onCommit: (t: Task, col: string, v: string) => Promise<void>;
  collapsed: string[];
  toggle: (id: string) => void;
  rowOf: (id: string) => number | undefined;
  companyMap: Map<string, Company>;
  projComp: Company[];
  companies: Company[];
  baseline: boolean;
  linkedCount: (id: string) => number;
  onAdd: () => void;
  disp: ScheduleDisplay;
  tradeOf: (t: Task) => string;
  trades: string[];
  isOver: (id: string) => boolean;
  onToggleDone: (t: Task) => void;
  viewOn: boolean;
}) {
  const { calc, sel, editing } = p;
  const cols = ['nr', 'ind', 'done', 'name', 'dur', 'start', 'finish', 'preds', 'company', 'trade', 'pct', ...(p.baseline ? ['var'] : [])];
  const head: Record<string, string> = { nr: 'Nr.', ind: '', done: '✓', name: 'Vorgangsname', dur: 'Dauer', start: 'Anfang', finish: 'Ende', preds: 'Vorgänger', company: 'Firma', trade: 'Gewerk', pct: '%', var: 'Abw.' };
  const cell = (t: Task, c: TaskCalc, col: string): ReactNode => {
    const ed = editing?.id === t.id && editing.col === col;
    const done = (v: string | null) => {
      p.setEditing(null);
      if (v !== null) p.onCommit(t, col, v);
    };
    if (ed && col === 'trade')
      return (
        <select className="g-input" autoFocus defaultValue={t.trade || ''} onChange={(e) => done(e.target.value)} onBlur={() => p.setEditing(null)}>
          <option value="">{t.companyId && p.tradeOf({ ...t, trade: null }) ? `wie Firma (${p.tradeOf({ ...t, trade: null })})` : '–'}</option>
          {p.trades.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      );
    if (ed && col === 'company')
      return (
        <select
          className="g-input"
          autoFocus
          defaultValue={t.companyId || ''}
          onChange={(e) => done(e.target.value)}
          onBlur={() => p.setEditing(null)}
        >
          <option value="">–</option>
          {!!p.projComp.length && (
            <optgroup label="Projektbeteiligte">
              {p.projComp.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Alle Firmen">
            {p.companies.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </optgroup>
        </select>
      );
    if (ed) {
      const init =
        col === 'name'
          ? t.name
          : col === 'dur'
            ? fmtDuration(t.milestone ? 0 : t.duration, t.durationUnit)
            : col === 'start'
              ? fmtDate(c.start)
              : col === 'finish'
                ? fmtDate(c.finish)
                : col === 'preds'
                  ? fmtPreds(t.preds, p.rowOf)
                  : col === 'pct'
                    ? String(t.percent || 0)
                    : '';
      return <CellInput initial={init} onDone={done} />;
    }
    if (isGrp(t.id) && col !== 'name' && col !== 'start' && col !== 'finish' && col !== 'dur' && col !== 'pct') return null;
    switch (col) {
      case 'nr':
        return c.row;
      case 'done': {
        const dn = c.percent >= 100;
        return (
          <button
            className={'g-done' + (dn ? ' on' : '')}
            title={dn ? 'Erledigt – klicken, um wieder zu öffnen' : 'Als erledigt abhaken (100 %)'}
            onClick={(e) => {
              e.stopPropagation();
              p.onToggleDone(t);
            }}
          >
            {dn ? <i className="fa-solid fa-check" /> : null}
          </button>
        );
      }
      case 'trade': {
        const own = t.trade;
        const tr = p.tradeOf(t);
        return tr ? <span className={own ? '' : 'muted'} title={own ? '' : 'Gewerk der Firma'}>{tr}</span> : '';
      }
      case 'ind': {
        const ic: ReactNode[] = [];
        if (p.isOver(t.id)) ic.push(<i key="o" className="fa-solid fa-clock" style={{ color: '#b00045' }} title={`Überfällig: Ende ${fmtDate(c.finish)} liegt vor heute, Vorgang ist nicht erledigt`} />);
        if (c.warning) ic.push(<i key="w" className="fa-solid fa-triangle-exclamation" style={{ color: '#d97706' }} title={c.warning} />);
        else if (t.mode === 'manual') ic.push(<i key="m" className="fa-solid fa-thumbtack" title={'Manuell geplant (Anfang fest ' + fmtDate(t.manualStart) + ')'} />);
        else if (t.constraint && t.constraint.type !== 'ASAP')
          ic.push(<i key="c" className="fa-regular fa-calendar-check" title={`${CONSTRAINT_LABEL[t.constraint.type]} ${fmtDate(t.constraint.date)}`} />);
        if (t.notes) ic.push(<i key="n" className="fa-regular fa-note-sticky" title={t.notes} />);
        const lc = p.linkedCount(t.id);
        if (lc) ic.push(<i key="l" className="fa-solid fa-clipboard-list" title={`${lc} Protokollpunkt(e) verweisen auf diesen Vorgang`} />);
        return ic.slice(0, 2);
      }
      case 'name':
        return (
          <span className="g-name" style={{ paddingLeft: (t.level - 1) * 16 }}>
            {c.summary ? (
              <button
                className="g-caret"
                onClick={(e) => {
                  e.stopPropagation();
                  p.toggle(t.id);
                }}
              >
                <i className={'fa-solid ' + (p.collapsed.includes(t.id) ? 'fa-caret-right' : 'fa-caret-down')} />
              </button>
            ) : (
              <span className="g-caret" />
            )}
            {t.milestone && <i className="fa-solid fa-diamond g-ms" />}
            <span className="g-txt" style={textStyle(t.style, p.disp.fontSize)}>
              {t.name}
            </span>
          </span>
        );
      case 'dur':
        return c.summary ? fmtDuration(c.duration) : fmtDuration(c.duration, c.unit);
      case 'start':
        return fmtDate(c.start);
      case 'finish':
        return fmtDate(c.finish);
      case 'preds':
        return fmtPreds(t.preds, p.rowOf);
      case 'company':
        return t.companyId ? p.companyMap.get(t.companyId)?.name || '' : '';
      case 'pct':
        return `${c.percent}%`;
      case 'var':
        return c.variance === null ? '' : c.variance === 0 ? '0' : <span style={{ color: c.variance > 0 ? '#b00045' : '#15803d' }}>{(c.variance > 0 ? '+' : '') + c.variance}</span>;
    }
    return null;
  };
  const editable = (t: Task, c: TaskCalc, col: string) => {
    if (isGrp(t.id) || ['nr', 'ind', 'var', 'done'].includes(col)) return false;
    if (col === 'trade' && c.summary) return false;
    if (c.summary && ['dur', 'start', 'finish', 'preds'].includes(col)) return col === 'preds';
    return true;
  };
  return (
    <div className="g-table">
      <div className="g-head g-row">
        {cols.map((c) => (
          <div key={c} className={'g-c g-' + c}>
            {head[c]}
          </div>
        ))}
      </div>
      {p.visible.map((t) => {
        const c = calc.map.get(t.id)!;
        return (
          <div
            key={t.id}
            className={'g-row' + (sel.includes(t.id) ? ' sel' : '') + (c.summary ? ' sum' : '') + (c.inactive ? ' inactive' : '') + (isGrp(t.id) ? ' g-grp' : '') + (c.percent >= 100 && !c.summary ? ' done' : '')}
            style={t.style?.row && !sel.includes(t.id) ? { background: t.style.row } : undefined}
            onClick={(e) => p.onClick(t.id, e)}
            onDoubleClick={() => p.onOpen(t.id)}
          >
            {cols.map((col) => (
              <div
                key={col}
                className={'g-c g-' + col}
                onClick={(e) => {
                  if (sel.length === 1 && sel[0] === t.id && editable(t, c, col) && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                    e.stopPropagation();
                    p.setEditing({ id: t.id, col });
                  }
                }}
              >
                {cell(t, c, col)}
              </div>
            ))}
          </div>
        );
      })}
      <div className={'g-row g-addrow' + (p.viewOn ? ' hidden' : '')} onClick={p.onAdd}>
        <div className="g-c g-nr" />
        <div className="g-c g-ind" />
        <div className="g-c g-name muted">
          <i className="fa-solid fa-plus" /> &nbsp;Neuer Vorgang …
        </div>
      </div>
      <div style={{ height: 60 }} />
    </div>
  );
}

// ------------------------------------------------------------------ Zeitachse
type TL = { from: string; to: string; ppd: number; width: number; x: (iso: string) => number; top: { x: number; w: number; label: string }[]; bottom: { x: number; w: number; label: string }[] };

function timeline(calc: ScheduleCalc, sorted: Task[], zoom: Zoom, ppd: number = PPD[zoom]): TL {
  const bl = sorted.flatMap((t) => (t.baseline ? [t.baseline.start, t.baseline.finish] : []));
  const lo = [calc.start, ...bl].sort()[0];
  const hi = [calc.finish, ...bl].sort().reverse()[0];
  let from = addDays(lo, -14);
  from = addDays(from, -(weekday(from) - 1));
  if (zoom === 'monat' || zoom === 'quartal') from = from.slice(0, 8) + '01';
  if (zoom === 'quartal') from = `${from.slice(0, 4)}-${String(Math.floor((+from.slice(5, 7) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
  const to = addDays(hi, zoom === 'tag' ? 45 : zoom === 'woche' ? 120 : 400);
  const days = daysBetween(from, to) + 1;
  const x = (iso: string) => daysBetween(from, iso) * ppd;
  const top: TL['top'] = [];
  const bottom: TL['bottom'] = [];
  const push = (arr: TL['top'], a: string, b: string, label: string) => arr.push({ x: x(a), w: (daysBetween(a, b) + 1) * ppd, label });
  // Monate / Jahre
  const monthEnd = (iso: string) => addDays(`${+iso.slice(5, 7) === 12 ? +iso.slice(0, 4) + 1 : iso.slice(0, 4)}-${String((+iso.slice(5, 7) % 12) + 1).padStart(2, '0')}-01`, -1);
  if (zoom === 'tag' || zoom === 'woche') {
    for (let m = from.slice(0, 8) + '01'; m <= to; m = addDays(monthEnd(m), 1)) {
      const a = m < from ? from : m;
      const e = monthEnd(m);
      push(top, a, e > to ? to : e, (zoom === 'tag' ? MONTHS_LONG : MONTHS)[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4));
    }
  } else {
    for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) {
      const a = `${y}-01-01` < from ? from : `${y}-01-01`;
      const e = `${y}-12-31` > to ? to : `${y}-12-31`;
      push(top, a, e, String(y));
    }
  }
  if (zoom === 'tag') for (let dd = from; dd <= to; dd = addDays(dd, 1)) push(bottom, dd, dd, String(+dd.slice(8, 10)));
  if (zoom === 'woche') for (let dd = from; dd <= to; dd = addDays(dd, 7)) push(bottom, dd, addDays(dd, 6), 'KW ' + isoWeek(dd));
  if (zoom === 'monat') for (let m = from; m <= to; m = addDays(monthEnd(m), 1)) push(bottom, m, monthEnd(m), MONTHS[+m.slice(5, 7) - 1].slice(0, 3));
  if (zoom === 'quartal')
    for (let m = from; m <= to; ) {
      const q = Math.floor((+m.slice(5, 7) - 1) / 3);
      const end = addDays(`${q === 3 ? +m.slice(0, 4) + 1 : m.slice(0, 4)}-${String(((q + 1) % 4) * 3 + 1).padStart(2, '0')}-01`, -1);
      push(bottom, m, end, 'Q' + (q + 1));
      m = addDays(end, 1);
    }
  return { from, to, ppd, width: days * ppd, x, top, bottom };
}

// ------------------------------------------------------------------ Balkendiagramm
function GanttChart(p: {
  tl: TL;
  zoom: Zoom;
  visible: Task[];
  rowIndex: Map<string, number>;
  calc: ScheduleCalc;
  byId: Map<string, Task>;
  sel: string[];
  opt: { critical: boolean; links: boolean; baseline: boolean };
  companyMap: Map<string, Company>;
  disp: ScheduleDisplay;
  isOver: (id: string) => boolean;
  onClick: (id: string, e: React.PointerEvent) => void;
  onOpen: (id: string) => void;
  onMove: (t: Task, days: number) => Promise<void>;
  onResize: (t: Task, days: number) => Promise<void>;
  onLink: (from: string, to: string) => Promise<void>;
}) {
  const { tl, calc, visible, rowIndex, opt } = p;
  const H = visible.length * ROW + 60;
  const [drag, setDrag] = useState<{ id: string; mode: 'move' | 'resize' | 'link'; dx: number; x: number; y: number } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const today = todayIso();

  // arbeitsfreie Tage schattieren
  const shade = useMemo(() => {
    if (p.zoom !== 'tag' && p.zoom !== 'woche') return [];
    const out: { x: number; w: number; t: string; hol: boolean }[] = [];
    for (let dd = tl.from; dd <= tl.to; dd = addDays(dd, 1)) {
      if (calc.cal.isWork(dd)) continue;
      const name = calc.cal.freeName(dd);
      const hol = name !== 'Wochenende';
      const last = out[out.length - 1];
      if (last && last.hol === hol && Math.abs(last.x + last.w - tl.x(dd)) < 0.5) {
        last.w += tl.ppd;
        if (hol && !last.t.includes(name)) last.t += ', ' + name;
      } else out.push({ x: tl.x(dd), w: tl.ppd, t: name, hol });
    }
    return out;
  }, [tl, calc]);

  const geo = (id: string) => {
    const c = calc.map.get(id)!;
    const i = rowIndex.get(id)!;
    const x1 = tl.x(c.start);
    const x2 = c.milestone ? x1 + (c.msAtStart ? 0 : tl.ppd) : tl.x(c.finish) + tl.ppd;
    return { c, i, x1: c.milestone ? x2 : x1, x2, y: i * ROW + ROW / 2 };
  };

  const startDrag = (e: React.PointerEvent, t: Task, mode: 'move' | 'resize' | 'link') => {
    e.stopPropagation();
    if (!p.sel.includes(t.id) && mode !== 'link') {
      p.onClick(t.id, e);
      return;
    }
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const rect = body.current!.getBoundingClientRect();
    setDrag({ id: t.id, mode, dx: 0, x: e.clientX - rect.left, y: e.clientY - rect.top });
    let last = { dx: 0, x: 0, y: 0 };
    const mv = (ev: PointerEvent) => {
      const r = body.current!.getBoundingClientRect();
      last = { dx: ev.clientX - x0, x: ev.clientX - r.left, y: ev.clientY - r.top };
      setDrag({ id: t.id, mode, ...last });
    };
    const up = async () => {
      el.removeEventListener('pointermove', mv);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      setDrag(null);
      const days = Math.round(last.dx / tl.ppd);
      if (mode === 'move' && Math.abs(last.dx) > 4 && days) await p.onMove(t, days);
      if (mode === 'resize' && days) await p.onResize(t, days);
      if (mode === 'link') {
        const target = visible[Math.floor(last.y / ROW)];
        if (target && target.id !== t.id && Math.abs(last.dx) > 4) await p.onLink(t.id, target.id);
      }
    };
    el.addEventListener('pointermove', mv);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  // Verknüpfungslinien
  const links: ReactNode[] = [];
  if (opt.links) {
    for (const t of visible) {
      for (const l of t.preds) {
        if (!rowIndex.has(l.taskId)) continue;
        const a = geo(l.taskId),
          b = geo(t.id);
        const red = opt.critical && a.c.critical && b.c.critical && !a.c.summary && !b.c.summary;
        let path = '';
        const up = b.y < a.y ? -1 : 1;
        if (l.type === 'FS') {
          const sx = a.x2 + (a.c.milestone ? 5 : 0);
          if (b.x1 >= sx + 10) path = `M${sx},${a.y} H${sx + 6} V${b.y} H${b.x1 - (b.c.milestone ? 6 : 1)}`;
          else path = `M${sx},${a.y} H${sx + 6} V${a.y + (up * ROW) / 2} H${b.x1 - 10} V${b.y} H${b.x1 - (b.c.milestone ? 6 : 1)}`;
        } else if (l.type === 'SS') {
          const x = Math.min(a.x1, b.x1) - 10;
          path = `M${a.x1 - (a.c.milestone ? 6 : 0)},${a.y} H${x} V${b.y} H${b.x1 - (b.c.milestone ? 6 : 1)}`;
        } else if (l.type === 'FF') {
          const x = Math.max(a.x2, b.x2) + 10;
          path = `M${a.x2 + (a.c.milestone ? 5 : 0)},${a.y} H${x} V${b.y} H${b.x2 + (b.c.milestone ? 6 : 1)}`;
        } else {
          path = `M${a.x1 - (a.c.milestone ? 6 : 0)},${a.y} H${a.x1 - 10} V${a.y + (up * ROW) / 2} H${b.x2 + 10} V${b.y} H${b.x2 + (b.c.milestone ? 6 : 1)}`;
        }
        links.push(<path key={t.id + l.taskId} d={path} className={'g-link' + (red ? ' crit' : '')} markerEnd={`url(#arr${red ? 'R' : ''})`} />);
      }
    }
  }

  const dragging = drag && p.byId.get(drag.id);
  return (
    <div className={'g-chart ' + p.zoom} style={{ width: tl.width }}>
      <div className="g-scale">
        <div className="g-scale-row">
          {tl.top.map((s, i) => (
            <div key={i} className="g-sc" style={{ left: s.x, width: s.w }}>
              {s.w > 30 ? s.label : ''}
            </div>
          ))}
        </div>
        <div className="g-scale-row">
          {tl.bottom.map((s, i) => (
            <div key={i} className={'g-sc' + (p.zoom === 'tag' && !calc.cal.isWork(addDays(tl.from, Math.round(s.x / tl.ppd))) ? ' off' : '')} style={{ left: s.x, width: s.w }}>
              {s.w > 14 ? s.label : ''}
            </div>
          ))}
        </div>
      </div>
      <div className="g-body" ref={body} style={{ height: H }} onPointerDown={(e) => e.target === e.currentTarget && undefined}>
        {shade.map((s, i) => (
          <div key={i} className={'g-off' + (s.hol ? ' hol' : '')} style={{ left: s.x, width: s.w }} title={s.t} />
        ))}
        {p.zoom !== 'tag' &&
          tl.bottom.map((s, i) => <div key={'l' + i} className="g-vline" style={{ left: s.x }} />)}
        {visible.map((t, i) =>
          p.sel.includes(t.id) ? (
            <div key={'s' + t.id} className="g-selrow" style={{ top: i * ROW }} />
          ) : t.style?.row ? (
            <div key={'s' + t.id} className="g-selrow" style={{ top: i * ROW, background: t.style.row, opacity: 0.6 }} />
          ) : null,
        )}
        {today >= tl.from && today <= tl.to && <div className="g-today" style={{ left: tl.x(today) + tl.ppd / 2 }} title={'Heute ' + fmtDate(today)} />}
        <svg className="g-svg" width={tl.width} height={H}>
          <defs>
            <marker id="arr" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0,0 L6,3 L0,6 z" fill="#5b6b80" />
            </marker>
            <marker id="arrR" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0,0 L6,3 L0,6 z" fill="#d1004f" />
            </marker>
          </defs>
          {links}
          {drag?.mode === 'link' && dragging && (
            <line x1={geo(drag.id).x2} y1={geo(drag.id).y} x2={drag.x} y2={drag.y} className="g-link drag" />
          )}
        </svg>
        {visible.map((t) => {
          const g = geo(t.id);
          const c = g.c;
          const t0 = g.i * ROW;
          const dx = drag && drag.id === t.id && drag.mode === 'move' ? drag.dx : 0;
          const dw = drag && drag.id === t.id && drag.mode === 'resize' ? drag.dx : 0;
          const crit = opt.critical && c.critical;
          const selected = p.sel.includes(t.id);
          const comp = t.companyId ? p.companyMap.get(t.companyId)?.name : '';
          const col = barColors(t, c, p.disp, opt.critical);
          const bh = 16;
          const bt = t0 + (ROW - bh) / 2;
          const lt = { top: t0, height: ROW, lineHeight: ROW + 'px', ...textStyle(t.style, p.disp.fontSize * 0.85) };
          const L = p.disp.label;
          const lblText = L === 'keine' ? '' : L === 'name' ? t.name : L === 'beides' ? [t.name, comp].filter(Boolean).join(' · ') : comp || (p.zoom === 'monat' || p.zoom === 'quartal' ? t.name : '');
          const bl = opt.baseline && t.baseline ? { x1: tl.x(t.baseline.start), x2: tl.x(t.baseline.finish) + tl.ppd } : null;
          return (
            <div key={t.id}>
              {bl &&
                (t.milestone ? (
                  <div className="g-bl-ms" style={{ left: bl.x2 - 5, top: t0 + ROW - 11 }} title={'Basisplan ' + fmtDate(t.baseline!.finish)} />
                ) : (
                  <div className="g-bl" style={{ left: bl.x1, width: Math.max(2, bl.x2 - bl.x1), top: t0 + ROW - 9 }} title={`Basisplan ${fmtDate(t.baseline!.start)} – ${fmtDate(t.baseline!.finish)}`} />
                ))}
              {c.summary ? (
                <div
                  className={'g-sum' + (selected ? ' sel' : '')}
                  style={{ left: g.x1, width: Math.max(2, g.x2 - g.x1), top: t0 + ROW / 2 - 6, ['--c' as any]: col.fill }}
                  onPointerDown={(e) => p.onClick(t.id, e)}
                  onDoubleClick={() => p.onOpen(t.id)}
                  title={`${t.name}\n${fmtDate(c.start)} – ${fmtDate(c.finish)}`}
                />
              ) : c.milestone ? (
                <>
                  <div
                    className={'g-msb' + (selected ? ' sel' : '') + (c.inactive ? ' inactive' : '')}
                    style={{ left: g.x2 - 7 + dx, top: t0 + ROW / 2 - 7, touchAction: selected ? 'none' : undefined, background: col.fill, outline: col.critOutline ? `2px solid ${p.disp.colors.critical}` : undefined }}
                    onPointerDown={(e) => startDrag(e, t, 'move')}
                    onDoubleClick={() => p.onOpen(t.id)}
                    title={`${t.name}\n${fmtDate(c.start)}`}
                  />
                  <span className="g-lbl" style={{ left: g.x2 + 10 + dx, ...lt }}>
                    {fmtDate(c.start).slice(0, 6)} {L === 'name' || L === 'beides' || p.zoom === 'monat' || p.zoom === 'quartal' ? t.name : ''}
                  </span>
                </>
              ) : (
                <>
                  <div
                    className={'g-bar' + (selected ? ' sel' : '') + (c.inactive ? ' inactive' : '') + (t.mode === 'manual' ? ' manual' : '')}
                    style={{
                      left: g.x1 + dx,
                      width: Math.max(3, g.x2 - g.x1 + dw),
                      top: bt,
                      height: bh,
                      touchAction: selected ? 'none' : undefined,
                      ...(c.inactive ? {} : { backgroundColor: col.fill, borderColor: col.stroke, borderWidth: col.critOutline ? 2 : 1 }),
                    }}
                    onPointerDown={(e) => startDrag(e, t, 'move')}
                    onDoubleClick={() => p.onOpen(t.id)}
                    title={`${t.name}\n${fmtDate(c.start)} – ${fmtDate(c.finish)} (${fmtDuration(c.duration, c.unit)})${c.float > 0 ? `\nPuffer: ${c.float} AT` : ''}${c.warning ? '\n⚠ ' + c.warning : ''}`}
                  >
                    {c.percent > 0 && <div className="g-pct" style={{ width: `${c.percent}%` }} />}
                    {selected && <div className="g-rs" onPointerDown={(e) => startDrag(e, t, 'resize')} title="Dauer ziehen" />}
                  </div>
                  {p.isOver(t.id) && (
                    <span className="g-over" style={{ left: g.x1 + dx - 16, top: t0, height: ROW, lineHeight: ROW + 'px' }} title={`Überfällig seit ${fmtDate(c.finish)} – noch nicht erledigt`}>
                      <i className="fa-solid fa-clock" />
                    </span>
                  )}
                  {selected && (
                    <div className="g-lh" style={{ left: g.x2 + dw + 3, top: t0 + ROW / 2 - 6 }} onPointerDown={(e) => startDrag(e, t, 'link')} title="Ziehen zum Verknüpfen (Ende–Anfang)" />
                  )}
                  {lblText && (
                    <span className="g-lbl" style={{ left: g.x2 + dx + dw + (selected ? 18 : 5), ...lt }}>
                      {lblText}
                    </span>
                  )}
                </>
              )}
            </div>
          );
        })}
        {drag && drag.mode !== 'link' && dragging && (
          <div className="g-dragtip" style={{ left: drag.x + 12, top: (rowIndex.get(drag.id) || 0) * ROW - 22 }}>
            {(() => {
              const c = calc.map.get(drag.id)!;
              const days = Math.round(drag.dx / tl.ppd);
              return drag.mode === 'move' ? `Anfang ${fmtDate(addDays(c.start, days))}` : `Ende ${fmtDate(addDays(c.finish, days))}`;
            })()}
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Vorgang bearbeiten
function TaskDialog(p: {
  task: Task;
  calc: ScheduleCalc;
  sorted: Task[];
  companies: Company[];
  projComp: Company[];
  trades?: string[];
  linked: { id: string; code: string; title: string }[];
  descendants: string[];
  onClose: () => void;
  onSave: (patch: Partial<Task>) => void;
}) {
  const t = p.task;
  const c = p.calc.map.get(t.id)!;
  const [f, setF] = useState<Task>(() => ({ ...t, preds: [...t.preds] }));
  const [dur, setDur] = useState(fmtDuration(t.milestone ? 0 : t.duration, t.durationUnit));
  const set = (x: Partial<Task>) => setF({ ...f, ...x });
  const blocked = new Set([t.id, ...p.descendants]);
  const options = p.sorted.filter((x) => !blocked.has(x.id));
  const rowOf = (id: string) => p.calc.map.get(id)?.row;
  const ok = () => {
    const d = c.summary ? null : parseDuration(dur);
    if (!c.summary && !d) return alert('Dauer nicht verständlich (z.B. 5, 3 W, 28 fT, 0 = Meilenstein).');
    const patch: Partial<Task> = {
      name: f.name.trim() || t.name,
      mode: f.mode,
      manualStart: f.mode === 'manual' ? f.manualStart || c.start : f.manualStart,
      constraint: f.constraint && f.constraint.type !== 'ASAP' ? f.constraint : null,
      deadline: f.deadline || null,
      preds: f.preds.filter((l) => l.taskId),
      percent: Math.max(0, Math.min(100, Math.round(f.percent || 0))),
      companyId: f.companyId || null,
      trade: f.trade || null,
      notes: f.notes || '',
      inactive: !!f.inactive,
    };
    if (d) Object.assign(patch, { duration: d.duration, durationUnit: d.unit, milestone: d.duration === 0 || (f.milestone && d.duration === 0) });
    p.onSave(patch);
  };
  const needsDate = f.constraint && !['ASAP', 'ALAP'].includes(f.constraint.type);
  return (
    <Modal
      title={`Vorgang ${c.row}: ${t.name}`}
      wide
      onClose={p.onClose}
      actions={
        <>
          <button className="btn" onClick={p.onClose}>
            Abbrechen
          </button>
          <button className="btn primary" onClick={ok}>
            Übernehmen
          </button>
        </>
      }
    >
      <label className="f">
        Vorgangsname
        <input value={f.name} onChange={(e) => set({ name: e.target.value })} autoFocus />
      </label>
      <div className="grid4">
        <label className="f">
          Dauer {c.summary && '(aus Untervorgängen)'}
          <input value={c.summary ? fmtDuration(c.duration) : dur} disabled={c.summary} onChange={(e) => setDur(e.target.value)} placeholder="5 T, 3 W, 28 fT, 0" />
        </label>
        <label className="f">
          Anfang (berechnet)
          <input value={fmtDate(c.start)} disabled />
        </label>
        <label className="f">
          Ende (berechnet)
          <input value={fmtDate(c.finish)} disabled />
        </label>
        <label className="f">
          % abgeschlossen
          <input type="number" min={0} max={100} step={5} value={f.percent} onChange={(e) => set({ percent: +e.target.value })} />
        </label>
      </div>
      {!c.summary && (
        <div className="grid4">
          <label className="f">
            Planungsart
            <select value={f.mode} onChange={(e) => set({ mode: e.target.value as Task['mode'] })}>
              <option value="auto">automatisch (berechnet)</option>
              <option value="manual">manuell (Anfang fest)</option>
            </select>
          </label>
          {f.mode === 'manual' ? (
            <label className="f">
              Fester Anfang
              <DateInput value={f.manualStart || c.start} onChange={(v) => set({ manualStart: v })} />
            </label>
          ) : (
            <>
              <label className="f">
                Einschränkung
                <select value={f.constraint?.type || 'ASAP'} onChange={(e) => set({ constraint: { type: e.target.value as TaskConstraint['type'], date: f.constraint?.date || c.start } })}>
                  {Object.entries(CONSTRAINT_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className="f">
                Einschränkungstermin
                <DateInput disabled={!needsDate} value={needsDate ? f.constraint?.date : null} onChange={(v) => set({ constraint: v ? { type: f.constraint!.type, date: v } : null })} />
              </label>
            </>
          )}
          <label className="f">
            Stichtag (Deadline)
            <DateInput value={f.deadline} onChange={(v) => set({ deadline: v })} />
          </label>
        </div>
      )}
      <div className="grid2">
        <label className="f">
          Firma
          <select value={f.companyId || ''} onChange={(e) => set({ companyId: e.target.value || null })}>
            <option value="">–</option>
            {!!p.projComp.length && (
              <optgroup label="Projektbeteiligte">
                {p.projComp.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Alle Firmen">
              {p.companies.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        {!c.summary && (
          <label className="f">
            Gewerk
            <select value={f.trade || ''} onChange={(e) => set({ trade: e.target.value || null })}>
              <option value="">{f.companyId ? `wie Firma (${p.companies.find((x) => x.id === f.companyId)?.trade || '–'})` : '–'}</option>
              {(p.trades || []).map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        )}
        <label className="f">
          Berechnung
          <input
            disabled
            value={c.inactive ? 'inaktiv (nicht berechnet)' : `${c.critical ? 'kritisch' : 'nicht kritisch'} · Gesamtpuffer ${c.float} AT${t.baseline ? ` · Basisplan ${fmtDate(t.baseline.start)} – ${fmtDate(t.baseline.finish)}` : ''}`}
          />
        </label>
      </div>
      {c.warning && <div className="notice">⚠ {c.warning}</div>}
      <div className="f-label">Vorgänger</div>
      <table className="list compact">
        <thead>
          <tr>
            <th>Vorgang</th>
            <th style={{ width: 170 }}>Art</th>
            <th style={{ width: 80 }}>Abstand</th>
            <th style={{ width: 110 }}>Einheit</th>
            <th style={{ width: 40 }} />
          </tr>
        </thead>
        <tbody>
          {f.preds.map((l, i) => {
            const upd = (x: Partial<TaskLink>) => set({ preds: f.preds.map((y, k) => (k === i ? { ...y, ...x } : y)) });
            return (
              <tr key={i}>
                <td>
                  <select value={l.taskId} onChange={(e) => upd({ taskId: e.target.value })}>
                    <option value="">– wählen –</option>
                    {options.map((x) => (
                      <option key={x.id} value={x.id}>
                        {rowOf(x.id)} · {'  '.repeat(x.level - 1)}
                        {x.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select value={l.type} onChange={(e) => upd({ type: e.target.value as LinkType })}>
                    {(Object.keys(LINK_LABEL) as LinkType[]).map((k) => (
                      <option key={k} value={k}>
                        {LINK_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input type="number" value={l.lag} onChange={(e) => upd({ lag: Math.round(+e.target.value) })} />
                </td>
                <td>
                  <select value={l.lagUnit} onChange={(e) => upd({ lagUnit: e.target.value as 'd' | 'ed' })}>
                    <option value="d">Arbeitstage</option>
                    <option value="ed">fortl. Tage</option>
                  </select>
                </td>
                <td>
                  <button className="btn small" onClick={() => set({ preds: f.preds.filter((_, k) => k !== i) })}>
                    <i className="fa-solid fa-xmark" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button className="btn small" style={{ marginTop: 6 }} onClick={() => set({ preds: [...f.preds, { taskId: '', type: 'FS', lag: 0, lagUnit: 'd' }] })}>
        <i className="fa-solid fa-plus" /> Vorgänger
      </button>
      <p className="small muted" style={{ margin: '6px 0 12px' }}>
        In der Tabelle auch direkt eingebbar, z.B. <code>3; 5EA+2T; 7AA; 8EE-1T; 9AE; 4EA+14fT</code> (T = Arbeitstage, fT = fortlaufende Tage).
      </p>
      <label className="f">
        Notizen
        <textarea rows={3} value={f.notes || ''} onChange={(e) => set({ notes: e.target.value })} />
      </label>
      <label className="check">
        <input type="checkbox" checked={!!f.inactive} onChange={(e) => set({ inactive: e.target.checked })} /> Vorgang inaktiv (bleibt sichtbar, wird nicht berechnet)
      </label>
      {!!p.linked.length && (
        <>
          <div className="f-label">Verweise aus Protokollen</div>
          <div className="chips">
            {p.linked.map((i) => (
              <span key={i.id} className="chip">
                {i.code} {i.title}
              </span>
            ))}
          </div>
        </>
      )}
      {t.fields && Object.keys(t.fields).length > 0 && (
        <>
          <div className="f-label">Weitere Felder aus MS Project</div>
          <div className="small">
            {Object.entries(t.fields).map(([k, v]) => (
              <div key={k}>
                <span className="muted">{k}:</span> {v}
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Terminplan-Daten
function ScheduleDialog({ schedule, onClose, onCopy, onDelete }: { schedule: Schedule; onClose: () => void; onCopy: () => void; onDelete: () => void }) {
  const [f, setF] = useState({ name: schedule.name, start: schedule.start, statusDate: schedule.statusDate || null, note: schedule.note || '' });
  return (
    <Modal
      title="Terminplan"
      onClose={onClose}
      actions={
        <>
          <button
            className="btn danger"
            onClick={() => {
              onClose();
              onDelete();
            }}
          >
            <i className="fa-regular fa-trash-can" /> Löschen
          </button>
          <button
            className="btn"
            onClick={() => {
              onClose();
              onCopy();
            }}
          >
            <i className="fa-regular fa-copy" /> Kopieren (z.B. neuer Index)
          </button>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" onClick={() => save<Schedule>('schedule', schedule.id, f).then(onClose)}>
            Speichern
          </button>
        </>
      }
    >
      <label className="f">
        Bezeichnung
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      </label>
      <div className="grid2">
        <label className="f">
          Projektanfang (frühester Beginn ohne Vorgänger)
          <DateInput value={f.start} onChange={(v) => setF({ ...f, start: v || f.start })} />
        </label>
        <label className="f">
          Stand / Statusdatum (für das PDF)
          <DateInput value={f.statusDate} onChange={(v) => setF({ ...f, statusDate: v })} placeholder="heute" />
        </label>
      </div>
      <label className="f">
        Anmerkung (erscheint im PDF)
        <textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </label>
      {schedule.source && (
        <p className="small muted">
          Importiert aus „{schedule.source.name}“ am {fmtDate(schedule.source.importedAt)}
          {schedule.source.fileId ? ' – Originaldatei unter 03 Pläne & Dokumente → Terminpläne.' : ''}
        </p>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Kalender
function CalendarDialog({ schedule, calc, onClose }: { schedule: Schedule; calc: ScheduleCalc; onClose: () => void }) {
  const [c, setC] = useState<ScheduleCalendar>(() => normalizeCalendar(schedule.calendar));
  const [year, setYear] = useState(+(calc.start || todayIso()).slice(0, 4));
  const set = (x: Partial<ScheduleCalendar>) => setC({ ...c, ...x });
  const preview = useMemo(() => {
    const cal = new WorkCal(c, `${year}-01-01`, `${year}-12-31`);
    const out: { from: string; to: string; name: string }[] = [];
    for (let d = `${year}-01-01`; d <= `${year}-12-31`; d = addDays(d, 1)) {
      const n = cal.freeName(d);
      if (!n || n === 'Wochenende') continue;
      const last = out[out.length - 1];
      if (last && last.name === n && daysBetween(last.to, d) === 1) last.to = d;
      else out.push({ from: d, to: d, name: n });
    }
    return { out, work: cal.workdaysIncl(`${year}-01-01`, `${year}-12-31`) };
  }, [c, year]);
  return (
    <Modal
      title="Arbeitskalender des Terminplans"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" onClick={() => save<Schedule>('schedule', schedule.id, { calendar: c }).then(onClose)}>
            Speichern & neu berechnen
          </button>
        </>
      }
    >
      <div className="f-label">Arbeitstage</div>
      <div>
        {WD.map((w, i) => (
          <label key={w} className="check">
            <input type="checkbox" checked={c.workdays.includes(i + 1)} onChange={(e) => set({ workdays: e.target.checked ? [...c.workdays, i + 1].sort() : c.workdays.filter((x) => x !== i + 1) })} /> {w}
          </label>
        ))}
      </div>
      <label className="check">
        <input type="checkbox" checked={c.holidaysAT} onChange={(e) => set({ holidaysAT: e.target.checked })} /> Gesetzliche Feiertage Österreich (jedes Jahr automatisch, inkl. Ostermontag, Pfingstmontag, Fronleichnam …)
      </label>
      <div className="row" style={{ alignItems: 'center' }}>
        <label className="check" style={{ flex: 'none' }}>
          <input type="checkbox" checked={c.xmas} onChange={(e) => set({ xmas: e.target.checked })} /> Weihnachtspause jedes Jahr von
        </label>
        <input style={{ maxWidth: 80, flex: 'none' }} value={c.xmasFrom} onChange={(e) => set({ xmasFrom: e.target.value })} placeholder="TT.MM" />
        <span style={{ flex: 'none' }}>bis</span>
        <input style={{ maxWidth: 80, flex: 'none' }} value={c.xmasTo} onChange={(e) => set({ xmasTo: e.target.value })} placeholder="TT.MM" />
      </div>
      <div className="f-label" style={{ marginTop: 12 }}>
        Weitere arbeitsfreie Zeiträume (Betriebsurlaub, Bausperre …)
      </div>
      {c.free.map((x, i) => {
        const upd = (y: Partial<typeof x>) => set({ free: c.free.map((z, k) => (k === i ? { ...z, ...y } : z)) });
        return (
          <div key={i} className="row" style={{ marginBottom: 6, alignItems: 'center' }}>
            <DateInput value={x.from} onChange={(v) => upd({ from: v || '' })} style={{ maxWidth: 170 }} />
            <DateInput value={x.to} onChange={(v) => upd({ to: v || '' })} style={{ maxWidth: 170 }} />
            <input value={x.label} onChange={(e) => upd({ label: e.target.value })} placeholder="Bezeichnung" />
            <button className="btn small" style={{ flex: 'none', minWidth: 0 }} onClick={() => set({ free: c.free.filter((_, k) => k !== i) })}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
        );
      })}
      <button className="btn small" onClick={() => set({ free: [...c.free, { from: todayIso(), to: todayIso(), label: 'Betriebsurlaub' }] })}>
        <i className="fa-solid fa-plus" /> Zeitraum
      </button>
      <div className="f-label" style={{ marginTop: 12 }}>
        Zusätzliche Arbeitstage (z.B. Samstagsarbeit)
      </div>
      <div className="chips">
        {c.extraWork.map((x) => (
          <span key={x} className="chip">
            {fmtDate(x)}
            <button onClick={() => set({ extraWork: c.extraWork.filter((y) => y !== x) })}>×</button>
          </span>
        ))}
        <DateInput value={null} onChange={(v) => v && !c.extraWork.includes(v) && set({ extraWork: [...c.extraWork, v].sort() })} placeholder="Datum hinzufügen" style={{ maxWidth: 190 }} />
      </div>
      <div className="card" style={{ marginTop: 14, background: '#f7f8fa' }}>
        <div className="row" style={{ alignItems: 'center' }}>
          <b style={{ flex: 'none' }}>Vorschau</b>
          <select style={{ maxWidth: 110, flex: 'none' }} value={year} onChange={(e) => setYear(+e.target.value)}>
            {[...Array(8)].map((_, i) => {
              const y = +(calc.start || todayIso()).slice(0, 4) - 1 + i;
              return <option key={y}>{y}</option>;
            })}
          </select>
          <span className="muted small">{preview.work} Arbeitstage</span>
        </div>
        <div className="small" style={{ columns: 2, marginTop: 8 }}>
          {preview.out.map((x) => (
            <div key={x.from}>
              {fmtDate(x.from)}
              {x.to !== x.from ? ` – ${fmtDate(x.to)}` : ''} <span className="muted">{x.name}</span>
            </div>
          ))}
        </div>
      </div>
      <p className="small muted">Hinweis: {holidaysAT(year).length} Feiertage werden nur gezählt, wenn sie auf einen Arbeitstag fallen.</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ Import MS Project
function matchCompany(values: string[], companies: Company[]) {
  // gleicher bzw. Kernname, sonst eindeutiger Treffer aller Namenswörter – keine Teilwort-Zuordnung mehr („Elektro…“ → beliebige Firma)
  for (const v of values) {
    if (v.trim().length < 3) continue;
    const c = findCompany(v, companies, { loose: true });
    if (c) return c.id;
  }
  return null;
}

export function ImportDialog({ d, current, onClose, onDone }: { d: D; current: Schedule | null; onClose: () => void; onDone: (id: string) => void }) {
  const project = d.project!;
  const { companies } = useGlobal();
  const [file, setFile] = useState<File | null>(null);
  const [imp, setImp] = useState<MspImport | null>(null);
  const [err, setErr] = useState('');
  const [target, setTarget] = useState<'new' | 'replace'>('new');
  const [name, setName] = useState('');
  const [cal, setCal] = useState({ at: true, ms: true });
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState<string[] | null>(null);
  const read = async (f: File | undefined) => {
    if (!f) return;
    setErr('');
    setFile(f);
    if (/\.mpp$/i.test(f.name)) {
      setImp(null);
      return setErr('Das MS-Project-Format .mpp kann nicht direkt gelesen werden. Bitte in MS Project „Datei → Speichern unter → Dateityp: XML-Format“ wählen und die .xml-Datei importieren.');
    }
    try {
      const r = importMspXml(await f.text());
      if (!r.tasks.length) throw new Error('Die Datei enthält keine Vorgänge.');
      setImp(r);
      setName(r.name || f.name.replace(/\.[^.]+$/, ''));
    } catch (e: any) {
      setImp(null);
      setErr(e.message || String(e));
    }
  };
  const run = async () => {
    if (!imp || !file) return;
    setBusy('Importiere …');
    setErr('');
    try {
      setResult(await doImport(imp, file));
    } catch (e: any) {
      setErr('Import fehlgeschlagen: ' + (e?.message || e) + (target === 'replace' ? ' – der bisherige Terminplan ist unverändert.' : ''));
    } finally {
      setBusy('');
    }
  };
  const doImport = async (imp: MspImport, file: File): Promise<string[]> => {
    const pid = project.id;
    // einzelne Feiertage aus MS Project, die ohnehin gesetzliche Feiertage sind, nicht doppelt übernehmen
    const atDays = new Set<string>();
    for (const f of imp.calendar?.free || []) for (const h of holidaysAT(+f.from.slice(0, 4))) atDays.add(h.date);
    const msFree = (imp.calendar?.free || []).filter((x) => !(cal.at && x.from === x.to && atDays.has(x.from)));
    const calendar: ScheduleCalendar = {
      ...DEFAULT_CALENDAR,
      holidaysAT: cal.at,
      xmas: cal.at,
      workdays: imp.calendar?.workdays || [1, 2, 3, 4, 5],
      free: cal.ms ? msFree.map((x) => ({ ...x, label: x.label || 'MS Project' })) : [],
      extraWork: cal.ms ? imp.calendar?.extraWork || [] : [],
    };
    // Originaldatei unter Pläne & Dokumente → Terminpläne ablegen (gleiche Datei erneut → neuer Index statt zweitem Eintrag)
    const folder = 'Terminpläne';
    const planName = file.name.replace(/\.[^.]+$/, '');
    const fileId = await addFile(file, pid, file.name, { keepOriginal: true });
    const mime = file.type || 'application/xml';
    const batch: { type: RecordType; id: string | null; set: Record<string, unknown>; projectId?: string | null }[] = [];
    if (!(project.planFolders || []).includes(folder)) batch.push({ type: 'project', id: pid, set: { planFolders: [...(project.planFolders || []), folder] } });
    const prevPlan = d.plans.find((p) => p.folder === folder && p.name === planName);
    if (prevPlan) {
      const old: PlanVersion = { index: prevPlan.index, fileId: prevPlan.fileId, mime: prevPlan.mime, planDate: prevPlan.planDate, uploadedAt: prevPlan.updatedAt || prevPlan.createdAt || new Date().toISOString() };
      batch.push({ type: 'plan', id: prevPlan.id, set: { fileId, mime, planDate: todayIso(), versions: [old, ...(prevPlan.versions || [])] } });
    } else
      batch.push({ type: 'plan', id: null, set: { folder, name: planName, index: '', scale: '', planDate: todayIso(), keywords: 'MS Project', location: '', active: true, fileId, mime, versions: [] }, projectId: pid });
    const source = { fileId, name: file.name, importedAt: new Date().toISOString() };
    const sid = target === 'replace' && current ? current.id : crypto.randomUUID();
    if (target === 'replace' && current) {
      for (const t of d.tasks.filter((t) => t.scheduleId === sid)) batch.push({ type: 'task', id: t.id, set: { deleted: true } });
      batch.push({ type: 'schedule', id: sid, set: { name: name || current.name, start: imp.start || current.start, calendar, statusDate: imp.statusDate, source } });
    } else batch.push({ type: 'schedule', id: sid, set: { name: name || 'Terminplan', start: imp.start || todayIso(), calendar, statusDate: imp.statusDate, source }, projectId: pid });
    const ids = new Map(imp.tasks.map((t) => [t.uid, crypto.randomUUID()]));
    const firmaKeys = (fields: Record<string, string>) => Object.entries(fields).filter(([k]) => /firma|unternehm|ausf|auftragn|gewerk|an\b/i.test(k)).map(([, v]) => v);
    const records: Task[] = [];
    let matched = 0;
    for (const [i, t] of imp.tasks.entries()) {
      const companyId = matchCompany([...firmaKeys(t.fields), ...t.resources], companies);
      if (companyId) matched++;
      const fields = { ...t.fields, ...(t.resources.length ? { Ressourcen: t.resources.join(', ') } : {}), ...(t.wbs ? { PSP: t.wbs } : {}) };
      const rec: Partial<Task> = {
        scheduleId: sid,
        sort: (i + 1) * 10,
        level: t.level,
        name: t.name,
        duration: t.milestone ? 0 : t.duration,
        durationUnit: t.unit,
        milestone: t.milestone,
        mode: t.manual ? 'manual' : 'auto',
        manualStart: t.manual ? t.start : null,
        constraint: t.constraint,
        deadline: t.deadline,
        preds: t.preds.filter((l) => ids.has(l.uid)).map((l) => ({ taskId: ids.get(l.uid)!, type: l.type, lag: l.lag, lagUnit: l.lagUnit })),
        percent: t.percent,
        companyId,
        notes: t.notes,
        inactive: !t.active,
        wbs: t.wbs,
        baseline: t.baseline,
        fields,
        msUid: t.uid,
      };
      batch.push({ type: 'task', id: ids.get(t.uid)!, set: rec as Record<string, unknown>, projectId: pid });
      records.push({ ...(rec as Task), id: ids.get(t.uid)!, type: 'task', projectId: pid });
    }
    // alles in einem Schritt speichern: entweder vollständig oder gar nicht (beim Ersetzen bleiben die alten Vorgänge sonst erhalten)
    setBusy(`Speichere ${imp.tasks.length} Vorgänge …`);
    await saveMany(batch);
    onDone(sid);
    // Vergleich mit den Terminen aus MS Project
    const calc = computeSchedule({ start: imp.start, calendar }, records);
    const diff = imp.tasks.filter((t) => {
      const c = calc.map.get(ids.get(t.uid)!);
      return c && !c.summary && t.start && (c.start !== t.start || c.finish !== t.finish);
    });
    return [
      `${imp.tasks.length} Vorgänge importiert (${imp.tasks.filter((t) => t.summary).length} Sammelvorgänge, ${imp.tasks.filter((t) => t.milestone).length} Meilensteine, ${imp.tasks.reduce((n, t) => n + t.preds.length, 0)} Verknüpfungen).`,
      matched ? `${matched} Vorgängen wurde eine Firma aus Ihren Kontakten zugeordnet.` : 'Firmen konnten nicht automatisch zugeordnet werden (in der Tabelle in der Spalte „Firma“ wählbar).',
      imp.tasks.some((t) => t.baseline) ? 'Basisplan aus MS Project übernommen.' : '',
      prevPlan ? `Die Datei „${file.name}“ lag bereits unter Terminpläne – sie wurde dort als neuer Stand abgelegt (frühere Stände bleiben erhalten).` : '',
      diff.length
        ? `Hinweis: Bei ${diff.length} Vorgängen weichen die berechneten Termine von MS Project ab – meist wegen des Kalenders (Feiertage/Weihnachtspause, die in MS Project nicht eingetragen sind). Erste Abweichung: „${diff[0].name}“ MS Project ${fmtDate(diff[0].start)}–${fmtDate(diff[0].finish)}, hier ${fmtDate(calc.map.get(ids.get(diff[0].uid)!)!.start)}–${fmtDate(calc.map.get(ids.get(diff[0].uid)!)!.finish)}.`
        : 'Alle Termine stimmen mit MS Project überein.',
      ...imp.warnings.slice(0, 8),
      imp.warnings.length > 8 ? `… und ${imp.warnings.length - 8} weitere Hinweise` : '',
    ].filter(Boolean);
  };
  if (result)
    return (
      <Modal
        title="Import abgeschlossen"
        onClose={onClose}
        actions={
          <button className="btn primary" onClick={onClose}>
            OK
          </button>
        }
      >
        {result.map((r, i) => (
          <p key={i} className={i > 3 ? 'small muted' : ''}>
            {r}
          </p>
        ))}
      </Modal>
    );
  return (
    <Modal
      title="Terminplan aus MS Project importieren"
      wide
      onClose={onClose}
      actions={
        <>
          {busy && <span className="badge orange">{busy}</span>}
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!imp || !!busy} onClick={run}>
            Importieren
          </button>
        </>
      }
    >
      <p className="small">
        In MS Project: <b>Datei → Speichern unter → Dateityp „XML-Format“</b>. Diese Datei enthält alle Informationen (Vorgänge, Gliederung, Dauern, Verknüpfungen mit Abständen,
        Einschränkungen, Stichtage, % abgeschlossen, Notizen, Basisplan, Kalender, Ressourcen und Zusatzfelder wie Text1 …). Die Originaldatei wird unter 03 Pläne &amp; Dokumente →
        Terminpläne abgelegt.
      </p>
      <label className="btn">
        <i className="fa-solid fa-folder-open" /> Datei wählen (.xml)
        <input type="file" accept=".xml,.mpp,application/xml,text/xml" hidden onChange={(e) => read(e.target.files?.[0])} />
      </label>
      {file && <span className="small" style={{ marginLeft: 10 }}>{file.name}</span>}
      {err && <div className="notice" style={{ marginTop: 10 }}>{err}</div>}
      {imp && (
        <div style={{ marginTop: 12 }}>
          <div className="card" style={{ background: '#f7f8fa' }}>
            <b>{imp.tasks.length} Vorgänge</b> · {imp.tasks.filter((t) => t.summary).length} Sammelvorgänge · {imp.tasks.filter((t) => t.milestone).length} Meilensteine · Projektanfang{' '}
            {fmtDate(imp.start)}
            <br />
            <span className="small muted">
              {fmtDate(imp.tasks.map((t) => t.start).filter(Boolean).sort()[0])} – {fmtDate(imp.tasks.map((t) => t.finish).filter(Boolean).sort().reverse()[0])}
              {imp.calendar ? ` · Kalender „${imp.calendar.name}“: ${imp.calendar.free.length} arbeitsfreie Ausnahmen` : ''}
            </span>
          </div>
          <label className="f">
            Bezeichnung
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {current && (
            <div>
              <label className="check">
                <input type="radio" checked={target === 'new'} onChange={() => setTarget('new')} /> als neuen Terminplan anlegen
              </label>
              <label className="check">
                <input type="radio" checked={target === 'replace'} onChange={() => setTarget('replace')} /> „{current.name}“ ersetzen (alle bisherigen Vorgänge werden gelöscht)
              </label>
            </div>
          )}
          <div className="f-label">Kalender</div>
          <label className="check">
            <input type="checkbox" checked={cal.at} onChange={(e) => setCal({ ...cal, at: e.target.checked })} /> Österreichische Feiertage + Weihnachtspause (24.12.–06.01.)
          </label>
          <label className="check">
            <input type="checkbox" checked={cal.ms} onChange={(e) => setCal({ ...cal, ms: e.target.checked })} /> Arbeitsfreie Tage aus dem MS-Project-Kalender übernehmen
            {imp.calendar ? ` (${imp.calendar.free.length})` : ''}
          </label>
          {!!imp.warnings.length && (
            <details className="small" style={{ marginTop: 8 }}>
              <summary>{imp.warnings.length} Hinweise</summary>
              {imp.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </details>
          )}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ PDF
function PdfDialog(p: {
  project: Project;
  schedule: Schedule;
  sorted: Task[];
  calc: ScheduleCalc;
  collapsed: string[];
  opt: { critical: boolean; links: boolean; baseline: boolean };
  settingsLogo?: string | null;
  companyName: (id: string) => string;
  tradeOf?: (t: Task) => string;
  onClose: () => void;
}) {
  const [o, setO] = useState<Omit<SchedulePdfOptions, 'project' | 'schedule' | 'tasks' | 'calc' | 'companyName' | 'logoFileId' | 'display'>>(() =>
    ls.get('pm-gantt-pdf', {
      paper: 'A3',
      from: null,
      to: null,
      critical: p.opt.critical,
      baseline: p.opt.baseline,
      links: p.opt.links,
      collapsed: false,
      cols: { dur: true, start: true, finish: true, preds: false, company: true, pct: false },
    }),
  );
  const head0 = p.schedule.pdfHead || {};
  const [head, setHead] = useState({ title: head0.title || '', description: head0.description || '', showAddress: head0.showAddress ?? true, showPeriod: head0.showPeriod ?? true, compact: !!head0.compact });
  const [date, setDate] = useState<string | null>(null);
  const saveDefault = async () => {
    ls.set('pm-gantt-pdf', o);
    await save<Schedule>('schedule', p.schedule.id, { pdfHead: head });
    alert('Einstellungen als Standard für diesen Terminplan gespeichert.');
  };
  const [busy, setBusy] = useState('');
  const [store, setStore] = useState(true);
  const run = async (mode: 'open' | 'download') => {
    ls.set('pm-gantt-pdf', o);
    setBusy('Erstelle PDF …');
    try {
      const hidden = new Set<string>();
      if (o.collapsed) {
        const { children } = outline(p.sorted);
        const desc = (id: string): string[] => (children.get(id) || []).flatMap((c) => [c, ...desc(c)]);
        for (const id of p.collapsed) desc(id).forEach((x) => hidden.add(x));
      }
      const blob = await generateSchedulePdf({
        ...o,
        ...head,
        date,
        project: p.project,
        schedule: p.schedule,
        tasks: p.sorted.filter((t) => !hidden.has(t.id)),
        calc: p.calc,
        companyName: p.companyName,
        tradeOf: p.tradeOf,
        logoFileId: p.settingsLogo,
        display: normalizeDisplay(p.schedule.display),
      });
      const stand = date || p.schedule.statusDate || todayIso();
      const fname = safeName(`${p.project.number ? p.project.number + ' - ' : ''}${p.schedule.name} Stand ${fmtDate(stand)}.pdf`);
      if (store) {
        const folder = 'Terminpläne';
        const fileId = await addFile(new File([blob], fname, { type: 'application/pdf' }), p.project.id, fname, { keepOriginal: true });
        if (!(p.project.planFolders || []).includes(folder)) await save<Project>('project', p.project.id, { planFolders: [...(p.project.planFolders || []), folder] });
        await save<Plan>(
          'plan',
          null,
          { folder, name: fname.replace(/\.pdf$/, ''), index: '', scale: '', planDate: stand, keywords: 'Terminplan', location: '', active: true, fileId, mime: 'application/pdf', versions: [] },
          p.project.id,
        );
      }
      if (mode === 'download') downloadBlob(blob, fname);
      else window.open(URL.createObjectURL(blob), '_blank');
      p.onClose();
    } catch (e: any) {
      alert('PDF konnte nicht erstellt werden: ' + (e.message || e));
    } finally {
      setBusy('');
    }
  };
  const col = (k: keyof typeof o.cols, label: string) => (
    <label className="check">
      <input type="checkbox" checked={o.cols[k]} onChange={(e) => setO({ ...o, cols: { ...o.cols, [k]: e.target.checked } })} /> {label}
    </label>
  );
  return (
    <Modal
      title="Terminplan als PDF"
      onClose={p.onClose}
      actions={
        <>
          {busy && <span className="badge orange">{busy}</span>}
          <button className="btn" onClick={saveDefault} title="Kopf, Spalten und Darstellung für diesen Terminplan merken">
            Als Standard speichern
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={p.onClose}>
            Abbrechen
          </button>
          <button className="btn" disabled={!!busy} onClick={() => run('download')}>
            <i className="fa-solid fa-download" /> Herunterladen
          </button>
          <button className="btn primary" disabled={!!busy} onClick={() => run('open')}>
            <i className="fa-regular fa-file-pdf" /> Anzeigen
          </button>
        </>
      }
    >
      <div className="grid3">
        <label className="f">
          Format
          <select value={o.paper} onChange={(e) => setO({ ...o, paper: e.target.value as Paper })}>
            <option value="A0">A0 quer (Plotter)</option>
            <option value="A1">A1 quer (Plotter)</option>
            <option value="A2">A2 quer</option>
            <option value="A3">A3 quer</option>
            <option value="A4">A4 quer</option>
          </select>
        </label>
        <label className="f">
          Zeitraum von
          <DateInput value={o.from} onChange={(v) => setO({ ...o, from: v })} placeholder="Projektbeginn" />
        </label>
        <label className="f">
          bis
          <DateInput value={o.to} onChange={(v) => setO({ ...o, to: v })} placeholder="Projektende" />
        </label>
      </div>
      <div className="f-label">Kopf</div>
      <div className="grid2">
        <label className="f">
          Titel
          <input value={head.title} onChange={(e) => setHead({ ...head, title: e.target.value })} placeholder={`Terminplan – ${p.schedule.name}`} />
        </label>
        <label className="f">
          Datum (Stand)
          <DateInput value={date} onChange={setDate} placeholder={fmtDate(p.schedule.statusDate || todayIso())} />
        </label>
      </div>
      <label className="f">
        Beschreibung
        <textarea rows={2} value={head.description} onChange={(e) => setHead({ ...head, description: e.target.value })} placeholder={p.schedule.note || 'z.B. Änderungen gegenüber dem letzten Stand'} />
      </label>
      <div>
        <label className="check">
          <input type="checkbox" checked={head.showAddress} onChange={(e) => setHead({ ...head, showAddress: e.target.checked })} /> Projektadresse anzeigen
        </label>
        <label className="check">
          <input type="checkbox" checked={head.showPeriod} onChange={(e) => setHead({ ...head, showPeriod: e.target.checked })} /> Bauzeitraum anzeigen
        </label>
        <label className="check">
          <input type="checkbox" checked={head.compact} onChange={(e) => setHead({ ...head, compact: e.target.checked })} /> Kompakter Kopf (mehr Platz für Vorgänge)
        </label>
      </div>
      <div className="f-label">Spalten</div>
      <div>
        {col('dur', 'Dauer')}
        {col('start', 'Anfang')}
        {col('finish', 'Ende')}
        {col('preds', 'Vorgänger')}
        {col('company', 'Firma')}
        {col('trade', 'Gewerk')}
        {col('pct', '% abgeschlossen')}
      </div>
      <div className="f-label">Darstellung</div>
      <div>
        <label className="check">
          <input type="checkbox" checked={o.critical} onChange={(e) => setO({ ...o, critical: e.target.checked })} /> Kritischer Weg rot
        </label>
        <label className="check">
          <input type="checkbox" checked={o.links} onChange={(e) => setO({ ...o, links: e.target.checked })} /> Verknüpfungen
        </label>
        <label className="check">
          <input type="checkbox" checked={o.baseline} onChange={(e) => setO({ ...o, baseline: e.target.checked })} /> Basisplan (grau)
        </label>
        <label className="check">
          <input type="checkbox" checked={o.collapsed} onChange={(e) => setO({ ...o, collapsed: e.target.checked })} /> Zugeklappte Sammelvorgänge wie am Bildschirm
        </label>
        <label className="check">
          <input type="checkbox" checked={!!o.onePage} onChange={(e) => setO({ ...o, onePage: e.target.checked })} /> Alle Vorgänge auf eine Seite (Zeilen werden bei Bedarf verkleinert)
        </label>
      </div>
      <label className="check" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={store} onChange={(e) => setStore(e.target.checked)} /> PDF unter 03 Pläne &amp; Dokumente → Terminpläne ablegen (dort auch per Link mit Lesenachweis versendbar)
      </label>
    </Modal>
  );
}


// ------------------------------------------------------------------ Verweis aus Protokollpunkten
/** Auswahl eines Terminplan-Vorgangs in einem Protokollpunkt (mit Übernahme als Frist) */
export function TaskLinkField({ d, taskId, disabled, onChange }: { d: D; taskId?: string | null; disabled?: boolean; onChange: (patch: { taskId: string | null; dueFrom?: string | null; dueTo?: string | null }) => void }) {
  const sig = d.schedules.map((s) => s.id + s.updatedAt).join() + d.tasks.map((t) => t.id + t.updatedAt).join();
  const calcs = useMemo(() => new Map(d.schedules.map((s) => [s.id, computeSchedule(s, d.tasks.filter((t) => t.scheduleId === s.id))])), [sig]);
  if (!d.schedules.length) return null;
  const task = taskId ? d.tasks.find((t) => t.id === taskId) : undefined;
  const c = task ? calcs.get(task.scheduleId)?.map.get(task.id) : undefined;
  return (
    <div className="fields" style={{ marginTop: 4 }}>
      <label className="f">
        <i className="fa-solid fa-chart-gantt" /> Vorgang im Terminplan
        <select disabled={disabled} value={taskId || ''} onChange={(e) => onChange({ taskId: e.target.value || null })}>
          <option value="">–</option>
          {d.schedules.map((s) => {
            const calc = calcs.get(s.id)!;
            return (
              <optgroup key={s.id} label={s.name}>
                {sortTasks(d.tasks.filter((t) => t.scheduleId === s.id)).map((t) => {
                  const x = calc.map.get(t.id)!;
                  return (
                    <option key={t.id} value={t.id}>
                      {x.row} {'· '.repeat(t.level - 1)}
                      {t.name} ({fmtDate(x.start)}
                      {x.finish !== x.start ? ' – ' + fmtDate(x.finish) : ''})
                    </option>
                  );
                })}
              </optgroup>
            );
          })}
        </select>
      </label>
      <label className="f">
        Termin lt. Terminplan
        <span className="row" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
          <input disabled value={c ? `${fmtDate(c.start)}${c.finish !== c.start ? ' – ' + fmtDate(c.finish) : ''}` : ''} />
          {c && !disabled && (
            <button className="btn small" style={{ flex: 'none', minWidth: 0 }} title="Als „Zu erledigen von/bis“ übernehmen" onClick={() => onChange({ taskId: taskId!, dueFrom: c.start === c.finish ? null : c.start, dueTo: c.finish })}>
              <i className="fa-solid fa-arrow-down" /> Frist
            </button>
          )}
        </span>
      </label>
    </div>
  );
}

// ------------------------------------------------------------------ Terminplan an Protokollpunkt anhängen
export function AttachScheduleDialog({ d, preselectTaskId, onAttach, onClose }: { d: D; preselectTaskId?: string | null; onAttach: (files: File[]) => Promise<void>; onClose: () => void }) {
  const settings = useSettings();
  const { companyMap } = useGlobal();
  const pre = preselectTaskId ? d.tasks.find((t) => t.id === preselectTaskId)?.scheduleId : undefined;
  const [sid, setSid] = useState(pre || d.schedules[0]?.id || '');
  const [range, setRange] = useState<'alle' | '3w' | '6w' | '3m' | 'frei'>('6w');
  const [from, setFrom] = useState<string | null>(todayIso());
  const [to, setTo] = useState<string | null>(addDays(todayIso(), 42));
  const [summaryOnly, setSummaryOnly] = useState(false);
  const [asImage, setAsImage] = useState(true);
  const [paper, setPaper] = useState<'A3' | 'A4'>('A4');
  const [busy, setBusy] = useState('');
  const schedule = d.schedules.find((s) => s.id === sid);
  const run = async () => {
    if (!schedule) return;
    setBusy('Erstelle Terminplan …');
    try {
      const tasks = d.tasks.filter((t) => t.scheduleId === schedule.id);
      const calc = computeSchedule(schedule, tasks);
      const sorted = sortTasks(tasks);
      const days = { '3w': 21, '6w': 42, '3m': 92 } as Record<string, number>;
      const a = range === 'alle' ? null : range === 'frei' ? from : addDays(todayIso(), -7);
      const b = range === 'alle' ? null : range === 'frei' ? to : addDays(todayIso(), days[range]);
      // nur Vorgänge im Zeitraum (samt übergeordneten Sammelvorgängen)
      const keep = new Set<string>();
      for (const t of sorted) {
        const c = calc.map.get(t.id)!;
        const inRange = (!a || c.finish >= a) && (!b || c.start <= b);
        if (!inRange || (summaryOnly && !c.summary && t.level > 1 && !t.milestone)) continue;
        keep.add(t.id);
        let p = c.parentId;
        while (p) {
          keep.add(p);
          p = calc.map.get(p)?.parentId ?? null;
        }
      }
      const list = sorted.filter((t) => keep.has(t.id));
      if (!list.length) throw new Error('Im gewählten Zeitraum gibt es keine Vorgänge.');
      const blob = await generateSchedulePdf({
        project: d.project!,
        schedule,
        tasks: list,
        calc,
        companyName: (id) => companyMap.get(id)?.name || '',
        logoFileId: settings.logoFileId,
        paper,
        from: a ? addDays(a, -3) : null,
        to: b ? addDays(b, 3) : null,
        critical: true,
        baseline: tasks.some((t) => t.baseline),
        links: true,
        collapsed: false,
        onePage: true,
        cols: { dur: paper === 'A3', start: true, finish: true, preds: false, company: true, pct: false },
        display: normalizeDisplay(schedule.display),
      });
      const label = `${schedule.name}${a ? ` ${fmtDate(a)}–${fmtDate(b)}` : ''}`.replace(/[\\/:*?"<>|]+/g, '_');
      const files = [new File([blob], `Terminplan ${label}.pdf`, { type: 'application/pdf' })];
      if (asImage) {
        setBusy('Erstelle Bild …');
        const { pdfPageToJpeg } = await import('../planrender');
        files.unshift(new File([await pdfPageToJpeg(blob)], `Terminplan ${label}.jpg`, { type: 'image/jpeg' }));
      }
      setBusy('Hänge an …');
      await onAttach(files);
      onClose();
    } catch (e: any) {
      alert(e.message || String(e));
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal
      title="Terminplan anhängen"
      onClose={onClose}
      actions={
        <>
          {busy && <span className="badge orange">{busy}</span>}
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!schedule || !!busy} onClick={run}>
            Anhängen
          </button>
        </>
      }
    >
      {!d.schedules.length ? (
        <p>Für dieses Projekt gibt es noch keinen Terminplan (Reiter 05 Terminplan).</p>
      ) : (
        <>
          <label className="f">
            Terminplan
            <select value={sid} onChange={(e) => setSid(e.target.value)}>
              {d.schedules.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <div className="f-label">Zeitraum</div>
          <div className="kc-seg" style={{ flexWrap: 'wrap' }}>
            {(
              [
                ['3w', 'Nächste 3 Wochen'],
                ['6w', 'Nächste 6 Wochen'],
                ['3m', 'Nächste 3 Monate'],
                ['alle', 'Gesamt'],
                ['frei', 'Von – bis'],
              ] as const
            ).map(([k, l]) => (
              <button key={k} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>
                {l}
              </button>
            ))}
          </div>
          {range === 'frei' && (
            <div className="grid2" style={{ marginTop: 8 }}>
              <DateInput value={from} onChange={setFrom} />
              <DateInput value={to} onChange={setTo} />
            </div>
          )}
          <p className="small muted">Es werden nur Vorgänge gezeigt, die im Zeitraum liegen (mit ihren Sammelvorgängen); „Nächste …“ beginnt eine Woche vor heute.</p>
          <label className="check">
            <input type="checkbox" checked={summaryOnly} onChange={(e) => setSummaryOnly(e.target.checked)} /> nur Übersicht (Sammelvorgänge und Meilensteine)
          </label>
          <label className="check">
            <input type="checkbox" checked={asImage} onChange={(e) => setAsImage(e.target.checked)} /> zusätzlich als Bild anhängen – erscheint direkt im Protokoll-PDF
          </label>
          <label className="f" style={{ maxWidth: 200, marginTop: 8 }}>
            Format
            <select value={paper} onChange={(e) => setPaper(e.target.value as 'A3' | 'A4')}>
              <option value="A4">A4 quer</option>
              <option value="A3">A3 quer</option>
            </select>
          </label>
        </>
      )}
    </Modal>
  );
}


// ------------------------------------------------------------------ Ansicht filtern
function ViewFilterDialog({ vf, trades, onClose, onApply }: { vf: ViewFilter; trades: string[]; onClose: () => void; onApply: (v: ViewFilter) => void }) {
  const [f, setF] = useState<ViewFilter>(vf);
  return (
    <Modal
      title="Ansicht filtern"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={() => setF({ ...NO_FILTER, group: f.group })}>
            Zurücksetzen
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" onClick={() => onApply(f)}>
            Anwenden
          </button>
        </>
      }
    >
      <div className="f-label">Gewerk</div>
      <div className="grid3" style={{ maxHeight: 220, overflowY: 'auto' }}>
        {trades.map((t) => (
          <label key={t} className="check">
            <input type="checkbox" checked={f.trades.includes(t)} onChange={(e) => setF({ ...f, trades: e.target.checked ? [...f.trades, t] : f.trades.filter((x) => x !== t) })} /> {t}
          </label>
        ))}
      </div>
      <div className="grid3">
        <label className="f">
          Status
          <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as ViewFilter['status'] })}>
            <option value="">alle</option>
            <option value="offen">offen</option>
            <option value="erledigt">erledigt</option>
            <option value="ueberfaellig">überfällig</option>
          </select>
        </label>
        <label className="f">
          Zeitraum von
          <DateInput value={f.from} onChange={(v) => setF({ ...f, from: v })} />
        </label>
        <label className="f">
          bis
          <DateInput value={f.to} onChange={(v) => setF({ ...f, to: v })} />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={f.group} onChange={(e) => setF({ ...f, group: e.target.checked })} /> nach Gewerk gruppieren
      </label>
      <div className="small muted" style={{ marginTop: 8 }}>
        Filter und Gruppierung ändern nur die Ansicht. Solange sie aktiv sind, können keine Vorgänge eingefügt, ein-/ausgerückt oder verschoben werden; Termine, Dauer, Firma, Gewerk und „erledigt“ bleiben bearbeitbar.
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Vorgänge in anderes Projekt / anderen Terminplan kopieren
function CopyTasksDialog({ d, schedule, tasks, onClose, onDone }: { d: D; schedule: Schedule; tasks: Task[]; onClose: () => void; onDone: (scheduleId: string, sameProject: boolean) => void }) {
  const { projects } = useProjects();
  const [pid, setPid] = useState(d.project!.id);
  const [scheds, setScheds] = useState<Schedule[]>([]);
  const [target, setTarget] = useState<string>('__new');
  const [name, setName] = useState(schedule.name);
  const [keepCompany, setKeepCompany] = useState(true);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    ldb.records
      .where('projectId')
      .equals(pid)
      .toArray()
      .then((recs: AnyRecord[]) => {
        const list = recs.filter((r) => r.type === 'schedule' && !r.deleted).map((r) => normalizeRecord(r) as Schedule);
        setScheds(list);
        setTarget(list.find((x) => x.id !== schedule.id)?.id || '__new');
      });
  }, [pid]);
  const run = async () => {
    setBusy('Kopiere …');
    try {
      let sid = target;
      if (sid === '__new') sid = await save<Schedule>('schedule', null, { name: name.trim() || schedule.name, start: schedule.start, calendar: schedule.calendar }, pid);
      const existing = (await ldb.records.where('projectId').equals(pid).toArray()).filter((r: AnyRecord) => r.type === 'task' && !r.deleted && (r as Task).scheduleId === sid) as Task[];
      let sort = existing.reduce((m, t) => Math.max(m, t.sort || 0), 0);
      const minLevel = Math.min(...tasks.map((t) => t.level));
      const map = new Map(tasks.map((t) => [t.id, crypto.randomUUID()]));
      for (const t of tasks) {
        const { id, rev, createdAt, updatedAt, updatedBy, createdBy, projectId, scheduleId, baseline, msUid, ...rest } = t as any;
        sort += 10;
        await save<Task>(
          'task',
          map.get(t.id)!,
          {
            ...rest,
            scheduleId: sid,
            sort,
            level: t.level - minLevel + 1,
            baseline: null,
            companyId: keepCompany ? t.companyId || null : null,
            preds: t.preds.filter((l) => map.has(l.taskId)).map((l) => ({ ...l, taskId: map.get(l.taskId)! })),
          },
          pid,
        );
      }
      alert(`${tasks.length} Vorgänge kopiert.${pid !== d.project!.id ? ' Sie sind im Zielprojekt unter „05 Terminplan“ zu finden.' : ''}`);
      onDone(sid, pid === d.project!.id);
    } catch (e: any) {
      alert('Kopieren fehlgeschlagen: ' + (e.message || e));
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal
      title={`${tasks.length} Vorgänge kopieren`}
      onClose={onClose}
      actions={
        <>
          {busy && <span className="badge orange">{busy}</span>}
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!!busy || (target === schedule.id && pid === d.project!.id && false)} onClick={run}>
            Kopieren
          </button>
        </>
      }
    >
      <label className="f">
        Zielprojekt
        <select value={pid} onChange={(e) => setPid(e.target.value)}>
          {projects
            .filter((x) => !x.archived || x.id === d.project!.id)
            .map((x) => (
              <option key={x.id} value={x.id}>
                {x.number ? x.number + ' ' : ''}
                {x.name}
                {x.id === d.project!.id ? ' (dieses Projekt)' : ''}
              </option>
            ))}
        </select>
      </label>
      <label className="f">
        Ziel-Terminplan
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          {scheds.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
              {x.id === schedule.id ? ' (dieser – Vorgänge werden angehängt)' : ''}
            </option>
          ))}
          <option value="__new">+ Neuer Terminplan …</option>
        </select>
      </label>
      {target === '__new' && (
        <label className="f">
          Bezeichnung des neuen Terminplans
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={keepCompany} onChange={(e) => setKeepCompany(e.target.checked)} /> Firmen übernehmen
      </label>
      <div className="small muted" style={{ marginTop: 6 }}>
        Kopiert werden die ausgewählten Vorgänge samt Untervorgängen, Dauer, Gewerk, Notizen, Formatierung und die Verknüpfungen untereinander. Der Basisplan wird nicht übernommen; die Vorgänge werden am Ende des Ziel-Terminplans angefügt.
      </div>
    </Modal>
  );
}
