import type { Ctx, Env } from '../env';
import { HttpError, json } from '../lib/http';
import { requireSession } from '../auth';
import { MAX_FILE_BYTES, sniffFile } from '../lib/validate';
import { audit } from '../lib/audit';
import { enqueueJob } from '../jobs';
import { fileStore } from '../lib/storage';
import { hmacBase64Url, sha256Hex, toHex } from '../lib/crypto';

const SIGNED_TTL_SECONDS = 600;

function contentDisposition(filename: string): string {
  return `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

async function loadAttachment(env: Env, userId: string, id: string) {
  return env.DB.prepare(
    'SELECT id, user_id, memory_id, r2_key, filename, mime, size, kind, extract_status FROM attachments WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
  )
    .bind(id, userId)
    .first<{ id: string; user_id: string; memory_id: string; r2_key: string; filename: string; mime: string; size: number; kind: string; extract_status: string | null }>();
}

export async function uploadAttachment(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const memoryId = ctx.params.id;
  const memory = await ctx.env.DB.prepare('SELECT id FROM memories WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .bind(memoryId, session.userId)
    .first<{ id: string }>();
  if (!memory) throw new HttpError(404, 'الذاكرة غير موجودة', 'not_found');
  const contentType = ctx.req.headers.get('content-type') ?? '';
  if (!contentType.includes('multipart/form-data')) throw new HttpError(415, 'الرفع يجب أن يكون multipart/form-data', 'unsupported_media_type');
  const declaredLength = Number(ctx.req.headers.get('content-length') ?? 0);
  if (declaredLength > MAX_FILE_BYTES + 1024 * 1024) throw new HttpError(413, 'حجم الملف يتجاوز 25 ميجابايت', 'payload_too_large');
  const form = await ctx.req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw new HttpError(400, 'لم يتم إرسال ملف', 'missing_file');
  if (file.size === 0) throw new HttpError(400, 'الملف فارغ', 'empty_file');
  if (file.size > MAX_FILE_BYTES) throw new HttpError(413, 'حجم الملف يتجاوز 25 ميجابايت', 'payload_too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffFile(bytes, file.type, file.name);
  const id = crypto.randomUUID();
  const key = `u/${session.userId}/a/${id}`;
  await fileStore(ctx.env).put(key, bytes, sniffed.mime);
  const checksum = toHex(await crypto.subtle.digest('SHA-256', bytes));
  const now = new Date().toISOString();
  await ctx.env.DB.prepare(
    `INSERT INTO attachments (id, user_id, memory_id, r2_key, filename, mime, size, checksum, kind, extract_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
  )
    .bind(id, session.userId, memoryId, key, file.name.slice(0, 200), sniffed.mime, bytes.length, checksum, sniffed.kind, now)
    .run();
  if (sniffed.kind === 'audio' || sniffed.kind === 'video') {
    if (sniffed.kind === 'audio') await enqueueJob(ctx.env, session.userId, 'transcribe_attachment', id, `transcribe:${id}`);
    else await ctx.env.DB.prepare("UPDATE attachments SET extract_status = 'unsupported_video' WHERE id = ?").bind(id).run();
  } else if (sniffed.kind === 'document') {
    await enqueueJob(ctx.env, session.userId, 'extract_document', id, `extract:${id}`);
  } else {
    await ctx.env.DB.prepare("UPDATE attachments SET extract_status = 'stored' WHERE id = ?").bind(id).run();
  }
  await audit(ctx.env, session.userId, 'attachment.uploaded', 'attachment', id, { kind: sniffed.kind, size: bytes.length });
  return json(
    {
      attachment: {
        id,
        filename: file.name,
        mime: sniffed.mime,
        size: bytes.length,
        kind: sniffed.kind,
        checksum,
        createdAt: now,
      },
    },
    { status: 201 },
  );
}

export async function listFiles(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const kind = ctx.url.searchParams.get('kind');
  const where = ['a.user_id = ?', 'a.deleted_at IS NULL'];
  const binds: unknown[] = [session.userId];
  if (kind) {
    where.push('a.kind = ?');
    binds.push(kind);
  }
  const { results } = await ctx.env.DB.prepare(
    `SELECT a.id, a.memory_id, a.filename, a.mime, a.size, a.kind, a.extract_status, a.created_at,
            m.title AS memory_title, t.status AS transcript_status
     FROM attachments a
     JOIN memories m ON m.id = a.memory_id
     LEFT JOIN transcripts t ON t.attachment_id = a.id
     WHERE ${where.join(' AND ')} ORDER BY a.created_at DESC LIMIT 200`,
  )
    .bind(...binds)
    .all<Record<string, unknown>>();
  const files = (results || []).map((row) => ({
    id: row.id,
    memoryId: row.memory_id,
    memoryTitle: row.memory_title,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    kind: row.kind,
    extractStatus: row.extract_status,
    transcriptStatus: row.transcript_status ?? null,
    createdAt: row.created_at,
  }));
  const totals = files.reduce(
    (acc, file) => {
      acc.count += 1;
      acc.bytes += Number(file.size ?? 0);
      return acc;
    },
    { count: 0, bytes: 0 },
  );
  return json({ files, totals, storageDriver: ctx.env.FILES ? 'r2' : 'd1' });
}

export async function downloadAttachment(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const attachment = await loadAttachment(ctx.env, session.userId, ctx.params.id);
  if (!attachment) throw new HttpError(404, 'الملف غير موجود', 'not_found');
  const bytes = await fileStore(ctx.env).get(attachment.r2_key);
  if (!bytes) throw new HttpError(404, 'الملف غير متوفر في التخزين', 'missing_blob');
  await audit(ctx.env, session.userId, 'attachment.downloaded', 'attachment', attachment.id, { via: 'session' });
  return new Response(bytes, {
    headers: {
      'content-type': attachment.mime,
      'content-length': String(bytes.length),
      'content-disposition': contentDisposition(attachment.filename),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export async function signedLink(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const attachment = await loadAttachment(ctx.env, session.userId, ctx.params.id);
  if (!attachment) throw new HttpError(404, 'الملف غير موجود', 'not_found');
  const exp = Math.floor(Date.now() / 1000) + SIGNED_TTL_SECONDS;
  const sig = await hmacBase64Url(ctx.env.SESSION_SECRET, `${attachment.id}:${exp}`);
  return json({
    url: `/api/attachments/${attachment.id}/raw?exp=${exp}&sig=${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    ttlSeconds: SIGNED_TTL_SECONDS,
  });
}

export async function rawAttachment(ctx: Ctx): Promise<Response> {
  const id = ctx.params.id;
  const exp = Number(ctx.url.searchParams.get('exp') ?? 0);
  const sig = ctx.url.searchParams.get('sig') ?? '';
  if (!exp || exp * 1000 < Date.now()) throw new HttpError(410, 'انتهت صلاحية الرابط', 'link_expired');
  const expected = await hmacBase64Url(ctx.env.SESSION_SECRET, `${id}:${exp}`);
  if (expected !== sig) throw new HttpError(403, 'توقيع الرابط غير صحيح', 'bad_signature');
  const row = await ctx.env.DB.prepare(
    'SELECT id, user_id, r2_key, filename, mime FROM attachments WHERE id = ? AND deleted_at IS NULL',
  )
    .bind(id)
    .first<{ id: string; user_id: string; r2_key: string; filename: string; mime: string }>();
  if (!row) throw new HttpError(404, 'الملف غير موجود', 'not_found');
  const bytes = await fileStore(ctx.env).get(row.r2_key);
  if (!bytes) throw new HttpError(404, 'الملف غير متوفر في التخزين', 'missing_blob');
  // Only inert media may render in the page. Everything else is a download, and every
  // response carries a locked-down CSP so a stored file can never run script.
  const inline = row.mime.startsWith('image/') || row.mime.startsWith('audio/') || row.mime.startsWith('video/');
  const safeMime = /^(image\/(png|jpeg|gif|webp|bmp|avif|heic)|audio\/(mpeg|mp4|ogg|wav|x-wav|webm|flac|aac)|video\/(mp4|webm|quicktime|x-msvideo|x-matroska|ogg)|application\/pdf|application\/vnd\.openxmlformats-officedocument\.[a-z.]+|application\/msword|application\/vnd\.ms-[a-z]+|text\/(plain|csv))$/.test(row.mime)
    ? row.mime
    : 'application/octet-stream';
  return new Response(bytes, {
    headers: {
      'content-type': safeMime,
      'content-length': String(bytes.length),
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
      'cache-control': 'private, max-age=60',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
      'cross-origin-resource-policy': 'same-origin',
    },
  });
}

export async function attachmentTranscript(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const attachment = await loadAttachment(ctx.env, session.userId, ctx.params.id);
  if (!attachment) throw new HttpError(404, 'الملف غير موجود', 'not_found');
  const row = await ctx.env.DB.prepare('SELECT * FROM transcripts WHERE attachment_id = ? AND user_id = ?')
    .bind(attachment.id, session.userId)
    .first<Record<string, unknown>>();
  if (!row) return json({ transcript: null, attachmentId: attachment.id });
  return json({
    transcript: {
      id: row.id,
      status: row.status,
      text: row.text,
      segments: row.segments ? JSON.parse(String(row.segments)) : [],
      model: row.model,
      language: row.language,
      updatedAt: row.updated_at,
    },
  });
}

export async function retryTranscription(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const attachment = await loadAttachment(ctx.env, session.userId, ctx.params.id);
  if (!attachment) throw new HttpError(404, 'الملف غير موجود', 'not_found');
  if (attachment.kind !== 'audio') throw new HttpError(400, 'التفريغ متاح للملفات الصوتية فقط', 'not_audio');
  await enqueueJob(ctx.env, session.userId, 'transcribe_attachment', attachment.id, `transcribe:${attachment.id}:${Date.now()}`);
  await audit(ctx.env, session.userId, 'transcription.queued', 'attachment', attachment.id, {});
  return json({ queued: true });
}

export async function retryExtraction(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const attachment = await loadAttachment(ctx.env, session.userId, ctx.params.id);
  if (!attachment) throw new HttpError(404, 'الملف غير موجود', 'not_found');
  await enqueueJob(ctx.env, session.userId, 'extract_document', attachment.id, `extract:${attachment.id}:${Date.now()}`);
  return json({ queued: true });
}

export async function deleteAttachment(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const attachment = await loadAttachment(ctx.env, session.userId, ctx.params.id);
  if (!attachment) throw new HttpError(404, 'الملف غير موجود', 'not_found');
  await fileStore(ctx.env).delete(attachment.r2_key);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('DELETE FROM transcripts WHERE attachment_id = ? AND user_id = ?').bind(attachment.id, session.userId),
    ctx.env.DB.prepare('DELETE FROM attachments WHERE id = ? AND user_id = ?').bind(attachment.id, session.userId),
  ]);
  await enqueueJob(ctx.env, session.userId, 'embed_memory', attachment.memory_id, `embed:${attachment.memory_id}:${Date.now()}`);
  await audit(ctx.env, session.userId, 'attachment.deleted', 'attachment', attachment.id, {});
  return json({ ok: true });
}

export async function attachmentChecksum(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const attachment = await loadAttachment(ctx.env, session.userId, ctx.params.id);
  if (!attachment) throw new HttpError(404, 'الملف غير موجود', 'not_found');
  const bytes = await fileStore(ctx.env).get(attachment.r2_key);
  if (!bytes) throw new HttpError(404, 'الملف غير متوفر', 'missing_blob');
  const checksum = toHex(await crypto.subtle.digest('SHA-256', bytes));
  return json({ id: attachment.id, checksum, size: bytes.length, filenameHash: await sha256Hex(attachment.filename) });
}
