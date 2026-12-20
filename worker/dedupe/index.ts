import type { Env } from '../env';

export interface GroupRow {
  id: string;
  kind: string;
  confidence: number;
  item_count: number;
  total_bytes: number;
  reclaimable_bytes: number;
  survivor_media_id: string | null;
  survivor_reason: string | null;
}

interface MediaRow {
  id: string;
  sha256: string;
  size: number;
  width: number | null;
  height: number | null;
  captured_at: string | null;
}

interface SourceRow {
  imported_media_id: string;
  account_id: string | null;
  account_email: string | null;
  filename: string | null;
  imported_at: string;
}

interface GroupItem {
  key: string;
  mediaId: string;
  accountId: string | null;
  accountEmail: string | null;
  filename: string | null;
  width: number | null;
  height: number | null;
  size: number;
  capturedAt: string | null;
  sha256: string;
}

const EXACT_CONFIDENCE = 1;
const PREFILTER_CONFIDENCE = 0.85;
/** Two files can be the same photo re-encoded at a slightly different size. */
const DIMENSION_TOLERANCE = 0.02;

const REASON_EXACT = 'ملف متطابق تماماً (بصمة SHA-256 واحدة). نُبقي أقدم نسخة مستوردة';
const REASON_PREFILTER = 'نفس ثانية التصوير وأبعاد متقاربة جداً. نُبقي أعلى دقة، ثم أقدم تاريخ، ثم أكبر حجم';

function resolution(item: { width: number | null; height: number | null }): number {
  return (item.width ?? 0) * (item.height ?? 0);
}

function closeEnough(a: MediaRow, b: MediaRow): boolean {
  if (!a.width || !a.height || !b.width || !b.height) return false;
  const ratio = (x: number, y: number) => Math.abs(x - y) / Math.max(x, y);
  return ratio(a.width, b.width) <= DIMENSION_TOLERANCE && ratio(a.height, b.height) <= DIMENSION_TOLERANCE;
}

function sortSurvivorFirst(items: GroupItem[]): GroupItem[] {
  return [...items].sort((a, b) => {
    const byResolution = resolution(b) - resolution(a);
    if (byResolution !== 0) return byResolution;
    const aTime = a.capturedAt ? Date.parse(a.capturedAt) : Number.POSITIVE_INFINITY;
    const bTime = b.capturedAt ? Date.parse(b.capturedAt) : Number.POSITIVE_INFINITY;
    if (aTime !== bTime) return aTime - bTime;
    return b.size - a.size;
  });
}

async function insertGroup(
  env: Env,
  userId: string,
  kind: string,
  confidence: number,
  reason: string,
  items: GroupItem[],
  survivor: GroupItem,
): Promise<void> {
  if (items.length < 2) return;
  const totalBytes = items.reduce((sum, item) => sum + (item.size ?? 0), 0);
  const reclaimable = totalBytes - (survivor.size ?? 0);
  const groupId = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO duplicate_groups (id, user_id, kind, confidence, item_count, total_bytes, reclaimable_bytes, survivor_media_id, survivor_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(groupId, userId, kind, confidence, items.length, totalBytes, reclaimable, survivor.mediaId, reason, now)
    .run();
  const statements = items.map((item) =>
    env.DB.prepare(
      `INSERT OR IGNORE INTO duplicate_group_items
        (group_id, item_key, imported_media_id, account_id, account_email, filename, width, height, size, captured_at, sha256, is_survivor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      groupId,
      item.key,
      item.mediaId,
      item.accountId,
      item.accountEmail,
      item.filename,
      item.width,
      item.height,
      item.size,
      item.capturedAt,
      item.sha256,
      item.key === survivor.key ? 1 : 0,
    ),
  );
  for (let i = 0; i < statements.length; i += 20) await env.DB.batch(statements.slice(i, i + 20));
}

async function loadMedia(env: Env, userId: string): Promise<MediaRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT id, sha256, size, width, height, captured_at FROM imported_media WHERE user_id = ?',
  )
    .bind(userId)
    .all<MediaRow>();
  return results ?? [];
}

async function loadSources(env: Env, userId: string): Promise<Map<string, SourceRow[]>> {
  const { results } = await env.DB.prepare(
    `SELECT s.imported_media_id, s.account_id, a.email AS account_email, s.filename, s.imported_at
     FROM media_sources s
     JOIN imported_media m ON m.id = s.imported_media_id
     LEFT JOIN google_accounts a ON a.id = s.account_id
     WHERE m.user_id = ?
     ORDER BY s.imported_at`,
  )
    .bind(userId)
    .all<SourceRow>();
  const byMedia = new Map<string, SourceRow[]>();
  for (const row of results ?? []) {
    const list = byMedia.get(row.imported_media_id) ?? [];
    list.push(row);
    byMedia.set(row.imported_media_id, list);
  }
  return byMedia;
}

export async function rebuildGroups(env: Env, userId: string): Promise<{ groups: number; items: number }> {
  await env.DB.prepare('DELETE FROM duplicate_group_items WHERE group_id IN (SELECT id FROM duplicate_groups WHERE user_id = ?)')
    .bind(userId)
    .run();
  await env.DB.prepare('DELETE FROM duplicate_groups WHERE user_id = ?').bind(userId).run();

  const media = await loadMedia(env, userId);
  const sources = await loadSources(env, userId);
  let groups = 0;

  const itemsFor = (row: MediaRow, source: SourceRow, key: string): GroupItem => ({
    key,
    mediaId: row.id,
    accountId: source.account_id,
    accountEmail: source.account_email,
    filename: source.filename,
    width: row.width,
    height: row.height,
    size: row.size,
    capturedAt: row.captured_at,
    sha256: row.sha256,
  });

  // Tier 1: the same bytes stored in more than one account. Exact, no guessing.
  const singles: MediaRow[] = [];
  for (const row of media) {
    const rowSources = sources.get(row.id) ?? [];
    if (rowSources.length >= 2) {
      const items = rowSources.map((source, index) => itemsFor(row, source, `${row.id}:${index}`));
      await insertGroup(env, userId, 'exact', EXACT_CONFIDENCE, REASON_EXACT, items, items[0]);
      groups += 1;
    } else {
      singles.push(row);
    }
  }

  // Tier 2: same capture second and near-identical dimensions but different bytes.
  // This is a pre-filter for a visual check, so confidence stays below 1 and the report says so.
  const buckets = new Map<string, MediaRow[]>();
  for (const row of singles) {
    if (!row.captured_at || !row.width || !row.height) continue;
    const second = row.captured_at.slice(0, 19);
    const list = buckets.get(second) ?? [];
    list.push(row);
    buckets.set(second, list);
  }
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    const remaining = [...bucket].sort((a, b) => resolution(b) - resolution(a));
    while (remaining.length > 1) {
      const seed = remaining.shift() as MediaRow;
      const cluster = [seed];
      for (let i = remaining.length - 1; i >= 0; i -= 1) {
        const candidate = remaining[i];
        if (candidate.sha256 === seed.sha256) continue;
        if (closeEnough(seed, candidate)) {
          cluster.push(candidate);
          remaining.splice(i, 1);
        }
      }
      if (cluster.length < 2) continue;
      const items = cluster.map((row) => {
        const source = (sources.get(row.id) ?? [])[0];
        return itemsFor(
          row,
          source ?? { imported_media_id: row.id, account_id: null, account_email: null, filename: null, imported_at: '' },
          `${row.id}:0`,
        );
      });
      const ordered = sortSurvivorFirst(items);
      await insertGroup(env, userId, 'same_time_dimensions', PREFILTER_CONFIDENCE, REASON_PREFILTER, ordered, ordered[0]);
      groups += 1;
    }
  }

  const counted = await env.DB.prepare(
    'SELECT count(*) AS n FROM duplicate_group_items WHERE group_id IN (SELECT id FROM duplicate_groups WHERE user_id = ?)',
  )
    .bind(userId)
    .first<{ n: number }>();
  return { groups, items: counted?.n ?? 0 };
}

export interface AccountTotals {
  accountId: string | null;
  email: string | null;
  items: number;
  bytes: number;
  inGroups: number;
  reclaimableBytes: number;
}

export async function dedupeReport(env: Env, userId: string): Promise<{
  totals: { items: number; bytes: number; groups: number; groupedItems: number; reclaimableBytes: number };
  accounts: AccountTotals[];
  groups: Array<GroupRow & { items: Array<Record<string, unknown>> }>;
}> {
  const overall = await env.DB.prepare(
    'SELECT count(*) AS items, coalesce(sum(size), 0) AS bytes FROM imported_media WHERE user_id = ?',
  )
    .bind(userId)
    .first<{ items: number; bytes: number }>();

  const accountRows = await env.DB.prepare(
    `SELECT s.account_id, a.email, count(*) AS items, coalesce(sum(m.size), 0) AS bytes
     FROM media_sources s
     JOIN imported_media m ON m.id = s.imported_media_id
     LEFT JOIN google_accounts a ON a.id = s.account_id
     WHERE m.user_id = ?
     GROUP BY s.account_id, a.email
     ORDER BY items DESC`,
  )
    .bind(userId)
    .all<{ account_id: string | null; email: string | null; items: number; bytes: number }>();

  const groupRows = await env.DB.prepare(
    `SELECT id, kind, confidence, item_count, total_bytes, reclaimable_bytes, survivor_media_id, survivor_reason
     FROM duplicate_groups WHERE user_id = ? ORDER BY reclaimable_bytes DESC LIMIT 500`,
  )
    .bind(userId)
    .all<GroupRow>();

  const groups: Array<GroupRow & { items: Array<Record<string, unknown>> }> = [];
  let groupedItems = 0;
  let reclaimable = 0;
  for (const group of groupRows.results ?? []) {
    const items = await env.DB.prepare(
      `SELECT item_key, account_id, account_email, filename, width, height, size, captured_at, sha256, is_survivor
       FROM duplicate_group_items WHERE group_id = ? ORDER BY is_survivor DESC, size DESC`,
    )
      .bind(group.id)
      .all<Record<string, unknown>>();
    groups.push({ ...group, items: items.results ?? [] });
    groupedItems += group.item_count;
    reclaimable += group.reclaimable_bytes;
  }

  const accounts: AccountTotals[] = [];
  for (const row of accountRows.results ?? []) {
    const inGroups = await env.DB.prepare(
      `SELECT count(*) AS n, coalesce(sum(CASE WHEN i.is_survivor = 0 THEN i.size ELSE 0 END), 0) AS reclaimable
       FROM duplicate_group_items i
       WHERE i.account_id = ? AND i.group_id IN (SELECT id FROM duplicate_groups WHERE user_id = ?)`,
    )
      .bind(row.account_id, userId)
      .first<{ n: number; reclaimable: number }>();
    accounts.push({
      accountId: row.account_id,
      email: row.email,
      items: row.items,
      bytes: row.bytes,
      inGroups: inGroups?.n ?? 0,
      reclaimableBytes: inGroups?.reclaimable ?? 0,
    });
  }

  return {
    totals: {
      items: overall?.items ?? 0,
      bytes: overall?.bytes ?? 0,
      groups: groupRows.results?.length ?? 0,
      groupedItems,
      reclaimableBytes: reclaimable,
    },
    accounts,
    groups,
  };
}

export async function groupsCsv(env: Env, userId: string): Promise<string> {
  const rows = await env.DB.prepare(
    `SELECT g.id AS group_id, g.kind, g.confidence, g.survivor_reason,
            i.account_email, i.filename, i.width, i.height, i.size, i.captured_at, i.is_survivor, i.sha256
     FROM duplicate_groups g JOIN duplicate_group_items i ON i.group_id = g.id
     WHERE g.user_id = ? ORDER BY g.reclaimable_bytes DESC, g.id, i.is_survivor DESC`,
  )
    .bind(userId)
    .all<Record<string, string | number>>();
  const header = ['group_id', 'kind', 'confidence', 'account', 'filename', 'width', 'height', 'size_bytes', 'captured_at', 'keep', 'sha256', 'survivor_reason'];
  const lines = [header.join(',')];
  for (const row of rows.results ?? []) {
    const values = [
      row.group_id,
      row.kind,
      row.confidence,
      row.account_email ?? '',
      row.filename ?? '',
      row.width ?? '',
      row.height ?? '',
      row.size ?? '',
      row.captured_at ?? '',
      row.is_survivor ? 'keep' : 'candidate',
      row.sha256 ?? '',
      row.survivor_reason ?? '',
    ].map((value) => {
      const text = String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    });
    lines.push(values.join(','));
  }
  return lines.join('\n');
}
