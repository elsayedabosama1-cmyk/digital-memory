// worker/indexing.ts
async function buildMemoryText(env, userId, memoryId) {
  const memory = await env.DB.prepare("SELECT id, title, content FROM memories WHERE id = ? AND user_id = ? AND deleted_at IS NULL").bind(memoryId, userId).first();
  if (!memory) return null;
  const tags = await env.DB.prepare(
    "SELECT t.name FROM memory_tags mt JOIN tags t ON t.id = mt.tag_id WHERE mt.memory_id = ? AND t.user_id = ?"
  ).bind(memoryId, userId).all();
  const extracted = await env.DB.prepare(
    "SELECT text_extract FROM attachments WHERE memory_id = ? AND user_id = ? AND text_extract IS NOT NULL AND deleted_at IS NULL"
  ).bind(memoryId, userId).all();
  const transcripts = await env.DB.prepare(
    `SELECT t.text FROM transcripts t
     JOIN attachments a ON a.id = t.attachment_id
     WHERE a.memory_id = ? AND a.user_id = ? AND t.status = 'done' AND a.deleted_at IS NULL`
  ).bind(memoryId, userId).all();
  const extraParts = [
    ...(extracted.results || []).map((row) => row.text_extract),
    ...(transcripts.results || []).map((row) => row.text)
  ].filter(Boolean);
  return {
    title: memory.title,
    content: memory.content,
    tags: (tags.results || []).map((row) => row.name).join(" "),
    extra: extraParts.join("\n\n")
  };
}
async function reindexMemory(env, userId, memoryId) {
  const text = await buildMemoryText(env, userId, memoryId);
  await env.DB.prepare("DELETE FROM memories_fts WHERE memory_id = ?").bind(memoryId).run();
  if (!text) return null;
  await env.DB.prepare("INSERT INTO memories_fts (memory_id, title, content, tags, extra) VALUES (?, ?, ?, ?, ?)").bind(memoryId, text.title, text.content, text.tags, text.extra).run();
  return text;
}
function ftsQuery(raw) {
  const tokens = raw.replace(/["'*:^()]/g, " ").split(/\s+/).map((token) => token.trim()).filter((token) => token.length > 0).slice(0, 12);
  if (tokens.length === 0) return "";
  return tokens.map((token) => `"${token}"`).join(" OR ");
}
export {
  buildMemoryText,
  ftsQuery,
  reindexMemory
};
