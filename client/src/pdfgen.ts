import { ldb } from './db';
import { getBlob } from './sync';
import { blobToDataUrl } from './data';
import { planSnippet } from './planrender';
import { buildProtocolPdf, normalize, type Settings, type Project, type Protocol, type Item, type Entry, type Contact, type Company, type FileMeta, type AnyRecord, type Plan } from '../../shared/src/index';

let pdfMakePromise: Promise<any> | null = null;
export async function loadPdfMake() {
  if (!pdfMakePromise) {
    pdfMakePromise = (async () => {
      const pdfMake: any = (await import('pdfmake/build/pdfmake')).default;
      const fonts: any = (await import('pdfmake/build/vfs_fonts')).default;
      pdfMake.vfs = fonts?.pdfMake?.vfs ?? fonts?.vfs ?? fonts;
      return pdfMake;
    })();
  }
  return pdfMakePromise;
}

export async function imageDataUrl(id: string): Promise<string | undefined> {
  const b = await getBlob(id);
  if (!b || !b.type.startsWith('image/')) return undefined;
  // pdfmake unterstützt nur JPEG/PNG
  if (b.type === 'image/jpeg' || b.type === 'image/png') return blobToDataUrl(b);
  const bmp = await createImageBitmap(b).catch(() => null);
  if (!bmp) return undefined;
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  return c.toDataURL('image/jpeg', 0.85);
}

let logoCache: string | undefined;
export async function defaultLogo() {
  if (!logoCache) logoCache = await blobToDataUrl(await (await fetch('/logo.png')).blob());
  return logoCache;
}

export async function generateProtocolPdf(protocolId: string): Promise<{ blob: Blob; filename: string }> {
  const protocol = normalize((await ldb.records.get(protocolId)) as Protocol);
  const all = (await ldb.records.where('projectId').equals(protocol.projectId).toArray()).filter((r) => !r.deleted).map((r) => normalize(r as AnyRecord));
  const settings = normalize(((await ldb.records.get('settings')) || { id: 'settings', type: 'settings' }) as Settings);
  const project = all.find((r) => r.type === 'project') as Project;
  const contacts = (await ldb.records.where('type').equals('contact').toArray()).map((r) => normalize(r as Contact));
  const companies = (await ldb.records.where('type').equals('company').toArray()).map((r) => normalize(r as Company));
  const items = all.filter((r) => r.type === 'item') as Item[];
  const entries = all.filter((r) => r.type === 'entry') as Entry[];
  const files = all.filter((r) => r.type === 'file') as FileMeta[];
  const protocols = all.filter((r) => r.type === 'protocol') as Protocol[];

  const ctx = {
    settings,
    project,
    protocol,
    protocols: new Map(protocols.map((p) => [p.id, p])),
    items: new Map(items.map((i) => [i.id, i])),
    entries,
    contacts: new Map(contacts.map((c) => [c.id, c])),
    companies: new Map(companies.map((c) => [c.id, c])),
    files: new Map(files.map((f) => [f.id, f])),
    images: new Map<string, string>(),
    logo: settings.logoFileId ? await imageDataUrl(settings.logoFileId) : await defaultLogo(),
    typeName: settings.protocolTypes.find((t) => t.key === protocol.typeKey)?.name || protocol.typeKey,
  };
  // benötigte Bilder laden
  const need = new Set<string>();
  if (project.imageFileId) need.add(project.imageFileId);
  const itemIds = new Set(protocol.itemIds);
  for (const e of entries) if (itemIds.has(e.itemId)) e.fileIds.forEach((f) => need.add(f));
  for (const id of need) {
    const d = await imageDataUrl(id);
    if (d) ctx.images.set(id, d);
  }
  // Planausschnitte für verortete Punkte
  if (settings.pdf.fields.planMarkers) {
    const plans = new Map(all.filter((r) => r.type === 'plan').map((p) => [p.id, p as Plan]));
    const snips = new Map<string, { label: string; img: string }[]>();
    for (const id of protocol.itemIds) {
      const it = ctx.items.get(id);
      for (const m of it?.planMarkers || []) {
        const plan = plans.get(m.planId);
        if (!plan) continue;
        try {
          const img = await planSnippet(plan.fileId, plan.mime, m, it!.code);
          const label = `${plan.name}${plan.index ? ' (Index ' + plan.index + ')' : ''}`;
          snips.set(id, [...(snips.get(id) || []), { label, img }]);
        } catch (e) {
          console.warn('Planausschnitt nicht möglich', e);
        }
      }
    }
    (ctx as any).planSnips = snips;
  }
  const doc = buildProtocolPdf(ctx);
  const blob = await makePdfBlob(doc);
  const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').slice(0, 80);
  const filename = `${safe(project.name.split(' - ')[0] || project.name)}_${protocol.code}_${safe(protocol.title)}.pdf`;
  return { blob, filename };
}

// ---------------------------------------------------------------- Kopf-/Fußbanner (Einstellungen → Logo & Design)
type Banner = { img: string; ratio: number };
async function loadBanner(id?: string | null): Promise<Banner | undefined> {
  if (!id) return undefined;
  const img = await imageDataUrl(id);
  if (!img) return undefined;
  const el = new Image();
  el.src = img;
  await el.decode().catch(() => {});
  return { img, ratio: el.naturalWidth ? el.naturalHeight / el.naturalWidth : 0.2 };
}

/** Banner aus den Einstellungen in ein pdfmake-Dokument einbauen (oberhalb bzw. unterhalb des Inhalts) */
export async function applyBanners(doc: any) {
  const settings = normalize(((await ldb.records.get('settings')) || { id: 'settings', type: 'settings' }) as Settings);
  const [head, foot] = await Promise.all([loadBanner(settings.headerBannerFileId), loadBanner(settings.footerBannerFileId)]);
  if (!head && !foot) return doc;
  const size = doc.pageSize;
  const portraitW = size === 'A3' ? 841.89 : 595.28;
  const portraitH = size === 'A3' ? 1190.55 : 841.89;
  const W = typeof size === 'object' ? size.width : doc.pageOrientation === 'landscape' ? portraitH : portraitW;
  const m = [...(doc.pageMargins || [40, 60, 40, 40])];
  if (head) {
    const h = Math.min(W * head.ratio, 150);
    const orig = doc.header;
    const banner = { image: head.img, fit: [W, h], alignment: 'center' };
    doc.header = settings.bannerReplacesHeader !== false ? banner : (p: number, n: number, ps: any) => ({ stack: [banner, typeof orig === 'function' ? orig(p, n, ps) : orig || ''] });
    m[1] = settings.bannerReplacesHeader !== false ? h + 14 : m[1] + h;
  }
  if (foot) {
    const h = Math.min(W * foot.ratio, 120);
    const orig = doc.footer;
    doc.footer = (p: number, n: number, ps: any) => ({ stack: [typeof orig === 'function' ? orig(p, n, ps) : orig || '', { image: foot.img, fit: [W, h], alignment: 'center', margin: [0, 4, 0, 0] }] });
    m[3] = m[3] + h + 4;
  }
  doc.pageMargins = m;
  return doc;
}

/** PDF erzeugen (mit Bannern aus den Einstellungen) */
export async function makePdfBlob(doc: any): Promise<Blob> {
  const pdfMake = await loadPdfMake();
  await applyBanners(doc);
  return await new Promise((res) => pdfMake.createPdf(doc).getBlob((b: Blob) => res(b)));
}
