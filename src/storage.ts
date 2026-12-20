import { openDB } from 'idb';
import type { Memory } from './types';

const dbPromise = openDB('digital-memory', 1, {
  upgrade(db) {
    if (!db.objectStoreNames.contains('memories')) db.createObjectStore('memories', { keyPath: 'id' });
  },
});

export async function allMemories(): Promise<Memory[]> { return (await dbPromise).getAll('memories'); }
export async function saveMemory(memory: Memory): Promise<void> { await (await dbPromise).put('memories', memory); }
export async function removeMemory(id: string): Promise<void> { await (await dbPromise).delete('memories', id); }

export async function exportData(): Promise<void> {
  const data = await allMemories();
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), memories: data }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
  anchor.href = url; anchor.download = `digital-memory-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(anchor); anchor.click(); anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function isMemory(value: unknown): value is Memory {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<Memory>;
  return typeof m.id === 'string' && typeof m.title === 'string' && typeof m.content === 'string'
    && ['note', 'link', 'audio', 'document'].includes(String(m.type))
    && typeof m.category === 'string' && Array.isArray(m.tags) && m.tags.every(t => typeof t === 'string')
    && typeof m.createdAt === 'string' && typeof m.updatedAt === 'string' && typeof m.archived === 'boolean';
}

export async function importData(file: File): Promise<number> {
  if (file.size > 15 * 1024 * 1024) throw new Error('حجم النسخة الاحتياطية أكبر من 15 ميجابايت');
  const parsed: unknown = JSON.parse(await file.text());
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { memories?: unknown }).memories)) throw new Error('صيغة النسخة الاحتياطية غير صحيحة');
  const memories = (parsed as { memories: unknown[] }).memories;
  if (!memories.every(isMemory)) throw new Error('النسخة تحتوي على عناصر غير صالحة');
  const db = await dbPromise; const tx = db.transaction('memories', 'readwrite');
  for (const memory of memories) await tx.store.put(memory);
  await tx.done; return memories.length;
}