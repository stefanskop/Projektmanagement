// Datenmodell Protokollwesen
// Jeder synchronisierte Datensatz ist ein "Record" mit id, type und (optional) projectId.
// Neue Felder dürfen jederzeit ergänzt werden; fehlende Felder in alten Datensätzen
// werden beim Lesen mit Standardwerten aufgefüllt (siehe defaults.ts). Dadurch bleiben
// alte Projekte bei Programmerweiterungen voll lesbar.

export const SCHEMA_VERSION = 1;

export type RecordType =
  | 'settings'
  | 'company'
  | 'contact'
  | 'project'
  | 'protocol'
  | 'item'
  | 'entry'
  | 'file'
  | 'plan'
  | 'schedule'
  | 'task';

export interface BaseRecord {
  id: string;
  type: RecordType;
  projectId?: string | null;
  createdAt?: string;
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  deleted?: boolean;
  /** Serverrevision (nur lesend) */
  rev?: number;
}

/** ProseMirror/TipTap-JSON für formatierte Texte */
export type RichText = { type: 'doc'; content?: any[] } | null;

/** kurz = Checkliste / To-do zum Abhaken (frei bearbeitbar wie Standard) */
export type ProtocolMode = 'fortlaufend' | 'standard' | 'kurz';

export interface ProtocolTypeDef {
  key: string; // z.B. "BBP"
  name: string; // z.B. "Baubesprechungsprotokoll"
  prefix: string; // Nummernpräfix, z.B. "BBP"
  mode: ProtocolMode;
  active: boolean;
  /** neue Punkte dieser Protokollart sind Mängel */
  defects?: boolean;
}

export interface PdfLayout {
  showCompanyHeader: boolean;
  showProjectNumber: boolean;
  showProtocolNumber: boolean;
  showProjectAddress: boolean;
  /** Wetter im Protokollkopf (wenn im Protokoll erfasst) */
  showWeather: boolean;
  showAttendees: boolean;
  allProjectContacts: boolean;
  entriesOnSecondPage: boolean;
  keepEntryTogether: boolean;
  newPagePerEntry: boolean;
  imageSize: 'none' | 'small' | 'medium' | 'large';
  accentColor: string;
  fields: {
    company: boolean;
    responsible: boolean;
    observer: boolean;
    itemType: boolean;
    trade: boolean;
    category: boolean;
    location: boolean;
    priority: boolean;
    due: boolean;
    planMarkers: boolean;
    costChange: boolean;
    gps: boolean;
  };
}

export interface Settings extends BaseRecord {
  type: 'settings';
  companyName: string;
  companyAddress: string;
  companyEmail: string;
  companyPhone: string;
  logoFileId?: string | null; // null = Standardlogo
  /** Kopf-/Fußbanner für PDF-Dokumente (Bilddateien, empfohlen 2003 × 400 px) */
  headerBannerFileId?: string | null;
  footerBannerFileId?: string | null;
  /** Kopfbanner ersetzt die Standard-Kopfzeile (Firmenzeile + Logo) */
  bannerReplacesHeader?: boolean;
  signature: string; // "Gez. Bmstr. Dipl.-Ing. Stefan Skop"
  entryLabel: string; // Bezeichnung der datierten Einträge im PDF, z.B. "Anm." oder "Eintrag"
  endText: string;
  protocolTypes: ProtocolTypeDef[];
  categories: string[]; // Zusatzfeld (00.Information …)
  itemTypes: string[]; // Typ
  defectTypes: string[]; // Mangelarten
  trades: string[]; // Gewerke
  pdf: PdfLayout;
  mailSubjectTemplate: string;
  mailBodyTemplate: string;
  /** Einladung zur nächsten Besprechung */
  inviteSubjectTemplate: string;
  inviteBodyTemplate: string;
  /** Standort zu Fotos speichern (EXIF bzw. Gerät) */
  photoGps: boolean;
}

/** Fachleistung/Gewerk einer Firma (ÖNORM B 1801-1 Kostenbereich + interne Büronummer) */
export interface CompanyTrade {
  kb?: string; // z.B. "KB 4 Bauwerk-Ausbau"
  nr?: string; // interne Büronummer, z.B. "48"
  name: string; // z.B. "Malerarbeiten"
  befugnis?: string; // Prüfstand der Befugnis
  gisaStatus?: string;
}

export interface CompanyGisa {
  zahl?: string;
  status?: string;
  wortlaut?: string;
  inhaber?: string;
  fn?: string;
  standort?: string;
  datum?: string;
  quelle?: string;
  link?: string;
}

export interface Company extends BaseRecord {
  type: 'company';
  name: string;
  /** Firmen-ID der Firmenkartei, z.B. "F0077" */
  extId?: string;
  address?: string;
  street?: string;
  zip?: string;
  city?: string;
  web?: string;
  /** Firmenbuchnummer */
  fn?: string;
  trades?: CompanyTrade[];
  group?: string; // Konzern/Gruppe
  legalStatus?: string; // Firmenbuch-Stand (Rechtsträger)
  insolvency?: string; // Insolvenzbefund
  insolvencyInfo?: { gericht?: string; az?: string; einordnung?: string; quelle?: string; edikt?: string; datum?: string } | null;
  /** KSV1870-Fälle (Insolvenznummern), die bereits geprüft wurden – übernommen oder „andere Firma“ */
  ksvChecked?: string[];
  gisa?: CompanyGisa[];
  connections?: { name: string; art?: string; link?: string }[];
  eviUrl?: string;
  wkoUrl?: string;
  webCheck?: string;
  webCheckDate?: string | null;
  emailSuggestion?: string;
  origin?: string; // Herkunft
  sources?: string; // Erstquelle
  contactText?: string; // Kontaktangabe laut Liste (Freitext)
  /** Bewertung nach Schulnoten 1 (sehr gut) – 5 (nicht genügend) */
  rating?: number | null;
  ratingNote?: string;
  ratedAt?: string | null;
  ratedBy?: string | null;
  /** letzter Datenabgleich */
  checkedAt?: string | null;
  uidValid?: boolean | null;
  uidCheckedAt?: string | null;
  uid?: string; // UID-Nr. (auch für die Kostenverfolgung)
  trade?: string; // Gewerk der Firma (Vorgabe)
  phone?: string;
  email?: string;
  note?: string;
}

export interface Contact extends BaseRecord {
  type: 'contact';
  companyId?: string | null;
  title?: string;
  firstName: string;
  lastName: string;
  function?: string; // Standard-Gewerk/Funktion
  phone?: string;
  mobile?: string;
  email?: string;
}

export interface ProjectParticipant {
  contactId: string;
  role: string; // Gewerk/Funktion im Projekt, z.B. "Teil-GU BM+ZM+MB"
  defaultDistribution: boolean;
}

export interface Project extends BaseRecord {
  type: 'project';
  number: string; // z.B. "25031"
  name: string; // "S-PROM - Sparkasse Promenade"
  address: string;
  clientName: string; // Auftraggeber
  clientAddress: string;
  imageFileId?: string | null;
  archived: boolean;
  memberUserIds: string[];
  participants: ProjectParticipant[];
  /** projektspezifische Auswahl (null = Vorgabe aus Einstellungen) */
  categories?: string[] | null;
  itemTypes?: string[] | null;
  trades?: string[] | null;
  protocolTypeKeys?: string[] | null;
  locations?: string[];
  /** Ordner der Planverwaltung */
  planFolders?: string[];
}

export interface Attendee {
  contactId: string;
  distribution: boolean; // Vert.
  present: boolean; // Teil.
}

export type GroupBy = 'none' | 'category' | 'trade' | 'itemType';

export interface Protocol extends BaseRecord {
  type: 'protocol';
  projectId: string;
  typeKey: string;
  mode: ProtocolMode;
  seq: number; // laufende Nummer je Protokollart
  code: string; // "BBP01"
  title: string; // Bezeichnung
  date: string; // ISO yyyy-mm-dd
  timeFrom: string;
  timeTo: string;
  location: string;
  status: 'entwurf' | 'abgeschlossen';
  closedAt?: string | null;
  closedBy?: string | null;
  sentAt?: string | null;
  attendees: Attendee[];
  groupBy: GroupBy;
  startText?: string;
  endText?: string | null; // null = Standard aus Einstellungen
  nextMeeting?: {
    date: string;
    timeFrom: string;
    timeTo: string;
    location: string;
    note: string;
    inviteeIds: string[];
    /** zuletzt per Mail eingeladen (ISO-Zeitpunkt) */
    invitedAt?: string | null;
  } | null;
  /** Reihenfolge-/Auswahl der Punkte: Punkte, die in diesem Protokoll erscheinen */
  itemIds: string[];
  /** Beim Abschließen eingefrorener Stand der Punkt-Felder (Status, Fälligkeit …) */
  snapshot?: Record<string, Partial<Item>> | null;
  /** archivierte, versendete PDF-Dateien */
  sentFileIds?: string[];
  /** Original-PDF bei importierten Protokollen (z.B. aus Baumaster) */
  sourceFileId?: string | null;
  /** Wetter am Besprechungstag (automatisch abgerufen, änderbar) */
  weather?: ProtocolWeather | null;
  /** Vorbelegung für neue Punkte in diesem Protokoll */
  itemDefaults?: ItemDefaults | null;
  /** Empfänger, die das Protokoll per Post erhalten (Kontakt-IDs) – Anschrift wird im PDF angeführt */
  postalIds?: string[];
}

export interface ProtocolWeather {
  text: string; // z.B. "bewölkt, 4 bis 9 °C, 2 mm Niederschlag"
  code?: number | null; // WMO-Wettercode
  tmin?: number | null;
  tmax?: number | null;
  precip?: number | null;
  wind?: number | null;
  place?: string;
  fetchedAt?: string;
}

export interface ItemDefaults {
  companyId?: string | null;
  responsibleId?: string | null;
  itemType?: string | null;
  trade?: string | null;
  category?: string | null;
  location?: string | null;
  status?: ItemStatus | null;
  priority?: 'normal' | 'hoch' | null;
  /** Fälligkeit = Protokolldatum + n Tage */
  dueDays?: number | null;
}

/** 'behoben' = vom AN als behoben gemeldet, Prüfung durch ÖBA ausständig (v.a. bei Mängeln) */
export type ItemStatus = 'info' | 'offen' | 'behoben' | 'erledigt';

export interface Item extends BaseRecord {
  type: 'item';
  projectId: string;
  originProtocolId: string;
  code: string; // "BBP01.011" – bleibt bei Übernahme erhalten
  title: string;
  status: ItemStatus;
  priority: 'normal' | 'hoch';
  companyId?: string | null;
  responsibleId?: string | null; // Kontakt
  observerIds: string[]; // Kontakte oder Firmen-IDs
  itemType?: string;
  trade?: string;
  category?: string; // Zusatzfeld
  location?: string;
  dueFrom?: string | null;
  dueTo?: string | null;
  doneAt?: string | null;
  /** Verortung im Plan (relative Koordinaten 0..1) */
  planMarkers?: PlanMarker[];
  /** Mängelmanagement */
  defect?: boolean;
  defectType?: string; // z.B. Ausführungsmangel, Restarbeit, Gewährleistung
  cost?: number | null; // Abzug / Kosten (€)
  fixedReportedAt?: string | null; // vom AN als behoben gemeldet
  acceptedAt?: string | null; // von der ÖBA abgenommen
  /** Verweis auf einen Vorgang im Terminplan */
  taskId?: string | null;
  /** Unterpunkt von (Punkt-ID) */
  parentId?: string | null;
  /** Mehr- oder Minderkosten aus diesem Punkt */
  costChange?: CostChange | null;
}

export type CostChangeStatus = 'angekuendigt' | 'angebot' | 'geprueft' | 'beauftragt' | 'abgelehnt';
export const COST_STATUS_LABEL: Record<CostChangeStatus, string> = {
  angekuendigt: 'angekündigt',
  angebot: 'Angebot liegt vor',
  geprueft: 'geprüft',
  beauftragt: 'beauftragt',
  abgelehnt: 'abgelehnt',
};

export interface CostChange {
  kind: 'mehr' | 'minder';
  /** Betrag netto in € (immer positiv; Vorzeichen ergibt sich aus kind) */
  amount: number | null;
  status: CostChangeStatus;
  /** Nachtragsnummer / Angebotsnummer */
  ref?: string;
  note?: string;
}

export interface PlanMarker {
  planId: string;
  page: number;
  x: number;
  y: number;
}

export interface PlanVersion {
  index: string;
  fileId: string;
  mime: string;
  planDate?: string | null;
  uploadedAt: string;
}

export interface Plan extends BaseRecord {
  type: 'plan';
  projectId: string;
  folder: string;
  name: string;
  index: string;
  scale: string;
  planDate?: string | null;
  keywords: string;
  location: string;
  active: boolean;
  fileId: string;
  mime: string;
  /** ältere Indexstände */
  versions: PlanVersion[];
  /** zugehörige CAD-Dateien (DWG/DXF …) */
  cadFiles?: PlanAttachment[];
  /** Plannotizen */
  notes?: PlanNote[];
  /** Zeichnungen im Plan (je Indexstand über fileId) */
  shapes?: PlanShape[];
}

export interface PlanAttachment {
  fileId: string;
  name: string;
  uploadedAt: string;
  uploadedBy?: string;
}

export interface PlanNote {
  id: string;
  text: string;
  at: string;
  by?: string;
}

export type PlanShapeKind = 'free' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'cloud' | 'text';

/** Zeichnung im Plan; Koordinaten relativ zur Seite (0..1) */
export interface PlanShape {
  id: string;
  /** Datei des Indexstands, auf dem gezeichnet wurde */
  fileId: string;
  page: number;
  kind: PlanShapeKind;
  /** Punkte x1,y1,x2,y2 … */
  pts: number[];
  color: string;
  /** Strichstärke relativ zur Seitenbreite (‰) */
  width: number;
  text?: string;
  at?: string;
  by?: string;
}

export interface Entry extends BaseRecord {
  type: 'entry';
  projectId: string;
  itemId: string;
  protocolId: string; // in welchem Protokoll entstanden
  date: string; // Anm.-Datum
  text: RichText;
  addendum: boolean; // nachträgliche Ergänzung → kursiv
  fileIds: string[];
}

export interface FileMeta extends BaseRecord {
  type: 'file';
  name: string;
  mime: string;
  size: number;
  caption?: string;
  /** Skizzen-Overlay (Phase 2) */
  sketch?: any;
  uploaded?: boolean;
  /** Herkunft: 'galerie' = direkt in Fotos & Anhänge hochgeladen, 'suche' = versendetes Suchergebnis */
  origin?: 'galerie' | 'suche' | null;
  /** Aufnahme-/Ablagedatum (ISO), sonst createdAt */
  date?: string | null;
  /** Aufnahmeort (Foto) */
  gps?: FileGps | null;
}

export interface FileGps {
  lat: number;
  lng: number;
  /** Genauigkeit in m (nur bei Gerätestandort) */
  acc?: number | null;
  /** exif = aus dem Foto, geraet = Standort des Geräts beim Hochladen */
  source: 'exif' | 'geraet';
  /** Aufnahmezeitpunkt laut Foto (ISO) */
  takenAt?: string | null;
}

// ---- Terminplan ----
/** Arbeitskalender eines Terminplans */
export interface ScheduleCalendar {
  /** Arbeitstage 1 = Mo … 7 = So */
  workdays: number[];
  /** gesetzliche Feiertage Österreich */
  holidaysAT: boolean;
  /** jährliche Weihnachtspause */
  xmas: boolean;
  xmasFrom: string; // 'TT.MM'
  xmasTo: string; // 'TT.MM'
  /** weitere arbeitsfreie Zeiträume (Betriebsurlaub, aus MS Project übernommene Ausnahmen …) */
  free: { from: string; to: string; label: string }[];
  /** zusätzliche Arbeitstage (z.B. Samstag) */
  extraWork: string[];
}

export interface Schedule extends BaseRecord {
  type: 'schedule';
  projectId: string;
  name: string;
  /** Projektanfang (ISO) */
  start: string;
  statusDate?: string | null;
  calendar: ScheduleCalendar;
  baselineAt?: string | null;
  /** Herkunft beim Import aus MS Project */
  source?: { fileId?: string | null; name: string; importedAt: string } | null;
  note?: string;
  /** Darstellung (Schrift, Farben, Beschriftung) */
  display?: Partial<ScheduleDisplay> | null;
  /** Vorgaben für den PDF-Kopf */
  pdfHead?: { title?: string; description?: string; showAddress?: boolean; showPeriod?: boolean; compact?: boolean } | null;
}

export interface ScheduleDisplay {
  /** Grundschriftgröße am Bildschirm (px) */
  fontSize: number;
  /** Schriftfaktor im PDF (1 = Standard) */
  pdfFont: number;
  colors: { task: string; critical: string; summary: string; milestone: string };
  /** Beschriftung neben den Balken */
  label: 'firma' | 'name' | 'beides' | 'keine';
  /** Balken in der Farbe der Firma */
  byCompany: boolean;
  companyColors: Record<string, string>;
}

/** Darstellung eines einzelnen Vorgangs */
export interface TaskStyle {
  bar?: string | null;
  text?: string | null;
  row?: string | null;
  bold?: boolean;
  italic?: boolean;
  /** Textgröße relativ (1 = normal) */
  size?: number;
}

/** FS = Ende-Anfang (EA), SS = Anfang-Anfang (AA), FF = Ende-Ende (EE), SF = Anfang-Ende (AE) */
export type LinkType = 'FS' | 'SS' | 'FF' | 'SF';

export interface TaskLink {
  taskId: string;
  type: LinkType;
  /** Abstand (negativ = Überlappung) */
  lag: number;
  /** d = Arbeitstage, ed = fortlaufende Tage */
  lagUnit: 'd' | 'ed';
}

export interface TaskConstraint {
  type: 'ASAP' | 'ALAP' | 'SNET' | 'SNLT' | 'FNET' | 'FNLT' | 'MSO' | 'MFO';
  date?: string;
}

export interface Task extends BaseRecord {
  type: 'task';
  projectId: string;
  scheduleId: string;
  /** Reihenfolge */
  sort: number;
  /** Gliederungsebene (1 = oberste) */
  level: number;
  name: string;
  duration: number;
  durationUnit: 'd' | 'ed';
  milestone: boolean;
  /** auto = berechnet, manual = Anfang fest vorgegeben */
  mode: 'auto' | 'manual';
  manualStart?: string | null;
  constraint?: TaskConstraint | null;
  deadline?: string | null;
  preds: TaskLink[];
  percent: number;
  companyId?: string | null;
  notes?: string;
  inactive?: boolean;
  wbs?: string;
  baseline?: { start: string; finish: string; duration: number } | null;
  /** weitere Felder aus MS Project (Text1 …, Ressourcen) */
  fields?: Record<string, string>;
  msUid?: string;
  style?: TaskStyle | null;
  /** Gewerk (leer = Gewerk der Firma) */
  trade?: string | null;
}

export type AnyRecord = Settings | Company | Contact | Project | Protocol | Item | Entry | FileMeta | Plan | Schedule | Task;

export interface UserInfo {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'mitarbeiter';
  active: boolean;
}

// ---- Synchronisation ----
export interface Mutation {
  mid: string; // eindeutige Mutations-ID (Idempotenz)
  id: string;
  type: RecordType;
  projectId?: string | null;
  baseRev: number; // Revision, auf der die Änderung beruht (0 = neu)
  set: Record<string, unknown>;
  /** Listen-Änderungen als Einzeloperationen (werden am Server mit dem aktuellen Stand zusammengeführt) */
  ops?: Record<string, ListOps>;
  ts: string;
}

export interface ListOps {
  /** Schlüsselfeld der Listeneinträge ('' = Einträge sind selbst Zeichenketten) */
  key: string;
  add: unknown[];
  remove: string[];
}

export interface PushResult {
  applied: string[];
  rejected: { mid: string; reason: string }[];
  conflicts: { id: string; field: string; theirs: unknown; mine: unknown; by?: string }[];
}

export interface PullResult {
  records: AnyRecord[];
  rev: number; // höchste gelieferte Revision
  more: boolean;
  projectIds: string[]; // Projekte, auf die der Benutzer Zugriff hat
}
