import Dexie, { type Table } from 'dexie';
import type { AnyRecord, Mutation, RecordType } from '../../shared/src/index';
import { normalize, uuid, LIST_FIELDS, listDiff } from '../../shared/src/index';

export interface BlobRow {
  id: string;
  /** Binärdaten als ArrayBuffer (Safari kann Blobs in IndexedDB nicht zuverlässig lesen) */
  data?: ArrayBuffer;
  type?: string;
  /** ältere Einträge */
  blob?: Blob;
  uploaded: boolean;
}

export async function putBlob(id: string, blob: Blob, uploaded: boolean) {
  const data = await blob.arrayBuffer();
  await ldb.blobs.put({ id, data, type: blob.type || 'application/octet-stream', uploaded });
}

export function rowToBlob(r: BlobRow | undefined): Blob | undefined {
  if (!r) return undefined;
  if (r.data) return new Blob([r.data], { type: r.type || 'application/octet-stream' });
  return r.blob;
}
export interface MetaRow {
  key: string;
  value: any;
}
export interface OutboxRow extends Mutation {
  seq?: number;
}

class LocalDb extends Dexie {
  records!: Table<AnyRecord, string>;
  outbox!: Table<OutboxRow, number>;
  meta!: Table<MetaRow, string>;
  blobs!: Table<BlobRow, string>;
  constructor(name: string) {
    super(name);
    this.version(1).stores({
      records: 'id, type, projectId, [type+projectId]',
      outbox: '++seq, id',
      meta: 'key',
      blobs: 'id',
    });
  }
}

// Jede Benutzer-Anmeldung bekommt eine eigene lokale Datenbank
export let ldb: LocalDb = new LocalDb('pw-anon');
export function openUserDb(userId: string) {
  ldb = new LocalDb('pw-' + userId);
  return ldb;
}

let afterWrite: () => void = () => {};
export function onLocalWrite(fn: () => void) {
  afterWrite = fn;
}

/** Änderung lokal speichern und zur Synchronisation vormerken */
export async function save<T extends AnyRecord>(type: RecordType, id: string | null, set: Partial<T>, projectId?: string | null): Promise<string> {
  const rid = id || uuid();
  nextExt = null;
  await ldb.transaction('rw', ldb.records, ldb.outbox, () => saveInTx(type, rid, set, projectId));
  afterWrite();
  return rid;
}

/** viele Änderungen in einem Schritt (z.B. Import) */
export async function saveMany(list: { type: RecordType; id: string | null; set: Record<string, unknown>; projectId?: string | null }[]): Promise<string[]> {
  const ids = list.map((x) => x.id || uuid());
  nextExt = null;
  await ldb.transaction('rw', ldb.records, ldb.outbox, async () => {
    for (const [i, x] of list.entries()) await saveInTx(x.type, ids[i], x.set as any, x.projectId);
  });
  afterWrite();
  return ids;
}

// ---- fortlaufende Firmen-ID (F0001, F0002, …) ----
const EXT_RE = /^F(\d+)$/i;
let nextExt: number | null = null;
/** nächste freie Nummer (auch gelöschte Firmen behalten ihre Nummer) */
async function takeExtId(): Promise<string> {
  if (nextExt === null) {
    let max = 0;
    await ldb.records
      .where('type')
      .equals('company')
      .each((r: any) => {
        const m = EXT_RE.exec(String(r.extId || '').trim());
        if (m) max = Math.max(max, +m[1]);
      });
    nextExt = max + 1;
  }
  return 'F' + String(nextExt++).padStart(4, '0');
}

/** allen Firmen ohne ID eine fortlaufende ID geben (alphabetisch) – liefert die Anzahl */
export async function assignMissingExtIds(): Promise<number> {
  const all = (await ldb.records.where('type').equals('company').toArray()) as any[];
  const missing = all.filter((c) => !c.deleted && !String(c.extId || '').trim()).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'de'));
  if (!missing.length) return 0;
  await ldb.transaction('rw', ldb.records, ldb.outbox, async () => {
    nextExt = null;
    for (const c of missing) await saveInTx('company', c.id, { extId: await takeExtId() } as any);
  });
  afterWrite();
  return missing.length;
}

async function saveInTx<T extends AnyRecord>(type: RecordType, rid: string, set: Partial<T>, projectId?: string | null) {
  {
    const existing = await ldb.records.get(rid);
    // neue Firma ohne ID → nächste fortlaufende ID
    if (type === 'company' && !existing && !String((set as any).extId || '').trim()) set = { ...set, extId: await takeExtId() };
    else if (type === 'company' && (set as any).extId) nextExt = null;
    const now = new Date().toISOString();
    const pid = projectId ?? existing?.projectId ?? (type === 'project' ? rid : null);
    const full = { ...(existing || { createdAt: now }), ...set, id: rid, type, projectId: pid, updatedAt: now } as AnyRecord;
    await ldb.records.put(full);
    const setWithCreate = existing ? { ...set } : { ...set, createdAt: now, projectId: pid };
    // Listenfelder zusätzlich als Einzeloperationen senden → am Server zusammengeführt statt überschrieben
    let ops: Mutation['ops'];
    if (existing) {
      for (const [f, key] of Object.entries(LIST_FIELDS)) {
        if (!(f in set) || !Array.isArray((set as any)[f])) continue;
        const d = listDiff((existing as any)[f], (set as any)[f], key);
        (ops ||= {})[f] = d;
      }
    }
    await ldb.outbox.add({ mid: uuid(), id: rid, type, projectId: pid, baseRev: existing?.rev || 0, set: setWithCreate as any, ops, ts: now });
  }
}

export async function remove(type: RecordType, id: string) {
  return save(type, id, { deleted: true } as any);
}

export async function getRec<T extends AnyRecord>(id: string): Promise<T | undefined> {
  const r = await ldb.records.get(id);
  return r ? (normalize(r) as T) : undefined;
}

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const r = await ldb.meta.get(key);
  return r ? (r.value as T) : fallback;
}
export async function setMeta(key: string, value: any) {
  await ldb.meta.put({ key, value });
}
