import type { Env, Session } from './env';
import { HttpError, cookieValue } from './lib/http';
import { sha256Hex, randomToken, timingSafeEqual } from './lib/crypto';
import { audit } from './lib/audit';
import type { GoogleIdentity } from './google/idtoken';

export const SESSION_TTL_DAYS = 30;

interface SessionRow {
  id: string;
  user_id: string;
  device_id: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  user_name: string;
  device_label: string;
  device_revoked_at: string | null;
}

export async function readSession(env: Env, req: Request): Promise<Session | null> {
  const raw = cookieValue(req, 'dm_session');
  if (!raw) return null;
  const [sessionId, secret] = raw.split('.');
  if (!sessionId || !secret) return null;
  const row = await env.DB.prepare(
    `SELECT s.id, s.user_id, s.device_id, s.token_hash, s.expires_at, s.revoked_at,
            u.name AS user_name, d.label AS device_label, d.revoked_at AS device_revoked_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN devices d ON d.id = s.device_id
     WHERE s.id = ?`,
  )
    .bind(sessionId)
    .first<SessionRow>();
  if (!row) return null;
  if (row.revoked_at || row.device_revoked_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  const hash = await sha256Hex(secret);
  if (!timingSafeEqual(hash, row.token_hash)) return null;
  return {
    sessionId: row.id,
    userId: row.user_id,
    deviceId: row.device_id,
    userName: row.user_name,
    deviceLabel: row.device_label,
  };
}

export function requireSession(session: Session | null): Session {
  if (!session) throw new HttpError(401, 'الجلسة غير صالحة. سجّل الجهاز من جديد', 'unauthenticated');
  return session;
}

export async function createSession(env: Env, userId: string, deviceId: string): Promise<{ cookie: string; sessionId: string }> {
  const sessionId = crypto.randomUUID();
  const secret = randomToken(32);
  const hash = await sha256Hex(secret);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  await env.DB.prepare(
    'INSERT INTO sessions (id, user_id, device_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(sessionId, userId, deviceId, hash, now.toISOString(), expires.toISOString())
    .run();
  return { cookie: `${sessionId}.${secret}`, sessionId };
}

export function allowedOwnerEmails(env: Env): string[] {
  return (env.OWNER_EMAIL || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

export interface GoogleSignInResult {
  userId: string;
  deviceId: string;
  cookie: string;
}

/**
 * Google sign-in for the single owner. The allowlist is checked here, on the server,
 * against the verified email inside the ID token — never against anything the client sends.
 */
export async function signInWithGoogle(env: Env, identity: GoogleIdentity, label: string): Promise<GoogleSignInResult> {
  const allowed = allowedOwnerEmails(env);
  if (allowed.length === 0) throw new HttpError(503, 'لم يُضبط بريد المالك على الخادم بعد', 'owner_email_missing');
  const email = identity.email.trim().toLowerCase();
  if (!allowed.includes(email)) {
    throw new HttpError(403, 'هذا الحساب غير مسموح له بالدخول إلى هذه الذاكرة', 'email_not_allowed');
  }
  const now = new Date().toISOString();
  let userId = await ownerUserId(env);
  if (!userId) {
    userId = 'owner';
    await env.DB.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').bind(userId, 'المالك', now).run();
  }
  const deviceId = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO devices (id, user_id, label, created_at) VALUES (?, ?, ?, ?)')
    .bind(deviceId, userId, label.slice(0, 60) || 'تسجيل Google', now)
    .run();
  const session = await createSession(env, userId, deviceId);
  await audit(env, userId, 'auth.google_signin', 'user', userId, { email });
  return { userId, deviceId, cookie: session.cookie };
}

export async function ownerUserId(env: Env): Promise<string | null> {
  const row = await env.DB.prepare('SELECT id FROM users WHERE deleted_at IS NULL ORDER BY created_at ASC LIMIT 1').first<{ id: string }>();
  return row?.id ?? null;
}

export async function activeDeviceCount(env: Env, userId: string): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND revoked_at IS NULL')
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function revokeDevice(env: Env, userId: string, deviceId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await env.DB.prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(now, deviceId, userId)
    .run();
  const changed = (result.meta?.changes ?? 0) > 0;
  if (changed) {
    await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL').bind(now, deviceId).run();
    await audit(env, userId, 'device.revoked', 'device', deviceId, {});
  }
  return changed;
}
