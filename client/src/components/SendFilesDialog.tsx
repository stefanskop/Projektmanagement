// Versand von Dateien aus der Ablage per E-Mail (als persönlicher Link mit Lesenachweis oder als Anhang)
import { useEffect, useState } from 'react';
import { api } from '../api';
import { syncNow, waitUploaded } from '../sync';
import { useGlobal } from '../data';
import { Modal } from './ui';
import { contactName, type Project } from '../../../shared/src/index';

export interface SendFile {
  id: string;
  filename: string;
}

export function SendFilesDialog({
  project,
  files,
  title,
  kind,
  subject: subject0,
  body: body0,
  onClose,
  onSent,
}: {
  project: Project;
  files: SendFile[];
  title: string;
  /** Art des Versands für „Gesendete E-Mails“ (plaene, suche …) */
  kind: string;
  subject: string;
  body: string;
  onClose: () => void;
  onSent?: (recipients: string[]) => void;
}) {
  const { contactMap, companyMap } = useGlobal();
  const candidates = project.participants
    .map((p) => ({ c: contactMap.get(p.contactId), role: p.role, dist: p.defaultDistribution }))
    .filter((x) => x.c && x.c.email)
    .sort((a, b) => (companyMap.get(a.c!.companyId || '')?.name || '').localeCompare(companyMap.get(b.c!.companyId || '')?.name || '', 'de'));
  const [to, setTo] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  const [q, setQ] = useState('');
  const [subject, setSubject] = useState(subject0);
  const [body, setBody] = useState(body0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<'link' | 'anhang'>('anhang');
  const [linkOk, setLinkOk] = useState(false);
  useEffect(() => {
    api<{ linkAvailable: boolean }>('/api/mail/config')
      .then((c) => {
        setLinkOk(c.linkAvailable);
        if (c.linkAvailable) setMode('link');
      })
      .catch(() => {});
  }, []);
  const ql = q.toLowerCase();
  const shown = candidates.filter((x) => !q || `${contactName(x.c)} ${x.c!.email} ${companyMap.get(x.c!.companyId || '')?.name || ''} ${x.role}`.toLowerCase().includes(ql));
  const send = async () => {
    setBusy(true);
    setErr('');
    try {
      const recipients = [...new Set([...to, ...extra.split(/[,;\s]+/).filter((x) => x.includes('@'))])];
      if (!recipients.length) throw new Error('Bitte mindestens einen Empfänger angeben.');
      await syncNow(); // noch nicht hochgeladene Dateien zuerst übertragen
      await waitUploaded(files.map((f) => f.id));
      const names: Record<string, string> = {};
      for (const x of candidates) if (x.c?.email) names[x.c.email] = contactName(x.c);
      await api('/api/mail/send', { body: { to: recipients, names, subject, text: body, fileIds: files, mode, projectId: project.id, kind } });
      onSent?.(recipients);
      alert(`An ${recipients.length} Empfänger versendet.`);
      onClose();
    } catch (e: any) {
      setErr(e.status ? e.message : e.message && !/fetch|network/i.test(e.message) ? e.message : 'Keine Verbindung zum Server – der Versand ist nur online möglich.');
    } finally {
      setBusy(false);
    }
  };
  const allShown = shown.length > 0 && shown.every((x) => to.includes(x.c!.email!));
  return (
    <Modal
      title={title}
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={busy || (!to.length && !extra)} onClick={send}>
            {busy ? 'Sende…' : 'Senden'}
          </button>
        </>
      }
    >
      {err && <div className="notice red">{err}</div>}
      <div className="tb-row" style={{ alignItems: 'center', gap: 8 }}>
        <h3 style={{ margin: 0 }}>Empfänger</h3>
        <input placeholder="Suchen …" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 220 }} />
        <label className="check" style={{ flex: '0 0 auto' }}>
          <input
            type="checkbox"
            checked={allShown}
            onChange={(e) => {
              const ids = shown.map((x) => x.c!.email!);
              setTo(e.target.checked ? [...new Set([...to, ...ids])] : to.filter((m) => !ids.includes(m)));
            }}
          />{' '}
          alle
        </label>
        <button className="btn small" onClick={() => setTo([...new Set(candidates.filter((x) => x.dist).map((x) => x.c!.email!))])} title="Projektbeteiligte mit Verteiler-Vorgabe">
          Verteiler-Vorgabe
        </button>
      </div>
      <div className="grid2" style={{ maxHeight: 240, overflowY: 'auto', marginTop: 6 }}>
        {shown.map(({ c, role }) => (
          <label key={c!.id} className="check">
            <input type="checkbox" checked={to.includes(c!.email!)} onChange={(e) => setTo(e.target.checked ? [...to, c!.email!] : to.filter((x) => x !== c!.email))} />
            {contactName(c)} <span className="muted small">{companyMap.get(c!.companyId || '')?.name || ''}{role ? ' · ' + role : ''}</span>
          </label>
        ))}
        {!candidates.length && <div className="muted small">Im Projekt sind keine Beteiligten mit E-Mail-Adresse eingetragen.</div>}
      </div>
      <label className="f" style={{ marginTop: 8 }}>
        Weitere Empfänger
        <input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="name@firma.at; …" />
      </label>
      <div className="row" style={{ margin: '6px 0' }}>
        <label className="check" style={{ flex: '0 0 auto' }}>
          <input type="radio" disabled={!linkOk} checked={mode === 'link'} onChange={() => setMode('link')} /> als persönlicher Link (Lesenachweis)
        </label>
        <label className="check" style={{ flex: '0 0 auto' }}>
          <input type="radio" checked={mode === 'anhang'} onChange={() => setMode('anhang')} /> als Anhang
        </label>
      </div>
      <label className="f">
        Betreff
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label className="f">
        Text
        <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <div className="small muted">Dateien: {files.map((f) => f.filename).join(', ')}</div>
    </Modal>
  );
}
