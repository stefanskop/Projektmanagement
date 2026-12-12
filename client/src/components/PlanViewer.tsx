import { useEffect, useMemo, useRef, useState } from 'react';
import { renderPlanPage, loadPlan } from '../planrender';
import { save } from '../db';
import { getStoredUser } from '../api';
import { fmtDate, todayIso, STATUS_LABEL, type Plan, type PlanMarker, type PlanShape, type PlanShapeKind } from '../../../shared/src/index';

export interface ViewerMarker {
  marker: PlanMarker;
  label: string;
  title?: string;
  itemId?: string;
  highlight?: boolean;
  color?: string;
  /** für die Seitenleiste: Status, Firma, Frist */
  status?: string;
  company?: string;
  due?: string | null;
}

const STATUS_DOT: Record<string, string> = { offen: '#b00045', behoben: '#d08a00', erledigt: '#2e8b57', info: '#2f8fc5' };
const COLORS = ['#e11d48', '#2563eb', '#16a34a', '#f59e0b', '#111111'];
const WIDTHS: [number, string][] = [
  [1.5, 'dünn'],
  [3, 'mittel'],
  [6, 'dick'],
];
const TOOLS: [PlanShapeKind | 'select', string, string][] = [
  ['select', 'fa-arrow-pointer', 'Auswählen (Zeichnung antippen, dann löschen)'],
  ['free', 'fa-pen', 'Freihand'],
  ['line', 'fa-minus', 'Linie'],
  ['arrow', 'fa-arrow-right-long', 'Pfeil'],
  ['rect', 'fa-regular fa-square', 'Rechteck'],
  ['ellipse', 'fa-regular fa-circle', 'Kreis / Ellipse'],
  ['cloud', 'fa-cloud', 'Revisionswolke'],
  ['text', 'fa-font', 'Text'],
];

/** Vollbild-Planansicht mit Zoom, Seitenwahl, Markern (mit Seitenleiste und Filter) und Zeichnungen; optional Marker setzen */
export function PlanViewer({
  plan,
  fileId,
  mime,
  versionLabel,
  markers = [],
  placeLabel,
  onPlace,
  onMarkerClick,
  onClose,
  drawable,
}: {
  plan: Plan;
  fileId?: string;
  mime?: string;
  versionLabel?: string;
  markers?: ViewerMarker[];
  placeLabel?: string;
  onPlace?: (m: PlanMarker) => void;
  onMarkerClick?: (m: ViewerMarker) => void;
  onClose: () => void;
  /** Zeichnen erlauben (Vorgabe: ja, außer beim Setzen eines Markers) */
  drawable?: boolean;
}) {
  const fid = fileId || plan.fileId;
  const fmime = mime || plan.mime;
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(markers.find((m) => m.highlight)?.marker.page || 1);
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState('');
  const [size, setSize] = useState({ w: 0, h: 0 });

  // Seitenleiste mit Markern
  const withSidebar = !onPlace && markers.length > 0;
  const [side, setSide] = useState(() => withSidebar && window.innerWidth > 900);
  const [mq, setMq] = useState('');
  const [mStatus, setMStatus] = useState<string[]>([]);
  const [mCompany, setMCompany] = useState('');
  const [hlKey, setHlKey] = useState<string | null>(null);
  const mk = (m: ViewerMarker) => `${m.itemId || m.label}|${m.marker.page}|${m.marker.x}|${m.marker.y}`;
  const hl = hlKey ? markers.find((m) => mk(m) === hlKey) || null : null;

  // Zeichnungen
  const canDraw = drawable ?? !onPlace;
  const [shapes, setShapes] = useState<PlanShape[]>(plan.shapes || []);
  const [showShapes, setShowShapes] = useState(true);
  const [draw, setDraw] = useState(false);
  const [tool, setTool] = useState<PlanShapeKind | 'select'>('free');
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(3);
  const [cur, setCur] = useState<PlanShape | null>(null);
  const [selShape, setSelShape] = useState<string | null>(null);
  const [mine, setMine] = useState<string[]>([]);

  useEffect(() => {
    loadPlan(fid, fmime)
      .then((l) => setPages(l.pages))
      .catch((e) => setErr(e.message));
  }, [fid]);

  useEffect(() => {
    if (!canvas.current || !box.current) return;
    let stop = false;
    setBusy(true);
    const w = Math.min(6000, Math.round((box.current.clientWidth - 20) * zoom * (window.devicePixelRatio > 1 ? 1.5 : 1)));
    renderPlanPage(fid, fmime, page, canvas.current, w)
      .then(() => {
        if (stop) return;
        const css = (box.current!.clientWidth - 20) * zoom;
        setSize({ w: css, h: (canvas.current!.height / canvas.current!.width) * css });
        setBusy(false);
      })
      .catch((e) => setErr(e.message));
    return () => {
      stop = true;
    };
  }, [fid, page, zoom, side]);

  // zum hervorgehobenen Marker scrollen
  const focus = hl || markers.find((m) => m.highlight);
  useEffect(() => {
    if (!focus || focus.marker.page !== page || !box.current || !size.w) return;
    box.current.scrollTo({ left: focus.marker.x * size.w - box.current.clientWidth / 2, top: focus.marker.y * size.h - box.current.clientHeight / 2, behavior: 'smooth' });
  }, [size.w, hlKey, page]);

  const click = (e: React.MouseEvent) => {
    if (!onPlace || draw) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    onPlace({ planId: plan.id, page, x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
  };

  // ---- Marker filtern
  const companies = useMemo(() => [...new Set(markers.map((m) => m.company || '').filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')), [markers]);
  const statuses = useMemo(() => [...new Set(markers.map((m) => m.status || '').filter(Boolean))], [markers]);
  const ql = mq.toLowerCase();
  const shownMarkers = markers.filter(
    (m) =>
      (!mStatus.length || mStatus.includes(m.status || '')) &&
      (!mCompany || (mCompany === '_' ? !m.company : m.company === mCompany)) &&
      (!mq || `${m.label} ${m.title || ''} ${m.company || ''}`.toLowerCase().includes(ql)),
  );
  const filtered = shownMarkers.length !== markers.length;
  const today = todayIso();

  // ---- Zeichnen
  const H = size.w ? (1000 * size.h) / size.w : 1414;
  const pageShapes = shapes.filter((s) => s.fileId === fid && s.page === page);
  const store = async (next: PlanShape[]) => {
    setShapes(next);
    await save<Plan>('plan', plan.id, { shapes: next });
  };
  const pt = (e: React.PointerEvent) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))];
  };
  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draw || tool === 'select') return;
    e.preventDefault();
    const [x, y] = pt(e);
    if (tool === 'text') {
      const t = prompt('Text');
      if (!t?.trim()) return;
      const s: PlanShape = { id: crypto.randomUUID(), fileId: fid, page, kind: 'text', pts: [x, y], color, width, text: t.trim(), at: new Date().toISOString(), by: getStoredUser()?.name };
      setMine([...mine, s.id]);
      store([...shapes, s]);
      return;
    }
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setCur({ id: crypto.randomUUID(), fileId: fid, page, kind: tool, pts: [x, y, x, y], color, width, at: new Date().toISOString(), by: getStoredUser()?.name });
  };
  const moveP = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!cur) return;
    const [x, y] = pt(e);
    if (cur.kind === 'free') {
      const n = cur.pts.length;
      if (Math.hypot(x - cur.pts[n - 2], y - cur.pts[n - 1]) < 0.002) return;
      setCur({ ...cur, pts: [...cur.pts, x, y] });
    } else setCur({ ...cur, pts: [cur.pts[0], cur.pts[1], x, y] });
  };
  const up = () => {
    if (!cur) return;
    const p = cur.pts;
    const big = cur.kind === 'free' ? p.length > 4 : Math.hypot(p[2] - p[0], p[3] - p[1]) > 0.004;
    setCur(null);
    if (!big) return;
    const s = { ...cur, pts: p.map((v) => Math.round(v * 100000) / 100000) };
    setMine([...mine, s.id]);
    store([...shapes, s]);
  };
  const undo = () => {
    const last = [...mine].reverse().find((id) => shapes.some((s) => s.id === id));
    if (!last) return;
    setMine(mine.filter((x) => x !== last));
    store(shapes.filter((s) => s.id !== last));
  };
  const delSel = () => {
    if (!selShape) return;
    store(shapes.filter((s) => s.id !== selShape));
    setSelShape(null);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!draw) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selShape && (e.target as HTMLElement)?.tagName !== 'INPUT') delSel();
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') undo();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  return (
    <div className="viewer-bg">
      <div className="viewer-bar">
        {withSidebar && (
          <button className={'btn small' + (side ? ' on' : '')} onClick={() => setSide(!side)} title="Liste der Punkte im Plan ein-/ausblenden">
            <i className="fa-solid fa-list" /> {filtered ? `${shownMarkers.length}/${markers.length}` : markers.length}
          </button>
        )}
        <b className="viewer-title">
          {plan.name} {(versionLabel ?? plan.index) && <span className="badge">Index {versionLabel ?? plan.index}</span>}{' '}
          {plan.planDate && <span className="muted small">{fmtDate(plan.planDate)}</span>}
        </b>
        {onPlace && !draw && <span className="badge orange">📍 {placeLabel || 'In den Plan tippen, um den Marker zu setzen'}</span>}
        <div className="grow" />
        {pages > 1 && (
          <>
            <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              ◀
            </button>
            <span className="small">
              Seite {page}/{pages}
            </span>
            <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              ▶
            </button>
          </>
        )}
        <button className="btn small" onClick={() => setZoom(Math.max(0.5, zoom / 1.5))} title="Verkleinern">
          −
        </button>
        <span className="small">{Math.round(zoom * 100)} %</span>
        <button className="btn small" onClick={() => setZoom(Math.min(8, zoom * 1.5))} title="Vergrößern">
          +
        </button>
        <button className="btn small" onClick={() => setZoom(1)}>
          Einpassen
        </button>
        {(canDraw || shapes.some((s) => s.fileId === fid)) && (
          <label className="toggle small" title="Zeichnungen im Plan anzeigen">
            <input type="checkbox" checked={showShapes} onChange={(e) => setShowShapes(e.target.checked)} /> Zeichnungen
          </label>
        )}
        {canDraw && (
          <button
            className={'btn small' + (draw ? ' on' : '')}
            onClick={() => {
              setDraw(!draw);
              setShowShapes(true);
              setSelShape(null);
            }}
            title="Im Plan zeichnen: Freihand, Linie, Pfeil, Rechteck, Kreis, Wolke, Text"
          >
            <i className="fa-solid fa-pen-ruler" /> Zeichnen
          </button>
        )}
        <button className="btn primary small" onClick={onClose}>
          Schließen
        </button>
      </div>
      {draw && (
        <div className="viewer-bar draw-bar">
          {TOOLS.map(([k, ic, t]) => (
            <button key={k} className={'btn small' + (tool === k ? ' on' : '')} title={t} onClick={() => (setTool(k), setSelShape(null))}>
              <i className={(ic.startsWith('fa-regular') ? '' : 'fa-solid ') + ic} />
            </button>
          ))}
          <span className="g-sep" />
          {COLORS.map((c) => (
            <button key={c} className={'swatch' + (color === c ? ' on' : '')} style={{ background: c }} onClick={() => setColor(c)} title="Farbe" />
          ))}
          <span className="g-sep" />
          {WIDTHS.map(([w, l]) => (
            <button key={w} className={'btn small' + (width === w ? ' on' : '')} onClick={() => setWidth(w)} title={'Strich ' + l}>
              <span className="wline" style={{ height: Math.max(1, w * 0.9) }} />
            </button>
          ))}
          <span className="g-sep" />
          <button className="btn small" onClick={undo} disabled={!mine.some((id) => shapes.some((s) => s.id === id))} title="Letzte eigene Zeichnung zurücknehmen (Strg+Z)">
            <i className="fa-solid fa-rotate-left" />
          </button>
          <button className="btn small danger" onClick={delSel} disabled={!selShape} title="Ausgewählte Zeichnung löschen (Entf)">
            <i className="fa-regular fa-trash-can" />
          </button>
          <span className="small muted">{tool === 'select' ? 'Zeichnung antippen, um sie auszuwählen' : 'Im Plan ziehen bzw. tippen – wird sofort gespeichert'}</span>
        </div>
      )}
      <div className="viewer-main">
        {withSidebar && side && (
          <aside className="viewer-side">
            <input placeholder="Punkte suchen …" value={mq} onChange={(e) => setMq(e.target.value)} />
            <div className="vs-chips">
              {statuses.map((s) => (
                <button key={s} className={'vs-chip' + (mStatus.includes(s) ? ' on' : '')} onClick={() => setMStatus(mStatus.includes(s) ? mStatus.filter((x) => x !== s) : [...mStatus, s])}>
                  <i className="dot" style={{ background: STATUS_DOT[s] || '#888' }} /> {STATUS_LABEL[s] || s} <span className="muted">{markers.filter((m) => m.status === s).length}</span>
                </button>
              ))}
            </div>
            {companies.length > 0 && (
              <select value={mCompany} onChange={(e) => setMCompany(e.target.value)}>
                <option value="">Alle Firmen</option>
                {companies.map((c) => (
                  <option key={c}>{c}</option>
                ))}
                <option value="_">ohne Firma (Projektteam)</option>
              </select>
            )}
            {filtered && (
              <button className="btn small" onClick={() => (setMq(''), setMStatus([]), setMCompany(''))}>
                Filter zurücksetzen
              </button>
            )}
            <div className="vs-list">
              {shownMarkers.map((m, k) => {
                const over = m.due && m.due < today && (m.status === 'offen' || m.status === 'behoben');
                return (
                  <div
                    key={k}
                    className={'vs-item' + (hlKey === mk(m) ? ' on' : '')}
                    onClick={() => {
                      setHlKey(mk(m));
                      if (m.marker.page !== page) setPage(m.marker.page);
                    }}
                    onDoubleClick={() => onMarkerClick?.(m)}
                    style={{ borderLeftColor: STATUS_DOT[m.status || ''] || m.color || '#ccc' }}
                  >
                    <div className="tb-row" style={{ gap: 6, alignItems: 'center' }}>
                      <span className="pfx">{m.label}</span>
                      {pages > 1 && <span className="small muted">S. {m.marker.page}</span>}
                      <span className="grow" />
                      {m.due && <span className={'small' + (over ? ' overdue' : ' muted')}>{fmtDate(m.due)}</span>}
                    </div>
                    <div className="vs-t">{m.title || ''}</div>
                    <div className="small muted">{m.company || 'Projektteam'}</div>
                    {onMarkerClick && m.itemId && (
                      <button
                        className="btn small"
                        onClick={(e) => {
                          e.stopPropagation();
                          onMarkerClick(m);
                        }}
                      >
                        Öffnen
                      </button>
                    )}
                  </div>
                );
              })}
              {!shownMarkers.length && <div className="muted small">Keine Punkte für diesen Filter.</div>}
            </div>
          </aside>
        )}
        <div className="viewer-stage" ref={box}>
          {err && <div className="notice red">{err}</div>}
          <div className="viewer-sheet" style={{ width: size.w || undefined, height: size.h || undefined, cursor: onPlace && !draw ? 'crosshair' : 'default' }} onClick={click}>
            <canvas ref={canvas} style={{ width: '100%', height: '100%', opacity: busy ? 0.4 : 1 }} />
            {showShapes && size.w > 0 && (
              <svg
                className={'plan-draw' + (draw ? ' active' : '')}
                viewBox={`0 0 1000 ${H}`}
                preserveAspectRatio="none"
                onPointerDown={down}
                onPointerMove={moveP}
                onPointerUp={up}
                onPointerCancel={up}
                onClick={(e) => draw && e.stopPropagation()}
              >
                <defs>
                  {COLORS.concat(pageShapes.map((s) => s.color)).filter((c, i, a) => a.indexOf(c) === i).map((c) => (
                    <marker key={c} id={'ah' + c.slice(1)} markerWidth="4" markerHeight="4" refX="2.2" refY="2" orient="auto" markerUnits="strokeWidth">
                      <path d="M0,0 L4,2 L0,4 z" fill={c} />
                    </marker>
                  ))}
                </defs>
                {[...pageShapes, ...(cur ? [cur] : [])].map((s) => (
                  <ShapeSvg
                    key={s.id}
                    s={s}
                    H={H}
                    sel={selShape === s.id}
                    onPick={
                      draw && tool === 'select'
                        ? () => {
                            setSelShape(s.id);
                          }
                        : undefined
                    }
                  />
                ))}
              </svg>
            )}
            {!draw &&
              shownMarkers
                .filter((m) => m.marker.page === page)
                .map((m, k) => (
                  <button
                    key={k}
                    className={'pin' + (m.highlight || hlKey === mk(m) ? ' hl' : '')}
                    style={{ left: `${m.marker.x * 100}%`, top: `${m.marker.y * 100}%`, ...(m.color ? ({ '--pin': m.color } as any) : {}) }}
                    title={[m.title || m.label, m.company, m.status ? STATUS_LABEL[m.status] : ''].filter(Boolean).join(' · ')}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (withSidebar && side && hlKey !== mk(m)) setHlKey(mk(m));
                      else onMarkerClick?.(m);
                    }}
                  >
                    <span>{m.label}</span>
                  </button>
                ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Revisionswolke als Bogenfolge entlang eines Rechtecks */
function cloudPath(x1: number, y1: number, x2: number, y2: number, r: number) {
  const [a, b] = [Math.min(x1, x2), Math.max(x1, x2)];
  const [c, d] = [Math.min(y1, y2), Math.max(y1, y2)];
  const seg = (ax: number, ay: number, bx: number, by: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.round(len / (r * 2)));
    let p = '';
    for (let i = 1; i <= n; i++) {
      const x = ax + ((bx - ax) * i) / n;
      const y = ay + ((by - ay) * i) / n;
      p += ` A${(len / n / 2).toFixed(2)},${(len / n / 2).toFixed(2)} 0 0 1 ${x.toFixed(2)},${y.toFixed(2)}`;
    }
    return p;
  };
  return `M${a},${c}` + seg(a, c, b, c) + seg(b, c, b, d) + seg(b, d, a, d) + seg(a, d, a, c) + ' Z';
}

function ShapeSvg({ s, H, sel, onPick }: { s: PlanShape; H: number; sel: boolean; onPick?: () => void }) {
  const X = (v: number) => v * 1000;
  const Y = (v: number) => v * H;
  const p = s.pts;
  const common = {
    stroke: s.color,
    strokeWidth: s.width,
    fill: 'none',
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    onPointerDown: onPick
      ? (e: React.PointerEvent) => {
          e.stopPropagation();
          onPick();
        }
      : undefined,
    style: { pointerEvents: onPick ? ('stroke' as const) : undefined, cursor: onPick ? 'pointer' : undefined, filter: sel ? 'drop-shadow(0 0 3px #facc15) drop-shadow(0 0 2px #facc15)' : undefined },
  };
  switch (s.kind) {
    case 'free':
      return <polyline points={p.map((v, i) => (i % 2 ? Y(v) : X(v)).toFixed(1)).join(' ')} {...common} />;
    case 'line':
      return <line x1={X(p[0])} y1={Y(p[1])} x2={X(p[2])} y2={Y(p[3])} {...common} />;
    case 'arrow':
      return <line x1={X(p[0])} y1={Y(p[1])} x2={X(p[2])} y2={Y(p[3])} markerEnd={`url(#ah${s.color.slice(1)})`} {...common} />;
    case 'rect':
      return <rect x={X(Math.min(p[0], p[2]))} y={Y(Math.min(p[1], p[3]))} width={X(Math.abs(p[2] - p[0]))} height={Y(Math.abs(p[3] - p[1]))} {...common} />;
    case 'ellipse':
      return <ellipse cx={X((p[0] + p[2]) / 2)} cy={Y((p[1] + p[3]) / 2)} rx={X(Math.abs(p[2] - p[0]) / 2)} ry={Y(Math.abs(p[3] - p[1]) / 2)} {...common} />;
    case 'cloud':
      return <path d={cloudPath(X(p[0]), Y(p[1]), X(p[2]), Y(p[3]), Math.max(6, s.width * 3.5))} {...common} />;
    case 'text':
      return (
        <text
          x={X(p[0])}
          y={Y(p[1])}
          fill={s.color}
          fontSize={8 + s.width * 4}
          fontWeight={600}
          dominantBaseline="middle"
          onPointerDown={common.onPointerDown}
          style={{ pointerEvents: onPick ? 'all' : undefined, cursor: common.style.cursor, filter: common.style.filter, userSelect: 'none' }}
        >
          {s.text}
        </text>
      );
  }
  return null;
}
