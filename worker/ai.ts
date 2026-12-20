import type { Env } from './env';
import { arrayBufferToBase64 } from './lib/crypto';

export const EMBED_MODEL = '@cf/baai/bge-m3';
export const EMBED_FALLBACK = '@cf/baai/bge-large-en-v1.5';
export const TRANSCRIBE_MODELS = ['@cf/openai/whisper-large-v3-turbo', '@cf/openai/whisper'];
export const CHAT_MODELS = ['@cf/meta/llama-3.1-8b-instruct', '@cf/meta/llama-3.2-3b-instruct'];

export interface Chunk {
  text: string;
  start: number;
  end: number;
}

export function chunkText(text: string, size = 900, overlap = 120): Chunk[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const chunks: Chunk[] = [];
  let cursor = 0;
  while (cursor < clean.length) {
    let end = Math.min(cursor + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(cursor, end);
      const breakAt = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('؟ '), window.lastIndexOf('! '));
      if (breakAt > size * 0.5) end = cursor + breakAt + 1;
    }
    const slice = clean.slice(cursor, end).trim();
    if (slice) chunks.push({ text: slice, start: cursor, end });
    if (end >= clean.length) break;
    cursor = Math.max(end - overlap, cursor + 1);
  }
  return chunks;
}

function asNumberArray(value: unknown): number[] | null {
  if (Array.isArray(value) && value.every((n) => typeof n === 'number')) return value as number[];
  return null;
}

export async function embedTexts(env: Env, texts: string[]): Promise<{ vectors: number[][]; model: string } | null> {
  if (texts.length === 0) return { vectors: [], model: EMBED_MODEL };
  for (const model of [EMBED_MODEL, EMBED_FALLBACK]) {
    try {
      const result = (await env.AI.run(model, { text: texts })) as { data?: unknown };
      const data = result?.data;
      if (Array.isArray(data)) {
        const vectors = data.map((item) => asNumberArray(item)).filter((v): v is number[] => Boolean(v));
        if (vectors.length === texts.length) return { vectors, model };
      }
    } catch (err) {
      console.error('embed_failed', model, err instanceof Error ? err.message : String(err));
    }
  }
  return null;
}

export function cosine(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export interface TranscriptSegment {
  start: number | null;
  end: number | null;
  text: string;
}

export interface TranscriptResult {
  text: string;
  segments: TranscriptSegment[];
  model: string;
  language: string | null;
}

function normalizeSegments(raw: unknown): TranscriptSegment[] {
  if (!Array.isArray(raw)) return [];
  const out: TranscriptSegment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const seg = item as Record<string, unknown>;
    const text = typeof seg.text === 'string' ? seg.text.trim() : '';
    if (!text) continue;
    const start = typeof seg.start === 'number' ? seg.start : null;
    const end = typeof seg.end === 'number' ? seg.end : null;
    out.push({ start, end, text });
  }
  return out;
}

export async function transcribeAudio(env: Env, bytes: Uint8Array, mime: string): Promise<TranscriptResult> {
  const errors: string[] = [];
  for (const model of TRANSCRIBE_MODELS) {
    try {
      const result = (await env.AI.run(model, {
        audio: arrayBufferToBase64(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer),
        mime_type: mime,
      })) as Record<string, unknown>;
      const text = typeof result?.text === 'string' ? result.text.trim() : '';
      if (text) {
        const segments = normalizeSegments(result.segments);
        return { text, segments, model, language: typeof result.language === 'string' ? result.language : null };
      }
      errors.push(`${model}: empty transcript`);
    } catch (err) {
      errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`transcription_failed ${errors.join(' | ')}`);
}

export function paragraphsFromSegments(segments: TranscriptSegment[], targetSeconds = 45): TranscriptSegment[] {
  if (segments.length === 0) return [];
  const paragraphs: TranscriptSegment[] = [];
  let current: TranscriptSegment | null = null;
  for (const seg of segments) {
    if (!current) {
      current = { ...seg };
      continue;
    }
    const span = seg.start !== null && current.start !== null ? seg.end !== null ? seg.end - current.start : seg.start - current.start : 0;
    if (span > targetSeconds) {
      paragraphs.push(current);
      current = { ...seg };
    } else {
      current.text = `${current.text} ${seg.text}`.trim();
      current.end = seg.end ?? current.end;
    }
  }
  if (current) paragraphs.push(current);
  return paragraphs;
}

function extractJsonBlock(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) return candidate.slice(start, end + 1);
  return candidate.trim();
}

export async function chatText(env: Env, system: string, user: string, maxTokens = 900): Promise<{ text: string; model: string }> {
  const errors: string[] = [];
  for (const model of CHAT_MODELS) {
    try {
      const result = (await env.AI.run(model, {
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: maxTokens,
        temperature: 0.2,
      })) as Record<string, unknown>;
      const text = typeof result?.response === 'string' ? result.response : '';
      if (text.trim()) return { text: text.trim(), model };
      errors.push(`${model}: empty`);
    } catch (err) {
      errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`chat_failed ${errors.join(' | ')}`);
}

export interface ExtractedEntity {
  type: string;
  value: string;
}

const ENTITY_TYPES = new Set(['person', 'place', 'org', 'date', 'number', 'decision', 'promise', 'topic']);

export function regexEntities(text: string): ExtractedEntity[] {
  const out: ExtractedEntity[] = [];
  const datePattern = /\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})\b/g;
  const numberPattern = /\b\d+(?:[.,]\d+)?\s?(?:%|جنيه|دولار|ريال|ألف|مليون|مليار)?\b/g;
  for (const match of text.matchAll(datePattern)) out.push({ type: 'date', value: match[0] });
  for (const match of text.matchAll(numberPattern)) {
    if (match[0].trim().length > 1) out.push({ type: 'number', value: match[0].trim() });
  }
  const seen = new Set<string>();
  return out.filter((item) => {
    const key = `${item.type}:${item.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 40);
}

export async function extractEntities(env: Env, text: string): Promise<{ entities: ExtractedEntity[]; summary: string; model: string }> {
  const deterministic = regexEntities(text);
  const system =
    'أنت محرك استخراج معلومات. أعد JSON فقط بدون أي شرح. الشكل: {"entities":[{"type":"person|place|org|date|number|decision|promise|topic","value":"النص كما ورد"}],"summary":"ملخص من سطرين"}. لا تخترع معلومات غير موجودة في النص.';
  const user = `النص:\n${text.slice(0, 6000)}`;
  try {
    const { text: raw, model } = await chatText(env, system, user, 700);
    const parsed = JSON.parse(extractJsonBlock(raw)) as { entities?: unknown; summary?: unknown };
    const entities: ExtractedEntity[] = [];
    if (Array.isArray(parsed.entities)) {
      for (const item of parsed.entities) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const type = typeof rec.type === 'string' ? rec.type.toLowerCase() : '';
        const value = typeof rec.value === 'string' ? rec.value.trim() : '';
        if (!value || !ENTITY_TYPES.has(type)) continue;
        entities.push({ type, value: value.slice(0, 200) });
      }
    }
    const merged = [...entities, ...deterministic];
    const unique = new Map<string, ExtractedEntity>();
    for (const item of merged) unique.set(`${item.type}:${item.value}`, item);
    return {
      entities: [...unique.values()].slice(0, 60),
      summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 1000) : '',
      model,
    };
  } catch (err) {
    console.error('extract_failed', err instanceof Error ? err.message : String(err));
    return { entities: deterministic, summary: '', model: 'regex-only' };
  }
}
