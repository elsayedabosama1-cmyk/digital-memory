import type { Env } from './env';

export interface MemoryText {
  title: string;
  content: string;
  tags: string;
  extra: string;
}

export async function buildMemoryText(env: Env, userId: string, memoryId: string): Promise<MemoryText | null> {
  const memory = await env.DB.prepare('SELECT id, title, content FROM memories WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .bind(memoryId, userId)
    .first<{ id: string; title: string; content: string }>();
  if (!memory) return null;
  const tags = await env.DB.prepare(
    'SELECT t.name FROM memory_tags mt JOIN tags t ON t.id = mt.tag_id WHERE mt.memory_id = ? AND t.user_id = ?',
  )
    .bind(memoryId, userId)
    .all<{ name: string }>();
  const extracted = await env.DB.prepare(
    'SELECT text_extract FROM attachments WHERE memory_id = ? AND user_id = ? AND text_extract IS NOT NULL AND deleted_at IS NULL',
  )
    .bind(memoryId, userId)
    .all<{ text_extract: string }>();
  const transcripts = await env.DB.prepare(
    `SELECT t.text FROM transcripts t
     JOIN attachments a ON a.id = t.attachment_id
     WHERE a.memory_id = ? AND a.user_id = ? AND t.status = 'done' AND a.deleted_at IS NULL`,
  )
    .bind(memoryId, userId)
    .all<{ text: string }>();
  const extraParts = [
    ...(extracted.results || []).map((row) => row.text_extract),
    ...(transcripts.results || []).map((row) => row.text),
  ].filter(Boolean);
  return {
    title: memory.title,
    content: memory.content,
    tags: (tags.results || []).map((row) => row.name).join(' '),
    extra: extraParts.join('\n\n'),
  };
}

export async function reindexMemory(env: Env, userId: string, memoryId: string): Promise<MemoryText | null> {
  const text = await buildMemoryText(env, userId, memoryId);
  await env.DB.prepare('DELETE FROM memories_fts WHERE memory_id = ?').bind(memoryId).run();
  if (!text) return null;
  await env.DB.prepare('INSERT INTO memories_fts (memory_id, title, content, tags, extra) VALUES (?, ?, ?, ?, ?)')
    .bind(memoryId, text.title, text.content, text.tags, text.extra)
    .run();
  return text;
}

export function ftsQuery(raw: string): string {
  const tokens = raw
    .replace(/["'*:^()]/g, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((token) => `"${token}"`).join(' OR ');
}
