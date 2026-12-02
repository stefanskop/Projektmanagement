// KI-Funktionen im Browser: Status (einmal geladen) und Aufruf über den Server (Schlüssel bleibt auf der NAS)
import { useEffect, useState } from 'react';
import { api } from './api';

export type AiTask = 'formulieren' | 'korrektur' | 'kuerzen' | 'kurztext' | 'zusammenfassung';
let statusP: Promise<boolean> | null = null;
const listeners = new Set<(v: boolean) => void>();

export function refreshAiStatus() {
  statusP = api<{ enabled: boolean }>('/api/ai/status')
    .then((r) => r.enabled)
    .catch(() => false);
  statusP.then((v) => listeners.forEach((l) => l(v)));
  return statusP;
}

/** true, wenn der Administrator die KI aktiviert hat */
export function useAiEnabled() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    listeners.add(setOn);
    (statusP || refreshAiStatus()).then(setOn);
    return () => void listeners.delete(setOn);
  }, []);
  return on;
}

export async function runAi(task: AiTask, text: string): Promise<string> {
  const r = await api<{ text: string }>('/api/ai/run', { body: { task, text } });
  return r.text;
}
