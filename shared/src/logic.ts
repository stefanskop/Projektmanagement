import type { Protocol, Item, Entry, Project, Settings, GroupBy, Contact, Company } from './model';

export const pad = (n: number, len: number) => String(n).padStart(len, '0');

export function protocolCode(prefix: string, seq: number) {
  return `${prefix}${pad(seq, 2)}`;
}

export function itemCode(protocolCode: string, seq: number) {
  return `${protocolCode}.${pad(seq, 3)}`;
}

/** nächste freie Punktnummer innerhalb eines Protokolls (nur Punkte, die dort entstanden sind) */
export function nextItemSeq(protocol: Protocol, items: Item[]) {
  let max = 0;
  for (const i of items) {
    if (i.originProtocolId !== protocol.id || i.deleted || /\.\d+\.\d+$/.test(i.code)) continue;
    const m = /\.(\d+)$/.exec(i.code);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max + 1;
}

export function nextProtocolSeq(projectId: string, typeKey: string, protocols: Protocol[]) {
  let max = 0;
  for (const p of protocols) if (p.projectId === projectId && p.typeKey === typeKey && !p.deleted) max = Math.max(max, p.seq);
  return max + 1;
}

/** Vorheriges Protokoll derselben Art (für Übernahme offener Punkte) */
export function previousProtocol(protocol: Pick<Protocol, 'projectId' | 'typeKey' | 'seq'>, protocols: Protocol[]) {
  return protocols
    .filter((p) => !p.deleted && p.projectId === protocol.projectId && p.typeKey === protocol.typeKey && p.seq < protocol.seq)
    .sort((a, b) => b.seq - a.seq)[0];
}

/** Punkte, die aus dem Vorprotokoll übernommen werden: alles außer "erledigt". */
export function carryOverItemIds(prev: Protocol | undefined, items: Map<string, Item>, includeInfo = true) {
  if (!prev) return [];
  return prev.itemIds.filter((id) => {
    const it = items.get(id);
    if (!it || it.deleted) return false;
    if (it.status === 'erledigt') return false;
    if (it.status === 'info' && !includeInfo) return false;
    return true;
  });
}

/** Einträge sind gesperrt, wenn ihr Protokoll fortlaufend und abgeschlossen ist. */
export function isEntryLocked(entry: Entry, protocols: Map<string, Protocol>) {
  const p = protocols.get(entry.protocolId);
  return !!p && p.mode === 'fortlaufend' && p.status === 'abgeschlossen';
}

export function isProtocolLocked(p: Protocol) {
  return p.mode === 'fortlaufend' && p.status === 'abgeschlossen';
}

/** Einträge eines Punktes, die in einem bestimmten Protokoll sichtbar sind (Historie bis inkl. dieses Protokolls). */
export function entriesForItemInProtocol(item: Item, protocol: Protocol, entries: Entry[], protocols: Map<string, Protocol>) {
  return entries
    .filter((e) => {
      if (e.deleted || e.itemId !== item.id) return false;
      if (e.protocolId === protocol.id) return true;
      const ep = protocols.get(e.protocolId);
      if (!ep) return false;
      // Historie aus früheren Protokollen (gleiche Art: niedrigere Nummer; andere Art: früheres Datum)
      if (ep.typeKey === protocol.typeKey) return ep.seq < protocol.seq;
      return ep.date < protocol.date || (ep.date === protocol.date && ep.id < protocol.id);
    })
    .sort((a, b) => (a.date === b.date ? (a.createdAt || '').localeCompare(b.createdAt || '') : a.date.localeCompare(b.date)));
}

export function groupKey(item: Item, groupBy: GroupBy) {
  switch (groupBy) {
    case 'category':
      return item.category || '';
    case 'trade':
      return item.trade || '';
    case 'itemType':
      return item.itemType || '';
    default:
      return '';
  }
}

export const SNAPSHOT_FIELDS: (keyof Item)[] = ['title', 'status', 'priority', 'companyId', 'responsibleId', 'observerIds', 'itemType', 'trade', 'category', 'location', 'dueFrom', 'dueTo', 'doneAt', 'defectType', 'cost', 'fixedReportedAt', 'acceptedAt', 'parentId', 'costChange'];

export function makeSnapshot(protocol: Protocol, items: Map<string, Item>) {
  const snap: Record<string, Partial<Item>> = {};
  for (const id of protocol.itemIds) {
    const it = items.get(id);
    if (!it) continue;
    const s: any = {};
    for (const f of SNAPSHOT_FIELDS) s[f] = (it as any)[f] ?? null;
    snap[id] = s;
  }
  return snap;
}

/** Punkt so, wie er in diesem Protokoll erscheint (bei abgeschlossenen Protokollen eingefroren) */
export function itemInProtocol(item: Item, protocol: Protocol): Item {
  const s = protocol.snapshot?.[item.id];
  return s ? ({ ...item, ...s } as Item) : item;
}

/** Sortierte und gruppierte Punkte eines Protokolls (Unterpunkte folgen direkt ihrem Hauptpunkt) */
export function groupedItems(protocol: Protocol, items: Map<string, Item>) {
  const list = protocol.itemIds
    .map((id) => items.get(id))
    .filter((i): i is Item => !!i && !i.deleted)
    .map((i) => itemInProtocol(i, protocol));
  const ids = new Set(list.map((i) => i.id));
  const isSub = (i: Item) => !!i.parentId && i.parentId !== i.id && ids.has(i.parentId);
  const top = list.filter((i) => !isSub(i));
  const kids = new Map<string, Item[]>();
  for (const i of list) if (isSub(i)) kids.set(i.parentId!, [...(kids.get(i.parentId!) || []), i]);
  const byCode = (a: Item, b: Item) => a.code.localeCompare(b.code, 'de', { numeric: true });
  top.sort((a, b) => {
    const ga = groupKey(a, protocol.groupBy);
    const gb = groupKey(b, protocol.groupBy);
    if (ga !== gb) {
      if (!ga) return 1;
      if (!gb) return -1;
      return ga.localeCompare(gb, 'de', { numeric: true });
    }
    return byCode(a, b);
  });
  const groups: { key: string; items: Item[] }[] = [];
  for (const it of top) {
    const k = groupKey(it, protocol.groupBy);
    let g = groups[groups.length - 1];
    if (!g || g.key !== k) groups.push((g = { key: k, items: [] }));
    g.items.push(it, ...(kids.get(it.id) || []).sort(byCode));
  }
  return groups;
}

/** ist der Punkt in diesem Protokoll ein Unterpunkt (Hauptpunkt ist ebenfalls enthalten)? */
export function isSubItem(item: Item, protocol: Protocol) {
  return !!item.parentId && item.parentId !== item.id && protocol.itemIds.includes(item.parentId);
}

/** nächste Nummer für einen Unterpunkt, z.B. BBP01.007.2 */
export function nextSubCode(parent: Item, items: Item[]) {
  let max = 0;
  for (const i of items) {
    if (i.deleted || i.parentId !== parent.id || !i.code.startsWith(parent.code + '.')) continue;
    const m = /\.(\d+)$/.exec(i.code);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `${parent.code}.${max + 1}`;
}

export const MODE_LABEL: Record<string, string> = { fortlaufend: 'Fortlaufend', standard: 'Standard', kurz: 'Kurz' };

export function projectLists(project: Project, settings: Settings) {
  return {
    categories: project.categories ?? settings.categories,
    itemTypes: project.itemTypes ?? settings.itemTypes,
    trades: project.trades ?? settings.trades,
    protocolTypes: settings.protocolTypes.filter((t) => t.active && (!project.protocolTypeKeys || project.protocolTypeKeys.includes(t.key))),
  };
}

export function fmtDate(iso?: string | null) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}.${m}.${y}`;
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
}

export function contactName(c?: Contact | null) {
  if (!c) return '';
  return [c.firstName, c.lastName].filter(Boolean).join(' ');
}

export function fillTemplate(tpl: string, vars: Record<string, string>) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}

export function companyOf(contact: Contact | undefined, companies: Map<string, Company>) {
  return contact?.companyId ? companies.get(contact.companyId) : undefined;
}

export function uuid() {
  const c: any = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID() as string;
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Kalenderwoche nach ISO 8601 */
export function isoWeek(iso: string) {
  const d = new Date(iso.slice(0, 10) + 'T12:00:00Z');
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.floor((d.getTime() - jan1) / 86400000 / 7) + 1;
}

/** "tt.mm.jjjj" → ISO, sonst null */
export function parseDeDate(s: string): string | null {
  const m = /^\s*(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})\s*$/.exec(s);
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[1], 10);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(mo, 2)}-${pad(d, 2)}`;
}

export const isOpenStatus = (s: string) => s === 'offen' || s === 'behoben';

export const STATUS_LABEL: Record<string, string> = { info: 'Info', offen: 'Offen', behoben: 'Behoben gemeldet', erledigt: 'Erledigt' };

/** Listenfelder, deren Änderungen feldgenau zusammengeführt werden (Feld → Schlüssel des Eintrags) */
export const LIST_FIELDS: Record<string, string> = {
  participants: 'contactId',
  attendees: 'contactId',
  itemIds: '',
  memberUserIds: '',
  observerIds: '',
  fileIds: '',
  planFolders: '',
  sentFileIds: '',
  planMarkers: '',
  preds: 'taskId',
};

const listKey = (x: any, key: string) => (key ? String(x?.[key]) : typeof x === 'string' ? x : JSON.stringify(x));

/** Unterschied zwischen alter und neuer Liste als Einzeloperationen */
export function listDiff(before: unknown[] | undefined, after: unknown[] | undefined, key: string) {
  const b = new Map((before || []).map((x) => [listKey(x, key), JSON.stringify(x)]));
  const a = new Map((after || []).map((x) => [listKey(x, key), x]));
  const add: unknown[] = [];
  for (const [k, v] of a) if (b.get(k) !== JSON.stringify(v)) add.push(v);
  const remove = [...b.keys()].filter((k) => !a.has(k));
  return { key, add, remove };
}

/** Einzeloperationen auf den aktuellen Stand anwenden (Reihenfolge bleibt, Neues wird angehängt) */
export function applyListOps(current: unknown[] | undefined, ops: { key: string; add: unknown[]; remove: string[] }) {
  const rm = new Set(ops.remove);
  const out = (current || []).filter((x) => !rm.has(listKey(x, ops.key)));
  for (const v of ops.add) {
    const k = listKey(v, ops.key);
    const i = out.findIndex((x) => listKey(x, ops.key) === k);
    if (i >= 0) out[i] = v;
    else out.push(v);
  }
  return out;
}

/** Eurobetrag im österreichischen Format „€ 1.250,50“ (Tausenderpunkt statt schmalem Leerzeichen, das nicht jede PDF-Schrift kennt) */
export function fmtEur(n: number, digits = 2): string {
  return (n < 0 ? '-' : '') + '€ ' + Math.abs(n).toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
