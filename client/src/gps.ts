// Aufnahmeort von Fotos: GPS aus den EXIF-Daten (JPEG), sonst Standort des Geräts beim Aufnehmen.
import type { FileGps } from '../../shared/src/index';

/** GPS-Koordinaten und Aufnahmezeit aus einem JPEG lesen (nur die ersten 256 kB werden gelesen) */
export async function readExifGps(file: Blob): Promise<FileGps | null> {
  try {
    const buf = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (buf.byteLength < 4 || buf.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 < buf.byteLength) {
      const marker = buf.getUint16(off);
      const len = buf.getUint16(off + 2);
      if (marker === 0xffe1 && buf.getUint32(off + 4) === 0x45786966) return parseTiff(buf, off + 10);
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
      off += 2 + len;
    }
  } catch {
    /* keine oder beschädigte EXIF-Daten */
  }
  return null;
}

function parseTiff(v: DataView, t: number): FileGps | null {
  const le = v.getUint16(t) === 0x4949;
  const u16 = (o: number) => v.getUint16(t + o, le);
  const u32 = (o: number) => v.getUint32(t + o, le);
  const ifd = (o: number) => {
    const n = u16(o);
    const tags = new Map<number, { type: number; count: number; valOff: number }>();
    for (let i = 0; i < n; i++) {
      const e = o + 2 + i * 12;
      tags.set(u16(e), { type: u16(e + 2), count: u32(e + 4), valOff: e + 8 });
    }
    return tags;
  };
  const ptr = (tag?: { type: number; count: number; valOff: number }) => {
    if (!tag) return 0;
    const size = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 } as Record<number, number>)[tag.type] || 1;
    return size * tag.count > 4 ? u32(tag.valOff) : tag.valOff;
  };
  const rationals = (tag?: { type: number; count: number; valOff: number }) => {
    if (!tag || tag.type !== 5) return null;
    const p = ptr(tag);
    const out: number[] = [];
    for (let i = 0; i < tag.count; i++) {
      const den = u32(p + i * 8 + 4);
      out.push(den ? u32(p + i * 8) / den : 0);
    }
    return out;
  };
  const ascii = (tag?: { type: number; count: number; valOff: number }) => {
    if (!tag) return '';
    const p = ptr(tag);
    let s = '';
    for (let i = 0; i < tag.count; i++) {
      const c = v.getUint8(t + p + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  };
  const ifd0 = ifd(u32(4));
  let takenAt: string | null = null;
  const exifPtr = ifd0.get(0x8769);
  if (exifPtr) {
    const ex = ifd(u32(exifPtr.valOff));
    const dt = ascii(ex.get(0x9003)) || ascii(ifd0.get(0x0132));
    const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(dt);
    if (m) takenAt = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  }
  const gpsPtr = ifd0.get(0x8825);
  if (!gpsPtr) return null;
  const g = ifd(u32(gpsPtr.valOff));
  const lat = rationals(g.get(2));
  const lng = rationals(g.get(4));
  if (!lat || !lng || lat.length < 3 || lng.length < 3) return null;
  const toDeg = (a: number[]) => a[0] + a[1] / 60 + a[2] / 3600;
  let la = toDeg(lat);
  let lo = toDeg(lng);
  if (ascii(g.get(1)).toUpperCase() === 'S') la = -la;
  if (ascii(g.get(3)).toUpperCase() === 'W') lo = -lo;
  if (!isFinite(la) || !isFinite(lo) || (la === 0 && lo === 0) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
  return { lat: round(la), lng: round(lo), source: 'exif', takenAt };
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** aktueller Standort des Geräts (fragt beim ersten Mal um Erlaubnis); null, wenn nicht verfügbar */
export function deviceLocation(timeout = 8000): Promise<FileGps | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation || !window.isSecureContext) return Promise.resolve(null);
  return new Promise((res) => {
    const timer = setTimeout(() => res(null), timeout + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        clearTimeout(timer);
        res({ lat: round(p.coords.latitude), lng: round(p.coords.longitude), acc: Math.round(p.coords.accuracy), source: 'geraet', takenAt: null });
      },
      () => {
        clearTimeout(timer);
        res(null);
      },
      { enableHighAccuracy: true, timeout, maximumAge: 120000 },
    );
  });
}

export const mapUrl = (g: { lat: number; lng: number }) => `https://www.openstreetmap.org/?mlat=${g.lat}&mlon=${g.lng}#map=19/${g.lat}/${g.lng}`;
export const gpsText = (g: { lat: number; lng: number }) => `${g.lat.toFixed(5)}, ${g.lng.toFixed(5)}`;
