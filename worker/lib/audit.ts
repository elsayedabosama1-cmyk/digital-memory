import type { Env } from '../env';

export async function audit(
  env: Env,
  userId: string | null,
  action: string,
  targetType: string,
  targetId: string | null,
  meta: Record<string, unknown> = {},
): Promise<void> {
  try {
    await env.DB.prepare(
      'INSERT INTO audit_events (id, user_id, action, target_type, target_id, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(crypto.randomUUID(), userId, action, targetType, targetId, JSON.stringify(meta), new Date().toISOString())
      .run();
  } catch (err) {
    console.error('audit_failed', action, err instanceof Error ? err.message : String(err));
  }
}
