import type { Ctx, Env } from '../env';
import { HttpError, json, readJson } from '../lib/http';
import { requireSession } from '../auth';
import { validateMemoryInput } from '../lib/validate';
import { audit } from '../lib/audit';
import { enqueueJob } from '../jobs';
import { reindexMemory } from '../indexing';
import { fileStore } from '../lib/storage';

interface MemoryRow {
  id: string;
  title: string;
  content: string;
  kind: string;
  category: string;
  source_url: string | null;
  occurred_at: string | null;
  occurred_precision: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  deleted_at: string | null;
  pinned: number;
  favorite: number;
  summary: string | null;
  ai_status: string | null;
}

export interface AttachmentRow {
  id: string;
  memory_id: string;
  filename: string;
  mime: string;
  size: number;
  kind: string;
  extract_status: string | null;
  created_at: string;
}

async function tagsFor(env: Env, userId: string, memoryIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (memoryIds.length === 0) return map;
  const placeholders = memoryIds.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT mt.memory_id, t.name FROM memory_tags mt JOIN tags t ON t.id = mt.tag_id
     WHERE t.user_id = ? AND mt.memory_id IN (${placeholders}) ORDER BY t.name ASC`,
  )
    .bind(userId, ...memoryIds)
    .all<{ memory_id: string; name: string }>();
  for (const row of results || []) {
    const list = map.get(row.memory_id) ?? [];
    list.push(row.name);
    map.set(row.memory_id, list);
  }
  return map;
}

export function toMemoryDto(row: MemoryRow, tags: string[], attachments: AttachmentRow[] = []) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    kind: row.kind,
    category: row.category,
    sourceUrl: row.source_url,
    occurredAt: row.occurred_at,
    occurredPrecision: row.occurred_precision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    deletedAt: row.deleted_at,
    pinned: row.pinned === 1,
    favorite: row.favorite === 1,
    summary: row.summary,
    aiStatus: row.ai_status,
    tags,
    attachments: attachments.map((a) => ({
      id: a.id,
      filename: a.filename,
      mime: a.mime,
      size: a.size,
      kind: a.kind,
      extractStatus: a.extract_status,
      createdAt: a.created_at,
    })),
  };
}

async function attachmentsFor(env: Env, userId: string, memoryIds: string[]): Promise<Map<string, AttachmentRow[]>> {
  const map = new Map<string, AttachmentRow[]>();
  if (memoryIds.length === 0) return map;
  const placeholders = memoryIds.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT id, memory_id, filename, mime, size, kind, extract_status, created_at FROM attachments
     WHERE user_id = ? AND deleted_at IS NULL AND memory_id IN (${placeholders}) ORDER BY created_at ASC`,
  )
    .bind(userId, ...memoryIds)
    .all<AttachmentRow>();
  for (const row of results || []) {
    const list = map.get(row.memory_id) ?? [];
    list.push(row);
    map.set(row.memory_id, list);
  }
  return map;
}

async function ensureTags(env: Env, userId: string, memoryId: string, names: string[]): Promise<void> {
  await env.DB.prepare('DELETE FROM memory_tags WHERE memory_id = ?').bind(memoryId).run();
  for (const name of names) {
    const existing = await env.DB.prepare('SELECT id FROM tags WHERE user_id = ? AND name = ?').bind(userId, name).first<{ id: string }>();
    const tagId = existing?.id ?? crypto.randomUUID();
    if (!existing) {
      await env.DB.prepare('INSERT INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)')
        .bind(tagId, userId, name, new Date().toISOString())
        .run();
    }
    await env.DB.prepare('INSERT OR IGNORE INTO memory_tags (memory_id, tag_id) VALUES (?, ?)').bind(memoryId, tagId).run();
  }
}

export async function listMemories(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const view = ctx.url.searchParams.get('view') ?? 'all';
  const category = ctx.url.searchParams.get('category');
  const tag = ctx.url.searchParams.get('tag');
  const limit = Math.min(Number(ctx.url.searchParams.get('limit') ?? 50), 200);
  const offset = Math.max(Number(ctx.url.searchParams.get('offset') ?? 0), 0);
  const where: string[] = ['m.user_id = ?'];
  const binds: unknown[] = [session.userId];
  if (view === 'archive') where.push('m.archived_at IS NOT NULL AND m.deleted_at IS NULL');
  else if (view === 'trash') where.push('m.deleted_at IS NOT NULL');
  else if (view === 'favorites') where.push('m.favorite = 1 AND m.deleted_at IS NULL');
  else if (view === 'pinned') where.push('m.pinned = 1 AND m.deleted_at IS NULL');
  else where.push('m.archived_at IS NULL AND m.deleted_at IS NULL');
  if (category) {
    where.push('m.category = ?');
    binds.push(category);
  }
  if (tag) {
    where.push('EXISTS (SELECT 1 FROM memory_tags mt JOIN tags t ON t.id = mt.tag_id WHERE mt.memory_id = m.id AND t.name = ?)');
    binds.push(tag);
  }
  const { results } = await ctx.env.DB.prepare(
    `SELECT m.* FROM memories m WHERE ${where.join(' AND ')}
     ORDER BY m.pinned DESC, COALESCE(m.occurred_at, m.created_at) DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all<MemoryRow>();
  const rows = results || [];
  const ids = rows.map((row) => row.id);
  const [tags, attachments] = await Promise.all([
    tagsFor(ctx.env, session.userId, ids),
    attachmentsFor(ctx.env, session.userId, ids),
  ]);
  const total = await ctx.env.DB.prepare(`SELECT COUNT(*) AS n FROM memories m WHERE ${where.join(' AND ')}`)
    .bind(...binds)
    .first<{ n: number }>();
  return json({
    memories: rows.map((row) => toMemoryDto(row, tags.get(row.id) ?? [], attachments.get(row.id) ?? [])),
    total: total?.n ?? rows.length,
    limit,
    offset,
  });
}

export async function createMemory(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const input = validateMemoryInput(body);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await ctx.env.DB.prepare(
    `INSERT INTO memories (id, user_id, title, content, kind, category, source_url, occurred_at, occurred_precision,
       created_at, updated_at, pinned, favorite, import_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      session.userId,
      input.title,
      input.content,
      input.kind,
      input.category,
      input.sourceUrl,
      input.occurredAt ?? now,
      input.occurredPrecision ?? 'day',
      now,
      now,
      input.pinned ? 1 : 0,
      input.favorite ? 1 : 0,
      typeof body.importKey === 'string' ? body.importKey.slice(0, 100) : null,
    )
    .run();
  await ensureTags(ctx.env, session.userId, id, input.tags);
  await reindexMemory(ctx.env, session.userId, id);
  await enqueueJob(ctx.env, session.userId, 'embed_memory', id);
  await enqueueJob(ctx.env, session.userId, 'extract_memory', id);
  await audit(ctx.env, session.userId, 'memory.created', 'memory', id, { kind: input.kind });
  const row = await ctx.env.DB.prepare('SELECT * FROM memories WHERE id = ?').bind(id).first<MemoryRow>();
  return json({ memory: toMemoryDto(row!, input.tags, []) }, { status: 201 });
}

export async function getMemory(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const id = ctx.params.id;
  const row = await ctx.env.DB.prepare('SELECT * FROM memories WHERE id = ? AND user_id = ?')
    .bind(id, session.userId)
    .first<MemoryRow>();
  if (!row) throw new HttpError(404, 'الذاكرة غير موجودة', 'not_found');
  const [tags, attachments] = await Promise.all([
    tagsFor(ctx.env, session.userId, [id]),
    attachmentsFor(ctx.env, session.userId, [id]),
  ]);
  const entities = await ctx.env.DB.prepare(
    'SELECT id, type, value, source, confidence FROM entities WHERE memory_id = ? AND user_id = ? ORDER BY type ASC, value ASC',
  )
    .bind(id, session.userId)
    .all<{ id: string; type: string; value: string; source: string; confidence: number }>();
  const relations = await ctx.env.DB.prepare(
    `SELECT r.id, r.kind, r.note, r.to_memory_id, m.title FROM memory_relations r
     JOIN memories m ON m.id = r.to_memory_id
     WHERE r.from_memory_id = ? AND r.user_id = ? AND m.deleted_at IS NULL`,
  )
    .bind(id, session.userId)
    .all<{ id: string; kind: string; note: string | null; to_memory_id: string; title: string }>();
  const transcripts = await ctx.env.DB.prepare(
    `SELECT t.id, t.attachment_id, t.status, t.text, t.segments, t.model, t.language, t.updated_at
     FROM transcripts t JOIN attachments a ON a.id = t.attachment_id
     WHERE a.memory_id = ? AND a.user_id = ?`,
  )
    .bind(id, session.userId)
    .all<{ id: string; attachment_id: string; status: string; text: string | null; segments: string | null; model: string; language: string | null; updated_at: string }>();
  return json({
    memory: toMemoryDto(row, tags.get(id) ?? [], attachments.get(id) ?? []),
    entities: (entities.results || []).map((e) => ({ id: e.id, type: e.type, value: e.value, source: e.source, confidence: e.confidence })),
    relations: (relations.results || []).map((r) => ({ id: r.id, kind: r.kind, note: r.note, toMemoryId: r.to_memory_id, title: r.title })),
    transcripts: (transcripts.results || []).map((t) => ({
      id: t.id,
      attachmentId: t.attachment_id,
      status: t.status,
      text: t.text,
      segments: t.segments ? JSON.parse(t.segments) : [],
      model: t.model,
      language: t.language,
      updatedAt: t.updated_at,
    })),
  });
}

export async function updateMemory(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const id = ctx.params.id;
  const existing = await ctx.env.DB.prepare('SELECT * FROM memories WHERE id = ? AND user_id = ?')
    .bind(id, session.userId)
    .first<MemoryRow>();
  if (!existing) throw new HttpError(404, 'الذاكرة غير موجودة', 'not_found');
  const body = await readJson<Record<string, unknown>>(ctx.req);
  const merged = {
    title: body.title ?? existing.title,
    content: body.content ?? existing.content,
    kind: body.kind ?? existing.kind,
    category: body.category ?? existing.category,
    sourceUrl: body.sourceUrl === undefined ? existing.source_url : body.sourceUrl,
    occurredAt: body.occurredAt === undefined ? existing.occurred_at : body.occurredAt,
    occurredPrecision: body.occurredPrecision === undefined ? existing.occurred_precision : body.occurredPrecision,
    tags: body.tags,
    pinned: body.pinned === undefined ? existing.pinned === 1 : body.pinned,
    favorite: body.favorite === undefined ? existing.favorite === 1 : body.favorite,
  };
  const input = validateMemoryInput(merged as Record<string, unknown>);
  const now = new Date().toISOString();
  await ctx.env.DB.prepare(
    `UPDATE memories SET title = ?, content = ?, kind = ?, category = ?, source_url = ?, occurred_at = ?, occurred_precision = ?,
       pinned = ?, favorite = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
  )
    .bind(
      input.title,
      input.content,
      input.kind,
      input.category,
      input.sourceUrl,
      input.occurredAt,
      input.occurredPrecision,
      input.pinned ? 1 : 0,
      input.favorite ? 1 : 0,
      now,
      id,
      session.userId,
    )
    .run();
  if (Array.isArray(body.tags)) await ensureTags(ctx.env, session.userId, id, input.tags);
  await reindexMemory(ctx.env, session.userId, id);
  await enqueueJob(ctx.env, session.userId, 'embed_memory', id);
  await enqueueJob(ctx.env, session.userId, 'extract_memory', id);
  await audit(ctx.env, session.userId, 'memory.updated', 'memory', id, {});
  const row = await ctx.env.DB.prepare('SELECT * FROM memories WHERE id = ?').bind(id).first<MemoryRow>();
  const tags = await tagsFor(ctx.env, session.userId, [id]);
  return json({ memory: toMemoryDto(row!, tags.get(id) ?? [], []) });
}

export async function archiveMemory(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const id = ctx.params.id;
  const archive = ctx.url.searchParams.get('restore') !== '1';
  const now = new Date().toISOString();
  const result = await ctx.env.DB.prepare('UPDATE memories SET archived_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .bind(archive ? now : null, now, id, session.userId)
    .run();
  if ((result.meta?.changes ?? 0) === 0) throw new HttpError(404, 'الذاكرة غير موجودة', 'not_found');
  await audit(ctx.env, session.userId, archive ? 'memory.archived' : 'memory.restored', 'memory', id, {});
  return json({ ok: true, archived: archive });
}

export async function deleteMemory(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const id = ctx.params.id;
  const permanent = ctx.url.searchParams.get('permanent') === '1';
  const row = await ctx.env.DB.prepare('SELECT id FROM memories WHERE id = ? AND user_id = ?').bind(id, session.userId).first<{ id: string }>();
  if (!row) throw new HttpError(404, 'الذاكرة غير موجودة', 'not_found');
  if (!permanent) {
    await ctx.env.DB.prepare('UPDATE memories SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .bind(new Date().toISOString(), new Date().toISOString(), id, session.userId)
      .run();
    await audit(ctx.env, session.userId, 'memory.trashed', 'memory', id, {});
    return json({ ok: true, trashed: true });
  }
  const attachments = await ctx.env.DB.prepare('SELECT id, r2_key FROM attachments WHERE memory_id = ? AND user_id = ?')
    .bind(id, session.userId)
    .all<{ id: string; r2_key: string }>();
  const store = fileStore(ctx.env);
  for (const attachment of attachments.results || []) await store.delete(attachment.r2_key);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('DELETE FROM transcripts WHERE attachment_id IN (SELECT id FROM attachments WHERE memory_id = ? AND user_id = ?)').bind(id, session.userId),
    ctx.env.DB.prepare('DELETE FROM attachments WHERE memory_id = ? AND user_id = ?').bind(id, session.userId),
    ctx.env.DB.prepare('DELETE FROM memory_chunks WHERE memory_id = ? AND user_id = ?').bind(id, session.userId),
    ctx.env.DB.prepare('DELETE FROM entities WHERE memory_id = ? AND user_id = ?').bind(id, session.userId),
    ctx.env.DB.prepare('DELETE FROM memory_relations WHERE (from_memory_id = ? OR to_memory_id = ?) AND user_id = ?').bind(id, id, session.userId),
    ctx.env.DB.prepare('DELETE FROM memory_tags WHERE memory_id = ?').bind(id),
    ctx.env.DB.prepare('DELETE FROM memories_fts WHERE memory_id = ?').bind(id),
    ctx.env.DB.prepare("DELETE FROM processing_jobs WHERE target_id = ? AND user_id = ? AND status IN ('pending','running')").bind(id, session.userId),
    ctx.env.DB.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?').bind(id, session.userId),
  ]);
  await audit(ctx.env, session.userId, 'memory.deleted', 'memory', id, { attachments: attachments.results?.length ?? 0 });
  return json({ ok: true, deleted: true });
}

export async function restoreMemory(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const id = ctx.params.id;
  const result = await ctx.env.DB.prepare('UPDATE memories SET deleted_at = NULL, archived_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?')
    .bind(new Date().toISOString(), id, session.userId)
    .run();
  if ((result.meta?.changes ?? 0) === 0) throw new HttpError(404, 'الذاكرة غير موجودة', 'not_found');
  await reindexMemory(ctx.env, session.userId, id);
  await audit(ctx.env, session.userId, 'memory.undeleted', 'memory', id, {});
  return json({ ok: true, restored: true });
}

export async function createRelation(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const id = ctx.params.id;
  const body = await readJson<{ toMemoryId?: string; kind?: string; note?: string }>(ctx.req);
  const toId = String(body.toMemoryId ?? '');
  if (!toId || toId === id) throw new HttpError(400, 'اختر ذكرى أخرى للربط', 'invalid_relation');
  const target = await ctx.env.DB.prepare('SELECT id FROM memories WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .bind(toId, session.userId)
    .first<{ id: string }>();
  if (!target) throw new HttpError(404, 'الذاكرة الهدف غير موجودة', 'not_found');
  const existing = await ctx.env.DB.prepare('SELECT id FROM memory_relations WHERE from_memory_id = ? AND to_memory_id = ? AND user_id = ?')
    .bind(id, toId, session.userId)
    .first<{ id: string }>();
  if (existing) return json({ ok: true, relationId: existing.id, duplicate: true });
  const relationId = crypto.randomUUID();
  await ctx.env.DB.prepare(
    'INSERT INTO memory_relations (id, user_id, from_memory_id, to_memory_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(relationId, session.userId, id, toId, String(body.kind ?? 'related').slice(0, 30), String(body.note ?? '').slice(0, 300) || null, new Date().toISOString())
    .run();
  await audit(ctx.env, session.userId, 'memory.related', 'memory', id, { toId });
  return json({ ok: true, relationId }, { status: 201 });
}

export async function deleteRelation(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const result = await ctx.env.DB.prepare('DELETE FROM memory_relations WHERE id = ? AND user_id = ?')
    .bind(ctx.params.relationId, session.userId)
    .run();
  if ((result.meta?.changes ?? 0) === 0) throw new HttpError(404, 'الربط غير موجود', 'not_found');
  return json({ ok: true });
}
