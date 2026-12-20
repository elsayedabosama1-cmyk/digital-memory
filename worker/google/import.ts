import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { toHex } from '../lib/crypto';
import { sniffFile } from '../lib/validate';
import { fileStore } from '../lib/storage';
import { enqueueJob } from '../jobs';
import { accountAccessToken } from './oauth';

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
    if (response.status === 403 && /insufficient|scope/i.test(message)) {
      throw new HttpError(403, 'إذن هذا الحساب لا يشمل صور Google. ألغِ الربط ثم أعد الربط ليطلب الإذن من جديد', 'google_scope_missing');
    }
    if (response.status === 401) {
      throw new HttpError(401, 'انتهت صلاحية ربط Google لهذا الحساب. أعد الربط', 'google_refresh_failed');
    }
    throw new HttpError(response.status === 429 ? 429 : 502, response.status === 429 ? 'Google يطلب التمهّل. أعد المحاولة بعد قليل' : 'تعذر إكمال الطلب مع Google. أعد المحاولة', response.status === 429 ? 'google_rate_limited' : 'google_api_failed');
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

async function downloadOriginal(accessToken: string, baseUrl: string, isVideo: boolean): Promise<Uint8Array> {
  // Google serves the still image for =d and the video itself for =dv.
  const response = await fetch(`${baseUrl}=${isVideo ? 'dv' : 'd'}`, { headers: { authorization: `Bearer ${accessToken}` } });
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

const BATCH_SIZE = 12;

interface RunRow {
  id: string;
  user_id: string;
  account_id: string;
  status: string;
  session_id: string | null;
  mode: string;
  items_done: number;
  items_seen: number;
  items_imported: number;
  items_duplicate: number;
  items_failed: number;
  last_error: string | null;
}

async function loadRun(env: Env, userId: string, runId: string): Promise<RunRow | null> {
  return env.DB.prepare(
    `SELECT id, user_id, account_id, status, session_id, mode, items_done, items_seen, items_imported, items_duplicate, items_failed, last_error
     FROM google_import_runs WHERE id = ? AND user_id = ?`,
  )
    .bind(runId, userId)
    .first<RunRow>();
}

export type ImportMode = 'archive' | 'dedupe';

export async function startImportRun(
  env: Env,
  userId: string,
  accountId: string,
  sessionId: string,
  mode: ImportMode = 'archive',
): Promise<string> {
  const runId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO google_import_runs (id, user_id, account_id, status, started_at, session_id, mode)
     VALUES (?, ?, ?, 'running', ?, ?, ?)`,
  )
    .bind(runId, userId, accountId, new Date().toISOString(), sessionId, mode)
    .run();
  await enqueueJob(env, userId, 'google_import', runId, `google_import:${runId}`);
  return runId;
}

function summaryOf(run: RunRow): ImportSummary {
  return {
    seen: run.items_seen,
    imported: run.items_imported,
    duplicate: run.items_duplicate,
    failed: run.items_failed,
    lastError: run.last_error,
  };
}

/**
 * Processes the next slice of one import run. Bounded on purpose: a whole library
 * would not fit in a single Worker request, so the job re-enqueues itself until the
 * run is finished, and every file's progress is visible in the run row meanwhile.
 */
export async function processImportBatch(
  env: Env,
  userId: string,
  runId: string,
): Promise<{ done: boolean; summary: ImportSummary }> {
  const run = await loadRun(env, userId, runId);
  if (!run) throw new Error('import_run_not_found');
  if (run.status !== 'running') return { done: true, summary: summaryOf(run) };
  if (!run.session_id) throw new Error('import_session_missing');

  const accessToken = await accountAccessToken(env, run.account_id, userId);
  const items = await listPickedItems(env, accessToken, run.session_id);
  const start = run.items_done;
  const slice = items.slice(start, start + BATCH_SIZE);
  const summary = summaryOf(run);

  for (const item of slice) {
    summary.seen += 1;
    try {
      const file = item.mediaFile ?? {};
      if (!file.baseUrl) throw new HttpError(422, 'ملف بدون رابط تنزيل', 'google_item_invalid');
      const knownSource = await env.DB.prepare(
        "SELECT imported_media_id FROM media_sources WHERE provider = 'google_photos' AND account_id = ? AND source_id = ?",
      )
        .bind(run.account_id, item.id)
        .first<{ imported_media_id: string }>();
      if (knownSource) {
        summary.duplicate += 1;
      } else {
        const bytes = await downloadOriginal(accessToken, file.baseUrl, item.type === 'VIDEO');
        if (bytes.length === 0) throw new HttpError(422, 'ملف فارغ', 'empty_file');
        const sha256 = toHex(await crypto.subtle.digest('SHA-256', bytes));
        const existing = await env.DB.prepare('SELECT id FROM imported_media WHERE user_id = ? AND sha256 = ?')
          .bind(userId, sha256)
          .first<{ id: string }>();
        if (existing) {
          await recordSource(env, userId, existing.id, run.account_id, item);
          summary.duplicate += 1;
        } else if (run.mode === 'dedupe') {
          // Dedupe mode keeps the fingerprint and the facts, never the bytes: cleaning
          // duplicates does not need a second copy of the photo.
          const now = new Date().toISOString();
          const importedMediaId = crypto.randomUUID();
          await env.DB.prepare(
            `INSERT INTO imported_media (id, user_id, sha256, media_kind, mime, size, width, height, captured_at, metadata_json, created_at, dedupe_only)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          )
            .bind(
              importedMediaId,
              userId,
              sha256,
              file.mimeType?.startsWith('video') ? 'video' : 'image',
              file.mimeType ?? 'application/octet-stream',
              bytes.length,
              file.mediaFileMetadata?.width ?? null,
              file.mediaFileMetadata?.height ?? null,
              item.createTime ?? null,
              JSON.stringify({ type: item.type ?? null, createTime: item.createTime ?? null, ...(file.mediaFileMetadata ?? {}) }),
              now,
            )
            .run();
          await recordSource(env, userId, importedMediaId, run.account_id, item);
          summary.imported += 1;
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
              JSON.stringify({ type: item.type ?? null, createTime: item.createTime ?? null, ...(file.mediaFileMetadata ?? {}) }),
              now,
            )
            .run();
          await env.DB.prepare(
            `INSERT INTO media_enrichment (imported_media_id, attachment_id, ocr_status, origin_memory_id, updated_at)
             VALUES (?, ?, 'pending', ?, ?)`,
          )
            .bind(importedMediaId, attachmentId, memoryId, now)
            .run();
          await recordSource(env, userId, importedMediaId, run.account_id, item);
          if (sniffed.kind === 'audio') await enqueueJob(env, userId, 'transcribe_attachment', attachmentId, `transcribe:${attachmentId}`);
          summary.imported += 1;
        }
      }
    } catch (err) {
      summary.failed += 1;
      summary.lastError = err instanceof Error ? err.message.slice(0, 300) : 'خطأ غير معروف';
    }
    // Persist progress per file: the app polls this row while he watches.
    await env.DB.prepare(
      'UPDATE google_import_runs SET items_seen = ?, items_imported = ?, items_duplicate = ?, items_failed = ?, last_error = ? WHERE id = ?',
    )
      .bind(summary.seen, summary.imported, summary.duplicate, summary.failed, summary.lastError, runId)
      .run();
  }

  const done = start + slice.length >= items.length;
  const itemsDone = start + slice.length;
  await env.DB.prepare(
    `UPDATE google_import_runs SET items_seen = ?, items_imported = ?, items_duplicate = ?, items_failed = ?,
       last_error = ?, items_done = ?, status = ?, finished_at = ? WHERE id = ?`,
  )
    .bind(
      summary.seen,
      summary.imported,
      summary.duplicate,
      summary.failed,
      summary.lastError,
      itemsDone,
      done ? 'done' : 'running',
      done ? new Date().toISOString() : null,
      runId,
    )
    .run();
  if (!done) await enqueueJob(env, userId, 'google_import', runId, `google_import:${runId}:${itemsDone}`);
  return { done, summary };
}

export async function runImportSync(
  env: Env,
  userId: string,
  accountId: string,
  sessionId: string,
  mode: ImportMode = 'archive',
): Promise<{ runId: string; summary: ImportSummary }> {
  const runId = await startImportRun(env, userId, accountId, sessionId, mode);
  let result = await processImportBatch(env, userId, runId);
  let guard = 0;
  while (!result.done && guard < 60) {
    result = await processImportBatch(env, userId, runId);
    guard += 1;
  }
  return { runId, summary: result.summary };
}
