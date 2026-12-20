import type { Env } from './env';
import { chunkText, embedTexts, extractEntities, paragraphsFromSegments, transcribeAudio } from './ai';
import { fileStore } from './lib/storage';
import { reindexMemory, buildMemoryText } from './indexing';
import { extractText, getDocumentProxy } from 'unpdf';

export type JobType = 'embed_memory' | 'extract_memory' | 'transcribe_attachment' | 'extract_document' | 'google_import';

export async function enqueueJob(
  env: Env,
  userId: string,
  type: JobType,
  targetId: string,
  idempotencyKey?: string,
): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO processing_jobs
      (id, user_id, type, target_id, status, attempts, max_attempts, run_after, created_at, updated_at, idempotency_key)
     VALUES (?, ?, ?, ?, 'pending', 0, 3, ?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), userId, type, targetId, now, now, now, idempotencyKey ?? `${type}:${targetId}:${Date.now()}`)
    .run();
}

async function setJobStatus(env: Env, jobId: string, status: string, error: string | null, attempts: number): Promise<void> {
  const now = new Date();
  const backoffMs = status === 'failed' ? Math.min(attempts * 60_000, 15 * 60_000) : 0;
  await env.DB.prepare('UPDATE processing_jobs SET status = ?, last_error = ?, attempts = ?, updated_at = ?, run_after = ? WHERE id = ?')
    .bind(status, error, attempts, now.toISOString(), new Date(now.getTime() + backoffMs).toISOString(), jobId)
    .run();
}

async function embedMemory(env: Env, userId: string, memoryId: string): Promise<void> {
  const text = await reindexMemory(env, userId, memoryId);
  if (!text) throw new Error('memory_not_found');
  const full = [text.title, text.content, text.tags, text.extra].filter(Boolean).join('\n\n');
  const chunks = chunkText(full);
  await env.DB.prepare('DELETE FROM memory_chunks WHERE memory_id = ? AND user_id = ?').bind(memoryId, userId).run();
  if (chunks.length === 0) {
    await env.DB.prepare("UPDATE memories SET ai_status = 'embedded' WHERE id = ? AND user_id = ?").bind(memoryId, userId).run();
    return;
  }
  const embedded = await embedTexts(env, chunks.map((chunk) => chunk.text));
  if (!embedded) throw new Error('embedding_provider_unavailable');
  const statements = chunks.map((chunk, index) =>
    env.DB.prepare(
      'INSERT INTO memory_chunks (id, user_id, memory_id, ord, text, start_offset, end_offset, embedding, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      crypto.randomUUID(),
      userId,
      memoryId,
      index,
      chunk.text,
      chunk.start,
      chunk.end,
      JSON.stringify(embedded.vectors[index]),
      embedded.model,
      new Date().toISOString(),
    ),
  );
  for (let i = 0; i < statements.length; i += 20) await env.DB.batch(statements.slice(i, i + 20));
  await env.DB.prepare("UPDATE memories SET ai_status = 'embedded' WHERE id = ? AND user_id = ?").bind(memoryId, userId).run();
}

async function extractMemory(env: Env, userId: string, memoryId: string): Promise<void> {
  const text = await buildMemoryText(env, userId, memoryId);
  if (!text) throw new Error('memory_not_found');
  const full = [text.title, text.content, text.extra].filter(Boolean).join('\n\n');
  const { entities, summary, model } = await extractEntities(env, full);
  await env.DB.prepare("DELETE FROM entities WHERE memory_id = ? AND user_id = ? AND source = 'ai'").bind(memoryId, userId).run();
  const now = new Date().toISOString();
  const statements = entities.map((entity) =>
    env.DB.prepare(
      'INSERT INTO entities (id, user_id, type, value, normalized, memory_id, attachment_id, confidence, source, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)',
    ).bind(crypto.randomUUID(), userId, entity.type, entity.value, entity.value.toLowerCase(), memoryId, 0.6, model, now),
  );
  for (let i = 0; i < statements.length; i += 20) await env.DB.batch(statements.slice(i, i + 20));
  await env.DB.prepare("UPDATE memories SET summary = ?, ai_status = 'extracted', updated_at = updated_at WHERE id = ? AND user_id = ?")
    .bind(summary, memoryId, userId)
    .run();
}

async function transcribeAttachment(env: Env, userId: string, attachmentId: string): Promise<void> {
  const attachment = await env.DB.prepare(
    'SELECT id, memory_id, r2_key, mime, filename FROM attachments WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
  )
    .bind(attachmentId, userId)
    .first<{ id: string; memory_id: string; r2_key: string; mime: string; filename: string }>();
  if (!attachment) throw new Error('attachment_not_found');
  const bytes = await fileStore(env).get(attachment.r2_key);
  if (!bytes) throw new Error('file_missing');
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO transcripts (id, user_id, attachment_id, language, provider, model, status, text, segments, created_at, updated_at)
     VALUES (?, ?, ?, NULL, 'workers-ai', ?, 'processing', NULL, NULL, ?, ?)
     ON CONFLICT(attachment_id) DO UPDATE SET status = 'processing', updated_at = excluded.updated_at`,
  )
    .bind(crypto.randomUUID(), userId, attachmentId, 'pending', now, now)
    .run();
  const result = await transcribeAudio(env, bytes, attachment.mime);
  const paragraphs = result.segments.length > 0 ? paragraphsFromSegments(result.segments) : [];
  const segmentsJson = JSON.stringify(
    paragraphs.length > 0
      ? paragraphs.map((p) => ({ start: p.start, end: p.end, text: p.text }))
      : result.text.split(/\n{2,}/).filter(Boolean).map((text) => ({ start: null, end: null, text })),
  );
  await env.DB.prepare(
    `UPDATE transcripts SET status = 'done', text = ?, segments = ?, model = ?, language = ?, updated_at = ? WHERE attachment_id = ? AND user_id = ?`,
  )
    .bind(result.text, segmentsJson, result.model, result.language, new Date().toISOString(), attachmentId, userId)
    .run();
  await env.DB.prepare("UPDATE attachments SET extract_status = 'transcribed' WHERE id = ? AND user_id = ?").bind(attachmentId, userId).run();
  await reindexMemory(env, userId, attachment.memory_id);
  await enqueueJob(env, userId, 'embed_memory', attachment.memory_id, `embed:${attachment.memory_id}:${Date.now()}`);
  await enqueueJob(env, userId, 'extract_memory', attachment.memory_id, `extract:${attachment.memory_id}:${Date.now()}`);
}

async function extractDocument(env: Env, userId: string, attachmentId: string): Promise<void> {
  const attachment = await env.DB.prepare(
    'SELECT id, memory_id, r2_key, mime FROM attachments WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
  )
    .bind(attachmentId, userId)
    .first<{ id: string; memory_id: string; r2_key: string; mime: string }>();
  if (!attachment) throw new Error('attachment_not_found');
  const bytes = await fileStore(env).get(attachment.r2_key);
  if (!bytes) throw new Error('file_missing');
  let text = '';
  if (attachment.mime === 'application/pdf') {
    const pdf = await getDocumentProxy(bytes);
    const extracted = await extractText(pdf, { mergePages: true });
    text = Array.isArray(extracted.text) ? extracted.text.join('\n\n') : String(extracted.text || '');
  } else if (attachment.mime.startsWith('text/')) {
    text = new TextDecoder().decode(bytes);
  } else if (attachment.mime.includes('wordprocessingml')) {
    text = new TextDecoder().decode(bytes).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const cleaned = text.split('\u0000').join('').trim().slice(0, 400_000);
  await env.DB.prepare("UPDATE attachments SET text_extract = ?, extract_status = ? WHERE id = ? AND user_id = ?")
    .bind(cleaned || null, cleaned ? 'extracted' : 'unsupported', attachmentId, userId)
    .run();
  if (cleaned) {
    await reindexMemory(env, userId, attachment.memory_id);
    await enqueueJob(env, userId, 'embed_memory', attachment.memory_id, `embed:${attachment.memory_id}:${Date.now()}`);
    await enqueueJob(env, userId, 'extract_memory', attachment.memory_id, `extract:${attachment.memory_id}:${Date.now()}`);
  }
}

export async function runJob(env: Env, type: string, userId: string, targetId: string): Promise<void> {
  switch (type) {
    case 'embed_memory':
      return embedMemory(env, userId, targetId);
    case 'extract_memory':
      return extractMemory(env, userId, targetId);
    case 'transcribe_attachment':
      return transcribeAttachment(env, userId, targetId);
    case 'extract_document':
      return extractDocument(env, userId, targetId);
    case 'google_import': {
      // Keep working through batches in this invocation instead of waiting for the
      // next cron tick between them; the run row is the progress record either way.
      const { processImportBatch } = await import('./google/import');
      const deadline = Date.now() + 20_000;
      for (let round = 0; round < 12; round += 1) {
        const result = await processImportBatch(env, userId, targetId);
        if (result.done || Date.now() > deadline) return;
      }
      return;
    }
    default:
      throw new Error(`unknown_job_type:${type}`);
  }
}

export interface DrainResult {
  processed: number;
  failed: number;
  pending: number;
}

export async function drainJobs(env: Env, limit = 3): Promise<DrainResult> {
  const now = new Date().toISOString();
  const { results } = await env.DB.prepare(
    `SELECT id, user_id, type, target_id, attempts, max_attempts FROM processing_jobs
     WHERE status = 'pending' AND run_after <= ? ORDER BY created_at ASC LIMIT ?`,
  )
    .bind(now, limit)
    .all<{ id: string; user_id: string; type: string; target_id: string; attempts: number; max_attempts: number }>();
  let processed = 0;
  let failed = 0;
  for (const job of results || []) {
    await setJobStatus(env, job.id, 'running', null, job.attempts);
    try {
      await runJob(env, job.type, job.user_id, job.target_id);
      await setJobStatus(env, job.id, 'done', null, job.attempts + 1);
      processed += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = job.attempts + 1;
      const status = attempts >= job.max_attempts ? 'failed' : 'pending';
      await setJobStatus(env, job.id, status, message.slice(0, 500), attempts);
      failed += 1;
      console.error('job_failed', job.type, message);
    }
  }
  const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM processing_jobs WHERE status IN ('pending','running')").first<{ n: number }>();
  return { processed, failed, pending: pending?.n ?? 0 };
}
