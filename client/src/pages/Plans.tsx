// Planverwaltung je Projekt
import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { save, remove } from '../db';
import { api } from '../api';
import { getBlob, syncNow, waitUploaded } from '../sync';
import { useProjectData, useProjects, useGlobal, useSettings, addFile, blobToDataUrl, useFileUrl } from '../data';
import { Modal, DateInput } from '../components/ui';
import { PlanViewer, type ViewerMarker } from '../components/PlanViewer';
import { ProjectTabs } from '../components/ProjectTabs';
import { rememberProject, SyncBadge } from '../App';
import { fmtDate, todayIso, contactName, isoWeek, type Plan, type Project, type PlanVersion, type Protocol } from '../../../shared/src/index';

type D = ReturnType<typeof useProjectData>;

const nextIndex = (i: string) => {
  if (!i) return 'a';
  if (/^\d+$/.test(i)) return String(parseInt(i, 10) + 1);
  if (/^[a-y]$/i.test(i)) return String.fromCharCode(i.charCodeAt(0) + 1);
  return i + '1';
};

export function PlansPage() {
  const { pid } = useParams();
  const nav = useNavigate();
  const d = useProjectData(pid);
  const { projects } = useProjects();
  useEffect(() => {
    if (pid) rememberProject(pid);
  }, [pid]);
  const [folder, setFolder] = useState<string | null>(null); // null = alle
  const [q, setQ] = useState('');
  const [onlyActive, setOnlyActive] = useState(true);
  const [sel, setSel] = useState<string[]>([]);
  const [edit, setEdit] = useState<Plan | null>(null);
  const [view, setView] = useState<{ plan: Plan; version?: PlanVersion } | null>(null);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState('');
  const [section, setSection] = useState<'plaene' | 'anhaenge' | 'protokolle' | 'mails'>('plaene');

  if (!d.loaded) return null;
  if (!d.project) return <div className="empty">Projekt nicht gefunden.</div>;
  const project = d.project;
  const folders = project.planFolders || [];
  const ql = q.toLowerCase();
  const list = d.plans
    .filter((p) => folder === null || p.folder === folder)
    .filter((p) => !onlyActive || p.active)
    .filter((p) => !q || `${p.name} ${p.keywords} ${p.location} ${p.index}`.toLowerCase().includes(ql));
  const groups = [...new Set(list.map((p) => p.folder))].sort((a, b) => (folders.indexOf(a) === -1 ? 999 : folders.indexOf(a)) - (folders.indexOf(b) === -1 ? 999 : folders.indexOf(b)));
  const markerCount = (planId: string) => d.items.reduce((n, i) => n + (i.planMarkers || []).filter((m) => m.planId === planId).length, 0);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const [k, f] of Array.from(files).entries()) {
      setBusy(`Lade ${k + 1}/${files.length}: ${f.name}`);
      const fileId = await addFile(f, project.id, f.name, { keepOriginal: true });
      await save<Plan>(
        'plan',
        null,
        {
          folder: folder || '',
          name: f.name.replace(/\.[^.]+$/, ''),
          index: '',
          scale: '',
          planDate: todayIso(),
          keywords: '',
          location: '',
          active: true,
          fileId,
          mime: f.type || 'application/pdf',
          versions: [],
        },
        project.id,
      );
    }
    setBusy('');
  };
  const newIndex = async (p: Plan, file: File) => {
    const idx = prompt('Neuer Index', nextIndex(p.index));
    if (idx === null) return;
    setBusy('Lade neuen Index…');
    const fileId = await addFile(file, project.id, file.name, { keepOriginal: true });
    const old: PlanVersion = { index: p.index, fileId: p.fileId, mime: p.mime, planDate: p.planDate, uploadedAt: p.updatedAt || p.createdAt || new Date().toISOString() };
    await save<Plan>('plan', p.id, { index: idx, fileId, mime: file.type || 'application/pdf', planDate: todayIso(), versions: [old, ...p.versions] });
    setBusy('');
  };
  const addFolder = () => {
    const n = prompt('Name des neuen Ordners (z.B. Ausführungspläne)');
    if (n && !folders.includes(n)) save<Project>('project', project.id, { planFolders: [...folders, n] });
  };
  const renameFolder = async (f: string) => {
    const n = prompt('Neuer Ordnername', f);
    if (!n || n === f || folders.includes(n)) return;
    await save<Project>('project', project.id, { planFolders: folders.map((x) => (x === f ? n : x)) });
    for (const p of d.plans.filter((p) => p.folder === f)) await save<Plan>('plan', p.id, { folder: n });
    if (folder === f) setFolder(n);
  };
  const removeFolder = async (f: string) => {
    const n = d.plans.filter((p) => p.folder === f).length;
    if (!confirm(n ? `Ordner „${f}“ entfernen? Die ${n} Dateien darin kommen nach „Ohne Ordner“.` : `Ordner „${f}“ entfernen?`)) return;
    for (const p of d.plans.filter((p) => p.folder === f)) await save<Plan>('plan', p.id, { folder: '' });
    await save<Project>('project', project.id, { planFolders: folders.filter((x) => x !== f) });
    if (folder === f) setFolder(null);
  };
  const download = async (p: Plan, v?: PlanVersion) => {
    const b = await getBlob(v?.fileId || p.fileId);
    if (!b) return alert('Datei nicht verfügbar.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    const ext = (v?.mime || p.mime) === 'application/pdf' ? '.pdf' : '.' + ((v?.mime || p.mime).split('/')[1] || 'bin');
    a.download = `${p.name}${(v?.index ?? p.index) ? '_Index_' + (v?.index ?? p.index) : ''}${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const markersFor = (p: Plan): ViewerMarker[] =>
    d.items.flatMap((i) => (i.planMarkers || []).filter((m) => m.planId === p.id).map((m) => ({ marker: m, label: i.code, title: `${i.code} ${i.title}`, itemId: i.id })));
  const openItem = (itemId: string) => {
    const proto = d.protocols.filter((p) => p.itemIds.includes(itemId)).sort((a, b) => b.date.localeCompare(a.date))[0];
    if (proto) nav(`/p/${project.id}?art=${proto.typeKey}&p=${proto.id}&i=${itemId}`);
  };

  return (
    <div className="ws-wrap">
      <div className="ws-top">
        <span className="ws-title">
          <i className="fa-solid fa-map" /> Pläne &amp; Dokumente
        </span>
        {section === 'plaene' && (
          <>
            <input placeholder="Pläne und Dokumente suchen…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 280 }} />
            <label className="toggle">
              <input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} /> nur aktive
            </label>
          </>
        )}
        <div className="grow" />
        {busy && <span className="badge orange">{busy}</span>}
        {section === 'plaene' && (
          <>
            <button className="btn" disabled={!sel.length} onClick={() => setSending(true)}>
              <i className="fa-regular fa-paper-plane" /> Senden ({sel.length})
            </button>
            <button className="btn" onClick={addFolder}>
              <i className="fa-solid fa-folder-plus" /> Ordner
            </button>
            <label className="btn primary">
              <i className="fa-solid fa-upload" /> Plan / Datei hochladen
              <input type="file" multiple hidden onChange={(e) => (upload(e.target.files), (e.target.value = ''))} />
            </label>
          </>
        )}
      </div>
      <div className="plans">
        <div className="ws-col">
          <div className="col-body">
            <div className="doc-sec">Dateien verwalten</div>
            <button className={'type-row' + (section === 'plaene' && folder === null ? ' on' : '')} onClick={() => (setSection('plaene'), setFolder(null))}>
              <span className="tname">
                <i className="fa-solid fa-map" /> Pläne &amp; Dokumente
              </span>
              <span className="cnt">{d.plans.length}</span>
            </button>
            {section === 'plaene' &&
              [...folders, ...(d.plans.some((p) => !p.folder) ? [''] : [])].map((f) => (
                <div key={f || '_'} className={'type-row sub' + (folder === f ? ' on' : '')} onClick={() => setFolder(f)}>
                  <span className="tname">
                    <i className="fa-regular fa-folder" /> {f || 'Ohne Ordner'}
                  </span>
                  <span className="cnt">{d.plans.filter((p) => p.folder === f).length}</span>
                  {f && (
                    <span className="fold-act" onClick={(e) => e.stopPropagation()}>
                      <button title="Umbenennen" onClick={() => renameFolder(f)}>
                        <i className="fa-solid fa-pen" />
                      </button>
                      <button title="Ordner entfernen" onClick={() => removeFolder(f)}>
                        <i className="fa-regular fa-trash-can" />
                      </button>
                    </span>
                  )}
                </div>
              ))}
            <button className={'type-row' + (section === 'anhaenge' ? ' on' : '')} onClick={() => setSection('anhaenge')}>
              <span className="tname">
                <i className="fa-solid fa-paperclip" /> Fotos &amp; Anhänge
              </span>
            </button>
            <div className="doc-sec">Erstellte PDF-Dokumente</div>
            <button className={'type-row' + (section === 'protokolle' ? ' on' : '')} onClick={() => setSection('protokolle')}>
              <span className="tname">
                <i className="fa-regular fa-file-pdf" /> Protokolle
              </span>
              <span className="cnt">{d.protocols.reduce((n, p) => n + (p.sentFileIds?.length || 0) + (p.sourceFileId ? 1 : 0), 0)}</span>
            </button>
            <div className="doc-sec">E-Mails</div>
            <button className={'type-row' + (section === 'mails' ? ' on' : '')} onClick={() => setSection('mails')}>
              <span className="tname">
                <i className="fa-regular fa-envelope" /> Gesendete E-Mails
              </span>
            </button>
          </div>
        </div>
        {section === 'anhaenge' && <AttachmentsSection d={d} />}
        {section === 'protokolle' && <ProtocolPdfSection d={d} />}
        {section === 'mails' && <MailsSection d={d} />}
        {section === 'plaene' && (
        <div className="plan-list">
          {!list.length && <div className="empty">Noch keine Pläne{folder ? ' in diesem Ordner' : ''}. Mit „+ Plan“ PDF- oder Bilddateien hochladen.</div>}
          {groups.map((g) => (
            <div key={g || '_'}>
              <div className="grp">📁 {g || 'Ohne Ordner'}</div>
              <div className="tablewrap" style={{ marginBottom: 14 }}>
                <table className="list">
                  <thead>
                    <tr>
                      <th style={{ width: 30 }} />
                      <th>Planname</th>
                      <th>Index</th>
                      <th>Maßstab</th>
                      <th>Plandatum</th>
                      <th>Stichworte</th>
                      <th>Lage</th>
                      <th className="c">Marker</th>
                      <th className="c">Aktiv</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {list
                      .filter((p) => p.folder === g)
                      .map((p) => (
                        <tr key={p.id} className="click" onClick={() => (/^(application\/pdf|image\/)/.test(p.mime) ? setView({ plan: p }) : download(p))}>
                          <td onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" checked={sel.includes(p.id)} onChange={(e) => setSel(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} />
                          </td>
                          <td>
                            <i className={'fa-regular ' + (p.mime === 'application/pdf' ? 'fa-file-pdf' : p.mime.startsWith('image/') ? 'fa-file-image' : 'fa-file')} style={{ color: '#64748b', marginRight: 6 }} />
                            <b>{p.name}</b>
                            {!!p.versions.length && <span className="muted small"> · {p.versions.length} ältere Stände</span>}
                          </td>
                          <td>{p.index}</td>
                          <td className="small">{p.scale}</td>
                          <td className="small">{fmtDate(p.planDate)}</td>
                          <td className="small muted">{p.keywords}</td>
                          <td className="small">{p.location}</td>
                          <td className="c">{markerCount(p.id) || ''}</td>
                          <td className="c" onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" checked={p.active} onChange={(e) => save<Plan>('plan', p.id, { active: e.target.checked })} />
                          </td>
                          <td onClick={(e) => e.stopPropagation()} style={{ whiteSpace: 'nowrap' }}>
                            <button className="btn small" onClick={() => setEdit(p)}>
                              Bearbeiten
                            </button>{' '}
                            <label className="btn small" title="Neuen Indexstand hochladen">
                              Neuer Index
                              <input type="file" accept="application/pdf,image/*" hidden onChange={(e) => (e.target.files?.[0] && newIndex(p, e.target.files[0]), (e.target.value = ''))} />
                            </label>{' '}
                            <button className="btn small" title="Herunterladen" onClick={() => download(p)}>
                              ⬇
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
        )}
      </div>
      {edit && <PlanForm plan={edit} folders={folders} onClose={() => setEdit(null)} onView={(v) => setView({ plan: edit, version: v })} onDownload={(v) => download(edit, v)} />}
      {view && (
        <PlanViewer
          plan={view.plan}
          fileId={view.version?.fileId}
          mime={view.version?.mime}
          versionLabel={view.version?.index}
          markers={view.version ? [] : markersFor(view.plan)}
          onMarkerClick={(m) => m.itemId && openItem(m.itemId)}
          onClose={() => setView(null)}
        />
      )}
      {sending && <PlanSendDialog d={d} plans={d.plans.filter((p) => sel.includes(p.id))} onClose={() => setSending(false)} />}
    </div>
  );
}

function PlanForm({ plan, folders, onClose, onView, onDownload }: { plan: Plan; folders: string[]; onClose: () => void; onView: (v: PlanVersion) => void; onDownload: (v: PlanVersion) => void }) {
  const [p, setP] = useState({ name: plan.name, index: plan.index, scale: plan.scale, planDate: plan.planDate || null, keywords: plan.keywords, location: plan.location, folder: plan.folder });
  const f = (k: 'name' | 'index' | 'scale' | 'keywords' | 'location') => ({ value: p[k], onChange: (e: any) => setP({ ...p, [k]: e.target.value }) });
  return (
    <Modal
      title="Plan bearbeiten"
      onClose={onClose}
      actions={
        <>
          <button className="btn danger" onClick={() => confirm('Plan samt allen Indexständen löschen?') && remove('plan', plan.id).then(onClose)}>
            Löschen
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" onClick={() => save<Plan>('plan', plan.id, p).then(onClose)}>
            Speichern
          </button>
        </>
      }
    >
      <label className="f">
        Planname
        <input {...f('name')} />
      </label>
      <div className="grid3">
        <label className="f">
          Index
          <input {...f('index')} />
        </label>
        <label className="f">
          Maßstab
          <input {...f('scale')} placeholder="1:50" />
        </label>
        <label className="f">
          Plandatum
          <DateInput value={p.planDate} onChange={(v) => setP({ ...p, planDate: v })} />
        </label>
      </div>
      <div className="grid2">
        <label className="f">
          Stichworte
          <input {...f('keywords')} placeholder="z.B. Grundriss, Elektro" />
        </label>
        <label className="f">
          Lage
          <input {...f('location')} placeholder="z.B. EG" />
        </label>
      </div>
      <label className="f">
        Ordner
        <select value={p.folder} onChange={(e) => setP({ ...p, folder: e.target.value })}>
          <option value="">Ohne Ordner</option>
          {folders.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      {!!plan.versions.length && (
        <>
          <h3>Ältere Indexstände</h3>
          <table className="list">
            <tbody>
              {plan.versions.map((v, k) => (
                <tr key={k}>
                  <td>Index {v.index || '–'}</td>
                  <td className="small">{fmtDate(v.planDate)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="btn small" onClick={() => onView(v)}>
                      Ansehen
                    </button>{' '}
                    <button className="btn small" onClick={() => onDownload(v)}>
                      ⬇
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Modal>
  );
}

function PlanSendDialog({ d, plans, onClose }: { d: D; plans: Plan[]; onClose: () => void }) {
  const settings = useSettings();
  const { contactMap } = useGlobal();
  const candidates = d.project!.participants.map((p) => contactMap.get(p.contactId)).filter((c) => c && c.email);
  const [to, setTo] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  const [subject, setSubject] = useState(`${d.project!.name} – Pläne`);
  const [body, setBody] = useState(
    `Sehr geehrte Damen und Herren,\n\nanbei übermitteln wir Ihnen folgende Pläne zum Projekt ${d.project!.name}:\n\n${plans
      .map((p) => `- ${p.name}${p.index ? ' (Index ' + p.index + ')' : ''}`)
      .join('\n')}\n\nMit freundlichen Grüßen\n${settings.companyName}`,
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<'link' | 'anhang'>('anhang');
  const [linkOk, setLinkOk] = useState(false);
  useEffect(() => {
    api<{ linkAvailable: boolean }>('/api/mail/config')
      .then((c) => {
        setLinkOk(c.linkAvailable);
        if (c.linkAvailable) setMode('link');
      })
      .catch(() => {});
  }, []);
  const send = async () => {
    setBusy(true);
    setErr('');
    try {
      // Dateien liegen bereits auf dem Server – nur die Kennungen übergeben
      const fileIds = plans.map((p) => {
        const ext = p.mime === 'application/pdf' ? '.pdf' : '.' + (p.mime.split('/')[1] || 'bin');
        return { id: p.fileId, filename: `${p.name}${p.index ? '_Index_' + p.index : ''}${ext}` };
      });
      await syncNow(); // noch nicht hochgeladene Pläne zuerst übertragen
      const recipients = [...to, ...extra.split(/[,;\s]+/).filter((x) => x.includes('@'))];
      if (!recipients.length) throw new Error('Bitte mindestens einen Empfänger angeben.');
      await waitUploaded(fileIds.map((f) => f.id));
      const names: Record<string, string> = {};
      for (const c of candidates) if (c?.email) names[c.email] = contactName(c);
      await api('/api/mail/send', { body: { to: recipients, names, subject, text: body, fileIds, mode, projectId: d.project!.id, kind: 'plaene' } });
      alert(`Pläne an ${recipients.length} Empfänger versendet.`);
      onClose();
    } catch (e: any) {
      setErr(e.status ? e.message : e.message && !/fetch|network/i.test(e.message) ? e.message : 'Keine Verbindung zum Server – der Versand ist nur online möglich.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={plans.length === 1 ? '1 Plan versenden' : `${plans.length} Pläne versenden`}
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={busy || (!to.length && !extra)} onClick={send}>
            {busy ? 'Sende…' : 'Senden'}
          </button>
        </>
      }
    >
      {err && <div className="notice red">{err}</div>}
      <h3>Empfänger</h3>
      <div className="grid2" style={{ maxHeight: 220, overflowY: 'auto' }}>
        {candidates.map((c) => (
          <label key={c!.id} className="check">
            <input type="checkbox" checked={to.includes(c!.email!)} onChange={(e) => setTo(e.target.checked ? [...to, c!.email!] : to.filter((x) => x !== c!.email))} />
            {contactName(c)} <span className="muted small">{c!.email}</span>
          </label>
        ))}
      </div>
      <label className="f" style={{ marginTop: 8 }}>
        Weitere Empfänger
        <input value={extra} onChange={(e) => setExtra(e.target.value)} />
      </label>
      <div className="row" style={{ margin: '6px 0' }}>
        <label className="check" style={{ flex: '0 0 auto' }}>
          <input type="radio" disabled={!linkOk} checked={mode === 'link'} onChange={() => setMode('link')} /> als persönlicher Link (Lesenachweis)
        </label>
        <label className="check" style={{ flex: '0 0 auto' }}>
          <input type="radio" checked={mode === 'anhang'} onChange={() => setMode('anhang')} /> als Anhang
        </label>
      </div>
      <label className="f">
        Betreff
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label className="f">
        Text
        <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
    </Modal>
  );
}

// ---------------------------------------------------------------- Fotos & Anhänge je Protokoll / KW
function FileTile({ id, d, label }: { id: string; d: D; label?: string }) {
  const url = useFileUrl(id);
  const meta = d.fileMap.get(id);
  const isImg = meta?.mime?.startsWith('image/');
  return (
    <a className="doc-tile" href={url} target="_blank" rel="noreferrer" download={isImg ? undefined : meta?.name} title={meta?.name}>
      {isImg && url ? <img src={url} alt="" /> : <div className="doc-ico"><i className={'fa-regular ' + (meta?.mime === 'application/pdf' ? 'fa-file-pdf' : 'fa-file')} /></div>}
      <div className="doc-cap">
        {label && <span className="pfx">{label}</span>} <span>{meta?.caption || meta?.name || 'Datei'}</span>
      </div>
    </a>
  );
}

function AttachmentsSection({ d }: { d: D }) {
  const [q, setQ] = useState('');
  const groups = d.protocols
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.seq - a.seq)
    .map((p) => {
      const files = d.entries
        .filter((e) => e.protocolId === p.id && e.fileIds.length)
        .flatMap((e) => e.fileIds.map((fid) => ({ fid, item: d.itemMap.get(e.itemId) })))
        .filter((x) => !q || `${x.item?.code} ${x.item?.title} ${d.fileMap.get(x.fid)?.name} ${d.fileMap.get(x.fid)?.caption}`.toLowerCase().includes(q.toLowerCase()));
      return { p, files };
    })
    .filter((g) => g.files.length);
  return (
    <div className="plan-list">
      <div className="row" style={{ marginBottom: 10, alignItems: 'center' }}>
        <div className="sec-h" style={{ border: 'none', margin: 0, padding: 0 }}>
          <i className="fa-solid fa-paperclip" /> Fotos &amp; Anhänge je Protokoll / KW
        </div>
        <input placeholder="Suchen (Punkt, Dateiname, Anmerkung) …" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} />
      </div>
      {!groups.length && <div className="empty">Noch keine Fotos oder Anhänge in den Protokollen dieses Projekts.</div>}
      {groups.map(({ p, files }) => (
        <div key={p.id} className="card" style={{ padding: '12px 14px' }}>
          <div className="doc-gh">
            <span className="pfx">{p.code}</span> <b>{p.title}</b>
            <span className="muted small">
              {fmtDate(p.date)} · KW {isoWeek(p.date)} · {files.length} {files.length === 1 ? 'Datei' : 'Dateien'}
            </span>
          </div>
          <div className="doc-grid">
            {files.map(({ fid, item }) => (
              <FileTile key={fid + (item?.id || '')} id={fid} d={d} label={item?.code} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Protokolle (PDF)
function ProtocolPdfSection({ d }: { d: D }) {
  const rows = d.protocols
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.seq - a.seq)
    .flatMap((p) => [
      ...(p.sentFileIds || []).map((fid, k) => ({ p, fid, label: `versendet${(p.sentFileIds || []).length > 1 ? ' (' + (k + 1) + ')' : ''}` })),
      ...(p.sourceFileId ? [{ p, fid: p.sourceFileId, label: 'Original (Import)' }] : []),
    ]);
  return (
    <div className="plan-list">
      <div className="sec-h" style={{ border: 'none', marginBottom: 10, padding: 0 }}>
        <i className="fa-regular fa-file-pdf" /> Protokolle als PDF (versendete Fassungen und importierte Originale)
      </div>
      {!rows.length && <div className="empty">Noch keine versendeten Protokolle. Beim Versand wird das PDF automatisch hier abgelegt.</div>}
      {!!rows.length && (
        <div className="tablewrap">
          <table className="list">
            <thead>
              <tr>
                <th>Nr.</th>
                <th>Protokoll</th>
                <th>Datum</th>
                <th>KW</th>
                <th>Fassung</th>
                <th>abgelegt</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, fid, label }) => (
                <PdfRow key={fid} d={d} p={p} fid={fid} label={label} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function PdfRow({ d, p, fid, label }: { d: D; p: Protocol; fid: string; label: string }) {
  const url = useFileUrl(fid);
  const meta = d.fileMap.get(fid);
  return (
    <tr>
      <td>
        <span className="pfx">{p.code}</span>
      </td>
      <td>{p.title}</td>
      <td className="small">{fmtDate(p.date)}</td>
      <td className="small">KW {isoWeek(p.date)}</td>
      <td className="small">{label}</td>
      <td className="small">{meta?.createdAt ? new Date(meta.createdAt).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' }) : ''}</td>
      <td style={{ whiteSpace: 'nowrap' }}>
        <a className="btn small" href={url} target="_blank" rel="noreferrer">
          <i className="fa-regular fa-eye" /> Öffnen
        </a>{' '}
        <a className="btn small" href={url} download={meta?.name}>
          <i className="fa-solid fa-download" />
        </a>
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------- Gesendete E-Mails
interface MailRow {
  id: string;
  protocolId?: string;
  kind: string;
  mode: 'link' | 'anhang';
  subject: string;
  body: string;
  files: { id: string | null; filename: string }[];
  sentBy: string;
  createdAt: string;
  error?: string;
  recipients: { email: string; name?: string; ok: boolean; error?: string; opened: number; firstOpened?: string; lastOpened?: string }[];
}
const KIND: Record<string, string> = { protokoll: 'Protokoll', plaene: 'Pläne', maengel: 'Mängelrüge', sonstiges: 'Sonstiges' };
const dt = (s?: string | null) => (s ? new Date(s).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' }) : '');

function MailsSection({ d }: { d: D }) {
  const [rows, setRows] = useState<MailRow[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const load = () =>
    api<{ items: MailRow[] }>('/api/mails?project=' + encodeURIComponent(d.project!.id))
      .then((r) => setRows(r.items))
      .catch((e) => setErr(e.status ? e.message : 'Gesendete E-Mails sind nur online abrufbar.'));
  useEffect(() => {
    load();
  }, []);
  return (
    <div className="plan-list">
      <div className="row" style={{ marginBottom: 10, alignItems: 'center' }}>
        <div className="sec-h" style={{ border: 'none', margin: 0, padding: 0 }}>
          <i className="fa-regular fa-envelope" /> Gesendete E-Mails mit Lesenachweis
        </div>
        <button className="btn small" style={{ flex: '0 0 auto' }} onClick={load}>
          <i className="fa-solid fa-rotate" /> Aktualisieren
        </button>
      </div>
      {err && <div className="notice">{err}</div>}
      {rows && !rows.length && <div className="empty">Noch keine E-Mails aus diesem Projekt versendet.</div>}
      {rows?.map((m) => {
        const opened = m.recipients.filter((r) => r.opened > 0).length;
        const proto = m.protocolId ? d.protocolMap.get(m.protocolId) : undefined;
        return (
          <div key={m.id} className="card mail-card" style={{ padding: '10px 14px' }}>
            <div className="mail-head" onClick={() => setOpen(open === m.id ? null : m.id)}>
              <i className={'fa-solid ' + (open === m.id ? 'fa-caret-down' : 'fa-caret-right')} />
              <span className="small muted" style={{ width: 120 }}>
                {dt(m.createdAt)}
              </span>
              <span className="badge blue">{KIND[m.kind] || m.kind}</span>
              {proto && <span className="pfx">{proto.code}</span>}
              <b className="mail-subj">{m.subject}</b>
              <span className="small muted">{m.mode === 'link' ? 'persönliche Links' : 'Anhang'}</span>
              {m.mode === 'link' ? (
                <span className={'badge ' + (opened === m.recipients.length ? 'green' : opened ? 'orange' : '')}>
                  {opened}/{m.recipients.length} geöffnet
                </span>
              ) : (
                <span className="badge">{m.recipients.length} Empfänger</span>
              )}
              {m.error && <span className="badge red">Fehler</span>}
            </div>
            {open === m.id && (
              <div className="mail-body">
                <table className="list" style={{ marginBottom: 10 }}>
                  <thead>
                    <tr>
                      <th>Empfänger</th>
                      <th>Zustellung</th>
                      {m.mode === 'link' && <th>Geöffnet</th>}
                      {m.mode === 'link' && <th>zuerst</th>}
                      {m.mode === 'link' && <th>zuletzt</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {m.recipients.map((r) => (
                      <tr key={r.email}>
                        <td>
                          {r.name && <b>{r.name} </b>}
                          <span className="small muted">{r.email}</span>
                        </td>
                        <td className="small">{r.ok ? <span className="badge green">versendet</span> : <span className="badge red" title={r.error}>fehlgeschlagen</span>}</td>
                        {m.mode === 'link' && <td className="small">{r.opened ? <b>{r.opened}×</b> : <span className="muted">noch nicht</span>}</td>}
                        {m.mode === 'link' && <td className="small">{dt(r.firstOpened)}</td>}
                        {m.mode === 'link' && <td className="small">{dt(r.lastOpened)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="small muted">
                  Gesendet von {m.sentBy} · Dateien: {m.files.map((f) => f.filename).join(', ') || '–'}
                </div>
                <pre className="mail-text">{m.body}</pre>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
