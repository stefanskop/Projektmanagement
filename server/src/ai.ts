// KI-Funktionen (Claude von Anthropic): Texte ausformulieren, korrigieren, kürzen, Kurztext vorschlagen.
// Der API-Schlüssel wird nur in der Datenbank auf der NAS gespeichert (Einstellungen → KI) und nie an Geräte zurückgegeben.
import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import { authenticate, requireAdmin } from './auth';
import { getServerSetting, setServerSetting } from './db';

export type Provider = 'anthropic' | 'openai' | 'gemini' | 'mistral' | 'custom';
export interface AiConfig {
  enabled: boolean;
  provider: Provider;
  /** API-Schlüssel je Anbieter (nur auf der NAS) */
  keys: Partial<Record<Provider, string>>;
  /** gewähltes Modell je Anbieter */
  models: Partial<Record<Provider, string>>;
  /** Adresse eines eigenen OpenAI-kompatiblen Servers (z.B. lokales Modell) */
  baseUrl?: string;
  effort: 'low' | 'medium' | 'high';
  activatedAt?: string;
  activatedBy?: string;
}
const DEFAULT: AiConfig = { enabled: false, provider: 'anthropic', keys: {}, models: { anthropic: 'claude-opus-5-5' }, effort: 'low' };
export const cfg = (): AiConfig => {
  const raw = getServerSetting<any>('ai', {});
  const c: AiConfig = { ...DEFAULT, ...raw, keys: { ...(raw.keys || {}) }, models: { ...DEFAULT.models, ...(raw.models || {}) } };
  // ältere Einstellungen (nur Anthropic)
  if (raw.apiKey && !c.keys.anthropic) c.keys.anthropic = raw.apiKey;
  if (raw.model && !raw.models) c.models.anthropic = raw.model;
  delete (c as any).apiKey;
  delete (c as any).model;
  return c;
};
export const PROVIDERS: Record<Provider, { name: string; keyRe?: RegExp; keyHint: string }> = {
  anthropic: { name: 'Anthropic (Claude)', keyRe: /^sk-ant-[\w-]{20,}$/, keyHint: 'beginnt mit „sk-ant-“' },
  openai: { name: 'OpenAI (ChatGPT)', keyRe: /^sk-[\w.-]{20,}$/, keyHint: 'beginnt mit „sk-“' },
  gemini: { name: 'Google (Gemini)', keyRe: /^[\w.-]{30,}$/, keyHint: 'Google AI Studio → API-Schlüssel' },
  mistral: { name: 'Mistral (EU)', keyRe: /^[\w.-]{20,}$/, keyHint: 'console.mistral.ai → API Keys' },
  custom: { name: 'Eigener Server (OpenAI-kompatibel)', keyHint: 'je nach Server, ggf. leer' },
};
export const hasKey = (c: AiConfig) => (c.provider === 'custom' ? !!c.baseUrl : !!c.keys[c.provider]);

export async function http(url: string, init: RequestInit & { timeoutMs?: number }) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), init.timeoutMs || 120_000);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = j?.error?.message || j?.message || j?.detail || r.statusText;
      const e: any = new Error(r.status === 401 || r.status === 403 ? `API-Schlüssel ungültig oder ohne Berechtigung (${r.status})` : r.status === 429 ? 'Zu viele Anfragen bzw. Kontingent erschöpft – bitte später erneut versuchen.' : r.status === 404 ? `Das gewählte Modell ist beim Anbieter nicht (mehr) verfügbar – bitte „Modelle laden“ klicken und ein aktuelles Modell wählen. (${msg})` : `KI-Fehler ${r.status}: ${msg}`);
      e.status = r.status;
      throw e;
    }
    return j;
  } catch (e: any) {
    if (e.name === 'AbortError') throw new Error('KI antwortet nicht (Zeitüberschreitung)');
    if (e.message === 'fetch failed') throw new Error('KI-Dienst nicht erreichbar – hat die NAS Internetzugang?');
    throw e;
  } finally {
    clearTimeout(t);
  }
}
/** Google akzeptiert je nach Schlüsseltyp (AIza… / AQ.…) unterschiedliche Übergabe */
export async function gemini(path: string, key: string, init: RequestInit & { timeoutMs?: number } = {}) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/' + path;
  const h = { ...(init.headers as any) };
  const tries: [string, Record<string, string>][] = [
    [url, { ...h, 'x-goog-api-key': key }],
    [url + (url.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(key), h],
    [url, { ...h, Authorization: 'Bearer ' + key }],
  ];
  let err: any;
  for (const [u, headers] of tries) {
    try {
      return await http(u, { ...init, headers });
    } catch (e: any) {
      err = e;
      if (![400, 401, 403].includes(e.status)) throw e;
    }
  }
  throw err;
}
export const openaiBase = (c: AiConfig) => (c.provider === 'openai' ? 'https://api.openai.com/v1' : c.provider === 'mistral' ? 'https://api.mistral.ai/v1' : (c.baseUrl || '').replace(/\/+$/, ''));

/** verfügbare Modelle beim Anbieter abfragen */
async function listModels(c: AiConfig): Promise<string[]> {
  const key = c.keys[c.provider] || '';
  if (c.provider === 'anthropic') {
    const client = new Anthropic({ apiKey: key, timeout: 20_000 });
    const out: string[] = [];
    for await (const m of client.models.list()) out.push(m.id);
    return out;
  }
  if (c.provider === 'gemini') {
    const j = await gemini('models?pageSize=200', key, { timeoutMs: 20_000 });
    return (j.models || []).filter((m: any) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m: any) => String(m.name).replace(/^models\//, ''));
  }
  const j = await http(`${openaiBase(c)}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, timeoutMs: 20_000 });
  return (j.data || []).map((m: any) => m.id as string).filter((id: string) => !/embed|whisper|tts|dall-e|moderation|audio|realtime|transcribe|image|ocr/i.test(id));
}

/** Text erzeugen beim gewählten Anbieter */
async function complete(c: AiConfig, system: string, user: string): Promise<string> {
  const key = c.keys[c.provider] || '';
  const model = c.models[c.provider] || '';
  if (!model) throw new Error('Bitte in den KI-Einstellungen ein Modell wählen.');
  if (c.provider === 'anthropic') {
    const client = new Anthropic({ apiKey: key, timeout: 120_000, maxRetries: 2 });
    try {
      const fallbackOk = /^claude-(fable|opus-5|sonnet-5-5)/.test(model);
      const res = await client.beta.messages.create({
        model,
        max_tokens: 16000,
        ...(fallbackOk ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        output_config: { effort: c.effort },
        system,
        messages: [{ role: 'user', content: user }],
      });
      if (res.stop_reason === 'refusal') throw new Error('Die KI hat diese Anfrage abgelehnt.');
      return res.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
    } catch (e: any) {
      if (e instanceof Anthropic.AuthenticationError) throw new Error('API-Schlüssel ungültig (Einstellungen → KI prüfen).');
      if (e instanceof Anthropic.PermissionDeniedError) throw new Error('Der API-Schlüssel hat keine Berechtigung für dieses Modell.');
      if (e instanceof Anthropic.RateLimitError) throw new Error('Zu viele Anfragen – bitte kurz warten.');
      if (e instanceof Anthropic.APIConnectionError) throw new Error('KI-Dienst nicht erreichbar – hat die NAS Internetzugang?');
      if (e instanceof Anthropic.APIError) throw new Error(`KI-Fehler ${e.status ?? ''}: ${e.message}`);
      throw e;
    }
  }
  if (c.provider === 'gemini') {
    const j = await gemini(`models/${encodeURIComponent(model)}:generateContent`, key, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }] }),
    });
    const cand = j.candidates?.[0];
    if (!cand || cand.finishReason === 'SAFETY') throw new Error('Die KI hat diese Anfrage abgelehnt.');
    return (cand.content?.parts || []).map((p: any) => p.text || '').join('');
  }
  // OpenAI, Mistral und OpenAI-kompatible Server (Chat Completions)
  const j = await http(`${openaiBase(c)}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  const msg = j.choices?.[0]?.message;
  if (msg?.refusal) throw new Error('Die KI hat diese Anfrage abgelehnt.');
  return typeof msg?.content === 'string' ? msg.content : (msg?.content || []).map((p: any) => p.text || '').join('');
}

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
      return { enabled: c.enabled && hasKey(c), configured: hasKey(c), provider: c.provider, model: c.models[c.provider] || '' };
    });

    r.get('/api/admin/ai', { preHandler: requireAdmin }, async () => {
      const c = cfg();
      return {
        enabled: c.enabled,
        provider: c.provider,
        providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, name: p.name, keyHint: p.keyHint, configured: id === 'custom' ? !!c.baseUrl : !!c.keys[id as Provider], hint: c.keys[id as Provider] ? '…' + c.keys[id as Provider]!.slice(-4) : '' })),
        models: c.models,
        baseUrl: c.baseUrl || '',
        effort: c.effort,
        activatedAt: c.activatedAt,
        activatedBy: c.activatedBy,
      };
    });

    r.get('/api/admin/ai/models', { preHandler: requireAdmin }, async (_req, reply) => {
      const c = cfg();
      if (!hasKey(c)) return reply.code(400).send({ error: 'Bitte zuerst den API-Schlüssel eintragen.' });
      try {
        return { models: (await listModels(c)).sort() };
      } catch (e: any) {
        return reply.code(400).send({ error: e.message || String(e) });
      }
    });

    r.post('/api/admin/ai', { preHandler: requireAdmin }, async (req, reply) => {
      const b = (req.body || {}) as { enabled?: boolean; provider?: Provider; apiKey?: string; clearKey?: boolean; model?: string; baseUrl?: string; effort?: AiConfig['effort'] };
      const c = cfg();
      if (b.provider && PROVIDERS[b.provider]) c.provider = b.provider;
      const P = PROVIDERS[c.provider];
      if (typeof b.apiKey === 'string' && b.apiKey.trim()) {
        if (P.keyRe && !P.keyRe.test(b.apiKey.trim())) return reply.code(400).send({ error: `Das sieht nicht nach einem Schlüssel für ${P.name} aus (${P.keyHint}).` });
        c.keys[c.provider] = b.apiKey.trim();
      }
      if (b.clearKey) delete c.keys[c.provider];
      if (typeof b.baseUrl === 'string') {
        const u = b.baseUrl.trim();
        if (u && !/^https?:\/\/[^\s]+$/.test(u)) return reply.code(400).send({ error: 'Adresse bitte mit http:// bzw. https:// angeben, z.B. http://192.168.178.102:11434/v1' });
        c.baseUrl = u;
      }
      if (typeof b.model === 'string' && /^[\w./:@-]{2,100}$/.test(b.model)) c.models[c.provider] = b.model;
      if (b.effort && ['low', 'medium', 'high'].includes(b.effort)) c.effort = b.effort;
      if (typeof b.enabled === 'boolean') {
        if (b.enabled && !hasKey(c)) return reply.code(400).send({ error: 'Bitte zuerst den API-Schlüssel eintragen.' });
        if (b.enabled && !c.enabled) {
          c.activatedAt = new Date().toISOString();
          c.activatedBy = req.user!.name;
        }
        c.enabled = b.enabled;
      }
      if (!hasKey(c)) c.enabled = false;
      setServerSetting('ai', c);
      return { ok: true };
    });

    r.post('/api/ai/run', async (req, reply) => {
      const c = cfg();
      if (!c.enabled || !hasKey(c)) return reply.code(400).send({ error: 'Die KI-Funktionen sind nicht aktiviert (Einstellungen → KI).' });
      const { task, text } = (req.body || {}) as { task?: string; text?: string };
      const instr = TASKS[task || ''];
      if (!instr) return reply.code(400).send({ error: 'Unbekannte Aufgabe' });
      const input = String(text || '').trim();
      if (!input) return reply.code(400).send({ error: 'Kein Text vorhanden' });
      if (input.length > 60000) return reply.code(400).send({ error: 'Text zu lang' });
      try {
        const out = (await complete(c, BASE, `${instr}\n\n<text>\n${input}\n</text>`)).trim();
        if (!out) return reply.code(502).send({ error: 'Keine Antwort der KI' });
        return { text: out, provider: c.provider, model: c.models[c.provider] };
      } catch (e: any) {
        return reply.code(e.status === 429 ? 429 : 400).send({ error: e.message || String(e) });
      }
    });
  });
}
