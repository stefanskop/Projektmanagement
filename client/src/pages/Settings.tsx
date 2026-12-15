import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import { save, ldb } from '../db';
import { useSettings, addFile, useFileUrl } from '../data';
import { LazyInput, LazyTextarea, StringListEditor, Modal } from '../components/ui';
import { SyncBadge, useUser } from '../App';
import { MySecurity, SecurityAdminTab } from '../components/Security';
import { APP_VERSION } from '../version';
import type { Settings, PdfLayout, ProtocolTypeDef, UserInfo } from '../../../shared/src/index';

export function SettingsPage({ onLogout }: { onLogout: () => void }) {
  const user = useUser();
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState(isAdmin ? 'firma' : 'konto');
  const tabs = [
    ...(isAdmin
      ? [
          ['firma', 'Firma & Texte'],
          ['design', 'Logo & Design'],
          ['arten', 'Protokollarten'],
          ['listen', 'Listen'],
          ['pdf', 'PDF-Layout'],
          ['mail', 'E-Mail-Versand'],
          ['benutzer', 'Benutzer'],
          ['sicherheit', 'Sicherheit & Geräte'],
          ['sicherung', 'Sicherung'],
          ['ki', 'KI-Einstellungen'],
        ]
      : []),
    ['konto', 'Mein Konto'],
  ];
  return (
    <>
      <div className="topbar">
        <h1>Einstellungen</h1>
        <div className="grow" />
      </div>
      <div className="tabs">
        {tabs.map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'firma' && <CompanyTab />}
      {tab === 'design' && <DesignTab />}
      {tab === 'arten' && <TypesTab />}
      {tab === 'listen' && <ListsTab />}
      {tab === 'pdf' && <PdfTab />}
      {tab === 'mail' && <MailTab />}
      {tab === 'benutzer' && <UsersTab />}
      {tab === 'sicherheit' && <SecurityAdminTab />}
      {tab === 'sicherung' && <BackupTab />}
      {tab === 'ki' && <AiTab />}
      {tab === 'konto' && <AccountTab onLogout={onLogout} />}
    </>
  );
}

const setS = (patch: Partial<Settings>) => save<Settings>('settings', 'settings', patch);

type AiProv = 'anthropic' | 'openai' | 'gemini' | 'mistral' | 'custom';
const AI_INFO: Record<AiProv, { presets: [string, string][]; console: string; privacy: ReactNode; placeholder: string }> = {
  anthropic: {
    presets: [
      ['claude-opus-5-5', 'Claude Opus 5.5 – beste Qualität'],
      ['claude-sonnet-5-5', 'Claude Sonnet 5.5 – schneller, günstiger'],
      ['claude-haiku-5-5', 'Claude Haiku 5.5 – am schnellsten, am günstigsten'],
    ],
    console: 'console.anthropic.com → API Keys',
    placeholder: 'sk-ant-…',
    privacy: (
      <>
        Übermittlung an Anthropic (USA). API-Daten werden nach den kommerziellen Bedingungen nicht zum Training verwendet.{' '}
        <a href="https://www.anthropic.com/legal/commercial-terms" target="_blank" rel="noreferrer">
          Bedingungen
        </a>
      </>
    ),
  },
  openai: {
    presets: [
      ['gpt-5', 'GPT-5'],
      ['gpt-5-mini', 'GPT-5 mini – günstiger'],
    ],
    console: 'platform.openai.com → API keys (eigenes API-Konto, nicht das ChatGPT-Abo)',
    placeholder: 'sk-…',
    privacy: (
      <>
        Übermittlung an OpenAI (USA). API-Daten werden laut OpenAI standardmäßig nicht zum Training verwendet.{' '}
        <a href="https://openai.com/policies/business-terms" target="_blank" rel="noreferrer">
          Bedingungen
        </a>
      </>
    ),
  },
  gemini: {
    presets: [
      ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite – schnell, günstig'],
    ],
    console: 'aistudio.google.com → API-Schlüssel abrufen',
    placeholder: 'AIza… oder AQ.…',
    privacy: (
      <>
        Übermittlung an Google (USA). <b>Achtung:</b> beim kostenlosen Kontingent darf Google die Daten zur Verbesserung verwenden – für Protokolle nur mit aktivierter Abrechnung (Paid Tier) nutzen.{' '}
        <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noreferrer">
          Bedingungen
        </a>
      </>
    ),
  },
  mistral: {
    presets: [
      ['mistral-large-latest', 'Mistral Large'],
      ['mistral-medium-latest', 'Mistral Medium'],
      ['mistral-small-latest', 'Mistral Small – günstiger'],
    ],
    console: 'console.mistral.ai → API Keys',
    placeholder: 'Schlüssel',
    privacy: (
      <>
        Übermittlung an Mistral AI (Frankreich, Verarbeitung in der EU) – datenschutzrechtlich die einfachste Variante unter den Cloud-Anbietern.{' '}
        <a href="https://mistral.ai/terms" target="_blank" rel="noreferrer">
          Bedingungen
        </a>
      </>
    ),
  },
  custom: {
    presets: [],
    console: 'z.B. Ollama oder LM Studio im eigenen Netzwerk – Adresse der OpenAI-kompatiblen Schnittstelle (…/v1)',
    placeholder: 'optional',
    privacy: <>Die Texte bleiben bei einem Server im eigenen Netzwerk im Haus. Qualität hängt stark vom Modell und der Hardware ab.</>,
  },
};

function AiTab() {
  type Cfg = {
    enabled: boolean;
    provider: AiProv;
    providers: { id: AiProv; name: string; keyHint: string; configured: boolean; hint: string }[];
    models: Partial<Record<AiProv, string>>;
    baseUrl: string;
    effort: string;
    activatedAt?: string;
    activatedBy?: string;
  };
  const [c, setC] = useState<Cfg | null>(null);
  const [key, setKey] = useState('');
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [list, setList] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  const [test, setTest] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    api('/api/admin/ai')
      .then((r: Cfg) => {
        setC(r);
        setUrl(r.baseUrl || '');
        setModel(r.models[r.provider] || '');
      })
      .catch((e) => setMsg(e.message));
  useEffect(() => {
    load();
  }, []);
  const post = async (body: any) => {
    setMsg('');
    try {
      await api('/api/admin/ai', { body });
      await load();
      const { refreshAiStatus } = await import('../ai');
      refreshAiStatus();
      return true;
    } catch (e: any) {
      setMsg(e.message);
      return false;
    }
  };
  if (!c) return msg ? <div className="notice">{msg}</div> : null;
  const P = c.providers.find((p) => p.id === c.provider)!;
  const info = AI_INFO[c.provider];
  const configured = P.configured;
  const choose = async (p: AiProv) => {
    if (p === c.provider) return;
    if (c.enabled && !c.providers.find((x) => x.id === p)?.configured && !confirm('Für diesen Anbieter ist noch kein Schlüssel gespeichert – die KI ist bis zum Eintragen deaktiviert. Fortfahren?')) return;
    setList([]);
    setTest('');
    await post({ provider: p, ...(!c.models[p] && AI_INFO[p].presets.length ? { model: AI_INFO[p].presets[0][0] } : {}) });
  };
  const loadModels = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api('/api/admin/ai/models');
      setList(r.models || []);
      if (!r.models?.length) setMsg('Der Anbieter hat keine Modelle gemeldet.');
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };
  const opts = [...info.presets, ...list.filter((m) => !info.presets.some(([id]) => id === m)).map((m) => [m, m] as [string, string])];
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>
        <i className="fa-solid fa-wand-magic-sparkles" /> KI im Programm {c.enabled ? 'aktiviert' : 'aktivieren'}
      </h3>
      <p className="small">
        Die KI hilft beim Schreiben der Protokolle: Stichworte oder Diktate <b>ausformulieren</b>, <b>Rechtschreibung korrigieren</b>, <b>kürzen</b> und einen <b>Kurztext vorschlagen</b> (✨-Knopf im
        Eintrag bzw. neben dem Kurztext). Nach dem Aktivieren steht das allen Benutzern in allen Projekten zur Verfügung. Übertragen wird nur der Text, für den die KI ausdrücklich aufgerufen wird – über
        eine verschlüsselte Verbindung direkt von Ihrer NAS zum gewählten Anbieter.
      </p>
      <label className="f">
        Anbieter
        <div className="kc-seg ai-prov" style={{ flexWrap: 'wrap' }}>
          {c.providers.map((p) => (
            <button key={p.id} className={p.id === c.provider ? 'on' : ''} onClick={() => choose(p.id)}>
              {p.name}
              {p.configured && <i className="fa-solid fa-key" style={{ marginLeft: 6, opacity: 0.6 }} title="Schlüssel gespeichert" />}
            </button>
          ))}
        </div>
      </label>
      <p className="small" style={{ background: '#f8fafc', padding: '6px 10px', borderRadius: 6 }}>
        <b>Datenschutz:</b> {info.privacy}. Personenbezogene Angaben in Protokolltexten bitte in Ihrer Datenschutzinformation berücksichtigen.
      </p>
      <div className="grid2">
        <div>
          {c.provider === 'custom' && (
            <label className="f">
              Server-Adresse
              <span className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
                <input value={url} placeholder="http://192.168.178.102:11434/v1" onChange={(e) => setUrl(e.target.value)} />
                <button className="btn" style={{ flex: 'none' }} disabled={url === c.baseUrl} onClick={() => post({ baseUrl: url })}>
                  Speichern
                </button>
              </span>
            </label>
          )}
          <label className="f">
            API-Schlüssel {P.hint && <span className="badge green">gespeichert {P.hint}</span>}
            <span className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
              <input type="password" autoComplete="off" value={key} placeholder={P.hint ? 'neuen Schlüssel eintragen, um ihn zu ersetzen' : info.placeholder} onChange={(e) => setKey(e.target.value)} />
              <button className="btn" style={{ flex: 'none' }} disabled={!key.trim()} onClick={() => post({ apiKey: key }).then((ok) => ok && setKey(''))}>
                Speichern
              </button>
            </span>
            <span className="small muted">
              Erstellen unter {info.console}. Der Schlüssel wird nur auf Ihrer NAS gespeichert und nie an die Geräte übertragen. Abrechnung nach Verbrauch über Ihr Konto beim Anbieter.
            </span>
          </label>
        </div>
        <label className="f">
          Modell
          <span className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
            {opts.length ? (
              <select value={opts.some(([id]) => id === model) ? model : '__x'} onChange={(e) => e.target.value !== '__x' && (setModel(e.target.value), post({ model: e.target.value }))}>
                {!opts.some(([id]) => id === model) && <option value="__x">{model || '– bitte wählen –'}</option>}
                {opts.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            ) : (
              <input value={model} placeholder="Modellname, z.B. llama3.1" onChange={(e) => setModel(e.target.value)} onBlur={() => model !== (c.models[c.provider] || '') && post({ model })} />
            )}
            <button className="btn" style={{ flex: 'none' }} disabled={!configured || busy} onClick={loadModels} title="Verfügbare Modelle beim Anbieter abfragen">
              {busy ? '…' : 'Modelle laden'}
            </button>
          </span>
          {opts.length > 0 && (
            <span className="small muted">
              anderes Modell:{' '}
              <input
                style={{ width: 200, display: 'inline-block' }}
                placeholder="Modellname eintippen"
                onKeyDown={(e) => {
                  const v = (e.target as HTMLInputElement).value.trim();
                  if (e.key === 'Enter' && v) {
                    setModel(v);
                    post({ model: v });
                  }
                }}
              />
            </span>
          )}
          {c.provider === 'anthropic' && (
            <>
              <span className="small muted">Gründlichkeit</span>
              <select value={c.effort} onChange={(e) => post({ effort: e.target.value })}>
                <option value="low">niedrig – schnelle Antworten (empfohlen für Texte)</option>
                <option value="medium">mittel</option>
                <option value="high">hoch</option>
              </select>
            </>
          )}
        </label>
      </div>
      {msg && <div className="notice">{msg}</div>}
      <div className="row" style={{ gap: 8, alignItems: 'center', marginTop: 6 }}>
        {c.enabled ? (
          <button className="btn" style={{ flex: 'none' }} onClick={() => post({ enabled: false })}>
            KI deaktivieren
          </button>
        ) : (
          <button className="btn primary" style={{ flex: 'none' }} disabled={!configured} onClick={() => confirm(`KI für alle Benutzer aktivieren?\n\nAnbieter: ${P.name}\nDamit bestätigen Sie dessen Nutzungs- und Datenschutzbedingungen.`) && post({ enabled: true })}>
            KI im Programm aktivieren
          </button>
        )}
        {configured && (
          <button
            className="btn"
            style={{ flex: 'none' }}
            onClick={async () => {
              setTest('Teste …');
              try {
                if (!c.enabled) return setTest('Zum Testen zuerst aktivieren.');
                const { runAi } = await import('../ai');
                setTest('✓ ' + (await runAi('formulieren', 'estrich og fertig, trocknung bis kw 3, maler danach, ÖBA prüft feuchte')));
              } catch (e: any) {
                setTest('✗ ' + (e.message || e));
              }
            }}
          >
            Testen
          </button>
        )}
        {P.hint && (
          <button className="btn danger" style={{ flex: 'none' }} onClick={() => confirm(`API-Schlüssel für ${P.name} löschen?`) && post({ clearKey: true })}>
            Schlüssel löschen
          </button>
        )}
        {c.activatedAt && c.enabled && (
          <span className="small muted">
            aktiviert am {new Date(c.activatedAt).toLocaleDateString('de-AT')} von {c.activatedBy} · aktiv: {P.name}, {c.models[c.provider]}
          </span>
        )}
      </div>
      {test && <div className="card small" style={{ marginTop: 10, whiteSpace: 'pre-wrap', background: '#f8fafc' }}>{test}</div>}
    </div>
  );
}

function DesignTab() {
  const s = useSettings();
  const logo = useFileUrl(s.logoFileId);
  const head = useFileUrl(s.headerBannerFileId);
  const foot = useFileUrl(s.footerBannerFileId);
  const [busy, setBusy] = useState(false);
  const upload = async (f: File | undefined, key: 'logoFileId' | 'headerBannerFileId' | 'footerBannerFileId') => {
    if (!f) return;
    // Banner nicht verkleinern (Druckqualität), Logo wie bisher
    setS({ [key]: await addFile(f, null, f.name, { keepOriginal: key !== 'logoFileId' }) } as any);
  };
  const testPdf = async () => {
    setBusy(true);
    const w = window.open('', '_blank');
    try {
      const { makePdfBlob, defaultLogo, imageDataUrl } = await import('../pdfgen');
      const lg = s.logoFileId ? await imageDataUrl(s.logoFileId) : await defaultLogo();
      const blob = await makePdfBlob({
        pageSize: 'A4',
        pageMargins: [40, 62, 40, 46],
        defaultStyle: { font: 'Roboto', fontSize: 10 },
        header: { columns: [{ text: [s.companyName, s.companyAddress].filter(Boolean).join(' - '), fontSize: 7.5, margin: [40, 34, 0, 0] }, lg ? { image: lg, fit: [120, 34], alignment: 'right', margin: [0, 18, 40, 0] } : ''] },
        footer: (p: number, n: number) => ({ columns: [{ text: 'Testseite Kopf-/Fußbanner', fontSize: 7.5, color: '#6b6b6b' }, { text: `Seite ${p}/${n}`, alignment: 'right', fontSize: 8 }], margin: [40, 14, 40, 0] }),
        content: [{ text: 'Testdokument', fontSize: 18, bold: true }, { text: 'So erscheinen Kopf- und Fußbanner in Protokollen, Mängellisten, Suchergebnissen und Listen.\n\n'.repeat(3) }],
      });
      const url = URL.createObjectURL(blob);
      if (w) w.location.href = url;
    } finally {
      setBusy(false);
    }
  };
  const slot = (label: string, key: 'headerBannerFileId' | 'footerBannerFileId', url?: string) => (
    <div className="banner-slot">
      <div className="f-label">{label}</div>
      {url ? <img src={url} alt={label} className="banner-prev" /> : <div className="banner-empty">kein {label}</div>}
      <div className="row" style={{ gap: 8, marginTop: 6 }}>
        <label className="btn small" style={{ flex: 'none' }}>
          <i className="fa-solid fa-upload" /> {label} hochladen
          <input type="file" accept="image/png,image/jpeg" hidden onChange={(e) => (upload(e.target.files?.[0], key), (e.target.value = ''))} />
        </label>
        {s[key] && (
          <button className="btn small" style={{ flex: 'none' }} onClick={() => setS({ [key]: null } as any)}>
            Entfernen
          </button>
        )}
      </div>
    </div>
  );
  return (
    <>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Firmenlogo</h3>
        <p className="small muted">Das Logo erscheint auf der Startseite, in der Kopfzeile des Programms und in allen PDF-Dokumenten (Protokolle, Terminpläne, Listen).</p>
        <div className="row" style={{ alignItems: 'center' }}>
          <img src={logo || '/logo.png'} style={{ maxWidth: 240, maxHeight: 80, flex: '0 0 auto', border: '1px solid var(--line)', borderRadius: 6, padding: 6, background: '#fff' }} alt="Logo" />
          <label className="btn" style={{ flex: '0 0 auto' }}>
            <i className="fa-solid fa-upload" /> Anderes Logo wählen
            <input type="file" accept="image/png,image/jpeg" hidden onChange={(e) => upload(e.target.files?.[0], 'logoFileId')} />
          </label>
          {s.logoFileId && (
            <button className="btn" style={{ flex: '0 0 auto' }} onClick={() => setS({ logoFileId: null })}>
              Standardlogo
            </button>
          )}
        </div>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Kopf- und Fußbanner für PDF-Dokumente</h3>
        <p className="small">
          Der Kopfbanner wird oberhalb, der Fußbanner unterhalb des Inhalts jeder Seite eingefügt – in Protokollen, Mängellisten/Mängelrügen, Suchergebnissen, Gewerke- und Beteiligtenlisten.
          <br />
          <b>Empfohlene Bannergröße: 2003 × 400 Pixel</b> (auch kleiner oder schmäler möglich, z.B. 2003 × 200 px). PNG oder JPG.
        </p>
        <div className="grid2">
          {slot('Kopfbanner', 'headerBannerFileId', head)}
          {slot('Fußbanner', 'footerBannerFileId', foot)}
        </div>
        <label className="check" style={{ marginTop: 10 }}>
          <input type="checkbox" checked={s.bannerReplacesHeader !== false} onChange={(e) => setS({ bannerReplacesHeader: e.target.checked })} /> Kopfbanner ersetzt die Standard-Kopfzeile (Firmenzeile und Logo) –
          sinnvoll, wenn das Logo im Banner enthalten ist
        </label>
        <button className="btn" style={{ marginTop: 10 }} disabled={busy} onClick={testPdf}>
          <i className="fa-regular fa-file-pdf" /> Test-PDF anzeigen
        </button>
      </div>
    </>
  );
}

function CompanyTab() {
  const s = useSettings();
  const logo = useFileUrl(s.logoFileId);
  return (
    <div className="card">
      <div className="grid2">
        <label className="f">
          Firmenname
          <LazyInput value={s.companyName} onSave={(v) => setS({ companyName: v })} />
        </label>
        <label className="f">
          Adresse (Kopfzeile)
          <LazyInput value={s.companyAddress} onSave={(v) => setS({ companyAddress: v })} />
        </label>
        <label className="f">
          E-Mail
          <LazyInput value={s.companyEmail} onSave={(v) => setS({ companyEmail: v })} />
        </label>
        <label className="f">
          Telefon
          <LazyInput value={s.companyPhone} onSave={(v) => setS({ companyPhone: v })} />
        </label>
      </div>
      <p className="small muted">
        <img src={logo || '/logo.png'} style={{ height: 28, verticalAlign: 'middle', marginRight: 8 }} alt="Logo" /> Logo, Kopf- und Fußbanner: Reiter „Logo &amp; Design“.
      </p>
      <label className="f">
        Endtext (Vorgabe für alle Protokolle)
        <LazyTextarea value={s.endText} rows={4} onSave={(v) => setS({ endText: v })} />
      </label>
      <label className="f" style={{ maxWidth: 320 }}>
        Bezeichnung der datierten Einträge im PDF
        <select value={s.entryLabel} onChange={(e) => setS({ entryLabel: e.target.value })}>
          <option value="Anm.">Anm. 26.11.2026:</option>
          <option value="Eintrag">Eintrag 26.11.2026:</option>
          <option value="Stand">Stand 26.11.2026:</option>
        </select>
      </label>
      <label className="f">
        Unterschriftszeile
        <LazyInput value={s.signature} onSave={(v) => setS({ signature: v })} />
      </label>
      <h3>E-Mail-Vorlage</h3>
      <div className="muted small">Platzhalter: {'{projekt} {protokoll} {datum} {bezeichnung} {firma}'}</div>
      <label className="f">
        Betreff
        <LazyInput value={s.mailSubjectTemplate} onSave={(v) => setS({ mailSubjectTemplate: v })} />
      </label>
      <label className="f">
        Text
        <LazyTextarea rows={7} value={s.mailBodyTemplate} onSave={(v) => setS({ mailBodyTemplate: v })} />
      </label>
      <h3>Einladung zur nächsten Besprechung</h3>
      <div className="muted small">Platzhalter: {'{projekt} {besprechung} {datum} {wochentag} {zeit} {ort} {hinweis} {firma}'}</div>
      <label className="f">
        Betreff
        <LazyInput value={s.inviteSubjectTemplate} onSave={(v) => setS({ inviteSubjectTemplate: v })} />
      </label>
      <label className="f">
        Text
        <LazyTextarea rows={9} value={s.inviteBodyTemplate} onSave={(v) => setS({ inviteBodyTemplate: v })} />
      </label>
      <h3>Fotos</h3>
      <label className="check" style={{ display: 'flex' }}>
        <input type="checkbox" checked={s.photoGps !== false} onChange={(e) => setS({ photoGps: e.target.checked })} /> Aufnahmeort zu Fotos speichern (aus dem Foto, sonst Standort des Geräts beim Aufnehmen)
      </label>
    </div>
  );
}

function TypesTab() {
  const s = useSettings();
  const upd = (i: number, patch: Partial<ProtocolTypeDef>) => setS({ protocolTypes: s.protocolTypes.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  return (
    <div className="card">
      <div className="tablewrap">
        <table className="list">
          <thead>
            <tr>
              <th>Bezeichnung</th>
              <th style={{ width: 110 }}>Präfix</th>
              <th style={{ width: 170 }}>Art</th>
              <th className="c" style={{ width: 70 }}>
                Mängel
              </th>
              <th className="c" style={{ width: 70 }}>
                aktiv
              </th>
            </tr>
          </thead>
          <tbody>
            {s.protocolTypes.map((t, i) => (
              <tr key={t.key}>
                <td>
                  <LazyInput value={t.name} onSave={(v) => upd(i, { name: v })} />
                </td>
                <td>
                  <LazyInput value={t.prefix} onSave={(v) => upd(i, { prefix: v.toUpperCase().replace(/\s/g, '') })} />
                </td>
                <td>
                  <select value={t.mode} onChange={(e) => upd(i, { mode: e.target.value as any })}>
                    <option value="fortlaufend">fortlaufend (gesperrt)</option>
                    <option value="standard">Standard (frei)</option>
                    <option value="kurz">Kurz (Checkliste / To-do)</option>
                  </select>
                </td>
                <td className="c" title="Neue Punkte dieser Protokollart sind Mängel">
                  <input type="checkbox" checked={!!t.defects} onChange={(e) => upd(i, { defects: e.target.checked })} />
                </td>
                <td className="c">
                  <input type="checkbox" checked={t.active} onChange={(e) => upd(i, { active: e.target.checked })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        className="btn"
        style={{ marginTop: 10 }}
        onClick={() => {
          const name = prompt('Bezeichnung der neuen Protokollart');
          if (!name) return;
          const prefix = (prompt('Präfix für die Nummer (z.B. BBP)') || name.slice(0, 3)).toUpperCase();
          setS({ protocolTypes: [...s.protocolTypes, { key: prefix + '_' + Date.now().toString(36), name, prefix, mode: 'fortlaufend', active: true }] });
        }}
      >
        + Protokollart
      </button>
      <p className="muted small">Hinweis: Eine Änderung des Präfixes wirkt nur auf neue Protokolle; bestehende Nummern bleiben unverändert.</p>
    </div>
  );
}

function ListsTab() {
  const s = useSettings();
  return (
    <div className="grid3">
      <div className="card">
        <h3>Zusatzfeld (Gliederung)</h3>
        <StringListEditor value={s.categories} onChange={(v) => setS({ categories: v })} />
      </div>
      <div className="card">
        <h3>Typen</h3>
        <StringListEditor value={s.itemTypes} onChange={(v) => setS({ itemTypes: v })} />
      </div>
      <div className="card">
        <h3>Gewerke</h3>
        <StringListEditor value={s.trades} onChange={(v) => setS({ trades: v })} />
      </div>
      <div className="card">
        <h3>Mangelarten</h3>
        <StringListEditor value={s.defectTypes} onChange={(v) => setS({ defectTypes: v })} />
      </div>
      <p className="muted small">Ein Eintrag pro Zeile. Die Reihenfolge entspricht der Sortierung im Protokoll. Projekte können eigene Listen verwenden (Projektdaten).</p>
    </div>
  );
}

function PdfTab() {
  const s = useSettings();
  const L = s.pdf;
  const set = (patch: Partial<PdfLayout>) => setS({ pdf: { ...L, ...patch } });
  const C = ({ k, label }: { k: keyof PdfLayout; label: string }) => (
    <label className="check" style={{ display: 'flex' }}>
      <input type="checkbox" checked={!!L[k]} onChange={(e) => set({ [k]: e.target.checked } as any)} /> {label}
    </label>
  );
  const F = ({ k, label }: { k: keyof PdfLayout['fields']; label: string }) => (
    <label className="check" style={{ display: 'flex' }}>
      <input type="checkbox" checked={L.fields[k]} onChange={(e) => set({ fields: { ...L.fields, [k]: e.target.checked } })} /> {label}
    </label>
  );
  return (
    <>
      <div className="card">
        <h3>Allgemein</h3>
        <div className="grid2">
          {C({ k: 'showCompanyHeader', label: 'Eigene Firmendaten anführen' })}
          {C({ k: 'showProjectNumber', label: 'Projektnummer andrucken' })}
          {C({ k: 'showProtocolNumber', label: 'Protokollnummer andrucken' })}
          {C({ k: 'showProjectAddress', label: 'Projektadresse andrucken' })}
          {C({ k: 'showWeather', label: 'Wetter andrucken (wenn im Protokoll erfasst)' })}
        </div>
        <h3>Kontakte</h3>
        <div className="grid2">
          {C({ k: 'showAttendees', label: 'Beteiligtenliste andrucken' })}
          {C({ k: 'allProjectContacts', label: 'Alle Kontakte des Projekts einfügen' })}
        </div>
        <h3>Einträge</h3>
        <div className="grid2">
          {C({ k: 'entriesOnSecondPage', label: 'Einträge auf 2. Seite beginnen' })}
          {C({ k: 'keepEntryTogether', label: 'Eintrag am Seitenende nicht teilen' })}
          {C({ k: 'newPagePerEntry', label: 'Neue Seite je Eintrag' })}
        </div>
        <label className="f" style={{ maxWidth: 260, marginTop: 8 }}>
          Bilder
          <select value={L.imageSize} onChange={(e) => set({ imageSize: e.target.value as any })}>
            <option value="none">Keine</option>
            <option value="small">Klein</option>
            <option value="medium">Mittel</option>
            <option value="large">Groß</option>
          </select>
        </label>
      </div>
      <div className="card">
        <h3>Eintrags-Details</h3>
        <div className="grid3">
          {F({ k: 'company', label: 'Firma' })}
          {F({ k: 'responsible', label: 'Zuständig' })}
          {F({ k: 'observer', label: 'Beobachter' })}
          {F({ k: 'itemType', label: 'Typ' })}
          {F({ k: 'trade', label: 'Gewerk' })}
          {F({ k: 'category', label: 'Zusatzfeld' })}
          {F({ k: 'location', label: 'Lage' })}
          {F({ k: 'priority', label: 'Priorität' })}
          {F({ k: 'due', label: 'Zu erledigen von / bis' })}
          {F({ k: 'planMarkers', label: 'Planmarker (Planausschnitt)' })}
          {F({ k: 'costChange', label: 'Mehr-/Minderkosten (mit Summe)' })}
          {F({ k: 'gps', label: 'Aufnahmeort der Fotos (GPS)' })}
        </div>
      </div>
    </>
  );
}

function MailTab() {
  const [s, setSmtp] = useState<any>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api('/api/admin/smtp').then(setSmtp).catch((e) => setMsg(e.message || 'Nur online verfügbar'));
  }, []);
  if (!s) return <div className="card">{msg || 'Lade…'}</div>;
  const f = (k: string) => ({ value: s[k] ?? '', onChange: (e: any) => setSmtp({ ...s, [k]: e.target.value }) });
  return (
    <div className="card">
      <p className="muted small">
        Zugangsdaten Ihres Postfachs bei Internex (office@skop-bauconsulting.at). Diese werden nur auf Ihrem Server gespeichert und nie auf die Geräte übertragen.
      </p>
      {msg && <div className="notice">{msg}</div>}
      {!String(s.from || '').includes('@') && (
        <div className="notice red">
          Das Feld „Absender“ ist leer oder ohne E-Mail-Adresse. Bitte z. B. <b>Skop Bauconsulting GmbH &lt;office@skop-bauconsulting.at&gt;</b> eintragen – sonst lehnen manche Empfänger (z. B. Gmail) die Mails ab.
        </div>
      )}
      <div className="grid3">
        <label className="f">
          SMTP-Server
          <input {...f('host')} placeholder="mti62028113.secure-node.com" />
        </label>
        <label className="f">
          Port
          <input {...f('port')} />
        </label>
        <label className="f">
          Verschlüsselung
          <select value={s.secure ? '1' : '0'} onChange={(e) => setSmtp({ ...s, secure: e.target.value === '1', port: e.target.value === '1' ? 465 : 587 })}>
            <option value="1">SSL/TLS (Port 465)</option>
            <option value="0">STARTTLS (Port 587)</option>
          </select>
        </label>
        <label className="f">
          Benutzername
          <input {...f('user')} />
        </label>
        <label className="f">
          Passwort
          <input type="password" {...f('password')} />
        </label>
        <label className="f">
          Absender (Name &lt;Adresse&gt;)
          <input {...f('from')} placeholder="Skop Bauconsulting GmbH <office@skop-bauconsulting.at>" />
        </label>
      </div>
      <label className="f">
        Öffentliche Adresse für Links (Versand „als Link“ mit Lesenachweis)
        <input {...f('publicUrl')} placeholder="https://skop-bauconsulting.synology.me:8443" />
      </label>
      <p className="muted small" style={{ marginTop: -4 }}>
        Unter dieser Adresse müssen Empfänger die NAS aus dem Internet erreichen (Reverse Proxy mit HTTPS). Jeder Empfänger erhält einen persönlichen Link; jeder Aufruf wird unter „03 Pläne &amp; Dokumente →
        Gesendete E-Mails“ angezeigt.
      </p>
      <label className="check">
        <input type="checkbox" checked={!!s.bccSelf} onChange={(e) => setSmtp({ ...s, bccSelf: e.target.checked })} /> Kopie jeder Sendung an das Büro-Postfach
      </label>
      <div className="row" style={{ marginTop: 10 }}>
        <button
          className="btn primary"
          style={{ flex: '0 0 auto' }}
          onClick={async () => {
            await api('/api/admin/smtp', { method: 'PUT', body: s });
            setMsg('Gespeichert.');
          }}
        >
          Speichern
        </button>
        <button
          className="btn"
          style={{ flex: '0 0 auto' }}
          onClick={async () => {
            setMsg('Sende Testnachricht…');
            try {
              await api('/api/admin/smtp', { method: 'PUT', body: s });
              await api('/api/admin/smtp/test', { method: 'POST', body: {} });
              setMsg('Testnachricht an Ihre Benutzer-E-Mail gesendet.');
            } catch (e: any) {
              setMsg('Fehler: ' + e.message);
            }
          }}
        >
          Test senden
        </button>
      </div>
    </div>
  );
}

function UsersTab() {
  const me = useUser();
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const load = () => api<UserInfo[]>('/api/users').then(setUsers).catch((e) => setErr(e.message));
  useEffect(() => {
    load();
  }, []);
  const patch = async (id: string, body: any) => {
    try {
      await api('/api/users/' + id, { method: 'PATCH', body });
      load();
    } catch (e: any) {
      alert(e.message);
    }
  };
  return (
    <div className="card">
      {err && <div className="notice">{err}</div>}
      <table className="list">
        <thead>
          <tr>
            <th>Name</th>
            <th>E-Mail</th>
            <th>Rolle</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.name}</td>
              <td>{u.email}</td>
              <td>
                <select value={u.role} disabled={u.id === me.id} onChange={(e) => patch(u.id, { role: e.target.value })}>
                  <option value="admin">Administrator</option>
                  <option value="mitarbeiter">Mitarbeiter</option>
                </select>
              </td>
              <td>{u.active ? <span className="badge green">aktiv</span> : <span className="badge">deaktiviert</span>}</td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <button className="btn small" onClick={() => { const p = prompt('Neues Passwort (min. 8 Zeichen)'); if (p) patch(u.id, { password: p }); }}>
                  Passwort
                </button>{' '}
                {u.id !== me.id && (
                  <button className="btn small" onClick={() => patch(u.id, { active: !u.active })}>
                    {u.active ? 'Deaktivieren' : 'Aktivieren'}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn primary" style={{ marginTop: 10 }} onClick={() => setAdding(true)}>
        + Benutzer
      </button>
      <p className="muted small">Mitarbeiter sehen nur Projekte, für die sie im Projekt (Projektdaten → Mitarbeiter mit Zugriff) freigeschaltet sind. Administratoren sehen alle Projekte.</p>
      {adding && <NewUser onClose={() => setAdding(false)} onDone={load} />}
    </div>
  );
}

function NewUser({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [u, setU] = useState({ name: '', email: '', password: '', role: 'mitarbeiter' });
  const [err, setErr] = useState('');
  return (
    <Modal
      title="Neuer Benutzer"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              try {
                await api('/api/users', { body: u });
                onDone();
                onClose();
              } catch (e: any) {
                setErr(e.message);
              }
            }}
          >
            Anlegen
          </button>
        </>
      }
    >
      {err && <div className="notice red">{err}</div>}
      <label className="f">
        Name
        <input value={u.name} onChange={(e) => setU({ ...u, name: e.target.value })} />
      </label>
      <label className="f">
        E-Mail (Anmeldename)
        <input type="email" value={u.email} onChange={(e) => setU({ ...u, email: e.target.value })} />
      </label>
      <label className="f">
        Erstes Passwort (min. 8 Zeichen)
        <input value={u.password} onChange={(e) => setU({ ...u, password: e.target.value })} />
      </label>
      <label className="f">
        Rolle
        <select value={u.role} onChange={(e) => setU({ ...u, role: e.target.value })}>
          <option value="mitarbeiter">Mitarbeiter</option>
          <option value="admin">Administrator</option>
        </select>
      </label>
    </Modal>
  );
}

function AccountTab({ onLogout }: { onLogout: () => void }) {
  const user = useUser();
  const [pw, setPw] = useState({ oldPassword: '', newPassword: '' });
  const [msg, setMsg] = useState('');
  return (
    <div className="card">
      <p>
        Angemeldet als <b>{user.name}</b> ({user.email}, {user.role === 'admin' ? 'Administrator' : 'Mitarbeiter'})
      </p>
      <VersionInfo />
      <h3>Passwort ändern</h3>
      {msg && <div className="notice">{msg}</div>}
      <div className="grid2">
        <label className="f">
          Aktuelles Passwort
          <input type="password" value={pw.oldPassword} onChange={(e) => setPw({ ...pw, oldPassword: e.target.value })} />
        </label>
        <label className="f">
          Neues Passwort
          <input type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />
        </label>
      </div>
      <button
        className="btn"
        onClick={async () => {
          try {
            await api('/api/me/password', { body: pw });
            setMsg('Passwort geändert.');
            setPw({ oldPassword: '', newPassword: '' });
          } catch (e: any) {
            setMsg(e.message);
          }
        }}
      >
        Ändern
      </button>
      <MySecurity />
      <h3>Dieses Gerät</h3>
      <div className="row">
        <button
          className="btn"
          style={{ flex: '0 0 auto' }}
          onClick={async () => {
            const n = await ldb.outbox.count();
            if (n && !confirm(`${n} Änderungen sind noch nicht synchronisiert und gehen verloren. Trotzdem abmelden?`)) return;
            onLogout();
          }}
        >
          Abmelden
        </button>
        <button
          className="btn"
          style={{ flex: '0 0 auto' }}
          onClick={async () => {
            const n = await ldb.outbox.count();
            if (n) return alert('Bitte zuerst synchronisieren – es sind noch Änderungen ausstehend.');
            if (!confirm('Lokale Daten dieses Geräts löschen und neu vom Server laden?')) return;
            await ldb.delete();
            location.reload();
          }}
        >
          Lokale Daten neu laden
        </button>
      </div>
    </div>
  );
}

function VersionInfo() {
  const [v, setV] = useState('');
  useEffect(() => {
    api<{ version: string }>('/api/health')
      .then((r) => setV(r.version))
      .catch(() => setV('offline'));
  }, []);
  return (
    <p className="muted small">
      Programmversion Server: <b>{v || '…'}</b> · in diesem Browser: <b>{APP_VERSION}</b>
      {v && v !== 'offline' && v !== APP_VERSION && APP_VERSION !== 'dev' && <span className="badge orange"> veraltet – bitte „Neu laden“</span>}
      <button className="btn small" style={{ marginLeft: 10 }} onClick={() => location.reload()}>
        <i className="fa-solid fa-rotate" /> Neu laden
      </button>
    </p>
  );
}

function BackupTab() {
  const [info, setInfo] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api('/api/admin/backups').then(setInfo).catch((e) => setErr(e.message || 'Nur online verfügbar'));
  useEffect(() => {
    load();
  }, []);
  const mb = (n: number) => (n / 1048576).toLocaleString('de-AT', { maximumFractionDigits: 1 }) + ' MB';
  const dl = async (kind: string, name: string) => {
    const blob = await api<Blob>(`/api/admin/backups/${kind}/${name}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
  };
  if (!info) return <div className="card">{err || 'Lade…'}</div>;
  const list = (kind: string, title: string) => (
    <div className="card">
      <h3>
        {title} <span className="badge">{info.backups[kind]?.length || 0} / {info.keep[kind]}</span>
      </h3>
      {!info.backups[kind]?.length && <div className="muted small">noch keine</div>}
      <div style={{ maxHeight: 220, overflowY: 'auto' }}>
        <table className="list">
          <tbody>
            {(info.backups[kind] || []).slice(0, 100).map((b: any) => (
              <tr key={b.name}>
                <td className="small">{new Date(b.time).toLocaleString('de-AT')}</td>
                <td className="small muted">{b.name}</td>
                <td className="small">{mb(b.size)}</td>
                <td>
                  <button className="btn small" onClick={() => dl(kind, b.name)}>
                    <i className="fa-solid fa-download" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
  return (
    <>
      <div className="card">
        <h3>
          <i className="fa-solid fa-shield-halved" /> Wo liegen die Daten?
        </h3>
        <p className="small" style={{ marginTop: 0 }}>
          Alle Daten liegen ausschließlich auf Ihrer NAS im Ordner <b>/docker/Protokollwesen/Data/data</b> (im Programm: <code>{info.dataDir}</code>):
        </p>
        <ul className="small">
          <li>
            <b>protokollwesen.db</b> ({mb(info.dbSize)}) – eine Datenbank für <b>alles</b>: Projekte, Kontakte, Protokolle, Punkte, Pläne, Mängel, gesendete E-Mails
            und die <b>Kostenverfolgung</b> ({info.kostenProjekte} Kostenprojekte). Jede Änderung wird sofort und transaktionssicher gespeichert, mit vollständigem Änderungsverlauf.
          </li>
          <li>
            <b>files/</b> ({info.files.count} Dateien, {mb(info.files.bytes)}) – Fotos, Pläne, Protokoll-PDFs, Anhänge, Originalrechnungen. Dateien werden nie überschrieben oder gelöscht.
          </li>
          <li>
            <b>backups/</b> – automatische Sicherungen der Datenbank: <b>stündlich</b> (letzte {info.keep.stuendlich} Stunden) und <b>täglich</b> (letzte {info.keep.taeglich} Tage).
          </li>
        </ul>
        <p className="small">
          Die Geräte (PC, iPad) halten zusätzlich eine Arbeitskopie für den Offline-Betrieb; maßgeblich ist immer die NAS.
        </p>
        <div className="notice blue small">
          <b>Empfohlen – Schutz bei Ausfall der NAS:</b> In DSM <b>Hyper Backup</b> eine Sicherungsaufgabe für den Ordner <b>docker/Protokollwesen/Data</b> anlegen (z. B. täglich auf USB-Festplatte
          oder Synology C2), mit Versionierung. Damit sind Datenbank, Sicherungen und alle Dateien zusätzlich außerhalb der NAS gesichert.
        </div>
        <button
          className="btn primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await api('/api/admin/backups', { method: 'POST', body: {} });
              await load();
            } finally {
              setBusy(false);
            }
          }}
        >
          <i className="fa-solid fa-floppy-disk" /> Jetzt sichern
        </button>
      </div>
      <div className="grid3">
        {list('stuendlich', 'Stündlich')}
        {list('taeglich', 'Täglich')}
        {list('manuell', 'Manuell')}
      </div>
      <div className="card small">
        <h3>Wiederherstellen</h3>
        <ol>
          <li>Container Manager → Projekt protokollwesen → Aktion → Stopp (bzw. Bereinigen).</li>
          <li>
            In File Station unter <b>docker/Protokollwesen/Data/data</b> die Datei <b>protokollwesen.db</b> umbenennen (z. B. in protokollwesen-alt.db) und die gewünschte Sicherung aus{' '}
            <b>backups/…</b> als <b>protokollwesen.db</b> dorthin kopieren.
          </li>
          <li>Aufgabenplaner → „Protokollwesen aktualisieren“ → Ausführen (startet das Programm wieder).</li>
        </ol>
      </div>
    </>
  );
}
