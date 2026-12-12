// Terminplan als PDF (A3/A4 quer): Vorgangstabelle links, Balkendiagramm rechts
import { loadPdfMake, imageDataUrl, defaultLogo } from './pdfgen';
import { barColors, darken, normalizeDisplay, type ScheduleDisplay, addDays, daysBetween, fmtDate, isoWeek, fmtDuration, fmtPreds, todayIso, type Project, type Schedule, type Task, type ScheduleCalc } from '../../shared/src/index';

export interface SchedulePdfOptions {
  project: Project;
  schedule: Schedule;
  tasks: Task[]; // sortiert, ggf. ohne zugeklappte
  calc: ScheduleCalc;
  companyName: (id: string) => string;
  logoFileId?: string | null;
  paper: Paper;
  /** alle Vorgänge auf eine Seite (Zeilenhöhe/Schrift werden verkleinert) */
  onePage?: boolean;
  from: string | null;
  to: string | null;
  critical: boolean;
  display?: ScheduleDisplay;
  baseline: boolean;
  links: boolean;
  collapsed: boolean;
  cols: { dur: boolean; start: boolean; finish: boolean; preds: boolean; company: boolean; pct: boolean; trade?: boolean };
  /** Kopf: eigener Titel, Datum (Stand), Beschreibung, Projektadresse/Bauzeitraum ein-/ausblenden, kompakt */
  title?: string;
  date?: string | null;
  description?: string;
  showAddress?: boolean;
  showPeriod?: boolean;
  compact?: boolean;
  /** Gewerk eines Vorgangs (für die Spalte „Gewerk“) */
  tradeOf?: (t: Task) => string;
}

const BLUE = '#3f7fc0';
const BLUE_D = '#1f4f80';
const RED = '#d1004f';
const RED_D = '#7a0030';
const GRID = '#d9dee6';
const NAVY = '#002E5E';
const MONTHS = ['Jän', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

export type Paper = 'A4' | 'A3' | 'A2' | 'A1' | 'A0';
/** Querformat in pt */
const PAPER: Record<Paper, [number, number]> = { A4: [841.89, 595.28], A3: [1190.55, 841.89], A2: [1683.78, 1190.55], A1: [2383.94, 1683.78], A0: [3370.39, 2383.94] };

const cut = (s: string, width: number, size: number) => {
  const max = Math.floor(width / (size * 0.5));
  return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s;
};

export async function generateSchedulePdf(o: SchedulePdfOptions): Promise<Blob> {
  const pdfMake = await loadPdfMake();
  const [W, H] = PAPER[o.paper] || PAPER.A3;
  // Maßstab gegenüber A3 (Schrift, Zeilen, Ränder wachsen mit dem Format, aber langsamer als die Fläche)
  const k = { A4: 0.86, A3: 1, A2: 1.25, A1: 1.55, A0: 1.9 }[o.paper] || 1;
  const m = 22 * k;
  const disp = normalizeDisplay(o.display);
  const pf = disp.pdfFont || 1;
  let fs = 7 * k * pf;
  let rh = 13 * k * pf;
  const { calc } = o;
  const logo = o.logoFileId ? await imageDataUrl(o.logoFileId) : await defaultLogo();
  const rowOf = (id: string) => calc.map.get(id)?.row;

  // Spalten
  type Col = { k: string; t: string; w: number; align?: 'right' | 'center' };
  const cols: Col[] = [
    { k: 'nr', t: 'Nr.', w: 18 * k, align: 'right' },
    { k: 'name', t: 'Vorgangsname', w: (o.paper === 'A4' ? 190 : 230) * k },
    ...(o.cols.dur ? [{ k: 'dur', t: 'Dauer', w: fs * 4.6 + 6 * k, align: 'right' as const }] : []),
    ...(o.cols.start ? [{ k: 'start', t: 'Anfang', w: fs * 5.3 + 6 * k }] : []),
    ...(o.cols.finish ? [{ k: 'finish', t: 'Ende', w: fs * 5.3 + 6 * k }] : []),
    ...(o.cols.preds ? [{ k: 'preds', t: 'Vorgänger', w: 48 * k }] : []),
    ...(o.cols.company ? [{ k: 'company', t: 'Firma', w: (o.paper === 'A4' ? 84 : 100) * k }] : []),
    ...(o.cols.trade ? [{ k: 'trade', t: 'Gewerk', w: (o.paper === 'A4' ? 64 : 80) * k }] : []),
    ...(o.cols.pct ? [{ k: 'pct', t: '%', w: 22 * k, align: 'right' as const }] : []),
  ];
  const tableW = cols.reduce((n, c) => n + c.w, 0);
  const gx0 = m + tableW + 4 * k;
  const gx1 = W - m;

  // Zeitraum
  const bl = o.baseline ? o.tasks.flatMap((t) => (t.baseline ? [t.baseline.start, t.baseline.finish] : [])) : [];
  const from = o.from || addDays([calc.start, ...bl].sort()[0], -3);
  const lastDate = [calc.finish, ...bl].sort().reverse()[0];
  const to = o.to || addDays(lastDate, Math.max(7, Math.round(daysBetween(from, lastDate) * 0.05)));
  const days = Math.max(7, daysBetween(from, to) + 1);
  const ppd = (gx1 - gx0) / days;
  const X = (iso: string) => gx0 + daysBetween(from, iso) * ppd;
  const clamp = (x: number) => Math.max(gx0, Math.min(gx1, x));

  // Skala
  const monthEnd = (iso: string) => addDays(`${+iso.slice(5, 7) === 12 ? +iso.slice(0, 4) + 1 : iso.slice(0, 4)}-${String((+iso.slice(5, 7) % 12) + 1).padStart(2, '0')}-01`, -1);
  const top: { a: string; b: string; label: string }[] = [];
  const bottom: { a: string; b: string; label: string }[] = [];
  const weekly = ppd * 7 >= 15 * k;
  const monthly = !weekly && ppd * 30 >= 12 * k;
  if (weekly) {
    for (let mm = from.slice(0, 8) + '01'; mm <= to; mm = addDays(monthEnd(mm), 1)) top.push({ a: mm < from ? from : mm, b: monthEnd(mm) > to ? to : monthEnd(mm), label: `${MONTHS[+mm.slice(5, 7) - 1]} ${mm.slice(0, 4)}` });
    let w = addDays(from, -((new Date(from + 'T12:00:00Z').getUTCDay() + 6) % 7));
    for (; w <= to; w = addDays(w, 7)) bottom.push({ a: w < from ? from : w, b: addDays(w, 6) > to ? to : addDays(w, 6), label: (ppd * 7 >= 26 * k ? 'KW ' : '') + isoWeek(w) });
  } else {
    for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) top.push({ a: `${y}-01-01` < from ? from : `${y}-01-01`, b: `${y}-12-31` > to ? to : `${y}-12-31`, label: String(y) });
    if (monthly) for (let mm = from.slice(0, 8) + '01'; mm <= to; mm = addDays(monthEnd(mm), 1)) bottom.push({ a: mm < from ? from : mm, b: monthEnd(mm) > to ? to : monthEnd(mm), label: ppd * 30 >= 18 * k ? MONTHS[+mm.slice(5, 7) - 1] : MONTHS[+mm.slice(5, 7) - 1][0] });
    else
      for (let mm = from.slice(0, 8) + '01'; mm <= to; ) {
        const q = Math.floor((+mm.slice(5, 7) - 1) / 3);
        const end = addDays(`${q === 3 ? +mm.slice(0, 4) + 1 : mm.slice(0, 4)}-${String(((q + 1) % 4) * 3 + 1).padStart(2, '0')}-01`, -1);
        bottom.push({ a: mm < from ? from : mm, b: end > to ? to : end, label: 'Q' + (q + 1) });
        mm = addDays(end, 1);
      }
  }

  // Seitenaufteilung
  const headY = (o.compact ? 48 : o.description ? 82 : 70) * k;
  const sh = 11 * k; // Höhe einer Skalenzeile
  const bodyY = headY + 2 * sh;
  const bottomY = H - m - 18 * k;
  if (o.onePage && o.tasks.length * rh > bottomY - bodyY) {
    rh = Math.max(4, (bottomY - bodyY) / o.tasks.length);
    fs = Math.min(fs, rh / 1.75);
  }
  const perPage = Math.max(5, Math.floor((bottomY - bodyY) / rh));
  const q = rh / 13; // Maßstab für Balkengeometrie
  const pages: Task[][] = [];
  for (let i = 0; i < o.tasks.length; i += perPage) pages.push(o.tasks.slice(i, i + perPage));
  if (!pages.length) pages.push([]);

  const stand = o.date || o.schedule.statusDate || todayIso();
  const content: any[] = [];
  let pc: any[] = [];
  const text = (t: string, x: number, y: number, opt: any = {}) => pc.push({ text: t, absolutePosition: { x, y }, fontSize: fs, ...opt });

  pages.forEach((rows, pi) => {
    if (pi > 0) content.push({ text: '', pageBreak: 'before' });
    pc = [];
    const cv: any[] = [];
    // Kopf
    if (logo) pc.push({ image: logo, fit: [120 * k, 38 * k], absolutePosition: { x: m, y: m - 2 * k } });
    text(o.title?.trim() || `Terminplan – ${o.schedule.name}`, m + 140 * k, m, { fontSize: (o.compact ? 12 : 14) * k, bold: true, color: NAVY });
    text(`${o.project.number ? o.project.number + ' · ' : ''}${o.project.name}${o.showAddress !== false && o.project.address ? ' · ' + o.project.address : ''}`, m + 140 * k, m + (o.compact ? 15 : 18) * k, { fontSize: 9 * k });
    const desc = (o.description || '').trim() || o.schedule.note || '';
    if (desc && !o.compact)
      pc.push({ absolutePosition: { x: m + 140 * k, y: m + 31 * k }, columns: [{ width: W - 2 * m - 420 * k, text: desc.length > 400 ? desc.slice(0, 399) + '…' : desc, fontSize: 7.5 * k, color: '#555', lineHeight: 1.05 }] });
    else if (desc) text(cut(desc.replace(/\s+/g, ' '), W - 2 * m - 400 * k, 7.5 * k), m + 140 * k, m + 27 * k, { fontSize: 7.5 * k, color: '#555' });
    pc.push({
      absolutePosition: { x: W - m - 260 * k, y: m },
      table: {
        widths: [260 * k],
        body: [
          [{ text: `Stand: ${fmtDate(stand)}`, alignment: 'right', fontSize: 9 * k, bold: true }],
          ...(o.showPeriod !== false ? [[{ text: `Bauzeitraum: ${fmtDate(calc.start)} – ${fmtDate(calc.finish)} (${calc.cal.workdaysIncl(calc.start, calc.finish)} Arbeitstage)`, alignment: 'right', fontSize: 7.5 * k }]] : []),
          ...(o.schedule.baselineAt && o.baseline ? [[{ text: `Basisplan vom ${fmtDate(o.schedule.baselineAt)}`, alignment: 'right', fontSize: 7.5 * k, color: '#666' }]] : []),
        ],
      },
      layout: 'noBorders',
    });

    // Tabellenkopf
    cv.push({ type: 'rect', x: m, y: headY, w: W - 2 * m, h: 2 * sh, color: '#eef2f7' });
    let cx = m;
    for (const c of cols) {
      text(c.t, c.align === 'right' ? cx + c.w - 3 - c.t.length * fs * 0.5 : cx + 3, headY + sh - fs * 0.6, { bold: true });
      cx += c.w;
    }
    for (const s of top) {
      const a = clamp(X(s.a)),
        b = clamp(X(s.b) + ppd);
      cv.push({ type: 'line', x1: a, y1: headY, x2: a, y2: headY + sh, lineWidth: 0.4, lineColor: '#b8c2cf' });
      if (b - a > 20) text(cut(s.label, b - a - 4, fs), a + 3 * k, headY + (sh - fs * 1.15) / 2, { bold: true });
    }
    for (const s of bottom) {
      const a = clamp(X(s.a)),
        b = clamp(X(s.b) + ppd);
      cv.push({ type: 'line', x1: a, y1: headY + sh, x2: a, y2: headY + 2 * sh, lineWidth: 0.4, lineColor: '#b8c2cf' });
      if (b - a > 8) text(cut(s.label, b - a - 2, fs - 0.5), a + 2 * k, headY + sh + (sh - (fs - 0.5) * 1.15) / 2, { fontSize: fs - 0.5 });
    }
    cv.push({ type: 'line', x1: gx0 - 2, y1: headY + sh, x2: W - m, y2: headY + sh, lineWidth: 0.4, lineColor: '#b8c2cf' });
    const bodyH = rows.length * rh;
    // freie Tage
    if (ppd >= 1.6) {
      let run: { a: number; b: number } | null = null;
      for (let d = from; d <= to; d = addDays(d, 1)) {
        if (!calc.cal.isWork(d)) {
          const x = X(d);
          if (run && Math.abs(run.b - x) < 0.01) run.b = x + ppd;
          else {
            if (run) cv.push({ type: 'rect', x: run.a, y: bodyY, w: run.b - run.a, h: bodyH, color: '#f1f3f6' });
            run = { a: x, b: x + ppd };
          }
        }
      }
      if (run) cv.push({ type: 'rect', x: run.a, y: bodyY, w: run.b - run.a, h: bodyH, color: '#f1f3f6' });
    }
    for (const s of bottom) {
      const a = X(s.a);
      if (a > gx0 && a < gx1) cv.push({ type: 'line', x1: a, y1: bodyY, x2: a, y2: bodyY + bodyH, lineWidth: 0.3, lineColor: GRID });
    }
    // Zeilen
    const yOf = new Map<string, number>();
    rows.forEach((t, i) => yOf.set(t.id, bodyY + i * rh));
    rows.forEach((t, i) => {
      const c = calc.map.get(t.id)!;
      const y = bodyY + i * rh;
      cv.push({ type: 'line', x1: m, y1: y + rh, x2: W - m, y2: y + rh, lineWidth: 0.3, lineColor: GRID });
      const ty = y + (rh - fs * 1.15) / 2;
      const st = t.style || {};
      if (st.row) cv.push({ type: 'rect', x: m, y, w: W - 2 * m, h: rh, color: st.row, fillOpacity: 0.75 });
      const bold = c.summary || !!st.bold;
      const color = c.inactive ? '#999' : '#111';
      const nfs = Math.min(fs * (st.size || 1), rh / 1.2);
      let x = m;
      for (const col of cols) {
        let v = '';
        if (col.k === 'nr') v = String(c.row);
        if (col.k === 'name') v = t.name;
        if (col.k === 'dur') v = c.summary ? fmtDuration(c.duration) : fmtDuration(c.duration, c.unit);
        if (col.k === 'start') v = fmtDate(c.start);
        if (col.k === 'finish') v = fmtDate(c.finish);
        if (col.k === 'preds') v = fmtPreds(t.preds, rowOf);
        if (col.k === 'company') v = t.companyId ? o.companyName(t.companyId) : '';
        if (col.k === 'trade') v = o.tradeOf ? o.tradeOf(t) : t.trade || '';
        if (col.k === 'pct') v = `${c.percent}%`;
        const indent = col.k === 'name' ? (t.level - 1) * 7 : 0;
        const w = col.w - 5 - indent;
        const isName = col.k === 'name';
        const f = isName ? nfs : fs;
        v = cut(v, w, f);
        const tx = col.align === 'right' ? x + col.w - 3 - v.length * fs * 0.5 : x + 3 + indent;
        if (isName) text(v, tx, y + (rh - f * 1.15) / 2, { bold, italics: !!st.italic, fontSize: f, color: c.inactive ? '#999' : st.text || color });
        else text(v, tx, ty, { bold: c.summary, color: col.k === 'nr' ? '#777' : color });
        x += col.w;
      }
      // Balken
      const bc = barColors(t, c, disp, o.critical);
      const xa = X(c.start),
        xb = c.milestone ? X(c.start) + (c.msAtStart ? 0 : ppd) : X(c.finish) + ppd;
      if (o.baseline && t.baseline && !c.summary) {
        const ba = X(t.baseline.start),
          bb = X(t.baseline.finish) + ppd;
        if (t.milestone) {
          const mx = bb;
          if (mx >= gx0 && mx <= gx1) cv.push({ type: 'polyline', closePath: true, color: '#9aa4b1', lineColor: '#9aa4b1', points: [{ x: mx, y: y + rh - 5 * q }, { x: mx + 2.5 * q, y: y + rh - 2.5 * q }, { x: mx, y: y + rh }, { x: mx - 2.5 * q, y: y + rh - 2.5 * q }] });
        } else if (bb > gx0 && ba < gx1) cv.push({ type: 'rect', x: clamp(ba), y: y + rh - 3.2 * q, w: Math.max(0.8, clamp(bb) - clamp(ba)), h: 2 * q, color: '#9aa4b1' });
      }
      if (c.inactive) return;
      if (c.summary) {
        if (xb > gx0 && xa < gx1) {
          const a = clamp(xa),
            b = clamp(xb);
          const col = bc.fill;
          cv.push({ type: 'rect', x: a, y: y + 3 * q, w: Math.max(1, b - a), h: 2.6 * q, color: col });
          if (xa >= gx0) cv.push({ type: 'polyline', closePath: true, color: col, lineColor: col, points: [{ x: a, y: y + 3 * q }, { x: a + 3 * q, y: y + 3 * q }, { x: a, y: y + 8 * q }] });
          if (xb <= gx1) cv.push({ type: 'polyline', closePath: true, color: col, lineColor: col, points: [{ x: b, y: y + 3 * q }, { x: b - 3 * q, y: y + 3 * q }, { x: b, y: y + 8 * q }] });
        }
      } else if (c.milestone) {
        const mx = xb;
        if (mx >= gx0 && mx <= gx1) {
          const r = rh * 0.32;
          const my = y + rh / 2 - (o.baseline && t.baseline ? 1 : 0);
          cv.push({ type: 'polyline', closePath: true, color: bc.fill, lineColor: bc.critOutline ? disp.colors.critical : bc.fill, lineWidth: bc.critOutline ? 1.2 * q : 0.5, points: [{ x: mx, y: my - r }, { x: mx + r, y: my }, { x: mx, y: my + r }, { x: mx - r, y: my }] });
          const mlbl = fmtDate(c.start).slice(0, 6) + (disp.label === 'name' || disp.label === 'beides' ? ' ' + t.name : '');
          text(mlbl, mx + r + 2, my - fs * 0.6, { fontSize: fs - 0.5, bold: true, color: st.text || '#111', italics: !!st.italic });
        }
      } else if (xb > gx0 && xa < gx1) {
        const a = clamp(xa),
          b = clamp(xb);
        const by = y + 2.5 * q,
          bh = rh - (o.baseline && t.baseline ? 6.5 : 5) * q;
        cv.push({ type: 'rect', x: a, y: by, w: Math.max(0.8, b - a), h: bh, color: bc.fill, lineColor: bc.stroke, lineWidth: bc.critOutline ? 1.2 * q : 0.4 });
        if (c.percent > 0) cv.push({ type: 'rect', x: a, y: by + bh / 2 - q, w: Math.max(0.5, (b - a) * (c.percent / 100)), h: 2 * q, color: darken(bc.fill, 0.5) });
        const comp = t.companyId ? o.companyName(t.companyId) : '';
        const lbl = disp.label === 'keine' ? '' : disp.label === 'name' ? t.name : disp.label === 'beides' ? [t.name, comp].filter(Boolean).join(' · ') : comp;
        if (lbl && b + 3 < gx1 - 10) text(cut(lbl, gx1 - b - 4, fs - 0.8), b + 3, y + (rh - (fs - 0.8) * 1.15) / 2, { fontSize: fs - 0.8, color: '#555' });
      }
    });
    // Verknüpfungen (nur innerhalb der Seite)
    if (o.links) {
      for (const t of rows) {
        const b = calc.map.get(t.id)!;
        if (b.inactive) continue;
        for (const l of t.preds) {
          const a = calc.map.get(l.taskId);
          if (!a || !yOf.has(l.taskId) || a.inactive) continue;
          const ya = yOf.get(l.taskId)! + rh / 2,
            yb = yOf.get(t.id)! + rh / 2;
          const msx = (c: typeof a) => X(c.start) + (c.msAtStart ? 0 : ppd);
          const ax1 = a.milestone ? msx(a) : X(a.start),
            ax2 = a.milestone ? msx(a) : X(a.finish) + ppd;
          const bx1 = b.milestone ? msx(b) - 3 : X(b.start),
            bx2 = b.milestone ? msx(b) + 3 : X(b.finish) + ppd;
          const red = o.critical && a.critical && b.critical && !a.summary && !b.summary;
          const lc = red ? RED : '#7d8896';
          let pts: { x: number; y: number }[];
          let tip: 'r' | 'l' = 'r';
          const dir = yb > ya ? 1 : -1;
          if (l.type === 'FS') {
            const sx = ax2 + (a.milestone ? 3 : 0);
            pts = bx1 >= sx + 6 ? [{ x: sx, y: ya }, { x: sx + 3, y: ya }, { x: sx + 3, y: yb }, { x: bx1, y: yb }] : [{ x: sx, y: ya }, { x: sx + 3, y: ya }, { x: sx + 3, y: ya + (dir * rh) / 2 }, { x: bx1 - 5, y: ya + (dir * rh) / 2 }, { x: bx1 - 5, y: yb }, { x: bx1, y: yb }];
          } else if (l.type === 'SS') {
            const x = Math.min(ax1, bx1) - 5;
            pts = [{ x: ax1, y: ya }, { x, y: ya }, { x, y: yb }, { x: bx1, y: yb }];
          } else if (l.type === 'FF') {
            const x = Math.max(ax2, bx2) + 5;
            pts = [{ x: ax2, y: ya }, { x, y: ya }, { x, y: yb }, { x: bx2, y: yb }];
            tip = 'l';
          } else {
            pts = [{ x: ax1, y: ya }, { x: ax1 - 5, y: ya }, { x: ax1 - 5, y: ya + (dir * rh) / 2 }, { x: bx2 + 5, y: ya + (dir * rh) / 2 }, { x: bx2 + 5, y: yb }, { x: bx2, y: yb }];
            tip = 'l';
          }
          if (pts.some((p) => p.x < gx0 || p.x > gx1)) continue;
          cv.push({ type: 'polyline', points: pts, lineWidth: 0.45 * Math.max(1, q), lineColor: lc });
          const e = pts[pts.length - 1];
          const s = tip === 'r' ? -1 : 1;
          cv.push({ type: 'polyline', closePath: true, color: lc, lineColor: lc, lineWidth: 0.3, points: [e, { x: e.x + s * 3 * q, y: e.y - 1.6 * q }, { x: e.x + s * 3 * q, y: e.y + 1.6 * q }] });
        }
      }
    }
    // Heute / Stand
    const tdy = stand;
    if (tdy >= from && tdy <= to) {
      const x = X(tdy) + ppd / 2;
      cv.push({ type: 'line', x1: x, y1: headY + 2 * sh, x2: x, y2: bodyY + bodyH, lineWidth: 0.8, lineColor: RED, dash: { length: 3, space: 2 } });
    }
    // Rahmen
    cv.push({ type: 'rect', x: m, y: headY, w: W - 2 * m, h: 2 * sh + bodyH, lineWidth: 0.6, lineColor: '#8a96a8' });
    cv.push({ type: 'line', x1: gx0 - 2, y1: headY, x2: gx0 - 2, y2: bodyY + bodyH, lineWidth: 0.6, lineColor: '#8a96a8' });
    let lx = m;
    for (const c of cols.slice(0, -1)) {
      lx += c.w;
      cv.push({ type: 'line', x1: lx, y1: headY, x2: lx, y2: bodyY + bodyH, lineWidth: 0.3, lineColor: GRID });
    }
    // Grafik zuerst (liegt hinter dem Text)
    content.push({ canvas: cv, absolutePosition: { x: 0, y: 0 } }, ...pc);
  });

  const legend = (cur: number, total: number) => ({
    margin: [m, 4 * k, m, 0],
    columns: [
      {
        width: '*',
        fontSize: 6.5 * k,
        color: '#444',
        text: [
          { text: '■ ', color: disp.colors.task },
          'Vorgang    ',
          ...(o.critical ? [{ text: '■ ', color: disp.colors.critical }, 'kritischer Weg    '] : []),
          { text: '■ ', color: '#111' },
          'Meilenstein / Sammelvorgang    ',
          ...(o.baseline ? [{ text: '■ ', color: '#9aa4b1' }, 'Basisplan    '] : []),
          { text: '| ', color: RED, bold: true },
          `Stand ${fmtDate(stand)}    `,
          { text: '■ ', color: '#dfe3ea' },
          'arbeitsfrei (Wochenende, Feiertage, Weihnachtspause)',
        ],
      },
      { width: 'auto', fontSize: 6.5 * k, color: '#666', text: `Seite ${cur} / ${total}` },
    ],
  });

  const doc = {
    pageSize: { width: W, height: H },
    pageOrientation: 'landscape',
    pageMargins: [m, m, m, 26 * k],
    defaultStyle: { font: 'Roboto', fontSize: fs, lineHeight: 1 },
    info: { title: `Terminplan ${o.schedule.name}` },
    footer: legend,
    content,
  };
  return await new Promise<Blob>((res) => pdfMake.createPdf(doc).getBlob((b: Blob) => res(b)));
}
