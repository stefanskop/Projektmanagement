// Projektsicherung herunterladen / einlesen
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getToken } from '../api';
import { ldb } from '../db';
import { syncNow } from '../sync';
import { Modal } from './ui';
import type { Project } from '../../../shared/src/index';

/** Download-Knopf (Server erstellt die Datei direkt aus der NAS-Datenbank) */
export function BackupButton({ project }: { project: Project }) {
  const download = async () => {
    const pending = await ldb.outbox.count();
    if (pending) {
      await syncNow();
      if ((await ldb.outbox.count()) && !confirm('Es sind noch nicht alle Änderungen dieses Geräts auf der NAS. Die Sicherung enthält nur den Stand der NAS. Trotzdem fortfahren?')) return;
    }
    const a = document.createElement('a');
    a.href = `/api/projects/${encodeURIComponent(project.id)}/backup?token=${encodeURIComponent(getToken() || '')}`;
    a.click();
  };
  return (
    <button className="btn" onClick={download} title="Ganzes Projekt als eine Datei sichern (Protokolle, Fotos, Pläne, Mängel, Terminpläne, Kosten, Kontakte)">
      <i className="fa-solid fa-download" /> Projektsicherung herunterladen
    </button>
  );
}

interface Result {
  projectId: string;
  name: string;
  mode: 'neu' | 'wiederhergestellt' | 'kopie';
  records: number;
  files: number;
  contacts: number;
  kosten: number;
  createdAt: string;
}

export function RestoreDialog({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<Result | null>(null);

  const upload = () => {
    if (!file) return;
    setErr('');
    setPct(0);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/projects/restore');
    xhr.setRequestHeader('Authorization', 'Bearer ' + (getToken() || ''));
    xhr.setRequestHeader('Content-Type', 'application/x-tar');
    xhr.upload.onprogress = (e) => e.lengthComputable && setPct(Math.round((e.loaded / e.total) * 100));
    xhr.onload = async () => {
      setPct(null);
      let j: any = {};
      try {
        j = JSON.parse(xhr.responseText);
      } catch {
        /* leer */
      }
      if (xhr.status >= 300) return setErr(j.error || `Fehler ${xhr.status}`);
      setRes(j);
      await syncNow();
    };
    xhr.onerror = () => {
      setPct(null);
      setErr('Server nicht erreichbar – das Einlesen ist nur mit Verbindung zur NAS möglich.');
    };
    xhr.send(file);
  };

  if (res)
    return (
      <Modal
        title="Projektsicherung eingelesen"
        onClose={onClose}
        actions={
          <>
            <button className="btn" onClick={onClose}>
              Schließen
            </button>
            <button
              className="btn primary"
              onClick={async () => {
                await syncNow();
                nav(`/p/${res.projectId}/projekt`);
                onClose();
              }}
            >
              Projekt öffnen
            </button>
          </>
        }
      >
        <p>
          <b>{res.name}</b> wurde {res.mode === 'kopie' ? 'als Kopie angelegt (das Projekt existiert bereits)' : res.mode === 'wiederhergestellt' ? 'wiederhergestellt' : 'angelegt'}.
        </p>
        <p className="small muted">
          {res.records} Datensätze · {res.files} Dateien · {res.contacts} Firmen/Kontakte ergänzt · Kostenverfolgung: {res.kosten ? 'übernommen' : 'keine bzw. bereits vorhanden'} · Sicherung vom{' '}
          {res.createdAt ? new Date(res.createdAt).toLocaleString('de-AT') : '?'}
        </p>
      </Modal>
    );

  return (
    <Modal
      title="Projektsicherung einlesen"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose} disabled={pct !== null}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!file || pct !== null} onClick={upload}>
            {pct !== null ? `Lade hoch … ${pct} %` : 'Einlesen'}
          </button>
        </>
      }
    >
      <p className="small">
        Eine <b>Projektsicherung</b> (.tar) wird in <i>00 Projektdaten → Projektsicherung herunterladen</i> erstellt. Sie enthält das ganze Projekt: Protokolle, Punkte, Einträge, Fotos, Pläne, Mängel,
        Terminpläne, Kostenverfolgung (inkl. Rechnungen) und die beteiligten Firmen &amp; Kontakte.
      </p>
      <ul className="small">
        <li>Gelöschtes bzw. nicht vorhandenes Projekt → wird <b>wiederhergestellt</b>.</li>
        <li>Projekt existiert noch → wird als <b>Kopie</b> angelegt (das bestehende bleibt unverändert).</li>
        <li>Vorhandene Firmen &amp; Kontakte werden nie überschrieben, fehlende ergänzt.</li>
      </ul>
      <label className="btn">
        <i className="fa-solid fa-folder-open" /> Datei wählen (.tar)
        <input type="file" accept=".tar,application/x-tar" hidden onChange={(e) => setFile(e.target.files?.[0] || null)} />
      </label>
      {file && (
        <span className="small" style={{ marginLeft: 10 }}>
          {file.name} ({(file.size / 1024 / 1024).toFixed(1)} MB)
        </span>
      )}
      {err && (
        <div className="notice" style={{ marginTop: 10 }}>
          {err}
        </div>
      )}
      <p className="small muted" style={{ marginTop: 14 }}>
        Protokolle aus <b>Baumaster</b> (PDF) übernehmen?{' '}
        <a
          href="/import"
          onClick={(e) => {
            e.preventDefault();
            onClose();
            nav('/import');
          }}
        >
          Baumaster-Import öffnen →
        </a>
      </p>
    </Modal>
  );
}
