// Sprachaufnahme als Anhang (Diktat, Besprechungsnotiz)
import { useEffect, useRef, useState } from 'react';
import { Modal } from './ui';

const TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];

export function AudioRecordDialog({ onAttach, onClose }: { onAttach: (f: File) => Promise<void> | void; onClose: () => void }) {
  const [state, setState] = useState<'bereit' | 'aufnahme' | 'fertig'>('bereit');
  const [secs, setSecs] = useState(0);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<any>(null);
  const cleanup = () => {
    clearInterval(timer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
  };
  useEffect(
    () => () => {
      cleanup();
    },
    [],
  );
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  const start = async () => {
    setErr('');
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('Aufnahme wird von diesem Browser nicht unterstützt.');
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const type = TYPES.find((t) => MediaRecorder.isTypeSupported?.(t));
      const r = new MediaRecorder(stream.current, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = () => {
        cleanup();
        const b = new Blob(chunks, { type: (r.mimeType || type || 'audio/webm').split(';')[0] });
        setBlob(b);
        setUrl(URL.createObjectURL(b));
        setState('fertig');
      };
      r.start(1000);
      rec.current = r;
      setSecs(0);
      timer.current = setInterval(() => setSecs((s) => s + 1), 1000);
      setState('aufnahme');
    } catch (e: any) {
      cleanup();
      setErr(/denied|NotAllowed/i.test(String(e?.name || e?.message)) ? 'Das Mikrofon ist für diese Seite nicht freigegeben (Browser-Einstellungen → Mikrofon erlauben).' : e.message || String(e));
    }
  };
  const stop = () => rec.current?.state === 'recording' && rec.current.stop();
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const attach = async () => {
    if (!blob) return;
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
    await onAttach(new File([blob], `Sprachnotiz ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())} (${mmss(secs)}).${ext}`, { type: blob.type }));
    onClose();
  };
  return (
    <Modal
      title="Sprachnotiz aufnehmen"
      onClose={() => (stop(), onClose())}
      actions={
        <>
          <button className="btn" onClick={() => (stop(), onClose())}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={state !== 'fertig'} onClick={attach}>
            Anhängen
          </button>
        </>
      }
    >
      <div className="rec-box">
        {state === 'aufnahme' ? (
          <button className="rec-btn on" onClick={stop} title="Aufnahme beenden">
            ⏹
          </button>
        ) : (
          <button className="rec-btn" onClick={start} title={state === 'fertig' ? 'Neu aufnehmen' : 'Aufnahme starten'}>
            🎙
          </button>
        )}
        <div>
          <div className="rec-time">{mmss(secs)}</div>
          <div className="small muted">{state === 'aufnahme' ? 'Aufnahme läuft … zum Beenden ⏹ tippen' : state === 'fertig' ? 'Fertig – anhören und anhängen, oder neu aufnehmen' : 'Zum Starten 🎙 tippen'}</div>
        </div>
      </div>
      {url && <audio controls src={url} style={{ width: '100%', marginTop: 12 }} />}
      {err && <div className="notice">{err}</div>}
      <p className="small muted">Die Aufnahme wird als Anhang beim Punkt gespeichert und im Protokoll-PDF namentlich aufgeführt. Für Text statt Audio den 🎤-Knopf im Eintrag verwenden.</p>
    </Modal>
  );
}
