import type { Ctx } from '../env';
import { HttpError, json, readJson } from '../lib/http';
import { requireSession } from '../auth';
import { drainJobs } from '../jobs';
import { audit } from '../lib/audit';
import { enqueueJob } from '../jobs';
import { reindexMemory } from '../indexing';
import { fileStore } from '../lib/storage';
import { base64ToBytes } from '../lib/crypto';
import { validateMemoryInput } from '../lib/validate';

export async function statsHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const userId = session.userId;
  const counts = await ctx.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM memories WHERE user_id = ? AND deleted_at IS NULL AND archived_at IS NULL) AS memories,
       (SELECT COUNT(*) FROM memories WHERE user_id = ? AND archived_at IS NOT NULL AND deleted_at IS NULL) AS archived,
       (SELECT COUNT(*) FROM memories WHERE user_id = ? AND favorite = 1 AND deleted_at IS NULL) AS favorites,
       (SELECT COUNT(*) FROM memories WHERE user_id = ? AND deleted_at IS NOT NULL) AS trashed,
       (SELECT COUNT(*) FROM attachments WHERE user_id = ? AND deleted_at IS NULL) AS attachments,
       (SELECT COALESCE(SUM(size), 0) FROM attachments WHERE user_id = ? AND deleted_at IS NULL) AS bytes,
       (SELECT COUNT(*) FROM transcripts WHERE user_id = ? AND status = 'done') AS transcripts,
       (SELECT COUNT(*) FROM entities WHERE user_id = ?) AS entities,
       (SELECT COUNT(*) FROM memory_relations WHERE user_id = ?) AS relations,
       (SELECT COUNT(*) FROM memory_chunks WHERE user_id = ?) AS chunks,
       (SELECT COUNT(*) FROM processing_jobs WHERE user_id = ? AND status IN ('pending','running')) AS pendingJobs,
       (SELECT COUNT(*) FROM processing_jobs WHERE user_id = ? AND status = 'failed') AS failedJobs`,
  )
    .bind(userId, userId, userId, userId, userId, userId, userId, userId, userId, userId, userId, userId)
    .first<Record<string, number>>();
  const categories = await ctx.env.DB.prepare(
    'SELECT category, COUNT(*) AS n FROM memories WHERE user_id = ? AND deleted_at IS NULL GROUP BY category ORDER BY n DESC',
  )
    .bind(userId)
    .all<{ category: string; n: number }>();
  const latest = await ctx.env.DB.prepare(
    'SELECT id, title, updated_at FROM memories WHERE user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 5',
  )
    .bind(userId)
    .all<{ id: string; title: string; updated_at: string }>();
  return json({
    counts,
    categories: categories.results || [],
    recent: latest.results || [],
    storageDriver: ctx.env.FILES ? 'r2' : 'd1',
  });
}

export async function timelineHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const limit = Math.min(Number(ctx.url.searchParams.get('limit') ?? 100), 300);
  const from = ctx.url.searchParams.get('from');
  const to = ctx.url.searchParams.get('to');
  const where = ['m.user_id = ?', 'm.deleted_at IS NULL'];
  const binds: unknown[] = [session.userId];
  if (from) {
    where.push('COALESCE(m.occurred_at, m.created_at) >= ?');
    binds.push(from);
  }
  if (to) {
    where.push('COALESCE(m.occurred_at, m.created_at) <= ?');
    binds.push(to);
  }
  const { results } = await ctx.env.DB.prepare(
    `SELECT m.id, m.title, m.kind, m.category, m.occurred_at, m.occurred_precision, m.created_at, m.summary,
            (SELECT COUNT(*) FROM entities e WHERE e.memory_id = m.id AND e.type IN ('decision','promise')) AS decisions
     FROM memories m WHERE ${where.join(' AND ')}
     ORDER BY COALESCE(m.occurred_at, m.created_at) DESC LIMIT ?`,
  )
    .bind(...binds, limit)
    .all<Record<string, unknown>>();
  const decisions = await ctx.env.DB.prepare(
    `SELECT e.id, e.type, e.value, e.memory_id, m.title, m.occurred_at, m.created_at
     FROM entities e JOIN memories m ON m.id = e.memory_id
     WHERE e.user_id = ? AND e.type IN ('decision','promise') AND m.deleted_at IS NULL
     ORDER BY COALESCE(m.occurred_at, m.created_at) DESC LIMIT 50`,
  )
    .bind(session.userId)
    .all<Record<string, unknown>>();
  const conflicts = await ctx.env.DB.prepare(
    `SELECT a.id AS entity_id, a.type, a.value, a.memory_id, a.created_at FROM entities a
     JOIN entities b ON a.user_id = b.user_id AND a.type = b.type AND a.value = b.value AND a.memory_id <> b.memory_id
     WHERE a.user_id = ? AND a.type = 'decision' GROUP BY a.id LIMIT 20`,
  )
    .bind(session.userId)
    .all<Record<string, unknown>>();
  return json({
    events: (results || []).map((row) => ({
      id: row.id,
      type: 'memory',
      title: row.title,
      kind: row.kind,
      category: row.category,
      occurredAt: row.occurred_at,
      occurredPrecision: row.occurred_precision,
      recordedAt: row.created_at,
      summary: row.summary,
      decisions: row.decisions,
    })),
    decisions: (decisions.results || []).map((row) => ({
      id: row.id,
      type: row.type,
      value: row.value,
      memoryId: row.memory_id,
      memoryTitle: row.title,
      occurredAt: row.occurred_at,
      recordedAt: row.created_at,
    })),
    possibleConflicts: (conflicts.results || []).map((row) => ({
      entityId: row.entity_id,
      type: row.type,
      value: row.value,
      memoryId: row.memory_id,
    })),
  });
}

export async function entitiesHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const type = ctx.url.searchParams.get('type');
  const where = ['e.user_id = ?'];
  const binds: unknown[] = [session.userId];
  if (type) {
    where.push('e.type = ?');
    binds.push(type);
  }
  const { results } = await ctx.env.DB.prepare(
    `SELECT e.id, e.type, e.value, e.memory_id, e.confidence, e.source, m.title
     FROM entities e JOIN memories m ON m.id = e.memory_id
     WHERE ${where.join(' AND ')} AND m.deleted_at IS NULL
     ORDER BY e.created_at DESC LIMIT 300`,
  )
    .bind(...binds)
    .all<Record<string, unknown>>();
  const grouped = await ctx.env.DB.prepare(
    'SELECT type, COUNT(*) AS n FROM entities WHERE user_id = ? GROUP BY type ORDER BY n DESC',
  )
    .bind(session.userId)
    .all<{ type: string; n: number }>();
  return json({
    entities: (results || []).map((row) => ({
      id: row.id,
      type: row.type,
      value: row.value,
      memoryId: row.memory_id,
      memoryTitle: row.title,
      confidence: row.confidence,
      source: row.source,
    })),
    counts: grouped.results || [],
  });
}

export async function jobsHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, type, target_id, status, attempts, max_attempts, last_error, created_at, updated_at
     FROM processing_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(session.userId)
    .all<Record<string, unknown>>();
  return json({
    jobs: (results || []).map((row) => ({
      id: row.id,
      type: row.type,
      targetId: row.target_id,
      status: row.status,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  });
}

export async function drainJobsHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const result = await drainJobs(ctx.env, 5);
  await audit(ctx.env, session.userId, 'jobs.drained', 'job', null, result as unknown as Record<string, unknown>);
  return json(result);
}

export async function auditHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const limit = Math.min(Number(ctx.url.searchParams.get('limit') ?? 50), 200);
  const { results } = await ctx.env.DB.prepare(
    'SELECT id, action, target_type, target_id, meta, created_at FROM audit_events WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
  )
    .bind(session.userId, limit)
    .all<Record<string, unknown>>();
  return json({
    events: (results || []).map((row) => ({
      id: row.id,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      meta: row.meta ? JSON.parse(String(row.meta)) : {},
      createdAt: row.created_at,
    })),
  });
}

export async function categoriesHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const categories = await ctx.env.DB.prepare(
    'SELECT category AS name, COUNT(*) AS n FROM memories WHERE user_id = ? AND deleted_at IS NULL GROUP BY category ORDER BY n DESC',
  )
    .bind(session.userId)
    .all<{ name: string; n: number }>();
  const tags = await ctx.env.DB.prepare(
    `SELECT t.name, COUNT(mt.memory_id) AS n FROM tags t LEFT JOIN memory_tags mt ON mt.tag_id = t.id
     WHERE t.user_id = ? GROUP BY t.name ORDER BY n DESC LIMIT 100`,
  )
    .bind(session.userId)
    .all<{ name: string; n: number }>();
  return json({ categories: categories.results || [], tags: tags.results || [] });
}

interface BackupMemory {
  id: string;
  title?: string;
  content?: string;
  kind?: string;
  category?: string;
  sourceUrl?: string | null;
  occurredAt?: string | null;
  occurredPrecision?: string | null;
  createdAt?: string;
  updatedAt?: string;
  archivedAt?: string | null;
  pinned?: boolean;
  favorite?: boolean;
  tags?: string[];
}

interface BackupAttachment {
  memoryId: string;
  filename: string;
  mime: string;
  size?: number;
  kind?: string;
  dataBase64?: string;
}

export async function exportBackup(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const includeFiles = ctx.url.searchParams.get('files') === '1';
  const userId = session.userId;
  const memories = await ctx.env.DB.prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY created_at ASC').bind(userId).all<Record<string, unknown>>();
  const tags = await ctx.env.DB.prepare(
    'SELECT mt.memory_id, t.name FROM memory_tags mt JOIN tags t ON t.id = mt.tag_id WHERE t.user_id = ?',
  ).bind(userId).all<{ memory_id: string; name: string }>();
  const attachments = await ctx.env.DB.prepare(
    'SELECT id, memory_id, r2_key, filename, mime, size, kind, checksum, extract_status, created_at FROM attachments WHERE user_id = ? AND deleted_at IS NULL',
  ).bind(userId).all<Record<string, unknown>>();
  const transcripts = await ctx.env.DB.prepare(
    `SELECT t.attachment_id, t.status, t.text, t.segments, t.model, t.language FROM transcripts t
     JOIN attachments a ON a.id = t.attachment_id WHERE a.user_id = ?`,
  ).bind(userId).all<Record<string, unknown>>();
  const entities = await ctx.env.DB.prepare(
    'SELECT memory_id, type, value, confidence, source FROM entities WHERE user_id = ?',
  ).bind(userId).all<Record<string, unknown>>();
  const relations = await ctx.env.DB.prepare(
    'SELECT from_memory_id, to_memory_id, kind, note FROM memory_relations WHERE user_id = ?',
  ).bind(userId).all<Record<string, unknown>>();
  const tagMap = new Map<string, string[]>();
  for (const row of tags.results || []) {
    const list = tagMap.get(row.memory_id) ?? [];
    list.push(row.name);
    tagMap.set(row.memory_id, list);
  }
  const files: Array<Record<string, unknown>> = [];
  if (includeFiles) {
    const store = fileStore(ctx.env);
    let budget = 40 * 1024 * 1024;
    for (const row of attachments.results || []) {
      const size = Number(row.size ?? 0);
      if (size > budget) continue;
      const bytes = await store.get(String(row.r2_key));
      if (!bytes) continue;
      budget -= bytes.length;
      files.push({
        attachmentId: row.id,
        memoryId: row.memory_id,
        filename: row.filename,
        mime: row.mime,
        size: bytes.length,
        dataBase64: btoa(
          (() => {
            let out = '';
            for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return out;
          })(),
        ),
      });
    }
  }
  await audit(ctx.env, userId, 'backup.exported', 'user', userId, { memories: memories.results?.length ?? 0, withFiles: includeFiles });
  return json({
    version: 2,
    app: 'digital-memory',
    exportedAt: new Date().toISOString(),
    user: { id: userId, name: session.userName },
    memories: (memories.results || []).map((row) => ({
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
      tags: tagMap.get(String(row.id)) ?? [],
    })),
    attachments: (attachments.results || []).map((row) => ({
      id: row.id,
      memoryId: row.memory_id,
      filename: row.filename,
      mime: row.mime,
      size: row.size,
      kind: row.kind,
      checksum: row.checksum,
      extractStatus: row.extract_status,
      createdAt: row.created_at,
    })),
    transcripts: transcripts.results || [],
    entities: entities.results || [],
    relations: relations.results || [],
    files,
  });
}

export async function importBackup(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const body = await readJson<{ version?: number; memories?: BackupMemory[]; files?: BackupAttachment[] }>(ctx.req);
  if (!Array.isArray(body.memories)) throw new HttpError(400, 'الملف لا يحتوي على قائمة ذكريات صالحة', 'invalid_backup');
  const report = { created: 0, updated: 0, skipped: 0, files: 0, errors: [] as string[] };
  const store = fileStore(ctx.env);
  for (const item of body.memories.slice(0, 5000)) {
    try {
      const input = validateMemoryInput({
        title: item.title,
        content: item.content,
        kind: item.kind,
        category: item.category,
        sourceUrl: item.sourceUrl ?? null,
        occurredAt: item.occurredAt ?? null,
        occurredPrecision: item.occurredPrecision ?? null,
        tags: item.tags ?? [],
        pinned: item.pinned === true,
        favorite: item.favorite === true,
      });
      const importKey = String(item.id ?? '').slice(0, 100);
      if (!importKey) {
        report.skipped += 1;
        continue;
      }
      const existing = await ctx.env.DB.prepare('SELECT id FROM memories WHERE user_id = ? AND (import_key = ? OR id = ?)')
        .bind(session.userId, importKey, importKey)
        .first<{ id: string }>();
      const now = new Date().toISOString();
      const memoryId = existing?.id ?? importKey;
      if (existing) {
        await ctx.env.DB.prepare(
          `UPDATE memories SET title = ?, content = ?, kind = ?, category = ?, source_url = ?, occurred_at = ?,
             occurred_precision = ?, archived_at = ?, pinned = ?, favorite = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
        )
          .bind(
            input.title,
            input.content,
            input.kind,
            input.category,
            input.sourceUrl,
            input.occurredAt ?? now,
            input.occurredPrecision ?? 'day',
            item.archivedAt ?? null,
            input.pinned ? 1 : 0,
            input.favorite ? 1 : 0,
            now,
            memoryId,
            session.userId,
          )
          .run();
        report.updated += 1;
      } else {
        await ctx.env.DB.prepare(
          `INSERT INTO memories (id, user_id, title, content, kind, category, source_url, occurred_at, occurred_precision,
             created_at, updated_at, archived_at, pinned, favorite, import_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            memoryId,
            session.userId,
            input.title,
            input.content,
            input.kind,
            input.category,
            input.sourceUrl,
            input.occurredAt ?? item.createdAt ?? now,
            input.occurredPrecision ?? 'day',
            item.createdAt ?? now,
            now,
            item.archivedAt ?? null,
            input.pinned ? 1 : 0,
            input.favorite ? 1 : 0,
            importKey,
          )
          .run();
        report.created += 1;
      }
      await ctx.env.DB.prepare('DELETE FROM memory_tags WHERE memory_id = ?').bind(memoryId).run();
      for (const name of input.tags) {
        const tag = await ctx.env.DB.prepare('SELECT id FROM tags WHERE user_id = ? AND name = ?').bind(session.userId, name).first<{ id: string }>();
        const tagId = tag?.id ?? crypto.randomUUID();
        if (!tag) {
          await ctx.env.DB.prepare('INSERT INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)')
            .bind(tagId, session.userId, name, now)
            .run();
        }
        await ctx.env.DB.prepare('INSERT OR IGNORE INTO memory_tags (memory_id, tag_id) VALUES (?, ?)').bind(memoryId, tagId).run();
      }
      await reindexMemory(ctx.env, session.userId, memoryId);
      await enqueueJob(ctx.env, session.userId, 'embed_memory', memoryId, `embed:${memoryId}:${now}`);
    } catch (err) {
      report.errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  for (const file of (body.files || []).slice(0, 200)) {
    try {
      if (!file.dataBase64 || !file.memoryId) continue;
      const target = await ctx.env.DB.prepare('SELECT id FROM memories WHERE user_id = ? AND (import_key = ? OR id = ?)')
        .bind(session.userId, String(file.memoryId).slice(0, 100), String(file.memoryId).slice(0, 100))
        .first<{ id: string }>();
      if (!target) {
        report.errors.push(`file_without_memory:${file.filename}`);
        continue;
      }
      const bytes = base64ToBytes(file.dataBase64);
      if (bytes.length > 25 * 1024 * 1024) {
        report.errors.push(`file_too_large:${file.filename}`);
        continue;
      }
      const attachmentId = crypto.randomUUID();
      const key = `u/${session.userId}/a/${attachmentId}`;
      await store.put(key, bytes, file.mime);
      await ctx.env.DB.prepare(
        `INSERT INTO attachments (id, user_id, memory_id, r2_key, filename, mime, size, checksum, kind, extract_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'restored', ?)`,
      )
        .bind(attachmentId, session.userId, target.id, key, file.filename.slice(0, 200), file.mime, bytes.length, '', file.kind ?? 'document', new Date().toISOString())
        .run();
      report.files += 1;
    } catch (err) {
      report.errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  await audit(ctx.env, session.userId, 'backup.imported', 'user', session.userId, report as unknown as Record<string, unknown>);
  return json({ report });
}

export async function wipeHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const body = await readJson<{ confirm?: string }>(ctx.req);
  if (body.confirm !== 'حذف كل البيانات') throw new HttpError(400, 'أكد الحذف بعبارة: حذف كل البيانات', 'confirm_required');
  const userId = session.userId;
  const attachments = await ctx.env.DB.prepare('SELECT r2_key FROM attachments WHERE user_id = ?').bind(userId).all<{ r2_key: string }>();
  const store = fileStore(ctx.env);
  for (const row of attachments.results || []) await store.delete(row.r2_key);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('DELETE FROM media_enrichment WHERE attachment_id IN (SELECT id FROM attachments WHERE user_id = ?)').bind(userId),
    ctx.env.DB.prepare('DELETE FROM media_sources WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM imported_media WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM google_import_runs WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM transcripts WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM attachments WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM memory_chunks WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM entities WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM memory_relations WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM memory_tags WHERE memory_id IN (SELECT id FROM memories WHERE user_id = ?)').bind(userId),
    ctx.env.DB.prepare('DELETE FROM tags WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM memories_fts WHERE memory_id IN (SELECT id FROM memories WHERE user_id = ?)').bind(userId),
    ctx.env.DB.prepare('DELETE FROM processing_jobs WHERE user_id = ?').bind(userId),
    ctx.env.DB.prepare('DELETE FROM memories WHERE user_id = ?').bind(userId),
  ]);
  await audit(ctx.env, userId, 'data.wiped', 'user', userId, {});
  return json({ ok: true, wiped: true });
}
