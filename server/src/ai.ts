// KI-Funktionen (Claude von Anthropic): Texte ausformulieren, korrigieren, kürzen, Kurztext vorschlagen.
// Der API-Schlüssel wird nur in der Datenbank auf der NAS gespeichert (Einstellungen → KI) und nie an Geräte zurückgegeben.
import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import { authenticate, requireAdmin } from './auth';
import { getServerSetting, setServerSetting } from './db';

interface AiConfig {
  enabled: boolean;
  apiKey?: string;
  model: string;
  effort: 'low' | 'medium' | 'high';
  activatedAt?: string;
  activatedBy?: string;
}
const DEFAULT: AiConfig = { enabled: false, model: 'claude-opus-5-5', effort: 'low' };
const cfg = (): AiConfig => ({ ...DEFAULT, ...getServerSetting<Partial<AiConfig>>('ai', {}) });

const BASE = `Du unterstützt einen österreichischen Baumeister bei der Örtlichen Bauaufsicht (ÖBA) und Projektsteuerung beim Schreiben von Baubesprechungsprotokollen.
Schreibe in österreichischem Deutsch und mit der üblichen Fachsprache am Bau (z.B. Jänner, Baumeister, Polier, ÖBA, AG/AN, Leistungsverzeichnis, Nachtrag, Mehrkosten).
Erfinde keine Fakten, Termine, Namen oder Zahlen; übernimm alle Angaben aus dem Text vollständig und unverändert.
Antworte ausschließlich mit dem fertigen Text – ohne Einleitung, ohne Erklärung, ohne Anführungszeichen, ohne Markdown-Überschriften.`;

const TASKS: Record<string, string> = {
  formulieren:
    'Formuliere die folgenden Stichworte bzw. das gesprochene Diktat zu einem sachlichen, gut lesbaren Protokolltext aus (vollständige Sätze, knapp und eindeutig). Aufzählungen dürfen als Zeilen mit „- “ bleiben. Wer was bis wann zu erledigen hat, muss klar erkennbar sein.',
  korrektur: 'Korrigiere ausschließlich Rechtschreibung, Grammatik und Zeichensetzung. Inhalt, Wortwahl und Aufbau bleiben unverändert.',
  kuerzen: 'Kürze den folgenden Protokolltext auf das Wesentliche, ohne Informationen zu Zuständigkeiten, Terminen und Mengen zu verlieren.',
  kurztext: 'Schlage für den folgenden Protokollpunkt einen prägnanten Kurztext (Überschrift) mit höchstens 6 Wörtern vor. Antworte nur mit dem Kurztext.',
  zusammenfassung: 'Fasse die folgenden Protokollpunkte in einer kurzen Zusammenfassung (5–10 Zeilen mit „- “) zusammen: wichtigste Entscheidungen, offene Punkte mit Zuständigkeit und Termin.',
};

export function aiRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', authenticate);

    r.get('/api/ai/status', async () => {
      const c = cfg();
      return { enabled: c.enabled && !!c.apiKey, configured: !!c.apiKey, model: c.model };
    });

    r.get('/api/admin/ai', { preHandler: requireAdmin }, async () => {
      const c = cfg();
      return { enabled: c.enabled, configured: !!c.apiKey, keyHint: c.apiKey ? '…' + c.apiKey.slice(-4) : '', model: c.model, effort: c.effort, activatedAt: c.activatedAt, activatedBy: c.activatedBy };
    });

    r.post('/api/admin/ai', { preHandler: requireAdmin }, async (req, reply) => {
      const b = (req.body || {}) as Partial<AiConfig> & { clearKey?: boolean };
      const c = cfg();
      if (typeof b.apiKey === 'string' && b.apiKey.trim()) {
        if (!/^sk-ant-[\w-]{20,}$/.test(b.apiKey.trim())) return reply.code(400).send({ error: 'Das sieht nicht nach einem Anthropic-API-Schlüssel aus (beginnt mit „sk-ant-“).' });
        c.apiKey = b.apiKey.trim();
      }
      if (b.clearKey) delete c.apiKey;
      if (typeof b.model === 'string' && /^claude-[\w.-]+$/.test(b.model)) c.model = b.model;
      if (b.effort && ['low', 'medium', 'high'].includes(b.effort)) c.effort = b.effort;
      if (typeof b.enabled === 'boolean') {
        if (b.enabled && !c.apiKey) return reply.code(400).send({ error: 'Bitte zuerst den API-Schlüssel eintragen.' });
        if (b.enabled && !c.enabled) {
          c.activatedAt = new Date().toISOString();
          c.activatedBy = req.user!.name;
        }
        c.enabled = b.enabled;
      }
      setServerSetting('ai', c);
      return { ok: true };
    });

    r.post('/api/ai/run', async (req, reply) => {
      const c = cfg();
      if (!c.enabled || !c.apiKey) return reply.code(400).send({ error: 'Die KI-Funktionen sind nicht aktiviert (Einstellungen → KI).' });
      const { task, text } = (req.body || {}) as { task?: string; text?: string };
      const instr = TASKS[task || ''];
      if (!instr) return reply.code(400).send({ error: 'Unbekannte Aufgabe' });
      const input = String(text || '').trim();
      if (!input) return reply.code(400).send({ error: 'Kein Text vorhanden' });
      if (input.length > 60000) return reply.code(400).send({ error: 'Text zu lang' });
      const client = new Anthropic({ apiKey: c.apiKey, timeout: 120_000, maxRetries: 2 });
      try {
        const res = await client.beta.messages.create({
          model: c.model,
          max_tokens: 16000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: c.effort },
          system: BASE,
          messages: [{ role: 'user', content: `${instr}\n\n<text>\n${input}\n</text>` }],
        });
        if (res.stop_reason === 'refusal') return reply.code(422).send({ error: 'Die KI hat diese Anfrage abgelehnt.' });
        const out = res.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('')
          .trim();
        if (!out) return reply.code(502).send({ error: 'Keine Antwort der KI' });
        return { text: out, model: res.model };
      } catch (e: any) {
        if (e instanceof Anthropic.AuthenticationError) return reply.code(400).send({ error: 'API-Schlüssel ungültig (Einstellungen → KI prüfen).' });
        if (e instanceof Anthropic.PermissionDeniedError) return reply.code(400).send({ error: 'Der API-Schlüssel hat keine Berechtigung für dieses Modell.' });
        if (e instanceof Anthropic.RateLimitError) return reply.code(429).send({ error: 'Zu viele Anfragen – bitte kurz warten.' });
        if (e instanceof Anthropic.APIConnectionError) return reply.code(502).send({ error: 'KI-Dienst nicht erreichbar – hat die NAS Internetzugang?' });
        if (e instanceof Anthropic.APIError) return reply.code(502).send({ error: `KI-Fehler ${e.status ?? ''}: ${e.message}` });
        return reply.code(500).send({ error: String(e?.message || e) });
      }
    });
  });
}
