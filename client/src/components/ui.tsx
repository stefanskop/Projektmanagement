import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Contact, Company } from '../../../shared/src/index';
import { contactName, fmtDate, parseDeDate } from '../../../shared/src/index';
import { useFileUrl } from '../data';

export function Modal({ title, children, onClose, wide, actions }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; actions?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')}>
        <h2>{title}</h2>
        {children}
        {actions && <div className="actions">{actions}</div>}
      </div>
    </div>
  );
}

/** Eingabefeld, das erst beim Verlassen (bzw. nach kurzer Pause) speichert */
export function LazyInput({ value, onSave, ...rest }: { value: string; onSave: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [v, setV] = useState(value ?? '');
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setV(value ?? '');
  }, [value]);
  const commit = () => {
    if ((value ?? '') !== v) onSave(v);
  };
  return (
    <input
      {...rest}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

export function LazyTextarea({ value, onSave, ...rest }: { value: string; onSave: (v: string) => void } & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'>) {
  const [v, setV] = useState(value ?? '');
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setV(value ?? '');
  }, [value]);
  return (
    <textarea
      {...rest}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        if ((value ?? '') !== v) onSave(v);
      }}
    />
  );
}

export { RichEditor, RichView } from './editor';

/** Datumsfeld, immer im Format tt.mm.jjjj, mit Kalender-Auswahl */
export function DateInput({ value, onChange, disabled, placeholder = 'tt.mm.jjjj', style }: { value?: string | null; onChange: (iso: string | null) => void; disabled?: boolean; placeholder?: string; style?: React.CSSProperties }) {
  const [txt, setTxt] = useState(fmtDate(value));
  const [bad, setBad] = useState(false);
  const [open, setOpen] = useState<{ x: number; y: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setTxt(fmtDate(value));
    setBad(false);
  }, [value]);
  const commit = () => {
    if (!txt.trim()) {
      setBad(false);
      if (value) onChange(null);
      return;
    }
    const iso = parseDeDate(txt);
    if (!iso) return setBad(true);
    setBad(false);
    setTxt(fmtDate(iso));
    if (iso !== value) onChange(iso);
  };
  const toggle = () => {
    if (open) return setOpen(null);
    const r = btn.current!.getBoundingClientRect();
    const w = 252,
      h = 300;
    const x = Math.max(6, Math.min(window.innerWidth - w - 6, r.right - w));
    const y = r.bottom + h + 6 > window.innerHeight ? Math.max(6, r.top - h - 4) : r.bottom + 4;
    setOpen({ x, y });
  };
  return (
    <span className={'date-input' + (bad ? ' bad' : '')} style={style}>
      <input
        value={txt}
        disabled={disabled}
        placeholder={placeholder}
        inputMode="numeric"
        onChange={(e) => setTxt(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      {!disabled && (
        <button ref={btn} type="button" title="Kalender" onClick={toggle} className={open ? 'on' : ''}>
          📅
        </button>
      )}
      {open && (
        <CalendarPopover
          pos={open}
          value={value || parseDeDate(txt)}
          anchor={btn}
          onClose={() => setOpen(null)}
          onPick={(iso) => {
            setOpen(null);
            setTxt(fmtDate(iso));
            setBad(false);
            if (iso !== value) onChange(iso);
          }}
        />
      )}
    </span>
  );
}

const MONTHS_DE = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const pad2 = (n: number) => String(n).padStart(2, '0');

/** Eigener Kalender: schließt bei Klick daneben, Esc, Scrollen und nach der Auswahl (statt des Browser-Kalenders) */
function CalendarPopover({ pos, value, anchor, onPick, onClose }: { pos: { x: number; y: number }; value?: string | null; anchor: React.RefObject<HTMLButtonElement | null>; onPick: (iso: string) => void; onClose: () => void }) {
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
  const base = value || todayIso;
  const [ym, setYm] = useState({ y: +base.slice(0, 4), m: +base.slice(5, 7) - 1 });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: Event) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), onClose());
    const scroll = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, []);
  const first = new Date(Date.UTC(ym.y, ym.m, 1));
  const offset = (first.getUTCDay() + 6) % 7; // Montag zuerst
  const days: { iso: string; d: number; other: boolean }[] = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(Date.UTC(ym.y, ym.m, 1 - offset + i));
    days.push({ iso: dt.toISOString().slice(0, 10), d: dt.getUTCDate(), other: dt.getUTCMonth() !== ym.m });
  }
  const kw = (iso: string) => {
    const d = new Date(iso + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
    return Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 / 7) + 1;
  };
  const step = (n: number) => setYm(({ y, m }) => ({ y: y + Math.floor((m + n) / 12), m: (((m + n) % 12) + 12) % 12 }));
  return (
    <div className="cal-pop" ref={ref} style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.preventDefault()}>
      <div className="cal-head">
        <button type="button" onClick={() => step(-1)} title="Vormonat">
          ‹
        </button>
        <span>
          {MONTHS_DE[ym.m]} {ym.y}
        </span>
        <button type="button" onClick={() => step(1)} title="Nächster Monat">
          ›
        </button>
      </div>
      <div className="cal-grid">
        <span className="kw">KW</span>
        {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((w) => (
          <span key={w} className="wd">
            {w}
          </span>
        ))}
        {days.map((x, i) => (
          <Fragment key={'f' + x.iso}>
            {i % 7 === 0 && (
              <span key={'k' + i} className="kw">
                {kw(x.iso)}
              </span>
            )}
            <button
              key={x.iso}
              type="button"
              className={'day' + (x.other ? ' other' : '') + (x.iso === value ? ' sel' : '') + (x.iso === todayIso ? ' today' : '') + (i % 7 >= 5 ? ' we' : '')}
              onClick={() => onPick(x.iso)}
            >
              {x.d}
            </button>
          </Fragment>
        ))}
      </div>
      <div className="cal-foot">
        <button type="button" onClick={() => onPick(todayIso)}>
          Heute
        </button>
        <button type="button" onClick={onClose}>
          Schließen
        </button>
      </div>
    </div>
  );
}

export function ContactSelect({
  value,
  onChange,
  contacts,
  companies,
  placeholder = '– keine Auswahl –',
  onlyIds,
}: {
  value?: string | null;
  onChange: (id: string | null) => void;
  contacts: Contact[];
  companies: Map<string, Company>;
  placeholder?: string;
  onlyIds?: string[];
}) {
  const list = (onlyIds ? contacts.filter((c) => onlyIds.includes(c.id)) : contacts).slice().sort((a, b) => a.lastName.localeCompare(b.lastName, 'de'));
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{placeholder}</option>
      {list.map((c) => (
        <option key={c.id} value={c.id}>
          {contactName(c)}
          {c.companyId && companies.get(c.companyId) ? ` (${companies.get(c.companyId)!.name})` : ''}
        </option>
      ))}
    </select>
  );
}

export function ListSelect({ value, options, onChange, empty = '–' }: { value?: string | null; options: string[]; onChange: (v: string) => void; empty?: string }) {
  const opts = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {opts.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </select>
  );
}

export function Thumb({ id, caption, onCaption, onRemove, readOnly }: { id: string; caption?: string; onCaption?: (v: string) => void; onRemove?: () => void; readOnly?: boolean }) {
  const url = useFileUrl(id);
  const [big, setBig] = useState(false);
  return (
    <div className="photo">
      {url ? <img src={url} onClick={() => setBig(true)} alt="" /> : <div style={{ height: 90 }} className="empty small">lädt…</div>}
      {!readOnly && onRemove && (
        <button className="x" onClick={onRemove} title="Entfernen">
          ×
        </button>
      )}
      {readOnly ? caption ? <div className="small" style={{ padding: '3px 5px' }}>{caption}</div> : null : <LazyInput value={caption || ''} placeholder="Anmerkung" onSave={(v) => onCaption?.(v)} />}
      {big && url && (
        <div className="lightbox" onClick={() => setBig(false)}>
          <img src={url} alt="" />
        </div>
      )}
    </div>
  );
}

export function StringListEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [txt, setTxt] = useState(value.join('\n'));
  useEffect(() => setTxt(value.join('\n')), [value.join('\n')]);
  return (
    <textarea
      rows={Math.min(14, Math.max(4, value.length + 1))}
      value={txt}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={() => onChange(txt.split('\n').map((s) => s.trim()).filter(Boolean))}
    />
  );
}
