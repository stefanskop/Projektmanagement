// Überträgt ein gelesenes Baumaster-Protokoll in die Datenbank
import { ldb, save, saveMany } from './db';
import { addFile } from './data';
import {
  normalize,
  bmBlocksToRichText,
  richTextToPlain,
  makeSnapshot,
  findCompany,
  uuid,
  type RecordType,
  type BmProtocol,
  type AnyRecord,
  type Company,
  type Contact,
  type Project,
  type Protocol,
  type Item,
  type Entry,
  type Settings,
  type ProtocolTypeDef,
} from '../../shared/src/index';

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export interface ImportResult {
  protocolId?: string;
  skipped?: string;
  createdItems: number;
  updatedItems: number;
  newContacts: number;
  newCompanies: number;
  /** Namen der neu anzulegenden Firmen / Kontakte (für die Vorschau) */
  newCompanyNames: string[];
  newContactNames: string[];
}

type Write = { type: RecordType; id: string | null; set: Record<string, unknown>; projectId?: string | null };

/** Ist das gelesene PDF importierbar? (sonst Grund) */
export function bmBlocker(bm: BmProtocol): string | null {
  if (!bm.code) return 'Keine Protokollnummer erkannt – vermutlich kein Baumaster-Protokoll (oder ein Scan ohne Text).';
  if (!bm.items.length && !bm.participants.length) return 'Weder Punkte noch Beteiligte erkannt – vermutlich kein Baumaster-Protokoll.';
  return null;
}

export async function ensureProtocolType(bm: BmProtocol): Promise<ProtocolTypeDef> {
  const settings = normalize(((await ldb.records.get('settings')) || { id: 'settings', type: 'settings' }) as Settings);
  const found = settings.protocolTypes.find((t) => t.prefix.toUpperCase() === bm.prefix.toUpperCase());
  if (found) return found;
  const t: ProtocolTypeDef = { key: bm.prefix + '_' + Date.now().toString(36), name: bm.typeName || bm.prefix, prefix: bm.prefix, mode: 'fortlaufend', active: true };
  await save<Settings>('settings', 'settings', { protocolTypes: [...settings.protocolTypes, t] });
  return t;
}

/**
 * Baumaster-Protokoll übernehmen. Alle Änderungen werden gesammelt und in EINEM Schritt gespeichert –
 * bricht etwas ab, bleibt nichts Halbes zurück. Mit `dryRun` wird nur ermittelt, was passieren würde (Vorschau).
 * `projectId` darf beim dryRun leer sein (neues Projekt).
 */
export async function importProtocol(bm: BmProtocol, projectId: string, typeKey: string, original?: File, opts: { dryRun?: boolean } = {}): Promise<ImportResult> {
  const res: ImportResult = { createdItems: 0, updatedItems: 0, newContacts: 0, newCompanies: 0, newCompanyNames: [], newContactNames: [] };
  const all = (await ldb.records.toArray()).filter((r) => !r.deleted).map((r) => normalize(r as AnyRecord));
  const settings = normalize((all.find((r) => r.type === 'settings') || { id: 'settings', type: 'settings' }) as Settings);
  const type = settings.protocolTypes.find((t) => t.key === typeKey);
  if (!type && !opts.dryRun) throw new Error('Protokollart nicht gefunden');
  const mode = type?.mode || 'fortlaufend';
  const project = all.find((r) => r.id === projectId && r.type === 'project') as Project | undefined;
  if (!project && !opts.dryRun) throw new Error('Zielprojekt nicht gefunden');
  const companies = all.filter((r) => r.type === 'company') as Company[];
  const contacts = all.filter((r) => r.type === 'contact') as Contact[];
  const protocols = all.filter((r) => r.type === 'protocol' && r.projectId === projectId) as Protocol[];
  const items = all.filter((r) => r.type === 'item' && r.projectId === projectId) as Item[];
  const entries = all.filter((r) => r.type === 'entry' && r.projectId === projectId) as Entry[];

  if (protocols.some((p) => p.code === bm.code)) {
    res.skipped = `${bm.code} ist in diesem Projekt bereits vorhanden`;
    return res;
  }
  const batch: Write[] = [];
  const put = (type: RecordType, id: string, set: Record<string, unknown>, pid?: string | null) => batch.push({ type, id, set, projectId: pid });

  // ---- Firmen & Kontakte ----
  // Abgleich ohne Rechtsform: „XY GmbH“ = „XY Ges.m.b.H.“ (keine doppelten Firmen mehr)
  const companyId = (name: string): string | null => {
    if (!name || /^projektteam$/i.test(name.trim())) return null;
    let c = findCompany(name, companies);
    if (!c) {
      const id = uuid();
      c = { id, type: 'company', name: name.trim() } as Company;
      put('company', id, { name: name.trim() });
      companies.push(c);
      res.newCompanies++;
      res.newCompanyNames.push(name.trim());
    }
    return c.id;
  };
  const contactName = (c: Contact) => norm([c.firstName, c.lastName].filter(Boolean).join(' '));
  const contactId = (name: string, compId: string | null, extra: Partial<Contact> = {}): string | null => {
    if (!name) return null;
    const email = extra.email ? norm(extra.email) : '';
    let c =
      (email && contacts.find((x) => x.email && norm(x.email) === email && contactName(x) === norm(name))) ||
      contacts.find((x) => contactName(x) === norm(name) && (x.companyId || null) === compId) ||
      (!compId ? contacts.find((x) => contactName(x) === norm(name)) : undefined);
    if (!c) {
      const parts = name.trim().split(/\s+/);
      const lastName = parts.length > 1 ? parts.pop()! : parts[0];
      const firstName = parts.length ? parts.join(' ') : '';
      const id = uuid();
      const set = { firstName, lastName, companyId: compId, ...extra };
      for (const k of Object.keys(set) as (keyof typeof set)[]) if (set[k] === undefined) delete set[k];
      put('contact', id, set);
      c = { id, type: 'contact', ...set } as Contact;
      contacts.push(c);
      res.newContacts++;
      res.newContactNames.push(name.trim());
    } else {
      // fehlende Angaben ergänzen
      const patch: Partial<Contact> = {};
      if (extra.phone && !c.phone) patch.phone = extra.phone;
      if (extra.email && !c.email) patch.email = extra.email;
      if (extra.function && !c.function) patch.function = extra.function;
      if (Object.keys(patch).length) {
        put('contact', c.id, patch as Record<string, unknown>);
        Object.assign(c, patch);
      }
    }
    return c.id;
  };

  const participants = [...(project?.participants || [])];
  const attendees: Protocol['attendees'] = [];
  for (const p of bm.participants) {
    const cid = companyId(p.company);
    const id = contactId(p.name, cid, { phone: p.phone || undefined, email: p.email || undefined, function: p.role || undefined });
    if (!id) continue;
    if (!participants.some((x) => x.contactId === id)) participants.push({ contactId: id, role: p.role, defaultDistribution: true });
    if (!attendees.some((a) => a.contactId === id)) attendees.push({ contactId: id, distribution: true, present: false });
  }
  const projectPatch: Partial<Project> = { participants };
  if (!project?.clientName && bm.clientName) projectPatch.clientName = bm.clientName;
  if (!project?.clientAddress && bm.clientAddress) projectPatch.clientAddress = bm.clientAddress;
  if (!project?.address && bm.projectAddress) projectPatch.address = bm.projectAddress;
  put('project', projectId, projectPatch as Record<string, unknown>);

  // ---- Protokoll ----
  const protocolId = uuid();
  const protocolIdx = batch.length;
  put(
    'protocol',
    protocolId,
    {
      typeKey,
      mode,
      seq: bm.seq,
      code: bm.code,
      title: bm.title || type?.name || bm.typeName,
      date: bm.date,
      timeFrom: bm.timeFrom,
      timeTo: bm.timeTo,
      location: bm.location,
      status: 'entwurf',
      sentAt: bm.sentAt || null,
      attendees,
      groupBy: bm.items.some((i) => i.group) ? 'category' : 'none',
      itemIds: [],
      nextMeeting: bm.nextMeeting ? { ...bm.nextMeeting, location: bm.location, note: '', inviteeIds: [] } : null,
      endText: null,
      snapshot: null,
    },
    projectId,
  );
  res.protocolId = protocolId;

  // ---- Punkte ----
  const sameType = new Set(protocols.filter((p) => p.typeKey === typeKey).flatMap((p) => p.itemIds));
  const itemIds: string[] = [];
  const itemMap = new Map(items.map((i) => [i.id, i]));
  for (const bi of bm.items) {
    const f = bi.fields;
    const compId = companyId(f['Firma'] || '');
    const respId = f['Zuständig'] ? contactId(f['Zuständig'], compId) : null;
    const observerIds: string[] = [];
    for (const o of (f['Beobachter'] || '').split(/\s*,\s*/).filter(Boolean)) {
      const oc = companyId(o);
      if (oc) observerIds.push(oc);
    }
    const data: Partial<Item> = {
      title: bi.title,
      status: bi.status,
      priority: 'normal',
      companyId: compId,
      responsibleId: respId,
      observerIds,
      itemType: f['Typ'] || undefined,
      trade: f['Gewerk'] || undefined,
      category: f['Zusatzfeld'] || bi.group || undefined,
      location: f['Lage'] || undefined,
      dueFrom: bi.dueFrom || null,
      dueTo: bi.dueTo || null,
    };
    for (const k of Object.keys(data) as (keyof Item)[]) if (data[k] === undefined) delete data[k];
    // vorhandenen Punkt wiederverwenden (gleiche Nummer oder gleicher Titel derselben Protokollart)
    let existing = items.find((i) => i.code === bi.code) || items.find((i) => sameType.has(i.id) && norm(i.title) === norm(bi.title) && i.status !== 'erledigt');
    let itemId: string;
    if (existing) {
      itemId = existing.id;
      put('item', itemId, data as Record<string, unknown>);
      Object.assign(existing, data);
      res.updatedItems++;
    } else {
      itemId = uuid();
      const set: Record<string, unknown> = { ...data, code: bi.code, originProtocolId: protocolId };
      if (bi.created) set.createdAt = bi.created + 'T08:00:00.000Z';
      put('item', itemId, set, projectId);
      existing = { id: itemId, type: 'item', projectId, code: bi.code, originProtocolId: protocolId, ...data } as Item;
      items.push(existing);
      res.createdItems++;
    }
    itemMap.set(itemId, existing);
    if (!itemIds.includes(itemId)) itemIds.push(itemId);
    // Einträge (ohne Dubletten)
    const have = new Set(entries.filter((e) => e.itemId === itemId).map((e) => e.date + '|' + norm(richTextToPlain(e.text))));
    for (const be of bi.entries) {
      const text = bmBlocksToRichText(be.blocks);
      const key = be.date + '|' + norm(richTextToPlain(text));
      if (have.has(key)) continue;
      have.add(key);
      put('entry', uuid(), { itemId, protocolId, date: be.date || bm.date, text, addendum: be.italic, fileIds: [] }, projectId);
    }
  }

  const proto = batch[protocolIdx].set as Partial<Protocol>;
  proto.itemIds = itemIds;
  if (bm.closed) {
    Object.assign(proto, {
      status: 'abgeschlossen',
      closedAt: new Date().toISOString(),
      snapshot: mode === 'fortlaufend' ? makeSnapshot({ id: protocolId, itemIds } as Protocol, itemMap) : null,
    });
  }
  if (opts.dryRun) return res;

  if (original) proto.sourceFileId = await addFile(original, projectId, original.name);
  await saveMany(batch);
  return res;
}

/** "25031 - Esplanade 9" → Nummer + Name */
export function splitProjectTitle(t: string) {
  const m = /^(\d{3,})\s*-\s*(.+)$/.exec(t.trim());
  return m ? { number: m[1], name: m[2] } : { number: '', name: t.trim() };
}
