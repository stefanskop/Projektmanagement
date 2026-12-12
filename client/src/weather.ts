// Wetter am Besprechungstag über Open-Meteo (frei, ohne Schlüssel).
// Ort aus der Projektadresse (PLZ/Ort), Tageswerte für das Protokolldatum.
import type { ProtocolWeather } from '../../shared/src/index';

const WMO: Record<number, string> = {
  0: 'sonnig',
  1: 'überwiegend sonnig',
  2: 'teilweise bewölkt',
  3: 'bewölkt',
  45: 'Nebel',
  48: 'Raureifnebel',
  51: 'leichter Nieselregen',
  53: 'Nieselregen',
  55: 'starker Nieselregen',
  56: 'gefrierender Nieselregen',
  57: 'gefrierender Nieselregen',
  61: 'leichter Regen',
  63: 'Regen',
  65: 'starker Regen',
  66: 'gefrierender Regen',
  67: 'gefrierender Regen',
  71: 'leichter Schneefall',
  73: 'Schneefall',
  75: 'starker Schneefall',
  77: 'Schneegriesel',
  80: 'leichte Regenschauer',
  81: 'Regenschauer',
  82: 'heftige Regenschauer',
  85: 'Schneeschauer',
  86: 'starke Schneeschauer',
  95: 'Gewitter',
  96: 'Gewitter mit Hagel',
  99: 'Gewitter mit Hagel',
};

export const weatherLabel = (code?: number | null) => (code == null ? '' : WMO[code] || 'Wetter ' + code);

/** Ort aus einer Adresse wie "Esplanade 9, 4810 Gmunden" → { name: "Gmunden", zip: "4810" } */
export function placeOf(address: string): { name: string; zip?: string } | null {
  const parts = address.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  for (const p of [...parts].reverse()) {
    const m = /^(?:[A-Z]{1,2}-)?(\d{4,5})\s+(.+)$/.exec(p);
    if (m) return { name: m[2].replace(/\s*\(.*\)$/, ''), zip: m[1] };
  }
  const last = parts[parts.length - 1];
  return last && !/\d/.test(last) ? { name: last } : null;
}

async function getJson(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Wetterdienst nicht erreichbar (' + r.status + ')');
  return r.json();
}

const fmt = (n: number) => Math.round(n).toString();

export async function fetchWeather(address: string, date: string): Promise<ProtocolWeather> {
  const place = placeOf(address || '');
  if (!place) throw new Error('Aus der Projektadresse lässt sich kein Ort ablesen (z.B. „Straße 1, 4810 Gmunden“).');
  const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place.name)}&count=10&language=de&format=json`);
  const res: any[] = geo.results || [];
  if (!res.length) throw new Error(`Ort „${place.name}“ nicht gefunden.`);
  const hit = res.find((r) => place.zip && (r.postcodes || []).includes(place.zip)) || res.find((r) => ['AT', 'DE', 'CH'].includes(r.country_code)) || res[0];
  const today = new Date().toISOString().slice(0, 10);
  const daysAgo = (Date.parse(today) - Date.parse(date)) / 864e5;
  if (daysAgo < -15) throw new Error('Für dieses Datum gibt es noch keine Vorhersage (max. 16 Tage im Voraus).');
  const base = daysAgo > 80 ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
  const w = await getJson(
    `${base}?latitude=${hit.latitude}&longitude=${hit.longitude}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max&timezone=Europe%2FVienna&start_date=${date}&end_date=${date}`,
  );
  const d = w.daily || {};
  const code = d.weather_code?.[0] ?? null;
  const tmin = d.temperature_2m_min?.[0] ?? null;
  const tmax = d.temperature_2m_max?.[0] ?? null;
  const precip = d.precipitation_sum?.[0] ?? null;
  const wind = d.wind_speed_10m_max?.[0] ?? null;
  if (code == null && tmax == null) throw new Error('Für dieses Datum liegen keine Wetterdaten vor.');
  const parts = [weatherLabel(code)];
  if (tmin != null && tmax != null) parts.push(`${fmt(tmin)} bis ${fmt(tmax)} °C`);
  if (precip != null && precip >= 0.5) parts.push(`${precip.toLocaleString('de-AT', { maximumFractionDigits: 1 })} mm Niederschlag`);
  if (wind != null && wind >= 30) parts.push(`Wind bis ${fmt(wind)} km/h`);
  return { text: parts.filter(Boolean).join(', '), code, tmin, tmax, precip, wind, place: hit.name, fetchedAt: new Date().toISOString() };
}
