// Terminplan: Arbeitskalender (österr. Feiertage, Weihnachtspause), Terminberechnung
// (Vorwärts-/Rückwärtsrechnung, Puffer, kritischer Weg) und Austausch mit MS Project (XML).
import type { Schedule, ScheduleCalendar, ScheduleDisplay, Task, TaskLink, LinkType, TaskConstraint } from './model';

// ---------------------------------------------------------------- Datum
const DAY = 86400000;
const pad = (n: number) => String(n).padStart(2, '0');
const fmtD = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
export const isoOf = (t: number) => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
export const tOf = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
export const addDays = (iso: string, n: number) => isoOf(tOf(iso) + n * DAY);
/** 1 = Montag … 7 = Sonntag */
export const weekday = (iso: string) => ((new Date(tOf(iso)).getUTCDay() + 6) % 7) + 1;
export const daysBetween = (a: string, b: string) => Math.round((tOf(b) - tOf(a)) / DAY);

export const DEFAULT_CALENDAR: ScheduleCalendar = {
  workdays: [1, 2, 3, 4, 5],
  holidaysAT: true,
  xmas: true,
  xmasFrom: '24.12',
  xmasTo: '06.01',
  free: [],
  extraWork: [],
};

export function normalizeCalendar(c?: Partial<ScheduleCalendar> | null): ScheduleCalendar {
  return { ...DEFAULT_CALENDAR, ...(c || {}), free: c?.free || [], extraWork: c?.extraWork || [], workdays: c?.workdays?.length ? c.workdays : [1, 2, 3, 4, 5] };
}

function easter(y: number) {
  const a = y % 19,
    b = Math.floor(y / 100),
    c = y % 100,
    d = Math.floor(b / 4),
    e = b % 4,
    f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3),
    h = (19 * a + b - d - g + 15) % 30,
    i = Math.floor(c / 4),
    k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7,
    m = Math.floor((a + 11 * h + 22 * l) / 451),
    month = Math.floor((h + l - 7 * m + 114) / 31),
    day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${pad(month)}-${pad(day)}`;
}

/** Gesetzliche Feiertage in Österreich */
export function holidaysAT(y: number): { date: string; name: string }[] {
  const e = easter(y);
  return [
    { date: `${y}-01-01`, name: 'Neujahr' },
    { date: `${y}-01-06`, name: 'Heilige Drei Könige' },
    { date: addDays(e, 1), name: 'Ostermontag' },
    { date: `${y}-05-01`, name: 'Staatsfeiertag' },
    { date: addDays(e, 39), name: 'Christi Himmelfahrt' },
    { date: addDays(e, 50), name: 'Pfingstmontag' },
    { date: addDays(e, 60), name: 'Fronleichnam' },
    { date: `${y}-08-15`, name: 'Mariä Himmelfahrt' },
    { date: `${y}-10-26`, name: 'Nationalfeiertag' },
    { date: `${y}-11-01`, name: 'Allerheiligen' },
    { date: `${y}-12-08`, name: 'Mariä Empfängnis' },
    { date: `${y}-12-25`, name: 'Christtag' },
    { date: `${y}-12-26`, name: 'Stefanitag' },
  ];
}

const ddmm = (s: string) => {
  const m = /^(\d{1,2})\.(\d{1,2})/.exec(s || '');
  return m ? [+m[2], +m[1]] : null;
};

/** Arbeitskalender: Arbeitstage werden fortlaufend nummeriert (Index), damit gerechnet werden kann. */
export class WorkCal {
  cfg: ScheduleCalendar;
  private free = new Map<string, string>();
  private extra: Set<string>;
  private years = new Set<number>();
  days: string[] = [];
  private index = new Map<string, number>();
  constructor(cfg: ScheduleCalendar, from: string, to: string) {
    this.cfg = normalizeCalendar(cfg);
    this.extra = new Set(this.cfg.extraWork);
    for (const f of this.cfg.free) {
      if (!f.from) continue;
      const end = f.to && f.to >= f.from ? f.to : f.from;
      for (let d = f.from; d <= end; d = addDays(d, 1)) this.free.set(d, f.label || 'arbeitsfrei');
    }
    this.build(addDays(from, -400), addDays(to, 800));
  }
  private ensureYear(y: number) {
    if (this.years.has(y)) return;
    this.years.add(y);
    const c = this.cfg;
    if (c.holidaysAT) for (const h of holidaysAT(y)) if (!this.free.has(h.date)) this.free.set(h.date, h.name);
    if (c.xmas) {
      const a = ddmm(c.xmasFrom),
        b = ddmm(c.xmasTo);
      if (a && b) {
        // Pause, die in diesem Jahr beginnt (z.B. 24.12.–06.01. des Folgejahres)
        const from = `${y}-${pad(a[0])}-${pad(a[1])}`;
        const toY = b[0] < a[0] || (b[0] === a[0] && b[1] < a[1]) ? y + 1 : y;
        const to = `${toY}-${pad(b[0])}-${pad(b[1])}`;
        for (let d = from; d <= to; d = addDays(d, 1)) if (!this.free.has(d)) this.free.set(d, 'Weihnachtspause');
      }
    }
  }
  private build(from: string, to: string) {
    for (let y = +from.slice(0, 4) - 1; y <= +to.slice(0, 4); y++) this.ensureYear(y);
    const days: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) if (this.isWorkRaw(d)) days.push(d);
    this.days = days;
    this.index = new Map(days.map((d, i) => [d, i]));
  }
  private isWorkRaw(d: string) {
    if (this.extra.has(d)) return true;
    if (this.free.has(d)) return false;
    return this.cfg.workdays.includes(weekday(d));
  }
  /** Name des freien Tages (Feiertag, Weihnachtspause, Betriebsurlaub, Wochenende) oder '' */
  freeName(d: string) {
    this.ensureYear(+d.slice(0, 4));
    if (this.extra.has(d)) return '';
    return this.free.get(d) || (this.cfg.workdays.includes(weekday(d)) ? '' : 'Wochenende');
  }
  isWork(d: string) {
    if (d < this.days[0] || d > this.days[this.days.length - 1]) {
      this.ensureYear(+d.slice(0, 4));
      return this.isWorkRaw(d);
    }
    return this.index.has(d);
  }
  private ensureRange(d: string) {
    // nur nach hinten erweitern, damit die Indizes stabil bleiben
    if (d > this.days[this.days.length - 1]) this.build(this.days[0], addDays(d, 800));
  }
  /** erster Arbeitstag >= d */
  ceil(d: string): number {
    this.ensureRange(d);
    let lo = 0,
      hi = this.days.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.days[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  /** letzter Arbeitstag <= d */
  floor(d: string): number {
    const c = this.ceil(d);
    return this.days[c] === d ? c : c - 1;
  }
  date(i: number): string {
    if (i < 0) return addDays(this.days[0], i); // nur Anzeige (theoretisch)
    while (i >= this.days.length) this.ensureRange(addDays(this.days[this.days.length - 1], 400));
    return this.days[i];
  }
  /** Anzahl Arbeitstage von a bis b (beide einschließlich) */
  workdaysIncl(a: string, b: string) {
    return Math.max(0, this.floor(b) - this.ceil(a) + 1);
  }
}

// ---------------------------------------------------------------- Berechnung
export interface TaskCalc {
  id: string;
  row: number; // laufende Nummer (wie "Nr." in MS Project)
  level: number;
  parentId: string | null;
  summary: boolean;
  /** Arbeitstag-Index Anfang (einschließlich) / Ende (ausschließlich) */
  s: number;
  f: number;
  start: string;
  finish: string;
  /** angezeigte Dauer (Arbeitstage bzw. fortlaufende Tage) */
  duration: number;
  unit: 'd' | 'ed';
  milestone: boolean;
  /** Meilenstein liegt am Tagesbeginn (z.B. durch Termin-Einschränkung) statt am Ende des Vortags */
  msAtStart?: boolean;
  percent: number;
  float: number;
  critical: boolean;
  /** Abweichung zum Basisplan (Arbeitstage, + = später) */
  variance: number | null;
  warning?: string;
  inactive?: boolean;
}

export interface ScheduleCalc {
  list: TaskCalc[];
  map: Map<string, TaskCalc>;
  cal: WorkCal;
  start: string;
  finish: string;
  warnings: string[];
}

export const LINK_DE: Record<LinkType, string> = { FS: 'EA', SS: 'AA', FF: 'EE', SF: 'AE' };
export const LINK_LABEL: Record<LinkType, string> = { FS: 'Ende–Anfang (EA)', SS: 'Anfang–Anfang (AA)', FF: 'Ende–Ende (EE)', SF: 'Anfang–Ende (AE)' };
const DE_LINK: Record<string, LinkType> = { EA: 'FS', AA: 'SS', EE: 'FF', AE: 'SF', FS: 'FS', SS: 'SS', FF: 'FF', SF: 'SF' };

export function sortTasks(tasks: Task[]) {
  return [...tasks].sort((a, b) => a.sort - b.sort || (a.createdAt || '').localeCompare(b.createdAt || ''));
}

/** Gliederung: Eltern und Kinder anhand Reihenfolge + Ebene */
export function outline(sorted: Task[]) {
  const parent = new Map<string, string | null>();
  const children = new Map<string, string[]>();
  const stack: Task[] = [];
  for (const t of sorted) {
    while (stack.length && stack[stack.length - 1].level >= t.level) stack.pop();
    const p = stack[stack.length - 1];
    parent.set(t.id, p ? p.id : null);
    if (p) children.set(p.id, [...(children.get(p.id) || []), t.id]);
    stack.push(t);
  }
  return { parent, children };
}

export function computeSchedule(schedule: Pick<Schedule, 'start' | 'calendar'>, tasksIn: Task[]): ScheduleCalc {
  const sorted = sortTasks(tasksIn);
  const { parent, children } = outline(sorted);
  const byId = new Map(sorted.map((t) => [t.id, t]));
  const start = schedule.start || sorted.map((t) => t.constraint?.date || t.manualStart || '').filter(Boolean).sort()[0] || new Date().toISOString().slice(0, 10);
  const minDate = [start, ...sorted.flatMap((t) => [t.constraint?.date, t.manualStart, t.baseline?.start])].filter(Boolean).sort()[0] as string;
  const cal = new WorkCal(normalizeCalendar(schedule.calendar), minDate, addDays(start, 3 * 365));
  const warnings: string[] = [];
  const isSummary = (id: string) => (children.get(id)?.length || 0) > 0;
  const leavesCache = new Map<string, string[]>();
  const leaves = (id: string): string[] => {
    if (leavesCache.has(id)) return leavesCache.get(id)!;
    const ch = children.get(id);
    const r = ch?.length ? ch.flatMap(leaves) : [id];
    leavesCache.set(id, r);
    return r;
  };
  const active = (id: string) => !byId.get(id)?.inactive;
  const leafIds = sorted.filter((t) => !isSummary(t.id)).map((t) => t.id);

  // Verknüpfungen auf Einzelvorgänge auflösen (Sammelvorgänge geben ihre Verknüpfungen an alle Untervorgänge weiter)
  type Edge = { from: string; to: string; type: LinkType; lag: number; unit: 'd' | 'ed' };
  const edges: Edge[] = [];
  const seen = new Set<string>();
  for (const t of sorted) {
    if (!active(t.id)) continue;
    for (const l of t.preds || []) {
      if (!byId.has(l.taskId) || !active(l.taskId) || l.taskId === t.id) continue;
      // Verknüpfung zwischen Sammelvorgang und eigenem Untervorgang ignorieren
      let p = parent.get(t.id);
      let inside = false;
      while (p) {
        if (p === l.taskId) inside = true;
        p = parent.get(p) ?? null;
      }
      if (inside || leaves(l.taskId).includes(t.id)) continue;
      for (const a of leaves(l.taskId))
        for (const b of leaves(t.id)) {
          if (a === b || !active(a) || !active(b)) continue;
          const k = `${a}>${b}>${l.type}>${l.lag}>${l.lagUnit}`;
          if (seen.has(k)) continue;
          seen.add(k);
          edges.push({ from: a, to: b, type: l.type, lag: l.lag || 0, unit: l.lagUnit || 'd' });
        }
    }
  }
  const inE = new Map<string, Edge[]>();
  const outE = new Map<string, Edge[]>();
  for (const e of edges) {
    inE.set(e.to, [...(inE.get(e.to) || []), e]);
    outE.set(e.from, [...(outE.get(e.from) || []), e]);
  }

  // Einschränkungen von Sammelvorgängen gelten auch für ihre Untervorgänge
  const ancestorsConstraints = (id: string) => {
    const out: TaskConstraint[] = [];
    let p = parent.get(id);
    while (p) {
      const c = byId.get(p)!.constraint;
      if (c && c.date && (c.type === 'SNET' || c.type === 'MSO')) out.push({ type: 'SNET', date: c.date });
      p = parent.get(p) ?? null;
    }
    return out;
  };

  const lagApply = (anchor: number, lag: number, unit: 'd' | 'ed') => (unit === 'ed' && lag ? cal.ceil(addDays(cal.date(anchor), lag)) : anchor + lag);
  const fin = (t: Task, s: number) => {
    if (t.milestone) return s;
    const d = Math.max(1, Math.round(t.duration || 0));
    if (t.durationUnit === 'ed') return cal.floor(addDays(cal.date(s), d - 1)) + 1;
    return s + d;
  };
  const span = (t: Task, s: number) => fin(t, s) - s;

  const S = new Map<string, number>();
  const F = new Map<string, number>();
  const W = new Map<string, string>();
  const startIdx = cal.ceil(start);

  // Topologische Reihenfolge (Kahn)
  const indeg = new Map(leafIds.map((id) => [id, 0]));
  for (const e of edges) indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  const queue = leafIds.filter((id) => !indeg.get(id));
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of outE.get(id) || []) {
      indeg.set(e.to, indeg.get(e.to)! - 1);
      if (indeg.get(e.to) === 0) queue.push(e.to);
    }
  }
  if (order.length < leafIds.length) {
    const rest = leafIds.filter((id) => !order.includes(id));
    for (const id of rest) W.set(id, 'Zirkelbezug in den Verknüpfungen');
    warnings.push(`Zirkelbezug: ${rest.length} Vorgänge verweisen im Kreis aufeinander – bitte Vorgänger prüfen.`);
    order.push(...rest);
  }

  // Vorwärtsrechnung
  // Meilensteine liegen auf einer Grenze zwischen zwei Arbeitstagen. MSA merkt sich, ob die Grenze
  // vom Tagesbeginn (Projektanfang, Anfangstermin, AA) oder vom Tagesende (Vorgänger-Ende) bestimmt wird.
  const MSA = new Map<string, boolean>();
  for (const id of order) {
    const t = byId.get(id)!;
    const ms = !!t.milestone;
    const dGuess = ms ? 0 : t.durationUnit === 'ed' ? Math.max(1, Math.round((t.duration * 5) / 7)) : Math.max(1, Math.round(t.duration || 0));
    let s = startIdx;
    let atStart = true;
    const cand = (v: number, startLike: boolean) => {
      if (v > s || (v === s && !startLike && !atStart)) {
        s = v;
        atStart = startLike;
      } else if (v === s && startLike) atStart = true;
    };
    if (t.mode === 'manual' && t.manualStart) {
      s = cal.ceil(t.manualStart);
    } else {
      if (t.inactive && t.constraint?.date) s = cal.ceil(t.constraint.date);
      for (const c of [...ancestorsConstraints(id), ...(t.constraint ? [t.constraint] : [])]) {
        if (!c.date) continue;
        if (c.type === 'SNET') cand(cal.ceil(c.date), true);
        if (c.type === 'FNET') cand(cal.floor(c.date) + 1 - dGuess, false);
      }
      for (const e of inE.get(id) || []) {
        if (!S.has(e.from)) continue;
        const ps = S.get(e.from)!,
          pf = F.get(e.from)!;
        if (e.type === 'FS') cand(lagApply(pf, e.lag, e.unit), false);
        else if (e.type === 'SS') cand(lagApply(ps, e.lag, e.unit), true);
        else if (e.type === 'FF') cand(lagApply(pf, e.lag, e.unit) - dGuess, false);
        else cand(lagApply(ps, e.lag, e.unit) - dGuess, true);
      }
      const c = t.constraint;
      if (c?.date && c.type === 'MSO') {
        s = cal.ceil(c.date);
        atStart = true;
      }
      if (c?.date && c.type === 'MFO') {
        s = cal.floor(c.date) + 1 - dGuess;
        atStart = false;
      }
      if (s < 0) s = 0;
    }
    S.set(id, s);
    F.set(id, fin(t, s));
    MSA.set(id, atStart);
  }

  // Rückwärtsrechnung → Puffer, kritischer Weg
  const activeLeaves = order.filter(active);
  const projEnd = Math.max(startIdx, ...activeLeaves.map((id) => F.get(id)!));
  const LF = new Map<string, number>();
  for (const id of [...order].reverse()) {
    const t = byId.get(id)!;
    const sp = F.get(id)! - S.get(id)!;
    let lf = projEnd;
    for (const e of outE.get(id) || []) {
      const us = S.get(e.to)!,
        uf = F.get(e.to)!;
      const ulf = LF.get(e.to) ?? projEnd;
      const uls = ulf - (uf - us);
      // Abstand in Arbeitstagen am berechneten Stand
      const lagIdx = (anchor: number) => lagApply(anchor, e.lag, e.unit) - anchor;
      if (e.type === 'FS') lf = Math.min(lf, uls - lagIdx(F.get(id)!));
      else if (e.type === 'SS') lf = Math.min(lf, uls - lagIdx(S.get(id)!) + sp);
      else if (e.type === 'FF') lf = Math.min(lf, ulf - lagIdx(F.get(id)!));
      else lf = Math.min(lf, ulf - lagIdx(S.get(id)!) + sp);
    }
    const c = t.constraint;
    if (c?.date && (c.type === 'FNLT' || c.type === 'MFO')) lf = Math.min(lf, cal.floor(c.date) + 1);
    if (c?.date && (c.type === 'SNLT' || c.type === 'MSO')) lf = Math.min(lf, cal.ceil(c.date) + (t.milestone ? 1 : 0) + sp);
    if (t.deadline) lf = Math.min(lf, cal.floor(t.deadline) + 1);
    LF.set(id, lf);
  }
  // "So spät wie möglich"
  for (const id of order) {
    const t = byId.get(id)!;
    if (t.constraint?.type === 'ALAP' && t.mode !== 'manual') {
      const sp = F.get(id)! - S.get(id)!;
      const ls = LF.get(id)! - sp;
      if (ls > S.get(id)!) {
        S.set(id, ls);
        F.set(id, fin(t, ls));
      }
    }
  }

  // Ergebnis je Vorgang
  const list: TaskCalc[] = [];
  const map = new Map<string, TaskCalc>();
  sorted.forEach((t, i) => {
    const c: TaskCalc = {
      id: t.id,
      row: i + 1,
      level: t.level,
      parentId: parent.get(t.id) ?? null,
      summary: isSummary(t.id),
      s: 0,
      f: 0,
      start: '',
      finish: '',
      duration: 0,
      unit: t.durationUnit === 'ed' ? 'ed' : 'd',
      milestone: !!t.milestone,
      percent: t.percent || 0,
      float: 0,
      critical: false,
      variance: null,
      inactive: !!t.inactive,
      warning: W.get(t.id),
    };
    if (!c.summary) {
      c.s = S.get(t.id)!;
      c.f = F.get(t.id)!;
      c.msAtStart = c.milestone && (MSA.get(t.id) ?? true);
      c.start = c.milestone && !c.msAtStart ? cal.date(c.s - 1) : cal.date(c.s);
      c.finish = c.milestone ? c.start : t.durationUnit === 'ed' ? addDays(c.start, Math.max(1, Math.round(t.duration)) - 1) : cal.date(c.f - 1);
      c.duration = c.milestone ? 0 : Math.max(1, Math.round(t.duration || 0));
      c.float = t.inactive ? 0 : LF.get(t.id)! - c.f;
      c.critical = !t.inactive && c.float <= 0;
      const ct = t.constraint;
      const late = (d: string) => cal.floor(c.finish) - cal.floor(d);
      if (!t.inactive && ct?.date && (ct.type === 'FNLT' || ct.type === 'MFO') && c.finish > ct.date)
        c.warning = c.warning || `${CONSTRAINT_LABEL[ct.type]} ${fmtD(ct.date)} nicht eingehalten (${late(ct.date)} AT später)`;
      if (!t.inactive && ct?.date && ct.type === 'SNLT' && c.start > ct.date) c.warning = c.warning || `${CONSTRAINT_LABEL[ct.type]} ${fmtD(ct.date)} nicht eingehalten`;
      if (!t.inactive && t.deadline && c.finish > t.deadline) c.warning = c.warning || `Stichtag ${fmtD(t.deadline)} überschritten (${late(t.deadline)} AT)`;
      if (t.constraint?.date && (t.constraint.type === 'MSO' || t.constraint.type === 'MFO')) {
        for (const e of inE.get(t.id) || []) {
          const pf = F.get(e.from)!;
          if (e.type === 'FS' && lagApply(pf, e.lag, e.unit) > c.s) c.warning = 'Fixtermin liegt vor dem Ende des Vorgängers';
        }
      }
    }
    list.push(c);
    map.set(t.id, c);
  });
  // Sammelvorgänge von unten nach oben
  for (const c of [...list].reverse()) {
    if (!c.summary) continue;
    const ch = (children.get(c.id) || []).map((id) => map.get(id)!).filter((x) => !x.inactive);
    if (!ch.length) continue;
    c.s = Math.min(...ch.map((x) => x.s - (x.milestone && !x.msAtStart ? 1 : 0)));
    c.f = Math.max(...ch.map((x) => x.f));
    c.start = ch.map((x) => x.start).sort()[0];
    c.finish = ch.map((x) => x.finish).sort().reverse()[0];
    c.duration = Math.max(0, c.f - c.s);
    c.float = Math.min(...ch.map((x) => x.float));
    c.critical = ch.some((x) => x.critical);
    const w = ch.reduce((n, x) => n + Math.max(1, x.duration), 0);
    c.percent = Math.round(ch.reduce((n, x) => n + x.percent * Math.max(1, x.duration), 0) / (w || 1));
  }
  // Basisplan-Abweichung
  for (const t of sorted) {
    const c = map.get(t.id)!;
    if (t.baseline?.finish && c.finish) c.variance = cal.floor(c.finish) - cal.floor(t.baseline.finish);
  }
  const act = list.filter((c) => !c.inactive && c.start);
  return {
    list,
    map,
    cal,
    start: act.map((c) => c.start).sort()[0] || start,
    finish: act.map((c) => c.finish).sort().reverse()[0] || start,
    warnings,
  };
}

// ---------------------------------------------------------------- Eingaben (Dauer, Vorgänger)
export function fmtDuration(d: number, unit: 'd' | 'ed' = 'd') {
  const n = String(Math.round(d * 100) / 100).replace('.', ',');
  return `${n} ${unit === 'ed' ? 'fT' : d === 1 ? 'Tag' : 'Tage'}`;
}

/** "5", "5 T", "3 W", "10 fT", "0" → { duration, unit } */
export function parseDuration(s: string): { duration: number; unit: 'd' | 'ed' } | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(f\s*t(?:ag(?:e)?)?|ft|e?d|t(?:ag(?:e)?)?|at|f?\s*w(?:o(?:chen?)?)?|e?w|m(?:on(?:ate?)?)?|fm)?\s*$/i.exec(s);
  if (!m) return null;
  const v = parseFloat(m[1].replace(',', '.'));
  const u = (m[2] || 't').toLowerCase().replace(/\s+/g, '');
  if (/^(ft|ftag|ftage|ed)$/.test(u)) return { duration: Math.round(v), unit: 'ed' };
  if (/^(fw|fwo|fwoche|fwochen|ew)$/.test(u)) return { duration: Math.round(v * 7), unit: 'ed' };
  if (/^w/.test(u)) return { duration: Math.round(v * 5), unit: 'd' };
  if (u === 'fm') return { duration: Math.round(v * 30), unit: 'ed' };
  if (/^m/.test(u)) return { duration: Math.round(v * 20), unit: 'd' };
  return { duration: Math.round(v), unit: 'd' };
}

export function fmtLink(l: TaskLink, row: number) {
  const lag = l.lag ? `${l.lag > 0 ? '+' : ''}${l.lag}${l.lagUnit === 'ed' ? 'fT' : 'T'}` : '';
  return `${row}${l.type !== 'FS' || lag ? LINK_DE[l.type] : ''}${lag}`;
}

export function fmtPreds(preds: TaskLink[], rowOf: (id: string) => number | undefined) {
  return (preds || [])
    .map((l) => {
      const r = rowOf(l.taskId);
      return r ? fmtLink(l, r) : null;
    })
    .filter(Boolean)
    .join('; ');
}

/** "3; 5EA+2T; 7AA; 9EE-1fT" → Verknüpfungen (Zeilennummern über idOfRow) */
export function parsePreds(text: string, idOfRow: (row: number) => string | undefined): { links: TaskLink[]; errors: string[] } {
  const links: TaskLink[] = [];
  const errors: string[] = [];
  for (const raw of text.split(/[;,]/).map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d+)\s*(EA|AA|EE|AE|FS|SS|FF|SF)?\s*(?:([+-])\s*(\d+(?:[.,]\d+)?)\s*(f\s*t(?:ag(?:e)?)?|ft|ed|e?w|fw(?:o)?|t(?:ag(?:e)?)?|at|d|w(?:o)?)?)?$/i.exec(raw);
    if (!m) {
      errors.push(`„${raw}“ nicht verständlich`);
      continue;
    }
    const id = idOfRow(+m[1]);
    if (!id) {
      errors.push(`Vorgang Nr. ${m[1]} gibt es nicht`);
      continue;
    }
    let lag = m[4] ? parseFloat(m[4].replace(',', '.')) : 0;
    let lagUnit: 'd' | 'ed' = 'd';
    const u = (m[5] || '').toLowerCase().replace(/\s+/g, '');
    if (/^(ft|ftag|ftage|ed)$/.test(u)) lagUnit = 'ed';
    else if (/^(fw|fwo|ew)$/.test(u)) {
      lagUnit = 'ed';
      lag *= 7;
    } else if (/^w/.test(u)) lag *= 5;
    if (m[3] === '-') lag = -lag;
    const type = DE_LINK[(m[2] || 'EA').toUpperCase()];
    if (links.some((l) => l.taskId === id)) continue;
    links.push({ taskId: id, type, lag: Math.round(lag), lagUnit });
  }
  return { links, errors };
}

export const CONSTRAINT_LABEL: Record<TaskConstraint['type'], string> = {
  ASAP: 'So früh wie möglich',
  ALAP: 'So spät wie möglich',
  SNET: 'Anfang nicht früher als',
  SNLT: 'Anfang nicht später als',
  FNET: 'Ende nicht früher als',
  FNLT: 'Ende nicht später als',
  MSO: 'Muss anfangen am',
  MFO: 'Muss enden am',
};

// ---------------------------------------------------------------- MS Project XML
type XNode = { n: string; c: XNode[]; t: string };

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&amp;/g, '&');

/** kleiner XML-Leser (MS-Project-XML ist einfach aufgebaut; Namensräume werden ignoriert) */
export function parseXml(xml: string): XNode {
  const root: XNode = { n: '#root', c: [], t: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[^>]*?)?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.t += m[1];
    else if (m[2]) {
      if (stack.length > 1) stack.pop();
    } else if (m[3]) {
      const node: XNode = { n: m[3].replace(/^.*:/, ''), c: [], t: '' };
      top.c.push(node);
      if (!m[5] && !/\/\s*$/.test(m[4] || '')) stack.push(node);
    } else if (m[6] !== undefined) top.t += decode(m[6]);
  }
  return root;
}
const kid = (n: XNode | undefined, name: string) => n?.c.find((x) => x.n === name);
const kids = (n: XNode | undefined, name: string) => (n ? n.c.filter((x) => x.n === name) : []);
const txt = (n: XNode | undefined, name: string) => {
  const k = kid(n, name);
  return k ? k.t.trim() : '';
};

const ELAPSED = new Set([4, 6, 8, 10, 12, 20, 36, 38, 40, 42, 44, 52]);
function durHours(s: string) {
  const m = /^-?P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s.trim());
  if (!m) return 0;
  const h = (+(m[1] || 0)) * 24 + +(m[2] || 0) + +(m[3] || 0) / 60 + +(m[4] || 0) / 3600;
  return s.trim().startsWith('-') ? -h : h;
}

export interface MspTask {
  uid: string;
  name: string;
  level: number;
  wbs: string;
  duration: number;
  unit: 'd' | 'ed';
  milestone: boolean;
  summary: boolean;
  manual: boolean;
  active: boolean;
  start: string;
  finish: string;
  percent: number;
  constraint: TaskConstraint | null;
  deadline: string | null;
  notes: string;
  preds: { uid: string; type: LinkType; lag: number; lagUnit: 'd' | 'ed' }[];
  baseline: { start: string; finish: string; duration: number } | null;
  fields: Record<string, string>;
  resources: string[];
}

export interface MspImport {
  name: string;
  start: string;
  statusDate: string | null;
  calendar: { workdays: number[]; free: { from: string; to: string; label: string }[]; extraWork: string[]; name: string } | null;
  tasks: MspTask[];
  warnings: string[];
}

const CT: Record<string, TaskConstraint['type']> = { '0': 'ASAP', '1': 'ALAP', '2': 'MSO', '3': 'MFO', '4': 'SNET', '5': 'SNLT', '6': 'FNET', '7': 'FNLT' };
const LT: Record<string, LinkType> = { '0': 'FF', '1': 'FS', '2': 'SF', '3': 'SS' };

export function importMspXml(xml: string): MspImport {
  const root = parseXml(xml);
  const proj = kid(root, 'Project');
  if (!proj) throw new Error('Keine MS-Project-XML-Datei (Element <Project> fehlt). Bitte in MS Project „Speichern unter → XML-Format“ wählen.');
  const warnings: string[] = [];
  const minPerDay = +(txt(proj, 'MinutesPerDay') || 480) || 480;
  const hPerDay = minPerDay / 60;
  const d10 = (s: string) => (s ? s.slice(0, 10) : '');

  // Kalender
  const cals = kids(kid(proj, 'Calendars'), 'Calendar');
  const calUid = txt(proj, 'CalendarUID') || '1';
  const pc = cals.find((c) => txt(c, 'UID') === calUid) || cals.find((c) => txt(c, 'IsBaseCalendar') === '1');
  let calendar: MspImport['calendar'] = null;
  if (pc) {
    const workdays: number[] = [];
    const free: { from: string; to: string; label: string }[] = [];
    const extraWork: string[] = [];
    const wds = kids(kid(pc, 'WeekDays'), 'WeekDay');
    for (const w of wds) {
      const dt = +txt(w, 'DayType');
      const working = txt(w, 'DayWorking') === '1';
      if (dt >= 1 && dt <= 7) {
        if (working) workdays.push(dt === 1 ? 7 : dt - 1);
      } else if (dt === 0) {
        // ältere Darstellung von Ausnahmen
        const tp = kid(w, 'TimePeriod');
        const from = d10(txt(tp, 'FromDate')),
          to = d10(txt(tp, 'ToDate'));
        if (from) {
          if (working) for (let d = from; d <= (to || from); d = addDays(d, 1)) extraWork.push(d);
          else free.push({ from, to: to || from, label: 'Ausnahme (MS Project)' });
        }
      }
    }
    for (const ex of kids(kid(pc, 'Exceptions'), 'Exception')) {
      const tp = kid(ex, 'TimePeriod');
      const from = d10(txt(tp, 'FromDate')),
        to = d10(txt(tp, 'ToDate'));
      if (!from) continue;
      const occ = +(txt(ex, 'Occurrences') || 1);
      const type = txt(ex, 'Type');
      const name = txt(ex, 'Name') || 'Ausnahme (MS Project)';
      if (txt(ex, 'DayWorking') === '1') {
        for (let d = from; d <= (to || from); d = addDays(d, 1)) extraWork.push(d);
        continue;
      }
      if (type === '1' && occ > 1) {
        // jährliche Wiederholung (z.B. Feiertag): je Jahr ein Eintrag
        for (let k = 0; k < occ; k++) {
          const f = `${+from.slice(0, 4) + k}${from.slice(4)}`;
          free.push({ from: f, to: f, label: name });
        }
      } else free.push({ from, to: to || from, label: name });
    }
    calendar = { name: txt(pc, 'Name'), workdays: workdays.length ? workdays.sort() : [1, 2, 3, 4, 5], free, extraWork };
  }

  // Zusatzfelder (Text1 … mit Alias)
  const ext = new Map<string, string>();
  for (const ea of kids(kid(proj, 'ExtendedAttributes'), 'ExtendedAttribute')) ext.set(txt(ea, 'FieldID'), txt(ea, 'Alias') || txt(ea, 'FieldName'));

  // Ressourcen und Zuordnungen
  const resName = new Map<string, string>();
  for (const r of kids(kid(proj, 'Resources'), 'Resource')) if (txt(r, 'Name')) resName.set(txt(r, 'UID'), txt(r, 'Name'));
  const resOf = new Map<string, string[]>();
  for (const a of kids(kid(proj, 'Assignments'), 'Assignment')) {
    const n = resName.get(txt(a, 'ResourceUID'));
    if (n) resOf.set(txt(a, 'TaskUID'), [...(resOf.get(txt(a, 'TaskUID')) || []), n]);
  }

  const tasks: MspTask[] = [];
  for (const t of kids(kid(proj, 'Tasks'), 'Task')) {
    const level = +(txt(t, 'OutlineLevel') || 1);
    if (txt(t, 'IsNull') === '1') continue;
    if (level === 0 || txt(t, 'UID') === '0') continue; // Projektsammelvorgang
    const fmt = +(txt(t, 'DurationFormat') || 7);
    const elapsed = ELAPSED.has(fmt);
    const hours = durHours(txt(t, 'Duration') || 'PT0H0M0S');
    let duration = elapsed ? hours / 24 : hours / hPerDay;
    duration = Math.round(duration * 100) / 100;
    if (duration % 1 && duration > 0) {
      warnings.push(`„${txt(t, 'Name')}“: Dauer ${String(duration).replace('.', ',')} Tage auf ganze Tage gerundet`);
      duration = Math.max(1, Math.round(duration));
    }
    const milestone = txt(t, 'Milestone') === '1' || (duration === 0 && txt(t, 'Summary') !== '1');
    const preds: MspTask['preds'] = [];
    for (const pl of kids(t, 'PredecessorLink')) {
      if (txt(pl, 'CrossProject') === '1') {
        warnings.push(`„${txt(t, 'Name')}“: Verknüpfung zu einem anderen Projekt nicht übernommen`);
        continue;
      }
      const lf = +(txt(pl, 'LagFormat') || 7);
      const raw = +(txt(pl, 'LinkLag') || 0); // Zehntelminuten
      let lag = 0;
      let lagUnit: 'd' | 'ed' = 'd';
      if (lf === 19 || lf === 20 || lf === 51 || lf === 52) {
        warnings.push(`„${txt(t, 'Name')}“: Prozent-Abstand bei Verknüpfung nicht unterstützt (als 0 übernommen)`);
      } else if (ELAPSED.has(lf)) {
        lag = Math.round(raw / 10 / 1440);
        lagUnit = 'ed';
      } else lag = Math.round(raw / 10 / minPerDay);
      preds.push({ uid: txt(pl, 'PredecessorUID'), type: LT[txt(pl, 'Type') || '1'] || 'FS', lag, lagUnit });
    }
    const ctype = CT[txt(t, 'ConstraintType') || '0'] || 'ASAP';
    const cdate = d10(txt(t, 'ConstraintDate'));
    const bl = kids(t, 'Baseline').find((b) => (txt(b, 'Number') || '0') === '0');
    const fields: Record<string, string> = {};
    for (const ea of kids(t, 'ExtendedAttribute')) {
      const v = txt(ea, 'Value');
      if (v) fields[ext.get(txt(ea, 'FieldID')) || `Feld ${txt(ea, 'FieldID')}`] = v;
    }
    for (const k of ['Text1', 'Text2', 'Text3', 'Contact', 'Hyperlink', 'HyperlinkAddress']) if (txt(t, k)) fields[k] = txt(t, k);
    tasks.push({
      uid: txt(t, 'UID'),
      name: txt(t, 'Name') || '(ohne Namen)',
      level,
      wbs: txt(t, 'WBS') || txt(t, 'OutlineNumber'),
      duration: milestone ? 0 : Math.max(0, duration),
      unit: elapsed ? 'ed' : 'd',
      milestone,
      summary: txt(t, 'Summary') === '1',
      manual: txt(t, 'Manual') === '1',
      active: txt(t, 'Active') !== '0',
      start: d10(txt(t, 'Start')),
      finish: d10(txt(t, 'Finish')),
      percent: +(txt(t, 'PercentComplete') || 0),
      constraint: ctype === 'ASAP' ? null : { type: ctype, date: cdate || undefined },
      deadline: d10(txt(t, 'Deadline')) || null,
      notes: txt(t, 'Notes'),
      preds,
      baseline: bl && txt(bl, 'Start') ? { start: d10(txt(bl, 'Start')), finish: d10(txt(bl, 'Finish')), duration: Math.round(durHours(txt(bl, 'Duration') || 'PT0H') / hPerDay) } : null,
      fields,
      resources: resOf.get(txt(t, 'UID')) || [],
    });
  }
  // Ebenen lückenlos machen (MS Project: Ebene 1 = oberste)
  let prev = 0;
  for (const t of tasks) {
    if (t.level > prev + 1) t.level = prev + 1;
    prev = t.level;
  }
  return {
    name: txt(proj, 'Title') || txt(proj, 'Name').replace(/\.(xml|mpp)$/i, ''),
    start: d10(txt(proj, 'StartDate')) || tasks.map((t) => t.start).filter(Boolean).sort()[0] || '',
    statusDate: d10(txt(proj, 'StatusDate')) || null,
    calendar,
    tasks,
    warnings,
  };
}

const esc = (s: string) => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const RT: Record<LinkType, number> = { FF: 0, FS: 1, SF: 2, SS: 3 };
const RCT: Record<TaskConstraint['type'], number> = { ASAP: 0, ALAP: 1, MSO: 2, MFO: 3, SNET: 4, SNLT: 5, FNET: 6, FNLT: 7 };

/** Terminplan als MS-Project-XML (in MS Project über Datei → Öffnen einlesbar) */
export function exportMspXml(opts: { title: string; schedule: Schedule; tasks: Task[]; calc: ScheduleCalc; companyName?: (id: string) => string }): string {
  const { schedule, calc } = opts;
  const sorted = sortTasks(opts.tasks);
  const uid = new Map(sorted.map((t, i) => [t.id, i + 1]));
  const dur = (d: number, ed: boolean) => `PT${Math.round(d * (ed ? 24 : 8))}H0M0S`;
  // Ausnahmen des Kalenders (zusammenhängende freie Tage an Arbeitstagen)
  const cal = calc.cal;
  const exceptions: { from: string; to: string; name: string }[] = [];
  const from = addDays(calc.start, -60),
    to = addDays(calc.finish, 400);
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const name = cal.freeName(d);
    if (!name || name === 'Wochenende') continue;
    const last = exceptions[exceptions.length - 1];
    if (last && last.name === name && daysBetween(last.to, d) <= 3 && [...Array(daysBetween(last.to, d) - 1)].every((_, k) => !cal.isWork(addDays(last.to, k + 1)))) last.to = d;
    else exceptions.push({ from: d, to: d, name });
  }
  const extra = normalizeCalendar(schedule.calendar).extraWork;
  const wd = normalizeCalendar(schedule.calendar).workdays;
  const weekDays = [1, 2, 3, 4, 5, 6, 7]
    .map((dt) => {
      const our = dt === 1 ? 7 : dt - 1;
      const w = wd.includes(our);
      return `<WeekDay><DayType>${dt}</DayType><DayWorking>${w ? 1 : 0}</DayWorking>${
        w ? '<WorkingTimes><WorkingTime><FromTime>08:00:00</FromTime><ToTime>12:00:00</ToTime></WorkingTime><WorkingTime><FromTime>13:00:00</FromTime><ToTime>17:00:00</ToTime></WorkingTime></WorkingTimes>' : ''
      }</WeekDay>`;
    })
    .join('');
  const exXml =
    exceptions
      .map(
        (e) =>
          `<Exception><EnteredByOccurrences>0</EnteredByOccurrences><TimePeriod><FromDate>${e.from}T00:00:00</FromDate><ToDate>${e.to}T23:59:00</ToDate></TimePeriod><Occurrences>1</Occurrences><Name>${esc(e.name)}</Name><Type>1</Type><DayWorking>0</DayWorking></Exception>`,
      )
      .join('') +
    extra
      .map(
        (d) =>
          `<Exception><EnteredByOccurrences>0</EnteredByOccurrences><TimePeriod><FromDate>${d}T00:00:00</FromDate><ToDate>${d}T23:59:00</ToDate></TimePeriod><Occurrences>1</Occurrences><Name>Arbeitstag</Name><Type>1</Type><DayWorking>1</DayWorking><WorkingTimes><WorkingTime><FromTime>08:00:00</FromTime><ToTime>12:00:00</ToTime></WorkingTime><WorkingTime><FromTime>13:00:00</FromTime><ToTime>17:00:00</ToTime></WorkingTime></WorkingTimes></Exception>`,
      )
      .join('');
  // Gliederungsnummern
  const counters: number[] = [];
  const outlineNo = sorted.map((t) => {
    counters.length = t.level;
    counters[t.level - 1] = (counters[t.level - 1] || 0) + 1;
    return counters.map((x) => x || 1).join('.');
  });
  const tasksXml = sorted
    .map((t, i) => {
      const c = calc.map.get(t.id)!;
      const ed = t.durationUnit === 'ed';
      const d = c.summary ? c.duration : t.milestone ? 0 : Math.max(1, Math.round(t.duration));
      const preds = (t.preds || [])
        .filter((l) => uid.has(l.taskId))
        .map(
          (l) =>
            `<PredecessorLink><PredecessorUID>${uid.get(l.taskId)}</PredecessorUID><Type>${RT[l.type]}</Type><CrossProject>0</CrossProject><LinkLag>${Math.round((l.lag || 0) * (l.lagUnit === 'ed' ? 14400 : 4800))}</LinkLag><LagFormat>${l.lagUnit === 'ed' ? 8 : 7}</LagFormat></PredecessorLink>`,
        )
        .join('');
      const company = t.companyId && opts.companyName ? opts.companyName(t.companyId) : '';
      const ct = t.constraint?.type || 'ASAP';
      return [
        '<Task>',
        `<UID>${i + 1}</UID><ID>${i + 1}</ID><Name>${esc(t.name)}</Name><Active>${t.inactive ? 0 : 1}</Active><Manual>${t.mode === 'manual' ? 1 : 0}</Manual><Type>1</Type><IsNull>0</IsNull>`,
        `<WBS>${outlineNo[i]}</WBS><OutlineNumber>${outlineNo[i]}</OutlineNumber><OutlineLevel>${t.level}</OutlineLevel>`,
        `<Start>${c.start}T08:00:00</Start><Finish>${c.finish}T${t.milestone ? '08' : '17'}:00:00</Finish>`,
        `<Duration>${dur(d, ed && !c.summary)}</Duration><DurationFormat>${ed && !c.summary ? 8 : 7}</DurationFormat>`,
        `<Milestone>${t.milestone ? 1 : 0}</Milestone><Summary>${c.summary ? 1 : 0}</Summary><Critical>${c.critical ? 1 : 0}</Critical>`,
        `<PercentComplete>${Math.round(t.percent || 0)}</PercentComplete>`,
        `<ConstraintType>${RCT[ct]}</ConstraintType>${t.constraint?.date ? `<ConstraintDate>${t.constraint.date}T${ct === 'FNET' || ct === 'FNLT' || ct === 'MFO' ? '17' : '08'}:00:00</ConstraintDate>` : ''}`,
        t.deadline ? `<Deadline>${t.deadline}T17:00:00</Deadline>` : '',
        t.mode === 'manual' && t.manualStart ? `<ManualStart>${t.manualStart}T08:00:00</ManualStart><ManualDuration>${dur(d, ed)}</ManualDuration>` : '',
        t.notes ? `<Notes>${esc(t.notes)}</Notes>` : '',
        company ? `<ExtendedAttribute><FieldID>188743731</FieldID><Value>${esc(company)}</Value></ExtendedAttribute>` : '',
        preds,
        t.baseline?.start ? `<Baseline><Number>0</Number><Start>${t.baseline.start}T08:00:00</Start><Finish>${t.baseline.finish}T17:00:00</Finish><Duration>${dur(t.baseline.duration || 0, false)}</Duration></Baseline>` : '',
        '</Task>',
      ].join('');
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project">
<SaveVersion>14</SaveVersion>
<Name>${esc(opts.title)}.xml</Name>
<Title>${esc(opts.title)}</Title>
<ScheduleFromStart>1</ScheduleFromStart>
<StartDate>${schedule.start || calc.start}T08:00:00</StartDate>
<FinishDate>${calc.finish}T17:00:00</FinishDate>
<CalendarUID>1</CalendarUID>
<DefaultStartTime>08:00:00</DefaultStartTime>
<DefaultFinishTime>17:00:00</DefaultFinishTime>
<MinutesPerDay>480</MinutesPerDay>
<MinutesPerWeek>2400</MinutesPerWeek>
<DaysPerMonth>20</DaysPerMonth>
<DurationFormat>7</DurationFormat>
<NewTasksEffortDriven>0</NewTasksEffortDriven>
<NewTasksEstimated>0</NewTasksEstimated>
${schedule.statusDate ? `<StatusDate>${schedule.statusDate}T17:00:00</StatusDate>` : ''}
<ExtendedAttributes><ExtendedAttribute><FieldID>188743731</FieldID><FieldName>Text1</FieldName><Alias>Firma</Alias></ExtendedAttribute></ExtendedAttributes>
<Calendars><Calendar><UID>1</UID><Name>Projektkalender</Name><IsBaseCalendar>1</IsBaseCalendar><IsBaselineCalendar>0</IsBaselineCalendar><BaseCalendarUID>-1</BaseCalendarUID><WeekDays>${weekDays}</WeekDays><Exceptions>${exXml}</Exceptions></Calendar></Calendars>
<Tasks>
<Task><UID>0</UID><ID>0</ID><Name>${esc(opts.title)}</Name><Type>1</Type><IsNull>0</IsNull><OutlineNumber>0</OutlineNumber><OutlineLevel>0</OutlineLevel><Summary>1</Summary><Start>${calc.start}T08:00:00</Start><Finish>${calc.finish}T17:00:00</Finish></Task>
${tasksXml}
</Tasks>
</Project>
`;
}

// ---------------------------------------------------------------- Darstellung
export const DEFAULT_DISPLAY: ScheduleDisplay = {
  fontSize: 13,
  pdfFont: 1,
  colors: { task: '#4a86c5', critical: '#e0336f', summary: '#1f2937', milestone: '#111111' },
  label: 'firma',
  byCompany: false,
  companyColors: {},
};

export function normalizeDisplay(d?: Partial<ScheduleDisplay> | null): ScheduleDisplay {
  return { ...DEFAULT_DISPLAY, ...(d || {}), colors: { ...DEFAULT_DISPLAY.colors, ...(d?.colors || {}) }, companyColors: { ...(d?.companyColors || {}) } };
}

/** Farbpalette für Balken, Text und Markierung */
export const PALETTE = ['#4a86c5', '#1f5d99', '#0ea5e9', '#14b8a6', '#22c55e', '#84cc16', '#eab308', '#f59e0b', '#f97316', '#ef4444', '#e0336f', '#a855f7', '#8b5cf6', '#78716c', '#64748b', '#111111'];
export const ROW_PALETTE = ['#fef9c3', '#dcfce7', '#dbeafe', '#fce7f3', '#ffedd5', '#ede9fe', '#e5e7eb'];

/** Farbe abdunkeln (für Rahmen) */
export function darken(hex: string, f = 0.35) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const c = (v: number) => Math.round(v * (1 - f)).toString(16).padStart(2, '0');
  return '#' + c((n >> 16) & 255) + c((n >> 8) & 255) + c(n & 255);
}

/** Balkenfarbe eines Vorgangs: eigene Farbe > Firmenfarbe > kritischer Weg > Standard */
export function barColors(t: Task, c: { summary: boolean; milestone: boolean; critical: boolean }, disp: ScheduleDisplay, showCritical: boolean) {
  const crit = showCritical && c.critical;
  const own = t.style?.bar || (disp.byCompany && t.companyId ? disp.companyColors[t.companyId] : '') || '';
  let fill: string;
  if (c.summary) fill = own || (crit ? darken(disp.colors.critical, 0.3) : disp.colors.summary);
  else if (c.milestone) fill = own || (crit ? disp.colors.critical : disp.colors.milestone);
  else fill = own || (crit ? disp.colors.critical : disp.colors.task);
  // eigene Farbe + kritisch: roter Rahmen, damit der kritische Weg sichtbar bleibt
  const stroke = crit && own ? disp.colors.critical : darken(fill);
  return { fill, stroke, critOutline: crit && !!own };
}
