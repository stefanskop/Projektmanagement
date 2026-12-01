// Reiter „06 Kosten“: Kostenverfolgung des Projekts eingebettet.
// Die Kostenverfolgung (eigene Seite, ~2,7 MB) wird nur EINMAL geladen – im Hintergrund, sobald ein Projekt
// geöffnet ist – und bleibt danach geladen. Beim Öffnen des Reiters wird nur noch das Projekt umgeschaltet.
import { useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useProjects } from '../data';
import { kostenUrl } from '../components/ProjectTabs';
import { rememberProject, useUser } from '../App';

/** Platzhalter der Route – die Anzeige übernimmt KostenHost */
export function KostenPage() {
  const { pid } = useParams();
  useEffect(() => {
    if (pid) rememberProject(pid);
  }, [pid]);
  return null;
}

export function KostenHost() {
  const loc = useLocation();
  const user = useUser();
  const { projects } = useProjects();
  const m = /^\/p\/([^/]+)(?:\/([^/]+))?/.exec(loc.pathname);
  const pid = m?.[1];
  const visible = !!pid && m?.[2] === 'kosten';
  const [mounted, setMounted] = useState(false);
  const [ready, setReady] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  // im Hintergrund vorladen, sobald ein Projekt offen ist (kurz verzögert, damit die aktuelle Seite zuerst lädt)
  useEffect(() => {
    if (mounted || !pid) return;
    if (visible) return setMounted(true);
    const t = setTimeout(() => setMounted(true), 2500);
    return () => clearTimeout(t);
  }, [pid, visible, mounted]);

  // Meldung der Kostenverfolgung: fertig gestartet
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== frame.current?.contentWindow) return;
      if (e.data?.type === 'pw-kosten-ready') setReady(true);
      if (e.data?.type === 'pw-kosten-opened') setOpened(e.data.pid);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  // Projekt umschalten, wenn der Reiter sichtbar wird
  const project = pid ? projects.find((p) => p.id === pid) : undefined;
  useEffect(() => {
    if (!visible || !ready || !project) return;
    const q = kostenUrl(project).split('?')[1];
    frame.current?.contentWindow?.postMessage({ type: 'pw-open', query: q }, location.origin);
  }, [visible, ready, project?.id]);

  if (!mounted) return visible ? <Loading /> : null;
  return (
    <>
      <iframe
        key={user.id}
        ref={frame}
        className={'kosten-frame' + (visible ? ' on' : ' off')}
        title="Kostenverfolgung"
        src="/kosten/?embed=1"
        aria-hidden={!visible}
        tabIndex={visible ? 0 : -1}
      />
      {visible && (!ready || opened !== pid) && <Loading />}
    </>
  );
}

function Loading() {
  return (
    <div className="kosten-loading">
      <i className="fa-solid fa-spinner fa-spin" /> Kostenverfolgung wird geladen …
    </div>
  );
}
