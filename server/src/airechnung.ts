// KI-Rechnungsprüfung (Kostenverfolgung → 05 Rechnungen → 02 Rechnungsprüfung)
//
// 1. „Lesen“: Die Rechnung (PDF oder Foto/Scan) wird an den eingestellten KI-Anbieter geschickt.
//    Die KI liefert Rechnungskopf, Positionen und formale Befunde (§ 11 UStG, Reverse Charge) als JSON.
//    Anbieter ohne Dateiverständnis (Mistral, eigener Server) bekommen den im Browser erkannten Text.
// 2. „Hinweise“: Nach der rechnerischen Prüfung im Browser bewertet die KI die Abweichungen
//    (Kurztexte, Doppelverrechnung, Zuordnung zu Nachträgen) und formuliert den Prüfvermerk vor.
//
// Die rechnerische Prüfung selbst bleibt im Browser (nachvollziehbar). Die KI rechnet nicht nach,
// sie liest nur und gibt Hinweise.
//
// Lange Anfragen laufen als Auftrag im Hintergrund: Der Browser startet den Auftrag und fragt alle
// paar Sekunden nach dem Ergebnis (kein Abbruch durch Zeitlimits eines vorgeschalteten Reverse-Proxys).
import Anthropic from '@anthropic-ai/sdk';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { authenticate } from './auth';
import { cfg, hasKey, http, gemini, openaiBase, type AiConfig } from './ai';

const MAX_FILE = 25 * 1024 * 1024; // Anthropic: max. 32 MB je Anfrage
const TIMEOUT = 10 * 60_000;
const JOB_TTL = 30 * 60_000;

/* ---------------- JSON-Schemata ---------------- */
const str = { type: 'string' } as const;
const strN = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const numN = { anyOf: [{ type: 'number' }, { type: 'null' }] };
const intN = { anyOf: [{ type: 'integer' }, { type: 'null' }] };
const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const LESEN_SCHEMA = obj({
  kopf: obj({
    rechnungsnummer: strN,
    rechnungsdatum: { ...strN, description: 'TT.MM.JJJJ' },
    art: { type: 'string', enum: ['Teilrechnung', 'Teilschlussrechnung', 'Schlussrechnung', 'Akontorechnung', 'Regierechnung', 'Sonstige'] },
    teilrechnungNr: intN,
    leistungszeitraum: strN,
    auftragnehmer: strN,
    uidAuftragnehmer: strN,
    empfaenger: strN,
    uidEmpfaenger: strN,
    summeNetto: numN,
    nachlassProzent: numN,
    nachlassBetrag: numN,
    vorrechnungen: { type: 'array', items: obj({ nr: str, betrag: { type: 'number' } }) },
    ustProzent: numN,
    ustBetrag: numN,
    reverseCharge: { type: 'boolean' },
    endsumme: numN,
  }),
  positionen: {
    type: 'array',
    items: obj({ oz: str, lv: strN, kurztext: str, einheit: str, menge: numN, ep: numN, gp: numN, seite: intN, nachtrag: strN }),
  },
  formal: { type: 'array', items: obj({ stufe: { type: 'string', enum: ['fehler', 'hinweis', 'ok'] }, text: str }) },
  unsicher: { type: 'array', items: str },
});

export const HINWEISE_SCHEMA = obj({
  hinweise: { type: 'array', items: obj({ stufe: { type: 'string', enum: ['fehler', 'warnung', 'hinweis'] }, oz: strN, text: str }) },
  pruefvermerk: str,
});

/* ---------------- Anweisungen ---------------- */
const BASE = `Du unterstützt die Örtliche Bauaufsicht (ÖBA) eines österreichischen Baumeisters bei der Rechnungsprüfung nach ÖNORM B 2110 / B 1801-1.
Schreibe in österreichischem Deutsch und in der üblichen Fachsprache am Bau (AG, AN, LV, OZ, Nachtrag/Zusatzauftrag, Regie, Aufmaß, Deckungs- und Haftrücklass).
Erfinde keine Zahlen, Positionen, Namen oder Daten. Was nicht lesbar oder nicht vorhanden ist, gibst du als null an.
Antworte ausschließlich mit einem JSON-Objekt nach dem vorgegebenen Schema, ohne Erklärung und ohne Markdown.`;

const LESEN = `Lies die beigefügte Bau-Rechnung vollständig (alle Seiten) und gib sie strukturiert zurück.

kopf:
- rechnungsnummer: Rechnungsnummer des Auftragnehmers, genau wie gedruckt.
- art / teilrechnungNr: z. B. „3. Teilrechnung“ → art Teilrechnung, teilrechnungNr 3.
- summeNetto: Leistungssumme netto VOR Nachlass, bei kumulierten Rechnungen die kumulierte Summe aller Positionen.
- vorrechnungen: bereits abgezogene Vorrechnungen (Nr. und Betrag, positiv).
- endsumme: zu zahlender Betrag (brutto bzw. bei Reverse Charge netto).
- reverseCharge: true, wenn die Steuerschuld auf den Leistungsempfänger übergeht (§ 19 Abs. 1a UStG, Bauleistungen).

positionen: jede abgerechnete LV-Position einzeln, in der Reihenfolge der Rechnung.
- oz: Ordnungszahl wie gedruckt (z. B. 01.12.01B). Positionen ohne OZ in Nachtrags-/Zusatzangebotsblöcken: oz leer lassen und nachtrag angeben.
- lv: Nummer des Leistungsverzeichnisses bzw. der Leistungsgruppe, wenn die Rechnung nach mehreren LV gegliedert ist, sonst null.
- menge: die in dieser Rechnung abgerechnete (bei kumulierten Rechnungen die kumulierte) Menge; ep: Einheitspreis; gp: Gesamtpreis, jeweils wie gedruckt.
- nachtrag: Nummer des Nachtrags/Zusatzauftrags (z. B. ZA03), wenn die Position dazu gehört, sonst null.
- seite: Seitennummer der Datei (1 = erste Seite).
Zahlen als Zahl (Punkt als Dezimaltrennzeichen, ohne Tausendertrennzeichen). Summen-, Übertrags- und Zwischensummenzeilen sind keine Positionen.
Hat die Datei keine Positionen (z. B. Deckblatt, Akontorechnung, reine Beilage), ist positionen leer.

formal: Prüfe die formalen Rechnungsmerkmale nach § 11 UStG (Österreich) für eine Rechnung über 10.000 € brutto:
Name und Anschrift von AN und AG, UID des AN, UID des AG (Pflicht bei Reverse Charge und über 10.000 €), Ausstellungsdatum, fortlaufende Rechnungsnummer,
Menge/Art der Leistung, Leistungszeitraum, Entgelt, Steuersatz und Steuerbetrag bzw. Hinweis auf den Übergang der Steuerschuld.
Je Mangel ein Eintrag mit stufe „fehler“ (Pflichtangabe fehlt) oder „hinweis“ (unklar/auffällig). Sind alle Angaben vorhanden, ein Eintrag mit stufe „ok“.
Auffälligkeiten wie Rechenfehler im Summenteil, fehlende Abzüge (Nachlass, Skonto, Rücklässe) oder unplausible Steuersätze ebenfalls als „hinweis“.

unsicher: kurze Liste der Stellen, die schlecht lesbar waren oder geschätzt werden mussten (leer, wenn alles eindeutig war).`;

const HINWEISE = `Die beiliegenden Daten stammen aus der automatischen rechnerischen Prüfung einer Bau-Rechnung gegen den Auftrag (Auftrags-LV, Nachträge).
Die Rechenprüfung ist bereits erfolgt und gilt; rechne nicht neu und übernimm Beträge nur aus den Daten.

Gib hinweise zu folgenden Punkten, jeweils mit oz der betroffenen Position (oder null, wenn die Rechnung als Ganzes betroffen ist):
1. Abweichende Kurztexte: Ist es inhaltlich dieselbe Leistung wie im Auftrag oder eine andere Leistung?
2. Mögliche Doppelverrechnung: dieselbe Leistung als LV-Position und zusätzlich als Regie oder in einer anderen Position bzw. einem Nachtrag.
3. Positionen ohne Auftrag: Zu welchem der angeführten Nachträge könnte die Position gehören? Fehlt eine Beauftragung?
4. Weitere fachliche Auffälligkeiten (Mengen deutlich über Auftrag, Pauschalen in Teilen, Eventualpositionen ohne Anordnung).
Nur echte Befunde, keine Wiederholung bereits eindeutiger Prüfmeldungen ohne zusätzlichen Erkenntniswert. Höchstens 25 Hinweise, wichtigste zuerst.

pruefvermerk: sachlicher Prüfvermerk der ÖBA für das Rechnungsdeckblatt in 3 bis 6 Sätzen: Ergebnis (gestellt / geprüft netto, Kürzungen mit den wichtigsten Gründen),
offene Punkte, die vor Freigabe zu klären sind. Nur Zahlen aus den Daten verwenden.`;

/* ---------------- KI-Aufruf mit JSON-Antwort ---------------- */
interface Datei { mime: string; data: string; name: string }

function parseJson(txt: string): any {
  const t = String(txt || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('Die KI hat keine auswertbare Antwort geliefert.');
  return JSON.parse(t.slice(a, b + 1));
}

/** Anbieter, die PDF/Bilder selbst lesen können */
const liestDateien = (c: AiConfig) => ['anthropic', 'gemini', 'openai'].includes(c.provider);

async function completeJson(c: AiConfig, task: string, schema: object, text: string, datei?: Datei): Promise<any> {
  const key = c.keys[c.provider] || '';
  const model = c.models[c.provider] || '';
  if (!model) throw new Error('Bitte in den KI-Einstellungen ein Modell wählen.');
  // Lesen von Zahlen braucht etwas Sorgfalt: mindestens „medium“
  const effort = c.effort === 'low' ? 'medium' : c.effort;

  if (c.provider === 'anthropic') {
    const client = new Anthropic({ apiKey: key, timeout: TIMEOUT, maxRetries: 2 });
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    if (datei) {
      if (datei.mime === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: datei.data }, title: datei.name });
      else content.push({ type: 'image', source: { type: 'base64', media_type: datei.mime as 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif', data: datei.data } });
    }
    content.push({ type: 'text', text: `${task}\n\n${text}`.trim() });
    try {
      const fallbackOk = /^claude-(fable|opus-5|sonnet-5-5)/.test(model);
      const msg = await client.beta.messages
        .stream({
          model,
          max_tokens: 64000,
          ...(fallbackOk ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
          output_config: { effort, format: { type: 'json_schema', schema: schema as { [k: string]: unknown } } },
          system: BASE,
          messages: [{ role: 'user', content }],
        })
        .finalMessage();
      if (msg.stop_reason === 'refusal') throw new Error('Die KI hat diese Anfrage abgelehnt.');
      if (msg.stop_reason === 'max_tokens') throw new Error('Die Rechnung ist für einen Durchgang zu lang (Antwort abgeschnitten).');
      return parseJson(msg.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join(''));
    } catch (e: any) {
      if (e instanceof Anthropic.AuthenticationError) throw new Error('API-Schlüssel ungültig (Einstellungen → KI prüfen).');
      if (e instanceof Anthropic.PermissionDeniedError) throw new Error('Der API-Schlüssel hat keine Berechtigung für dieses Modell.');
      if (e instanceof Anthropic.RateLimitError) throw new Error('Zu viele Anfragen – bitte kurz warten.');
      if (e instanceof Anthropic.APIConnectionError) throw new Error('KI-Dienst nicht erreichbar – hat die NAS Internetzugang?');
      if (e instanceof Anthropic.APIError) throw new Error(`KI-Fehler ${e.status ?? ''}: ${e.message}`);
      throw e;
    }
  }

  const anweisung = `${task}\n\nJSON-Schema der Antwort:\n${JSON.stringify(schema)}\n\n${text}`.trim();
  if (c.provider === 'gemini') {
    const parts: any[] = [];
    if (datei) parts.push({ inline_data: { mime_type: datei.mime, data: datei.data } });
    parts.push({ text: anweisung });
    const j = await gemini(`models/${encodeURIComponent(model)}:generateContent`, key, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeoutMs: TIMEOUT,
      body: JSON.stringify({ systemInstruction: { parts: [{ text: BASE }] }, contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json' } }),
    });
    const cand = j.candidates?.[0];
    if (!cand || cand.finishReason === 'SAFETY') throw new Error('Die KI hat diese Anfrage abgelehnt.');
    return parseJson((cand.content?.parts || []).map((p: any) => p.text || '').join(''));
  }

  // OpenAI, Mistral, eigener Server (Chat Completions)
  const parts: any[] = [];
  if (datei && c.provider === 'openai') {
    if (datei.mime === 'application/pdf') parts.push({ type: 'file', file: { filename: datei.name, file_data: `data:application/pdf;base64,${datei.data}` } });
    else parts.push({ type: 'image_url', image_url: { url: `data:${datei.mime};base64,${datei.data}` } });
  }
  parts.push({ type: 'text', text: anweisung });
  const j = await http(`${openaiBase(c)}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    timeoutMs: TIMEOUT,
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: BASE },
        { role: 'user', content: parts.length === 1 ? anweisung : parts },
      ],
    }),
  });
  const msg = j.choices?.[0]?.message;
  if (msg?.refusal) throw new Error('Die KI hat diese Anfrage abgelehnt.');
  return parseJson(typeof msg?.content === 'string' ? msg.content : (msg?.content || []).map((p: any) => p.text || '').join(''));
}

/* ---------------- Aufträge im Hintergrund ---------------- */
interface Job { id: string; user: string; status: 'laeuft' | 'fertig' | 'fehler'; result?: unknown; error?: string; at: number; provider: string; model: string }
const jobs = new Map<string, Job>();
function startJob(user: string, c: AiConfig, run: () => Promise<unknown>): Job {
  const now = Date.now();
  for (const [k, j] of jobs) if (now - j.at > JOB_TTL) jobs.delete(k);
  const job: Job = { id: crypto.randomUUID(), user, status: 'laeuft', at: now, provider: c.provider, model: c.models[c.provider] || '' };
  jobs.set(job.id, job);
  run().then(
    (r) => Object.assign(job, { status: 'fertig', result: r, at: Date.now() }),
    (e) => Object.assign(job, { status: 'fehler', error: e?.message || String(e), at: Date.now() }),
  );
  return job;
}

export function aiRechnungRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', authenticate);

    r.post('/api/ai/rechnung/lesen', { bodyLimit: 40 * 1024 * 1024 }, async (req, reply) => {
      const c = cfg();
      if (!c.enabled || !hasKey(c)) return reply.code(400).send({ error: 'Die KI-Funktionen sind nicht aktiviert (Einstellungen → KI).' });
      const b = (req.body || {}) as { name?: string; mime?: string; data?: string; text?: string };
      const name = String(b.name || 'Rechnung').slice(0, 200);
      const mime = String(b.mime || '');
      const text = String(b.text || '').slice(0, 400_000);
      let datei: Datei | undefined;
      if (b.data && liestDateien(c)) {
        if (!/^(application\/pdf|image\/(jpeg|png|webp|gif))$/.test(mime)) return reply.code(400).send({ error: 'Dateityp für die KI nicht unterstützt' });
        if ((b.data.length * 3) / 4 > MAX_FILE) return reply.code(400).send({ error: 'Datei zu groß für die KI (max. 25 MB)' });
        datei = { mime, data: b.data, name };
      }
      if (!datei && !text.trim()) return reply.code(400).send({ error: 'Der gewählte KI-Anbieter kann keine Dateien lesen und es wurde kein Text erkannt.' });
      const zusatz = datei ? `Dateiname: ${name}` : `Dateiname: ${name}\nDer Text wurde im Browser aus der Datei gelesen (Seiten mit „--- Seite n ---“ getrennt):\n<text>\n${text}\n</text>`;
      const job = startJob(req.user!.id, c, () => completeJson(c, LESEN, LESEN_SCHEMA, zusatz, datei));
      return { job: job.id };
    });

    r.post('/api/ai/rechnung/hinweise', async (req, reply) => {
      const c = cfg();
      if (!c.enabled || !hasKey(c)) return reply.code(400).send({ error: 'Die KI-Funktionen sind nicht aktiviert (Einstellungen → KI).' });
      const daten = JSON.stringify((req.body as any)?.daten ?? null);
      if (!daten || daten === 'null') return reply.code(400).send({ error: 'Keine Prüfdaten' });
      if (daten.length > 400_000) return reply.code(400).send({ error: 'Prüfdaten zu umfangreich' });
      const job = startJob(req.user!.id, c, () => completeJson(c, HINWEISE, HINWEISE_SCHEMA, `<pruefdaten>\n${daten}\n</pruefdaten>`));
      return { job: job.id };
    });

    r.get('/api/ai/rechnung/job/:id', async (req, reply) => {
      const job = jobs.get((req.params as any).id);
      if (!job || job.user !== req.user!.id) return reply.code(404).send({ error: 'KI-Auftrag nicht gefunden (Server neu gestartet?)' });
      if (job.status === 'fertig') jobs.delete(job.id);
      return { status: job.status, result: job.result, error: job.error, provider: job.provider, model: job.model };
    });
  });
}
