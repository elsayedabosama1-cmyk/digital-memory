import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { toHex } from '../lib/crypto';
import { sniffFile } from '../lib/validate';
import { fileStore } from '../lib/storage';
import { enqueueJob } from '../jobs';

const MAX_ITEMS_PER_RUN = 500;

function photosBase(env: Env): string {
  return env.GOOGLE_PHOTOS_BASE || 'https://photospicker.googleapis.com';
}

interface PickerSession {
  id: string;
  pickerUri?: string;
  mediaItemsSet?: boolean;
  expireTime?: string;
}

interface PickerMediaFile {
  baseUrl?: string;
  mimeType?: string;
  filename?: string;
  mediaFileMetadata?: { width?: number; height?: number; cameraMake?: string; cameraModel?: string };
}

interface PickerItem {
  id: string;
  type?: string;
  createTime?: string;
  mediaFile?: PickerMediaFile;
}

async function googleJson<T>(url: string, token: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` },
  });
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as T & { error?: { message?: string } }) : ({} as T);
  if (!response.ok) {
    const message = (payload as { error?: { message?: string } }).error?.message ?? `google ${response.status}`;
    throw new HttpError(response.status === 429 ? 429 : 502, `Google: ${message}`, response.status === 429 ? 'google_rate_limited' : 'google_api_failed');
  }
  return payload;
}

export async function createPickerSession(env: Env, accessToken: string): Promise<{ id: string; pickerUri: string }> {
  const session = await googleJson<PickerSession>(`${photosBase(env)}/v1/sessions`, accessToken, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  if (!session.id) throw new HttpError(502, 'Google لم يرجع جلسة اختيار', 'google_picker_failed');
  return { id: session.id, pickerUri: session.pickerUri ?? '' };
}

export async function pickerSessionState(env: Env, accessToken: string, sessionId: string): Promise<{ ready: boolean; expireTime: string | null }> {
  const session = await googleJson<PickerSession>(`${photosBase(env)}/v1/sessions/${encodeURIComponent(sessionId)}`, accessToken);
  return { ready: Boolean(session.mediaItemsSet), expireTime: session.expireTime ?? null };
}

async function listPickedItems(env: Env, accessToken: string, sessionId: string): Promise<PickerItem[]> {
  const items: PickerItem[] = [];
  let pageToken = '';
  for (let page = 0; page < 20; page += 1) {
    const params = new URLSearchParams({ sessionId, pageSize: '100' });
    if (pageToken) params.set('pageToken', pageToken);
    const payload = await googleJson<{ mediaItems?: PickerItem[]; nextPageToken?: string }>(
      `${photosBase(env)}/v1/mediaItems?${params.toString()}`,
      accessToken,
    );
    items.push(...(payload.mediaItems ?? []));
    pageToken = payload.nextPageToken ?? '';
    if (!pageToken || items.length >= MAX_ITEMS_PER_RUN) break;
  }
  return items.slice(0, MAX_ITEMS_PER_RUN);
}

async function downloadOriginal(accessToken: string, baseUrl: string): Promise<Uint8Array> {
  const response = await fetch(`${baseUrl}=d`, { headers: { authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new HttpError(502, `تعذر تنزيل الملف من Google (${response.status})`, 'google_download_failed');
  return new Uint8Array(await response.arrayBuffer());
}

function memoryTitleFor(item: PickerItem): string {
  const filename = item.mediaFile?.filename ?? '';
  const captured = item.createTime ? item.createTime.slice(0, 10) : '';
  if (filename) return filename.slice(0, 200);
  return captured ? `من Google Photos ${captured}` : 'من Google Photos';
}

async function recordSource(
  env: Env,
  userId: string,
  importedMediaId: string,
  accountId: string,
  item: PickerItem,
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO media_sources (id, user_id, imported_media_id, provider, account_id, source_id, source_url, filename, imported_at)
     VALUES (?, ?, ?, 'google_photos', ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      userId,
      importedMediaId,
      accountId,
      item.id,
      item.mediaFile?.baseUrl ? `${item.mediaFile.baseUrl}=d` : null,
      item.mediaFile?.filename ?? null,
      new Date().toISOString(),
    )
    .run();
}

export interface ImportSummary {
  seen: number;
  imported: number;
  duplicate: number;
  failed: number;
  lastError: string | null;
}

export async function runImport(
  env: Env,
  userId: string,
  accountId: string,
  accessToken: string,
  sessionId: string,
): Promise<{ runId: string; summary: ImportSummary }> {
  const runId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO google_import_runs (id, user_id, account_id, status, started_at) VALUES (?, ?, ?, 'running', ?)`,
  )
    .bind(runId, userId, accountId, startedAt)
    .run();
  const summary: ImportSummary = { seen: 0, imported: 0, duplicate: 0, failed: 0, lastError: null };
  try {
    const items = await listPickedItems(env, accessToken, sessionId);
    for (const item of items) {
      summary.seen += 1;
      try {
        const file = item.mediaFile ?? {};
        if (!file.baseUrl) throw new HttpError(422, 'ملف بدون رابط تنزيل', 'google_item_invalid');
        // Same provider item seen before: never download or store it twice, even if the
        // bytes Google returns for it changed (a re-encoded photo is still the same photo).
        const knownSource = await env.DB.prepare(
          "SELECT imported_media_id FROM media_sources WHERE provider = 'google_photos' AND account_id = ? AND source_id = ?",
        )
          .bind(accountId, item.id)
          .first<{ imported_media_id: string }>();
        if (knownSource) {
          summary.duplicate += 1;
          await env.DB.prepare(
            'UPDATE google_import_runs SET items_seen = ?, items_duplicate = ? WHERE id = ?',
          )
            .bind(summary.seen, summary.duplicate, runId)
            .run();
          continue;
        }
        const bytes = await downloadOriginal(accessToken, file.baseUrl);
        if (bytes.length === 0) throw new HttpError(422, 'ملف فارغ', 'empty_file');
        const sha256 = toHex(await crypto.subtle.digest('SHA-256', bytes));
        const existing = await env.DB.prepare(
          'SELECT id FROM imported_media WHERE user_id = ? AND sha256 = ?',
        )
          .bind(userId, sha256)
          .first<{ id: string }>();
        if (existing) {
          await recordSource(env, userId, existing.id, accountId, item);
          summary.duplicate += 1;
        } else {
          const filename = (file.filename ?? `${item.id}`).slice(0, 200);
          const sniffed = sniffFile(bytes, file.mimeType ?? '', filename);
          const memoryId = crypto.randomUUID();
          const now = new Date().toISOString();
          const capturedAt = item.createTime ?? null;
          await env.DB.prepare(
            `INSERT INTO memories (id, user_id, title, content, kind, category, occurred_at, occurred_precision, created_at, updated_at)
             VALUES (?, ?, ?, '', ?, 'استيراد', ?, 'day', ?, ?)`,
          )
            .bind(memoryId, userId, memoryTitleFor(item), sniffed.kind, capturedAt, now, now)
            .run();
          const attachmentId = crypto.randomUUID();
          const key = `u/${userId}/a/${attachmentId}`;
          await fileStore(env).put(key, bytes, sniffed.mime);
          await env.DB.prepare(
            `INSERT INTO attachments (id, user_id, memory_id, r2_key, filename, mime, size, checksum, kind, extract_status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'stored', ?)`,
          )
            .bind(attachmentId, userId, memoryId, key, filename, sniffed.mime, bytes.length, sha256, sniffed.kind, now)
            .run();
          const importedMediaId = crypto.randomUUID();
          await env.DB.prepare(
            `INSERT INTO imported_media (id, user_id, sha256, media_kind, mime, size, width, height, captured_at, attachment_id, memory_id, metadata_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
            .bind(
              importedMediaId,
              userId,
              sha256,
              sniffed.kind,
              sniffed.mime,
              bytes.length,
              file.mediaFileMetadata?.width ?? null,
              file.mediaFileMetadata?.height ?? null,
              capturedAt,
              attachmentId,
              memoryId,
              JSON.stringify(file.mediaFileMetadata ?? {}),
              now,
            )
            .run();
          await env.DB.prepare(
            `INSERT INTO media_enrichment (imported_media_id, attachment_id, ocr_status, origin_memory_id, updated_at)
             VALUES (?, ?, 'pending', ?, ?)`,
          )
            .bind(importedMediaId, attachmentId, memoryId, now)
            .run();
          await recordSource(env, userId, importedMediaId, accountId, item);
          if (sniffed.kind === 'audio') await enqueueJob(env, userId, 'transcribe_attachment', attachmentId, `transcribe:${attachmentId}`);
          summary.imported += 1;
        }
      } catch (err) {
        summary.failed += 1;
        summary.lastError = err instanceof Error ? err.message.slice(0, 300) : 'خطأ غير معروف';
      }
      await env.DB.prepare(
        'UPDATE google_import_runs SET items_seen = ?, items_imported = ?, items_duplicate = ?, items_failed = ?, last_error = ? WHERE id = ?',
      )
        .bind(summary.seen, summary.imported, summary.duplicate, summary.failed, summary.lastError, runId)
        .run();
    }
    await env.DB.prepare("UPDATE google_import_runs SET status = 'done', finished_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), runId)
      .run();
    return { runId, summary };
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 300) : 'خطأ غير معروف';
    await env.DB.prepare("UPDATE google_import_runs SET status = 'failed', finished_at = ?, last_error = ? WHERE id = ?")
      .bind(new Date().toISOString(), message, runId)
      .run();
    throw err;
  }
}
