import type { Ctx } from '../env';
import { HttpError, json, readJson } from '../lib/http';
import { requireSession } from '../auth';
import { chatText, cosine, embedTexts } from '../ai';
import { ftsQuery } from '../indexing';

interface LexicalHit {
  memory_id: string;
  score: number;
  snippet: string;
}

interface SemanticHit {
  memory_id: string;
  score: number;
  text: string;
}

async function lexicalSearch(ctx: Ctx, userId: string, query: string, limit: number): Promise<LexicalHit[]> {
  const match = ftsQuery(query);
  if (!match) return [];
  try {
    const { results } = await ctx.env.DB.prepare(
      `SELECT memories_fts.memory_id AS memory_id, bm25(memories_fts) AS score,
              snippet(memories_fts, -1, '[', ']', '…', 18) AS snippet
       FROM memories_fts
       WHERE memories_fts MATCH ?
       ORDER BY score ASC LIMIT ?`,
    )
      .bind(match, limit)
      .all<LexicalHit>();
    return results || [];
  } catch (err) {
    console.error('fts_failed', err instanceof Error ? err.message : String(err));
    const like = `%${query.slice(0, 60)}%`;
    const { results } = await ctx.env.DB.prepare(
      `SELECT id AS memory_id, 0 AS score, substr(content, 1, 200) AS snippet FROM memories
       WHERE user_id = ? AND deleted_at IS NULL AND (title LIKE ? OR content LIKE ?) LIMIT ?`,
    )
      .bind(userId, like, like, limit)
      .all<LexicalHit>();
    return results || [];
  }
}

async function semanticSearch(ctx: Ctx, userId: string, query: string, limit: number): Promise<{ hits: SemanticHit[]; model: string | null }> {
  const embedded = await embedTexts(ctx.env, [query]);
  if (!embedded) return { hits: [], model: null };
  const queryVector = embedded.vectors[0];
  const { results } = await ctx.env.DB.prepare(
    'SELECT memory_id, text, embedding FROM memory_chunks WHERE user_id = ? LIMIT 4000',
  )
    .bind(userId)
    .all<{ memory_id: string; text: string; embedding: string }>();
  const best = new Map<string, SemanticHit>();
  for (const row of results || []) {
    let vector: number[];
    try {
      vector = JSON.parse(row.embedding) as number[];
    } catch {
      continue;
    }
    const score = cosine(queryVector, vector);
    const current = best.get(row.memory_id);
    if (!current || score > current.score) best.set(row.memory_id, { memory_id: row.memory_id, score, text: row.text });
  }
  const hits = [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  return { hits, model: embedded.model };
}

async function memoryDetails(ctx: Ctx, userId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, Record<string, unknown>>();
  const placeholders = ids.map(() => '?').join(',');
  const { results } = await ctx.env.DB.prepare(
    `SELECT m.id, m.title, m.kind, m.category, m.source_url, m.occurred_at, m.occurred_precision, m.created_at,
            m.summary, m.archived_at, m.deleted_at, substr(m.content, 1, 1500) AS content,
            (SELECT substr(t.text, 1, 900) FROM transcripts t
             JOIN attachments a ON a.id = t.attachment_id
             WHERE a.memory_id = m.id AND t.status = 'done' LIMIT 1) AS transcript
     FROM memories m WHERE m.user_id = ? AND m.id IN (${placeholders})`,
  )
    .bind(userId, ...ids)
    .all<Record<string, unknown>>();
  const map = new Map<string, Record<string, unknown>>();
  for (const row of results || []) map.set(String(row.id), row);
  return map;
}

export async function searchHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const query = (ctx.url.searchParams.get('q') ?? '').trim();
  const mode = (ctx.url.searchParams.get('mode') ?? 'hybrid') as 'hybrid' | 'lexical' | 'semantic';
  const limit = Math.min(Number(ctx.url.searchParams.get('limit') ?? 20), 50);
  if (!query) return json({ query, mode, results: [], semantic: { available: true } });
  const lexical = mode === 'semantic' ? [] : await lexicalSearch(ctx, session.userId, query, limit * 2);
  const semantic = mode === 'lexical' ? { hits: [], model: null } : await semanticSearch(ctx, session.userId, query, limit * 2);

  const fused = new Map<string, { lexical: number; semantic: number; score: number; snippet: string }>();
  lexical.forEach((hit, index) => {
    const entry = fused.get(hit.memory_id) ?? { lexical: 0, semantic: 0, score: 0, snippet: '' };
    entry.lexical = 1 / (60 + index + 1);
    entry.score += entry.lexical;
    entry.snippet = hit.snippet;
    fused.set(hit.memory_id, entry);
  });
  semantic.hits.forEach((hit, index) => {
    const entry = fused.get(hit.memory_id) ?? { lexical: 0, semantic: 0, score: 0, snippet: '' };
    entry.semantic = 1 / (60 + index + 1);
    entry.score += entry.semantic;
    if (!entry.snippet) entry.snippet = hit.text.slice(0, 220);
    fused.set(hit.memory_id, entry);
  });
  const ordered = [...fused.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, limit);
  const details = await memoryDetails(ctx, session.userId, ordered.map(([id]) => id));
  const results = ordered
    .map(([id, entry]) => {
      const memory = details.get(id);
      if (!memory) return null;
      return {
        memoryId: id,
        title: memory.title,
        kind: memory.kind,
        category: memory.category,
        sourceUrl: memory.source_url,
        occurredAt: memory.occurred_at,
        occurredPrecision: memory.occurred_precision,
        recordedAt: memory.created_at,
        summary: memory.summary,
        archived: Boolean(memory.archived_at),
        snippet: entry.snippet,
        score: Number(entry.score.toFixed(6)),
        lexicalScore: Number(entry.lexical.toFixed(6)),
        semanticScore: Number(entry.semantic.toFixed(6)),
        matchedIn: entry.lexical > 0 && entry.semantic > 0 ? 'both' : entry.lexical > 0 ? 'text' : 'meaning',
      };
    })
    .filter(Boolean);
  return json({
    query,
    mode,
    results,
    counts: { lexical: lexical.length, semantic: semantic.hits.length },
    semantic: semantic.model
      ? { available: true, model: semantic.model }
      : { available: false, reason: 'embedding_provider_unavailable_or_no_index' },
  });
}

export async function askHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const body = await readJson<{ question?: string }>(ctx.req);
  const question = String(body.question ?? '').trim().slice(0, 500);
  if (!question) throw new HttpError(400, 'اكتب سؤالك', 'missing_question');
  const lexical = await lexicalSearch(ctx, session.userId, question, 12);
  const semantic = await semanticSearch(ctx, session.userId, question, 12);
  const fused = new Map<string, number>();
  lexical.forEach((hit, index) => fused.set(hit.memory_id, (fused.get(hit.memory_id) ?? 0) + 1 / (60 + index + 1)));
  semantic.hits.forEach((hit, index) => fused.set(hit.memory_id, (fused.get(hit.memory_id) ?? 0) + 1 / (60 + index + 1)));
  const ids = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id]) => id);
  if (ids.length === 0) {
    return json({
      answer: 'لا توجد معلومات محفوظة كافية للإجابة على هذا السؤال.',
      grounded: false,
      citations: [],
      contextCount: 0,
    });
  }
  const details = await memoryDetails(ctx, session.userId, ids);
  const contextLines = ids
    .map((id) => {
      const memory = details.get(id);
      if (!memory) return null;
      const occurred = memory.occurred_at ? `تاريخ الواقعة: ${String(memory.occurred_at).slice(0, 10)}` : '';
      const recorded = `تاريخ الحفظ: ${String(memory.created_at).slice(0, 10)}`;
      const source = memory.source_url ? `المصدر: ${String(memory.source_url)}` : '';
      const body = String(memory.content ?? '').trim();
      const transcript = String(memory.transcript ?? '').trim();
      const summary = String(memory.summary ?? '').trim();
      return `[${id}] ${String(memory.title)}\n${occurred} | ${recorded} ${source}\n${summary}\n${body}\n${transcript}`;
    })
    .filter(Boolean)
    .join('\n\n');
  const system =
    'أنت مساعد يسترجع معلومات من أرشيف المستخدم فقط. أجب بالعربية اعتمادًا على السياق المرفق حصريًا. اذكر معرّفات المصادر التي استخدمتها بين قوسين مثل [id]. إذا لم يكن السياق كافيًا قل بوضوح إن المعلومات غير موجودة في الأرشيف ولا تخترع أي معلومة. لا تخمّن تواريخ أو أرقامًا غير مذكورة.';
  try {
    const { text, model } = await chatText(ctx.env, system, `السؤال: ${question}\n\nالسياق:\n${contextLines}`, 700);
    return json({
      answer: text,
      grounded: true,
      citations: ids.map((id) => ({ memoryId: id, title: details.get(id)?.title ?? '' })),
      contextCount: ids.length,
      model,
    });
  } catch (err) {
    return json({
      answer: 'تعذر توليد إجابة الآن. النتائج المسترجعة معروضة أدناه.',
      grounded: false,
      citations: ids.map((id) => ({ memoryId: id, title: details.get(id)?.title ?? '' })),
      contextCount: ids.length,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
