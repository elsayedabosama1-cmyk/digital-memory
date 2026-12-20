import type { Env } from '../env';

export interface FileStore {
  readonly driver: 'r2' | 'd1';
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

const CHUNK_SIZE = 128 * 1024;

class R2Store implements FileStore {
  readonly driver = 'r2' as const;
  constructor(private bucket: R2Bucket) {}
  async put(key: string, bytes: Uint8Array, mime: string): Promise<void> {
    await this.bucket.put(key, bytes, { httpMetadata: { contentType: mime } });
  }
  async get(key: string): Promise<Uint8Array | null> {
    const obj = await this.bucket.get(key);
    if (!obj) return null;
    return new Uint8Array(await obj.arrayBuffer());
  }
  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
}

class D1Store implements FileStore {
  readonly driver = 'd1' as const;
  constructor(private db: D1Database) {}
  async put(key: string, bytes: Uint8Array, _mime: string): Promise<void> {
    const statements: D1PreparedStatement[] = [];
    let ord = 0;
    for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
      const slice = bytes.subarray(offset, offset + CHUNK_SIZE);
      statements.push(
        this.db.prepare('INSERT OR REPLACE INTO file_blobs (key, ord, data) VALUES (?, ?, ?)').bind(key, ord, slice),
      );
      ord += 1;
    }
    if (statements.length === 0) {
      statements.push(this.db.prepare('INSERT OR REPLACE INTO file_blobs (key, ord, data) VALUES (?, ?, ?)').bind(key, 0, new Uint8Array()));
    }
    for (let i = 0; i < statements.length; i += 50) {
      await this.db.batch(statements.slice(i, i + 50));
    }
  }
  async get(key: string): Promise<Uint8Array | null> {
    const { results } = await this.db
      .prepare('SELECT data FROM file_blobs WHERE key = ? ORDER BY ord ASC')
      .bind(key)
      .all<{ data: ArrayBuffer | Uint8Array }>();
    if (!results || results.length === 0) return null;
    const parts = results.map((row) => (row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data)));
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
  async delete(key: string): Promise<void> {
    await this.db.prepare('DELETE FROM file_blobs WHERE key = ?').bind(key).run();
  }
}

export function fileStore(env: Env): FileStore {
  if (env.FILES) return new R2Store(env.FILES);
  return new D1Store(env.DB);
}
