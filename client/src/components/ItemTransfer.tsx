// Punkte in ein anderes Protokoll kopieren oder verschieben (inkl. Unterpunkte, Einträge und Anhänge)
import { useEffect, useMemo, useState } from 'react';
import { ldb, save, getRec } from '../db';
import { getBlob } from '../sync';
import { addFile, useProjects, useProjectData } from '../data';
import { Modal } from './ui';
import {
  normalize,
  fmtDate,
  itemCode,
  nextItemSeq,
  nextSubCode,
  isProtocolLocked,
  entriesForItemInProtocol,
  MODE_LABEL,
  type AnyRecord,
  type Protocol,
  type Item,
  type Entry,
  type FileMeta,
} from '../../../shared/src/index';

type D = ReturnType<typeof useProjectData>;

/** ausgewählte Punkte plus deren Unterpunkte (im Quellprotokoll), Hauptpunkte zuerst */
export function withChildren(ids: string[], protocol: Protocol, items: Map<string, Item>) {
  const set = new Set(ids);
  for (const id of protocol.itemIds) {
    const it = items.get(id);
    if (it && !it.deleted && it.parentId && set.has(it.parentId)) set.add(id);
  }
  const list = [...set].map((id) => items.get(id)).filter((i): i is Item => !!i && !i.deleted);
  return list.sort((a, b) => Number(!!a.parentId && set.has(a.parentId)) - Number(!!b.parentId && set.has(b.parentId)) || a.code.localeCompare(b.code, 'de', { numeric: true }));
}

export function ItemTransferDialog({
  d,
  protocol,
  itemIds,
  mode,
  onClose,
  onDone,
}: {
  d: D;
  protocol: Protocol;
  itemIds: string[];
  mode: 'copy' | 'move';
  onClose: () => void;
  onDone: (projectId: string, protocolId: string, typeKey: string) => void;
}) {
  const { projects } = useProjects();
  const [pid, setPid] = useState(protocol.projectId);
  const [other, setOther] = useState<{ protocols: Protocol[]; items: Item[] } | null>(null);
  const [target, setTarget] = useState('');
  const [withEntries, setWithEntries] = useState(true);
  const [withFiles, setWithFiles] = useState(true);
  const [resetStatus, setResetStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const same = pid === protocol.projectId;

  useEffect(() => {
    setTarget('');
    if (same) return setOther(null);
    let stop = false;
    ldb.records
      .where('projectId')
      .equals(pid)
      .toArray()
      .then((rs) => {
        if (stop) return;
        const all = rs.filter((r) => !r.deleted).map((r) => normalize(r as AnyRecord));
        setOther({ protocols: all.filter((r) => r.type === 'protocol') as Protocol[], items: all.filter((r) => r.type === 'item') as Item[] });
      });
    return () => {
      stop = true;
    };
  }, [pid, same]);

  const targets = useMemo(
    () =>
      (same ? d.protocols : other?.protocols || [])
        .filter((p) => p.id !== protocol.id && !p.deleted && !isProtocolLocked(p))
        .sort((a, b) => (a.date === b.date ? b.seq - a.seq : b.date.localeCompare(a.date))),
    [same, d.protocols, other, protocol.id],
  );
  const list = withChildren(itemIds, protocol, d.itemMap);
  const blocked =
    mode === 'move'
      ? list.filter((i) => i.originProtocolId !== protocol.id || d.protocols.some((p) => p.id !== protocol.id && p.itemIds.includes(i.id)))
      : [];
  const sourceLocked = isProtocolLocked(protocol);

  const run = async () => {
    const tp = targets.find((p) => p.id === target);
    if (!tp) return;
    setBusy(true);
    try {
      const fresh = normalize((await getRec<Protocol>(tp.id)) as Protocol);
      const tItems = same ? d.items : other?.items || [];
      let seq = nextItemSeq(fresh, tItems);
      const newIds: string[] = [];
      const idMap = new Map<string, string>();
      const codeOf = new Map<string, string>();
      const made: Item[] = [];
      for (const it of list) {
        const parentNew = it.parentId ? idMap.get(it.parentId) : undefined;
        const code = parentNew ? nextSubCode({ id: parentNew, code: codeOf.get(parentNew)! } as Item, made) : itemCode(fresh.code, seq++);
        if (mode === 'move') {
          await save<Item>('item', it.id, { originProtocolId: fresh.id, code, parentId: it.parentId && list.some((x) => x.id === it.parentId) ? it.parentId : null });
          for (const e of d.entries.filter((e) => e.itemId === it.id && e.protocolId === protocol.id && !e.deleted)) await save<Entry>('entry', e.id, { protocolId: fresh.id });
          idMap.set(it.id, it.id);
          codeOf.set(it.id, code);
          made.push({ ...it, code, parentId: it.parentId });
          newIds.push(it.id);
          continue;
        }
        const nid = await save<Item>(
          'item',
          null,
          {
            originProtocolId: fresh.id,
            code,
            title: it.title,
            status: resetStatus && it.status !== 'info' ? 'offen' : it.status,
            priority: it.priority,
            companyId: it.companyId ?? null,
            responsibleId: it.responsibleId ?? null,
            observerIds: [...(it.observerIds || [])],
            itemType: it.itemType,
            trade: it.trade,
            category: it.category,
            location: it.location,
            dueFrom: it.dueFrom ?? null,
            dueTo: it.dueTo ?? null,
            doneAt: resetStatus ? null : it.doneAt ?? null,
            defect: it.defect,
            defectType: it.defectType,
            cost: it.cost ?? null,
            costChange: it.costChange ? { ...it.costChange } : null,
            planMarkers: same ? it.planMarkers || [] : [],
            taskId: same ? it.taskId ?? null : null,
            parentId: parentNew ?? null,
          },
          pid,
        );
        idMap.set(it.id, nid);
        codeOf.set(nid, code);
        made.push({ ...it, id: nid, code, parentId: parentNew ?? null });
        newIds.push(nid);
        const src = withEntries ? entriesForItemInProtocol(it, protocol, d.entries, d.protocolMap) : [];
        if (!src.length) {
          await save<Entry>('entry', null, { itemId: nid, protocolId: fresh.id, date: fresh.date, text: null, addendum: false, fileIds: [] }, pid);
          continue;
        }
        for (const e of src) {
          let fileIds: string[] = [];
          if (withFiles) {
            if (same) fileIds = [...e.fileIds];
            else
              for (const fid of e.fileIds) {
                const b = await getBlob(fid);
                const meta = d.fileMap.get(fid);
                if (!b) continue;
                const nf = await addFile(b, pid, meta?.name, { keepOriginal: true });
                if (meta?.caption || meta?.gps) await save<FileMeta>('file', nf, { caption: meta.caption || '', gps: meta.gps ?? null, date: meta.date ?? null });
                fileIds.push(nf);
              }
          }
          await save<Entry>('entry', null, { itemId: nid, protocolId: fresh.id, date: e.date, text: e.text, addendum: false, fileIds }, pid);
        }
      }
      await save<Protocol>('protocol', fresh.id, { itemIds: [...fresh.itemIds.filter((x) => !newIds.includes(x)), ...newIds] });
      if (mode === 'move') {
        const src = normalize((await getRec<Protocol>(protocol.id)) as Protocol);
        await save<Protocol>('protocol', protocol.id, { itemIds: src.itemIds.filter((x) => !newIds.includes(x)) });
      }
      onDone(pid, fresh.id, fresh.typeKey);
    } catch (e: any) {
      alert('Fehler: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  };

  const verb = mode === 'copy' ? 'kopieren' : 'verschieben';
  return (
    <Modal
      title={`${list.length} ${list.length === 1 ? 'Punkt' : 'Punkte'} ${verb}`}
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={!target || busy || !!blocked.length || (mode === 'move' && sourceLocked)} onClick={run}>
            {busy ? 'bitte warten …' : mode === 'copy' ? 'Kopieren' : 'Verschieben'}
          </button>
        </>
      }
    >
      <div className="xfer-list small">
        {list.map((i) => (
          <div key={i.id} style={{ paddingLeft: i.parentId && list.some((x) => x.id === i.parentId) ? 16 : 0 }}>
            <span className="pfx">{i.code}</span> {i.title || <i className="muted">(ohne Kurztext)</i>}
          </div>
        ))}
      </div>
      {mode === 'move' && sourceLocked && <div className="notice red small">Das Protokoll ist abgeschlossen. Punkte können nur kopiert werden.</div>}
      {!!blocked.length && (
        <div className="notice red small">
          {blocked.map((b) => b.code).join(', ')} {blocked.length === 1 ? 'stammt' : 'stammen'} aus einem früheren Protokoll oder {blocked.length === 1 ? 'steht' : 'stehen'} auch in anderen Protokollen. Bitte kopieren statt verschieben.
        </div>
      )}
      {mode === 'copy' && (
        <label className="f">
          Projekt
          <select value={pid} onChange={(e) => setPid(e.target.value)}>
            {projects
              .filter((p) => !p.deleted)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {[p.number, p.name].filter(Boolean).join(' ')}
                </option>
              ))}
          </select>
        </label>
      )}
      <label className="f">
        Zielprotokoll
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">– bitte wählen –</option>
          {targets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} – {p.title} ({fmtDate(p.date)}, {MODE_LABEL[p.mode] || p.mode})
            </option>
          ))}
        </select>
      </label>
      {!targets.length && <div className="muted small">Kein offenes Protokoll verfügbar. Abgeschlossene fortlaufende Protokolle sind gesperrt.</div>}
      {mode === 'copy' && (
        <>
          <label className="check" style={{ display: 'flex' }}>
            <input type="checkbox" checked={withEntries} onChange={(e) => setWithEntries(e.target.checked)} /> Langtext (Einträge) mitkopieren
          </label>
          <label className="check" style={{ display: 'flex' }}>
            <input type="checkbox" checked={withFiles} disabled={!withEntries} onChange={(e) => setWithFiles(e.target.checked)} /> Fotos und Anhänge mitkopieren
          </label>
          <label className="check" style={{ display: 'flex' }}>
            <input type="checkbox" checked={resetStatus} onChange={(e) => setResetStatus(e.target.checked)} /> Status auf „offen“ zurücksetzen
          </label>
          <div className="muted small">Die Kopie bekommt eine neue Nummer im Zielprotokoll. {same ? '' : 'Planmarker und Terminplan-Verknüpfungen werden nicht in andere Projekte übernommen.'}</div>
        </>
      )}
      {mode === 'move' && <div className="muted small">Die Punkte bekommen eine neue Nummer im Zielprotokoll und verschwinden aus {protocol.code}.</div>}
    </Modal>
  );
}
