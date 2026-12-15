import { useEffect, useMemo, useState } from 'react';
import { useParams, Navigate } from 'react-router-dom';
import { save, remove, getRec } from '../db';
import { api } from '../api';
import { waitUploaded } from '../sync';
import { useProjectData, useGlobal, useSettings, addFile, blobToDataUrl, useFileUrl } from '../data';
import { generateProtocolPdf } from '../pdfgen';
import { Modal, LazyInput, LazyTextarea, DateInput, ListSelect, ContactSelect } from '../components/ui';
import { fetchWeather } from '../weather';
import { buildIcs, textToBase64 } from '../ics';
import { SyncBadge, useUser } from '../App';
import {
  fmtDate,
  todayIso,
  contactName,
  groupedItems,
  entriesForItemInProtocol,
  isProtocolLocked,
  itemCode,
  nextItemSeq,
  projectLists,
  makeSnapshot,
  fillTemplate,
  itemInProtocol,
  type Protocol,
  type Item,
  type Entry,
  type GroupBy,
  type FileMeta,
  type ItemDefaults,
  type ItemStatus,
  type ProtocolMode,
} from '../../../shared/src/index';

type D = ReturnType<typeof useProjectData>;

/** alte Adresse → Arbeitsansicht */
export function ProtocolPage() {
  const { pid, prid } = useParams();
  const d = useProjectData(pid);
  const p = prid ? d.protocolMap.get(prid) : undefined;
  if (!d.loaded) return null;
  return <Navigate to={`/p/${pid}${p ? `?art=${p.typeKey}&p=${p.id}` : ''}`} replace />;
}

/** Punkte aus anderen Protokollen des Projekts in dieses Protokoll übernehmen */
export function AdoptDialog({ d, protocol, onClose }: { d: D; protocol: Protocol; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [onlyOpen, setOnlyOpen] = useState(true);
  const list = d.items
    .filter((i) => !protocol.itemIds.includes(i.id))
    .filter((i) => !onlyOpen || i.status !== 'erledigt')
    .sort((a, b) => a.code.localeCompare(b.code, 'de', { numeric: true }));
  return (
    <Modal
      title="Punkte übernehmen"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button
            className="btn primary"
            disabled={!sel.length}
            onClick={async () => {
              // Unterpunkte der gewählten Punkte gleich mitnehmen
              const kids = d.items.filter((i) => !i.deleted && i.parentId && sel.includes(i.parentId) && !sel.includes(i.id) && !protocol.itemIds.includes(i.id) && (!onlyOpen || i.status !== 'erledigt'));
              await save<Protocol>('protocol', protocol.id, { itemIds: [...protocol.itemIds, ...sel, ...kids.map((i) => i.id)] });
              onClose();
            }}
          >
            {sel.length} übernehmen
          </button>
        </>
      }
    >
      <label className="check">
        <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> erledigte ausblenden
      </label>
      <div style={{ maxHeight: '55vh', overflowY: 'auto' }}>
        <table className="list">
          <tbody>
            {list.map((i) => (
              <tr key={i.id} className="click" onClick={() => setSel(sel.includes(i.id) ? sel.filter((x) => x !== i.id) : [...sel, i.id])}>
                <td style={{ width: 30 }}>
                  <input type="checkbox" readOnly checked={sel.includes(i.id)} />
                </td>
                <td className="small" style={{ width: 100 }}>
                  {i.code}
                </td>
                <td>{i.title}</td>
                <td className="small">{i.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && <div className="empty">Keine weiteren Punkte im Projekt.</div>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Teilnehmer
export function AttendeesTab({ d, protocol, locked }: { d: D; protocol: Protocol; locked: boolean }) {
  const { contactMap, companyMap } = useGlobal();
  const att = new Map(protocol.attendees.map((a) => [a.contactId, a]));
  const ids = [...new Set([...d.project!.participants.map((p) => p.contactId), ...protocol.attendees.map((a) => a.contactId)])];
  const role = new Map(d.project!.participants.map((p) => [p.contactId, p.role]));
  const rows = ids
    .map((id) => ({ id, c: contactMap.get(id) }))
    .filter((r) => r.c)
    .sort((a, b) => ((a.c!.companyId && companyMap.get(a.c!.companyId)?.name) || '').localeCompare((b.c!.companyId && companyMap.get(b.c!.companyId)?.name) || '', 'de'));
  const toggle = (id: string, k: 'distribution' | 'present', v: boolean) => {
    const cur = att.get(id) || { contactId: id, distribution: false, present: false };
    const next = { ...cur, [k]: v };
    const list = protocol.attendees.some((a) => a.contactId === id) ? protocol.attendees.map((a) => (a.contactId === id ? next : a)) : [...protocol.attendees, next];
    save<Protocol>('protocol', protocol.id, { attendees: list });
  };
  const all = (k: 'distribution' | 'present', v: boolean) =>
    save<Protocol>('protocol', protocol.id, { attendees: ids.map((id) => ({ ...(att.get(id) || { contactId: id, distribution: false, present: false }), [k]: v })) });
  return (
    <>
      <div className="muted small" style={{ marginBottom: 8 }}>
        Beteiligte werden im Projekt (Reiter „Beteiligte“) gepflegt. Hier legen Sie fest, wer anwesend war und wer das Protokoll erhält.
      </div>
      <div className="tablewrap">
        <table className="list">
          <thead>
            <tr>
              <th>Firma</th>
              <th>Name</th>
              <th>Gewerk</th>
              <th>E-Mail</th>
              <th className="c">
                Vert.
                {!locked && (
                  <div>
                    <button className="btn small ghost" onClick={() => all('distribution', true)}>
                      alle
                    </button>
                  </div>
                )}
              </th>
              <th className="c">
                Teil.
                {!locked && (
                  <div>
                    <button className="btn small ghost" onClick={() => all('present', false)}>
                      keine
                    </button>
                  </div>
                )}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ id, c }) => (
              <tr key={id}>
                <td className="small">{(c!.companyId && companyMap.get(c!.companyId)?.name) || ''}</td>
                <td>{contactName(c)}</td>
                <td className="small muted">{role.get(id) || c!.function}</td>
                <td className="small">{c!.email}</td>
                <td className="c">
                  <input type="checkbox" disabled={locked} checked={!!att.get(id)?.distribution} onChange={(e) => toggle(id, 'distribution', e.target.checked)} />
                </td>
                <td className="c">
                  <input type="checkbox" disabled={locked} checked={!!att.get(id)?.present} onChange={(e) => toggle(id, 'present', e.target.checked)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Kopfdaten
/** Schnellwahl für den Besprechungsort */
export function PlaceButtons({ d, disabled, onPick }: { d: D; disabled?: boolean; onPick: (v: string) => void }) {
  const settings = useSettings();
  const opts = [
    ['Projektadresse', d.project?.address || ''],
    ['Büro', [settings.companyName, settings.companyAddress].filter(Boolean).join(', ')],
    ['Online', 'Online-Besprechung'],
  ].filter(([, v]) => v);
  if (disabled) return null;
  return (
    <span className="place-btns">
      {opts.map(([l, v]) => (
        <button key={l} type="button" className="btn small ghost" title={v} onClick={() => onPick(v)}>
          {l}
        </button>
      ))}
    </span>
  );
}

export function HeadTab({ d, protocol, locked }: { d: D; protocol: Protocol; locked: boolean }) {
  const settings = useSettings();
  const set = (patch: Partial<Protocol>) => save<Protocol>('protocol', protocol.id, patch);
  const [wBusy, setWBusy] = useState(false);
  const getWeather = async () => {
    setWBusy(true);
    try {
      set({ weather: await fetchWeather(d.project?.address || '', protocol.date) });
    } catch (e: any) {
      alert(e.message || String(e));
    } finally {
      setWBusy(false);
    }
  };
  return (
    <div className="card">
      <label className="f">
        Bezeichnung
        <LazyInput disabled={locked} value={protocol.title} onSave={(v) => set({ title: v })} />
      </label>
      <div className="grid3">
        <label className="f">
          Datum
          <DateInput disabled={locked} value={protocol.date} onChange={(v) => v && set({ date: v })} />
        </label>
        <label className="f">
          von
          <input type="time" disabled={locked} value={protocol.timeFrom} onChange={(e) => set({ timeFrom: e.target.value })} />
        </label>
        <label className="f">
          bis
          <input type="time" disabled={locked} value={protocol.timeTo} onChange={(e) => set({ timeTo: e.target.value })} />
        </label>
      </div>
      <label className="f">
        <span className="tb-row">
          Ort <PlaceButtons d={d} disabled={locked} onPick={(v) => set({ location: v })} />
        </span>
        <LazyInput disabled={locked} value={protocol.location} onSave={(v) => set({ location: v })} />
      </label>
      <label className="f">
        <span className="tb-row">
          Wetter
          {!locked && (
            <button type="button" className="btn small ghost" disabled={wBusy} onClick={getWeather} title="Wetter für Projektort und Protokolldatum abrufen">
              <i className="fa-solid fa-cloud-sun" /> {wBusy ? 'wird abgerufen …' : protocol.weather ? 'neu abrufen' : 'abrufen'}
            </button>
          )}
          {protocol.weather?.place && <span className="muted small">{protocol.weather.place}</span>}
        </span>
        <LazyInput
          disabled={locked}
          value={protocol.weather?.text || ''}
          placeholder="z.B. sonnig, 4 bis 12 °C"
          onSave={(v) => set({ weather: v.trim() ? { ...(protocol.weather || {}), text: v.trim() } : null })}
        />
      </label>
      <label className="f">
        Starttext (optional, erscheint vor den Punkten)
        <LazyTextarea disabled={locked} value={protocol.startText || ''} onSave={(v) => set({ startText: v })} />
      </label>
      <label className="f">
        Endtext
        <LazyTextarea disabled={locked} value={protocol.endText ?? settings.endText} onSave={(v) => set({ endText: v === settings.endText ? null : v })} />
      </label>
      <PostalSection d={d} protocol={protocol} locked={locked} />
      {(protocol.sourceFileId || !!protocol.sentFileIds?.length) && (
        <div style={{ marginBottom: 10 }}>
          <div className="f-label">Archiv</div>
          {protocol.sourceFileId && <FileLink id={protocol.sourceFileId} label="Original-PDF (Import)" />}
          {(protocol.sentFileIds || []).map((id, k) => (
            <FileLink key={id} id={id} label={`Versendetes PDF ${k + 1}`} />
          ))}
        </div>
      )}
      <label className="f" style={{ maxWidth: 360 }}>
        Protokollform
        <select disabled={locked} value={protocol.mode} onChange={(e) => set({ mode: e.target.value as ProtocolMode })}>
          <option value="fortlaufend">Fortlaufend (nach Abschluss gesperrt)</option>
          <option value="standard">Standard (frei bearbeitbar)</option>
          <option value="kurz">Kurz – Checkliste / To-do</option>
        </select>
      </label>
    </div>
  );
}

/** Empfänger, die das Protokoll per Post erhalten – ihre Anschrift steht im PDF */
function PostalSection({ d, protocol, locked }: { d: D; protocol: Protocol; locked: boolean }) {
  const { contactMap, companyMap, contacts } = useGlobal();
  const ids = protocol.postalIds || [];
  const set = (postalIds: string[]) => save<Protocol>('protocol', protocol.id, { postalIds });
  const pool = [...new Set([...d.project!.participants.map((p) => p.contactId), ...protocol.attendees.map((a) => a.contactId)])].filter((id) => !ids.includes(id) && contactMap.get(id));
  const addrOf = (id: string) => {
    const co = companyMap.get(contactMap.get(id)?.companyId || '');
    return co ? [co.street, [co.zip, co.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || co.address || '' : '';
  };
  return (
    <div className="f">
      <div className="f-label">Empfänger für Postversand (Anschrift wird im PDF angeführt)</div>
      {!!ids.length && (
        <div className="postal-list">
          {ids.map((id) => {
            const c = contactMap.get(id);
            const a = addrOf(id);
            return (
              <div key={id} className="postal-row">
                <span>
                  <b>{contactName(c)}</b> <span className="muted small">{c?.companyId && companyMap.get(c.companyId)?.name}</span>
                  <br />
                  <span className={'small' + (a ? ' muted' : ' warn')}>{a || 'keine Anschrift bei der Firma hinterlegt'}</span>
                </span>
                {!locked && (
                  <button className="btn small ghost danger" onClick={() => set(ids.filter((x) => x !== id))}>
                    ✕
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!locked && (
        <ContactSelect value={null} contacts={contacts} companies={companyMap} onlyIds={pool} placeholder="+ Empfänger hinzufügen…" onChange={(v) => v && set([...ids, v])} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Standardwerte für neue Punkte
export function DefaultsTab({ d, protocol, locked }: { d: D; protocol: Protocol; locked: boolean }) {
  const settings = useSettings();
  const { contacts, companies, companyMap } = useGlobal();
  const lists = projectLists(d.project!, settings);
  const dv: ItemDefaults = protocol.itemDefaults || {};
  // frisch lesen, damit kurz hintereinander geänderte Felder sich nicht überschreiben
  const set = async (patch: Partial<ItemDefaults>) => {
    const cur = (await getRec<Protocol>(protocol.id))?.itemDefaults || {};
    await save<Protocol>('protocol', protocol.id, { itemDefaults: { ...cur, ...patch } });
  };
  const responsibleIds = dv.companyId ? contacts.filter((c) => c.companyId === dv.companyId).map((c) => c.id) : d.project!.participants.map((p) => p.contactId);
  return (
    <div className="card">
      <div className="muted small" style={{ marginBottom: 8 }}>
        Diese Werte werden bei jedem neuen Punkt in diesem Protokoll vorbelegt. Leere Felder übernehmen wie bisher die Werte des zuletzt gewählten Punktes. Folgeprotokolle übernehmen die Vorgaben.
      </div>
      <div className="fields">
        <label className="f">
          Firma
          <select disabled={locked} value={dv.companyId || ''} onChange={(e) => set({ companyId: e.target.value || null, responsibleId: null })}>
            <option value="">– keine Vorgabe –</option>
            {[...companies]
              .sort((a, b) => a.name.localeCompare(b.name, 'de'))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </label>
        <label className="f">
          Zuständig
          <ContactSelect value={dv.responsibleId || null} contacts={contacts} companies={companyMap} onlyIds={responsibleIds} onChange={(v) => set({ responsibleId: v })} />
        </label>
        <label className="f">
          Typ
          <ListSelect value={dv.itemType || ''} options={lists.itemTypes} onChange={(v) => set({ itemType: v || null })} />
        </label>
        <label className="f">
          Gewerk
          <ListSelect value={dv.trade || ''} options={lists.trades} onChange={(v) => set({ trade: v || null })} />
        </label>
        <label className="f">
          Zusatzfeld
          <ListSelect value={dv.category || ''} options={lists.categories} onChange={(v) => set({ category: v || null })} />
        </label>
        <label className="f">
          Lage
          <LazyInput disabled={locked} value={dv.location || ''} onSave={(v) => set({ location: v.trim() || null })} />
        </label>
        <label className="f">
          Status
          <select disabled={locked} value={dv.status || ''} onChange={(e) => set({ status: (e.target.value || null) as ItemStatus | null })}>
            <option value="">– wie Protokollart –</option>
            <option value="info">Info</option>
            <option value="offen">Offen</option>
          </select>
        </label>
        <label className="f">
          Priorität
          <select disabled={locked} value={dv.priority || ''} onChange={(e) => set({ priority: (e.target.value || null) as 'normal' | 'hoch' | null })}>
            <option value="">– keine Vorgabe –</option>
            <option value="normal">normal</option>
            <option value="hoch">hoch</option>
          </select>
        </label>
        <label className="f">
          Fällig nach … Tagen
          <LazyInput
            disabled={locked}
            inputMode="numeric"
            value={dv.dueDays != null ? String(dv.dueDays) : ''}
            placeholder="z.B. 14"
            onSave={(v) => {
              const n = parseInt(v, 10);
              set({ dueDays: v.trim() && !isNaN(n) ? n : null });
            }}
          />
        </label>
      </div>
      {!locked && (
        <button className="btn small" onClick={() => save<Protocol>('protocol', protocol.id, { itemDefaults: null })}>
          Vorgaben leeren
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Nächste Besprechung
export function NextMeetingTab({ d, protocol, locked }: { d: D; protocol: Protocol; locked: boolean }) {
  const { contactMap, companyMap } = useGlobal();
  const settings = useSettings();
  const typeName = settings.protocolTypes.find((t) => t.key === protocol.typeKey)?.name || protocol.typeKey;
  const [invite, setInvite] = useState(false);
  const nm = protocol.nextMeeting || { date: '', timeFrom: protocol.timeFrom, timeTo: protocol.timeTo, location: protocol.location, note: '', inviteeIds: [] };
  // frisch lesen, damit schnell hintereinander geänderte Felder sich nicht überschreiben
  type NM = NonNullable<Protocol['nextMeeting']>;
  const set = async (patch: Partial<NM> | ((cur: NM) => Partial<NM>)) => {
    const cur = (await getRec<Protocol>(protocol.id))?.nextMeeting || nm;
    await save<Protocol>('protocol', protocol.id, { nextMeeting: { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) } });
  };
  const ids = d.project!.participants.map((p) => p.contactId);
  return (
    <div className="card">
      <div className="grid3">
        <label className="f">
          Datum
          <DateInput disabled={locked} value={nm.date} onChange={(v) => set({ date: v || '' })} />
        </label>
        <label className="f">
          von
          <input type="time" disabled={locked} value={nm.timeFrom} onChange={(e) => set({ timeFrom: e.target.value })} />
        </label>
        <label className="f">
          bis
          <input type="time" disabled={locked} value={nm.timeTo} onChange={(e) => set({ timeTo: e.target.value })} />
        </label>
      </div>
      <label className="f">
        <span className="tb-row">
          Ort <PlaceButtons d={d} disabled={locked} onPick={(v) => set({ location: v })} />
        </span>
        <LazyInput disabled={locked} value={nm.location} onSave={(v) => set({ location: v })} />
      </label>
      <label className="f">
        Hinweis
        <LazyInput disabled={locked} value={nm.note} onSave={(v) => set({ note: v })} />
      </label>
      <h3>Eingeladen</h3>
      {!locked && (
        <div style={{ marginBottom: 6 }}>
          <button className="btn small" onClick={() => set({ inviteeIds: protocol.attendees.filter((a) => a.present).map((a) => a.contactId) })}>
            = Teilnehmer dieser Besprechung
          </button>
        </div>
      )}
      {ids.map((id) => {
        const c = contactMap.get(id);
        if (!c) return null;
        return (
          <label key={id} className="check" style={{ display: 'flex' }}>
            <input
              type="checkbox"
              disabled={locked}
              checked={nm.inviteeIds.includes(id)}
              onChange={(e) => {
                const on = e.target.checked;
                set((cur) => ({ inviteeIds: on ? [...cur.inviteeIds.filter((x) => x !== id), id] : cur.inviteeIds.filter((x) => x !== id) }));
              }}
            />
            {contactName(c)} <span className="muted small">{c.companyId && companyMap.get(c.companyId)?.name}</span>
          </label>
        );
      })}
      <h3>Einladung</h3>
      <div className="tb-row" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={!nm.date} title={nm.date ? '' : 'Zuerst das Datum der nächsten Besprechung eintragen'} onClick={() => setInvite(true)}>
          ✉ Einladung per E-Mail senden
        </button>
        {nm.invitedAt ? (
          <span className="muted small">zuletzt eingeladen am {fmtDate(nm.invitedAt.slice(0, 10))} um {nm.invitedAt.slice(11, 16)} Uhr</span>
        ) : (
          <span className="muted small">{nm.date ? 'Noch keine Einladung versendet.' : 'Bitte zuerst das Datum eintragen.'}</span>
        )}
      </div>
      {invite && <InviteDialog d={d} protocol={protocol} typeName={typeName} onClose={() => setInvite(false)} />}
    </div>
  );
}

const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

/** Einladung zur nächsten Besprechung mit Kalendertermin (.ics) */
export function InviteDialog({ d, protocol, typeName, onClose }: { d: D; protocol: Protocol; typeName: string; onClose: () => void }) {
  const settings = useSettings();
  const { contactMap } = useGlobal();
  const nm = protocol.nextMeeting!;
  const meeting = typeName.replace(/s?protokoll$/i, '').trim() || typeName;
  const zeit = nm.timeFrom ? `${nm.timeFrom}${nm.timeTo ? '–' + nm.timeTo : ''} Uhr` : 'ganztägig';
  const vars = {
    projekt: d.project!.name,
    besprechung: meeting,
    datum: fmtDate(nm.date),
    wochentag: WEEKDAYS[new Date(nm.date + 'T12:00:00').getDay()] || '',
    zeit,
    ort: nm.location || '',
    hinweis: nm.note ? `\nHinweis: ${nm.note}\n` : '',
    firma: settings.companyName,
  };
  const invitees = nm.inviteeIds.map((id) => contactMap.get(id)).filter((c) => !!c);
  const candidates = invitees.filter((c) => c!.email);
  const noMail = invitees.filter((c) => !c!.email);
  // abgewählte Adressen merken, damit später Eingeladene automatisch angehakt sind
  const [off, setOff] = useState<string[]>([]);
  const to = candidates.map((c) => c!.email!).filter((m) => !off.includes(m));
  const [extra, setExtra] = useState('');
  const [subject, setSubject] = useState(fillTemplate(settings.inviteSubjectTemplate, vars));
  const [body, setBody] = useState(fillTemplate(settings.inviteBodyTemplate, vars).replace(/\n{3,}/g, '\n\n'));
  const [withIcs, setWithIcs] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const send = async () => {
    setErr('');
    try {
      setBusy('Sende…');
      const recipients = [...to, ...extra.split(/[,;\s]+/).filter((x) => x.includes('@'))];
      const names: Record<string, string> = {};
      for (const c of candidates) if (c?.email) names[c.email] = contactName(c);
      const attachments = withIcs
        ? [
            {
              filename: 'Einladung.ics',
              base64: textToBase64(
                buildIcs({
                  uid: `${protocol.id}-naechste@projektmanagement`,
                  date: nm.date,
                  timeFrom: nm.timeFrom || undefined,
                  timeTo: nm.timeTo || undefined,
                  summary: `${d.project!.name} – ${meeting}`,
                  location: nm.location || undefined,
                  description: nm.note || undefined,
                }),
              ),
            },
          ]
        : [];
      const r = await api<{ sent: number; failed: number; error?: string }>('/api/mail/send', {
        body: { to: recipients, names, subject, text: body, attachments, mode: 'anhang', projectId: protocol.projectId, protocolId: protocol.id, kind: 'einladung' },
      });
      await save<Protocol>('protocol', protocol.id, { nextMeeting: { ...((await getRec<Protocol>(protocol.id))?.nextMeeting || nm), invitedAt: new Date().toISOString() } });
      alert(`Einladung an ${recipients.length} Empfänger versendet.${r.failed ? `\n${r.failed} fehlgeschlagen: ${r.error}` : ''}`);
      onClose();
    } catch (e: any) {
      setErr(e.status ? e.message : e.message && !/fetch|network/i.test(e.message) ? e.message : 'Keine Verbindung zum Server – der Versand ist nur online möglich.');
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal
      title="Einladung zur nächsten Besprechung"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!!busy || (!to.length && !extra.includes('@'))} onClick={send}>
            {busy || 'Einladung senden'}
          </button>
        </>
      }
    >
      {err && <div className="notice red">{err}</div>}
      <div className="notice">
        <b>{meeting}</b> am {vars.wochentag}, {vars.datum}, {zeit}
        {nm.location ? ` · ${nm.location}` : ''}
      </div>
      <h3>Empfänger (Eingeladene)</h3>
      {!invitees.length && <div className="muted small">Noch niemand eingeladen – Personen oben unter „Eingeladen“ ankreuzen oder unten Adressen eintragen.</div>}
      <div className="grid2">
        {candidates.map((c) => (
          <label key={c!.id} className="check">
            <input type="checkbox" checked={to.includes(c!.email!)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== c!.email) : [...off, c!.email!])} />
            {contactName(c)} <span className="muted small">{c!.email}</span>
          </label>
        ))}
      </div>
      {!!noMail.length && <div className="muted small">Ohne E-Mail-Adresse: {noMail.map((c) => contactName(c)).join(', ')}</div>}
      <label className="f" style={{ marginTop: 8 }}>
        Weitere Empfänger (durch Komma getrennt)
        <input value={extra} onChange={(e) => setExtra(e.target.value)} />
      </label>
      <label className="f">
        Betreff
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label className="f">
        Text
        <textarea rows={12} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={withIcs} onChange={(e) => setWithIcs(e.target.checked)} /> Kalendertermin (Einladung.ics) anhängen – lässt sich in Outlook, Google- und Apple-Kalender übernehmen
      </label>
      <div className="muted small">Eine Mail an alle (Empfänger im BCC). Vorlage unter Einstellungen → „Einladung zur nächsten Besprechung“.</div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Versand
export function SendDialog({ d, protocol, typeName, onClose }: { d: D; protocol: Protocol; typeName: string; onClose: () => void }) {
  const settings = useSettings();
  const user = useUser();
  const { contactMap } = useGlobal();
  const vars = { projekt: d.project!.name, protokoll: `${typeName} Nr. ${protocol.code}`, datum: fmtDate(protocol.date), firma: settings.companyName, bezeichnung: protocol.title };
  const candidates = protocol.attendees.filter((a) => a.distribution).map((a) => contactMap.get(a.contactId)).filter((c) => c && c.email);
  const [to, setTo] = useState<string[]>(candidates.map((c) => c!.email!));
  const [extra, setExtra] = useState('');
  const [subject, setSubject] = useState(fillTemplate(settings.mailSubjectTemplate, vars));
  const [body, setBody] = useState(fillTemplate(settings.mailBodyTemplate, vars));
  const [closeIt, setCloseIt] = useState(protocol.status === 'entwurf');
  const [mode, setMode] = useState<'link' | 'anhang'>('link');
  const [linkOk, setLinkOk] = useState<boolean | null>(null);
  const [withAtt, setWithAtt] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    api<{ linkAvailable: boolean }>('/api/mail/config')
      .then((c) => {
        setLinkOk(c.linkAvailable);
        if (!c.linkAvailable) setMode('anhang');
      })
      .catch(() => setLinkOk(null));
  }, []);
  // Anhänge der Einträge dieses Protokolls (Fotos sind bereits im PDF enthalten)
  const attIds = d.entries
    .filter((e) => e.protocolId === protocol.id)
    .flatMap((e) => e.fileIds)
    .filter((fid) => !d.fileMap.get(fid)?.mime?.startsWith('image/'));
  const send = async () => {
    setErr('');
    try {
      setBusy('Erstelle PDF…');
      if (closeIt && protocol.status === 'entwurf')
        await save<Protocol>('protocol', protocol.id, { status: 'abgeschlossen', closedAt: new Date().toISOString(), closedBy: user.id, snapshot: protocol.mode === 'fortlaufend' ? makeSnapshot(protocol, d.itemMap) : null });
      await save<Protocol>('protocol', protocol.id, { sentAt: todayIso() });
      const { blob, filename } = await generateProtocolPdf(protocol.id);
      // versendetes PDF in der Dokumentenverwaltung ablegen
      const fid = await addFile(new File([blob], filename, { type: 'application/pdf' }), protocol.projectId, filename, { keepOriginal: true });
      await save<Protocol>('protocol', protocol.id, { sentFileIds: [...(protocol.sentFileIds || []), fid] });
      const files = [{ id: fid, filename }, ...(withAtt ? attIds.map((id) => ({ id, filename: d.fileMap.get(id)?.name || 'Anhang' })) : [])];
      setBusy('Übertrage auf den Server…');
      await waitUploaded(files.map((f) => f.id));
      setBusy('Sende…');
      const recipients = [...to, ...extra.split(/[,;\s]+/).filter((x) => x.includes('@'))];
      const names: Record<string, string> = {};
      for (const c of candidates) if (c?.email) names[c.email] = contactName(c);
      const r = await api<{ sent: number; failed: number; error?: string }>('/api/mail/send', {
        body: { to: recipients, names, subject, text: body, fileIds: files, mode, projectId: protocol.projectId, protocolId: protocol.id, kind: 'protokoll' },
      });
      alert(`Protokoll an ${r.sent} Empfänger versendet${mode === 'link' ? ' (persönliche Links)' : ''}.${r.failed ? `\n${r.failed} fehlgeschlagen: ${r.error}` : ''}`);
      onClose();
    } catch (e: any) {
      setErr(e.status ? e.message : e.message && !/fetch|network/i.test(e.message) ? e.message : 'Keine Verbindung zum Server – der Versand ist nur online möglich.');
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal
      title="Protokoll versenden"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!!busy || (!to.length && !extra)} onClick={send}>
            {busy || 'Senden'}
          </button>
        </>
      }
    >
      {err && <div className="notice red">{err}</div>}
      <h3>Empfänger (Verteiler)</h3>
      {!candidates.length && <div className="muted small">Kein Teilnehmer mit E-Mail-Adresse im Verteiler (Reiter „Teilnehmer & Verteiler“).</div>}
      <div className="grid2">
        {candidates.map((c) => (
          <label key={c!.id} className="check">
            <input type="checkbox" checked={to.includes(c!.email!)} onChange={(e) => setTo(e.target.checked ? [...to, c!.email!] : to.filter((x) => x !== c!.email))} />
            {contactName(c)} <span className="muted small">{c!.email}</span>
          </label>
        ))}
      </div>
      <label className="f" style={{ marginTop: 8 }}>
        Weitere Empfänger (durch Komma getrennt)
        <input value={extra} onChange={(e) => setExtra(e.target.value)} />
      </label>
      <label className="f">
        Betreff
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label className="f">
        Text
        <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <h3>Versandart</h3>
      <label className="check" style={{ display: 'flex' }}>
        <input type="radio" name="mode" disabled={linkOk === false} checked={mode === 'link'} onChange={() => setMode('link')} />
        <span>
          <b>Als persönlicher Link</b> – jeder Empfänger erhält eine eigene Mail; nachvollziehbar, wer das Protokoll wann geöffnet hat
          {linkOk === false && <span className="muted small"> (zuerst unter Einstellungen → E-Mail-Versand die öffentliche Adresse eintragen)</span>}
        </span>
      </label>
      <label className="check" style={{ display: 'flex' }}>
        <input type="radio" name="mode" checked={mode === 'anhang'} onChange={() => setMode('anhang')} />
        <span>
          <b>Als PDF-Anhang</b> – eine Mail an alle (Empfänger im BCC), ohne Lesenachweis
        </span>
      </label>
      {!!attIds.length && (
        <label className="check">
          <input type="checkbox" checked={withAtt} onChange={(e) => setWithAtt(e.target.checked)} /> {attIds.length} Anhänge der Einträge mitsenden
        </label>
      )}
      {protocol.status === 'entwurf' && (
        <label className="check">
          <input type="checkbox" checked={closeIt} onChange={(e) => setCloseIt(e.target.checked)} /> Protokoll beim Versand abschließen
        </label>
      )}
      <div className="muted small">Das versendete PDF und die E-Mail werden unter „03 Pläne &amp; Dokumente“ abgelegt; eine Kopie geht an das Büro-Postfach.</div>
    </Modal>
  );
}

function FileLink({ id, label }: { id: string; label: string }) {
  const url = useFileUrl(id);
  return (
    <a className="btn small" style={{ marginRight: 6 }} href={url} target="_blank" rel="noreferrer">
      📄 {label}
    </a>
  );
}
