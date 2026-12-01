import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@fortawesome/fontawesome-free/css/all.min.css';
import './styles.css';
import { APP_VERSION } from './version';

createRoot(document.getElementById('root')!).render(<App />);

// Persistenten Speicher anfordern (iPad/Safari löscht sonst ggf. Offline-Daten)
navigator.storage?.persist?.().catch(() => {});

// Offline-Speicher (Service Worker): regelmäßig nach neuen Versionen suchen und automatisch aktualisieren.
// Wichtig für das iPad, wo die App am Home-Bildschirm lange im Hintergrund weiterläuft.
import('virtual:pwa-register')
  .then(({ registerSW }) => {
    registerSW({
      immediate: true,
      onRegisteredSW(_url, reg) {
        if (!reg) return;
        const check = () => {
          reg.update().catch(() => {});
          checkVersion(reg);
        };
        checkVersion(reg);
        setInterval(check, 30 * 60 * 1000);
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
        window.addEventListener('online', check);
      },
    });
  })
  .catch(() => {});


/**
 * Läuft im Browser noch eine ältere App-Version als auf dem Server (z.B. weil der Offline-Speicher
 * unter einer anderen Adresse noch den alten Stand hält), wird sie aktualisiert und einmal neu geladen.
 */
async function checkVersion(reg: ServiceWorkerRegistration) {
  if (APP_VERSION === 'dev') return;
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    const { version } = await r.json();
    if (!version || version === 'dev' || version === APP_VERSION) {
      sessionStorage.removeItem('pw.reloadFor');
      return;
    }
    if (sessionStorage.getItem('pw.reloadFor') === version) return; // nur ein Versuch je Version
    sessionStorage.setItem('pw.reloadFor', version);
    await reg.update().catch(() => {});
    const sw = reg.installing || reg.waiting;
    if (sw) {
      await new Promise<void>((res) => {
        const t = setTimeout(res, 15000);
        sw.addEventListener('statechange', () => sw.state === 'activated' && (clearTimeout(t), res()));
      });
    }
    location.reload();
  } catch {
    /* offline */
  }
}
