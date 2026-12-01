// Protokoll kopieren (auch in ein anderes Projekt) und Protokoll löschen
import { useState } from 'react';
import { ldb, save, remove } from '../db';
import { useProjects, useSettings } from '../data';
import { Modal } from './ui';
import {
  normalize,
  todayIso,
  protocolCode,
  itemCode,
  nextProtocolSeq,
  entriesForItemInProtocol,
  type AnyRecord,
  type Project,
  type Protocol,
  type Item,
  type Entry,
} from '../../../shared/src/index';

interface Opts {
  targetProjectId: string;
  title: string;
  count: number;
  attachments: boolean;
  details: boolean;
  addContacts: boolean;
  keepCreated: boolean;
  markers: boolean;
}

async function projectRecords(pid: string) {
  return (await ldb.records.where('projectId').equals(pid).toArray()).filter((r) => !r.deleted).map((r) => normalize(r as AnyRecord));
}

export async function copyProtocol(src: Protocol, o: Opts, prefix: string) {
  const srcAll = await projectRecords(src.projectId);
  const srcProtocols = new Map((srcAll.filter((r) => r.type === 'protocol') as Protocol[]).map((p) => [p.id, p]));
  const srcItems = new Map((srcAll.filter((r) => r.type === 'item') as Item[]).map((i) => [i.id, i]));
  const srcEntries = srcAll.filter((r) => r.type === 'entry') as Entry[];
  const same = o.targetProjectId === src.projectId;
  const target = normalize((await ldb.records.get(o.targetProjectId)) as Project);
  const created: string[] = [];

  // Beteiligte ins Zielprojekt übernehmen
  if (!same && o.addContacts) {
    const srcProject = normalize((await ldb.records.get(src.projectId)) as Project);
    const have = new Set(target.participants.map((p) => p.contactId));
    const add = src.attendees
      .filter((a) => !have.has(a.contactId))
      .map((a) => srcProject.participants.find((p) => p.contactId === a.contactId) || { contactId: a.contactId, role: '', defaultDistribution: true });
    if (add.length) {
      target.participants = [...target.participants, ...add];
      await save<Project>('project', target.id, { participants: target.participants });
    }
  }

  for (let k = 0; k < o.count; k++) {
    const tgtProtocols = (await projectRecords(o.targetProjectId)).filter((r) => r.type === 'protocol') as Protocol[];
    const seq = nextProtocolSeq(o.targetProjectId, src.typeKey, tgtProtocols);
    const code = protocolCode(prefix, seq);
    const attendees = same
      ? src.attendees.map((a) => ({ ...a, present: false }))
      : target.participants.map((p) => ({ contactId: p.contactId, distribution: p.defaultDistribution, present: false }));
    const pid = await save<Protocol>(
      'protocol',
      null,
      {
        typeKey: src.typeKey,
        mode: src.mode,
        seq,
        code,
        title: o.count > 1 ? `${o.title} (${k + 1})` : o.title,
        date: todayIso(),
        timeFrom: src.timeFrom,
        timeTo: src.timeTo,
        location: same ? src.location : target.address,
        status: 'entwurf',
        attendees,
        groupBy: src.groupBy,
        startText: src.startText,
        endText: src.endText ?? null,
        nextMeeting: null,
        itemIds: [],
        snapshot: null,
      },
      o.targetProjectId,
    );
    const itemIds: string[] = [];
    let n = 0;
    for (const iid of src.itemIds) {
      const it = srcItems.get(iid);
      if (!it) continue;
      n++;
      const details: Partial<Item> = o.details
        ? {
            status: it.status,
            priority: it.priority,
            companyId: it.companyId,
            responsibleId: it.responsibleId,
            observerIds: it.observerIds,
            itemType: it.itemType,
            trade: it.trade,
            category: it.category,
            location: it.location,
            dueFrom: it.dueFrom,
            dueTo: it.dueTo,
            defect: it.defect,
            defectType: it.defectType,
            cost: it.cost,
          }
        : { status: it.status === 'info' ? 'info' : 'offen', category: it.category, itemType: it.itemType, observerIds: [] };
      const newId = await save<Item>(
        'item',
        null,
        {
          ...details,
          originProtocolId: pid,
          code: itemCode(code, n),
          title: it.title,
          planMarkers: o.markers && same ? it.planMarkers || [] : [],
          ...(o.keepCreated && it.createdAt ? { createdAt: it.createdAt } : {}),
        } as Partial<Item>,
        o.targetProjectId,
      );
      itemIds.push(newId);
      for (const e of entriesForItemInProtocol(it, src, srcEntries, srcProtocols)) {
        await save<Entry>('entry', null, { itemId: newId, protocolId: pid, date: e.date, text: e.text, addendum: e.addendum, fileIds: o.attachments ? e.fileIds : [] }, o.targetProjectId);
      }
    }
    await save<Protocol>('protocol', pid, { itemIds });
    created.push(pid);
  }
  return created;
}

export function CopyProtocolDialog({ protocol, onClose, onDone }: { protocol: Protocol; onClose: () => void; onDone: (projectId: string, protocolId: string) => void }) {
  const { projects } = useProjects();
  const settings = useSettings();
  const type = settings.protocolTypes.find((t) => t.key === protocol.typeKey);
  const [o, setO] = useState<Opts>({
    targetProjectId: protocol.projectId,
    title: protocol.title + ' – Kopie',
    count: 1,
    attachments: true,
    details: true,
    addContacts: true,
    keepCreated: true,
    markers: false,
  });
  const [busy, setBusy] = useState(false);
  const cb = (k: keyof Opts, label: string, disabled = false) => (
    <label className="check" style={{ opacity: disabled ? 0.5 : 1 }}>
      <input type="checkbox" disabled={disabled} checked={!!o[k]} onChange={(e) => setO({ ...o, [k]: e.target.checked })} /> {label}
    </label>
  );
  const same = o.targetProjectId === protocol.projectId;
  return (
    <Modal
      title="Protokoll kopieren"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button
            className="btn primary"
            disabled={busy || !o.title.trim() || o.count < 1}
            onClick={async () => {
              setBusy(true);
              const ids = await copyProtocol(protocol, o, type?.prefix || protocol.typeKey);
              setBusy(false);
              onDone(o.targetProjectId, ids[0]);
            }}
          >
            {busy ? 'Kopiere…' : 'Kopieren'}
          </button>
        </>
      }
    >
      <label className="f">
        Zielprojekt
        <select value={o.targetProjectId} onChange={(e) => setO({ ...o, targetProjectId: e.target.value })}>
          {projects
            .filter((p) => !p.archived || p.id === protocol.projectId)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.number ? p.number + ' ' : ''}
                {p.name}
              </option>
            ))}
        </select>
      </label>
      <div className="grid2" style={{ gridTemplateColumns: '1fr 120px' }}>
        <label className="f">
          Protokolltitel
          <input value={o.title} onChange={(e) => setO({ ...o, title: e.target.value })} />
        </label>
        <label className="f">
          Anzahl Kopien
          <input type="number" min={1} max={20} value={o.count} onChange={(e) => setO({ ...o, count: Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)) })} />
        </label>
      </div>
      <h3>Einstellung – Einträge kopieren</h3>
      <div className="grid2">
        {cb('attachments', 'Anhänge kopieren')}
        {cb('details', 'Details kopieren (Firma, Zuständig, Status, Fälligkeit …)')}
        {cb('addContacts', 'Kontakte zum Zielprojekt hinzufügen', same)}
        {cb('keepCreated', 'Erstellungsdatum kopieren')}
        {cb('markers', 'Planmarker kopieren (nur im selben Projekt)', !same)}
      </div>
      <p className="muted small">
        Die Kopie erhält die nächste freie Nummer ({type?.prefix || protocol.typeKey}…), das heutige Datum und den Status „Entwurf“. Die Punkte werden neu nummeriert, alle Einträge samt Verlauf übernommen.
      </p>
    </Modal>
  );
}

/** Protokoll löschen (nur Entwürfe bzw. freigeschaltete Protokolle) */
export async function deleteProtocol(p: Protocol): Promise<boolean> {
  if (p.status === 'abgeschlossen' && p.mode === 'fortlaufend') {
    alert('Abgeschlossene fortlaufende Protokolle können nicht gelöscht werden. Bitte zuerst freischalten.');
    return false;
  }
  if (!confirm(`Protokoll ${p.code} „${p.title}“ wirklich löschen?\n\nPunkte, die nur in diesem Protokoll vorkommen, werden mitgelöscht. Übernommene Punkte bleiben in den anderen Protokollen erhalten.`)) return false;
  const all = await projectRecords(p.projectId);
  const protocols = all.filter((r) => r.type === 'protocol' && r.id !== p.id) as Protocol[];
  const items = all.filter((r) => r.type === 'item') as Item[];
  const entries = all.filter((r) => r.type === 'entry') as Entry[];
  // zuerst das Protokoll (sofort aus der Liste), danach Punkte und Einträge aufräumen
  await remove('protocol', p.id);
  void (async () => {
    for (const it of items.filter((i) => i.originProtocolId === p.id && !protocols.some((x) => x.itemIds.includes(i.id)))) await remove('item', it.id);
    for (const e of entries.filter((e) => e.protocolId === p.id)) await remove('entry', e.id);
  })();
  return true;
}
