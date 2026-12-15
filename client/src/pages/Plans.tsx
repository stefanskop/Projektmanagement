// Planverwaltung je Projekt
import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { save, remove, getRec } from '../db';
import { mapUrl, gpsText } from '../gps';
import { api } from '../api';
import { getBlob, syncNow, waitUploaded } from '../sync';
import { useProjectData, useProjects, useGlobal, useSettings, addFile, blobToDataUrl, useFileUrl } from '../data';
import { Modal, DateInput } from '../components/ui';
import { SendFilesDialog } from '../components/SendFilesDialog';
import { getStoredUser } from '../api';
import { PlanViewer, type ViewerMarker } from '../components/PlanViewer';
import { ProjectTabs } from '../components/ProjectTabs';
import { rememberProject, SyncBadge } from '../App';
import { fmtDate, todayIso, contactName, isoWeek, addDays, uuid, type Plan, type Project, type PlanVersion, type Protocol, type FileMeta, type Item } from '../../../shared/src/index';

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
  const [section, setSection] = useState<'plaene' | 'anhaenge' | 'protokolle' | 'suche' | 'mails'>('plaene');
  const [dist, setDist] = useState<Plan | null>(null);
  const { companyMap } = useGlobal();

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
    d.items.flatMap((i) =>
      (i.planMarkers || [])
        .filter((m) => m.planId === p.id)
        .map((m) => ({ marker: m, label: i.code, title: i.title, itemId: i.id, status: i.status, company: i.companyId ? companyMap.get(i.companyId)?.name : '', due: i.dueTo || i.dueFrom, color: STATUS_PIN[i.status] })),
    );
  // ---- Mehrfachauswahl
  const selPlans = d.plans.filter((p) => sel.includes(p.id));
  const bulkMove = async (target: string) => {
    for (const p of selPlans) if (p.folder !== target) await save<Plan>('plan', p.id, { folder: target });
  };
  const bulkActive = async (active: boolean) => {
    for (const p of selPlans) if (p.active !== active) await save<Plan>('plan', p.id, { active });
  };
  const bulkDownload = async () => {
    for (const [k, p] of selPlans.entries()) {
      setBusy(`Lade ${k + 1}/${selPlans.length} …`);
      await download(p);
      await new Promise((r) => setTimeout(r, 400));
    }
    setBusy('');
  };
  const bulkDelete = async () => {
    if (!confirm(`${selPlans.length} Pläne samt allen Indexständen löschen?`)) return;
    for (const p of selPlans) await remove('plan', p.id);
    setSel([]);
  };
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
            {!!sel.length && (
              <span className="bulk">
                <b className="small">{sel.length} gewählt</b>
                <select value="" onChange={(e) => e.target.value && bulkMove(e.target.value === '_' ? '' : e.target.value)} title="Ausgewählte Pläne in einen Ordner verschieben">
                  <option value="">In Ordner verschieben …</option>
                  {folders.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                  <option value="_">Ohne Ordner</option>
                </select>
                <button className="btn small" onClick={() => bulkActive(true)} title="Ausgewählte als aktiv kennzeichnen">
                  aktiv
                </button>
                <button className="btn small" onClick={() => bulkActive(false)} title="Ausgewählte als inaktiv (überholt) kennzeichnen">
                  inaktiv
                </button>
                <button className="btn small" onClick={bulkDownload} title="Ausgewählte herunterladen">
                  <i className="fa-solid fa-download" />
                </button>
                <button className="btn small danger" onClick={bulkDelete} title="Ausgewählte löschen">
                  <i className="fa-regular fa-trash-can" />
                </button>
                <button className="btn small" onClick={() => setSel([])} title="Auswahl aufheben">
                  <i className="fa-solid fa-xmark" />
                </button>
              </span>
            )}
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
            <button className={'type-row' + (section === 'suche' ? ' on' : '')} onClick={() => setSection('suche')}>
              <span className="tname">
                <i className="fa-solid fa-magnifying-glass" /> Suchergebnisse
              </span>
              <span className="cnt">{d.files.filter((f) => f.origin === 'suche').length || ''}</span>
            </button>
            <div className="doc-sec">E-Mails</div>
            <button className={'type-row' + (section === 'mails' ? ' on' : '')} onClick={() => setSection('mails')}>
              <span className="tname">
                <i className="fa-regular fa-envelope" /> Gesendete E-Mails
              </span>
            </button>
          </div>
        </div>
        {section === 'anhaenge' && <GallerySection d={d} />}
        {section === 'suche' && <SearchResultsSection d={d} />}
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
                      <th style={{ width: 30 }}>
                        {(() => {
                          const ids = list.filter((p) => p.folder === g).map((p) => p.id);
                          const all = ids.length > 0 && ids.every((id) => sel.includes(id));
                          return <input type="checkbox" checked={all} title="Alle in diesem Ordner auswählen" onChange={(e) => setSel(e.target.checked ? [...new Set([...sel, ...ids])] : sel.filter((x) => !ids.includes(x)))} />;
                        })()}
                      </th>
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
                            {!!p.cadFiles?.length && <span className="badge" title={p.cadFiles.map((c) => c.name).join(', ')}> CAD {p.cadFiles.length}</span>}
                            {!!p.notes?.length && <i className="fa-regular fa-note-sticky muted" style={{ marginLeft: 6 }} title={p.notes.map((n) => n.text).join('\n')} />}
                            {!!p.shapes?.length && <i className="fa-solid fa-pen-ruler muted" style={{ marginLeft: 6 }} title="Plan enthält Zeichnungen" />}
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
                            </button>{' '}
                            <button className="btn small" title="Verteilung: wer hat den Plan erhalten bzw. geöffnet" onClick={() => setDist(p)}>
                              <i className="fa-solid fa-users" />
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
      {dist && <DistributionDialog d={d} plan={dist} onClose={() => setDist(null)} />}
    </div>
  );
}

function PlanForm({ plan, folders, onClose, onView, onDownload }: { plan: Plan; folders: string[]; onClose: () => void; onView: (v: PlanVersion) => void; onDownload: (v: PlanVersion) => void }) {
  const [p, setP] = useState({ name: plan.name, index: plan.index, scale: plan.scale, planDate: plan.planDate || null, keywords: plan.keywords, location: plan.location, folder: plan.folder });
  const [cad, setCad] = useState(plan.cadFiles || []);
  const [notes, setNotes] = useState(plan.notes || []);
  const [note, setNote] = useState('');
  const [cadBusy, setCadBusy] = useState(false);
  const me = getStoredUser()?.name || '';
  const addCad = async (files: FileList | null) => {
    if (!files?.length) return;
    setCadBusy(true);
    const next = [...cad];
    for (const f of Array.from(files)) {
      const fileId = await addFile(f, plan.projectId, f.name, { keepOriginal: true });
      next.push({ fileId, name: f.name, uploadedAt: new Date().toISOString(), uploadedBy: me });
    }
    setCad(next);
    await save<Plan>('plan', plan.id, { cadFiles: next });
    setCadBusy(false);
  };
  const delCad = async (fid: string) => {
    if (!confirm('CAD-Datei vom Plan entfernen?')) return;
    const next = cad.filter((c) => c.fileId !== fid);
    setCad(next);
    await save<Plan>('plan', plan.id, { cadFiles: next });
  };
  const dlCad = async (c: { fileId: string; name: string }) => {
    const b = await getBlob(c.fileId);
    if (!b) return alert('Datei nicht verfügbar.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = c.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const addNote = async () => {
    if (!note.trim()) return;
    const next = [...notes, { id: uuid(), text: note.trim(), at: new Date().toISOString(), by: me }];
    setNotes(next);
    setNote('');
    await save<Plan>('plan', plan.id, { notes: next });
  };
  const delNote = async (id: string) => {
    const next = notes.filter((n) => n.id !== id);
    setNotes(next);
    await save<Plan>('plan', plan.id, { notes: next });
  };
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
      <h3>
        CAD-Dateien{' '}
        <label className="btn small" title="DWG, DXF, IFC … zum Plan ablegen">
          <i className="fa-solid fa-plus" /> CAD-Datei
          <input type="file" multiple hidden onChange={(e) => (addCad(e.target.files), (e.target.value = ''))} />
        </label>
        {cadBusy && <span className="badge orange">lade …</span>}
      </h3>
      {!cad.length && <div className="muted small">Noch keine CAD-Dateien zu diesem Plan.</div>}
      {!!cad.length && (
        <table className="list">
          <tbody>
            {cad.map((c) => (
              <tr key={c.fileId}>
                <td>
                  <i className="fa-regular fa-file" /> {c.name}
                </td>
                <td className="small muted">
                  {fmtDate(c.uploadedAt.slice(0, 10))} {c.uploadedBy}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button className="btn small" onClick={() => dlCad(c)}>
                    ⬇
                  </button>{' '}
                  <button className="btn small danger" onClick={() => delCad(c.fileId)}>
                    <i className="fa-regular fa-trash-can" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>Plannotizen</h3>
      {notes.map((n) => (
        <div key={n.id} className="plan-note">
          <div className="small muted">
            {new Date(n.at).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' })} {n.by}
            <button className="x" onClick={() => confirm('Notiz löschen?') && delNote(n.id)} title="Löschen">
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{n.text}</div>
        </div>
      ))}
      <div className="row" style={{ gap: 6 }}>
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Notiz zum Plan (z.B. Änderungen gegenüber dem Vorindex) …" />
        <button className="btn small" style={{ flex: '0 0 auto', alignSelf: 'flex-start' }} disabled={!note.trim()} onClick={addNote}>
          <i className="fa-solid fa-plus" /> Notiz
        </button>
      </div>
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
  const files = plans.map((p) => {
    const ext = p.mime === 'application/pdf' ? '.pdf' : '.' + (p.mime.split('/')[1] || 'bin');
    return { id: p.fileId, filename: `${p.name}${p.index ? '_Index_' + p.index : ''}${ext}` };
  });
  return (
    <SendFilesDialog
      project={d.project!}
      files={files}
      kind="plaene"
      title={plans.length === 1 ? '1 Plan versenden' : `${plans.length} Pläne versenden`}
      subject={`${d.project!.name} – Pläne`}
      body={`Sehr geehrte Damen und Herren,\n\nanbei übermitteln wir Ihnen folgende Pläne zum Projekt ${d.project!.name}:\n\n${plans
        .map((p) => `- ${p.name}${p.index ? ' (Index ' + p.index + ')' : ''}`)
        .join('\n')}\n\nMit freundlichen Grüßen\n${settings.companyName}`}
      onClose={onClose}
    />
  );
}

// ---------------------------------------------------------------- Fotos & Anhänge je Protokoll / KW
const STATUS_PIN: Record<string, string> = { offen: '#b00045', behoben: '#d08a00', erledigt: '#2e8b57', info: '#2f8fc5' };

function FileTile({ id, d, label, checked, onCheck, sub }: { id: string; d: D; label?: string; checked?: boolean; onCheck?: (v: boolean) => void; sub?: string }) {
  const url = useFileUrl(id);
  const meta = d.fileMap.get(id);
  const isImg = meta?.mime?.startsWith('image/');
  return (
    <div className={'doc-tile-w' + (checked ? ' on' : '')}>
      {onCheck && <input type="checkbox" className="doc-chk" checked={!!checked} onChange={(e) => onCheck(e.target.checked)} />}
      {meta?.gps && (
        <a className="doc-gps" href={mapUrl(meta.gps)} target="_blank" rel="noreferrer" title={`Aufnahmeort ${gpsText(meta.gps)}${meta.gps.source === 'geraet' ? ' (Gerätestandort)' : ''} – auf der Karte zeigen`}>
          <i className="fa-solid fa-location-dot" />
        </a>
      )}
      <a className="doc-tile" href={url} target="_blank" rel="noreferrer" download={isImg ? undefined : meta?.name} title={meta?.name}>
        {isImg && url ? <img src={url} alt="" /> : <div className="doc-ico"><i className={'fa-regular ' + (meta?.mime === 'application/pdf' ? 'fa-file-pdf' : 'fa-file')} /></div>}
        <div className="doc-cap">
          {label && <span className="pfx">{label}</span>} <span>{meta?.caption || meta?.name || 'Datei'}</span>
        </div>
        {sub && <div className="doc-sub">{sub}</div>}
      </a>
    </div>
  );
}

type GalleryRow = { fid: string; date: string; item?: Item; protocol?: Protocol; source: 'protokoll' | 'galerie'; meta?: FileMeta };
const mondayOf = (iso: string) => addDays(iso, -((new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7));

/** Fotos & Anhänge des Projekts nach Kalenderwoche, mit Filter, Mehrfachauswahl und eigenem Hochladen */
function GallerySection({ d }: { d: D }) {
  const { companyMap } = useGlobal();
  const LSK = 'pw.gallery';
  const [f, setF] = useState(() => {
    try {
      return { q: '', kind: 'alle', source: 'alle', from: null as string | null, to: null as string | null, company: '', trade: '', location: '', ...JSON.parse(localStorage.getItem(LSK) || '{}'), q2: '' };
    } catch {
      return { q: '', kind: 'alle', source: 'alle', from: null as string | null, to: null as string | null, company: '', trade: '', location: '', q2: '' };
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(LSK, JSON.stringify({ ...f, q: '', from: null, to: null }));
    } catch {}
  }, [f]);
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [showF, setShowF] = useState(false);
  const set = (x: Partial<typeof f>) => setF({ ...f, ...x });

  // alle Dateien: aus Protokolleinträgen und direkt hochgeladene
  const rows: GalleryRow[] = [];
  const seen = new Set<string>();
  const protOfEntry = (pid: string) => d.protocolMap.get(pid);
  for (const e of d.entries)
    for (const fid of e.fileIds) {
      if (seen.has(fid)) continue;
      seen.add(fid);
      rows.push({ fid, date: e.date || (d.fileMap.get(fid)?.createdAt || '').slice(0, 10), item: d.itemMap.get(e.itemId), protocol: protOfEntry(e.protocolId), source: 'protokoll', meta: d.fileMap.get(fid) });
    }
  for (const m of d.files)
    if (m.origin === 'galerie' && !seen.has(m.id)) {
      seen.add(m.id);
      rows.push({ fid: m.id, date: m.date || (m.createdAt || todayIso()).slice(0, 10), source: 'galerie', meta: m });
    }
  const uniq = (a: (string | null | undefined)[]) => [...new Set(a.filter(Boolean) as string[])].sort((x, y) => x.localeCompare(y, 'de'));
  const companies = uniq(rows.map((r) => r.item?.companyId)).map((id) => ({ id, name: companyMap.get(id)?.name || '?' }));
  const trades = uniq(rows.map((r) => r.item?.trade));
  const locations = uniq(rows.map((r) => r.item?.location));
  const ql = f.q.toLowerCase();
  const list = rows
    .filter((r) => {
      const img = (r.meta?.mime || '').startsWith('image/');
      if (f.kind === 'fotos' && !img) return false;
      if (f.kind === 'dokumente' && img) return false;
      if (f.source !== 'alle' && r.source !== f.source) return false;
      if (f.from && r.date < f.from) return false;
      if (f.to && r.date > f.to) return false;
      if (f.company && (f.company === '_' ? !!r.item?.companyId : r.item?.companyId !== f.company)) return false;
      if (f.trade && r.item?.trade !== f.trade) return false;
      if (f.location && r.item?.location !== f.location) return false;
      if (ql && !`${r.item?.code} ${r.item?.title} ${r.meta?.name} ${r.meta?.caption} ${r.protocol?.code}`.toLowerCase().includes(ql)) return false;
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const weeks: { key: string; mon: string; rows: GalleryRow[] }[] = [];
  for (const r of list) {
    const mon = mondayOf(r.date || todayIso());
    let w = weeks.find((x) => x.mon === mon);
    if (!w) weeks.push((w = { key: mon, mon, rows: [] }));
    w.rows.push(r);
  }
  const active = [f.kind !== 'alle', f.source !== 'alle', f.from, f.to, f.company, f.trade, f.location].filter(Boolean).length;

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const [k, file] of Array.from(files).entries()) {
      setBusy(`Lade ${k + 1}/${files.length} …`);
      const id = await addFile(file, d.project!.id, file.name, { gps: true });
      const lm = (file as File).lastModified;
      const taken = (await getRec<FileMeta>(id))?.date;
      await save<FileMeta>('file', id, { origin: 'galerie', date: taken || (lm ? new Date(lm).toISOString().slice(0, 10) : todayIso()) });
    }
    setBusy('');
  };
  const dl = async () => {
    for (const [k, fid] of sel.entries()) {
      setBusy(`Lade ${k + 1}/${sel.length} …`);
      const b = await getBlob(fid);
      if (b) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(b);
        a.download = d.fileMap.get(fid)?.name || 'Datei';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        await new Promise((r) => setTimeout(r, 350));
      }
    }
    setBusy('');
  };
  const own = sel.filter((fid) => d.fileMap.get(fid)?.origin === 'galerie');
  const del = async () => {
    if (!own.length) return;
    if (!confirm(`${own.length} hochgeladene Datei(en) löschen?${own.length < sel.length ? ' Fotos aus Protokollen bleiben erhalten – diese bitte im Protokoll entfernen.' : ''}`)) return;
    for (const fid of own) await remove('file', fid);
    setSel(sel.filter((x) => !own.includes(x)));
  };
  return (
    <div className="plan-list">
      <div className="tb-row" style={{ marginBottom: 10, alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div className="sec-h" style={{ border: 'none', margin: 0, padding: 0, flex: '0 0 auto' }}>
          <i className="fa-solid fa-images" /> Fotos &amp; Anhänge
        </div>
        <input placeholder="Suchen (Punkt, Dateiname, Anmerkung) …" value={f.q} onChange={(e) => set({ q: e.target.value })} style={{ maxWidth: 260 }} />
        <button className={'btn small' + (showF || active ? ' on' : '')} onClick={() => setShowF(!showF)}>
          <i className="fa-solid fa-filter" /> Filter{active ? ` (${active})` : ''}
        </button>
        <span className="grow" />
        {busy && <span className="badge orange">{busy}</span>}
        {!!sel.length && (
          <>
            <b className="small">{sel.length} gewählt</b>
            <button className="btn small" onClick={dl}>
              <i className="fa-solid fa-download" /> Herunterladen
            </button>
            <button className="btn small danger" disabled={!own.length} onClick={del} title="Nur direkt hochgeladene Dateien können hier gelöscht werden">
              <i className="fa-regular fa-trash-can" />
            </button>
            <button className="btn small" onClick={() => setSel([])}>
              <i className="fa-solid fa-xmark" />
            </button>
          </>
        )}
        <label className="btn small primary">
          <i className="fa-solid fa-upload" /> Hochladen
          <input type="file" multiple accept="image/*,application/pdf,*/*" hidden onChange={(e) => (upload(e.target.files), (e.target.value = ''))} />
        </label>
      </div>
      {showF && (
        <div className="card gal-filter">
          <label className="f">
            Datentyp
            <select value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
              <option value="alle">Alle</option>
              <option value="fotos">Fotos</option>
              <option value="dokumente">Dokumente</option>
            </select>
          </label>
          <label className="f">
            Quelle
            <select value={f.source} onChange={(e) => set({ source: e.target.value })}>
              <option value="alle">Alle</option>
              <option value="protokoll">aus Protokollen</option>
              <option value="galerie">direkt hochgeladen</option>
            </select>
          </label>
          <label className="f">
            Datum von
            <DateInput value={f.from} onChange={(v) => set({ from: v })} />
          </label>
          <label className="f">
            bis
            <DateInput value={f.to} onChange={(v) => set({ to: v })} />
          </label>
          <label className="f">
            Firma
            <select value={f.company} onChange={(e) => set({ company: e.target.value })}>
              <option value="">Alle</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="f">
            Gewerk
            <select value={f.trade} onChange={(e) => set({ trade: e.target.value })}>
              <option value="">Alle</option>
              {trades.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label className="f">
            Lage
            <select value={f.location} onChange={(e) => set({ location: e.target.value })}>
              <option value="">Alle</option>
              {locations.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <button className="btn small" style={{ alignSelf: 'end' }} onClick={() => setF({ ...f, kind: 'alle', source: 'alle', from: null, to: null, company: '', trade: '', location: '' })}>
            Zurücksetzen
          </button>
        </div>
      )}
      {!weeks.length && <div className="empty">{rows.length ? 'Keine Dateien für diesen Filter.' : 'Noch keine Fotos oder Anhänge in diesem Projekt. Über „Hochladen“ können Fotos auch ohne Protokoll abgelegt werden.'}</div>}
      {weeks.map((w) => {
        const ids = w.rows.map((r) => r.fid);
        const all = ids.every((id) => sel.includes(id));
        return (
          <div key={w.key} className="card" style={{ padding: '12px 14px' }}>
            <div className="doc-gh">
              <input type="checkbox" checked={all} onChange={(e) => setSel(e.target.checked ? [...new Set([...sel, ...ids])] : sel.filter((x) => !ids.includes(x)))} title="Ganze Woche auswählen" />
              <b>KW {isoWeek(w.mon)}</b>
              <span className="muted small">
                {fmtDate(w.mon).slice(0, 6)} – {fmtDate(addDays(w.mon, 6))} · {w.rows.length} {w.rows.length === 1 ? 'Datei' : 'Dateien'}
              </span>
            </div>
            <div className="doc-grid">
              {w.rows.map((r) => (
                <FileTile
                  key={r.fid}
                  id={r.fid}
                  d={d}
                  label={r.item?.code}
                  sub={`${fmtDate(r.date)}${r.source === 'galerie' ? ' · hochgeladen' : r.protocol ? ' · ' + r.protocol.code : ''}`}
                  checked={sel.includes(r.fid)}
                  onCheck={(v) => setSel(v ? [...sel, r.fid] : sel.filter((x) => x !== r.fid))}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Suchergebnisse (versendete PDF)
function SearchResultsSection({ d }: { d: D }) {
  const rows = d.files.filter((f) => f.origin === 'suche').sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const [send, setSend] = useState<FileMeta | null>(null);
  const settings = useSettings();
  return (
    <div className="plan-list">
      <div className="sec-h" style={{ border: 'none', marginBottom: 10, padding: 0 }}>
        <i className="fa-solid fa-magnifying-glass" /> Suchergebnisse als PDF (aus „Suche“ erstellt bzw. versendet)
      </div>
      {!rows.length && <div className="empty">Noch keine Suchergebnisse abgelegt. In der Suche „PDF senden“ bzw. „PDF ablegen“ wählen – das PDF wird dann hier gespeichert.</div>}
      {!!rows.length && (
        <div className="tablewrap">
          <table className="list">
            <thead>
              <tr>
                <th>Datei</th>
                <th>erstellt</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <SearchPdfRow key={m.id} m={m} onSend={() => setSend(m)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {send && (
        <SendFilesDialog
          project={d.project!}
          files={[{ id: send.id, filename: send.name }]}
          kind="suche"
          title="Suchergebnis versenden"
          subject={`${d.project!.name} – ${send.name.replace(/\.pdf$/i, '')}`}
          body={`Sehr geehrte Damen und Herren,\n\nanbei übermitteln wir Ihnen eine Aufstellung offener Punkte zum Projekt ${d.project!.name}.\n\nMit freundlichen Grüßen\n${settings.companyName}`}
          onClose={() => setSend(null)}
        />
      )}
    </div>
  );
}

function SearchPdfRow({ m, onSend }: { m: FileMeta; onSend: () => void }) {
  const url = useFileUrl(m.id);
  return (
    <tr>
      <td>
        <i className="fa-regular fa-file-pdf" /> {m.name}
      </td>
      <td className="small">{m.createdAt ? new Date(m.createdAt).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' }) : ''}</td>
      <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
        <a className="btn small" href={url} target="_blank" rel="noreferrer">
          <i className="fa-regular fa-eye" /> Öffnen
        </a>{' '}
        <a className="btn small" href={url} download={m.name}>
          <i className="fa-solid fa-download" />
        </a>{' '}
        <button className="btn small" onClick={onSend}>
          <i className="fa-regular fa-paper-plane" /> Senden
        </button>
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------- Verteilung eines Plans
/** Wer hat welchen Indexstand per E-Mail erhalten bzw. über den persönlichen Link geöffnet */
function DistributionDialog({ d, plan, onClose }: { d: D; plan: Plan; onClose: () => void }) {
  const { contactMap, companyMap, contacts } = useGlobal();
  const versions = [{ index: plan.index, fileId: plan.fileId, planDate: plan.planDate, current: true }, ...plan.versions.map((v) => ({ ...v, current: false }))];
  const [fid, setFid] = useState(plan.fileId);
  const [rows, setRows] = useState<MailRow[] | null>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<'team' | 'verlauf'>('team');
  useEffect(() => {
    api<{ items: MailRow[] }>('/api/mails?project=' + encodeURIComponent(d.project!.id))
      .then((r) => setRows(r.items))
      .catch((e) => setErr(e.status ? e.message : 'Der Verteil-Nachweis ist nur online abrufbar.'));
  }, []);
  const mails = (rows || []).filter((m) => m.files.some((f) => f.id === fid)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const byMail = new Map<string, { contactId?: string; name: string; company: string; role: string; sent: string[]; mode: string; opened: number; first?: string | null; last?: string | null; failed: boolean }>();
  const contactByMail = new Map(contacts.filter((c) => c.email).map((c) => [c.email!.toLowerCase(), c]));
  for (const p of d.project!.participants) {
    const c = contactMap.get(p.contactId);
    if (!c?.email) continue;
    byMail.set(c.email.toLowerCase(), { contactId: c.id, name: contactName(c), company: companyMap.get(c.companyId || '')?.name || '', role: p.role, sent: [], mode: '', opened: 0, failed: false });
  }
  for (const m of mails)
    for (const r of m.recipients) {
      const k = r.email.toLowerCase();
      const c = contactByMail.get(k);
      const cur = byMail.get(k) || { name: r.name || (c ? contactName(c) : ''), company: c ? companyMap.get(c.companyId || '')?.name || '' : '', role: '', sent: [], mode: '', opened: 0, failed: false };
      if (r.ok) cur.sent.push(m.createdAt);
      else cur.failed = true;
      cur.mode = m.mode === 'link' ? 'Link' : 'Anhang';
      cur.opened += r.opened;
      if (r.firstOpened && (!cur.first || r.firstOpened < cur.first)) cur.first = r.firstOpened;
      if (r.lastOpened && (!cur.last || r.lastOpened > cur.last)) cur.last = r.lastOpened;
      byMail.set(k, cur);
    }
  const list = [...byMail.entries()].sort((a, b) => (b[1].sent.length ? 1 : 0) - (a[1].sent.length ? 1 : 0) || a[1].company.localeCompare(b[1].company, 'de') || a[1].name.localeCompare(b[1].name, 'de'));
  const ver = versions.find((v) => v.fileId === fid);
  const csv = () => {
    const esc = (v: string) => (/[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    const lines = [
      ['Firma', 'Kontakt', 'E-Mail', 'Funktion', 'Gesendet', 'Art', 'Geöffnet (Anzahl)', 'zuerst geöffnet', 'zuletzt geöffnet'].join(';'),
      ...list.map(([mail, r]) => [r.company, r.name, mail, r.role, r.sent.map((x) => dt(x)).join(', '), r.mode, String(r.opened || ''), dt(r.first), dt(r.last)].map(esc).join(';')),
    ];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `Verteilung ${plan.name}${ver?.index ? ' Index ' + ver.index : ''}.csv`.replace(/[\\/:*?"<>|]+/g, '_');
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const sentCount = list.filter(([, r]) => r.sent.length).length;
  const openCount = list.filter(([, r]) => r.opened).length;
  return (
    <Modal
      title={`Verteilung – ${plan.name}`}
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={csv} disabled={!rows}>
            <i className="fa-solid fa-file-csv" /> Als CSV exportieren
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn primary" onClick={onClose}>
            Schließen
          </button>
        </>
      }
    >
      <div className="tb-row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <label className="f" style={{ maxWidth: 340, margin: 0 }}>
          Indexstand
          <select value={fid} onChange={(e) => setFid(e.target.value)}>
            {versions.map((v) => (
              <option key={v.fileId} value={v.fileId}>
                {v.index ? 'Index ' + v.index : 'ohne Index'}
                {v.planDate ? ' · ' + fmtDate(v.planDate) : ''}
                {v.current ? ' (aktuell)' : ''}
              </option>
            ))}
          </select>
        </label>
        <span className="grow" />
        <span className="badge blue">{sentCount} erhalten</span>
        <span className="badge green">{openCount} geöffnet</span>
        <span className="seg">
          <button className={'btn small' + (tab === 'team' ? ' on' : '')} onClick={() => setTab('team')}>
            Projektteam
          </button>
          <button className={'btn small' + (tab === 'verlauf' ? ' on' : '')} onClick={() => setTab('verlauf')}>
            Versandverlauf ({mails.length})
          </button>
        </span>
      </div>
      {err && <div className="notice">{err}</div>}
      {!rows && !err && <div className="muted">Lade …</div>}
      {rows && tab === 'team' && (
        <div className="tablewrap" style={{ maxHeight: '55vh', overflowY: 'auto', marginTop: 8 }}>
          <table className="list">
            <thead>
              <tr>
                <th>Firma</th>
                <th>Kontakt</th>
                <th>Gesendet</th>
                <th>Geöffnet</th>
                <th>zuerst</th>
                <th>zuletzt</th>
              </tr>
            </thead>
            <tbody>
              {list.map(([mail, r]) => (
                <tr key={mail}>
                  <td className="small">
                    {r.company}
                    {r.role && <div className="muted">{r.role}</div>}
                  </td>
                  <td>
                    {r.name} <div className="small muted">{mail}</div>
                  </td>
                  <td className="small">
                    {r.sent.length ? (
                      <>
                        <span className="badge green">✓</span> {dt(r.sent[r.sent.length - 1])}
                        {r.sent.length > 1 && <span className="muted"> ({r.sent.length}×)</span>} <span className="muted">{r.mode}</span>
                      </>
                    ) : r.failed ? (
                      <span className="badge red">fehlgeschlagen</span>
                    ) : (
                      <span className="muted">nicht erhalten</span>
                    )}
                  </td>
                  <td className="small">{r.mode === 'Link' ? r.opened ? <b>{r.opened}×</b> : r.sent.length ? <span className="muted">noch nicht</span> : '' : r.sent.length ? <span className="muted" title="Bei Versand als Anhang ist kein Lesenachweis möglich">–</span> : ''}</td>
                  <td className="small">{dt(r.first)}</td>
                  <td className="small">{dt(r.last)}</td>
                </tr>
              ))}
              {!list.length && (
                <tr>
                  <td colSpan={6} className="muted">
                    Keine Projektbeteiligten mit E-Mail-Adresse.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {rows && tab === 'verlauf' && (
        <div style={{ marginTop: 8 }}>
          {!mails.length && <div className="empty">Dieser Indexstand wurde noch nicht per E-Mail versendet.</div>}
          {mails.map((m) => (
            <div key={m.id} className="card" style={{ padding: '8px 12px' }}>
              <b>{dt(m.createdAt)}</b> · {m.subject} <span className="muted small">· {m.sentBy} · {m.mode === 'link' ? 'persönliche Links' : 'Anhang'}</span>
              <div className="small muted">{m.recipients.map((r) => r.name || r.email).join(', ')}</div>
            </div>
          ))}
        </div>
      )}
      <div className="small muted" style={{ marginTop: 8 }}>
        „Geöffnet“ wird nur beim Versand als persönlicher Link erfasst. Erfasst sind Versendungen aus „Pläne &amp; Dokumente → Senden“.
      </div>
    </Modal>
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
const KIND: Record<string, string> = { protokoll: 'Protokoll', plaene: 'Pläne', maengel: 'Mängelrüge', einladung: 'Einladung', suche: 'Suchergebnis', sonstiges: 'Sonstiges' };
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
