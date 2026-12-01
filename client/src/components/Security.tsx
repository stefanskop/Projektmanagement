// Zwei-Faktor-Anmeldung (Google Authenticator u.a.), Geräteliste, Anmeldeprotokoll
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { api } from '../api';
import { useUser } from '../App';

export interface Security {
  totp: boolean;
  required: boolean;
  mustSetup: boolean;
}

interface Device {
  id: string;
  userId: string;
  userName: string;
  email: string;
  device: string;
  ua: string;
  ip: string;
  createdAt: string;
  lastSeen: string;
  mfa: boolean;
  current: boolean;
}

const dt = (iso?: string) => (iso ? new Date(iso).toLocaleString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

/** Browser/Gerät aus der Kennung lesbar machen */
export function uaLabel(ua: string) {
  if (!ua) return '';
  const os = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return [br, os].filter(Boolean).join(' auf ');
}

function Qr({ text }: { text: string }) {
  const svg = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
  }, [text]);
  return <div className="qr" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [ok, setOk] = useState(false);
  const user = useUser();
  const text = `Projektmanagement – Wiederherstellungscodes für ${user.email}\nErstellt am ${dt(new Date().toISOString())}\nJeder Code kann einmal statt des App-Codes verwendet werden.\n\n${codes.join('\n')}\n`;
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'Wiederherstellungscodes_Projektmanagement.txt';
    a.click();
  };
  return (
    <div>
      <div className="notice">
        <b>Wiederherstellungscodes – bitte sicher aufbewahren!</b> Damit kommen Sie hinein, falls das Handy verloren geht oder gewechselt wird. Jeder Code gilt nur einmal. Sie werden nur
        jetzt angezeigt.
      </div>
      <div className="rcodes">
        {codes.map((c) => (
          <code key={c}>{c}</code>
        ))}
      </div>
      <div className="row" style={{ gap: 8, margin: '10px 0' }}>
        <button className="btn" style={{ flex: 'none' }} onClick={download}>
          <i className="fa-solid fa-download" /> Als Datei speichern
        </button>
        <button className="btn" style={{ flex: 'none' }} onClick={() => navigator.clipboard?.writeText(text)}>
          <i className="fa-regular fa-copy" /> Kopieren
        </button>
        <button
          className="btn"
          style={{ flex: 'none' }}
          onClick={() => {
            const w = window.open('', '_blank');
            if (!w) return;
            w.document.write(`<pre style="font:14px monospace">${text.replace(/</g, '&lt;')}</pre>`);
            w.print();
          }}
        >
          <i className="fa-solid fa-print" /> Drucken
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> Ich habe die Codes gespeichert bzw. ausgedruckt.
      </label>
      <div style={{ marginTop: 10 }}>
        <button className="btn primary" disabled={!ok} onClick={onDone}>
          Fertig
        </button>
      </div>
    </div>
  );
}

/** Einrichtung der Zwei-Faktor-Anmeldung (Schritt für Schritt) */
export function TwoFactorSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; url: string } | null>(null);
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [revoked, setRevoked] = useState(0);
  useEffect(() => {
    api<{ secret: string; url: string }>('/api/me/2fa/setup', { method: 'POST' })
      .then(setSetup)
      .catch((e) => setErr(e.message));
  }, []);
  const enable = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ recovery: string[]; revoked: number }>('/api/me/2fa/enable', { body: { code } });
      setCodes(r.recovery);
      setRevoked(r.revoked);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (codes)
    return (
      <div>
        <h3 style={{ marginTop: 0 }}>✓ Zwei-Faktor-Anmeldung ist eingerichtet</h3>
        {revoked > 0 && <p className="small">{revoked} andere Geräte wurden abgemeldet und fragen bei der nächsten Anmeldung nach dem Code.</p>}
        <RecoveryCodes codes={codes} onDone={onDone} />
      </div>
    );
  return (
    <div>
      <ol className="steps">
        <li>
          <b>Google Authenticator</b> am Handy öffnen (falls nicht installiert: im App Store bzw. Google Play „Google Authenticator“ laden).
        </li>
        <li>
          Unten rechts auf <b>„+“</b> tippen → <b>„QR-Code scannen“</b> und diesen Code scannen:
          {setup && (
            <div className="qr-box">
              <Qr text={setup.url} />
              <div className="small">
                Scannen nicht möglich? „Einrichtungsschlüssel eingeben“ wählen:
                <br />
                Konto: <b>Skop Projektmanagement</b>
                <br />
                Schlüssel: <code className="secret">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
                <br />
                Art: zeitbasiert
              </div>
            </div>
          )}
        </li>
        <li>
          Den <b>6-stelligen Code</b>, den die App jetzt anzeigt, hier eingeben:
          <div className="row" style={{ gap: 8, marginTop: 6, alignItems: 'center' }}>
            <input
              className="code-in"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && code.length === 6 && enable()}
            />
            <button className="btn primary" style={{ flex: 'none' }} disabled={code.length !== 6 || busy || !setup} onClick={enable}>
              Bestätigen
            </button>
            {onCancel && (
              <button className="btn" style={{ flex: 'none' }} onClick={onCancel}>
                Abbrechen
              </button>
            )}
          </div>
        </li>
      </ol>
      {err && <div className="notice red">{err}</div>}
    </div>
  );
}

/** Pflicht-Einrichtung nach der Anmeldung (wenn vom Administrator vorgeschrieben) */
export function ForcedSetup({ onDone, onLogout }: { onDone: () => void; onLogout: () => void }) {
  const user = useUser();
  return (
    <div className="login-bg">
      <div className="login" style={{ maxWidth: 620 }}>
        <img src="/logo.png" alt="Skop Bauconsulting" style={{ maxWidth: 260 }} />
        <h1>Zwei-Faktor-Anmeldung einrichten</h1>
        <p className="small">
          Hallo {user.name}, zum Schutz der Projektdaten ist zusätzlich zum Passwort ein Code aus einer App am Handy vorgeschrieben. Die Einrichtung dauert etwa 2 Minuten und ist je Gerät nur
          einmal bei der Anmeldung nötig.
        </p>
        <TwoFactorSetup onDone={onDone} />
        <button className="btn" style={{ marginTop: 14 }} onClick={onLogout}>
          Abmelden
        </button>
      </div>
    </div>
  );
}

/** „Mein Konto“: Status, Einrichten/Ausschalten, neue Wiederherstellungscodes, eigene Geräte */
export function MySecurity() {
  const [st, setSt] = useState<{ enabled: boolean; recoveryLeft: number; required: boolean } | null>(null);
  const [mode, setMode] = useState<'' | 'setup' | 'codes'>('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const load = () => {
    api('/api/me/2fa').then(setSt).catch(() => {});
    api<Device[]>('/api/me/devices').then(setDevices).catch(() => {});
  };
  useEffect(load, []);
  if (!st) return null;
  return (
    <>
      <h3>Zwei-Faktor-Anmeldung</h3>
      {mode === 'setup' ? (
        <TwoFactorSetup
          onDone={() => {
            setMode('');
            load();
          }}
          onCancel={() => setMode('')}
        />
      ) : codes ? (
        <RecoveryCodes
          codes={codes}
          onDone={() => {
            setCodes(null);
            load();
          }}
        />
      ) : st.enabled ? (
        <div>
          <p>
            <span className="badge green">eingeschaltet</span> Bei der Anmeldung auf einem neuen Gerät wird zusätzlich der Code aus Google Authenticator abgefragt. Noch{' '}
            <b>{st.recoveryLeft}</b> Wiederherstellungscodes übrig.
          </p>
          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn"
              style={{ flex: 'none' }}
              onClick={async () => {
                const code = prompt('Für neue Wiederherstellungscodes bitte den aktuellen 6-stelligen Code aus der App eingeben:');
                if (!code) return;
                try {
                  setCodes((await api<{ recovery: string[] }>('/api/me/2fa/recovery', { body: { code } })).recovery);
                } catch (e: any) {
                  alert(e.message);
                }
              }}
            >
              Neue Wiederherstellungscodes
            </button>
            <button className="btn" style={{ flex: 'none' }} onClick={() => setMode('setup')} title="z.B. bei neuem Handy">
              Neues Handy einrichten
            </button>
            {!st.required && (
              <button
                className="btn danger"
                style={{ flex: 'none' }}
                onClick={async () => {
                  const password = prompt('Zum Ausschalten bitte Ihr Passwort eingeben:');
                  if (!password) return;
                  try {
                    await api('/api/me/2fa/disable', { body: { password } });
                    load();
                  } catch (e: any) {
                    alert(e.message);
                  }
                }}
              >
                Ausschalten
              </button>
            )}
          </div>
        </div>
      ) : (
        <div>
          <p>
            <span className="badge orange">nicht eingerichtet</span> Mit Zwei-Faktor-Anmeldung reicht ein gestohlenes Passwort nicht mehr aus, um an die Projektdaten zu kommen.
          </p>
          <button className="btn primary" onClick={() => setMode('setup')}>
            <i className="fa-solid fa-shield-halved" /> Jetzt einrichten (Google Authenticator)
          </button>
        </div>
      )}
      <h3>Meine angemeldeten Geräte</h3>
      <DeviceTable devices={devices} onRevoke={(d) => api('/api/me/devices/' + encodeURIComponent(d.id), { method: 'DELETE' }).then(load)} />
    </>
  );
}

function DeviceTable({ devices, onRevoke, showUser }: { devices: Device[]; onRevoke: (d: Device) => void; showUser?: boolean }) {
  return (
    <div className="tablewrap">
      <table className="list">
        <thead>
          <tr>
            {showUser && <th>Benutzer</th>}
            <th>Gerät</th>
            <th>Angemeldet am</th>
            <th>Zuletzt aktiv</th>
            <th>IP-Adresse</th>
            <th>2FA</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {devices.map((d) => (
            <tr key={d.id}>
              {showUser && <td>{d.userName}</td>}
              <td>
                {d.device}
                <div className="small muted">{uaLabel(d.ua)}</div>
              </td>
              <td className="small">{dt(d.createdAt)}</td>
              <td className="small">{dt(d.lastSeen)}</td>
              <td className="small">{d.ip}</td>
              <td>{d.mfa ? <span className="badge green">ja</span> : <span className="badge">nein</span>}</td>
              <td style={{ whiteSpace: 'nowrap' }}>
                {d.current ? (
                  <span className="badge">dieses Gerät</span>
                ) : (
                  <button className="btn small" onClick={() => confirm(`Gerät „${d.device}“${showUser ? ' von ' + d.userName : ''} abmelden?`) && onRevoke(d)}>
                    Abmelden
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!devices.length && (
            <tr>
              <td colSpan={7} className="muted">
                Keine Geräte angemeldet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Administrator: Pflicht für alle, Status aller Benutzer, alle Geräte, Anmeldeprotokoll */
export function SecurityAdminTab() {
  const [d, setD] = useState<{ required: boolean; users: any[]; devices: Device[]; log: any[] } | null>(null);
  const [err, setErr] = useState('');
  const [onlyFail, setOnlyFail] = useState(false);
  const load = () =>
    api('/api/admin/security')
      .then(setD)
      .catch((e) => setErr(e.message));
  useEffect(() => {
    load();
  }, []);
  if (!d) return err ? <div className="notice">{err}</div> : null;
  const log = d.log.filter((l) => !onlyFail || !l.ok);
  return (
    <>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Zwei-Faktor-Anmeldung</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={d.required}
            onChange={async (e) => {
              const required = e.target.checked;
              if (required && !confirm('Zwei-Faktor-Anmeldung für alle Benutzer vorschreiben?\n\nBenutzer ohne Einrichtung werden beim nächsten Öffnen durch die Einrichtung geführt und können bis dahin nicht arbeiten.')) return;
              try {
                await api('/api/admin/security', { body: { required } });
                load();
              } catch (e: any) {
                alert(e.message);
              }
            }}
          />{' '}
          <b>Für alle Benutzer vorschreiben</b> (empfohlen, da das Programm aus dem Internet erreichbar ist)
        </label>
        <div className="tablewrap" style={{ marginTop: 10 }}>
          <table className="list">
            <thead>
              <tr>
                <th>Benutzer</th>
                <th>E-Mail</th>
                <th>Rolle</th>
                <th>Zwei-Faktor</th>
                <th>Geräte</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.users.map((u) => (
                <tr key={u.id}>
                  <td>
                    {u.name}
                    {!u.active && <span className="badge"> deaktiviert</span>}
                  </td>
                  <td>{u.email}</td>
                  <td>{u.role === 'admin' ? 'Administrator' : 'Mitarbeiter'}</td>
                  <td>{u.totp ? <span className="badge green">eingerichtet · {u.recoveryLeft} Ersatzcodes</span> : <span className="badge orange">nicht eingerichtet</span>}</td>
                  <td>{d.devices.filter((x) => x.userId === u.id).length}</td>
                  <td>
                    {u.totp && (
                      <button
                        className="btn small"
                        title="z.B. wenn das Handy verloren ging: Benutzer muss sich neu anmelden und die App neu einrichten"
                        onClick={async () => {
                          if (!confirm(`Zwei-Faktor-Anmeldung von ${u.name} zurücksetzen?\n\nAlle Geräte von ${u.name} werden abgemeldet; bei der nächsten Anmeldung wird die App neu eingerichtet.`)) return;
                          await api(`/api/admin/users/${u.id}/2fa-reset`, { method: 'POST' });
                          load();
                        }}
                      >
                        Zurücksetzen
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Angemeldete Geräte aller Benutzer ({d.devices.length})</h3>
        <DeviceTable devices={d.devices} showUser onRevoke={(x) => api('/api/admin/devices/' + encodeURIComponent(x.id), { method: 'DELETE' }).then(load)} />
        <p className="small muted">„Abmelden“ beendet die Sitzung sofort; das Gerät muss sich neu anmelden (mit Passwort und Code).</p>
      </div>
      <div className="card">
        <div className="row" style={{ alignItems: 'center' }}>
          <h3 style={{ margin: 0, flex: 'none' }}>Anmeldeprotokoll</h3>
          <label className="check" style={{ flex: 'none' }}>
            <input type="checkbox" checked={onlyFail} onChange={(e) => setOnlyFail(e.target.checked)} /> nur fehlgeschlagene
          </label>
          <span className="small muted">letzte 300 Einträge · {d.log.filter((l) => !l.ok).length} fehlgeschlagen</span>
        </div>
        <div className="tablewrap" style={{ marginTop: 8, maxHeight: 420, overflowY: 'auto' }}>
          <table className="list">
            <thead>
              <tr>
                <th>Zeit</th>
                <th>E-Mail</th>
                <th>Ergebnis</th>
                <th>IP-Adresse</th>
                <th>Gerät</th>
              </tr>
            </thead>
            <tbody>
              {log.map((l) => (
                <tr key={l.id}>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>
                    {dt(l.ts)}
                  </td>
                  <td className="small">{l.email}</td>
                  <td className="small">{l.ok ? <span style={{ color: '#15803d' }}>✓ {l.info}</span> : <span style={{ color: '#b00045' }}>✗ {l.info}</span>}</td>
                  <td className="small">{l.ip}</td>
                  <td className="small">{uaLabel(l.ua)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
