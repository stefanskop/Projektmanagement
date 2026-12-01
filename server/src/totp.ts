// Zeitbasierte Einmal-Codes (TOTP, RFC 6238) – kompatibel mit Google Authenticator, Microsoft Authenticator u.a.
import crypto from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer) {
  let bits = 0,
    value = 0,
    out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string) {
  const clean = s.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0,
    value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) continue;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function newSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function hotp(secret: string, counter: number) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

/** Prüft einen 6-stelligen Code (±1 Zeitschritt à 30 s). Liefert den Zeitschritt oder null. */
export function verifyTotp(secret: string, code: string, lastStep?: number | null): number | null {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const step = Math.floor(Date.now() / 30000);
  for (const d of [0, -1, 1]) {
    const s = step + d;
    if (lastStep && s <= lastStep) continue; // denselben Code nicht zweimal annehmen
    const a = Buffer.from(hotp(secret, s));
    if (crypto.timingSafeEqual(a, Buffer.from(c))) return s;
  }
  return null;
}

export function otpauthUrl(secret: string, account: string, issuer = 'Skop Projektmanagement') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** 10 Wiederherstellungscodes (je einmal verwendbar) */
export function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const s = base32Encode(crypto.randomBytes(5)).slice(0, 8).toLowerCase();
    return s.slice(0, 4) + '-' + s.slice(4);
  });
}

/** zum Testen */
export const _hotp = hotp;
